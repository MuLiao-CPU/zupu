#!/usr/bin/env node
// 成员下拉/候选统一标签（frontend/src/utils/memberLabel.js）离线单测
// 用法：node tools/test-member-label.mjs
// 规则：姓名（父名之子/女）→ 无父名 姓名（第N世）→ 同一批同名同父追加 #id；value 仍是成员 id（本函数不改 id）
import { createMemberLabeler, memberOptionLabel, spouseOptionLabel } from '../frontend/src/utils/memberLabel.js'

let pass = 0
const fail = []
const ok = (cond, msg) => { if (cond) { pass++; console.log('✅ ' + msg) } else { fail.push(msg); console.log('❌ ' + msg) } }
const eq = (got, want, msg) => ok(got === want, `${msg}（got=${JSON.stringify(got)}）`)

const father1 = { id: 1, name: '李大', gender: 1, generation: 20 }
const father2 = { id: 2, name: '李二', gender: 1, generation: 20 }
const members = [
  father1,
  father2,
  { id: 3, name: '张三', gender: 1, generation: 21, father_id: 1, father_name: '李大' },
  { id: 4, name: '张三', gender: 1, generation: 21, father_id: 2, father_name: '李二' },
  { id: 5, name: '李四', gender: 1, generation: 21, father_id: 1 },
  { id: 6, name: '李四', gender: 1, generation: 21, father_id: 1 },
  { id: 7, name: '李五', gender: 1, generation: 21 },
  { id: 8, name: '王女', gender: 2, generation: 21, father_id: 1 },
  { id: 9, name: '谱外子', gender: 1, generation: 21, birth_father_text: '城东王五' }
]
const label = createMemberLabeler(members)

eq(label(members[0]), '李大（第20世）', '无父名 → 姓名（第N世）')
eq(label(members[2]), '张三（李大之子）', '有父名（father_name）→ 姓名（父名之子）')
eq(label(members[3]), '张三（李二之子）', '同名不同父能区分（张三/李二）')
eq(label(members[4]), '李四（李大之子 · #5）', '同名同父重复 → 追加 #id（第1条）')
eq(label(members[5]), '李四（李大之子 · #6）', '同名同父重复 → 追加 #id（第2条）')
eq(label(members[7]), '王女（李大之女）', '女儿用「之女」')
eq(label(members[8]), '谱外子（城东王五之子）', '无 father_id 时用 birth_father_text（谱外生父）')
eq(label(members[0], '长房'), '李大（第20世 · 长房）', '可附带房支等额外信息')

// 按 father_id 从名单里查父名（后端旧版没有 father_name 时也能区分）
const labelByMap = createMemberLabeler([
  { id: 1, name: '李大', gender: 1, generation: 20 },
  { id: 2, name: '李二', gender: 1, generation: 20 },
  { id: 3, name: '张三', gender: 1, generation: 21, father_id: 1 },
  { id: 4, name: '张三', gender: 1, generation: 21, father_id: 2 }
])
eq(labelByMap({ id: 3, name: '张三', gender: 1, generation: 21, father_id: 1 }), '张三（李大之子）', 'father_name 缺失时按 father_id 反查父名')

// 一锤子调用：无 ctx / 传数组
eq(memberOptionLabel({ name: '王五', gender: 2, generation: 22 }), '王五（第22世）', 'memberOptionLabel 无上下文兜底（第N世）')
eq(memberOptionLabel(members[2], members), '张三（李大之子）', 'memberOptionLabel 传成员数组可区分')

// 都不带父名、同名同世 → 也能靠 #id 区分
const sameNoFather = [
  { id: 11, name: '朱荣林', gender: 1, generation: 21 },
  { id: 12, name: '朱荣林', gender: 1, generation: 21 }
]
const l2 = createMemberLabeler(sameNoFather)
eq(l2(sameNoFather[0]), '朱荣林（第21世 · #11）', '无父名同名同世也追加 #id（第1条）')
eq(l2(sameNoFather[1]), '朱荣林（第21世 · #12）', '无父名同名同世也追加 #id（第2条）')

// 房支：同名可借房支区分（重名优化）
const branchMembers = [
  { id: 1, name: '李大', gender: 1, generation: 20, branch: '长房' },
  { id: 2, name: '李二', gender: 1, generation: 20, branch: '二房' },
  { id: 21, name: '张三', gender: 1, generation: 21, father_id: 1, father_name: '李大', branch: '长房' },
  { id: 22, name: '张三', gender: 1, generation: 21, father_id: 1, father_name: '李大', branch: '二房' },
  { id: 23, name: '张三', gender: 1, generation: 21, father_id: 2, father_name: '李二', branch: '二房' },
  { id: 24, name: '李四', gender: 1, generation: 21, father_id: 1, father_name: '李大', branch: '长房' },
  { id: 25, name: '李四', gender: 1, generation: 21, father_id: 1, father_name: '李大', branch: '长房' },
  { id: 26, name: '朱五', gender: 1, generation: 21, branch: '长房' },
  { id: 27, name: '朱五', gender: 1, generation: 21, branch: '二房' }
]
const lb = createMemberLabeler(branchMembers)
eq(lb(branchMembers[2]), '张三（长房·李大之子）', '有房支+父名 → 姓名（房支·父名之子）')
eq(lb(branchMembers[3]), '张三（二房·李大之子）', '同名同父但房支不同 → 按房支区分，不追加 #id')
eq(lb(branchMembers[4]), '张三（二房·李二之子）', '同名不同父不同房支 → 标签区分')
eq(lb(branchMembers[5]), '李四（长房·李大之子 · #24）', '同名同父同房支重复 → 追加 #id（第1条）')
eq(lb(branchMembers[6]), '李四（长房·李大之子 · #25）', '同名同父同房支重复 → 追加 #id（第2条）')
eq(lb(branchMembers[7]), '朱五（长房）', '无父名有房支 → 姓名（房支）')
eq(lb(branchMembers[8]), '朱五（二房）', '同名无父名不同房支 → 标签区分')
eq(lb(branchMembers[0]), '李大（长房）', '有房支无父名 → 姓名（房支）')
eq(memberOptionLabel(branchMembers[3], branchMembers), '张三（二房·李大之子）', 'memberOptionLabel 自动带房支')
eq(memberOptionLabel({ name: '王五', gender: 2, generation: 22, branch: '三房' }), '王五（三房）', '单条候选也自动带房支')

// 配偶候选项：带所属人 + 类型
const sp = spouseOptionLabel({ id: 1, name: '王秀英', type: '正配' }, '李大')
eq(sp, '王秀英（李大之配 · 正配）', '配偶候选项带所属人')
eq(spouseOptionLabel({ name: '某氏' }, ''), '某氏（配偶）', '无所属人时只显示类型')

if (fail.length) { console.error(`\n❌ ${fail.length} 项失败`); process.exit(1) }
console.log(`\n全部通过（${pass} 项）`)
