package db

// 子女 ↔ 生母配偶记录关联回填（members.mother_spouse_id）：
//
// 导入时生母列多为空（老谱只在父亲栏记配偶姓名，子女行不重复记生母），
// 子女只挂 father_id、mother_id/mother_spouse_id 皆空，配偶详情页按
// mother_spouse_id 查子女恒为空，谱外配偶页只剩一个名字。
//
// 归属口径（防误判）：
//   - 生父名下只有一位配偶记录、且子女未记生母 → 该配偶即生母，
//     回填 mother_spouse_id（单配偶家庭无歧义；牒记按生母分房、
//     GEDCOM 生母等下游一并受益）。
//   - 生父多位配偶（正配/继配/侧室）→ 不硬分，mother_spouse_id
//     保持空，配偶页单列「生母未记」子女由用户自行核定。
//   - 已记生母（mother_id 或 mother_spouse_id 有值）一律不动。
//
// 幂等：重复执行无副作用。启动迁移、成员导入收尾、GEDCOM 导入、
// 手动新增配偶后都调用，规则唯一实现在此。

// BackfillChildMotherSpouse 回填单配偶家庭子女的 mother_spouse_id，
// 返回回填条数。q 可为 *sql.DB 或 *sql.Tx（导入事务内）。
func BackfillChildMotherSpouse(q SpouseLinkQuerier) int {
	res, err := q.Exec(`UPDATE members
		SET mother_spouse_id = (SELECT s.id FROM spouses s WHERE s.member_id = members.father_id)
		WHERE COALESCE(mother_id, 0) = 0
		  AND COALESCE(mother_spouse_id, 0) = 0
		  AND COALESCE(father_id, 0) > 0
		  AND (SELECT COUNT(*) FROM spouses s2 WHERE s2.member_id = members.father_id) = 1
		  AND EXISTS (SELECT 1 FROM members f WHERE f.id = members.father_id
		              AND COALESCE(f.gender, 0) != 2)`)
	if err != nil {
		return 0
	}
	n, _ := res.RowsAffected()
	return int(n)
}
