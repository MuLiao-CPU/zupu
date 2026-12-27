package handler

import "testing"

// 嗣父/养父导入同名消歧：「姓名（其父姓名）」按姓名+生父姓名唯一匹配存 father_id；
// 不带括号且同名多人仍存文本；唯一同名照旧直接挂。
func TestParseImportAdoptionsDisambiguate(t *testing.T) {
	_, database := newGenerationTestEnv(t)
	mustExec(t, database, `INSERT INTO members (id, generation, surname, given_name, name, gender, father_id, record_type, clan_type) VALUES
		(1, 17, '张', '辉明', '张辉明', 1, 0, '内纪', '本生'),
		(2, 17, '张', '辉义', '张辉义', 1, 0, '内纪', '本生'),
		(3, 18, '张', '心德', '张心德', 1, 1, '内纪', '本生'),
		(4, 18, '张', '心德', '张心德', 1, 2, '内纪', '本生'),
		(5, 18, '张', '心恭', '张心恭', 1, 1, '内纪', '本生')`)
	h := &MemberIOHandler{DB: database}

	cases := []struct {
		raw      string
		wantID   int64
		wantText string
	}{
		{"张心恭", 5, ""},      // 唯一同名
		{"张心德", 0, "张心德"},   // 同名多人、无消歧 → 文本
		{"张心德（张辉明）", 3, ""}, // 按其父姓名消歧
		{"张心德（张辉义）", 4, ""},
		{"张心德(2)", 4, ""},       // 括号内写其父 ID
		{"张心德（张不存在）", 0, "张心德"}, // 消歧匹配不到 → 文本（只存姓名）
		{"谱外某人", 0, "谱外某人"},
	}
	for _, c := range cases {
		out := h.parseImportAdoptions(c.raw, "嗣父")
		if len(out) != 1 {
			t.Fatalf("parseImportAdoptions(%q) 返回 %d 条", c.raw, len(out))
		}
		if out[0].FatherID != c.wantID || out[0].FatherText != c.wantText || out[0].Kind != "嗣父" {
			t.Errorf("parseImportAdoptions(%q) = %+v, want FatherID=%d FatherText=%q",
				c.raw, out[0], c.wantID, c.wantText)
		}
	}
	// 多人分隔 + 消歧混写
	out := h.parseImportAdoptions("张心德（张辉明）、张心恭", "养父")
	if len(out) != 2 || out[0].FatherID != 3 || out[1].FatherID != 5 {
		t.Errorf("多人消歧解析 = %+v", out)
	}
}
