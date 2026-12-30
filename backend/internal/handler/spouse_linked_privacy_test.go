package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

// P1 回归②：配偶页用关联成员记录补齐字段前，必须按成员脱敏口径
// （五服 + 隐私矩阵）脱敏——族员看五服外成员时，不能把对方电话/DNA/
// 生卒/籍贯/葬地/职业/传记/照片带出来；超管按原口径可见。
func TestSpouseLinkedMemberPrivacy(t *testing.T) {
	setPrivacyForTest(t, nil)
	_, database := newGenerationTestEnv(t)
	sh := &SpouseHandler{DB: database}
	mustExec(t, database, `INSERT INTO members
		(id, generation, surname, given_name, name, gender, father_id, mother_id, mother_spouse_id,
		 birth_gregorian, native_place, current_place, burial_place, occupation, education, biography, portrait, phone,
		 dna_haploid, dna_diploid, dna_mito, record_type, clan_type) VALUES
		(900, 20, '张', '甲', '张甲', 1, 0, 0, 0, '', '', '', '', '', '', '', '', '', '', '', '', '内纪', '本生'),
		(901, 20, '张', '乙', '张乙', 1, 0, 0, 0, '', '', '', '', '', '', '', '', '', '', '', '', '内纪', '本生'),
		(902, 20, '李', '敏感', '李敏感', 1, 0, 0, 0,
		 '1970-01-02', '籍贯敏感', '现居敏感', '葬地敏感', '工程师', '大专', '敏感生平', '/upload/m.jpg', '13900000002',
		 'O-M122', 'D8S1179', 'M9a', '内纪', '本生')`)
	// 901 名下配偶记录「李敏感」；902 名下配偶记录「张乙」→ 互证成立（902 是五服外成员）
	mustExec(t, database, `INSERT INTO spouses (id, member_id, surname, given_name, name, type, sort_order) VALUES
		(1000, 901, '李', '敏感', '李敏感', '正配', 1),
		(1001, 902, '张', '乙', '张乙', '正配', 1)`)

	getAs := func(id int64, role, username string) spouseDetailResponse {
		t.Helper()
		gin.SetMode(gin.TestMode)
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/spouses/%d", id), nil)
		c.Params = gin.Params{{Key: "id", Value: fmt.Sprint(id)}}
		c.Set("role", role)
		c.Set("username", username)
		sh.Get(c)
		if w.Code != http.StatusOK {
			t.Fatalf("GET /spouses/%d = %d %s", id, w.Code, w.Body.String())
		}
		var resp spouseDetailResponse
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("解析配偶详情失败: %v body=%s", err, w.Body.String())
		}
		return resp
	}

	// 族员「张甲」(900) 看五服外的关联成员 902：只允许 base 字段（姓名/性别等），
	// 其余敏感字段一律不得从成员记录搬过来。
	r := getAs(1000, RoleMember, "张甲")
	if r.LinkedMemberID != 902 || r.LinkedMemberName != "李敏感" {
		t.Fatalf("应识别关联成员 902: linked=%d name=%q", r.LinkedMemberID, r.LinkedMemberName)
	}
	if r.Phone != "" || r.DNAHaploid != "" || r.DNADiploid != "" || r.DNAMito != "" ||
		r.BirthGregorian != "" || r.NativePlace != "" || r.CurrentPlace != "" ||
		r.BurialPlace != "" || r.Occupation != "" || r.Education != "" ||
		r.Biography != "" || r.Portrait != "" {
		t.Fatalf("族员不应看到五服外关联成员的敏感字段: %+v", r.Spouse)
	}
	if len(r.FilledFields) != 0 {
		t.Fatalf("五服外关联成员不应补齐任何脱敏字段: %v", r.FilledFields)
	}

	// 超管：按原口径可见（负向对照，确认不是把关联成员补齐功能关掉）
	r = getAs(1000, RoleSuperAdmin, "tester")
	if r.LinkedMemberID != 902 || r.Phone != "13900000002" || r.BirthGregorian != "1970-01-02" ||
		r.Occupation != "工程师" || r.Biography != "敏感生平" || r.Portrait != "/upload/m.jpg" ||
		r.BurialPlace != "葬地敏感" || r.NativePlace != "籍贯敏感" {
		t.Fatalf("超管应按原口径看到关联成员字段: %+v filled=%v", r.Spouse, r.FilledFields)
	}
}
