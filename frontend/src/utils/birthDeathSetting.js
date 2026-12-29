// 全视图生卒显示开关：统一设置键沿用 chuizhu_show_death_year（默认开）。
// 关 = 所有视图生年、卒年都不显示（垂珠/牒记/书页/房支谱/各树图详情）。
import api from '../api'

let cached = null
export async function loadShowBirthDeath() {
  if (cached !== null) return cached
  try {
    const { data } = await api.get('/settings/family-surname')
    cached = !(data && data.chuizhu_show_death_year === false)
  } catch { cached = true }
  return cached
}
export async function saveShowBirthDeath(on) {
  cached = !!on
  await api.put('/settings/family-surname', { chuizhu_show_death_year: !!on })
}
export function _resetBirthDeathCache() { cached = null }
