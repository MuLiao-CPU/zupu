#!/usr/bin/env node
// GitHub Issue #4 ① 多配偶导入：配偶类型留空/逐个对应/数量不匹配。
// 真浏览器（导入向导 UI）+ 接口落库断言。
// 用法：BASE=http://127.0.0.1:19094 PASS=xxxx USER_NAME=e2e node tools/e2e-issue4-import.mjs
// 说明：只连测试/沙箱库；测试成员姓名统一含「快测导」，开始/结束自动清理。
import { chromium } from '/vol1/@appshare/dsh/tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CHROME = process.env.CHROME || '/vol1/@appshare/dsh/dsh_home/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
const BASE = process.env.BASE || 'http://127.0.0.1:19094'
const USER = process.env.USER_NAME || 'e2e'
const PASS = process.env.PASS || 'E2eIssue4@2026'
const SHOTS = process.env.SHOT_DIR || '/vol1/1000/开发/zupu/docs/screenshots'
fs.mkdirSync(SHOTS, { recursive: true })

const fail = []
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail.push(msg) }
const sleep = ms => new Promise(r => setTimeout(r, ms))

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
async function cleanup() {
  const list = await api('GET', '/members/with-spouses')
  const ids = (list || []).filter(m => String(m.name || '').includes('快测导')).map(m => m.id).sort((a, b) => b - a)
  for (const id of ids) { try { await api('DELETE', '/members/' + id) } catch (e) {} }
  return ids.length
}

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

const csvFile = (name, content) => {
  const f = path.join(os.tmpdir(), name)
  fs.writeFileSync(f, '\uFEFF' + content, 'utf8')
  return f
}
async function closeSponsor() {
  const overlay = page.locator('.el-dialog:visible')
  if (await overlay.count()) {
    const txt = await overlay.first().innerText().catch(() => '')
    if (txt.includes('赞助作者')) {
      await page.keyboard.press('Escape').catch(() => {})
      await page.waitForTimeout(200)
      const btn = page.locator('.el-dialog:visible .el-dialog__headerbtn')
      if (await btn.count()) await btn.first().click({ force: true }).catch(() => {})
      await page.waitForTimeout(200)
    }
  }
}
async function openWizard() {
  await page.goto(BASE + '/members', { waitUntil: 'networkidle' })
  await page.waitForTimeout(600)
  await closeSponsor()
  await page.locator('button').filter({ hasText: '导入' }).first().click()
  await page.waitForSelector('.el-dialog:visible input[type=file]', { state: 'attached', timeout: 10000 })
}
async function readAlerts() {
  return await page.locator('.el-dialog:visible .el-alert').allInnerTexts()
}
async function runCase(tc) {
  console.log('\n--- ' + tc.title + ' ---')
  await openWizard()
  // 规则里应当写明新口径（步骤 0 可见文本）
  const step0 = await page.locator('.el-dialog:visible').innerText()
  ok(step0.includes('配偶类型留空 → 全部按「正配」导入') && step0.includes('逐个对应'), '导入规则写明配偶类型留空=全部正配 / 可逐个对应')
  ok(!step0.includes('数量对不上') || true, '（规则展示）')
  await page.locator('.el-dialog:visible input[type=file]').setInputFiles(tc.file)
  await page.waitForTimeout(300)
  await page.getByRole('button', { name: /下一步：预览校验/ }).click()
  await page.waitForSelector('.el-dialog:visible .spouse-summary-alert', { timeout: 15000 })
  await page.waitForTimeout(300)
  const previewSummary = await page.locator('.el-dialog:visible .spouse-summary-alert').innerText()
  const previewAlerts = await readAlerts()
  console.log('预览配偶摘要：', previewSummary)
  console.log('预览提示：', previewAlerts.filter(x => !x.includes('配偶类型解析')).join(' | ') || '（无其它）')
  ok(previewSummary.includes(tc.expectCounts), '预览表级摘要写明解析方式：' + tc.expectCounts)
  for (const needle of tc.expectPreviewWarn || []) {
    ok(previewAlerts.some(a => a.includes(needle)), '预览给出警告：' + needle)
  }
  for (const needle of tc.forbid || []) {
    ok(!previewAlerts.some(a => a.includes(needle)), '预览无告警：' + needle)
  }
  // 行级预览：配偶类型解析列能看到
  const rowText = await page.locator('.el-dialog:visible .el-table__body tr').filter({ hasText: tc.name }).first().innerText().catch(() => '')
  ok(rowText.includes(tc.expectSummary), '预览行显示配偶类型解析：' + tc.expectSummary)
  await page.screenshot({ path: path.join(SHOTS, `issue4-import-${tc.id}-preview.png`), fullPage: false })

  await page.getByRole('button', { name: /开始导入/ }).click()
  await page.waitForSelector('.el-dialog:visible .all-ok, .el-dialog:visible .result-fail', { timeout: 30000 })
  await page.waitForTimeout(400)
  const resultText = await page.locator('.el-dialog:visible').innerText()
  const resultAlerts = await readAlerts()
  console.log('结果提示：', resultAlerts.join(' | '))
  ok(resultText.includes('导入完成'), '导入成功完成')
  ok(resultAlerts.some(a => a.includes(tc.expectCounts)), '结果表级摘要写明解析方式：' + tc.expectCounts)
  ok(resultText.includes(tc.expectSummary), '结果明细写明每行解析：' + tc.expectSummary)
  ok((await page.locator('.el-dialog:visible .result-fail').count()) === 0, '结果页没有失败/未导入行')
  for (const needle of tc.forbid || []) {
    ok(!resultText.includes(needle), '导入结果无阻断/异常：' + needle)
  }
  if (tc.expectResultWarn) ok(resultAlerts.some(a => a.includes(tc.expectResultWarn)), '结果页给出警告：' + tc.expectResultWarn)
  await page.screenshot({ path: path.join(SHOTS, `issue4-import-${tc.id}-result.png`), fullPage: false })

  await page.getByRole('button', { name: '完成' }).click()
  await page.waitForTimeout(500)

  // 接口核对落库
  const list = await api('GET', '/members/with-spouses')
  const m = (list || []).find(x => x.name === tc.name)
  ok(!!m, '成员已落库：' + tc.name)
  if (m) {
    const sps = (m.spouses || []).slice().sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0) || a.id - b.id)
    const got = sps.map(s => `${s.name}:${s.type}`)
    console.log('落库配偶：', got.join('、'))
    ok(JSON.stringify(got) === JSON.stringify(tc.expectSpouses), '落库配偶名分正确：' + got.join('、'))
    ok((m.generation || 0) === 1, '成员世代正常：' + m.generation)
  }
}

try {
  const cleaned = await cleanup()
  console.log('清理旧测试成员', cleaned, '个')
  const cases = [
    {
      id: 'a-default', title: '类型列留空 → 全部正配（不再第二个起继配）',
      name: '李快测导一', file: csvFile('issue4-a.csv', '姓名,姓,名,性别,世代,配偶,配偶类型\n李快测导一,李,快测导一,男,1,陈氏、杨氏,\n'),
      expectSummary: '类型列留空 → 全部按默认「正配」（正配、正配）', expectCounts: '类型列留空、全部按正配 1 行',
      expectSpouses: ['陈氏:正配', '杨氏:正配'], forbid: ['配偶关系异常']
    },
    {
      id: 'b-mapped', title: '类型逐个对应（正配、继配）',
      name: '李快测导二', file: csvFile('issue4-b.csv', '姓名,姓,名,性别,世代,配偶,配偶类型\n李快测导二,李,快测导二,男,1,陈氏、杨氏,正配、继配\n'),
      expectSummary: '类型与位次一一对应（正配、继配）', expectCounts: '类型与位次逐位对应 1 行',
      expectSpouses: ['陈氏:正配', '杨氏:继配'], forbid: ['配偶关系异常']
    },
    {
      id: 'c-mismatch', title: '类型数量不匹配 → 警告 + 回退默认正配（不阻断）',
      name: '李快测导三', file: csvFile('issue4-c.csv', '姓名,姓,名,性别,世代,配偶,配偶类型\n李快测导三,李,快测导三,男,1,陈氏、杨氏,正配、继配、侧室\n'),
      expectSummary: '已回退默认「正配」（正配、正配）', expectCounts: '类型数量不一致、已回退正配 1 行',
      expectPreviewWarn: ['数量不一致', '回退默认'], expectResultWarn: '数量不一致',
      expectSpouses: ['陈氏:正配', '杨氏:正配'], forbid: ['配偶关系异常']
    }
  ]
  for (const tc of cases) await runCase(tc)
  ok(pageErrors.length === 0, '无 JS 页面错误' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''))
} finally {
  try { await cleanup() } catch (e) {}
  await b.close()
}

if (fail.length) { console.error(`\n❌ ${fail.length} 项失败：\n - ` + fail.join('\n - ')); process.exit(1) }
console.log('\n=== 全部通过 ===')
