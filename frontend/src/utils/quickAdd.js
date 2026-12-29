/**
 * 世系图「选中人物 → 四周方位快捷添加亲属」公共实现（5 个视图共用）。
 *
 * - useQuickAddSetting(): 读写系统设置 settings.tree_quick_add（唯一开关，默认关）
 * - useQuickAdd(): 选中态、四方位预填、保存后的父亲回写/排行插入/世代顺移、
 *   配偶弹窗、人物卡片「查看资料 / 编辑资料」等全部交互
 * - quickButtonPositions(): 把节点屏幕几何换算成四方位按钮坐标（按钮固定像素，不随缩放变形）
 * - 排行（rank.js）、母亲分组（spouseGroups.js）、世代顺移（generationShift.js）全部沿用既有实现，
 *   不在各视图另写一套。
 */
import { reactive, ref, computed, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import api from '../api'
import { canEdit, canManageSystemSettings } from './auth'
import { compareSiblings, rankNum } from './rank'
import { motherGroupIndex, sortSpousesByOrder } from './spouseGroups'
import { previewGenerationShift, confirmGenerationShift } from './generationShift'
import { isRuzhui } from './ruzhui'

export const QUICK_BTN_W = 62
export const QUICK_BTN_H = 30

/** 系统设置里的「方位快捷添加」开关（与系统设置页共用同一个 settings.tree_quick_add）。 */
export function useQuickAddSetting() {
  const enabled = ref(false)
  const saving = ref(false)
  const settings = reactive({})
  const canManage = computed(() => canManageSystemSettings())

  // 返回 /settings/family-surname 的完整内容（family_surname / mother_default / tree_quick_add…）
  async function load() {
    const { data } = await api.get('/settings/family-surname')
    Object.assign(settings, data || {})
    enabled.value = !!settings.tree_quick_add
    return settings
  }

  // 保存开关；失败抛错由调用方提示（不静默改状态）
  async function save(val) {
    saving.value = true
    try {
      await api.put('/settings/family-surname', { tree_quick_add: !!val })
      enabled.value = !!val
      settings.tree_quick_add = !!val
      return true
    } finally {
      saving.value = false
    }
  }

  return { enabled, saving, settings, canManage, load, save }
}

/** 把屏幕几何换算为叠加层按钮坐标（clamp 在画布内；与宝塔式改前完全同一位移规则）。 */
export function quickButtonPositions(anchor) {
  if (!anchor || !anchor.card) return null
  const card = anchor.card
  const b = anchor.bounds || {}
  const vw = Number(b.w) || 1200
  const vh = Number(b.h) || 800
  const W = QUICK_BTN_W
  const H = QUICK_BTN_H
  const clamp = (v, min, max) => Math.min(Math.max(min, v), Math.max(min, max))
  const bx = x => clamp(x, 4, vw - W - 4)
  const by = y => clamp(y, 4, vh - H - 4)
  const cx = card.x + card.w / 2
  const unitLeft = anchor.unitLeft != null ? anchor.unitLeft : card.x
  const unitRight = anchor.unitRight != null ? anchor.unitRight : card.x + card.w
  const sideY = anchor.sideY != null ? anchor.sideY : card.y + card.h / 2
  const up = { x: bx(cx - W / 2), y: by(card.y - H - 10) }
  const down = { x: bx(cx - W / 2), y: by(card.y + card.h + 6) }
  const left = { x: bx(unitLeft - W - 6), y: by(sideY - H / 2) }
  const right = { x: bx(unitRight + 6), y: by(sideY - H / 2) }
  const menuY = by(down.y + H + 4)
  const son = { x: bx(cx - W - 2), y: menuY }
  const daughter = { x: bx(cx + 2), y: menuY }
  return { up, down, left, right, son, daughter }
}

export function quickPersonName(m) {
  if (!m) return ''
  return m.name || ((m.surname || '') + (m.given_name || '')) || ''
}

// 主图显示的配偶口径（与宝塔式一致：正配/继配/侧室，按婚次排序；各视图的布局过滤不受影响）
export function quickSpouseList(m) {
  return sortSpousesByOrder((m && m.spouses ? m.spouses : [])
    .filter(s => s.type === '正配' || s.type === '继配' || s.type === '侧室'))
}

// —— 排行（长幼）自动插入：沿用 utils/rank.js 的口径（排行 > 出生 > id）——
export function detectRankStyle(list) {
  const vals = (list || []).map(m => String((m && m.rank) || '').trim()).filter(Boolean)
  if (!vals.length) return 'num'
  if (vals.some(v => v.startsWith('行'))) return 'hang'
  if (vals.every(v => /^[零〇一二三四五六七八九十百廿卅]+$/.test(v))) return 'cn'
  return 'num'
}
export function toCnNum(n) {
  const d = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']
  if (n <= 0) return String(n)
  if (n < 10) return d[n]
  if (n === 10) return '十'
  if (n < 20) return '十' + d[n - 10]
  if (n < 100) return d[Math.floor(n / 10)] + '十' + (n % 10 ? d[n % 10] : '')
  return String(n)
}
export function formatRank(n, style) {
  if (style === 'hang') return '行' + toCnNum(n)
  if (style === 'cn') return toCnNum(n)
  return String(n)
}

// 提交 PUT 前清理只读/聚合字段（与 MemberEditDialog 同口径：biography 回写原值，spouses 等不提交）
export function cleanupMemberPayload(payload) {
  if (Object.prototype.hasOwnProperty.call(payload, 'biography_raw')) {
    payload.biography = payload.biography_raw || ''
    delete payload.biography_raw
  }
  ;['spouses', 'newChildren', 'generation_changes', 'account_password', '_draft',
    'has_bio', 'adopt_father_id', 'adopt_kind', 'parent_ref_fixed', 'father_ref_is_female',
    '_parentRefFixed', '_parentRefFixedName', '_fatherRefIsFemale', '_fatherRefIsFemaleName',
    'no_heir', 'lost_contact'].forEach(k => { delete payload[k] })
  return payload
}

export async function putMemberFields(member, patch) {
  const payload = cleanupMemberPayload(JSON.parse(JSON.stringify(member || {})))
  Object.assign(payload, patch || {})
  payload.name = (payload.surname || '') + (payload.given_name || '')
  const r = await api.put(`/members/${payload.id}`, payload)
  if (r.data && r.data.draft) throw new Error(r.data.message || '已提交审核（未直接写入）')
  return r.data
}

// 把 created 插到目标之后（或末尾）并保持同辈排行连续：
// 先按现有口径算「加上新成员后的自然位置」，若已经在目标位置则不动任何人的排行；
// 否则按目标顺序重排 rank（只改排行名次数字对不上的成员，保留原有「行一/1」等写法风格）。
export async function applyRankInsert(members, group, created, insertAt) {
  const sorted = [...group].sort(compareSiblings)
  const combined = [...sorted, created].sort(compareSiblings)
  const combinedIdx = combined.findIndex(m => Number(m.id) === Number(created.id))
  if (combinedIdx === insertAt) return false
  const desired = [...sorted]
  desired.splice(Math.min(Math.max(0, insertAt), desired.length), 0, created)
  const style = detectRankStyle(sorted)
  let changed = 0
  for (let i = 0; i < desired.length; i++) {
    const m = desired[i]
    const target = i + 1
    if (Number(m.id) === Number(created.id)) {
      const text = formatRank(target, style)
      if (String(m.rank || '').trim() === text) continue
      await putMemberFields(m, { rank: text })
      changed++
      continue
    }
    if (rankNum(m.rank) !== target) {
      const text = formatRank(target, style)
      if (String(m.rank || '').trim() === text) continue
      const raw = (members || []).find(x => Number(x.id) === Number(m.id)) || m
      await putMemberFields(raw, { rank: text })
      changed++
    }
  }
  return changed > 0
}

export function findHusbandMemberFor(members, member, spouse) {
  if (!spouse || !member) return null
  const name = String(spouse.name || ((spouse.surname || '') + (spouse.given_name || '')) || '').trim()
  if (!name) return null
  const myGen = Number(member.generation) || 0
  const list = (members || []).filter(m =>
    Number(m.id) !== Number(member.id) &&
    Number(m.id) !== Number(member.father_id || 0) &&
    Number(m.gender) === 1 &&
    (m.name || ((m.surname || '') + (m.given_name || '')) || '').trim() === name
  )
  if (!list.length) return null
  const score = (m) => {
    const g = Number(m.generation) || 0
    const genScore = (myGen > 0 && g === myGen) ? 0 : (myGen > 0 && Math.abs(g - myGen) === 1 ? 1 : 2)
    return (isRuzhui(m) ? 0 : 10) + genScore
  }
  return [...list].sort((a, b) => score(a) - score(b) || Number(a.id) - Number(b.id))[0]
}

export function quickSurname(cur, settings) {
  if (settings && settings.allow_foreign_surname) return cur.surname || settings.family_surname || ''
  return (settings && settings.family_surname) || cur.surname || ''
}

// 复用现有 MemberEditDialog（member 传无 id 的对象 = 新增）：按方位预填父母/性别/世代/房支
export function makeQuickPreset(kind, cur, { settings, members } = {}) {
  const st = settings || {}
  const rt = cur.record_type || '内纪'
  const floor = rt === '外纪' ? 0 : 1
  const curGen = Number.isFinite(Number(cur.generation)) ? Math.trunc(Number(cur.generation)) : floor
  const base = {
    id: 0, surname: quickSurname(cur, st), given_name: '', name: '',
    gender: 1, rank: '', generation: curGen, generation_word: '',
    clan_type: '本生', record_type: rt, lineage_side: '', lineage_adoption_id: null,
    branch_id: cur.branch_id || 0, branch: cur.branch || '',
    birth_calendar: 'solar', birth_date: '', birth_hour: '',
    death_calendar: 'solar', death_date: '', death_hour: '',
    birth_gregorian: '', birth_lunar: '', birth_ganzhi: '', birth_era: '',
    death_gregorian: '', death_lunar: '', death_ganzhi: '', death_era: '',
    father_id: null, mother_id: null, mother_spouse_id: null, birth_father_text: '',
    adoptions: [], newChildren: [],
    zi: '', hao: '', native_place: '', current_place: '', phone: '', occupation: '', education: '',
    title: '', married_out: '', burial_place: '', dna_haploid: '', dna_diploid: '', dna_mito: '', son_id: 0
  }
  if (kind === 'father') {
    const gen = Math.max(floor, curGen - 1)
    return {
      preset: { ...base, generation: gen },
      title: '新增父亲',
      hint: `快捷添加：为「${quickPersonName(cur)}」新增父亲。世代预填第 ${gen} 世（= 当前第 ${curGen} 世 - 1）；保存后会把它设为「${quickPersonName(cur)}」的生父；若世代冲突，先按现有「世代自动顺移」确认再整支顺移。`
    }
  }
  if (kind === 'sibling') {
    const hasParents = !!(Number(cur.father_id) || Number(cur.mother_id))
    return {
      preset: {
        ...base, generation: curGen,
        father_id: Number(cur.father_id) || null,
        mother_id: Number(cur.mother_id) || null,
        mother_spouse_id: Number(cur.mother_spouse_id) || null,
        birth_father_text: cur.birth_father_text || ''
      },
      title: '新增兄妹',
      hint: hasParents
        ? `快捷添加：为「${quickPersonName(cur)}」添加同父同母的兄妹（沿用同一对父母、第 ${curGen} 世）。排行留空 = 保存后自动插到「${quickPersonName(cur)}」之后；填了排行则按你填的排行。`
        : `提示：「${quickPersonName(cur)}」尚未登记父母，新增兄妹会同样不挂父母（不会形成兄弟连线）；建议先用上方「＋父亲」补上父亲。`
    }
  }
  // 子女：儿子 / 女儿
  const isFemale = Number(cur.gender) === 2
  const spList = quickSpouseList(cur)
  let fid = null, mid = null, msid = null, bft = ''
  let baseGen = curGen
  if (isFemale) {
    mid = cur.id
    if (spList.length) {
      const husband = spList.find(s => s.type === '正配') || spList[0]
      const hm = findHusbandMemberFor(members, cur, husband)
      if (hm) {
        fid = hm.id
        baseGen = Math.max(baseGen, Number(hm.generation) || 0)
      } else if (husband) {
        bft = String(husband.name || ((husband.surname || '') + (husband.given_name || '')) || '').trim()
      }
    }
  } else {
    fid = cur.id
    msid = spList.length ? spList[0].id : null
  }
  const childGen = Math.max(1, baseGen + 1)
  const isDaughter = kind === 'daughter'
  const label = isDaughter ? '女儿' : '儿子'
  const parentText = isFemale
    ? `生母 = 当前成员${fid ? '；生父按现有规则取女婿成员' : (bft ? `；生父（谱外）= ${bft}` : '')}`
    : '生父 = 当前成员'
  return {
    preset: {
      ...base, record_type: '内纪', generation: childGen,
      gender: isDaughter ? 2 : 1,
      father_id: fid, mother_id: mid, mother_spouse_id: msid, birth_father_text: bft
    },
    title: isDaughter ? '新增女儿' : '新增儿子',
    hint: `快捷添加：为「${quickPersonName(cur)}」添加${label}。性别预填「${label}」，${parentText}，第 ${childGen} 世；排行留空 = 保存后加在最后，填了排行则按你填的排行。`
  }
}

// 上·加父亲：父亲已新建 → 把当前成员的生父设为它（世代 = 父亲 + 1，冲突走现有顺移确认）
export async function linkQuickFather(members, targetId, father) {
  const raw = (members || []).find(m => Number(m.id) === Number(targetId))
  if (!raw) return
  const floor = String(raw.record_type || '').trim() === '外纪' ? 0 : 1
  const newGen = Math.max(floor, Math.trunc(Number(father.generation) || 0) + 1)
  const payload = cleanupMemberPayload(JSON.parse(JSON.stringify(raw)))
  payload.father_id = Number(father.id)
  payload.generation = newGen
  if (!Number(payload.branch_id) && Number(father.branch_id)) payload.branch_id = father.branch_id
  const plan = await previewGenerationShift(payload)
  if (plan && Array.isArray(plan.changes) && plan.changes.some(x => x.changed)) {
    const ok = await confirmGenerationShift(plan)
    if (!ok) {
      ElMessage.info(`已新建父亲「${quickPersonName(father)}」，但已取消设为生父；可在成员编辑里手动设置`)
      return
    }
  }
  const r = await api.put(`/members/${raw.id}`, payload)
  if (r.data && r.data.draft) { ElMessage.success(r.data.message || '已提交审核'); return }
  const shifted = Array.isArray(r.data?.generation_changes) ? r.data.generation_changes.filter(x => x.changed).length : 0
  ElMessage.success(`已把「${quickPersonName(father)}」设为「${quickPersonName(raw)}」的生父${shifted ? `，世代顺移 ${shifted} 人` : ''}`)
}

// 左·加兄妹：rank 留空时按长幼插到当前成员之后；用户填了 rank 就按用户的
export async function orderQuickSibling(members, targetId, created) {
  if (String(created.rank || '').trim()) return
  const target = (members || []).find(m => Number(m.id) === Number(targetId))
  if (!target) return
  const fid = Number(created.father_id || target.father_id || 0)
  const mid = Number(created.mother_id || target.mother_id || 0)
  const msid = Number(created.mother_spouse_id || target.mother_spouse_id || 0)
  if (!fid && !mid) {
    ElMessage.info('提示：当前成员未登记父母，新增兄妹未与当前成员形成同父同母关系，未自动调整排行')
    return
  }
  const group = (members || []).filter(m => {
    if (Number(m.id) === Number(target.id)) return true
    if (Number(m.id) === Number(created.id)) return false
    if ((m.record_type || '内纪') !== (created.record_type || '内纪')) return false
    if (Number(m.generation) !== Number(created.generation)) return false
    if ((Number(m.father_id) || 0) !== fid) return false
    if ((Number(m.mother_id) || 0) !== mid) return false
    if ((Number(m.mother_spouse_id) || 0) !== msid) return false
    return true
  })
  const sorted = [...group].sort(compareSiblings)
  const targetIdx = sorted.findIndex(m => Number(m.id) === Number(target.id))
  const insertAt = targetIdx >= 0 ? targetIdx + 1 : sorted.length
  const changed = await applyRankInsert(members, group, created, insertAt)
  if (changed) ElMessage.success('排行已按长幼插到当前成员之后')
}

// 下·加儿/女：rank 留空时加在本支子女最后；用户填了 rank 就按用户的
export async function orderQuickChild(members, targetId, created, inferMother) {
  if (String(created.rank || '').trim()) return
  const fid = Number(created.father_id) || 0
  const mid = Number(created.mother_id) || 0
  let group = []
  if (fid) {
    const fatherRaw = (members || []).find(m => Number(m.id) === fid) || null
    const opts = fatherRaw
      ? { spouses: quickSpouseList(fatherRaw), allSpouses: fatherRaw.spouses || [], infer: !!inferMother }
      : {}
    const createdIdx = fatherRaw ? motherGroupIndex(created, fatherRaw, opts) : 0
    group = (members || []).filter(m => {
      if (Number(m.id) === Number(created.id) || Number(m.id) === fid) return false
      if ((m.record_type || '内纪') !== (created.record_type || '内纪')) return false
      if (Number(m.generation) !== Number(created.generation)) return false
      if (Number(m.father_id) !== fid) return false
      return !fatherRaw || motherGroupIndex(m, fatherRaw, opts) === createdIdx
    })
  } else if (mid) {
    group = (members || []).filter(m => {
      if (Number(m.id) === Number(created.id)) return false
      if ((m.record_type || '内纪') !== (created.record_type || '内纪')) return false
      if (Number(m.generation) !== Number(created.generation)) return false
      return Number(m.mother_id) === mid && !(Number(m.father_id) > 0)
    })
  }
  if (!group.length) return
  const changed = await applyRankInsert(members, group, created, group.length)
  if (changed) ElMessage.success('排行已按长幼排入子女末尾')
}

/**
 * 公共交互状态与动作（由 QuickAddAround.vue 使用）。
 * @param {object} opts
 * @param {() => Array} opts.members   当前 /members/with-spouses 原始成员
 * @param {() => object} opts.settings /settings/family-surname 内容
 * @param {() => boolean} opts.enabled 设置开关
 * @param {(raw: object) => void} opts.openProfile 打开该成员现有资料入口（各视图保持各自习惯）
 * @param {() => Promise<void>} opts.refresh 重新拉成员并保留视图缩放/平移
 */
export function useQuickAdd(opts = {}) {
  const getMembers = () => (opts.members ? opts.members() : []) || []
  const getSettings = () => (opts.settings ? opts.settings() : {}) || {}
  const isEnabled = () => !!(opts.enabled ? opts.enabled() : false)
  const refresh = async () => { if (opts.refresh) await opts.refresh() }
  const openProfile = (raw) => { if (opts.openProfile) opts.openProfile(raw) }

  const active = computed(() => isEnabled() && canEdit())
  const selectedId = ref(0)
  const selectedKey = ref('')
  const downOpen = ref(false)
  const pending = ref(null)           // { type: 'father'|'sibling'|'son'|'daughter', targetId }
  const newTitle = ref('新增成员')
  const hint = ref('')
  const editVisible = ref(false)
  const editMemberRow = ref(null)
  const spouseDlg = ref(null)

  const selectedRawMember = computed(() => {
    if (!selectedId.value) return null
    return getMembers().find(m => Number(m.id) === Number(selectedId.value)) || null
  })
  const selectedSpouses = computed(() => selectedRawMember.value?.spouses || [])
  const cardName = computed(() => quickPersonName(selectedRawMember.value))
  const cardGen = computed(() => {
    const m = selectedRawMember.value
    if (!m) return ''
    return m.record_type === '外纪' ? `外纪${Number(m.generation) + 1}世` : `第${m.generation}世`
  })

  function clearSelection() {
    selectedId.value = 0
    selectedKey.value = ''
    downOpen.value = false
  }
  function isSelected(id) {
    return active.value && !!selectedId.value && Number(id) === Number(selectedId.value)
  }
  function onCanvasClick() {
    if (active.value && selectedId.value) clearSelection()
  }
  // 首次点击选中（高亮 + 四方位按钮）；再次点击同一位人物 → 打开该视图原有资料入口
  function onNodeClick(id, key) {
    if (!active.value) return
    const num = Number(id) || 0
    if (!num) return
    if (selectedId.value && num === Number(selectedId.value)) {
      openSelectedProfile()
      return
    }
    selectedId.value = num
    selectedKey.value = key != null ? String(key) : String(num)
    downOpen.value = false
  }
  function openSelectedProfile() {
    const raw = selectedRawMember.value
    if (raw) openProfile(raw)
  }
  function editSelected() {
    const raw = selectedRawMember.value
    if (!raw) return
    pending.value = null
    newTitle.value = '新增成员'
    hint.value = ''
    editMemberRow.value = raw
    editVisible.value = true
  }

  async function startQuickAdd(kind) {
    if (!canEdit()) { ElMessage.warning('需要编辑权限'); return }
    const cur = selectedRawMember.value
    if (!cur) return
    downOpen.value = false
    if (kind === 'spouse') {
      if (!spouseDlg.value) return
      spouseDlg.value.open(null)
      return
    }
    if (kind === 'father' && Number(cur.father_id) > 0) {
      try {
        await ElMessageBox.confirm(`「${quickPersonName(cur)}」已有生父，仍要新增一位父亲并改设生父吗？`, '确认改设父亲', {
          type: 'warning', confirmButtonText: '继续', cancelButtonText: '取消'
        })
      } catch (e) { return }
    }
    const { preset, title, hint: h } = makeQuickPreset(kind, cur, { settings: getSettings(), members: getMembers() })
    pending.value = { type: kind, targetId: cur.id }
    newTitle.value = title
    hint.value = h
    editMemberRow.value = preset
    editVisible.value = true
  }

  async function onMemberSaved(created) {
    const p = pending.value
    if (!p) {
      await refresh()
      return
    }
    pending.value = null
    newTitle.value = '新增成员'
    hint.value = ''
    const settings = getSettings()
    const members = getMembers()
    try {
      if (!created || created._draft || !created.id) {
        ElMessage.info('已提交审核，审核通过后新成员才会出现在图中')
      } else if (p.type === 'father') {
        await linkQuickFather(members, p.targetId, created)
      } else if (p.type === 'sibling') {
        await orderQuickSibling(members, p.targetId, created)
      } else if (p.type === 'son' || p.type === 'daughter') {
        await orderQuickChild(members, p.targetId, created, !!settings.mother_default)
      }
    } catch (e) {
      ElMessage.error('快捷添加后续处理失败：' + (e?.response?.data?.error || e.message || e))
    } finally {
      await refresh()
    }
  }
  async function onQuickSpouseSaved() {
    await refresh()
  }
  // 对话框关闭（取消/右上角/ESC）：没走 onMemberSaved 就清掉待办的快捷上下文
  function onEditDialogClosed(info) {
    if (info && info.saved) return
    pending.value = null
    newTitle.value = '新增成员'
    hint.value = ''
    if (editMemberRow.value && !editMemberRow.value.id) editMemberRow.value = null
  }

  watch(active, (v) => { if (!v) clearSelection() })
  watch(() => getMembers(), (list) => {
    if (selectedId.value && !(list || []).some(m => Number(m.id) === Number(selectedId.value))) {
      clearSelection()
    }
  })

  return {
    active, selectedId, selectedKey, downOpen, pending, newTitle, hint,
    editVisible, editMemberRow, spouseDlg, selectedRawMember, selectedSpouses,
    cardName, cardGen,
    clearSelection, isSelected, onCanvasClick, onNodeClick, openSelectedProfile,
    editSelected, startQuickAdd, onMemberSaved, onEditDialogClosed, onQuickSpouseSaved
  }
}
