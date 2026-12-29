package handler

import (
	"database/sql"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
)

// 已故判定统一口径：卒年四列（公历/农历/干支/年号含去世标记）任一非空即已故；
// 四列皆空才是在世。前端 utils/deceased.js 与看板 Stats 同口径。
const aliveCondSQL = "(TRIM(COALESCE(death_gregorian,'')) = '' AND TRIM(COALESCE(death_lunar,'')) = '' AND TRIM(COALESCE(death_ganzhi,'')) = '' AND TRIM(COALESCE(death_era,'')) = '')"
const deceasedCondSQL = "(TRIM(COALESCE(death_gregorian,'')) <> '' OR TRIM(COALESCE(death_lunar,'')) <> '' OR TRIM(COALESCE(death_ganzhi,'')) <> '' OR TRIM(COALESCE(death_era,'')) <> '')"

func deathFieldsEmpty(greg, lunar, ganzhi, era string) bool {
	return strings.TrimSpace(greg) == "" && strings.TrimSpace(lunar) == "" &&
		strings.TrimSpace(ganzhi) == "" && strings.TrimSpace(era) == ""
}

// tableHasColumn 前批字段（linked_member_id/mother_spouse_id）未合入时不依赖：
// 本批可独立合并，字段存在时才做一人两记录同步/嗣母上溯。
func tableHasColumn(db *sql.DB, table, column string) bool {
	rows, err := db.Query(`PRAGMA table_info(` + table + `)`)
	if err != nil {
		return false
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, typ string
		var notnull, pk int
		var dflt sql.NullString
		if rows.Scan(&cid, &name, &typ, &notnull, &dflt, &pk) == nil && name == column {
			return true
		}
	}
	return false
}

type deceasedTarget struct {
	kind string // member | spouse
	id   int64
}

type markResult struct {
	Updated        int  `json:"updated"`
	Skipped        int  `json:"skipped"`
	MembersUpdated int  `json:"members_updated"`
	SpousesUpdated int  `json:"spouses_updated"`
	MembersSkipped int  `json:"members_skipped"`
	SpousesSkipped int  `json:"spouses_skipped"`
	DryRun         bool `json:"dry_run"`
}

// expandLinkedCounterparts 一人两记录（族内成员同时有配偶记录）同步：
// 标成员时连带其 linked 配偶记录，标配偶时连带 linked 成员，避免一页已故一页在世。
func expandLinkedCounterparts(db *sql.DB, targets []deceasedTarget) []deceasedTarget {
	seen := map[deceasedTarget]bool{}
	out := []deceasedTarget{}
	add := func(t deceasedTarget) {
		if t.id > 0 && !seen[t] {
			seen[t] = true
			out = append(out, t)
		}
	}
	for _, t := range targets {
		add(t)
	}
	if !tableHasColumn(db, "spouses", "linked_member_id") {
		return out
	}
	for _, t := range targets {
		if t.kind == "member" {
			rows, err := db.Query(`SELECT id FROM spouses WHERE COALESCE(linked_member_id,0) = ?`, t.id)
			if err == nil {
				for rows.Next() {
					var sid int64
					if rows.Scan(&sid) == nil {
						add(deceasedTarget{"spouse", sid})
					}
				}
				rows.Close()
			}
		} else {
			var linked int64
			if db.QueryRow(`SELECT COALESCE(linked_member_id,0) FROM spouses WHERE id = ?`, t.id).Scan(&linked) == nil {
				add(deceasedTarget{"member", linked})
			}
		}
	}
	return out
}

// applyMarkDeceased 事务内把目标中仍在世（卒年四列皆空）者设 death_era='已故'；
// 已有具体卒年/标记的不动。dryRun 只计数不落库。逐条留修改前版本快照。
func applyMarkDeceased(db *sql.DB, targets []deceasedTarget, dryRun bool, uid int, uname, note string) (markResult, error) {
	res := markResult{DryRun: dryRun}
	targets = expandLinkedCounterparts(db, targets)
	var tx *sql.Tx
	var err error
	if !dryRun {
		tx, err = db.Begin()
		if err != nil {
			return res, err
		}
		defer tx.Rollback()
	}
	for _, t := range targets {
		table := "members"
		if t.kind == "spouse" {
			table = "spouses"
		}
		var greg, lunar, ganzhi, era string
		q := `SELECT COALESCE(death_gregorian,''), COALESCE(death_lunar,''), COALESCE(death_ganzhi,''), COALESCE(death_era,'') FROM ` + table + ` WHERE id = ?`
		var row *sql.Row
		if tx != nil {
			row = tx.QueryRow(q, t.id)
		} else {
			row = db.QueryRow(q, t.id)
		}
		if err := row.Scan(&greg, &lunar, &ganzhi, &era); err != nil {
			continue // 记录不存在：跳过不计
		}
		if !deathFieldsEmpty(greg, lunar, ganzhi, era) {
			res.Skipped++
			if t.kind == "member" {
				res.MembersSkipped++
			} else {
				res.SpousesSkipped++
			}
			continue
		}
		if !dryRun {
			// 修改前快照（变更记录，与成员/配偶编辑同机制）
			if t.kind == "member" {
				if old, e := fetchMemberRow(db, t.id); e == nil {
					if err := recordVersionTx(tx, "member", t.id, old, uid, uname, note); err != nil {
						return res, err
					}
				}
			} else {
				if old, e := fetchSpouseRow(db, t.id); e == nil && old != nil {
					if err := recordVersionTx(tx, "spouse", t.id, old, uid, uname, note); err != nil {
						return res, err
					}
				}
			}
			if _, err := tx.Exec(`UPDATE `+table+` SET death_era = '已故' WHERE id = ?`, t.id); err != nil {
				return res, err
			}
		}
		res.Updated++
		if t.kind == "member" {
			res.MembersUpdated++
		} else {
			res.SpousesUpdated++
		}
	}
	if tx != nil {
		if err := tx.Commit(); err != nil {
			return res, err
		}
	}
	return res, nil
}

func parseIDParam(c *gin.Context) (int64, bool) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	return id, err == nil && id > 0
}

// MarkMemberDeceased POST /api/members/:id/mark-deceased 直接设为已故（卒年不详）
func (h *MemberHandler) MarkMemberDeceased(c *gin.Context) {
	id, ok := parseIDParam(c)
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"error": "id 无效"})
		return
	}
	if !checkMemberBranchAccess(c, h.DB, id) {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权修改其他房支成员"})
		return
	}
	var exists int
	if h.DB.QueryRow(`SELECT COUNT(*) FROM members WHERE id = ?`, id).Scan(&exists) != nil || exists == 0 {
		c.JSON(http.StatusNotFound, gin.H{"error": "成员不存在"})
		return
	}
	uid, uname := currentUser(c)
	res, err := applyMarkDeceased(h.DB, []deceasedTarget{{"member", id}}, false, uid, uname, "设为已故")
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, res)
}

// collectDeceasedAncestors 递归收集全部先辈：生父/生母（成员或配偶记录）、
// 嗣父/养父/嗣祖、嗣母/养母（成员或配偶记录）；防环去重，不含本人。
func collectDeceasedAncestors(db *sql.DB, rootID int64) []deceasedTarget {
	seenMember := map[int64]bool{rootID: true}
	seenSpouse := map[int64]bool{}
	targets := []deceasedTarget{}
	queue := []int64{rootID}
	addMember := func(id int64) {
		if id > 0 && !seenMember[id] {
			seenMember[id] = true
			targets = append(targets, deceasedTarget{"member", id})
			queue = append(queue, id)
		}
	}
	addSpouse := func(id int64) {
		if id > 0 && !seenSpouse[id] {
			seenSpouse[id] = true
			targets = append(targets, deceasedTarget{"spouse", id})
			// 配偶记录是族内成员时，其先辈一并向上
			var linked int64
			if tableHasColumn(db, "spouses", "linked_member_id") && db.QueryRow(`SELECT COALESCE(linked_member_id,0) FROM spouses WHERE id = ?`, id).Scan(&linked) == nil {
				addMember(linked)
			}
		}
	}
	for len(queue) > 0 {
		mid := queue[0]
		queue = queue[1:]
		var fatherID, motherID, motherSpouseID int64
		if db.QueryRow(`SELECT COALESCE(father_id,0), COALESCE(mother_id,0), COALESCE(mother_spouse_id,0) FROM members WHERE id = ?`, mid).
			Scan(&fatherID, &motherID, &motherSpouseID) != nil {
			continue
		}
		addMember(fatherID)
		addMember(motherID)
		addSpouse(motherSpouseID)
		adoptMother := "0"
		if tableHasColumn(db, "member_adoptions", "mother_spouse_id") {
			adoptMother = "COALESCE(mother_spouse_id,0)"
		}
		rows, err := db.Query(`SELECT COALESCE(father_id,0), COALESCE(mother_id,0), `+adoptMother+` FROM member_adoptions WHERE member_id = ?`, mid)
		if err == nil {
			for rows.Next() {
				var af, am, ams int64
				if rows.Scan(&af, &am, &ams) == nil {
					addMember(af)
					addMember(am)
					addSpouse(ams)
				}
			}
			rows.Close()
		}
	}
	return targets
}

// MarkAncestorsDeceased POST /api/members/:id/mark-ancestors-deceased 此人先辈全部已故
func (h *MemberHandler) MarkAncestorsDeceased(c *gin.Context) {
	id, ok := parseIDParam(c)
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"error": "id 无效"})
		return
	}
	if !checkMemberBranchAccess(c, h.DB, id) {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权修改其他房支成员"})
		return
	}
	var exists int
	if h.DB.QueryRow(`SELECT COUNT(*) FROM members WHERE id = ?`, id).Scan(&exists) != nil || exists == 0 {
		c.JSON(http.StatusNotFound, gin.H{"error": "成员不存在"})
		return
	}
	var body struct {
		DryRun bool `json:"dry_run"`
	}
	_ = c.ShouldBindJSON(&body)
	uid, uname := currentUser(c)
	res, err := applyMarkDeceased(h.DB, collectDeceasedAncestors(h.DB, id), body.DryRun, uid, uname, "先辈全部设为已故")
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, res)
}

// MarkDeceasedBeforeGeneration POST /api/members/mark-deceased-before-generation
// {generation: N, dry_run: bool} 世代数 < N（不含 N 世）的成员及其配偶记录全部设已故。
func (h *MemberHandler) MarkDeceasedBeforeGeneration(c *gin.Context) {
	var body struct {
		Generation int  `json:"generation"`
		DryRun     bool `json:"dry_run"`
	}
	if err := c.ShouldBindJSON(&body); err != nil || body.Generation < 2 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "generation 须为 ≥2 的整数（N 世之前，不含 N 世）"})
		return
	}
	targets := []deceasedTarget{}
	rows, err := h.DB.Query(`SELECT id FROM members WHERE generation >= 1 AND generation < ?`, body.Generation)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	for rows.Next() {
		var id int64
		if rows.Scan(&id) == nil {
			targets = append(targets, deceasedTarget{"member", id})
		}
	}
	rows.Close()
	srows, err := h.DB.Query(`SELECT s.id FROM spouses s JOIN members m ON m.id = s.member_id WHERE m.generation >= 1 AND m.generation < ?`, body.Generation)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	for srows.Next() {
		var id int64
		if srows.Scan(&id) == nil {
			targets = append(targets, deceasedTarget{"spouse", id})
		}
	}
	srows.Close()
	uid, uname := currentUser(c)
	res, err := applyMarkDeceased(h.DB, targets, body.DryRun, uid, uname, "世代批量设为已故")
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"generation": body.Generation, "dry_run": res.DryRun,
		"updated": res.Updated, "skipped": res.Skipped,
		"members_updated": res.MembersUpdated, "spouses_updated": res.SpousesUpdated,
		"members_skipped": res.MembersSkipped, "spouses_skipped": res.SpousesSkipped,
	})
}

// MarkSpouseDeceased POST /api/spouses/:id/mark-deceased
func (h *SpouseHandler) MarkSpouseDeceased(c *gin.Context) {
	id, ok := parseIDParam(c)
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"error": "id 无效"})
		return
	}
	mid := spouseMemberID(h.DB, id)
	if mid == 0 {
		c.JSON(http.StatusNotFound, gin.H{"error": "配偶不存在"})
		return
	}
	if !checkMemberBranchAccess(c, h.DB, mid) {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权修改其他房支成员的配偶"})
		return
	}
	uid, uname := currentUser(c)
	res, err := applyMarkDeceased(h.DB, []deceasedTarget{{"spouse", id}}, false, uid, uname, "设为已故")
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, res)
}

// applyUnmarkDeceased 撤销已故：只清标记型（death_era='已故' 且公历/农历/干支皆空），
// 恢复在世；有具体去世日期或失考等其他标记的不动（计 skipped，前端提示去编辑里改）。
// 一人两记录同步，事务，逐条留修改前版本快照。
func applyUnmarkDeceased(db *sql.DB, targets []deceasedTarget, uid int, uname string) (markResult, error) {
	res := markResult{}
	targets = expandLinkedCounterparts(db, targets)
	tx, err := db.Begin()
	if err != nil {
		return res, err
	}
	defer tx.Rollback()
	for _, t := range targets {
		table := "members"
		if t.kind == "spouse" {
			table = "spouses"
		}
		var greg, lunar, ganzhi, era string
		q := `SELECT COALESCE(death_gregorian,''), COALESCE(death_lunar,''), COALESCE(death_ganzhi,''), COALESCE(death_era,'') FROM ` + table + ` WHERE id = ?`
		if err := tx.QueryRow(q, t.id).Scan(&greg, &lunar, &ganzhi, &era); err != nil {
			continue
		}
		markerOnly := strings.TrimSpace(era) == "已故" &&
			strings.TrimSpace(greg) == "" && strings.TrimSpace(lunar) == "" && strings.TrimSpace(ganzhi) == ""
		if !markerOnly {
			res.Skipped++
			if t.kind == "member" {
				res.MembersSkipped++
			} else {
				res.SpousesSkipped++
			}
			continue
		}
		if t.kind == "member" {
			if old, e := fetchMemberRow(db, t.id); e == nil {
				if err := recordVersionTx(tx, "member", t.id, old, uid, uname, "撤销已故"); err != nil {
					return res, err
				}
			}
		} else {
			if old, e := fetchSpouseRow(db, t.id); e == nil && old != nil {
				if err := recordVersionTx(tx, "spouse", t.id, old, uid, uname, "撤销已故"); err != nil {
					return res, err
				}
			}
		}
		if _, err := tx.Exec(`UPDATE `+table+` SET death_era = '' WHERE id = ?`, t.id); err != nil {
			return res, err
		}
		res.Updated++
		if t.kind == "member" {
			res.MembersUpdated++
		} else {
			res.SpousesUpdated++
		}
	}
	if err := tx.Commit(); err != nil {
		return res, err
	}
	return res, nil
}

// UnmarkMemberDeceased POST /api/members/:id/unmark-deceased 撤销已故（点错恢复在世）
func (h *MemberHandler) UnmarkMemberDeceased(c *gin.Context) {
	id, ok := parseIDParam(c)
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"error": "id 无效"})
		return
	}
	if !checkMemberBranchAccess(c, h.DB, id) {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权修改其他房支成员"})
		return
	}
	var exists int
	if h.DB.QueryRow(`SELECT COUNT(*) FROM members WHERE id = ?`, id).Scan(&exists) != nil || exists == 0 {
		c.JSON(http.StatusNotFound, gin.H{"error": "成员不存在"})
		return
	}
	uid, uname := currentUser(c)
	res, err := applyUnmarkDeceased(h.DB, []deceasedTarget{{"member", id}}, uid, uname)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, res)
}

// UnmarkSpouseDeceased POST /api/spouses/:id/unmark-deceased
func (h *SpouseHandler) UnmarkSpouseDeceased(c *gin.Context) {
	id, ok := parseIDParam(c)
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"error": "id 无效"})
		return
	}
	mid := spouseMemberID(h.DB, id)
	if mid == 0 {
		c.JSON(http.StatusNotFound, gin.H{"error": "配偶不存在"})
		return
	}
	if !checkMemberBranchAccess(c, h.DB, mid) {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权修改其他房支成员的配偶"})
		return
	}
	uid, uname := currentUser(c)
	res, err := applyUnmarkDeceased(h.DB, []deceasedTarget{{"spouse", id}}, uid, uname)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, res)
}
