#!/usr/bin/env node
// 采集链接「外网访问地址」（settings.public_base_url）验收（真浏览器 + 接口）：
//   问题：管理员从局域网 IP 访问后台时，采集链接被拼成 http://192.168.x.x:端口/collect/<token>，别人手机微信打不开。
//   口径：设置里填了外网地址（可带端口/路径前缀）→ 采集链接一律用它做前缀；没填 → 回退当前访问地址 location.origin；
//         非法值提示且不落库；尾斜杠归一；「尝试自动获取」只认请求头里的公网域名，内网 IP 绝不自动填；
//         公开采集页仍免登录可打开。
// 用法：BASE=http://127.0.0.1:19831 USER_NAME=admin PASS=admin123 node tools/e2e-collect-public-url.mjs
// 依赖隔离空库（脚本自己建采集链接并清掉设置）；截图写到 docs/screenshots/
import { chromium } from '/vol1/@appshare/dsh/tools/node_modules/playwright/index.mjs'
import fs from 'node:fs'
import path from 'node:path'

const CHROME = process.env.CHROME || '/vol1/@appshare/dsh/dsh_home/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'
const BASE = process.env.BASE || 'http://127.0.0.1:19831'
const USER = process.env.USER_NAME || 'admin'
const PASS = process.env.PASS || 'admin123'
const OUT = process.env.SHOT_DIR || path.resolve('docs/screenshots')
fs.mkdirSync(OUT, { recursive: true })

const fail = []
const ok = (cond, msg) => { console.log((cond ? '✅ ' : '❌ ') + msg); if (!cond) fail.push(msg) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const ORIGIN = new URL(BASE).origin

const loginResp = await (await fetch(BASE + '/api/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: USER, password: PASS })
})).json()
if (!loginResp.token) { console.error('登录失败', JSON.stringify(loginResp).slice(0, 300)); process.exit(1) }
const TOKEN = loginResp.token

async function api(method, p, body, extraHeaders = {}) {
  const r = await fetch(BASE + '/api' + p, {
    method,
    headers: { Authorization: 'Bearer ' + TOKEN, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...extraHeaders },
    body: body !== undefined ? JSON.stringify(body) : undefined
  })
  const text = await r.text()
  let data
  try { data = JSON.parse(text) } catch (e) { data = text }
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status}: ${text.slice(0, 300)}`)
  return data
}

// ===== 准备：确保从「未设置外网地址」开始 =====
await api('PUT', '/settings/public-base-url', { public_base_url: '' })

const b = await chromium.launch({ executablePath: CHROME })
const adminCtx = await b.newContext({ viewport: { width: 1500, height: 1200 } })
await adminCtx.addInitScript(([t, u]) => {
  localStorage.setItem('token', t)
  localStorage.setItem('user', JSON.stringify({ ...u, need_change_pw: false }))
  if (u && u.id) localStorage.setItem('zupu_sponsor_shown:u' + u.id, '1')
}, [TOKEN, loginResp.user])
const page = await adminCtx.newPage()
const adminErrors = []
page.on('pageerror', e => adminErrors.push(String(e).slice(0, 300)))
page.on('console', m => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) adminErrors.push('[console] ' + m.text().slice(0, 200)) })

await page.goto(`${BASE}/settings`, { waitUntil: 'networkidle' })
await page.waitForSelector('.collect-base-form', { timeout: 15000 })

const baseForm = page.locator('.collect-base-form')
const itemByLabel = (label) => baseForm.locator('.el-form-item').filter({
  has: page.locator('.el-form-item__label', { hasText: new RegExp('^' + label + '$') })
})
const baseInput = itemByLabel('外网访问地址').locator('input').first()
const effInput = itemByLabel('当前生效链接前缀').locator('input').first()
const saveBtn = page.getByRole('button', { name: '保存外网地址' })
const detectBtn = page.getByRole('button', { name: '尝试自动获取' })
const tableInputs = page.locator('.collect-table .el-table__body input')
const messages = async () => (await page.locator('.el-message__content').allInnerTexts()).join(' | ')
async function waitMsg(re, timeout = 6000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const t = await messages()
    if (re.test(t)) return t
    await sleep(150)
  }
  return await messages()
}
async function tableLinks() {
  return await tableInputs.evaluateAll(els => els.map(e => e.value))
}
async function waitLinks(pred, timeout = 8000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const links = await tableLinks()
    if (links.length && pred(links)) return links
    await sleep(150)
  }
  return await tableLinks()
}
async function waitInput(loc, want, timeout = 8000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await loc.inputValue() === want) return true
    await sleep(150)
  }
  return (await loc.inputValue()) === want
}

// ===== A. 默认（未设置）→ 生效前缀 = 当前访问地址 =====
ok(await effInput.inputValue() === ORIGIN, `默认生效链接前缀 = 当前访问地址（${await effInput.inputValue()}）`)
ok((await baseForm.innerText()).includes('未设置外网地址'), '默认提示「未设置外网地址 → 跟随当前浏览器访问地址」')
ok((await page.locator('.collect-base-tip').innerText()).includes('仅局域网 IP 在别人手机微信里打不开'), '旁边有外网地址/微信可用性提示')

// ===== B. 未设置时生成链接 → 回退 location.origin（保持改前行为） =====
await page.getByRole('button', { name: '生成采集链接' }).click()
let links = await waitLinks(ls => ls.length > 0)
ok(links.length === 1 && links[0].startsWith(ORIGIN + '/collect/'), `未设置外网地址时链接回退当前访问地址：${links[0]}`)
const token0 = links[0].split('/collect/')[1]

// ===== C. 设置外网地址（带端口 + 尾斜杠）→ 已生成/新生成的链接都换前缀 =====
await baseInput.fill('https://zupu.test:8443/')
await saveBtn.click()
ok(await waitInput(baseInput, 'https://zupu.test:8443'), `尾斜杠已去掉：输入框归一为 ${await baseInput.inputValue()}`)
ok(/外网访问地址已保存/.test(await waitMsg(/外网访问地址已保存|保存失败/)), '保存外网地址成功提示')
ok(await effInput.inputValue() === 'https://zupu.test:8443', '当前生效链接前缀 = https://zupu.test:8443')
links = await waitLinks(ls => ls.length && ls.every(l => l.startsWith('https://zupu.test:8443/collect/')))
ok(links.length === 1 && links[0] === `https://zupu.test:8443/collect/${token0}`, `已生成的链接自动换前缀：${links[0]}`)
await page.locator('.el-card').filter({ has: page.locator('.collect-base-form') }).screenshot({ path: path.join(OUT, 'collect-public-url-settings.png') })

await page.getByRole('button', { name: '生成采集链接' }).click()
links = await waitLinks(ls => ls.length === 2)
ok(links.length === 2 && links.every(l => l.startsWith('https://zupu.test:8443/collect/')), '新生成的采集链接也带外网前缀（带端口）')
const token1 = links.find(l => l !== `https://zupu.test:8443/collect/${token0}`).split('/collect/')[1]
const apiTok = (await api('POST', '/collect-tokens', { note: '接口外链' }))
ok(apiTok.url === `https://zupu.test:8443/collect/${apiTok.token}`, `接口生成 token 也返回外网前缀链接：${apiTok.url}`)

// ===== D. 公开页仍免登录可打开（用链接路径请求通） =====
const pub = await (await fetch(`${ORIGIN}/api/collect/${token1}`)).json()
ok(pub.valid === true, '公开校验接口无需登录：valid=true')
const pathOnly = new URL(`https://zupu.test:8443/collect/${token1}`).pathname
const r = await fetch(ORIGIN + pathOnly)
const html = await r.text()
ok(r.status === 200 && /<div id="app">|<div id="app"|id="app"/.test(html), `链接路径 ${pathOnly} 返回 SPA 页面（HTTP ${r.status}）`)
const guestCtx = await b.newContext({ viewport: { width: 430, height: 900 } })
const guest = await guestCtx.newPage()
const guestErrors = []
guest.on('pageerror', e => guestErrors.push(String(e).slice(0, 300)))
await guest.goto(ORIGIN + pathOnly, { waitUntil: 'networkidle' })
const formShown = await guest.locator('.collect-form').isVisible().catch(() => false)
ok(formShown && new URL(guest.url()).pathname === pathOnly, `免登录打开采集页成功（未跳登录）：${guest.url()}`)
ok(!(await guest.locator('.collect-head').innerText()).includes('采集链接不可用'), '采集页正常渲染（不是「链接不可用」）')
await guest.screenshot({ path: path.join(OUT, 'collect-public-url-public.png'), fullPage: true })

// ===== E. 非法值提示且不落库 =====
await baseInput.fill('zupu.test:8443')
await saveBtn.click()
ok(/必须以 http:\/\/ 或 https:\/\/ 开头/.test(await waitMsg(/必须以 http:\/\/ 或 https:\/\/ 开头/)), '非法值（缺 scheme）给出明确提示')
await baseInput.fill('https://zupu.test:99999')
await saveBtn.click()
ok(/端口需为 1~65535|格式不正确/.test(await waitMsg(/端口需为 1~65535|格式不正确/)), '非法端口给出明确提示')
ok(await effInput.inputValue() === 'https://zupu.test:8443', '非法提交不改动已保存的外网地址')
ok((await api('GET', '/settings/public-base-url', undefined)).public_base_url === 'https://zupu.test:8443', '非法提交不落库（接口仍为 https://zupu.test:8443）')
links = await tableLinks()
ok(links.every(l => l.startsWith('https://zupu.test:8443/collect/')), '非法提交后采集链接前缀不变')

// ===== F. 路径前缀 + 尾斜杠归一 =====
await baseInput.fill('https://example.com/zupu/')
await saveBtn.click()
ok(await waitInput(baseInput, 'https://example.com/zupu'), `路径前缀保留、尾斜杠归一：${await baseInput.inputValue()}`)
ok(await waitInput(effInput, 'https://example.com/zupu'), '生效链接前缀 = https://example.com/zupu')
links = await waitLinks(ls => ls.length === 2 && ls.every(l => l.startsWith('https://example.com/zupu/collect/')))
ok(links.every(l => l.startsWith('https://example.com/zupu/collect/')), `带路径前缀时链接正确：${links[0]}`)

// ===== G. 清空 → 回退当前 origin =====
await baseInput.fill('')
await saveBtn.click()
ok(await waitInput(effInput, ORIGIN), `清空后生效前缀回退当前访问地址：${await effInput.inputValue()}`)
ok(/已清空/.test(await waitMsg(/已清空|保存失败/)), '清空外网地址有成功提示')
links = await waitLinks(ls => ls.length === 2 && ls.every(l => l.startsWith(ORIGIN + '/collect/')))
ok(links.every(l => l.startsWith(ORIGIN + '/collect/')), '清空后采集链接回退当前访问地址')
ok((await api('GET', '/settings/public-base-url', undefined)).public_base_url === '', '清空后接口 public_base_url 为空')

// ===== H. 「尝试自动获取」：从内网/本机访问 → 绝不把内网地址填成外网地址 =====
await baseInput.fill('')
await detectBtn.click()
const warn = await waitMsg(/局域网|本机地址|手动填写|识别到公网|无法/)
ok(/局域网|本机地址|手动填写/.test(warn), `从本机/内网访问时提示需手动填写：${warn.slice(0, 120)}`)
await sleep(300)
ok(await baseInput.inputValue() === '', '自动获取不会把内网 IP 填成外网地址（输入框保持为空）')
const detectText = await baseForm.innerText()
ok(detectText.includes('局域网') || detectText.includes('手动填写'), '界面说明了自动获取的来源与限制')

// 反代带 X-Forwarded-Host / X-Forwarded-Proto（公网域名）→ 能识别候选值并说明来源
const det = await api('GET', '/settings/public-base-url/detect', undefined, {
  'X-Forwarded-Host': 'zupu.example.com:8443', 'X-Forwarded-Proto': 'https'
})
ok(det.detected_base_url === 'https://zupu.example.com:8443' && det.from === 'X-Forwarded-Host' && det.proto_from === 'X-Forwarded-Proto',
  `反代头公网域名可识别：${det.detected_base_url}（来源 ${det.from} / ${det.proto_from}）`)
const detPriv = await api('GET', '/settings/public-base-url/detect', undefined, {
  'X-Forwarded-Host': '192.168.1.10:8080', 'X-Forwarded-Proto': 'http'
})
ok(detPriv.detected_base_url === '' && detPriv.is_private === true, '反代头是内网 IP 时不给出候选值')

// ===== I. 权限：未登录不能读写外网地址设置 =====
const rNoAuth = await fetch(BASE + '/api/settings/public-base-url')
ok(rNoAuth.status === 401 || rNoAuth.status === 403, `未登录读写外网地址设置被拒（HTTP ${rNoAuth.status}）`)

ok(adminErrors.length === 0 && guestErrors.length === 0, `页面无 JS 报错（admin:${adminErrors.length} guest:${guestErrors.length}）${adminErrors.concat(guestErrors).slice(0, 2).join(' ; ')}`)

// 收尾：清空外网地址，避免影响后续测试
await api('PUT', '/settings/public-base-url', { public_base_url: '' })
await b.close()
if (fail.length) { console.log(`\n❌ ${fail.length} 项失败`); process.exit(1) }
console.log('\n✅ 全部通过')
