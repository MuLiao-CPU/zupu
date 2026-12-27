package db

import (
	"database/sql"
	"testing"

	_ "github.com/mattn/go-sqlite3"
)

// 单配偶家庭子女回填生母配偶记录；多配偶不硬分；已记生母不动；幂等。
func TestBackfillChildMotherSpouse(t *testing.T) {
	database, err := sql.Open("sqlite3", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	for _, q := range []string{
		`CREATE TABLE members (id INTEGER PRIMARY KEY, name TEXT, gender INTEGER DEFAULT 0,
			father_id INTEGER DEFAULT 0, mother_id INTEGER DEFAULT 0,
			mother_spouse_id INTEGER DEFAULT 0)`,
		`CREATE TABLE spouses (id INTEGER PRIMARY KEY, member_id INTEGER, name TEXT)`,
		// 100 单配偶（王氏 1001）；200 双配偶（李氏 2001/赵氏 2002）；300 无配偶
		`INSERT INTO members (id, name, gender) VALUES
			(100,'张甲',1),(200,'张乙',1),(300,'张丙',1),(400,'张女',2)`,
		`INSERT INTO spouses (id, member_id, name) VALUES
			(1001,100,'王氏'),(2001,200,'李氏'),(2002,200,'赵氏')`,
		`INSERT INTO members (id, name, gender, father_id, mother_id, mother_spouse_id) VALUES
			(101,'张子一',1,100,0,0),
			(102,'张子二',2,100,0,0),
			(103,'张子三',1,100,400,0),
			(104,'张子四',1,100,0,9999),
			(201,'张子五',1,200,0,0),
			(202,'张子六',1,200,0,2002),
			(301,'张子七',1,300,0,0)`,
	} {
		if _, err := database.Exec(q); err != nil {
			t.Fatalf("建表/种子失败: %v\n%s", err, q)
		}
	}

	if n := BackfillChildMotherSpouse(database); n != 2 {
		t.Fatalf("回填条数 = %d，期望 2（仅单配偶家庭未记生母的 101/102）", n)
	}
	want := map[int]int64{
		101: 1001, 102: 1001, // 单配偶 → 归王氏
		103: 0,    // 已记生母成员，不动
		104: 9999, // 已记生母配偶记录，不覆盖
		201: 0,    // 双配偶未记生母，不硬分
		202: 2002, // 双配偶已明确归赵氏，不动
		301: 0,    // 父亲无配偶记录，无从归
	}
	for id, w := range want {
		var got int64
		if err := database.QueryRow(
			`SELECT COALESCE(mother_spouse_id,0) FROM members WHERE id=?`, id).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != w {
			t.Errorf("member %d mother_spouse_id = %d，期望 %d", id, got, w)
		}
	}
	// 幂等
	if n := BackfillChildMotherSpouse(database); n != 0 {
		t.Errorf("二次回填 = %d，期望 0（幂等）", n)
	}
}
