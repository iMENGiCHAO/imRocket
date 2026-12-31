/* sing-box 完整配置订阅（如 https://leidahub.top/sing-box.json）解析回归测试
 * 运行: node tests/singbox.test.cjs
 * 所有节点均为本地合成数据，不含真实供应商订阅/凭据。
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { createRequire } = require('node:module')
const { execFileSync } = require('node:child_process')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const yaml = req('js-yaml')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-singbox-'))
let src = fs.readFileSync(path.join(base, 'src/main/subscription.ts'), 'utf-8')
src = src.replace("import { app } from 'electron'", "const app = { getPath: () => " + JSON.stringify(tmp) + " }")
const srcPath = path.join(tmp, 'subscription.ts')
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

// 模拟 leidahub 结构的 sing-box 完整配置：selector 先引用排在后面的地区组与 urltest；
// 覆盖 ss / vmess(ws+tls) / vless(reality) / trojan / hysteria2 / hysteria / tuic / anytls / direct + 未知协议
const config = {
  log: { level: 'info' },
  dns: { servers: [{ tag: 'dns', address: '223.5.5.5' }] },
  inbounds: [{ type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: 2080 }],
  outbounds: [
    { type: 'selector', tag: '🚀 节点选择', outbounds: ['♻️ 自动选择', '🇯🇵 日本', '🇺🇸 美国', 'direct'], default: '♻️ 自动选择' },
    { type: 'urltest', tag: '♻️ 自动选择', outbounds: ['🇯🇵 日本', '🇺🇸 美国'], url: 'https://www.gstatic.com/generate_204', interval: '5m', tolerance: 50 },
    { type: 'urltest', tag: '🇯🇵 日本', outbounds: ['JP-SS', 'JP-VLESS'], url: 'https://www.gstatic.com/generate_204', interval: '5m', tolerance: 50 },
    { type: 'urltest', tag: '🇺🇸 美国', outbounds: ['US-VMess-WS', 'US-Hy2'], url: 'https://www.gstatic.com/generate_204', interval: '5m' },
    {
      type: 'shadowsocks', tag: 'JP-SS', server: 'jp.example.com', server_port: 8388,
      method: 'aes-256-gcm', password: 'pw-ss', udp_over_tcp: false
    },
    {
      type: 'vless', tag: 'JP-VLESS', server: 'jp.example.com', server_port: 443, uuid: '11111111-1111-4111-8111-111111111111',
      flow: 'xtls-rprx-vision', packet_encoding: 'xudp',
      tls: { enabled: true, server_name: 'jp.example.com', utls: { enabled: true, fingerprint: 'chrome' }, reality: { enabled: true, public_key: Buffer.alloc(32, 7).toString('base64url'), short_id: '0a1b' } }
    },
    {
      type: 'vmess', tag: 'US-VMess-WS', server: 'us.example.com', server_port: 443, uuid: '22222222-2222-4222-8222-222222222222',
      security: 'auto', alter_id: 0, tls: { enabled: true, server_name: 'cdn.example.com', insecure: false, alpn: ['http/1.1'] },
      transport: { type: 'ws', path: '/ws', headers: { Host: 'cdn.example.com' } }
    },
    {
      type: 'hysteria2', tag: 'US-Hy2', server: 'us.example.com', server_port: 8443, password: 'pw-hy2',
      obfs: { type: 'salamander', password: 'obfs-pw' }, tls: { enabled: true, server_name: 'us.example.com', insecure: true }
    },
    {
      type: 'hysteria', tag: 'JP-HY1', server: 'jp.example.com', server_port: 9443, auth_str: 'auth-hy1',
      up_mbps: 20, down_mbps: 100, tls: { enabled: true, server_name: 'jp.example.com' }
    },
    {
      type: 'trojan', tag: 'TROJAN-1', server: 't.example.com', server_port: 443, password: 'pw-trojan',
      tls: { enabled: true, server_name: 't.example.com' }, transport: { type: 'ws', path: '/t', headers: { Host: 't.example.com' } }
    },
    {
      type: 'tuic', tag: 'TUIC-1', server: 'tuic.example.com', server_port: 443, uuid: '33333333-3333-4333-8333-333333333333',
      password: 'pw-tuic', congestion_control: 'bbr', udp_relay_mode: 'native', tls: { enabled: true, server_name: 'tuic.example.com' }
    },
    {
      type: 'anytls', tag: 'ANYTLS-1', server: 'any.example.com', server_port: 443, password: 'pw-anytls',
      tls: { enabled: true, server_name: 'any.example.com' }
    },
    // 未知/不支持的协议：应跳过而不是拖垮整份配置
    { type: 'shadowtls', tag: 'UNKNOWN-1', server: 'u.example.com', server_port: 443 },
    { type: 'direct', tag: 'direct' }
  ],
  route: {
    rules: [{ domain_suffix: ['.cn'], outbound: 'direct' }],
    rule_set: [{ tag: 'geosite-cn', type: 'remote', format: 'binary', url: 'https://example.com/geosite-cn.srs' }],
    final: '🚀 节点选择'
  },
  experimental: {}
}

console.log('\n== 1. sing-box JSON 订阅体检与解析 ==')
const text = JSON.stringify(config)
test('checkSubContent 放行 sing-box 完整配置（outbounds）', () => {
  eq(m.checkSubContent(text), null)
})
test('JSON 配置解析出全部受支持节点，未知协议被跳过', () => {
  const p = m.parseSubscriptionText(text)
  eq(p.proxies.length, 8, 'proxies')
  eq(p.proxies.filter(x => x.type === 'ss').length, 1)
  eq(p.proxies.filter(x => x.type === 'vless').length, 1)
  eq(p.proxies.filter(x => x.type === 'vmess').length, 1)
  eq(p.proxies.filter(x => x.type === 'hysteria2').length, 1)
  eq(p.proxies.filter(x => x.type === 'hysteria').length, 1)
  eq(p.proxies.filter(x => x.type === 'trojan').length, 1)
  eq(p.proxies.filter(x => x.type === 'tuic').length, 1)
  eq(p.proxies.filter(x => x.type === 'anytls').length, 1)
  ok(!p.proxies.some(x => x.name === 'UNKNOWN-1'), '未知协议不应出现在节点里')
})
test('YAML 形态的 sing-box 配置同样可解析', () => {
  const y = yaml.dump(config, { lineWidth: -1 })
  const p = m.parseSubscriptionText(y)
  eq(p.proxies.length, 8, 'yaml proxies')
  eq(p.groups.length, 4, 'yaml groups')
})
test('vless reality 保留 flow / xudp / reality-opts / client-fingerprint', () => {
  const p = m.parseSubscriptionText(text)
  const v = p.proxies.find(x => x.name === 'JP-VLESS')
  eq(v.flow, 'xtls-rprx-vision')
  eq(v['packet-encoding'], 'xudp')
  ok(v['reality-opts'] && v['reality-opts']['public-key'], 'need reality public-key')
  eq(v['reality-opts']['short-id'], '0a1b')
  eq(v['client-fingerprint'], 'chrome')
})
test('vmess ws+tls 传输层/SNI/Host 正确映射', () => {
  const p = m.parseSubscriptionText(text)
  const v = p.proxies.find(x => x.name === 'US-VMess-WS')
  eq(v.network, 'ws')
  ok(v['ws-opts'], 'should have ws-opts')
  eq(v['ws-opts'].path, '/ws')
  eq(v['ws-opts'].headers.Host, 'cdn.example.com')
  eq(v.servername, 'cdn.example.com')
  eq(v.tls, true)
})
test('hysteria2 obfs 与 sni / skip-cert-verify 保留', () => {
  const p = m.parseSubscriptionText(text)
  const h = p.proxies.find(x => x.name === 'US-Hy2')
  eq(h.obfs, 'salamander')
  eq(h['obfs-password'], 'obfs-pw')
  eq(h.sni, 'us.example.com')
  eq(h['skip-cert-verify'], true)
})
test('hysteria v1 up/down 映射与 auth-str 保留', () => {
  const p = m.parseSubscriptionText(text)
  const h = p.proxies.find(x => x.name === 'JP-HY1')
  eq(h['auth-str'], 'auth-hy1')
  eq(h.up, '20 Mbps')
  eq(h.down, '100 Mbps')
})
test('trojan ws + anytls + tuic 转换后字段符合 mihomo 校验', () => {
  const p = m.parseSubscriptionText(text)
  for (const n of p.proxies) ok(m.isValidProxy(n), 'isValidProxy failed: ' + n.name + ' (' + n.type + ')')
  const tr = p.proxies.find(x => x.name === 'TROJAN-1')
  eq(tr.network, 'ws')
  const tuic = p.proxies.find(x => x.name === 'TUIC-1')
  eq(tuic['congestion-controller'], 'bbr')
})
test('selector → select，urltest → url-test；保留前向分组引用、默认成员与 direct', () => {
  const p = m.parseSubscriptionText(text)
  const sel = p.groups.find(g => g.name === '🚀 节点选择')
  ok(sel, 'missing selector group')
  eq(sel.type, 'select')
  eq(sel.proxies[0], '♻️ 自动选择', 'default 应排第一')
  ok(sel.proxies.includes('🇯🇵 日本'), '应保留后面才定义的分组')
  ok(sel.proxies.includes('🇺🇸 美国'))
  ok(sel.proxies.includes('DIRECT'), 'direct 应映射 DIRECT')
  const auto = p.groups.find(g => g.name === '♻️ 自动选择')
  eq(auto.type, 'url-test')
  eq(auto.interval, 300, '5m → 300s')
  eq(auto.tolerance, 50)
  eq(auto.url, 'https://www.gstatic.com/generate_204')
  const jp = p.groups.find(g => g.name === '🇯🇵 日本')
  ok(jp.proxies.includes('JP-SS') && jp.proxies.includes('JP-VLESS'), '地区组应包含节点')
})
test('悬空 / 自引用 / 无效分组成员被收敛，不产生不存在的引用', () => {
  const p = m.parseSubscriptionText(text)
  const proxyNames = new Set(p.proxies.map(x => x.name))
  const groupNames = new Set(p.groups.map(g => g.name))
  for (const g of p.groups) {
    for (const mem of g.proxies) {
      ok(proxyNames.has(mem) || groupNames.has(mem) || ['DIRECT', 'REJECT', 'REJECT-DROP'].includes(mem), '悬空引用: ' + mem)
      ok(mem !== g.name, '不能自引用: ' + g.name)
    }
  }
})
test('buildConfig 导入分组：支持组引用排在后面的组，跳过同名冲突并过滤不存在成员', () => {
  const p = m.parseSubscriptionText(text)
  const settings = { mixedPort: 17999, controllerPort: 19099, delayTestUrl: 'https://www.gstatic.com/generate_204', delayTestInterval: 300, customRules: [], groups: [], dns: {} }
  const yml = m.buildConfig(p.proxies, p.rules, settings, p.groups)
  const doc = yaml.load(yml)
  eq(doc.proxies.length, 8)
  const sel = doc['proxy-groups'].find(g => g.name === '🚀 节点选择')
  ok(sel, 'missing imported selector in generated config')
  ok(sel.proxies.includes('♻️ 自动选择'), 'selector 应引用 urltest 分组')
  ok(sel.proxies.includes('🇯🇵 日本'), 'selector 应引用其后的地区分组')
  ok(sel.proxies.includes('DIRECT'))
  const auto = doc['proxy-groups'].find(g => g.name === '♻️ 自动选择')
  eq(auto.type, 'url-test')
  // 订阅自带自动组动辄上百成员，生成时统一把周期测速钳到 ≥3600s（懒测速，首次仍校准），避免定期打满 CPU
  eq(auto.interval, 3600)
  eq(auto.lazy, true)
  // 只保留有效成员
  const allNames = new Set([...doc.proxies.map(x => x.name), ...doc['proxy-groups'].map(g => g.name), 'DIRECT', 'REJECT', 'PASS'])
  for (const g of doc['proxy-groups']) for (const mem of g.proxies) ok(allNames.has(mem), '生成配置中存在悬空成员: ' + g.name + ' -> ' + mem)
})
test('生成的 mihomo 配置通过真实内核 -t 校验（本机有对应架构二进制时）', () => {
  const p = m.parseSubscriptionText(text)
  const settings = { mixedPort: 17998, controllerPort: 19098, delayTestUrl: 'https://www.gstatic.com/generate_204', delayTestInterval: 300, customRules: [], groups: [], dns: {} }
  const yml = m.buildConfig(p.proxies, p.rules, settings, p.groups)
  const binName = process.arch === 'arm64' ? 'mihomo-arm64' : 'mihomo-x64'
  const bin = path.join(base, 'resources/bin', binName)
  if (!fs.existsSync(bin)) { console.log('  SKIP 缺少 ' + binName + '，跳过内核配置校验'); return }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-sb-mihomo-'))
  const cfg = path.join(dir, 'config.yaml')
  fs.writeFileSync(cfg, yml)
  // 放入随包内置的 Geo 数据，校验离线完成，不依赖外网下载
  for (const gf of ['country.mmdb', 'geosite.dat', 'ASN.mmdb']) {
    const srcGeo = path.join(base, 'resources/geo', gf)
    if (fs.existsSync(srcGeo)) fs.copyFileSync(srcGeo, path.join(dir, gf))
  }
  try {
    let out = ''
    try {
      out = execFileSync(bin, ['-t', '-d', dir, '-f', cfg], { encoding: 'utf-8', timeout: 40000, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      throw new Error('mihomo -t 失败: ' + String((e && (e.stderr || e.stdout || e.message)) || e).slice(0, 800))
    }
    ok(/test is successful/i.test(out), 'mihomo -t 未返回成功: ' + out)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

console.log('\n== 2. 兼容与边界 ==')
test('普通 Clash YAML 不受影响（proxies 优先）', () => {
  const clash = yaml.dump({ proxies: [{ name: 'c1', type: 'ss', server: 's.example.com', port: 8388, cipher: 'aes-256-gcm', password: 'p' }], 'proxy-groups': [{ name: 'PROXY', type: 'select', proxies: ['c1'] }], rules: ['MATCH,PROXY'] })
  const p = m.parseSubscriptionText(clash)
  eq(p.proxies.length, 1)
  eq(p.proxies[0].name, 'c1')
  eq(p.groups.length, 1)
})
test('带 outbounds 的普通 JSON 不再被误判为「不是节点配置」', () => {
  eq(m.checkSubContent(JSON.stringify({ outbounds: [{ type: 'direct', tag: 'direct' }] })), null)
  eq(m.checkSubContent(JSON.stringify({ hello: 'world' })) !== null, true)
})
test('只有一个 unknown outbound 时落到格式错误，不返回空成功', () => {
  let threw = false
  try { m.parseSubscriptionText(JSON.stringify({ outbounds: [{ type: 'unknown-proto', tag: 'x', server: 'a', server_port: 1 }] })) } catch { threw = true }
  ok(threw, 'should throw unparseable format error')
})
test('selector 引用不存在节点 / 循环引用不会生成空分组或死循环', () => {
  const bad = {
    outbounds: [
      { type: 'selector', tag: 'S', outbounds: ['A', 'G'] },
      { type: 'selector', tag: 'G', outbounds: ['S'] },
      { type: 'urltest', tag: 'A', outbounds: ['N1'] },
      { type: 'shadowsocks', tag: 'N1', server: 'n.example.com', server_port: 8388, method: 'aes-128-gcm', password: 'p' }
    ]
  }
  const p = m.parseSubscriptionText(JSON.stringify(bad))
  eq(p.proxies.length, 1)
  const names = p.groups.map(g => g.name)
  ok(!names.includes('G'), '循环空组应被剔除')
  const a = p.groups.find(g => g.name === 'A'); const sGroup = p.groups.find(g => g.name === 'S');
  ok(a && a.proxies.includes('N1'), 'A 应保留 N1')
  ok(sGroup && sGroup.proxies.includes('A'), 'S 应通过可达性收敛后保留 A，且不悬空引用 G')
})

fs.rmSync(tmp, { recursive: true, force: true })
console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
