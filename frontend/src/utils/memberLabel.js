// 成员下拉/候选统一显示标签（解决同名同辈、同名不同房支分不清）
//
// 展示规则（只用于下拉/候选/列表展示，不改成员真实姓名、不改库数据）：
//   1) 有房支 + 有父名：姓名（房支·父名之子/女），如：张三（长房·李大之子）
//   2) 只有房支：      姓名（房支），如：张三（二房）
//   3) 只有父名：      姓名（父名之子 / 父名之女）
//   4) 无房支无父名：  姓名（第N世）
//   5) 同名同父同房支（或同名都无父无房支）在同一批里出现多次：里面再追加「 · #id」
// 房支取值：后端返回的 branch（房支名，列表/搜索/详情都会带）
// 父名取值顺序：后端返回的 father_name → 本次候选里按 father_id 查到的人名 → birth_father_text（谱外生父）
// 同名但房支不同不会追加 #id（标签本身已能区分）；下拉 value 仍是成员 id，不改提交。
//
// 用法（推荐，候选多时只建一次索引）：
//   import { createMemberLabeler } from '../utils/memberLabel'
//   const memberLabel = computed(() => createMemberLabeler(allMembers.value))
//   <el-option :label="memberLabel(m)" :value="m.id" />
// 只有一个成员对象、没有整份名单时：memberOptionLabel(m) 也能出基础标签。
// 下拉的 value 始终仍是成员 id，不影响原有提交。

function text(v) {
  return String(v == null ? '' : v).trim()
}

// 成员姓名（兼容只带 surname/given_name 的数据）
export function memberDisplayName(m) {
  const x = m || {}
  const name = text(x.name)
  if (name) return name
  const full = `${text(x.surname)}${text(x.given_name)}`
  if (full) return full
  return x.id ? `#${x.id}` : '（无名）'
}

// 之子 / 之女（gender=2 为女；其余按之子）
export function memberChildWord(m) {
  return Number(m && m.gender) === 2 ? '之女' : '之子'
}

function snapshotLabelParts(m, byId) {
  const name = memberDisplayName(m)
  let father = text(m && (m.father_name || m.birth_father_text))
  if (!father) {
    const fid = Number(m && m.father_id) || 0
    const f = fid && byId ? byId.get(fid) : null
    if (f) father = memberDisplayName(f)
  }
  const branch = text(m && m.branch)
  const gen = Number(m && m.generation) || 0
  const key = `${name}\u0000${father}\u0000${branch}`
  return { name, father, branch, gen, key }
}

function renderOptionLabel(m, byId, dupKeys, extraInside) {
  const { name, father, branch, gen, key } = snapshotLabelParts(m, byId)
  const id = Number(m && m.id) || 0
  const fatherPart = father ? `${father}${memberChildWord(m)}` : ''
  let inside = ''
  if (branch && fatherPart) inside = `${branch}·${fatherPart}`
  else if (branch) inside = branch
  else if (fatherPart) inside = fatherPart
  else if (gen > 0) inside = `第${gen}世`
  else if (id > 0) inside = `#${id}`
  if (extraInside) inside = inside ? `${inside} · ${extraInside}` : String(extraInside)
  if (dupKeys && dupKeys.has(key) && id > 0) {
    inside = inside ? `${inside} · #${id}` : `#${id}`
  }
  return inside ? `${name}（${inside}）` : name
}

// 建一个带索引的标签函数：同一批成员只扫一遍，重复判定 O(1)。
// 房支已自动进标签；extraInside 仍可附带其它信息：label(m, '说明') → 张三（李大之子 · 说明）
export function createMemberLabeler(members = []) {
  const list = Array.isArray(members) ? members : []
  const byId = new Map()
  for (const m of list) {
    const id = Number(m && m.id) || 0
    if (id) byId.set(id, m)
  }
  const seen = new Set()
  const dupKeys = new Set()
  for (const m of list) {
    const { key } = snapshotLabelParts(m, byId)
    if (seen.has(key)) dupKeys.add(key)
    else seen.add(key)
  }
  const label = (m, extraInside) => renderOptionLabel(m, byId, dupKeys, extraInside)
  label.members = list
  label.byId = byId
  label.dupKeys = dupKeys
  return label
}

// 一锤子调用。ctx 可传：createMemberLabeler 返回的标签函数 / 成员数组 / { members } / 省略。
// 注意：传数组会在每次调用时重建索引，只在候选很少或单条时用；列表渲染请用 createMemberLabeler。
export function memberOptionLabel(m, ctx) {
  if (typeof ctx === 'function') return ctx(m)
  if (Array.isArray(ctx)) return createMemberLabeler(ctx)(m)
  if (ctx && Array.isArray(ctx.members)) return createMemberLabeler(ctx.members)(m)
  return renderOptionLabel(m, null, null, '')
}

// 配偶候选项（父亲/祖父的配偶，如生母/嗣母）：统一带上所属人，避免同名分不清
export function spouseOptionLabel(s, ownerName) {
  const x = s || {}
  const name = memberDisplayName({ name: x.name, surname: x.surname, given_name: x.given_name, id: x.id })
  const type = text(x.type) || '配偶'
  const owner = text(ownerName)
  return owner ? `${name}（${owner}之配 · ${type}）` : `${name}（${type}）`
}
