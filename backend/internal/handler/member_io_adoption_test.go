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

// 导入落库回归：嗣父/养父关系必须写进 member_adoptions（此前只解析不落库）。
// 覆盖同批新增嗣父、同名消歧、生父未记义子；更新时没填过继列不覆盖、填了才替换。
func TestImportAdoptionsPersist(t *testing.T) {
	h, database := newIOTestEnv(t)
	csvText := "姓名,姓,名,世代,性别,生父姓名,生父之父姓名,嗣父,养父\n" +
		"张生父,张,生父,1,男,,,,\n" +
		"张承嗣父,张,承嗣父,1,男,,,,\n" +
		"张养父,张,养父,1,男,,,,\n" +
		"张祖甲,张,祖甲,1,男,,,,\n" +
		"张祖乙,张,祖乙,1,男,,,,\n" +
		"张继子,张,继子,2,男,张生父,,张承嗣父,\n" +
		"张义子,张,义子,2,男,,,,张养父\n" +
		"张同名父,张,同名父,2,男,张祖甲,,,\n" +
		"张同名父,张,同名父,2,男,张祖乙,,,\n" +
		"张消歧子,张,消歧子,2,男,张生父,,张同名父（张祖乙）,\n"
	w := importCSV(t, h, csvText, nil)
	if w.Code != 200 {
		t.Fatalf("导入失败 %d: %s", w.Code, w.Body.String())
	}
	adoptOf := func(name string) []Adoption {
		var id int64
		if err := database.QueryRow(`SELECT id FROM members WHERE name=?`, name).Scan(&id); err != nil {
			t.Fatalf("查 %s: %v", name, err)
		}
		return loadAdoptions(database, id)
	}
	idOf := func(name, father string) int64 {
		var id int64
		err := database.QueryRow(`SELECT m.id FROM members m LEFT JOIN members f ON f.id=m.father_id
			WHERE m.name=? AND COALESCE(f.name,'')=?`, name, father).Scan(&id)
		if err != nil {
			t.Fatalf("查 %s(父%s): %v", name, father, err)
		}
		return id
	}
	if got := adoptOf("张继子"); len(got) != 1 || got[0].FatherID != idOf("张承嗣父", "") || got[0].Kind != "嗣父" {
		t.Errorf("继子 adoptions = %+v", got)
	}
	if got := adoptOf("张义子"); len(got) != 1 || got[0].FatherID != idOf("张养父", "") || got[0].Kind != "养父" {
		t.Errorf("义子 adoptions = %+v", got)
	}
	if got := adoptOf("张消歧子"); len(got) != 1 || got[0].FatherID != idOf("张同名父", "张祖乙") {
		t.Errorf("消歧子 adoptions = %+v, want father_id=%d", got, idOf("张同名父", "张祖乙"))
	}
	// foster_father_id 回写
	var ff int64
	database.QueryRow(`SELECT foster_father_id FROM members WHERE name='张继子'`).Scan(&ff)
	if ff != idOf("张承嗣父", "") {
		t.Errorf("继子 foster_father_id=%d", ff)
	}

	// 更新导入没填过继列 → 保留；填了 → 替换
	// 无改动行会被判 skip（接口返回「没有任何行需要写入」），关系应原样保留
	_ = importCSV(t, h, "姓名,姓,名,世代,性别,生父姓名\n张继子,张,继子,2,男,张生父\n", nil)
	if got := adoptOf("张继子"); len(got) != 1 || got[0].FatherID != idOf("张承嗣父", "") {
		t.Errorf("没填过继列不应覆盖, got %+v", got)
	}
	w = importCSV(t, h, "姓名,姓,名,世代,性别,生父姓名,嗣父\n张继子,张,继子,2,男,张生父,张养父\n", nil)
	if w.Code != 200 {
		t.Fatalf("替换导入失败 %d: %s", w.Code, w.Body.String())
	}
	if got := adoptOf("张继子"); len(got) != 1 || got[0].FatherID != idOf("张养父", "") {
		t.Errorf("填了嗣父应替换, got %+v", got)
	}
}
