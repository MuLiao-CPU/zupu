package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

// 外网访问地址（settings.public_base_url）回归测试（2026-12-30）：
// 问题：管理员从局域网 IP 访问后台时，采集链接被拼成 http://192.168.x.x:端口/collect/<token>，
// 在别人手机微信里打不开（不是公网地址）。
// 口径：
//   - settings.public_base_url 为空 = 跟随当前访问地址（前端 location.origin，保持原行为）；
//   - 非空（如 https://zupu.example.com:8443，可带端口/路径前缀）= 采集链接一律用它做前缀；
//   - 保存校验：必须 http(s):// 开头、去尾斜杠、非法值 400 且不落库；
//   - 自动获取只能从请求头（Host / X-Forwarded-Host）识别公网域名，内网 IP 一律不自动填。

func TestNormalizePublicBaseURL(t *testing.T) {
	okCases := []struct{ in, want string }{
		{"", ""},
		{"   ", ""},
		{"https://zupu.example.com:8443", "https://zupu.example.com:8443"},
		{"https://zupu.example.com:8443/", "https://zupu.example.com:8443"},
		{"https://zupu.example.com:8443///", "https://zupu.example.com:8443"},
		{"HTTPS://Zupu.Example.COM:8443", "https://zupu.example.com:8443"}, // scheme/域名小写化
		{"https://example.com/zupu/", "https://example.com/zupu"},         // 路径前缀保留，去尾斜杠
		{"https://example.com/zupu", "https://example.com/zupu"},
		{"https://example.com/", "https://example.com"},
		{"http://192.168.1.5:8080", "http://192.168.1.5:8080"}, // 允许手动填（不阻止），但自动获取不会填它
		{"http://localhost:8080", "http://localhost:8080"},
		{"http://[::1]:8080", "http://[::1]:8080"},
		{"https://zupu.example.com:443/", "https://zupu.example.com:443"}, // 端口原样保留
	}
	for _, c := range okCases {
		got, err := NormalizePublicBaseURL(c.in)
		if err != nil {
			t.Fatalf("NormalizePublicBaseURL(%q) 不该报错: %v", c.in, err)
		}
		if got != c.want {
			t.Fatalf("NormalizePublicBaseURL(%q) = %q, want %q", c.in, got, c.want)
		}
	}

	badCases := []string{
		"zupu.example.com",               // 缺 scheme
		"ftp://zupu.example.com",         // 非 http(s)
		"http://",                        // 缺主机名
		"https://",                       // 缺主机名
		"https://exa mple.com",           // 含空格
		"https://zupu.example.com:99999", // 端口越界
		"https://zupu.example.com:abc",   // 端口非数字
		"https://zupu.example.com:",      // 尾冒号空端口
		"https://user:pass@example.com",  // 用户名密码
		"https://zupu.example.com?x=1",   // 查询串
		"https://zupu.example.com#top",   // 片段
		"//zupu.example.com",             // 协议相对，缺 scheme
	}
	for _, in := range badCases {
		if got, err := NormalizePublicBaseURL(in); err == nil {
			t.Fatalf("NormalizePublicBaseURL(%q) 应报错，实际返回 %q", in, got)
		}
	}
}

func TestPublicBaseURLSettingsAndCollectLinks(t *testing.T) {
	_, database := newGenerationTestEnv(t)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set("role", RoleSuperAdmin)
		c.Set("user_id", 1)
		c.Set("username", "tester")
		c.Next()
	})
	sh := &SettingsHandler{DB: database}
	ch := &CollectHandler{DB: database}
	r.GET("/api/settings/public-base-url", sh.GetPublicBaseURL)
	r.PUT("/api/settings/public-base-url", sh.UpdatePublicBaseURL)
	r.GET("/api/collect-tokens", ch.ListTokens)
	r.POST("/api/collect-tokens", ch.CreateToken)
	r.PUT("/api/collect-tokens/:id", ch.UpdateToken)

	getBase := func() map[string]interface{} {
		t.Helper()
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/settings/public-base-url", nil))
		if w.Code != http.StatusOK {
			t.Fatalf("GET public-base-url 失败 %d: %s", w.Code, w.Body.String())
		}
		var out map[string]interface{}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatalf("解析 GET 失败: %v", err)
		}
		return out
	}
	putBase := func(body string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPut, "/api/settings/public-base-url", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		r.ServeHTTP(w, req)
		return w
	}
	createToken := func() CollectToken {
		t.Helper()
		w := collectJSON(t, r, http.MethodPost, "/api/collect-tokens", `{"note":"测试"}`)
		if w.Code != http.StatusOK {
			t.Fatalf("生成 token 失败 %d: %s", w.Code, w.Body.String())
		}
		var tok CollectToken
		if err := json.Unmarshal(w.Body.Bytes(), &tok); err != nil || tok.Token == "" {
			t.Fatalf("token 返回不对: %s (%v)", w.Body.String(), err)
		}
		return tok
	}
	listTokens := func() []CollectToken {
		t.Helper()
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/collect-tokens", nil))
		if w.Code != http.StatusOK {
			t.Fatalf("列出 token 失败 %d: %s", w.Code, w.Body.String())
		}
		var list []CollectToken
		if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
			t.Fatalf("解析 token 列表失败: %v", err)
		}
		return list
	}

	// 1) 默认未设置：public_base_url 为空 → 链接由前端回退当前访问地址，后端 url 为空串
	if got := PublicBaseURL(database); got != "" {
		t.Fatalf("默认 PublicBaseURL = %q, want 空", got)
	}
	base := getBase()
	if v, _ := base["public_base_url"].(string); v != "" {
		t.Fatalf("GET 默认 public_base_url = %q, want 空", v)
	}
	if v, _ := base["source"].(string); v != "request" {
		t.Fatalf("默认 source = %q, want request", v)
	}
	if v, _ := base["effective_base_url"].(string); v != "http://example.com" {
		t.Fatalf("默认 effective_base_url = %q, want http://example.com", v)
	}
	tok0 := createToken()
	if tok0.URL != "" {
		t.Fatalf("未设置外网地址时 token.url 应为空（前端回退 location.origin），实际 %q", tok0.URL)
	}

	// 2) 保存外网地址（带端口，尾斜杠被去掉）→ 新 token 的 url 带此前缀
	if w := putBase(`{"public_base_url":"https://zupu.test:8443/"}`); w.Code != http.StatusOK {
		t.Fatalf("保存外网地址失败 %d: %s", w.Code, w.Body.String())
	}
	var saved map[string]interface{}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/settings/public-base-url", nil))
	_ = json.Unmarshal(w.Body.Bytes(), &saved)
	if v, _ := saved["public_base_url"].(string); v != "https://zupu.test:8443" {
		t.Fatalf("保存后 public_base_url = %q, want https://zupu.test:8443（去尾斜杠）", v)
	}
	if v, _ := saved["source"].(string); v != "setting" {
		t.Fatalf("保存后 source = %q, want setting", v)
	}
	if v, _ := saved["effective_base_url"].(string); v != "https://zupu.test:8443" {
		t.Fatalf("保存后 effective_base_url = %q", v)
	}
	tok1 := createToken()
	if want := "https://zupu.test:8443/collect/" + tok1.Token; tok1.URL != want {
		t.Fatalf("生成 token 的 url = %q, want %q", tok1.URL, want)
	}
	// 列表里既有新 token（带前缀）也有旧 token（同样按当前设置拼前缀）
	list := listTokens()
	if len(list) != 2 {
		t.Fatalf("token 列表数量 = %d, want 2", len(list))
	}
	for _, tk := range list {
		if want := "https://zupu.test:8443/collect/" + tk.Token; tk.URL != want {
			t.Fatalf("列表 url = %q, want %q", tk.URL, want)
		}
	}
	// 修改 token（停用/备注）返回的 url 也带前缀
	w = collectJSON(t, r, http.MethodPut, "/api/collect-tokens/"+itoa(tok1.ID), `{"note":"改备注"}`)
	if w.Code != http.StatusOK {
		t.Fatalf("修改 token 失败 %d: %s", w.Code, w.Body.String())
	}
	var upd CollectToken
	_ = json.Unmarshal(w.Body.Bytes(), &upd)
	if want := "https://zupu.test:8443/collect/" + tok1.Token; upd.URL != want {
		t.Fatalf("修改 token 返回 url = %q, want %q", upd.URL, want)
	}

	// 3) 非法值：400 且不改动已保存的值
	for _, bad := range []string{
		`{"public_base_url":"zupu.test:8443"}`,
		`{"public_base_url":"ftp://zupu.test"}`,
		`{"public_base_url":"https://zu pu.test"}`,
		`{"public_base_url":"https://zupu.test:99999"}`,
		`{"public_base_url":"https://zupu.test?x=1"}`,
	} {
		if w := putBase(bad); w.Code != http.StatusBadRequest {
			t.Fatalf("非法值 %s 应 400，实际 %d: %s", bad, w.Code, w.Body.String())
		}
	}
	if got := PublicBaseURL(database); got != "https://zupu.test:8443" {
		t.Fatalf("非法提交后 public_base_url 被改成了 %q", got)
	}
	if w := putBase(`{"public_base_url":"https://zupu.test:8443"}`); w.Code != http.StatusOK {
		t.Fatalf("合法值保存失败: %d %s", w.Code, w.Body.String())
	}

	// 4) 可带路径前缀：https://example.com/zupu/ → 前缀 https://example.com/zupu
	if w := putBase(`{"public_base_url":"https://example.com/zupu/"}`); w.Code != http.StatusOK {
		t.Fatalf("保存带路径前缀失败 %d: %s", w.Code, w.Body.String())
	}
	tok2 := createToken()
	if want := "https://example.com/zupu/collect/" + tok2.Token; tok2.URL != want {
		t.Fatalf("带路径前缀 url = %q, want %q", tok2.URL, want)
	}

	// 5) 清空 → 回退当前访问地址（url 回到空串，前端用 location.origin）
	if w := putBase(`{"public_base_url":""}`); w.Code != http.StatusOK {
		t.Fatalf("清空失败 %d: %s", w.Code, w.Body.String())
	}
	if got := PublicBaseURL(database); got != "" {
		t.Fatalf("清空后 PublicBaseURL = %q, want 空", got)
	}
	if v, _ := getBase()["source"].(string); v != "request" {
		t.Fatalf("清空后 source = %q, want request", v)
	}
	for _, tk := range listTokens() {
		if tk.URL != "" {
			t.Fatalf("清空后 token.url 应为空（前端回退 location.origin），实际 %q", tk.URL)
		}
	}
	tok3 := createToken()
	if tok3.URL != "" {
		t.Fatalf("清空后新建 token.url 应为空，实际 %q", tok3.URL)
	}

	// 6) 库里历史非法值：按未设置处理（不拼坏链接）
	mustExec(t, database, `INSERT OR REPLACE INTO settings (key, value) VALUES ('public_base_url', 'not-a-url')`)
	if got := PublicBaseURL(database); got != "" {
		t.Fatalf("非法历史值应回落为空，实际 %q", got)
	}
}

func TestDetectPublicBaseURL(t *testing.T) {
	_, database := newGenerationTestEnv(t)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set("role", RoleSuperAdmin)
		c.Set("user_id", 1)
		c.Set("username", "tester")
		c.Next()
	})
	sh := &SettingsHandler{DB: database}
	r.GET("/api/settings/public-base-url/detect", sh.DetectPublicBaseURL)

	detect := func(host string, hdr map[string]string) map[string]interface{} {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/settings/public-base-url/detect", nil)
		req.Host = host
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("detect 失败 %d: %s", w.Code, w.Body.String())
		}
		var out map[string]interface{}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatalf("解析 detect 响应失败: %v", err)
		}
		return out
	}

	// 内网 IP / 本机 / 内网短名 / CGNAT：一律不自动填（绝不把内网地址当外网地址）
	for _, host := range []string{
		"192.168.1.10:8080",
		"10.0.0.5:8080",
		"172.16.0.9",
		"127.0.0.1:8080",
		"localhost:8080",
		"[::1]:8080",
		"100.64.1.2:8080",
		"zupu:8080",
		"nas.local:8080",
	} {
		got := detect(host, nil)
		if v, _ := got["is_private"].(bool); !v {
			t.Fatalf("host=%q 应判为内网，实际 is_private=%v", host, got["is_private"])
		}
		if v, _ := got["detected_base_url"].(string); v != "" {
			t.Fatalf("host=%q 不该自动填外网地址，实际 %q", host, v)
		}
		if v, _ := got["reason"].(string); v == "" {
			t.Fatalf("host=%q 应给出「请手动填写」的说明", host)
		}
	}

	// 反向代理带了公网域名（X-Forwarded-Host + X-Forwarded-Proto）→ 给出候选值并说明来源
	got := detect("10.0.0.5:8080", map[string]string{
		"X-Forwarded-Host":  "zupu.example.com:8443",
		"X-Forwarded-Proto": "https",
	})
	if v, _ := got["is_private"].(bool); v {
		t.Fatalf("公网域名不该判为内网: %v", got)
	}
	if v, _ := got["detected_base_url"].(string); v != "https://zupu.example.com:8443" {
		t.Fatalf("detected_base_url = %q, want https://zupu.example.com:8443", v)
	}
	if v, _ := got["from"].(string); v != "X-Forwarded-Host" {
		t.Fatalf("from = %q, want X-Forwarded-Host", v)
	}
	if v, _ := got["proto_from"].(string); v != "X-Forwarded-Proto" {
		t.Fatalf("proto_from = %q, want X-Forwarded-Proto", v)
	}

	// 多级代理（逗号分隔）：取最左边（客户端访问的原始值）
	got = detect("10.0.0.5:8080", map[string]string{
		"X-Forwarded-Host":  "zupu.example.com, internal.proxy",
		"X-Forwarded-Proto": "https,http",
	})
	if v, _ := got["detected_base_url"].(string); v != "https://zupu.example.com" {
		t.Fatalf("多级代理 detected_base_url = %q, want https://zupu.example.com", v)
	}

	// 直接从公网域名访问（Host 头就是域名）→ 也能识别，来源标 Host
	got = detect("zupu.example.com:8443", nil)
	if v, _ := got["detected_base_url"].(string); v != "http://zupu.example.com:8443" {
		t.Fatalf("Host 公网域名 detected_base_url = %q, want http://zupu.example.com:8443", v)
	}
	if v, _ := got["from"].(string); v != "Host" {
		t.Fatalf("from = %q, want Host", v)
	}

	// 反代头里也是内网 IP → 仍不自动填
	got = detect("10.0.0.5:8080", map[string]string{
		"X-Forwarded-Host":  "192.168.1.10:8080",
		"X-Forwarded-Proto": "http",
	})
	if v, _ := got["detected_base_url"].(string); v != "" {
		t.Fatalf("反代头是内网 IP 时不该自动填，实际 %q", v)
	}
}
