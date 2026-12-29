package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestMarkDeceasedAndOldestLiving(t *testing.T) {
	h, database := newGenerationTestEnv(t)
	database.Exec(`ALTER TABLE member_adoptions ADD COLUMN mother_spouse_id INTEGER DEFAULT 0`)
	database.Exec(`ALTER TABLE spouses ADD COLUMN linked_member_id INTEGER DEFAULT 0`)
	// 虚构数据：18世敬字辈在世两人（最高辈），17世一人只有 death_lunar（应判已故），
	// 19世一人具体卒年，20世子辈（生父18世、生母配偶记录、嗣父19世+嗣母配偶记录）
	mustExec(t, database, `INSERT INTO members (id, generation, generation_word, surname, given_name, name, gender, father_id, mother_spouse_id, record_type, clan_type, death_lunar, death_gregorian) VALUES
		(1, 17, '心', '某', '祖甲', '某祖甲', 1, 0, 0, '内纪', '本生', '农历卒', ''),
		(2, 18, '敬', '某', '父甲', '某父甲', 1, 1, 0, '内纪', '本生', '', ''),
		(3, 18, '敬', '某', '叔甲', '某叔甲', 1, 1, 0, '内纪', '本生', '', ''),
		(4, 19, '纯', '某', '嗣父甲', '某嗣父甲', 1, 2, 0, '内纪', '本生', '', '2001'),
		(5, 20, '良', '某', '子甲', '某子甲', 1, 2, 11, '内纪', '嗣子', '', '')`)
	mustExec(t, database, `INSERT INTO spouses (id, member_id, surname, name, type) VALUES
		(11, 2, '王', '王氏', '正配'),
		(12, 4, '李', '李氏', '正配')`)
	mustExec(t, database, `INSERT INTO member_adoptions (member_id, father_id, mother_spouse_id, kind) VALUES (5, 4, 12, '嗣父')`)

	// 看板：在世最高辈分 = 18世敬字辈，两人；17世只有农历卒年不算在世
	w := callHandler(h.Stats, httptest.NewRequest(http.MethodGet, "/api/members/stats", nil))
	var stats map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &stats); err != nil {
		t.Fatalf("stats 解析失败: %v %s", err, w.Body.String())
	}
	if stats["oldest_living_generation"].(float64) != 18 {
		t.Fatalf("oldest_living_generation=%v want 18", stats["oldest_living_generation"])
	}
	members := stats["oldest_living_members"].([]interface{})
	if len(members) != 2 {
		t.Fatalf("oldest members=%v want 2人", members)
	}
	words := stats["oldest_living_words"].([]interface{})
	if len(words) != 1 || words[0] != "敬" {
		t.Fatalf("oldest words=%v want [敬]", words)
	}

	era := func(table string, id int64) string {
		var e string
		database.QueryRow(`SELECT COALESCE(death_era,'') FROM `+table+` WHERE id=?`, id).Scan(&e)
		return e
	}

	// 先辈 dry-run：不落库；计数含生父2、生母配偶11、嗣父4(已故跳过)、嗣母配偶12、祖父1(已故跳过)
	body := bytes.NewBufferString(`{"dry_run":true}`)
	w = callHandlerWithParams(h.MarkAncestorsDeceased, httptest.NewRequest(http.MethodPost, "/x", body), gin.Params{{Key: "id", Value: "5"}})
	var res markResult
	json.Unmarshal(w.Body.Bytes(), &res)
	if res.MembersUpdated != 1 || res.SpousesUpdated != 2 || res.Skipped != 2 {
		t.Fatalf("ancestors dry-run=%+v want members1 spouses2 skipped2", res)
	}
	if era("members", 2) != "" || era("spouses", 11) != "" {
		t.Fatalf("dry-run 不应落库")
	}
	// 先辈实执行
	body = bytes.NewBufferString(`{"dry_run":false}`)
	w = callHandlerWithParams(h.MarkAncestorsDeceased, httptest.NewRequest(http.MethodPost, "/x", body), gin.Params{{Key: "id", Value: "5"}})
	json.Unmarshal(w.Body.Bytes(), &res)
	if era("members", 2) != "已故" || era("spouses", 11) != "已故" || era("spouses", 12) != "已故" {
		t.Fatalf("先辈未设已故: 父=%q 母=%q 嗣母=%q", era("members", 2), era("spouses", 11), era("spouses", 12))
	}
	// 具体卒年保留不覆盖
	var greg string
	database.QueryRow(`SELECT death_gregorian FROM members WHERE id=4`).Scan(&greg)
	if greg != "2001" || era("members", 4) != "" {
		t.Fatalf("具体卒年被覆盖: greg=%q era=%q", greg, era("members", 4))
	}
	// 本人不受先辈操作影响
	if era("members", 5) != "" {
		t.Fatalf("本人不应被先辈操作设置")
	}

	// 世代批量：19世之前（<19）只剩叔甲(18)可设，19世嗣父不含
	body = bytes.NewBufferString(`{"generation":19,"dry_run":true}`)
	w = callHandler(h.MarkDeceasedBeforeGeneration, httptest.NewRequest(http.MethodPost, "/x", body))
	var batch map[string]interface{}
	json.Unmarshal(w.Body.Bytes(), &batch)
	if batch["members_updated"].(float64) != 1 {
		t.Fatalf("batch dry=%v want members_updated=1（仅叔甲）", batch)
	}
	body = bytes.NewBufferString(`{"generation":19,"dry_run":false}`)
	callHandler(h.MarkDeceasedBeforeGeneration, httptest.NewRequest(http.MethodPost, "/x", body))
	if era("members", 3) != "已故" {
		t.Fatalf("叔甲未设已故")
	}
	// 单人设置 + 重复设置跳过
	w = callHandlerWithParams(h.MarkMemberDeceased, httptest.NewRequest(http.MethodPost, "/x", nil), gin.Params{{Key: "id", Value: "5"}})
	json.Unmarshal(w.Body.Bytes(), &res)
	if res.Updated != 1 || era("members", 5) != "已故" {
		t.Fatalf("单人设置失败 res=%+v era=%q", res, era("members", 5))
	}
	w = callHandlerWithParams(h.MarkMemberDeceased, httptest.NewRequest(http.MethodPost, "/x", nil), gin.Params{{Key: "id", Value: "5"}})
	json.Unmarshal(w.Body.Bytes(), &res)
	if res.Updated != 0 || res.Skipped != 1 {
		t.Fatalf("重复设置应跳过 res=%+v", res)
	}
}

// 撤销已故：标记型可撤销恢复在世（一人两记录同步），具体卒年/失考标记不直接清
func TestUnmarkDeceased(t *testing.T) {
	h, database := newGenerationTestEnv(t)
	database.Exec(`ALTER TABLE member_adoptions ADD COLUMN mother_spouse_id INTEGER DEFAULT 0`)
	database.Exec(`ALTER TABLE spouses ADD COLUMN linked_member_id INTEGER DEFAULT 0`)
	mustExec(t, database, `INSERT INTO members (id, generation, surname, given_name, name, gender, record_type, clan_type, death_era, death_gregorian) VALUES
		(1, 20, '某', '甲', '某甲', 1, '内纪', '本生', '已故', ''),
		(2, 20, '某', '乙', '某乙', 2, '内纪', '本生', '', '2020'),
		(3, 20, '某', '丙', '某丙', 1, '内纪', '本生', '失考', '')`)
	// 某甲同时是某乙的配偶记录（linked），两记录都是标记型已故
	mustExec(t, database, `INSERT INTO spouses (id, member_id, surname, name, type, linked_member_id, death_era) VALUES
		(11, 2, '某', '某甲', '正配', 1, '已故'),
		(12, 1, '王', '王氏', '正配', 0, '已故')`)
	era := func(table string, id int64) string {
		var e string
		database.QueryRow(`SELECT COALESCE(death_era,'') FROM `+table+` WHERE id=?`, id).Scan(&e)
		return e
	}
	// 撤销成员某甲：成员+linked配偶记录同步清，王氏配偶记录不受影响
	w := callHandlerWithParams(h.UnmarkMemberDeceased, httptest.NewRequest(http.MethodPost, "/x", nil), gin.Params{{Key: "id", Value: "1"}})
	var res markResult
	json.Unmarshal(w.Body.Bytes(), &res)
	if res.Updated != 2 || era("members", 1) != "" || era("spouses", 11) != "" || era("spouses", 12) != "已故" {
		t.Fatalf("撤销同步失败 res=%+v m1=%q s11=%q s12=%q", res, era("members", 1), era("spouses", 11), era("spouses", 12))
	}
	// 具体卒年不直接清
	w = callHandlerWithParams(h.UnmarkMemberDeceased, httptest.NewRequest(http.MethodPost, "/x", nil), gin.Params{{Key: "id", Value: "2"}})
	json.Unmarshal(w.Body.Bytes(), &res)
	if res.Updated != 0 || res.Skipped < 1 {
		t.Fatalf("具体卒年不应撤销 res=%+v", res)
	}
	var greg string
	database.QueryRow(`SELECT COALESCE(death_gregorian,'') FROM members WHERE id=2`).Scan(&greg)
	if greg != "2020" {
		t.Fatalf("具体卒年被清 greg=%q", greg)
	}
	// 失考标记不直接清
	w = callHandlerWithParams(h.UnmarkMemberDeceased, httptest.NewRequest(http.MethodPost, "/x", nil), gin.Params{{Key: "id", Value: "3"}})
	json.Unmarshal(w.Body.Bytes(), &res)
	if res.Updated != 0 || era("members", 3) != "失考" {
		t.Fatalf("失考不应撤销 res=%+v era=%q", res, era("members", 3))
	}
	// 配偶端点撤销王氏
	sh := &SpouseHandler{DB: database}
	w = callHandlerWithParams(sh.UnmarkSpouseDeceased, httptest.NewRequest(http.MethodPost, "/x", nil), gin.Params{{Key: "id", Value: "12"}})
	json.Unmarshal(w.Body.Bytes(), &res)
	if res.Updated != 1 || era("spouses", 12) != "" {
		t.Fatalf("配偶撤销失败 res=%+v era=%q", res, era("spouses", 12))
	}
}
