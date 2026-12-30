#!/usr/bin/env node
// 房支重名区分验收（真浏览器 + 接口）：
//   1) 采集页选房支 → 草稿/审核/入库 branch_id/branch 正确；房支列表为空可手填兜底
//   2) 交叉比对：同名同父不同房支不误认同一人；同房支同名同父仍给疑似同一人；建议显示房支
//   3) 重名标签：3 个同名同辈（不同房支/不同父）→ 下拉标签按房支区分；提交仍按 id
// 用法：BASE=http://127.0.0.1:19821 BASE_EMPTY=http://127.0.0.1:19822 \
//       USER_NAME=admin PASS=admin123 \
//       node tools/e2e-collect-branch.mjs
// 依赖两个隔离测试库（主库有房支；空库未设房支）；截图写到 docs/screenshots/
import { chromium } from '/vol1/@appshare/dsh/tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'
import path from 'node:path'

const CHROME = process.env.CHROME || '/vol1/@appshare/dsh/dsh_home/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
const BASE = process.env.BASE || 'http://127.0.0.1:19821'
const BASE_EMPTY = process.env.BASE_EMPTY || 'http://127.0.0.1:19822'
const USER = process.env.USER_NAME || 'admin'
const PASS = process.env.PASS || 'admin123'
const OUT = process.env.SHOT_DIR || path.resolve('docs/screenshots')
fs.mkdirSync(OUT, { recursive: true })

const fail = []
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail.push(msg) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const apiOn = (base, token) => async (method, p, body) => {
  const r = await fetch(base + '/api' + p, {
    method,
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined
  })
  const text = await r.text()
  let data
  try { data = JSON.parse(text) } catch (e) { data = text }
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status}: ${text.slice(0, 300)}`)
  return data
}
const login = async (base) => {
  const resp = await (await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS })
  })).json()
  if (!resp.token) throw new Error('登录失败 ' + base + ' ' + JSON.stringify(resp).slice(0, 200))
  return resp
}
const mainLogin = await login(BASE)
const emptyLogin = await login(BASE_EMPTY)
const api = apiOn(BASE, mainLogin.token)
const apiEmpty = apiOn(BASE_EMPTY, emptyLogin.token)

// ===== 房支 / 成员 / 采集 token 准备 =====
await api('PUT', '/settings/family-surname', { surname: '张', family_name: '张氏族谱' })
const bLong = await api('POST', '/branches', { name: '长房', subtitle: '廷玉公', parent_id: 0, sort_order: 1 })
const bTwo = await api('POST', '/branches', { name: '二房', parent_id: 0, sort_order: 2 })
const bThree = await api('POST', '/branches', { name: '三房', parent_id: 0, sort_order: 3 })
ok(bLong.id > 0 && bTwo.id > 0 && bThree.id > 0, `创建房支：长房#${bLong.id} 二房#${bTwo.id} 三房#${bThree.id}`)
const mkMember = (given, gender, gen, fatherId, branchId) => api('POST', '/members', {
  surname: '张', given_name: given, gender, generation: gen, father_id: fatherId || 0, branch_id: branchId || 0,
  record_type: '内纪', clan_type: '本生'
})
const fA = await mkMember('甲', 1, 20, 0, bLong.id)
const fB = await mkMember('乙', 1, 20, 0, bTwo.id)
const fC = await mkMember('丙', 1, 20, 0, bThree.id)
const childLong = await mkMember('同名', 1, 21, fA.id, bLong.id)
const childTwo = await mkMember('同名', 1, 21, fB.id, bTwo.id)
const childThree = await mkMember('同名', 1, 21, fC.id, bThree.id)
ok(childLong.id && childTwo.id && childThree.id, '创建 3 个同名同辈成员（长房/二房/三房，不同父）')

// 浏览器
const b = await chromium.launch({ executablePath: CHROME })
async function adminContext(loginResp) {
  const ctx = await b.newContext({ viewport: { width: 1500, height: 1100 } })
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('token', t)
    localStorage.setItem('user', JSON.stringify({ ...u, need_change_pw: false }))
    if (u && u.id) localStorage.setItem('zupu_sponsor_shown:u' + u.id, '1')
  }, [loginResp.token, loginResp.user])
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e).slice(0, 300)))
  page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push('[console] ' + m.text().slice(0, 200)) })
  return { ctx, page, errors }
}
const collectCtx = await b.newContext({ viewport: { width: 430, height: 900 } })
const cpage = await collectCtx.newPage()
const collectErrors = []
cpage.on('pageerror', e => collectErrors.push(String(e).slice(0, 300)))
cpage.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) collectErrors.push('[console] ' + m.text().slice(0, 200)) })

// ===== 1) 采集页：选房支 → 草稿/审核/入库 =====
const tok = await api('POST', '/collect-tokens', { note: '房支 e2e', expires_days: 30, allow_append: false })
ok(!!tok.token, '主库生成采集链接')
await cpage.goto(`${BASE}/collect/${tok.token}`, { waitUntil: 'networkidle' })
await cpage.waitForSelector('.collect-form', { timeout: 15000 })
const collectForm = cpage.locator('.collect-form')
const itemByLabel = (label) => collectForm.locator('.el-form-item').filter({
  has: cpage.locator('.el-form-item__label', { hasText: new RegExp('^' + label + '$') })
})
const bodyText = await cpage.locator('body').innerText()
ok(bodyText.includes('房支') && bodyText.includes('不同房支的同名不会被误认为同一人'), '采集页显示房支选择与说明')
await itemByLabel('姓').locator('input').fill('张')
await itemByLabel('名').locator('input').fill('采集甲')
await itemByLabel('世代').locator('input').fill('21')
await itemByLabel('生父姓名（可选）').locator('input').fill('张甲')
await itemByLabel('房支').locator('.el-select').click()
await cpage.waitForSelector('.el-select-dropdown:visible .el-select-dropdown__item', { timeout: 5000 })
const branchOpts = await cpage.locator('.el-select-dropdown:visible .el-select-dropdown__item').allInnerTexts()
ok(branchOpts.some(t => t.includes('长房')) && branchOpts.some(t => t.includes('二房')) && branchOpts.some(t => t.includes('手填')),
  `采集页房支下拉来自后端（${branchOpts.map(s => s.trim()).join(' / ')}）`)
await cpage.locator('.el-select-dropdown:visible .el-select-dropdown__item').filter({ hasText: '长房' }).first().click()
// 亲属自述：默认继承本次所选房支
const group = collectForm.locator('.rel-group').filter({ hasText: '兄弟姐妹' })
await group.getByRole('button', { name: '+ 添加' }).click()
await group.locator('.sub-row').last().locator('input[placeholder="对方姓名"]').fill('张大')
await cpage.screenshot({ path: path.join(OUT, 'collect-branch-01-form.png'), fullPage: true })
const overflow = await cpage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
ok(overflow <= 1, `采集页手机视口无横向溢出（${overflow}px）`)
await cpage.getByRole('button', { name: '提交审核' }).click()
await cpage.waitForSelector('.submitted-box', { timeout: 15000 })
ok((await cpage.locator('.submitted-box').innerText()).includes('已提交'), '带房支采集提交成功')

const drafts1 = await api('GET', '/drafts?status=pending')
const draftA = drafts1.find(x => { try { return JSON.parse(x.payload || '{}').name === '张采集甲' } catch (e) { return false } })
const draftPayloadA = draftA ? JSON.parse(draftA.payload || '{}') : {}
ok(!!draftA && draftPayloadA.branch_id === bLong.id && draftPayloadA.branch === '长房',
  `草稿 payload 房支正确（branch_id=${draftPayloadA.branch_id}, branch=${draftPayloadA.branch}）`)
const relA = (draftPayloadA.collect_relatives || []).find(r => r.name === '张大')
ok(!!relA && relA.branch_id === bLong.id && relA.branch === '长房', `亲属自述继承房支（${relA && relA.relation} ${relA && relA.name} → ${relA && relA.branch}）`)
await api('POST', `/drafts/${draftA.id}/review`, { action: 'approve' })
const membersAfter = await api('GET', '/members')
const createdA = membersAfter.find(m => m.name === '张采集甲')
ok(!!createdA && createdA.branch_id === bLong.id && createdA.branch === '长房',
  `审核通过后成员房支正确（branch_id=${createdA && createdA.branch_id}, branch=${createdA && createdA.branch}）`)

// ===== 2) 房支列表为空：手填房支兜底（第二个隔离实例） =====
const tokEmpty = await apiEmpty('POST', '/collect-tokens', { note: '空房支 e2e', expires_days: 30 })
ok(!!tokEmpty.token, '空库生成采集链接')
await cpage.goto(`${BASE_EMPTY}/collect/${tokEmpty.token}`, { waitUntil: 'networkidle' })
await cpage.waitForSelector('.collect-form', { timeout: 15000 })
const itemEmpty = (label) => cpage.locator('.collect-form .el-form-item').filter({
  has: cpage.locator('.el-form-item__label', { hasText: new RegExp('^' + label + '$') })
})
await itemEmpty('房支').locator('.el-select').click()
await cpage.waitForSelector('.el-select-dropdown:visible .el-select-dropdown__item', { timeout: 5000 })
const emptyOpts = await cpage.locator('.el-select-dropdown:visible .el-select-dropdown__item').allInnerTexts()
ok(emptyOpts.some(t => t.includes('未分房')) && emptyOpts.some(t => t.includes('手填')),
  `房支列表为空时提供「未分房」与手填（${emptyOpts.map(s => s.trim()).join(' / ')}）`)
await cpage.locator('.el-select-dropdown:visible .el-select-dropdown__item').filter({ hasText: '手填' }).first().click()
await itemEmpty('房支').locator('input[placeholder*="房支名称"]').fill('三房')
await itemEmpty('姓').locator('input').fill('张')
await itemEmpty('名').locator('input').fill('手填采集')
await itemEmpty('世代').locator('input').fill('21')
await cpage.getByRole('button', { name: '提交审核' }).click()
await cpage.waitForSelector('.submitted-box', { timeout: 15000 })
const draftsEmpty = await apiEmpty('GET', '/drafts?status=pending')
const draftE = draftsEmpty.find(x => { try { return JSON.parse(x.payload || '{}').name === '张手填采集' } catch (e) { return false } })
const pe = draftE ? JSON.parse(draftE.payload || '{}') : {}
ok(!!draftE && pe.branch_id === 0 && pe.branch === '三房', `空房支手填草稿正确（branch_id=${pe.branch_id}, branch=${pe.branch}）`)
await apiEmpty('POST', `/drafts/${draftE.id}/review`, { action: 'approve' })
const membersEmpty = await apiEmpty('GET', '/members')
const createdE = membersEmpty.find(m => m.name === '张手填采集')
ok(!!createdE && createdE.branch_id === 0 && createdE.branch === '三房', `空房支手填入库正确（branch_id=${createdE && createdE.branch_id}, branch=${createdE && createdE.branch}）`)
ok(collectErrors.length === 0, `采集页无 JS 错误（${collectErrors.slice(0, 2).join(' | ')}）`)

// ===== 3) 交叉比对：房产消歧 =====
const newToken = async () => (await api('POST', '/collect-tokens', { note: '交叉比对房支', expires_days: 30 })).token
const t1 = await newToken()
const t2 = await newToken()
let ipSeq = 20
async function submitCollect(token, body) {
  ipSeq++
  const r = await fetch(`${BASE}/api/collect/${token}/submit`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `203.0.113.${ipSeq}` },
    body: JSON.stringify(body)
  })
  const text = await r.text()
  if (!r.ok) throw new Error(`提交采集失败 ${r.status}: ${text.slice(0, 300)}`)
  return JSON.parse(text)
}
await submitCollect(t1, { surname: '张', given_name: '同二', gender: 1, generation: 21, father_name: '张父', branch_id: bLong.id })
await submitCollect(t1, { surname: '张', given_name: '同二', gender: 1, generation: 21, father_name: '张父', branch_id: bTwo.id })
await submitCollect(t2, { surname: '张', given_name: '同二', gender: 1, generation: 21, father_name: '张父', branch_id: bLong.id })
await submitCollect(t1, { surname: '张', given_name: '堂甲', gender: 1, generation: 21, father_name: '张二', branch_id: bLong.id, relatives: [{ relation: '伯父', name: '张大山' }] })
await submitCollect(t1, { surname: '张', given_name: '堂乙', gender: 1, generation: 21, father_name: '张三', branch_id: bLong.id, relatives: [{ relation: '叔父', name: '张大山' }] })
await submitCollect(t1, { surname: '张', given_name: '兄甲', gender: 1, generation: 21, branch_id: bLong.id, relatives: [{ relation: '兄弟', name: '张同二' }] })
const run = await api('POST', '/collect-cross/run', {})
ok(run.summary.submissions >= 6, `交叉比对参与采集 ${run.summary.submissions} 份`)
const pending = (await api('GET', '/collect-cross/suggestions?status=pending')).items
const samePerson = pending.filter(s => s.kind === 'conflict' && s.title.includes('同名同父同世，疑似同一人或重复采集'))
ok(samePerson.length === 1 && samePerson[0].subject_a.branch === '长房' && samePerson[0].subject_b.branch === '长房',
  '同房支同名同父同世 → 仍给「疑似同一人或重复采集」（双方均长房）')
const branchDiff = pending.filter(s => s.kind === 'conflict' && s.title.includes('同名但房支不同'))
ok(branchDiff.length === 2, `同名同父不同房支 → 判同名不同人（${branchDiff.length} 条冲突，2 份长房 vs 1 份二房）`)
const branchConflict = branchDiff.find(s => s.reason.includes('长房') && s.reason.includes('二房'))
ok(!!branchConflict && branchConflict.reason.includes('按房支判定同名不同人'), '冲突说明写清房支不同视为不同人')
const badRel = pending.find(s => s.kind === 'relation' && s.title.includes('兄甲') && s.title.includes('同二') &&
  (s.subject_a.branch === '二房' || s.subject_b.branch === '二房'))
ok(!badRel, '房支不同的同名未被连成兄弟（不误认同一人）')
const cousin = pending.find(s => s.kind === 'relation' && s.relation === '堂兄弟' && s.title.includes('张堂甲、张堂乙'))
ok(!!cousin && cousin.subject_a.branch === '长房' && cousin.subject_b.branch === '长房', '建议里带双方房支（subject_a/b.branch=长房）')

// 审核中心 UI：建议里显示房支
const admin = await adminContext(mainLogin)
await admin.page.goto(`${BASE}/review`, { waitUntil: 'networkidle' })
await admin.page.getByRole('tab', { name: '采集交叉比对' }).click()
await admin.page.waitForFunction(() => document.body.innerText.includes('同名但房支不同'), null, { timeout: 20000 })
const pane = admin.page.locator('.el-tab-pane:visible')
const bodyReview = await pane.innerText()
ok(bodyReview.includes('房支：长房') && bodyReview.includes('房支：二房'), '审核中心建议里显示双方房支（房支：长房 / 房支：二房）')
ok(bodyReview.includes('同名但房支不同'), '审核中心显示「同名但房支不同」提示')
await admin.page.screenshot({ path: path.join(OUT, 'collect-branch-02-review.png'), fullPage: true })

// ===== 4) 重名下拉：3 个同名同辈 → 标签按房支区分，提交仍按 id =====
await admin.page.goto(`${BASE}/members`, { waitUntil: 'networkidle' })
await admin.page.getByRole('button', { name: '新增成员' }).click()
await admin.page.waitForSelector('.el-dialog:visible', { timeout: 10000 })
const dlg = admin.page.locator('.el-dialog:visible')
await dlg.locator('.el-form-item').filter({ has: admin.page.locator('.el-form-item__label', { hasText: /^名$/ }) }).locator('input').fill('标签测试')
const genInput = dlg.locator('.el-form-item').filter({ has: admin.page.locator('.el-form-item__label', { hasText: /^世代$/ }) }).locator('input')
await genInput.fill('22')
const fatherSelect = dlg.locator('.el-form-item').filter({ has: admin.page.locator('.el-form-item__label', { hasText: '父母' }) }).locator('.el-select').nth(1)
await fatherSelect.click()
await admin.page.waitForTimeout(300)
const optTexts = await admin.page.locator('.el-select-dropdown:visible .el-select-dropdown__item').allInnerTexts()
const labelLong = '张同名（长房·张甲之子）'
const labelTwo = '张同名（二房·张乙之子）'
const labelThree = '张同名（三房·张丙之子）'
const dupOpts = optTexts.map(t => t.trim()).filter(t => t.includes('张同名'))
ok(optTexts.some(t => t.trim() === labelLong) && optTexts.some(t => t.trim() === labelTwo) && optTexts.some(t => t.trim() === labelThree),
  `重名下拉标签带房支可区分（期望 ${[labelLong, labelTwo, labelThree].join(' / ')}；实际 ${dupOpts.join(' / ')}）`)
await admin.page.locator('.el-select-dropdown:visible .el-select-dropdown__item').filter({ hasText: labelTwo }).click()
const shown = await fatherSelect.innerText()
ok(shown.includes('张同名（二房·张乙之子）'), `选中后显示房支标签（${shown.trim().slice(0, 40)}）`)
await dlg.getByRole('button', { name: '保存', exact: true }).click()
let saved = null
for (let i = 0; i < 20 && !saved; i++) {
  await sleep(300)
  const list = await api('GET', '/members')
  saved = list.find(m => m.name === '张标签测试')
}
ok(!!saved && saved.father_id === childTwo.id, `按标签选中并按 id 提交（father_id=${saved && saved.father_id}, 期望=${childTwo.id}）`)
ok(admin.errors.length === 0, `管理端无 JS 错误（${admin.errors.slice(0, 2).join(' | ')}）`)

await b.close()
if (fail.length) {
  console.error(`\n❌ ${fail.length} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
