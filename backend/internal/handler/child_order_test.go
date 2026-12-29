package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func childIDs(list []Member) []int64 {
	ids := []int64{}
	for _, m := range list {
		ids = append(ids, m.ID)
	}
	return ids
}

func equalIDs(a, b []int64) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestChildrenSeniorityOrder(t *testing.T) {
	h, database := newGenerationTestEnv(t)
	// 虚构：父1；子2长子(无生年) 子3次子(1990) 女4(1988) 女5长女(无生年)
	// 自动：出生混排骨架 女4(1988) 子3(1990) 无生年按id 子2 女5；
	// 同性rank校正：子位[子3,子2]→[子2,子3]，女位[女4,女5]→[女5,女4]
	// 结果 [5,2,3,4]（长女、长子、次子、次女）——男女混排、rank 只校正同性。
	mustExec(t, database, `INSERT INTO members (id, generation, surname, given_name, name, gender, father_id, rank, birth_gregorian, record_type, clan_type) VALUES
		(1, 20, '某', '父甲', '某父甲', 1, 0, '', '', '内纪', '本生'),
		(2, 21, '某', '长子甲', '某长子甲', 1, 1, '长子', '', '内纪', '本生'),
		(3, 21, '某', '次子甲', '某次子甲', 1, 1, '次子', '1990', '内纪', '本生'),
		(4, 21, '某', '次女甲', '某次女甲', 2, 1, '次女', '1988', '内纪', '本生'),
		(5, 21, '某', '长女甲', '某长女甲', 2, 1, '长女', '', '内纪', '本生'),
		(6, 21, '某', '外人甲', '某外人甲', 1, 0, '', '', '内纪', '本生')`)
	children, err := childrenOf(database, 1)
	if err != nil {
		t.Fatal(err)
	}
	if got := childIDs(children); !equalIDs(got, []int64{5, 2, 3, 4}) {
		t.Fatalf("自动长幼=%v want [5 2 3 4]", got)
	}

	// 手动保存 [3,2,5,4]
	body := bytes.NewBufferString(`{"child_ids":[3,2,5,4]}`)
	w := callHandlerWithParams(h.SaveChildrenOrder, httptest.NewRequest(http.MethodPut, "/x", body), gin.Params{{Key: "id", Value: "1"}})
	if w.Code != http.StatusOK {
		t.Fatalf("保存手动序 code=%d body=%s", w.Code, w.Body.String())
	}
	children, _ = childrenOf(database, 1)
	if got := childIDs(children); !equalIDs(got, []int64{3, 2, 5, 4}) {
		t.Fatalf("手动序=%v want [3 2 5 4]", got)
	}

	// 新子女7无手动记录：接在手动组之后
	mustExec(t, database, `INSERT INTO members (id, generation, surname, given_name, name, gender, father_id, rank, record_type, clan_type)
		VALUES (7, 21, '某', '幼子甲', '某幼子甲', 1, 1, '三子', '内纪', '本生')`)
	children, _ = childrenOf(database, 1)
	if got := childIDs(children); !equalIDs(got, []int64{3, 2, 5, 4, 7}) {
		t.Fatalf("新子女接后=%v want [3 2 5 4 7]", got)
	}

	// 非法 child_id（外人6）拒绝且原序不变
	body = bytes.NewBufferString(`{"child_ids":[3,6]}`)
	w = callHandlerWithParams(h.SaveChildrenOrder, httptest.NewRequest(http.MethodPut, "/x", body), gin.Params{{Key: "id", Value: "1"}})
	if w.Code != http.StatusBadRequest {
		t.Fatalf("非法 child_id code=%d want 400", w.Code)
	}
	children, _ = childrenOf(database, 1)
	if got := childIDs(children); !equalIDs(got, []int64{3, 2, 5, 4, 7}) {
		t.Fatalf("拒绝后顺序被改=%v", got)
	}
	// 重复拒绝
	body = bytes.NewBufferString(`{"child_ids":[3,3]}`)
	w = callHandlerWithParams(h.SaveChildrenOrder, httptest.NewRequest(http.MethodPut, "/x", body), gin.Params{{Key: "id", Value: "1"}})
	if w.Code != http.StatusBadRequest {
		t.Fatalf("重复 child_id code=%d want 400", w.Code)
	}

	// 入赘女婿：女儿8招婿9，女婿排子女之后且不可入手动序
	mustExec(t, database, `INSERT INTO members (id, generation, surname, given_name, name, gender, father_id, mother_id, clan_type, record_type) VALUES
		(8, 21, '某', '招女甲', '某招女甲', 2, 1, 0, '本生', '内纪'),
		(9, 21, '王', '婿甲', '王婿甲', 1, 0, 0, '入赘', '内纪'),
		(10, 22, '王', '孙甲', '王孙甲', 1, 9, 8, '本生', '内纪')`)
	children, _ = childrenOf(database, 1)
	got := childIDs(children)
	if len(got) == 0 || got[len(got)-1] != 9 {
		t.Fatalf("入赘应排最后=%v", got)
	}
	for _, ch := range children {
		if ch.ID == 9 && ch.ChildAdoptKind != "入赘" {
			t.Fatalf("女婿标签=%q want 入赘", ch.ChildAdoptKind)
		}
	}
	body = bytes.NewBufferString(`{"child_ids":[3,9]}`)
	w = callHandlerWithParams(h.SaveChildrenOrder, httptest.NewRequest(http.MethodPut, "/x", body), gin.Params{{Key: "id", Value: "1"}})
	if w.Code != http.StatusBadRequest {
		t.Fatalf("入赘入手动序 code=%d want 400", w.Code)
	}

	// 成员列表带生父名下手动序（树图共用）
	w = callHandler(h.List, httptest.NewRequest(http.MethodGet, "/api/members", nil))
	var members []Member
	if err := json.Unmarshal(w.Body.Bytes(), &members); err != nil {
		t.Fatal(err)
	}
	for _, m := range members {
		if m.ID == 3 && (m.ChildSortOrder == nil || *m.ChildSortOrder != 0) {
			t.Fatalf("子3 child_sort_order=%v want 0", m.ChildSortOrder)
		}
		if m.ID == 7 && m.ChildSortOrder != nil {
			t.Fatalf("新子女不应有手动序=%v", *m.ChildSortOrder)
		}
	}
}
