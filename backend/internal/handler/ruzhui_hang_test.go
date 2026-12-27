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

// 入赘挂岳父全口径：
//   - 已标记入赘（有子女）：垂珠挂岳父下、关系格入赘某氏、子女顺线、
//     岳父格列「女婿1」不算生子；
//   - 疑似入赘（未标记、子女之母为本谱女）：同样挂岳父并标注；
//   - 无子女已标记入赘：靠配偶记录 linked_member_id 推断妻，照样挂；
//   - 开关关：恢复独立根、岳父子女栏不含女婿；
//   - 岳父详情子女栏含女婿标「入赘」。
func TestRuzhuiHangFatherInLawEverywhere(t *testing.T) {
	h, database := newGenerationTestEnv(t)
	// 1 岳父(1世) ─ 2 子(2) / 3 女李秀(2) 配 4 王赘(2,标记入赘) ─ 5 王儿(3)
	//               └ 6 女李梅(2) 配 7 赵婿(2,未标记=疑似) ─ 8 赵儿(3)
	//               └ 9 女李兰(2) 配 10 孙婿(2,标记入赘,无子女,靠配偶互链)
	mustExec(t, database, `INSERT INTO members (id, generation, surname, given_name, name, gender, father_id, mother_id, record_type, clan_type) VALUES
		(1, 1, '李', '甲', '李甲', 1, 0, 0, '内纪', '本生'),
		(2, 2, '李', '甲子', '李甲子', 1, 1, 0, '内纪', '本生'),
		(3, 2, '李', '秀', '李秀', 2, 1, 0, '内纪', '本生'),
		(4, 2, '王', '赘', '王赘', 1, 0, 0, '内纪', '入赘'),
		(5, 3, '王', '儿', '王儿', 1, 4, 3, '内纪', '本生'),
		(6, 2, '李', '梅', '李梅', 2, 1, 0, '内纪', '本生'),
		(7, 2, '赵', '婿', '赵婿', 1, 0, 0, '内纪', '本生'),
		(8, 3, '赵', '儿', '赵儿', 1, 7, 6, '内纪', '本生'),
		(9, 2, '李', '兰', '李兰', 2, 1, 0, '内纪', '本生'),
		(10, 2, '孙', '婿', '孙婿', 1, 0, 0, '内纪', '入赘')`)
	// 无子女入赘的妻靠配偶互链：孙婿名下配偶记录 linked→李兰，李兰名下 linked→孙婿
	mustExec(t, database, `INSERT INTO spouses (member_id, surname, given_name, name, type, linked_member_id) VALUES
		(10, '李', '兰', '李兰', '正配', 9),
		(9, '孙', '婿', '孙婿', '正配', 10)`)

	chuizhu := func() map[int64]ChuiZhuMember {
		w := callHandler(h.ListChuiZhu, httptest.NewRequest(http.MethodGet, "/api/members/chuizhu", nil))
		if w.Code != http.StatusOK {
			t.Fatalf("ListChuiZhu 状态码 = %d body=%s", w.Code, w.Body.String())
		}
		var resp ChuiZhuResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("ListChuiZhu 解码失败: %v", err)
		}
		found := map[int64]ChuiZhuMember{}
		for _, pg := range resp.Pages {
			if pg.HeadID == 4 || pg.HeadID == 7 || pg.HeadID == 10 {
				t.Fatalf("女婿不得独立成页/当根，head=%d", pg.HeadID)
			}
			for _, gen := range pg.Generations {
				for _, m := range gen.Members {
					found[m.ID] = m
				}
			}
		}
		return found
	}
	childrenOf := func(id int64) []Member {
		w := callHandlerWithParams(h.Children,
			httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/members/%d/children", id), nil),
			gin.Params{{Key: "id", Value: fmt.Sprint(id)}})
		if w.Code != http.StatusOK {
			t.Fatalf("Children(%d) 状态码 = %d body=%s", id, w.Code, w.Body.String())
		}
		var kids []Member
		if err := json.Unmarshal(w.Body.Bytes(), &kids); err != nil {
			t.Fatalf("Children(%d) 解码失败: %v", id, err)
		}
		return kids
	}

	// 开关开（默认）
	found := chuizhu()
	for _, id := range []int64{4, 7, 10} {
		m, ok := found[id]
		if !ok {
			t.Fatalf("女婿 %d 应挂岳父下出现在垂珠页内（found=%v）", id, keysOfChuiZhu(found))
		}
		if m.Rel != "入赘李氏" {
			t.Fatalf("女婿 %d 关系格应为「入赘李氏」，实际 %q", id, m.Rel)
		}
		if !strings.Contains(m.Adopt, "入赘") {
			t.Fatalf("女婿 %d 正文应标注入赘，实际 %q", id, m.Adopt)
		}
	}
	// 子女沿女婿线往下排：王儿/赵儿都在页内，且王赘格列生子
	for _, id := range []int64{5, 8} {
		if _, ok := found[id]; !ok {
			t.Fatalf("女婿之子 %d 应顺线出现在垂珠页内（found=%v）", id, keysOfChuiZhu(found))
		}
	}
	if m4 := found[4]; m4.Children != "生子1" || len(m4.Sons) != 1 || m4.Sons[0].ID != 5 {
		t.Fatalf("王赘应列生子1（王儿），实际 children=%q sons=%v", m4.Children, m4.Sons)
	}
	// 岳父格：女婿3 列全三位女婿，生子只算李甲子
	fil := found[1]
	if fil.RuzhuiChildren != "女婿3" || len(fil.RuzhuiSonList) != 3 {
		t.Fatalf("岳父应列「女婿3」，实际 ruzhui_children=%q list=%v", fil.RuzhuiChildren, fil.RuzhuiSonList)
	}
	if fil.Children != "生子1" {
		t.Fatalf("岳父生子只算亲生子，实际 children=%q", fil.Children)
	}
	// 岳父详情子女栏含三位女婿标「入赘」
	kids := childrenOf(1)
	ruzhuiKids := map[int64]bool{}
	for _, k := range kids {
		if k.ChildAdoptKind == "入赘" {
			ruzhuiKids[k.ID] = true
		}
	}
	for _, id := range []int64{4, 7, 10} {
		if !ruzhuiKids[id] {
			t.Fatalf("岳父子女栏应含女婿 %d 并标入赘，实际 kids=%v", id, kids)
		}
	}

	// 开关关：恢复原样（女婿独立、岳父格无女婿列、子女栏不含女婿）
	mustExec(t, database, `INSERT OR REPLACE INTO settings (key, value) VALUES ('ruzhui_hang_father_in_law', '0')`)
	found = chuizhu()
	if fil = found[1]; fil.RuzhuiChildren != "" {
		t.Fatalf("开关关岳父不应列女婿，实际 %q", fil.RuzhuiChildren)
	}
	for _, k := range childrenOf(1) {
		if k.ChildAdoptKind == "入赘" {
			t.Fatalf("开关关岳父子女栏不应含女婿，实际 %+v", k)
		}
	}
}
