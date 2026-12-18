/* 扩展分享协议往返测试：hysteria2 / tuic / anytls / snell / ssr / socks5 / http */
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')

let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}

const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')

function loadTs(file) {
  const src = fs.readFileSync(path.join(base, file), 'utf-8')
  const out = esbuild.buildSync({
    stdin: { contents: src, resolveDir: base, loader: 'ts' },
    bundle: false, write: false, format: 'cjs', platform: 'node', logLevel: 'silent'
  }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}

// subscription.ts 依赖 share-protocols，需一起打包
function loadBundle(entry) {
  const out = esbuild.buildSync({
    entryPoints: [path.join(base, entry)],
    bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
    external: ['electron']
  }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}

const sub = loadBundle('src/main/subscription.ts')
const { parseNodeUri, toNodeUri, parseSubscriptionText } = sub

console.log('\n== A. 扩展协议解析 ==')
const CASES = [
  { name: 'hysteria2', uri: 'hysteria2://mypw@example.com:8443?sni=example.com&insecure=1#HY2节点',
    expect: { type: 'hysteria2', server: 'example.com', port: 8443, password: 'mypw', sni: 'example.com', name: 'HY2节点' } },
  { name: 'hy2 别名', uri: 'hy2://pw@a.com:443?sni=b.com#n2',
    expect: { type: 'hysteria2', server: 'a.com', port: 443, password: 'pw' } },
  { name: 'tuic', uri: 'tuic://uuid-123:pw456@t.com:443?sni=t.com&alpn=h3&congestion_control=bbr#TUIC节点',
    expect: { type: 'tuic', server: 't.com', port: 443, uuid: 'uuid-123', password: 'pw456', name: 'TUIC节点' } },
  { name: 'anytls', uri: 'anytls://pw@an.com:8443?sni=an.com#ANY节点',
    expect: { type: 'anytls', server: 'an.com', port: 8443, password: 'pw' } },
  { name: 'snell', uri: 'snell://pskkey@sn.com:1234?version=4#SN节点',
    expect: { type: 'snell', server: 'sn.com', port: 1234, psk: 'pskkey', version: 4 } },
  { name: 'socks5', uri: 'socks5://user:pass@s5.com:1080#S5节点',
    expect: { type: 'socks5', server: 's5.com', port: 1080, username: 'user', password: 'pass' } },
  { name: 'http', uri: 'http://user:pass@hp.com:8080#HTTP节点',
    expect: { type: 'http', server: 'hp.com', port: 8080, username: 'user', password: 'pass' } }
]

for (const c of CASES) {
  test('解析 ' + c.name, () => {
    const p = parseNodeUri(c.uri)
    ok(p, '解析失败')
    for (const [k, v] of Object.entries(c.expect)) {
      ok(String(p[k]) === String(v), k + ' 期望 ' + v + ' 实际 ' + p[k])
    }
  })
}

test('解析 ssr（base64url 结构）', () => {
  const b64u = s => Buffer.from(s, 'utf-8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const main = ['ssr.com', '443', 'auth_aes128_md5', 'aes-128-cfb', 'tls1.2_ticket_auth', b64u('secret')].join(':')
  const uri = 'ssr://' + b64u(main) + '/?remarks=' + b64u('SSR节点') + '&obfsparam=' + b64u('cloudfront.com')
  const p = parseNodeUri(uri)
  ok(p, '解析失败')
  ok(p.type === 'ssr', 'type=' + p.type)
  ok(p.server === 'ssr.com' && p.port === 443, 'server/port 错: ' + p.server + ':' + p.port)
  ok(p.password === 'secret', 'password=' + p.password)
  ok(p.name === 'SSR节点', 'name=' + p.name)
  ok(p['obfs-param'] === 'cloudfront.com', 'obfs-param=' + p['obfs-param'])
})

console.log('\n== B. 生成 + 往返可逆 ==')
for (const c of CASES) {
  test('往返 ' + c.name, () => {
    const p1 = parseNodeUri(c.uri)
    const uri2 = toNodeUri(p1)
    ok(uri2, '生成为空')
    const p2 = parseNodeUri(uri2)
    ok(p2, '再解析失败: ' + uri2)
    for (const k of ['type', 'server', 'port']) {
      ok(String(p1[k]) === String(p2[k]), k + ' 往返不一致: ' + p1[k] + ' -> ' + p2[k])
    }
    const uri3 = toNodeUri(p2)
    ok(uri2 === uri3, '二次生成不一致:\n' + uri2 + '\n' + uri3)
  })
}

test('往返 ssr', () => {
  const p = { name: 'SSR节点', type: 'ssr', server: 'ssr.com', port: 443, cipher: 'aes-128-cfb', password: 'secret', obfs: 'tls1.2_ticket_auth', protocol: 'auth_aes128_md5', 'obfs-param': 'cloudfront.com' }
  const uri = toNodeUri(p)
  ok(uri.startsWith('ssr://'), '前缀错: ' + uri.slice(0, 12))
  const p2 = parseNodeUri(uri)
  ok(p2, '再解析失败')
  ok(p2.server === p.server && p2.port === p.port, 'server/port 错')
  ok(p2.password === p.password, 'password 错: ' + p2.password)
  ok(p2.name === p.name, 'name 错: ' + p2.name)
  ok(p2['obfs-param'] === p['obfs-param'], 'obfs-param 错')
})

console.log('\n== C. 订阅文本识别扩展协议 ==')
test('裸 URI 列表可识别 hysteria2', () => {
  const r = parseSubscriptionText('hysteria2://pw@h.com:443#H1\nanytls://pw@a.com:443#A1')
  ok(r.proxies.length === 2, '解析数=' + r.proxies.length)
  ok(r.proxies[0].type === 'hysteria2' && r.proxies[1].type === 'anytls', '类型错')
})
test('base64 列表可识别扩展协议', () => {
  const raw = 'hysteria2://pw@h.com:443#H1\ntuic://u:p@t.com:443#T1'
  const b = Buffer.from(raw, 'utf-8').toString('base64')
  const r = parseSubscriptionText(b)
  ok(r.proxies.length === 2, '解析数=' + r.proxies.length)
})
test('缺 password 的 hysteria2 被拒绝', () => {
  ok(parseNodeUri('hysteria2://@h.com:443#x') === null, '缺密码未拒绝')
})

console.log('\n== D. 多格式解析增强 ==')
test('SS SIP002 明文/百分号编码 userinfo + IPv6', () => {
  const p = parseNodeUri('ss://2022-blake3-aes-128-gcm%3Aabc%2Fdef%3D@[2001:db8::1]:8388#IPv6SS')
  ok(p && p.type === 'ss', '解析失败')
  ok(p.cipher === '2022-blake3-aes-128-gcm', 'cipher=' + p.cipher)
  ok(p.password === 'abc/def=', 'password=' + p.password)
  ok(p.server === '2001:db8::1' && p.port === 8388, 'server/port=' + p.server + ':' + p.port)
})

test('SS plugin：obfs-local → obfs 插件配置', () => {
  const p = parseNodeUri('ss://YWVzLTI1Ni1nY206cGFzcw==@1.2.3.4:443?plugin=obfs-local%3Bobfs%3Dhttp%3Bobfs-host%3Dbing.com#SSObfs')
  ok(p && p.plugin === 'obfs', 'plugin=' + (p && p.plugin))
  ok(p['plugin-opts'] && p['plugin-opts'].mode === 'http' && p['plugin-opts'].host === 'bing.com', 'opts=' + JSON.stringify(p && p['plugin-opts']))
})
test('SS plugin：v2ray-plugin → websocket + tls + host/path', () => {
  const p = parseNodeUri('ss://YWVzLTI1Ni1nY206cGFzcw==@1.2.3.4:443?plugin=v2ray-plugin%3Bmode%3Dwebsocket%3Btls%3Bhost%3Dexample.com%3Bpath%3D%2Fws#SSV2')
  ok(p && p.plugin === 'v2ray-plugin', 'plugin=' + (p && p.plugin))
  const o = p['plugin-opts'] || {}
  ok(o.mode === 'websocket' && o.tls === true && o.host === 'example.com' && o.path === '/ws', 'opts=' + JSON.stringify(o))
})

test('VMess JSON：gRPC + TLS + SNI/ALPN/fp', () => {
  const json = { v: '2', ps: 'VM-GRPC', add: 'vm.example.com', port: '443', id: '11111111-2222-3333-4444-555555555555', aid: '0', scy: 'auto', net: 'grpc', path: 'svc', tls: 'tls', sni: 'vm.example.com', alpn: 'h2,http/1.1', fp: 'chrome' }
  const p = parseNodeUri('vmess://' + Buffer.from(JSON.stringify(json)).toString('base64'))
  ok(p && p.type === 'vmess', '解析失败')
  ok(p.network === 'grpc' && p['grpc-opts']?.['grpc-service-name'] === 'svc', 'grpc opts=' + JSON.stringify(p['grpc-opts']))
  ok(p.tls === true && p.servername === 'vm.example.com' && p['client-fingerprint'] === 'chrome', 'tls/sni/fp 错')
  ok(Array.isArray(p.alpn) && p.alpn.length === 2, 'alpn=' + JSON.stringify(p.alpn))
})
test('VMess URI 形态（uuid@host:port?security=tls&type=ws）', () => {
  const p = parseNodeUri('vmess://11111111-2222-3333-4444-555555555555@v.example.com:443?security=tls&type=ws&path=%2Fws&host=cdn.example.com&sni=cdn.example.com#VMUri')
  ok(p && p.type === 'vmess' && p.uuid === '11111111-2222-3333-4444-555555555555', 'uuid=' + (p && p.uuid))
  ok(p.network === 'ws' && p['ws-opts']?.path === '/ws' && p['ws-opts']?.headers?.Host === 'cdn.example.com', 'ws opts=' + JSON.stringify(p['ws-opts']))
  ok(p.tls === true && p.servername === 'cdn.example.com', 'tls/sni 错')
})

test('Trojan：WS 传输 + insecure + fp', () => {
  const p = parseNodeUri('trojan://pw@tj.example.com:443?type=ws&path=%2Ftr&host=cdn.example.com&sni=tj.example.com&insecure=1&fp=firefox#TJWS')
  ok(p && p.network === 'ws' && p['ws-opts']?.path === '/tr' && p['ws-opts']?.headers?.Host === 'cdn.example.com', 'ws opts=' + JSON.stringify(p && p['ws-opts']))
  ok(p['skip-cert-verify'] === true && p['client-fingerprint'] === 'firefox' && p.sni === 'tj.example.com', 'tls 参数错')
})

test('VLESS：Reality + gRPC + flow/fp/alpn', () => {
  const KEY = Buffer.alloc(32, 1).toString('base64url')
  const uri = 'vless://aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee@vl.example.com:443?security=reality&sni=www.apple.com&pbk=' + KEY + '&sid=ab12&type=grpc&serviceName=gsvc&flow=xtls-rprx-vision&fp=safari&alpn=h2%2Chttp%2F1.1#VLR'
  const p = parseNodeUri(uri)
  ok(p && p.tls === true && p['reality-opts']?.['public-key'] === KEY && p['reality-opts']?.['short-id'] === 'ab12', 'reality=' + JSON.stringify(p && p['reality-opts']))
  ok(p.network === 'grpc' && p['grpc-opts']?.['grpc-service-name'] === 'gsvc', 'grpc=' + JSON.stringify(p && p['grpc-opts']))
  ok(p.flow === 'xtls-rprx-vision' && p['client-fingerprint'] === 'safari' && p.servername === 'www.apple.com', 'flow/fp/sni 错')
  const back = parseNodeUri(toNodeUri(p))
  ok(back && back.tls === true && back['reality-opts']?.['public-key'] === KEY, 'reality 往返丢失')
})
test('VLESS：坏 REALITY 公钥不拖垮整份配置（退化为普通 TLS）', () => {
  const p = parseNodeUri('vless://u@v.example.com:443?security=reality&sni=v.example.com&pbk=BADKEY&type=tcp#BAD')
  ok(p && p.tls === true && !p['reality-opts'], '坏公钥不应写入 reality-opts: ' + JSON.stringify(p))
})
test('VLESS：httpupgrade → mihomo ws + v2ray-http-upgrade', () => {
  const p = parseNodeUri('vless://u@v.example.com:443?security=tls&type=httpupgrade&path=%2Fup&host=up.example.com#VLUP')
  ok(p && p.network === 'ws' && p['ws-opts']?.['v2ray-http-upgrade'] === true && p['ws-opts']?.path === '/up', 'ws-opts=' + JSON.stringify(p && p['ws-opts']))
})

test('VLESS vision + TLS 导出不得被误写成 reality', () => {
  const p = { name: 'Vision', type: 'vless', server: 'v.example.com', port: 443, uuid: 'u1', tls: true, flow: 'xtls-rprx-vision', servername: 'v.example.com' }
  const uri = toNodeUri(p)
  ok(uri.includes('security=tls') && !uri.includes('security=reality'), 'uri=' + uri)
  const back = parseNodeUri(uri)
  ok(back && back.tls === true && !back['reality-opts'], '往返后误带 reality: ' + JSON.stringify(back))
})

test('Hysteria v1：auth/peer/up/down/obfs/insecure', () => {
  const p = parseNodeUri('hysteria://h.com:36712?auth=token123&peer=bing.com&upmbps=50&downmbps=100&obfs=xplus&insecure=1#HY1')
  ok(p && p.type === 'hysteria' && p['auth-str'] === 'token123', 'auth=' + (p && p['auth-str']))
  ok(p.sni === 'bing.com' && p.up === '50' && p.down === '100' && p.obfs === 'xplus' && p['skip-cert-verify'] === true, '参数错: ' + JSON.stringify(p))
  const back = parseNodeUri(toNodeUri(p))
  ok(back && back['auth-str'] === 'token123' && back.port === 36712, '往返失败')
})

test('Hysteria2：mport 端口跳跃 + alpn + pinSHA256', () => {
  const pin = 'a'.repeat(64)
  const p = parseNodeUri('hysteria2://pass@h.com:443?mport=20000-30000&alpn=h3&sni=h.com&pinSHA256=' + pin + '#HY2P')
  ok(p && p.ports === '20000-30000' && Array.isArray(p.alpn) && p.alpn[0] === 'h3' && p.fingerprint === pin, '参数错: ' + JSON.stringify(p))
  const bad = parseNodeUri('hysteria2://pass@h.com:443?pinSHA256=abc#HY2BAD')
  ok(bad && !bad.fingerprint, '非法指纹不应写入配置: ' + JSON.stringify(bad))
})

test('HTTPS 代理识别为 tls=true；SOCKS legacy base64 认证', () => {
  const h = parseNodeUri('https://u:p@hp.com:8443?sni=hp.com#HTTPS')
  ok(h && h.type === 'http' && h.tls === true && h.port === 8443 && h.username === 'u' && h.password === 'p', 'https=' + JSON.stringify(h))
  const s = parseNodeUri('socks://' + Buffer.from('user:pass').toString('base64') + '@1.2.3.4:1080#S5B')
  ok(s && s.type === 'socks5' && s.username === 'user' && s.password === 'pass', 'socks=' + JSON.stringify(s))
})

test('URL-safe base64（无 padding）订阅可解析', () => {
  const raw = 'vless://u1@v.example.com:443?security=tls#V1\ntrojan://pw@t.example.com:443#T1'
  const b = Buffer.from(raw, 'utf-8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const r = parseSubscriptionText(b)
  ok(r.proxies.length === 2, '解析数=' + r.proxies.length)
})

test('注释行 / CRLF / BOM 的裸 URI 列表', () => {
  const txt = '\uFEFF# 节点列表\r\nss://YWVzLTI1Ni1nY206cGFzcw==@1.2.3.4:8388#A\r\n; 注释\r\n// 注释\r\ntrojan://pw@t.example.com:443#B\r\n'
  const r = parseSubscriptionText(txt)
  ok(r.proxies.length === 2, '解析数=' + r.proxies.length)
})

test('不支持的 VMess kcp 老节点被过滤，不拖垮整份配置', () => {
  const json = { v: '2', ps: 'KCP', add: 'k.example.com', port: '443', id: '11111111-2222-3333-4444-555555555555', aid: '0', net: 'kcp' }
  ok(parseNodeUri('vmess://' + Buffer.from(JSON.stringify(json)).toString('base64')) === null, 'kcp 节点不应进入配置')
})

test('SSD 订阅格式（ss 多节点 + plugin_opts）', () => {
  const ssd = { airport: 'test', port: 443, encryption: 'aes-256-gcm', password: 'p', servers: [
    { server: 's1.example.com', port: 8388, remarks: 'S1' },
    { server: 's2.example.com', port: 443, remarks: 'S2', plugin: 'simple-obfs', plugin_opts: 'obfs=http;obfs-host=bing.com' }
  ] }
  const uri = 'ssd://' + Buffer.from(JSON.stringify(ssd)).toString('base64')
  const r = parseSubscriptionText(uri)
  ok(r.proxies.length === 2, '解析数=' + r.proxies.length)
  ok(r.proxies[0].type === 'ss' && r.proxies[0].server === 's1.example.com' && r.proxies[0].port === 8388, '节点1错')
  ok(r.proxies[1].plugin === 'obfs' && r.proxies[1]['plugin-opts']?.host === 'bing.com', '节点2插件错: ' + JSON.stringify(r.proxies[1]))
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
