package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

var collectBranchIP = 0

func collectBranchJSON(t *testing.T, r http.Handler, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	collectBranchIP++
	w := httptest.NewRecorder()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Forwarded-For", fmt.Sprintf("198.51.%d.%d", 50+collectBranchIP/200, 1+collectBranchIP%200))
	r.ServeHTTP(w, req)
	return w
}

func newCollectBranchRouter(database interface {
	Exec(string, ...interface{}) (interface{}, error)
}) {
}

// newCollectBranchTestEnv 准备路由与房支数据（长房/二房/三房）
func newCollectBranchTestEnv(t *testing.T) (*gin.Engine, interface {
	QueryRow(string, ...interface{}) interface{ Scan(...interface{}) error }
}, func() int64) {
	return nil, nil, nil
}

func TestCollectBranchFlow(t *testing.T) {
	_, database := newGenerationTestEnv(t)
	mustExec(t, database, `INSERT OR REPLACE INTO settings (key, value) VALUES ('family_surname','张'), ('family_name','张氏族谱')`)
	mustExec(t, database, `INSERT INTO branches (id, name, subtitle, parent_id, path, level, sort_order) VALUES
		(1, '长房', '廷玉公', 0, '1', 1, 1),
		(2, '二房', '', 0, '2', 1, 2)`)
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
	r.GET("/api/collect/:token", h.PublicInfo)
	r.POST("/api/collect-tokens", h.CreateToken)
	r.POST("/api/collect/:token/submit", h.Submit)
	r.POST("/api/drafts/:id/review", d.ReviewDraft)

	w := collectBranchJSON(t, r, http.MethodPost, "/api/collect-tokens", `{"note":"房支采集","expires_days":30,"allow_append":false}`)
	var tok CollectToken
	if err := json.Unmarshal(w.Body.Bytes(), &tok); err != nil || tok.Token == "" {
		t.Fatalf("生成 token 失败: %d %s", w.Code, w.Body.String())
	}
	// 公开信息返回房支列表（只含房支，不含成员数据）
	w = collectBranchJSON(t, r, http.MethodGet, "/api/collect/"+tok.Token, "")
	if w.Code != http.StatusOK {
		t.Fatalf("公开信息失败: %d %s", w.Code, w.Body.String())
	}
	var info struct {
		Valid    bool                  `json:"valid"`
		Branches []CollectBranchOption `json:"branches"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil {
		t.Fatalf("解析公开信息失败: %v %s", err, w.Body.String())
	}
	if !info.Valid || len(info.Branches) != 2 || info.Branches[0].Name != "长房" || info.Branches[1].Name != "二房" {
		t.Fatalf("公开房支列表不对: %s", w.Body.String())
	}
	if info.Branches[0].Subtitle != "廷玉公" {
		t.Fatalf("房支副名未返回: %+v", info.Branches[0])
	}

	// 1) 新增带房支（branch_id + 名称），亲属自述继承房支
	payload := `{"surname":"张","given_name":"小明","gender":1,"generation":21,"father_name":"张父",
		"branch_id":1,"branch":"随便写的名字",
		"relatives":[{"relation":"兄弟","name":"张大"},{"relation":"伯父","name":"张大山","branch":"二房"}]}`
	w = collectBranchJSON(t, r, http.MethodPost, "/api/collect/"+tok.Token+"/submit", payload)
	if w.Code != http.StatusOK {
		t.Fatalf("带房支提交失败 %d: %s", w.Code, w.Body.String())
	}
	var draftID int64
	if err := database.QueryRow(`SELECT draft_id FROM collect_submissions ORDER BY id DESC LIMIT 1`).Scan(&draftID); err != nil {
		t.Fatalf("找不到草稿: %v", err)
	}
	// 提交记录：branch_id + branch + branch_key
	var subBranchID int64
	var subBranch, subBranchKey string
	if err := database.QueryRow(`SELECT branch_id, branch, branch_key FROM collect_submissions ORDER BY id DESC LIMIT 1`).Scan(&subBranchID, &subBranch, &subBranchKey); err != nil {
		t.Fatalf("读提交记录失败: %v", err)
	}
	if subBranchID != 1 || subBranch != "长房" || subBranchKey != "id:1" {
		t.Fatalf("提交记录房支不对: id=%d branch=%q key=%q", subBranchID, subBranch, subBranchKey)
	}
	// 草稿 payload：Member.BranchID/Branch + 亲属自述房支（继承/显式）
	var payloadStr string
	database.QueryRow(`SELECT payload FROM edit_drafts WHERE id = ?`, draftID).Scan(&payloadStr)
	var draftMember Member
	var draftExtra CollectExtra
	_ = json.Unmarshal([]byte(payloadStr), &draftMember)
	_ = json.Unmarshal([]byte(payloadStr), &draftExtra)
	if draftMember.BranchID != 1 || draftMember.Branch != "长房" {
		t.Fatalf("草稿房支不对: id=%d name=%q", draftMember.BranchID, draftMember.Branch)
	}
	if len(draftExtra.Relatives) != 2 {
		t.Fatalf("亲属自述数量不对: %d", len(draftExtra.Relatives))
	}
	for _, rel := range draftExtra.Relatives {
		if rel.Name == "张大" && (rel.BranchID != 1 || rel.Branch != "长房") {
			t.Fatalf("亲属自述应继承提交人房支: %+v", rel)
		}
		if rel.Name == "张大山" && (rel.BranchID != 0 || rel.Branch != "二房") {
			t.Fatalf("亲属自述显式房支应保留: %+v", rel)
		}
	}
	// collect_relatives 索引表
	var relOwnerBranch, relBranch string
	var relBranchID int64
	if err := database.QueryRow(`SELECT owner_branch, branch, branch_id FROM collect_relatives WHERE target_name='张大'`).Scan(&relOwnerBranch, &relBranch, &relBranchID); err != nil {
		t.Fatalf("读亲属索引失败: %v", err)
	}
	if relOwnerBranch != "长房" || relBranch != "长房" || relBranchID != 1 {
		t.Fatalf("亲属索引房支不对: owner=%q branch=%q id=%d", relOwnerBranch, relBranch, relBranchID)
	}
	// 审核通过 → 成员带房支
	w = collectBranchJSON(t, r, http.MethodPost, "/api/drafts/"+itoa(draftID)+"/review", `{"action":"approve"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("审核通过失败 %d: %s", w.Code, w.Body.String())
	}
	var mid, mbranchID int64
	var mbranch string
	if err := database.QueryRow(`SELECT id, branch_id, branch FROM members WHERE name='张小明'`).Scan(&mid, &mbranchID, &mbranch); err != nil {
		t.Fatalf("审核后读成员失败: %v", err)
	}
	if mbranchID != 1 || mbranch != "长房" {
		t.Fatalf("入库房支不对: id=%d branch=%q", mbranchID, mbranch)
	}
	if mid <= 0 {
		t.Fatalf("成员 id 异常")
	}

	// 2) 同一 token 重复提交（同姓名/同生父/同房支）→ 409
	w = collectBranchJSON(t, r, http.MethodPost, "/api/collect/"+tok.Token+"/submit", payload)
	if w.Code != http.StatusConflict {
		t.Fatalf("同房支重复提交应 409，实际 %d: %s", w.Code, w.Body.String())
	}
	// 3) 同姓名同生父但不同房支 → 允许（不误认为同一人）
	payload2 := `{"surname":"张","given_name":"小明","gender":1,"generation":21,"father_name":"张父","branch_id":2}`
	w = collectBranchJSON(t, r, http.MethodPost, "/api/collect/"+tok.Token+"/submit", payload2)
	if w.Code != http.StatusOK {
		t.Fatalf("不同房支同名同父应允许提交: %d %s", w.Code, w.Body.String())
	}
	var draft2 int64
	database.QueryRow(`SELECT draft_id FROM collect_submissions ORDER BY id DESC LIMIT 1`).Scan(&draft2)
	var m2 Member
	var ps2 string
	database.QueryRow(`SELECT payload FROM edit_drafts WHERE id = ?`, draft2).Scan(&ps2)
	_ = json.Unmarshal([]byte(ps2), &m2)
	if m2.BranchID != 2 || m2.Branch != "二房" {
		t.Fatalf("不同房支草稿不对: %+v", m2)
	}

	// 4) 房支 id 不存在 → 400
	w = collectBranchJSON(t, r, http.MethodPost, "/api/collect/"+tok.Token+"/submit",
		`{"surname":"张","given_name":"不存在房支","gender":1,"generation":21,"branch_id":999}`)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "房支不存在") {
		t.Fatalf("非法房支应 400: %d %s", w.Code, w.Body.String())
	}

	// 5) 房支列表为空时的兜底：手填房支名 → branch_id=0 + 文本入库
	_, db2 := newGenerationTestEnv(t)
	r2 := gin.New()
	r2.Use(func(c *gin.Context) {
		c.Set("role", RoleSuperAdmin)
		c.Set("user_id", 1)
		c.Set("username", "tester")
		c.Next()
	})
	h2 := &CollectHandler{DB: db2}
	d2 := &DraftHandler{DB: db2}
	r2.GET("/api/collect/:token", h2.PublicInfo)
	r2.POST("/api/collect-tokens", h2.CreateToken)
	r2.POST("/api/collect/:token/submit", h2.Submit)
	r2.POST("/api/drafts/:id/review", d2.ReviewDraft)
	w = collectBranchJSON(t, r2, http.MethodPost, "/api/collect-tokens", `{"expires_days":30}`)
	var tok2 CollectToken
	_ = json.Unmarshal(w.Body.Bytes(), &tok2)
	w = collectBranchJSON(t, r2, http.MethodGet, "/api/collect/"+tok2.Token, "")
	if !strings.Contains(w.Body.String(), `"branches":[]`) {
		t.Fatalf("无房支时 branches 应为空数组: %s", w.Body.String())
	}
	w = collectBranchJSON(t, r2, http.MethodPost, "/api/collect/"+tok2.Token+"/submit",
		`{"surname":"李","given_name":"手填房","gender":1,"generation":3,"branch":"三房"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("手填房支提交失败: %d %s", w.Code, w.Body.String())
	}
	var draft3 int64
	db2.QueryRow(`SELECT draft_id FROM collect_submissions ORDER BY id DESC LIMIT 1`).Scan(&draft3)
	var m3 Member
	var ps3 string
	db2.QueryRow(`SELECT payload FROM edit_drafts WHERE id = ?`, draft3).Scan(&ps3)
	_ = json.Unmarshal([]byte(ps3), &m3)
	if m3.BranchID != 0 || m3.Branch != "三房" {
		t.Fatalf("手填房支草稿不对: id=%d branch=%q", m3.BranchID, m3.Branch)
	}
	w = collectBranchJSON(t, r2, http.MethodPost, "/api/drafts/"+itoa(draft3)+"/review", `{"action":"approve"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("手填房支审核失败: %d %s", w.Code, w.Body.String())
	}
	var m3b string
	if err := db2.QueryRow(`SELECT branch FROM members WHERE name='李手填房'`).Scan(&m3b); err != nil || m3b != "三房" {
		t.Fatalf("手填房支入库不对: %q err=%v", m3b, err)
	}
}

func TestCollectBranchAppendDisambiguation(t *testing.T) {
	_, database := newGenerationTestEnv(t)
	mustExec(t, database, `INSERT OR REPLACE INTO settings (key, value) VALUES ('family_surname','张'), ('family_name','张氏族谱')`)
	mustExec(t, database, `INSERT INTO branches (id, name, parent_id, path, level, sort_order) VALUES
		(1, '长房', 0, '1', 1, 1),
		(2, '二房', 0, '2', 1, 2)`)
	mustExec(t, database, `INSERT INTO members (id, generation, surname, given_name, name, gender, record_type, clan_type, branch_id, branch) VALUES
		(101, 21, '张', '同名', '张同名', 1, '内纪', '本生', 1, '长房'),
		(102, 21, '张', '同名', '张同名', 1, '内纪', '本生', 2, '二房'),
		(103, 21, '张', '独名', '张独名', 1, '内纪', '本生', 1, '长房')`)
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
	r.POST("/api/drafts/:id/review", d.ReviewDraft)

	w := collectBranchJSON(t, r, http.MethodPost, "/api/collect-tokens", `{"expires_days":30,"allow_append":true}`)
	var tok CollectToken
	_ = json.Unmarshal(w.Body.Bytes(), &tok)

	// 不选房支且同名同世 → 提示选择房支/世代
	w = collectBranchJSON(t, r, http.MethodPost, "/api/collect/"+tok.Token+"/submit",
		`{"target_member_name":"张同名","target_generation":21,"phone":"13900000000"}`)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "选择房支") {
		t.Fatalf("同名同世未选房支应提示: %d %s", w.Code, w.Body.String())
	}
	// 选二房 → 命中 102
	w = collectBranchJSON(t, r, http.MethodPost, "/api/collect/"+tok.Token+"/submit",
		`{"target_member_name":"张同名","target_generation":21,"branch_id":2,"phone":"13900000102"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("按房支补充失败: %d %s", w.Code, w.Body.String())
	}
	var draftID, entityID int64
	if err := database.QueryRow(`SELECT id, entity_id FROM edit_drafts WHERE action='update' ORDER BY id DESC LIMIT 1`).Scan(&draftID, &entityID); err != nil {
		t.Fatalf("读补充草稿失败: %v", err)
	}
	if entityID != 102 {
		t.Fatalf("应定位到二房成员 102，实际 %d", entityID)
	}
	// 草稿房支为二房
	var ps string
	var dm Member
	database.QueryRow(`SELECT payload FROM edit_drafts WHERE id=?`, draftID).Scan(&ps)
	_ = json.Unmarshal([]byte(ps), &dm)
	if dm.BranchID != 2 || dm.Branch != "二房" {
		t.Fatalf("补充草稿房支不对: id=%d name=%q", dm.BranchID, dm.Branch)
	}
	w = collectBranchJSON(t, r, http.MethodPost, "/api/drafts/"+itoa(draftID)+"/review", `{"action":"approve"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("补充审核失败: %d %s", w.Code, w.Body.String())
	}
	var p101, p102 string
	database.QueryRow(`SELECT COALESCE(phone,'') FROM members WHERE id=101`).Scan(&p101)
	database.QueryRow(`SELECT COALESCE(phone,'') FROM members WHERE id=102`).Scan(&p102)
	if p101 != "" || p102 != "13900000102" {
		t.Fatalf("按房支补充写错成员: 101=%q 102=%q", p101, p102)
	}
	// 选长房 → 命中 101（同名同世不同房支，不误认）
	w = collectBranchJSON(t, r, http.MethodPost, "/api/collect/"+tok.Token+"/submit",
		`{"target_member_name":"张同名","target_generation":21,"branch_id":1,"phone":"13900000101"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("按长房补充失败: %d %s", w.Code, w.Body.String())
	}
	database.QueryRow(`SELECT entity_id FROM edit_drafts WHERE action='update' ORDER BY id DESC LIMIT 1`).Scan(&entityID)
	if entityID != 101 {
		t.Fatalf("应定位到长房成员 101，实际 %d", entityID)
	}
	// 唯一同名成员但所选房支不符 → 拒绝，不改错人
	w = collectBranchJSON(t, r, http.MethodPost, "/api/collect/"+tok.Token+"/submit",
		`{"target_member_name":"张独名","target_generation":21,"branch_id":2,"phone":"13900000103"}`)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "房支") {
		t.Fatalf("房支不符应拒绝: %d %s", w.Code, w.Body.String())
	}
}

func TestCollectCrossBranchDisambiguation(t *testing.T) {
	_, database := newGenerationTestEnv(t)
	mustExec(t, database, `INSERT OR REPLACE INTO settings (key, value) VALUES ('family_surname','张'), ('family_name','张氏族谱')`)
	mustExec(t, database, `INSERT INTO branches (id, name, parent_id, path, level, sort_order) VALUES
		(1, '长房', 0, '1', 1, 1),
		(2, '二房', 0, '2', 1, 2)`)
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

	newToken := func() string {
		w := collectBranchJSON(t, r, http.MethodPost, "/api/collect-tokens", `{"expires_days":30}`)
		var tok CollectToken
		_ = json.Unmarshal(w.Body.Bytes(), &tok)
		return tok.Token
	}
	submit := func(token, body string) {
		t.Helper()
		w := collectBranchJSON(t, r, http.MethodPost, "/api/collect/"+token+"/submit", body)
		if w.Code != http.StatusOK {
			t.Fatalf("提交失败 %d: %s", w.Code, w.Body.String())
		}
	}
	tok1, tok2 := newToken(), newToken()
	// 同名同父同世：长房 vs 二房（同一 token 允许提交，不视为重复）
	submit(tok1, `{"surname":"张","given_name":"同名","gender":1,"generation":21,"father_name":"张父","branch_id":1}`)
	submit(tok1, `{"surname":"张","given_name":"同名","gender":1,"generation":21,"father_name":"张父","branch_id":2}`)
	// 另一 token 再提交一份同房支（长房）→ 同房支同名同父同世应仍给「疑似同一人」冲突
	submit(tok2, `{"surname":"张","given_name":"同名","gender":1,"generation":21,"father_name":"张父","branch_id":1}`)
	// 堂兄弟建议（同房支；不同房支的共同长辈名视为同名不同人，不连线），验证建议里带双方房支
	submit(tok1, `{"surname":"张","given_name":"甲","gender":1,"generation":21,"father_name":"张二","branch_id":1,
		"relatives":[{"relation":"伯父","name":"张大山"}]}`)
	submit(tok1, `{"surname":"张","given_name":"乙","gender":1,"generation":21,"father_name":"张三","branch_id":1,
		"relatives":[{"relation":"叔父","name":"张大山"}]}`)
	// 房支不同 → 自述「兄弟=张同名」不应连到二房的那位
	submit(tok1, `{"surname":"张","given_name":"兄甲","gender":1,"generation":21,"branch_id":1,
		"relatives":[{"relation":"兄弟","name":"张同名"}]}`)

	w := collectBranchJSON(t, r, http.MethodPost, "/api/collect-cross/run", `{}`)
	if w.Code != http.StatusOK {
		t.Fatalf("运行比对失败: %d %s", w.Code, w.Body.String())
	}
	w = collectBranchJSON(t, r, http.MethodGet, "/api/collect-cross/suggestions?status=pending", "")
	if w.Code != http.StatusOK {
		t.Fatalf("查询比对失败: %d %s", w.Code, w.Body.String())
	}
	var out struct {
		Items []CrossSuggestion `json:"items"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("解析比对失败: %v %s", err, w.Body.String())
	}
	samePersonCount, branchDiffCount := 0, 0
	for _, s := range out.Items {
		if s.Kind == "conflict" && strings.Contains(s.Title, "同名同父同世，疑似同一人或重复采集") {
			samePersonCount++
			if s.SubjectA.Branch != "长房" || s.SubjectB.Branch != "长房" {
				t.Fatalf("疑似同一人冲突只应出现在同房支: %+v %+v", s.SubjectA, s.SubjectB)
			}
		}
		if s.Kind == "conflict" && strings.Contains(s.Title, "同名但房支不同") {
			branchDiffCount++
			if !strings.Contains(s.Reason, "按房支判定同名不同人") {
				t.Fatalf("房支不同冲突应说明判为不同人: %s", s.Reason)
			}
		}
	}
	if samePersonCount != 1 {
		t.Fatalf("同房支同名同父同世应有 1 条疑似同一人冲突，实际 %d", samePersonCount)
	}
	if branchDiffCount != 2 {
		t.Fatalf("长房/二房三份采集应产生 2 条房支不同冲突，实际 %d", branchDiffCount)
	}
	// 堂兄弟建议：跨房支仍产出，且双方房支写进建议
	var cousin *CrossSuggestion
	for i := range out.Items {
		s := &out.Items[i]
		if s.Kind == "relation" && s.Relation == "堂兄弟" && strings.Contains(s.Title, "张甲、张乙") {
			cousin = s
		}
	}
	if cousin == nil {
		t.Fatalf("没有产出跨房支堂兄弟建议: %s", dumpSuggestions(out.Items))
	}
	if cousin.SubjectA.Branch != "长房" || cousin.SubjectB.Branch != "长房" {
		t.Fatalf("建议里未带双方房支: %+v / %+v", cousin.SubjectA, cousin.SubjectB)
	}
	// 兄弟自述（长房兄甲 → 张同名）：只可连到长房两位，不可连到二房那位
	for _, s := range out.Items {
		if s.Kind != "relation" {
			continue
		}
		if strings.Contains(s.Title, "张兄甲") && strings.Contains(s.Title, "张同名") {
			if s.SubjectA.Branch == "二房" || s.SubjectB.Branch == "二房" {
				t.Fatalf("房支不同的同名被误连: %s (%s / %s)", s.Title, s.SubjectA.Branch, s.SubjectB.Branch)
			}
		}
		if strings.Contains(s.Title, "张甲") && strings.Contains(s.Title, "张同名") {
			t.Fatalf("同名不同父不应被连线: %s", s.Title)
		}
	}
}
