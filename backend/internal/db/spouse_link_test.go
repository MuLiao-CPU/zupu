package db

import (
	"database/sql"
	"testing"

	"familytree/internal/config"

	_ "github.com/mattn/go-sqlite3"
)

// 配偶↔成员关联回填（启动迁移）：互为对方配偶记录 / 子女父母互证才认定，
// 同名无互证、多候选都不误合并；脏关联清零重配；幂等。
func TestBackfillSpouseLinkedMembers(t *testing.T) {
	database, err := sql.Open("sqlite3", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	for _, q := range []string{
		`CREATE TABLE members (id INTEGER PRIMARY KEY, name TEXT, surname TEXT, given_name TEXT,
			father_id INTEGER DEFAULT 0, mother_id INTEGER DEFAULT 0)`,
		`CREATE TABLE spouses (id INTEGER PRIMARY KEY, member_id INTEGER, name TEXT,
			surname TEXT, given_name TEXT, linked_member_id INTEGER DEFAULT 0)`,
		// 秀英(399) / 建军(400) 互为成员，互为对方配偶记录（361/362），子女 401
		`INSERT INTO members (id, name, surname, given_name, father_id, mother_id) VALUES
			(399,'张秀英','张','秀英',0,0),(400,'张建军','张','建军',0,0),
			(401,'张子','张','子',400,399),
			(510,'李夫','李','夫',0,0),(610,'张同名','张','同名',0,0),
			(520,'李双夫','李','双夫',0,0),(620,'王双','王','双',0,0),(621,'王双','王','双',0,0),
			(530,'赵夫','赵','夫',0,0),(630,'钱妻','钱','妻',0,0),
			(631,'赵子','赵','子',530,630),
			(540,'孙夫','孙','夫',0,0)`,
		`INSERT INTO spouses (id, member_id, name, surname, given_name, linked_member_id) VALUES
			(361,399,'张建军','张','建军',0),
			(362,400,'张秀英','张','秀英',0),
			(511,510,'张同名','张','同名',0),
			(521,520,'王双','王','双',0),
			(522,620,'李双夫','李','双夫',0),
			(523,621,'李双夫','李','双夫',0),
			(531,530,'钱妻','钱','妻',0),
			(541,540,'王小花','王','小花',9999)`,
	} {
		if _, err := database.Exec(q); err != nil {
			t.Fatalf("建表/种子失败: %v\n%s", err, q)
		}
	}

	// 361↔400、362↔399（互指+子女互证）、531↔630（仅子女互证）、
	// 522/523→520（配偶姓名李双夫候选唯一，且 520 名下配偶姓名=王双
	// 与所属成员同名，互指成立）共 5 条。
	// 541 脏关联 9999 清零后无候选 → 保持 0。
	if n := BackfillSpouseLinkedMembers(database); n != 5 {
		t.Fatalf("回填条数 = %d，期望 5", n)
	}
	want := map[int]int64{
		361: 400, 362: 399, // 互为配偶+成员
		511: 0,             // 同名成员存在但无互证，不误合并
		521: 0,             // 两个同名候选都互证，不唯一，不认定
		522: 520, 523: 520, // 各自候选唯一+互指成立
		531: 630, // 子女父母互证
		541: 0,   // 脏关联已清零
	}
	for id, w := range want {
		var got int64
		if err := database.QueryRow(`SELECT linked_member_id FROM spouses WHERE id=?`, id).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != w {
			t.Errorf("spouse %d linked_member_id = %d，期望 %d", id, got, w)
		}
	}
	// 幂等：再跑一遍无新增、结果不变
	if n := BackfillSpouseLinkedMembers(database); n != 0 {
		t.Fatalf("二次回填应为 0，实际 %d", n)
	}
	var got int64
	if err := database.QueryRow(`SELECT linked_member_id FROM spouses WHERE id=361`).Scan(&got); err != nil || got != 400 {
		t.Fatalf("二次回填后 361 关联 = %d, err=%v，期望 400", got, err)
	}
}

// 启动迁移接线：存量库（配偶记录无关联）重新 Init 后自动回填，
// 同名无互证保持 0；再次 Init 幂等不变。
func TestStartupMigrationBackfillsSpouseLink(t *testing.T) {
	cfg := &config.Config{DataDir: t.TempDir(), AdminUser: "admin", AdminPass: "pass"}
	database, err := Init(cfg)
	if err != nil {
		t.Fatalf("首次 Init 失败: %v", err)
	}
	for _, q := range []string{
		`INSERT INTO members (id, generation, surname, given_name, name, gender) VALUES
			(399,20,'张','秀英','张秀英',2),(400,20,'张','建军','张建军',1),
			(510,20,'李','夫','李夫',1),(610,20,'张','同名','张同名',2)`,
		`INSERT INTO spouses (id, member_id, surname, given_name, name, type) VALUES
			(361,399,'张','建军','张建军','正配'),
			(362,400,'张','秀英','张秀英','正配'),
			(511,510,'张','同名','张同名','正配')`,
	} {
		if _, err := database.Exec(q); err != nil {
			t.Fatalf("种子失败: %v", err)
		}
	}
	database.Close()

	for round := 0; round < 2; round++ {
		database, err = Init(cfg)
		if err != nil {
			t.Fatalf("第 %d 次重启 Init 失败: %v", round+1, err)
		}
		want := map[int]int64{361: 400, 362: 399, 511: 0}
		for id, w := range want {
			var got int64
			if err := database.QueryRow(`SELECT COALESCE(linked_member_id,0) FROM spouses WHERE id=?`, id).Scan(&got); err != nil {
				t.Fatal(err)
			}
			if got != w {
				t.Errorf("重启%d spouse %d linked_member_id = %d，期望 %d", round+1, id, got, w)
			}
		}
		database.Close()
	}
}
