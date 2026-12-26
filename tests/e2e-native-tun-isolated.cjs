'use strict'
/** 原生 TUN 真机隔离端到端验收（独立 helperd / 独立原生壳 / 独立 userData / 假 networksetup）
 * 安全：只接管私有测试网段 198.19.252.0/24（inet4RouteAddress），绝不接管默认全局流量。 */
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const http = require('node:http')
const { spawn, spawnSync, execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const NATIVE_BIN = process.env.TEST_NATIVE_BIN || '/tmp/iMrocketNative-tuntest'
const HELPER_BIN = '/tmp/helperd-test-bin'
const APP_RES = path.join(ROOT, 'dist/mac-universal/iMrocket.app/Contents/Resources')
const STUDIO_BIN = path.join(ROOT, 'dist/mac-universal/iMrocket.app/Contents/Helpers/iMrocketStudio.app/Contents/MacOS/iMrocket')

let pass = 0, fail = 0
function ok(cond, msg, detail = '') { if (cond) { pass++; console.log('  PASS ' + msg + (detail ? ' — ' + detail : '')) } else { fail++; console.log('  FAIL ' + msg + (detail ? ' — ' + detail : '')) } }
const sleep = ms => new Promise(r => setTimeout(r, ms))
function freePort() { return new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }) }) }
function sockReq(sock, method, p, body = '', timeoutMs = 90000) {
  return new Promise(resolve => {
    const req = http.request({ socketPath: sock, method, path: p, headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, res => {
      let b = ''; res.on('data', c => b += c); res.on('end', () => { let j = null; try { j = JSON.parse(b) } catch {} resolve({ status: res.statusCode, json: j, raw: b }) })
    })
    req.on('error', e => resolve({ status: 0, raw: String(e.message) }))
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve({ status: 0, raw: 'timeout' }) })
    req.end(body)
  })
}
function sudoExec(scriptText) {
  const r = spawnSync('sudo', ['-S', '-k', 'bash', '-s'], { input: 'meng\n' + scriptText, encoding: 'utf8', timeout: 120000 })
  return { rc: r.status, out: r.stdout || '', err: r.stderr || '' }
}
function utunRoutesText() { return execFileSync('/usr/sbin/netstat', ['-rn', '-f', 'inet'], { encoding: 'utf8' }).split(String.fromCharCode(10)).filter(l => l.includes('utun')).map(l => l.trim()).join(' | ') }
function routeTestState() { return utunRoutesText().includes('198.19.252') }

async function main() {
  sudoExec(['pkill -9 -f helperd-test-bin || true', 'pkill -9 -f tune2e- || true'].join('\n'))
  const beforeProxy = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8' })
  const base = fs.mkdtempSync('/tmp/tune2e-')
  fs.chmodSync(base, 0o755)
  const ud = path.join(base, 'ud'); fs.mkdirSync(ud, { recursive: true })
  const sockDir = path.join(base, 'run'); fs.mkdirSync(sockDir, { recursive: true })
  const appSock = path.join(sockDir, 'c.sock')
  const helperSock = path.join(sockDir, 'h.sock')
  const helperConf = path.join(base, 'helper.conf')
  const helperLog = path.join(base, 'helper.log')
  const stateFile = path.join(base, 'helper.state')
  const pidFile = path.join(ud, 'core-elevated.pid')
  const stopFile = path.join(ud, 'core.stop')
  const coreLog = path.join(ud, 'core-elevated.log')
  const mihomoBin = path.join(APP_RES, 'bin/mihomo-x64')
  for (const f of ['country.mmdb', 'geosite.dat', 'ASN.mmdb']) fs.copyFileSync(path.join(APP_RES, 'geo', f), path.join(ud, f))
  fs.writeFileSync(helperConf, [
    'uid=' + process.getuid(), 'home=' + ud, 'bin=' + mihomoBin, 'config=' + path.join(ud, 'config.yaml'),
    'log=' + coreLog, 'pidfile=' + pidFile, 'stopfile=' + stopFile, 'socket=' + helperSock,
    'statefile=' + stateFile, 'pf_enabled=0'
  ].join('\n') + '\n')

  const mixedPort = await freePort(), controllerPort = await freePort(), rlPort = await freePort(), targetPort = await freePort()
  const uinfo = Buffer.from('aes-128-gcm:benchpass').toString('base64')
  fs.writeFileSync(path.join(ud, 'subscriptions.json'), JSON.stringify([{ id: 's1', name: 'tun-e2e', content: 'ss://' + uinfo + '@127.0.0.1:' + targetPort + '#TunNode', nodeCount: 1 }]))
  fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ mode: 'rule', mixedPort, controllerPort, kernel: 'mihomo', sysProxyOn: false, nativeConnected: false, remoteLink: { enabled: true, port: rlPort }, tun: { enable: false, stack: 'mixed', inet4RouteAddress: ['198.19.252.0/24'] } }))
  const nsBin = path.join(base, 'fake-ns')
  execFileSync('/usr/bin/clang', ['-O2', path.join(ROOT, 'tests/fixtures/fake-networksetup.c'), '-o', nsBin])

  const wenv = { ...process.env, ELECTRON_RUN_AS_NODE: '1', IMROCKET_USER_DATA: ud, IMROCKET_RESOURCES_DIR: APP_RES, IMROCKET_HELPER_SOCKET: helperSock, IMROCKET_NETWORKSETUP: nsBin }
  execFileSync(STUDIO_BIN, ['-r', path.join(APP_RES, 'bin/imrocket-worker-preload.cjs'), path.join(APP_RES, 'bin/imrocket-worker.cjs'), 'rebuild'], { env: wenv, timeout: 60000 })

  const hStart = sudoExec([HELPER_BIN + ' --config ' + JSON.stringify(helperConf) + ' --foreground > ' + JSON.stringify(helperLog) + ' 2>&1 &', 'sleep 1', 'echo started'].join('\n'))
  ok(fs.existsSync(helperSock), '隔离 root helperd 已启动并监听独立 socket', hStart.out)

  const env = { ...process.env, IMROCKET_ALLOW_TEST_LOCK: '1', IMROCKET_USER_DATA: ud, IMROCKET_SOCKET: appSock, IMROCKET_HELPER_SOCKET: helperSock, IMROCKET_NETWORKSETUP: nsBin, IMROCKET_RESOURCES_DIR: APP_RES, IMROCKET_STUDIO_BIN: STUDIO_BIN, IMROCKET_WORKER_ELECTRON: STUDIO_BIN }
  delete env.ELECTRON_RUN_AS_NODE
  const app = spawn(NATIVE_BIN, ['--menubar'], { env, stdio: 'ignore' })
  app.on('error', () => {})
  try {
    let ready = false
    for (let i = 0; i < 100; i++) { const r = await sockReq(appSock, 'GET', '/ping', '', 2000); if (r.status === 200) { ready = true; break } await sleep(100) }
    ok(ready, '隔离原生壳控制 Socket 就绪')
    await sleep(1000)

    const tOn = await sockReq(appSock, 'POST', '/tun', 'enable=1&stack=mixed', 150000)
    const cfgText = fs.readFileSync(path.join(ud, 'config.yaml'), 'utf8')
    ok(cfgText.includes('tun:') && /enable:\s*true/.test(cfgText.split('tun:')[1].slice(0, 200)), '开启 TUN 后 config.yaml 真实写入 tun.enable: true（根因修复验证）', 'inet4段=' + (cfgText.split('tun:')[1] || '').slice(0, 260))
    const pyCode = 'import socket;s=socket.socket(socket.AF_UNIX);s.connect(' + JSON.stringify(helperSock) + ');s.sendall("STATUS".encode()+bytes([10]));print(s.recv(200).decode())'
    const hs1 = (() => { const r = spawnSync('python3', ['-c', pyCode], { encoding: 'utf8', timeout: 10000 }); return { out: r.stdout || '' } })()
    const stLine = (hs1.out.split(String.fromCharCode(10))[0] || '').trim().split(/[ \t]+/)
    const corePid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8').trim()) : 0
    ok(tOn.status === 200 && tOn.json && tOn.json.ok === true, '原生 /tun 开启返回 ok=true', JSON.stringify(tOn.json || tOn.raw))
    ok(corePid > 0 && routeTestState(), 'helper 拉起 root TUN 内核且测试网段已被 utun 路由接管', 'corePid=' + corePid + ' utunRoutes=' + utunRoutesText().slice(0, 320))
    const coreUser = corePid > 0 ? execFileSync('/bin/ps', ['-o', 'user=', '-p', String(corePid)], { encoding: 'utf8' }).trim() : ''
    ok(coreUser === 'root', 'TUN 内核确为 root 权限运行', coreUser)

    const tOff = await sockReq(appSock, 'POST', '/tun', 'enable=0', 150000)
    await sleep(2000)
    const cfgOff = fs.readFileSync(path.join(ud, 'config.yaml'), 'utf8')
    const hasTunTrue = cfgOff.includes('tun:') && /enable:\s*true/.test(cfgOff.split('tun:')[1].slice(0, 200))
    const stAfterOff = await sockReq(appSock, 'GET', '/status', '', 5000)
    const tunStillActive = stAfterOff.json ? stAfterOff.json.tunActive : true
    ok(tOff.status === 200 && tOff.json?.ok === true && !hasTunTrue && !routeTestState() && tunStillActive === false, '关闭 TUN 后 config.yaml 撤除 tun.enable 且测试路由完全释放、tunActive=false', JSON.stringify(tOff.json))
  } finally {
    try { app.kill('SIGKILL') } catch {}
    sudoExec(['pkill -9 -f ' + JSON.stringify(ud + '/config.yaml') + ' || true', 'pkill -9 -f ' + JSON.stringify(helperConf) + ' || true', 'exit 0'].join('\n'))
    const afterProxy = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8' })
    ok(beforeProxy === afterProxy, '测试全程系统真实代理完全未变')
    fs.rmSync(base, { recursive: true, force: true })
  }
  console.log('TUN_E2E pass=' + pass + ' fail=' + fail)
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })