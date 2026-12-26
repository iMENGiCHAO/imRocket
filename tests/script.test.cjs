/* 脚本引擎测试：vm 沙箱 / $done / 持久化 / 规格解析 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function test(name, fn) { try { fn(); pass++; console.log('  PASS ' + name) } catch (e) { fail++; console.log('  FAIL ' + name + ' -> ' + e.message) } }
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')
function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const sc = loadBundle('src/main/script.ts')

console.log('\n== A. 规格解析 ==')
test('parseScriptSpec 解析 type 和 script-path', () => { const r = sc.parseScriptSpec('type=rule,script-path=rule.js'); ok(r.type === 'rule' && r.name === 'rule.js') })
test('parseScriptSpec 解析 engine/pattern', () => { const r = sc.parseScriptSpec('type=http-request,script-path=a.js,engine=webview,pattern=example.com'); ok(r.engine === 'webview' && r.pattern === 'example.com') })
test('parseScriptSpec 空串返回 null', () => { ok(sc.parseScriptSpec('') === null) })

console.log('\n== B. 沙箱执行 ==')
test('$done 返回 output', () => { const r = sc.runScript('$done({body: "X"})'); ok(r.ok && r.output.body === 'X') })
test('console.log 收集到 logs', () => { const r = sc.runScript('console.log("hello", 1)'); ok(r.logs.length === 1 && r.logs[0].includes('hello')) })
test('$request 注入可用', () => { const r = sc.runScript('$done({u: $request.url})', { $request: { url: 'https://a.com' } }); ok(r.output.u === 'https://a.com') })
test('脚本异常返回 error 不抛', () => { const r = sc.runScript('throw new Error("boom")'); ok(!r.ok && r.error.includes('boom')) })
test('死循环被超时拦截', () => { const r = sc.runScript('while(true){}', {}, { timeoutMs: 300 }); ok(!r.ok) })
test('$notify 回调可用', () => { let got = ''; sc.runScript('$notify("t","s","b")', {}, { onNotify: (t) => got = t }); ok(got === 't') })

console.log('\n== C. 持久化存储 ==')
test('persistentStore 读写落盘', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-sc-'))
  const st = sc.makePersistentStore(path.join(dir, 'kv.json'))
  st.write('v', 'k')
  ok(st.read('k') === 'v')
  const st2 = sc.makePersistentStore(path.join(dir, 'kv.json'))
  ok(st2.read('k') === 'v', '重启后应能读回')
})

console.log('\n== D. 接线门禁 ==')
test('mitm 引入脚本引擎并执行', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/mitm.ts'), 'utf-8')
  ok(/runHttpRequestScript(?:Async)?\(/.test(c) && /runHttpResponseScript(?:Async)?\(/.test(c), 'mitm 未调用脚本引擎（runHttpRequestScript/runHttpResponseScript）')
  ok(c.includes("'http-request'"), '缺 http-request 脚本分支')
  ok(c.includes("'http-response'"), '缺 http-response 脚本分支')
})
test('scripts IPC + preload + env 存在', () => {
  const m = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(m.includes("ipcMain.handle('scripts:list'") && m.includes("ipcMain.handle('scripts:set'"), '缺 scripts IPC')
  ok(fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8').includes('scriptsList'), 'preload 缺 scriptsList')
  ok(fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8').includes('scriptsList'), 'env.d.ts 缺 scriptsList')
})
test('ScriptsView 已接路由', () => {
  ok(fs.readFileSync(path.join(base, 'src/renderer/src/App.vue'), 'utf-8').includes('ScriptsView'), 'App.vue 未接 ScriptsView')
  ok(fs.readFileSync(path.join(base, 'src/renderer/src/views/DataView.vue'), 'utf-8').includes("go('scripts')"), 'DataView 缺 scripts 入口')
})
console.log('\n== E. cron 调度 / rule / dns / event ==')
test('parseCron 接受标准 5 段并拒绝非法值', () => {
  ok(!!sc.parseCron('*/5 9-18 * * 1-5'), '合法 cron 应解析')
  ok(sc.parseCron('61 * * * *') === null, '分钟 61 应非法')
  ok(sc.parseCron('* * *') === null, '字段数不足应非法')
  ok(sc.parseCron('* * * * 8') === null, '周几 8 应非法')
})
test('cronMatches 按分/时/周命中，7=周日', () => {
  ok(sc.cronMatches('*/5 * * * *', new Date(2026, 11, 16, 10, 15, 0)), '15 分应命中 */5')
  ok(!sc.cronMatches('*/5 * * * *', new Date(2026, 11, 16, 10, 16, 0)), '16 分不应命中 */5')
  ok(sc.cronMatches('0 9 * * 7', new Date(2026, 11, 20, 9, 0, 0)), '2026-12-20 周日应命中周 7')
  ok(!sc.cronMatches('0 9 * * 1-5', new Date(2026, 11, 20, 9, 0, 0)), '周日不应命中工作日')
})
test('nextCronDelay 返回下一次命中的毫秒数，非法返回 -1', () => {
  const d = sc.nextCronDelay('*/5 * * * *', new Date(2026, 11, 16, 10, 2, 30))
  ok(d === 150000, '应为 150000ms，实际 ' + d)
  ok(sc.nextCronDelay('bad cron', new Date()) === -1)
  const day = sc.nextCronDelay('30 8 * * *', new Date(2026, 11, 16, 9, 0, 0))
  ok(day > 23 * 3600 * 1000 && day < 24 * 3600 * 1000, '应到次日 08:30')
})
test('runRuleScript 注入 $request 并可返回 reject / 合成 body/status/headers', () => {
  const s1 = { id: '1', name: 'r', type: 'rule', engine: 'auto', pattern: '', code: '', enabled: true }
  const r1 = sc.runRuleScript({ ...s1, code: 'if ($request.url.includes("ads")) $done({reject:true}); else $done({})' }, { url: 'https://a.com/ads.js', method: 'GET', headers: {}, body: '' })
  ok(r1.ok && r1.output.reject === true)
  const r2 = sc.runRuleScript({ ...s1, code: 'var h = Object.assign({}, $request.headers, {"x-rule":"1"}); $done({status:201, headers:h, body:"SYNTH_"+$request.method})' }, { url: 'https://a.com/', method: 'POST', headers: { a: 'b' }, body: '' })
  ok(r2.output.status === 201 && r2.output.body === 'SYNTH_POST' && r2.output.headers['x-rule'] === '1')
})
test('runDnsScript 注入 $domain/$dnsQuery 可返回 address 或 reject', () => {
  const s = { id: '1', name: 'd', type: 'dns', engine: 'auto', pattern: '', code: '', enabled: true }
  const r1 = sc.runDnsScript({ ...s, code: '$done({address: $domain === "local.test" ? "127.0.0.1" : "0.0.0.0", type: $dnsQuery.type})' }, 'local.test')
  ok(r1.output.address === '127.0.0.1' && r1.output.type === 'A')
  const r2 = sc.runDnsScript({ ...s, code: '$done({reject:true})' }, 'x.test')
  ok(r2.output.reject === true)
})
test('runEventScript 注入 $event/$payload 并支持 $notify', () => {
  let got = ''
  const s = { id: '1', name: 'e', type: 'event', engine: 'auto', pattern: '', code: '$notify($event, "s", €$payload.port); $done({ev:$event, port:$payload.port})'.replace('€', ''), enabled: true }
  const r = sc.runEventScript(s, 'core-ready', { port: 7897 }, { onNotify: (t) => got = t })
  ok(r.ok && r.output.ev === 'core-ready' && r.output.port === 7897 && got === 'core-ready')
})
test('接线门禁：mitm 接 rule/dns，main 接 cron/event，preload/env 接状态接口', () => {
  const mitm = fs.readFileSync(path.join(base, 'src/main/mitm.ts'), 'utf-8')
  ok(/runRuleScript(?:Async)?\(/.test(mitm) && /runDnsScript(?:Async)?\(/.test(mitm), 'mitm 未接 rule/dns 脚本')
  const m = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(m.includes('syncCronScheduler') && m.includes('emitEventScripts') && m.includes("ipcMain.handle('scripts:cronStatus'") && m.includes("ipcMain.handle('scripts:emitEvent'"), 'main 缺 cron/event 接线')
  ok(fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8').includes('scriptsCronStatus'), 'preload 缺 cronStatus')
  ok(fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8').includes('scriptsEmitEvent'), 'env 缺 emitEvent')
})
console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) process.exit(1)
process.exit(0)
