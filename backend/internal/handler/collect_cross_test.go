package handler

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

var crossTestIP = 0

func crossJSON(t *testing.T, r http.Handler, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	crossTestIP++
	w := httptest.NewRecorder()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.RemoteAddr = fmt.Sprintf("198.51.%d.%d:%d", 100+crossTestIP/200, 1+crossTestIP%200, 4000+crossTestIP)
	r.ServeHTTP(w, req)
	return w
}

func TestCollectCrossCompare(t *testing.T) {
	_, database := newGenerationTestEnv(t)
	mustExec(t, database, `INSERT OR REPLACE INTO settings (key, value) VALUES ('family_surname','张'), ('family_name','张氏族谱')`)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set("role", RoleSuperAdmin)
		c.Set("user_id", 1)
		c.Set("username", "tester")
		c.Next()
	})
	h := &CollectHandler{DB: database}
	d := &DraftHandler{DB: database}
	mh := &MemberHandler{DB: database}
	r.POST("/api/collect-tokens", h.CreateToken)
	r.POST("/api/collect/:token/submit", h.Submit)
	r.POST("/api/collect-cross/run", h.RunCrossCheck)
	r.GET("/api/collect-cross/suggestions", h.ListCrossSuggestions)
	r.POST("/api/collect-cross/suggestions/:id/review", h.ReviewCrossSuggestion)
	r.POST("/api/drafts/:id/review", d.ReviewDraft)
	r.GET("/api/members/:id/relations", mh.Relations)

	w := crossJSON(t, r, http.MethodPost, "/api/collect-tokens", `{"note":"交叉比对测试","expires_days":30}`)
	var tok CollectToken
	if err := json.Unmarshal(w.Body.Bytes(), &tok); err != nil || tok.Token == "" {
		t.Fatalf("生成 token 失败: %s", w.Body.String())
	}
	submit := func(body string) {
		t.Helper()
		resp := crossJSON(t, r, http.MethodPost, "/api/collect/"+tok.Token+"/submit", body)
		if resp.Code != http.StatusOK {
			t.Fatalf("提交失败 %d: %s", resp.Code, resp.Body.String())
		}
	}
	listCross := func(status string) ([]CrossSuggestion, CrossRunSummary) {
		t.Helper()
		resp := crossJSON(t, r, http.MethodGet, "/api/collect-cross/suggestions?status="+status, "")
		if resp.Code != http.StatusOK {
			t.Fatalf("查询比对结果失败 %d: %s", resp.Code, resp.Body.String())
		}
		var out struct {
			Items   []CrossSuggestion `json:"items"`
			LastRun *CrossRunSummary  `json:"last_run"`
		}
		if err := json.Unmarshal(resp.Body.Bytes(), &out); err != nil {
			t.Fatalf("解析比对结果失败: %v %s", err, resp.Body.String())
		}
		s := CrossRunSummary{}
		if out.LastRun != nil {
			s = *out.LastRun
		}
		return out.Items, s
	}
	runCross := func() CrossRunSummary {
		t.Helper()
		resp := crossJSON(t, r, http.MethodPost, "/api/collect-cross/run", `{}`)
		if resp.Code != http.StatusOK {
			t.Fatalf("运行交叉比对失败 %d: %s", resp.Code, resp.Body.String())
		}
		var out struct {
			Ok      bool            `json:"ok"`
			Summary CrossRunSummary `json:"summary"`
		}
		if err := json.Unmarshal(resp.Body.Bytes(), &out); err != nil || !out.Ok {
			t.Fatalf("解析运行结果失败: %v %s", err, resp.Body.String())
		}
		return out.Summary
	}
	findSuggestion := func(items []CrossSuggestion, pred func(CrossSuggestion) bool) *CrossSuggestion {
		for i := range items {
			if pred(items[i]) {
				return &items[i]
			}
		}
		return nil
	}

	// ===== 1. 甲自述伯父=张大山、乙自述叔父=张大山 → 堂兄弟（同祖） =====
	submit(`{"surname":"张","given_name":"甲","gender":1,"generation":21,"father_name":"张二",
		"relatives":[{"relation":"伯父","name":"张大山"}]}`)
	submit(`{"surname":"张","given_name":"乙","gender":1,"generation":21,"father_name":"张三",
		"relatives":[{"relation":"叔父","name":"张大山"}]}`)

	// ===== 2. 丙、丁填同一祖父「张老根」 → 同祖 =====
	submit(`{"surname":"张","given_name":"丙","gender":1,"generation":21,
		"relatives":[{"relation":"祖父","name":"张老根"}]}`)
	submit(`{"surname":"张","given_name":"丁","gender":2,"generation":21,
		"relatives":[{"relation":"祖父","name":"张老根"}]}`)

	// ===== 3. 王甲填兄弟=张三，张三填兄弟=李四 → 对不上，不误连，给冲突 =====
	submit(`{"surname":"王","given_name":"甲","gender":1,"generation":22,
		"relatives":[{"relation":"兄弟","name":"张三"}]}`)
	submit(`{"surname":"张","given_name":"三","gender":1,"generation":22,
		"relatives":[{"relation":"兄弟","name":"李四"}]}`)

	// 另外：同一人说三个不同祖父 → 冲突
	submit(`{"surname":"赵","given_name":"戊","gender":1,"generation":21,
		"relatives":[{"relation":"祖父","name":"赵一"},{"relation":"祖父","name":"赵二"},{"relation":"祖父","name":"赵三"}]}`)

	summary := runCross()
	if summary.Submissions != 7 {
		t.Fatalf("参与比对的采集数应为 7，实际 %d", summary.Submissions)
	}
	pending, _ := listCross("pending")

	// 1) 堂兄弟建议 + 两条自述依据
	cousin := findSuggestion(pending, func(s CrossSuggestion) bool {
		return s.Kind == "relation" && s.Relation == "堂兄弟" &&
			strings.Contains(s.Title, "张甲、张乙为堂兄弟（同祖）")
	})
	if cousin == nil {
		t.Fatalf("没有产生「张甲、张乙为堂兄弟（同祖）」建议：%s", dumpSuggestions(pending))
	}
	var evTexts []string
	for _, e := range cousin.Evidence {
		evTexts = append(evTexts, e.Text)
	}
	joinedEv := strings.Join(evTexts, " | ")
	if !strings.Contains(joinedEv, "伯父 = 张大山") || !strings.Contains(joinedEv, "叔父 = 张大山") {
		t.Fatalf("堂兄弟建议的依据应显示两条自述，实际：%s", joinedEv)
	}
	if cousin.Confidence != "strong" {
		t.Fatalf("堂兄弟建议置信度应为 strong，实际 %s", cousin.Confidence)
	}

	// 2) 同祖建议
	grand := findSuggestion(pending, func(s CrossSuggestion) bool {
		return s.Kind == "relation" && s.Relation == "同祖" &&
			strings.Contains(s.Title, "张丙、张丁为同祖") && strings.Contains(s.Title, "张老根")
	})
	if grand == nil {
		t.Fatalf("没有产生同祖建议：%s", dumpSuggestions(pending))
	}
	if len(grand.Evidence) != 2 {
		t.Fatalf("同祖建议应有 2 条依据，实际 %d", len(grand.Evidence))
	}

	// 3) 兄弟自述对不上：不得出现王甲/张三的关系建议，必须有冲突
	for _, s := range pending {
		if s.Kind == "relation" && (strings.Contains(s.Title, "王甲") && strings.Contains(s.Title, "张三")) {
			t.Fatalf("王甲与张三不应被误连：%s", s.Title)
		}
	}
	conflict := findSuggestion(pending, func(s CrossSuggestion) bool {
		return s.Kind == "conflict" && strings.Contains(s.Title, "王甲") && strings.Contains(s.Title, "张三") && strings.Contains(s.Title, "对不上")
	})
	if conflict == nil {
		t.Fatalf("没有产生兄弟自述对不上的冲突提示：%s", dumpSuggestions(pending))
	}
	// 三个不同祖父冲突
	if findSuggestion(pending, func(s CrossSuggestion) bool {
		return s.Kind == "conflict" && strings.Contains(s.Title, "赵戊") && strings.Contains(s.Title, "3 个不同的祖父")
	}) == nil {
		t.Fatalf("没有产生「同一人说三个不同祖父」冲突：%s", dumpSuggestions(pending))
	}

	// 重复运行不应重复建议（pair_key 唯一）
	before := countCrossRows(t, database)
	summary2 := runCross()
	if countCrossRows(t, database) != before {
		t.Fatalf("重复运行不应新增建议（before=%d after=%d）", before, countCrossRows(t, database))
	}
	if summary2.Created != 0 {
		t.Fatalf("重复运行 created 应为 0，实际 %d", summary2.Created)
	}

	// ===== 4. 审核通过两份采集 → 确认建议 → 关系写入成员；驳回 → 不再出现 =====
	for _, subName := range []string{"张甲", "张乙"} {
		var draftID int64
		if err := database.QueryRow(`SELECT draft_id FROM collect_submissions WHERE member_name = ? ORDER BY id DESC LIMIT 1`, subName).Scan(&draftID); err != nil || draftID == 0 {
			t.Fatalf("找不到 %s 的草稿: %v", subName, err)
		}
		resp := crossJSON(t, r, http.MethodPost, "/api/drafts/"+itoa(draftID)+"/review", `{"action":"approve"}`)
		if resp.Code != http.StatusOK {
			t.Fatalf("审核通过 %s 失败 %d: %s", subName, resp.Code, resp.Body.String())
		}
	}
	// 再跑一次：待确认建议仍在（不重复）
	pending2, _ := listCross("pending")
	cousin2 := findSuggestion(pending2, func(s CrossSuggestion) bool {
		return s.Kind == "relation" && s.Relation == "堂兄弟" && strings.Contains(s.Title, "张甲、张乙")
	})
	if cousin2 == nil {
		t.Fatalf("审核通过后堂兄弟建议不应消失：%s", dumpSuggestions(pending2))
	}
	// 确认建议
	resp := crossJSON(t, r, http.MethodPost, "/api/collect-cross/suggestions/"+itoa(cousin2.ID)+"/review", `{"action":"approve"}`)
	if resp.Code != http.StatusOK {
		t.Fatalf("确认建议失败 %d: %s", resp.Code, resp.Body.String())
	}
	var relCount int
	var relA, relB int64
	var relName string
	if err := database.QueryRow(`SELECT member_a_id, member_b_id, relation FROM member_relations WHERE suggestion_id = ?`, cousin2.ID).Scan(&relA, &relB, &relName); err != nil {
		t.Fatalf("确认后未写入 member_relations: %v", err)
	}
	if relA == 0 || relB == 0 || relName != "堂兄弟" {
		t.Fatalf("写入成员关系不对: a=%d b=%d relation=%s", relA, relB, relName)
	}
	database.QueryRow(`SELECT COUNT(*) FROM member_relations`).Scan(&relCount)
	if relCount != 1 {
		t.Fatalf("member_relations 应为 1 条，实际 %d", relCount)
	}
	// 成员详情关系接口可见
	relResp := crossJSON(t, r, http.MethodGet, "/api/members/"+itoa(relA)+"/relations", "")
	if relResp.Code != http.StatusOK || !strings.Contains(relResp.Body.String(), "采集比对确认") || !strings.Contains(relResp.Body.String(), "张乙") {
		t.Fatalf("成员亲属关系未显示确认关系: %d %s", relResp.Code, relResp.Body.String())
	}

	// 重复运行后：已确认的建议不重复出现，也不再新增行
	rowsBefore := countCrossRows(t, database)
	runCross()
	if countCrossRows(t, database) != rowsBefore {
		t.Fatalf("确认后重复运行不应再新增/重复建议")
	}
	pending3, _ := listCross("pending")
	done3, _ := listCross("done")
	if findSuggestion(pending3, func(s CrossSuggestion) bool { return s.ID == cousin2.ID }) != nil {
		t.Fatalf("已确认的建议不应还留在待确认")
	}
	if findSuggestion(done3, func(s CrossSuggestion) bool { return s.ID == cousin2.ID && s.Status == "confirmed" }) == nil {
		t.Fatalf("已确认的建议应在已处理列表里")
	}

	// 驳回同祖建议
	grand2 := findSuggestion(pending3, func(s CrossSuggestion) bool {
		return s.Kind == "relation" && s.Relation == "同祖" && strings.Contains(s.Title, "张丙、张丁")
	})
	if grand2 == nil {
		t.Fatalf("同祖建议不应消失：%s", dumpSuggestions(pending3))
	}
	resp = crossJSON(t, r, http.MethodPost, "/api/collect-cross/suggestions/"+itoa(grand2.ID)+"/review", `{"action":"reject","reason":"无史料依据"}`)
	if resp.Code != http.StatusOK {
		t.Fatalf("驳回失败 %d: %s", resp.Code, resp.Body.String())
	}
	runCross()
	pending4, _ := listCross("pending")
	done4, _ := listCross("done")
	if findSuggestion(pending4, func(s CrossSuggestion) bool { return s.ID == grand2.ID }) != nil {
		t.Fatalf("已驳回的同祖建议重复运行后不应再出现")
	}
	if findSuggestion(done4, func(s CrossSuggestion) bool {
		return s.ID == grand2.ID && s.Status == "rejected" && s.ReviewReason == "无史料依据"
	}) == nil {
		t.Fatalf("已驳回建议应保留在已处理里")
	}

	// collect_relatives 索引表已落库
	var relRows int
	database.QueryRow(`SELECT COUNT(*) FROM collect_relatives`).Scan(&relRows)
	if relRows != 9 { // 甲1+乙1+丙1+丁1+王甲1+张三1+赵戊3
		t.Fatalf("collect_relatives 应有 9 条，实际 %d", relRows)
	}
	// 审核通过后 result_member_id 回写
	var withResult int
	database.QueryRow(`SELECT COUNT(*) FROM collect_submissions WHERE result_member_id > 0`).Scan(&withResult)
	if withResult < 2 {
		t.Fatalf("审核通过后 result_member_id 应回写至少 2 条，实际 %d", withResult)
	}
}

// 审核前确认：关系先按草稿挂起，审核通过后自动补上成员 id
func TestCollectCrossConfirmBeforeApproval(t *testing.T) {
	_, database := newGenerationTestEnv(t)
	mustExec(t, database, `INSERT OR REPLACE INTO settings (key, value) VALUES ('family_surname','张')`)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set("role", RoleSuperAdmin)
		c.Set("user_id", 1)
		c.Set("username", "tester")
		c.Next()
	})
	h := &CollectHandler{DB: database}
	d := &DraftHandler{DB: database}
	r.POST("/api/collect-tokens", h.CreateToken)
	r.POST("/api/collect/:token/submit", h.Submit)
	r.POST("/api/collect-cross/run", h.RunCrossCheck)
	r.GET("/api/collect-cross/suggestions", h.ListCrossSuggestions)
	r.POST("/api/collect-cross/suggestions/:id/review", h.ReviewCrossSuggestion)
	r.POST("/api/drafts/:id/review", d.ReviewDraft)

	w := crossJSON(t, r, http.MethodPost, "/api/collect-tokens", `{"note":"先确认后入谱"}`)
	var tok CollectToken
	_ = json.Unmarshal(w.Body.Bytes(), &tok)
	submit := func(body string) {
		resp := crossJSON(t, r, http.MethodPost, "/api/collect/"+tok.Token+"/submit", body)
		if resp.Code != http.StatusOK {
			t.Fatalf("提交失败 %d: %s", resp.Code, resp.Body.String())
		}
	}
	submit(`{"surname":"张","given_name":"甲","gender":1,"generation":21,"relatives":[{"relation":"祖父","name":"张老根"}]}`)
	submit(`{"surname":"张","given_name":"乙","gender":1,"generation":21,"relatives":[{"relation":"祖父","name":"张老根"}]}`)
	resp := crossJSON(t, r, http.MethodPost, "/api/collect-cross/run", `{}`)
	if resp.Code != http.StatusOK {
		t.Fatalf("运行失败 %d: %s", resp.Code, resp.Body.String())
	}
	resp = crossJSON(t, r, http.MethodGet, "/api/collect-cross/suggestions?status=pending", "")
	var out struct {
		Items []CrossSuggestion `json:"items"`
	}
	_ = json.Unmarshal(resp.Body.Bytes(), &out)
	if len(out.Items) != 1 || out.Items[0].Relation != "同祖" {
		t.Fatalf("应有 1 条同祖建议，实际 %s", resp.Body.String())
	}
	sug := out.Items[0]
	// 审核前确认：写入 member_relations，但成员 id 还是 0（按草稿挂起）
	resp = crossJSON(t, r, http.MethodPost, "/api/collect-cross/suggestions/"+itoa(sug.ID)+"/review", `{"action":"approve"}`)
	if resp.Code != http.StatusOK {
		t.Fatalf("确认失败 %d: %s", resp.Code, resp.Body.String())
	}
	var aID, bID, draftA, draftB int64
	if err := database.QueryRow(`SELECT member_a_id, member_b_id, draft_a_id, draft_b_id FROM member_relations WHERE suggestion_id = ?`, sug.ID).Scan(&aID, &bID, &draftA, &draftB); err != nil {
		t.Fatalf("确认后应写入 member_relations: %v", err)
	}
	if aID != 0 || bID != 0 || draftA == 0 || draftB == 0 {
		t.Fatalf("审核前确认应先按草稿挂起: a=%d b=%d draftA=%d draftB=%d", aID, bID, draftA, draftB)
	}
	// 两份采集都审核通过 → 自动补成员 id
	for _, subName := range []string{"张甲", "张乙"} {
		var draftID int64
		database.QueryRow(`SELECT draft_id FROM collect_submissions WHERE member_name = ? ORDER BY id DESC LIMIT 1`, subName).Scan(&draftID)
		resp = crossJSON(t, r, http.MethodPost, "/api/drafts/"+itoa(draftID)+"/review", `{"action":"approve"}`)
		if resp.Code != http.StatusOK {
			t.Fatalf("审核通过 %s 失败: %s", subName, resp.Body.String())
		}
	}
	if err := database.QueryRow(`SELECT member_a_id, member_b_id FROM member_relations WHERE suggestion_id = ?`, sug.ID).Scan(&aID, &bID); err != nil {
		t.Fatalf("读取 member_relations 失败: %v", err)
	}
	if aID == 0 || bID == 0 {
		t.Fatalf("审核通过后 member_relations 的成员 id 应补齐: a=%d b=%d", aID, bID)
	}
}

func countCrossRows(t *testing.T, database *sql.DB) int {
	t.Helper()
	var n int
	if err := database.QueryRow(`SELECT COUNT(*) FROM collect_suggestions`).Scan(&n); err != nil {
		t.Fatalf("统计 collect_suggestions 失败: %v", err)
	}
	return n
}

func dumpSuggestions(items []CrossSuggestion) string {
	var sb strings.Builder
	for _, s := range items {
		fmt.Fprintf(&sb, "[%s/%s] %s (%s) ", s.Kind, s.Confidence, s.Title, s.Status)
	}
	return sb.String()
}

// 老采集（没有 relatives 字段，只有父母/配偶/子女）也能参与比对、不报错
func TestCollectCrossOldCollectWithoutRelatives(t *testing.T) {
	_, database := newGenerationTestEnv(t)
	mustExec(t, database, `INSERT OR REPLACE INTO settings (key, value) VALUES ('family_surname','李')`)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set("role", RoleSuperAdmin)
		c.Set("user_id", 1)
		c.Set("username", "tester")
		c.Next()
	})
	h := &CollectHandler{DB: database}
	r.POST("/api/collect-tokens", h.CreateToken)
	r.POST("/api/collect/:token/submit", h.Submit)
	r.POST("/api/collect-cross/run", h.RunCrossCheck)
	r.GET("/api/collect-cross/suggestions", h.ListCrossSuggestions)

	w := crossJSON(t, r, http.MethodPost, "/api/collect-tokens", `{"note":"老采集"}`)
	var tok CollectToken
	_ = json.Unmarshal(w.Body.Bytes(), &tok)
	submit := func(body string) {
		resp := crossJSON(t, r, http.MethodPost, "/api/collect/"+tok.Token+"/submit", body)
		if resp.Code != http.StatusOK {
			t.Fatalf("提交失败 %d: %s", resp.Code, resp.Body.String())
		}
	}
	// 旧版采集表单：无 relatives，只有生父 + 配偶 + 子女
	submit(`{"surname":"李","given_name":"老大","gender":1,"generation":21,"father_name":"李大",
		"spouses":[{"surname":"王","given_name":"氏"}],"children":[{"surname":"李","given_name":"小一","gender":1}]}`)
	submit(`{"surname":"李","given_name":"老二","gender":1,"generation":21,"father_name":"李大"}`)
	resp := crossJSON(t, r, http.MethodPost, "/api/collect-cross/run", `{}`)
	if resp.Code != http.StatusOK {
		t.Fatalf("老采集运行交叉比对失败 %d: %s", resp.Code, resp.Body.String())
	}
	var out struct {
		Summary CrossRunSummary `json:"summary"`
	}
	_ = json.Unmarshal(resp.Body.Bytes(), &out)
	if out.Summary.Submissions != 2 {
		t.Fatalf("老采集应参与比对（2 份），实际 %d", out.Summary.Submissions)
	}
	// 两份老采集同父「李大」→ 仍能推出兄弟姐妹
	listResp := crossJSON(t, r, http.MethodGet, "/api/collect-cross/suggestions?status=pending", "")
	var list struct {
		Items []CrossSuggestion `json:"items"`
	}
	_ = json.Unmarshal(listResp.Body.Bytes(), &list)
	found := false
	for _, s := range list.Items {
		if s.Kind == "relation" && s.Title == "李老大、李老二为兄弟（同父：李大）" {
			found = true
		}
	}
	if !found {
		t.Fatalf("老采集同父应推出兄弟建议：%s", dumpSuggestions(list.Items))
	}
	var relRows int
	database.QueryRow(`SELECT COUNT(*) FROM collect_relatives`).Scan(&relRows)
	if relRows != 0 {
		t.Fatalf("老采集没有 relatives，collect_relatives 应为 0 条，实际 %d", relRows)
	}
}

// 同名同世的两人自述兄弟不同 → 同名冲突提示，不误连
func TestCollectCrossSameNameSiblingConflict(t *testing.T) {
	_, database := newGenerationTestEnv(t)
	mustExec(t, database, `INSERT OR REPLACE INTO settings (key, value) VALUES ('family_surname','张')`)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set("role", RoleSuperAdmin)
		c.Set("user_id", 1)
		c.Set("username", "tester")
		c.Next()
	})
	h := &CollectHandler{DB: database}
	r.POST("/api/collect-tokens", h.CreateToken)
	r.POST("/api/collect/:token/submit", h.Submit)
	r.POST("/api/collect-cross/run", h.RunCrossCheck)
	r.GET("/api/collect-cross/suggestions", h.ListCrossSuggestions)

	for _, relName := range []string{"张三", "李四"} {
		// 同 token + 同姓名 + 同生父会被防重拦截；同名同世的两份采集用不同链接提交
		w := crossJSON(t, r, http.MethodPost, "/api/collect-tokens", `{"note":"同名冲突"}`)
		var tok CollectToken
		_ = json.Unmarshal(w.Body.Bytes(), &tok)
		body := fmt.Sprintf(`{"surname":"张","given_name":"同","gender":1,"generation":23,"relatives":[{"relation":"兄弟","name":"%s"}]}`, relName)
		resp := crossJSON(t, r, http.MethodPost, "/api/collect/"+tok.Token+"/submit", body)
		if resp.Code != http.StatusOK {
			t.Fatalf("提交失败 %d: %s", resp.Code, resp.Body.String())
		}
	}
	resp := crossJSON(t, r, http.MethodPost, "/api/collect-cross/run", `{}`)
	if resp.Code != http.StatusOK {
		t.Fatalf("运行失败 %d: %s", resp.Code, resp.Body.String())
	}
	listResp := crossJSON(t, r, http.MethodGet, "/api/collect-cross/suggestions?status=pending", "")
	var list struct {
		Items []CrossSuggestion `json:"items"`
	}
	_ = json.Unmarshal(listResp.Body.Bytes(), &list)
	foundConflict := false
	for _, s := range list.Items {
		if s.Kind == "relation" {
			t.Fatalf("同名同世但兄弟自述对不上，不应产生关系建议：%s", s.Title)
		}
		if s.Kind == "conflict" && strings.Contains(s.Title, "同名同世但兄弟自述对不上") && strings.Contains(s.Reason, "张三") && strings.Contains(s.Reason, "李四") {
			foundConflict = true
		}
	}
	if !foundConflict {
		t.Fatalf("应产生同名同世兄弟自述对不上的冲突：%s", dumpSuggestions(list.Items))
	}
}
