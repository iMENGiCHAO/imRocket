/* 原生首页网络测速门禁：真实 worker speedtest 命令（直连 + 经代理隧道 + 参数校验 + 环境覆盖）+ 原生接线 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const net = require('node:net')
const { spawn } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const WORKER = path.join(ROOT, 'resources/bin/imrocket-worker.cjs')
const PRELOAD = path.join(ROOT, 'src/worker/preload.cjs')
let pass = 0, fail = 0
const failures = []
function ok(cond, msg) { if (cond) pass++; else { fail++; failures.push(msg); console.log('  FAIL ' + msg) } }
async function test(name, fn) {
  try { await fn(); console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message || e)); console.log('  FAIL ' + name + ' -> ' + (e && e.message || e)) }
}
function assert(c, m) { if (!c) throw new Error(m || 'assert failed') }
function listen(srv) { return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv.address().port))) }
function closeServer(srv) { return new Promise((resolve) => { try { srv.close(() => resolve()) } catch { resolve() } }) }

function makeTargetServer() {
  return http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    if (u.pathname === '/cdn-cgi/trace') {
      const body = 'ip=203.0.113.7\ncolo=HKG\n'
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': Buffer.byteLength(body) })
      res.end(body)
      return
    }
    if (u.pathname === '/__down') {
      const n = Math.max(0, Math.min(4_000_000, Number(u.searchParams.get('bytes') || 0)))
      const body = Buffer.alloc(n, 0x78)
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': n })
      res.end(body)
      return
    }
    if (u.pathname === '/__up') {
      let total = 0
      req.on('data', (c) => { total += c.length })
      req.on('end', () => {
        const body = 'ok:' + total
        res.writeHead(200, { 'content-type': 'text/plain', 'content-length': Buffer.byteLength(body) })
        res.end(body)
      })
      return
    }
    res.writeHead(404, { 'content-length': 0 }); res.end()
  })
}

function makeConnectProxy() {
  const srv = http.createServer((req, res) => { res.writeHead(405, { 'content-length': 0 }); res.end() })
  srv.on('connect', (req, clientSocket, head) => {
    const i = String(req.url || '').lastIndexOf(':')
    const host = String(req.url || '').slice(0, i)
    const port = Number(String(req.url || '').slice(i + 1))
    const upstream = net.connect(port, host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head && head.length) upstream.write(head)
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
    upstream.on('error', () => clientSocket.destroy())
    clientSocket.on('error', () => upstream.destroy())
  })
  return srv
}

function runWorker(args, envExtra) {
  const wd = fs.mkdtempSync(path.join(os.tmpdir(), 'imr-speed-wd-'))
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-r', PRELOAD, WORKER, ...args], {
      env: { ...process.env, IMROCKET_USER_DATA: wd, IMROCKET_RESOURCES_DIR: path.join(ROOT, 'resources'), ...(envExtra || {}) },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let out = ''
    let err = ''
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 40000)
    child.stdout.on('data', (d) => { out += d.toString('utf8') })
    child.stderr.on('data', (d) => { err += d.toString('utf8') })
    child.on('error', (e) => { clearTimeout(timer); try { fs.rmSync(wd, { recursive: true, force: true }) } catch {} ; reject(e) })
    child.on('close', () => {
      clearTimeout(timer)
      try { fs.rmSync(wd, { recursive: true, force: true }) } catch {}
      try {
        const line = out.split('\n').find((l) => l.startsWith('__WORKER_JSON__'))
        assert(line, 'worker 未输出 __WORKER_JSON__: ' + (out + err).slice(0, 300))
        resolve(JSON.parse(line.slice('__WORKER_JSON__'.length)))
      } catch (e) { reject(e) }
    })
  })
}

async function main() {
  console.log('== 原生网络测速门禁 ==')
  const target = makeTargetServer()
  const proxy = makeConnectProxy()
  const targetPort = await listen(target)
  const proxyPort = await listen(proxy)
  const base = 'http://127.0.0.1:' + targetPort
  const small = ['--down-bytes', '131072', '--up-bytes', '65536', '--latency-samples', '2', '--streams', '2', '--window-ms', '1200', '--timeout-ms', '8000']
  try {
    assert(fs.existsSync(WORKER), '缺少已构建 worker: npm run build:worker')
    assert(read('resources/bin/imrocket-worker.cjs').includes('cmd === "speedtest"') && read('resources/bin/imrocket-worker.cjs').includes('IMROCKET_SPEEDTEST_BASE'), '打包后的 worker 未包含 speedtest 命令（先执行 npm run build:worker）')

    await test('worker speedtest 直连：真实返回 trace/延迟/下载/上传', async () => {
      const res = await runWorker(['speedtest', '--via', 'direct', '--base-url', base, ...small])
      assert(res.ok === true, 'worker 返回失败: ' + JSON.stringify(res))
      const r = res.result || {}
      assert(r.via === 'direct', 'via 应为 direct: ' + JSON.stringify(r))
      assert(r.ip === '203.0.113.7' && r.colo === 'HKG', 'trace 未解析: ' + JSON.stringify(r))
      assert(typeof r.latencyMs === 'number' && r.latencyMs >= 0 && typeof r.jitterMs === 'number', '缺少延迟/抖动: ' + JSON.stringify(r))
      assert(typeof r.downMbps === 'number' && r.downMbps > 0 && r.downBytes >= 131072, '下载结果异常: ' + JSON.stringify(r))
      assert(typeof r.upMbps === 'number' && r.upMbps > 0 && r.upBytes >= 65536, '上传结果异常: ' + JSON.stringify(r))
      assert(!r.error, '不应有错误: ' + r.error)
    })

    await test('worker speedtest 经代理 CONNECT 隧道：via=proxy 且指标齐全', async () => {
      const res = await runWorker(['speedtest', '--via', 'proxy', '--port', String(proxyPort), '--base-url', base, ...small])
      assert(res.ok === true, 'worker 返回失败: ' + JSON.stringify(res))
      const r = res.result || {}
      assert(r.via === 'proxy', 'via 应为 proxy: ' + JSON.stringify(r))
      assert(r.downMbps > 0 && r.upMbps > 0 && r.latencyMs != null, '代理测速指标缺失: ' + JSON.stringify(r))
      assert(!r.error, '代理测速不应有错误: ' + r.error)
    })

    await test('worker speedtest 环境变量 IMROCKET_SPEEDTEST_BASE：原生隔离验收可指向本地测速端点', async () => {
      const res = await runWorker(['speedtest', '--via', 'direct', ...small], { IMROCKET_SPEEDTEST_BASE: base })
      assert(res.ok === true && res.result && res.result.ip === '203.0.113.7' && res.result.downMbps > 0, '环境覆盖测速失败: ' + JSON.stringify(res))
    })

    await test('worker speedtest 参数校验：代理模式缺少端口返回明确错误', async () => {
      const res = await runWorker(['speedtest', '--via', 'proxy'])
      assert(res.ok === false && /代理测速缺少本地端口/.test(String(res.error || '')), '缺少端口校验错误: ' + JSON.stringify(res))
    })

    await test('主端点被 Cloudflare 403 拦截时：延迟阶段自动切备用线路并完成测速', async () => {
      const { createRequire } = require('node:module')
      const req = createRequire(path.join(ROOT, 'package.json'))
      const esbuild = req('esbuild')
      const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, 'src/main/speedtest.ts')], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
      const module = { exports: {} }
      require('node:vm').runInThisContext('(function(exports, module, require){' + out + '\n})')(module.exports, module, require)
      const speed = module.exports
      const challenge = http.createServer((q, r) => {
        if (q.url.startsWith('/cdn-cgi/trace')) { r.writeHead(200, { 'content-length': 32 }); r.end('ip=198.51.100.9\ncolo=LHR\n'); return }
        r.writeHead(403, { 'content-type': 'text/html' }); r.end('<title>Just a moment...</title>')
      })
      const fb = http.createServer((q, r) => {
        if (q.method === 'HEAD') { r.writeHead(200, { 'content-length': 300000 }); r.end(); return }
        if (q.url === '/fallback.bin') { r.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': 300000 }); r.end(Buffer.alloc(300000, 0x78)); return }
        if (q.url === '/upload') { q.resume(); q.on('end', () => { r.writeHead(200, { 'content-length': 2 }); r.end('ok') }); return }
        r.writeHead(404, { 'content-length': 0 }); r.end()
      })
      const cp = await listen(challenge), fp = await listen(fb)
      try {
        const fbOpts = { fallbackDownloadUrl: 'http://127.0.0.1:' + fp + '/fallback.bin', fallbackUploadUrl: 'http://127.0.0.1:' + fp + '/upload' }
        const r = await speed.runSpeedtest({ baseUrl: 'http://127.0.0.1:' + cp, proxyPort: 0, downBytes: 150000, upBytes: 80000, streams: 2, latencySamples: 2, windowMs: 1000, timeoutMs: 4000, enableFallback: true, ...fbOpts })
        assert(!r.error, '切备用后不应有错误: ' + r.error)
        assert(r.fallback === true, '应标记 fallback=true')
        assert(r.ip === '198.51.100.9' && r.colo === 'LHR', 'trace 应保留: ' + JSON.stringify(r))
        assert(r.latencyMs != null && r.latencyMs >= 0 && r.jitterMs != null, '延迟/抖动缺失: ' + JSON.stringify(r))
        assert(r.downMbps > 0 && r.upMbps > 0, '备用下载/上传吞吐为 0: ' + JSON.stringify(r))
        assert(r.downBytes >= 150000 && r.upBytes >= 80000, '备用传输字节不足: ' + JSON.stringify(r))
      } finally { await closeServer(challenge); await closeServer(fb) }
    })

    await test('延迟正常但下载/上传被拒：自动切备用下载与上传，且自定义 baseUrl 默认不访问外网', async () => {
      const { createRequire } = require('node:module')
      const req = createRequire(path.join(ROOT, 'package.json'))
      const esbuild = req('esbuild')
      const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, 'src/main/speedtest.ts')], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
      const module = { exports: {} }
      require('node:vm').runInThisContext('(function(exports, module, require){' + out + '\n})')(module.exports, module, require)
      const speed = module.exports
      const partial = http.createServer((q, r) => {
        const u = new URL(q.url, 'http://127.0.0.1')
        if (u.pathname === '/cdn-cgi/trace') { r.writeHead(200, { 'content-length': 32 }); r.end('ip=198.51.100.9\ncolo=FRA\n'); return }
        if (u.pathname === '/__down' && u.searchParams.get('bytes') === '0') { r.writeHead(200, { 'content-length': 0 }); r.end(); return }
        r.writeHead(403, { 'content-length': 0 }); r.end()
      })
      const fb = http.createServer((q, r) => {
        if (q.method === 'HEAD') { r.writeHead(200, { 'content-length': 300000 }); r.end(); return }
        if (q.url === '/fallback.bin') { r.writeHead(200, { 'content-length': 300000 }); r.end(Buffer.alloc(300000, 0x78)); return }
        if (q.url === '/upload') { q.resume(); q.on('end', () => { r.writeHead(200, { 'content-length': 2 }); r.end('ok') }); return }
        r.writeHead(404, { 'content-length': 0 }); r.end()
      })
      const pp = await listen(partial), fp = await listen(fb)
      try {
        const noFb = await speed.runSpeedtest({ baseUrl: 'http://127.0.0.1:' + pp, proxyPort: 0, downBytes: 150000, upBytes: 80000, streams: 1, latencySamples: 1, windowMs: 1000, timeoutMs: 4000 })
        assert(noFb.error && /HTTP 403/.test(noFb.error), '未启用备用时应返回主端点错误: ' + JSON.stringify(noFb))
        assert(noFb.latencyMs != null && noFb.downMbps == null && noFb.upMbps == null, '错误路径指标不应混杂: ' + JSON.stringify(noFb))
        const r = await speed.runSpeedtest({ baseUrl: 'http://127.0.0.1:' + pp, proxyPort: 0, downBytes: 150000, upBytes: 80000, streams: 2, latencySamples: 1, windowMs: 1000, timeoutMs: 4000, enableFallback: true, fallbackDownloadUrl: 'http://127.0.0.1:' + fp + '/fallback.bin', fallbackUploadUrl: 'http://127.0.0.1:' + fp + '/upload' })
        assert(!r.error && r.fallback === true, '下载失败应切备用: ' + JSON.stringify(r))
        assert(r.latencyMs != null && r.downMbps > 0 && r.upMbps > 0, '延迟/下载/上传指标缺失: ' + JSON.stringify(r))
        assert(r.downBytes >= 150000 && r.upBytes >= 80000, '备用传输字节不足: ' + JSON.stringify(r))
      } finally { await closeServer(partial); await closeServer(fb) }
    })

    await test('原生接线：首页网络测速卡片 / 引擎调用 / 控制路由 / 历史存储', () => {
      const ui = read('native/shell/AppUI.swift')
      const eng = read('native/shell/Engine.swift')
      const sup = read('native/shell/Support.swift')
      const wk = read('src/worker/index.ts')
      ok(wk.includes("if (cmd === 'speedtest')") && wk.includes('IMROCKET_SPEEDTEST_BASE') && wk.includes('代理测速缺少本地端口'), 'worker speedtest 命令接线缺失')
      ok(eng.includes('func runSpeedtest(via:') && eng.includes('head == "speedtest"') && eng.includes('SpeedHistoryStore.append'), '原生引擎缺少测速方法/控制路由/历史写入')
      ok(eng.includes('["speedtest", "--via"') && eng.includes('timeout: 110'), '原生引擎未以独立慢速队列调用 worker speedtest')
      ok(ui.includes('SectionHeaderX(title: "网络测速"') && ui.includes('Button("代理测速")') && ui.includes('Button("直连测速")'), '首页缺少网络测速卡片或双入口')
      ok(ui.includes('clearSpeedHistory') && ui.includes('SpeedHistoryStore.load') && ui.includes('speedMetricText(current?["downMbps"]'), '首页未接线测速历史/指标展示')
      ok(sup.includes('enum SpeedHistoryStore') && sup.includes('static let maxItems = 30') && sup.includes('prefix(maxItems)'), 'SpeedHistoryStore 未限制 30 条历史')
    })
  } finally {
    await closeServer(target)
    await closeServer(proxy)
  }
  console.log('==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  if (fail) process.exit(1)
}
main().catch((e) => { console.error(e); process.exit(1) })
