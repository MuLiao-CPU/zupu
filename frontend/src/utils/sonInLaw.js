/**
 * 女儿配偶的「入赘 / 女婿」标记（spouses.son_in_law_type；后端同口径 handler/son_in_law.go）
 *
 *   ''     = 未标（老数据一律为空 → 显示时按「女婿」兜底，不显示正配/继配/侧室）
 *   '入赘' = 入赘（招婿进门，承岳父一门）
 *   '女婿' = 女婿（非入赘，普通嫁女）
 *
 * 只对「本人是女性成员（女儿）」的配偶有意义；男性（儿子）的配偶是正常娶妻，
 * 录入弹窗不显示该选项（仍显示 正配/继配/侧室），后端也会按所属成员性别兜底清空；
 * 女儿（gender=2）的配偶 type 固定为「正配」，界面不显示名分，只显示 入赘/女婿。
 *
 * 与「成员 + members.clan_type=入赘」那套并存、互不覆盖：
 *   · 那套 = 把女婿当成谱内成员建，并在宗法里标入赘（见 utils/ruzhui.js）；
 *   · 这套 = 女儿加配偶仍走 spouses 流程，只给配偶标一下入赘/非入赘。
 * 两者都只影响显示（标签/谱书用字），不参与挂树、不改库里的父母字段。
 */
import { spouseMaritalMark } from './spouseStatus.js'

export const SON_IN_LAW_RUZHUI = '入赘'
export const SON_IN_LAW_NVXU = '女婿'

/** 录入弹窗的可选项（另有「未标」= 空串，不显示标签） */
export const SON_IN_LAW_OPTIONS = [
  { label: '入赘（招婿）', value: SON_IN_LAW_RUZHUI },
  { label: '女婿（非入赘）', value: SON_IN_LAW_NVXU }
]

/** 归一：只认 入赘 / 女婿（含繁体、赘婿等别名）；其余（含空、未知值）→ '' */
export function normalizeSonInLawType(v) {
  const s = String(v == null ? '' : v).trim()
  if (!s) return ''
  if (s === '女婿' || s === '女壻' || s === '非入赘' || s === '非入贅' || s === '归婿' || s === '歸婿') return SON_IN_LAW_NVXU
  if (/[赘贅贄]/.test(s)) return SON_IN_LAW_RUZHUI
  if (/[婿壻]/.test(s)) return SON_IN_LAW_NVXU
  return ''
}

/**
 * 配偶对象的标记文案：'入赘' / '女婿' / ''。
 * 也接受直接传字符串（老调用/单测方便）；空或未知 → ''（不显示）。
 */
export function sonInLawLabel(s) {
  const raw = s && typeof s === 'object' ? s.son_in_law_type : s
  return normalizeSonInLawType(raw)
}

/** 括号后缀：'（入赘）' / '（女婿）' / '' */
export function sonInLawSuffix(s) {
  const t = sonInLawLabel(s)
  return t ? '（' + t + '）' : ''
}

/** 婚姻状态括注：'（卒）' / '（离）' / … / ''（只看婚姻状态，不含入赘/女婿） */
export function spouseMaritalSuffix(s, mark) {
  const m = mark !== undefined ? String(mark == null ? '' : mark) : spouseMaritalMark(s)
  return m ? '（' + m + '）' : ''
}

/**
 * 括注合并：女儿配偶标记在前、婚姻状态括注在后 →「（入赘·卒）」。
 * 未标时只返回婚姻状态括注；都没有 → ''。
 * @param {object} s   配偶对象
 * @param {string} [mark] 婚姻状态括注；不传则按 spouseMaritalMark(s) 计算
 */
export function spouseTagSuffix(s, mark) {
  const tags = []
  const t = sonInLawLabel(s)
  if (t) tags.push(t)
  const m = mark !== undefined ? String(mark == null ? '' : mark) : spouseMaritalMark(s)
  if (m) tags.push(m)
  return tags.length ? '（' + tags.join('·') + '）' : ''
}

/**
 * 女儿（女性成员）配偶的显示名分：
 *   有 son_in_law_type 就用它（入赘 / 女婿）；未标（老数据空串）→ 默认「女婿」。
 * 女儿配偶一律不显示「正配 / 继配 / 侧室」。
 */
export const DAUGHTER_SPOUSE_DEFAULT = SON_IN_LAW_NVXU // 未标 → 女婿
export function daughterSpouseLabel(s) {
  return sonInLawLabel(s) || DAUGHTER_SPOUSE_DEFAULT
}

/**
 * 配偶显示名分（按所属成员性别）：
 *   - 女性成员（女儿，ownerGender=2）→ 入赘 / 女婿（未标=女婿），隐藏正配/继配/侧室；
 *   - 男性成员（儿子）/未知 → 原 s.type（空则 fallbackType）。
 */
export function spouseDisplayType(s, ownerGender, fallbackType = '') {
  if (Number(ownerGender) === 2) return daughterSpouseLabel(s)
  return (s && s.type ? s.type : fallbackType)
}

/**
 * 配偶「名分 + 括注」文案（按所属成员性别）：
 *   - 女儿配偶：入赘/女婿 + 婚姻状态括注（入赘（卒） / 女婿），不再出现正配/继配/侧室；
 *   - 男性配偶：原类型 + 括注（正配（入赘·卒） / 继配（卒）），与改前一致。
 */
export function spouseTypeText(s, fallbackType = '配', ownerGender = 0) {
  if (Number(ownerGender) === 2) {
    return daughterSpouseLabel(s) + spouseMaritalSuffix(s)
  }
  return (s && s.type ? s.type : fallbackType) + spouseTagSuffix(s)
}
