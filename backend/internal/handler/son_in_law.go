package handler

import (
	"database/sql"
	"strings"
)

// 女儿配偶的「入赘 / 女婿」标记（spouses.son_in_law_type）口径：
//
//	""    = 未标（老数据一律为空 → 显示时按「女婿」兜底，不显示正配/继配）
//	"入赘" = 入赘（招婿进门，承岳父一门）
//	"女婿" = 女婿（非入赘，普通嫁女）
//
// 只对「本人是女性成员（女儿）」的配偶有意义：男性成员（儿子）的配偶是正常娶妻，
// 写入时一律归一为 ""（由 spouseSonInLawType 按所属成员性别兜底）。
//
// 注意：这与「成员 + members.clan_type=入赘」那套并存、互不覆盖 ——
// 那套是「把女婿当成员建，并在宗法里标入赘」；这套是「女儿配偶走 spouses 流程，另标一下」。
// 两者都只影响显示（标签/谱书用字），不改挂树规则、不改库里的父母字段。
const (
	SonInLawRuzhui = "入赘"
	SonInLawNvxu   = "女婿"
)

// normalizeSonInLawType 归一标记：只认 入赘 / 女婿（含繁体、赘婿等别名）；其余（含老数据空、未知值）→ ""。
func normalizeSonInLawType(v string) string {
	s := strings.TrimSpace(v)
	switch s {
	case "":
		return ""
	case "女婿", "女壻", "非入赘", "非入贅", "歸婿", "归婿":
		return SonInLawNvxu
	}
	// 兼容「入赘某氏」「赘婿」「招赘」等写法：含赘/贅即算入赘；含婿/壻即算女婿
	if strings.ContainsAny(s, "赘贅贄") {
		return SonInLawRuzhui
	}
	if strings.ContainsAny(s, "婿壻") {
		return SonInLawNvxu
	}
	return ""
}

// spouseDisplayType 配偶的显示名分：
//   - 女性成员（女儿，ownerGender=2）的配偶 → 「入赘」/「女婿」（未标 → 女婿），
//     一律不显示「正配 / 继配 / 侧室」；
//   - 男性成员（儿子）/未知 → 原 type（调用方自行兜底空值）。
//
// 老库里的女儿配偶 type 可能是 正配/继配，不批量改库，显示时统一按本函数覆盖。
func spouseDisplayType(typ, sonInLawType string, ownerGender int) string {
	if ownerGender == 2 {
		if normalizeSonInLawType(sonInLawType) == SonInLawRuzhui {
			return SonInLawRuzhui
		}
		return SonInLawNvxu
	}
	return typ
}

// spouseTypeForOwner 女儿（女性成员）的配偶名分固定为「正配」；
// 其它（男性/未知性别）保持原值（前端对儿子仍按 正配/继配/侧室 录入）。
func spouseTypeForOwner(db *sql.DB, memberID int64, typ string) string {
	if g, ok := spouseOwnerGender(db, memberID); ok && g == 2 {
		return "正配"
	}
	return typ
}

// spouseOwnerGenderTx 事务内读配偶所属成员性别（避免事务持有写锁时另开连接读库）。
func spouseOwnerGenderTx(tx *sql.Tx, memberID int64) (int, bool) {
	if tx == nil || memberID <= 0 {
		return 0, false
	}
	var g int
	if err := tx.QueryRow(`SELECT gender FROM members WHERE id = ?`, memberID).Scan(&g); err != nil {
		return 0, false
	}
	return g, true
}

// normalizeDaughterSpouseTypesTx 在保存女儿（女性成员）的某位配偶时，
// 把她名下所有配偶的 type 一并在同一事务里归一为「正配」：
//   - 不做启动迁移/全库批量改库（未编辑过的老数据原样保留，显示层仍按 spouseDisplayType 覆盖）；
//   - 只针对本次保存所属成员，保证 名分固定 + 婚次 1..N 排序不因老数据 继配 而错位。
func normalizeDaughterSpouseTypesTx(tx *sql.Tx, memberID int64) error {
	if tx == nil || memberID <= 0 {
		return nil
	}
	if g, ok := spouseOwnerGenderTx(tx, memberID); !ok || g != 2 {
		return nil
	}
	_, err := tx.Exec(`UPDATE spouses SET type='正配' WHERE member_id=? AND COALESCE(type,'')<>'正配'`, memberID)
	return err
}

// spouseSonInLawType 按「所属成员性别」归一女儿配偶标记：
//   - 所属成员不是女性（儿子/未知性别）→ 恒为 ""（不显示、不落库）；
//   - 所属成员是女性（女儿）→ 只保留 入赘 / 女婿 / ""。
//
// 查不到成员（极老数据 / 单测里的最小表）时按「不标」处理，不报错、不阻断保存。
func spouseSonInLawType(db *sql.DB, memberID int64, v string) string {
	t := normalizeSonInLawType(v)
	if t == "" || db == nil || memberID <= 0 {
		return ""
	}
	if g, ok := spouseOwnerGender(db, memberID); ok && g != 2 {
		return ""
	}
	return t
}

// spouseOwnerGender 读配偶所属成员的性别（1=男 2=女）；读不到/无 members 表时 ok=false。
func spouseOwnerGender(db *sql.DB, memberID int64) (int, bool) {
	if db == nil || memberID <= 0 {
		return 0, false
	}
	var g int
	if err := db.QueryRow(`SELECT gender FROM members WHERE id = ?`, memberID).Scan(&g); err != nil {
		return 0, false
	}
	return g, true
}
