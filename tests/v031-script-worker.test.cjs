#!/usr/bin/env node
/* v0.3.1：脚本 Worker 沙箱隔离、$httpClient/$task.fetch、异步 $done、setTimeout、代理通道、存储回放与逃逸防护 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')

function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const sc = loadBundle('src/main/script.ts')

let pass = 0, fail = 0
const failures = []
async function test(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (a !== b) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }
function listen(server) { return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))) }
function close(server) { return new Promise((resolve) => server.close(() => resolve())) }
function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)) }

;(async () => {
  const cleanup = []
  try {
    console.log('\n== A. 异步网络 API ==')
    await test('$httpClient.get 回调 + 异步 $done 拿到响应', async () => {
      const srv = http.createServer((rq, rs) => { rs.writeHead(200, { 'content-type': 'application/json' }); rs.end(JSON.stringify({ pong: rq.url })) })
      cleanup.push(() => close(srv))
      const port = await listen(srv)
      const r = await sc.runScriptAsync(`$httpClient.get("http://127.0.0.1:${port}/ping", function (err, res, body) {
        $done({ err: err, status: res && res.statusCode, body: body })
      })`, {}, { timeoutMs: 2500 })
      ok(r.ok, r.error)
      eq(r.output.err, null)
      eq(r.output.status, 200)
      eq(JSON.parse(r.output.body).pong, '/ping')
      ok(r.ms < 2500, '耗时过长 ' + r.ms)
    })

    await test('$httpClient.post 发送 body 与自定义头 + UA', async () => {
      let seen = null
      const srv = http.createServer((rq, rs) => {
        const chunks = []
        rq.on('data', (c) => chunks.push(c))
        rq.on('end', () => { seen = { method: rq.method, url: rq.url, body: Buffer.concat(chunks).toString(), ua: rq.headers['user-agent'], x: rq.headers['x-script'] }; rs.writeHead(201); rs.end('created') })
      })
      cleanup.push(() => close(srv))
      const port = await listen(srv)
      const r = await sc.runScriptAsync(`$httpClient.post({ url: "http://127.0.0.1:${port}/submit", headers: { "X-Script": "yes" }, body: "a=1&b=2" }, function (err, res, body) { $done({ status: res && res.statusCode, body: body }) })`, {}, { timeoutMs: 2500 })
      ok(r.ok, r.error)
      eq(seen.method, 'POST'); eq(seen.body, 'a=1&b=2'); eq(seen.x, 'yes')
      ok(/^Shadowrocket\//.test(seen.ua || ''), 'UA 应为 Shadowrocket 兼容串: ' + seen.ua)
      eq(r.output.status, 201); eq(r.output.body, 'created')
    })

    await test('$task.fetch Promise + 链式请求 + setTimeout 异步 $done', async () => {
      const srv = http.createServer((rq, rs) => {
        if (rq.url === '/first') { rs.writeHead(200, { 'content-type': 'text/plain' }); rs.end('one') }
        else { rs.writeHead(200); rs.end('two') }
      })
      cleanup.push(() => close(srv))
      const port = await listen(srv)
      const r = await sc.runScriptAsync(`
        $task.fetch({ url: "http://127.0.0.1:${port}/first" }).then(function (r1) {
          return $task.fetch({ url: "http://127.0.0.1:${port}/second" }).then(function (r2) {
            setTimeout(function () { $done({ a: r1.body, b: r2.body, s: r1.statusCode }) }, 25)
          })
        })
      `, {}, { timeoutMs: 2500 })
      ok(r.ok, r.error)
      eq(r.output.a, 'one'); eq(r.output.b, 'two'); eq(r.output.s, 200)
    })

    await test('$task.fetch 失败时 reject 且脚本可捕获', async () => {
      const r = await sc.runScriptAsync(`
        $task.fetch({ url: "http://127.0.0.1:1/nope", timeout: 400 }).then(function () { $done({ rejected: false }) }, function (e) { $done({ rejected: !!(e && e.error) }) })
      `, {}, { timeoutMs: 2500 })
      ok(r.ok, r.error)
      eq(r.output.rejected, true)
    })

    await test('网络回调报错传回 err 而非崩溃', async () => {
      const r = await sc.runScriptAsync(`$httpClient.get({ url: "http://127.0.0.1:1/x", timeout: 400 }, function (err, res, body) { $done({ err: err ? "yes" : "no", res: !!res }) })`, {}, { timeoutMs: 2500 })
      ok(r.ok, r.error)
      eq(r.output.err, 'yes'); eq(r.output.res, false)
    })

    await test('重定向跟随（302 POST 降级为 GET）且最多 5 次', async () => {
      const paths = []
      let srv
      srv = http.createServer((rq, rs) => {
        paths.push(rq.method + ' ' + rq.url)
        if (rq.url === '/start') { rs.writeHead(302, { Location: '/final' }); rs.end() }
        else if (rq.url === '/final') { rs.writeHead(200); rs.end('landed') }
        else if (rq.url === '/loop') { rs.writeHead(302, { Location: '/loop' }); rs.end() }
        else { rs.writeHead(404); rs.end() }
      })
      cleanup.push(() => close(srv))
      const port = await listen(srv)
      const r = await sc.runScriptAsync(`$httpClient.post("http://127.0.0.1:${port}/start", function (err, res, body) { $done({ err: err, body: body }) })`, {}, { timeoutMs: 2500 })
      ok(r.ok, r.error)
      eq(r.output.err, null); eq(r.output.body, 'landed')
      eq(paths[0], 'POST /start'); eq(paths[1], 'GET /final')
      const r2 = await sc.runScriptAsync(`$httpClient.get("http://127.0.0.1:${port}/loop", function (err) { $done({ err: err }) })`, {}, { timeoutMs: 2500 })
      ok(r2.ok, r2.error)
      ok(/重定向/.test(r2.output.err || ''), '应报重定向过多: ' + r2.output.err)
    })

    console.log('\n== B. 代理端口通道 ==')
    await test('proxyPort 下 HTTP 请求走本机代理（绝对 URI + Host）', async () => {
      let seen = null
      const proxy = http.createServer((rq, rs) => {
        seen = { url: rq.url, host: rq.headers.host, ua: rq.headers['user-agent'] }
        rs.writeHead(200, { 'content-type': 'application/json' }); rs.end(JSON.stringify({ viaProxy: true }))
      })
      cleanup.push(() => close(proxy))
      const port = await listen(proxy)
      const r = await sc.runScriptAsync(`$httpClient.get("http://example.invalid/hello?a=1", function (err, res, body) { $done({ err: err, body: body }) })`, {}, { proxyPort: port, timeoutMs: 2500 })
      ok(r.ok, r.error)
      eq(r.output.err, null)
      eq(seen.url, 'http://example.invalid/hello?a=1')
      eq(seen.host, 'example.invalid')
      ok(/^Shadowrocket\//.test(seen.ua || ''))
      eq(JSON.parse(r.output.body).viaProxy, true)
    })

    console.log('\n== C. 硬超时 / 隔离 / 逃逸防护 ==')
    await test('异步定时器挂起也被超时终止', async () => {
      const t0 = Date.now()
      const r = await sc.runScriptAsync('setTimeout(function () { $done({ late: true }) }, 5000)', {}, { timeoutMs: 250 })
      const dt = Date.now() - t0
      ok(!r.ok && /超时/.test(r.error || ''), '应超时: ' + JSON.stringify(r.error))
      ok(dt < 1500, '应在硬超时附近返回，实际 ' + dt + 'ms')
    })

    await test('clearTimeout 后可正常结束且不等待原定时器', async () => {
      const t0 = Date.now()
      const r = await sc.runScriptAsync('var id = setTimeout(function () { $done({ wrong: true }) }, 3000); clearTimeout(id); setTimeout(function () { $done({ right: true }) }, 20)', {}, { timeoutMs: 1500 })
      const dt = Date.now() - t0
      ok(r.ok, r.error); eq(r.output.right, true); ok(dt < 2500, '耗时过长 ' + dt)
    })

    await test('notify/console 在异步回调后仍被带回主进程', async () => {
      let got = null
      const r = await sc.runScriptAsync('console.log("before"); setTimeout(function () { console.log("inside"); $notify("核心","副标题","正文"); $done({ ok: 1 }) }, 15)', {}, { onNotify: (t, s, b) => { got = [t, s, b] }, timeoutMs: 1500 })
      ok(r.ok, r.error)
      ok(r.logs.some((l) => l.includes('before')) && r.logs.some((l) => l.includes('inside')), JSON.stringify(r.logs))
      eq(JSON.stringify(got), JSON.stringify(['核心', '副标题', '正文']))
    })

    await test('vm 逃逸：Function 构造器被 codeGeneration=false 拦截', async () => {
      const r = sc.runScript(`var escaped = false; try { var p = $done.constructor.constructor("return process")(); escaped = !!(p && p.pid) } catch (e) {} $done({ escaped: escaped })`)
      ok(r.ok, r.error)
      eq(r.output.escaped, false)
      const r2 = sc.runScript(`$done.constructor.constructor("return 1")()`)
      ok(!r2.ok && /Code generation|not defined/i.test(r2.error || ''), '应拒绝字符串生成代码: ' + r2.error)
    })

    await test('沙箱内无 require/process/Buffer 等宿主对象', async () => {
      const r = sc.runScript(`$done({ req: typeof require, proc: typeof process, buf: typeof Buffer, glob: typeof global, __ctx: typeof __ctxJson, __hr: typeof __httpRequest })`)
      ok(r.ok, r.error)
      eq(r.output.req, 'undefined'); eq(r.output.proc, 'undefined'); eq(r.output.buf, 'undefined'); eq(r.output.glob, 'undefined')
      eq(r.output.__ctx, 'undefined'); eq(r.output.__hr, 'undefined')
      const r2 = sc.runScript(`$done({ ctor: ($httpClient.get && $httpClient.get.constructor !== Function) })`)
      ok(r2.ok, r2.error)
    })

    await test('内存炸弹被 Worker 内存上限隔离，不拖垮主进程', async () => {
      const t0 = Date.now()
      const r = await sc.runScriptAsync('var a = []; while (true) { a.push(new Array(4000000).fill("x")) }', {}, { timeoutMs: 500 })
      const dt = Date.now() - t0
      ok(!r.ok, '应失败')
      ok(/内存|超时|异常/.test(r.error || ''), '错误应说明资源限制: ' + r.error)
      ok(dt < 4500, '耗时过长 ' + dt)
      ok(typeof process.pid === 'number', '主进程应存活')
    })


    console.log('\n== C2. 异步通道不阻塞主线程 ==')
    await test('runScriptAsync 期间主线程定时器仍正常触发', async () => {
      const srv = http.createServer((rq, rs) => { setTimeout(() => { rs.writeHead(200); rs.end('slow') }, 180) })
      cleanup.push(() => close(srv))
      const port = await listen(srv)
      let ticks = 0
      const tick = setInterval(() => { ticks++ }, 20)
      cleanup.push(() => clearInterval(tick))
      const r = await sc.runScriptAsync(`$task.fetch("http://127.0.0.1:${port}/slow").then(function (r) { $done({ body: r.body }) })`, {}, { timeoutMs: 2500 })
      clearInterval(tick)
      ok(r.ok, r.error); eq(r.output.body, 'slow')
      ok(ticks >= 3, '主线程被阻塞，仅触发 ' + ticks + ' 次定时器')
    })

    await test('runScriptAsync 支持 event/rule/dns 异步包装', async () => {
      const s = { id: '1', name: 'e', type: 'event', engine: 'auto', pattern: '', code: '$task.fetch("http://127.0.0.1:1/x", { timeout: 300 }).then(function(){ $done({ok:true}) }, function(){ $done({$event:$event, fallback:true}) })', enabled: true }
      const ev = await sc.runEventScriptAsync(s, 'net-change', { a: 1 })
      ok(ev.ok, ev.error); eq(ev.output.$event, 'net-change')
      const rule = await sc.runRuleScriptAsync({ ...s, type: 'rule', code: '$done({reject:true})' }, { url: 'http://a/', method: 'GET', headers: {}, body: '' })
      ok(rule.ok && rule.output.reject === true)
      const dn = await sc.runDnsScriptAsync({ ...s, type: 'dns', code: '$done({address:"1.2.3.4"})' }, 'a.test')
      ok(dn.ok && dn.output.address === '1.2.3.4')
    })

    console.log('\n== D. 持久化存储快照 / 回放 ==')
    await test('$persistentStore 读写与删除在结束后回放落盘', async () => {
      const dir = tmpDir('ir-sc-store-')
      cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }))
      const file = path.join(dir, 'kv.json')
      const st = sc.makePersistentStore(file)
      st.write('old', 'init'); st.write('gone', 'x')
      const r = sc.runScript(`
        var before = $persistentStore.read("init");
        $persistentStore.write("new-value", "k");
        $persistentStore.remove("gone");
        $done({ before: before, keys: $persistentStore.keys() })
      `, {}, { store: st, timeoutMs: 1500 })
      ok(r.ok, r.error)
      eq(r.output.before, 'old')
      ok(r.output.keys.includes('k') && r.output.keys.includes('init') && !r.output.keys.includes('gone'), JSON.stringify(r.output.keys))
      const st2 = sc.makePersistentStore(file)
      eq(st2.read('k'), 'new-value'); eq(st2.read('gone'), null); eq(st2.read('init'), 'old')
      const mode = fs.statSync(file).mode & 0o777
      eq(mode, 0o600)
    })

    console.log('\n== E. 接线与门禁 ==')
    await test('源码门禁：Worker + node:vm 双隔离 + 资源上限 + 代理端口接线', async () => {
      const s = fs.readFileSync(path.join(base, 'src/main/script.ts'), 'utf-8')
      ok(s.includes("from 'node:worker_threads'"), '缺 Worker 导入')
      ok(s.includes('resourceLimits') && s.includes('maxOldGenerationSizeMb'), '缺 Worker 内存上限')
      ok(s.includes('Atomics.wait') && s.includes('SharedArrayBuffer'), '缺同步等待机制')
      ok(s.includes("codeGeneration: { strings: false, wasm: false }"), '缺 vm 代码生成禁用')
      ok(s.includes('setScriptProxyPort') && s.includes('proxyPort: scriptProxyPort'), '缺代理端口接线')
      ok(s.includes('safeHost('), '缺宿主函数去原型链防护')
      const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
      ok(idx.includes('setScriptProxyPort(Number(settings.mixedPort)'), 'index 未同步脚本代理端口')
      ok(s.includes('export function runScriptAsync') && s.includes('export function runHttpRequestScriptAsync'), '缺异步脚本 API')
      const mitm = fs.readFileSync(path.join(base, 'src/main/mitm.ts'), 'utf-8')
      ok(mitm.includes('runRuleScriptAsync(') && mitm.includes('runHttpRequestScriptAsync(') && mitm.includes('runHttpResponseScriptAsync('), 'MITM 未切异步脚本')
      ok(/scripts:test[\s\S]{0,500}runScriptAsync/.test(idx), 'scripts:test 未走异步执行')
    })

    await test('脚本测试接口传代理端口且 MITM 包装使用注入端口', async () => {
      const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
      ok(/scripts:test[\s\S]{0,400}proxyPort: coreState\.running \? proxyPort\(\) : 0/.test(idx), 'scripts:test 未走代理端口')
      const s = fs.readFileSync(path.join(base, 'src/main/script.ts'), 'utf-8')
      ok(/runHttpRequestScript[\s\S]{0,300}proxyPort: scriptProxyPort/.test(s))
      ok(/runHttpResponseScript[\s\S]{0,300}proxyPort: scriptProxyPort/.test(s))
    })
  } finally {
    for (const fn of cleanup.reverse()) { try { await fn() } catch { /* ignore */ } }
    console.log(`\nPASS=${pass} FAIL=${fail}`)
    if (fail) console.log('FAILURES:\n' + failures.join('\n'))
    process.exit(fail ? 1 : 0)
  }
})()
