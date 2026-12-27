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
// 修：mother_spouse_id 单独存配偶 id；保存时校验/纠正；子女列表包含嗣子/义子。
func TestAdoptionMotherSpouseAndChildren(t *testing.T) {
	h, database := newGenerationTestEnv(t)
	// 老根 id=10（配偶周氏 spouses.id=7）；张大壮 id=7（男，与老根无关）；小明 id=20
	mustExec(t, database, `INSERT INTO members (id, generation, surname, given_name, name, gender, father_id, record_type, clan_type) VALUES
		(7, 20, '张', '大壮', '张大壮', 1, 0, '内纪', '本生'),
		(10, 20, '张', '老根', '张老根', 1, 0, '内纪', '本生'),
		(20, 21, '张', '小明', '张小明', 1, 0, '内纪', '嗣子')`)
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

// 选继父后嗣母完美匹配（2026-12-27 补充要求，非个例）：
// 多配偶嗣父默认正配、可改选继配；无配偶嗣父留空；义子养父同理自动匹配。
func TestAdoptionMotherAutoMatch(t *testing.T) {
	_, database := newGenerationTestEnv(t)
	mustExec(t, database, `INSERT INTO members (id, generation, surname, given_name, name, gender, father_id, record_type, clan_type) VALUES
		(30, 20, '张', '多配', '张多配', 1, 0, '内纪', '本生'),
		(31, 20, '张', '无配', '张无配', 1, 0, '内纪', '本生'),
		(32, 20, '张', '养父甲', '张养父甲', 1, 0, '内纪', '本生'),
		(40, 21, '张', '嗣子甲', '张嗣子甲', 1, 0, '内纪', '嗣子'),
		(41, 21, '张', '嗣子乙', '张嗣子乙', 1, 0, '内纪', '嗣子'),
		(42, 21, '张', '义子甲', '张义子甲', 1, 0, '内纪', '养子')`)
	// 多配：继配 spouses.id=51 排在正配 52 前面，默认仍应取正配
	mustExec(t, database, `INSERT INTO spouses (id, member_id, surname, given_name, name, type, sort_order) VALUES
		(51, 30, '李', '', '李氏', '继配', 2),
		(52, 30, '王', '', '王氏', '正配', 1),
		(53, 32, '赵', '', '赵氏', '正配', 1)`)

	// 只选嗣父、母留空 → 自动带正配王氏
	saveAdoptions(database, 40, []Adoption{{FatherID: 30, Kind: "嗣父"}})
	if ads := loadAdoptions(database, 40); len(ads) != 1 || ads[0].MotherSpouseID != 52 || ads[0].MotherName != "王氏" {
		t.Fatalf("多配偶默认正配失败: %+v", ads)
	}
	// 改选继配 → 按所选保存李氏
	saveAdoptions(database, 40, []Adoption{{FatherID: 30, MotherSpouseID: 51, Kind: "嗣父"}})
	if ads := loadAdoptions(database, 40); ads[0].MotherSpouseID != 51 || ads[0].MotherName != "李氏" {
		t.Fatalf("改选继配嗣母失败: %+v", ads)
	}
	// 选错成别人配偶 → 纠正回嗣父正配，不显示无关的人
	saveAdoptions(database, 40, []Adoption{{FatherID: 30, MotherSpouseID: 53, Kind: "嗣父"}})
	if ads := loadAdoptions(database, 40); ads[0].MotherSpouseID != 52 || ads[0].MotherName != "王氏" {
		t.Fatalf("错配嗣母纠正失败: %+v", ads)
	}
	// 无配偶嗣父 → 嗣母留空
	saveAdoptions(database, 41, []Adoption{{FatherID: 31, Kind: "嗣父"}})
	if ads := loadAdoptions(database, 41); len(ads) != 1 || ads[0].MotherSpouseID != 0 || ads[0].MotherName != "" {
		t.Fatalf("无配偶嗣父应留空: %+v", ads)
	}
	// 义子养父 → 自动匹配养母赵氏
	saveAdoptions(database, 42, []Adoption{{FatherID: 32, Kind: "养父"}})
	if ads := loadAdoptions(database, 42); len(ads) != 1 || ads[0].MotherSpouseID != 53 || ads[0].MotherName != "赵氏" {
		t.Fatalf("义子养母自动匹配失败: %+v", ads)
	}
}
