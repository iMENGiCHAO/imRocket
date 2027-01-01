'use strict'
/**
 * Tailscale 出站支持：YAML 识别 / 别名归一 / 安全字段白名单 / mihomo 真配置校验 /
 * sing-box 跳过原因 / 节点编辑 / 分享链接可逆
 * 运行: node tests/tailscale.test.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const ROOT = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message || e)); console.log('  FAIL ' + name + ' -> ' + (e && e.message || e)) }
}
function assert(c, m) { if (!c) throw new Error(m || 'assert failed') }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-ts-'))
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

const AUTH = 'tskey-auth-k1234567890ABCDEF-test'
const YAML = `proxies:
  - name: TS-Home
    type: Tailscale
    authKey: ${AUTH}
    hostname: mac-studio
    exitNode: nas-1
    controlUrl: https://controlplane.tailscale.com
    acceptRoutes: false
    exitNodeAllowLanAccess: true
    ephemeral: true
    stateDir: /etc/imrocket-should-not-pass
    dialer-proxy: EVIL
    unknown-field: keep-out
  - name: TS-Backup
    type: tailscale
    auth-key: ${AUTH}-2
rules:
  - MATCH,PROXY
`

test('解析 YAML：Tailscale 字段归一、白名单过滤危险字段', () => {
  const parsed = sub.parseSubscriptionText(YAML)
  assert(parsed.proxies.length === 2, '2 proxies, got ' + parsed.proxies.length)
  const ts = parsed.proxies[0]
  assert(ts.type === 'tailscale', 'type')
  assert(ts['auth-key'] === AUTH, 'auth key')
  assert(ts.hostname === 'mac-studio', 'hostname')
  assert(ts['exit-node'] === 'nas-1', 'exit node alias')
  assert(ts['control-url'] === 'https://controlplane.tailscale.com', 'control url alias')
  assert(ts['accept-routes'] === false && ts['exit-node-allow-lan-access'] === true && ts.ephemeral === true, 'booleans')
  assert(ts.udp === true, 'udp default true')
  assert(ts['state-dir'] === undefined, 'state-dir stripped from subscription')
  assert(ts['dialer-proxy'] === undefined && ts['unknown-field'] === undefined, 'unknown fields stripped')
  const ts2 = parsed.proxies[1]
  assert(ts2['auth-key'] === AUTH + '-2' && ts2.udp === true && ts2['accept-routes'] === true, 'defaults')
})

test('校验：缺少/过短 auth-key、非法 hostname/control-url/exit-node 被拒', () => {
  assert(sub.isValidProxy({ type: 'tailscale', 'auth-key': AUTH }) === true, 'valid minimal')
  assert(sub.isValidProxy({ type: 'tailscale' }) === false, 'missing auth-key')
  assert(sub.isValidProxy({ type: 'tailscale', 'auth-key': 'short' }) === false, 'short auth-key')
  assert(sub.isValidProxy({ type: 'tailscale', 'auth-key': 'has space-in-key' }) === false, 'space auth-key')
  assert(sub.tailscaleHostnameOk('-bad-') === false, 'raw bad hostname')
  const normalized = sub.normalizeAdvancedShape({ type: 'tailscale', 'auth-key': AUTH, hostname: '-Bad Host-' })
  assert(normalized.hostname === 'Bad-Host', 'hostname sanitized: ' + normalized.hostname)
  assert(sub.isValidProxy({ type: 'tailscale', 'auth-key': AUTH, 'control-url': 'ftp://x' }) === false, 'bad control url')
  assert(sub.isValidProxy({ type: 'tailscale', 'auth-key': AUTH, 'exit-node': 'bad node' }) === false, 'bad exit node')
  assert(sub.isValidProxy({ type: 'tailscale', 'auth-key': AUTH, 'control-url': 'https://headscale.example.com' }) === true, 'headscale control url')
})

test('buildConfig：生成独立 state-dir 与稳定 hostname，mihomo -t 真校验通过', () => {
  const parsed = sub.parseSubscriptionText(YAML)
  const cfg = sub.buildConfig(parsed.proxies, parsed.rules, { mode: 'rule', mixedPort: 17897, controllerPort: 19090, tun: { enable: false } })
  const doc = yaml.load(cfg)
  const ts = doc.proxies.find((p) => p.name === 'TS-Home')
  const ts2 = doc.proxies.find((p) => p.name === 'TS-Backup')
  assert(ts && ts.type === 'tailscale' && ts['auth-key'] === AUTH, 'tailscale in config')
  const dataRoot = path.join(process.env.IMROCKET_USER_DATA, 'tailscale')
  assert(ts['state-dir'].startsWith(dataRoot + path.sep), 'state-dir under user data: ' + ts['state-dir'])
  assert(ts2['state-dir'] !== ts['state-dir'], 'distinct state dirs per node')
  assert(ts.hostname === 'mac-studio', 'explicit hostname kept')
  assert(/^imrocket-[0-9a-f]{10}$/.test(ts2.hostname), 'default hostname generated: ' + ts2.hostname)
  assert(ts['dialer-proxy'] === undefined, 'no injected dialer')
  // mihomo 的 state-dir 必须位于其 home 目录（-d）内；应用运行时 home 就是 userData
  const dir = process.env.IMROCKET_USER_DATA
  for (const gf of ['geosite.dat', 'country.mmdb', 'ASN.mmdb']) fs.copyFileSync(path.join(ROOT, 'resources/geo', gf), path.join(dir, gf))
  const file = path.join(dir, 'config.yaml'); fs.writeFileSync(file, cfg)
  const rr = spawnSync(path.join(ROOT, 'resources/bin/mihomo-x64'), ['-t', '-d', dir, '-f', file], { encoding: 'utf8' })
  assert(/test is successful/.test(rr.stdout + rr.stderr), 'mihomo validates config: ' + (rr.stdout + rr.stderr).slice(-600))
})

test('sing-box 转换给出明确跳过原因', () => {
  const r = sub.mihomoProxyToSingboxOutbound({ type: 'tailscale', 'auth-key': AUTH })
  assert(/Tailscale 仅支持 mihomo/.test(r.reason || ''), 'reason: ' + JSON.stringify(r))
})

test('节点编辑：可改 auth-key/hostname/exit-node/control-url/开关，非法值被拒，state-dir 不接受编辑', () => {
  const subs = [{ id: 's1', name: 'S', content: YAML, nodeCount: 2 }]
  const settings = {}
  const r1 = ne.applyNodePatch(subs, settings, 'TS-Home', {
    name: 'TS-Home', 'auth-key': AUTH + '-new', hostname: 'new-mac', 'exit-node': '',
    'accept-routes': true, 'exit-node-allow-lan-access': false, ephemeral: false, udp: false,
    'control-url': '', 'state-dir': '/tmp/pwn'
  })
  assert(r1.ok, 'patch ok: ' + JSON.stringify(r1))
  const p = ne.findNodeTarget(subs, 'TS-Home').proxy
  assert(p['auth-key'] === AUTH + '-new' && p.hostname === 'new-mac', 'fields patched')
  assert(p['exit-node'] === undefined && p['control-url'] === undefined, 'empty optional fields cleared')
  assert(p['accept-routes'] === true && p['exit-node-allow-lan-access'] === false && p.ephemeral === false && p.udp === false, 'booleans patched')
  assert(p['state-dir'] === undefined, 'state-dir not persisted from edit')
  const r2 = ne.applyNodePatch(subs, settings, 'TS-Home', { name: 'TS-Home', hostname: '-bad' })
  assert(!r2.ok && /Hostname/.test(r2.message), 'bad hostname rejected: ' + JSON.stringify(r2))
  const r3 = ne.applyNodePatch(subs, settings, 'TS-Home', { name: 'TS-Home', 'auth-key': 'x' })
  assert(!r3.ok && /Auth Key/.test(r3.message), 'bad auth key rejected: ' + JSON.stringify(r3))
  const r4 = ne.applyNodePatch(subs, settings, 'TS-Home', { name: 'TS-Home', 'control-url': 'notaurl' })
  assert(!r4.ok && /Control URL/.test(r4.message), 'bad control url rejected: ' + JSON.stringify(r4))
})

test('分享链接 tailscale:// 可逆且不丢字段', () => {
  const src = {
    name: 'TS 分享', type: 'tailscale', 'auth-key': AUTH, hostname: 'mac-studio',
    'exit-node': 'nas-1', 'control-url': 'https://controlplane.tailscale.com',
    'accept-routes': false, 'exit-node-allow-lan-access': true, ephemeral: true, udp: false
  }
  const uri = sub.toNodeUri(src)
  assert(uri.startsWith('tailscale://'), 'uri: ' + uri)
  const back = sub.parseNodeUri(uri)
  assert(back && back.type === 'tailscale', 'parsed: ' + JSON.stringify(back))
  assert(back.name === 'TS 分享' && back['auth-key'] === AUTH && back.hostname === 'mac-studio', 'core fields')
  assert(back['exit-node'] === 'nas-1' && back['control-url'] === 'https://controlplane.tailscale.com', 'optional fields')
  assert(back['accept-routes'] === false && back['exit-node-allow-lan-access'] === true && back.ephemeral === true && back.udp === false, 'flags')
})

test('真实 worker node-detail 返回 Tailscale 分享链接（供原生二维码/复制使用）', () => {
  const wd = path.join(tmp, 'worker-data'); fs.mkdirSync(wd, { recursive: true })
  fs.writeFileSync(path.join(wd, 'subscriptions.json'), JSON.stringify([{
    id: 'ts-sub', name: 'TS', url: '', nodeCount: 1,
    content: 'proxies:\n  - name: TS-Home\n    type: tailscale\n    auth-key: ' + AUTH + '\n    hostname: mac-studio\nrules:\n  - MATCH,PROXY\n'
  }]))
  const worker = path.join(ROOT, 'resources/bin/imrocket-worker.cjs')
  const preload = path.join(ROOT, 'src/worker/preload.cjs')
  const out = execFileSync(process.execPath, ['-r', preload, worker, 'node-detail', '--name', 'TS-Home'], {
    env: { ...process.env, IMROCKET_USER_DATA: wd, IMROCKET_RESOURCES_DIR: path.join(ROOT, 'resources') },
    encoding: 'utf8', timeout: 30000
  })
  const line = out.split('\n').find((l) => l.startsWith('__WORKER_JSON__'))
  assert(line, 'worker json line')
  const res = JSON.parse(line.slice('__WORKER_JSON__'.length))
  assert(res.ok === true && res.proxy && res.proxy.type === 'tailscale', 'detail ok: ' + JSON.stringify(res))
  assert(typeof res.uri === 'string' && res.uri.startsWith('tailscale://') && res.uri.includes('mac-studio'), 'uri: ' + res.uri)
})

test('源码接线：原生节点详情/编辑表单与二维码导入/分享已接入', () => {
  const ui = fs.readFileSync(path.join(ROOT, 'native/shell/AppUI.swift'), 'utf8')
  assert(/isTailscale/.test(ui) && /Tailscale Auth Key/.test(ui), 'native edit form wired')
  assert(/importFromClipboard\(\)/.test(ui) && /importQRCodeImage\(\)/.test(ui) && /decodeQR\(from:/.test(ui), 'native clipboard + QR import wired')
  assert(/nodePrefixes = \[.*tailscale:\/\//.test(ui), 'native input accepts tailscale link')
  assert(/makeQRImage\(/.test(ui) && /proxy\["_shareUri"\]/.test(ui), 'native node share QR wired')
  const worker = fs.readFileSync(path.join(ROOT, 'src/worker/index.ts'), 'utf8')
  assert(/detail\.uri = toNodeUri\(detail\.proxy\)/.test(worker), 'worker node-detail exposes share uri')
  const vue = fs.readFileSync(path.join(ROOT, 'src/renderer/src/views/NodesView.vue'), 'utf8')
  assert(/Tailscale Auth Key/.test(vue) && /tailscaleAcceptRoutes/.test(vue), 'electron edit form wired')
})

process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })
console.log(`\nPASS=${pass} FAIL=${fail}`)
if (fail) { console.log('FAILURES:'); for (const f of failures) console.log('  - ' + f); process.exit(1) }
