/* 节点分享链接往返测试：生成 -> 解析 -> 再生成 必须一致 */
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

// 直接加载 TS 源里的纯函数（用 esbuild 编译到内存）
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')

function loadTs(file, exportNames) {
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
const { parseNodeUri, toNodeUri } = sub

console.log('\n== A. 往返一致性 ==')
const samples = [
  { name: '日本节点', type: 'vmess', server: 'jp.example.com', port: 443, uuid: '11111111-2222-3333-4444-555555555555', alterId: 0, cipher: 'auto', tls: true, servername: 'jp.example.com', udp: true },
  { name: 'SS节点', type: 'ss', server: '1.2.3.4', port: 8388, cipher: 'aes-256-gcm', password: 'p@ss:w0rd', udp: true },
  { name: 'Trojan节点', type: 'trojan', server: 'tj.example.com', port: 443, password: 'trojanpwd', sni: 'tj.example.com', udp: true },
  { name: 'VLESS节点', type: 'vless', server: 'vl.example.com', port: 443, uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', flow: 'xtls-rprx-vision', tls: true, sni: 'vl.example.com', network: 'tcp', udp: true },
  { name: 'WS节点', type: 'vless', server: 'ws.example.com', port: 443, uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', network: 'ws', tls: true, servername: 'ws.example.com', 'ws-opts': { path: '/path?ed=2048', headers: { Host: 'ws.example.com' } }, udp: true }
]
for (const p of samples) {
  test('往返一致: ' + p.name, () => {
    const uri = toNodeUri(p)
    if (!uri) throw new Error('生成失败')
    const back = parseNodeUri(uri)
    if (!back) throw new Error('解析失败: ' + uri.slice(0, 60))
    if (back.type !== p.type) throw new Error('type 不一致 ' + back.type + ' vs ' + p.type)
    if (back.server !== p.server) throw new Error('server 不一致 ' + back.server + ' vs ' + p.server)
    if (Number(back.port) !== Number(p.port)) throw new Error('port 不一致 ' + back.port + ' vs ' + p.port)
    if (back.name !== p.name) throw new Error('name 不一致 ' + back.name + ' vs ' + p.name)
  })
}

console.log('\n== B. 分享链接格式正确性 ==')
test('vmess 是 base64 JSON', () => {
  const uri = toNodeUri(samples[0])
  if (!uri.startsWith('vmess://')) throw new Error('前缀错')
  const json = JSON.parse(Buffer.from(uri.slice(8), 'base64').toString('utf-8'))
  if (json.add !== samples[0].server) throw new Error('add 错')
  if (json.port !== String(samples[0].port)) throw new Error('port 错')
})
test('ss 是 base64 userinfo@host', () => {
  const uri = toNodeUri(samples[1])
  if (!/^ss:\/\/[A-Za-z0-9+/=]+@1\.2\.3\.4:8388#/.test(uri)) throw new Error('格式错: ' + uri)
})
test('trojan 带 sni 参数', () => {
  const uri = toNodeUri(samples[2])
  if (!uri.includes('sni=tj.example.com')) throw new Error('缺 sni: ' + uri)
})
test('vless 带 flow 与 uuid', () => {
  const uri = toNodeUri(samples[3])
  if (!uri.includes('flow=xtls-rprx-vision')) throw new Error('缺 flow')
  if (!uri.includes(samples[3].uuid)) throw new Error('缺 uuid')
})
test('ws 节点带 path 与 host', () => {
  const uri = toNodeUri(samples[4])
  if (!uri.includes('type=ws')) throw new Error('缺 type=ws')
  if (!uri.includes('path=%2Fpath%3Fed%3D2048')) throw new Error('缺 path: ' + uri)
  if (!uri.includes('host=ws.example.com')) throw new Error('缺 host')
})

console.log('\n== C. 边界 ==')
test('空对象返回空串', () => { if (toNodeUri({}) !== '') throw new Error('应为空') })
test('null 不抛错', () => { if (toNodeUri(null) !== '') throw new Error('应为空') })
test('未实现的协议类型返回空串', () => { if (toNodeUri({ type: 'not-a-protocol', server: 'x' }) !== '') throw new Error('应为空') })
test('缺必填字段的扩展协议返回空串（与解析校验对称）', () => {
  const cases = [
    { type: 'hysteria2', server: 'x' },
    { type: 'tuic', server: 'x' },
    { type: 'anytls', server: 'x' },
    { type: 'snell', server: 'x' },
    { type: 'ssr', server: 'x' }
  ]
  for (const c of cases) {
    if (toNodeUri(c) !== '') throw new Error(c.type + ' 缺必填字段却生成了链接')
  }
})
test('密码含特殊字符可往返', () => {
  const p = { name: '特殊', type: 'trojan', server: 'a.com', port: 443, password: 'p@ss/word?x=1#y' }
  const back = parseNodeUri(toNodeUri(p))
  if (!back || back.password !== p.password) throw new Error('密码不一致: ' + (back && back.password))
})

console.log('\n== D. proxyMeta 字段完整性（SSOT 回归门禁） ==')
const { proxyMeta } = sub
test('proxyMeta 返回完整节点（含 name 与协议细节）', () => {
  const fakeSubs = [{ id: 's1', name: 't', url: '', content: "ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@1.2.3.4:8388#%E6%B5%8B%E8%AF%95%E8%8A%82%E7%82%B9", updatedAt: '' }]
  const meta = proxyMeta(fakeSubs)
  const keys = Object.keys(meta)
  ok(keys.length === 1, '应有 1 个节点，实际 ' + keys.length)
  const p = meta[keys[0]]
  ok(p.name === '测试节点', 'name 丢失: ' + JSON.stringify(p.name))
  ok(p.server === '1.2.3.4', 'server 错: ' + p.server)
  ok(Number(p.port) === 8388, 'port 错: ' + p.port)
  ok(p.type === 'ss', 'type 错: ' + p.type)
  ok(p.cipher === 'aes-256-gcm', 'cipher 丢失: ' + p.cipher)
  ok(p.password === 'password', 'password 丢失: ' + p.password)
})
test('proxyMeta 的节点可直接生成分享链接', () => {
  const fakeSubs = [{ id: 's1', name: 't', url: '', content: "ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@1.2.3.4:8388#%E6%B5%8B%E8%AF%95%E8%8A%82%E7%82%B9", updatedAt: '' }]
  const meta = proxyMeta(fakeSubs)
  const name = Object.keys(meta)[0]
  const uri = toNodeUri(meta[name])
  ok(uri.startsWith('ss://'), '未生成 ss 链接: ' + uri)
  ok(uri.includes('#'), '缺少节点名: ' + uri)
  const back = parseNodeUri(uri)
  ok(back && back.password === 'password', '往返后密码不一致: ' + JSON.stringify(back && back.password))
  ok(back && back.name === '测试节点', '往返后名字不一致: ' + JSON.stringify(back && back.name))
})
test('重名节点自动加后缀且元数据同步', () => {
  const c = ["ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@1.2.3.4:8388#dup", "ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@5.6.7.8:8388#dup"].join(String.fromCharCode(10))
  const meta = proxyMeta([{ id: 's', name: 't', url: '', content: c, updatedAt: '' }])
  ok(meta['dup'] && meta['dup-1'], '重名未加后缀: ' + Object.keys(meta).join(','))
  ok(meta['dup'].server === '1.2.3.4' && meta['dup-1'].server === '5.6.7.8', '后缀节点服务器对应错误')
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
