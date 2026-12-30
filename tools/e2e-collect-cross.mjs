#!/usr/bin/env node
// 微信采集「亲属自述 + 交叉比对」验收（真浏览器 + 接口）
// 用法：BASE=http://127.0.0.1:19821 USER_NAME=admin PASS=admin123 node tools/e2e-collect-cross.mjs
// 依赖隔离测试库（脚本自己建 token、提交采集、运行比对、确认/驳回）；截图写到 docs/screenshots/
import { chromium } from '/vol1/@appshare/dsh/tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'
import path from 'node:path'

const CHROME = process.env.CHROME || '/vol1/@appshare/dsh/dsh_home/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
const BASE = process.env.BASE || 'http://127.0.0.1:19821'
const USER = process.env.USER_NAME || 'admin'
const PASS = process.env.PASS || 'admin123'
const OUT = process.env.SHOT_DIR || path.resolve('docs/screenshots')
fs.mkdirSync(OUT, { recursive: true })

const fail = []
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail.push(msg) }
const sleep = ms => new Promise(r => setTimeout(r, ms))

const loginResp = await (await fetch(BASE + '/api/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: USER, password: PASS })
})).json()
if (!loginResp.token) { console.error('登录失败', JSON.stringify(loginResp).slice(0, 300)); process.exit(1) }
const TOKEN = loginResp.token
const AUTH = { Authorization: 'Bearer ' + TOKEN }

async function api(method, p, body, extraHeaders = {}) {
  const r = await fetch(BASE + '/api' + p, {
    method,
    headers: { ...AUTH, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...extraHeaders },
    body: body !== undefined ? JSON.stringify(body) : undefined
  })
  const text = await r.text()
  let data
  try { data = JSON.parse(text) } catch (e) { data = text }
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status}: ${text.slice(0, 300)}`)
  return data
}

// 建采集链接
const tok = await api('POST', '/collect-tokens', { note: '交叉比对 e2e', expires_days: 30, allow_append: true })
ok(!!tok.token, '生成采集链接成功')
let ipSeq = 10
async function submitCollect(body) {
  ipSeq++
  const r = await fetch(`${BASE}/api/collect/${tok.token}/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `203.0.113.${ipSeq}` },
    body: JSON.stringify(body)
  })
  const text = await r.text()
  if (!r.ok) throw new Error(`提交采集失败 ${r.status}: ${text.slice(0, 300)}`)
  return JSON.parse(text)
}

// ===== 浏览器 =====
const b = await chromium.launch({ executablePath: CHROME })
const adminCtx = await b.newContext({ viewport: { width: 1500, height: 1100 } })
await adminCtx.addInitScript(([t, u]) => {
  localStorage.setItem('token', t)
  localStorage.setItem('user', JSON.stringify({ ...u, need_change_pw: false }))
  if (u && u.id) localStorage.setItem('zupu_sponsor_shown:u' + u.id, '1')
}, [TOKEN, loginResp.user])
const adminPage = await adminCtx.newPage()
const adminErrors = []
adminPage.on('pageerror', e => adminErrors.push(String(e).slice(0, 300)))
adminPage.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) adminErrors.push('[console] ' + m.text().slice(0, 200)) })

const collectCtx = await b.newContext({ viewport: { width: 430, height: 900 } })
const cpage = await collectCtx.newPage()
const collectErrors = []
cpage.on('pageerror', e => collectErrors.push(String(e).slice(0, 300)))
cpage.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) collectErrors.push('[console] ' + m.text().slice(0, 200)) })

const collectForm = cpage.locator('.collect-form')
const itemByLabel = (label) => collectForm.locator('.el-form-item').filter({
  has: cpage.locator('.el-form-item__label', { hasText: new RegExp('^' + label + '$') })
})
async function fillCollectForm({ surname, given, generation, father, relationGroup, relation, relativeName }) {
  await itemByLabel('姓').locator('input').fill(surname)
  await itemByLabel('名').locator('input').fill(given)
  await itemByLabel('世代').locator('input').fill(String(generation))
  if (father) await itemByLabel('生父姓名（可选）').locator('input').fill(father)
  const group = collectForm.locator('.rel-group').filter({ hasText: relationGroup })
  await group.getByRole('button', { name: '+ 添加' }).click()
  const row = group.locator('.sub-row').last()
  if (relation) {
    await row.locator('.el-select').click()
    await cpage.locator('.el-select-dropdown__item:visible').filter({ hasText: new RegExp('^' + relation + '$') }).click()
  }
  await row.locator('input[placeholder="对方姓名"]').fill(relativeName)
}
async function submitCollectForm() {
  await cpage.getByRole('button', { name: '提交审核' }).click()
  await cpage.waitForSelector('.submitted-box', { timeout: 15000 })
}

// ===== 1) 真浏览器填采集：甲填伯父=张大山，乙填叔父=张大山 =====
await cpage.goto(`${BASE}/collect/${tok.token}`, { waitUntil: 'networkidle' })
await cpage.waitForSelector('.collect-form', { timeout: 15000 })
const bodyText = await cpage.locator('body').innerText()
ok(bodyText.includes('亲属自述') && bodyText.includes('祖父姓名') && bodyText.includes('伯父 / 叔父 / 姑母') && bodyText.includes('兄弟姐妹'), '采集页显示「亲属自述」及祖父母/伯叔姑/兄弟姐妹分区')
const overflow = await cpage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
ok(overflow <= 1, `采集页手机视口无横向溢出（${overflow}px）`)
await fillCollectForm({ surname: '张', given: '甲', generation: 21, father: '张二', relationGroup: '伯父 / 叔父 / 姑母', relation: '伯父', relativeName: '张大山' })
await cpage.screenshot({ path: path.join(OUT, 'collect-cross-01-form.png'), fullPage: true })
await submitCollectForm()
ok((await cpage.locator('.submitted-box').innerText()).includes('已提交'), '甲（伯父=张大山）提交成功')
await cpage.getByRole('button', { name: '再填一位' }).click()
await cpage.waitForSelector('.collect-form', { timeout: 10000 })
await fillCollectForm({ surname: '张', given: '乙', generation: 21, father: '张三', relationGroup: '伯父 / 叔父 / 姑母', relation: '叔父', relativeName: '张大山' })
await submitCollectForm()
ok((await cpage.locator('.submitted-box').innerText()).includes('已提交'), '乙（叔父=张大山）提交成功')

// ===== 2) 两人填同一祖父张老根 + 3) 兄弟自述对不上 + 三祖父冲突（接口提交） =====
await submitCollect({ surname: '张', given_name: '丙', gender: 1, generation: 21, relatives: [{ relation: '祖父', name: '张老根' }] })
await submitCollect({ surname: '张', given_name: '丁', gender: 2, generation: 21, relatives: [{ relation: '祖父', name: '张老根' }] })
await submitCollect({ surname: '王', given_name: '甲', gender: 1, generation: 22, relatives: [{ relation: '兄弟', name: '张三' }] })
await submitCollect({ surname: '张', given_name: '三', gender: 1, generation: 22, relatives: [{ relation: '兄弟', name: '李四' }] })
await submitCollect({ surname: '赵', given_name: '戊', gender: 1, generation: 21, relatives: [{ relation: '祖父', name: '赵一' }, { relation: '祖父', name: '赵二' }, { relation: '祖父', name: '赵三' }] })
ok(true, '接口提交：丙/丁（同祖父）、王甲/张三（兄弟对不上）、赵戊（三个祖父）')

// 运行交叉比对（待确认）
const run1 = await api('POST', '/collect-cross/run', {})
ok(run1.summary.suggestions >= 2, `首次交叉比对产出关系建议 ${run1.summary.suggestions} 条`)
ok(run1.summary.conflicts >= 2, `首次交叉比对产出冲突 ${run1.summary.conflicts} 条`)

const listPending = async () => (await api('GET', '/collect-cross/suggestions?status=pending')).items
const listDone = async () => (await api('GET', '/collect-cross/suggestions?status=done')).items
let pending = await listPending()
const cousin = pending.find(s => s.kind === 'relation' && s.title.includes('张甲、张乙为堂兄弟（同祖）'))
const grand = pending.find(s => s.kind === 'relation' && s.relation === '同祖' && s.title.includes('张丙、张丁') && s.title.includes('张老根'))
ok(!!cousin, '接口确认：产生「张甲、张乙为堂兄弟（同祖）」建议')
ok(!!grand, '接口确认：两人同一祖父张老根 → 产生同祖建议')
const cousinEv = cousin ? cousin.evidence.map(e => e.text).join(' | ') : ''
ok(cousinEv.includes('伯父 = 张大山') && cousinEv.includes('叔父 = 张大山'), `接口确认：堂兄弟建议依据含两条自述（${cousinEv.slice(0, 100)}）`)
const siblingConflict = pending.find(s => s.kind === 'conflict' && s.title.includes('王甲') && s.title.includes('张三') && s.title.includes('对不上'))
ok(!!siblingConflict, '接口确认：兄弟自述对不上 → 冲突提示（不误连）')
const threeGrand = pending.find(s => s.kind === 'conflict' && s.title.includes('赵戊') && s.title.includes('3 个不同的祖父'))
ok(!!threeGrand, '接口确认：同一人说三个不同祖父 → 冲突提示')
ok(!pending.some(s => s.kind === 'relation' && s.title.includes('王甲') && s.title.includes('张三')), '王甲与张三未被误连为兄弟/亲属')

// 审核通过张甲、张乙（让确认时能写入成员关系）
const drafts = await api('GET', '/drafts?status=pending')
for (const name of ['张甲', '张乙']) {
  const d = drafts.find(x => { try { return JSON.parse(x.payload || '{}').name === name } catch (e) { return false } })
  if (!d) throw new Error('找不到草稿：' + name)
  await api('POST', `/drafts/${d.id}/review`, { action: 'approve' })
}
ok(true, '张甲、张乙采集草稿已审核通过（成员入库）')

// ===== 审核中心 UI：运行 → 查看依据 → 确认 → 驳回 → 重跑不重复 =====
await adminPage.goto(`${BASE}/review`, { waitUntil: 'networkidle' })
await adminPage.getByRole('tab', { name: '采集交叉比对' }).click()
await adminPage.waitForTimeout(300)
await adminPage.getByRole('button', { name: '运行交叉比对' }).click()
await adminPage.waitForFunction(() => document.body.innerText.includes('张甲、张乙为堂兄弟（同祖）'), null, { timeout: 20000 })
const pane = adminPage.locator('.el-tab-pane:visible')
const rowOf = (text) => pane.locator('.el-table__row').filter({ hasText: text }).first()
ok(await rowOf('张甲、张乙为堂兄弟（同祖）').count() > 0, '审核中心「采集交叉比对」显示堂兄弟建议')
ok(await rowOf('张丙、张丁为同祖').count() > 0, '审核中心显示同祖建议')
ok(await rowOf('王甲').filter({ hasText: '张三' }).filter({ hasText: '对不上' }).count() > 0, '审核中心显示兄弟自述对不上的冲突')
ok(await rowOf('张甲、张乙为堂兄弟（同祖）').locator('.el-tag').filter({ hasText: /^强$/ }).count() > 0, '堂兄弟建议置信度显示「强」')
await adminPage.screenshot({ path: path.join(OUT, 'collect-cross-02-review.png'), fullPage: true })

// 查看依据
await rowOf('张甲、张乙为堂兄弟（同祖）').getByRole('button', { name: '查看依据' }).click()
await adminPage.waitForSelector('.el-dialog:visible', { timeout: 10000 })
const evDlg = adminPage.locator('.el-dialog:visible')
const evText = await evDlg.innerText()
ok(evText.includes('伯父 = 张大山') && evText.includes('叔父 = 张大山'), '依据弹窗显示两条采集自述')
await adminPage.screenshot({ path: path.join(OUT, 'collect-cross-03-evidence.png') })
await evDlg.getByRole('button', { name: '关闭', exact: true }).click()
await adminPage.waitForSelector('.el-dialog:visible', { state: 'hidden', timeout: 10000 })

// 确认堂兄弟建议
await rowOf('张甲、张乙为堂兄弟（同祖）').getByRole('button', { name: '确认', exact: true }).click()
await adminPage.waitForSelector('.el-message-box:visible', { timeout: 10000 })
await adminPage.locator('.el-message-box:visible').getByRole('button', { name: '确认', exact: true }).click()
await adminPage.waitForFunction(() => document.body.innerText.includes('已确认并写入成员关系') || document.body.innerText.includes('操作成功'), null, { timeout: 15000 })
await adminPage.waitForTimeout(500)
ok(true, '审核中心确认堂兄弟建议成功')

// 驳回同祖建议
await rowOf('张丙、张丁为同祖').getByRole('button', { name: '驳回' }).click()
await adminPage.waitForSelector('.el-message-box:visible', { timeout: 10000 })
const mb = adminPage.locator('.el-message-box:visible')
await mb.locator('input').first().fill('无史料依据，暂不确认')
await mb.getByRole('button', { name: '确认驳回' }).click()
await adminPage.waitForFunction(() => document.body.innerText.includes('已驳回'), null, { timeout: 15000 })
await adminPage.waitForTimeout(500)
ok(true, '审核中心驳回同祖建议成功')

// 重跑：不重复、不回归；已确认/已驳回状态保留
const run2 = await api('POST', '/collect-cross/run', {})
ok(run2.summary.created === 0, `重复运行不新增建议（created=${run2.summary.created}）`)
const all = (await api('GET', '/collect-cross/suggestions?status=all')).items
const cousinRows = all.filter(s => s.title.includes('张甲、张乙为堂兄弟（同祖）'))
const grandRows = all.filter(s => s.title.includes('张丙、张丁') && s.relation === '同祖')
ok(cousinRows.length === 1 && cousinRows[0].status === 'confirmed', `同一对不重复出现，堂兄弟建议已确认（${cousinRows.length} 条）`)
ok(grandRows.length === 1 && grandRows[0].status === 'rejected', `同祖建议已驳回且不重复（${grandRows.length} 条）`)

// 已处理 tab 显示
await adminPage.waitForTimeout(300)
await pane.getByText(/已处理（/).click()
await adminPage.waitForTimeout(400)
ok(await rowOf('张甲、张乙为堂兄弟（同祖）').innerText().then(t => t.includes('已确认')).catch(() => false), '已处理列表显示堂兄弟已确认')
ok(await rowOf('张丙、张丁为同祖').innerText().then(t => t.includes('已驳回')).catch(() => false), '已处理列表显示同祖已驳回')
await adminPage.screenshot({ path: path.join(OUT, 'collect-cross-04-done.png'), fullPage: true })

// ===== 确认后关系写入成员（接口 + 成员详情页） =====
const applied = JSON.parse(cousinRows[0].applied || '{}')
ok(applied.member_a_id > 0 && applied.member_b_id > 0, `确认后关系已关联到成员（A#${applied.member_a_id} / B#${applied.member_b_id}）`)
const rel = await api('GET', `/members/${applied.member_a_id}/relations`)
const relJson = JSON.stringify(rel)
ok(relJson.includes('采集比对确认') && relJson.includes('张乙') && relJson.includes('堂兄弟'), '成员亲属关系接口包含「采集比对确认 / 堂兄弟 / 张乙」')
await adminPage.goto(`${BASE}/member/${applied.member_a_id}`, { waitUntil: 'networkidle' })
await adminPage.waitForSelector('.member-detail', { timeout: 20000 })
const detailText = await adminPage.locator('body').innerText()
ok(detailText.includes('采集比对确认') && detailText.includes('张乙'), '成员详情页显示「采集比对确认」与对方姓名')
await adminPage.screenshot({ path: path.join(OUT, 'collect-cross-05-member-relations.png'), fullPage: true })

ok(adminErrors.length === 0, `管理端无 JS 错误（${adminErrors.slice(0, 2).join(' | ')}）`)
ok(collectErrors.length === 0, `采集页无 JS 错误（${collectErrors.slice(0, 2).join(' | ')}）`)

await b.close()
if (fail.length) {
  console.error(`\n❌ ${fail.length} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
