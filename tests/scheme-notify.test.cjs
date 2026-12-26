/* URL Scheme（shadowrocket://）解析 + 通知模块测试 */
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')

let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || '') + ' got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b)) }
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}

const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')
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
const { parseSchemeUrl } = loadBundle('src/main/url-scheme.ts')

console.log('\n== A. 节点链接 ==')
test('shadowrocket://add/<节点链接>', () => {
  const r = parseSchemeUrl('shadowrocket://add/ss://YWVzLTEyOC1nY206cGFzcw@1.2.3.4:8388#node1')
  eq(r, { kind: 'node', value: 'ss://YWVzLTEyOC1nY206cGFzcw@1.2.3.4:8388#node1' })
})
test('vmess 链接', () => {
  const r = parseSchemeUrl('shadowrocket://add/vmess://eyJ2IjoiMiJ9')
  eq(r, { kind: 'node', value: 'vmess://eyJ2IjoiMiJ9' })
})
test('trojan 链接', () => {
  const r = parseSchemeUrl('shadowrocket://add/trojan://pw@host:443?sni=x#t')
  ok(r && r.kind === 'node' && r.value.startsWith('trojan://'))
})
test('非 shadowrocket 协议返回 null', () => {
  eq(parseSchemeUrl('http://example.com'), null)
  eq(parseSchemeUrl(''), null)
  eq(parseSchemeUrl(null), null)
})
test('无效内容返回 null', () => {
  eq(parseSchemeUrl('shadowrocket://add/'), null)
  eq(parseSchemeUrl('shadowrocket://unknown/abc'), null)
})

console.log('\n== B. 订阅链接 ==')
test('add?url=<订阅地址>', () => {
  const r = parseSchemeUrl('shadowrocket://add?url=' + encodeURIComponent('https://example.com/sub'))
  eq(r, { kind: 'sub', value: 'https://example.com/sub' })
})
test('install?url=<订阅地址>', () => {
  const r = parseSchemeUrl('shadowrocket://install?url=' + encodeURIComponent('https://example.com/sub2'))
  eq(r, { kind: 'sub', value: 'https://example.com/sub2' })
})
test('add/sub://<base64>（小火箭订阅格式）', () => {
  const b64 = Buffer.from('https://example.com/sub3').toString('base64')
  const r = parseSchemeUrl('shadowrocket://add/sub://' + b64)
  eq(r, { kind: 'sub', value: 'https://example.com/sub3' })
})
test('add/<裸 base64 订阅地址>', () => {
  const b64 = Buffer.from('https://example.com/sub4').toString('base64')
  const r = parseSchemeUrl('shadowrocket://add/' + b64)
  eq(r, { kind: 'sub', value: 'https://example.com/sub4' })
})
test('大小写协议头兼容', () => {
  const r = parseSchemeUrl('SHADOWROCKET://add?url=' + encodeURIComponent('https://example.com/sub5'))
  eq(r, { kind: 'sub', value: 'https://example.com/sub5' })
})

console.log('\n== C. 接线门禁（静态）==')
test('main 注册了 scheme 协议客户端与事件', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(c.includes("setAsDefaultProtocolClient('shadowrocket')"), '未注册 shadowrocket 协议')
  ok(c.includes("app.on('open-url'"), '未监听 open-url')
  ok(c.includes("app.on('second-instance'"), '未监听 second-instance')
  ok(c.includes('requestSingleInstanceLock'), '未加单例锁')
  ok(c.includes("evt:scheme-url"), '未向渲染层派发 scheme 事件')
})
test('preload 暴露 onSchemeUrl', () => {
  const c = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8')
  ok(c.includes('onSchemeUrl'), 'preload 缺 onSchemeUrl')
})
test('App.vue 监听 onSchemeUrl 并入库', () => {
  const c = fs.readFileSync(path.join(base, 'src/renderer/src/App.vue'), 'utf-8')
  ok(c.includes('onSchemeUrl'), 'App.vue 未监听 scheme')
  ok(c.includes('addSub'), 'scheme 未走 addSub 入库')
})
test('通知：notify 模块受开关控制', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/notify.ts'), 'utf-8')
  ok(c.includes('Notification.isSupported()'), '未检查通知支持')
  ok(c.includes('enabled'), '未受开关控制')
})
test('通知接线：模式切换 / 系统代理 / 内核退出', () => {
  const m = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(m.includes('代理模式已切换'), '模式切换无通知')
  ok(m.includes('系统代理'), '系统代理无通知')
  const c = fs.readFileSync(path.join(base, 'src/main/core.ts'), 'utf-8')
  ok(c.includes('iMrocket内核异常退出'), '内核退出无通知')
})
test('设置页有通知开关与测试按钮', () => {
  const c = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')
  ok(c.includes('notifyTest'), '缺测试通知')
  ok(c.includes('状态通知'), '缺状态通知开关')
})
test('Icon.vue 结构正确（share 不再落在 svg 外）', () => {
  const c = fs.readFileSync(path.join(base, 'src/renderer/src/components/Icon.vue'), 'utf-8')
  ok(c.includes("name === 'bell'"), '缺 bell 图标')
  ok(c.indexOf("name === 'share'") < c.indexOf('</svg>'), 'share 仍在 svg 外')
  ok(c.split('</svg>').length === 2, 'svg 闭合数量不对')
})

console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
process.exit(0)
