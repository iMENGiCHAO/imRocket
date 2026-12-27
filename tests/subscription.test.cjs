/* 桌面端回归测试：固化本轮真实踩到的 bug
 * 运行: node tests/subscription.test.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const Module = require('node:module')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')

// 编译 src/main/subscription.ts 到临时 cjs（electron import 打桩）
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-test-'))
let src = fs.readFileSync(path.join(base, 'src/main/subscription.ts'), 'utf-8')
src = src.replace("import { app } from 'electron'", "const app = { getPath: () => " + JSON.stringify(tmp) + " }")
const srcPath = path.join(tmp, 'subscription.ts')
fs.writeFileSync(srcPath, src)
// subscription.ts 有相对 import：递归复制依赖模块，避免手工清单漏项（P2-4）
fs.writeFileSync(srcPath, src)
const copied = new Set(['subscription.ts'])
function copyDeps(fileName) {
  if (copied.has(fileName) && fileName !== 'subscription.ts') return
  copied.add(fileName)
  const text = fileName === 'subscription.ts' ? src : fs.readFileSync(path.join(base, 'src/main', fileName), 'utf-8')
  fs.writeFileSync(path.join(tmp, fileName), text)
  for (const mm of text.matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)) {
    let dep = mm[1]
    if (!dep.endsWith('.ts')) dep += '.ts'
    if (fs.existsSync(path.join(base, 'src/main', dep))) copyDeps(dep)
  }
}
copyDeps('subscription.ts')
esbuild.buildSync({ entryPoints: [srcPath], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'sub.cjs'), external: ['js-yaml'] })

const m = require(path.join(tmp, 'sub.cjs'))

let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function eq(a, b, msg) { if (a !== b) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }

console.log('\n== 1. 订阅内容体检 checkSubContent ==')
test('HTML 页面被识别并拒绝', () => {
  const err = m.checkSubContent('<!DOCTYPE html><html><body>login</body></html>')
  ok(err && /HTML/.test(err), 'should report HTML, got ' + err)
})
test('空内容被识别', () => {
  ok(m.checkSubContent('   ') !== null, 'empty should be rejected')
})
test('正常 base64 节点列表通过', () => {
  eq(m.checkSubContent('dmxlc3M6Ly9hQGg6MQ=='), null)
})
test('正常 YAML 通过', () => {
  eq(m.checkSubContent('proxies:\n  - name: a\n    type: ss\n'), null)
})

console.log('\n== 2. base64 节点列表解析（大爷的 shadowsharing 订阅形态） ==')
const b64List = Buffer.from([
  'trojan://pw@h.example.com:443?security=tls&sni=s.example.com&type=tcp#JP-1',
  'vless://uuid@1.2.3.4:443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=r.example.com&pbk=' + Buffer.alloc(32, 1).toString('base64url') + '&sid=00&type=tcp#US-1',
  'ss://YWVzLTI1Ni1nY206cGFzcw==@1.2.3.4:8388#SS-1'
].join('\n')).toString('base64')
test('base64 列表解析出 3 个节点', () => {
  const p = m.parseSubscriptionText(b64List)
  eq(p.proxies.length, 3)
})
test('vless reality 保留 flow 与 servername', () => {
  const p = m.parseSubscriptionText(b64List)
  const v = p.proxies.find(x => x.type === 'vless')
  eq(v.flow, 'xtls-rprx-vision')
  ok(v['reality-opts'], 'reality-opts should exist')
})

console.log('\n== 3. cipher 规范化（本轮真实 bug: chacha20-poly1305 导致内核起不来） ==')
const settings = { mixedPort: 7897, mode: 'rule', dns: {}, tun: {}, delayTestUrl: 'http://www.gstatic.com/generate_204' }
test('chacha20-poly1305 被映射为 chacha20-ietf-poly1305', () => {
  const cfg = m.buildConfig([{ name: 'a', type: 'ss', server: '1.2.3.4', port: 1, cipher: 'chacha20-poly1305', password: 'x' }], [], settings)
  ok(cfg.includes('chacha20-ietf-poly1305'), 'should contain ietf cipher')
  ok(!/cipher:\s*chacha20-poly1305/.test(cfg), 'should not contain bare chacha20-poly1305')
})
test('其他 cipher 不被改动', () => {
  const cfg = m.buildConfig([{ name: 'a', type: 'ss', server: '1.2.3.4', port: 1, cipher: 'aes-256-gcm', password: 'x' }], [], settings)
  ok(cfg.includes('aes-256-gcm'), 'aes-256-gcm should stay')
})

console.log('\n== 4. 节点重名去重（本轮真实 bug: 页面显示 3 个同名节点） ==')
test('重名节点自动加 -1 -2 后缀', () => {
  const proxies = [
    { name: 'n', type: 'ss', server: '1.1.1.1', port: 1, cipher: 'aes-256-gcm', password: 'x' },
    { name: 'n', type: 'ss', server: '2.2.2.2', port: 2, cipher: 'aes-256-gcm', password: 'x' },
    { name: 'n', type: 'ss', server: '3.3.3.3', port: 3, cipher: 'aes-256-gcm', password: 'x' }
  ]
  const cfg = m.buildConfig(proxies, [], settings)
  ok(cfg.includes('name: n-1'), 'should have n-1')
  ok(cfg.includes('name: n-2'), 'should have n-2')
})
test('autoRename=false 时不加后缀', () => {
  const proxies = [
    { name: 'n', type: 'ss', server: '1.1.1.1', port: 1, cipher: 'aes-256-gcm', password: 'x' },
    { name: 'n', type: 'ss', server: '2.2.2.2', port: 2, cipher: 'aes-256-gcm', password: 'x' }
  ]
  const cfg = m.buildConfig(proxies, [], { ...settings, autoRename: false })
  ok(!cfg.includes('name: n-1'), 'should not rename')
})

console.log('\n== 5. 配置必须可被 mihomo 接受（不变量） ==')
const yaml = req('js-yaml')
test('生成配置 proxies 全部有 name/type', () => {
  const cfg = m.buildConfig([
    { name: 'a', type: 'ss', server: '1.1.1.1', port: 1, cipher: 'aes-256-gcm', password: 'x' },
    { name: 'b', type: 'trojan', server: '2.2.2.2', port: 2, password: 'y' }
  ], [], settings)
  const doc = yaml.load(cfg)
  ok(doc.proxies.length === 2, 'proxies len')
  for (const p of doc.proxies) { ok(p.name, 'name required'); ok(p.type, 'type required'); ok(p.server, 'server required'); ok(p.port, 'port required') }
})
test('PROXY 组包含所有节点', () => {
  const cfg = m.buildConfig([
    { name: 'a', type: 'ss', server: '1.1.1.1', port: 1, cipher: 'aes-256-gcm', password: 'x' },
    { name: 'b', type: 'trojan', server: '2.2.2.2', port: 2, password: 'y' }
  ], [], settings)
  const doc = yaml.load(cfg)
  const g = doc['proxy-groups'].find(x => x.name === 'PROXY')
  ok(g.proxies.includes('a') && g.proxies.includes('b'), 'PROXY should contain nodes')
})

console.log('\n== 6. 解析健壮性 ==')
test('空输入返回空结果而不抛异常', () => {
  const r = m.parseSubscriptionText('')
  eq(r.proxies.length, 0)
})
test('无法识别的格式抛出明确错误（不得静默）', () => {
  for (const junk of ['not a sub', '%%%', '{"a":1}', 'vmess://bad', 'ss://@@@']) {
    let threw = false
    try { m.parseSubscriptionText(junk) } catch (e) { threw = true; ok(/无法识别/.test(e.message), 'error msg should say 无法识别, got: ' + e.message) }
    ok(threw, 'should throw on ' + JSON.stringify(junk))
  }
})
test('parseNodeUri 对非法 URI 返回 null', () => {
  eq(m.parseNodeUri('vmess://@@@'), null)
  eq(m.parseNodeUri('unknown://x'), null)
})

console.log('\n== 7. 统一导入输入识别（订阅 URL / HTTP 节点 / 配置内容） ==')
test('单条订阅链接识别为 url', () => {
  const r = m.detectImportInput('  https://sub.example.com/api/v1/client/subscribe?token=abc  ')
  eq(r.kind, 'url')
  eq(r.value, 'https://sub.example.com/api/v1/client/subscribe?token=abc')
})
test('根路径无端口域名按订阅链接处理', () => {
  eq(m.detectImportInput('https://sub.example.com').kind, 'url')
  eq(m.detectImportInput('https://sub.example.com/').kind, 'url')
})
test('无路径且带显式端口的 http URL 识别为 HTTP 代理节点内容', () => {
  const r = m.detectImportInput('http://1.2.3.4:8080')
  eq(r.kind, 'content')
  eq(m.parseSubscriptionText(r.value).proxies[0].type, 'http')
})
test('带账号密码的 https 代理链接识别为节点内容', () => {
  eq(m.detectImportInput('https://sub.example.com:8443').kind, 'url')
  eq(m.detectImportInput('https://sub.example.com:8443/').kind, 'url')
  eq(m.detectImportInput('http://proxy.example.com:8080').kind, 'url')
  eq(m.detectImportInput('https://user:pass@proxy.example.com:443').kind, 'content')
})
test('节点 URI / 多行链接 / base64 / Clash YAML 识别为内容', () => {
  eq(m.detectImportInput('vmess://eyJ2IjoiMiJ9').kind, 'content')
  eq(m.detectImportInput('vmess://a\nvless://b').kind, 'content')
  eq(m.detectImportInput('c3M6Ly9hYmNAMS4yLjMuNDo4MDgw').kind, 'content')
  eq(m.detectImportInput('proxies:\n  - name: n\n    type: ss').kind, 'content')
})
test('空输入返回空内容而不误判为 URL', () => {
  eq(m.detectImportInput('   ').kind, 'content')
  eq(m.detectImportInput('   ').value, '')
})

console.log('\n== 8. 订阅自带规则引用未导入的 rule-provider（Warp.yaml 场景） ==')
test('悬空 RULE-SET 规则被过滤，其余规则与节点保留，buildConfig 结果合法', () => {
  const yaml = [
    'proxies:',
    '  - name: wg-1',
    '    type: wireguard',
    '    server: 1.2.3.4',
    '    port: 51820',
    '    ip: 172.16.0.2',
    '    private-key: eCtXsJZ27+4PbhDkHnB923tkUn2Gj59wZw5wFA75MnU=',
    '    public-key: Cr8hWlKttDNbdEjK0zAM9nWYHMwZ4Oq52w5m0Y9jQmI=',
    'proxy-groups:',
    '  - name: "🚀 节点选择"',
    '    type: select',
    '    proxies: [wg-1]',
    'rule-providers:',
    '  ads: { type: http, behavior: domain, url: "https://example.com/ads.yaml", path: ./ads.yaml }',
    'rules:',
    '  - RULE-SET,ads,REJECT',
    '  - RULE-SET,missing-provider,REJECT',
    '  - DOMAIN-SUFFIX,example.org,🚀 节点选择',
    '  - MATCH,🚀 节点选择',
  ].join('\n')
  const parsed = m.parseSubscriptionText(yaml)
  eq(parsed.proxies.length, 1)
  ok(parsed.rules.includes('RULE-SET,ads,REJECT'), 'sub rule preserved in raw parse')
  const cfg = m.buildConfig(parsed.proxies, parsed.rules, { mixedPort: 7897 }, parsed.groups)
  ok(cfg.includes('DOMAIN-SUFFIX,example.org'), 'non-ruleset sub rule kept')
  ok(!cfg.includes('missing-provider'), 'dangling rule-set reference removed')
  ok(!cfg.includes('RULE-SET,ads,REJECT'), 'unconfigured provider rule removed')
  ok(/rules:\s*\n/.test(cfg), 'rules array generated')
})
test('用户已启用的同名 rule-provider 规则应保留', () => {
  const proxies = [{ name: 'n1', type: 'ss', server: '1.1.1.1', port: 8388, cipher: 'aes-128-gcm', password: 'p' }]
  const cfg = m.buildConfig(proxies, ['RULE-SET,ads,REJECT'], {
    mixedPort: 7897,
    ruleProviders: [{ name: 'ads', enabled: true, url: 'https://example.com/ads.yaml', path: './ads.yaml', behavior: 'domain', format: 'yaml' }]
  })
  ok(cfg.includes('RULE-SET,ads,REJECT'), 'configured provider rule kept')
})

console.log('\n== 9. MASQUE / OpenVPN 节点识别与不完整节点过滤 ==')
test('masque 与 openvpn 合法节点保留，缺少必填字段的节点被过滤', () => {
  const yaml = [
    'proxies:',
    '  - name: m-ok',
    '    type: masque',
    '    server: 1.2.3.4',
    '    port: 443',
    '    private-key: aaa',
    '    public-key: bbb',
    '    ip: 172.16.0.2/32',
    '    uri: https://example.com/masque',
    '    network: h3',
    '  - name: m-bad',
    '    type: masque',
    '    server: 1.2.3.4',
    '    port: 443',
    '    network: h2',
    '  - name: o-ok',
    '    type: openvpn',
    '    server: 5.6.7.8',
    '    port: 1194',
    '    proto: udp',
    '    ca: "-----BEGIN CERTIFICATE-----x"',
    '    cert: "CERT"',
    '    key: "KEY"',
    '  - name: o-bad-no-ca',
    '    type: openvpn',
    '    server: 5.6.7.8',
    '    port: 1194',
    '  - name: o-bad-half-cert',
    '    type: openvpn',
    '    server: 5.6.7.8',
    '    port: 1194',
    '    ca: "-----BEGIN CERTIFICATE-----x"',
    '    cert: "CERT"',
  ].join('\n')
  const parsed = m.parseSubscriptionText(yaml)
  eq(parsed.proxies.map(p => p.name).join(','), 'm-ok,o-ok')
  eq(parsed.proxies.map(p => p.type).join(','), 'masque,openvpn')
})

fs.rmSync(tmp, { recursive: true, force: true })
console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
