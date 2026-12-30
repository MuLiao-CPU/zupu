package handler

import (
	"database/sql"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
)

// RelationInfo 关系信息
type RelationInfo struct {
	Relation  string `json:"relation"`
	MemberID  int64  `json:"member_id"`
	SpouseID  int64  `json:"spouse_id"`
	Surname   string `json:"surname"`
	GivenName string `json:"given_name"`
	Name      string `json:"name"`
	Gender    int    `json:"gender"`
	// 养/义/嗣子女（及出继子）的生父母：亲属「子女」模块标注类型时
	// 一并显示生父母名字（谱外生父只有名字、id 为 0；生母为配偶记录时
	// 带 spouse id）。非过继者为空，前端不显示。
	BirthFatherID       int64  `json:"birth_father_id,omitempty"`
	BirthFatherName     string `json:"birth_father_name,omitempty"`
	BirthMotherID       int64  `json:"birth_mother_id,omitempty"`
	BirthMotherSpouseID int64  `json:"birth_mother_spouse_id,omitempty"`
	BirthMotherName     string `json:"birth_mother_name,omitempty"`
}

// Relations 某成员的所有亲属关系
// GET /api/members/:id/relations
//
// 返回 {"组名": [RelationInfo...]}，结构与字段名保持不变（前端直接按组渲染）。
// 具体称谓规则（长幼、堂表亲、姻亲、内外纪过滤）见 relation_extra.go：
// 一次载入人员索引后在内存里按有界层数收集，最后统一去重 + 组内排序。
func (h *MemberHandler) Relations(c *gin.Context) {
	id, _ := strconv.ParseInt(c.Param("id"), 10, 64)

	idx := buildKinIndex(h.DB)
	self := idx.members[id]
	if self == nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "成员不存在"})
		return
	}

	// 过继双显口径我们始终开（不引入 AdoptionDualHang 开关）
	result := collectKinDual(idx, self, true).finish()
	appendConfirmedMemberRelations(h.DB, idx, id, result)
	c.JSON(http.StatusOK, result)
}

// appendConfirmedMemberRelations 把「采集交叉比对确认」写入的成员关系并进亲属关系面板
// （同一成员可能已有按父子/堂亲推算出的关系，这里单独一组展示，方便核对人工确认过的结论）
func appendConfirmedMemberRelations(db *sql.DB, idx *kinIndex, selfID int64, result map[string][]RelationInfo) {
	rows, err := db.Query(`SELECT member_a_id, member_b_id, COALESCE(relation,'') FROM member_relations
		WHERE member_a_id = ? OR member_b_id = ? ORDER BY id`, selfID, selfID)
	if err != nil {
		return
	}
	defer rows.Close()
	seen := map[string]bool{}
	for rows.Next() {
		var a, b int64
		var rel string
		if rows.Scan(&a, &b, &rel) != nil {
			continue
		}
		other := int64(0)
		if a == selfID {
			other = b
		} else if b == selfID {
			other = a
		}
		if other <= 0 || other == selfID {
			continue
		}
		n := idx.members[other]
		if n == nil {
			continue
		}
		key := otherNameKey(other, rel)
		if seen[key] {
			continue
		}
		seen[key] = true
		result["采集比对确认"] = append(result["采集比对确认"], RelationInfo{
			Relation:  rel,
			MemberID:  n.id,
			Surname:   n.surname,
			GivenName: n.givenName,
			Name:      n.name,
			Gender:    n.gender,
		})
	}
}

func otherNameKey(id int64, rel string) string {
	return strconv.FormatInt(id, 10) + "|" + rel
}

// addRelation 添加一位亲属（单点查询；批量场景请用 buildKinIndex/collectKin）
func addRelation(db *sql.DB, result map[string][]RelationInfo, key string, memberID int64, relation string) {
	var surname, givenname, name string
	var gender int
	err := db.QueryRow(`SELECT surname, given_name, name, gender FROM members WHERE id = ?`, memberID).Scan(&surname, &givenname, &name, &gender)
	if err != nil {
		return
	}
	result[key] = append(result[key], RelationInfo{Relation: relation, MemberID: memberID, Surname: surname, GivenName: givenname, Name: name, Gender: gender})
}

// addChildren 添加某人的所有子女到指定关系组
// 生父或生母命中都算（谱内女性的子女同样要能查到）
func addChildren(db *sql.DB, result map[string][]RelationInfo, key string, parentID int64) {
	rows, err := db.Query(`SELECT id, surname, given_name, name, gender FROM members WHERE father_id = ? OR mother_id = ?`, parentID, parentID)
	if err != nil {
		return
	}
	defer rows.Close()
	for rows.Next() {
		var rid int64
		var rsurname, rgivenname, rname string
		var rgender int
		if err := rows.Scan(&rid, &rsurname, &rgivenname, &rname, &rgender); err != nil {
			continue
		}
		result[key] = append(result[key], RelationInfo{Relation: key, MemberID: rid, Surname: rsurname, GivenName: rgivenname, Name: rname, Gender: rgender})
	}
}
