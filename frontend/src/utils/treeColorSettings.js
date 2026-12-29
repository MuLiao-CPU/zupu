/**
 * 世系图节点配色的服务端设置读取（settings 表：tree_male_color / tree_female_color）。
 *
 * 所有套用 `utils/treePalette.js` 的视图在挂载时调用一次 `loadTreeColorSettings()`：
 * 拿到设置后就地更新响应式 `SEX_NODE_COLORS`（见 applyTreeColors），布局 computed 与
 * 工具栏图例随之重绘；读不到/老库没有该键时保持默认（与改前一致）。
 * 设置页保存后也会立刻调用 `applyTreeColorSettings()`，再整页刷新。
 */
import api from '../api'
import { applyTreeColors, normalizeHexColor, TREE_COLOR_DEFAULTS } from './treePalette'

let lastApplied = { male: TREE_COLOR_DEFAULTS.male, female: TREE_COLOR_DEFAULTS.female }

/** 把 /settings/family-surname 的响应（或任意含两键的对象）应用到当前配色 */
export function applyTreeColorSettings(data) {
  const src = data || {}
  const male = normalizeHexColor(src.tree_male_color) || TREE_COLOR_DEFAULTS.male
  const female = normalizeHexColor(src.tree_female_color) || TREE_COLOR_DEFAULTS.female
  lastApplied = applyTreeColors({ male, female })
  return lastApplied
}

/** 从服务端读取配色设置（每次视图挂载调用；失败保留当前色） */
export async function loadTreeColorSettings() {
  try {
    const { data } = await api.get('/settings/family-surname')
    return applyTreeColorSettings(data)
  } catch (e) {
    return lastApplied
  }
}

/** 当前生效的主色（供测试/调试） */
export function currentTreeColors() {
  return { ...lastApplied }
}
