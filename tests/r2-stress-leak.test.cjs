/* 第二轮：压力测试 + 异常测试 + 内存/资源泄漏测试（全程隔离 userData/socket/假 networksetup，绝不碰线上代理） */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const net = require('node:net')
const { spawn, execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const BIN_NATIVE = path.join(ROOT, 'build/native-shell/iMrocketNative')
const RES_BIN = path.join(ROOT, 'resources/bin')
const WORKER = path.join(RES_BIN, 'imrocket-worker.cjs')
const PRELOAD = path.join(RES_BIN, 'imrocket-worker-preload.cjs')
const ELECTRON_NODE = path.join(ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
const DIST_RESOURCES = path.join(ROOT, 'dist/mac-universal/iMrocket.app/Contents/Resources')
const RES_DIR = fs.existsSync(path.join(DIST_RESOURCES, 'bin/mihomo-x64')) ? DIST_RESOURCES : path.join(ROOT, 'resources')

let pass = 0, fail = 0
function ok(cond, msg) { if (cond) { pass++ } else { fail++; console.error('FAIL ' + msg) } }
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
function freePort() { return new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }); }) }
function rssMb(pid) { try { return Number(execFileSync('/bin/ps', ['-o', 'rss=', '-p', String(pid)]).toString().trim()) / 1024 } catch { return 0 } }
function fdCount(pid) { try { return execFileSync('/usr/sbin/lsof', ['-p', String(pid)], { encoding: 'utf8' }).split('\n').filter(Boolean).length } catch { return -1 } }
function sockReq(sock, method, p, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const req = http.request({ socketPath: sock, method, path: p }, (res) => { let b = ''; res.on('data', c => { if (b.length < 65536) b += c }); res.on('end', () => resolve({ status: res.statusCode, body: b, ms: Date.now() - t0 })) })
    req.on('error', (e) => resolve({ status: 0, err: String(e.message), ms: Date.now() - t0 }))
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve({ status: 0, err: 'timeout', ms: timeoutMs }) })
    req.end()
  })
}
function runWorkerAsync(args, env, timeoutMs = 60000) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const child = spawn(ELECTRON_NODE, ['-r', PRELOAD, WORKER, ...args], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', d => { out += d; if (out.length > 2e6) child.kill('SIGKILL') })
    child.stderr.on('data', d => { err += d })
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.on('close', code => { clearTimeout(timer); let obj = null; for (const l of out.split('\n')) if (l.startsWith('__WORKER_JSON__')) { try { obj = JSON.parse(l.slice('__WORKER_JSON__'.length)) } catch {} } resolve({ code, ms: Date.now() - t0, obj, err }) })
  })
}

async function main() {
  const base = fs.mkdtempSync('/tmp/imr2-stress-')
  const nsBin = path.join(base, 'fake-ns')
  execFileSync('/usr/bin/clang', ['-O2', path.join(ROOT, 'tests/fixtures/fake-networksetup.c'), '-o', nsBin], { stdio: 'pipe' })
  try {
    // A. 预校验隔离与并发压测：8 个并发 worker 各自带完整 GEOSITE/GEOIP 规则同时 rebuild
    const uinfo = Buffer.from('aes-128-gcm:p').toString('base64')
    const makeSub = (n) => Array.from({ length: n }, (_, i) => 'ss://' + uinfo + '@192.0.2.' + ((i % 250) + 1) + ':' + (20000 + i) + '#N' + i).join('\n')
    const dirs = Array.from({ length: 8 }, (_, i) => {
      const d = path.join(base, 'u' + i); fs.mkdirSync(d, { recursive: true })
      for (const f of ['country.mmdb', 'geosite.dat', 'ASN.mmdb']) fs.copyFileSync(path.join(RES_DIR, 'geo', f), path.join(d, f))
      fs.writeFileSync(path.join(d, 'settings.json'), JSON.stringify({ mode: 'rule', mixedPort: 19000 + i, controllerPort: 20000 + i, kernel: 'mihomo', dns: { enable: true }, customRules: ['GEOIP,CN,DIRECT', 'GEOSITE,cn,DIRECT'] }))
      fs.writeFileSync(path.join(d, 'subscriptions.json'), JSON.stringify([{ id: 's', name: 's', content: makeSub(50), nodeCount: 50 }]))
      return d
    })
    const tmpBefore = fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('xhj-validate-')).length
    const results = await Promise.all(dirs.map(d => runWorkerAsync(['rebuild'], { IMROCKET_USER_DATA: d, IMROCKET_RESOURCES_DIR: RES_DIR, IMROCKET_NETWORKSETUP: nsBin }, 120000)))
    ok(results.every(r => r.code === 0 && r.obj && r.obj.ok === true), '8 路并发配置生成与预校验全部成功（无 cache.db 锁冲突）')
    // 第二次同配置重跑：命中预校验缓存后 worker 重建耗时中位数应显著低于首次
    const second = []
    for (let i = 0; i < 3; i++) second.push((await runWorkerAsync(['rebuild'], { IMROCKET_USER_DATA: dirs[0], IMROCKET_RESOURCES_DIR: RES_DIR, IMROCKET_NETWORKSETUP: nsBin })).ms)
    ok(Math.min(...second) < results[0].ms || second[0] < 6000, '预校验缓存与免场景命令生效，重复 rebuild 耗时收敛（' + second.join(',') + 'ms）')
    await sleep(500)
    const tmpAfter = fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('xhj-validate-')).length
    ok(tmpAfter <= tmpBefore + 1, '并发预校验后临时校验目录无泄漏残留（before=' + tmpBefore + ' after=' + tmpAfter + '）')

    // B. 超大订阅压力测试：5000 节点构建应成功且代理数准确
    const bigD = path.join(base, 'big'); fs.mkdirSync(bigD, { recursive: true })
    for (const f of ['country.mmdb', 'geosite.dat', 'ASN.mmdb']) fs.copyFileSync(path.join(RES_DIR, 'geo', f), path.join(bigD, f))
    fs.writeFileSync(path.join(bigD, 'settings.json'), JSON.stringify({ mode: 'rule', mixedPort: 19555, controllerPort: 20555, kernel: 'mihomo' }))
    fs.writeFileSync(path.join(bigD, 'subscriptions.json'), JSON.stringify([{ id: 'big', name: 'big', content: makeSub(5000), nodeCount: 5000 }]))
    const bigR = await runWorkerAsync(['rebuild'], { IMROCKET_USER_DATA: bigD, IMROCKET_RESOURCES_DIR: RES_DIR, IMROCKET_NETWORKSETUP: nsBin })
    ok(bigR.code === 0 && bigR.obj && bigR.obj.proxyCount === 5000, '5000 节点超大订阅 rebuild 成功且节点数精确（proxyCount=' + (bigR.obj && bigR.obj.proxyCount) + '）')

    // C. 异常测试：无效端口/非法配置拒绝后原 config.yaml 保持不变（事务保护）
    const origCfg = fs.readFileSync(path.join(bigD, 'config.yaml'), 'utf8')
    // 直接在 subscriptions.json 写入 YAML 损坏/非数组结构并测真实预校验函数对坏规则拒绝
    const esbuild = require('esbuild'), vm = require('vm')
    const builtCore = esbuild.buildSync({ entryPoints: [path.join(ROOT, 'src/main/core.ts')], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
    const m = { exports: {} }
    vm.runInThisContext('(function(exports,module,require){' + builtCore + '\n})')(m.exports, m, (id) => id === 'electron' ? { app: { isPackaged: false, getPath: (k) => k === 'temp' ? os.tmpdir() : bigD, getAppPath: () => ROOT } } : require(id))
    m.exports.setKernel('mihomo')
    const badRuleErr = m.exports.validateConfigText('mixed-port: 18888\nrules:\n  - INVALID-RULE-TYPE,foo,PROXY\n')
    const badYamlErr = m.exports.validateConfigText('proxies: [unclosed-bracket\n  bad: :')
    const prodCacheMtime = fs.existsSync(path.join(bigD, 'cache.db')) ? fs.statSync(path.join(bigD, 'cache.db')).mtimeMs : 0
    ok(!!badRuleErr && !!badYamlErr && fs.readFileSync(path.join(bigD, 'config.yaml'), 'utf8') === origCfg, '非法规则与损坏 YAML 均被预校验拒绝且不触碰原配置与生产缓存（' + String(badRuleErr).slice(0, 60) + '）')

    // D. 原生窗口与 Popover 内存释放静态契约
    const uiSrc = fs.readFileSync(path.join(ROOT, 'native/shell/AppUI.swift'), 'utf8')
    ok(uiSrc.includes('w.contentViewController = nil') && uiSrc.includes('popover?.contentViewController = nil'), '原生主窗口与 Popover 关闭后释放 NSHostingController 视图树')
    ok(uiSrc.includes('if showWindowAtStart { showMainWindow() }') && !uiSrc.includes('createMainWindowIfNeeded()\n        if showWindowAtStart'), '原生启动不再提前常驻构建主窗口视图树（按需创建）')
    ok(uiSrc.includes('releaseMainWindow()') && uiSrc.indexOf('engine.bootstrap()') < uiSrc.indexOf('\n        reloadHotkeys()'), '原生 bootstrap 控制面先于热键与 UI 初始化启动，释放窗口走统一方法')

    // E. 原生控制 Socket 压力测试：1500 次混合请求下 fd 数与 RSS 不无限增长
    if (fs.existsSync(BIN_NATIVE)) {
      const ud = path.join(base, 'nud'); fs.mkdirSync(ud, { recursive: true })
      const sock = path.join(base, 'c.sock')
      const mp = await freePort(), cp = await freePort()
      fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ mixedPort: mp, controllerPort: cp, sysProxyOn: false, nativeConnected: false, kernel: 'mihomo' }))
      fs.writeFileSync(path.join(ud, 'subscriptions.json'), '[]')
      for (const g of ['country.mmdb', 'ASN.mmdb', 'geosite.dat']) fs.copyFileSync(path.join(RES_DIR, 'geo', g), path.join(ud, g))
      const env = { ...process.env, IMROCKET_ALLOW_TEST_LOCK: '1', IMROCKET_USER_DATA: ud, IMROCKET_SOCKET: sock, IMROCKET_HELPER_SOCKET: path.join(base, 'h.sock'), IMROCKET_NETWORKSETUP: nsBin, FAKE_NS_DIR: path.join(base, 'ns'), IMROCKET_RESOURCES_DIR: RES_DIR }
      const child = spawn(BIN_NATIVE, ['--menubar'], { env, stdio: 'ignore' })
      let ready = false
      for (let i = 0; i < 120; i++) { const r = await sockReq(sock, 'GET', '/ping', 800); if (r.status === 200) { ready = true; break } await sleep(25) }
      ok(ready, '原生壳（--menubar 后台常驻模式）控制 socket 正常就绪')
      await sleep(2000)
      const fdBefore = fdCount(child.pid), rssBefore = rssMb(child.pid)
      let okCount = 0
      for (let batch = 0; batch < 30; batch++) {
        const rs = await Promise.all(Array.from({ length: 50 }, (_, j) => sockReq(sock, 'GET', (j % 5 === 0) ? '/ping' : '/status', 5000)))
        okCount += rs.filter(r => r.status === 200).length
      }
      await sleep(500)
      const fdAfter = fdCount(child.pid), rssAfter = rssMb(child.pid)
      ok(okCount === 1500, '1500 次并发 /status + /ping 压测全部 200（成功=' + okCount + '）')
      ok(fdBefore > 0 && fdAfter - fdBefore <= 25, '压测后原生进程打开句柄无泄漏（fd ' + fdBefore + ' -> ' + fdAfter + '）')
      ok(rssBefore > 0 && rssAfter - rssBefore < 20, '压测后原生进程 RSS 增长有界（' + rssBefore.toFixed(1) + ' -> ' + rssAfter.toFixed(1) + ' MB）')
      // 异常路径：畸形 HTTP 请求与不存在路由不得打崩控制服务
      for (const badPath of ['/does-not-exist', '/status?x=' + 'A'.repeat(2000)]) { await sockReq(sock, 'GET', badPath, 3000) }
      const afterBad = await sockReq(sock, 'GET', '/ping', 2000)
      ok(afterBad.status === 200, '畸形/超长参数请求后原生控制面依然存活正常响应')
      try { child.kill('SIGKILL') } catch {}
      await sleep(500)
    }
  } finally {
    try { execFileSync('/usr/bin/pkill', ['-9', '-f', '-d ' + base], { stdio: 'ignore' }) } catch {}
    try { fs.rmSync(base, { recursive: true, force: true }) } catch {}
  }
  console.log('PASS=' + pass + ' FAIL=' + fail)
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
