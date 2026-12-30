package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

// 嗣母回归（2026-12-27 实测反馈）：小明为老根义子，详情嗣母显示成无关男性张大壮。
// 根因：编辑页把嗣父配偶的 spouses.id 写进 mother_id，详情按 members.id 联表。
// 修：mother_spouse_id 单独存配偶 id；保存时校验/纠正（但不自动补空）；子女列表包含嗣子/义子；
// 读取时对不确定的旧 mother_id 归一（不显示无关男性）。
func TestAdoptionMotherSpouseAndChildren(t *testing.T) {
	h, database := newGenerationTestEnv(t)
	// 老根 id=10（配偶周氏 spouses.id=7）；张大壮 id=7（男，与老根无关）；小明 id=20
	mustExec(t, database, `INSERT INTO members (id, generation, surname, given_name, name, gender, father_id, record_type, clan_type) VALUES
		(7, 20, '张', '大壮', '张大壮', 1, 0, '内纪', '本生'),
		(8, 20, '张', '无关', '张无关', 1, 0, '内纪', '本生'),
		(10, 20, '张', '老根', '张老根', 1, 0, '内纪', '本生'),
		(20, 21, '张', '小明', '张小明', 1, 0, '内纪', '嗣子'),
		(21, 21, '张', '小刚', '张小明刚', 1, 0, '内纪', '嗣子'),
		(22, 21, '张', '小亮', '张小亮', 1, 0, '内纪', '嗣子'),
		(23, 21, '张', '小暗', '张小暗', 1, 0, '内纪', '嗣子')`)
	mustExec(t, database, `INSERT INTO spouses (id, member_id, surname, given_name, name, type) VALUES (7, 10, '周', '', '周氏', '正配')`)

	// 旧版误写：mother_id=7（其实是周氏的 spouses.id）→ 保存应纠正为 mother_spouse_id=7
	saveAdoptions(database, 20, []Adoption{{FatherID: 10, MotherID: 7, Kind: "养父"}})
	ads := loadAdoptions(database, 20)
	if len(ads) != 1 {
		t.Fatalf("adoptions=%+v", ads)
	}
	if ads[0].MotherID != 0 || ads[0].MotherSpouseID != 7 || ads[0].MotherName != "周氏" {
		t.Fatalf("嗣母纠正失败: %+v（应 mother_id=0 mother_spouse_id=7 mother_name=周氏）", ads[0])
	}

	// 新版正写 mother_spouse_id；指向无关男性成员的 mother_id 应被清掉
	saveAdoptions(database, 20, []Adoption{{FatherID: 10, MotherID: 7, MotherSpouseID: 7, Kind: "养父"}})
	ads = loadAdoptions(database, 20)
	if ads[0].MotherName != "周氏" || ads[0].MotherID != 0 {
		t.Fatalf("嗣母正写失败: %+v", ads[0])
	}

	// 清空嗣母后保存：后端不得自动补空（不能被填回周氏）
	saveAdoptions(database, 20, []Adoption{{FatherID: 10, MotherSpouseID: 0, Kind: "养父"}})
	ads = loadAdoptions(database, 20)
	if ads[0].MotherID != 0 || ads[0].MotherSpouseID != 0 || ads[0].MotherName != "" {
		t.Fatalf("清空嗣母不应被自动填回: %+v", ads[0])
	}
	// 选错成别人配偶 / 指向男性成员的 mother_spouse_id：保存时清掉，不显示无关的人
	saveAdoptions(database, 21, []Adoption{{FatherID: 10, MotherSpouseID: 7, Kind: "养父"}})
	if ads = loadAdoptions(database, 21); ads[0].MotherSpouseID != 7 || ads[0].MotherName != "周氏" {
		t.Fatalf("嗣父配偶母应保留: %+v", ads[0])
	}
	saveAdoptions(database, 21, []Adoption{{FatherID: 10, MotherSpouseID: 8, Kind: "养父"}})
	if ads = loadAdoptions(database, 21); ads[0].MotherID != 0 || ads[0].MotherSpouseID != 0 || ads[0].MotherName != "" {
		t.Fatalf("非嗣父配偶应清掉: %+v", ads[0])
	}

	// 读取时归一：库里遗留的 mother_id=7（周氏 spouses.id）按配偶显示，不再显示成男性成员
	mustExec(t, database, `INSERT INTO member_adoptions (member_id, father_id, kind, mother_id) VALUES (22, 10, '养父', 7)`)
	if ads = loadAdoptions(database, 22); ads[0].MotherID != 0 || ads[0].MotherSpouseID != 7 || ads[0].MotherName != "周氏" {
		t.Fatalf("旧 mother_id 读取应归一为配偶: %+v", ads[0])
	}
	// 读取时归一（不确定行）：mother_id 指向无关男性且不是嗣父配偶 → 不显示，也不猜
	mustExec(t, database, `INSERT INTO member_adoptions (member_id, father_id, kind, mother_id) VALUES (23, 10, '养父', 8)`)
	ads = loadAdoptions(database, 23)
	if ads[0].MotherID != 0 || ads[0].MotherSpouseID != 0 || ads[0].MotherName != "" {
		t.Fatalf("不确定的旧 mother_id 读取应隐藏: %+v", ads[0])
	}

	// 老根子女列表应包含义子小明并标 child_adopt_kind=养父
	w := callHandlerWithParams(h.Children, httptest.NewRequest(http.MethodGet, "/api/members/10/children", nil), gin.Params{{Key: "id", Value: "10"}})
	var children []Member
	if err := json.Unmarshal(w.Body.Bytes(), &children); err != nil {
		t.Fatalf("children 解析失败: %v body=%s", err, w.Body.String())
	}
	found := false
	for _, ch := range children {
		if ch.ID == 20 {
			found = true
			if ch.ChildAdoptKind != "养父" {
				t.Fatalf("小明 child_adopt_kind=%q want 养父", ch.ChildAdoptKind)
			}
		}
	}
	if !found {
		t.Fatalf("老根子女列表缺义子小明: %+v", children)
	}
}
