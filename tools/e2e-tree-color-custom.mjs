#!/usr/bin/env node
// 世系图颜色「自定义…」取色板 e2e（真浏览器）：
//   设置页预设后出现「自定义…」→ 取色板（色相/饱和度/HEX 输入/预设色）→ 选自定义色 → 即时预览 → 保存
//   → 4 视图（宝塔/纯文字/垂吊/垂丝）节点/文字/图例跟着变 + 已逝自动暗色 + 描边自动推导
//   → 刷新保持 → 回显当前自定义 HEX → 非法输入被拦 → 切回预设恢复 → 世代分层图不动 → PDF 页数不变
// 用法：BASE=http://127.0.0.1:19505 USER_NAME=e2etest PASS=xxxx node tools/e2e-tree-color-custom.mjs
// 依赖：playwright（/vol1/@appshare/dsh/tools/node_modules/playwright）、Chromium、gs
// 说明：只连测试库；测试成员姓名统一含「快测配色」，开始/结束自动清理，并把颜色恢复默认。
import { chromium } from '/vol1/@appshare/dsh/tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  TREE_COLOR_DEFAULTS, TREE_COLOR_PRESETS, normalizeHexColor,
  deriveDeadColor, deriveStrokeColor, deriveTextColor, deriveDeadTextColor, contrastOnWhite
} from '../frontend/src/utils/treePalette.js'

const CHROME = process.env.CHROME || '/vol1/@appshare/dsh/dsh_home/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
const BASE = process.env.BASE || 'http://127.0.0.1:19505'
const USER = process.env.USER_NAME || 'e2etest'
const PASS = process.env.PASS || ''
const SHOTS = process.env.SHOT_DIR || '/vol1/1000/开发/zupu/docs/screenshots'
const OUT = process.env.OUT_DIR || '/vol1/@appshare/dsh/buildtmp/zupu-color'
if (!PASS) { console.error('缺少 PASS 环境变量'); process.exit(1) }
fs.mkdirSync(SHOTS, { recursive: true })
fs.mkdirSync(OUT, { recursive: true })

const fail = []
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail.push(msg) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const rgb = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`

// 默认色（改前）
const DEF = {
  sonAlive: TREE_COLOR_DEFAULTS.male, sonDead: '#d9cbb6', sonStroke: '#8c5a3c',
  daughterAlive: TREE_COLOR_DEFAULTS.female, daughterDead: '#e2cbd2', daughterStroke: '#c18490',
  spouseFill: '#f5efe0', spouseStroke: '#c4a080', badgeFill: '#6f6251',
  sonTextAlive: '#3a3226', sonTextDead: '#7a6a52',
  daughterTextAlive: deriveTextColor(TREE_COLOR_DEFAULTS.female),
  daughterTextDead: deriveDeadTextColor(TREE_COLOR_DEFAULTS.female)
}
// 自定义测试色：女儿 #a0c4ff；已逝/描边/文字色全部由主色自动推导（与产品代码同一函数，防写死）
const CUSTOM = '#a0c4ff'
const C = {
  fill: CUSTOM, dead: deriveDeadColor(CUSTOM), stroke: deriveStrokeColor(CUSTOM),
  text: deriveTextColor(CUSTOM), deadText: deriveDeadTextColor(CUSTOM)
}

let login = await (await fetch(BASE + '/api/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: USER, password: PASS })
})).json()
if (!login.token) { console.error('登录失败', JSON.stringify(login).slice(0, 300)); process.exit(1) }
if (login.user && login.user.need_change_pw) {
  const NEWPASS = PASS + 'x'
  const r = await fetch(BASE + '/api/auth/change-password', {
    method: 'POST', headers: { Authorization: 'Bearer ' + login.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ old_password: PASS, new_password: NEWPASS })
  })
  if (!r.ok) { console.error('改密失败', r.status, await r.text()); process.exit(1) }
  login = await (await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: NEWPASS })
  })).json()
}
const H = { Authorization: 'Bearer ' + login.token, 'Content-Type': 'application/json' }
async function api(method, p, body) {
  const r = await fetch(BASE + '/api' + p, { method, headers: H, body: body !== undefined ? JSON.stringify(body) : undefined })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status()} ${JSON.stringify(d).slice(0, 240)}`)
  return d
}
async function cleanup() {
  const list = await api('GET', '/members/with-spouses')
  const ids = (list || []).filter(m => String(m.name || '').includes('快测配色')).map(m => m.id).sort((a, b) => b - a)
  for (const id of ids) { try { await api('DELETE', '/members/' + id) } catch (e) { /* ignore */ } }
  return ids.length
}
const addMember = async (fields) => {
  const payload = { surname: '李', record_type: '内纪', clan_type: '本生', gender: 1, generation: 1, ...fields }
  payload.name = (payload.surname || '') + (payload.given_name || '')
  return api('POST', '/members', payload)
}

console.log('清理旧测试成员', await cleanup(), '个')
await api('PUT', '/settings/family-surname', { tree_male_color: '', tree_female_color: '', tree_quick_add: false })

const G = await addMember({ given_name: '快测配色父', generation: 1, gender: 1 })
const S1 = await addMember({ given_name: '快测配色子', generation: 2, gender: 1, father_id: G.id, rank: '行一' })
const D1 = await addMember({ given_name: '快测配色女', generation: 2, gender: 2, father_id: G.id, rank: '行二' })
const S2 = await addMember({ given_name: '快测配色亡子', generation: 2, gender: 1, father_id: G.id, rank: '行三', death_gregorian: '1950-01-01' })
const D2 = await addMember({ given_name: '快测配色亡女', generation: 2, gender: 2, father_id: G.id, rank: '行四', death_gregorian: '已逝' })
await api('POST', '/spouses', { member_id: D1.id, surname: '王', given_name: '快测配色婿', type: '正配', sort_order: 1, marital_status: '在婚', son_in_law_type: '入赘' })
await api('POST', '/spouses', { member_id: S2.id, surname: '赵', given_name: '快测配色媳', type: '正配', sort_order: 1, marital_status: '丧偶' })
const ids = { G: G.id, S1: S1.id, D1: D1.id, S2: S2.id, D2: D2.id }
console.log('测试数据：', JSON.stringify(ids))

// ===== 0) 默认/接口校验 =====
const settings0 = await api('GET', '/settings/family-surname')
ok(settings0.tree_male_color === DEF.sonAlive && settings0.tree_female_color === DEF.daughterAlive,
  `老库/默认设置：男 ${settings0.tree_male_color} / 女 ${settings0.tree_female_color}（= 改前色）`)
{
  // 后端校验：非法颜色被拒（400），当前值不变；空串回落默认
  const bad1 = await fetch(BASE + '/api/settings/family-surname', {
    method: 'PUT', headers: H, body: JSON.stringify({ tree_female_color: 'blue' })
  })
  const bad2 = await fetch(BASE + '/api/settings/family-surname', {
    method: 'PUT', headers: H, body: JSON.stringify({ tree_female_color: '#12345' })
  })
  const after = await api('GET', '/settings/family-surname')
  ok(bad1.status === 400 && bad2.status === 400, `后端校验：非法颜色（blue / #12345）被拒（${bad1.status} / ${bad2.status}）`)
  ok(after.tree_female_color === DEF.daughterAlive, `非法保存失败后设置保持默认（${after.tree_female_color}）`)
}
ok(normalizeHexColor(CUSTOM) === CUSTOM && contrastOnWhite(C.text) >= 4.5 && contrastOnWhite(C.deadText) >= 4.5,
  `自定义色 ${CUSTOM} 推导：已逝 ${C.dead} / 描边 ${C.stroke} / 纯文字 ${C.text}(对比 ${contrastOnWhite(C.text).toFixed(2)}) / 已逝文字 ${C.deadText}(对比 ${contrastOnWhite(C.deadText).toFixed(2)})`)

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
page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) pageErrors.push('[console] ' + m.text().slice(0, 200)) })

const dialogs = () => page.locator('.el-dialog:visible')
async function closeDialogs() {
  for (let i = 0; i < 5; i++) {
    if (!(await dialogs().count()) && !(await page.locator('.el-message-box:visible').count())) return
    await page.keyboard.press('Escape'); await sleep(250)
  }
}
async function shot(name) { await page.screenshot({ path: `${SHOTS}/${name}` }) }
async function gotoView(v) {
  await page.goto(BASE + v.path, { waitUntil: 'networkidle' })
  await page.waitForTimeout(1900)
  await closeDialogs()
  if (v.key === 'susi') {
    const cb = page.locator('.toolbar .el-checkbox:has-text("显示女儿")').first()
    if (await cb.count() && !(await cb.locator('input').isChecked())) {
      await cb.click(); await page.waitForTimeout(900)
    }
  }
}
const VIEWS = [
  { key: 'tree', path: '/tree', label: '宝塔式' },
  { key: 'text', path: '/texttree', label: '纯文字连线' },
  { key: 'sutree', path: '/sutree', label: '苏式垂吊图' },
  { key: 'susi', path: '/susi', label: '苏式垂丝图' }
]

// 每个视图：读某成员节点的底色/描边/卒标 + 图例男女色块（与 e2e-tree-color-settings 同口径）
async function readView(v) {
  return await page.evaluate(({ key, ids }) => {
    const q = (sel) => document.querySelector(sel)
    const out = { nodes: {}, legend: null }
    const nodeSel = (id) => key === 'tree' ? `.node-group[data-mid="${id}"]`
      : key === 'text' ? `.t-node[data-mid="${id}"]`
        : `.s-node-group[data-mid="${id}"]`
    const mainEl = (id) => {
      const g = q(nodeSel(id))
      if (!g) return null
      if (key === 'tree') {
        const nodes = [...g.children].filter(x => x.classList && x.classList.contains('node'))
        return { g, own: nodes[0], rect: nodes[0]?.querySelector(':scope > rect'), spouseRects: nodes.slice(1).map(sg => sg.querySelector(':scope > rect')) }
      }
      if (key === 'text') {
        return { g, own: g, nm: g.querySelector(':scope > text.nm'), spouseRects: [] }
      }
      const own = g.querySelector('.s-node')
      const rect = own?.querySelector('rect.s-node-box')
      return { g, own, rect, spouseRects: own ? [...own.querySelectorAll(':scope > rect')].filter(r => r !== rect && !r.classList.contains('quick-selected-ring')) : [] }
    }
    for (const [name, id] of Object.entries(ids)) {
      const m = mainEl(id)
      if (!m) { out.nodes[name] = null; continue }
      const badge = m.g.querySelector('.node-dead-badge')
      const badgeRect = badge?.querySelector('rect')
      const badgeInfo = {
        badge: !!badge, badgeFill: badgeRect ? getComputedStyle(badgeRect).fill : null,
        badgeText: badge?.querySelector('text')?.textContent || '',
        text: (m.g.textContent || '').replace(/\s+/g, '')
      }
      if (key === 'text') {
        if (!m.nm) { out.nodes[name] = null; continue }
        const cs = getComputedStyle(m.nm)
        out.nodes[name] = {
          fill: cs.fill, stroke: 'none',
          fillAttr: m.nm.getAttribute('fill'), strokeAttr: null,
          textMode: true,
          boxCount: m.g.querySelectorAll('rect.t-node-box').length,
          bg: getComputedStyle(m.g).backgroundColor,
          ...badgeInfo
        }
        continue
      }
      if (!m.rect) { out.nodes[name] = null; continue }
      const cs = getComputedStyle(m.rect)
      out.nodes[name] = {
        fill: cs.fill, stroke: cs.stroke,
        fillAttr: m.rect.getAttribute('fill'), strokeAttr: m.rect.getAttribute('stroke'),
        ...badgeInfo,
        spouseFills: m.spouseRects.map(r => getComputedStyle(r).fill),
        spouseStrokes: m.spouseRects.map(r => getComputedStyle(r).stroke)
      }
    }
    const lg = q('.tree-legend')
    if (lg) {
      out.legend = {
        sw: [...lg.querySelectorAll('.lg-swatch')].map(s => ({ bg: getComputedStyle(s).backgroundColor, border: getComputedStyle(s).borderColor, text: s.textContent })),
        texts: [...lg.querySelectorAll('.lg-text')].map(t => ({ color: getComputedStyle(t).color, text: t.textContent })),
        text: lg.innerText.replace(/\s+/g, ' ').trim()
      }
    }
    return out
  }, { key: v.key, ids })
}

const pdfPages = (file) => {
  try {
    const out = execFileSync('gs', ['-q', '-dNODISPLAY', '-dNOSAFER', '-c', `(${file}) (r) file runpdfbegin pdfpagecount = quit`], { encoding: 'utf8' })
    return parseInt(out.trim(), 10)
  } catch (e) { return -1 }
}
// 纯文字连线「打印 PDF」：返回页数 + 弹出窗口里的姓名文字色（验证自定义文字色进了打印稿）
async function textPrintPdf(tag) {
  await page.locator('.toolbar .el-dropdown > button, .toolbar .el-dropdown button').first().click()
  await sleep(250)
  const item = page.locator('.el-dropdown-menu__item').filter({ hasText: 'PDF（打印用）' }).first()
  const popupPromise = page.waitForEvent('popup', { timeout: 15000 })
  await item.click()
  const popup = await popupPromise
  await popup.waitForLoadState('domcontentloaded')
  await popup.waitForTimeout(400)
  const info = await popup.evaluate(() => {
    const svg = document.querySelector('svg')
    return {
      hasSvg: !!svg,
      nmFills: [...new Set([...(svg ? svg.querySelectorAll('text.nm') : [])].map(t => t.getAttribute('fill')).filter(Boolean))],
      boxCount: svg ? svg.querySelectorAll('rect.t-node-box').length : -1,
      badges: svg ? svg.querySelectorAll('.node-dead-badge').length : 0
    }
  })
  const pdfPath = path.join(OUT, `custom-color-print-${tag}.pdf`)
  await popup.pdf({ path: pdfPath, printBackground: true })
  info.pages = pdfPages(pdfPath)
  info.size = fs.statSync(pdfPath).size
  await popup.close()
  await sleep(250)
  return info
}

// ===== 1) 默认配色下先记一条 PDF 页数基线（纯文字连线打印 PDF） =====
await gotoView(VIEWS[1])
const pdfBefore = await textPrintPdf('before')
ok(pdfBefore.hasSvg && pdfBefore.pages > 0, `默认配色：纯文字连线打印 PDF 可渲染（${pdfBefore.pages} 页 · ${pdfBefore.size} B）`)
ok(pdfBefore.boxCount === 0 && pdfBefore.badges === 2, '默认配色：打印 PDF 无姓名底色块、2 个卒标')

// 世代分层图基线（改色前后必须完全一致）
async function genSnapshot() {
  await page.goto(BASE + '/gentree', { waitUntil: 'networkidle' })
  await page.waitForTimeout(1900)
  await closeDialogs()
  return await page.evaluate((ids) => {
    const nodes = [...document.querySelectorAll('.p-node')].map(g => {
      const circles = [...g.querySelectorAll(':scope > circle')].map(c => ({ fill: c.getAttribute('fill'), stroke: c.getAttribute('stroke') }))
      return { mid: g.getAttribute('data-real-mid'), circles, text: (g.textContent || '').replace(/\s+/g, '') }
    }).sort((a, b) => String(a.mid).padStart(8, '0').localeCompare(String(b.mid).padStart(8, '0')) || a.text.localeCompare(b.text))
    const circles = [...document.querySelectorAll('.gen-svg circle')].map(c => `${c.getAttribute('fill')}|${c.getAttribute('stroke')}`)
    return {
      nodes, legend: !!document.querySelector('.tree-legend'),
      circleStyles: [...new Set(circles)].sort(),
      testNodes: Object.fromEntries(Object.entries(ids).map(([k, id]) => {
        const g = document.querySelector(`.p-node[data-real-mid="${id}"]`)
        const c = g?.querySelector(':scope > circle')
        return [k, c ? { fill: c.getAttribute('fill'), stroke: c.getAttribute('stroke') } : null]
      }))
    }
  }, ids)
}
const genBefore = await genSnapshot()
ok(genBefore.nodes.length > 0 && !genBefore.legend && genBefore.testNodes.D1?.fill === '#8c2b1e', `世代分层图基线：${genBefore.nodes.length} 个节点，女儿=圈内女+原色，无新图例`)

// ===== 2) 设置页：预设后多出「自定义…」按钮 → 打开取色板 → 输入 HEX → 即时预览 =====
await page.goto(BASE + '/settings', { waitUntil: 'networkidle' })
await page.waitForTimeout(1800)
await closeDialogs()
const maleRow = page.locator('.tc-row', { hasText: '儿子颜色' }).first()
const femaleRow = page.locator('.tc-row', { hasText: '女儿颜色' }).first()
ok((await femaleRow.count()) === 1 && (await maleRow.count()) === 1, '系统设置 → 家族设置 有「儿子颜色」「女儿颜色」两行')
ok((await femaleRow.locator('.tc-chip').count()) === 5 && (await maleRow.locator('.tc-chip').count()) === 5, '原有 5 个预设色系保留（未替换）')
ok((await femaleRow.locator('.tc-custom-btn').innerText()).includes('自定义…') && (await maleRow.locator('.tc-custom-btn').innerText()).includes('自定义…'),
  '两行预设后都有「自定义…」按钮')
ok((await femaleRow.locator('.tc-chip.is-active').getAttribute('data-color')) === DEF.daughterAlive, `默认仍高亮「粉」(${DEF.daughterAlive})；自定义按钮不高亮`)
ok(!(await femaleRow.locator('.tc-custom-btn').evaluate(el => el.classList.contains('is-active'))), '当前=预设时自定义按钮不高亮')
await shot('tree-color-custom-01-settings-default.png')

// 点「自定义…」→ 弹取色板
await femaleRow.locator('.tc-custom-btn').click()
await page.waitForTimeout(500)
const panel = page.locator('.el-color-picker__panel:visible')
ok((await panel.count()) === 1, '点「自定义…」→ 弹出取色板（el-color-picker 面板）')
ok((await panel.locator('.el-color-hue-slider').count()) === 1 && (await panel.locator('.el-color-svpanel').count()) === 1,
  '取色板含色相条 + 饱和度/明度面板')
ok((await panel.locator('.el-color-predefine__color-selector').count()) === 5, '取色板带 5 个预设色块（与该性别预设一致）')
const panelInput = panel.locator('input').first()
ok((await panelInput.inputValue()).toLowerCase() === DEF.daughterAlive, `取色板 HEX 输入框回显当前女儿色 ${await panelInput.inputValue()}`)
await shot('tree-color-custom-02-picker-open.png')

// 输入任意自定义 HEX → 确定（不保存，先看即时预览）
await panelInput.fill(CUSTOM)
await page.waitForTimeout(250)
const confirmBtn = page.locator('.el-color-picker__panel:visible .el-color-picker-panel__footer button').last()
await confirmBtn.click()
await page.waitForTimeout(500)
ok((await page.locator('.el-color-picker__panel:visible').count()) === 0, '点「确定」后取色板收起')
ok((await femaleRow.locator('.tc-custom-btn').getAttribute('data-color')) === CUSTOM
  && (await femaleRow.locator('.tc-custom-btn').getAttribute('data-custom')) === '1'
  && (await femaleRow.locator('.tc-custom-btn').innerText()).includes('#A0C4FF')
  && (await femaleRow.locator('.tc-custom-btn').evaluate(el => el.classList.contains('is-active'))),
  `选定自定义色：按钮高亮并回显当前 HEX「${await femaleRow.locator('.tc-custom-btn').innerText()}」`)
ok((await femaleRow.locator('.tc-chip.is-active').count()) === 0, '自定义色不等于任何预设 → 预设色块都不高亮（自定义按钮高亮）')
{
  // 即时预览：女·在世/已逝 + 描边
  const pv = await page.evaluate(() => {
    const els = [...document.querySelectorAll('.tc-pv')]
    const pick = (t) => { const e = els.find(x => x.textContent.includes(t)); return e ? { bg: getComputedStyle(e).backgroundColor, border: getComputedStyle(e).borderColor } : null }
    return { alive: pick('女·在世'), dead: pick('女·已逝'), sonAlive: pick('子·在世') }
  })
  ok(pv.alive?.bg === rgb(C.fill) && pv.alive?.border === rgb(C.stroke), `设置页即时预览：女·在世=${pv.alive?.bg} / 描边=${pv.alive?.border}（自动推导）`)
  ok(pv.dead?.bg === rgb(C.dead) && pv.dead?.border === rgb(C.stroke), `设置页即时预览：女·已逝=${pv.dead?.bg}（主色自动压暗）/ 描边=${pv.dead?.border}`)
  ok(pv.sonAlive?.bg === rgb(DEF.sonAlive) && pv.sonAlive?.border === rgb(DEF.sonStroke), '只改女儿色：儿子预览不变')
}
await shot('tree-color-custom-03-selected-preview.png')

// 回显：再点开取色板，HEX 输入框应是刚才的自定义色
await femaleRow.locator('.tc-custom-btn').click()
await page.waitForTimeout(500)
ok((await page.locator('.el-color-picker__panel:visible input').first().inputValue()).toLowerCase() === CUSTOM,
  `重新打开取色板：HEX 输入框回显当前自定义色 ${await page.locator('.el-color-picker__panel:visible input').first().inputValue()}`)
await shot('tree-color-custom-04-reopen-echo.png')
await page.keyboard.press('Escape'); await page.waitForTimeout(400)
if (await page.locator('.el-color-picker__panel:visible').count()) {
  await page.locator('.tc-preview').click(); await page.waitForTimeout(400)
}
ok((await page.locator('.el-color-picker__panel:visible').count()) === 0, '关闭取色板')

// ===== 3) 保存：持久化到 tree_female_color（#rrggbb） =====
await page.locator('button:has-text("保存家族设置")').click()
await page.waitForTimeout(3200)
await closeDialogs()
const settings1 = await api('GET', '/settings/family-surname')
ok(settings1.tree_female_color === CUSTOM, `保存后 settings.tree_female_color=${settings1.tree_female_color}`)
ok(settings1.tree_male_color === DEF.sonAlive, `保存后 settings.tree_male_color 仍=${settings1.tree_male_color}（男色未动）`)

// 刷新/重开设置页：回显自定义色与取色板位置
await page.goto(BASE + '/settings', { waitUntil: 'networkidle' })
await page.waitForTimeout(1800)
await closeDialogs()
const femaleRow2 = page.locator('.tc-row', { hasText: '女儿颜色' }).first()
ok((await femaleRow2.locator('.tc-custom-btn').getAttribute('data-custom')) === '1'
  && (await femaleRow2.locator('.tc-custom-btn').innerText()).includes('#A0C4FF')
  && (await femaleRow2.locator('.tc-chip.is-active').count()) === 0,
  `刷新后设置页回显自定义色「${await femaleRow2.locator('.tc-custom-btn').innerText()}」且预设不高亮`)
await femaleRow2.locator('.tc-custom-btn').click()
await page.waitForTimeout(500)
const echoInput = page.locator('.el-color-picker__panel:visible input').first()
const echoVal = (await echoInput.inputValue()).toLowerCase()
ok(echoVal === CUSTOM, `刷新后取色板回显当前自定义色 ${echoVal}`)
// 消掉「预设命中」测试：先在取色板里点预设蓝 → 预设高亮；再改回自定义色
await page.locator('.el-color-picker__panel:visible .el-color-predefine__color-selector[aria-label*="#dde7fa"]').first().click()
await page.waitForTimeout(250)
await page.locator('.el-color-picker__panel:visible .el-color-picker-panel__footer button').last().click()
await page.waitForTimeout(400)
ok((await femaleRow2.locator('.tc-chip.is-active').count()) === 1
  && (await femaleRow2.locator('.tc-chip.is-active').getAttribute('data-color')) === '#dde7fa'
  && (await femaleRow2.locator('.tc-custom-btn').getAttribute('data-custom')) === '0'
  && (await femaleRow2.locator('.tc-custom-btn').innerText()).includes('自定义…'),
  '取色板里选到与预设相同的颜色 → 按预设高亮（蓝），自定义按钮不高亮')
await femaleRow2.locator('.tc-custom-btn').click()
await page.waitForTimeout(400)
await page.locator('.el-color-picker__panel:visible input').first().fill(CUSTOM)
await page.waitForTimeout(200)
await page.locator('.el-color-picker__panel:visible .el-color-picker-panel__footer button').last().click()
await page.waitForTimeout(400)
ok((await femaleRow2.locator('.tc-custom-btn').getAttribute('data-custom')) === '1', '改回自定义色 #a0c4ff：自定义按钮重新高亮')

// 非法输入：乱填 → 确定被拦（提示 + 保留当前色）
await femaleRow2.locator('.tc-custom-btn').click()
await page.waitForTimeout(400)
await page.locator('.el-color-picker__panel:visible input').first().fill('乱填-not-a-color')
await page.waitForTimeout(200)
await page.locator('.el-color-picker__panel:visible .el-color-picker-panel__footer button').last().click()
await page.waitForTimeout(500)
const msgs = await page.locator('.el-message').allInnerTexts()
ok(msgs.some(t => t.includes('#rrggbb')) && (await femaleRow2.locator('.tc-custom-btn').getAttribute('data-color')) === CUSTOM && (await femaleRow2.locator('.tc-custom-btn').innerText()).includes('#A0C4FF'),
  `非法输入被拦：提示「${msgs.find(t => t.includes('#rrggbb')) || msgs.join('|')}」，当前自定义色保留 ${await femaleRow2.locator('.tc-custom-btn').innerText()}`)
await shot('tree-color-custom-05-invalid-input.png')
// 再保存一次（本地刚切过预设/自定义，确保提交的仍是合法 #a0c4ff）
await page.locator('button:has-text("保存家族设置")').click()
await page.waitForTimeout(3000)
await closeDialogs()
const settings1b = await api('GET', '/settings/family-surname')
ok(settings1b.tree_female_color === CUSTOM, `再次保存后设置仍为 ${settings1b.tree_female_color}`)

// ===== 4) 4 个视图：自定义色生效（已逝=自动暗色、描边=自动推导、图例跟着变） =====
let pdfAfter = null
for (const v of VIEWS) {
  await gotoView(v)
  const d = await readView(v)
  const n = d.nodes
  if (v.key === 'text') {
    ok(n.D1?.fill === rgb(C.text), `纯文字连线：女儿·活 文字 ${n.D1?.fill}（自定义色深色 ${C.text}）`)
    ok(n.D2?.fill === rgb(C.deadText) && n.D2?.badge, `纯文字连线：女儿·已逝 文字 ${n.D2?.fill}（同色相更暗 ${C.deadText}）+ 卒标`)
    ok(n.S1?.fill === rgb(DEF.sonTextAlive) && n.S2?.fill === rgb(DEF.sonTextDead), '纯文字连线：儿子活/逝仍为原深墨/灰')
    ok(d.legend && d.legend.texts[0]?.color === rgb(DEF.sonTextAlive) && d.legend.texts[1]?.color === rgb(C.text),
      `纯文字连线：图例「女」文字色跟着变（${d.legend?.texts?.[1]?.color}）`)
    ok(d.legend && d.legend.sw.length === 1 && d.legend.sw[0]?.text === '卒', '纯文字连线：已逝仍用卒角标（唯一色块）')
    // 打印 PDF：自定义文字色进了打印稿 + 页数与默认基线一致
    pdfAfter = await textPrintPdf('after')
    ok(pdfAfter.nmFills.includes(C.text) && pdfAfter.nmFills.includes(C.deadText) && pdfAfter.boxCount === 0 && pdfAfter.badges === 2,
      `纯文字连线打印 PDF 保留自定义文字色（${pdfAfter.nmFills.join(' ')}）/ 无底色块 / 2 卒标`)
    ok(pdfAfter.pages === pdfBefore.pages && pdfAfter.pages > 0, `PDF 页数不变：默认 ${pdfBefore.pages} 页 → 自定义色 ${pdfAfter.pages} 页`)
  } else {
    ok(n.D1?.fill === rgb(C.fill) && n.D1?.stroke === rgb(C.stroke), `${v.label}：女儿·活 ${n.D1?.fill} / 描边 ${n.D1?.stroke}（自动推导）`)
    ok(n.D2?.fill === rgb(C.dead) && n.D2?.stroke === rgb(C.stroke) && n.D2?.badge, `${v.label}：女儿·已逝 ${n.D2?.fill}（自定义色自动压暗）+ 描边 ${n.D2?.stroke} + 卒标`)
    ok(n.S1?.fill === rgb(DEF.sonAlive) && n.S1?.stroke === rgb(DEF.sonStroke) && n.S2?.fill === rgb(DEF.sonDead), `${v.label}：儿子活/逝仍为默认男色`)
    ok(d.legend && d.legend.sw[0]?.bg === rgb(DEF.sonAlive) && d.legend.sw[1]?.bg === rgb(C.fill) && d.legend.sw[1]?.border === rgb(C.stroke),
      `${v.label}：图例女儿色块跟着变（bg=${d.legend?.sw[1]?.bg} / border=${d.legend?.sw[1]?.border}）`)
    ok(d.legend && d.legend.sw[2]?.text === '卒' && d.legend.sw[2]?.bg === rgb(DEF.badgeFill), `${v.label}：已逝图例「卒」色块不变`)
  }
  if (v.key === 'tree' || v.key === 'sutree') {
    ok(n.D1?.spouseFills?.[0] === rgb(DEF.spouseFill) && n.D1?.spouseStrokes?.[0] === rgb(DEF.spouseStroke), `${v.label}：女儿配偶框仍浅米色`)
  }
  await shot(`tree-color-custom-${v.key}.png`)
  // 刷新后保持
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(1200)
  if (v.key === 'susi') {
    const cb = page.locator('.toolbar .el-checkbox:has-text("显示女儿")').first()
    if (await cb.count() && !(await cb.locator('input').isChecked())) { await cb.click(); await page.waitForTimeout(900) }
  }
  const d2 = await readView(v)
  if (v.key === 'text') {
    ok(d2.nodes.D1?.fill === rgb(C.text) && d2.nodes.D2?.fill === rgb(C.deadText), '纯文字连线：刷新后自定义女儿文字色/已逝色保持')
  } else {
    ok(d2.nodes.D1?.fill === rgb(C.fill) && d2.nodes.D2?.fill === rgb(C.dead), `${v.label}：刷新后自定义女儿色/已逝色保持`)
  }
}

// ===== 5) 世代分层图：改色前后逐项一致（不参与自定义配色） =====
const genAfter = await genSnapshot()
ok(JSON.stringify(genBefore.nodes) === JSON.stringify(genAfter.nodes), '世代分层图：改色前后节点颜色/文字逐项一致（未套自定义配色）')
ok(JSON.stringify(genBefore.circleStyles) === JSON.stringify(genAfter.circleStyles), `世代分层图：圆圈色集合完全一致（${genAfter.circleStyles.join(' ')}）`)
ok(genBefore.legend === genAfter.legend && !genAfter.legend, '世代分层图：没有新增配色图例')

// ===== 6) 切回预设（取色板里点「粉」）→ 恢复默认色 =====
await page.goto(BASE + '/settings', { waitUntil: 'networkidle' })
await page.waitForTimeout(1800)
await closeDialogs()
const femaleRow3 = page.locator('.tc-row', { hasText: '女儿颜色' }).first()
await femaleRow3.locator('.tc-custom-btn').click()
await page.waitForTimeout(400)
await page.locator('.el-color-picker__panel:visible .el-color-predefine__color-selector[aria-label*="#f6dce2"]').first().click()
await page.waitForTimeout(250)
await page.locator('.el-color-picker__panel:visible .el-color-picker-panel__footer button').last().click()
await page.waitForTimeout(400)
ok((await femaleRow3.locator('.tc-chip.is-active').count()) === 1
  && (await femaleRow3.locator('.tc-chip.is-active').getAttribute('data-color')) === DEF.daughterAlive
  && (await femaleRow3.locator('.tc-custom-btn').getAttribute('data-custom')) === '0'
  && (await femaleRow3.locator('.tc-custom-btn').innerText()).includes('自定义…'),
  '切回预设「粉」：预设高亮恢复、自定义按钮回「自定义…」不高亮')
await shot('tree-color-custom-06-back-to-default.png')
await page.locator('button:has-text("保存家族设置")').click()
await page.waitForTimeout(3000)
await closeDialogs()
const settings2 = await api('GET', '/settings/family-surname')
ok(settings2.tree_female_color === DEF.daughterAlive && settings2.tree_male_color === DEF.sonAlive,
  `改回默认后：男 ${settings2.tree_male_color} / 女 ${settings2.tree_female_color}`)
for (const v of VIEWS) {
  await gotoView(v)
  const d = await readView(v)
  if (v.key === 'text') {
    ok(d.nodes.D1?.fill === rgb(DEF.daughterTextAlive) && d.nodes.D2?.fill === rgb(DEF.daughterTextDead),
      `纯文字连线：改回默认后女儿文字色恢复 ${d.nodes.D1?.fill} / ${d.nodes.D2?.fill}`)
  } else {
    ok(d.nodes.D1?.fill === rgb(DEF.daughterAlive) && d.nodes.D2?.fill === rgb(DEF.daughterDead),
      `${v.label}：改回默认后女儿色恢复 ${d.nodes.D1?.fill} / ${d.nodes.D2?.fill}`)
  }
}

ok(pageErrors.length === 0, '浏览器无 JS 报错' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''))

// 收尾
await b.close()
await api('PUT', '/settings/family-surname', { tree_male_color: '', tree_female_color: '', tree_quick_add: false })
console.log('清理测试成员', await cleanup(), '个')
fs.writeFileSync(path.join(OUT, 'e2e-tree-color-custom.json'), JSON.stringify({ ok: fail.length === 0, fail }, null, 2))
console.log(fail.length ? `\n=== 有失败项：${fail.length} ===\n` + fail.join('\n') : '\n=== 全部通过 ===')
process.exit(fail.length ? 1 : 0)
