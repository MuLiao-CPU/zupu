#!/usr/bin/env node
// 「一份 CSV 一次导入」真浏览器回归：
//   生母写生父的配偶姓名（同批解析）、字辈派语列、归属房按名字，三者随同一份成员 CSV 导入。
// 用法：BASE=http://127.0.0.1:19612 USER_NAME=admin PASS=xxxx CSV=/path/to/一次导入.csv node tools/e2e-onepass-import.mjs
// 说明：默认针对 2380 人测试数据，只在测试/沙箱库上跑（会新增 2380 名成员）。
import { chromium } from '/vol1/@appshare/dsh/tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CHROME = process.env.CHROME || '/vol1/@appshare/dsh/dsh_home/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
const BASE = process.env.BASE || 'http://127.0.0.1:19612'
const USER = process.env.USER_NAME || 'admin'
const PASS = process.env.PASS || ''
const CSV = process.env.CSV || '/vol1/1000/pc/族谱测试数据-2380人-33世-一次导入.csv'
const SHOTS = process.env.SHOT_DIR || '/vol1/1000/开发/zupu/docs/screenshots'
fs.mkdirSync(SHOTS, { recursive: true })
if (!PASS) { console.error('缺少 PASS'); process.exit(1) }
if (!fs.existsSync(CSV)) { console.error('找不到 CSV：' + CSV); process.exit(1) }

const fail = []
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail.push(msg) }

const login = await (await fetch(BASE + '/api/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: USER, password: PASS })
})).json()
if (!login.token) { console.error('登录失败', JSON.stringify(login).slice(0, 300)); process.exit(1) }
const H = { Authorization: 'Bearer ' + login.token, 'Content-Type': 'application/json' }
async function api(method, p, body) {
  const r = await fetch(BASE + '/api' + p, { method, headers: H, body: body !== undefined ? JSON.stringify(body) : undefined })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${JSON.stringify(d).slice(0, 200)}`)
  return d
}
const before = (await api('GET', '/members/with-spouses')) || []

const b = await chromium.launch({ executablePath: CHROME })
const ctx = await b.newContext({ viewport: { width: 1600, height: 1100 } })
await ctx.addInitScript(([t, u]) => {
  localStorage.setItem('token', t)
  localStorage.setItem('user', JSON.stringify(u))
  if (u && u.id) localStorage.setItem('zupu_sponsor_shown:u' + u.id, '1')
}, [login.token, login.user])
const page = await ctx.newPage()
const pageErrors = []
page.on('pageerror', e => pageErrors.push(String(e).slice(0, 300)))

try {
  await page.goto(BASE + '/members', { waitUntil: 'networkidle' })
  await page.waitForTimeout(600)
  const overlay = page.locator('.el-dialog:visible')
  if (await overlay.count()) {
    const txt = await overlay.first().innerText().catch(() => '')
    if (txt.includes('赞助作者')) {
      await page.keyboard.press('Escape').catch(() => {})
      await page.waitForTimeout(200)
    }
  }
  await page.locator('button').filter({ hasText: '导入' }).first().click()
  await page.waitForSelector('.el-dialog:visible input[type=file]', { state: 'attached', timeout: 10000 })

  const step0 = await page.locator('.el-dialog:visible').innerText()
  ok(step0.includes('生父的配偶姓名'), '导入规则写明生母可填生父配偶姓名（同批解析）')
  ok(step0.includes('字辈派语'), '导入规则写明字辈派语列')
  ok(step0.includes('归属房'), '导入规则写明归属房（按名字，兼容数字 ID）')

  // 文件名含中文/空格时 setInputFiles 偶发不触发 change → 先复制一份 ASCII 文件名
  const upload = path.join(os.tmpdir(), 'onepass-import-e2e.csv')
  fs.copyFileSync(CSV, upload)
  await page.locator('.el-dialog:visible input[type=file]').setInputFiles(upload)
  await page.waitForTimeout(300)
  await page.getByRole('button', { name: /下一步：预览校验/ }).click()
  await page.waitForSelector('.el-dialog:visible .generation-poem-summary-alert', { timeout: 60000 })
  await page.waitForTimeout(400)

  const alerts = await page.locator('.el-dialog:visible .el-alert').allInnerTexts()
  const text = await page.locator('.el-dialog:visible').innerText()
  const stats = await page.locator('.el-dialog:visible .stat-card').allInnerTexts()
  console.log('预览统计：', stats.map(s => s.replace(/\s+/g, ' ').trim()).join(' | '))
  console.log('预览提示：', alerts.filter(a => !a.includes('导入规则')).map(a => a.replace(/\s+/g, ' ').trim()).slice(0, 6).join(' | '))
  ok(text.includes('2380'), '预览统计含 2380 行')
  ok(!/失败\s*[1-9]/.test(stats.map(s => s.replace(/\s+/g, ' ').trim()).join('|')), '预览 0 校验失败')
  ok(alerts.some(a => a.includes('字辈派语') && a.includes('16 字')), '预览显示字辈派语（16 字，将新增）')
  ok(alerts.some(a => a.includes('生母指向生父配偶')), '预览显示同批生母关联摘要')
  ok(alerts.some(a => a.includes('归属房按名字')), '预览显示归属房按名字解析摘要')
  await page.screenshot({ path: path.join(SHOTS, 'onepass-import-preview.png'), fullPage: false })

  await page.getByRole('button', { name: /开始导入/ }).click()
  await page.waitForSelector('.el-dialog:visible .result-summary-alert, .el-dialog:visible .result-fail', { timeout: 180000 })
  await page.waitForTimeout(500)
  const resultText = await page.locator('.el-dialog:visible').innerText()
  const resultAlerts = await page.locator('.el-dialog:visible .el-alert').allInnerTexts()
  console.log('结果提示：', resultAlerts.map(a => a.replace(/\s+/g, ' ').trim()).slice(0, 8).join(' | '))
  ok(resultText.includes('导入完成：新增 2380 人'), '导入完成：新增 2380 人')
  ok(resultAlerts.some(a => a.includes('字辈派语：新增 1 组')), '结果写明字辈派语新增 1 组')
  ok(resultAlerts.some(a => a.includes('生母→生父配偶关联 2352 行')), '结果写生母关联 2352 行')
  ok(resultAlerts.some(a => a.includes('归属房按名字解析 27 行')), '结果写归属房解析 27 行')
  ok((await page.locator('.el-dialog:visible .result-fail').count()) === 0, '结果页没有失败行')
  await page.screenshot({ path: path.join(SHOTS, 'onepass-import-result.png'), fullPage: false })
  await page.getByRole('button', { name: '完成' }).click()
  await page.waitForTimeout(600)

  // 接口核对落库
  const after = (await api('GET', '/members/with-spouses')) || []
  ok(after.length === before.length + 2380, `成员数 +2380（${before.length} → ${after.length}）`)
  const spouses = after.reduce((n, m) => n + ((m.spouses && m.spouses.length) || 0), 0)
  console.log('落库配偶总数：', spouses)
  ok(spouses === 2733, '配偶 2733 条')
  ok(after.filter(m => (m.lineage_adoption_id || 0) > 0).length === 27, 'lineage_adoption_id 27 人')
  ok(after.filter(m => (m.mother_spouse_id || 0) > 0).length === 2352, 'mother_spouse_id 2352 人')
  ok(after.filter(m => (m.mother_id || 0) > 0).length === 16, 'mother_id（本谱女性）16 人')
  const gw = await api('GET', '/generation-words')
  console.log('字辈派语：', JSON.stringify(gw))
  ok(gw.length === 1 && gw[0].start_generation === 1, 'generation_words 1 条、起始第 1 世')
  let chars = []
  try { chars = JSON.parse(gw[0].words_array || '[]') } catch (e) {}
  ok(chars.length === 16 && chars.join('') === '德泽绵长光耀宗邦诗书继世忠孝传家', '字辈派语 16 字正确')
  ok(after.filter(m => m.generation_word).length === 2376, '成员 generation_word 2376 人（4 位外纪为空）')
  ok(pageErrors.length === 0, '无 JS 页面错误' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''))
} finally {
  await b.close().catch(() => {})
}

if (fail.length) { console.error(`\n❌ ${fail.length} 项失败：\n - ` + fail.join('\n - ')); process.exit(1) }
console.log('\n=== 全部通过 ===')
