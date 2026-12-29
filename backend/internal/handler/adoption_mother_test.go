package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

// 嗣母回归：编辑页曾把嗣父配偶的 spouses.id 写进 mother_id，详情按 members.id
// 联表显示成无关男性。修：mother_spouse_id 单独存配偶 id；老脏数据读取时归一
// （不启动改库）；保存只校验纠正、不自动补嗣母，用户清空保持为空。
func TestAdoptionMotherSpouseAndChildren(t *testing.T) {
	h, database := newGenerationTestEnv(t)
	// 养父 id=10（配偶周氏 spouses.id=7）；无关男性 id=7；义子 id=20
	mustExec(t, database, `INSERT INTO members (id, generation, surname, given_name, name, gender, father_id, record_type, clan_type) VALUES
		(7, 20, '某', '无关', '某无关', 1, 0, '内纪', '本生'),
		(10, 20, '某', '养父', '某养父', 1, 0, '内纪', '本生'),
		(20, 21, '某', '义子', '某义子', 1, 0, '内纪', '嗣子')`)
	mustExec(t, database, `INSERT INTO spouses (id, member_id, surname, given_name, name, type) VALUES (7, 10, '周', '', '周氏', '正配')`)

	// 老脏数据直写库：mother_id=7（其实是周氏 spouses.id）→ 读取归一为配偶型嗣母，
	// 且不改库（mother_id 原值仍在）。
	mustExec(t, database, `INSERT INTO member_adoptions (member_id, father_id, kind, mother_id, mother_spouse_id) VALUES (20, 10, '养父', 7, 0)`)
	ads := loadAdoptions(database, 20)
	if len(ads) != 1 || ads[0].MotherID != 0 || ads[0].MotherSpouseID != 7 || ads[0].MotherName != "周氏" {
		t.Fatalf("老脏数据读取归一失败: %+v", ads)
	}
	var rawMotherID int64
	database.QueryRow(`SELECT mother_id FROM member_adoptions WHERE member_id=20`).Scan(&rawMotherID)
	if rawMotherID != 7 {
		t.Fatalf("读取归一不应改库，mother_id=%d want 7", rawMotherID)
	}

	// 保存误写 mother_id=7 → 纠正为 mother_spouse_id=7
	saveAdoptions(database, 20, []Adoption{{FatherID: 10, MotherID: 7, Kind: "养父"}})
	ads = loadAdoptions(database, 20)
	if ads[0].MotherID != 0 || ads[0].MotherSpouseID != 7 || ads[0].MotherName != "周氏" {
		t.Fatalf("嗣母纠正失败: %+v", ads[0])
	}

	// 用户清空嗣母保存 → 保持为空，不自动补回嗣父配偶
	saveAdoptions(database, 20, []Adoption{{FatherID: 10, Kind: "养父"}})
	ads = loadAdoptions(database, 20)
	if ads[0].MotherID != 0 || ads[0].MotherSpouseID != 0 || ads[0].MotherName != "" {
		t.Fatalf("清空嗣母不应自动补回: %+v", ads[0])
	}

	// 正写 mother_spouse_id；指向无关男性成员的 mother_id 应被清掉
	saveAdoptions(database, 20, []Adoption{{FatherID: 10, MotherID: 7, MotherSpouseID: 7, Kind: "养父"}})
	ads = loadAdoptions(database, 20)
	if ads[0].MotherName != "周氏" || ads[0].MotherID != 0 {
		t.Fatalf("嗣母正写失败: %+v", ads[0])
	}

	// 养父子女列表应包含义子并标 child_adopt_kind=养父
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
				t.Fatalf("义子 child_adopt_kind=%q want 养父", ch.ChildAdoptKind)
			}
		}
	}
	if !found {
		t.Fatalf("养父子女列表缺义子: %+v", children)
	}
}
