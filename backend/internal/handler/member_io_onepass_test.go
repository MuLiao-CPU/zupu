package handler

import (
	"net/http"
	"strings"
	"testing"
)

// 一份 CSV 一次导入：生母写生父的配偶姓名（同批父亲的「配偶」列里有）→ 导入后自动回填 mother_spouse_id。
func TestImportMotherSpouseSameBatch(t *testing.T) {
	h, database := newIOTestEnv(t)
	csvText := "姓名,姓,名,世代,性别,生父姓名,生母姓名,配偶,配偶类型\n" +
		"张父,张,父,1,男,,,周氏、李氏,正配、继配\n" +
		"张母,张,母,1,女,,,,\n" +
		"张子,张,子,2,男,张父,周氏,,\n" +
		"张女,张,女,2,女,张父,李氏,,\n" +
		"张母生,张,母生,2,男,张父,张母,,\n"
	pv := previewCSV(t, h, csvText)
	if !pv.OK || pv.Stats.Invalid != 0 {
		t.Fatalf("同批生母应能预览通过: ok=%v invalid=%d rows=%+v", pv.OK, pv.Stats.Invalid, pv.Rows)
	}
	if pv.Stats.Create != 5 {
		t.Fatalf("应新增 5 人，实际 %d", pv.Stats.Create)
	}
	if !strings.Contains(pv.AssociationSummary, "生母指向生父配偶") {
		t.Fatalf("预览应给出同批生母摘要，实际 %q", pv.AssociationSummary)
	}
	w := importCSV(t, h, csvText, map[string]string{"mode": "abort"})
	if w.Code != http.StatusOK {
		t.Fatalf("导入失败 %d: %s", w.Code, w.Body.String())
	}
	var fatherID int64
	if err := database.QueryRow(`SELECT id FROM members WHERE name='张父'`).Scan(&fatherID); err != nil {
		t.Fatal(err)
	}
	spouseID := func(name string) int64 {
		var id int64
		if err := database.QueryRow(`SELECT id FROM spouses WHERE member_id=? AND name=?`, fatherID, name).Scan(&id); err != nil {
			t.Fatalf("查配偶 %s: %v", name, err)
		}
		return id
	}
	childMother := func(name string) (mid, msid int64) {
		if err := database.QueryRow(`SELECT COALESCE(mother_id,0), COALESCE(mother_spouse_id,0) FROM members WHERE name=?`, name).Scan(&mid, &msid); err != nil {
			t.Fatalf("查 %s 生母: %v", name, err)
		}
		return
	}
	if mid, msid := childMother("张子"); mid != 0 || msid != spouseID("周氏") {
		t.Errorf("张子 生母应为父亲配偶周氏（%d），实际 mother_id=%d mother_spouse_id=%d", spouseID("周氏"), mid, msid)
	}
	if mid, msid := childMother("张女"); mid != 0 || msid != spouseID("李氏") {
		t.Errorf("张女 生母应为父亲配偶李氏（%d），实际 mother_id=%d mother_spouse_id=%d", spouseID("李氏"), mid, msid)
	}
	// 生母是本谱成员时仍优先按成员挂 mother_id
	var motherMemberID int64
	if err := database.QueryRow(`SELECT id FROM members WHERE name='张母'`).Scan(&motherMemberID); err != nil {
		t.Fatal(err)
	}
	if mid, msid := childMother("张母生"); mid != motherMemberID || msid != 0 {
		t.Errorf("张母生 生母应为成员张母（%d），实际 mother_id=%d mother_spouse_id=%d", motherMemberID, mid, msid)
	}

	// 更新：把张子的生母换成父亲的另一位配偶（同批生父已在库里也要能关联）
	upd := "姓名,生父姓名,生母姓名\n张子,张父,李氏\n"
	pv = previewCSV(t, h, upd)
	if !pv.OK || pv.Stats.Invalid != 0 || pv.Stats.Update != 1 {
		t.Fatalf("改生母预览异常: ok=%v invalid=%d update=%d rows=%+v", pv.OK, pv.Stats.Invalid, pv.Stats.Update, pv.Rows)
	}
	w = importCSV(t, h, upd, map[string]string{"mode": "abort"})
	if w.Code != http.StatusOK {
		t.Fatalf("改生母导入失败 %d: %s", w.Code, w.Body.String())
	}
	if mid, msid := childMother("张子"); mid != 0 || msid != spouseID("李氏") {
		t.Errorf("张子 生母应改为李氏（%d），实际 mother_id=%d mother_spouse_id=%d", spouseID("李氏"), mid, msid)
	}
}

// 「字辈派语」列：同文件一次导入写 generation_words；空库首次导入时成员字辈也能按派语检测。
func TestImportGenerationPoemColumn(t *testing.T) {
	h, database := newIOTestEnv(t)
	poem := "德泽绵长光耀宗邦诗书继世忠孝传家"
	csvText := "姓名,姓,名,世代,性别,字辈,字辈派语\n" +
		"李德,李,德,1,男,," + poem + "\n" +
		"李泽,李,泽,2,男,," + poem + "\n" +
		"李长,李,长,3,男,," + poem + "\n"
	pv := previewCSV(t, h, csvText)
	if !pv.OK || pv.Stats.Invalid != 0 {
		t.Fatalf("字辈派语列预览异常: ok=%v invalid=%d", pv.OK, pv.Stats.Invalid)
	}
	if len(pv.GenerationPoems) != 1 || pv.GenerationPoems[0].StartGeneration != 1 || len(pv.GenerationPoems[0].Chars) != 16 {
		t.Fatalf("预览应解析出 1 条 16 字派语（起始第1世），实际 %+v", pv.GenerationPoems)
	}
	if pv.GenerationPoems[0].Action != "add" || !strings.Contains(pv.GenerationPoemSummary, "总谱") {
		t.Fatalf("空库预览派语应为「将新增 总谱」，实际 %+v / %q", pv.GenerationPoems, pv.GenerationPoemSummary)
	}
	w := importCSV(t, h, csvText, map[string]string{"mode": "abort"})
	if w.Code != http.StatusOK {
		t.Fatalf("导入失败 %d: %s", w.Code, w.Body.String())
	}
	var poemDB, wordsDB string
	var start int
	if err := database.QueryRow(`SELECT COALESCE(poem,''), COALESCE(words_array,''), COALESCE(start_generation,0) FROM generation_words ORDER BY id LIMIT 1`).
		Scan(&poemDB, &wordsDB, &start); err != nil {
		t.Fatalf("应写入 generation_words: %v", err)
	}
	if poemDB != poem || start != 1 || !strings.Contains(wordsDB, `"德"`) || len(parseWordsArray(wordsDB)) != 16 {
		t.Fatalf("字辈派语落库异常: poem=%q words=%q start=%d", poemDB, wordsDB, start)
	}
	for name, want := range map[string]string{"李德": "德", "李泽": "泽", "李长": "长"} {
		var gw string
		if err := database.QueryRow(`SELECT COALESCE(generation_word,'') FROM members WHERE name=?`, name).Scan(&gw); err != nil {
			t.Fatal(err)
		}
		if gw != want {
			t.Errorf("%s 字辈应为 %s（空字辈列按派语检测），实际 %q", name, want, gw)
		}
	}
	// 再预览：派语已一致、成员无改动 → 标 skip，不会重复新增派语
	pv = previewCSV(t, h, csvText)
	if !pv.OK || pv.Stats.Invalid != 0 || pv.Stats.Update != 0 {
		t.Fatalf("重复导入预览应无改动: ok=%v invalid=%d update=%d rows=%+v", pv.OK, pv.Stats.Invalid, pv.Stats.Update, pv.Rows)
	}
	if len(pv.GenerationPoems) != 1 || pv.GenerationPoems[0].Action != "same" {
		t.Fatalf("重复预览派语应为「已一致」，实际 %+v", pv.GenerationPoems)
	}
	var n int
	database.QueryRow(`SELECT COUNT(*) FROM generation_words`).Scan(&n)
	if n != 1 {
		t.Fatalf("重复导入不应新增派语行，实际 %d", n)
	}

	// 同一文件里换派语 → 更新同一行，不新增
	csv2 := "姓名,姓,名,世代,性别,字辈派语\n李德,李,德,1,男," + poem + "\n"
	_ = csv2
	csv3 := "姓名,姓,名,世代,性别,字辈派语,起始\n李德,李,德,1,男,1|" + poem + "\n"
	pv = previewCSV(t, h, csv3)
	if len(pv.GenerationPoems) != 1 || pv.GenerationPoems[0].Action != "same" {
		t.Fatalf("带起始世代前缀的相同派语应识别为已一致，实际 %+v", pv.GenerationPoems)
	}
	csv4 := "姓名,姓,名,世代,性别,字辈派语\n李德,李,德,1,男,仁义礼智信\n"
	pv = previewCSV(t, h, csv4)
	if len(pv.GenerationPoems) != 1 || pv.GenerationPoems[0].Action != "update" {
		t.Fatalf("换派语预览应为「将更新」，实际 %+v", pv.GenerationPoems)
	}
	w = importCSV(t, h, csv4, map[string]string{"mode": "abort"})
	if w.Code != http.StatusOK {
		t.Fatalf("更新派语导入失败 %d: %s", w.Code, w.Body.String())
	}
	if err := database.QueryRow(`SELECT COALESCE(poem,'') FROM generation_words ORDER BY id LIMIT 1`).Scan(&poemDB); err != nil {
		t.Fatal(err)
	}
	if poemDB != "仁义礼智信" {
		t.Fatalf("派语应被更新为同一行，实际 %q", poemDB)
	}
	database.QueryRow(`SELECT COUNT(*) FROM generation_words`).Scan(&n)
	if n != 1 {
		t.Fatalf("更新派语不应新增行，实际 %d", n)
	}
}
