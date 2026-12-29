#!/usr/bin/env node
// 宝塔式配色改动老/新基线：同一 134 人库副本，对比节点几何、分页方案与 PDF 页数。
// 用法：OLD_BASE=http://127.0.0.1:19101 NEW_BASE=http://127.0.0.1:19102 USER_NAME=e2etest PASS=... \
//       PASS_OLD=... PASS_NEW=... node tools/regress-tree-palette.mjs
// 说明：OLD=改前前端（git HEAD 构建），NEW=改后前端；两库各自独立（同源副本）。
import { chromium } from '/vol1/@appshare/dsh/tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const CHROME = process.env.CHROME || '/vol1/@appshare/dsh/dsh_home/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
const OLD = process.env.OLD_BASE || 'http://127.0.0.1:19101'
const NEW = process.env.NEW_BASE || 'http://127.0.0.1:19102'
const PASS_OLD = process.env.PASS_OLD || ''
const PASS_NEW = process.env.PASS_NEW || ''
const USER = process.env.USER_NAME || 'e2etest'
const OUT = process.env.OUT_DIR || '/vol1/@appshare/dsh/buildtmp/treecolor/baseline'
if (!PASS_OLD || !PASS_NEW) { console.error('需要 PASS_OLD / PASS_NEW'); process.exit(1) }
fs.mkdirSync(OUT, { recursive: true })

const fail = []
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail.push(msg) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const round = n => Math.round(Number(n) * 100) / 100

async function login(base, pass) {
  const d = await (await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: pass })
  })).json()
  if (!d.token) throw new Error('登录失败 ' + base + ' ' + JSON.stringify(d).slice(0, 200))
  return d
}
const pdfPages = (file) => {
  try {
    const out = execFileSync('gs', ['-q', '-dNODISPLAY', '-dNOSAFER', '-c', `(${file}) (r) file runpdfbegin pdfpagecount = quit`], { encoding: 'utf8' })
    return parseInt(out.trim(), 10)
  } catch (e) { return -1 }
}

const b = await chromium.launch({ executablePath: CHROME })
async function makePage(d) {
  const ctx = await b.newContext({ viewport: { width: 1600, height: 1100 } })
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('token', t)
    localStorage.setItem('user', JSON.stringify(u))
    if (u && u.id) localStorage.setItem('zupu_sponsor_shown:u' + u.id, '1')
  }, [d.token, d.user])
  const page = await ctx.newPage()
  page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 200)))
  return { ctx, page }
}

async function snapshot(page, base, name) {
  await page.goto(base + '/tree', { waitUntil: 'networkidle' })
  await page.waitForTimeout(2600)
  // 赞助弹窗只可能出现在首次登录，就地关掉
  const dl = page.locator('.el-dialog:visible')
  if (await dl.count()) {
    const txt = await dl.first().innerText().catch(() => '')
    if (txt.includes('赞助作者')) { await page.keyboard.press('Escape'); await sleep(300) }
  }
  const data = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('.node-group')].map(g => {
      const own = [...g.children].find(x => x.classList && x.classList.contains('node'))
      // 头像框：有头像时是 <image>，无头像是直接子 <rect>；不要拿「卒」角标里的 rect
      const avatar = own?.querySelector(':scope > rect, :scope > image')
      const r = own?.querySelector(':scope > rect')
      const nm = own ? [...own.querySelectorAll('text.node-name')].map(t => t.textContent).join('') : ''
      const nmT = own?.querySelector('text.node-name')
      return {
        mid: g.getAttribute('data-mid'), copy: g.getAttribute('data-copy'), parent: g.getAttribute('data-parent-mid'),
        x: avatar ? avatar.getAttribute('x') : null, y: avatar ? avatar.getAttribute('y') : null,
        w: avatar ? avatar.getAttribute('width') : null, h: avatar ? avatar.getAttribute('height') : null,
        name: nm, fill: r ? getComputedStyle(r).fill : null,
        nameFill: nmT ? getComputedStyle(nmT).fill : null
      }
    })
    const g = document.querySelector('.canvas-wrap svg > g')
    return {
      nodes,
      pathCount: document.querySelectorAll('.canvas-wrap svg path').length,
      transform: g ? g.getAttribute('transform') : null,
      svgSize: [document.querySelector('.tree-svg')?.getAttribute('width'), document.querySelector('.tree-svg')?.getAttribute('height')],
      badgeCount: document.querySelectorAll('.node-dead-badge').length,
      legend: !!document.querySelector('.tree-legend')
    }
  })
  await page.screenshot({ path: path.join(OUT, `baseline-${name}.png`) })
  return data
}

async function planOf(page, base, name) {
  await page.goto(base + '/tree', { waitUntil: 'networkidle' })
  await page.waitForTimeout(2600)
  await page.locator('.toolbar .el-dropdown > button, .toolbar .el-dropdown button').first().click()
  await sleep(250)
  await page.locator('.el-dropdown-menu__item').filter({ hasText: '分页打印' }).first().click()
  await page.waitForSelector('.print-paging-dialog', { state: 'visible' })
  await page.waitForFunction(() => window.__zupuPrintPlan && window.__zupuPrintPlan().plan, null, { timeout: 20000 })
  await sleep(600)
  const info = await page.evaluate(() => {
    const r = window.__zupuPrintPlan()
    const p = r.plan
    return {
      total: p.totalPages, map: p.mapPageCount, index: !!p.indexPage,
      boxes: r.boxes.length,
      pages: p.mapPages.map(x => ({ grid: x.grid, crop: x.crop, row: x.row, col: x.col }))
    }
  })
  // 生成实际 PDF 并数页
  const popupPromise = page.waitForEvent('popup', { timeout: 15000 })
  await page.locator('.print-paging-dialog button:has-text("打印 / 另存 PDF")').click()
  const popup = await popupPromise
  await popup.waitForLoadState('domcontentloaded')
  await popup.waitForFunction(() => document.querySelectorAll('section.pg').length > 0, null, { timeout: 15000 })
  const secs = await popup.evaluate(() => document.querySelectorAll('section.pg').length)
  const pdfPath = path.join(OUT, `baseline-${name}.pdf`)
  await popup.pdf({ path: pdfPath, printBackground: true, preferCSSPageSize: true })
  const pp = pdfPages(pdfPath)
  await popup.close()
  await page.keyboard.press('Escape')
  await sleep(400)
  return { ...info, sections: secs, pdfPages: pp }
}

const loginOld = await login(OLD, PASS_OLD)
const loginNew = await login(NEW, PASS_NEW)
const oldCount = (await (await fetch(OLD + '/api/members/with-spouses', { headers: { Authorization: 'Bearer ' + loginOld.token } })).json()).length
const newCount = (await (await fetch(NEW + '/api/members/with-spouses', { headers: { Authorization: 'Bearer ' + loginNew.token } })).json()).length
ok(oldCount === newCount, `两库成员数一致（old=${oldCount} new=${newCount}）`)

const { ctx: ctxOld, page: pOld } = await makePage(loginOld)
const { ctx: ctxNew, page: pNew } = await makePage(loginNew)

const snapOld = await snapshot(pOld, OLD, 'old')
const snapNew = await snapshot(pNew, NEW, 'new')
console.log(`old: nodes=${snapOld.nodes.length} paths=${snapOld.pathCount} transform=${snapOld.transform} svg=${snapOld.svgSize} badge=${snapOld.badgeCount} legend=${snapOld.legend}`)
console.log(`new: nodes=${snapNew.nodes.length} paths=${snapNew.pathCount} transform=${snapNew.transform} svg=${snapNew.svgSize} badge=${snapNew.badgeCount} legend=${snapNew.legend}`)

// 1) 节点数 / 位置 / 名字 / 连线数 / 初始缩放平移完全一致
const strip = (arr) => arr.map(n => ({ mid: n.mid, copy: n.copy, parent: n.parent, x: round(n.x), y: round(n.y), w: round(n.w), h: round(n.h), name: n.name }))
const a = strip(snapOld.nodes), c = strip(snapNew.nodes)
ok(a.length === c.length && JSON.stringify(a) === JSON.stringify(c), `节点数/坐标/姓名/父子关系完全一致（${a.length} 个节点）`)
ok(snapOld.pathCount === snapNew.pathCount, `连线 path 数一致（${snapNew.pathCount}）`)
ok(snapOld.transform === snapNew.transform, `初始平移缩放一致（${snapNew.transform}）`)
ok(JSON.stringify(snapOld.svgSize) === JSON.stringify(snapNew.svgSize), `SVG 视口尺寸一致（${snapNew.svgSize}）`)
const oldDeadNames = snapOld.nodes.filter(n => n.nameFill === 'rgb(122, 106, 82)').length
ok(snapNew.badgeCount === oldDeadNames, `新「卒」标数量 = 改前已逝节点数（${snapNew.badgeCount} / ${oldDeadNames}）`)
ok(!snapOld.legend && snapNew.legend, '图例只在改后出现（不影响旧版）')

// 2) 分页方案逐页一致（切页 crop / 网格 / 包围盒数）
const planOld = await planOf(pOld, OLD, 'old')
const planNew = await planOf(pNew, NEW, 'new')
console.log('old plan:', JSON.stringify({ total: planOld.total, map: planOld.map, boxes: planOld.boxes, scenes: planOld.pages, sections: planOld.sections, pdf: planOld.pdfPages }))
console.log('new plan:', JSON.stringify({ total: planNew.total, map: planNew.map, boxes: planNew.boxes, scenes: planNew.pages, sections: planNew.sections, pdf: planNew.pdfPages }))
ok(planOld.total === planNew.total && planOld.map === planNew.map && planOld.index === planNew.index, `分页张数一致（old ${planOld.total} / new ${planNew.total}）`)
ok(planOld.boxes === planNew.boxes, `分页避让包围盒数一致（${planNew.boxes}，卒标不参与避让）`)
ok(JSON.stringify(planOld.pages) === JSON.stringify(planNew.pages), `逐页切页区/网格完全一致（${planNew.pages.length} 图页）`)
ok(planOld.pdfPages === planNew.pdfPages && planNew.pdfPages === planNew.total, `实际 PDF 页数一致且 = 方案页数（old ${planOld.pdfPages} / new ${planNew.pdfPages}）`)

await ctxOld.close(); await ctxNew.close(); await b.close()
console.log(fail.length ? `\n=== 有失败项：${fail.length} ===\n` + fail.join('\n') : '\n=== 全部通过 ===')
fs.writeFileSync(path.join(OUT, 'baseline.json'), JSON.stringify({ oldCount, newCount, planOld, planNew }, null, 2))
process.exit(fail.length ? 1 : 0)
