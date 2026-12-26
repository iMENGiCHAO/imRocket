'use strict'
/**
 * ZeroTier / Mieru 长尾协议：订阅识别、归一校验、mihomo 实测配置生成、sing-box 跳过原因、节点编辑
 * 运行: node tests/advanced-protocols.test.cjs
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-adv-'))
const bundle = (entry, out) => execFileSync(path.join(ROOT, 'node_modules/.bin/esbuild'),
  [path.join(ROOT, entry), '--bundle', '--platform=node', '--format=cjs', '--external:electron', '--external:js-yaml', '--outfile=' + out],
  { stdio: ['ignore', 'pipe', 'pipe'] })
process.env.NODE_PATH = path.join(ROOT, 'node_modules'); require('module').Module._initPaths()
const subJs = path.join(tmp, 'sub.cjs'), neJs = path.join(tmp, 'ne.cjs')
bundle('src/main/subscription.ts', subJs)
process.env.IMROCKET_USER_DATA = path.join(tmp, 'data'); fs.mkdirSync(process.env.IMROCKET_USER_DATA)
process.env.IMROCKET_RESOURCES_DIR = path.join(ROOT, 'resources')
require(path.join(ROOT, 'src/worker/preload.cjs'))
bundle('src/main/node-edit.ts', neJs)
const sub = require(subJs)
const ne = require(neJs)
const yaml = require('js-yaml')

const YAML = `proxies:
  - name: ZT-Home
    type: ZeroTier
    network: 8056C2E21C000001
    mtu: 2800
  - name: Mieru-JP
    type: Mieru
    server: 1.2.3.4
    port: 443
    transport: tcp
    username: user1
    password: pass1
    port-range: 20000-30000
rules:
  - MATCH,PROXY
`

test('解析 YAML：ZeroTier/Mieru 归一（类型小写、network 小写、transport 大写）并保留字段', () => {
  const parsed = sub.parseSubscriptionText(YAML)
  assert(parsed.proxies.length === 2, '2 proxies')
  const zt = parsed.proxies[0]
  assert(zt.type === 'zerotier' && zt.network === '8056c2e21c000001' && zt.mtu === 2800, 'zt normalized')
  const m = parsed.proxies[1]
  assert(m.type === 'mieru' && m.transport === 'TCP' && m.username === 'user1' && m['port-range'] === '20000-30000', 'mieru normalized')
  assert(sub.isValidProxy(zt) === true && sub.isValidProxy(m) === true, 'both valid')
})

test('校验：非法 ZeroTier network / 缺用户名 / 非法 transport / 倒置端口范围被拒', () => {
  assert(sub.isValidProxy({ type: 'zerotier', network: 'xyz' }) === false, 'bad zt network')
  assert(sub.isValidProxy({ type: 'zerotier' }) === false, 'missing network')
  assert(sub.isValidProxy({ type: 'mieru', server: '1.2.3.4', port: 443, transport: 'TCP', username: '', password: 'p' }) === false, 'missing user')
  assert(sub.isValidProxy({ type: 'mieru', server: '1.2.3.4', port: 443, transport: 'QUIC', username: 'u', password: 'p' }) === false, 'bad transport')
  assert(sub.isValidProxy({ type: 'mieru', server: '1.2.3.4', port: 443, transport: 'TCP', username: 'u', password: 'p', 'port-range': '30000-20000' }) === false, 'bad port range')
  assert(sub.isValidProxy({ type: 'mieru', server: '1.2.3.4', port: 443, transport: 'UDP', username: 'u', password: 'p', 'port-range': '443:500' }) === true, 'valid UDP range')
})

test('buildConfig 生成的 mihomo 配置真实通过随包 mihomo -t 校验', () => {
  const parsed = sub.parseSubscriptionText(YAML)
  const cfg = sub.buildConfig(parsed.proxies, parsed.rules, { mode: 'rule', mixedPort: 17897, controllerPort: 19090, tun: { enable: false } })
  const doc = yaml.load(cfg)
  const zt = doc.proxies.find((p) => p.name === 'ZT-Home')
  const m = doc.proxies.find((p) => p.name === 'Mieru-JP')
  assert(zt && zt.type === 'zerotier' && zt.network === '8056c2e21c000001', 'zt in config')
  assert(m && m.type === 'mieru' && m.transport === 'TCP', 'mieru in config')
  const dir = path.join(tmp, 'mh'); fs.mkdirSync(dir, { recursive: true })
  for (const gf of ['geosite.dat', 'country.mmdb', 'ASN.mmdb']) fs.copyFileSync(path.join(ROOT, 'resources/geo', gf), path.join(dir, gf))
  const file = path.join(dir, 'config.yaml'); fs.writeFileSync(file, cfg)
  const rr = require('node:child_process').spawnSync(path.join(ROOT, 'resources/bin/mihomo-x64'), ['-t', '-d', dir, '-f', file], { encoding: 'utf8' })
  assert(/test is successful/.test(rr.stdout + rr.stderr), 'mihomo validates config: ' + (rr.stdout + rr.stderr).slice(-500))
})

test('sing-box 转换对 ZeroTier / Mieru 给出明确跳过原因', () => {
  assert(/ZeroTier 仅支持 mihomo/.test(sub.mihomoProxyToSingboxOutbound({ type: 'zerotier', network: '8056c2e21c000001' }).reason || ''), 'zt reason')
  assert(/Mieru 仅支持 mihomo/.test(sub.mihomoProxyToSingboxOutbound({ type: 'mieru', server: '1.2.3.4', port: 443, transport: 'TCP', username: 'u', password: 'p' }).reason || ''), 'mieru reason')
})

test('节点编辑：ZeroTier 只改 name/network；Mieru 校验用户名密码与 transport；写回订阅', () => {
  const subs = [{ id: 's1', name: 'S', content: YAML, nodeCount: 2 }]
  const settings = {}
  const r1 = ne.applyNodePatch(subs, settings, 'ZT-Home', { name: 'ZT-New', network: 'aabbccddeeff0011' })
  assert(r1.ok && r1.name === 'ZT-New', 'zt patch ok: ' + JSON.stringify(r1))
  let p1 = ne.findNodeTarget(subs, 'ZT-New').proxy
  assert(p1.network === 'aabbccddeeff0011' && p1.type === 'zerotier', 'zt patched')
  const r2 = ne.applyNodePatch(subs, settings, 'ZT-New', { name: 'ZT-New', network: 'bad' })
  assert(!r2.ok && /16 位十六进制/.test(r2.message), 'zt bad net rejected')
  const r3 = ne.applyNodePatch(subs, settings, 'Mieru-JP', { name: 'Mieru-JP', server: '1.2.3.4', port: 443, transport: 'udp', username: 'u2', password: 'p2' })
  assert(r3.ok, 'mieru patch ok')
  const p3 = ne.findNodeTarget(subs, 'Mieru-JP').proxy
  assert(p3.transport === 'UDP' && p3.username === 'u2' && p3.password === 'p2' && p3.server === '1.2.3.4' && p3.port === 443 && !p3['port-range'], 'mieru patched')
  const r5 = ne.applyNodePatch(subs, settings, 'Mieru-JP', { name: 'Mieru-JP', server: '1.2.3.4', transport: 'TCP', username: 'u2', password: 'p2', 'port-range': '20000:30000' })
  assert(r5.ok, 'mieru range patch ok')
  const p5 = ne.findNodeTarget(subs, 'Mieru-JP').proxy
  assert(p5['port-range'] === '20000-30000' && p5.port === undefined, 'mieru range wins, port removed')
  const r4 = ne.applyNodePatch(subs, settings, 'Mieru-JP', { name: 'Mieru-JP', server: '1.2.3.4', port: 443, transport: 'quic', username: 'u2', password: 'p2' })
  assert(!r4.ok && /TCP 或 UDP/.test(r4.message), 'mieru bad transport rejected')
})

test('源码接线：原生与 Electron 编辑表单支持 ZeroTier Network ID / Mieru 凭据与 transport', () => {
  const ui = fs.readFileSync(path.join(ROOT, 'native/shell/AppUI.swift'), 'utf8')
  assert(/isZeroTier/.test(ui) && /Network ID/.test(ui) && /typeLower == "mieru"/.test(ui), 'native UI wired')
  const vue = fs.readFileSync(path.join(ROOT, 'src/renderer/src/views/NodesView.vue'), 'utf8')
  assert(/ZeroTier Network ID/.test(vue) && /Mieru 传输协议/.test(vue), 'electron UI wired')
})

process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })
console.log(`\nPASS=${pass} FAIL=${fail}`)
if (fail) { console.log('FAILURES:'); for (const f of failures) console.log('  - ' + f); process.exit(1) }
