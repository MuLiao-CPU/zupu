// 全视图生卒显示开关：统一设置键沿用 chuizhu_show_death_year（默认开）。
// 关 = 所有视图生年、卒年都不显示（垂珠/牒记/书页/房支谱/各树图详情）。
//
// 共享响应式状态 showBirthDeathState 是各视图的同一口径：
//   · loadShowBirthDeath 每次都向服务器复核（不吃模块缓存）——垂珠页有自己的
//     生卒开关、直接改服务器，切到牒记/树图时若读缓存旧值，生卒会照常显示，
//     开关看起来失效（问题3）；
//   · saveShowBirthDeath 保存成功后才更新共享状态，失败不污染；
//   · 垂珠页 loadAll 读到服务器值后用 syncShowBirthDeath 同步进来，
//     它的开关也走 saveShowBirthDeath 保存，两边不再各写各的。
import { ref } from 'vue'
import api from '../api/index.js'

export const showBirthDeathState = ref(true)

let cached = null
let apiImpl = api

// 设置值解析：后端 GET 返回布尔，但旧库/旧客户端可能存字符串 '1'/'0'/'true'/'false'
// 或数字 1/0，一律按真实含义认；缺失/空串用默认值（生卒/垂珠板块默认开、配偶名稱默认关）。
export function parseSwitchValue(v, defaultOn) {
  if (v === true || v === 1 || v === '1' || v === 'true') return true
  if (v === false || v === 0 || v === '0' || v === 'false') return false
  return !!defaultOn
}

export function syncShowBirthDeath(on) {
  cached = !!on
  showBirthDeathState.value = cached
  return cached
}

export async function loadShowBirthDeath() {
  try {
    const { data } = await apiImpl.get('/settings/family-surname')
    return syncShowBirthDeath(parseSwitchValue(data && data.chuizhu_show_death_year, true))
  } catch {
    // 取不到时回落上次已知值（没有则默认开），但不把回落值写进缓存毒化后续复核
    return cached !== null ? cached : true
  }
}

export async function saveShowBirthDeath(on) {
  await apiImpl.put('/settings/family-surname', { chuizhu_show_death_year: !!on })
  return syncShowBirthDeath(on)
}

export function _resetBirthDeathCache() { cached = null; showBirthDeathState.value = true }
export function _setBirthDeathApiForTest(fake) { apiImpl = fake || api }
