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

// 宝塔式方位快捷添加开关（settings.tree_quick_add）回归测试：
// 默认关；PUT 可开/关；不传该字段时保持原值（不误关）；GET /settings/family-surname 能读回。
func TestTreeQuickAddSetting(t *testing.T) {
	cfg := &config.Config{DataDir: t.TempDir(), AdminUser: "admin", AdminPass: "pass"}
	database, err := dbpkg.Init(cfg)
	if err != nil {
		t.Fatalf("初始化测试库失败: %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })

	if TreeQuickAdd(database) {
		t.Fatal("tree_quick_add 默认应为关")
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

	if v, _ := get()["tree_quick_add"].(bool); v {
		t.Fatal("GET 默认应返回 tree_quick_add=false")
	}
	if w := put(`{"tree_quick_add":true}`); w.Code != http.StatusOK {
		t.Fatalf("开启失败: %d %s", w.Code, w.Body.String())
	}
	if !TreeQuickAdd(database) {
		t.Fatal("开启后 TreeQuickAdd 应为 true")
	}
	if v, ok := get()["tree_quick_add"].(bool); !ok || !v {
		t.Fatalf("GET 应返回 tree_quick_add=true，实际 %v", get()["tree_quick_add"])
	}

	// 只改别的字段（不传 tree_quick_add）→ 保持开启，不误关
	if w := put(`{"surname":"李"}`); w.Code != http.StatusOK {
		t.Fatalf("部分更新失败: %d %s", w.Code, w.Body.String())
	}
	if !TreeQuickAdd(database) {
		t.Fatal("未传 tree_quick_add 时应保持原值（开启）")
	}

	if w := put(`{"tree_quick_add":false}`); w.Code != http.StatusOK {
		t.Fatalf("关闭失败: %d %s", w.Code, w.Body.String())
	}
	if TreeQuickAdd(database) {
		t.Fatal("关闭后 TreeQuickAdd 应为 false")
	}
	if v, _ := get()["tree_quick_add"].(bool); v {
		t.Fatal("GET 关闭后应返回 tree_quick_add=false")
	}
}
