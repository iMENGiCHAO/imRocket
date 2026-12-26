'use strict'
/**
 * v1.7.4 免费节点池隔离真机端到端验收（不碰线上代理与内核）
 * - 本地 HTTP 服务器提供「免费源」（一批可连接与一批不可连接的节点）与测试目标服务
 * - 拉起隔离原生壳 + 真 mihomo（独立端口 + 假 networksetup）
 * - 跑 worker free-pool 带延迟过滤：验证测活过滤是否真正过滤掉死节点
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const net = require('node:net')
const { spawn, execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const APP = process.env.IMROCKET_APP_PATH || path.join(ROOT, 'dist', 'mac-universal', 'iMrocket.app')
const BIN = path.join(APP, 'Contents', 'MacOS', 'iMrocketNative')
const RES = path.join(APP, 'Contents', 'Resources')
const STUDIO_BIN = path.join(APP, 'Contents', 'Helpers', 'iMrocketStudio.app', 'Contents', 'MacOS', 'iMrocket')

let pass = 0, fail = 0
function ok(cond, label, detail = '') {
  if (cond) { pass++; console.log('  PASS ' + label + (detail ? ' — ' + detail : '')) }
  else { fail++; console.log('  FAIL ' + label + (detail ? ' — ' + detail : '')) }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)) })
  })
}
function sockReq(sock, method, p, form = null, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const body = form ? new URLSearchParams(form).toString() : ''
    const headers = { Host: 'localhost', Connection: 'close' }
    if (body) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; headers['Content-Length'] = Buffer.byteLength(body) }
    const req = http.request({ socketPath: sock, method, path: p, headers }, (res) => {
      const chunks = []
      res.on('data', c => chunks.push(Buffer.from(c)))
      res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }) } catch { resolve({ status: res.statusCode, json: null }) } })
    })
    req.on('error', (e) => resolve({ status: 0, json: null }))
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')))
    if (body) req.write(body)
    req.end()
  })
}
const { execFile } = require('node:child_process')
function runWorker(env, args) {
  return new Promise((resolve, reject) => {
    execFile(STUDIO_BIN, ['-r', path.join(RES, 'bin/imrocket-worker-preload.cjs'), path.join(RES, 'bin/imrocket-worker.cjs'), ...args], { env: { ...env, ELECTRON_RUN_AS_NODE: '1', IMROCKET_ALLOW_LOCAL_FREE_SOURCES: '1' }, encoding: 'utf8', timeout: 240000 }, (err, stdout) => {
      const line = String(stdout || '').split('\n').filter(l => l.startsWith('__WORKER_JSON__')).pop()
      if (line) return resolve(JSON.parse(line.slice('__WORKER_JSON__'.length)))
      reject(err || new Error('no worker json'))
    })
  })
}

async function main() {
  console.log('== 免费节点池隔离真机端到端验收 ==')
  const realProxyBefore = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8' })
  const base = fs.mkdtempSync('/tmp/fpiso-')
  const ud = path.join(base, 'ud')
  const sockDir = path.join(base, 's')
  const sock = path.join(sockDir, 'c.sock')
  const nsDir = path.join(base, 'ns')
  const nsBin = path.join(base, 'fake-ns')
  fs.mkdirSync(ud, { recursive: true }); fs.mkdirSync(sockDir, { recursive: true }); fs.mkdirSync(nsDir, { recursive: true })
  fs.writeFileSync(path.join(nsDir, 'services'), 'Wi-Fi\nEthernet\n')
  execFileSync('/usr/bin/clang', ['-O2', path.join(ROOT, 'tests/fixtures/fake-networksetup.c'), '-o', nsBin], { stdio: 'pipe' })

  // 本地目标 HTTP 服务（直连可达 → 延迟测试成功）
  const localTarget = http.createServer((_req, res) => { res.writeHead(204); res.end() })
  const targetPort = await freePort()
  await new Promise(r => localTarget.listen(targetPort, '0.0.0.0', r))

  // 死节点端口（关闭状态）：连一个确定空闲又无人监听的端口
  const deadPort = await freePort()
  // 直接构造 HTTP 类型代理节点（mihomo type=http）：活节点指向本地目标，死节点指向未监听端口
  const proxyPorts = []
  const miniProxies = []
  for (let k = 0; k < 4; k++) {
    const ps = http.createServer((q, r) => { const u = new URL(q.url); const p = http.request({ host: u.hostname, port: Number(u.port) || 80, path: u.pathname, method: q.method }, pr => { r.writeHead(pr.statusCode, pr.headers); pr.pipe(r) }); p.on('error', () => r.destroy()); p.end() })
    ps.on('connect', (q, c) => { const [h2, pt] = q.url.split(':'); c.on('error', () => {}); const u = net.connect(+pt, h2, () => { c.write('HTTP/1.1 200 Connection Established\r\n\r\n'); u.pipe(c); c.pipe(u) }); u.on('error', () => c.destroy()) })
    const p = await new Promise(r => ps.listen(0, '127.0.0.1', () => r(ps.address().port)));
    miniProxies.push(ps); proxyPorts.push(p)
  }
  const goodNodes = proxyPorts.map((p, i) => ({ name: 'FREE-GOOD-' + (i + 1), type: 'http', server: '127.0.0.1', port: p }))
  const deadNodes = Array.from({ length: 6 }, (_, i) => ({ name: 'FREE-DEAD-' + (i + 1), type: 'http', server: '192.0.2.' + (i + 1), port: deadPort }))
  const sourceContent = JSON.stringify({ proxies: [...goodNodes, ...deadNodes] })
  const srcSrv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end(req.url.includes('/broken') ? 'not a subscription at all' : sourceContent)
  })
  const srcPort = await freePort()
  await new Promise(r => srcSrv.listen(srcPort, '127.0.0.1', r))

  const [mixedPort, controllerPort] = [await freePort(), await freePort()]
  fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({
    mixedPort, controllerPort, kernel: 'mihomo', mode: 'rule', sysProxyOn: false,
    autoUpdateMin: 0, menubarEnabled: false, tun: { enable: false },
    delayTestUrl: 'http://127.0.0.1:' + targetPort + '/',
    delayTestTimeout: 3,
    freePool: { sources: [{ id: 'localgood', name: 'localgood', url: 'http://127.0.0.1:' + srcPort + '/ok', enabled: true }], maxDelayMs: 0 }
  }, null, 2), { mode: 0o600 })
  fs.writeFileSync(path.join(ud, 'subscriptions.json'), '[]', { mode: 0o600 })

  const env = {
    ...process.env,
    IMROCKET_USER_DATA: ud, IMROCKET_SOCKET: sock, IMROCKET_HELPER_SOCKET: path.join(sockDir, 'helper.sock'),
    IMROCKET_NETWORKSETUP: nsBin, FAKE_NS_DIR: nsDir, IMROCKET_RESOURCES_DIR: RES,
    IMROCKET_STUDIO_BIN: STUDIO_BIN, IMROCKET_WORKER_ELECTRON: STUDIO_BIN,
    // 让本地假源直连可达（避免被外网代理影响）
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
    IMROCKET_ALLOW_LOCAL_FREE_SOURCES: '1'
  }
  delete env.ELECTRON_RUN_AS_NODE

  let child = null
  try {
    child = spawn(BIN, [], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    const up = await (async () => {
      for (let i = 0; i < 45; i++) { const r = await sockReq(sock, 'GET', '/ping', null, 2000); if (r.status === 200) return true; await sleep(800) }
      return false
    })()
    ok(up, '隔离原生壳控制 Socket 就绪')

    // 不连接内核时：free-pool 基础采集（不开启测活）应成功且写入订阅
    const w1 = await runWorker(env, ['free-pool', '--max-delay', '0', '--core-running', '0'])
    ok(w1 && w1.ok === true && w1.count === 10, 'worker free-pool 基础采集写入 10 个节点', JSON.stringify(w1))
    const subsAfter1 = JSON.parse(fs.readFileSync(path.join(ud, 'subscriptions.json'), 'utf8'))
    const fp1 = subsAfter1.find(s => s.id === 'free-pool')
    ok(!!fp1 && fp1.nodeCount === 10, 'free-pool 订阅落盘 nodeCount=10', fp1 && 'nodeCount=' + fp1.nodeCount)
    // 名字带「免费·」前缀
    const cfgText1 = fs.readFileSync(path.join(ud, 'config.yaml'), 'utf8')
    ok(cfgText1.includes('免费·FREE-GOOD-1'), '配置包含带「免费·」前缀的免费节点')

    // 拉起内核（先通过 /on，无有效节点时先改基础订阅或直接连）
    const onRes = await sockReq(sock, 'POST', '/on', null, 120000)
    ok(onRes.status === 200 && onRes.json && onRes.json.ok !== false, '原生壳 /on 拉起真内核', JSON.stringify(onRes.json || onRes.status))

    // 关键验证：开启延迟过滤（max-delay 8000，只应留下能连上本地目标的 4 个 FREE-GOOD-*，6 个 FREE-DEAD-* 应被过滤）
    const w2 = await runWorker(env, ['free-pool', '--max-delay', '8000', '--core-running', '1'])
    console.log('  [worker free-pool probe result] ' + JSON.stringify(w2))
    ok(w2 && w2.ok === true, '带延迟过滤的 worker free-pool 执行成功', w2 && JSON.stringify(w2.sources))
    ok(w2 && w2.probed > 0, '测活探测真实执行（probed > 0）', 'probed=' + (w2 && w2.probed))
    ok(w2 && w2.count === 4, '测活过滤后只保留 4 个活节点（6 个死节点被过滤）', 'count=' + (w2 && w2.count))
    const subsAfter2 = JSON.parse(fs.readFileSync(path.join(ud, 'subscriptions.json'), 'utf8'))
    const fp2 = subsAfter2.find(s => s.id === 'free-pool')
    const names2 = fp2 ? JSON.parse(fp2.content).proxies.map(p => p.name) : []
    ok(names2.length > 0 && names2.every(n => n.includes('FREE-GOOD-')), '落盘节点全是活节点', names2.join(','))

    // 隔离自测：坏源不影响好源
    fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({
      ...JSON.parse(fs.readFileSync(path.join(ud, 'settings.json'), 'utf8')),
      freePool: { sources: [
        { id: 'broken', name: 'broken', url: 'http://127.0.0.1:' + srcPort + '/broken', enabled: false },
        { id: 'localgood', name: 'localgood', url: 'http://127.0.0.1:' + srcPort + '/ok', enabled: true },
        { id: 'disabledGood', name: 'disabledGood', url: 'http://127.0.0.1:' + srcPort + '/ok2', enabled: false }
      ] }
    }, null, 2))
    // 换一个启用一个禁用
    const w3 = await runWorker(env, ['free-pool', '--max-delay', '0', '--core-running', '0'])
    ok(w3 && w3.sources.length === 1, '禁用的源被跳过（只请求启用的源）', JSON.stringify(w3 && w3.sources.map(s => s.id)))
  } finally {
    try { await sockReq(sock, 'POST', '/off', null, 20000) } catch {}
    if (child) { try { child.kill('SIGTERM') } catch {} }
    await sleep(2000)
    try { if (child && child.exitCode === null) child.kill('SIGKILL') } catch {}
    try { localTarget.close() } catch {}
    for (const mp of miniProxies) { try { mp.close() } catch {} }
    try { srcSrv.close() } catch {}
    // 兜底清理：杀掉所有属于本隔离目录的内核进程，不留孤儿
    try { execFileSync('/usr/bin/pkill', ['-9', '-f', '-d ' + ud], { stdio: 'ignore' }) } catch {}
    if (pass === 0 || process.env.KEEP_BASE === '1') console.log('KEPT BASE', base); else { try { fs.rmSync(base, { recursive: true, force: true }) } catch {} }
  }
  const realProxyAfter = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8' })
  ok(realProxyBefore === realProxyAfter, '真实系统代理 scutil 前后完全未变')
  console.log('\nFREE_POOL_E2E pass=' + pass + ' fail=' + fail)
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error('FATAL', e); process.exit(1) })
