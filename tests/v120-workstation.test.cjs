/* v1.2.0 专业网络工作台门禁：原生测速（直连/代理隧道）、nettop 进程流量、MITM HAR/cURL/重放、全局 TLS 指纹 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const net = require('node:net')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const yaml = req('js-yaml')
let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }
function test(name, fn) {
  return Promise.resolve().then(fn).then(() => { pass++; console.log('  PASS ' + name) },
    (e) => { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) })
}
function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vmRun('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const vm = require('node:vm')
function vmRun(code) { return require('node:vm').runInThisContext(code) }

const speed = loadBundle('src/main/speedtest.ts')
const netmon = loadBundle('src/main/netmon.ts')
const inspector = loadBundle('src/main/mitm-inspector.ts')
const sub = loadBundle('src/main/subscription.ts')
const fpMod = loadBundle('src/main/tls-fingerprint.ts')

function listen(srv) {
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv.address().port)))
}
function closeServer(srv) { return new Promise((resolve) => { try { srv.close(() => resolve()) } catch { resolve() } }) }

function makeTargetServer() {
  return http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    if (u.pathname === '/cdn-cgi/trace') {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': 36 })
      res.end('ip=203.0.113.7\ncolo=HKG\n')
      return
    }
    if (u.pathname === '/__down') {
      const n = Math.max(0, Math.min(8_000_000, Number(u.searchParams.get('bytes') || 0)))
      const body = Buffer.alloc(n, 0x78)
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': n })
      res.end(body)
      return
    }
    if (u.pathname === '/__up') {
      let total = 0
      req.on('data', (c) => { total += c.length })
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/plain', 'content-length': 2 })
        res.end('ok')
      })
      return
    }
    if (u.pathname === '/echo') {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        const payload = JSON.stringify({ method: req.method, url: req.url, header: req.headers['x-test'] || '', body: Buffer.concat(chunks).toString('utf-8') })
        res.writeHead(201, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) })
        res.end(payload)
      })
      return
    }
    res.writeHead(404, { 'content-length': 0 }); res.end()
  })
}

function makeConnectProxy() {
  const proxy = http.createServer((req, res) => {
    // 普通 HTTP 代理请求（绝对 URI）：转发到目标服务器
    let u
    try { u = new URL(req.url) } catch { res.writeHead(400); res.end(); return }
    const up = http.request({ host: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode || 502, r.headers)
      r.pipe(res)
    })
    up.on('error', () => { try { res.writeHead(502); res.end() } catch { /* ignore */ } })
    req.pipe(up)
  })
  proxy.on('connect', (req, clientSocket, head) => {
    const [host, port] = String(req.url || '').split(':')
    const up = net.connect(Number(port || 80), host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head && head.length) up.write(head)
      up.pipe(clientSocket)
      clientSocket.pipe(up)
    })
    up.on('error', () => { try { clientSocket.destroy() } catch { /* ignore */ } })
    clientSocket.on('error', () => { try { up.destroy() } catch { /* ignore */ } })
  })
  return proxy
}

;(async () => {
  console.log('\n== A. 测速纯函数与历史 ==')
  await test('decodeChunked 正确解码 chunked 响应', () => {
    eq(speed.decodeChunked(Buffer.from('4\r\nWiki\r\n5\r\npedia\r\n0\r\n\r\n')).toString(), 'Wikipedia')
  })
  await test('summarizeLatency 计算平均延迟与相邻抖动', () => {
    eq(speed.summarizeLatency([10, 12, 11]), { latencyMs: 11, jitterMs: 1.5 })
    eq(speed.summarizeLatency([]), { latencyMs: null, jitterMs: null })
  })
  await test('测速历史落盘、倒序追加、最多保留 30 条', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imr-speed-'))
    try {
      for (let i = 0; i < 34; i++) speed.appendSpeedHistory(dir, { ts: i, via: 'direct', latencyMs: i })
      const list = speed.loadSpeedHistory(dir)
      eq(list.length, 30)
      eq(list[0].ts, 33)
      eq(list[29].ts, 4)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  console.log('\n== B. 测速端到端（真实 HTTP + CONNECT 代理）==')
  const target = makeTargetServer()
  const targetPort = await listen(target)
  const proxy = makeConnectProxy()
  const proxyPort = await listen(proxy)
  const baseUrl = 'http://127.0.0.1:' + targetPort
  await test('直连测速：延迟/抖动/下载/上传/出口信息与阶段事件', async () => {
    const phases = []
    const r = await speed.runSpeedtest({ baseUrl, proxyPort: 0, downBytes: 1_000_000, upBytes: 400_000, streams: 2, latencySamples: 3, timeoutMs: 5000, onPhase: (p) => phases.push(p) })
    ok(!r.error, '意外错误: ' + r.error)
    eq(r.via, 'direct')
    ok(r.samples.length === 3, 'samples=' + r.samples.length)
    ok(r.latencyMs != null && r.latencyMs >= 0, 'latency=' + r.latencyMs)
    ok(r.jitterMs != null && r.jitterMs >= 0, 'jitter=' + r.jitterMs)
    eq(r.downBytes, 1_000_000)
    eq(r.upBytes, 400_000)
    ok(r.downMbps > 0 && r.upMbps > 0, 'speed=' + r.downMbps + '/' + r.upMbps)
    eq(r.ip, '203.0.113.7')
    eq(r.colo, 'HKG')
    const names = phases.map((p) => p.phase)
    ok(names.includes('latency') && names.includes('download') && names.includes('upload') && names.includes('done'), '阶段缺失: ' + names.join(','))
    ok(phases.some((p) => p.phase === 'download' && p.progress === 1), '下载进度未到达 100%')
    ok(phases.some((p) => p.phase === 'upload' && p.progress === 1), '上传进度未到达 100%')
  })
  await test('慢速链路窗口结算：固定包未下完也不超时失败，按已传输字节返回吞吐', async () => {
    const slow = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1')
      if (u.pathname === '/__down') {
        const n = Math.max(0, Math.min(1_000_000, Number(u.searchParams.get('bytes') || 0)))
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': n })
        if (n === 0) { res.end(); return }
        let sent = 0
        const timer = setInterval(() => {
          if (res.destroyed) { clearInterval(timer); return }
          const chunk = Buffer.alloc(Math.min(4096, n - sent), 0x78)
          sent += chunk.length
          res.write(chunk)
          if (sent >= n) { clearInterval(timer); res.end() }
        }, 40)
        res.on('close', () => clearInterval(timer))
        return
      }
      if (u.pathname === '/__up') {
        req.resume(); req.on('end', () => { res.writeHead(200, { 'content-length': 2 }); res.end('ok') }); return
      }
      res.writeHead(404, { 'content-length': 0 }); res.end()
    })
    const port = await listen(slow)
    try {
      const r = await speed.runSpeedtest({ baseUrl: 'http://127.0.0.1:' + port, proxyPort: 0, downBytes: 600_000, upBytes: 60_000, streams: 1, latencySamples: 1, windowMs: 500, timeoutMs: 2000 })
      ok(!r.error, '慢速链路不应报错: ' + r.error)
      ok(r.downBytes > 0 && r.downBytes < 600_000, '下载应为窗口内部分字节: ' + r.downBytes)
      ok(r.downMbps > 0, '部分下载仍应给出可用吞吐')
      ok(r.upBytes > 0 && r.upMbps > 0, '上传应完成并给出吞吐')
    } finally { await closeServer(slow) }
  })
  await test('经 HTTP 代理 (CONNECT 隧道) 测速：via=proxy 且数据完整', async () => {
    const r = await speed.runSpeedtest({ baseUrl, proxyHost: '127.0.0.1', proxyPort, downBytes: 500_000, upBytes: 200_000, streams: 2, latencySamples: 2, timeoutMs: 5000 })
    ok(!r.error, '意外错误: ' + r.error)
    eq(r.via, 'proxy')
    eq(r.downBytes, 500_000)
    eq(r.upBytes, 200_000)
    ok(r.downMbps > 0 && r.upMbps > 0, '代理测速吞吐为 0')
    eq(r.ip, '203.0.113.7')
  })
  await test('代理不可达时优雅返回错误而不抛出异常', async () => {
    const r = await speed.runSpeedtest({ baseUrl, proxyPort: 1, downBytes: 2048, upBytes: 2048, streams: 1, latencySamples: 1, timeoutMs: 1200 })
    ok(!!r.error, '应返回错误信息')
    ok(r.latencyMs == null, '不应有延迟值')
  })

  console.log('\n== C. 进程级流量解析（nettop 两帧差值）==')
  await test('parseNettopSamples 按进程聚合并计算速率，新进程无基线不计速率', () => {
    const sample = [
      ',bytes_in,bytes_out,',
      'Safari.100,1000,2000,',
      'Safari.101,0,0,',
      'Electron.200,5000,1000,',
      '',
      ',bytes_in,bytes_out,',
      'Safari.100,3000,5000,',
      'Safari.101,1000,500,',
      'Electron.200,9000,3000,',
      'NewApp.300,1900,1900,'
    ].join('\n')
    const s = netmon.parseNettopSamples(sample, 1000)
    ok(s.ok, '解析失败')
    eq(s.processes.length, 2)
    eq(s.processes[0].name, 'Safari')
    eq(s.processes[0].downRate, 3000)
    eq(s.processes[0].upRate, 3500)
    eq(s.processes[0].pids.sort(), [100, 101])
    const electron = s.processes.find((p) => p.name === 'Electron')
    ok(!!electron, 'Electron 被漏掉')
    eq(electron.downRate, 4000)
    eq(electron.upRate, 2000)
    eq(s.totalDownRate, 7000)
    eq(s.totalUpRate, 5500)
  })
  await test('parseNettopSamples 空/异常输出返回 ok=false 且不抛错', () => {
    const s = netmon.parseNettopSamples('garbage', 1000)
    eq(s.ok, false)
    ok(s.processes.length === 0, '异常输出不应有进程')
  })
  await test('sampleProcessNet 真机 nettop 采样可用', async () => {
    if (process.platform !== 'darwin') return
    const s = await netmon.sampleProcessNet(1)
    ok(s.available, 'nettop 不可用')
    ok(s.ok, 'nettop 采样失败: ' + s.error)
    eq(s.intervalMs, 1000)
    ok(Array.isArray(s.processes), 'processes 非数组')
    ok(s.totalDownRate >= 0 && s.totalUpRate >= 0, '速率为负')
  })

  console.log('\n== D. MITM Inspector 2.0：HAR / cURL / 重放 ==')
  const now = Date.parse('2026-12-23T08:00:00.000Z')
  const REC1 = {
    id: 1, ts: now, method: 'POST', url: 'https://api.example.com/v1/items?q=hello%20world&page=2', host: 'api.example.com', status: 201,
    reqHeaders: { Host: 'api.example.com', 'Content-Type': 'application/json', 'Content-Length': '15', 'X-Test': 'abc', Authorization: "Bearer a'b" },
    respHeaders: { 'Content-Type': 'application/json', Location: 'https://api.example.com/v1/items/1' },
    reqBody: '{"name":"小明"}', respBody: '{"id":1,"ok":true}', reqBytes: 22, respBytes: 18, ms: 42
  }
  const REC2 = { id: 2, ts: now + 1000, method: 'GET', url: 'https://cdn.example.com/a.js', host: 'cdn.example.com', status: 200, reqHeaders: {}, respHeaders: { 'Content-Type': 'application/javascript' }, reqBody: '', respBody: 'console.log(1)', reqBytes: 0, respBytes: 14, ms: 8 }
  await test('buildHar 输出 HAR 1.2 结构（query/postData/content/timings）', () => {
    const har = inspector.buildHar([REC1, REC2], '1.2.0', now)
    eq(har.log.version, '1.2')
    eq(har.log.creator.name, 'iMrocket')
    eq(har.log.creator.version, '1.2.0')
    eq(har.log.entries.length, 2)
    const e = har.log.entries[0]
    eq(e.request.method, 'POST')
    eq(e.request.queryString, [{ name: 'q', value: 'hello world' }, { name: 'page', value: '2' }])
    eq(e.request.postData.text, '{"name":"小明"}')
    eq(e.request.postData.mimeType, 'application/json')
    ok(e.request.headers.some((h) => h.name === 'X-Test' && h.value === 'abc'), '请求头缺失')
    eq(e.response.status, 201)
    eq(e.response.content.text, '{"id":1,"ok":true}')
    eq(e.response.content.mimeType, 'application/json')
    eq(e.response.redirectURL, 'https://api.example.com/v1/items/1')
    eq(e.timings.wait, 42)
    eq(e.startedDateTime, '2026-12-23T08:00:00.000Z')
    // 可 JSON 序列化（导出文件）
    ok(JSON.stringify(har).includes('"log"'), 'HAR 不可序列化')
  })
  await test('buildCurlCommand 正确转义并跳过逐跳头', () => {
    const cmd = inspector.buildCurlCommand(REC1)
    ok(cmd.startsWith("curl 'https://api.example.com/v1/items?q=hello%20world&page=2'"), 'URL 部分错误: ' + cmd)
    ok(cmd.includes("-X 'POST'"), '缺少 -X POST')
    ok(cmd.includes("-H 'Authorization: Bearer a'\\''b'"), '单引号未转义: ' + cmd)
    ok(cmd.includes("-H 'X-Test: abc'"), '缺少 X-Test')
    ok(!cmd.includes('Content-Length'), '不应包含 Content-Length')
    ok(!cmd.includes("Host:"), '不应包含 Host')
    ok(cmd.includes("--data-raw '{\"name\":\"小明\"}'"), '请求体未包含')
  })
  await test('replayRecord 直连重放本地 HTTP：方法/头/正文/状态码/响应体', async () => {
    const rec = { ...REC2, url: 'http://127.0.0.1:' + targetPort + '/echo?x=1', method: 'POST', reqHeaders: { 'Content-Type': 'text/plain', 'X-Test': 'abc', Host: '127.0.0.1', 'Content-Length': '5', 'Accept-Encoding': 'gzip' }, reqBody: 'hello' }
    const r = await inspector.replayRecord(rec, { proxyPort: 0, timeoutMs: 5000 })
    ok(r.ok, '重放失败: ' + r.error)
    eq(r.status, 201)
    ok(r.ms >= 0, 'ms 无效')
    ok(String(r.headers['content-type'] || '').includes('application/json'), '响应头未解析')
    const j = JSON.parse(r.body)
    eq(j.method, 'POST')
    eq(j.header, 'abc')
    eq(j.body, 'hello')
    eq(j.url, '/echo?x=1')
  })
  await test('replayRecord 经本地 HTTP 代理端口重放成功', async () => {
    const rec = { ...REC2, url: 'http://127.0.0.1:' + targetPort + '/echo', method: 'GET', reqHeaders: {} }
    const r = await inspector.replayRecord(rec, { proxyPort, timeoutMs: 5000 })
    ok(r.ok, '代理重放失败: ' + r.error)
    eq(r.status, 201)
    eq(JSON.parse(r.body).method, 'GET')
  })
  await closeServer(proxy)
  await closeServer(target)

  console.log('\n== E. 全局 TLS 指纹映射 ==')
  await test('normalizeTlsFingerprint 白名单校验', () => {
    eq(fpMod.normalizeTlsFingerprint('Chrome'), 'chrome')
    eq(fpMod.normalizeTlsFingerprint('safari'), 'safari')
    eq(fpMod.normalizeTlsFingerprint('invalid-fp'), '')
    eq(fpMod.normalizeTlsFingerprint(''), '')
  })
  const NODES = [
    { name: 'VLESS-NO-FP', type: 'vless', server: 'v.example.com', port: 443, uuid: '11111111-1111-1111-1111-111111111111', tls: true, servername: 'v.example.com' },
    { name: 'VLESS-OWN-FP', type: 'vless', server: 'v2.example.com', port: 443, uuid: '11111111-1111-1111-1111-111111111111', tls: true, servername: 'v2.example.com', 'client-fingerprint': 'safari' },
    { name: 'SS-NO-TLS', type: 'ss', server: 's.example.com', port: 8388, cipher: 'aes-256-gcm', password: 'pw' }
  ]
  const BASE_SETTINGS = {
    mode: 'rule', mixedPort: 7897, controllerPort: 9090, autoRename: false, dns: {}, simpleMode: false,
    scenes: [{ id: 'daily', name: '日常', mode: 'rule', rules: [] }], currentScene: 'daily', customRules: []
  }
  await test('mihomo buildConfig 回填未指定节点 client-fingerprint 且不写已移除的 global 字段', () => {
    const cfg = yaml.load(sub.buildConfig(JSON.parse(JSON.stringify(NODES)), [], { ...BASE_SETTINGS, tlsFingerprint: 'firefox' }))
    ok(!('global-client-fingerprint' in cfg), 'mihomo 已移除 global-client-fingerprint，不应写入')
    eq(cfg.proxies.find((p) => p.name === 'VLESS-NO-FP')['client-fingerprint'], 'firefox')
    eq(cfg.proxies.find((p) => p.name === 'VLESS-OWN-FP')['client-fingerprint'], 'safari')
  })
  await test('mihomo buildConfig 空/非法指纹不写字段', () => {
    const a = yaml.load(sub.buildConfig(JSON.parse(JSON.stringify(NODES)), [], { ...BASE_SETTINGS }))
    ok(!('global-client-fingerprint' in a), '默认不应写已移除字段')
    ok(!a.proxies.find((p) => p.name === 'VLESS-NO-FP')['client-fingerprint'], '节点不应被回填')
    const b = yaml.load(sub.buildConfig(JSON.parse(JSON.stringify(NODES)), [], { ...BASE_SETTINGS, tlsFingerprint: 'hacker' }))
    ok(!('global-client-fingerprint' in b), '非法指纹不应写入')
    ok(!b.proxies.find((p) => p.name === 'VLESS-NO-FP')['client-fingerprint'], '非法指纹不应回填节点')
  })
  await test('sing-box buildSingboxConfig 回填 utls，同时保留节点自有指纹', () => {
    const out = sub.buildSingboxConfig(JSON.parse(JSON.stringify(NODES)), [], { ...BASE_SETTINGS, tlsFingerprint: 'edge' }, [])
    const cfg = JSON.parse(out.config)
    const n1 = cfg.outbounds.find((o) => o.tag === 'VLESS-NO-FP')
    const n2 = cfg.outbounds.find((o) => o.tag === 'VLESS-OWN-FP')
    eq(n1.tls.utls, { enabled: true, fingerprint: 'edge' })
    eq(n2.tls.utls, { enabled: true, fingerprint: 'safari' })
  })

  console.log('\n== F. 接线门禁（静态）==')
  await test('main 注册 v1.2 IPC / 修复 CA 导出文件名 / preload 暴露 API', () => {
    const main = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
    for (const k of ["mitm:exportHar", "mitm:copyCurl", "mitm:replay", "speed:run", "speed:history", "speed:clearHistory", "netmon:sample"]) {
      ok(main.includes("ipcMain.handle('" + k + "'"), '缺 IPC ' + k)
    }
    ok(main.includes("imrocket-mitm-ca.pem"), 'CA 导出仍用旧文件名')
    ok(!main.includes("xiaohuojian-mitm-ca.pem"), 'CA 导出文件名含旧品牌')
    const pre = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8')
    for (const k of ['mitmExportHar', 'mitmCopyCurl', 'mitmReplay', 'speedRun', 'speedHistory', 'speedClearHistory', 'onSpeed', 'netmonSample']) {
      ok(pre.includes(k + ':'), 'preload 缺 ' + k)
    }
    const env = fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8')
    ok(env.includes('netmonSample') && env.includes('mitmExportHar') && env.includes('speedRun'), 'env.d.ts 缺声明')
  })
  await test('UI 路由与入口接线（NetmonView / DataView 测速 / MitmView 工具栏 / Settings 指纹）', () => {
    const app = fs.readFileSync(path.join(base, 'src/renderer/src/App.vue'), 'utf-8')
    ok(app.includes("import('./views/NetmonView.vue')") && app.includes("S.page === 'netmon'"), 'App.vue 未接入 NetmonView')
    const data = fs.readFileSync(path.join(base, 'src/renderer/src/views/DataView.vue'), 'utf-8')
    ok(data.includes('专业测速') && data.includes("go('netmon')") && data.includes('window.api.speedRun'), 'DataView 未接入测速/进程流量')
    const mitm = fs.readFileSync(path.join(base, 'src/renderer/src/views/MitmView.vue'), 'utf-8')
    ok(mitm.includes('mitmExportHar') && mitm.includes('mitmCopyCurl') && mitm.includes('mitmReplay') && mitm.includes('搜索 URL'), 'MitmView 缺少 Inspector 工具')
    const set = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')
    ok(set.includes('全局 TLS 指纹') && set.includes('setTlsFingerprint') && set.includes('randomized'), 'SettingsView 缺少全局指纹')
    const store = fs.readFileSync(path.join(base, 'src/main/store.ts'), 'utf-8')
    ok(store.includes('tlsFingerprint'), 'store 缺 tlsFingerprint 默认值')
  })
  await test('底栏随滚动收缩为「主页」按钮（X / Instagram 式交互）', () => {
    const app = fs.readFileSync(path.join(base, 'src/renderer/src/App.vue'), 'utf-8')
    ok(app.includes('tabbarCollapsed') && app.includes('onScreenScroll') && app.includes('expandTabbar'), 'App.vue 缺收缩状态/滚动监听/展开函数')
    ok(app.includes("addEventListener('scroll', onScreenScroll, { passive: true })"), '未绑定滚动监听')
    ok(app.includes('scrollDirAccum > 28') && app.includes('scrollDirAccum < -14'), '缺少方向阈值判断（误触/抖动保护）')
    ok(app.includes(':class="{ collapsed: tabbarCollapsed }"'), 'tabbar 未绑定 collapsed 类')
    ok(app.includes(':inert="tabbarCollapsed"'), '收缩态底栏未 inert（键盘/辅助技术不可达）')
    ok(app.includes('class="tabbar-home-fab"') && app.includes('@click="expandTabbar"'), '缺收缩后的主页按钮/点击展开')
    ok(app.includes('class="tab-fab"') || app.includes('name="tab-fab"'), '缺 Transition 动画')
    ok(app.includes('resetTabbarScrollState(el)'), '切页未重置底栏状态')
    const css = fs.readFileSync(path.join(base, 'src/renderer/src/style.css'), 'utf-8')
    ok(/\.tabbar\.collapsed\s*\{[^}]*translateY\(calc\(100% \+ \d+px\)\)/s.test(css), '缺 .tabbar.collapsed 下滑隐藏样式')
    ok(/\.tabbar-home-fab\s*\{[^}]*border-radius:\s*26px/s.test(css), '缺主页按钮样式')
    ok(css.includes('.app-shell.wide .tabbar-home-fab { display: none !important; }'), '宽屏未隐藏主页按钮')
  })

  console.log('\nPASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
})().catch((e) => { console.error('测试异常: ' + (e && e.stack || e)); process.exit(1) })