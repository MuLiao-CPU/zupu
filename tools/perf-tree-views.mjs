#!/usr/bin/env node
// 三张世系图（宝塔式 / 纯文字连线 / 苏式垂吊图）性能基线 & 回归测量
// 用法：
//   BASE=http://127.0.0.1:19610 USER_NAME=admin PASS=admin123 \
//   OUT=/vol1/@appshare/dsh/buildtmp/perf-tree node tools/perf-tree-views.mjs
// 可选：PROFILE=1 额外用 CDP Profiler 抓 pan 期间热点函数（dev/带 sourcemap 更易读）
// 输出：OUT/perf-<label>.json + 控制台摘要。只读接口，不改数据。
import { chromium } from '/vol1/@appshare/dsh/tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'

const CHROME = process.env.CHROME || '/vol1/@appshare/dsh/dsh_home/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
const BASE = process.env.BASE || 'http://127.0.0.1:19610'
const USER = process.env.USER_NAME || 'admin'
const PASS = process.env.PASS || ''
const OUT = process.env.OUT || '/vol1/@appshare/dsh/buildtmp/perf-tree'
const LABEL = process.env.LABEL || 'run'
const PROFILE = process.env.PROFILE === '1'
const REPEAT = Math.max(1, Number(process.env.REPEAT || 1))
if (!PASS) { console.error('缺少 PASS 环境变量'); process.exit(1) }
fs.mkdirSync(OUT, { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))

const login = await (await fetch(BASE + '/api/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: USER, password: PASS })
})).json()
if (!login.token) { console.error('登录失败', JSON.stringify(login).slice(0, 300)); process.exit(1) }

const VIEWS = [
  { key: 'tree', path: '/tree', nodeSel: '.node-group', label: '宝塔式' },
  { key: 'text', path: '/texttree', nodeSel: '.t-node', label: '纯文字连线' },
  { key: 'su', path: '/sutree', nodeSel: '.s-node-group', label: '苏式垂吊图' }
]

function stats(arr) {
  if (!arr.length) return null
  const s = [...arr].sort((a, b) => a - b)
  const sum = s.reduce((a, b) => a + b, 0)
  const p = q => s[Math.min(s.length - 1, Math.floor(q * s.length))]
  return {
    n: s.length,
    avg: +(sum / s.length).toFixed(2),
    p50: +p(0.5).toFixed(2),
    p95: +p(0.95).toFixed(2),
    max: +s[s.length - 1].toFixed(2),
    over25: s.filter(x => x > 25).length,
    over50: s.filter(x => x > 50).length
  }
}

async function metrics(client) {
  const { metrics: m } = await client.send('Performance.getMetrics')
  const o = {}
  for (const x of m) o[x.name] = x.value
  return {
    script: o.ScriptDuration || 0,
    task: o.TaskDuration || 0,
    layout: o.LayoutDuration || 0,
    style: o.RecalcStyleDuration || 0,
    nodes: o.Nodes || 0,
    listeners: o.JSEventListeners || 0
  }
}
const diff = (a, b) => ({
  script: +((b.script - a.script) * 1000).toFixed(1),
  task: +((b.task - a.task) * 1000).toFixed(1),
  layout: +((b.layout - a.layout) * 1000).toFixed(1),
  style: +((b.style - a.style) * 1000).toFixed(1)
})

// 首屏渲染观察：任意节点出现时间 + 节点数最后一次变化时间
const INIT_PERF = nodeSel => {
  window.__perf = { firstAt: 0, lastChangeAt: 0, count: 0, nodeSel }
  const check = () => {
    const c = document.querySelectorAll(window.__perf.nodeSel).length
    if (c !== window.__perf.count) {
      window.__perf.count = c
      window.__perf.lastChangeAt = performance.now()
      if (c > 0 && !window.__perf.firstAt) window.__perf.firstAt = performance.now()
    }
  }
  new MutationObserver(check).observe(document.documentElement, { childList: true, subtree: true })
  const loop = () => { check(); requestAnimationFrame(loop) }
  requestAnimationFrame(loop)
}

async function runView(browser, view) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1100 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(([t, u, nodeSel]) => {
    localStorage.setItem('token', t)
    localStorage.setItem('user', JSON.stringify(u))
    if (u && u.id) localStorage.setItem('zupu_sponsor_shown:u' + u.id, '1')
    localStorage.removeItem('branchCtx')
    window.__perf = { firstAt: 0, lastChangeAt: 0, count: 0, nodeSel }
    window.__perfStop = false
    const check = () => {
      const c = document.querySelectorAll(window.__perf.nodeSel).length
      if (c !== window.__perf.count) {
        window.__perf.count = c
        window.__perf.lastChangeAt = performance.now()
        if (c > 0 && !window.__perf.firstAt) window.__perf.firstAt = performance.now()
      }
    }
    const loop = () => { if (window.__perfStop) return; check(); requestAnimationFrame(loop) }
    requestAnimationFrame(loop)
  }, [login.token, login.user, view.nodeSel])

  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e).slice(0, 300)))
  const client = await ctx.newCDPSession(page)
  await client.send('Performance.enable')

  const t0 = Date.now()
  await page.goto(BASE + view.path, { waitUntil: 'load' })
  const loadWall = Date.now() - t0
  // 等节点出现 + 数量稳定 600ms
  await page.waitForFunction(sel => document.querySelectorAll(sel).length > 0, view.nodeSel, { timeout: 60000 })
  let stable = 0
  for (let i = 0; i < 200; i++) {
    const p = await page.evaluate(() => ({ now: performance.now(), last: window.__perf.lastChangeAt, count: window.__perf.count }))
    if (p.now - p.last > 600) { stable = p.last; break }
    await sleep(100)
  }
  const timing = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0]
    return {
      dcl: nav ? nav.domContentLoadedEventEnd : 0,
      load: nav ? nav.loadEventEnd : 0,
      firstAt: window.__perf.firstAt,
      lastChangeAt: window.__perf.lastChangeAt,
      count: window.__perf.count
    }
  })
  timing.readyAt = stable || timing.lastChangeAt
  await page.evaluate(() => { window.__perfStop = true })
  await sleep(300)

  const dom = await page.evaluate(sel => ({
    total: document.querySelectorAll('*').length,
    nodes: document.querySelectorAll(sel).length,
    paths: document.querySelectorAll('svg path').length,
    texts: document.querySelectorAll('svg text, svg tspan').length,
    circles: document.querySelectorAll('svg circle').length,
    images: document.querySelectorAll('svg image').length,
    svgNodes: document.querySelectorAll('svg *').length
  }), view.nodeSel)

  const box = await page.locator('.canvas-wrap').first().boundingBox()
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2

  // ===== 拖动 / 平移 =====
  await page.evaluate(() => {
    document.querySelector('.canvas-wrap').scrollTo?.(0, 0)
    window.__frames = []
    window.__frameT = []
    window.__run = true
    let last = performance.now()
    const tick = t => { if (!window.__run) return; window.__frames.push(t - last); window.__frameT.push(t); last = t; requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
    window.__lt = []
    try {
      window.__ltObs = new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lt.push(e.duration) })
      window.__ltObs.observe({ entryTypes: ['longtask'] })
    } catch (e) {}
  })
  await page.evaluate(() => { window.__frameT = []; window.__t0 = 0; window.__t1 = 0 })
  const mBefore = await metrics(client)
  const panStart = Date.now()
  await page.evaluate(() => { window.__t0 = performance.now() })
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  await page.mouse.move(cx - 320, cy - 190, { steps: 40 })
  await page.mouse.up()
  await page.evaluate(() => { window.__t1 = performance.now() })
  const panWall = Date.now() - panStart
  await sleep(200)
  const mAfter = await metrics(client)
  const pan = await page.evaluate(() => {
    const frames = []
    for (let i = 0; i < window.__frames.length; i++) {
      const t = window.__frameT[i]
      if (t >= window.__t0 && t <= window.__t1) frames.push(window.__frames[i])
    }
    return { frames, lt: window.__lt.slice(), allFrames: window.__frames.length, activeFrames: frames.length }
  })
  const panStats = stats(pan.frames)
  const panJs = diff(mBefore, mAfter)

  // ===== 滚轮缩放（每帧派发一次 wheel，模拟连续滚轮）=====
  const resetBtn = page.locator('.toolbar button:has-text("重置"), .toolbar button:has-text("复位")').first()
  if (await resetBtn.count()) { await resetBtn.click(); await sleep(600) }
  const mBeforeZoom = await metrics(client)
  await page.evaluate(() => {
    const el = document.querySelector('.canvas-wrap')
    let i = 0
    window.__run = false
    window.__frames = []
    window.__zoomDone = false
    window.__lt = []
    let last = performance.now()
    window.__run = true
    const tick = t => { if (!window.__run) return; window.__frames.push(t - last); last = t; requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
    const step = () => {
      const r = el.getBoundingClientRect()
      const cx2 = r.left + r.width / 2
      const cy2 = r.top + r.height / 2
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: i % 2 === 0 ? 100 : -100, clientX: cx2, clientY: cy2, bubbles: true, cancelable: true }))
      i++
      if (i < 24) requestAnimationFrame(step)
      else window.__zoomDone = true
    }
    requestAnimationFrame(step)
  })
  await page.waitForFunction(() => window.__zoomDone, null, { timeout: 30000 })
  await sleep(250)
  const mAfterZoom = await metrics(client)
  const zoom = await page.evaluate(() => ({ frames: window.__frames.splice(0), lt: window.__lt.slice() }))
  const zoomStats = stats(zoom.frames)
  const zoomJs = diff(mBeforeZoom, mAfterZoom)

  // ===== 可选：pan 期间 CDP 采样热点 =====
  let profile = null
  if (PROFILE) {
    // 复位到 fit（点重置）再采样
    const resetBtn = page.locator('.toolbar button:has-text("重置"), .toolbar button:has-text("复位")').first()
    if (await resetBtn.count()) { await resetBtn.click(); await sleep(500) }
    await client.send('Profiler.enable')
    await client.send('Profiler.setSamplingInterval', { interval: 200 })
    await client.send('Profiler.start')
    await page.mouse.move(cx, cy)
    await page.mouse.down()
    await page.mouse.move(cx + 280, cy + 160, { steps: 30 })
    await page.mouse.up()
    await sleep(200)
    const { profile: prof } = await client.send('Profiler.stop')
    const byNode = new Map(prof.nodes.map(n => [n.id, n]))
    const self = new Map()
    const dt = prof.timeDeltas || []
    for (let i = 0; i < (prof.samples || []).length; i++) {
      const n = byNode.get(prof.samples[i])
      if (!n) continue
      const cf = n.callFrame
      const key = `${cf.functionName || '(anonymous)'} @ ${(cf.url || '').split('/').pop().split('?')[0]}:${cf.lineNumber + 1}`
      self.set(key, (self.get(key) || 0) + (dt[i] || 0))
    }
    profile = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 18).map(([k, us]) => ({ fn: k, ms: +(us / 1000).toFixed(1) }))
  }

  const result = {
    view: view.key,
    label: view.label,
    timing: {
      loadWallMs: loadWall,
      dclMs: +timing.dcl.toFixed(1),
      loadMs: +timing.load.toFixed(1),
      firstNodeMs: +timing.firstAt.toFixed(1),
      readyMs: +timing.readyAt.toFixed(1),
      loadToReadyMs: +(timing.readyAt - timing.load).toFixed(1)
    },
    dom,
    pan: {
      wallMs: panWall,
      frames: panStats,
      longTasks: pan.lt.length,
      longTaskMs: +pan.lt.reduce((a, b) => a + b, 0).toFixed(1),
      jsMs: panJs.script,
      jsPerFrameMs: panStats ? +(panJs.script / panStats.n).toFixed(2) : null,
      taskMs: panJs.task,
      layoutMs: panJs.layout,
      styleMs: panJs.style
    },
    zoom: {
      frames: zoomStats,
      longTasks: zoom.lt.length,
      longTaskMs: +zoom.lt.reduce((a, b) => a + b, 0).toFixed(1),
      jsMs: zoomJs.script,
      jsPerFrameMs: zoomStats ? +(zoomJs.script / zoomStats.n).toFixed(2) : null,
      taskMs: zoomJs.task,
      layoutMs: zoomJs.layout,
      styleMs: zoomJs.style
    },
    profile,
    errors
  }
  await page.screenshot({ path: `${OUT}/${LABEL}-${view.key}.png` })
  await ctx.close()
  return result
}

const browser = await chromium.launch({ executablePath: CHROME })
const all = []
const med = arr => {
  const s = arr.filter(x => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b)
  if (!s.length) return null
  return s[Math.floor(s.length / 2)]
}
for (const v of VIEWS) {
  console.log('▶', v.label, v.path, REPEAT > 1 ? `×${REPEAT}` : '')
  const runs = []
  for (let i = 0; i < REPEAT; i++) {
    const r = await runView(browser, v)
    runs.push(r)
    console.log('  run', i + 1, JSON.stringify({
      readyMs: r.timing.readyMs,
      frameP95: r.pan.frames?.p95,
      panTaskMs: r.pan.taskMs,
      zoomP95: r.zoom.frames?.p95,
      zoomTaskMs: r.zoom.taskMs,
      longTasksZoom: r.zoom.longTasks
    }))
  }
  const first = runs[0]
  const agg = {
    view: v.key, label: v.label, runs: runs.length,
    timing: {
      readyMs: med(runs.map(r => r.timing.readyMs)),
      loadToReadyMs: med(runs.map(r => r.timing.loadToReadyMs)),
      firstNodeMs: med(runs.map(r => r.timing.firstNodeMs)),
      loadMs: med(runs.map(r => r.timing.loadMs))
    },
    dom: first.dom,
    pan: {
      frameAvg: med(runs.map(r => r.pan.frames?.avg)),
      frameP95: med(runs.map(r => r.pan.frames?.p95)),
      frameMax: med(runs.map(r => r.pan.frames?.max)),
      over25: med(runs.map(r => r.pan.frames?.over25)),
      longTasks: med(runs.map(r => r.pan.longTasks)),
      taskMs: med(runs.map(r => r.pan.taskMs)),
      jsMs: med(runs.map(r => r.pan.jsMs)),
      layoutMs: med(runs.map(r => r.pan.layoutMs))
    },
    zoom: {
      frameAvg: med(runs.map(r => r.zoom.frames?.avg)),
      frameP95: med(runs.map(r => r.zoom.frames?.p95)),
      frameMax: med(runs.map(r => r.zoom.frames?.max)),
      over25: med(runs.map(r => r.zoom.frames?.over25)),
      over50: med(runs.map(r => r.zoom.frames?.over50)),
      longTasks: med(runs.map(r => r.zoom.longTasks)),
      taskMs: med(runs.map(r => r.zoom.taskMs)),
      jsMs: med(runs.map(r => r.zoom.jsMs)),
      layoutMs: med(runs.map(r => r.zoom.layoutMs))
    },
    profile: first.profile,
    errors: runs.flatMap(r => r.errors)
  }
  all.push(agg)
  console.log('◆', JSON.stringify({
    view: v.key, readyMs: agg.timing.readyMs, loadToReadyMs: agg.timing.loadToReadyMs,
    nodes: agg.dom.nodes, dom: agg.dom.total,
    panP95: agg.pan.frameP95, panTaskMs: agg.pan.taskMs,
    zoomP95: agg.zoom.frameP95, zoomTaskMs: agg.zoom.taskMs, zoomLongTasks: agg.zoom.longTasks,
    zoomOver25: agg.zoom.over25
  }))
}
await browser.close()
fs.writeFileSync(`${OUT}/perf-${LABEL}.json`, JSON.stringify({ base: BASE, at: new Date().toISOString(), label: LABEL, repeat: REPEAT, views: all }, null, 2))
console.log('saved', `${OUT}/perf-${LABEL}.json`)
