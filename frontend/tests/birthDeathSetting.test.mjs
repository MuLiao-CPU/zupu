// 生卒/配偶名稱开关单测（node --test frontend/tests/）
// 问题3 回归：生卒开关关后各视图都不显示——
//   · load 每次向服务器复核（旧实现模块缓存永不失效：垂珠页关了生卒，
//     切到牒记/树图仍读到缓存的「开」，生卒照常显示）；
//   · save 成功后才更新共享状态，失败不污染；
//   · 设置值布尔/字符串（true/false、"1"/"0"、"true"/"false"）都认。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseSwitchValue, loadShowBirthDeath, saveShowBirthDeath,
  syncShowBirthDeath, showBirthDeathState, _resetBirthDeathCache, _setBirthDeathApiForTest
} from '../src/utils/birthDeathSetting.js'
import { spouseDisplayName } from '../src/utils/spouseDisplay.js'
import { renumberSheetsForWushi } from '../src/utils/wushiRenumber.js'

test('parseSwitchValue：布尔/字符串/数字/缺失', () => {
  assert.equal(parseSwitchValue(true, false), true)
  assert.equal(parseSwitchValue(false, true), false)
  assert.equal(parseSwitchValue('1', false), true)
  assert.equal(parseSwitchValue('0', true), false)
  assert.equal(parseSwitchValue('true', false), true)
  assert.equal(parseSwitchValue('false', true), false)
  assert.equal(parseSwitchValue(1, false), true)
  assert.equal(parseSwitchValue(0, true), false)
  assert.equal(parseSwitchValue(undefined, true), true)   // 缺失用默认（生卒/世系圖默认开）
  assert.equal(parseSwitchValue(undefined, false), false) // 配偶名稱默认关
  assert.equal(parseSwitchValue(null, true), true)
  assert.equal(parseSwitchValue('', true), true)
})

test('load 每次复核服务器：垂珠关生卒后切视图读到关', async () => {
  _resetBirthDeathCache()
  let server = true
  _setBirthDeathApiForTest({
    get: async () => ({ data: { chuizhu_show_death_year: server } }),
    put: async (url, body) => { server = body.chuizhu_show_death_year; return { data: {} } }
  })
  assert.equal(await loadShowBirthDeath(), true)
  // 垂珠页自己的开关直接改了服务器（不经 BirthDeathSwitch 组件）
  server = false
  assert.equal(await loadShowBirthDeath(), false, '缓存不得盖住服务器新值')
  assert.equal(showBirthDeathState.value, false)
  // 服务器回字符串格式也认
  _setBirthDeathApiForTest({
    get: async () => ({ data: { chuizhu_show_death_year: '0' } }),
    put: async () => ({ data: {} })
  })
  assert.equal(await loadShowBirthDeath(), false)
})

test('save 即时生效；服务器失败本地生效不回滚', async () => {
  _resetBirthDeathCache()
  syncShowBirthDeath(true)
  let fail = false
  _setBirthDeathApiForTest({
    get: async () => ({ data: { chuizhu_show_death_year: true } }),
    put: async () => { if (fail) throw new Error('403'); return { data: {} } }
  })
  await saveShowBirthDeath(false)
  assert.equal(showBirthDeathState.value, false)
  fail = true
  await assert.rejects(() => saveShowBirthDeath(true))
  assert.equal(showBirthDeathState.value, true, '保存失败仍本地生效，不回滚成不管用')
})

test('load 失败不毒化缓存：下次仍复核', async () => {
  _resetBirthDeathCache()
  let fail = true
  _setBirthDeathApiForTest({
    get: async () => { if (fail) throw new Error('net'); return { data: { chuizhu_show_death_year: false } } },
    put: async () => ({ data: {} })
  })
  assert.equal(await loadShowBirthDeath(), true) // 失败回落默认开
  fail = false
  assert.equal(await loadShowBirthDeath(), false)
})

test('配偶名稱开关：关=王氏，开=本人姓名（三种数据形状）', () => {
  // 后端垂珠形状
  assert.equal(spouseDisplayName({ name: '王氏', personal_name: '王秀兰' }, false), '王氏')
  assert.equal(spouseDisplayName({ name: '王氏', personal_name: '王秀兰' }, true), '王秀兰')
  // 原始配偶记录
  assert.equal(spouseDisplayName({ surname: '王', given_name: '秀兰', name: '王秀兰' }, false), '王氏')
  assert.equal(spouseDisplayName({ surname: '王', given_name: '秀兰', name: '王秀兰' }, true), '王秀兰')
  // 只有全名（老导入）：关时也要推出姓，不能原样写全名
  assert.equal(spouseDisplayName({ name: '王秀兰' }, false), '王氏')
  assert.equal(spouseDisplayName({ name: '王秀兰' }, true), '王秀兰')
  assert.equal(spouseDisplayName({ name: '氏' }, false), '氏')
  assert.equal(spouseDisplayName(null, false), '')
})

test('世系圖页数变化原地重排页码（不清空 sheets、不卸载子组件）', () => {
  const sheets = [
    { kind: 'preface', pageNo: 1 },
    { kind: 'chart', pageNo: 2 },
    { kind: 'bio', pageNo: 3, right: [{ id: 11 }], left: [{ id: 12 }] },
    { kind: 'bio', pageNo: 4, right: [{ id: 13 }], left: [] }
  ]
  // 世系圖插在第 2 页之前（wushiPos=1）、占 5 页 → 其后页码 +5
  let bioMap = renumberSheetsForWushi(sheets, 1, 5)
  assert.deepEqual(sheets.map(s => s.pageNo), [1, 7, 8, 9])
  assert.deepEqual(bioMap, { 11: 8, 12: 8, 13: 9 })
  // 关世系圖（占 0 页）→ 页码恢复连续
  bioMap = renumberSheetsForWushi(sheets, 1, 0)
  assert.deepEqual(sheets.map(s => s.pageNo), [1, 2, 3, 4])
  assert.deepEqual(bioMap, { 11: 3, 12: 3, 13: 4 })
  // 世系圖在最后（wushiPos = sheets.length）→ 前面页码不变
  renumberSheetsForWushi(sheets, sheets.length, 5)
  assert.deepEqual(sheets.map(s => s.pageNo), [1, 2, 3, 4])
})
