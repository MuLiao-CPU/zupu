package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"familytree/internal/config"
	dbpkg "familytree/internal/db"

	"github.com/gin-gonic/gin"
)

// 世系图节点主色（settings.tree_male_color / tree_female_color）回归测试：
// 默认值 = 改前色；PUT 可改（大小写归一）；不传该字段保持原值；非法值 400 且不落库；空串恢复默认。
func TestTreeColorSettings(t *testing.T) {
	cfg := &config.Config{DataDir: t.TempDir(), AdminUser: "admin", AdminPass: "pass"}
	database, err := dbpkg.Init(cfg)
	if err != nil {
		t.Fatalf("初始化测试库失败: %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })

	if got := TreeMaleColor(database); got != DefaultTreeMaleColor {
		t.Fatalf("默认男色 = %s, want %s", got, DefaultTreeMaleColor)
	}
	if got := TreeFemaleColor(database); got != DefaultTreeFemaleColor {
		t.Fatalf("默认女色 = %s, want %s", got, DefaultTreeFemaleColor)
	}

	gin.SetMode(gin.TestMode)
	h := &SettingsHandler{DB: database}
	r := gin.New()
	r.GET("/api/settings/family-surname", h.GetFamilySurname)
	r.PUT("/api/settings/family-surname", h.UpdateFamilySurname)

	put := func(body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPut, "/api/settings/family-surname", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		r.ServeHTTP(w, req)
		return w
	}
	get := func() map[string]interface{} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/settings/family-surname", nil))
		if w.Code != http.StatusOK {
			t.Fatalf("GET 失败: %d %s", w.Code, w.Body.String())
		}
		var out map[string]interface{}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatalf("解析 GET 响应失败: %v", err)
		}
		return out
	}

	if v, _ := get()["tree_male_color"].(string); v != DefaultTreeMaleColor {
		t.Fatalf("GET 默认 tree_male_color = %q, want %s", v, DefaultTreeMaleColor)
	}
	if v, _ := get()["tree_female_color"].(string); v != DefaultTreeFemaleColor {
		t.Fatalf("GET 默认 tree_female_color = %q, want %s", v, DefaultTreeFemaleColor)
	}

	// 改女儿色（大写输入 → 小写落库）
	if w := put(`{"tree_female_color":"#DDE7FA"}`); w.Code != http.StatusOK {
		t.Fatalf("改女色失败: %d %s", w.Code, w.Body.String())
	}
	if got := TreeFemaleColor(database); got != "#dde7fa" {
		t.Fatalf("落库女色 = %s, want #dde7fa", got)
	}
	if got := TreeMaleColor(database); got != DefaultTreeMaleColor {
		t.Fatalf("只改女色时男色应保持默认，实际 %s", got)
	}
	if v, _ := get()["tree_female_color"].(string); v != "#dde7fa" {
		t.Fatalf("GET 女色 = %q, want #dde7fa", v)
	}

	// 只改别的字段（不传颜色）→ 保持
	if w := put(`{"surname":"李"}`); w.Code != http.StatusOK {
		t.Fatalf("部分更新失败: %d %s", w.Code, w.Body.String())
	}
	if got := TreeFemaleColor(database); got != "#dde7fa" {
		t.Fatalf("未传颜色时应保持原值，实际 %s", got)
	}

	// 改男色
	if w := put(`{"tree_male_color":"#d4e0f2"}`); w.Code != http.StatusOK {
		t.Fatalf("改男色失败: %d %s", w.Code, w.Body.String())
	}
	if got := TreeMaleColor(database); got != "#d4e0f2" {
		t.Fatalf("落库男色 = %s, want #d4e0f2", got)
	}

	// 非法颜色 → 400，且原值不动（包括同一请求里别的字段也不半写）
	if w := put(`{"tree_female_color":"blue","tree_male_color":"#d4e0f2"}`); w.Code != http.StatusBadRequest {
		t.Fatalf("非法颜色应 400，实际 %d %s", w.Code, w.Body.String())
	}
	if got := TreeFemaleColor(database); got != "#dde7fa" {
		t.Fatalf("非法值不应落库，实际 %s", got)
	}

	// 空串 = 恢复默认
	if w := put(`{"tree_female_color":""}`); w.Code != http.StatusOK {
		t.Fatalf("恢复默认失败: %d %s", w.Code, w.Body.String())
	}
	if got := TreeFemaleColor(database); got != DefaultTreeFemaleColor {
		t.Fatalf("空串应恢复默认女色，实际 %s", got)
	}
	// PUT 响应也带回当前两色（方便前端立刻刷新）
	if w := put(`{"tree_female_color":"#dde7fa"}`); w.Code != http.StatusOK {
		var out map[string]interface{}
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		if out["tree_female_color"] != "#dde7fa" || out["tree_male_color"] != "#d4e0f2" {
			t.Fatalf("PUT 响应颜色不对: %v", out)
		}
	}
}
