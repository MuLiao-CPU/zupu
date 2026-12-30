package handler

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// ============================================================================
// 微信数据采集 · 交叉比对引擎
//
// 目标：把每一份采集里「自述的亲属关系」整理成图（节点=人，边=关系），
// 通过同名归并 / 同一长辈 / 互相自述等规则，找出采集之间的亲属关系与冲突。
//
// 原则：
//   - 只读采集草稿（collect_submissions + edit_drafts）和现有成员（members），不扫描其它表；
//   - 只产出「待确认建议 / 冲突提示」，绝不自动写成员关系或合并成员；
//   - 所有输出进 collect_suggestions，审核中心「采集交叉比对」由人工确认/驳回；
//   - 同一对（pair_key）只保留一条，重复运行只刷新未处理建议，已确认/已驳回不会再冒出来；
//   - 分组索引 + 每组配对数封顶，避免 O(n²) 爆炸。
// ============================================================================

const (
	crossMaxSuggestions   = 500 // 单次最多产出关系建议条数
	crossMaxConflicts     = 500 // 单次最多产出冲突条数
	crossMaxPairsPerGroup = 30  // 同一个姓名/长辈分组内最多配对的组合数
	crossMaxGroupEntries  = 200 // 同一个姓名分组最多参与配对的条目数
)

// CrossSubject 比对建议涉及的一方（采集/成员）
type CrossSubject struct {
	DraftID      int64  `json:"draft_id"`
	SubmissionID int64  `json:"submission_id"`
	MemberID     int64  `json:"member_id"`
	Name         string `json:"name"`
	Generation   int    `json:"generation"`
	FatherName   string `json:"father_name"`
	Gender       int    `json:"gender"`
	Birth        string `json:"birth"`
	NativePlace  string `json:"native_place"`
	BranchID     int64  `json:"branch_id"`
	Branch       string `json:"branch"`
}

// CrossEvidence 一条比对依据（来自哪份采集、自述了什么关系）
type CrossEvidence struct {
	DraftID         int64  `json:"draft_id"`
	SubmissionID    int64  `json:"submission_id"`
	OwnerName       string `json:"owner_name"`
	OwnerGeneration int    `json:"owner_generation"`
	OwnerBranch     string `json:"owner_branch,omitempty"`
	Relation        string `json:"relation"`
	TargetName      string `json:"target_name"`
	TargetFather    string `json:"target_father,omitempty"`
	TargetBranch    string `json:"target_branch,omitempty"`
	Rank            string `json:"rank,omitempty"`
	Note            string `json:"note,omitempty"`
	Text            string `json:"text"`
}

// CrossSuggestion 采集交叉比对结果（关系建议或冲突提示）
type CrossSuggestion struct {
	ID           int64           `json:"id"`
	Kind         string          `json:"kind"` // relation | conflict
	Relation     string          `json:"relation"`
	Confidence   string          `json:"confidence"` // strong | medium | weak
	Title        string          `json:"title"`
	Reason       string          `json:"reason"`
	PairKey      string          `json:"pair_key"`
	SubjectA     CrossSubject    `json:"subject_a"`
	SubjectB     CrossSubject    `json:"subject_b"`
	Evidence     []CrossEvidence `json:"evidence"`
	Status       string          `json:"status"` // pending | confirmed | rejected | stale
	ReviewerBy   int             `json:"reviewer_by"`
	ReviewerName string          `json:"reviewer_name"`
	ReviewReason string          `json:"review_reason"`
	Applied      string          `json:"applied"`
	CreatedAt    string          `json:"created_at"`
	ReviewedAt   string          `json:"reviewed_at"`
}

// CrossRunSummary 一次运行的结果摘要（存 settings.collect_cross_last_run）
type CrossRunSummary struct {
	RanAt       string `json:"ran_at"`
	DurationMS  int64  `json:"duration_ms"`
	Submissions int    `json:"submissions"`
	Suggestions int    `json:"suggestions"`
	Conflicts   int    `json:"conflicts"`
	Created     int    `json:"created"`
	Updated     int    `json:"updated"`
	Stale       int    `json:"stale"`
	Truncated   int    `json:"truncated"`
}

type crossClaim struct {
	Owner        *crossOwner
	Relation     string
	TargetName   string
	TargetFather string
	Rank         string
	Note         string
	BranchID     int64  // 对方所属房支 id（优先用于消歧，防重名房支）
	Branch       string // 对方所属房支名称（亲属自述可显式填；留空=继承自述人房支）
	InferredGen  int    // 由「自述人世代 + 关系」推算的对方世代（0=不知道）
	TargetGender int    // 1=男 2=女 0=未知
}

type crossOwner struct {
	Sub         CrossSubject
	FatherName  string
	MotherName  string
	BirthYear   int
	DeathYear   int
	NativePlace string
	claims      []*crossClaim
}

type crossMember struct {
	ID          int64
	Name        string
	Gender      int
	Generation  int
	FatherID    int64
	MotherID    int64
	FatherName  string
	MotherName  string
	BirthYear   int
	DeathYear   int
	NativePlace string
	BranchID    int64
	Branch      string
}

type crossCandidate struct {
	Kind       string
	Relation   string
	Confidence string
	Title      string
	Reason     string
	PairKey    string
	SubjectA   CrossSubject
	SubjectB   CrossSubject
	Evidence   []CrossEvidence
	Priority   int
	ConfScore  int
}

type crossEngine struct {
	db            *sql.DB
	owners        []*crossOwner
	ownerByDraft  map[int64]*crossOwner
	ownersByName  map[string][]*crossOwner
	members       map[int64]*crossMember
	membersByName map[string][]*crossMember

	relations    map[string]*crossCandidate // pair key -> 最优关系建议
	conflicts    map[string]*crossCandidate // 冲突键 -> 冲突提示
	blockedPairs map[string]bool            // 有冲突的采集对（不再产出关系建议）

	allClaims     []*crossClaim
	claimsByName  map[string][]*crossClaim
	parentClaims  map[string][]*crossClaim // 父/母
	uncleClaims   map[string][]*crossClaim // 伯父/叔父/姑母
	maternalClaim map[string][]*crossClaim // 舅/姨
	grandClaims   map[string][]*crossClaim // 祖父/祖母
	siblingClaims map[string][]*crossClaim // 兄弟/姐妹
	childClaims   map[string][]*crossClaim // 子女
	spouseClaims  map[string][]*crossClaim // 配偶
	truncated     int
}

func crossNormName(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	return strings.Join(strings.Fields(s), "")
}

// 房支消歧规则（2026-12 重名区分）：
//   - 同名时房支两边都已知且不同 → 判为同名不同人（不配对、不产出「疑似同一人」冲突）
//   - 房支相同 → 视为同房支，沿用原有「同名+同父+同世」判断
//   - 任一方房支缺失 → 无法判断，沿用原规则保守处理
//   - 例外（强证据）：房支不同但父名相同且两边都自述同一位祖父（父名/祖名一脉相承）→ 降级为「请核对房支」冲突，仍不自动合并
const (
	crossBranchUnknown = "unknown"
	crossBranchSame    = "same"
	crossBranchDiff    = "diff"
)

// crossBranchVerdict 判断两边是否同房支：优先比 branch_id（防重名房支），否则比名称文本
func crossBranchVerdict(aName string, aID int64, bName string, bID int64) string {
	aName, bName = strings.TrimSpace(aName), strings.TrimSpace(bName)
	if aID > 0 && bID > 0 {
		if aID == bID {
			return crossBranchSame
		}
		return crossBranchDiff
	}
	if aName != "" && bName != "" {
		if aName == bName {
			return crossBranchSame
		}
		return crossBranchDiff
	}
	return crossBranchUnknown
}

func crossSubjectBranchVerdict(a, b CrossSubject) string {
	return crossBranchVerdict(a.Branch, a.BranchID, b.Branch, b.BranchID)
}

// crossSubjectBranchText 房支展示文本（缺失=未分房）
func crossSubjectBranchText(s CrossSubject) string {
	if t := strings.TrimSpace(s.Branch); t != "" {
		return t
	}
	return "未分房"
}

// crossSharedGrandfather 两份采集是否都自述了同一位祖父（父名/祖名一脉相承的强证据）
func crossSharedGrandfather(a, b *crossOwner) string {
	seen := map[string]bool{}
	for _, c := range a.claims {
		if c.Relation == "祖父" && c.TargetName != "" {
			seen[c.TargetName] = true
		}
	}
	for _, c := range b.claims {
		if c.Relation == "祖父" && c.TargetName != "" && seen[c.TargetName] {
			return c.TargetName
		}
	}
	return ""
}

func crossLowerConf(s string) string {
	switch s {
	case "strong":
		return "medium"
	case "medium":
		return "weak"
	}
	return "weak"
}

func crossConfScore(s string) int {
	switch s {
	case "strong":
		return 3
	case "medium":
		return 2
	case "weak":
		return 1
	}
	return 0
}

func crossRelationTargetGender(rel string) int {
	switch rel {
	case "父", "伯父", "叔父", "舅", "兄弟", "祖父":
		return 1
	case "母", "姑母", "姨", "姐妹", "祖母":
		return 2
	}
	return 0
}

func crossRelationGenDelta(rel string) int {
	switch rel {
	case "父", "母", "伯父", "叔父", "姑母", "舅", "姨":
		return -1
	case "祖父", "祖母":
		return -2
	case "兄弟", "姐妹", "配偶":
		return 0
	case "子女":
		return 1
	}
	return 0
}

func crossOwnerDisplay(o *crossOwner) string {
	if o == nil {
		return ""
	}
	if strings.TrimSpace(o.Sub.Name) != "" {
		return o.Sub.Name
	}
	return fmt.Sprintf("采集#%d", o.Sub.SubmissionID)
}

func crossSubjectOf(o *crossOwner) CrossSubject {
	if o == nil {
		return CrossSubject{}
	}
	return o.Sub
}

func crossPairID(a, b *crossOwner) string {
	ida, idb := a.Sub.DraftID, b.Sub.DraftID
	if ida > idb {
		ida, idb = idb, ida
	}
	return fmt.Sprintf("%d|%d", ida, idb)
}

func crossEvidenceOf(c *crossClaim) CrossEvidence {
	owner := c.Owner
	gen := ""
	if owner.Sub.Generation > 0 {
		gen = fmt.Sprintf("（%d世）", owner.Sub.Generation)
	}
	txt := fmt.Sprintf("%s%s 自述：%s = %s", crossOwnerDisplay(owner), gen, c.Relation, c.TargetName)
	if strings.TrimSpace(c.Branch) != "" {
		txt += fmt.Sprintf("（房支：%s）", strings.TrimSpace(c.Branch))
	}
	if strings.TrimSpace(c.TargetFather) != "" {
		txt += fmt.Sprintf("（其父：%s）", c.TargetFather)
	}
	if strings.TrimSpace(c.Rank) != "" {
		txt += "（" + c.Rank + "）"
	}
	if strings.TrimSpace(c.Note) != "" {
		txt += "（" + c.Note + "）"
	}
	return CrossEvidence{
		DraftID:         owner.Sub.DraftID,
		SubmissionID:    owner.Sub.SubmissionID,
		OwnerName:       crossOwnerDisplay(owner),
		OwnerGeneration: owner.Sub.Generation,
		OwnerBranch:     strings.TrimSpace(owner.Sub.Branch),
		Relation:        c.Relation,
		TargetName:      c.TargetName,
		TargetFather:    c.TargetFather,
		TargetBranch:    strings.TrimSpace(c.Branch),
		Rank:            c.Rank,
		Note:            c.Note,
		Text:            txt,
	}
}

func crossDedupEvidence(list []CrossEvidence) []CrossEvidence {
	seen := map[string]bool{}
	out := make([]CrossEvidence, 0, len(list))
	for _, e := range list {
		k := fmt.Sprintf("%d|%s|%s|%s", e.DraftID, e.Relation, e.TargetName, e.Text)
		if seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, e)
	}
	return out
}

// ===== 载入数据 =====

func (e *crossEngine) loadMembers() error {
	e.members = map[int64]*crossMember{}
	e.membersByName = map[string][]*crossMember{}
	rows, err := e.db.Query(`SELECT id, COALESCE(name,''), COALESCE(gender,1), COALESCE(generation,0),
		COALESCE(father_id,0), COALESCE(mother_id,0), COALESCE(birth_gregorian,''), COALESCE(death_gregorian,''), COALESCE(native_place,''),
		COALESCE(branch_id,0), COALESCE(branch,'')
		FROM members`)
	if err != nil {
		return err
	}
	for rows.Next() {
		m := &crossMember{}
		var birth, death string
		if err := rows.Scan(&m.ID, &m.Name, &m.Gender, &m.Generation, &m.FatherID, &m.MotherID, &birth, &death, &m.NativePlace, &m.BranchID, &m.Branch); err != nil {
			continue
		}
		m.BirthYear = yearOfDate(birth)
		m.DeathYear = yearOfDate(death)
		e.members[m.ID] = m
	}
	rows.Close()
	for _, m := range e.members {
		if f := e.members[m.FatherID]; f != nil {
			m.FatherName = f.Name
		}
		if mo := e.members[m.MotherID]; mo != nil {
			m.MotherName = mo.Name
		}
	}
	for _, m := range e.members {
		n := crossNormName(m.Name)
		if n == "" {
			continue
		}
		e.membersByName[n] = append(e.membersByName[n], m)
	}
	return nil
}

func (e *crossEngine) loadOwners() error {
	e.ownerByDraft = map[int64]*crossOwner{}
	e.ownersByName = map[string][]*crossOwner{}
	rows, err := e.db.Query(`SELECT s.id, s.draft_id, COALESCE(s.member_name,''), COALESCE(s.target_member_id,0), COALESCE(s.result_member_id,0),
		COALESCE(d.action,''), COALESCE(d.entity_id,0), COALESCE(d.payload,''), COALESCE(d.status,'')
		FROM collect_submissions s JOIN edit_drafts d ON d.id = s.draft_id
		WHERE COALESCE(d.entity_type,'member') = 'member' AND d.status IN ('pending','approved')
		ORDER BY s.id`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var subID, draftID, targetMember, resultMember, entityID int64
		var memberName, action, payload, draftStatus string
		if err := rows.Scan(&subID, &draftID, &memberName, &targetMember, &resultMember, &action, &entityID, &payload, &draftStatus); err != nil {
			continue
		}
		var m Member
		var extra CollectExtra
		_ = json.Unmarshal([]byte(payload), &m)
		_ = json.Unmarshal([]byte(payload), &extra)
		o := &crossOwner{}
		o.Sub = CrossSubject{
			DraftID:      draftID,
			SubmissionID: subID,
			Name:         crossNormName(m.Name),
			Generation:   m.Generation,
			Gender:       m.Gender,
			Birth:        strings.TrimSpace(m.BirthGregorian),
			NativePlace:  strings.TrimSpace(m.NativePlace),
			BranchID:     m.BranchID,
			Branch:       strings.TrimSpace(m.Branch),
		}
		if o.Sub.Name == "" {
			o.Sub.Name = crossNormName(memberName)
		}
		if o.Sub.Gender != 1 && o.Sub.Gender != 2 {
			o.Sub.Gender = 0
		}
		// 成员 id：补充已有成员取 target_member_id；审核通过的新增取 result_member_id
		if targetMember > 0 {
			o.Sub.MemberID = targetMember
		} else if resultMember > 0 {
			o.Sub.MemberID = resultMember
		}
		if mm := e.members[o.Sub.MemberID]; mm != nil {
			if o.Sub.Generation <= 0 {
				o.Sub.Generation = mm.Generation
			}
			if o.Sub.Gender == 0 {
				o.Sub.Gender = mm.Gender
			}
			if o.Sub.Birth == "" && mm.BirthYear > 0 {
				o.Sub.Birth = strconv.Itoa(mm.BirthYear)
			}
			if o.Sub.NativePlace == "" {
				o.Sub.NativePlace = mm.NativePlace
			}
			if o.Sub.BranchID == 0 && mm.BranchID > 0 {
				o.Sub.BranchID = mm.BranchID
			}
			if o.Sub.Branch == "" {
				o.Sub.Branch = strings.TrimSpace(mm.Branch)
			}
		}
		o.FatherName = crossNormName(extra.FatherName)
		o.MotherName = crossNormName(extra.MotherName)
		if o.FatherName == "" && m.FatherID > 0 {
			if f := e.members[m.FatherID]; f != nil {
				o.FatherName = crossNormName(f.Name)
			}
		}
		if o.MotherName == "" && m.MotherID > 0 {
			if mo := e.members[m.MotherID]; mo != nil {
				o.MotherName = crossNormName(mo.Name)
			}
		}
		o.BirthYear = yearOfDate(m.BirthGregorian)
		if o.BirthYear == 0 {
			o.BirthYear = yearOfDate(m.BirthLunar)
		}
		if o.BirthYear == 0 && o.Sub.MemberID > 0 {
			if mm := e.members[o.Sub.MemberID]; mm != nil {
				o.BirthYear = mm.BirthYear
			}
		}
		o.DeathYear = yearOfDate(m.DeathGregorian)
		if o.DeathYear == 0 {
			o.DeathYear = yearOfDate(m.DeathLunar)
		}
		o.NativePlace = strings.TrimSpace(m.NativePlace)
		o.Sub.FatherName = o.FatherName
		// 亲属自述：先放表单里单独填的父母，再放 relatives 数组
		seen := map[string]bool{}
		ownerBranch := strings.TrimSpace(o.Sub.Branch)
		ownerBranchID := o.Sub.BranchID
		if o.FatherName != "" {
			e.addOwnerClaim(o, "父", o.FatherName, "", "", "", 0, ownerBranchID, ownerBranch, seen)
		}
		if o.MotherName != "" {
			e.addOwnerClaim(o, "母", o.MotherName, "", "", "", 0, ownerBranchID, ownerBranch, seen)
		}
		for _, sp := range extra.Spouses {
			name := strings.TrimSpace(sp.Surname + sp.GivenName)
			e.addOwnerClaim(o, "配偶", name, "", sp.Type, sp.Remark, 0, ownerBranchID, ownerBranch, seen)
		}
		for _, ch := range extra.Children {
			name := strings.TrimSpace(ch.Surname + ch.GivenName)
			e.addOwnerClaim(o, "子女", name, "", ch.Rank, "", ch.Gender, ownerBranchID, ownerBranch, seen)
		}
		for _, r := range extra.Relatives {
			relBranch := strings.TrimSpace(r.Branch)
			if relBranch == "" {
				relBranch = ownerBranch // 亲属自述未填房支时继承自述人房支（与后端入库一致）
			}
			relBranchID := r.BranchID
			if relBranchID == 0 {
				relBranchID = ownerBranchID
			}
			e.addOwnerClaim(o, r.Relation, r.Name, r.FatherName, r.Rank, r.Note, 0, relBranchID, relBranch, seen)
		}
		e.owners = append(e.owners, o)
		e.ownerByDraft[draftID] = o
		if o.Sub.Name != "" {
			e.ownersByName[o.Sub.Name] = append(e.ownersByName[o.Sub.Name], o)
		}
	}
	return rows.Err()
}

func (e *crossEngine) addOwnerClaim(o *crossOwner, rel, name, father, rank, note string, childGender int, branchID int64, branch string, seen map[string]bool) {
	rel = normalizeCollectRelation(rel)
	if rel == "" || !collectRelationAllowed[rel] {
		return
	}
	name = crossNormName(name)
	if name == "" {
		return
	}
	father = crossNormName(father)
	key := rel + "|" + name + "|" + father
	if seen[key] {
		return
	}
	seen[key] = true
	gen := 0
	if o.Sub.Generation > 0 {
		gen = o.Sub.Generation + crossRelationGenDelta(rel)
		if gen < 0 {
			gen = 0
		}
	}
	tg := crossRelationTargetGender(rel)
	if rel == "子女" && (childGender == 1 || childGender == 2) {
		tg = childGender
	}
	if rel == "配偶" && tg == 0 && (o.Sub.Gender == 1 || o.Sub.Gender == 2) {
		tg = 3 - o.Sub.Gender
	}
	// 自述「兄弟/姐妹」且没写对方父亲：默认同父（用于同名消歧）
	if (rel == "兄弟" || rel == "姐妹") && father == "" {
		father = crossNormName(o.FatherName)
	}
	c := &crossClaim{
		Owner:        o,
		Relation:     rel,
		TargetName:   name,
		TargetFather: father,
		Rank:         strings.TrimSpace(rank),
		Note:         strings.TrimSpace(note),
		BranchID:     branchID,
		Branch:       strings.TrimSpace(branch),
		InferredGen:  gen,
		TargetGender: tg,
	}
	o.claims = append(o.claims, c)
}

func (e *crossEngine) indexClaims() {
	e.claimsByName = map[string][]*crossClaim{}
	e.parentClaims = map[string][]*crossClaim{}
	e.uncleClaims = map[string][]*crossClaim{}
	e.maternalClaim = map[string][]*crossClaim{}
	e.grandClaims = map[string][]*crossClaim{}
	e.siblingClaims = map[string][]*crossClaim{}
	e.childClaims = map[string][]*crossClaim{}
	e.spouseClaims = map[string][]*crossClaim{}
	for _, o := range e.owners {
		for _, c := range o.claims {
			e.allClaims = append(e.allClaims, c)
			e.claimsByName[c.TargetName] = append(e.claimsByName[c.TargetName], c)
			switch c.Relation {
			case "父", "母":
				e.parentClaims[c.TargetName] = append(e.parentClaims[c.TargetName], c)
			case "伯父", "叔父", "姑母":
				e.uncleClaims[c.TargetName] = append(e.uncleClaims[c.TargetName], c)
			case "舅", "姨":
				e.maternalClaim[c.TargetName] = append(e.maternalClaim[c.TargetName], c)
			case "祖父", "祖母":
				e.grandClaims[c.TargetName] = append(e.grandClaims[c.TargetName], c)
			case "兄弟", "姐妹":
				e.siblingClaims[c.TargetName] = append(e.siblingClaims[c.TargetName], c)
			case "子女":
				e.childClaims[c.TargetName] = append(e.childClaims[c.TargetName], c)
			case "配偶":
				e.spouseClaims[c.TargetName] = append(e.spouseClaims[c.TargetName], c)
			}
		}
	}
}

// ===== 候选收集 =====

func (e *crossEngine) addRelation(a, b *crossOwner, relation, confidence, title, reason string, prio int, ev ...CrossEvidence) {
	if a == nil || b == nil || a.Sub.DraftID == b.Sub.DraftID {
		return
	}
	pid := crossPairID(a, b)
	if e.blockedPairs[pid] {
		return
	}
	key := "rel:" + pid
	cand := &crossCandidate{
		Kind:       "relation",
		Relation:   relation,
		Confidence: confidence,
		Title:      title,
		Reason:     reason,
		PairKey:    key,
		SubjectA:   crossSubjectOf(a),
		SubjectB:   crossSubjectOf(b),
		Evidence:   crossDedupEvidence(ev),
		Priority:   prio,
		ConfScore:  crossConfScore(confidence),
	}
	if old := e.relations[key]; old != nil {
		if cand.Priority < old.Priority || (cand.Priority == old.Priority && cand.ConfScore <= old.ConfScore) {
			return
		}
	}
	e.relations[key] = cand
}

func (e *crossEngine) addPairConflict(a, b *crossOwner, confidence, title, reason string, ev []CrossEvidence) {
	if a == nil || b == nil || a.Sub.DraftID == b.Sub.DraftID {
		return
	}
	pid := crossPairID(a, b)
	key := "conflict:pair:" + pid
	cand := &crossCandidate{
		Kind:       "conflict",
		Relation:   "冲突",
		Confidence: confidence,
		Title:      title,
		Reason:     reason,
		PairKey:    key,
		SubjectA:   crossSubjectOf(a),
		SubjectB:   crossSubjectOf(b),
		Evidence:   crossDedupEvidence(ev),
		Priority:   0,
		ConfScore:  crossConfScore(confidence),
	}
	if old := e.conflicts[key]; old != nil {
		if cand.ConfScore <= old.ConfScore {
			e.blockedPairs[pid] = true
			return
		}
	}
	e.conflicts[key] = cand
	e.blockedPairs[pid] = true
}

func (e *crossEngine) addOwnerConflict(o *crossOwner, ctype, confidence, title, reason string, ev []CrossEvidence) {
	if o == nil {
		return
	}
	key := fmt.Sprintf("conflict:owner:%d:%s", o.Sub.DraftID, ctype)
	if _, ok := e.conflicts[key]; ok {
		return
	}
	e.conflicts[key] = &crossCandidate{
		Kind:       "conflict",
		Relation:   "冲突",
		Confidence: confidence,
		Title:      title,
		Reason:     reason,
		PairKey:    key,
		SubjectA:   crossSubjectOf(o),
		SubjectB:   CrossSubject{},
		Evidence:   crossDedupEvidence(ev),
		ConfScore:  crossConfScore(confidence),
	}
}

func (e *crossEngine) confForOwners(base string, a, b *crossOwner) string {
	c := base
	for _, o := range []*crossOwner{a, b} {
		if o != nil && o.Sub.Generation <= 0 {
			c = crossLowerConf(c)
		}
	}
	return c
}

// confAmbiguous 同名成员在库里有多位（且没有别的消歧信息）时降低置信度
func (e *crossEngine) confAmbiguous(c, name string, gen int) string {
	if name == "" {
		return c
	}
	n := 0
	for _, m := range e.membersByName[crossNormName(name)] {
		if gen <= 0 || m.Generation == gen {
			n++
		}
	}
	if n > 1 {
		c = crossLowerConf(c)
	}
	return c
}

// ===== 规则 =====

// ruleOwnerConflicts 同一份采集里自相矛盾（多个祖父/父亲/母亲，或同一姓名被说成不同性别/世代）
func (e *crossEngine) ruleOwnerConflicts() {
	for _, o := range e.owners {
		byRel := map[string][]*crossClaim{}
		byName := map[string][]*crossClaim{}
		for _, c := range o.claims {
			byRel[c.Relation] = append(byRel[c.Relation], c)
			byName[c.TargetName] = append(byName[c.TargetName], c)
		}
		checkDistinct := func(rel, label string) {
			seen := map[string]bool{}
			names := []string{}
			var ev []CrossEvidence
			for _, c := range byRel[rel] {
				if c.TargetName == "" || seen[c.TargetName] {
					continue
				}
				seen[c.TargetName] = true
				names = append(names, c.TargetName)
				ev = append(ev, crossEvidenceOf(c))
			}
			if len(names) < 2 {
				return
			}
			sort.Strings(names)
			e.addOwnerConflict(o, "multi-"+rel, "strong",
				fmt.Sprintf("%s 自述了 %d 个不同的%s", crossOwnerDisplay(o), len(names), label),
				fmt.Sprintf("自述%s：%s；同一人不应有多个不同%s，请人工核对。", label, strings.Join(names, "、"), label), ev)
		}
		checkDistinct("祖父", "祖父")
		checkDistinct("祖母", "祖母")
		checkDistinct("父", "父亲")
		checkDistinct("母", "母亲")
		// 同一姓名既被说成男性又被说成女性，或推算世代不一致
		for name, list := range byName {
			if len(list) < 2 {
				continue
			}
			genders := map[int]bool{}
			gens := map[int]bool{}
			var ev []CrossEvidence
			for _, c := range list {
				if c.TargetGender == 1 || c.TargetGender == 2 {
					genders[c.TargetGender] = true
				}
				if c.InferredGen > 0 {
					gens[c.InferredGen] = true
				}
				ev = append(ev, crossEvidenceOf(c))
			}
			if len(genders) > 1 {
				e.addOwnerConflict(o, "gender-"+name, "strong",
					fmt.Sprintf("%s 自述的「%s」性别矛盾", crossOwnerDisplay(o), name),
					fmt.Sprintf("同一姓名「%s」被自述为男性亲属与女性亲属，请核对关系词或姓名是否写错。", name), ev)
			}
			if len(gens) > 1 {
				e.addOwnerConflict(o, "gen-"+name, "medium",
					fmt.Sprintf("%s 自述的「%s」世代矛盾", crossOwnerDisplay(o), name),
					fmt.Sprintf("按关系词推算「%s」的世代不一致，请核对关系词或世代。", name), ev)
			}
		}
	}
}

// ruleSameNameOwners 同名采集之间的冲突（同名同父同世疑似重复 / 同名不同父 / 兄弟自述不一致）
func (e *crossEngine) ruleSameNameOwners() {
	for name, list := range e.ownersByName {
		if len(list) < 2 || name == "" {
			continue
		}
		if len(list) > crossMaxGroupEntries {
			e.truncated += len(list) - crossMaxGroupEntries
			list = list[:crossMaxGroupEntries]
		}
		// 按 id 排序保证输出稳定
		sort.Slice(list, func(i, j int) bool { return list[i].Sub.DraftID < list[j].Sub.DraftID })
		pairs := 0
		for i := 0; i < len(list) && pairs < crossMaxPairsPerGroup; i++ {
			for j := i + 1; j < len(list) && pairs < crossMaxPairsPerGroup; j++ {
				a, b := list[i], list[j]
				pairs++
				// 房支消歧：同名但房支不同 → 判为同名不同人（不配对；不产出「疑似同一人」）
				// 例外：父名相同且都自述同一位祖父（父名/祖名一脉相承）→ 提示核对房支（仍不自动合并）
				if crossSubjectBranchVerdict(a.Sub, b.Sub) == crossBranchDiff {
					ba, bb := crossSubjectBranchText(a.Sub), crossSubjectBranchText(b.Sub)
					if a.FatherName != "" && a.FatherName == b.FatherName {
						if gf := crossSharedGrandfather(a, b); gf != "" {
							e.addPairConflict(a, b, "medium",
								fmt.Sprintf("%s、%s 同名同父但房支不同", crossOwnerDisplay(a), crossOwnerDisplay(b)),
								fmt.Sprintf("同名「%s」，房支分别为「%s」/「%s」；但自述生父同为「%s」且都自述祖父「%s」（父名/祖名一脉相承），请核对房支归属；系统不会自动合并。", name, ba, bb, a.FatherName, gf), nil)
							continue
						}
					}
					e.addPairConflict(a, b, "weak",
						fmt.Sprintf("%s、%s 同名但房支不同", crossOwnerDisplay(a), crossOwnerDisplay(b)),
						fmt.Sprintf("同名「%s」分别在「%s」「%s」房支，按房支判定同名不同人，未连线。", name, ba, bb), nil)
					continue
				}
				genA, genB := a.Sub.Generation, b.Sub.Generation
				if genA > 0 && genB > 0 && genA != genB {
					if a.FatherName != "" && a.FatherName == b.FatherName {
						e.addPairConflict(a, b, "medium",
							fmt.Sprintf("%s、%s 同名同父但世代不同", crossOwnerDisplay(a), crossOwnerDisplay(b)),
							fmt.Sprintf("两位同名「%s」，自述生父都是「%s」，但世代分别为 %d 世 / %d 世，请核对。", name, a.FatherName, genA, genB), nil)
					}
					continue
				}
				if genA > 0 && genB > 0 && genA == genB {
					if a.FatherName != "" && b.FatherName != "" && a.FatherName == b.FatherName {
						e.addPairConflict(a, b, "medium",
							fmt.Sprintf("%s、%s 同名同父同世，疑似同一人或重复采集", crossOwnerDisplay(a), crossOwnerDisplay(b)),
							fmt.Sprintf("两位同名「%s」、同父「%s」、同为 %d 世；请人工核对是否为同一人（本系统不会自动合并成员）。", name, a.FatherName, genA), nil)
						continue
					}
					if a.FatherName != "" && b.FatherName != "" && a.FatherName != b.FatherName {
						e.addPairConflict(a, b, "medium",
							fmt.Sprintf("%s、%s 同名同世但父名不同", crossOwnerDisplay(a), crossOwnerDisplay(b)),
							fmt.Sprintf("两位同名「%s」、同为 %d 世，但自述父亲分别为「%s」/「%s」，应为同名不同人，未连线。", name, genA, a.FatherName, b.FatherName), nil)
						continue
					}
					// 同名同世、父名不详：如果两边都自述了兄弟/姐妹且名单不同 → 冲突提示
					sa, sb := crossSiblingNames(a), crossSiblingNames(b)
					if len(sa) > 0 && len(sb) > 0 && !crossSameStringSet(sa, sb) {
						var ev []CrossEvidence
						for _, c := range a.claims {
							if c.Relation == "兄弟" || c.Relation == "姐妹" {
								ev = append(ev, crossEvidenceOf(c))
							}
						}
						for _, c := range b.claims {
							if c.Relation == "兄弟" || c.Relation == "姐妹" {
								ev = append(ev, crossEvidenceOf(c))
							}
						}
						e.addPairConflict(a, b, "medium",
							fmt.Sprintf("%s、%s 同名同世但兄弟自述对不上", crossOwnerDisplay(a), crossOwnerDisplay(b)),
							fmt.Sprintf("同名「%s」、同为 %d 世：一位自述兄弟/姐妹为「%s」，另一位为「%s」，未互证，未连线。", name, genA, strings.Join(sa, "、"), strings.Join(sb, "、")), ev)
						continue
					}
					// 同名同世、父名均不详：籍贯不同也提示"可能是同名不同人"（只提示，不连线）
					if a.NativePlace != "" && b.NativePlace != "" && a.NativePlace != b.NativePlace {
						e.addPairConflict(a, b, "weak",
							fmt.Sprintf("%s、%s 同名同世但籍贯不同", crossOwnerDisplay(a), crossOwnerDisplay(b)),
							fmt.Sprintf("同名「%s」、同为 %d 世，但籍贯分别为「%s」/「%s」，可能是同名不同人，未连线。", name, genA, a.NativePlace, b.NativePlace), nil)
					}
				}
			}
		}
	}
}

func crossSiblingNames(o *crossOwner) []string {
	seen := map[string]bool{}
	var out []string
	for _, c := range o.claims {
		if c.Relation != "兄弟" && c.Relation != "姐妹" {
			continue
		}
		if !seen[c.TargetName] {
			seen[c.TargetName] = true
			out = append(out, c.TargetName)
		}
	}
	sort.Strings(out)
	return out
}

func crossSameStringSet(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

type crossRoleEntry struct {
	owner     *crossOwner
	claims    []*crossClaim
	hasP      bool
	hasU      bool
	hasM      bool
	parent    map[string]bool // "父"/"母"
	genders   map[int]bool
	genSet    map[int]bool
	cats      map[string]bool // 关系大类：parentGen/sibling/child/grand/spouse
	branches  map[string]bool // 目标房支名称集合（同一姓名目标在各方言及的房支）
	branchIDs map[int64]bool
}

// branchVerdict 该姓名在两位自述人眼里的房支是否一致（各侧房支均唯一时才能判定）
func (r *crossRoleEntry) branchVerdict(other *crossRoleEntry) string {
	if len(r.branchIDs) == 1 && len(other.branchIDs) == 1 {
		var a, b int64
		for x := range r.branchIDs {
			a = x
		}
		for x := range other.branchIDs {
			b = x
		}
		if a == b {
			return crossBranchSame
		}
		return crossBranchDiff
	}
	if len(r.branches) == 1 && len(other.branches) == 1 {
		var a, b string
		for x := range r.branches {
			a = x
		}
		for x := range other.branches {
			b = x
		}
		if a == b {
			return crossBranchSame
		}
		return crossBranchDiff
	}
	return crossBranchUnknown
}

func (r *crossRoleEntry) branchText() string {
	for x := range r.branches {
		return x
	}
	return "未分房"
}

func crossRoleCategory(rel string) string {
	switch rel {
	case "父", "母", "伯父", "叔父", "姑母", "舅", "姨":
		return "parentGen"
	case "兄弟", "姐妹":
		return "sibling"
	case "子女":
		return "child"
	case "祖父", "祖母":
		return "grand"
	case "配偶":
		return "spouse"
	}
	return rel
}

func crossBuildRoleEntries(list []*crossClaim) []*crossRoleEntry {
	byOwner := map[*crossOwner]*crossRoleEntry{}
	var order []*crossOwner
	for _, c := range list {
		ent := byOwner[c.Owner]
		if ent == nil {
			ent = &crossRoleEntry{owner: c.Owner, parent: map[string]bool{}, genders: map[int]bool{}, genSet: map[int]bool{}, cats: map[string]bool{},
				branches: map[string]bool{}, branchIDs: map[int64]bool{}}
			byOwner[c.Owner] = ent
			order = append(order, c.Owner)
		}
		ent.claims = append(ent.claims, c)
		if b := strings.TrimSpace(c.Branch); b != "" {
			ent.branches[b] = true
		}
		if c.BranchID > 0 {
			ent.branchIDs[c.BranchID] = true
		}
		switch c.Relation {
		case "父", "母":
			ent.hasP = true
			ent.parent[c.Relation] = true
		case "伯父", "叔父", "姑母":
			ent.hasU = true
		case "舅", "姨":
			ent.hasM = true
		}
		if c.TargetGender == 1 || c.TargetGender == 2 {
			ent.genders[c.TargetGender] = true
		}
		if c.InferredGen > 0 {
			ent.genSet[c.InferredGen] = true
		}
		ent.cats[crossRoleCategory(c.Relation)] = true
	}
	sort.Slice(order, func(i, j int) bool { return order[i].Sub.DraftID < order[j].Sub.DraftID })
	out := make([]*crossRoleEntry, 0, len(order))
	for _, o := range order {
		out = append(out, byOwner[o])
	}
	return out
}

func crossRoleOverlap(a, b *crossRoleEntry) bool {
	for k := range a.cats {
		if b.cats[k] {
			return true
		}
	}
	return false
}

func crossClaimListEvidence(cs []*crossClaim) []CrossEvidence {
	ev := make([]CrossEvidence, 0, len(cs))
	for _, c := range cs {
		ev = append(ev, crossEvidenceOf(c))
	}
	return ev
}

// ruleParentGenerationGroups 共享父辈（父/母/伯父/叔父/姑母/舅/姨）→ 堂/表/兄弟姐妹
func (e *crossEngine) ruleParentGenerationGroups() {
	all := map[string][]*crossClaim{}
	for name, list := range e.parentClaims {
		all[name] = append(all[name], list...)
	}
	for name, list := range e.uncleClaims {
		all[name] = append(all[name], list...)
	}
	for name, list := range e.maternalClaim {
		all[name] = append(all[name], list...)
	}
	for name, claims := range all {
		list := crossBuildRoleEntries(claims)
		if len(list) < 2 {
			continue
		}
		if len(list) > crossMaxGroupEntries {
			e.truncated += len(list) - crossMaxGroupEntries
			list = list[:crossMaxGroupEntries]
		}
		pairs := 0
		for i := 0; i < len(list) && pairs < crossMaxPairsPerGroup; i++ {
			for j := i + 1; j < len(list) && pairs < crossMaxPairsPerGroup; j++ {
				a, b := list[i], list[j]
				pairs++
				e.evalParentGenerationPair(name, a, b)
			}
		}
	}
}

func (e *crossEngine) evalParentGenerationPair(name string, a, b *crossRoleEntry) {
	oa, ob := a.owner, b.owner
	ev := append(crossClaimListEvidence(a.claims), crossClaimListEvidence(b.claims)...)
	// 同名目标被自述为男女两种性别
	if a.genders[1] && a.genders[2] || b.genders[1] && b.genders[2] || (a.genders[1] && b.genders[2]) || (a.genders[2] && b.genders[1]) {
		e.addPairConflict(oa, ob, "medium",
			fmt.Sprintf("同名「%s」被自述为男性与女性亲属", name),
			"同一姓名在不同采集中被指为男性亲属和女性亲属，可能是同名不同人，未连线，请人工核对。", ev)
		return
	}
	// 世代对不上
	if oa.Sub.Generation > 0 && ob.Sub.Generation > 0 && oa.Sub.Generation != ob.Sub.Generation {
		e.addPairConflict(oa, ob, "medium",
			fmt.Sprintf("%s、%s 自称与「%s」的关系对不上世代", crossOwnerDisplay(oa), crossOwnerDisplay(ob), name),
			fmt.Sprintf("一位 %d 世、一位 %d 世，却指向同一长辈「%s」；同辈关系应同世，请核对。", oa.Sub.Generation, ob.Sub.Generation, name), ev)
		return
	}
	// 共享父亲/母亲 → 兄弟姐妹
	if a.hasP && b.hasP && !a.hasU && !a.hasM && !b.hasU && !b.hasM {
		if a.parent["父"] && b.parent["父"] {
			e.addSharedParentSibling(oa, ob, "父", name, a.claims, b.claims)
			return
		}
		if a.parent["母"] && b.parent["母"] {
			e.addSharedParentSibling(oa, ob, "母", name, a.claims, b.claims)
			return
		}
		return
	}
	// 父系长辈 vs 母系长辈同时出现 → 归属不确定
	if (a.hasU || b.hasU) && (a.hasM || b.hasM) {
		e.addPairConflict(oa, ob, "medium",
			fmt.Sprintf("同名「%s」同时被指为父系与母系长辈", name),
			"同一姓名在同一对采集里分别被指为叔伯姑与舅姨，关系归属不确定，未连线，请人工核对。", ev)
		return
	}
	// 只有一方是父/母，另一方是叔伯姑/舅姨 → 堂/表
	// 规则：只要沾到母系（舅/姨）或「母」就是表亲；其余（父/伯父/叔父/姑母）都是父系堂亲。
	// 例：两人同一位姑母（姑母 = 双方父亲的姐妹）→ 两人的父亲是兄弟 → 堂亲。
	tang := (a.hasU || b.hasU) && !a.hasM && !b.hasM
	if tang {
		for _, c := range append(append([]*crossClaim{}, a.claims...), b.claims...) {
			if c.Relation == "母" || c.Relation == "舅" || c.Relation == "姨" {
				tang = false
				break
			}
		}
	}
	biao := !tang
	// 关系称谓
	label := crossCousinLabel(oa, ob, "堂")
	if biao {
		label = crossCousinLabel(oa, ob, "表")
	}
	conf := e.confForOwners("strong", oa, ob)
	if a.hasP || b.hasP {
		conf = e.confForOwners("medium", oa, ob)
	}
	targetGen := 0
	for _, c := range append(append([]*crossClaim{}, a.claims...), b.claims...) {
		if c.InferredGen > 0 {
			targetGen = c.InferredGen
			break
		}
	}
	conf = e.confAmbiguous(conf, name, targetGen)
	titleTail := "（同祖）"
	if biao {
		titleTail = "（同外祖）"
	}
	e.addRelation(oa, ob, label, conf,
		fmt.Sprintf("%s、%s为%s%s", crossOwnerDisplay(oa), crossOwnerDisplay(ob), label, titleTail),
		fmt.Sprintf("双方自述自同一位长辈「%s」，推得%s。", name, label), 70, ev...)
}

func (e *crossEngine) addSharedParentSibling(a, b *crossOwner, parentRel, targetName string, ca, cb []*crossClaim) {
	ev := append(crossClaimListEvidence(ca), crossClaimListEvidence(cb)...)
	label := crossSiblingLabel(a, b)
	conf := e.confForOwners("strong", a, b)
	targetGen := 0
	if a.Sub.Generation > 0 {
		targetGen = a.Sub.Generation - 1
	}
	conf = e.confAmbiguous(conf, targetName, targetGen)
	basis := "同父"
	if parentRel == "母" {
		basis = "同母"
	}
	e.addRelation(a, b, label, conf,
		fmt.Sprintf("%s、%s为%s（%s：%s）", crossOwnerDisplay(a), crossOwnerDisplay(b), label, basis, targetName),
		fmt.Sprintf("双方自述同一位%s「%s」。", map[string]string{"父": "父亲", "母": "母亲"}[parentRel], targetName), 88, ev...)
}

// ruleGrandparentGroups 同一祖父/祖母 → 同祖（父亲也相同时直接判兄弟姐妹）
func (e *crossEngine) ruleGrandparentGroups() {
	for name, claims := range e.grandClaims {
		list := crossBuildRoleEntries(claims)
		if len(list) < 2 {
			continue
		}
		if len(list) > crossMaxGroupEntries {
			e.truncated += len(list) - crossMaxGroupEntries
			list = list[:crossMaxGroupEntries]
		}
		pairs := 0
		for i := 0; i < len(list) && pairs < crossMaxPairsPerGroup; i++ {
			for j := i + 1; j < len(list) && pairs < crossMaxPairsPerGroup; j++ {
				a, b := list[i], list[j]
				pairs++
				oa, ob := a.owner, b.owner
				ev := append(crossClaimListEvidence(a.claims), crossClaimListEvidence(b.claims)...)
				// 性别冲突（祖父 vs 祖母同名）
				if (a.genders[1] && b.genders[2]) || (a.genders[2] && b.genders[1]) || (a.genders[1] && a.genders[2]) || (b.genders[1] && b.genders[2]) {
					e.addPairConflict(oa, ob, "medium",
						fmt.Sprintf("同名「%s」被自述为祖父与祖母", name),
						"同一姓名在不同采集中被指为祖父和祖母，可能是同名不同人，未连线，请核对。", ev)
					continue
				}
				if oa.Sub.Generation > 0 && ob.Sub.Generation > 0 && oa.Sub.Generation != ob.Sub.Generation {
					e.addPairConflict(oa, ob, "medium",
						fmt.Sprintf("%s、%s 同祖但世代不一致", crossOwnerDisplay(oa), crossOwnerDisplay(ob)),
						fmt.Sprintf("两位都以「%s」为祖父/祖母，却分别是 %d 世 / %d 世；孙辈应同世，请核对。", name, oa.Sub.Generation, ob.Sub.Generation), ev)
					continue
				}
				grandLabel := "祖父"
				for _, c := range a.claims {
					if c.Relation == "祖母" || c.Relation == "祖父" {
						grandLabel = c.Relation
						break
					}
				}
				if oa.FatherName != "" && ob.FatherName != "" && oa.FatherName == ob.FatherName {
					// 同祖父且同父 → 直接判兄弟姐妹；把"父"的自述也带上作依据
					ca, cb := append([]*crossClaim{}, a.claims...), append([]*crossClaim{}, b.claims...)
					for _, c := range oa.claims {
						if c.Relation == "父" && c.TargetName == oa.FatherName {
							ca = append(ca, c)
						}
					}
					for _, c := range ob.claims {
						if c.Relation == "父" && c.TargetName == ob.FatherName {
							cb = append(cb, c)
						}
					}
					e.addSharedParentSibling(oa, ob, "父", oa.FatherName, ca, cb)
					continue
				}
				conf := e.confForOwners("strong", oa, ob)
				conf = e.confAmbiguous(conf, name, 0)
				e.addRelation(oa, ob, "同祖", conf,
					fmt.Sprintf("%s、%s为同祖（%s：%s）", crossOwnerDisplay(oa), crossOwnerDisplay(ob), grandLabel, name),
					fmt.Sprintf("双方都自述同一位%s「%s」。", grandLabel, name), 60, ev...)
			}
		}
	}
}

// ruleSiblingClaims 兄弟姐妹互述 / 单向自述 / 自述对不上
func (e *crossEngine) ruleSiblingClaims() {
	for name, claims := range e.siblingClaims {
		targets := e.ownersByName[name]
		if len(targets) == 0 {
			continue
		}
		for _, c := range claims {
			a := c.Owner
			if len(targets) > crossMaxGroupEntries {
				e.truncated += len(targets) - crossMaxGroupEntries
			}
			for idx, b := range targets {
				if idx >= crossMaxGroupEntries {
					break
				}
				if b.Sub.DraftID == a.Sub.DraftID {
					if crossNormName(c.TargetName) == crossNormName(a.Sub.Name) {
						e.addOwnerConflict(a, "self-sibling", "strong",
							fmt.Sprintf("%s 把自己写成了%s", crossOwnerDisplay(a), c.Relation),
							"自述的兄弟姐妹姓名与本人姓名相同，请核对。", []CrossEvidence{crossEvidenceOf(c)})
					}
					continue
				}
				e.evalSiblingClaim(c, b)
			}
		}
	}
}

func (e *crossEngine) evalSiblingClaim(c *crossClaim, b *crossOwner) {
	a := c.Owner
	// 房支不同 → 同名的另一方不是这个人（不配对、不产出冲突）
	if crossBranchVerdict(c.Branch, c.BranchID, b.Sub.Branch, b.Sub.BranchID) == crossBranchDiff {
		return
	}
	if c.InferredGen > 0 && b.Sub.Generation > 0 && c.InferredGen != b.Sub.Generation {
		// 差 2 世以上更像同名不同人，不硬连也不提示冲突
		if c.InferredGen-b.Sub.Generation > 1 || b.Sub.Generation-c.InferredGen > 1 {
			return
		}
		e.addPairConflict(a, b, "medium",
			fmt.Sprintf("%s 自述 %s=%s，但世代对不上", crossOwnerDisplay(a), c.Relation, c.TargetName),
			fmt.Sprintf("%s 自述「%s=%s」（推算 %d 世），而对方自报 %d 世；请核对。", crossOwnerDisplay(a), c.Relation, c.TargetName, c.InferredGen, b.Sub.Generation),
			[]CrossEvidence{crossEvidenceOf(c)})
		return
	}
	if (c.Relation == "兄弟" && b.Sub.Gender == 2) || (c.Relation == "姐妹" && b.Sub.Gender == 1) {
		e.addPairConflict(a, b, "medium",
			fmt.Sprintf("%s 自述 %s=%s，但对方性别不符", crossOwnerDisplay(a), c.Relation, c.TargetName),
			fmt.Sprintf("自述关系词为「%s」，但对方自报性别为「%s」；请核对。", c.Relation, genderText(b.Sub.Gender)),
			[]CrossEvidence{crossEvidenceOf(c)})
		return
	}
	// 对方是否也自述了 A
	mutual := false
	var revEvidence []CrossEvidence
	var bSiblingClaims []*crossClaim
	for _, bc := range b.claims {
		if bc.Relation != "兄弟" && bc.Relation != "姐妹" {
			continue
		}
		bSiblingClaims = append(bSiblingClaims, bc)
		if crossNormName(bc.TargetName) == crossNormName(a.Sub.Name) {
			mutual = true
			revEvidence = append(revEvidence, crossEvidenceOf(bc))
		}
	}
	// 结构证据：同父（自述里写了对方父亲，或双方父亲姓名相同）
	structFather := ""
	if c.TargetFather != "" && b.FatherName != "" && c.TargetFather == b.FatherName {
		structFather = c.TargetFather
	}
	if structFather == "" && a.FatherName != "" && a.FatherName == b.FatherName {
		structFather = a.FatherName
	}
	ev := []CrossEvidence{crossEvidenceOf(c)}
	ev = append(ev, revEvidence...)
	label := crossSiblingLabel(a, b)
	if mutual {
		conf := e.confForOwners("strong", a, b)
		e.addRelation(a, b, label, conf,
			fmt.Sprintf("%s、%s为%s（互述互证）", crossOwnerDisplay(a), crossOwnerDisplay(b), label),
			fmt.Sprintf("双方互相自述为%s。", label), 90, ev...)
		return
	}
	if structFather != "" {
		conf := e.confForOwners("strong", a, b)
		conf = e.confAmbiguous(conf, structFather, maxInt(c.InferredGen-1, 0))
		e.addRelation(a, b, label, conf,
			fmt.Sprintf("%s、%s为%s（同父：%s）", crossOwnerDisplay(a), crossOwnerDisplay(b), label, structFather),
			fmt.Sprintf("双方自述同一位父亲「%s」。", structFather), 88, ev...)
		return
	}
	if len(bSiblingClaims) > 0 {
		names := crossSiblingNames(b)
		e.addPairConflict(a, b, "medium",
			fmt.Sprintf("%s 自述 %s=%s，但 %s 自述的兄弟姐妹对不上", crossOwnerDisplay(a), c.Relation, c.TargetName, crossOwnerDisplay(b)),
			fmt.Sprintf("%s 说「%s=%s」，而 %s 自述的兄弟姐妹为「%s」，未互证，未连线。", crossOwnerDisplay(a), c.Relation, c.TargetName, crossOwnerDisplay(b), strings.Join(names, "、")),
			append(ev, crossClaimListEvidence(bSiblingClaims)...))
		return
	}
	// 单向自述：只在世代一致（都填了且相同）时给弱建议，避免同名误连
	if a.Sub.Generation > 0 && b.Sub.Generation > 0 && a.Sub.Generation == b.Sub.Generation {
		conf := e.confAmbiguous("weak", c.TargetName, c.InferredGen)
		e.addRelation(a, b, label, conf,
			fmt.Sprintf("%s、%s疑似%s（仅 %s 单向自述）", crossOwnerDisplay(a), crossOwnerDisplay(b), label, crossOwnerDisplay(a)),
			fmt.Sprintf("%s 自述「%s=%s」，对方尚未自述；请人工确认。", crossOwnerDisplay(a), c.Relation, c.TargetName), 40, ev...)
	}
}

// ruleParentChild 父母自述与子女自述互证，以及父子年龄倒挂
func (e *crossEngine) ruleParentChild() {
	// A 自述父/母=X，X 也是一份采集
	for name, claims := range e.parentClaims {
		targets := e.ownersByName[name]
		if len(targets) == 0 {
			continue
		}
		for _, c := range claims {
			a := c.Owner
			for idx, b := range targets {
				if idx >= crossMaxGroupEntries {
					break
				}
				if b.Sub.DraftID == a.Sub.DraftID {
					continue
				}
				e.evalParentClaim(c, b)
			}
		}
	}
	// A 自述子女=X，X 也是一份采集
	for name, claims := range e.childClaims {
		targets := e.ownersByName[name]
		if len(targets) == 0 {
			continue
		}
		for _, c := range claims {
			a := c.Owner
			for idx, b := range targets {
				if idx >= crossMaxGroupEntries {
					break
				}
				if b.Sub.DraftID == a.Sub.DraftID {
					continue
				}
				e.evalChildClaim(c, b)
			}
		}
	}
	// 自述父母与谱中现有成员年龄倒挂
	for _, o := range e.owners {
		for _, c := range o.claims {
			if c.Relation != "父" && c.Relation != "母" {
				continue
			}
			for _, m := range e.membersByName[c.TargetName] {
				if o.Sub.Generation > 0 && m.Generation > 0 && m.Generation != o.Sub.Generation-1 {
					continue
				}
				if crossBranchVerdict(o.Sub.Branch, o.Sub.BranchID, m.Branch, m.BranchID) == crossBranchDiff {
					continue
				}
				if o.BirthYear > 0 && m.BirthYear > 0 {
					e.checkParentAge(o, c, &crossOwner{Sub: CrossSubject{Name: m.Name, Generation: m.Generation, Gender: m.Gender, MemberID: m.ID}}, o.BirthYear, m.BirthYear, crossEvidenceOf(c))
				}
			}
		}
	}
}

func (e *crossEngine) checkParentAge(child *crossOwner, childClaim *crossClaim, parent *crossOwner, childBirth, parentBirth int, ev CrossEvidence) bool {
	if childBirth <= 0 || parentBirth <= 0 {
		return false
	}
	parentName := crossOwnerDisplay(parent)
	claimText := fmt.Sprintf("自述%s=%s", childClaim.Relation, childClaim.TargetName)
	if parentBirth >= childBirth {
		e.addPairConflictOrOwner(child, parent, "strong",
			fmt.Sprintf("父子年龄倒挂：%s（%d）不早于子女 %s（%d）", parentName, parentBirth, crossOwnerDisplay(child), childBirth),
			fmt.Sprintf("%s 自述 %s，%s 生年 %d，%s 生年 %d；父母应早于子女出生。", crossOwnerDisplay(child), claimText, parentName, parentBirth, crossOwnerDisplay(child), childBirth),
			[]CrossEvidence{ev})
		return true
	}
	gap := childBirth - parentBirth
	if gap < 12 || gap > 80 {
		e.addPairConflictOrOwner(child, parent, "weak",
			fmt.Sprintf("父母与子女年龄差异常：%s 与 %s 相差 %d 岁", parentName, crossOwnerDisplay(child), gap),
			fmt.Sprintf("%s 生年 %d，%s 生年 %d，相差 %d 岁，请核对生年。", parentName, parentBirth, crossOwnerDisplay(child), childBirth, gap),
			[]CrossEvidence{ev})
		return true
	}
	return false
}

func (e *crossEngine) addPairConflictOrOwner(a, b *crossOwner, confidence, title, reason string, ev []CrossEvidence) {
	if b != nil && b.Sub.DraftID > 0 {
		e.addPairConflict(a, b, confidence, title, reason, ev)
		return
	}
	e.addOwnerConflict(a, "age", confidence, title, reason, ev)
}

func (e *crossEngine) evalParentClaim(c *crossClaim, b *crossOwner) {
	a := c.Owner
	// 房支不同 → 同名的另一方不是这位父母（不配对、不产出冲突）
	if crossBranchVerdict(c.Branch, c.BranchID, b.Sub.Branch, b.Sub.BranchID) == crossBranchDiff {
		return
	}
	// b 作为父/母的性别校验
	wantGender := crossRelationTargetGender(c.Relation)
	if wantGender != 0 && b.Sub.Gender != 0 && b.Sub.Gender != wantGender {
		e.addPairConflict(a, b, "medium",
			fmt.Sprintf("%s 自述 %s=%s，但对方性别不符", crossOwnerDisplay(a), c.Relation, c.TargetName),
			fmt.Sprintf("自述关系词「%s」要求对方是%s，但对方自报性别为「%s」。", c.Relation, genderText(wantGender), genderText(b.Sub.Gender)),
			[]CrossEvidence{crossEvidenceOf(c)})
		return
	}
	if a.Sub.Generation > 0 && b.Sub.Generation > 0 && b.Sub.Generation != a.Sub.Generation-1 {
		// 差 2 世以上更像同名不同人，不硬连也不提示冲突
		if a.Sub.Generation-b.Sub.Generation > 2 || b.Sub.Generation-a.Sub.Generation > 0 {
			return
		}
		e.addPairConflict(a, b, "medium",
			fmt.Sprintf("%s 自述 %s=%s，但世代对不上", crossOwnerDisplay(a), c.Relation, c.TargetName),
			fmt.Sprintf("%s 自报 %d 世，%s 自报 %d 世；父母应比子女高 1 世。", crossOwnerDisplay(a), a.Sub.Generation, crossOwnerDisplay(b), b.Sub.Generation),
			[]CrossEvidence{crossEvidenceOf(c)})
		return
	}
	// 互证：b 自述子女里有 A
	mutual := false
	var ev []CrossEvidence
	ev = append(ev, crossEvidenceOf(c))
	for _, bc := range b.claims {
		if bc.Relation != "子女" {
			continue
		}
		if crossNormName(bc.TargetName) == crossNormName(a.Sub.Name) {
			mutual = true
			ev = append(ev, crossEvidenceOf(bc))
		}
	}
	if e.checkParentAge(a, c, b, a.BirthYear, b.BirthYear, crossEvidenceOf(c)) {
		return
	}
	label := crossParentChildLabel(b, a)
	if mutual {
		e.addRelation(a, b, label, "strong",
			fmt.Sprintf("%s 与 %s 为%s（自述互证）", crossOwnerDisplay(a), crossOwnerDisplay(b), label),
			"一方自述父母、另一方自述子女，互相对应。", 100, ev...)
		return
	}
	// 单向自述父/母：给中等置信度建议（有世代/姓名约束）
	conf := e.confAmbiguous("medium", c.TargetName, b.Sub.Generation)
	e.addRelation(a, b, label, conf,
		fmt.Sprintf("%s 与 %s 疑似%s（仅 %s 自述%s）", crossOwnerDisplay(a), crossOwnerDisplay(b), label, crossOwnerDisplay(a), c.Relation),
		fmt.Sprintf("%s 自述「%s=%s」，对方尚未自述子女；请人工确认。", crossOwnerDisplay(a), c.Relation, c.TargetName), 50, ev...)
}

func (e *crossEngine) evalChildClaim(c *crossClaim, b *crossOwner) {
	a := c.Owner
	// 房支不同 → 同名的另一方不是这位子女（不配对、不产出冲突）
	if crossBranchVerdict(c.Branch, c.BranchID, b.Sub.Branch, b.Sub.BranchID) == crossBranchDiff {
		return
	}
	// c 是 A 自述的子女，b 是子女本人
	if a.Sub.Generation > 0 && b.Sub.Generation > 0 && b.Sub.Generation != a.Sub.Generation+1 {
		// 差 2 世以上更像同名不同人，不硬连也不提示冲突
		if b.Sub.Generation-a.Sub.Generation > 2 || a.Sub.Generation-b.Sub.Generation > 0 {
			return
		}
		e.addPairConflict(a, b, "medium",
			fmt.Sprintf("%s 自述子女=%s，但世代对不上", crossOwnerDisplay(a), c.TargetName),
			fmt.Sprintf("%s 自报 %d 世，%s 自报 %d 世；子女应比父母低 1 世。", crossOwnerDisplay(a), a.Sub.Generation, crossOwnerDisplay(b), b.Sub.Generation),
			[]CrossEvidence{crossEvidenceOf(c)})
		return
	}
	if c.TargetGender != 0 && b.Sub.Gender != 0 && c.TargetGender != b.Sub.Gender {
		e.addPairConflict(a, b, "medium",
			fmt.Sprintf("%s 自述子女=%s，但对方性别不符", crossOwnerDisplay(a), c.TargetName),
			fmt.Sprintf("采集表单里子女性别为「%s」，对方自报性别为「%s」。", genderText(c.TargetGender), genderText(b.Sub.Gender)),
			[]CrossEvidence{crossEvidenceOf(c)})
		return
	}
	mutual := false
	var ev []CrossEvidence
	ev = append(ev, crossEvidenceOf(c))
	for _, bc := range b.claims {
		if (bc.Relation == "父" || bc.Relation == "母") && crossNormName(bc.TargetName) == crossNormName(a.Sub.Name) {
			mutual = true
			ev = append(ev, crossEvidenceOf(bc))
		}
	}
	if e.checkParentAge(b, &crossClaim{Owner: b, Relation: "父", TargetName: crossOwnerDisplay(a)}, a, b.BirthYear, a.BirthYear, crossEvidenceOf(c)) {
		return
	}
	label := crossParentChildLabel(a, b)
	if mutual {
		e.addRelation(a, b, label, "strong",
			fmt.Sprintf("%s 与 %s 为%s（自述互证）", crossOwnerDisplay(a), crossOwnerDisplay(b), label),
			"一方自述子女、另一方自述父母，互相对应。", 100, ev...)
		return
	}
	conf := e.confAmbiguous("medium", c.TargetName, b.Sub.Generation)
	e.addRelation(a, b, label, conf,
		fmt.Sprintf("%s 与 %s 疑似%s（仅 %s 自述子女）", crossOwnerDisplay(a), crossOwnerDisplay(b), label, crossOwnerDisplay(a)),
		fmt.Sprintf("%s 自述子女=%s，对方尚未自述父母；请人工确认。", crossOwnerDisplay(a), c.TargetName), 50, ev...)
}

// ruleSpouseClaims 配偶互述
func (e *crossEngine) ruleSpouseClaims() {
	for name, claims := range e.spouseClaims {
		targets := e.ownersByName[name]
		if len(targets) == 0 {
			continue
		}
		for _, c := range claims {
			a := c.Owner
			for idx, b := range targets {
				if idx >= crossMaxGroupEntries {
					break
				}
				if b.Sub.DraftID == a.Sub.DraftID {
					continue
				}
				if crossBranchVerdict(c.Branch, c.BranchID, b.Sub.Branch, b.Sub.BranchID) == crossBranchDiff {
					continue
				}
				if a.Sub.Gender != 0 && b.Sub.Gender != 0 && a.Sub.Gender == b.Sub.Gender {
					e.addPairConflict(a, b, "medium",
						fmt.Sprintf("%s、%s 自述为配偶但性别相同", crossOwnerDisplay(a), crossOwnerDisplay(b)),
						"两份采集自报性别相同，却互相指为配偶，请核对性别。", []CrossEvidence{crossEvidenceOf(c)})
					continue
				}
				mutual := false
				var ev []CrossEvidence
				ev = append(ev, crossEvidenceOf(c))
				for _, bc := range b.claims {
					if bc.Relation == "配偶" && crossNormName(bc.TargetName) == crossNormName(a.Sub.Name) {
						mutual = true
						ev = append(ev, crossEvidenceOf(bc))
					}
				}
				if mutual {
					e.addRelation(a, b, "配偶", "strong",
						fmt.Sprintf("%s、%s为配偶（互述互证）", crossOwnerDisplay(a), crossOwnerDisplay(b)),
						"双方互相自述为配偶。", 95, ev...)
					continue
				}
				conf := e.confAmbiguous("medium", c.TargetName, c.InferredGen)
				e.addRelation(a, b, "配偶", conf,
					fmt.Sprintf("%s、%s疑似配偶（仅 %s 自述）", crossOwnerDisplay(a), crossOwnerDisplay(b), crossOwnerDisplay(a)),
					fmt.Sprintf("%s 自述配偶=%s，对方尚未自述；请人工确认。", crossOwnerDisplay(a), c.TargetName), 45, ev...)
			}
		}
	}
}

// ruleNameConflicts 同一姓名在不同采集里被说成不同性别/不同父亲/不同世代 → 冲突提示（不连线）
func (e *crossEngine) ruleNameConflicts() {
	for name, claims := range e.claimsByName {
		list := crossBuildRoleEntries(claims)
		if len(list) < 2 {
			continue
		}
		if len(list) > crossMaxGroupEntries {
			e.truncated += len(list) - crossMaxGroupEntries
			list = list[:crossMaxGroupEntries]
		}
		pairs := 0
		for i := 0; i < len(list) && pairs < crossMaxPairsPerGroup; i++ {
			for j := i + 1; j < len(list) && pairs < crossMaxPairsPerGroup; j++ {
				a, b := list[i], list[j]
				pairs++
				if e.blockedPairs[crossPairID(a.owner, b.owner)] {
					continue
				}
				ev := append(crossClaimListEvidence(a.claims), crossClaimListEvidence(b.claims)...)
				// 房支不同 → 同名不同人，不产生性别/父亲/世代冲突，也不连线
				if a.branchVerdict(b) == crossBranchDiff {
					e.addPairConflict(a.owner, b.owner, "weak",
						fmt.Sprintf("同名「%s」但房支不同", name),
						fmt.Sprintf("同一姓名「%s」在一份采集里属「%s」房支，另一份属「%s」房支，按房支判定同名不同人，未连线。", name, a.branchText(), b.branchText()), ev)
					continue
				}
				// 性别
				if (a.genders[1] && b.genders[2]) || (a.genders[2] && b.genders[1]) {
					e.addPairConflict(a.owner, b.owner, "medium",
						fmt.Sprintf("同名「%s」被自述为不同性别亲属", name),
						"同一姓名在不同采集中被指为男性亲属与女性亲属，可能是同名不同人，未连线。", ev)
					continue
				}
				// 父亲姓名
				fa, fb := "", ""
				for _, c := range a.claims {
					if c.TargetFather != "" {
						fa = c.TargetFather
						break
					}
				}
				for _, c := range b.claims {
					if c.TargetFather != "" {
						fb = c.TargetFather
						break
					}
				}
				if fa != "" && fb != "" && fa != fb {
					e.addPairConflict(a.owner, b.owner, "medium",
						fmt.Sprintf("同名「%s」但父亲姓名不同", name),
						fmt.Sprintf("同一姓名「%s」在一份采集中父亲为「%s」，另一份为「%s」，判定为同名不同人，未连线。", name, fa, fb), ev)
					continue
				}
				// 推算世代：只在同类关系（如都说是兄弟/都说是父辈）之间比较，避免同名不同角色误报
				if crossRoleOverlap(a, b) && len(a.genSet) == 1 && len(b.genSet) == 1 {
					ga, gb := 0, 0
					for g := range a.genSet {
						ga = g
					}
					for g := range b.genSet {
						gb = g
					}
					if ga != gb {
						e.addPairConflict(a.owner, b.owner, "medium",
							fmt.Sprintf("同名「%s」在不同采集中世代对不上", name),
							fmt.Sprintf("同一姓名「%s」按关系推算分别是 %d 世 / %d 世，可能是同名不同人，未连线。", name, ga, gb), ev)
					}
				}
			}
		}
	}
}

// ===== 称谓工具 =====

func crossSiblingLabel(a, b *crossOwner) string {
	ga, gb := a.Sub.Gender, b.Sub.Gender
	if ga == 1 && gb == 1 {
		return "兄弟"
	}
	if ga == 2 && gb == 2 {
		return "姐妹"
	}
	if ga == 1 && gb == 2 {
		return "兄妹"
	}
	if ga == 2 && gb == 1 {
		return "姐弟"
	}
	return "兄弟姐妹"
}

func crossCousinLabel(a, b *crossOwner, prefix string) string {
	ga, gb := a.Sub.Gender, b.Sub.Gender
	if ga == 1 && gb == 1 {
		return prefix + "兄弟"
	}
	if ga == 2 && gb == 2 {
		return prefix + "姐妹"
	}
	if ga == 1 && gb == 2 {
		return prefix + "兄妹"
	}
	if ga == 2 && gb == 1 {
		return prefix + "姐弟"
	}
	return prefix + "亲"
}

func crossParentChildLabel(parent, child *crossOwner) string {
	pg, cg := parent.Sub.Gender, child.Sub.Gender
	if pg == 1 {
		if cg == 2 {
			return "父女"
		}
		return "父子"
	}
	if pg == 2 {
		if cg == 1 {
			return "母子"
		}
		return "母女"
	}
	return "亲子"
}

// ===== 运行 / 落库 =====

func runCollectCrossCheck(db *sql.DB) (*CrossRunSummary, error) {
	start := time.Now()
	e := &crossEngine{
		db:            db,
		relations:     map[string]*crossCandidate{},
		conflicts:     map[string]*crossCandidate{},
		blockedPairs:  map[string]bool{},
		ownerByDraft:  map[int64]*crossOwner{},
		ownersByName:  map[string][]*crossOwner{},
		membersByName: map[string][]*crossMember{},
	}
	if err := e.loadMembers(); err != nil {
		return nil, err
	}
	if err := e.loadOwners(); err != nil {
		return nil, err
	}
	e.indexClaims()

	// 顺序：先算冲突（会 block 关系对），再算关系
	e.ruleOwnerConflicts()
	e.ruleSameNameOwners()
	e.ruleNameConflicts()
	e.ruleParentGenerationGroups()
	e.ruleGrandparentGroups()
	e.ruleSiblingClaims()
	e.ruleParentChild()
	e.ruleSpouseClaims()

	// 汇总候选（冲突优先，关系建议排除已 block 的对）
	relList := make([]*crossCandidate, 0, len(e.relations))
	for _, c := range e.relations {
		if e.blockedPairs[crossPairIDBySubjects(c)] {
			continue
		}
		relList = append(relList, c)
	}
	cfList := make([]*crossCandidate, 0, len(e.conflicts))
	for _, c := range e.conflicts {
		cfList = append(cfList, c)
	}
	sortCandidates := func(list []*crossCandidate) {
		sort.Slice(list, func(i, j int) bool {
			if list[i].ConfScore != list[j].ConfScore {
				return list[i].ConfScore > list[j].ConfScore
			}
			return list[i].PairKey < list[j].PairKey
		})
	}
	sortCandidates(relList)
	sortCandidates(cfList)
	truncated := e.truncated
	if len(relList) > crossMaxSuggestions {
		truncated += len(relList) - crossMaxSuggestions
		relList = relList[:crossMaxSuggestions]
	}
	if len(cfList) > crossMaxConflicts {
		truncated += len(cfList) - crossMaxConflicts
		cfList = cfList[:crossMaxConflicts]
	}
	all := append(append([]*crossCandidate{}, relList...), cfList...)

	summary := &CrossRunSummary{
		RanAt:       time.Now().Format("2006-01-02 15:04:05"),
		Submissions: len(e.owners),
		Suggestions: len(relList),
		Conflicts:   len(cfList),
		Truncated:   truncated,
	}
	if err := saveCrossCandidates(db, all, summary); err != nil {
		return nil, err
	}
	summary.DurationMS = time.Since(start).Milliseconds()
	b, _ := json.Marshal(summary)
	db.Exec(`INSERT OR REPLACE INTO settings (key, value) VALUES ('collect_cross_last_run', ?)`, string(b))
	// 重新读取一次，确保落库的时间/数字与响应一致
	return summary, nil
}

func crossPairIDBySubjects(c *crossCandidate) string {
	ida, idb := c.SubjectA.DraftID, c.SubjectB.DraftID
	if ida > idb {
		ida, idb = idb, ida
	}
	return fmt.Sprintf("%d|%d", ida, idb)
}

func saveCrossCandidates(db *sql.DB, all []*crossCandidate, summary *CrossRunSummary) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	type existing struct {
		id     int64
		status string
	}
	old := map[string]existing{}
	rows, err := tx.Query(`SELECT id, pair_key, status FROM collect_suggestions`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var ex existing
		var key string
		if err := rows.Scan(&ex.id, &key, &ex.status); err == nil {
			old[key] = ex
		}
	}
	rows.Close()

	curKeys := map[string]bool{}
	for _, c := range all {
		curKeys[c.PairKey] = true
		subA, _ := json.Marshal(c.SubjectA)
		subB, _ := json.Marshal(c.SubjectB)
		ev, _ := json.Marshal(c.Evidence)
		if ex, ok := old[c.PairKey]; ok {
			if ex.status == "pending" || ex.status == "stale" {
				if _, err := tx.Exec(`UPDATE collect_suggestions SET kind=?, relation=?, confidence=?, title=?, reason=?,
					subject_a=?, subject_b=?, evidence=?, status='pending' WHERE id=?`,
					c.Kind, c.Relation, c.Confidence, c.Title, c.Reason, string(subA), string(subB), string(ev), ex.id); err != nil {
					return err
				}
				summary.Updated++
			}
			// 已确认/已驳回的保持不变（同一对不再冒出）
			continue
		}
		if _, err := tx.Exec(`INSERT INTO collect_suggestions
			(kind, relation, confidence, title, reason, pair_key, subject_a, subject_b, evidence, status)
			VALUES (?,?,?,?,?,?,?,?,?,'pending')`,
			c.Kind, c.Relation, c.Confidence, c.Title, c.Reason, c.PairKey, string(subA), string(subB), string(ev)); err != nil {
			return err
		}
		summary.Created++
	}
	// 本次没再算出来的待处理建议 → stale（保留已确认/已驳回的历史）
	for key, ex := range old {
		if curKeys[key] {
			continue
		}
		if ex.status == "pending" {
			if _, err := tx.Exec(`UPDATE collect_suggestions SET status='stale' WHERE id=?`, ex.id); err != nil {
				return err
			}
			summary.Stale++
		}
	}
	return tx.Commit()
}

// ===== 审核中心接口 =====

func (h *CollectHandler) crossLastRun() interface{} {
	var raw string
	if err := h.DB.QueryRow(`SELECT COALESCE(value,'') FROM settings WHERE key = 'collect_cross_last_run'`).Scan(&raw); err != nil || strings.TrimSpace(raw) == "" {
		return nil
	}
	var out interface{}
	if json.Unmarshal([]byte(raw), &out) != nil {
		return nil
	}
	return out
}

// ListCrossSuggestions 列出交叉比对结果
// GET /api/collect-cross/suggestions?status=pending|done|all
func (h *CollectHandler) ListCrossSuggestions(c *gin.Context) {
	status := strings.TrimSpace(c.Query("status"))
	where := "status = 'pending'"
	switch status {
	case "done":
		where = "status IN ('confirmed','rejected')"
	case "all":
		where = "status <> 'stale'"
	}
	rows, err := h.DB.Query(`SELECT id, kind, COALESCE(relation,''), COALESCE(confidence,''), COALESCE(title,''), COALESCE(reason,''),
		COALESCE(pair_key,''), COALESCE(subject_a,''), COALESCE(subject_b,''), COALESCE(evidence,''), status,
		COALESCE(reviewer_by,0), COALESCE(reviewer_name,''), COALESCE(review_reason,''), COALESCE(applied,''),
		COALESCE(created_at,''), COALESCE(reviewed_at,'')
		FROM collect_suggestions WHERE ` + where + ` ORDER BY id DESC`)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()
	items := []CrossSuggestion{}
	for rows.Next() {
		var s CrossSuggestion
		var subA, subB, ev string
		if err := rows.Scan(&s.ID, &s.Kind, &s.Relation, &s.Confidence, &s.Title, &s.Reason, &s.PairKey,
			&subA, &subB, &ev, &s.Status, &s.ReviewerBy, &s.ReviewerName, &s.ReviewReason, &s.Applied, &s.CreatedAt, &s.ReviewedAt); err != nil {
			continue
		}
		_ = json.Unmarshal([]byte(subA), &s.SubjectA)
		_ = json.Unmarshal([]byte(subB), &s.SubjectB)
		_ = json.Unmarshal([]byte(ev), &s.Evidence)
		if s.Evidence == nil {
			s.Evidence = []CrossEvidence{}
		}
		items = append(items, s)
	}
	c.JSON(http.StatusOK, gin.H{"items": items, "last_run": h.crossLastRun()})
}

// RunCrossCheck 运行交叉比对（只产出建议/冲突，不写成员关系）
// POST /api/collect-cross/run
func (h *CollectHandler) RunCrossCheck(c *gin.Context) {
	summary, err := runCollectCrossCheck(h.DB)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "交叉比对失败：" + err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "summary": summary, "last_run": summary})
}

// ReviewCrossSuggestion 确认/驳回交叉比对结果
// 确认（relation 类）→ 写入 member_relations（成员详情「亲属关系」可见；尚未入谱的待审核通过后自动补成员 id）
// 确认（conflict 类）→ 仅标记已知悉；驳回 → 忽略，重复运行不再出现
// POST /api/collect-cross/suggestions/:id/review  body: {"action":"approve|reject","reason":"..."}
func (h *CollectHandler) ReviewCrossSuggestion(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "参数错误"})
		return
	}
	var body struct {
		Action string `json:"action"`
		Reason string `json:"reason"`
	}
	_ = c.ShouldBindJSON(&body)
	if body.Action != "approve" && body.Action != "reject" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "action 必须为 approve 或 reject"})
		return
	}
	var s CrossSuggestion
	var subA, subB, ev string
	err = h.DB.QueryRow(`SELECT id, kind, COALESCE(relation,''), COALESCE(confidence,''), COALESCE(title,''), COALESCE(subject_a,''),
		COALESCE(subject_b,''), COALESCE(evidence,''), status FROM collect_suggestions WHERE id = ?`, id).
		Scan(&s.ID, &s.Kind, &s.Relation, &s.Confidence, &s.Title, &subA, &subB, &ev, &s.Status)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, gin.H{"error": "比对结果不存在"})
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	if s.Status != "pending" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "该比对结果已处理或已失效，请刷新后重试"})
		return
	}
	_ = json.Unmarshal([]byte(subA), &s.SubjectA)
	_ = json.Unmarshal([]byte(subB), &s.SubjectB)
	s.Evidence = []CrossEvidence{}
	_ = json.Unmarshal([]byte(ev), &s.Evidence)

	uid, uname := currentUser(c)
	if body.Action == "reject" {
		if _, err := h.DB.Exec(`UPDATE collect_suggestions SET status='rejected', reviewer_by=?, reviewer_name=?, review_reason=?, reviewed_at=CURRENT_TIMESTAMP WHERE id=?`,
			uid, uname, body.Reason, id); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "status": "rejected"})
		return
	}

	if s.Kind == "conflict" {
		if _, err := h.DB.Exec(`UPDATE collect_suggestions SET status='confirmed', reviewer_by=?, reviewer_name=?, review_reason=?, applied=?, reviewed_at=CURRENT_TIMESTAMP WHERE id=?`,
			uid, uname, body.Reason, `{"acknowledged":true}`, id); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "status": "confirmed", "kind": "conflict"})
		return
	}

	// 关系建议：写入 member_relations
	memberA := resolveCrossMemberID(h.DB, s.SubjectA)
	memberB := resolveCrossMemberID(h.DB, s.SubjectB)
	relID, err := confirmMemberRelation(h.DB, &s, memberA, memberB, uid, uname)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "写入关系失败：" + err.Error()})
		return
	}
	applied, _ := json.Marshal(map[string]interface{}{
		"member_a_id": memberA,
		"member_b_id": memberB,
		"relation_id": relID,
		"pending":     memberA == 0 || memberB == 0,
	})
	if _, err := h.DB.Exec(`UPDATE collect_suggestions SET status='confirmed', reviewer_by=?, reviewer_name=?, review_reason=?, applied=?, reviewed_at=CURRENT_TIMESTAMP WHERE id=?`,
		uid, uname, body.Reason, string(applied), id); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "status": "confirmed", "relation_id": relID, "member_a_id": memberA, "member_b_id": memberB})
}

// resolveCrossMemberID 把建议里的一方解析成正式成员 id（已入谱的采集 / 补充已有成员 / 审核通过但旧数据无 result_member_id）
func resolveCrossMemberID(db *sql.DB, subj CrossSubject) int64 {
	if subj.MemberID > 0 {
		var n int
		if db.QueryRow(`SELECT COUNT(*) FROM members WHERE id = ?`, subj.MemberID).Scan(&n) == nil && n > 0 {
			return subj.MemberID
		}
	}
	var targetID, resultID int64
	var memberName string
	if subj.DraftID > 0 {
		if err := db.QueryRow(`SELECT COALESCE(target_member_id,0), COALESCE(result_member_id,0), COALESCE(member_name,'')
			FROM collect_submissions WHERE draft_id = ? ORDER BY id DESC LIMIT 1`, subj.DraftID).Scan(&targetID, &resultID, &memberName); err == nil {
			if targetID > 0 {
				var n int
				if db.QueryRow(`SELECT COUNT(*) FROM members WHERE id = ?`, targetID).Scan(&n) == nil && n > 0 {
					return targetID
				}
			}
			if resultID > 0 {
				var n int
				if db.QueryRow(`SELECT COUNT(*) FROM members WHERE id = ?`, resultID).Scan(&n) == nil && n > 0 {
					return resultID
				}
			}
		}
	}
	if subj.DraftID > 0 {
		var action, payload, status string
		var entityID int64
		if err := db.QueryRow(`SELECT COALESCE(action,''), COALESCE(entity_id,0), COALESCE(payload,''), COALESCE(status,'')
			FROM edit_drafts WHERE id = ?`, subj.DraftID).Scan(&action, &entityID, &payload, &status); err == nil {
			if action == "update" && entityID > 0 {
				var n int
				if db.QueryRow(`SELECT COUNT(*) FROM members WHERE id = ?`, entityID).Scan(&n) == nil && n > 0 {
					return entityID
				}
			}
			if status == "approved" {
				name := strings.TrimSpace(subj.Name)
				gen := subj.Generation
				father := strings.TrimSpace(subj.FatherName)
				var m Member
				var extra CollectExtra
				_ = json.Unmarshal([]byte(payload), &m)
				_ = json.Unmarshal([]byte(payload), &extra)
				if strings.TrimSpace(m.Name) != "" {
					name = m.Name
				}
				if m.Generation > 0 {
					gen = m.Generation
				}
				if extra.FatherName != "" {
					father = extra.FatherName
				}
				if name != "" && gen > 0 {
					rows, err := db.Query(`SELECT m.id, COALESCE(f.name,''), COALESCE(m.branch_id,0), COALESCE(m.branch,'')
						FROM members m LEFT JOIN members f ON f.id = m.father_id
						WHERE m.name = ? AND m.generation = ? ORDER BY m.id`, name, gen)
					if err == nil {
						type cand struct {
							id       int64
							branchID int64
							branch   string
						}
						var all []cand
						var matchFather []cand
						for rows.Next() {
							var c cand
							var fn string
							if rows.Scan(&c.id, &fn, &c.branchID, &c.branch) == nil {
								all = append(all, c)
								if father != "" && crossNormName(fn) == crossNormName(father) {
									matchFather = append(matchFather, c)
								}
							}
						}
						rows.Close()
						if len(all) == 1 {
							return all[0].id
						}
						if len(matchFather) == 1 {
							return matchFather[0].id
						}
						// 同名同父/同世有多位时用房支消歧（房支不同视为不同人）
						pool := matchFather
						if len(pool) == 0 {
							pool = all
						}
						if len(pool) > 1 {
							matched := []int64{}
							for _, c := range pool {
								if crossBranchVerdict(subj.Branch, subj.BranchID, c.branch, c.branchID) == crossBranchSame {
									matched = append(matched, c.id)
								}
							}
							if len(matched) == 1 {
								return matched[0]
							}
						}
					}
				}
			}
		}
	}
	return 0
}

func confirmMemberRelation(db *sql.DB, s *CrossSuggestion, memberA, memberB int64, uid int, uname string) (int64, error) {
	var existingID int64
	if err := db.QueryRow(`SELECT id FROM member_relations WHERE suggestion_id = ? LIMIT 1`, s.ID).Scan(&existingID); err == nil && existingID > 0 {
		return existingID, nil
	}
	if memberA > 0 && memberB > 0 {
		a, b := memberA, memberB
		if a > b {
			a, b = b, a
		}
		if err := db.QueryRow(`SELECT id FROM member_relations WHERE source='collect_cross' AND relation=? AND
			((member_a_id=? AND member_b_id=?) OR (member_a_id=? AND member_b_id=?)) LIMIT 1`,
			s.Relation, a, b, b, a).Scan(&existingID); err == nil && existingID > 0 {
			return existingID, nil
		}
	}
	ev, _ := json.Marshal(s.Evidence)
	res, err := db.Exec(`INSERT INTO member_relations
		(member_a_id, member_b_id, draft_a_id, draft_b_id, name_a, name_b, relation, confidence, source, evidence, suggestion_id, confirmed_by, confirmed_by_name)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		memberA, memberB, s.SubjectA.DraftID, s.SubjectB.DraftID,
		crossOwnerNameOfSubject(s.SubjectA), crossOwnerNameOfSubject(s.SubjectB),
		s.Relation, s.Confidence, "collect_cross", string(ev), s.ID, uid, uname)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

func crossOwnerNameOfSubject(subj CrossSubject) string {
	if strings.TrimSpace(subj.Name) != "" {
		return subj.Name
	}
	return fmt.Sprintf("采集#%d", subj.SubmissionID)
}

// materializeMemberRelationsFromDraft 采集草稿审核通过后，把此前已确认关系里的成员 id 补上
func materializeMemberRelationsFromDraft(db *sql.DB, draftID, memberID int64) {
	if draftID <= 0 || memberID <= 0 {
		return
	}
	db.Exec(`UPDATE member_relations SET member_a_id = ? WHERE draft_a_id = ? AND COALESCE(member_a_id,0) = 0`, memberID, draftID)
	db.Exec(`UPDATE member_relations SET member_b_id = ? WHERE draft_b_id = ? AND COALESCE(member_b_id,0) = 0`, memberID, draftID)
	// 若历史数据没有 result_member_id，这里一并补上
	db.Exec(`UPDATE collect_submissions SET result_member_id = ? WHERE draft_id = ? AND COALESCE(result_member_id,0) = 0`, memberID, draftID)
}
