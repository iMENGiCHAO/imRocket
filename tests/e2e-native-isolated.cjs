'use strict'
/**
 * iMrocket v1.5 原生壳隔离真机端到端验收（不写入默认门禁，打包后手动执行）
 * 安全保证：
 *   - 独立 IMROCKET_USER_DATA / IMROCKET_SOCKET / IMROCKET_HELPER_SOCKET（/tmp 短路径）
 *   - IMROCKET_NETWORKSETUP 指向 C 编译的假 networksetup（仅写 FAKE_NS_DIR 文本文件），绝不调用系统 /usr/sbin/networksetup 写代理
 *   - 动态申请空闲 mixedPort / controllerPort，不抢线上 7897/9090；开始与结束各读一次 scutil --proxy 断言真实系统代理未变
 * 覆盖：原生二进制架构、worker ping/rebuild（真 mihomo -t）、/on 拉起真 mihomo、HTTP 代理实际转发、
 *       /status、/mode 合法与非法值、/nodes、/apply-settings、第二实例互斥退出、/off 停内核并还原代理。
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const https = require('node:https')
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
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port
      srv.close(() => resolve(p))
    })
  })
}

function sockReq(sock, method, p, form = null, timeoutMs = 150000) {
  return new Promise((resolve) => {
    const body = form ? new URLSearchParams(form).toString() : ''
    const headers = { Host: 'localhost', Connection: 'close' }
    if (body) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; headers['Content-Length'] = Buffer.byteLength(body) }
    const req = http.request({ socketPath: sock, method, path: p, headers }, (res) => {
      const chunks = []
      res.on('data', c => chunks.push(Buffer.from(c)))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch { /* ignore */ }
        resolve({ status: Number(res.statusCode) || 0, json, text })
      })
    })
    req.on('error', (e) => resolve({ status: 0, json: null, text: String(e.message || e) }))
    req.setTimeout(timeoutMs, () => { try { req.destroy(new Error('timeout')) } catch { /* ignore */ } })
    if (body) req.write(body)
    req.end()
  })
}

async function waitUntil(fn, timeoutMs, stepMs = 400) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await sleep(stepMs)
  }
  return null
}

function httpViaProxy(proxyPort, targetUrl, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const u = new URL(targetUrl)
    const req = http.request({
      host: '127.0.0.1', port: proxyPort, method: 'GET',
      path: `http://${u.host}${u.pathname}`,
      headers: { Host: u.host }
    }, (res) => {
      const chunks = []
      res.on('data', c => chunks.push(Buffer.from(c)))
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', (e) => resolve({ status: 0, body: String(e.message || e) }))
    req.setTimeout(timeoutMs, () => { req.destroy(new Error('proxy req timeout')) })
    req.end()
  })
}

function rlReadyText(r) { return r ? r.status + ':' + r.text.slice(0, 120) : 'null' }

function httpsLocal(port, p, method, token, form = null, timeoutMs = null) {
  if (!timeoutMs) timeoutMs = /\/(health|best|autoheal)/.test(p) ? 140000 : 15000
  return new Promise((resolve) => {
    const body = form ? new URLSearchParams(form).toString() : ''
    const headers = token ? { Authorization: 'Bearer ' + token } : {}
    if (body) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; headers['Content-Length'] = Buffer.byteLength(body) }
    const req = https.request({ host: '127.0.0.1', port, path: p, method, headers, rejectUnauthorized: false, agent: false }, (res) => {
      const chunks = []
      res.on('data', c => chunks.push(Buffer.from(c)))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch { /* ignore */ }
        resolve({ status: Number(res.statusCode) || 0, json, text })
      })
    })
    req.on('error', (err) => resolve({ status: 0, json: null, text: String(err.message || err) }))
    req.setTimeout(timeoutMs, () => { try { req.destroy(new Error('https timeout after ' + timeoutMs + 'ms')) } catch { /* ignore */ } })
    if (body) req.write(body)
    req.end()
  })
}

function pidAlive(pid) {
  if (!pid) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

async function main() {
  console.log('== iMrocket v1.5 原生壳隔离端到端验收 ==')
  ok(fs.existsSync(BIN), '外层原生二进制存在', BIN)
  ok(fs.existsSync(STUDIO_BIN), '嵌套 Studio 二进制存在', STUDIO_BIN)
  const lipo = execFileSync('/usr/bin/lipo', ['-info', BIN], { encoding: 'utf8' }).trim()
  ok(lipo.includes('x86_64') && (lipo.includes('arm64') || process.env.IMROCKET_ALLOW_X64_ONLY === '1'), '外层二进制双架构 universal', lipo)
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', APP], { stdio: 'pipe' })
  ok(true, 'codesign --verify --deep --strict 内外层均通过')

  const realProxyBefore = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8' })
  const base = fs.mkdtempSync('/tmp/imiso-')
  const ud = path.join(base, 'ud')
  const sockDir = path.join(base, 's')
  const sock = path.join(sockDir, 'c.sock')
  const nsBin = path.join(base, 'fake-ns')
  const nsDir = path.join(base, 'ns')
  fs.mkdirSync(ud, { recursive: true })
  fs.mkdirSync(sockDir, { recursive: true })
  fs.mkdirSync(nsDir, { recursive: true })
  fs.writeFileSync(path.join(nsDir, 'services'), 'Wi-Fi\nEthernet\n')

  const allocPorts = async (n) => { const set = new Set(); while (set.size < n) { const v = await freePort(); if (![7897, 9090].includes(v)) set.add(v) } return [...set] }
  const [mixedPort, controllerPort, targetPort, rlPort] = await allocPorts(4)
  const rlToken = 'e2e-rl-token-' + Date.now().toString(36)
  const userinfo = Buffer.from('aes-128-gcm:e2epass').toString('base64')
  const subLink = `ss://${userinfo}@127.0.0.1:18799#E2E-SS-Node`
  const settings = {
    mixedPort,
    controllerPort,
    kernel: 'mihomo',
    mode: 'rule',
    sysProxyOn: true,
    remoteLink: { enabled: true, port: rlPort, token: rlToken },
    autoUpdateMin: 0,
    menubarEnabled: false,
    notify: false,
    tun: { enable: false, stack: 'mixed', autoRoute: true, strictRoute: false }
  }
  fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify(settings, null, 2), { mode: 0o600 })
  fs.writeFileSync(path.join(ud, 'subscriptions.json'), JSON.stringify([{
    id: 'sub-e2e-1', name: 'E2E订阅', content: subLink, nodeCount: 1, updatedAt: new Date().toISOString()
  }], null, 2), { mode: 0o600 })

  execFileSync('/usr/bin/clang', ['-O2', path.join(ROOT, 'tests/fixtures/fake-networksetup.c'), '-o', nsBin], { stdio: 'pipe' })

  // 本地直连测试 HTTP 服务器（用于验证 mixedPort 代理转发链路真实通）
  const localSrv = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('imrocket-e2e-ok') })
  await new Promise(r => localSrv.listen(targetPort, '127.0.0.1', r))

  const env = {
    ...process.env,
    IMROCKET_USER_DATA: ud,
    IMROCKET_SOCKET: sock,
    IMROCKET_HELPER_SOCKET: path.join(sockDir, 'helper.sock'),
    IMROCKET_NETWORKSETUP: nsBin,
    FAKE_NS_DIR: nsDir,
    IMROCKET_RESOURCES_DIR: RES,
    IMROCKET_STUDIO_BIN: STUDIO_BIN,
    IMROCKET_WORKER_ELECTRON: STUDIO_BIN
  }
  delete env.ELECTRON_RUN_AS_NODE

  let child = null
  let child2 = null
  try {
    // 1. 直接测一次性 worker：ping + rebuild（嵌套 Studio Electron 以 ELECTRON_RUN_AS_NODE=1 跑）
    const workerScript = path.join(RES, 'bin/imrocket-worker.cjs')
    const preload = path.join(RES, 'bin/imrocket-worker-preload.cjs')
    const wenv = { ...env, ELECTRON_RUN_AS_NODE: '1', IMROCKET_APP_VERSION: '1.5.0' }
    const pingOut = execFileSync(STUDIO_BIN, ['-r', preload, workerScript, 'ping'], { env: wenv, encoding: 'utf8', timeout: 60000 })
    const pingJson = JSON.parse(pingOut.split('\n').find(l => l.startsWith('__WORKER_JSON__')).slice('__WORKER_JSON__'.length))
    ok(pingJson.ok === true && pingJson.userData === ud, 'worker ping 成功且 userData 隔离', JSON.stringify(pingJson))
    const rebuildOut = execFileSync(STUDIO_BIN, ['-r', preload, workerScript, 'rebuild'], { env: wenv, encoding: 'utf8', timeout: 150000 })
    const rebuildJson = JSON.parse(rebuildOut.split('\n').find(l => l.startsWith('__WORKER_JSON__')).slice('__WORKER_JSON__'.length))
    ok(rebuildJson.ok === true && rebuildJson.proxyCount === 1, 'worker rebuild 生成配置并通过 mihomo -t 校验', JSON.stringify(rebuildJson))
    const psOut = execFileSync('/bin/ps', ['-axo', 'command='], { encoding: 'utf8' })
    const workerLeftovers = psOut.split('\n').filter(l => l.includes('imrocket-worker.cjs') && !l.includes('e2e-native-isolated.cjs') && !l.trim().startsWith('/bin/ps'))
    ok(fs.existsSync(path.join(ud, 'config.yaml')) && workerLeftovers.length === 0, 'worker 跑完即退（无常驻 worker 进程残留）', 'leftovers=' + workerLeftovers.length)

    // 2. 拉起原生壳
    child = spawn(BIN, [], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    const appPid = child.pid
    const earlyExit = await Promise.race([
      new Promise(r => child.once('exit', (c, sig) => r({ exited: true, c, sig }))),
      sleep(8000).then(() => ({ exited: false }))
    ])
    ok(!earlyExit.exited, '原生壳启动 8s 内未闪退', JSON.stringify(earlyExit))

    const ping = await waitUntil(async () => {
      const r = await sockReq(sock, 'GET', '/ping', null, 3000)
      return r.status === 200 && r.json?.ok ? r : null
    }, 45000, 800)
    ok(!!ping, '控制 Socket /ping 联通', ping ? `pid=${ping.json.pid}` : 'timeout')
    ok(ping && ping.json.pid === appPid, '/ping 返回当前原生壳进程 PID', ping && `expected=${appPid} got=${ping.json.pid}`)
    ok((fs.statSync(sock).mode & 0o777) === 0o600, 'Socket 权限 0600', '0o' + (fs.statSync(sock).mode & 0o777).toString(8))

    // 3. /status 快返回 + /on 拉起真实 mihomo
    const st0t = Date.now()
    const st0 = await sockReq(sock, 'GET', '/status', null, 8000)
    ok(st0.status === 200 && st0.json?.version === require('../package.json').version, `/status 返回 v${require('../package.json').version}`, `耗时 ${Date.now() - st0t}ms version=${st0.json?.version}`)

    const onRes = await sockReq(sock, 'POST', '/on', null, 180000)
    ok(onRes.status === 200 && onRes.json?.ok === true, 'POST /on 成功', onRes.text.slice(0, 160))
    const stRun = await waitUntil(async () => {
      const r = await sockReq(sock, 'GET', '/status', null, 5000)
      return r.json?.coreRunning && Number(r.json?.corePid) > 0 ? r.json : null
    }, 45000, 800)
    ok(!!stRun, 'mihomo 内核真实运行并写入 corePid', stRun ? `corePid=${stRun.corePid} mode=${stRun.mode}` : 'not running')
    const corePid = stRun?.corePid || 0
    ok(pidAlive(corePid) && corePid !== appPid, 'mihomo 子进程独立于原生壳存活', `pid=${corePid}`)
    ok(stRun && stRun.sysProxyOn === true && stRun.sysProxyActive === true, '启动/连接自动接管系统代理', `sysProxyOn=${stRun?.sysProxyOn} sysProxyActive=${stRun?.sysProxyActive}`)
    const nsApplied = fs.existsSync(path.join(nsDir, 'Wi-Fi.http')) ? fs.readFileSync(path.join(nsDir, 'Wi-Fi.http'), 'utf8') : ''
    ok(nsApplied.includes('127.0.0.1') && nsApplied.includes(String(mixedPort)), '系统代理指向本机 mixedPort（真实调用 networksetup）', nsApplied.trim().replace(/\n/g, '|'))

    // 通过 mihomo mixedPort 请求本地 DIRECT 目标，验证数据面真实转发
    const viaProxy = await httpViaProxy(mixedPort, `http://127.0.0.1:${targetPort}/probe`)
    ok(viaProxy.status === 200 && viaProxy.body.includes('imrocket-e2e-ok'), '经 mihomo mixed-port 代理请求真实返回数据', JSON.stringify(viaProxy))

    // 4. /mode /nodes /show 契约
    const gm = await sockReq(sock, 'POST', '/mode', { value: 'global' })
    ok(gm.status === 200 && gm.json?.ok === true && JSON.parse(fs.readFileSync(path.join(ud, 'settings.json'), 'utf8')).mode === 'global', '/mode 切换 global 成功并写入 settings.json', gm.text.slice(0, 120))
    const badMode = await sockReq(sock, 'POST', '/mode', { value: 'bogus' })
    ok(badMode.status === 400 && badMode.json?.ok === false, '/mode 非法值返回 HTTP 400 拒绝', `status=${badMode.status}`)
    const nodes = await sockReq(sock, 'GET', '/nodes')
    ok(nodes.status === 200 && nodes.json?.ok === true, '/nodes 返回节点列表', `count=${nodes.json?.nodes?.length} current=${nodes.json?.current}`)

    // 4.5 原生 RemoteLink HTTPS（Studio 未启动下独立常驻）+ Studio 按需启停与第二实例互斥
    const rlReady = await waitUntil(async () => {
      const r = await httpsLocal(rlPort, '/api/status', 'GET', rlToken)
      return r.status === 200 ? r : null
    }, 30000, 600)
    ok(!!rlReady && rlReady.json.coreRunning === true && typeof rlReady.json.mode === 'string' && typeof rlReady.json.sysProxyOn === 'boolean',
      '原生 RemoteLink HTTPS /api/status 200 且符合 iOS LinkStatus 契约（Studio 未启动）', rlReady ? `port=${rlPort}` : rlReadyText(rlReady))
    const rlBadAuth = await httpsLocal(rlPort, '/api/status', 'GET', 'wrong-token')
    ok(rlBadAuth.status === 401, '原生 RemoteLink 错误 token 返回 HTTP 401', `status=${rlBadAuth.status}`)
    const rlNoPrefix = await httpsLocal(rlPort, '/status', 'GET', rlToken)
    ok(rlNoPrefix.status === 404, '原生 RemoteLink 非 /api/ 前缀返回 HTTP 404', `status=${rlNoPrefix.status}`)
    const rlHealth = await httpsLocal(rlPort, '/api/health', 'GET', rlToken)
    ok(rlHealth.status === 200 && Number.isInteger(rlHealth.json?.tested) && Number.isInteger(rlHealth.json?.alive) && Number.isInteger(rlHealth.json?.dead) && Array.isArray(rlHealth.json?.top),
      '原生 RemoteLink /api/health 符合 iOS HealthReport 契约', `status=${rlHealth.status} tested=${rlHealth.json?.tested} alive=${rlHealth.json?.alive} dead=${rlHealth.json?.dead} ${rlHealth.status === 200 ? '' : rlHealth.text.slice(0, 120)}`)
    const rlGuard = await httpsLocal(rlPort, '/api/guard', 'GET', rlToken)
    ok(rlGuard.status === 200 && typeof rlGuard.json?.running === 'boolean', '原生 RemoteLink /api/guard 返回守护统计', `running=${rlGuard.json?.running}`)

    // Studio 按需拉起：真启动嵌套 Electron，确认 app.asar 正常加载、渲染进程起来
    let studioChild = null, studio2 = null
    try {
      studioChild = spawn(STUDIO_BIN, ['--studio'], { env: { ...env, IMROCKET_STUDIO: '1', IMROCKET_STUDIO_BIN: STUDIO_BIN }, stdio: ['ignore', 'pipe', 'pipe'] })
      let studioErr = ''
      studioChild.stderr.on('data', d => { studioErr = (studioErr + d.toString()).slice(-2000) })
      // 锁屏/无 GPU 环境下 GPU 进程 EGL 初始化失败后需重试回退软件渲染，renderer 拉起可能晚于固定 12s；
      // 改为轮询等待真实 renderer 子进程（断言标准不变，最长 30s）
      const hasRenderer = () => {
        if (!pidAlive(studioChild.pid)) return false
        const psStudio = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,args='], { encoding: 'utf8' })
        // 精确匹配 Studio 主进程的直接子进程（renderer Helper 的 PPID 即主进程 PID）
        return psStudio.split('\n').some(l => {
          const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)
          return m && m[2] === String(studioChild.pid) && m[3].includes('--type=renderer')
        })
      }
      const rendererChild = await waitUntil(() => (hasRenderer() ? true : null), 30000, 800)
      const stAlive1 = pidAlive(studioChild.pid)
      ok(stAlive1 && !!rendererChild, 'Studio 真实启动且 renderer 进程已创建（验证 app.asar 可正常加载）', `studioPid=${studioChild.pid} rendererChild=${!!rendererChild} alive=${stAlive1}`)
      ok(!studioErr.includes('Unexpected server response: 401') && !studioErr.includes('连接错误:'), 'Studio 流式连接（/traffic /connections /logs）正常连上隔离内核无 401', studioErr ? (studioErr.match(/\[WSURL\][^\n]*/g) || []).concat(studioErr.split('\n').filter(l => l.includes('streams'))).join(' ; ').slice(-320) || studioErr.slice(-320) : 'stderr clean')

      // 第二实例互斥：再启一个 Studio 应在 30s 内自行退出且首个 Studio 仍存活
      studio2 = spawn(STUDIO_BIN, ['--studio'], { env: { ...env, IMROCKET_STUDIO: '1', IMROCKET_STUDIO_BIN: STUDIO_BIN }, stdio: ['ignore', 'pipe', 'pipe'] })
      const exitS2 = await new Promise((resolve) => {
        const t = setTimeout(() => resolve({ timedOut: true }), 30000)
        studio2.once('exit', (code) => { clearTimeout(t); resolve({ code }) })
      })
      ok(!exitS2.timedOut && pidAlive(studioChild.pid), '第二个 Studio 实例命中单实例锁自行退出，首个 Studio 仍存活', JSON.stringify(exitS2))

      const proxyDuringStudio = await httpViaProxy(mixedPort, `http://127.0.0.1:${targetPort}/probe`)
      ok(proxyDuringStudio.status === 200 && proxyDuringStudio.body.includes('imrocket-e2e-ok') && pidAlive(corePid), 'Studio 运行期间 mihomo 与代理转发正常')

      // 关闭 Studio（优雅退出，若超时再 SIGKILL），验证无残留 Studio 进程且网络不断
      studioChild.kill('SIGTERM')
      await new Promise(r => { const t = setTimeout(r, 15000); studioChild.once('exit', () => { clearTimeout(t); r() }) })
      await sleep(2500)
      if (pidAlive(studioChild.pid)) { try { studioChild.kill('SIGKILL') } catch { /* ignore */ } }
      await sleep(1500)
      const psAfter = execFileSync('/bin/ps', ['-axo', 'args='], { encoding: 'utf8' })
      // 原生壳的常驻快速 worker 复用 Studio 可执行文件（-r imrocket-worker-preload.cjs ... imrocket-worker.cjs __serve__），
      // 它是原生壳的常驻子进程而不是工具箱窗口残留，统计 Studio 残留时必须排除。
      const studioLeftovers = psAfter.split('\n').filter(l => l.includes(path.join(APP, 'Contents', 'Helpers', 'iMrocketStudio.app'))
        && !l.includes('imrocket-worker.cjs') && !l.includes('imrocket-worker-preload.cjs')
        && !l.includes('e2e-native-isolated.cjs') && !l.trim().startsWith('/bin/ps'))
      const stStatusAfter = await sockReq(sock, 'GET', '/status', null, 8000)
      const proxyAfterStudio = await httpViaProxy(mixedPort, `http://127.0.0.1:${targetPort}/probe`)
      ok(studioLeftovers.length === 0 && stStatusAfter.json?.pid === appPid && Number(stStatusAfter.json?.corePid) === corePid && pidAlive(corePid),
        '关闭 Studio 后无任何 Electron Studio 残留进程，原生壳与 mihomo 内核 PID 保持不变',
        `leftovers=${studioLeftovers.length} nativePid=${stStatusAfter.json?.pid} corePid=${stStatusAfter.json?.corePid}${studioLeftovers.length ? ' first=' + studioLeftovers[0].slice(0, 180) : ''}`)
      ok(proxyAfterStudio.status === 200 && proxyAfterStudio.body.includes('imrocket-e2e-ok'), '关闭 Studio 后代理数据面持续通畅（关 Studio 不断网）')
    } finally {
      for (const sp of [studio2, studioChild]) { if (sp && pidAlive(sp.pid)) { try { process.kill(sp.pid, 'SIGKILL') } catch { /* ignore */ } } }
    }

    // 5. 第二实例互斥：自动退出且不抢 socket、不影响内核
    child2 = spawn(BIN, [], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    const exit2 = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ timedOut: true }), 30000)
      child2.once('exit', (c) => { clearTimeout(timer); resolve({ code: c }) })
    })
    ok(!exit2.timedOut, '第二实例检测到已运行实例后自行退出（不闪窗不抢内核）', JSON.stringify(exit2))
    const stillPing = await sockReq(sock, 'GET', '/ping', null, 4000)
    ok(stillPing.status === 200 && stillPing.json?.pid === appPid && pidAlive(corePid), '第二实例退出后首实例 socket 与内核均不受影响')

    const rlAutoHeal = await httpsLocal(rlPort, '/api/autoheal', 'POST', rlToken, {})
    ok(rlAutoHeal.status === 200 && typeof rlAutoHeal.json?.repaired === 'boolean' && typeof rlAutoHeal.json?.summary === 'string' && Array.isArray(rlAutoHeal.json?.steps) && Array.isArray(rlAutoHeal.json?.remaining)
      && rlAutoHeal.json.steps.every(st => typeof st.action === 'string' && typeof st.ok === 'boolean' && typeof st.detail === 'string'),
      '原生 RemoteLink POST /api/autoheal 符合 iOS AutoHealResult 契约', `status=${rlAutoHeal.status} repaired=${rlAutoHeal.json?.repaired} steps=${rlAutoHeal.json?.steps?.length} ${rlAutoHeal.status === 200 ? (rlAutoHeal.json?.summary || '') : rlAutoHeal.text.slice(0, 120)}`)

    // 6. /off 断开：内核停止、代理还原
    const offRes = await sockReq(sock, 'POST', '/off', null, 90000)
    ok(offRes.status === 200 && offRes.json?.ok === true, 'POST /off 成功', offRes.text.slice(0, 120))
    const stopped = await waitUntil(async () => {
      if (pidAlive(corePid)) return null
      const r = await sockReq(sock, 'GET', '/status', null, 4000)
      return r.json && r.json.coreRunning === false ? r.json : null
    }, 30000, 600)
    ok(!!stopped, '/off 后 mihomo 内核进程退出且 coreRunning=false', stopped ? `sysProxyActive=${stopped.sysProxyActive}` : 'still alive')
    const nsAfterOff = fs.existsSync(path.join(nsDir, 'Wi-Fi.http')) ? fs.readFileSync(path.join(nsDir, 'Wi-Fi.http'), 'utf8') : ''
    ok(stopped && stopped.sysProxyActive === false && (nsAfterOff === '' || nsAfterOff.startsWith('0\n')), '/off 断开后系统代理已还原（禁用状态，不影响其他应用联网）', `state=${nsAfterOff.trim().replace(/\n/g, '|')} active=${stopped?.sysProxyActive}`)
    const rlAfterOff = await httpsLocal(rlPort, '/api/status', 'GET', rlToken)
    ok(rlAfterOff.status === 200 && rlAfterOff.json?.coreRunning === false, '/off 断开后原生 RemoteLink HTTPS 仍在线可查询状态')
  } finally {
    for (const c of [child2, child]) {
      if (c && c.pid && pidAlive(c.pid)) {
        try { c.kill('SIGTERM') } catch { /* ignore */ }
      }
    }
    await sleep(2000)
    for (const c of [child2, child]) {
      if (c && c.pid && pidAlive(c.pid)) { try { process.kill(c.pid, 'SIGKILL') } catch { /* ignore */ } }
    }
    localSrv.close()
    fs.rmSync(base, { recursive: true, force: true })
    const realProxyAfter = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8' })
    ok(realProxyAfter === realProxyBefore, '隔离测试前后真实系统代理（scutil --proxy）完全未变')
    ok(!fs.existsSync(base), '隔离测试临时目录与产物全部清理')
  }
  console.log(`\nE2E_NATIVE_SUMMARY pass=${pass} fail=${fail}`)
  process.exit(fail ? 1 : 0)
}

main().catch(e => { console.error('FATAL', e); process.exit(2) })
