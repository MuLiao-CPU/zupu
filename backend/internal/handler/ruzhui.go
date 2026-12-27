package handler

import (
	"database/sql"
	"strings"
)

// 入赘 / 赘婿（复用 members.clan_type='入赘'，不新增数据库列）
//
// 妻是谁：没有 wife_id / married_in 字段；用既有关系推断：
//   - 入赘者子女（father_id=他）的 mother_id 指向的本谱女性成员；
//   - 多个子女的生母不一致时，取子女最多的那位，并列取 id 小者。
// 入赘者不参与「始祖 / 房祖」的主根选择（见 member_chuizhu.go ListChuiZhu）。

func isRuzhuiClanType(ct string) bool {
	ct = strings.TrimSpace(ct)
	if ct == "" {
		return false
	}
	switch ct {
	case "入赘", "入贅", "招赘", "招贅", "赘婿", "贅婿", "赘壻", "贅壻":
		return true
	}
	return strings.ContainsAny(ct, "赘贅贄")
}

func chuiZhuDisplayName(n *chuiZhuNode) string {
	if n == nil {
		return ""
	}
	if nm := strings.TrimSpace(n.name); nm != "" {
		return nm
	}
	return strings.TrimSpace(n.surname + n.givenName)
}

// inferRuzhuiWives 推断每个入赘者的妻（本谱女性成员 id）
func inferRuzhuiWives(byID map[int64]*chuiZhuNode) map[int64]int64 {
	counts := map[int64]map[int64]int{}
	for _, c := range byID {
		if c == nil || c.fatherID <= 0 || c.motherID <= 0 || c.fatherID == c.motherID {
			continue
		}
		f := byID[c.fatherID]
		w := byID[c.motherID]
		if f == nil || w == nil || f.gender == 2 || w.gender != 2 {
			continue
		}
		if !isRuzhuiClanType(f.clanType) {
			continue
		}
		if counts[f.id] == nil {
			counts[f.id] = map[int64]int{}
		}
		counts[f.id][w.id]++
	}
	out := map[int64]int64{}
	for fid, m := range counts {
		bestID, bestN := int64(0), -1
		for wid, n := range m {
			if n > bestN || (n == bestN && (bestID == 0 || wid < bestID)) {
				bestID, bestN = wid, n
			}
		}
		if bestID > 0 {
			out[fid] = bestID
		}
	}
	return out
}

func ruzhuiWifeSurname(wife *chuiZhuNode) string {
	if wife == nil {
		return ""
	}
	if sur := strings.TrimSpace(wife.surname); sur != "" {
		return sur
	}
	if nm := strings.TrimSpace(wife.name); nm != "" {
		return string([]rune(nm)[0])
	}
	return ""
}

// ruzhuiRelLabel 关系格短标签：入赘 / 入赘某氏
func ruzhuiRelLabel(wife *chuiZhuNode) string {
	sur := ruzhuiWifeSurname(wife)
	if sur == "" {
		return "入赘"
	}
	return "入赘" + sur + "氏"
}

// ruzhuiDetailText 谱书正文说明：入赘某氏（妻某某）；无妻信息时只写「入赘」
// 疑似入赘挂岳父时 n.ruzhui 已置真，同样出文案。
func ruzhuiDetailText(n *chuiZhuNode, wife *chuiZhuNode) string {
	if n == nil || (!isRuzhuiClanType(n.clanType) && !n.ruzhui) {
		return ""
	}
	if wife == nil {
		return "入赘"
	}
	sur := ruzhuiWifeSurname(wife)
	nm := strings.TrimSpace(wife.name)
	if sur == "" && nm == "" {
		return "入赘"
	}
	t := "入赘"
	if sur != "" {
		t += sur + "氏"
	}
	if nm != "" {
		t += "（妻" + nm + "）"
	}
	return t
}

// ===== 自动识别「疑似入赘（赘婿）未标入赘」 =====
//
// 判定口径（与前端 frontend/src/utils/ruzhui.js 的 ruzhuiSuspectWife 保持一致）：
//  1. 男（Gender == 1）；
//  2. 无本谱生父（FatherID == 0；生父在谱外只写在 birth_father_text，不改变本判定）；
//  3. 未被本谱他人收为嗣子 / 养子 / 嗣孙（HasAdoptFather == false，避免误伤正常过继）；
//  4. 有子女，且子女的 MotherID 指向本谱女性成员（妻子是本族女儿）；
//  5. 当前 clan_type 不是入赘（否则无需提示）。
//
// 只用于「提示 / 体检」，不自动改任何数据。

type ruzhuiSuspectPerson struct {
	ID             int64
	Gender         int
	FatherID       int64
	ClanType       string
	HasAdoptFather bool
}

type ruzhuiSuspectChild struct {
	FatherID int64
	MotherID int64
}

// ruzhuiSuspectWifeID 命中「疑似入赘」时返回推断出的妻（本谱女性）id 及其子女数；未命中返回 (0, 0)。
func ruzhuiSuspectWifeID(m ruzhuiSuspectPerson, byID map[int64]ruzhuiSuspectPerson, children []ruzhuiSuspectChild) (int64, int) {
	if m.ID <= 0 || m.Gender != 1 || m.FatherID != 0 || m.HasAdoptFather || isRuzhuiClanType(m.ClanType) {
		return 0, 0
	}
	counts := map[int64]int{}
	for _, c := range children {
		if c.FatherID != m.ID || c.MotherID <= 0 || c.MotherID == m.ID {
			continue
		}
		w, ok := byID[c.MotherID]
		if !ok || w.Gender != 2 {
			continue
		}
		counts[c.MotherID]++
	}
	bestID, bestN := int64(0), -1
	for wid, n := range counts {
		if n > bestN || (n == bestN && (bestID == 0 || wid < bestID)) {
			bestID, bestN = wid, n
		}
	}
	if bestID <= 0 {
		return 0, 0
	}
	return bestID, bestN
}

// chuiZhuSubtreeSize 以 n 为根的子树人数（用于多根时挑主根：后代最多者为主支）
func chuiZhuSubtreeSize(n *chuiZhuNode) int {
	if n == nil {
		return 0
	}
	seen := map[*chuiZhuNode]bool{}
	var walk func(x *chuiZhuNode) int
	walk = func(x *chuiZhuNode) int {
		if x == nil || seen[x] {
			return 0
		}
		seen[x] = true
		total := 0
		for _, c := range x.children {
			total += 1 + walk(c)
		}
		return total
	}
	return walk(n)
}

// ===== 入赘挂岳父（显示层挂载，不改任何个人数据） =====
//
// 上门女婿直接挂到岳父（岳父＝本谱成员）下，标注入赘/招婿，子女沿
// 女婿线往下排，不再当孤立点/始祖/独立根。判定口径与前端
// frontend/src/utils/ruzhui.js 的 ruzhuiHangParents 一致：
//   男 + 无本谱生父 + 未被过继（无带 father_id 的过继记录、
//   foster_father_id=0）+ 妻为本谱女性 + 岳父在本谱，
//   且（已标入赘 或 疑似入赘）。
// 妻的来源：子女之母（疑似入赘靠这个）或配偶记录 linked_member_id
// 双向互链（无子女的已标记入赘靠这个）。开关
// ruzhui_hang_father_in_law 关时不挂，恢复独立根原样。
// 称谓仍赘婿随老婆（岳父不称父亲），挂靠与称谓分开。

type ruzhuiHangInfo struct {
	WifeID        int64
	FatherInLawID int64
	Suspect       bool // 未标入赘、靠子女之母推断
}

// chuiZhuRuzhuiHang 垂珠节点集上的挂岳父映射：女婿 id → 挂靠信息。
// 须在过继改挂（fatherID 被改写）之前调用，取原始父母关系；
// adoptMap 为 member_adoptions 按成员分组（判「非过继」）。
func chuiZhuRuzhuiHang(byID map[int64]*chuiZhuNode, adoptMap map[int64][]Adoption) map[int64]ruzhuiHangInfo {
	// 子女之母计数：fatherID -> motherID -> 子女数（母须本谱女性）
	childMothers := map[int64]map[int64]int{}
	for _, c := range byID {
		if c == nil || c.fatherID <= 0 || c.motherID <= 0 || c.fatherID == c.motherID {
			continue
		}
		if w := byID[c.motherID]; w == nil || w.gender != 2 {
			continue
		}
		if childMothers[c.fatherID] == nil {
			childMothers[c.fatherID] = map[int64]int{}
		}
		childMothers[c.fatherID][c.motherID]++
	}
	bestMother := func(fid int64) int64 {
		bestID, bestN := int64(0), -1
		for wid, n := range childMothers[fid] {
			if n > bestN || (n == bestN && (bestID == 0 || wid < bestID)) {
				bestID, bestN = wid, n
			}
		}
		return bestID
	}
	// 配偶记录互链：他名下记录 linked 指向妻，或妻名下记录 linked 指向他
	spouseWife := func(m *chuiZhuNode) int64 {
		for _, s := range m.spouses {
			if w := byID[s.linkedMemberID]; s.linkedMemberID > 0 && w != nil && w.gender == 2 {
				return s.linkedMemberID
			}
		}
		for _, x := range byID {
			if x == nil || x.gender != 2 {
				continue
			}
			for _, s := range x.spouses {
				if s.linkedMemberID == m.id {
					return x.id
				}
			}
		}
		return 0
	}
	out := map[int64]ruzhuiHangInfo{}
	for _, m := range byID {
		if m == nil || m.gender != 1 || m.fatherID != 0 || m.fosterFatherID > 0 {
			continue
		}
		hasAdopt := false
		for _, a := range adoptMap[m.id] {
			if a.FatherID > 0 {
				hasAdopt = true
				break
			}
		}
		if hasAdopt {
			continue
		}
		marked := isRuzhuiClanType(m.clanType)
		wifeID := bestMother(m.id)
		if wifeID == 0 && marked {
			wifeID = spouseWife(m)
		}
		if wifeID == 0 {
			continue
		}
		wife := byID[wifeID]
		if wife == nil || wife.fatherID <= 0 || wife.fatherID == m.id {
			continue
		}
		if _, ok := byID[wife.fatherID]; !ok {
			continue
		}
		out[m.id] = ruzhuiHangInfo{WifeID: wifeID, FatherInLawID: wife.fatherID, Suspect: !marked}
	}
	return out
}

// ruzhuiHangFromDB 全库口径的挂岳父映射（成员详情子女栏等用）。
func ruzhuiHangFromDB(db *sql.DB) map[int64]ruzhuiHangInfo {
	type person struct {
		gender, fatherID, motherID, fosterID int64
		clanType                             string
	}
	byID := map[int64]*person{}
	rows, err := db.Query(`SELECT id, COALESCE(gender,0), COALESCE(father_id,0), COALESCE(mother_id,0),
		COALESCE(foster_father_id,0), COALESCE(clan_type,'') FROM members`)
	if err != nil {
		return nil
	}
	for rows.Next() {
		var id int64
		p := &person{}
		if rows.Scan(&id, &p.gender, &p.fatherID, &p.motherID, &p.fosterID, &p.clanType) == nil {
			byID[id] = p
		}
	}
	rows.Close()
	adopted := map[int64]bool{}
	if arows, aerr := db.Query(`SELECT DISTINCT member_id FROM member_adoptions WHERE COALESCE(father_id,0) > 0`); aerr == nil {
		for arows.Next() {
			var mid int64
			if arows.Scan(&mid) == nil {
				adopted[mid] = true
			}
		}
		arows.Close()
	}
	// 配偶互链：member_id 名下记录 linked 指向对方
	spouseLink := map[int64][]int64{} // 记录所属成员 -> linked 指向的成员
	if srows, serr := db.Query(`SELECT member_id, linked_member_id FROM spouses WHERE COALESCE(linked_member_id,0) > 0`); serr == nil {
		for srows.Next() {
			var mid, linked int64
			if srows.Scan(&mid, &linked) == nil {
				spouseLink[mid] = append(spouseLink[mid], linked)
			}
		}
		srows.Close()
	}
	childMothers := map[int64]map[int64]int{}
	for _, c := range byID {
		if c.fatherID <= 0 || c.motherID <= 0 || c.fatherID == c.motherID {
			continue
		}
		if w := byID[c.motherID]; w == nil || w.gender != 2 {
			continue
		}
		if childMothers[c.fatherID] == nil {
			childMothers[c.fatherID] = map[int64]int{}
		}
		childMothers[c.fatherID][c.motherID]++
	}
	out := map[int64]ruzhuiHangInfo{}
	for id, m := range byID {
		if m.gender != 1 || m.fatherID != 0 || m.fosterID > 0 || adopted[id] {
			continue
		}
		marked := isRuzhuiClanType(m.clanType)
		wifeID, bestN := int64(0), -1
		for wid, n := range childMothers[id] {
			if n > bestN || (n == bestN && (wifeID == 0 || wid < wifeID)) {
				wifeID, bestN = wid, n
			}
		}
		if wifeID == 0 && marked {
			for _, linked := range spouseLink[id] {
				if w := byID[linked]; w != nil && w.gender == 2 {
					wifeID = linked
					break
				}
			}
			if wifeID == 0 {
				for owner, links := range spouseLink {
					if w := byID[owner]; w == nil || w.gender != 2 {
						continue
					}
					for _, linked := range links {
						if linked == id {
							wifeID = owner
							break
						}
					}
					if wifeID > 0 {
						break
					}
				}
			}
		}
		if wifeID == 0 {
			continue
		}
		wife := byID[wifeID]
		if wife == nil || wife.fatherID <= 0 || wife.fatherID == id {
			continue
		}
		if _, ok := byID[wife.fatherID]; !ok {
			continue
		}
		out[id] = ruzhuiHangInfo{WifeID: wifeID, FatherInLawID: wife.fatherID, Suspect: !marked}
	}
	return out
}
