#!/usr/bin/env node
// 纯文字连线「文字颜色」改动的老/新基线：
//   · 宝塔式 / 苏式垂吊 / 苏式垂丝：节点底色/描边/文字/几何/图例/连线逐项未变
//   · 纯文字连线：文字/连线几何（去掉姓名色块后布局不变）+ 导出页数（打印 PDF / 无限画布 PDF）未变
// 用法：OLD_BASE=http://127.0.0.1:19501 NEW_BASE=http://127.0.0.1:19502 USER_NAME=admin \
//       PASS_OLD=admin123 PASS_NEW=admin123 node tools/regress-text-colors.mjs
// 前置：两库都是独立空库（或同源副本），脚本会自动创建/清理「快测配色」测试成员并把颜色恢复默认。
import { chromium } from '/vol1/@appshare/dsh/tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const CHROME = process.env.CHROME || '/vol1/@appshare/dsh/dsh_home/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
const OLD = process.env.OLD_BASE || 'http://127.0.0.1:19501'
const NEW = process.env.NEW_BASE || 'http://127.0.0.1:19502'
const USER = process.env.USER_NAME || 'admin'
const PASS_OLD = process.env.PASS_OLD || ''
const PASS_NEW = process.env.PASS_NEW || ''
const OUT = process.env.OUT_DIR || '/vol1/@appshare/dsh/buildtmp/textcolor/regress'
if (!PASS_OLD || !PASS_NEW) { console.error('需要 PASS_OLD / PASS_NEW'); process.exit(1) }
fs.mkdirSync(OUT, { recursive: true })

const fail = []
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail.push(msg) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const norm = s => String(s || '').replace(/\s+/g, ' ').trim()

async function login(base, pass) {
  const r = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: pass })
  })
  const d = await r.json()
  if (!d.token) throw new Error('登录失败 ' + base + ' ' + JSON.stringify(d).slice(0, 200))
  if (d.user && d.user.need_change_pw) {
    const np = pass + 'x'
    const cr = await fetch(base + '/api/auth/change-password', {
      method: 'POST', headers: { Authorization: 'Bearer ' + d.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ old_password: pass, new_password: np })
    })
    if (!cr.ok) throw new Error('改密失败 ' + base + ' ' + (await cr.text()).slice(0, 200))
    const d2 = await (await fetch(base + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: USER, password: np })
    })).json()
    if (!d2.token) throw new Error('改密后登录失败 ' + base)
    return d2
  }
  return d
}
function apiOf(base, loginData) {
  const H = { Authorization: 'Bearer ' + loginData.token, 'Content-Type': 'application/json' }
  return async (method, p, body) => {
    const r = await fetch(base + '/api' + p, { method, headers: H, body: body !== undefined ? JSON.stringify(body) : undefined })
    const d = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(`${method} ${p} -> ${r.status()} ${JSON.stringify(d).slice(0, 240)}`)
    return d
  }
}
async function cleanup(api) {
  const list = await api('GET', '/members/with-spouses')
  const ids = (list || []).filter(m => String(m.name || '').includes('快测配色')).map(m => m.id).sort((a, b) => b - a)
  for (const id of ids) { try { await api('DELETE', '/members/' + id) } catch (e) { /* ignore */ } }
  return ids.length
}
async function seedFamily(api) {
  const addMember = async (fields) => {
    const payload = { surname: '李', record_type: '内纪', clan_type: '本生', gender: 1, generation: 1, ...fields }
    payload.name = (payload.surname || '') + (payload.given_name || '')
    return api('POST', '/members', payload)
  }
  const G = await addMember({ given_name: '快测配色父', generation: 1, gender: 1 })
  const S1 = await addMember({ given_name: '快测配色子', generation: 2, gender: 1, father_id: G.id, rank: '行一' })
  const D1 = await addMember({ given_name: '快测配色女', generation: 2, gender: 2, father_id: G.id, rank: '行二' })
  const S2 = await addMember({ given_name: '快测配色亡子', generation: 2, gender: 1, father_id: G.id, rank: '行三', death_gregorian: '1950-01-01' })
  const D2 = await addMember({ given_name: '快测配色亡女', generation: 2, gender: 2, father_id: G.id, rank: '行四', death_gregorian: '已逝' })
  const SP_D = await api('POST', '/spouses', { member_id: D1.id, surname: '王', given_name: '快测配色婿', type: '正配', sort_order: 1, marital_status: '在婚', son_in_law_type: '入赘' })
  const SP_S = await api('POST', '/spouses', { member_id: S2.id, surname: '赵', given_name: '快测配色媳', type: '正配', sort_order: 1, marital_status: '丧偶' })
  return { G: G.id, S1: S1.id, D1: D1.id, S2: S2.id, D2: D2.id, SP_D: SP_D.id, SP_S: SP_S.id }
}
const pdfPages = (file) => {
  try {
    const out = execFileSync('gs', ['-q', '-dNODISPLAY', '-dNOSAFER', '-c', `(${file}) (r) file runpdfbegin pdfpagecount = quit`], { encoding: 'utf8' })
    return parseInt(out.trim(), 10)
  } catch (e) { return -1 }
}

const loginOld = await login(OLD, PASS_OLD)
const loginNew = await login(NEW, PASS_NEW)
const apiOld = apiOf(OLD, loginOld)
const apiNew = apiOf(NEW, loginNew)
await apiOld('PUT', '/settings/family-surname', { tree_male_color: '', tree_female_color: '', tree_quick_add: false })
await apiNew('PUT', '/settings/family-surname', { tree_male_color: '', tree_female_color: '', tree_quick_add: false })
console.log('清理旧测试成员 old/new:', await cleanup(apiOld), await cleanup(apiNew))
const fOld = await seedFamily(apiOld)
const fNew = await seedFamily(apiNew)
ok(JSON.stringify(fOld) === JSON.stringify(fNew), '两库测试成员 id 同序（' + JSON.stringify(fOld) + '）')

const b = await chromium.launch({ executablePath: CHROME })
async function makePage(base, d) {
  const ctx = await b.newContext({ viewport: { width: 1600, height: 1100 }, acceptDownloads: true })
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('token', t)
    localStorage.setItem('user', JSON.stringify(u))
    if (u && u.id) localStorage.setItem('zupu_sponsor_shown:u' + u.id, '1')
  }, [d.token, d.user])
  const page = await ctx.newPage()
  const errs = []
  page.on('pageerror', e => errs.push(String(e).slice(0, 300)))
  page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errs.push('[console] ' + m.text().slice(0, 200)) })
  return { ctx, page, errs, base }
}
const clone = (o) => JSON.parse(JSON.stringify(o))

async function gotoView(p, route) {
  await p.page.goto(p.base + route, { waitUntil: 'networkidle' })
  await p.page.waitForTimeout(2100)
  for (let i = 0; i < 4; i++) {
    if (!(await p.page.locator('.el-dialog:visible').count()) && !(await p.page.locator('.el-message-box:visible').count())) break
    await p.page.keyboard.press('Escape'); await sleep(250)
  }
  if (route === '/susi') {
    const cb = p.page.locator('.toolbar .el-checkbox:has-text("显示女儿")').first()
    if (await cb.count() && !(await cb.locator('input').isChecked())) { await cb.click(); await p.page.waitForTimeout(900) }
  }
}

// 宝塔 / 垂吊 / 垂丝：节点色块 + 姓名 + 图例 + 几何 + 连线 逐项快照
async function snapOther(p, route) {
  await gotoView(p, route)
  return await p.page.evaluate((route) => {
    const norm = s => String(s || '').replace(/\s+/g, ' ').trim()
    const svg = document.querySelector('.canvas-wrap svg')
    const legend = document.querySelector('.tree-legend')
    const sw = legend ? [...legend.querySelectorAll('.lg-swatch')].map(s => ({
      bg: getComputedStyle(s).backgroundColor, border: getComputedStyle(s).borderColor, text: s.textContent
    })) : null
    const legendText = legend ? norm(legend.innerText) : null
    const paths = svg ? [...svg.querySelectorAll('path')].map(x => x.getAttribute('d')) : []
    let nodes = []
    if (route === '/tree') {
      nodes = [...document.querySelectorAll('.node-group')].map(g => {
        const own = [...g.children].find(x => x.classList && x.classList.contains('node'))
        const rect = own ? own.querySelector(':scope > rect') : null
        const nm = own ? own.querySelector('text.node-name') : null
        return {
          mid: g.getAttribute('data-mid'), gender: g.getAttribute('data-gender'), dead: g.getAttribute('data-dead'),
          name: norm(own ? own.querySelectorAll('text.node-name').length : 0) + '|' + norm(own ? [...own.querySelectorAll('text.node-name')].map(t => t.textContent).join('') : ''),
          fill: rect ? getComputedStyle(rect).fill : null,
          stroke: rect ? getComputedStyle(rect).stroke : null,
          geom: rect ? [rect.getAttribute('x'), rect.getAttribute('y'), rect.getAttribute('width'), rect.getAttribute('height')] : null,
          nameFill: nm ? getComputedStyle(nm).fill : null,
          badges: own ? own.querySelectorAll('.node-dead-badge').length : 0,
          text: norm(own ? own.textContent : '')
        }
      }).sort((a, b) => String(a.mid).padStart(9, '0').localeCompare(String(b.mid).padStart(9, '0')) || a.text.localeCompare(b.text))
    } else {
      nodes = [...document.querySelectorAll('.s-node-group')].map(g => {
        const own = g.querySelector('.s-node')
        const rect = own ? own.querySelector(':scope > rect.s-node-box') : null
        return {
          mid: g.getAttribute('data-mid'), gender: g.getAttribute('data-gender'), dead: g.getAttribute('data-dead'),
          fill: rect ? getComputedStyle(rect).fill : null,
          stroke: rect ? getComputedStyle(rect).stroke : null,
          dash: rect ? rect.getAttribute('stroke-dasharray') : null,
          geom: rect ? [rect.getAttribute('x'), rect.getAttribute('y'), rect.getAttribute('width'), rect.getAttribute('height')] : null,
          texts: own ? [...own.querySelectorAll('text')].map(t => ({ t: norm(t.textContent), fill: getComputedStyle(t).fill })) : [],
          badges: own ? own.querySelectorAll('.node-dead-badge').length : 0,
          text: norm(own ? own.textContent : '')
        }
      }).sort((a, b) => String(a.mid).padStart(9, '0').localeCompare(String(b.mid).padStart(9, '0')) || a.text.localeCompare(b.text))
    }
    return {
      nodes, legendSw: sw, legendText, pathCount: paths.length,
      pathD: paths.slice(0, 400),
      svgW: svg?.getAttribute('width') || null, svgH: svg?.getAttribute('height') || null,
      bodyText: norm(document.querySelector('.canvas-wrap')?.textContent || '')
    }
  }, route)
}

// 纯文字连线：只比布局（姓名/配偶/排行文字坐标 + 连线），颜色与色块另测
async function snapTextLayout(p) {
  await gotoView(p, '/texttree')
  return await p.page.evaluate(() => {
    const norm = s => String(s || '').replace(/\s+/g, ' ').trim()
    const svg = document.querySelector('.canvas-wrap svg')
    const nodes = [...document.querySelectorAll('.t-node')].map(g => ({
      mid: g.getAttribute('data-mid'), nid: g.getAttribute('data-nid'), parent: g.getAttribute('data-parent-id'),
      texts: [...g.querySelectorAll('text')].map(t => ({
        cls: t.getAttribute('class') || '', x: t.getAttribute('x'), y: t.getAttribute('y'),
        size: t.getAttribute('font-size'), text: norm(t.textContent)
      })),
      hit: (() => { const r = g.querySelector('rect.t-node-hit'); return r ? [r.getAttribute('x'), r.getAttribute('y'), r.getAttribute('width'), r.getAttribute('height')] : null })(),
      boxes: g.querySelectorAll('rect.t-node-box').length,
      badge: g.querySelectorAll('.node-dead-badge').length
    })).sort((a, b) => String(a.nid).padStart(9, '0').localeCompare(String(b.nid).padStart(9, '0')))
    return {
      nodes,
      paths: [...svg.querySelectorAll('path')].map(x => x.getAttribute('d')),
      svg: [svg.getAttribute('width'), svg.getAttribute('height'), svg.getAttribute('viewBox')]
    }
  })
}
async function exportTextPages(p, tag) {
  await gotoView(p, '/texttree')
  const page = p.page
  // 无限画布 PDF
  await page.locator('.toolbar .el-dropdown > button, .toolbar .el-dropdown button').first().click()
  await sleep(250)
  const item = page.locator('.el-dropdown-menu__item').filter({ hasText: '无限画布 PDF' }).first()
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), item.click()])
  const f1 = path.join(OUT, `text-${tag}-canvas.pdf`)
  await dl.saveAs(f1)
  const canvasPages = pdfPages(f1)
  await sleep(300)
  // 打印 PDF（新窗口内联 SVG）
  await page.locator('.toolbar .el-dropdown > button, .toolbar .el-dropdown button').first().click()
  await sleep(250)
  const item2 = page.locator('.el-dropdown-menu__item').filter({ hasText: 'PDF（打印用）' }).first()
  const popupPromise = page.waitForEvent('popup', { timeout: 15000 })
  await item2.click()
  const popup = await popupPromise
  await popup.waitForLoadState('domcontentloaded')
  await popup.waitForTimeout(400)
  const f2 = path.join(OUT, `text-${tag}-print.pdf`)
  await popup.pdf({ path: f2, printBackground: true })
  const printPages = pdfPages(f2)
  await popup.close()
  await sleep(250)
  return { canvasPages, printPages }
}

const pOld = await makePage(OLD, loginOld)
const pNew = await makePage(NEW, loginNew)

// —— 其它 3 视图逐项未变 ——
for (const [route, label] of [['/tree', '宝塔式'], ['/sutree', '苏式垂吊图'], ['/susi', '苏式垂丝图']]) {
  const a = await snapOther(pOld, route)
  const b2 = await snapOther(pNew, route)
  ok(JSON.stringify(a) === JSON.stringify(b2), `${label}：节点底色/描边/姓名/几何/图例/连线/文本逐项未变（${a.nodes.length} 节点）`)
  if (JSON.stringify(a) !== JSON.stringify(b2)) {
    fs.writeFileSync(path.join(OUT, `diff-${route.replace(/\//g, '')}-old.json`), JSON.stringify(a, null, 2))
    fs.writeFileSync(path.join(OUT, `diff-${route.replace(/\//g, '')}-new.json`), JSON.stringify(b2, null, 2))
  }
}

// —— 纯文字：布局未变 + 新前端无色块 ——
const layOld = await snapTextLayout(pOld)
const layNew = await snapTextLayout(pNew)
const strip = (x) => ({ nodes: x.nodes.map(n => ({ mid: n.mid, nid: n.nid, parent: n.parent, texts: n.texts, hit: n.hit })), paths: x.paths, svg: x.svg })
ok(JSON.stringify(strip(layOld)) === JSON.stringify(strip(layNew)), `纯文字连线：姓名/配偶/排行坐标与连线、SVG 尺寸逐项未变（${layOld.nodes.length} 节点 / ${layOld.paths.length} 连线）`)
const oldBoxes = layOld.nodes.reduce((s, n) => s + n.boxes, 0)
const newBoxes = layNew.nodes.reduce((s, n) => s + n.boxes, 0)
ok(oldBoxes === layOld.nodes.length && newBoxes === 0, `纯文字连线：旧基线每节点一个姓名色块（${oldBoxes}）→ 新前端 0 个`)
ok(JSON.stringify(layOld.nodes.map(n => n.badge)) === JSON.stringify(layNew.nodes.map(n => n.badge)), '纯文字连线：卒角标数量/分布未变')

// —— 导出页数基线 ——
const pagesOld = await exportTextPages(pOld, 'old')
const pagesNew = await exportTextPages(pNew, 'new')
ok(pagesOld.canvasPages > 0 && pagesOld.canvasPages === pagesNew.canvasPages, `纯文字连线：无限画布 PDF 页数 old=${pagesOld.canvasPages} → new=${pagesNew.canvasPages}（不变）`)
ok(pagesOld.printPages > 0 && pagesOld.printPages === pagesNew.printPages, `纯文字连线：打印 PDF 页数 old=${pagesOld.printPages} → new=${pagesNew.printPages}（不变）`)

ok(pOld.errs.length === 0 && pNew.errs.length === 0, '老/新页面均无 JS 报错' + (pOld.errs.length || pNew.errs.length ? '：' + [...pOld.errs, ...pNew.errs].slice(0, 3).join(' | ') : ''))

await b.close()
await cleanup(apiOld); await cleanup(apiNew)
await apiOld('PUT', '/settings/family-surname', { tree_male_color: '', tree_female_color: '', tree_quick_add: false })
await apiNew('PUT', '/settings/family-surname', { tree_male_color: '', tree_female_color: '', tree_quick_add: false })
fs.writeFileSync(path.join(OUT, 'regress-text-colors.json'), JSON.stringify({
  ok: fail.length === 0, fail, pagesOld, pagesNew,
  oldBoxes, newBoxes, nodeCount: layOld.nodes.length, pathCount: layOld.paths.length
}, null, 2))
console.log(fail.length ? `\n=== 有失败项：${fail.length} ===\n` + fail.join('\n') : '\n=== 全部通过 ===')
process.exit(fail.length ? 1 : 0)
