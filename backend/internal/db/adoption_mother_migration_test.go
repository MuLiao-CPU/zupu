package db

import (
	"testing"

	"familytree/internal/config"
)

// 嗣母脏数据修复（幂等、只迁确定的那类）：
//   - mother_id 是嗣父本人的配偶行 spouses.id、且不是女性成员 id → 挪到 mother_spouse_id；
//   - 不确定的行（指向无关男性成员的 mother_id）不迁；
//   - 重复启动（重复 migrate）结果不变。
func TestAdoptionMotherSpouseMigrationIdempotent(t *testing.T) {
	cfg := &config.Config{DataDir: t.TempDir(), AdminUser: "admin", AdminPass: "pass"}
	database, err := Init(cfg)
	if err != nil {
		t.Fatalf("初始化测试库失败: %v", err)
	}
	if _, err := database.Exec(`INSERT INTO members (id, generation, surname, given_name, name, gender, father_id, record_type, clan_type) VALUES
		(7, 20, '张', '大壮', '张大壮', 1, 0, '内纪', '本生'),
		(8, 20, '张', '无关', '张无关', 1, 0, '内纪', '本生'),
		(10, 20, '张', '老根', '张老根', 1, 0, '内纪', '本生'),
		(20, 21, '张', '小明', '张小明', 1, 0, '内纪', '养子'),
		(21, 21, '张', '小刚', '张小刚', 1, 0, '内纪', '养子')`); err != nil {
		t.Fatalf("造成员失败: %v", err)
	}
	if _, err := database.Exec(`INSERT INTO spouses (id, member_id, surname, given_name, name, type) VALUES (7, 10, '周', '', '周氏', '正配')`); err != nil {
		t.Fatalf("造配偶失败: %v", err)
	}
	// 确定脏行：mother_id=7 是嗣父老根的配偶行；不确定行：mother_id=8 是无关男性成员
	if _, err := database.Exec(`INSERT INTO member_adoptions (member_id, father_id, kind, mother_id) VALUES
		(20, 10, '养父', 7), (21, 10, '养父', 8)`); err != nil {
		t.Fatalf("造过继关系失败: %v", err)
	}
	_ = database.Close()

	check := func(stage string) {
		t.Helper()
		var motherID, motherSpouseID int64
		if err := database.QueryRow(`SELECT COALESCE(mother_id,0), COALESCE(mother_spouse_id,0) FROM member_adoptions WHERE member_id=20`).Scan(&motherID, &motherSpouseID); err != nil {
			t.Fatalf("%s 读确定行失败: %v", stage, err)
		}
		if motherID != 0 || motherSpouseID != 7 {
			t.Fatalf("%s 确定脏行应挪到 mother_spouse_id: mother_id=%d mother_spouse_id=%d", stage, motherID, motherSpouseID)
		}
		if err := database.QueryRow(`SELECT COALESCE(mother_id,0), COALESCE(mother_spouse_id,0) FROM member_adoptions WHERE member_id=21`).Scan(&motherID, &motherSpouseID); err != nil {
			t.Fatalf("%s 读不确定行失败: %v", stage, err)
		}
		if motherID != 8 || motherSpouseID != 0 {
			t.Fatalf("%s 不确定行不应迁移: mother_id=%d mother_spouse_id=%d", stage, motherID, motherSpouseID)
		}
	}

	for i, stage := range []string{"第一次 migrate", "第二次 migrate（幂等）", "第三次 migrate（幂等）"} {
		database, err = Init(cfg)
		if err != nil {
			t.Fatalf("第 %d 次 Init 失败: %v", i+1, err)
		}
		check(stage)
		_ = database.Close()
	}
}
