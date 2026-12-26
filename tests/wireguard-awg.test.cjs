'use strict'
/**
 * WireGuard / AmneziaWG URI 解析导出 + 订阅归一 + sing-box 跳过 + TLS-IP 无 SNI 告警回归
 * 运行: node tests/wireguard-awg.test.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message || e)); console.log('  FAIL ' + name + ' -> ' + (e && e.message || e)) }
}
function assert(c, m) { if (!c) throw new Error(m || 'assert failed') }

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-wg-'))
const build = (entry, out) => {
  execFileSync(path.join(ROOT, 'node_modules/.bin/esbuild'),
    [path.join(ROOT, entry), '--bundle', '--platform=node', '--format=cjs', '--external:electron', '--outfile=' + out],
    { stdio: ['ignore', 'pipe', 'pipe'] })
}
const spJs = path.join(tmpDir, 'share-protocols.cjs')
const subJs = path.join(tmpDir, 'subscription.cjs')
const neJs = path.join(tmpDir, 'node-edit.cjs')
build('src/main/share-protocols.ts', spJs)
process.env.IMROCKET_USER_DATA = tmpDir
process.env.IMROCKET_RESOURCES_DIR = path.join(ROOT, 'resources')
require(path.join(ROOT, 'src/worker/preload.cjs'))
build('src/main/node-edit.ts', neJs)
const sp = require(spJs)
const ne = require(neJs)

// 32 字节 base64 密钥（合法 WireGuard 密钥长度）
const K1 = Buffer.alloc(32, 1).toString('base64')
const K2 = Buffer.alloc(32, 2).toString('base64')
const K3 = Buffer.alloc(32, 3).toString('base64')

test('parseWireguardUri: wireguard:// 基础字段', () => {
  const uri = `wireguard://${encodeURIComponent(K1)}@wg.example.com:51820?publickey=${encodeURIComponent(K2)}&address=10.0.0.2%2F32%2Cfd00%3A%3A2%2F128&mtu=1420&persistent-keepalive=25#%E6%B5%8B%E8%AF%95WG`
  const p = sp.parseWireguardUri(uri)
  assert(p && p.type === 'wireguard', 'type')
  assert(p.name === '测试WG', 'name decoded')
  assert(p.server === 'wg.example.com' && p.port === 51820, 'server/port')
  assert(p['private-key'] === K1 && p['public-key'] === K2, 'keys')
  assert(p.ip === '10.0.0.2/32' && p.ipv6 === 'fd00::2/128', 'ip/ipv6')
  assert(p.mtu === 1420 && p['persistent-keepalive'] === 25, 'mtu/keepalive')
  assert(!p['amnezia-wg-option'], 'plain wireguard no awg option')
})

test('parseWireguardUri: awg:// 携带 amnezia-wg-option 并透传参数', () => {
  const uri = `awg://${encodeURIComponent(K1)}@1.2.3.4:443?publickey=${encodeURIComponent(K2)}&presharedkey=${encodeURIComponent(K3)}&address=10.1.0.2/32&jc=4&jmin=40&jmax=70&s1=12&s2=34&h1=123456&h2=234567&h3=345678&h4=456789&i1=abc&random-trailers=1&disable-cookies=0#AWG`
  const p = sp.parseWireguardUri(uri)
  assert(p && p.type === 'wireguard', 'type normalized to wireguard')
  assert(p['pre-shared-key'] === K3, 'psk')
  const o = p['amnezia-wg-option']
  assert(o && o.jc === 4 && o.jmin === 40 && o.jmax === 70 && o.s1 === 12 && o.s2 === 34, 'numeric awg fields')
  assert(o.h1 === '123456' && o.i1 === 'abc', 'string awg fields')
  assert(o['random-trailers'] === true && o['disable-cookies'] === false, 'bool awg fields')
})

test('parseWireguardUri: 非法密钥/缺地址返回 null', () => {
  assert(sp.parseWireguardUri(`wireguard://bad@1.2.3.4:51820?publickey=${encodeURIComponent(K2)}&address=10.0.0.2/32`) === null, 'bad priv')
  assert(sp.parseWireguardUri(`wireguard://${encodeURIComponent(K1)}@1.2.3.4:51820?publickey=${encodeURIComponent(K2)}`) === null, 'missing address')
  assert(sp.parseWireguardUri(`wireguard://${encodeURIComponent(K1)}@1.2.3.4:51820?publickey=xxxx&address=10.0.0.2/32`) === null, 'bad pub')
})

test('parseExtraUri 路由 wireguard/awg/amneziawg 且 PROTO_URI_RE 识别', () => {
  assert(sp.PROTO_URI_RE.test('awg://x@1.2.3.4:1'), 'PROTO_URI_RE awg')
  assert(sp.PROTO_URI_RE.test('wireguard://x@1.2.3.4:1'), 'PROTO_URI_RE wireguard')
  const uri = `amneziawg://${encodeURIComponent(K1)}@1.2.3.4:51820?publickey=${encodeURIComponent(K2)}&address=10.0.0.2/32&jc=3#X`
  const p = sp.parseExtraUri(uri)
  assert(p && p.type === 'wireguard' && p['amnezia-wg-option'] && p['amnezia-wg-option'].jc === 3, 'parseExtraUri')
})

test('toExtraUri 导出 wireguard / awg 可往返', () => {
  const base = { type: 'wireguard', name: 'N', server: '1.2.3.4', port: 51820, 'private-key': K1, 'public-key': K2, ip: '10.0.0.2/32', mtu: 1280 }
  const u1 = sp.toExtraUri(base)
  assert(u1.startsWith('wireguard://'), 'plain scheme')
  const r1 = sp.parseWireguardUri(u1)
  assert(r1['private-key'] === K1 && r1['public-key'] === K2 && r1.ip === '10.0.0.2/32' && r1.mtu === 1280, 'plain roundtrip')
  const u2 = sp.toExtraUri({ ...base, 'amnezia-wg-option': { jc: 4, jmin: 40, jmax: 70, s1: 10, s2: 20, h1: '111', 'random-trailers': true } })
  assert(u2.startsWith('awg://'), 'awg scheme')
  const r2 = sp.parseWireguardUri(u2)
  const o = r2['amnezia-wg-option']
  assert(o && o.jc === 4 && o.jmin === 40 && o.h1 === '111' && o['random-trailers'] === true, 'awg roundtrip')
})

test('node-edit analyzeNodeTls: IP+TLS 无 SNI 告警并从节点名提取候选 SNI', () => {
  const a = ne.analyzeNodeTls({ type: 'vless', name: '🇺🇸 US 01.example.com', server: '1.2.3.4', port: 443, tls: true })
  assert(a.sniWarning && a.suggestedSni === 'example.com', 'suggest domain from name')
  const b = ne.analyzeNodeTls({ type: 'vless', name: 'IP节点', server: '1.2.3.4', port: 443, tls: true })
  assert(b.sniWarning && !b.suggestedSni, 'warning without suggestion')
  const c = ne.analyzeNodeTls({ type: 'vless', name: 'x', server: '1.2.3.4', port: 443, tls: true, sni: 'example.com' })
  assert(!c.sniWarning, 'has sni no warning')
  const d = ne.analyzeNodeTls({ type: 'vless', name: 'x', server: 'example.com', port: 443, tls: true })
  assert(!d.sniWarning, 'domain server no warning')
  const e = ne.analyzeNodeTls({ type: 'vless', name: 'x', server: '1.2.3.4', port: 80, tls: false })
  assert(!e.sniWarning, 'plaintext no warning')
  const f = ne.analyzeNodeTls({ type: 'trojan', name: 'JP node.example.org', server: '2001:db8::1', port: 443, password: 'p' })
  assert(f.sniWarning && f.suggestedSni === 'node.example.org', 'ipv6 trojan warning')
})

test('源码接线：sing-box 遇 AmneziaWG 明确跳过 + 原生/Electron 详情渲染告警', () => {
  const sub = fs.readFileSync(path.join(ROOT, 'src/main/subscription.ts'), 'utf8')
  assert(/AmneziaWG 仅支持 mihomo 内核/.test(sub), 'sing-box skip reason')
  assert(/normalizeWireguardShape/.test(sub), 'normalize helper wired')
  const eng = fs.readFileSync(path.join(ROOT, 'native/shell/Engine.swift'), 'utf8')
  assert(/_sniWarning/.test(eng) && /_suggestedSni/.test(eng), 'Engine injects meta')
  const ui = fs.readFileSync(path.join(ROOT, 'native/shell/AppUI.swift'), 'utf8')
  assert(/sniWarningBanner/.test(ui) && /quickFixSni/.test(ui), 'native UI banner')
  const vue = fs.readFileSync(path.join(ROOT, 'src/renderer/src/views/NodesView.vue'), 'utf8')
  assert(/edit-sni-warn/.test(vue) && /quickFixSni/.test(vue), 'electron UI banner')
})

process.on('exit', () => { try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {} })
console.log(`\nPASS=${pass} FAIL=${fail}`)
if (fail) { console.log('FAILURES:'); for (const f of failures) console.log('  - ' + f); process.exit(1) }
