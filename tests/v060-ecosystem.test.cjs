/* v0.6.0 协议与订阅生态增强回归测试
 * 覆盖：sing-box 字段补全与校验、订阅自定义 UA/请求头（直连 + 代理 + 重定向脱敏）、Mux 参数、节点导入往返。
 * 所有节点与测试服务器均为本地合成数据，不访问外网、不含真实凭据。
 * 运行: node tests/v060-ecosystem.test.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const http = require('node:http')
const { createRequire } = require('node:module')
const { execFileSync } = require('node:child_process')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const yaml = req('js-yaml')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-v060-'))
function bundle(entryName, outName) {
  const srcDir = path.join(tmp, 'src-' + outName)
  fs.mkdirSync(srcDir, { recursive: true })
  const copied = new Set()
  function copyDeps(name) {
    if (copied.has(name)) return
    copied.add(name)
    let text = fs.readFileSync(path.join(base, 'src/main', name), 'utf-8')
    if (name === 'subscription.ts') {
      text = text.replace("import { app } from 'electron'", "const app = { getPath: () => " + JSON.stringify(tmp) + " }")
    }
    fs.writeFileSync(path.join(srcDir, name), text)
    for (const mm of text.matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)) {
      let dep = mm[1]
      if (!dep.endsWith('.ts')) dep += '.ts'
      if (fs.existsSync(path.join(base, 'src/main', dep))) copyDeps(dep)
    }
  }
  copyDeps(entryName)
  const outfile = path.join(tmp, outName)
  esbuild.buildSync({
    entryPoints: [path.join(srcDir, entryName)], bundle: true, platform: 'node', format: 'cjs',
    outfile, external: ['js-yaml']
  })
  return require(outfile)
}
const ro = bundle('request-options.ts', 'request-options.cjs')
const m = bundle('subscription.ts', 'subscription.cjs')
const sp = bundle('share-protocols.ts', 'share-protocols.cjs')

let pass = 0, fail = 0
const failures = []
async function test(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message || e)); console.log('  FAIL ' + name + ' -> ' + (e && e.message || e)) }
}
function eq(a, b, msg) { if (a !== b) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function deep(v) { return JSON.stringify(v) }

async function main() {
  console.log('\n== 1. 订阅请求头校验与 UA 覆盖（request-options） ==')
  await test('normalizeSubHeaders：对象/数组输入、大小写不敏感去重、丢弃禁止头与 CRLF', () => {
    const r1 = ro.normalizeSubHeaders({ 'X-Device-Id': ' abc ', 'x-device-id': 'def', 'X-Ok': '1' })
    ok(r1.ok, '合法对象应通过: ' + deep(r1.errors))
    eq(Object.keys(r1.headers).length, 2)
    eq(r1.headers['x-device-id'], 'def')
    eq(r1.headers['X-Ok'], '1')
    const r2 = ro.normalizeSubHeaders([{ name: 'X-Arr', value: 'v' }, { key: 'X-Alt', val: 'w' }])
    ok(r2.ok)
    eq(r2.headers['X-Arr'], 'v')
    eq(r2.headers['X-Alt'], 'w')
    for (const [name, val] of [['Host', 'evil.com'], ['User-Agent', 'x'], ['Connection', 'keep-alive'], ['Proxy-Authorization', 'Basic x'], ['X-Bad', 'a\r\nInjected: 1'], ['X-Empty', '  '], ['Bad Name', 'v']]) {
      const r = ro.normalizeSubHeaders({ [name]: val })
      ok(!r.ok, '应拒绝 ' + name)
      ok(!(name in r.headers), '非法字段不应进入结果: ' + name)
    }
    const many = {}
    for (let i = 0; i < 21; i++) many['X-H' + i] = 'v' + i
    const r3 = ro.normalizeSubHeaders(many)
    ok(!r3.ok, '超过 20 项应报错')
  })

  await test('parseHeaderLines / headersToLines 往返与行号报错', () => {
    const parsed = ro.parseHeaderLines('# comment\nX-Device-Id: abc123\n\n// note\nX-Other : v2 ')
    ok(parsed.ok, deep(parsed.errors))
    eq(parsed.headers['X-Device-Id'], 'abc123')
    eq(parsed.headers['X-Other'], 'v2')
    const lines = ro.headersToLines(parsed.headers)
    eq(lines, 'X-Device-Id: abc123\nX-Other: v2')
    const bad = ro.parseHeaderLines('X-Good: 1\nnot-a-header\n')
    ok(!bad.ok)
    ok(bad.errors.some((e) => e.includes('第 2 行')), '应带错误行号: ' + deep(bad.errors))
  })

  await test('sanitizeUserAgent 与 resolveSubRequest：单订阅覆盖全局，空值回落', () => {
    eq(ro.sanitizeUserAgent('  MyUA/1.0  '), 'MyUA/1.0')
    eq(ro.sanitizeUserAgent('bad\r\nua'), '')
    eq(ro.sanitizeUserAgent('a'.repeat(300)).length, 256)
    const settings = { subUserAgent: 'GlobalUA/1.0', subHeaders: { 'X-Global': 'g' } }
    const sub1 = { userAgent: 'SubUA/2.0', headers: { 'X-Sub': 's' } }
    const r1 = ro.resolveSubRequest(sub1, settings)
    eq(r1.userAgent, 'SubUA/2.0')
    eq(r1.headers['X-Sub'], 's')
    ok(!('X-Global' in r1.headers), '单订阅请求头应覆盖全局')
    const r2 = ro.resolveSubRequest({}, settings)
    eq(r2.userAgent, 'GlobalUA/1.0')
    eq(r2.headers['X-Global'], 'g')
    const r3 = ro.resolveSubRequest({ userAgent: 'bad\r\nua', headers: { Host: 'evil' } }, settings)
    eq(r3.userAgent, 'GlobalUA/1.0', '非法订阅 UA 应回落全局')
  })

  console.log('\n== 2. Mux 参数归一与 buildConfig 落地 ==')
  await test('normalizeMuxSettings：协议非法回退、数值 clamp、默认值', () => {
    const d = ro.normalizeMuxSettings(null)
    eq(d.enable, false); eq(d.protocol, 'smux'); eq(d.maxConnections, 8); eq(d.minStreams, 8)
    const n = ro.normalizeMuxSettings({ enable: true, protocol: 'YAMUX', maxConnections: 999, minStreams: 0, padding: 1, statistic: true })
    eq(n.enable, true); eq(n.protocol, 'yamux'); eq(n.maxConnections, 128); eq(n.minStreams, 1); eq(n.padding, false); eq(n.statistic, true)
    eq(ro.normalizeMuxSettings({ protocol: 'quic' }).protocol, 'smux')
  })

  await test('applyMuxToProxies：关闭时保留归一节点自带 smux；开启时补齐参数且节点优先；非 smux 协议跳过', () => {
    const proxies = [
      { type: 'vmess', name: 'a' },
      { type: 'ss', name: 'b', smux: { enable: true, protocol: 'yamux', 'max-connections': 2 } },
      { type: 'hysteria2', name: 'c' },
      { type: 'tuic', name: 'd' },
      { type: 'socks5', name: 'e' }
    ]
    ro.applyMuxToProxies(proxies, { enable: false })
    ok(!proxies[0].smux, '关闭时不应给无 smux 的节点加字段')
    eq(proxies[1].smux.enabled, true)
    eq(proxies[1].smux.enable, undefined)
    eq(proxies[1].smux.protocol, 'yamux')
    ok(!proxies[2].smux && !proxies[3].smux, 'UDP/QUIC 类不应加 smux')
    ro.applyMuxToProxies(proxies, { enable: true, protocol: 'smux', maxConnections: 6, minStreams: 4, padding: true, statistic: true })
    eq(proxies[0].smux.enabled, true)
    eq(proxies[0].smux.protocol, 'smux')
    eq(proxies[0].smux['max-connections'], 6)
    eq(proxies[0].smux['min-streams'], 4)
    eq(proxies[0].smux.padding, true)
    eq(proxies[0].smux.statistic, true)
    eq(proxies[1].smux.protocol, 'yamux', '节点自带协议优先')
    eq(proxies[1].smux['max-connections'], 2, '节点自带 max-connections 优先')
    eq(proxies[1].smux['min-streams'], 4, '缺省字段用全局值')
    eq(proxies[4].smux.enabled, true, 'socks5 支持 smux')
    ok(!proxies[2].smux && !proxies[3].smux)
  })

  console.log('\n== 3. sing-box 字段补全、跳过原因与校验 ==')
  const wgPriv = Buffer.alloc(32, 7).toString('base64')
  const wgPub = Buffer.alloc(32, 9).toString('base64')
  const realityGood = Buffer.alloc(32, 3).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
  const complex = {
    outbounds: [
      { type: 'shadowsocks', tag: 'SS-MUX', server: 'ss.example.com', server_port: 8388, method: 'aes-256-gcm', password: 'ss-pw',
        multiplex: { enabled: true, protocol: 'yamux', max_connections: 4, min_streams: 2, padding: true, statistic: true } },
      { type: 'vmess', tag: 'VMESS-WS', server: 'vm.example.com', server_port: 443, uuid: '11111111-1111-4111-8111-111111111111',
        security: 'auto', packet_encoding: 'xudp',
        tls: { enabled: true, server_name: 'cdn.example.com', alpn: ['h2', 'http/1.1'], utls: { enabled: true, fingerprint: 'chrome' } },
        transport: { type: 'ws', path: '/ws', max_early_data: 2048, early_data_header_name: 'Sec-WebSocket-Protocol', headers: { Host: 'cdn.example.com', 'X-Custom': 'abc' } } },
      { type: 'vless', tag: 'VLESS-REALITY', server: 'vl.example.com', server_port: 443, uuid: '22222222-2222-4222-8222-222222222222',
        flow: 'xtls-rprx-vision', packet_encoding: 'xudp',
        tls: { enabled: true, server_name: 'www.example.com', utls: { enabled: true, fingerprint: 'chrome' }, reality: { enabled: true, public_key: realityGood, short_id: 'a1b2' } },
        multiplex: { enabled: true, protocol: 'smux', max_connections: 8, min_streams: 8 } },
      { type: 'vless', tag: 'VLESS-BAD-REALITY', server: 'vb.example.com', server_port: 443, uuid: '22222222-2222-4222-8222-222222222223',
        tls: { enabled: true, server_name: 'vb.example.com', reality: { enabled: true, public_key: 'not-a-32byte-key' } } },
      { type: 'trojan', tag: 'TROJAN-HU', server: 'tr.example.com', server_port: 443, password: 'tr-pw', packet_encoding: 'xudp',
        tls: { enabled: true, server_name: 'tr.example.com' }, transport: { type: 'httpupgrade', path: '/up', headers: { host: 'tr.example.com' } },
        multiplex: { enabled: true, protocol: 'h2mux', max_connections: 3 } },
      { type: 'hysteria2', tag: 'HY2-RANGE', server: 'hy.example.com', password: 'hy-pw',
        server_ports: ['20000:30000'], up_mbps: 20, down_mbps: 100, hop_interval: '30s',
        obfs: { type: 'salamander', password: 'ob-pw' },
        tls: { enabled: true, server_name: 'hy.example.com', alpn: ['h3'], utls: { enabled: true, fingerprint: 'firefox' } } },
      { type: 'hysteria2', tag: 'HY2-PORTS', server: 'hy2.example.com', server_port: 443, password: 'hy2-pw', ports: '40000-41000,42000' },
      { type: 'tuic', tag: 'TUIC-FULL', server: 'tu.example.com', server_port: 443, uuid: '33333333-3333-4333-8333-333333333333', password: 'tu-pw',
        congestion_control: 'bbr', udp_relay_mode: 'native', disable_sni: true, zero_rtt_handshake: true,
        udp_over_stream: true, heartbeat: '10s', tls: { enabled: true, server_name: 'tu.example.com', alpn: ['h3'], insecure: true } },
      { type: 'wireguard', tag: 'WG-NEW', server: 'wg.example.com', server_port: 51820, private_key: wgPriv, peer_public_key: wgPub,
        address: ['172.16.0.2/32', 'fd00::2/128'], mtu: 1420, pre_shared_key: Buffer.alloc(32, 5).toString('base64') },
      { type: 'wireguard', tag: 'WG-OLD', server: 'wg2.example.com', server_port: 51820, private_key: wgPriv, public_key: wgPub, local_address: '172.16.0.3/32' },
      { type: 'socks', tag: 'SOCKS5', server: 's5.example.com', server_port: 1080, version: '5', username: 'u', password: 'p',
        tls: { enabled: true, server_name: 's5.example.com', insecure: true } },
      { type: 'socks', tag: 'SOCKS4', server: 's4.example.com', server_port: 1080, version: '4a' },
      { type: 'http', tag: 'HTTP-TLS', server: 'h.example.com', server_port: 8443, username: 'hu', password: 'hp',
        tls: { enabled: true, server_name: 'h.example.com', alpn: ['http/1.1'], utls: { enabled: true, fingerprint: 'chrome' } } },
      { type: 'vless', tag: 'QUIC-SKIP', server: 'q.example.com', server_port: 443, uuid: '22222222-2222-4222-8222-222222222224', transport: { type: 'quic' } },
      { type: 'shadowtls', tag: 'UNSUPPORTED', server: 'u.example.com', server_port: 443 },
      null,
      { type: 'selector', tag: 'MAIN', outbounds: ['SS-MUX', 'VMESS-WS', 'TUIC-FULL', 'SOCKS4', 'QUIC-SKIP', 'DIRECT'], default: 'SS-MUX' },
      { type: 'urltest', tag: 'Automatic', outbounds: ['VLESS-REALITY', 'HY2-RANGE', 'WG-NEW', 'MAIN'], url: 'https://www.gstatic.com/generate_204', interval: '3m' },
      { type: 'direct', tag: 'DIRECT' }
    ]
  }
  const parsed = m.parseSingBoxConfig(complex, undefined)
  const byName = (n) => parsed.proxies.find((p) => p.name === n)
  await test('shadowsocks / vmess / vless 字段：multiplex、packet-encoding、自定义 ws 请求头', () => {
    const ss = byName('SS-MUX')
    ok(ss.smux && ss.smux.enabled && ss.smux.protocol === 'yamux' && ss.smux['max-connections'] === 4 && ss.smux['min-streams'] === 2 && ss.smux.padding === true && ss.smux.statistic === true, deep(ss))
    const vm = byName('VMESS-WS')
    eq(vm['packet-encoding'], 'xudp')
    eq(vm['ws-opts'].path, '/ws')
    eq(vm['ws-opts'].headers.Host, 'cdn.example.com')
    eq(vm['ws-opts'].headers['X-Custom'], 'abc')
    eq(vm['ws-opts']['max-early-data'], 2048)
    eq(vm['client-fingerprint'], 'chrome')
    eq(vm.network, 'ws')
    const vl = byName('VLESS-REALITY')
    eq(vl.flow, 'xtls-rprx-vision')
    eq(vl['packet-encoding'], 'xudp')
    eq(vl['reality-opts']['public-key'], realityGood)
    eq(vl['reality-opts']['short-id'], 'a1b2')
    eq(vl.smux.protocol, 'smux')
    eq(vl.smux['max-connections'], 8)
  })
  await test('坏 REALITY 公钥退化为普通 TLS（不写会让 mihomo 整份配置失败的字段）', () => {
    const bad = byName('VLESS-BAD-REALITY')
    ok(bad, '该节点应保留为普通 TLS 节点')
    eq(bad.tls, true)
    ok(!bad['reality-opts'], '坏公钥不应写 reality-opts')
  })
  await test('trojan httpupgrade、hy2 server_ports/hop/up/down/fp、tuic 字段补全', () => {
    const tr = byName('TROJAN-HU')
    eq(tr.network, 'ws')
    eq(tr['ws-opts']['v2ray-http-upgrade'], true)
    eq(tr['ws-opts'].headers.Host, 'tr.example.com')
    eq(tr['packet-encoding'], 'xudp')
    eq(tr.smux.protocol, 'h2mux')
    const hy = byName('HY2-RANGE')
    eq(hy.port, 20000)
    eq(hy.ports, '20000-30000')
    eq(hy.up, '20 Mbps')
    eq(hy.down, '100 Mbps')
    eq(hy['hop-interval'], 30)
    eq(hy.obfs, 'salamander')
    eq(hy['obfs-password'], 'ob-pw')
    eq(hy['client-fingerprint'], 'firefox')
    const hy2 = byName('HY2-PORTS')
    eq(hy2.port, 443)
    eq(hy2.ports, '40000-41000,42000')
    const tu = byName('TUIC-FULL')
    eq(tu['disable-sni'], true)
    eq(tu['reduce-rtt'], true)
    eq(tu['udp-over-stream'], true)
    eq(tu['heartbeat-interval'], 10000)
    eq(tu['skip-cert-verify'], true)
    eq(tu.sni, 'tu.example.com')
  })
  await test('wireguard 新/旧字段、socks5/http 映射及 tls sni', () => {
    const wg1 = byName('WG-NEW')
    eq(wg1.type, 'wireguard')
    eq(wg1['public-key'], wgPub)
    ok(!('peer-public-key' in wg1), '应输出规范 public-key')
    eq(wg1.ip, '172.16.0.2/32')
    eq(wg1.ipv6, 'fd00::2/128')
    ok(!('address' in wg1), '应输出规范 ip')
    eq(wg1.mtu, 1420)
    eq(wg1['pre-shared-key'], Buffer.alloc(32, 5).toString('base64'))
    const wg2 = byName('WG-OLD')
    eq(wg2.ip, '172.16.0.3/32')
    const s5 = byName('SOCKS5')
    eq(s5.type, 'socks5')
    eq(s5.username, 'u')
    eq(s5.tls, true)
    eq(s5.sni, 's5.example.com')
    ok(!('servername' in s5), 'socks5 不应输出 servername')
    ok(!byName('SOCKS4'), 'SOCKS4/4a 应被跳过')
    const h = byName('HTTP-TLS')
    eq(h.type, 'http')
    eq(h.tls, true)
    eq(h.sni, 'h.example.com')
    eq(h['client-fingerprint'], 'chrome')
    ok(!byName('QUIC-SKIP') && !byName('UNSUPPORTED'), '不支持的传输层/协议应跳过')
  })
  await test('parseSingBoxConfig report 记录跳过出站与原因；分组过滤掉被跳过节点', () => {
    const report = { outbounds: 0, skipped: [] }
    const p = m.parseSingBoxConfig(complex, report)
    eq(report.outbounds, complex.outbounds.length)
    const reasonOf = (tag) => (report.skipped.find((s) => s.tag === tag) || {}).reason || ''
    ok(reasonOf('SOCKS4').includes('SOCKS4'), 'SOCKS4 原因: ' + reasonOf('SOCKS4'))
    ok(reasonOf('QUIC-SKIP').includes('传输层'), 'QUIC 原因: ' + reasonOf('QUIC-SKIP'))
    ok(reasonOf('UNSUPPORTED').includes('不支持的协议'), '未知协议原因: ' + reasonOf('UNSUPPORTED'))
    ok(report.skipped.some((s) => s.reason === '出站配置不是对象'), '非对象出站应记录')
    const sel = p.groups.find((g) => g.name === 'MAIN')
    ok(sel && sel.proxies.includes('SS-MUX') && sel.proxies.includes('DIRECT'), deep(sel))
    ok(!sel.proxies.includes('SOCKS4') && !sel.proxies.includes('QUIC-SKIP'), '分组不应含被跳过节点')
    ok(!p.proxies.some((x) => x.name === 'MAIN' || x.name === 'Automatic'), '分组不应混进 proxies')
    const auto = p.groups.find((g) => g.name === 'Automatic')
    eq(auto.type, 'url-test')
    eq(auto.interval, 180)
    ok(auto.proxies.includes('VLESS-REALITY') && auto.proxies.includes('WG-NEW'), deep(auto))
  })
  await test('validateSingBoxConfig：合法/非法 JSON、缺 outbounds、全部跳过、YAML 输入', () => {
    const good = m.validateSingBoxConfig(complex)
    ok(good.ok, '复杂合法配置应通过: ' + deep(good.errors))
    ok(good.proxies >= 12, 'proxies 数量: ' + good.proxies)
    ok(good.skipped.length >= 4, '应返回 skipped 明细')
    const badJson = m.validateSingBoxConfig('{not json')
    ok(!badJson.ok && badJson.errors.length > 0)
    const noOut = m.validateSingBoxConfig(JSON.stringify({ inbounds: [] }))
    ok(!noOut.ok && noOut.errors.some((e) => e.includes('outbounds')))
    const emptyOut = m.validateSingBoxConfig(JSON.stringify({ outbounds: [] }))
    ok(!emptyOut.ok && emptyOut.errors.some((e) => e.includes('为空')))
    const none = m.validateSingBoxConfig(JSON.stringify({ outbounds: [{ type: 'shadowtls', tag: 'x', server: 'a', server_port: 1 }] }))
    ok(!none.ok && none.errors.some((e) => e.includes('没有可用的代理节点')))
    eq(none.skipped.length, 1)
    const asYaml = m.validateSingBoxConfig(yaml.dump({ outbounds: complex.outbounds }, { lineWidth: -1 }))
    ok(asYaml.ok, 'YAML 形态应通过: ' + deep(asYaml.errors))
  })
  await test('无效 WireGuard 密钥被跳过并给出原因（避免内核整份配置失败）', () => {
    const bad = m.validateSingBoxConfig(JSON.stringify({ outbounds: [{ type: 'wireguard', tag: 'WG-BAD', server: 'w.example.com', server_port: 51820, private_key: 'bad', public_key: 'bad', local_address: '10.0.0.2/32' }] }))
    ok(!bad.ok)
    ok(bad.skipped.length === 1 && bad.skipped[0].reason.includes('32 字节'), deep(bad.skipped))
  })

  console.log('\n== 4. buildConfig：Mux 写入、wireguard 旧字段归一、真实内核校验 ==')
  const baseSettings = { mixedPort: 17996, controllerPort: 19096, delayTestUrl: 'https://www.gstatic.com/generate_204', delayTestInterval: 300, customRules: [], groups: [], dns: {} }
  const legacyWg = { name: 'WG-LEGACY', type: 'wireguard', server: 'wg3.example.com', port: 51820, 'private-key': wgPriv, 'peer-public-key': wgPub, address: '172.16.0.9/32' }
  await test('全局开启 Mux：支持协议写入 smux 参数，节点自带参数优先，UDP 类不加；wireguard 字段归一', () => {
    const muxSettings = { ...baseSettings, mux: { enable: true, protocol: 'smux', maxConnections: 6, minStreams: 4, padding: true, statistic: true } }
    const yml = m.buildConfig([...parsed.proxies, legacyWg], [], muxSettings, parsed.groups)
    const doc = yaml.load(yml)
    const get = (n) => doc.proxies.find((p) => p.name === n)
    const vm = get('VMESS-WS')
    eq(vm.smux.enabled, true)
    eq(vm.smux['max-connections'], 6)
    eq(vm.smux['min-streams'], 4)
    eq(vm.smux.padding, true)
    eq(vm.smux.statistic, true)
    const ss = get('SS-MUX')
    eq(ss.smux.protocol, 'yamux', '节点自带协议优先')
    eq(ss.smux['max-connections'], 4, '节点自带 max-connections 优先')
    eq(ss.smux['min-streams'], 2)
    const tr = get('TROJAN-HU')
    eq(tr.smux.protocol, 'h2mux')
    eq(tr.smux['max-connections'], 3)
    eq(tr.smux['min-streams'], 4, '缺省字段用全局值')
    const s5 = get('SOCKS5')
    eq(s5.smux.enabled, true)
    const hy = get('HY2-RANGE')
    ok(!hy.smux, 'hysteria2 不应写 smux')
    const wg = get('WG-LEGACY')
    eq(wg['public-key'], wgPub)
    ok(!('peer-public-key' in wg), '旧 peer-public-key 应清理')
    eq(wg.ip, '172.16.0.9/32')
    ok(!('address' in wg), '旧 address 应清理')
    ok(m.isValidProxy(wg), '归一后的 wireguard 应通过 isValidProxy')
  })
  await test('全局关闭 Mux：不注入新 smux，仅保留节点自带并归一 enable→enabled', () => {
    const yml = m.buildConfig([...parsed.proxies, legacyWg], [], { ...baseSettings, mux: { enable: false, protocol: 'smux', maxConnections: 8, minStreams: 8, padding: false, statistic: false } }, parsed.groups)
    const doc = yaml.load(yml)
    const vm = doc.proxies.find((p) => p.name === 'VMESS-WS')
    ok(!vm.smux, '关闭时通用节点不应带 smux')
    const ss = doc.proxies.find((p) => p.name === 'SS-MUX')
    eq(ss.smux.enabled, true, 'sing-box 节点自带 multiplex 应保留')
    eq(ss.smux.enable, undefined)
  })
  await test('生成的 Mux + 多协议配置通过真实 mihomo -t 校验', () => {
    const muxSettings = { ...baseSettings, mux: { enable: true, protocol: 'smux', maxConnections: 6, minStreams: 4, padding: true, statistic: true } }
    const yml = m.buildConfig([...parsed.proxies, legacyWg], [], muxSettings, parsed.groups)
    const binName = process.arch === 'arm64' ? 'mihomo-arm64' : 'mihomo-x64'
    const bin = path.join(base, 'resources/bin', binName)
    if (!fs.existsSync(bin)) { console.log('  SKIP 缺少 ' + binName + '，跳过内核配置校验'); return }
    const dir = fs.mkdtempSync(path.join(tmp, 'mihomo-'))
    const cfg = path.join(dir, 'config.yaml')
    fs.writeFileSync(cfg, yml)
    for (const gf of ['country.mmdb', 'geosite.dat', 'ASN.mmdb']) {
      const srcGeo = path.join(base, 'resources/geo', gf)
      if (fs.existsSync(srcGeo)) fs.copyFileSync(srcGeo, path.join(dir, gf))
    }
    let out = ''
    try {
      out = execFileSync(bin, ['-t', '-d', dir, '-f', cfg], { encoding: 'utf-8', timeout: 40000, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      throw new Error('mihomo -t 失败: ' + String((e && (e.stderr || e.stdout || e.message)) || e).slice(0, 1000))
    }
    ok(/test is successful/i.test(out), 'mihomo -t 未返回成功: ' + out)
  })

  console.log('\n== 5. 节点/订阅 URI 往返（hy2 / tuic / vmess httpupgrade / trojan 传输层） ==')
  await test('Hysteria2 URI：up/down/hop-interval/fp 解析与再导出', () => {
    const uri = 'hysteria2://hy-pw@hy.example.com:443?sni=hy.example.com&obfs=salamander&obfs-password=ob&mport=20000-30000&up=20&down=100&hop-interval=30&fp=firefox&alpn=h3#HY2'
    const p1 = m.parseNodeUri(uri)
    ok(p1, '应可解析')
    eq(p1.type, 'hysteria2')
    eq(p1.up, '20'); eq(p1.down, '100'); eq(p1['hop-interval'], 30); eq(p1['client-fingerprint'], 'firefox')
    const out = m.toNodeUri(p1)
    ok(out.includes('up=20') && out.includes('down=100') && out.includes('hop-interval=30') && out.includes('fp=firefox'), out)
    const p2 = m.parseNodeUri(out)
    eq(p2['hop-interval'], 30); eq(p2.up, '20'); eq(p2['client-fingerprint'], 'firefox')
  })
  await test('TUIC URI：udp_over_stream / disable_sni / reduce_rtt / heartbeat 往返', () => {
    const p0 = { name: 'TUIC', type: 'tuic', server: 'tu.example.com', port: 443, uuid: '33333333-3333-4333-8333-333333333333', password: 'pw', 'disable-sni': true, 'reduce-rtt': true, 'udp-over-stream': true, heartbeat: 10000, alpn: ['h3'] }
    const uri = m.toNodeUri(p0)
    ok(uri.startsWith('tuic://'), uri)
    ok(uri.includes('udp_over_stream=1') && uri.includes('disable_sni=1') && uri.includes('reduce_rtt=1') && uri.includes('heartbeat=10000'), uri)
    const p1 = m.parseNodeUri(uri)
    eq(p1['udp-over-stream'], true); eq(p1['disable-sni'], true); eq(p1['reduce-rtt'], true); eq(p1.heartbeat, 10000)
  })
  await test('VMess httpupgrade 与 Trojan httpupgrade/h2/http/xhttp 导出后可再解析', () => {
    const vm = { name: 'VM-HU', type: 'vmess', server: 'v.example.com', port: 443, uuid: '11111111-1111-4111-8111-111111111111', alterId: 0, cipher: 'auto', network: 'ws', tls: true, servername: 'v.example.com', 'ws-opts': { path: '/up', headers: { Host: 'v.example.com' }, 'v2ray-http-upgrade': true } }
    const vu = m.toNodeUri(vm)
    const vj = JSON.parse(Buffer.from(vu.slice('vmess://'.length), 'base64').toString('utf8'))
    eq(vj.net, 'httpupgrade')
    eq(vj.path, '/up')
    const vp = m.parseNodeUri(vu)
    eq(vp.network, 'ws')
    eq(vp['ws-opts']['v2ray-http-upgrade'], true)
    for (const net of ['ws', 'h2', 'http', 'xhttp']) {
      const tr = { name: 'TR-' + net, type: 'trojan', server: 't.example.com', port: 443, password: 'pw', sni: 't.example.com', network: net }
      if (net === 'ws') tr['ws-opts'] = { path: '/ws', headers: { Host: 't.example.com' }, 'v2ray-http-upgrade': true }
      else if (net === 'h2') tr['h2-opts'] = { path: '/h2', host: ['t.example.com'] }
      else if (net === 'http') tr['http-opts'] = { path: ['/h'] }
      else tr['xhttp-opts'] = { path: '/x', host: 't.example.com', mode: 'auto' }
      const u = m.toNodeUri(tr)
      ok(u.startsWith('trojan://'), net + ' uri: ' + u)
      const p = m.parseNodeUri(u)
      ok(p, net + ' 应可再解析: ' + u)
      eq(p.network, net)
    }
  })
  await test('sing-box 配置解析结果可导出 URI 再解析（round-trip 抽检 hy2/tuic/ws）', () => {
    for (const name of ['HY2-RANGE', 'TUIC-FULL', 'VMESS-WS']) {
      const p0 = byName(name)
      const u = m.toNodeUri(p0)
      ok(u, name + ' 应可导出 URI')
      const p1 = m.parseNodeUri(u)
      ok(p1, name + ' URI 应可再解析: ' + u)
      eq(p1.type, p0.type, name + ' type')
      eq(p1.server, p0.server, name + ' server')
      eq(p1.port, p0.port, name + ' port')
      if (name === 'TUIC-FULL') { eq(p1['udp-over-stream'], true); eq(p1['disable-sni'], true); eq(p1['reduce-rtt'], true) }
      if (name === 'HY2-RANGE') { eq(p1.ports, '20000-30000'); eq(p1['hop-interval'], 30); eq(p1.up, '20'); eq(p1.down, '100') }
      if (name === 'VMESS-WS') { eq(p1.network, 'ws'); eq(p1['ws-opts'].headers.Host, 'cdn.example.com') }
    }
  })

  console.log('\n== 6. 订阅抓取自定义请求头（直连重定向脱敏 + 代理路径） ==')
  const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
  await test('直连：发送自定义 UA/请求头，非法禁止头被丢弃', async () => {
    let seen = null
    const srv = http.createServer((rq, rs) => { seen = rq.headers; rs.end('X-OK') })
    const port = await listen(srv)
    try {
      const r = await m.fetchUrlWithMeta('http://127.0.0.1:' + port + '/sub', 'MyUA/2.0', { headers: { 'X-Device-Id': 'dev-1', Host: 'evil.example', 'User-Agent': 'evil', Connection: 'keep-alive' } })
      eq(r.text, 'X-OK')
      ok(seen, 'server 应收到请求')
      eq(seen['user-agent'], 'MyUA/2.0')
      eq(seen['x-device-id'], 'dev-1')
      eq(seen.host, '127.0.0.1:' + port, '不能覆盖 Host')
    } finally { srv.close() }
  })
  await test('直连跨域重定向：保留普通自定义头、剥离 Authorization/Cookie', async () => {
    let seenA = null, seenB = null
    const srvB = http.createServer((rq, rs) => { seenB = rq.headers; rs.end('B') })
    const portB = await listen(srvB)
    const srvA = http.createServer((rq, rs) => {
      seenA = rq.headers
      rs.writeHead(302, { Location: 'http://127.0.0.1:' + portB + '/final' })
      rs.end()
    })
    const portA = await listen(srvA)
    try {
      const r = await m.fetchUrlWithMeta('http://127.0.0.1:' + portA + '/start', 'MyUA/2.0', { headers: { 'X-Device-Id': 'dev-2', Authorization: 'Bearer secret', Cookie: 'sid=1' } })
      eq(r.text, 'B')
      eq(seenB['x-device-id'], 'dev-2', '跨域应保留普通自定义头')
      ok(!seenB.authorization, '跨域应剥离 Authorization')
      ok(!seenB.cookie, '跨域应剥离 Cookie')
      eq(seenA['x-device-id'], 'dev-2')
    } finally { srvA.close(); srvB.close() }
  })
  await test('代理路径：请求头发送与跨域重定向脱敏', async () => {
    let seen2 = null
    const proxySrv = http.createServer((rq, rs) => {
      if (String(rq.url).includes('/start')) {
        rs.writeHead(302, { Location: 'http://b.invalid/end' })
        rs.end()
      } else {
        seen2 = rq.headers
        rs.end('PROXY-OK')
      }
    })
    const port = await listen(proxySrv)
    try {
      const r = await m.fetchUrlWithMeta('http://a.invalid/start', 'ProxyUA/1.0', { proxyUrl: 'http://127.0.0.1:' + port, headers: { 'X-Device-Id': 'dev-3', Authorization: 'Bearer p', Cookie: 'c=1' } })
      eq(r.text, 'PROXY-OK')
      ok(seen2, '代理应收到重定向后的请求')
      eq(seen2['x-device-id'], 'dev-3')
      eq(seen2['user-agent'], 'ProxyUA/1.0')
      ok(!seen2.authorization && !seen2.cookie, '代理跨域重定向应剥离敏感头: ' + deep(seen2))
    } finally { proxySrv.close() }
  })
  await test('代理返回 403 映射为可读错误，不泄漏内部异常', async () => {
    const srv = http.createServer((rq, rs) => { rs.writeHead(403); rs.end('denied') })
    const port = await listen(srv)
    try {
      let msg = ''
      try { await m.fetchUrlWithMeta('http://127.0.0.1:' + port + '/x', 'UA') } catch (e) { msg = e.message }
      ok(msg.includes('HTTP 403') && msg.includes('被服务器拒绝'), msg)
    } finally { srv.close() }
  })

  console.log('\n== 7. 主进程 / preload / UI 接线 ==')
  const mainSrc = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf8')
  const storeSrc = fs.readFileSync(path.join(base, 'src/main/store.ts'), 'utf8')
  const preloadSrc = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf8')
  const envSrc = fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf8')
  const settingsVue = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf8')
  const subsVue = fs.readFileSync(path.join(base, 'src/renderer/src/views/SubsView.vue'), 'utf8')
  await test('settings:set 校验 UA / subHeaders / mux 并归一', () => {
    ok(mainSrc.includes('patch.subUserAgent !== undefined'))
    ok(mainSrc.includes('normalizeSubHeaders(patch.subHeaders)'))
    ok(mainSrc.includes('normalizeMuxSettings({ ...(cur.mux || {}), ...(patch.mux || {}) })'))
  })
  await test('订阅新增/更新/刷新/自动更新全部走 resolveSubRequest（全局 + 单订阅覆盖）', () => {
    ok(/function fetchSubUrl\(url: string, userAgent: string, via: 'auto' \| 'proxy' \| 'direct' = 'auto', headers\?: Record<string, string>\)/.test(mainSrc))
    const subOpsSrc = fs.readFileSync(path.join(base, 'src/main/sub-ops.ts'), 'utf8')
    // 新增/手动刷新/批量更新在 sub-ops.ts（3 处），自动更新在 index.ts autoUpdatePass（1 处），合计 >= 4
    const subOpsCalls = (subOpsSrc.match(/resolveSubRequest\(/g) || []).length
    const mainCalls = (mainSrc.match(/resolveSubRequest\(/g) || []).length
    ok(subOpsCalls >= 3 && subOpsCalls + mainCalls >= 4, 'resolveSubRequest 调用次数不足: subOps=' + subOpsCalls + ' main=' + mainCalls)
    ok(/sub:updateMeta[\s\S]{0,200}userAgent\?: string; headers\?: Record<string, string>/.test(mainSrc))
    ok(subOpsSrc.includes('normalizeSubHeaders(payload.headers)') && /sub:updateMeta[\s\S]{0,160}updateSubscriptionMetaCore\(payload\)/.test(mainSrc), '编辑订阅请求头校验与共用逻辑接线缺失')
  })
  await test('preload / env.d.ts / SettingsView / SubsView 暴露新字段与操作入口', () => {
    ok(preloadSrc.includes('userAgent?: string; headers?: Record<string, string>'))
    ok(envSrc.includes('userAgent?: string; headers?: Record<string, string>'))
    ok(settingsVue.includes('openSubHeaders') && settingsVue.includes('saveSubHeaders') && settingsVue.includes('openMux') && settingsVue.includes('saveMux'))
    ok(settingsVue.includes('window.api.applySettings()'))
    ok(subsVue.includes('headersText') && subsVue.includes('parseHeaderText') && subsVue.includes('userAgent: f.userAgent.trim(), headers }'))
  })
  await test('store.ts 默认值与加载归一包含 subHeaders / mux', () => {
    ok(storeSrc.includes('subHeaders: {}'))
    ok(storeSrc.includes('mux: { ...DEFAULT_MUX_SETTINGS }'))
    ok(storeSrc.includes('normalizeSubHeaders((mig.settings as any).subHeaders)'))
    ok(storeSrc.includes('normalizeMuxSettings((mig.settings as any).mux)'))
  })
}

main().then(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log('\n==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
}).catch((e) => {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
  console.error(e)
  process.exit(1)
})