/* v1.5.0 自愈工作流 / 节点体检 / 控制面加固 / iMrocket Link 局域网 HTTPS / HIG 精修门禁 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const https = require('node:https')
const { spawn } = require('node:child_process')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8')).version
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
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
  const fn = require('node:vm').runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const control = loadBundle('src/main/control-server.ts')
const workflow = loadBundle('src/main/agent-workflow.ts')
const remote = loadBundle('src/main/remote-link.ts')
const read = (rel) => fs.readFileSync(path.join(base, rel), 'utf-8')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-v140-'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })

function stubDeps(over = {}) {
  const calls = []
  const deps = Object.assign({
    getStatus: async () => ({ coreRunning: true, mode: 'rule', node: '日本 03', nodePath: ['PROXY', 'AUTO', '日本 03'], sysProxyOn: true, sysProxyActive: true, tunEnabled: false, tunActive: false, exitIp: '203.0.113.8', version: '1.5.0' }),
    on: async () => { calls.push('on'); return { ok: true, message: '已开启连接' } },
    off: async () => { calls.push('off'); return { ok: true, message: '已断开连接' } },
    setMode: async (m) => { calls.push('mode:' + m); return { ok: true, message: '模式已切换：' + m } },
    selectNode: async (n) => { calls.push('node:' + n); return { ok: true, message: '已切换：' + n } },
    getNodes: async () => ({ nodes: ['日本 03', '新加坡 02'], current: 'AUTO', currentNode: '日本 03', group: 'PROXY' }),
    show: async () => ({ ok: true, message: '已唤起主窗口' }),
    testDelay: async (n) => { calls.push('delay:' + n); return { ok: true, name: n, delay: 88 } },
    pickFastest: async () => { calls.push('best'); return { ok: true, name: '新加坡 02', delay: 42 } },
    nodeHealth: async () => { calls.push('health'); return { ok: true, tested: 20, alive: 18, dead: 2, current: '日本 03', currentDelay: 88, fastest: { name: '新加坡 02', delay: 42 }, top: [{ name: '新加坡 02', delay: 42 }] } },
    autoHeal: async () => { calls.push('autoheal'); return { ok: true, repaired: true, changed: true, summary: '已自动切换到可用节点', steps: [{ action: 'pick_fastest', ok: true, detail: 'ok' }], before: {}, after: {}, remaining: [], durationMs: 5 } },
    getGuard: async () => { calls.push('guard'); return { running: true, ticks: 12, coreRestarts: 1, nodeSwitches: 2, proxyRestores: 1, lastCheckAt: 123, lastAction: 'auto-pick-x', lastError: null } }
  }, over)
  deps.calls = calls
  return deps
}

function unixRequest(sock, method, p, body = '') {
  return new Promise((resolve, reject) => {
    const rq = http.request({ socketPath: sock, path: p, method, headers: body ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } : {} }, (rs) => {
      let text = ''
      rs.on('data', (c) => { text += c })
      rs.on('end', () => resolve({ status: rs.statusCode, text }))
    })
    rq.on('error', reject)
    rq.end(body)
  })
}

function httpsRequest(port, method, p, token, body = '') {
  return new Promise((resolve, reject) => {
    const headers = { 'Content-Length': Buffer.byteLength(body) }
    if (token) headers.Authorization = 'Bearer ' + token
    if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded'
    const rq = https.request({ host: '127.0.0.1', port, path: p, method, headers, rejectUnauthorized: false }, (rs) => {
      let text = ''
      rs.on('data', (c) => { text += c })
      rs.on('end', () => resolve({ status: rs.statusCode, text }))
    })
    rq.on('error', reject)
    rq.end(body)
  })
}

function spawnMcp(env) {
  const cp = spawn(process.execPath, [path.join(base, 'resources/bin/imrocket-mcp.cjs')], { cwd: base, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
  let buf = ''
  const queue = []
  const waiters = []
  cp.stdout.on('data', (d) => {
    buf += d
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1)
      if (!line) continue
      let msg; try { msg = JSON.parse(line) } catch { continue }
      const w = waiters.shift()
      if (w) w(msg); else queue.push(msg)
    }
  })
  let id = 0
  return {
    call(method, params) {
      const obj = { jsonrpc: '2.0', id: ++id, method, params }
      cp.stdin.write(JSON.stringify(obj) + '\n')
      return new Promise((resolve, reject) => {
        if (queue.length) return resolve(queue.shift())
        const t = setTimeout(() => reject(new Error('mcp timeout ' + method)), 8000)
        waiters.push((m) => { clearTimeout(t); resolve(m) })
      })
    },
    close() { try { cp.stdin.end() } catch {}; try { cp.kill() } catch {} }
  }
}

async function main() {
  console.log('\n== A. 控制通道 v1.4 新端点与安全加固 ==')
  await test('parseControlRequest 识别 health / autoheal / guard（guard 仅 GET）', () => {
    eq(control.parseControlRequest('GET', '/health').action, 'health')
    eq(control.parseControlRequest('POST', '/autoheal').action, 'autoheal')
    eq(control.parseControlRequest('GET', '/guard').action, 'guard')
    eq(control.parseControlRequest('POST', '/guard').action, 'unknown')
    eq(control.parseControlRequest('GET', '/health?limit=5').action, 'health')
    ok(control.parseControlRequest('GET', '/health').method === 'GET')
  })

  await test('handleControlRequest 转发 health / autoheal / guard，缺依赖返回 501', async () => {
    const deps = stubDeps()
    const h = await control.handleControlRequest(control.parseControlRequest('GET', '/health'), deps)
    ok(h.status === 200 && h.body.ok === true && h.body.alive === 18 && h.body.fastest.name === '新加坡 02')
    const a = await control.handleControlRequest(control.parseControlRequest('POST', '/autoheal'), deps)
    ok(a.status === 200 && a.body.ok === true && a.body.repaired === true && Array.isArray(a.body.steps))
    const g = await control.handleControlRequest(control.parseControlRequest('GET', '/guard'), deps)
    ok(g.status === 200 && g.body.ok === true && g.body.ticks === 12 && g.body.nodeSwitches === 2)
    // 自愈“没修好”时也应 HTTP 200，由 repaired 字段表达，避免 AI 误判为工具调用失败
    const bad = stubDeps({ autoHeal: async () => ({ ok: true, repaired: false, changed: false, summary: '内核未能启动', steps: [], remaining: ['内核未运行'] }) })
    const a2 = await control.handleControlRequest(control.parseControlRequest('POST', '/autoheal'), bad)
    ok(a2.status === 200 && a2.body.ok === true && a2.body.repaired === false && a2.body.remaining.length === 1)
    const minimal = { getStatus: deps.getStatus, on: deps.on, off: deps.off, setMode: deps.setMode, selectNode: deps.selectNode }
    eq((await control.handleControlRequest(control.parseControlRequest('GET', '/health'), minimal)).status, 501)
    eq((await control.handleControlRequest(control.parseControlRequest('GET', '/guard'), minimal)).status, 501)
  })

  await test('Unix Socket 目录 0700，超大请求体返回 413 且服务不崩', async () => {
    const dir = path.join(tmp, 'ctl')
    const sock = path.join(dir, 'imr.sock')
    const srv = control.startControlServer(sock, stubDeps())
    await new Promise((r) => srv.once('listening', r))
    const mode = fs.statSync(dir).mode & 0o777
    eq(mode, 0o700, 'socket dir mode')
    const big = 'x=' + 'a'.repeat(70 * 1024)
    const r413 = await unixRequest(sock, 'POST', '/mode', big)
    eq(r413.status, 413)
    const alive = await unixRequest(sock, 'GET', '/status')
    ok(alive.status === 200 && JSON.parse(alive.text).ok === true)
    await new Promise((r) => srv.close(r))
  })

  console.log('\n== B. AI 一键自愈工作流 ==')
  await test('直连模式保持不动', async () => {
    const calls = []
    const deps = {
      getStatus: async () => ({ coreRunning: false, mode: 'direct' }),
      connect: async () => { calls.push('connect'); return { ok: true } },
      disconnect: async () => { calls.push('disconnect'); return { ok: true } },
      pickFastest: async () => { calls.push('best'); return { ok: true, name: 'x' } },
      testDelay: async () => { calls.push('delay'); return { ok: true, delay: 10 } }
    }
    const r = await workflow.runAutoHeal(deps)
    ok(r.repaired === true && r.changed === false && calls.length === 0 && r.summary.includes('直连'))
  })

  await test('内核未运行 → connect 后恢复，当前节点正常不测速不切节点', async () => {
    let state = { coreRunning: false, mode: 'rule', sysProxyOn: false, tunEnabled: false, tunActive: false }
    const calls = []
    const deps = {
      getStatus: async () => ({ ...state }),
      connect: async () => { calls.push('connect'); state = { coreRunning: true, mode: 'rule', node: '日本 03', sysProxyOn: true, sysProxyActive: true, tunEnabled: false, tunActive: false }; return { ok: true } },
      disconnect: async () => ({ ok: true }),
      pickFastest: async () => { calls.push('best'); return { ok: true, name: 'B', delay: 10 } },
      testDelay: async (n) => { calls.push('delay:' + n); return { ok: true, delay: 50 } }
    }
    const r = await workflow.runAutoHeal(deps)
    ok(r.repaired === true && r.steps.length === 1 && r.steps[0].action === 'connect' && r.after.coreRunning === true)
    eq(calls, ['connect', 'delay:日本 03'])
    eq(r.remaining, [])
  })

  await test('内核起不来 → 不切节点，返回人工检查提示', async () => {
    const calls = []
    const deps = {
      getStatus: async () => ({ coreRunning: false, mode: 'rule' }),
      connect: async () => { calls.push('connect'); return { ok: false, message: '授权取消' } },
      disconnect: async () => { calls.push('disconnect'); return { ok: true } },
      pickFastest: async () => { calls.push('best'); return { ok: true, name: 'x' } },
      testDelay: async () => ({ ok: false })
    }
    const r = await workflow.runAutoHeal(deps)
    ok(r.repaired === false && /人工检查/.test(r.summary) && r.steps.length === 1 && r.steps[0].ok === false)
    ok(r.remaining.includes('内核未运行') && !calls.includes('best'))
  })

  await test('TUN 已配置但未生效 → connect 接管；tunActive 生效后不再重复 connect', async () => {
    let state = { coreRunning: true, mode: 'rule', node: 'A', sysProxyOn: false, tunEnabled: true, tunActive: false }
    let connects = 0
    const deps = {
      getStatus: async () => ({ ...state }),
      connect: async () => { connects++; state = { ...state, tunActive: true }; return { ok: true } },
      disconnect: async () => ({ ok: true }),
      pickFastest: async () => ({ ok: true, name: 'B', delay: 10 }),
      testDelay: async () => ({ ok: true, delay: 20 })
    }
    const r = await workflow.runAutoHeal(deps)
    ok(r.repaired === true && connects === 1 && r.steps[0].action === 'connect')
    ok(workflow.trafficCaptured({ tunEnabled: true, tunActive: true }) === true)
    ok(workflow.trafficCaptured({ tunEnabled: true, tunActive: false }) === false)
    ok(workflow.trafficCaptured({ tunEnabled: true }) === true, '旧调用方兼容')
  })

  await test('当前节点超时 → pickFastest 切最快节点并修复', async () => {
    let node = '死节点'
    const calls = []
    const deps = {
      getStatus: async () => ({ coreRunning: true, mode: 'rule', node, sysProxyOn: true, sysProxyActive: true }),
      connect: async () => { calls.push('connect'); return { ok: true } },
      disconnect: async () => ({ ok: true }),
      testDelay: async (n) => { calls.push('delay:' + n); return n === '死节点' ? { ok: false, timeout: true } : { ok: true, delay: 42 } },
      pickFastest: async () => { calls.push('best'); node = '快节点'; return { ok: true, name: '快节点', delay: 42 } }
    }
    const r = await workflow.runAutoHeal(deps)
    ok(r.repaired === true && r.steps.length === 1 && r.steps[0].action === 'pick_fastest' && r.after.node === '快节点')
    eq(calls, ['delay:死节点', 'best'])
    ok(/已自动切换/.test(r.summary))
  })

  await test('全部节点不可用 → disconnect 还原直连，repaired=false 且 remaining 说明原因', async () => {
    let running = true
    const calls = []
    const deps = {
      getStatus: async () => ({ coreRunning: running, mode: 'rule', node: '死节点', sysProxyOn: running, sysProxyActive: running }),
      connect: async () => ({ ok: true }),
      disconnect: async () => { calls.push('disconnect'); running = false; return { ok: true } },
      testDelay: async () => ({ ok: false }),
      pickFastest: async () => { calls.push('best'); return { ok: false, message: '没有可用节点' } }
    }
    const r = await workflow.runAutoHeal(deps)
    ok(r.repaired === false && r.changed === true && r.steps.some((s) => s.action === 'disconnect' && s.ok), JSON.stringify(r))
    ok(r.remaining[0].includes('还原直连') && /全部节点/.test(r.summary))
    eq(calls, ['best', 'disconnect'])
  })

  await test('切最快抛错也走 disconnect 还原，不留断网状态', async () => {
    let running = true
    const calls = []
    const deps = {
      getStatus: async () => ({ coreRunning: running, mode: 'rule', node: '死节点', sysProxyOn: running, sysProxyActive: running }),
      connect: async () => ({ ok: true }),
      disconnect: async () => { calls.push('disconnect'); running = false; return { ok: true } },
      testDelay: async () => ({ ok: false }),
      pickFastest: async () => { calls.push('best'); throw new Error('mihomo timeout') }
    }
    const r = await workflow.runAutoHeal(deps)
    ok(r.repaired === false && r.changed === true, JSON.stringify(r))
    ok(r.steps.some((x) => x.action === 'pick_fastest' && !x.ok) && r.steps.some((x) => x.action === 'disconnect' && x.ok))
    ok(r.remaining[0].includes('还原直连') && /全部节点/.test(r.summary))
    eq(calls, ['best', 'disconnect'])
  })

  console.log('\n== C. iMrocket Link 局域网 HTTPS 服务 ==')
  await test('listLanIPv4 仅保留私有网段 IPv4', () => {
    const ips = remote.listLanIPv4({
      en0: [{ address: '192.168.1.20', family: 'IPv4', internal: false }, { address: 'fe80::1', family: 'IPv6', internal: false }],
      en1: [{ address: '10.0.0.8', family: 'IPv4', internal: false }, { address: '172.20.3.4', family: 4, internal: false }, { address: '8.8.8.8', family: 'IPv4', internal: false }],
      lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
      utun: [{ address: '172.15.9.9', family: 'IPv4', internal: false }]
    })
    eq(ips, ['192.168.1.20', '10.0.0.8', '172.20.3.4'])
  })

  await test('HTTPS 鉴权 / 令牌 / 配对链接 / 二维码 / 证书缓存 / API 转发', async () => {
    const dataDir = path.join(tmp, 'link')
    const deps = stubDeps()
    const h1 = await remote.startRemoteLink(deps, { dataDir, port: 0, hosts: ['127.0.0.1'], token: 'test-token-1234567890abcdef' })
    try {
      ok(h1.info.ok && h1.info.running && h1.info.port > 0)
      ok(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(h1.info.fingerprint), 'fingerprint format')
      ok(h1.info.pairUrl.startsWith('imrocketlink://pair?') && h1.info.pairUrl.includes('token=test-token-1234567890abcdef'))
      ok(h1.info.qrSvg.includes('<svg'))
      eq(fs.statSync(path.join(dataDir, 'remote-link-key.pem')).mode & 0o777, 0o600)
      // 未带令牌 / 错误令牌
      eq((await httpsRequest(h1.info.port, 'GET', '/api/status', '')).status, 401)
      eq((await httpsRequest(h1.info.port, 'GET', '/api/status', 'wrong-token')).status, 401)
      // 非 /api 前缀
      eq((await httpsRequest(h1.info.port, 'GET', '/status', 'test-token-1234567890abcdef')).status, 404)
      // 正常读取
      const st = await httpsRequest(h1.info.port, 'GET', '/api/status', 'test-token-1234567890abcdef')
      ok(st.status === 200 && JSON.parse(st.text).version === '1.5.0' && JSON.parse(st.text).nodePath.length === 3)
      // 动作转发
      const on = await httpsRequest(h1.info.port, 'POST', '/api/on', 'test-token-1234567890abcdef')
      ok(on.status === 200 && deps.calls.includes('on'))
      const mode = await httpsRequest(h1.info.port, 'POST', '/api/mode', 'test-token-1234567890abcdef', 'value=global')
      ok(mode.status === 200 && deps.calls.includes('mode:global'))
      const health = await httpsRequest(h1.info.port, 'GET', '/api/health', 'test-token-1234567890abcdef')
      ok(health.status === 200 && JSON.parse(health.text).alive === 18)
      const heal = await httpsRequest(h1.info.port, 'POST', '/api/autoheal', 'test-token-1234567890abcdef')
      ok(heal.status === 200 && JSON.parse(heal.text).repaired === true)
      const guard = await httpsRequest(h1.info.port, 'GET', '/api/guard', 'test-token-1234567890abcdef')
      ok(guard.status === 200 && JSON.parse(guard.text).ticks === 12)
      // 请求体上限
      const big = await httpsRequest(h1.info.port, 'POST', '/api/mode', 'test-token-1234567890abcdef', 'x=' + 'a'.repeat(70 * 1024))
      eq(big.status, 413)
      // 服务仍存活
      ok((await httpsRequest(h1.info.port, 'GET', '/api/ping', 'test-token-1234567890abcdef')).status === 200)
    } finally { await h1.close() }
    // 证书缓存：同 dataDir 再次启动指纹一致
    const h2 = await remote.startRemoteLink(stubDeps(), { dataDir, port: 0, hosts: ['127.0.0.1'], token: 'test-token-1234567890abcdef' })
    try { eq(h2.info.fingerprint, h1.info.fingerprint) } finally { await h2.close() }
  })

  console.log('\n== D. MCP 2.1 协议兼容 / 体检 / 自愈闭环 ==')
  await test('MCP initialize 协议版本协商 + node_health 限量 + autoheal 回读诊断', async () => {
    const sock = path.join(tmp, 'mock-mcp.sock')
    const seen = []
    const srv = http.createServer((rq, rs) => {
      seen.push(rq.method + ' ' + rq.url)
      const send = (obj, status = 200) => { const b = JSON.stringify(obj); rs.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) }); rs.end(b) }
      const u = new URL(rq.url, 'http://x')
      if (u.pathname === '/status') return send({ ok: true, app: 'iMrocket', version: '1.5.0', coreRunning: true, mode: 'rule', node: '日本 03', groupNow: 'AUTO', nodePath: ['PROXY', 'AUTO', '日本 03'], sysProxyOn: true, sysProxyActive: true, tunEnabled: false, tunActive: false, exitIp: '203.0.113.8', exitProbing: false })
      if (u.pathname === '/nodes') return send({ ok: true, nodes: ['日本 03', '新加坡 02', '美国 01'], current: 'AUTO', currentNode: '日本 03' })
      if (u.pathname === '/guard') return send({ ok: true, running: true, ticks: 9, coreRestarts: 0, nodeSwitches: 1, proxyRestores: 0, lastAction: 'auto-pick-新加坡 02', lastCheckAt: 1700000000000 })
      if (u.pathname === '/health') return send({ ok: true, tested: 3, alive: 2, dead: 1, current: '日本 03', currentDelay: 88, fastest: { name: '新加坡 02', delay: 42 }, top: [{ name: '新加坡 02', delay: 42 }, { name: '日本 03', delay: 88 }, { name: '美国 01', delay: 120 }] })
      if (u.pathname === '/autoheal' && rq.method === 'POST') return send({ ok: true, repaired: true, changed: true, summary: '已自动切换到可用节点', steps: [{ action: 'pick_fastest', ok: true, detail: 'ok' }], before: {}, after: {}, remaining: [], durationMs: 12 })
      return send({ ok: false, message: 'not found' }, 404)
    })
    await new Promise((resolve, reject) => { srv.on('error', reject); srv.listen(sock, resolve) })
    const mcp = spawnMcp({ IMROCKET_SOCKET: sock })
    try {
      const init = await mcp.call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'v140', version: '1' } })
      eq(init.result.protocolVersion, '2024-11-05', '支持旧协议版本协商')
      const initNew = await mcp.call('initialize', { protocolVersion: '2099-01-01', capabilities: {}, clientInfo: { name: 'v140', version: '1' } })
      eq(initNew.result.protocolVersion, '2025-03-26', '未知版本回落')
      const h = await mcp.call('tools/call', { name: 'imrocket_node_health', arguments: { limit: 2 } })
      const hd = JSON.parse(h.result.content[0].text)
      ok(h.result.isError !== true && hd.alive === 2 && hd.top.length === 2 && hd.fastest.name === '新加坡 02', JSON.stringify(hd))
      const a = await mcp.call('tools/call', { name: 'imrocket_autoheal', arguments: {} })
      const ad = JSON.parse(a.result.content[0].text)
      ok(ad.repaired === true && ad.finalStatus && ad.finalDiagnosis && ad.finalDiagnosis.healthy === true, JSON.stringify(ad))
      ok(ad.finalDiagnosis.guard && ad.finalDiagnosis.guard.ticks === 9 && ad.finalDiagnosis.tunActive === false)
      const d = await mcp.call('tools/call', { name: 'imrocket_diagnose', arguments: {} })
      const dd = JSON.parse(d.result.content[0].text)
      ok(dd.score === 100 && dd.healthy === true && dd.issues.length === 0 && dd.guard.nodeSwitches === 1)
      ok(seen.includes('POST /autoheal') && seen.includes('GET /guard') && seen.includes('GET /health?limit=2'))
    } finally { mcp.close(); await new Promise((r) => srv.close(r)) }
  })

  console.log('\n== E. 主进程/客户端/HIG 接线与版本一致性 ==')
  await test('主进程：共享控制 deps / TUN 修复 / 真实状态 / 守护停启 / 远程服务生命周期', () => {
    const m = read('src/main/index.ts')
    ok(m.includes('function buildControlDeps()') && m.includes('startControlServer(_ctlSock, buildControlDeps())'))
    ok(m.includes('nodeHealth: (limit?: number) => controlNodeHealth(') && m.includes('autoHeal: controlAutoHeal') && m.includes('getGuard: () => getGuardStats()'))
    ok(m.includes('export function resolveProxySelection') && m.includes('groupNow, nodePath') && m.includes('tunActive,') && m.includes('void probeExitIp(port)'))
    ok(m.includes('stopHealthGuard()') && m.includes('startAppHealthGuard()'))
    ok(m.includes('if (snap.tun?.enable || isElevatedRunning())') && m.includes("win.webContents.send('evt:tun', next.tun)"))
    ok(m.includes('找不到节点或分组：') && m.includes("apiGet('/proxies/PROXY')"))
    ok(m.includes("ipcMain.handle('remote:info'") && m.includes("ipcMain.handle('remote:set'") && m.includes("ipcMain.handle('remote:rotate'") && m.includes("ipcMain.handle('remote:copy'"))
    ok(m.includes('applyRemoteLinkService()') && m.includes('stopRemoteLinkService()'))
    ok(m.includes('guard: getGuardStats()'))
  })

  await test('健康守护：TUN 接管纳入 isProxyOn、启动/停止重置计数', () => {
    const m = read('src/main/index.ts')
    ok(m.includes('!!loadSettings().sysProxyOn || !!loadSettings().tun?.enable'))
    ok(m.includes('stopCoreElevated({ allowPrompt: false, waitMs: 2500 })') && m.includes('next.tun = { ...next.tun, enable: false }'))
    const g = read('src/main/health-guard.ts')
    ok(g.includes('consecutiveNodeFailures = 0') && g.includes('stats.lastAction = \'stopped\''))
  })

  await test('preload / env.d.ts / store 远程配对接口与设置齐全', () => {
    for (const rel of ['src/preload/index.ts', 'src/renderer/src/env.d.ts']) {
      const t = read(rel)
      ok(t.includes('remoteLinkInfo') && t.includes('remoteLinkSet') && t.includes('remoteLinkRotate') && t.includes('remoteLinkCopy'), rel)
    }
    const st = read('src/main/store.ts')
    ok(st.includes('remoteLink?: RemoteLinkSettings') && st.includes('port: 47821') && st.includes('rlPort >= 1024 && rlPort <= 65535'))
  })

  await test('AgentView：HIG 修复 + 自愈卡片 + iPhone 伴侣二维码', () => {
    const v = read('src/renderer/src/views/AgentView.vue')
    ok(v.includes('iMrocket MCP 入口') && v.includes('white-space: nowrap; overflow: hidden; text-overflow: ellipsis'))
    ok(v.includes(':title="activeClient.configPathHint"') && !v.includes('overflow-wrap: anywhere'))
    ok(v.includes('width: 44px; height: 44px') && v.includes('.av-mini-btn::after') && v.includes('inset: -7px -6px'))
    ok(v.includes('自愈守护') && v.includes('guardActionLabel') && v.includes('guard.nodeSwitches'))
    ok(v.includes('iPhone 伴侣') && v.includes('iMrocket Link') && v.includes('remote.qrSvg') && v.includes('remoteLinkSet') && v.includes('rotateRemoteToken'))
    ok(v.includes('tunActive') || v.includes('还原网络') || v.includes('退出 TUN'))
  })

  await test('MCP 脚本：12 工具 / 4 提示词 / 独立超时 / 诊断字段 / 版本随产品号', () => {
    const m = read('resources/bin/imrocket-mcp.cjs')
    ok(m.includes(`const VERSION = '${PKG_VERSION}'`) && m.includes('SUPPORTED_PROTOCOLS'))
    ok(m.includes("name: 'imrocket_node_health'") && m.includes("name: 'imrocket_autoheal'"))
    ok(m.includes('timeoutMs = 8000') && m.includes(', 65000)') && m.includes(', 120000)') && m.includes(', 30000)'))
    ok(m.includes('TUN_INACTIVE') && m.includes('tunActive') && m.includes('finalDiagnosis') && m.includes('guard'))
    ok(m.includes("name: 'node-health'") && m.includes('调用 imrocket_autoheal'))
  })

  await test('版本号统一：package.json / package-lock / MCP 与唯一版本源一致', () => {
    eq(JSON.parse(read('package.json')).version, PKG_VERSION)
    eq(JSON.parse(read('package-lock.json')).version, PKG_VERSION)
    eq(JSON.parse(read('package-lock.json')).packages[''].version, PKG_VERSION)
    ok(read('resources/bin/imrocket-mcp.cjs').includes(`const VERSION = '${PKG_VERSION}'`))
  })

  console.log('\n==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
}
main().catch((e) => { console.log('FATAL ' + (e && e.stack)); process.exit(1) })