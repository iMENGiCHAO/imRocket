/* URL Scheme 全量对齐（手册《URL-Schemes》1799–1866 行）：解析 / 回调校验 / autoclose / 接线门禁 */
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
    entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron']
  }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const { parseSchemeUrl, buildCallbackUrl, isSafeCallbackUrl, isSchemeUrl } = loadBundle('src/main/url-scheme.ts')

const q = (s) => encodeURIComponent(s)

console.log('\n== A. 手册动作：隧道开关 / 测试 / 选节点 ==')
test('connect / open → connect', () => {
  eq(parseSchemeUrl('shadowrocket://connect'), { kind: 'connect' })
  eq(parseSchemeUrl('shadowrocket://open'), { kind: 'connect' })
  eq(parseSchemeUrl('SHADOWROCKET://OPEN'), { kind: 'connect' })
})
test('disconnect / close → disconnect', () => {
  eq(parseSchemeUrl('shadowrocket://disconnect'), { kind: 'disconnect' })
  eq(parseSchemeUrl('shadowrocket://close'), { kind: 'disconnect' })
})
test('toggle → toggle', () => {
  eq(parseSchemeUrl('shadowrocket://toggle'), { kind: 'toggle' })
})
test('connectivity-test → connectivity-test', () => {
  eq(parseSchemeUrl('shadowrocket://connectivity-test'), { kind: 'connectivity-test' })
})
test('select?s=节点名称', () => {
  eq(parseSchemeUrl('shadowrocket://select?s=' + q('HK 01 香港')), { kind: 'select', name: 'HK 01 香港' })
  eq(parseSchemeUrl('shadowrocket://select'), null)
  eq(parseSchemeUrl('shadowrocket://select?s='), null)
  eq(parseSchemeUrl('shadowrocket://select?name=' + q('日本节点')), { kind: 'select', name: '日本节点' })
})

console.log('\n== B. 手册动作：订阅 / 节点 / 配置 / 模块 ==')
test('add/{ss,vmess,trojan,vless,hysteria2,tuic} → node', () => {
  for (const link of [
    'ss://YWVzLTEyOC1nY206cGFzcw@1.2.3.4:8388#n',
    'vmess://eyJ2IjoiMiJ9',
    'trojan://pw@host:443?sni=x#t',
    'vless://uuid@host:443?security=tls#v',
    'hysteria2://pw@host:443?sni=x#h',
    'tuic://uuid:pw@host:443#tu'
  ]) {
    const r = parseSchemeUrl('shadowrocket://add/' + link)
    eq(r, { kind: 'node', value: link })
  }
})
test('add/{https 订阅地址} → sub（不再误判成 node）', () => {
  eq(parseSchemeUrl('shadowrocket://add/https://example.com/sub.txt'), { kind: 'sub', value: 'https://example.com/sub.txt' })
})
test('add/sub://<base64> 与 add/<裸 base64> → sub', () => {
  const b64 = Buffer.from('https://example.com/sub').toString('base64')
  eq(parseSchemeUrl('shadowrocket://add/sub://' + b64), { kind: 'sub', value: 'https://example.com/sub' })
  eq(parseSchemeUrl('shadowrocket://add/' + b64), { kind: 'sub', value: 'https://example.com/sub' })
})
test('add?url= 订阅 / add?url=节点链接', () => {
  eq(parseSchemeUrl('shadowrocket://add?url=' + q('https://example.com/s')), { kind: 'sub', value: 'https://example.com/s' })
  const n = parseSchemeUrl('shadowrocket://add?url=' + q('trojan://pw@host:443#x'))
  eq(n, { kind: 'node', value: 'trojan://pw@host:443#x' })
})
test('update-subs', () => {
  eq(parseSchemeUrl('shadowrocket://update-subs'), { kind: 'update-subs' })
})
test('config/add/{url} → config-add（只收 http(s)）', () => {
  eq(parseSchemeUrl('shadowrocket://config/add/https://example.com/a.conf'), { kind: 'config-add', url: 'https://example.com/a.conf' })
  eq(parseSchemeUrl('shadowrocket://config/add/http://example.com/a.conf'), { kind: 'config-add', url: 'http://example.com/a.conf' })
  eq(parseSchemeUrl('shadowrocket://config/add/file:///etc/passwd'), null)
  eq(parseSchemeUrl('shadowrocket://config/add/'), null)
})
test('install?module={url} → module-install（只收 http(s)）', () => {
  eq(parseSchemeUrl('shadowrocket://install?module=' + q('https://example.com/m.sgmodule')), { kind: 'module-install', url: 'https://example.com/m.sgmodule' })
  eq(parseSchemeUrl('shadowrocket://install?module=' + q('javascript:alert(1)')), null)
})
test('install?url= 旧写法仍按订阅解析（向后兼容）', () => {
  eq(parseSchemeUrl('shadowrocket://install?url=' + q('https://example.com/sub2')), { kind: 'sub', value: 'https://example.com/sub2' })
})

console.log('\n== C. 手册动作：全局路由 / 配色 ==')
test('route/proxy|config|direct|scene', () => {
  eq(parseSchemeUrl('shadowrocket://route/proxy'), { kind: 'route', route: 'proxy' })
  eq(parseSchemeUrl('shadowrocket://route/config'), { kind: 'route', route: 'config' })
  eq(parseSchemeUrl('shadowrocket://route/direct'), { kind: 'route', route: 'direct' })
  eq(parseSchemeUrl('shadowrocket://route/scene'), { kind: 'route', route: 'scene' })
  eq(parseSchemeUrl('shadowrocket://route/RULE'), null)
  eq(parseSchemeUrl('shadowrocket://route/'), null)
})
test('color?{配色设置} → color', () => {
  const payload = Buffer.from('{"accent":"#0a84ff"}').toString('base64')
  eq(parseSchemeUrl('shadowrocket://color?color=' + payload), { kind: 'color', value: payload })
  eq(parseSchemeUrl('shadowrocket://color?' + q('{"accent":"#0a84ff"}')), { kind: 'color', value: '{"accent":"#0a84ff"}' })
  eq(parseSchemeUrl('shadowrocket://color'), null)
})

console.log('\n== D. sub:// 前缀（大小写不敏感）==')
test('sub://<base64> 独立订阅链接', () => {
  const b64 = Buffer.from('https://example.com/sub-x').toString('base64')
  eq(parseSchemeUrl('sub://' + b64), { kind: 'sub', value: 'https://example.com/sub-x' })
  eq(parseSchemeUrl('SUB://' + b64), { kind: 'sub', value: 'https://example.com/sub-x' })
})
test('sub://http(s):// 直写也收；非法内容返回 null', () => {
  eq(parseSchemeUrl('sub://https://example.com/sub-y'), { kind: 'sub', value: 'https://example.com/sub-y' })
  eq(parseSchemeUrl('sub://'), null)
  eq(parseSchemeUrl('sub://not-base64!!'), null)
})
test('isSchemeUrl 只认 shadowrocket:// 与 sub://', () => {
  ok(isSchemeUrl('shadowrocket://connect'))
  ok(isSchemeUrl('ShadowRocket://toggle'))
  ok(isSchemeUrl('sub://abc'))
  ok(isSchemeUrl('SUB://abc'))
  ok(!isSchemeUrl('https://example.com'))
  ok(!isSchemeUrl('vless://x'))
  ok(!isSchemeUrl('sub:abc'))
  ok(!isSchemeUrl(''))
})

console.log('\n== E. 未定义动作一律不认（不自创）==')
test('script/rewrite/mitm/dns/log/activity 等手册没有的动作返回 null', () => {
  for (const a of ['script', 'rewrite', 'mitm', 'dns', 'log', 'activity', 'unknown', 'add', 'add/']) {
    eq(parseSchemeUrl('shadowrocket://' + a), null, a)
  }
})
test('非该协议 / 空值返回 null', () => {
  eq(parseSchemeUrl('http://example.com'), null)
  eq(parseSchemeUrl(''), null)
  eq(parseSchemeUrl(null), null)
  eq(parseSchemeUrl(undefined), null)
})

console.log('\n== F. autoclose 通用查询参数 ==')
test('connect?autoclose=true → autoclose:true', () => {
  eq(parseSchemeUrl('shadowrocket://connect?autoclose=true'), { kind: 'connect', autoclose: true })
  eq(parseSchemeUrl('shadowrocket://toggle?autoclose=1'), { kind: 'toggle', autoclose: true })
  eq(parseSchemeUrl('shadowrocket://route/direct?autoclose=TRUE'), { kind: 'route', route: 'direct', autoclose: true })
})
test('autoclose=false / 缺省 → 结果里不出现该字段（旧断言形状不变）', () => {
  eq(parseSchemeUrl('shadowrocket://connect?autoclose=false'), { kind: 'connect' })
  const r = parseSchemeUrl('shadowrocket://add?url=' + q('https://example.com/sub') + '&autoclose=true')
  eq(r, { kind: 'sub', value: 'https://example.com/sub', autoclose: true })
})

console.log('\n== G. X-callback-url 校验 ==')
test('isSafeCallbackUrl 白名单', () => {
  ok(isSafeCallbackUrl('https://ok.example.com/cb?a=1'))
  ok(isSafeCallbackUrl('http://ok.example.com/cb'))
  ok(isSafeCallbackUrl('shortcuts://run-shortcut?name=test'))
  ok(isSafeCallbackUrl('myapp://cb/path'))
  ok(!isSafeCallbackUrl('javascript:alert(1)'))
  ok(!isSafeCallbackUrl('data:text/html,<script>1</script>'))
  ok(!isSafeCallbackUrl('file:///etc/passwd'))
  ok(!isSafeCallbackUrl('vbscript:msgbox(1)'))
  ok(!isSafeCallbackUrl('blob:https://x/1'))
  ok(!isSafeCallbackUrl('https://user:pass@evil.com/cb'), '带凭证的 http(s) 回调必须拒绝')
  ok(!isSafeCallbackUrl('https://good.com@evil.com/cb'), 'userinfo 伪装跳转必须拒绝')
  ok(!isSafeCallbackUrl('https://x.com/cb\r\nX-Injected: 1'), '控制字符/换行必须拒绝')
  ok(!isSafeCallbackUrl('https://x.com/cb with space'))
  ok(!isSafeCallbackUrl(''))
  ok(!isSafeCallbackUrl('not a url'))
  ok(!isSafeCallbackUrl('myapp://'))
})
test('x-success / x-error / x-cancel 被解析进 callback，危险回调被丢弃', () => {
  const r = parseSchemeUrl('shadowrocket://connect?x-success=' + q('shortcuts://run-shortcut?name=ok') + '&x-error=' + q('https://ok.example.com/err'))
  eq(r.kind, 'connect')
  eq(r.callback, { success: 'shortcuts://run-shortcut?name=ok', error: 'https://ok.example.com/err' })
  const bad = parseSchemeUrl('shadowrocket://connect?x-success=' + q('javascript:alert(1)'))
  eq(bad, { kind: 'connect' }, '危险回调不能进入 action')
})
test('buildCallbackUrl：成功追加 result=success', () => {
  const a = parseSchemeUrl('shadowrocket://route/direct?x-success=' + q('shortcuts://run-shortcut?name=back'))
  const u = buildCallbackUrl(a, { ok: true })
  ok(u, '应生成回调地址')
  const parsed = new URL(u)
  eq(parsed.protocol, 'shortcuts:')
  eq(parsed.searchParams.get('name'), 'back')
  eq(parsed.searchParams.get('result'), 'success')
})
test('buildCallbackUrl：失败走 x-error 并带 errorCode / errorMessage', () => {
  const a = parseSchemeUrl('shadowrocket://connect?x-success=' + q('https://ok.example.com/done') + '&x-error=' + q('https://ok.example.com/fail'))
  const u = buildCallbackUrl(a, { ok: false, code: 'connect-failed', message: '内核启动失败' })
  const parsed = new URL(u)
  eq(parsed.searchParams.get('result'), 'error')
  eq(parsed.searchParams.get('errorCode'), 'connect-failed')
  eq(parsed.searchParams.get('errorMessage'), '内核启动失败')
})
test('buildCallbackUrl：取消走 x-cancel；无对应模板 / 无 callback 返回 null', () => {
  const a = parseSchemeUrl('shadowrocket://connect?x-cancel=' + q('https://ok.example.com/cancel'))
  const u = buildCallbackUrl(a, { ok: false, canceled: true })
  eq(new URL(u).searchParams.get('result'), 'canceled')
  eq(buildCallbackUrl(a, { ok: true }), null)
  eq(buildCallbackUrl(parseSchemeUrl('shadowrocket://connect'), { ok: true }), null)
})
test('buildCallbackUrl：保留模板 #fragment 与其它查询参数', () => {
  const a = parseSchemeUrl('shadowrocket://toggle?x-success=' + q('https://ok.example.com/cb?k=1#sec'))
  const parsed = new URL(buildCallbackUrl(a, { ok: true }))
  eq(parsed.searchParams.get('k'), '1')
  eq(parsed.searchParams.get('result'), 'success')
  eq(parsed.hash, '#sec')
})

console.log('\n== H. 接线门禁（静态源码）==')
const mainSrc = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
const preSrc = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8')
const envSrc = fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8')
const appSrc = fs.readFileSync(path.join(base, 'src/renderer/src/App.vue'), 'utf-8')
const runAll = fs.readFileSync(path.join(base, 'tests/run-all.sh'), 'utf-8')

test('main：严格 switch 穷尽 12 种 kind + 编译器 never 保护', () => {
  ok(mainSrc.includes('executeSchemeAction'), '缺 executeSchemeAction')
  for (const k of ["case 'connect'", "case 'disconnect'", "case 'toggle'", "case 'route'", "case 'select'", "case 'update-subs'", "case 'config-add'", "case 'module-install'", "case 'color'", "case 'node'", "case 'sub'", "case 'connectivity-test'"]) {
    ok(mainSrc.includes(k), 'switch 缺分支 ' + k)
  }
  ok(/const neverAction: never = action/.test(mainSrc), '缺穷尽性编译保护（never 断言）')
})
test('main：autoclose / 回调 / 失败保留窗口 / 结果提示都落地', () => {
  ok(mainSrc.includes('if (result.ok && action.autoclose)'), '缺 autoclose 成功才收窗判断')
  ok(/win\.hide\(\)/.test(mainSrc), 'autoclose 未调用 win.hide()')
  ok(/if \(!result\.ok && !canceled\) schemeShowWindow\(\)/.test(mainSrc), '失败时未重新亮窗')
  ok(mainSrc.includes('buildCallbackUrl(action'), '未生成回调地址')
  ok(/shell\.openExternal\(cb\)/.test(mainSrc), '未回跳 X-callback-url')
  ok(mainSrc.includes("evt:scheme-result"), '未向渲染层派发结果')
})
test('main：13 组动作都有执行分支（connect/toggle/select/route/update-subs/config-add/module-install/color/node/sub/connectivity-test）', () => {
  ok(mainSrc.includes('setCoreRunning(true)'), 'connect 未驱动内核')
  ok(mainSrc.includes('applyRouteMode(mode)'), 'route 未复用全局路由实现')
  ok(mainSrc.includes("'/proxies/PROXY'"), 'select 未切节点')
  ok(mainSrc.includes('updateAllSubscriptions()'), 'update-subs 未复用订阅更新')
  ok(mainSrc.includes('installConfigFromUrl(action.url)'), 'config-add 未安装配置')
  ok(mainSrc.includes('installModuleFromUrl(action.url)'), 'module-install 未安装模块')
  ok(mainSrc.includes('schemeRunInRenderer'), 'node/sub/connectivity-test 未交给渲染层')
  ok(mainSrc.includes("ipcMain.handle('scheme:done'"), '缺 scheme:done 回执通道')
  ok(/setAsDefaultProtocolClient\('sub'\)/.test(mainSrc), '未注册 sub 协议')
  ok(/isSchemeUrl\(a\)/.test(mainSrc), '命令行/二次唤起未用 isSchemeUrl（sub:// 收不到）')
})
test('preload / env.d.ts / App.vue 同步暴露并与渲染层接通', () => {
  ok(preSrc.includes('schemeDone:'), 'preload 缺 schemeDone')
  ok(preSrc.includes('onSchemeResult:'), 'preload 缺 onSchemeResult')
  ok(envSrc.includes('schemeDone:'), 'env.d.ts 缺 schemeDone')
  ok(envSrc.includes('onSchemeResult:'), 'env.d.ts 缺 onSchemeResult')
  ok(appSrc.includes('window.api.schemeDone('), 'App.vue 未回执')
  ok(appSrc.includes('window.api.onSchemeResult('), 'App.vue 未监听结果')
  ok(appSrc.includes("d.kind === 'connectivity-test'"), 'App.vue 未处理连通性测试')
  ok(appSrc.includes('testAll()'), 'App.vue 未调用 testAll')
})
test('run-all.sh 已接入 urlscheme-full 套件', () => {
  const suitesLine = (runAll.split('\n').find((l) => l.startsWith('SUITES=')) || '')
  ok(/[\s"]urlscheme-full[\s"]/.test(suitesLine), 'run-all.sh SUITES 未加 urlscheme-full')
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }