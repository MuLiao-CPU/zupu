#!/usr/bin/env node
// Issue #4 老数据回归：改前前端（old）vs 改后前端（new），同一 139 人库副本。
// 用法：OLD_BASE=http://127.0.0.1:19092 NEW_BASE=http://127.0.0.1:19091 PASS=xxxx \
//      node tools/regress-issue4-olddata.mjs
// 比较：8 个视图页面文本/节点数完全一致；/suzhu、/demo-dieji、/demo-dieji-land 的 PDF 页数一致。
import { chromium } from '/vol1/@appshare/dsh/tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const CHROME = process.env.CHROME || '/vol1/@appshare/dsh/dsh_home/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
const OLD = process.env.OLD_BASE || 'http://127.0.0.1:19092'
const NEW = process.env.NEW_BASE || 'http://127.0.0.1:19091'
const USER = process.env.USER_NAME || 'e2e'
const PASS = process.env.PASS || 'E2eIssue4@2026'
const OUT = process.env.OUT_DIR || '/vol1/@appshare/dsh/zupu-build/issue4-sb/pdf'
fs.mkdirSync(OUT, { recursive: true })

const fail = []
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail.push(msg) }
const norm = s => String(s || '').replace(/[ \t]+/g, ' ').replace(/\n+/g, '\n').trim()

async function login(base) {
  const d = await (await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS })
  })).json()
  if (!d.token) throw new Error('登录失败 ' + base + ' ' + JSON.stringify(d).slice(0, 200))
  return d
}
const b = await chromium.launch({ executablePath: CHROME })
async function makeCtx(d) {
  const ctx = await b.newContext({ viewport: { width: 1600, height: 1100 } })
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('token', t)
    localStorage.setItem('user', JSON.stringify(u))
    if (u && u.id) localStorage.setItem('zupu_sponsor_shown:u' + u.id, '1')
  }, [d.token, d.user])
  return ctx
}
async function closeSponsor(page) {
  const dlg = page.locator('.el-dialog:visible')
  if (await dlg.count()) {
    const txt = await dlg.first().innerText().catch(() => '')
    if (txt.includes('赞助作者')) {
      await page.keyboard.press('Escape').catch(() => {})
      await page.waitForTimeout(150)
      const btn = page.locator('.el-dialog:visible .el-dialog__headerbtn')
      if (await btn.count()) await btn.first().click({ force: true }).catch(() => {})
      await page.waitForTimeout(150)
    }
  }
}

const loginOld = await login(OLD)
const loginNew = await login(NEW)
const ctxOld = await makeCtx(loginOld)
const ctxNew = await makeCtx(loginNew)
const pOld = await ctxOld.newPage()
const pNew = await ctxNew.newPage()
for (const [name, page] of [['old', pOld], ['new', pNew]]) {
  page.on('pageerror', e => console.log(`[${name} pageerror]`, String(e).slice(0, 200)))
}

const routes = [
  { key: 'tree', path: '/tree', counters: ['.node-group'] },
  { key: 'texttree', path: '/texttree', counters: ['.t-node'] },
  { key: 'sutree', path: '/sutree', counters: ['.s-node-group'] },
  { key: 'susi', path: '/susi', counters: ['.s-node-group'] },
  { key: 'gentree', path: '/gentree', counters: ['.p-node'] },
  { key: 'suzhu', path: '/suzhu?debugAllSheets=1', counters: ['.page'], wait: 4500 },
  { key: 'dieji', path: '/demo-dieji', counters: ['.person-col'], wait: 2500 },
  { key: 'dieji-land', path: '/demo-dieji-land', counters: ['.person-col'], wait: 2500 },
]
const snap = async (page, base, r) => {
  await page.goto(base + r.path, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(r.wait || 1600)
  await closeSponsor(page)
  return await page.evaluate((counters) => {
    const counts = {}
    for (const sel of counters) counts[sel] = document.querySelectorAll(sel).length
    return { text: document.body.innerText, counts }
  }, r.counters)
}
console.log('=== 老数据回归（139 人库副本，old web vs new web）===')
for (const r of routes) {
  const a = await snap(pOld, OLD, r)
  const b2 = await snap(pNew, NEW, r)
  const ta = norm(a.text), tb = norm(b2.text)
  ok(ta === tb, `${r.path}: 页面文本逐字相同${ta === tb ? '' : `（old ${ta.length} / new ${tb.length}，首个差异 @${(() => { let i = 0; while (i < ta.length && ta[i] === tb[i]) i++; return i })()}）`}`)
  ok(JSON.stringify(a.counts) === JSON.stringify(b2.counts), `${r.path}: 节点计数相同（${JSON.stringify(b2.counts)}）`)
}

// PDF 页数（先量旧、再量新；同一浏览器打印参数）
const pdfPages = (file) => {
  try {
    const out = execFileSync('gs', ['-q', '-dNODISPLAY', '-dNOSAFER', '-c', `(${file}) (r) file runpdfbegin pdfpagecount = quit`], { encoding: 'utf8' })
    return parseInt(out.trim(), 10)
  } catch (e) { return -1 }
}
console.log('\n=== PDF 页数 ===')
for (const r of [{ key: 'suzhu', path: '/suzhu?debugAllSheets=1', wait: 4500 }, { key: 'dieji', path: '/demo-dieji', wait: 2500 }, { key: 'dieji-land', path: '/demo-dieji-land', wait: 2500 }]) {
  const files = {}
  for (const [name, page] of [['old', pOld], ['new', pNew]]) {
    await page.goto((name === 'old' ? OLD : NEW) + r.path, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(r.wait || 2000)
    await closeSponsor(page)
    const f = path.join(OUT, `${name}-${r.key}.pdf`)
    await page.pdf({ path: f, printBackground: true, preferCSSPageSize: true })
    files[name] = f
  }
  const a = pdfPages(files.old), b2 = pdfPages(files.new)
  ok(a > 0 && b2 > 0 && a === b2, `${r.path}: PDF 页数 old=${a} → new=${b2}（一致=${a === b2}）`)
}

await b.close()
if (fail.length) { console.error(`\n❌ ${fail.length} 项失败：\n - ` + fail.join('\n - ')); process.exit(1) }
console.log('\n=== 全部通过 ===')
