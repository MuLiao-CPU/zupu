package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// 垂珠/牒记后端双挂：普通过继本人挂嗣父、生父下留「出继」副本；
// 生父未记的义子直接挂养父名下（不再掉出世系当独立根），其子嗣随之入图。
func TestChuiZhuAdoptionDualHang(t *testing.T) {
	h, database := newGenerationTestEnv(t)
	mustExec(t, database, `INSERT INTO members (id, generation, surname, given_name, name, gender, father_id, mother_id, record_type, clan_type) VALUES
		(1, 1, '张', '祖', '张祖', 1, 0, 0, '内纪', '本生'),
		(2, 2, '张', '生父', '张生父', 1, 1, 0, '内纪', '本生'),
		(3, 2, '张', '嗣父', '张嗣父', 1, 1, 0, '内纪', '本生'),
		(4, 3, '张', '继子', '张继子', 1, 2, 0, '内纪', '本生'),
		(5, 3, '张', '义子', '张义子', 1, 0, 0, '内纪', '本生'),
		(6, 4, '张', '义孙', '张义孙', 1, 5, 0, '内纪', '本生')`)
	mustExec(t, database, `INSERT INTO member_adoptions (member_id, father_id, kind, sort_order) VALUES
		(4, 3, '嗣父', 0),
		(5, 3, '养父', 0)`)

	w := callHandler(h.ListChuiZhu, httptest.NewRequest(http.MethodGet, "/api/members/chuizhu", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("ListChuiZhu 状态码 = %d body=%s", w.Code, w.Body.String())
	}
	var resp ChuiZhuResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("ListChuiZhu 解码失败: %v", err)
	}
	byID := map[int64][]ChuiZhuMember{}
	for _, pg := range resp.Pages {
		for _, gen := range pg.Generations {
			for _, m := range gen.Members {
				byID[m.ID] = append(byID[m.ID], m)
			}
		}
	}
	// 继子：本人 + 生父下出继副本，共两份
	if got := byID[4]; len(got) != 2 {
		t.Fatalf("继子应双挂出现 2 份，实际 %d 份：%+v", len(got), got)
	} else {
		var copies, selfs int
		for _, m := range got {
			if m.OutCopy {
				copies++
				if !strings.Contains(m.Adopt, "出继张嗣父为嗣") {
					t.Errorf("出继副本说明 = %q", m.Adopt)
				}
			} else {
				selfs++
			}
		}
		if copies != 1 || selfs != 1 {
			t.Errorf("继子副本/本人数 = %d/%d", copies, selfs)
		}
	}
	// 嗣父名下注嗣子、养子
	if got := byID[3]; len(got) != 1 || !strings.Contains(got[0].AdoptSons, "嗣子张继子") || !strings.Contains(got[0].AdoptSons, "养子张义子") {
		t.Errorf("嗣父 adopt_sons = %+v", got)
	}
	// 义子挂养父入图，其子也入图
	if len(byID[5]) != 1 {
		t.Errorf("义子应挂养父出现 1 份，实际 %d", len(byID[5]))
	}
	if len(byID[6]) != 1 {
		t.Errorf("义子之子应随之入图 1 份，实际 %d", len(byID[6]))
	}
}
