#!/usr/bin/env node
// 墓地地图 / 热力图修复验收（真浏览器 e2e）
// 用法：BASE=http://127.0.0.1:19801 USER_NAME=admin PASS=admin123 TEST_IDS=/path/testids.json node tools/e2e-burial-map.mjs
import { chromium } from '/vol1/@appshare/dsh/tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'

const CHROME = process.env.CHROME || '/vol1/@appshare/dsh/dsh_home/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
const BASE = process.env.BASE || 'http://127.0.0.1:19801'
const USER = process.env.USER_NAME || 'admin'
const PASS = process.env.PASS || 'admin123'
const IDS = JSON.parse(fs.readFileSync(process.env.TEST_IDS || '/vol1/@appshare/dsh/buildtmp/zupu-burial/testids.json', 'utf8'))
const OUT = process.env.SHOT_DIR || '/vol1/@appshare/dsh/buildtmp/zupu-burial/shots'
fs.mkdirSync(OUT, { recursive: true })

const fail = []
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail.push(msg) }
const sleep = ms => new Promise(r => setTimeout(r, ms))

const login = await (await fetch(BASE + '/api/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: USER, password: PASS })
})).json()
if (!login.token) { console.error('登录失败', JSON.stringify(login).slice(0, 300)); process.exit(1) }

const b = await chromium.launch({ executablePath: CHROME })
const ctx = await b.newContext({ viewport: { width: 1500, height: 1050 } })
await ctx.addInitScript(([t, u]) => {
  localStorage.setItem('token', t)
  localStorage.setItem('user', JSON.stringify(u))
  localStorage.setItem('hm_basemap', 'online')
  if (u && u.id) localStorage.setItem('zupu_sponsor_shown:u' + u.id, '1')
}, [login.token, login.user])
const page = await ctx.newPage()
const pageErrors = []
const reqs = []
page.on('pageerror', e => pageErrors.push(String(e).slice(0, 300)))
page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) pageErrors.push('[console] ' + m.text().slice(0, 200)) })
page.on('request', r => { try { reqs.push(new URL(r.url()).pathname) } catch (e) { /* ignore */ } })

async function waitDrawerRows(n) {
  await page.waitForSelector('.el-drawer:visible .el-table__row', { timeout: 20000 })
  await page.waitForFunction(cnt => document.querySelectorAll('.el-drawer .el-table__row').length === cnt, n, { timeout: 20000 })
}
async function rowTexts() {
  return page.locator('.el-drawer:visible .el-table__row').allInnerTexts()
}

// ===== 1) 3 人同市 → 明细 3 人；重名两人各自点开跳对的人 =====
console.log('\n== 1. 热力图籍贯明细（湖南省邵阳市 3 人 / 重名 2 人）')
await page.goto(BASE + '/heatmap?field=native&province=' + encodeURIComponent('湖南省') + '&city=' + encodeURIComponent('邵阳市'), { waitUntil: 'networkidle' })
await waitDrawerRows(3)
let rows = await rowTexts()
ok(rows.length === 3, `邵阳市籍贯明细 3 行（实际 ${rows.length} 行）`)
ok(rows.filter(t => t.includes('李重名')).length === 2, '同名「李重名」两条都列出（未按姓名去重/合并）')
ok(rows.some(t => t.includes('李邵阳甲')), '李邵阳甲 也在明细中')
await page.screenshot({ path: `${OUT}/01-native-shaoyang-3rows.png` })
// 点第 2 行（李重名 id=2382）→ 跳对应 member id
await page.locator('.el-drawer:visible .el-table__row').nth(1).click()
await page.waitForURL(new RegExp('/member/' + IDS.B + '$'), { timeout: 15000 })
ok(page.url().endsWith('/member/' + IDS.B), `第 1 个李重名 → /member/${IDS.B}（跳对 id）`)
await page.goBack({ waitUntil: 'networkidle' })
await waitDrawerRows(3)
await page.locator('.el-drawer:visible .el-table__row').nth(2).click()
await page.waitForURL(new RegExp('/member/' + IDS.C + '$'), { timeout: 15000 })
ok(page.url().endsWith('/member/' + IDS.C), `第 2 个李重名 → /member/${IDS.C}（两个重名各自跳对的人）`)

// ===== 2) 葬地维度明细（含「合葬于」前缀的 2 人同市）=====
console.log('\n== 2. 热力图葬地明细（福建省泉州市 2 人）')
await page.goto(BASE + '/heatmap?field=burial&province=' + encodeURIComponent('福建省') + '&city=' + encodeURIComponent('泉州市'), { waitUntil: 'networkidle' })
await waitDrawerRows(2)
rows = await rowTexts()
ok(rows.length === 2, `泉州市葬地明细 2 行（实际 ${rows.length} 行）`)
ok(rows.some(t => t.includes('李邵阳甲')) && rows.some(t => t.includes('李重名')), '合葬于前缀成员与另一成员都列出')

// ===== 3) 葬地本地聚合：不调后端地理编码，已知坐标出点 + 悬停名单 =====
console.log('\n== 3. 葬地本地聚合（不依赖后端地理编码）')
reqs.length = 0
await page.goto(BASE + '/heatmap?field=burial&precise=1', { waitUntil: 'networkidle' })
await page.waitForFunction(() => {
  const els = Array.from(document.querySelectorAll('.hm-leaf-name'))
  return els.some(e => (e.textContent || '').includes('福建省泉州市安溪县凤山'))
}, null, { timeout: 25000 })
const tips = await page.locator('.hm-leaf-name').allInnerTexts()
ok(tips.some(t => t.includes('福建省泉州市安溪县凤山')), '本地聚合落点出现：福建省泉州市安溪县凤山（geocode 缓存）')
ok(tips.some(t => t.includes('湖南省邵阳市')), '本地聚合落点出现：湖南省邵阳市（按成员 id 匹配茔墓坐标）')
ok(!reqs.some(p => p === '/api/heatmap/points'), '葬地维度未调用 /api/heatmap/points（不触发后端地理编码）')
ok(reqs.includes('/api/heatmap/members/all'), '使用完整成员数据接口 /api/heatmap/members/all')
// 悬停到红色葬地落点，检查 tooltip 文本（地名 / 人数 / 前 10 成员）
const dots = page.locator('path.leaflet-interactive[fill="#8e2b20"]')
let tipText = ''
const nDots = await dots.count()
for (let i = 0; i < nDots && !tipText.includes('福建省泉州市安溪县凤山'); i++) {
  try {
    await dots.nth(i).hover({ force: true, timeout: 2000 })
    await sleep(150)
    const all = await page.locator('.leaflet-tooltip').allInnerTexts()
    tipText = all.join('\n')
  } catch (e) { /* ignore */ }
}
ok(tipText.includes('福建省泉州市安溪县凤山') && tipText.includes('葬地：2 人'), `悬停落点提示含地名与人数（${tipText.replace(/\s+/g, ' ').slice(0, 90)}）`)
ok(tipText.includes('李邵阳甲') && tipText.includes('李重名'), '悬停落点提示含前 10 位成员姓名')
await page.screenshot({ path: `${OUT}/02-burial-local-points.png` })

// ===== 4) 配偶页只显示配偶自身墓址，不回落成员 =====
console.log('\n== 4. 配偶页墓址字段作用域')
await page.goto(BASE + '/spouse/' + IDS.F, { waitUntil: 'networkidle' })
await page.waitForSelector('.spouse-detail .info-grid', { timeout: 15000 })
const spouseText = await page.locator('.spouse-detail .info-grid').innerText()
ok(spouseText.includes('湖南省邵阳市乙山'), '配偶页显示配偶自己的葬地（湖南省邵阳市乙山）')
ok(!spouseText.includes('甲山'), '配偶页不显示所属成员的墓址（无 甲山）')
await page.getByRole('button', { name: '编辑' }).first().click()
await page.waitForSelector('.el-dialog:visible', { timeout: 10000 })
const editValues = await page.locator('.el-dialog:visible input').evaluateAll(els => els.map(e => e.value))
ok(editValues.includes('湖南省邵阳市乙山'), '配偶编辑弹窗的葬地也是当前配偶自己的字段')
await page.keyboard.press('Escape')

// ===== 5) MapPicker：容器尺寸 & 手输经纬度保险 =====
console.log('\n== 5. 打点地图容器尺寸 + 手输经纬度')
await page.goto(BASE + '/graves', { waitUntil: 'networkidle' })
await page.getByRole('button', { name: /新增茔墓/ }).click()
await page.waitForSelector('.el-drawer:visible .edit-form', { timeout: 15000 })
await page.getByRole('button', { name: /地图选点/ }).click()
await page.waitForSelector('.el-dialog:visible .mp-map', { timeout: 15000 })
await sleep(600)
const mapSize = await page.locator('.mp-map').evaluate(el => ({ w: el.clientWidth, h: el.clientHeight }))
ok(mapSize.w > 300 && mapSize.h > 200, `选点地图容器尺寸正常（${mapSize.w}×${mapSize.h}）`)
await page.locator('.mp-manual input').nth(0).fill('118.123456')
await page.locator('.mp-manual input').nth(1).fill('25.654321')
await page.locator('.mp-manual').getByRole('button', { name: '定位' }).click()
await sleep(300)
const pickedTxt = await page.locator('.mp-coord').innerText()
ok(pickedTxt.includes('118.123456') && pickedTxt.includes('25.654321'), `手输经纬度定位成功（${pickedTxt.replace(/\s+/g, ' ').trim()}）`)
await page.locator('.el-dialog:visible .el-dialog__footer').getByRole('button', { name: '确定' }).click()
await sleep(400)
const formVals = await page.locator('.edit-form .coord-in input').evaluateAll(els => els.map(e => e.value))
ok(formVals.includes('118.123456') && formVals.includes('25.654321'), '确定后经纬度回填到表单（手输保险丝生效）')
await page.screenshot({ path: `${OUT}/03-map-picker-manual.png` })

// ===== 6) 墓地地图关联成员：重名两人都在候选里（按 id 存）=====
console.log('\n== 6. 茔墓志关联成员搜索（重名不合并）')
await page.keyboard.press('Escape')
await sleep(300)
await page.goto(BASE + '/graves', { waitUntil: 'networkidle' })
await page.getByRole('button', { name: /新增茔墓/ }).click()
await page.waitForSelector('.el-drawer:visible .edit-form', { timeout: 15000 })
const memberItem = page.locator('.el-drawer:visible .el-form-item').filter({ hasText: '关联墓主' })
await memberItem.locator('.el-select').click()
await memberItem.locator('input').fill('李重名')
await page.waitForFunction(() => {
  const items = Array.from(document.querySelectorAll('.el-select-dropdown__item'))
  return items.filter(e => (e.textContent || '').includes('李重名')).length >= 2
}, null, { timeout: 15000 })
const opts = await page.locator('.el-select-dropdown__item').allInnerTexts()
ok(opts.filter(t => t.includes('李重名')).length === 2, `关联墓主候选列出两个李重名（实际 ${opts.filter(t => t.includes('李重名')).length} 个）`)
await page.screenshot({ path: `${OUT}/04-grave-member-duplicates.png` })

// ===== 7) 控制台错误 =====
ok(pageErrors.length === 0, `页面无 JS 错误${pageErrors.length ? '：' + pageErrors.join(' | ') : ''}`)

await b.close()
console.log(fail.length ? `\n❌ ${fail.length} 项失败` : '\n✅ 全部通过')
process.exit(fail.length ? 1 : 0)
