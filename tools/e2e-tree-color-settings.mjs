#!/usr/bin/env node
// 世系图节点颜色设置（设置页改色 → 宝塔式/纯文字/垂吊/垂丝 4 视图 + 图例跟着变；已逝=主色暗色；刷新保持；世代分层图不变）
// 用法：BASE=http://127.0.0.1:19501 USER_NAME=e2etest PASS=xxxx node tools/e2e-tree-color-settings.mjs
// 依赖：playwright（/vol1/@appshare/dsh/tools/node_modules/playwright）+ Chromium
// 说明：只连测试库；测试成员姓名统一含「快测配色」，开始/结束自动清理，并把颜色恢复默认。
import { chromium } from '/vol1/@appshare/dsh/tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'
import path from 'node:path'

const CHROME = process.env.CHROME || '/vol1/@appshare/dsh/dsh_home/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
const BASE = process.env.BASE || 'http://127.0.0.1:19501'
const USER = process.env.USER_NAME || 'e2etest'
const PASS = process.env.PASS || ''
const SHOTS = process.env.SHOT_DIR || '/vol1/1000/开发/zupu/docs/screenshots'
if (!PASS) { console.error('缺少 PASS 环境变量'); process.exit(1) }
fs.mkdirSync(SHOTS, { recursive: true })

const fail = []
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail.push(msg) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const rgb = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`

// 默认色（改前）与女儿改蓝后的期望色（蓝 = 预设 #dde7fa；已逝/描边由 treePalette 自动推导）
const DEF = {
  sonAlive: '#e8d5b8', sonDead: '#d9cbb6', sonStroke: '#8c5a3c',
  daughterAlive: '#f6dce2', daughterDead: '#e2cbd2', daughterStroke: '#c18490',
  spouseFill: '#f5efe0', spouseStroke: '#c4a080', badgeFill: '#6f6251',
  // 纯文字连线：不加底色，只改文字色（儿子沿用 NAME_INK；女儿 = 主色推导的深色，已逝更暗）
  sonTextAlive: '#3a3226', sonTextDead: '#7a6a52',
  daughterTextAlive: '#94354b', daughterTextDead: '#783242'
}
const BLUE = {
  fill: '#dde7fa', dead: '#c5d3ee', stroke: '#7c99d1',
  text: '#2a54a4', deadText: '#2a4985'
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

// 每个视图：读某成员节点的底色/描边/卒标 + 图例男女色块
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
        // 纯文字连线：无 rect.t-node-box，姓名颜色在 text.nm 上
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
          bgRects: [...m.g.querySelectorAll('rect')].filter(r => !r.closest('.node-dead-badge')).map(r => ({ fill: getComputedStyle(r).fill, stroke: getComputedStyle(r).stroke })),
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

const VIEWS = [
  { key: 'tree', path: '/tree', label: '宝塔式' },
  { key: 'text', path: '/texttree', label: '纯文字连线' },
  { key: 'sutree', path: '/sutree', label: '苏式垂吊图' },
  { key: 'susi', path: '/susi', label: '苏式垂丝图' }
]

// ===== 1) 改色前：默认色与改前一致（老库没写这两个键 → 默认值） =====
const settings0 = await api('GET', '/settings/family-surname')
ok(settings0.tree_male_color === DEF.sonAlive && settings0.tree_female_color === DEF.daughterAlive, `老库/默认设置：男 ${settings0.tree_male_color} / 女 ${settings0.tree_female_color}（= 改前色）`)
for (const v of VIEWS) {
  await gotoView(v)
  const d = await readView(v)
  const n = d.nodes
  if (v.key === 'text') {
    ok(n.S1?.fill === rgb(DEF.sonTextAlive) && !n.S1?.badge, `纯文字连线：男·活 文字 ${n.S1?.fill}（原深墨）/ 无卒标`)
    ok(n.D1?.fill === rgb(DEF.daughterTextAlive) && !n.D1?.badge, `纯文字连线：女·活 文字 ${n.D1?.fill}（女儿色系深色）`)
    ok(n.S2?.fill === rgb(DEF.sonTextDead) && n.S2?.badge, `纯文字连线：男·已逝 文字 ${n.S2?.fill}（灰）+ 卒标`)
    ok(n.D2?.fill === rgb(DEF.daughterTextDead) && n.D2?.badge, `纯文字连线：女·已逝 文字 ${n.D2?.fill}（比在世更暗）+ 卒标`)
    ok(['S1', 'D1', 'S2', 'D2'].every(k => n[k]?.boxCount === 0 && n[k]?.bg === 'rgba(0, 0, 0, 0)' && n[k]?.bgRects?.every(r => r.fill === 'rgba(0, 0, 0, 0)' && r.stroke === 'none')), '纯文字连线：姓名无底色/描边（节点背景透明，非卒标矩形均透明）')
    ok(d.legend && d.legend.texts[0]?.color === rgb(DEF.sonTextAlive) && d.legend.texts[1]?.color === rgb(DEF.daughterTextAlive), `纯文字连线：图例用文字颜色（${d.legend?.texts?.map(t => t.color).join(' / ')}）`)
    ok(d.legend && d.legend.sw.length === 1 && d.legend.sw[0]?.bg === rgb(DEF.badgeFill) && d.legend.sw[0]?.text === '卒', '纯文字连线：图例「已逝」用卒角标')
    continue
  }
  ok(n.S1?.fill === rgb(DEF.sonAlive) && n.S1?.stroke === rgb(DEF.sonStroke) && !n.S1?.badge, `${v.label}：男·活 默认 ${n.S1?.fill} / ${n.S1?.stroke} / 无卒标`)
  ok(n.D1?.fill === rgb(DEF.daughterAlive) && n.D1?.stroke === rgb(DEF.daughterStroke) && !n.D1?.badge, `${v.label}：女·活 默认 ${n.D1?.fill} / ${n.D1?.stroke}`)
  ok(n.S2?.fill === rgb(DEF.sonDead) && n.S2?.badge, `${v.label}：男·已逝 默认 ${n.S2?.fill} + 卒标`)
  ok(n.D2?.fill === rgb(DEF.daughterDead) && n.D2?.stroke === rgb(DEF.daughterStroke) && n.D2?.badge, `${v.label}：女·已逝 默认 ${n.D2?.fill} + 仍女描边 + 卒标`)
  ok(d.legend && d.legend.sw[0]?.bg === rgb(DEF.sonAlive) && d.legend.sw[1]?.bg === rgb(DEF.daughterAlive), `${v.label}：图例默认色块正确`)
}
// 女儿配偶框不随女儿染色（改色前）
{
  await gotoView(VIEWS[0])
  const d = await readView(VIEWS[0])
  ok(d.nodes.D1?.spouseFills?.[0] === rgb(DEF.spouseFill) && d.nodes.D1?.spouseStrokes?.[0] === rgb(DEF.spouseStroke), '宝塔式：女儿配偶框保持浅米色（不随女儿色）')
}

// ===== 2) 世代分层图基线（改色前后必须完全一致；它自带「女」标记，不套配色） =====
async function genSnapshot() {
  await page.goto(BASE + '/gentree', { waitUntil: 'networkidle' })
  await page.waitForTimeout(1900)
  await closeDialogs()
  return await page.evaluate((ids) => {
    const nodes = [...document.querySelectorAll('.p-node')].map(g => {
      const circles = [...g.querySelectorAll(':scope > circle')].map(c => ({ fill: c.getAttribute('fill'), stroke: c.getAttribute('stroke') }))
      return {
        mid: g.getAttribute('data-real-mid'),
        circles,
        text: (g.textContent || '').replace(/\s+/g, '')
      }
    }).sort((a, b) => String(a.mid).padStart(8, '0').localeCompare(String(b.mid).padStart(8, '0')) || a.text.localeCompare(b.text))
    const circles = [...document.querySelectorAll('.gen-svg circle')].map(c => `${c.getAttribute('fill')}|${c.getAttribute('stroke')}`)
    return {
      nodes,
      legend: !!document.querySelector('.tree-legend'),
      circleStyles: [...new Set(circles)].sort(),
      testNodes: Object.fromEntries(Object.entries(ids).map(([k, id]) => {
        const g = document.querySelector(`.p-node[data-real-mid="${id}"]`)
        const c = g?.querySelector(':scope > circle')
        return [k, c ? { fill: c.getAttribute('fill'), stroke: c.getAttribute('stroke'), text: (g.textContent || '').replace(/\s+/g, '') } : null]
      }))
    }
  }, ids)
}
const genBefore = await genSnapshot()
ok(genBefore.nodes.length > 0 && !genBefore.legend, `世代分层图：${genBefore.nodes.length} 个节点，无新配色图例（自带「女」标记）`)
ok(genBefore.testNodes.D1?.fill === '#8c2b1e' && genBefore.testNodes.D1?.text.includes('女'), `世代分层图：女儿=圈内「女」+ 原色 ${genBefore.testNodes.D1?.fill}`)
ok(genBefore.testNodes.S1?.fill === '#fffdf6' && genBefore.testNodes.S2?.fill === '#fffdf6' && genBefore.testNodes.D2?.fill === '#8c2b1e', '世代分层图：男=原色空心圈 / 女=原色实心圈（不按生死变色）')
await page.goto(BASE + '/tree', { waitUntil: 'networkidle' }); await page.waitForTimeout(1200)

// ===== 3) 设置页把女儿色从粉换成蓝（点色块 → 保存 → 页面刷新） =====
await page.goto(BASE + '/settings', { waitUntil: 'networkidle' })
await page.waitForTimeout(1800)
await closeDialogs()
const daughterRow = page.locator('.tc-row', { hasText: '女儿颜色' }).first()
ok((await daughterRow.count()) === 1, '系统设置 → 家族设置 有「女儿颜色」可选色块')
const chips = await daughterRow.locator('.tc-chip').allInnerTexts()
ok(chips.join('/').includes('粉') && chips.join('/').includes('蓝') && chips.join('/').includes('青') && chips.join('/').includes('紫') && chips.join('/').includes('绿'), `女儿颜色预设色系：${chips.map(s => s.trim()).join(' / ')}`)
ok(chips.length >= 5, `预设数量 ${chips.length}（粉/青/蓝/紫/绿）`)
// 改色前预览色块（已逝=自动暗色）
const previewBefore = await page.evaluate(() => {
  const row = [...document.querySelectorAll('.tc-row')].find(r => r.textContent.includes('女儿颜色'))
  return row ? { chips: row.querySelectorAll('.tc-chip').length, active: row.querySelector('.tc-chip.is-active')?.getAttribute('data-color') || '' } : null
})
ok(previewBefore?.active === DEF.daughterAlive, `默认选中「粉」(${previewBefore?.active})`)
await daughterRow.locator('.tc-chip[data-color="#dde7fa"]').click()
await sleep(300)
ok(await daughterRow.locator('.tc-chip[data-color="#dde7fa"]').evaluate(el => el.classList.contains('is-active')), '点「蓝」色块 → 选中态切换')
// 预览里的女·已逝应立刻变成蓝色暗色
const pvDead = await page.evaluate(() => {
  const els = [...document.querySelectorAll('.tc-pv')]
  const e = els.find(x => x.textContent.includes('女·已逝'))
  return e ? { bg: getComputedStyle(e).backgroundColor, border: getComputedStyle(e).borderColor } : null
})
ok(pvDead?.bg === rgb(BLUE.dead) && pvDead?.border === rgb(BLUE.stroke), `设置页预览：女·已逝=${pvDead?.bg} / 描边=${pvDead?.border}（自动暗色）`)
await shot('tree-color-settings-01-female-blue.png')
// 保存（页面会 location.reload）
await page.locator('button:has-text("保存家族设置")').click()
await page.waitForTimeout(3200)
await closeDialogs()
const settings1 = await api('GET', '/settings/family-surname')
ok(settings1.tree_female_color === BLUE.fill, `保存后 settings.tree_female_color=${settings1.tree_female_color}（蓝）`)
ok(settings1.tree_male_color === DEF.sonAlive, `保存后 settings.tree_male_color 仍=${settings1.tree_male_color}（男色未动）`)

// ===== 4) 4 个视图：女儿色全变蓝（纯文字连线=文字变蓝，其它=底色/描边变蓝）+ 图例跟着变 =====
for (const v of VIEWS) {
  await gotoView(v)
  const d = await readView(v)
  const n = d.nodes
  if (v.key === 'text') {
    ok(n.D1?.fill === rgb(BLUE.text), `纯文字连线：女儿·活 文字 ${n.D1?.fill}（蓝色系深色）`)
    ok(n.D2?.fill === rgb(BLUE.deadText) && n.D2?.badge, `纯文字连线：女儿·已逝 文字 ${n.D2?.fill}（蓝的暗色）+ 卒标`)
    ok(n.S1?.fill === rgb(DEF.sonTextAlive) && n.S2?.fill === rgb(DEF.sonTextDead), '纯文字连线：儿子活/逝文字仍为原深墨/灰')
    ok(d.legend && d.legend.texts[0]?.color === rgb(DEF.sonTextAlive) && d.legend.texts[1]?.color === rgb(BLUE.text), `纯文字连线：图例「女」文字色也变蓝（${d.legend?.texts?.[1]?.color}）`)
    ok(d.legend && d.legend.sw.length === 1 && d.legend.sw[0]?.text === '卒' && d.legend.sw[0]?.bg === rgb(DEF.badgeFill), '纯文字连线：已逝图例「卒」色块不变')
  } else {
    ok(n.D1?.fill === rgb(BLUE.fill) && n.D1?.stroke === rgb(BLUE.stroke), `${v.label}：女儿·活 ${n.D1?.fill} / 描边 ${n.D1?.stroke}`)
    ok(n.D2?.fill === rgb(BLUE.dead) && n.D2?.stroke === rgb(BLUE.stroke) && n.D2?.badge, `${v.label}：女儿·已逝 ${n.D2?.fill}（蓝的暗色）+ 描边 ${n.D2?.stroke} + 卒标`)
    ok(n.S1?.fill === rgb(DEF.sonAlive) && n.S1?.stroke === rgb(DEF.sonStroke) && n.S2?.fill === rgb(DEF.sonDead), `${v.label}：儿子活/逝仍为默认男色`)
    ok(d.legend && d.legend.sw[0]?.bg === rgb(DEF.sonAlive) && d.legend.sw[1]?.bg === rgb(BLUE.fill) && d.legend.sw[1]?.border === rgb(BLUE.stroke), `${v.label}：图例女儿色块也变蓝（bg=${d.legend?.sw[1]?.bg} / border=${d.legend?.sw[1]?.border}）`)
    ok(d.legend && d.legend.sw[2]?.text === '卒' && d.legend.sw[2]?.bg === rgb(DEF.badgeFill), `${v.label}：已逝图例「卒」色块不变`)
  }
  if (v.key === 'tree' || v.key === 'sutree') {
    ok(n.D1?.spouseFills?.[0] === rgb(DEF.spouseFill) && n.D1?.spouseStrokes?.[0] === rgb(DEF.spouseStroke), `${v.label}：女儿配偶框仍浅米色（不跟女儿改蓝）`)
  }
  await shot(`tree-color-${v.key}-female-blue.png`)
  // 刷新后保持（垂丝图重新加载后要把「显示女儿」再勾上，女儿才在图上）
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(1200)
  if (v.key === 'susi') {
    const cb = page.locator('.toolbar .el-checkbox:has-text("显示女儿")').first()
    if (await cb.count() && !(await cb.locator('input').isChecked())) {
      await cb.click(); await page.waitForTimeout(900)
    }
  }
  const d2 = await readView(v)
  if (v.key === 'text') {
    ok(d2.nodes.D1?.fill === rgb(BLUE.text) && d2.nodes.D2?.fill === rgb(BLUE.deadText), '纯文字连线：刷新后女儿蓝文字/蓝暗文字保持')
    ok(d2.legend && d2.legend.texts[1]?.color === rgb(BLUE.text), '纯文字连线：刷新后图例文字色仍为蓝')
  } else {
    ok(d2.nodes.D1?.fill === rgb(BLUE.fill) && d2.nodes.D2?.fill === rgb(BLUE.dead), `${v.label}：刷新后女儿蓝/蓝暗色保持`)
  }
}

// ===== 5) 世代分层图：改色后与改色前逐项一致 =====
const genAfter = await genSnapshot()
ok(JSON.stringify(genBefore.nodes) === JSON.stringify(genAfter.nodes), '世代分层图：改色前后节点颜色/文字逐项一致（未套新配色）')
ok(JSON.stringify(genBefore.circleStyles) === JSON.stringify(genAfter.circleStyles), `世代分层图：圆圈色集合完全一致（${genAfter.circleStyles.join(' ')}）`)
ok(genBefore.legend === genAfter.legend && !genAfter.legend, '世代分层图：没有新增配色图例（自带「女」标记）')
await shot('tree-color-gentree-unchanged.png')

// ===== 6) 改回默认（设置页点「粉」→ 保存） =====
await page.goto(BASE + '/settings', { waitUntil: 'networkidle' })
await page.waitForTimeout(1800)
await closeDialogs()
await page.locator('.tc-row', { hasText: '女儿颜色' }).first().locator('.tc-chip[data-color="#f6dce2"]').click()
await sleep(200)
await page.locator('button:has-text("保存家族设置")').click()
await page.waitForTimeout(3000)
const settings2 = await api('GET', '/settings/family-surname')
ok(settings2.tree_female_color === DEF.daughterAlive && settings2.tree_male_color === DEF.sonAlive, `改回默认后：男 ${settings2.tree_male_color} / 女 ${settings2.tree_female_color}`)
for (const v of VIEWS) {
  await gotoView(v)
  const d = await readView(v)
  if (v.key === 'text') {
    ok(d.nodes.D1?.fill === rgb(DEF.daughterTextAlive) && d.nodes.D2?.fill === rgb(DEF.daughterTextDead), `纯文字连线：改回默认后女儿文字色恢复 ${d.nodes.D1?.fill} / ${d.nodes.D2?.fill}`)
    ok(d.legend && d.legend.texts[1]?.color === rgb(DEF.daughterTextAlive), '纯文字连线：改回默认后图例文字色恢复')
  } else {
    ok(d.nodes.D1?.fill === rgb(DEF.daughterAlive) && d.nodes.D2?.fill === rgb(DEF.daughterDead), `${v.label}：改回默认后女儿色恢复 ${d.nodes.D1?.fill} / ${d.nodes.D2?.fill}`)
  }
}

ok(pageErrors.length === 0, '浏览器无 JS 报错' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''))

// 收尾
await b.close()
await api('PUT', '/settings/family-surname', { tree_male_color: '', tree_female_color: '', tree_quick_add: false })
console.log('清理测试成员', await cleanup(), '个')
const OUT = process.env.OUT_DIR || '/vol1/@appshare/dsh/buildtmp/zupu-color'
fs.mkdirSync(OUT, { recursive: true })
fs.writeFileSync(path.join(OUT, 'e2e-tree-color-settings.json'), JSON.stringify({ ok: fail.length === 0, fail }, null, 2))
console.log(fail.length ? `\n=== 有失败项：${fail.length} ===\n` + fail.join('\n') : '\n=== 全部通过 ===')
process.exit(fail.length ? 1 : 0)
