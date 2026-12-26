/* v0.9.4：脚本兼容面增强 —— $argument / $module / $script / $environment / $prefs / $done 形态 / console 收集 / 隔离不回归
 * 运行: node tests/v094-script-compat.test.cjs
 * 全部用例真实调用 runScript / runScriptAsync / 模块解析函数，不做源码 grep 断言。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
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
const mod = loadBundle('src/main/module.ts')

let pass = 0, fail = 0
const failures = []
async function test(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (a !== b) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }
function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)) }

// 模块甲：默认参数 host=default.com, mode=proxy；脚本行内 argument=host:inline.com
const MOD_A = [
  '#!name=测试模块甲',
  '#!desc=参数隔离测试 A',
  '#!arguments=host:default.com, mode:proxy',
  '',
  '[Script]',
  'type=rule,script-path=mod-a.js,argument=host:inline.com'
].join('\n')

// 模块乙：默认参数 site=b.com；脚本行内不带 argument
const MOD_B = [
  '#!name=测试模块乙',
  '#!desc=参数隔离测试 B',
  '#!arguments=site:b.com',
  '',
  '[Script]',
  'type=rule,script-path=mod-b.js'
].join('\n')

// 无脚本行内参数、无用户覆盖的模块（走默认值）
const MOD_DEFAULT = [
  '#!name=默认参数模块',
  '#!arguments=host:default.com, mode:proxy',
  '',
  '[Script]',
  'type=rule,script-path=mod-default.js'
].join('\n')

function entriesOf(content, args) {
  return mod.moduleScriptEntries([{ id: 'm', name: 'm', desc: '', content, args: args || {}, enabled: true, order: 0 }])
}

;(async () => {
  const cleanup = []
  try {
    console.log('\n== A. $argument：默认值 / 用户覆盖 / 行内覆盖 / 无参 ==')

    await test('模块默认参数注入 $argument（无用户覆盖、无行内覆盖）', async () => {
      const entries = entriesOf(MOD_DEFAULT)
      eq(entries.length, 1)
      const r = await sc.runScriptAsync(
        '$done({ host: $argument.host, mode: $argument.mode, keys: Object.keys($argument).sort() })',
        {},
        { module: mod.entryModuleInfo(entries[0]), arguments: entries[0].arguments }
      )
      ok(r.ok, r.error)
      eq(r.output.host, 'default.com')
      eq(r.output.mode, 'proxy')
      eq(JSON.stringify(r.output.keys), JSON.stringify(['host', 'mode']))
    })

    await test('用户填写覆盖模块默认值，未覆盖项保留默认', async () => {
      const entries = entriesOf(MOD_DEFAULT, { host: 'user.com' })
      const r = await sc.runScriptAsync(
        '$done({ host: $argument.host, mode: $argument.mode })',
        {},
        { module: mod.entryModuleInfo(entries[0]), arguments: entries[0].arguments }
      )
      ok(r.ok, r.error)
      eq(r.output.host, 'user.com')
      eq(r.output.mode, 'proxy')
    })

    await test('脚本行内 argument=... 覆盖模块默认/用户填写值', async () => {
      const entries = entriesOf(MOD_A, { host: 'user.com' })
      eq(entries[0].arguments.host, 'inline.com')
      const r = await sc.runScriptAsync(
        '$done({ host: $argument.host, mode: $argument.mode })',
        {},
        { module: mod.entryModuleInfo(entries[0]), arguments: entries[0].arguments }
      )
      ok(r.ok, r.error)
      eq(r.output.host, 'inline.com', '行内参数应最终胜出')
      eq(r.output.mode, 'proxy')
    })

    await test('无参脚本 $argument 为 {}，且不携带任何模块参数', async () => {
      const r = await sc.runScriptAsync('$done({ keys: Object.keys($argument).length, arg: JSON.stringify($argument) })')
      ok(r.ok, r.error)
      eq(r.output.keys, 0)
      eq(r.output.arg, '{}')
    })

    console.log('\n== B. $module 作用域：字段 / 可见性 / 冻结 / 多模块隔离 ==')

    await test('$module 暴露 name/desc/arguments/scriptPath，且参数与模块一致', async () => {
      const entries = entriesOf(MOD_A, { host: 'user.com' })
      const r = await sc.runScriptAsync(
        '$done({ name: $module.name, desc: $module.desc, path: $module.scriptPath, host: $module.arguments.host, mode: $module.arguments.mode })',
        {},
        { module: mod.entryModuleInfo(entries[0]), arguments: entries[0].arguments }
      )
      ok(r.ok, r.error)
      eq(r.output.name, '测试模块甲')
      eq(r.output.desc, '参数隔离测试 A')
      eq(r.output.path, 'mod-a.js')
      eq(r.output.host, 'user.com')
      eq(r.output.mode, 'proxy')
    })

    await test('非模块脚本 $module 为 undefined，不泄漏模块对象', async () => {
      const r = await sc.runScriptAsync('$done({ moduleType: typeof $module, hasOwn: Object.prototype.hasOwnProperty.call(globalThis, "$module") })')
      ok(r.ok, r.error)
      eq(r.output.moduleType, 'undefined')
    })

    await test('$module 与 $argument 只读冻结，脚本内改写被拒绝', async () => {
      const entries = entriesOf(MOD_DEFAULT)
      const r = await sc.runScriptAsync([
        'try { $module.name = "hacked" } catch (e) {}',
        'try { $argument.host = "hacked" } catch (e) {}',
        'try { $argument.newKey = 1 } catch (e) {}',
        '$done({ name: $module.name, host: $argument.host, keys: Object.keys($argument).length })'
      ].join('\n'), {}, { module: mod.entryModuleInfo(entries[0]), arguments: entries[0].arguments })
      ok(r.ok, r.error)
      eq(r.output.name, '默认参数模块')
      eq(r.output.host, 'default.com')
      eq(r.output.keys, 2)
    })

    await test('同一进程连续运行不同模块脚本，参数与模块名互不串值', async () => {
      const entriesA = entriesOf(MOD_A)
      const entriesB = entriesOf(MOD_B)
      const code = '$done({ site: $argument.host || $argument.site, mod: $module.name, keys: Object.keys($argument).sort() })'
      const ra = await sc.runScriptAsync(code, {}, { module: mod.entryModuleInfo(entriesA[0]), arguments: entriesA[0].arguments })
      ok(ra.ok, ra.error)
      eq(ra.output.site, 'inline.com')
      eq(ra.output.mod, '测试模块甲')
      eq(JSON.stringify(ra.output.keys), JSON.stringify(['host', 'mode']))
      const rb = await sc.runScriptAsync(code, {}, { module: mod.entryModuleInfo(entriesB[0]), arguments: entriesB[0].arguments })
      ok(rb.ok, rb.error)
      eq(rb.output.site, 'b.com')
      eq(rb.output.mod, '测试模块乙')
      eq(JSON.stringify(rb.output.keys), JSON.stringify(['site']))
      ok(!('host' in rb.output) && rb.output.site === 'b.com', 'B 不应看到 A 的 host 参数')
    })

    console.log('\n== C. $prefs：读写删持久化（与 $persistentStore 同后端） ==')

    await test('$prefs valueForKey/setValueForKey/removeValueForKey 读写删并落盘回放', async () => {
      const dir = tmpDir('ir-v094-prefs-')
      cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }))
      const file = path.join(dir, 'kv.json')
      const st = sc.makePersistentStore(file)
      const r = await sc.runScriptAsync([
        '$prefs.setValueForKey("hello", "greeting")',
        '$prefs.setValueForKey("42", "num")',
        'var a = $prefs.valueForKey("greeting")',
        'var viaStore = $persistentStore.read("greeting")',
        'var keys = $prefs.allKeys()',
        '$prefs.removeValueForKey("greeting")',
        'var b = $prefs.valueForKey("greeting")',
        '$done({ a: a, viaStore: viaStore, b: b, keys: keys })'
      ].join('\n'), {}, { store: st, timeoutMs: 1500 })
      ok(r.ok, r.error)
      eq(r.output.a, 'hello')
      eq(r.output.viaStore, 'hello', '$prefs 与 $persistentStore 应共用同一 KV 后端')
      eq(r.output.b, null)
      ok(r.output.keys.includes('greeting') && r.output.keys.includes('num'), JSON.stringify(r.output.keys))
      const st2 = sc.makePersistentStore(file)
      eq(st2.read('greeting'), null)
      eq(st2.read('num'), '42')
    })

    console.log('\n== D. console 收集到 logs ==')

    await test('console.log 多参数与 warn/error 都进入 logs', async () => {
      const r = await sc.runScriptAsync('console.log("before", 1); console.warn("w1"); console.error("e1"); $done({ ok: 1 })')
      ok(r.ok, r.error)
      ok(r.logs.some((l) => l.includes('before') && l.includes('1')), JSON.stringify(r.logs))
      ok(r.logs.some((l) => l.includes('w1')), JSON.stringify(r.logs))
      ok(r.logs.some((l) => l.includes('e1')), JSON.stringify(r.logs))
    })

    console.log('\n== E. $done 响应 / 请求形态兼容 ==')

    await test('response 形态：{response:{status,headers,body}} 展开到顶层且保留原嵌套', async () => {
      const r = await sc.runScriptAsync('$done({ response: { status: 201, headers: { "x-a": "1" }, body: "r-body" } })')
      ok(r.ok, r.error)
      eq(r.output.status, 201)
      eq(r.output.body, 'r-body')
      eq(r.output.headers['x-a'], '1')
      eq(r.output.response.status, 201)
      eq(r.output.response.body, 'r-body')
    })

    await test('request 形态：{request:{url,method,headers,body}} 展开到顶层', async () => {
      const r = await sc.runScriptAsync('$done({ request: { url: "https://x/p", method: "POST", headers: { h: "v" }, body: "q" } })')
      ok(r.ok, r.error)
      eq(r.output.url, 'https://x/p')
      eq(r.output.method, 'POST')
      eq(r.output.headers.h, 'v')
      eq(r.output.body, 'q')
    })

    await test('扁平形态 {status, headers, body} 不受归一化影响', async () => {
      const r = await sc.runScriptAsync('$done({ status: 200, headers: { "x-b": "2" }, body: "ok" })')
      ok(r.ok, r.error)
      eq(r.output.status, 200)
      eq(r.output.body, 'ok')
      eq(r.output.headers['x-b'], '2')
    })

    console.log('\n== F. $script / $environment ==')

    await test('$script 暴露 name/type/startTime（Surge 规范：epoch 秒）+ sessionID', async () => {
      const s = { id: '1', name: 'rule-x', type: 'rule', engine: 'auto', pattern: '', code: '$done({ name: $script.name, type: $script.type, startTime: $script.startTime, sessionID: $script.sessionID, binaryBodyMode: $script.binaryBodyMode })', enabled: true }
      const r = await sc.runRuleScript(s, { url: 'https://a/', method: 'GET', headers: {}, body: '' })
      ok(r.ok, r.error)
      eq(r.output.name, 'rule-x')
      eq(r.output.type, 'rule')
      ok(typeof r.output.startTime === 'number' && r.output.startTime > 1700000000, 'startTime 应为 epoch 秒: ' + r.output.startTime)
      ok(Math.abs(Date.now() / 1000 - r.output.startTime) < 120, 'startTime 应接近当前时间')
      ok(typeof r.output.sessionID === 'string' && r.output.sessionID.length > 0, 'sessionID 应存在')
      eq(r.output.binaryBodyMode, false)
    })

    await test('$environment 保留 system/language，并补模块名与参数', async () => {
      const entries = entriesOf(MOD_A, { host: 'user.com' })
      const r = await sc.runScriptAsync([
        'var args = {}; try { args = JSON.parse($environment.arguments) } catch (e) {}',
        '$done({ system: $environment.system, language: $environment.language, module: $environment.module, host: args.host, surgeVersion: $environment["surge-version"], deviceModel: $environment["device-model"] })'
      ].join('\n'), {}, { module: mod.entryModuleInfo(entries[0]), arguments: entries[0].arguments })
      ok(r.ok, r.error)
      eq(r.output.system, 'macOS')
      eq(r.output.language, 'zh-CN')
      eq(r.output.module, '测试模块甲')
      ok(typeof r.output.surgeVersion === 'string' && r.output.surgeVersion.length > 0, '$environment 应含 surge-version')
      eq(r.output.host, 'user.com')
    })

    await test('非模块脚本 $environment 不出现 module 字段', async () => {
      const r = await sc.runScriptAsync('$done({ hasModule: Object.prototype.hasOwnProperty.call($environment, "module"), system: $environment.system })')
      ok(r.ok, r.error)
      eq(r.output.hasModule, false)
      eq(r.output.system, 'macOS')
    })

    console.log('\n== G. 超时 / 沙箱隔离不回归 ==')

    await test('死循环被硬超时终止，主进程存活', async () => {
      const t0 = Date.now()
      const r = await sc.runScriptAsync('while (true) {}', {}, { timeoutMs: 300 })
      const dt = Date.now() - t0
      ok(!r.ok && /超时|内存|异常/.test(r.error || ''), '应失败: ' + JSON.stringify(r.error))
      ok(dt < 2000, '应在超时附近返回，实际 ' + dt + 'ms')
      ok(typeof process.pid === 'number', '主进程应存活')
    })

    await test('内存炸弹被 Worker 资源上限隔离', async () => {
      const r = await sc.runScriptAsync('var a = []; while (true) { a.push(new Array(4000000).fill("x")) }', {}, { timeoutMs: 500 })
      ok(!r.ok, '应失败')
      ok(/内存|超时|异常/.test(r.error || ''), '错误应说明资源限制: ' + r.error)
    })

    await test('沙箱内仍无 require/process/Buffer 等宿主对象', async () => {
      const r = sc.runScript('$done({ req: typeof require, proc: typeof process, buf: typeof Buffer })')
      ok(r.ok, r.error)
      eq(r.output.req, 'undefined')
      eq(r.output.proc, 'undefined')
      eq(r.output.buf, 'undefined')
    })

    await test('两次运行使用各自存储，互不串值', async () => {
      const dir = tmpDir('ir-v094-store-')
      cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }))
      const stA = sc.makePersistentStore(path.join(dir, 'a.json'))
      const stB = sc.makePersistentStore(path.join(dir, 'b.json'))
      const ra = await sc.runScriptAsync('$persistentStore.write("from-a", "k"); $done({ v: $persistentStore.read("k") })', {}, { store: stA })
      ok(ra.ok, ra.error)
      const rb = await sc.runScriptAsync('$done({ v: $persistentStore.read("k") })', {}, { store: stB })
      ok(rb.ok, rb.error)
      eq(rb.output.v, null, 'B 存储不应看到 A 写入的键')
    })

    console.log('\n== H. 解析函数直测 ==')

    await test('parseScriptSpec 解析 argument/arguments 行内参数', () => {
      const s1 = sc.parseScriptSpec('type=rule,script-path=a.js,argument=host:inline.com')
      eq(s1.arguments.host, 'inline.com')
      eq(s1.type, 'rule')
      eq(s1.scriptPath, 'a.js')
      const s2 = sc.parseScriptSpec('type=http-response,script-path=b.js,arguments="site:b.com, mode:direct"')
      eq(s2.arguments.site, 'b.com')
      eq(s2.arguments.mode, 'direct')
    })

    await test('parseArgumentSpec 支持冒号/等号与引号', () => {
      eq(JSON.stringify(sc.parseArgumentSpec('k1:v1, k2="v2"')), JSON.stringify({ k1: 'v1', k2: 'v2' }))
      eq(JSON.stringify(sc.parseArgumentSpec('k3=v3')), JSON.stringify({ k3: 'v3' }))
      eq(JSON.stringify(sc.parseArgumentSpec('')), JSON.stringify({}))
    })

    await test('模块 #!arguments 默认值解析既有行为不回归', () => {
      const p = mod.parseModule('#!arguments=开关:false, 自定义:默认值\n[MITM]\nhostname = a.com')
      eq(p.arguments['开关'], 'false')
      eq(p.arguments['自定义'], '默认值')
    })
  } finally {
    for (const fn of cleanup.reverse()) { try { await fn() } catch { /* ignore */ } }
    console.log(`\nPASS=${pass} FAIL=${fail}`)
    if (fail) console.log('FAILURES:\n' + failures.join('\n'))
    process.exit(fail ? 1 : 0)
  }
})()
