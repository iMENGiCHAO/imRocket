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

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
