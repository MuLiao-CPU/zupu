// 采集链接拼接单测（node --test frontend/tests/collectLink.test.mjs）
// 问题：管理员从局域网 IP 访问后台时，采集链接被拼成局域网 IP，微信里打不开。
// 口径：后端给了 url（外网访问地址 + /collect/<token>）就用它；否则用已知的 public_base_url；
//       都没有才回退当前访问地址 location.origin（保持旧行为）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { collectLinkFor, normalizeBaseUrl } from '../src/utils/collectLink.js'

test('设置页读取后端返回的 url（带外网地址前缀）', () => {
  const link = collectLinkFor('tok123', {
    url: 'https://zupu.test:8443/collect/tok123',
    origin: 'http://192.168.1.5:8080'
  })
  assert.equal(link, 'https://zupu.test:8443/collect/tok123')
})

test('后端未给 url 时用已知 public_base_url 拼（兼容旧后端）', () => {
  const link = collectLinkFor('tok123', {
    publicBaseUrl: 'https://zupu.test:8443/',
    origin: 'http://192.168.1.5:8080'
  })
  assert.equal(link, 'https://zupu.test:8443/collect/tok123')
})

test('都没设置时回退当前访问地址 location.origin（保持改前行为）', () => {
  const link = collectLinkFor('tok123', { origin: 'https://zupu.example.com:443' })
  assert.equal(link, 'https://zupu.example.com:443/collect/tok123')
  // 从局域网 IP 访问且未设置外网地址 → 仍是局域网地址（不做猜测，UI 会提示需要填写）
  assert.equal(
    collectLinkFor('tok123', { url: '', publicBaseUrl: '', origin: 'http://192.168.1.5:8080' }),
    'http://192.168.1.5:8080/collect/tok123'
  )
})

test('带路径前缀的外网地址原样保留，尾斜杠归一', () => {
  assert.equal(normalizeBaseUrl(' https://example.com/zupu/ '), 'https://example.com/zupu')
  assert.equal(normalizeBaseUrl('https://example.com/'), 'https://example.com')
  assert.equal(normalizeBaseUrl(''), '')
  assert.equal(
    collectLinkFor('tok', { publicBaseUrl: 'https://example.com/zupu', origin: 'http://192.168.1.5:8080' }),
    'https://example.com/zupu/collect/tok'
  )
})

test('设置页模板：采集链接走 collectLinkFor，且不再硬编码 location.origin 拼链接', () => {
  const vue = readFileSync(new URL('../src/views/SettingsView.vue', import.meta.url), 'utf8')
  assert.match(vue, /collectLinkFor\(t\.token/)
  assert.match(vue, /public_base_url/)
  assert.doesNotMatch(vue, /function collectLink\(t\)\s*\{\s*return `\$\{location\.origin\}\/collect/)
})
