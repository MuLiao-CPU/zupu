package handler

import (
	"database/sql"
	"strings"

	dbpkg "familytree/internal/db"
)

// adoptFatherLabel / adoptMotherLabel 过继 kind → 父/母侧称呼。kind 现行只有
// 嗣父/养父/嗣祖，老数据/导入还有义父/继父等写法；显示通则养/义/嗣子女都进
// 子女栏，不能因 kind 写法不同就漏掉（嗣祖是祖辈承嗣，不进子女栏，调用处过滤）。
func adoptFatherLabel(kind string) string {
	switch strings.TrimSpace(kind) {
	case "养父", "养母":
		return "养父"
	case "义父", "义母":
		return "义父"
	case "继父", "继母":
		return "继父"
	default: // 嗣父/嗣母/空/其它过继写法
		return "嗣父"
	}
}

func adoptMotherLabel(kind string) string {
	switch adoptFatherLabel(kind) {
	case "养父":
		return "养母"
	case "义父":
		return "义母"
	case "继父":
		return "继母"
	default:
		return "嗣母"
	}
}

// 夫妻互链查询时拉取（不改个人数据）：
// 一对夫妻在库里可能有两条配偶记录（导入时双方配偶列各建一条），
// 也可能只有一条（只记在某方配偶列）。成员页配偶栏、子女栏、配偶页
// 子女都按双向关联拉取，关联成员按互证规则读时归一（不依赖回填）：
//   - spouse.member_id = 本人：对方是关联成员（或谱外配偶本人）
//   - 关联成员 = 本人：本人被记在对方配偶列，对方是 member_id
// 同一对方去重（优先 member_id=本人的记录，名分/婚次以它为准）。
//
// 性能注记：ResolveSpouseLinkedMembers 是一次全表读取+内存匹配，调用方
// 应一次算好 resolved 传下来（*WithLinks 版本），不要在循环里反复解析。

// partnerMemberIDsWithLinks 本人的配偶成员 id 集合（双向），使用已解析的关联表
func partnerMemberIDsWithLinks(db *sql.DB, id int64, resolved map[int64]int64) map[int64]bool {
	out := map[int64]bool{}
	rows, err := db.Query(`SELECT id, member_id FROM spouses`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var sid, owner int64
		if rows.Scan(&sid, &owner) != nil {
			continue
		}
		linked := resolved[sid]
		if owner == id && linked > 0 && linked != id {
			out[linked] = true
		}
		if linked == id && owner > 0 && owner != id {
			out[owner] = true
		}
	}
	return out
}

// partnerMemberIDs 本人的配偶成员 id 集合（双向）
func partnerMemberIDs(db *sql.DB, id int64) map[int64]bool {
	return partnerMemberIDsWithLinks(db, id, dbpkg.ResolveSpouseLinkedMembers(db))
}

// spousePersonsOfWithLinks 某成员的配偶「人」集合：键为成员 id（族内）或
// 负的配偶记录 id（谱外）。用于判断是否唯一配偶（推导嗣母/生母时
// 多配偶不硬分）。
func spousePersonsOfWithLinks(db *sql.DB, memberID int64, resolved map[int64]int64) map[int64]bool {
	out := map[int64]bool{}
	rows, err := db.Query(`SELECT id, member_id FROM spouses`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var sid, owner int64
		if rows.Scan(&sid, &owner) != nil {
			continue
		}
		linked := resolved[sid]
		if owner == memberID {
			if linked > 0 {
				out[linked] = true
			} else {
				out[-sid] = true
			}
		} else if linked == memberID {
			out[owner] = true
		}
	}
	return out
}

// spousePersonsOf 某成员的配偶「人」集合（双向）
func spousePersonsOf(db *sql.DB, memberID int64) map[int64]bool {
	return spousePersonsOfWithLinks(db, memberID, dbpkg.ResolveSpouseLinkedMembers(db))
}

// isSoleSpousePersonWithLinks 本人是否为对方的唯一配偶（人）
func isSoleSpousePersonWithLinks(db *sql.DB, selfID, partnerID int64, resolved map[int64]int64) bool {
	persons := spousePersonsOfWithLinks(db, partnerID, resolved)
	return len(persons) == 1 && persons[selfID]
}

// isSoleSpousePerson 本人是否为对方的唯一配偶（人）
func isSoleSpousePerson(db *sql.DB, selfID, partnerID int64) bool {
	return isSoleSpousePersonWithLinks(db, selfID, partnerID, dbpkg.ResolveSpouseLinkedMembers(db))
}

// soleSpouseOfWithLinks 某成员唯一配偶的显示信息（成员 id 或配偶记录 id + 姓名）；
// 非唯一/无配偶返回零值。双向记录去重后判定。
func soleSpouseOfWithLinks(db *sql.DB, memberID int64, resolved map[int64]int64) (personMemberID, spouseRecordID int64, name string) {
	persons := spousePersonsOfWithLinks(db, memberID, resolved)
	if len(persons) != 1 {
		return 0, 0, ""
	}
	for key := range persons {
		if key > 0 {
			return key, 0, memberDisplayName(db, key)
		}
		sid := -key
		var n, sn, gn string
		if db.QueryRow(`SELECT COALESCE(name,''), COALESCE(surname,''), COALESCE(given_name,'')
			FROM spouses WHERE id = ?`, sid).Scan(&n, &sn, &gn) == nil {
			return 0, sid, personName(n, sn, gn)
		}
	}
	return 0, 0, ""
}

// soleSpouseOf 某成员唯一配偶的显示信息（成员 id 或配偶记录 id + 姓名）
func soleSpouseOf(db *sql.DB, memberID int64) (personMemberID, spouseRecordID int64, name string) {
	return soleSpouseOfWithLinks(db, memberID, dbpkg.ResolveSpouseLinkedMembers(db))
}
