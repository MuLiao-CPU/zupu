package handler

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// 配偶类型解析（Issue #4）：
//   - 类型列留空 → 全部按正配（不再默认第二任以后继配）；
//   - 类型列项数 == 配偶数 → 逐位对应；
//   - 类型列只填 1 个 → 全部套用；
//   - 数量对不上 → 警告 + 回退默认正配（不阻断）。
func TestParseSpouseRefsTypeResolution(t *testing.T) {
	cases := []struct {
		name       string
		namesRaw   string
		typesRaw   string
		wantNames  []string
		wantTypes  []string
		wantMode   string
		wantWarn   bool
		wantSumSub string
	}{
		{
			name: "类型留空全部正配", namesRaw: "陈氏、杨氏", typesRaw: "",
			wantNames: []string{"陈氏", "杨氏"}, wantTypes: []string{"正配", "正配"},
			wantMode: "default", wantSumSub: "类型列留空",
		},
		{
			name: "逐位对应", namesRaw: "陈氏、杨氏", typesRaw: "正配、继配",
			wantNames: []string{"陈氏", "杨氏"}, wantTypes: []string{"正配", "继配"},
			wantMode: "mapped", wantSumSub: "一一对应",
		},
		{
			name: "只填一个全部套用", namesRaw: "陈氏、杨氏、周氏", typesRaw: "侧室",
			wantNames: []string{"陈氏", "杨氏", "周氏"}, wantTypes: []string{"侧室", "侧室", "侧室"},
			wantMode: "single", wantSumSub: "全部套用",
		},
		{
			name: "数量不一致回退默认", namesRaw: "陈氏、杨氏", typesRaw: "正配、继配、侧室",
			wantNames: []string{"陈氏", "杨氏"}, wantTypes: []string{"正配", "正配"},
			wantMode: "mismatch", wantWarn: true, wantSumSub: "回退默认",
		},
		{
			name: "姓名后括注优先", namesRaw: "陈氏（正配）、杨氏（继配）", typesRaw: "",
			wantNames: []string{"陈氏", "杨氏"}, wantTypes: []string{"正配", "继配"},
			wantMode: "inline", wantSumSub: "括注",
		},
	}
	for _, tc := range cases {
		got := parseSpouseRefsEx(tc.namesRaw, tc.typesRaw)
		if len(got.Names) != len(tc.wantNames) {
			t.Fatalf("%s: names=%v，期望 %v", tc.name, got.Names, tc.wantNames)
		}
		for i := range tc.wantNames {
			if got.Names[i] != tc.wantNames[i] || got.Types[i] != tc.wantTypes[i] {
				t.Fatalf("%s: 第 %d 位 = %s/%s，期望 %s/%s", tc.name, i+1, got.Names[i], got.Types[i], tc.wantNames[i], tc.wantTypes[i])
			}
		}
		if got.Mode != tc.wantMode {
			t.Errorf("%s: Mode=%q，期望 %q", tc.name, got.Mode, tc.wantMode)
		}
		if tc.wantWarn && got.Warn == "" {
			t.Errorf("%s: 应给出数量不一致警告", tc.name)
		}
		if !tc.wantWarn && got.Warn != "" {
			t.Errorf("%s: 不应有警告，实际 %q", tc.name, got.Warn)
		}
		if got.Summary == "" || !strings.Contains(got.Summary, tc.wantSumSub) {
			t.Errorf("%s: Summary=%q，应包含 %q", tc.name, got.Summary, tc.wantSumSub)
		}
	}
}

func TestImportMultipleSpousesDefaultZhengpei(t *testing.T) {
	h, database := newIOTestEnv(t)
	mustExec(t, database, `INSERT OR REPLACE INTO settings(key, value) VALUES('family_surname', '李')`)
	csvText := encodeCSV([][]string{
		{"姓名", "姓", "名", "性别", "世代", "配偶", "配偶类型"},
		{"李测多配", "李", "测多配", "男", "1", "陈氏、杨氏", ""},
	})
	pv := previewCSV(t, h, csvText)
	if len(pv.Rows) != 1 || pv.Rows[0].Action != "create" {
		t.Fatalf("预览应创建 1 行，实际 %+v", pv.Rows)
	}
	if !strings.Contains(pv.Rows[0].SpouseSummary, "类型列留空") || !strings.Contains(pv.Rows[0].SpouseSummary, "正配、正配") {
		t.Fatalf("行预览摘要应写明类型留空→全部正配，实际 %q", pv.Rows[0].SpouseSummary)
	}
	if !strings.Contains(pv.SpouseSummary, "类型列留空、全部按正配 1 行") {
		t.Fatalf("表级配偶摘要不对：%q", pv.SpouseSummary)
	}
	for _, w := range pv.Warnings {
		if strings.Contains(w, "配偶关系异常") {
			t.Fatalf("导入预览不应出现「配偶关系异常」告警：%v", pv.Warnings)
		}
	}
	w := importCSV(t, h, csvText, map[string]string{"mode": "abort"})
	if w.Code != http.StatusOK {
		t.Fatalf("导入失败: %d %s", w.Code, w.Body.String())
	}
	var res map[string]interface{}
	_ = json.Unmarshal(w.Body.Bytes(), &res)
	if s, _ := res["spouse_summary"].(string); !strings.Contains(s, "类型列留空、全部按正配") {
		t.Fatalf("结果摘要应含配偶类型解析：%q", s)
	}
	rows, err := database.Query(`SELECT s.name, COALESCE(s.type,'') FROM spouses s JOIN members m ON m.id=s.member_id WHERE m.name='李测多配' ORDER BY s.sort_order, s.id`)
	if err != nil {
		t.Fatalf("查询配偶失败: %v", err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var name, typ string
		if err := rows.Scan(&name, &typ); err != nil {
			t.Fatalf("扫描失败: %v", err)
		}
		got = append(got, name+":"+typ)
	}
	if len(got) != 2 || got[0] != "陈氏:正配" || got[1] != "杨氏:正配" {
		t.Fatalf("两配偶应全部正配，实际 %v", got)
	}
	var jipei int
	_ = database.QueryRow(`SELECT COUNT(*) FROM spouses WHERE type='继配'`).Scan(&jipei)
	if jipei != 0 {
		t.Fatalf("类型留空不应产生继配，实际 %d 条", jipei)
	}
}

func TestImportSpouseTypesMappedMismatchAndSingle(t *testing.T) {
	t.Run("逐位对应", func(t *testing.T) {
		h, database := newIOTestEnv(t)
		mustExec(t, database, `INSERT OR REPLACE INTO settings(key, value) VALUES('family_surname', '李')`)
		csvText := encodeCSV([][]string{
			{"姓名", "姓", "名", "性别", "世代", "配偶", "配偶类型"},
			{"李测映射", "李", "测映射", "男", "1", "陈氏、杨氏", "正配、继配"},
		})
		pv := previewCSV(t, h, csvText)
		if !strings.Contains(pv.Rows[0].SpouseSummary, "一一对应") {
			t.Fatalf("逐位对应摘要不对：%q", pv.Rows[0].SpouseSummary)
		}
		w := importCSV(t, h, csvText, map[string]string{"mode": "abort"})
		if w.Code != http.StatusOK {
			t.Fatalf("导入失败: %d %s", w.Code, w.Body.String())
		}
		var chen, yang string
		_ = database.QueryRow(`SELECT COALESCE(s.type,'') FROM spouses s JOIN members m ON m.id=s.member_id WHERE m.name='李测映射' AND s.name='陈氏'`).Scan(&chen)
		_ = database.QueryRow(`SELECT COALESCE(s.type,'') FROM spouses s JOIN members m ON m.id=s.member_id WHERE m.name='李测映射' AND s.name='杨氏'`).Scan(&yang)
		if chen != "正配" || yang != "继配" {
			t.Fatalf("逐位对应结果应为 正配/继配，实际 %q/%q", chen, yang)
		}
	})
	t.Run("数量不匹配警告并回退", func(t *testing.T) {
		h, database := newIOTestEnv(t)
		mustExec(t, database, `INSERT OR REPLACE INTO settings(key, value) VALUES('family_surname', '李')`)
		csvText := encodeCSV([][]string{
			{"姓名", "姓", "名", "性别", "世代", "配偶", "配偶类型"},
			{"李测不匹配", "李", "测不匹配", "男", "1", "陈氏、杨氏", "正配、继配、侧室"},
		})
		pv := previewCSV(t, h, csvText)
		if !strings.Contains(pv.Rows[0].SpouseSummary, "回退默认") {
			t.Fatalf("数量不匹配行摘要不对：%q", pv.Rows[0].SpouseSummary)
		}
		foundWarn := false
		for _, w := range pv.Warnings {
			if strings.Contains(w, "不一致") && strings.Contains(w, "回退默认") {
				foundWarn = true
			}
		}
		if !foundWarn {
			t.Fatalf("预览应给出数量不一致警告，实际 %v", pv.Warnings)
		}
		if len(pv.Rows) != 1 || pv.Rows[0].Action != "create" {
			t.Fatalf("数量不匹配不应阻断导入（仍应能创建），实际 %+v", pv.Rows)
		}
		w := importCSV(t, h, csvText, map[string]string{"mode": "abort"})
		if w.Code != http.StatusOK {
			t.Fatalf("数量不匹配不应阻断导入: %d %s", w.Code, w.Body.String())
		}
		var zheng, other int
		_ = database.QueryRow(`SELECT COUNT(*) FROM spouses s JOIN members m ON m.id=s.member_id WHERE m.name='李测不匹配' AND s.type='正配'`).Scan(&zheng)
		_ = database.QueryRow(`SELECT COUNT(*) FROM spouses s JOIN members m ON m.id=s.member_id WHERE m.name='李测不匹配' AND s.type<>'正配'`).Scan(&other)
		if zheng != 2 || other != 0 {
			t.Fatalf("数量不匹配应回退全部正配，实际 正配=%d 其它=%d", zheng, other)
		}
	})
	t.Run("只填一个全部套用", func(t *testing.T) {
		h, database := newIOTestEnv(t)
		mustExec(t, database, `INSERT OR REPLACE INTO settings(key, value) VALUES('family_surname', '李')`)
		csvText := encodeCSV([][]string{
			{"姓名", "姓", "名", "性别", "世代", "配偶", "配偶类型"},
			{"李测单类型", "李", "测单类型", "男", "1", "陈氏、杨氏", "侧室"},
		})
		w := importCSV(t, h, csvText, map[string]string{"mode": "abort"})
		if w.Code != http.StatusOK {
			t.Fatalf("导入失败: %d %s", w.Code, w.Body.String())
		}
		var n int
		_ = database.QueryRow(`SELECT COUNT(*) FROM spouses s JOIN members m ON m.id=s.member_id WHERE m.name='李测单类型' AND s.type='侧室'`).Scan(&n)
		if n != 2 {
			t.Fatalf("只填一个类型应全部套用侧室，实际 %d", n)
		}
	})
}
