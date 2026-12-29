#!/usr/bin/env node
// 宝塔式「选中人物后按方位快捷添加亲属」真浏览器回归（GitHub Issue #3）
// 用法：BASE=http://127.0.0.1:19082 PASS=xxxx USER_NAME=e2e node tools/e2e-tree-quick-add.mjs
// 依赖：playwright（/vol1/@appshare/dsh/tools/node_modules/playwright）+ Chromium（CHROME 可覆盖）
// 说明：只连测试/沙箱库；测试成员姓名统一含「快测」，开始/结束自动清理。
import { chromium } from '/vol1/@appshare/dsh/tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'

const CHROME = process.env.CHROME || '/vol1/@appshare/dsh/dsh_home/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
const BASE = process.env.BASE || 'http://127.0.0.1:19082'
const USER = process.env.USER_NAME || 'e2e'
const PASS = process.env.PASS || ''
const SHOTS = process.env.SHOT_DIR || '/vol1/1000/开发/zupu/docs/screenshots'
if (!PASS) { console.error('缺少 PASS 环境变量（当前测试库管理员密码）'); process.exit(1) }

const fail = []
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail.push(msg) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const clean = s => String(s || '').replace(/\s+/g, '')

async function login() {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: USER, password: PASS }) })
    const d = await r.json().catch(() => ({}))
    if (r.ok && d.token) return d
    console.log('登录失败重试', i + 1, r.status, JSON.stringify(d).slice(0, 120))
    await sleep(1500)
  }
  throw new Error('登录失败')
}
const loginData = await login()
const H = { Authorization: 'Bearer ' + loginData.token, 'Content-Type': 'application/json' }
async function api(method, path, body) {
  const r = await fetch(BASE + '/api' + path, { method, headers: H, body: body !== undefined ? JSON.stringify(body) : undefined })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status()} ${JSON.stringify(d).slice(0, 200)}`)
  return d
}
const allMembers = async () => api('GET', '/members/with-spouses')
const byName = (list, name) => list.find(m => m.name === name)
async function waitFor(fn, timeout = 10000, interval = 250) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    try { const v = await fn(); if (v) return v } catch (e) { /* retry */ }
    await sleep(interval)
  }
  return null
}
async function cleanupTestMembers() {
  const list = await allMembers()
  const ids = list.filter(m => String(m.name || '').includes('快测')).map(m => m.id).sort((a, b) => b - a)
  for (const id of ids) {
    try { await api('DELETE', '/members/' + id) } catch (e) { /* ignore */ }
  }
  return ids.length
}

await api('PUT', '/settings/family-surname', { tree_quick_add: false })
const cleaned = await cleanupTestMembers()
console.log('清理旧测试成员', cleaned, '个')

// ===== 造测试家庭（全部用接口，避免影响真实成员） =====
async function addMember(fields) {
  const payload = { surname: '李', record_type: '内纪', clan_type: '本生', gender: 1, generation: 1, ...fields }
  payload.name = (payload.surname || '') + (payload.given_name || '')
  return api('POST', '/members', payload)
}

const P = await addMember({ given_name: '快测父', generation: 1, gender: 1 })
const S1 = await addMember({ given_name: '快测长子', generation: 2, gender: 1, father_id: P.id, rank: '行一' })
const S2 = await addMember({ given_name: '快测次子', generation: 2, gender: 1, father_id: P.id, rank: '行二' })
const S3 = await addMember({ given_name: '快测三子', generation: 2, gender: 1, father_id: P.id, rank: '行三' })
const SP = await api('POST', '/spouses', { member_id: S2.id, surname: '李', given_name: '快测正室', type: '正配', sort_order: 1, marital_status: '在婚' })
const S2C1 = await addMember({ given_name: '快测长孙', generation: 3, gender: 1, father_id: S2.id, mother_spouse_id: SP.id, rank: '行一' })
const T = await addMember({ given_name: '快测幼子', generation: 1, gender: 1 })
const TC = await addMember({ given_name: '快测幼孙', generation: 2, gender: 1, father_id: T.id })
const F = await addMember({ given_name: '快测女', generation: 1, gender: 2 })
const FS = await api('POST', '/spouses', { member_id: F.id, surname: '王', given_name: '快测女婿', type: '正配', sort_order: 1, marital_status: '在婚' })
console.log('测试家庭就绪：', { P: P.id, S1: S1.id, S2: S2.id, S3: S3.id, SP: SP.id, S2C1: S2C1.id, T: T.id, TC: TC.id, F: F.id, FS: FS.id })

const b = await chromium.launch({ executablePath: CHROME })
const ctx = await b.newContext({ viewport: { width: 1700, height: 1200 } })
const page = await ctx.newPage()
const pageErrors = []
page.on('pageerror', e => pageErrors.push(String(e).slice(0, 300)))
page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) pageErrors.push('[console] ' + m.text().slice(0, 200)) })
await ctx.addInitScript(([t, u]) => {
  localStorage.setItem('token', t); localStorage.setItem('user', JSON.stringify(u))
  if (u && u.id) localStorage.setItem('zupu_sponsor_shown:u' + u.id, '1')
}, [loginData.token, loginData.user])

const dialogs = () => page.locator('.el-dialog:visible')
async function closeDialogs() {
  for (let i = 0; i < 4; i++) {
    if (!(await dialogs().count()) && !(await page.locator('.el-message-box:visible').count())) return
    await page.keyboard.press('Escape')
    await sleep(250)
  }
}
async function searchLocate(name) {
  await page.fill('.toolbar input[placeholder="搜索姓名/字号"]', name)
  await page.click('.toolbar button:has-text("定位")')
  await sleep(700)
}
const nodeOf = id => page.locator(`.node-group[data-mid="${id}"] > g.node`).first()
async function selectNode(id, name) {
  await closeDialogs()
  await searchLocate(name)
  const node = nodeOf(id)
  await node.click()
  await sleep(400)
  if (await dialogs().count()) { await page.keyboard.press('Escape'); await sleep(400) }
  if (!(await page.locator('.quick-layer').count())) { await node.click(); await sleep(400) }
  ok(await page.locator('.quick-layer').count() === 1, `选中态出现：${name}`)
}
function field(label) {
  return page.locator('.el-dialog:visible').last().locator(`.el-form-item:has(.el-form-item__label:text-is("${label}"))`)
}
async function fillField(label, value) {
  const item = field(label)
  await item.locator('input').first().fill(value)
}
async function saveDialog() {
  const d = dialogs().last()
  await d.locator('.el-dialog__footer .el-button--primary').click()
}
async function groupBox(id) {
  return page.evaluate((mid) => {
    const els = [...document.querySelectorAll(`.node-group[data-mid="${mid}"]`)]
    if (!els.length) return null
    const b = els[0].getBBox()
    return { x: b.x, y: b.y, w: b.width, h: b.height }
  }, id)
}
async function shot(name) {
  await page.screenshot({ path: `${SHOTS}/${name}` })
}
async function fitAll() {
  await page.locator('.toolbar button:has-text("重置")').click()
  await sleep(800)
}
async function blankClick() {
  const pt = await page.evaluate(() => {
    const wrap = document.querySelector('.canvas-wrap'); const r = wrap.getBoundingClientRect()
    for (let y = r.top + 30; y < r.bottom - 30; y += 25) {
      for (let x = r.left + 30; x < r.right - 30; x += 25) {
        const el = document.elementFromPoint(x, y)
        if (!el) continue
        if (el.closest('.quick-layer') || el.closest('.node') || el.closest('.bio-mark')) continue
        if (!el.closest('svg')) continue
        return { x, y }
      }
    }
    return null
  })
  if (!pt) throw new Error('找不到空白点')
  await page.mouse.click(pt.x, pt.y)
  await sleep(400)
}

// ===== 1) 开关关闭：点节点仍直接打开资料卡（与改前一致） =====
await page.goto(BASE + '/tree', { waitUntil: 'networkidle' })
await page.waitForTimeout(2200)
ok(await page.locator('.quick-toggle .el-switch').count() === 1, '工具栏有「方位快捷添加」开关')
ok(!(await page.locator('.quick-toggle .el-switch').first().evaluate(el => el.classList.contains('is-checked'))), '默认关（开关未勾选）')
await searchLocate('快测次子')
await nodeOf(S2.id).click()
await sleep(500)
ok(await dialogs().count() === 1 && clean(await dialogs().first().locator('.el-dialog__title').innerText()) === '李快测次子', '开关关闭：点节点直接打开资料卡（李快测次子）')
ok(await page.locator('.quick-layer').count() === 0, '开关关闭：不出现方位按钮/人物卡片')
await closeDialogs()

// ===== 2) 开关打开：选中态 + 方位按钮 + 再次点击打开资料卡 =====
await page.locator('.quick-toggle .el-switch').click()
await sleep(900)
ok((await api('GET', '/settings/family-surname')).tree_quick_add === true, '工具栏开关打开 → 设置键 tree_quick_add=1')
await closeDialogs()
await searchLocate('快测次子')
await nodeOf(S2.id).click()
await sleep(600)
ok(await page.locator('.quick-layer').count() === 1, '开关打开：首次点击进入选中态（出现叠加层）')
ok(await page.locator('.quick-btn-up').count() === 1 && await page.locator('.quick-btn-left').count() === 1 && await page.locator('.quick-btn-right').count() === 1 && await page.locator('.quick-btn-down').count() === 1, '四个方位按钮齐备（上/左/右/下）')
ok(await page.locator('.quick-selected-ring').count() >= 1, '选中态高亮圈出现')
ok(clean(await page.locator('.quick-card').innerText()).includes('点击头像查看资料') && clean(await page.locator('.quick-card').innerText()).includes('编辑资料'), '人物卡片：提示「点击头像查看资料」+ 底部「编辑资料」')
ok(await dialogs().count() === 0, '首次点击只选中，不打开资料卡')
await shot('tree-quick-add-01-selected.png')
// 再次点击头像 → 打开资料卡
await nodeOf(S2.id).click()
await sleep(500)
ok(await dialogs().count() === 1, '再次点击头像 → 打开现有资料卡')
await closeDialogs()
// 卡片「查看资料」
await page.locator('.quick-card .qc-btn-plain').click()
await sleep(500)
ok(await dialogs().count() === 1, '人物卡片「查看资料」→ 打开现有资料卡')
await closeDialogs()
// 卡片「编辑资料」
await page.locator('.quick-card .qc-btn-primary').click()
await sleep(600)
ok(await dialogs().count() === 1 && clean(await dialogs().first().locator('.el-dialog__title').innerText()) === '编辑成员', '人物卡片「编辑资料」→ 打开成员编辑弹窗')
await closeDialogs()

// ===== 3) 左：添加兄妹（同父同母 + 排行插到当前成员之后） =====
await selectNode(S2.id, '快测次子')
await page.locator('.quick-btn-left').click()
await sleep(600)
ok(clean(await dialogs().first().locator('.el-dialog__title').innerText()) === '新增兄妹', '左·加兄妹：打开成员弹窗（新增兄妹）')
const sibHint = clean(await dialogs().first().locator('.el-alert__title').first().innerText())
ok(sibHint.includes('同父同母') && sibHint.includes('插到') && sibHint.includes('快测次子'), '加兄妹弹窗提示：同父同母 + 排行插到当前成员之后')
await shot('tree-quick-add-02-sibling-dialog.png')
await fillField('名', '快测四子')
let [reqSib] = await Promise.all([
  page.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).pathname === '/api/members', { timeout: 10000 }),
  saveDialog()
])
const sibWait = await waitFor(async () => {
  const list = await allMembers()
  const sib = list.find(m => m.name === '李快测四子')
  const s3 = list.find(m => m.id === S3.id)
  if (sib && sib.rank === '行三' && s3 && s3.rank === '行四') return { list, sib }
  return null
}, 15000)
ok(!!sibWait, '加兄妹：新成员已创建（李快测四子）且排行写入完成')
if (sibWait) {
  const sib = sibWait.sib
  const after = sibWait.list
  ok(sib.father_id === P.id && sib.mother_id === 0 && sib.generation === 2 && sib.record_type === '内纪' && sib.gender === 1, '加兄妹：沿用同一对父母（生父=快测父、无生母）、世代与当前相同（第2世）')
  ok(sib.rank === '行三', `加兄妹：排行插入（新成员 rank=行三，实际 ${sib.rank}）`)
  ok(after.find(m => m.id === S3.id).rank === '行四' && after.find(m => m.id === S1.id).rank === '行一', '加兄妹：原「行三」顺延为行四、行一不动')
  await closeDialogs()
  await fitAll()
  const xs = {}
  for (const id of [S1.id, S2.id, sib.id, S3.id]) xs[id] = (await groupBox(id))?.x
  const sibOrderX = [S1.id, S2.id, sib.id, S3.id].map(id => Math.round(xs[id]))
  ok(xs[S1.id] < xs[S2.id] && xs[S2.id] < xs[sib.id] && xs[sib.id] < xs[S3.id], `加兄妹：树中长幼顺序 长一→次二→四子→三子（x=${sibOrderX.join(' < ')}）`)
}

// ===== 4) 右：添加配偶（现有配偶弹窗：正配/继配、婚次、婚姻状态） =====
await selectNode(S2.id, '快测次子')
await page.locator('.quick-btn-right').click()
await sleep(600)
ok(clean(await dialogs().first().locator('.el-dialog__title').innerText()) === '添加配偶', '右·加配偶：打开现有配偶弹窗')
ok(clean(await field('类型').innerText()).includes('继配'), '配偶弹窗：已有正配时默认名分为「继配」')
ok(clean(await field('婚次').innerText()).includes('第2~2任'), '配偶弹窗：名分婚次区间正确（继配只能第 2 任）')
await fillField('姓', '李')
await fillField('名', '快测继室')
await fillField('婚次', '2')
await field('婚姻状态').locator('.el-select').click()
await sleep(400)
await page.locator('.el-select-dropdown:visible .el-select-dropdown__item', { hasText: '丧偶' }).click()
await sleep(300)
ok(clean(await field('婚姻状态').innerText()).includes('丧偶'), '配偶弹窗：婚姻状态可选「丧偶」')
await shot('tree-quick-add-03-spouse-dialog.png')
let [reqSp] = await Promise.all([
  page.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).pathname === '/api/spouses', { timeout: 10000 }),
  saveDialog()
])
const spPayload = JSON.parse(reqSp.postData() || '{}')
ok(spPayload.member_id === S2.id && spPayload.type === '继配' && Number(spPayload.sort_order) === 2 && spPayload.marital_status === '丧偶', `配偶弹窗提交内容正确（member_id/type=继配/sort_order=2/marital_status=丧偶）实际 ${JSON.stringify({ member_id: spPayload.member_id, type: spPayload.type, sort_order: spPayload.sort_order, marital_status: spPayload.marital_status })}`)
await sleep(1200)
const spNew = await waitFor(async () => {
  const sps = await api('GET', `/members/${S2.id}/spouses`)
  return sps.find(s => s.name === '李快测继室')
})
ok(!!spNew && spNew.type === '继配' && Number(spNew.sort_order) === 2 && spNew.marital_status === '丧偶', '配偶弹窗保存落库：继配/第2任/丧偶')
const sps2 = await api('GET', `/members/${S2.id}/spouses`)
ok(sps2.find(s => s.id === SP.id)?.sort_order === 1, '原正配仍为第 1 任（正配锁定第一位未被破坏）')
await sleep(500)
ok(await page.locator(`.node-group[data-mid="${S2.id}"] > g.node`).count() === 3, '保存后图自动刷新：新配偶节点出现')
await closeDialogs()

// ===== 5) 下：添加儿子 / 女儿（性别预填、生父=当前、世代+1、排行） =====
await selectNode(S2.id, '快测次子')
await page.locator('.quick-btn-down').click()
await sleep(250)
ok(await page.locator('.quick-btn-son').count() === 1 && await page.locator('.quick-btn-daughter').count() === 1, '下·子女：展开「儿子 / 女儿」两个入口')
await shot('tree-quick-add-04-down-menu.png')
await page.locator('.quick-btn-son').click()
await sleep(600)
ok(clean(await dialogs().first().locator('.el-dialog__title').innerText()) === '新增儿子', '下·儿子：打开成员弹窗（新增儿子）')
ok(clean(await field('性别').innerText()).includes('男'), '儿子：性别预填「男」')
ok(clean(await dialogs().first().locator('.el-alert__title').first().innerText()).includes('第3世'), '儿子：世代预填第 3 世（当前第 2 世 + 1）')
await fillField('名', '快测孙子')
let [reqSon] = await Promise.all([
  page.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).pathname === '/api/members', { timeout: 10000 }),
  saveDialog()
])
const sonPayload = JSON.parse(reqSon.postData() || '{}')
ok(Number(sonPayload.gender) === 1 && Number(sonPayload.father_id) === S2.id && Number(sonPayload.mother_spouse_id) === SP.id && Number(sonPayload.generation) === 3 && sonPayload.record_type === '内纪', `儿子提交内容正确（gender=1/father_id=次子/生母=正配/世代=3）实际 ${JSON.stringify({ gender: sonPayload.gender, father_id: sonPayload.father_id, mother_spouse_id: sonPayload.mother_spouse_id, generation: sonPayload.generation })}`)
await sleep(1200)
const son = await waitFor(async () => byName(await allMembers(), '李快测孙子'))
ok(!!son && son.gender === 1 && son.father_id === S2.id && son.generation === 3, '儿子创建落库（男/生父=快测次子/第3世）')

await closeDialogs()
await selectNode(S2.id, '快测次子')
await page.locator('.quick-btn-down').click(); await sleep(200)
await page.locator('.quick-btn-daughter').click(); await sleep(600)
ok(clean(await dialogs().first().locator('.el-dialog__title').innerText()) === '新增女儿', '下·女儿：打开成员弹窗（新增女儿）')
ok(clean(await field('性别').innerText()).includes('女'), '女儿：性别预填「女」')
await fillField('名', '快测孙女')
let [reqDau] = await Promise.all([
  page.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).pathname === '/api/members', { timeout: 10000 }),
  saveDialog()
])
const dauPayload = JSON.parse(reqDau.postData() || '{}')
ok(Number(dauPayload.gender) === 2 && Number(dauPayload.father_id) === S2.id && Number(dauPayload.generation) === 3, `女儿提交内容正确（gender=2/father_id=次子/世代=3）实际 ${JSON.stringify({ gender: dauPayload.gender, father_id: dauPayload.father_id, generation: dauPayload.generation })}`)
await sleep(1200)
const dau = await waitFor(async () => byName(await allMembers(), '李快测孙女'))
ok(!!dau && dau.gender === 2 && dau.father_id === S2.id && dau.generation === 3, '女儿创建落库（女/生父=快测次子/第3世）')
await closeDialogs()
if (son && dau) {
  await fitAll()
  const cx = {}
  for (const id of [S2C1.id, son.id, dau.id]) cx[id] = (await groupBox(id))?.x
  const childOrderX = [S2C1.id, son.id, dau.id].map(id => Math.round(cx[id]))
  ok(cx[S2C1.id] < cx[son.id] && cx[son.id] < cx[dau.id], `子女长幼序：长孙→孙子→孙女 依次在左（x=${childOrderX.join(' < ')}）`)
}

// ===== 6) 上：添加父亲（父亲=当前-1；冲突走进现有「世代自动顺移」确认） =====
await selectNode(T.id, '快测幼子')
await page.locator('.quick-btn-up').click(); await sleep(600)
ok(clean(await dialogs().first().locator('.el-dialog__title').innerText()) === '新增父亲', '上·加父亲：打开成员弹窗（新增父亲）')
const fatHint = clean(await dialogs().first().locator('.el-alert__title').first().innerText())
ok(fatHint.includes('第1世') && fatHint.includes('快测幼子'), '加父亲弹窗提示：世代预填第 1 世（当前第 1 世 - 1，内纪下限 1）')
await fillField('名', '快测始祖')
let [reqFather] = await Promise.all([
  page.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).pathname === '/api/members', { timeout: 10000 }),
  saveDialog()
])
const fatherPayload = JSON.parse(reqFather.postData() || '{}')
ok(Number(fatherPayload.gender) === 1 && Number(fatherPayload.generation) === 1, '加父亲提交：性别男、世代=1')
const msgBox = page.locator('.el-message-box:visible')
await msgBox.waitFor({ state: 'visible', timeout: 15000 })
const shiftText = clean(await msgBox.innerText())
ok(shiftText.includes('世代自动顺移') && shiftText.includes('快测幼子') && shiftText.includes('第1世→第2世') && shiftText.includes('快测幼孙') && shiftText.includes('第2世→第3世'), '加父亲冲突：弹出现有「世代自动顺移」确认（幼子1→2、幼孙2→3）')
const dialogsGone = await waitFor(async () => (await page.locator('.el-dialog:visible').count()) === 0, 3000, 100)
ok(!!dialogsGone, '快捷添加保存后不叠「成员初始密码」弹窗（直接进入世代顺移确认）')
await sleep(400)
await shot('tree-quick-add-05-shift-confirm.png')
await msgBox.locator('.el-button--primary').click()
await sleep(1800)
const father = await waitFor(async () => byName(await allMembers(), '李快测始祖'))
ok(!!father && father.generation === 1, '父亲已创建（第 1 世）')
if (father) {
  const after = await waitFor(async () => {
    const list = await allMembers()
    const t = list.find(m => m.id === T.id), c = list.find(m => m.id === TC.id)
    return t && c && t.father_id === father.id && t.generation === 2 && c.generation === 3 ? list : null
  })
  ok(!!after, '加父亲落库：幼子生父=快测始祖、幼子顺移第 2 世、幼孙顺移第 3 世')
  await closeDialogs()
  await fitAll()
  const py = (await groupBox(father.id))?.y, ty = (await groupBox(T.id))?.y, cy = (await groupBox(TC.id))?.y
  ok(py < ty && ty < cy, `加父亲后树刷新：新父亲节点出现且上下位置正确（y=${Math.round(py)} < ${Math.round(ty)} < ${Math.round(cy)}）`)
  await shot('tree-quick-add-06-after-father.png')
}

// ===== 7) 女性当前成员添加女儿：生母=当前成员、女婿按现有规则（谱外生父） =====
ok(F.gender === 2, '前置：测试女成员性别=女')
await selectNode(F.id, '快测女')
await page.locator('.quick-btn-down').click(); await sleep(200)
await page.locator('.quick-btn-daughter').click(); await sleep(600)
await fillField('名', '快测外孙女')
let [reqFDau] = await Promise.all([
  page.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).pathname === '/api/members', { timeout: 10000 }),
  saveDialog()
])
const fDauPayload = JSON.parse(reqFDau.postData() || '{}')
ok(Number(fDauPayload.gender) === 2 && Number(fDauPayload.mother_id) === F.id && Number(fDauPayload.father_id) === 0 && fDauPayload.birth_father_text === '王快测女婿' && Number(fDauPayload.generation) === 2, `女性成员加女儿：生母=当前、生父（谱外）=女婿姓名、性别女、世代+1 实际 ${JSON.stringify({ gender: fDauPayload.gender, mother_id: fDauPayload.mother_id, father_id: fDauPayload.father_id, birth_father_text: fDauPayload.birth_father_text, generation: fDauPayload.generation })}`)
await sleep(1200)
const fdau = await waitFor(async () => byName(await allMembers(), '李快测外孙女'))
ok(!!fdau && fdau.mother_id === F.id && fdau.father_id === 0 && fdau.birth_father_text === '王快测女婿' && fdau.gender === 2, '女性成员加女儿落库（生母=快测女、谱外生父=王快测女婿）')
await closeDialogs()

// ===== 8) 拖动 / 缩放 / 选中态跟随 / 点空白取消 =====
await selectNode(S2.id, '快测次子')
const nodeBox1 = await nodeOf(S2.id).boundingBox()
const btnBox1 = await page.locator('.quick-btn-up').boundingBox()
const cv = await page.locator('.canvas-wrap').boundingBox()
const sx = nodeBox1.x + nodeBox1.width / 2, sy = nodeBox1.y + nodeBox1.height / 2
await page.mouse.move(sx, sy); await page.mouse.down()
await page.mouse.move(sx + 120, sy + 60, { steps: 8 }); await page.mouse.up()
await sleep(500)
const nodeBox2 = await nodeOf(S2.id).boundingBox()
const btnBox2 = await page.locator('.quick-btn-up').boundingBox()
ok(Math.abs((nodeBox2.x - nodeBox1.x) - 120) < 4 && Math.abs((nodeBox2.y - nodeBox1.y) - 60) < 4, `拖动平移生效（节点位移 ${Math.round(nodeBox2.x - nodeBox1.x)},${Math.round(nodeBox2.y - nodeBox1.y)}）`)
ok(await page.locator('.quick-layer').count() === 1 && Math.abs((btnBox2.x - btnBox1.x) - (nodeBox2.x - nodeBox1.x)) < 2 && Math.abs((btnBox2.y - btnBox1.y) - (nodeBox2.y - nodeBox1.y)) < 2, '拖动时选中态与方位按钮跟随节点')
ok(await dialogs().count() === 0, '拖动后不误弹资料卡')
// 滚轮以鼠标为中心缩放
const wBefore = (await nodeOf(S2.id).boundingBox()).width
const btnWBefore = (await page.locator('.quick-btn-up').boundingBox()).width
await page.mouse.move(cv.x + cv.width / 2, cv.y + cv.height / 2)
await page.mouse.wheel(0, -700)
await sleep(500)
const wAfter = (await nodeOf(S2.id).boundingBox()).width
const btnWAfter = (await page.locator('.quick-btn-up').boundingBox()).width
ok(wAfter > wBefore * 1.1, `滚轮缩放生效（节点宽 ${Math.round(wBefore)} → ${Math.round(wAfter)}）`)
ok(Math.abs(btnWAfter - btnWBefore) < 1 && Math.abs(btnWAfter - 62) < 1, '方位按钮保持屏幕像素尺寸（不随缩放变形）')
const avBox = await nodeOf(S2.id).boundingBox()
const upBox = await page.locator('.quick-btn-up').boundingBox()
ok(upBox.y + upBox.height <= avBox.y + 1, `缩放后方位按钮仍在头像正上方且不遮挡头像（按钮底 ${Math.round(upBox.y + upBox.height)} ≤ 头像顶 ${Math.round(avBox.y)}）`)
await blankClick()
ok(await page.locator('.quick-layer').count() === 0 && await page.locator('.quick-selected-ring').count() === 0, '点空白处取消选中（按钮/高亮消失）')

// ===== 9) 系统设置里的开关（第二处入口） =====
await api('PUT', '/settings/family-surname', { tree_quick_add: false })
await page.goto(BASE + '/settings', { waitUntil: 'networkidle' })
await page.waitForTimeout(1500)
const settingsItem = page.locator('.el-form-item:has(.el-form-item__label:text-is("方位快捷添加"))')
ok(await settingsItem.count() === 1, '系统设置 → 家族信息：有「方位快捷添加」开关')
ok(!(await settingsItem.locator('.el-switch').first().evaluate(el => el.classList.contains('is-checked'))), '系统设置开关回显：当前关')
await settingsItem.locator('.el-switch').click()
await sleep(300)
await shot('tree-quick-add-07-settings-switch.png')
await page.locator('button:has-text("保存家族设置")').click()
await sleep(2000)
ok((await api('GET', '/settings/family-surname')).tree_quick_add === true, '系统设置保存 → tree_quick_add=1 落库')
await page.goto(BASE + '/tree', { waitUntil: 'networkidle' })
await page.waitForTimeout(2200)
ok(await page.locator('.quick-toggle .el-switch').first().evaluate(el => el.classList.contains('is-checked')), '返回宝塔式：工具栏开关同步为开')
await closeDialogs()

// ===== 10) 触屏可点（Tap） =====
const touchCtx = await b.newContext({ viewport: { width: 1200, height: 900 }, hasTouch: true, isMobile: true })
await touchCtx.addInitScript(([t, u]) => {
  localStorage.setItem('token', t); localStorage.setItem('user', JSON.stringify(u))
  if (u && u.id) localStorage.setItem('zupu_sponsor_shown:u' + u.id, '1')
}, [loginData.token, loginData.user])
const tp = await touchCtx.newPage()
await tp.goto(BASE + '/tree', { waitUntil: 'networkidle' }); await tp.waitForTimeout(2200)
await tp.fill('.toolbar input[placeholder="搜索姓名/字号"]', '快测次子')
await tp.click('.toolbar button:has-text("定位")'); await tp.waitForTimeout(700)
await tp.locator(`.node-group[data-mid="${S2.id}"] > g.node`).first().tap()
await tp.waitForTimeout(600)
ok(await tp.locator('.quick-layer').count() === 1, '触屏：轻点头像进入选中态')
await tp.locator('.quick-btn-down').tap(); await tp.waitForTimeout(300)
ok(await tp.locator('.quick-btn-daughter').count() === 1, '触屏：轻点「＋子女」展开儿子/女儿')
await tp.locator('.quick-btn-daughter').tap(); await tp.waitForTimeout(700)
ok(await tp.locator('.el-dialog:visible').count() === 1, '触屏：轻点「＋女儿」打开新增弹窗')
await tp.keyboard.press('Escape'); await tp.waitForTimeout(400)
await tp.locator(`.node-group[data-mid="${S2.id}"] > g.node`).first().tap(); await tp.waitForTimeout(500)
ok(await tp.locator('.el-dialog:visible').count() === 1, '触屏：再次轻点头像打开现有资料卡')
await touchCtx.close()

// ===== 11) 关回开关：行为恢复原样 =====
await closeDialogs()
await page.locator('.quick-toggle .el-switch').click()
await sleep(900)
ok((await api('GET', '/settings/family-surname')).tree_quick_add === false, '工具栏开关关闭 → tree_quick_add=0')
await closeDialogs()
await searchLocate('快测次子')
await nodeOf(S2.id).click(); await sleep(500)
ok(await dialogs().count() === 1 && await page.locator('.quick-layer').count() === 0, '关回后：点节点直接打开资料卡，不再出现方位按钮')
await closeDialogs()

ok(pageErrors.length === 0, '浏览器无 JS 报错' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''))

// ===== 清理 =====
await b.close()
await api('PUT', '/settings/family-surname', { tree_quick_add: false })
const removed = await cleanupTestMembers()
console.log('清理测试成员', removed, '个')
console.log(fail.length ? `\n=== 有失败项：${fail.length} ===\n` + fail.join('\n') : '\n=== 全部通过 ===')
process.exit(fail.length ? 1 : 0)
