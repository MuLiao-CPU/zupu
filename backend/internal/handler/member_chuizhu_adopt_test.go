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

// 过继显示开关关：继子只显示在生父下（不在嗣父下），生父未记的义子仍挂养父；开关默认开。
func TestChuiZhuAdoptionDualHangSwitchOff(t *testing.T) {
	h, database := newGenerationTestEnv(t)
	if !AdoptionDualHang(database) || !RuzhuiHangFatherInLaw(database) {
		t.Fatal("两个显示开关应默认开")
	}
	mustExec(t, database, `INSERT INTO members (id, generation, surname, given_name, name, gender, father_id, mother_id, record_type, clan_type) VALUES
		(1, 1, '张', '祖', '张祖', 1, 0, 0, '内纪', '本生'),
		(2, 2, '张', '生父', '张生父', 1, 1, 0, '内纪', '本生'),
		(3, 2, '张', '嗣父', '张嗣父', 1, 1, 0, '内纪', '本生'),
		(4, 3, '张', '继子', '张继子', 1, 2, 0, '内纪', '本生'),
		(5, 3, '张', '义子', '张义子', 1, 0, 0, '内纪', '本生')`)
	mustExec(t, database, `INSERT INTO member_adoptions (member_id, father_id, kind, sort_order) VALUES (4, 3, '嗣父', 0), (5, 3, '养父', 0)`)
	mustExec(t, database, `INSERT OR REPLACE INTO settings (key, value) VALUES ('adoption_dual_hang', '0'), ('ruzhui_hang_father_in_law', '0')`)
	if AdoptionDualHang(database) || RuzhuiHangFatherInLaw(database) {
		t.Fatal("开关存 0 应为关")
	}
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
	// 继子只 1 份、挂生父（关系格含生父、正文出继说明保留），不在嗣父下
	if got := byID[4]; len(got) != 1 {
		t.Fatalf("关时继子应只出现 1 份，实际 %d：%+v", len(got), got)
	} else {
		if got[0].OutCopy {
			t.Errorf("关时不应有出继副本")
		}
		if !strings.Contains(got[0].Rel, "生父") {
			t.Errorf("关时继子应挂生父，rel=%q", got[0].Rel)
		}
		if !strings.Contains(got[0].Adopt, "出继张嗣父为嗣") {
			t.Errorf("关时继子正文应保留出继说明，adopt=%q", got[0].Adopt)
		}
	}
	// 生父诸子含继子；嗣父诸子不含继子、格里不注嗣子（义子生父未记仍挂养父并注养子）
	hasSon := func(m ChuiZhuMember, id int64) bool {
		for _, son := range m.Sons {
			if son.ID == id {
				return true
			}
		}
		return false
	}
	if len(byID[2]) != 1 || !hasSon(byID[2][0], 4) {
		t.Errorf("关时生父诸子应含继子：%+v", byID[2])
	}
	if len(byID[3]) != 1 || hasSon(byID[3][0], 4) {
		t.Errorf("关时嗣父诸子不应含继子：%+v", byID[3])
	}
	if len(byID[3]) == 1 && (strings.Contains(byID[3][0].AdoptSons, "嗣子张继子") || !strings.Contains(byID[3][0].AdoptSons, "养子张义子")) {
		t.Errorf("关时嗣父 adopt_sons 应无嗣子、有养子：%q", byID[3][0].AdoptSons)
	}
	if len(byID[5]) != 1 {
		t.Errorf("关时生父未记的义子仍应挂养父出现 1 份，实际 %d", len(byID[5]))
	}
}
