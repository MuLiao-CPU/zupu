package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

// P1 回归①：夫妻互指（两条配偶记录都未回填 linked_member_id）+ 过继挂
// father_id + mother_spouse_id（嗣母是配偶记录）时，必须用读时归一
// （ResolveSpouseLinkedMembers）把 mother_spouse_id 解析到成员本人——
// 否则嗣母成员页子女栏会漏掉嗣子。
func TestAdoptionMotherLinkedReadTimeResolve(t *testing.T) {
	h, database := newGenerationTestEnv(t)
	mustExec(t, database, `INSERT INTO members
		(id, generation, surname, given_name, name, gender, father_id, mother_id, mother_spouse_id, record_type, clan_type) VALUES
		(1100, 21, '张', '父', '张父', 1, 0, 0, 0, '内纪', '本生'),
		(1141, 22, '张', '兄', '张兄', 1, 1100, 0, 0, '内纪', '本生'),
		(1138, 22, '某', '甲妻', '某甲妻', 2, 1100, 0, 0, '内纪', '本生'),
		(1139, 22, '李', '乙夫', '李乙夫', 1, 0, 0, 0, '内纪', '入赘'),
		(1264, 23, '张', '嗣女', '张嗣女', 2, 1141, 0, 0, '内纪', '嗣子')`)
	// 夫妻互指：两条配偶记录都只有姓名，linked_member_id 都是 0（读时归一）
	mustExec(t, database, `INSERT INTO spouses (id, member_id, surname, given_name, name, type, sort_order) VALUES
		(836, 1138, '李', '乙夫', '李乙夫', '正配', 1),
		(837, 1139, '某', '甲妻', '某甲妻', '正配', 1)`)
	// 过继只挂 嗣父 1139 + 嗣母配偶记录 837（child 本身生父是 1141）
	mustExec(t, database, `INSERT INTO member_adoptions (member_id, father_id, kind, mother_id, mother_spouse_id)
		VALUES (1264, 1139, '嗣父', 0, 837)`)

	children := func(id int64) map[int64]Member {
		t.Helper()
		w := callHandlerWithParams(h.Children,
			httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/members/%d/children", id), nil),
			gin.Params{{Key: "id", Value: fmt.Sprint(id)}})
		if w.Code != http.StatusOK {
			t.Fatalf("children(%d) = %d %s", id, w.Code, w.Body.String())
		}
		var list []Member
		if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
			t.Fatalf("children(%d) 解析失败: %v body=%s", id, err, w.Body.String())
		}
		out := map[int64]Member{}
		for _, ch := range list {
			out[ch.ID] = ch
		}
		return out
	}

	// 嗣母（成员 1138）页：必须看到嗣女，标嗣母，且母亲直达本人成员页
	kids := children(1138)
	my, ok := kids[1264]
	if !ok {
		t.Fatalf("嗣母某甲妻(1138)子女栏漏了嗣女 1264: %+v", kids)
	}
	if my.ChildAdoptKind != "嗣母" {
		t.Fatalf("某甲妻(1138)页嗣女应标嗣母，实际 %q", my.ChildAdoptKind)
	}
	if my.ChildMotherLabel != "嗣母" || my.ChildMotherID != 1138 || my.ChildMotherName != "某甲妻" {
		t.Fatalf("嗣女母亲应标嗣母某甲妻(1138): label=%q id=%d name=%q",
			my.ChildMotherLabel, my.ChildMotherID, my.ChildMotherName)
	}
	// 嗣父（成员 1139）页：看到嗣女，标嗣父；母亲栏仍指向嗣母某甲妻
	kids = children(1139)
	my, ok = kids[1264]
	if !ok || my.ChildAdoptKind != "嗣父" {
		t.Fatalf("嗣父李乙夫(1139)页嗣女应标嗣父: %+v", my)
	}
	if my.ChildMotherLabel != "嗣母" || my.ChildMotherID != 1138 {
		t.Fatalf("李乙夫页嗣女母亲应标嗣母某甲妻(1138): label=%q id=%d", my.ChildMotherLabel, my.ChildMotherID)
	}
	// 配偶页 837（某甲妻的记录，所属李乙夫）：子女应含嗣女
	sh := &SpouseHandler{DB: database}
	w := callHandlerWithParams(sh.Get,
		httptest.NewRequest(http.MethodGet, "/api/spouses/837", nil),
		gin.Params{{Key: "id", Value: "837"}})
	if w.Code != http.StatusOK {
		t.Fatalf("GET /spouses/837 = %d %s", w.Code, w.Body.String())
	}
	var resp spouseDetailResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析配偶详情失败: %v", err)
	}
	found := false
	for _, ch := range resp.Children {
		if ch.ID == 1264 && ch.AdoptKind == "嗣母" {
			found = true
		}
	}
	if !found {
		t.Fatalf("某甲妻配偶页(837)子女应含嗣女 1264 标嗣母: %+v", resp.Children)
	}
	// 读时归一不写库：linked_member_id 仍为 0
	for _, sid := range []int64{836, 837} {
		var got int64
		if err := database.QueryRow(`SELECT COALESCE(linked_member_id,0) FROM spouses WHERE id=?`, sid).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != 0 {
			t.Fatalf("读时归一不应回填 spouse %d linked_member_id=%d", sid, got)
		}
	}
}
