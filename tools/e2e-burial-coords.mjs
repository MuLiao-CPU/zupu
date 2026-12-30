#!/usr/bin/env node
// 成员/配偶「葬地打点 + 详情页 📍 导航」验收（真浏览器 + 接口）
// 用法：BASE=http://127.0.0.1:19811 USER_NAME=admin PASS=admin123 node tools/e2e-burial-coords.mjs
// 依赖测试库：成员 6/7、配偶 5/7/8（脚本开头会通过接口重置这几条，避免脏数据影响断言）
import { chromium } from '/vol1/@appshare/dsh/tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'
import path from 'node:path'

const CHROME = process.env.CHROME || '/vol1/@appshare/dsh/dsh_home/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
const BASE = process.env.BASE || 'http://127.0.0.1:19811'
const USER = process.env.USER_NAME || 'admin'
const PASS = process.env.PASS || 'admin123'
const OUT = process.env.SHOT_DIR || path.resolve('docs/screenshots')
fs.mkdirSync(OUT, { recursive: true })

const IDS = { member: 6, memberHint: 7, spouse: 5, spouseC1: 7, spouseC2: 8 }
const fail = []
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail.push(msg) }
const sleep = ms => new Promise(r => setTimeout(r, ms))

// ===== 登录（接口 + 浏览器共用）=====
const loginResp = await (await fetch(BASE + '/api/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: USER, password: PASS })
})).json()
if (!loginResp.token) { console.error('登录失败', JSON.stringify(loginResp).slice(0, 300)); process.exit(1) }
const TOKEN = loginResp.token

async function apiGet(p) {
  const r = await fetch(BASE + '/api' + p, { headers: { Authorization: 'Bearer ' + TOKEN } })
  return r.json()
}
async function apiPut(p, body) {
  const r = await fetch(BASE + '/api' + p, {
    method: 'PUT', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  return r.json()
}
async function resetMember(id, patch) {
  const m = await apiGet('/members/' + id)
  Object.assign(m, patch)
  const r = await apiPut('/members/' + id, m)
  return r
}
async function resetSpouse(id, patch) {
  const s = await apiGet('/spouses/' + id)
  Object.assign(s, patch)
  const r = await apiPut('/spouses/' + id, s)
  return r
}
async function waitFor(fn, ms = 8000, step = 200) {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last } catch (e) { /* ignore */ }
    await sleep(step)
  }
  return last
}

// 重置测试数据（成员 6 = 打点测试；成员 7 = 有葬地未打点 + 两位配偶；配偶 5 复位）
await resetMember(IDS.member, { burial_place: '', burial_lng: 0, burial_lat: 0 })
await resetMember(IDS.memberHint, { burial_place: '成员七的墓址（配偶不应带出）', burial_lng: 0, burial_lat: 0 })
await resetSpouse(IDS.spouse, { burial_place: '', burial_lng: 0, burial_lat: 0 })
await resetSpouse(IDS.spouseC1, { burial_place: '', burial_lng: 0, burial_lat: 0 })
await resetSpouse(IDS.spouseC2, { burial_place: '', burial_lng: 0, burial_lat: 0 })

// ===== 浏览器 =====
const b = await chromium.launch({ executablePath: CHROME })
const ctx = await b.newContext({ viewport: { width: 1500, height: 1050 } })
await ctx.addInitScript(([t, u]) => {
  localStorage.setItem('token', t)
  localStorage.setItem('user', JSON.stringify(u))
  localStorage.setItem('hm_basemap', 'online')
  if (u && u.id) localStorage.setItem('zupu_sponsor_shown:u' + u.id, '1')
}, [loginResp.token, loginResp.user])
const page = await ctx.newPage()
const pageErrors = []
page.on('pageerror', e => pageErrors.push(String(e).slice(0, 300)))
page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) pageErrors.push('[console] ' + m.text().slice(0, 200)) })

const dialog = () => page.locator('.el-dialog:visible')
const formItem = (text) => dialog().locator('.el-form-item').filter({ hasText: text }).first()

async function openMemberEdit(id) {
  await page.goto(`${BASE}/member/${id}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('.member-detail .info-grid', { timeout: 20000 })
  await page.getByRole('button', { name: '编辑', exact: true }).first().click()
  await page.waitForSelector('.el-dialog:visible', { timeout: 10000 })
  await page.waitForFunction(() => {
    const d = document.querySelector('.el-dialog')
    return d && (d.textContent || '').includes('编辑成员')
  }, null, { timeout: 10000 })
}
async function pickOnMap(lng, lat, expectedPlace) {
  const mapItem = formItem('葬地')
  await mapItem.getByRole('button', { name: /地图打点/ }).click()
  await page.waitForSelector('.mp-dialog:visible', { timeout: 15000 })
  await page.waitForSelector('.mp-dialog:visible .mp-map', { timeout: 15000 })
  await sleep(500)
  const placeText = await page.locator('.mp-dialog:visible .mp-place').innerText()
  ok(placeText.includes(expectedPlace), `打点面板显示当前葬地原文（${placeText.replace(/\s+/g, ' ').slice(0, 60)}）`)
  const size = await page.locator('.mp-dialog:visible .mp-map').evaluate(el => ({ w: el.clientWidth, h: el.clientHeight }))
  ok(size.w > 300 && size.h > 200, `选点地图容器尺寸正常（${size.w}×${size.h}）`)
  await page.locator('.mp-dialog:visible .mp-manual input').nth(0).fill(String(lng))
  await page.locator('.mp-dialog:visible .mp-manual input').nth(1).fill(String(lat))
  await page.locator('.mp-dialog:visible .mp-manual').getByRole('button', { name: '定位' }).click()
  await sleep(300)
  const picked = await page.locator('.mp-dialog:visible .mp-coord').innerText()
  ok(picked.includes(String(lng)) && picked.includes(String(lat)), `手输经纬度定位成功（${picked.replace(/\s+/g, ' ').trim()}）`)
}
async function confirmMap() {
  await page.locator('.mp-dialog:visible .el-dialog__footer').getByRole('button', { name: '确定' }).click()
  await page.waitForSelector('.mp-dialog:visible', { state: 'hidden', timeout: 10000 })
  await sleep(200)
}

// ===== 1) 成员编辑：空葬地先拦住 → 填葬地 → 打点 → 保存 → 接口/回显 =====
console.log('\n== 1. 成员编辑打点')
await openMemberEdit(IDS.member)
const burialItem = formItem('葬地')
await burialItem.locator('input').first().fill('')
await burialItem.getByRole('button', { name: /地图打点/ }).click()
const warn = await page.locator('.el-message').last().innerText().catch(() => '')
ok(warn.includes('请先填写葬地'), `葬地为空时点打点提示「请先填写葬地」（实际：${warn.trim()}）`)
ok(await page.locator('.mp-dialog:visible').count() === 0, '葬地为空不会打开选点面板，不借用其它记录坐标')
await page.screenshot({ path: `${OUT}/burial-coords-01-empty-place-warning.png` })

await burialItem.locator('input').first().fill('鹤羽岭下首排未山丑向')
await pickOnMap(118.123456, 25.654321, '鹤羽岭下首排未山丑向')
await page.screenshot({ path: `${OUT}/burial-coords-02-member-edit-map.png` })
await confirmMap()
const burialFormText = await formItem('葬地').innerText()
ok(burialFormText.includes('118.123456') && burialFormText.includes('25.654321'), `选点确定后回填表单坐标（${burialFormText.replace(/\s+/g, ' ').slice(0, 80)}）`)
await dialog().getByRole('button', { name: '保存', exact: true }).click()
await page.waitForSelector('.el-dialog:visible', { state: 'hidden', timeout: 15000 })
await page.waitForSelector('.el-message--success', { timeout: 10000 }).catch(() => {})
const mAfter = await waitFor(async () => {
  const d = await apiGet('/members/' + IDS.member + '/detail')
  return (Math.abs(Number(d.burial_lng) - 118.123456) < 1e-6 && Math.abs(Number(d.burial_lat) - 25.654321) < 1e-6) ? d : null
})
ok(!!mAfter, `接口 /members/${IDS.member}/detail 返回 burial_lng=118.123456 / burial_lat=25.654321（实际 ${mAfter ? mAfter.burial_lng + ',' + mAfter.burial_lat : '未写入'}）`)
ok(mAfter && mAfter.burial_place === '鹤羽岭下首排未山丑向', '接口 burial_place 同步保存')
const mDb = await apiGet('/members/' + IDS.member)
ok(Math.abs(Number(mDb.burial_lng) - 118.123456) < 1e-6 && Math.abs(Number(mDb.burial_lat) - 25.654321) < 1e-6, 'GET /members/:id 也返回坐标')

// ===== 2) 重新打开回显 + 地图回显已有位置 =====
console.log('\n== 2. 成员编辑重新打开回显')
await openMemberEdit(IDS.member)
const reopenText = await formItem('葬地').innerText()
ok(reopenText.includes('118.123456') && reopenText.includes('25.654321'), '重新打开编辑弹窗回显坐标')
const reopenPlace = await formItem('葬地').locator('input').first().inputValue()
ok(reopenPlace === '鹤羽岭下首排未山丑向', '重新打开编辑弹窗回显葬地')
await formItem('葬地').getByRole('button', { name: /地图打点/ }).click()
await page.waitForSelector('.mp-dialog:visible .mp-map', { timeout: 15000 })
await sleep(700)
const reopenedCoord = await page.locator('.mp-dialog:visible .mp-coord').innerText()
ok(reopenedCoord.includes('118.123456') && reopenedCoord.includes('25.654321'), `地图面板回显已有点位（${reopenedCoord.replace(/\s+/g, ' ').trim()}）`)
const pinCount = await page.locator('.mp-dialog:visible .mp-pin').count()
ok(pinCount >= 1, `地图上回显点位标记（marker ${pinCount} 个）`)
await page.screenshot({ path: `${OUT}/burial-coords-03-member-map-reopen.png` })
await page.keyboard.press('Escape')
await page.waitForSelector('.mp-dialog:visible', { state: 'hidden', timeout: 10000 })
await dialog().getByRole('button', { name: '取消', exact: true }).click()
await page.waitForSelector('.el-dialog:visible', { state: 'hidden', timeout: 10000 })

// ===== 3) 详情页 📍 链接（坐标 6 位小数） =====
console.log('\n== 3. 成员详情页 📍 导航入口')
await page.goto(`${BASE}/member/${IDS.member}`, { waitUntil: 'networkidle' })
await page.waitForSelector('.member-detail .info-grid', { timeout: 20000 })
const detailBurial = await page.locator('.member-detail .info-grid .info-item').filter({ hasText: '葬地' }).first().innerText()
ok(detailBurial.includes('鹤羽岭下首排未山丑向'), '详情页显示葬地')
ok(!detailBurial.includes('118.123456'), '详情页葬地行不堆坐标文本（简洁）')
const memberLink = page.locator('.member-detail .info-grid a[title="在地图上查看葬地"]')
const memberHref = await memberLink.getAttribute('href')
ok(memberHref && memberHref.includes('position=118.123456,25.654321'), `成员详情 📍 链接经纬度正确（${memberHref}）`)
ok((await memberLink.innerText()).trim() === '📍', '成员详情只显示 📍 图标')
await page.screenshot({ path: `${OUT}/burial-coords-04-member-detail-link.png` })

// ===== 4) CSV 导出含两列 + 导出→导入往返 =====
console.log('\n== 4. CSV 导出/导入往返')
const csvResp = await fetch(BASE + '/api/members/export?format=csv&scope=all', { headers: { Authorization: 'Bearer ' + TOKEN } })
const csvText = await csvResp.text()
const csvLines = csvText.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean)
const header = csvLines[0].split(',')
ok(header[header.length - 1] === '归属', 'CSV 最后一列仍是「归属」')
const iLng = header.indexOf('葬地经度')
const iLat = header.indexOf('葬地纬度')
ok(iLng > 0 && iLat > 0, 'CSV 导出含「葬地经度」「葬地纬度」两列')
const row6 = csvLines.find(l => l.startsWith(IDS.member + ','))
ok(!!row6 && row6.includes('118.123456') && row6.includes('25.654321'), 'CSV 成员行带正确坐标')
// 改坏坐标 → 用导出 CSV 里这一行导入 → 应恢复
{
  const m = await apiGet('/members/' + IDS.member)
  m.burial_lng = 1.5; m.burial_lat = 2.5
  await apiPut('/members/' + IDS.member, m)
  const small = '\uFEFF' + csvLines[0] + '\n' + row6 + '\n'
  const fd = new FormData()
  fd.append('file', new Blob([small], { type: 'text/csv' }), 'roundtrip.csv')
  fd.append('mode', 'abort')
  const impResp = await fetch(BASE + '/api/members/import', {
    method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN }, body: fd
  })
  const imp = await impResp.json()
  ok(imp.ok === true && imp.updated >= 1, `CSV 导入成功并更新该行（ok=${imp.ok}, updated=${imp.updated}）`)
  const back = await apiGet('/members/' + IDS.member)
  ok(Math.abs(Number(back.burial_lng) - 118.123456) < 1e-6 && Math.abs(Number(back.burial_lat) - 25.654321) < 1e-6, `导出→导入往返坐标一致（${back.burial_lng},${back.burial_lat}）`)
}

// ===== 5) 清空葬地/坐标行为 =====
console.log('\n== 5. 清空葬地/坐标行为')
await openMemberEdit(IDS.member)
await formItem('葬地').getByRole('button', { name: '清除坐标' }).click()
await dialog().getByRole('button', { name: '保存', exact: true }).click()
await page.waitForSelector('.el-dialog:visible', { state: 'hidden', timeout: 15000 })
const clearedCoord = await waitFor(async () => {
  const d = await apiGet('/members/' + IDS.member)
  return Number(d.burial_lng) === 0 && Number(d.burial_lat) === 0 ? d : null
})
ok(!!clearedCoord, '「清除坐标」保存后 burial_lng/lat 归零')
ok(clearedCoord && clearedCoord.burial_place === '鹤羽岭下首排未山丑向', '清除坐标保留葬地文本')
await openMemberEdit(IDS.member)
await formItem('葬地').locator('input').first().fill('')
await dialog().getByRole('button', { name: '保存', exact: true }).click()
await page.waitForSelector('.el-dialog:visible', { state: 'hidden', timeout: 15000 })
const clearedPlace = await waitFor(async () => {
  const d = await apiGet('/members/' + IDS.member)
  return String(d.burial_place || '') === '' ? d : null
})
ok(!!clearedPlace && Number(clearedPlace.burial_lng) === 0 && Number(clearedPlace.burial_lat) === 0, '清空葬地保存后葬地与坐标一并清空')

// ===== 6) 无坐标详情提示「尚未打点」 =====
console.log('\n== 6. 有葬地无坐标详情页提示')
await page.goto(`${BASE}/member/${IDS.memberHint}`, { waitUntil: 'networkidle' })
await page.waitForSelector('.member-detail .info-grid', { timeout: 20000 })
const hintItem = await page.locator('.member-detail .info-grid .info-item').filter({ hasText: '葬地' }).first().innerText()
ok(hintItem.includes('成员七的墓址') && hintItem.includes('尚未打点'), `无坐标提示「尚未打点」（${hintItem.replace(/\s+/g, ' ').trim()}）`)
ok(await page.locator('.member-detail .info-grid a[title="在地图上查看葬地"]').count() === 0, '无坐标不显示 📍 链接')
await page.screenshot({ path: `${OUT}/burial-coords-05-no-point-hint.png` })

// ===== 7) 配偶编辑打点（只影响当前配偶，不写成员/不串另一位配偶） =====
console.log('\n== 7. 配偶编辑打点与字段作用域')
await page.goto(`${BASE}/member/${IDS.memberHint}`, { waitUntil: 'networkidle' })
await page.waitForSelector('.spouse-item', { timeout: 20000 })
const spouseItem = page.locator('.spouse-item').filter({ hasText: '周配0007' }).first()
await spouseItem.getByRole('button', { name: '编辑', exact: true }).click()
await page.waitForFunction(() => {
  const ds = Array.from(document.querySelectorAll('.el-dialog'))
  return ds.some(d => d.offsetParent !== null && (d.textContent || '').includes('编辑配偶'))
}, null, { timeout: 10000 })
const spBurialItem = formItem('葬地')
const spInitial = await spBurialItem.locator('input').first().inputValue()
ok(spInitial === '', `配偶弹窗不回显成员的墓址（当前配偶葬地为空，实际「${spInitial}」）`)
await spBurialItem.getByRole('button', { name: /地图打点/ }).click()
const spWarn = await page.locator('.el-message').last().innerText().catch(() => '')
ok(spWarn.includes('请先填写葬地'), `配偶葬地为空点打点也提示「请先填写葬地」（实际：${spWarn.trim()}）`)
await spBurialItem.locator('input').first().fill('配偶周氏墓址乙山')
await pickOnMap(119.111111, 26.222222, '配偶周氏墓址乙山')
await page.screenshot({ path: `${OUT}/burial-coords-06-spouse-edit-map.png` })
await confirmMap()
await dialog().getByRole('button', { name: '保存', exact: true }).click()
await page.waitForFunction(() => !Array.from(document.querySelectorAll('.el-dialog')).some(d => d.offsetParent !== null && (d.textContent || '').includes('编辑配偶')), null, { timeout: 15000 })
const s1 = await waitFor(async () => {
  const d = await apiGet('/spouses/' + IDS.spouseC1)
  return Math.abs(Number(d.burial_lng) - 119.111111) < 1e-6 ? d : null
})
ok(!!s1, `配偶 ${IDS.spouseC1} 坐标已保存（${s1 ? s1.burial_lng + ',' + s1.burial_lat : '未写入'}）`)
const s2 = await apiGet('/spouses/' + IDS.spouseC2)
ok(Number(s2.burial_lng) === 0 && Number(s2.burial_lat) === 0, '另一位配偶坐标未被串写（仍为 0）')
const ownerAfter = await apiGet('/members/' + IDS.memberHint)
ok(Number(ownerAfter.burial_lng) === 0 && Number(ownerAfter.burial_lat) === 0, '所属成员坐标未被配偶保存写入（仍为 0）')

// 第二位配偶：自己的坐标，不覆盖第一位
await page.waitForSelector('.spouse-item', { timeout: 20000 })
const spouseItem2 = page.locator('.spouse-item').filter({ hasText: '吴配0008' }).first()
await spouseItem2.getByRole('button', { name: '编辑', exact: true }).click()
await page.waitForFunction(() => Array.from(document.querySelectorAll('.el-dialog')).some(d => d.offsetParent !== null && (d.textContent || '').includes('编辑配偶')), null, { timeout: 10000 })
await formItem('葬地').locator('input').first().fill('配偶吴氏墓址丙山')
await pickOnMap(120.333333, 27.444444, '配偶吴氏墓址丙山')
await confirmMap()
await dialog().getByRole('button', { name: '保存', exact: true }).click()
await page.waitForFunction(() => !Array.from(document.querySelectorAll('.el-dialog')).some(d => d.offsetParent !== null && (d.textContent || '').includes('编辑配偶')), null, { timeout: 15000 })
const s2b = await waitFor(async () => {
  const d = await apiGet('/spouses/' + IDS.spouseC2)
  return Math.abs(Number(d.burial_lng) - 120.333333) < 1e-6 ? d : null
})
ok(!!s2b, `配偶 ${IDS.spouseC2} 坐标已保存（${s2b ? s2b.burial_lng + ',' + s2b.burial_lat : '未写入'}）`)
const s1b = await apiGet('/spouses/' + IDS.spouseC1)
ok(Math.abs(Number(s1b.burial_lng) - 119.111111) < 1e-6, '第一位配偶坐标未被第二位覆盖')

// ===== 8) 配偶详情页 📍 =====
console.log('\n== 8. 配偶详情页 📍 导航入口')
await page.goto(`${BASE}/spouse/${IDS.spouseC1}`, { waitUntil: 'networkidle' })
await page.waitForSelector('.spouse-detail .info-grid', { timeout: 20000 })
const spDetailItem = await page.locator('.spouse-detail .info-grid .info-item').filter({ hasText: '葬地' }).first().innerText()
ok(spDetailItem.includes('配偶周氏墓址乙山') && !spDetailItem.includes('成员七的墓址'), '配偶详情只显示配偶自己的葬地')
const spLink = page.locator('.spouse-detail .info-grid a[title="在地图上查看葬地"]')
const spHref = await spLink.getAttribute('href')
ok(spHref && spHref.includes('position=119.111111,26.222222'), `配偶详情 📍 链接经纬度正确（${spHref}）`)
ok((await spLink.innerText()).trim() === '📍', '配偶详情只显示 📍 图标')
await page.screenshot({ path: `${OUT}/burial-coords-07-spouse-detail-link.png` })

// 配偶详情：无坐标提示
await page.goto(`${BASE}/spouse/${IDS.spouse}`, { waitUntil: 'networkidle' })
await page.waitForSelector('.spouse-detail .info-grid', { timeout: 20000 })
const spEmptyItem = await page.locator('.spouse-detail .info-grid .info-item').filter({ hasText: '葬地' }).first().innerText()
ok(spEmptyItem.includes('—') && !spEmptyItem.includes('尚未打点'), '配偶葬地为空显示 —（不误报未打点）')

// ===== 9) 页面无 JS 错误 =====
console.log('\n== 9. 控制台')
ok(pageErrors.length === 0, `页面无 JS 错误${pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''}`)

await b.close()
console.log(fail.length ? `\n❌ ${fail.length} 项失败` : '\n✅ 全部通过')
process.exit(fail.length ? 1 : 0)
