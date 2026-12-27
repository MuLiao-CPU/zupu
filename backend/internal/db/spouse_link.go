package db

import (
	"database/sql"
	"strings"
)

// 配偶记录 ↔ 族内成员记录关联（spouses.linked_member_id）：
// 同一个人可能既有配偶记录（spouses 行，导入配偶列时只建姓名）又有成员
// 记录（members 行，如上门女婿、族内女儿），此前两表之间没有关联字段，
// 配偶页只能看到空字段、子女也查不到。linked_member_id 指向本人成员记录。
//
// 认定口径（防同名误合并）：候选成员姓名与配偶姓名一致，且必须互证——
// 候选成员名下有配偶记录姓名 = 所属成员姓名（互为对方的配偶记录），或
// 存在子女其父母一方是所属成员、另一方是候选成员（father_id/mother_id
// 组合）。只有一个候选通过互证才认定；多个通过或无互证都不认定。
//
// 本文件是该规则的唯一实现：启动迁移、导入收尾、手动新增配偶、配偶详情
// 自愈回写都复用它，避免各处口径漂移。

// SpouseLinkQuerier *sql.DB 与 *sql.Tx 的公共子集（导入事务内也能回填）
type SpouseLinkQuerier interface {
	Query(query string, args ...interface{}) (*sql.Rows, error)
	Exec(query string, args ...interface{}) (sql.Result, error)
}

// spouseLinkData 一次加载的匹配快照（成员/配偶/子女父母对），内存匹配，
// 避免逐条配偶反复查库。
type spouseLinkData struct {
	memberName          map[int64]string          // 成员 id → 姓名
	membersByName       map[string][]int64        // 姓名 → 成员 id 列表
	spouseNamesByMember map[int64]map[string]bool // 成员 id → 其名下配偶姓名集合
	parentPairs         map[[2]int64]bool         // 子女父母对（小 id 在前）
	spouses             []spouseLinkRow           // 全部配偶记录
}

type spouseLinkRow struct {
	id       int64
	memberID int64
	name     string
	linkedID int64
}

func linkPersonName(name, surname, givenName string) string {
	if n := strings.TrimSpace(name); n != "" {
		return n
	}
	return strings.TrimSpace(surname + givenName)
}

func loadSpouseLinkData(q SpouseLinkQuerier) (*spouseLinkData, error) {
	d := &spouseLinkData{
		memberName:          map[int64]string{},
		membersByName:       map[string][]int64{},
		spouseNamesByMember: map[int64]map[string]bool{},
		parentPairs:         map[[2]int64]bool{},
	}
	rows, err := q.Query(`SELECT id, COALESCE(name,''), COALESCE(surname,''), COALESCE(given_name,''),
		COALESCE(father_id,0), COALESCE(mother_id,0) FROM members`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id, fatherID, motherID int64
		var name, surname, givenName string
		if err := rows.Scan(&id, &name, &surname, &givenName, &fatherID, &motherID); err != nil {
			rows.Close()
			return nil, err
		}
		full := linkPersonName(name, surname, givenName)
		d.memberName[id] = full
		if full != "" {
			d.membersByName[full] = append(d.membersByName[full], id)
		}
		if fatherID > 0 && motherID > 0 && fatherID != motherID {
			a, b := fatherID, motherID
			if a > b {
				a, b = b, a
			}
			d.parentPairs[[2]int64{a, b}] = true
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	srows, err := q.Query(`SELECT id, member_id, COALESCE(name,''), COALESCE(surname,''),
		COALESCE(given_name,''), COALESCE(linked_member_id,0) FROM spouses`)
	if err != nil {
		return nil, err
	}
	defer srows.Close()
	for srows.Next() {
		var r spouseLinkRow
		var surname, givenName string
		if err := srows.Scan(&r.id, &r.memberID, &r.name, &surname, &givenName, &r.linkedID); err != nil {
			return nil, err
		}
		r.name = linkPersonName(r.name, surname, givenName)
		d.spouses = append(d.spouses, r)
		if r.name != "" {
			if d.spouseNamesByMember[r.memberID] == nil {
				d.spouseNamesByMember[r.memberID] = map[string]bool{}
			}
			d.spouseNamesByMember[r.memberID][r.name] = true
		}
	}
	return d, srows.Err()
}

// match 按互证规则为一条配偶记录找关联成员；未认定返回 0。
func (d *spouseLinkData) match(ownerID int64, spouseName string) int64 {
	ownerName := d.memberName[ownerID]
	if ownerID == 0 || ownerName == "" || spouseName == "" {
		return 0
	}
	var verified []int64
	for _, candID := range d.membersByName[spouseName] {
		if candID == ownerID {
			continue
		}
		// 互证一：候选成员名下有配偶记录姓名 = 所属成员姓名
		if d.spouseNamesByMember[candID][ownerName] {
			verified = append(verified, candID)
			continue
		}
		// 互证二：存在子女，父母为「所属成员 + 候选成员」组合
		a, b := ownerID, candID
		if a > b {
			a, b = b, a
		}
		if d.parentPairs[[2]int64{a, b}] {
			verified = append(verified, candID)
		}
	}
	// 只有一个候选通过互证才认定；多个同名都互证时无法区分，不误合并
	if len(verified) != 1 {
		return 0
	}
	return verified[0]
}

// MatchSpouseLinkedMember 为单条配偶（所属成员 ownerID、配偶姓名 spouseName）
// 按互证规则匹配关联成员 id；未认定返回 0。
func MatchSpouseLinkedMember(q SpouseLinkQuerier, ownerID int64, spouseName string) int64 {
	d, err := loadSpouseLinkData(q)
	if err != nil {
		return 0
	}
	return d.match(ownerID, strings.TrimSpace(spouseName))
}

// BackfillSpouseLinkedMembers 扫描全部配偶记录，按互证规则回填
// linked_member_id（幂等）：
//   - 已有关联且指向存在的成员（且不是所属成员本人）：不动；
//   - 关联指向已删除成员或所属成员本人（脏数据）：先清零再重新匹配；
//   - 无关联：唯一候选互证成立才写入，不唯一/无互证不动。
//
// 返回本次新写入关联的条数。启动迁移、导入收尾、新增配偶后都调用它，
// 存量数据与同批后建的成员都能自愈。
func BackfillSpouseLinkedMembers(q SpouseLinkQuerier) int {
	d, err := loadSpouseLinkData(q)
	if err != nil {
		return 0
	}
	n := 0
	for _, s := range d.spouses {
		if s.linkedID > 0 {
			if _, ok := d.memberName[s.linkedID]; ok && s.linkedID != s.memberID {
				continue // 已有关联且有效
			}
			// 脏关联（指向已删成员/本人）：清零后按规则重新匹配
			if _, err := q.Exec(`UPDATE spouses SET linked_member_id = 0 WHERE id = ?`, s.id); err != nil {
				continue
			}
		}
		if linked := d.match(s.memberID, s.name); linked > 0 {
			if _, err := q.Exec(`UPDATE spouses SET linked_member_id = ? WHERE id = ?`, linked, s.id); err == nil {
				n++
			}
		}
	}
	return n
}
