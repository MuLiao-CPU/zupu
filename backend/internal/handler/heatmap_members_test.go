package handler

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	_ "github.com/mattn/go-sqlite3"
)

// 热力明细回归：
//  1. 历史缺陷：/heatmap/members 先 LIMIT 1000 再在 Go 里按区域过滤，
//     1000 名之后的同市成员会被截掉（地图 3 人、明细 1 人）。
//  2. 重名：两个同名成员的记录都必须保留，且各自 id 不同。
//  3. 全量明细接口返回预计算省市键，前端可本地筛选。
func TestHeatmapMembersNotTruncatedAndKeepsDuplicateNames(t *testing.T) {
	db, err := sql.Open("sqlite3", ":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE members (
		id INTEGER PRIMARY KEY, name TEXT, generation INTEGER, branch TEXT,
		native_place TEXT, current_place TEXT, burial_place TEXT, death_gregorian TEXT
	)`); err != nil {
		t.Fatalf("create members: %v", err)
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	ins, err := tx.Prepare(`INSERT INTO members (id, name, generation, branch, native_place, current_place, burial_place, death_gregorian) VALUES (?,?,?,?,?,?,?,?)`)
	if err != nil {
		t.Fatalf("prepare: %v", err)
	}
	// 前 1000 名（按 generation,id 排序在前）都在长沙市；目标 3 人在 33 世，排在 1000 名之后。
	for i := 1; i <= 1000; i++ {
		if _, err := ins.Exec(i, "填充", 1, "长房", "湖南省长沙市", "", "", ""); err != nil {
			t.Fatalf("insert filler %d: %v", i, err)
		}
	}
	targets := []struct {
		id                   int64
		name                 string
		native, current, bur string
		death                string
	}{
		{1001, "李重名", "湖南省邵阳市隆回县", "广东省广州市", "福建省泉州市安溪县凤山", "1990"},
		{1002, "李重名", "湖南省邵阳市新宁县", "", "合葬于福建省泉州市安溪县凤山", ""},
		{1003, "李邵阳", "湖南省邵阳市", "", "湖南省邵阳市", ""},
	}
	for _, x := range targets {
		if _, err := ins.Exec(x.id, x.name, 33, "三房", x.native, x.current, x.bur, x.death); err != nil {
			t.Fatalf("insert target %d: %v", x.id, err)
		}
	}
	if err := ins.Close(); err != nil {
		t.Fatalf("close insert: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}

	h := &HeatmapHandler{DB: db}
	// 旧实现下这里只会取前 1000 行（全是长沙），邵阳市明细为 0；修复后应为 3。
	w := callHandler(h.GetHeatmapMembers, httptest.NewRequest(http.MethodGet,
		"/api/heatmap/members?field=native&province=%E6%B9%96%E5%8D%97%E7%9C%81&city=%E9%82%B5%E9%98%B3%E5%B8%82", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("GetHeatmapMembers: %d %s", w.Code, w.Body.String())
	}
	var resp struct {
		List []heatMemberRow `json:"list"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(resp.List) != 3 {
		t.Fatalf("邵阳市籍贯明细应为 3 人，实际 %d 人：%+v", len(resp.List), resp.List)
	}
	ids := map[int64]bool{}
	dup := 0
	for _, m := range resp.List {
		ids[m.ID] = true
		if m.Name == "李重名" {
			dup++
		}
		if m.NativeCity != "邵阳市" || m.NativeProvince != "湖南省" {
			t.Fatalf("省市键预计算错误：%+v", m)
		}
		if m.ID == 1002 && !m.CurrentFromNative {
			t.Fatalf("未迁出者应标记 current_from_native：%+v", m)
		}
	}
	if len(ids) != 3 || !ids[1001] || !ids[1002] || !ids[1003] {
		t.Fatalf("明细 id 不完整：%v", ids)
	}
	if dup != 2 {
		t.Fatalf("同名两人应各保留一条，实际同名 %d 条", dup)
	}

	// 葬地维度：两人葬在泉州市（含「合葬于」前缀）
	w = callHandler(h.GetHeatmapMembers, httptest.NewRequest(http.MethodGet,
		"/api/heatmap/members?field=burial&province=%E7%A6%8F%E5%BB%BA%E7%9C%81&city=%E6%B3%89%E5%B7%9E%E5%B8%82", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("GetHeatmapMembers burial: %d %s", w.Code, w.Body.String())
	}
	resp.List = nil
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode burial: %v", err)
	}
	if len(resp.List) != 2 {
		t.Fatalf("泉州市葬地明细应为 2 人，实际 %d 人", len(resp.List))
	}
	for _, m := range resp.List {
		if m.BurialProvince != "福建省" || m.BurialCity != "泉州市" {
			t.Fatalf("葬地省市键错误：%+v", m)
		}
	}

	// 全量明细接口：不筛区域时返回全部 1003 人，带 id / 省市键 / 类别
	w = callHandler(h.GetHeatmapMembersAll, httptest.NewRequest(http.MethodGet, "/api/heatmap/members/all", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("GetHeatmapMembersAll: %d %s", w.Code, w.Body.String())
	}
	var allResp struct {
		Total int             `json:"total"`
		List  []heatMemberRow `json:"list"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &allResp); err != nil {
		t.Fatalf("decode all: %v", err)
	}
	if allResp.Total != 1003 || len(allResp.List) != 1003 {
		t.Fatalf("全量明细应为 1003 人，实际 total=%d len=%d", allResp.Total, len(allResp.List))
	}
	seen := map[int64]bool{}
	for _, m := range allResp.List {
		seen[m.ID] = true
	}
	if !seen[1001] || !seen[1002] || !seen[1003] {
		t.Fatalf("全量明细缺少目标成员")
	}
}

// 非管理员角色：完整明细接口仍返回预计算的省 / 市键（供前端本地筛选），
// 但原始地址按既有隐私口径脱敏到市一级。
func TestHeatmapMembersAllMasksButKeepsRegionKeys(t *testing.T) {
	db, err := sql.Open("sqlite3", ":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer db.Close()
	if _, err := db.Exec(`CREATE TABLE members (
		id INTEGER PRIMARY KEY, name TEXT, generation INTEGER, branch TEXT,
		native_place TEXT, current_place TEXT, burial_place TEXT, death_gregorian TEXT
	)`); err != nil {
		t.Fatalf("create members: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO members (id, name, generation, branch, native_place, current_place, burial_place, death_gregorian) VALUES
		(1, '李甲', 3, '长房', '湖南省邵阳市隆回县', '', '合葬于福建省泉州市安溪县凤山', ''),
		(2, '李乙', 3, '长房', '湖南省邵阳市新宁县', '', '', '')`); err != nil {
		t.Fatalf("insert: %v", err)
	}
	h := &HeatmapHandler{DB: db}
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/heatmap/members/all", nil)
	c.Set("role", RoleMember)
	c.Set("username", "tester")
	h.GetHeatmapMembersAll(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d %s", w.Code, w.Body.String())
	}
	var resp struct {
		Full bool            `json:"full"`
		List []heatMemberRow `json:"list"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if resp.Full || len(resp.List) != 2 {
		t.Fatalf("full=%v len=%d", resp.Full, len(resp.List))
	}
	m := resp.List[0]
	if m.NativePlace != "湖南省邵阳市" || m.BurialPlace != "福建省泉州市" {
		t.Fatalf("非管理员原始地址应脱敏到市：%+v", m)
	}
	if m.NativeProvince != "湖南省" || m.NativeCity != "邵阳市" || m.BurialProvince != "福建省" || m.BurialCity != "泉州市" {
		t.Fatalf("脱敏后省市键仍应正确：%+v", m)
	}
}
