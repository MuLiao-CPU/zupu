#!/usr/bin/env node
// 谱书封面导出：PDF 不得带界面浮层（下拉选项 / 提示），要与 PNG/SVG 一样只含封面内容。
// 用法：BASE=http://127.0.0.1:18765 USER_NAME=e2e PASS=xxxx node tools/e2e-cover-pdf-ui.mjs
// 依赖：playwright（/vol1/@appshare/dsh/tools/node_modules/playwright）、Chromium（CHROME 可覆盖）、gs
// 说明：只连测试/沙箱库；测试里会短暂切换「题名含修次」以弹出提示，结束恢复原设置。
import { chromium } from '/vol1/@appshare/dsh/tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const CHROME = process.env.CHROME || '/vol1/@appshare/dsh/dsh_home/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
const BASE = process.env.BASE || 'http://127.0.0.1:18765'
const USER = process.env.USER_NAME || 'e2e'
const PASS = process.env.PASS || ''
const SHOTS = process.env.SHOT_DIR || '/vol1/1000/开发/zupu/docs/screenshots'
const OUT = process.env.OUT_DIR || '/vol1/@appshare/dsh/buildtmp/cover-pdf'
if (!PASS) { console.error('缺少 PASS 环境变量（当前测试库管理员密码）'); process.exit(1) }
fs.mkdirSync(SHOTS, { recursive: true })
fs.mkdirSync(OUT, { recursive: true })

const fail = []
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail.push(msg) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const compact = s => String(s || '').replace(/\s+/g, '')
const readPdfText = (file) => {
  const raw = execFileSync('gs', ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=txtwrite', '-sOutputFile=-', file], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 })
  return raw.toString('utf8').replace(/\0/g, '')
}
const pdfPages = (file) => {
  const out = execFileSync('gs', ['-q', '-dNODISPLAY', '-dNOSAFER', '-c', `(${file}) (r) file runpdfbegin pdfpagecount = quit`], { encoding: 'utf8' })
  return parseInt(out.trim(), 10)
}
const pngSize = (file) => {
  const b = fs.readFileSync(file)
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }
}

// 这些是界面浮层的可见文案/选项；封面内容不会包含（封面只有族名/堂号/卷次/干支/修次/印章等）
const UI_WORDS = [
  'PNG（高清', 'SVG（矢量图', 'SVG（内嵌字体', 'PDF（打印用', '导出',
  '适应屏幕', '无边距（满版）', '镜像（装订在左）', '题名含修次',
  '① 靛蓝布面', '② 藏青烫金', '③ 朱红缎面', '④ 墨绿布面', '⑤ 古铜函套', '⑥ 米黄仿古',
  '修次已保存', '样式', '卷次', '主修', '编纂', '封底'
].map(compact)
const uiHits = (text) => UI_WORDS.filter(w => compact(text).includes(w))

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
async function api(method, p, body) {
  const r = await fetch(BASE + '/api' + p, { method, headers: H, body: body !== undefined ? JSON.stringify(body) : undefined })
  const d = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status()} ${JSON.stringify(d).slice(0, 200)}`)
  return d
}
const settings = await api('GET', '/settings/family-surname')
const orig = { xiuci: settings.xiuci || '重修', title_with_xiuci: !!settings.title_with_xiuci }

const b = await chromium.launch({ executablePath: CHROME })
const ctx = await b.newContext({ viewport: { width: 1000, height: 1200 }, acceptDownloads: true })
await ctx.addInitScript(([t, u]) => {
  localStorage.setItem('token', t)
  localStorage.setItem('user', JSON.stringify(u))
  if (u && u.id) localStorage.setItem('zupu_sponsor_shown:u' + u.id, '1')
}, [loginData.token, loginData.user])
const page = await ctx.newPage()
const pageErrors = []
page.on('pageerror', e => pageErrors.push(e.message))
page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) pageErrors.push(m.text()) })

const checkPdf = (label, file) => {
  const txt = readPdfText(file)
  const hits = uiHits(txt)
  ok(hits.length === 0, `${label}：PDF 不含界面/提示文案${hits.length ? '（命中：' + hits.join('、') + '）' : ''}`)
  const pages = pdfPages(file)
  ok(pages === 2, `${label}：PDF 页数 = 2（封面+封底，实际 ${pages}）`)
  const c = compact(txt)
  ok(c.includes('族譜'), `${label}：封面书名「族譜」在 PDF 中`)
  if (settings.tanghao) ok(c.includes(compact(settings.tanghao)), `${label}：堂号「${settings.tanghao}」在 PDF 中`)
  if (settings.family_surname) ok(c.includes(compact(settings.family_surname)), `${label}：姓氏/印章「${settings.family_surname}」在 PDF 中`)
  ok(c.includes('公元') && c.includes(String(new Date().getFullYear())), `${label}：纪年行在 PDF 中`)
  return txt
}

try {
  await page.goto(BASE + '/cover-design', { waitUntil: 'networkidle' })
  await page.waitForSelector('.cover-design .bk', { timeout: 15000 })
  await page.waitForTimeout(400)
  ok(await page.locator('.cover-design .bk').count() >= 2, '谱书封面/封底已渲染')

  // 触发一条真实提示（切换「题名含修次」→ 保存 → ElMessage）
  const triggerMessage = async () => {
    await page.locator('.toolbar .el-checkbox', { hasText: '题名含修次' }).click()
    await page.locator('.el-message', { hasText: '修次已保存' }).first().waitFor({ timeout: 5000 })
  }

  // ===== 1) 同时出现「导出下拉 + 提示」时生成 PDF（print media 的页面快照）=====
  await triggerMessage()
  await page.locator('.toolbar .el-dropdown').click()
  await page.locator('.el-dropdown-menu__item', { hasText: 'PDF' }).first().waitFor({ state: 'visible' })
  const visiblePoppers = await page.evaluate(() => [...document.querySelectorAll('.el-popper')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.innerText.slice(0, 80)))
  ok(visiblePoppers.some(t => t.includes('PDF')), '条件就绪：导出下拉可见（' + visiblePoppers.length + ' 个浮层）')
  ok(await page.locator('.el-message').count() > 0, '条件就绪：界面提示（ElMessage）可见')
  await page.screenshot({ path: path.join(SHOTS, 'cover-pdf-ui-01-overlays-on-screen.png'), fullPage: true })
  const pdfBoth = path.join(OUT, 'cover-pdf-with-dropdown-and-message.pdf')
  await page.pdf({ path: pdfBoth, printBackground: true, preferCSSPageSize: true })
  checkPdf('导出下拉+提示可见时', pdfBoth)
  await page.keyboard.press('Escape')
  await sleep(350)

  // ===== 2) 样式选择面板（el-select 下拉选项）打开时生成 PDF =====
  await page.locator('.toolbar .el-select').first().click()
  await page.locator('.el-select__popper', { hasText: '靛蓝布面' }).first().waitFor({ state: 'visible' })
  await page.screenshot({ path: path.join(SHOTS, 'cover-pdf-ui-02-select-options-on-screen.png'), fullPage: true })
  const pdfSelect = path.join(OUT, 'cover-pdf-with-select-options.pdf')
  await page.pdf({ path: pdfSelect, printBackground: true, preferCSSPageSize: true })
  checkPdf('选项面板打开时', pdfSelect)
  await page.keyboard.press('Escape')
  await sleep(350)

  // ===== 3) 真实点击路径：下拉 → PDF（window.print），同时保留一条提示 =====
  await page.evaluate(() => {
    window.__printCalls = []
    window.print = () => {
      window.__printCalls.push({
        poppers: [...document.querySelectorAll('.el-popper')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.innerText.slice(0, 120)),
        messages: [...document.querySelectorAll('.el-message')].map(e => e.innerText)
      })
    }
  })
  await triggerMessage()
  await page.locator('.toolbar .el-dropdown').click()
  await page.locator('.el-dropdown-menu__item', { hasText: 'PDF' }).first().click()
  await page.waitForFunction(() => window.__printCalls && window.__printCalls.length > 0, null, { timeout: 5000 })
  const printCalls = await page.evaluate(() => window.__printCalls)
  ok(printCalls.length === 1, '真实点击「导出 → PDF」触发了 window.print()')
  ok(printCalls[0].messages.length > 0, '触发 window.print 时界面提示仍在屏幕上（打印时才隐藏）')
  const pdfClick = path.join(OUT, 'cover-pdf-click-path.pdf')
  await page.pdf({ path: pdfClick, printBackground: true, preferCSSPageSize: true })
  checkPdf('真实点击路径', pdfClick)

  // ===== 4) PNG 导出：只克隆封面元素（拦截其 SVG），下载两张 300DPI PNG =====
  await page.evaluate(() => {
    window.__capturedSvg = []
    const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      get: desc.get,
      set(v) {
        if (typeof v === 'string' && v.startsWith('data:image/svg+xml;base64,')) {
          try {
            const bin = atob(v.split(',')[1])
            const bytes = Uint8Array.from(bin, ch => ch.charCodeAt(0))
            window.__capturedSvg.push(new TextDecoder().decode(bytes))
          } catch (e) { window.__capturedSvg.push('DECODE_ERR:' + e.message) }
        }
        desc.set.call(this, v)
      }
    })
  })
  const pngDownloads = []
  const onPngDownload = d => pngDownloads.push(d)
  page.on('download', onPngDownload)
  await page.locator('.toolbar .el-dropdown').click()
  await page.locator('.el-dropdown-menu__item', { hasText: 'PNG' }).first().click()
  await page.waitForFunction(() => window.__capturedSvg && window.__capturedSvg.length >= 2, null, { timeout: 15000 })
  for (let i = 0; i < 20 && pngDownloads.length < 2; i++) await sleep(250)
  page.off('download', onPngDownload)
  const svgs = await page.evaluate(() => window.__capturedSvg)
  ok(pngDownloads.length === 2, `PNG 导出下载 2 个文件（封面/封底，实际 ${pngDownloads.length}）`)
  ok(svgs.length === 2, `PNG 管线抓取到 2 份 SVG（实际 ${svgs.length}）`)
  svgs.forEach((svg, i) => {
    const hits = uiHits(svg)
    ok(hits.length === 0, `PNG 管线 SVG #${i + 1} 不含界面文案${hits.length ? '（命中：' + hits.join('、') + '）' : ''}`)
  })
  ok(svgs[0] && svgs[0].includes('族譜'), 'PNG 管线 SVG 包含封面书名')
  if (pngDownloads.length) {
    const frontPng = path.join(OUT, 'cover-front-300dpi.png')
    await pngDownloads[0].saveAs(frontPng)
    const sz = pngSize(frontPng)
    ok(sz.w > 2000 && sz.h > 3000, `PNG 封面尺寸正常（${sz.w}×${sz.h}）`)
    // 存一张缩略图作证据（原图 ~7MB，不进 docs）
    try {
      execFileSync('python3', ['-c', `
from PIL import Image
import sys
im = Image.open(sys.argv[1]).convert('RGB')
im.thumbnail((620, 880))
im.save(sys.argv[2])
`, frontPng, path.join(SHOTS, 'cover-pdf-ui-04-exported-png-thumb.png')])
    } catch (e) { /* PIL 不可用时跳过缩略图 */ }
  }
  await sleep(500)

  // ===== 5) SVG 导出：回归（只含封面内容） =====
  const svgDownloads = []
  const onSvgDownload = d => svgDownloads.push(d)
  page.on('download', onSvgDownload)
  await page.locator('.toolbar .el-dropdown').click()
  await page.locator('.el-dropdown-menu__item', { hasText: 'SVG（矢量图）' }).first().click()
  for (let i = 0; i < 20 && svgDownloads.length < 2; i++) await sleep(250)
  page.off('download', onSvgDownload)
  ok(svgDownloads.length === 2, `SVG 导出下载 2 个文件（实际 ${svgDownloads.length}）`)
  if (svgDownloads.length) {
    const f = path.join(OUT, 'cover-front.svg')
    await svgDownloads[0].saveAs(f)
    const svgText = fs.readFileSync(f, 'utf8')
    const hits = uiHits(svgText)
    ok(hits.length === 0, `SVG 不含界面文案${hits.length ? '（命中：' + hits.join('、') + '）' : ''}`)
    ok(svgText.includes('族譜'), 'SVG 包含封面书名')
  }

  ok(pageErrors.length === 0, '浏览器无 JS 报错' + (pageErrors.length ? '：' + pageErrors.slice(0, 3).join(' | ') : ''))
} finally {
  // 恢复被测试切换的服务器设置
  try {
    await api('PUT', '/settings/family-surname', { xiuci: orig.xiuci, title_with_xiuci: orig.title_with_xiuci })
  } catch (e) { console.log('恢复设置失败（可手动检查）', e.message) }
  await b.close()
}

// 把干净 PDF 首页渲染成证据图（需要在浏览器关闭后执行）。
// 用「真实点击路径」那份：它和后面的 PNG 导出处于同一书名状态，便于做 PDF↔PNG 对照。
try {
  const pdf = path.join(OUT, 'cover-pdf-click-path.pdf')
  if (fs.existsSync(pdf)) {
    execFileSync('gs', ['-q', '-dNOPAUSE', '-dBATCH', '-sDEVICE=png16m', '-r80', '-dFirstPage=1', '-dLastPage=1', `-sOutputFile=${path.join(SHOTS, 'cover-pdf-ui-03-clean-pdf-page1.png')}`, pdf])
  }
} catch (e) { console.log('渲染 PDF 证据图失败', e.message) }

if (fail.length) { console.error(`\n=== 有失败项：${fail.length} ===\n` + fail.join('\n')); process.exit(1) }
console.log('\n=== 全部通过 ===')
