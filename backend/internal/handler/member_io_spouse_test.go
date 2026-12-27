package handler

import (
	"reflect"
	"testing"
)

// 多配偶导入：类型留空时第一位正配、第二位起继配，避免体检误判「多个正配」。
func TestParseSpouseRefsDefaultTypes(t *testing.T) {
	cases := []struct {
		namesRaw, typesRaw string
		wantNames          []string
		wantTypes          []string
	}{
		{"王氏", "", []string{"王氏"}, []string{"正配"}},
		{"王氏、李氏", "", []string{"王氏", "李氏"}, []string{"正配", "继配"}},
		{"王氏、李氏、赵氏", "", []string{"王氏", "李氏", "赵氏"}, []string{"正配", "继配", "继配"}},
		// 显式类型优先：逐个对应、姓名后括号、只给一个都原样保留
		{"王氏、李氏", "正配、正配", []string{"王氏", "李氏"}, []string{"正配", "正配"}},
		{"王氏、李氏", "正配、侧室", []string{"王氏", "李氏"}, []string{"正配", "侧室"}},
		{"王氏（侧室）、李氏", "", []string{"王氏", "李氏"}, []string{"侧室", "继配"}},
		{"王氏、李氏（正配）", "", []string{"王氏", "李氏"}, []string{"正配", "正配"}},
		{"王氏、李氏", "侧室", []string{"王氏", "李氏"}, []string{"侧室", "侧室"}},
	}
	for _, c := range cases {
		names, types := parseSpouseRefs(c.namesRaw, c.typesRaw)
		if !reflect.DeepEqual(names, c.wantNames) || !reflect.DeepEqual(types, c.wantTypes) {
			t.Errorf("parseSpouseRefs(%q, %q) = %v / %v, want %v / %v",
				c.namesRaw, c.typesRaw, names, types, c.wantNames, c.wantTypes)
		}
	}
}
