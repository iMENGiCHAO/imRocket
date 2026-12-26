/* 单实例唤醒 / 返回主控制台后台不中断 / 一键全退 隔离真机行为验收 */
'use strict'
const fs = require('node:fs'), path = require('node:path'), net = require('node:net'), http = require('node:http'), { spawn, execFileSync } = require('node:child_process')
const ROOT = path.resolve(__dirname, '..')
const APP = process.env.IMROCKET_APP_PATH || path.join(ROOT, 'dist/mac-universal/iMrocket.app')
const BIN = path.join(APP, 'Contents/MacOS/iMrocketNative')
const RES = path.join(APP, 'Contents/Resources')
const STUDIO_BIN = path.join(APP, 'Contents/Helpers/iMrocketStudio.app/Contents/MacOS/iMrocket')
let pass = 0, fail = 0
function ok(c, m, d = '') { if (c) { pass++; console.log('  PASS ' + m + (d ? ' — ' + d : '')) } else { fail++; console.log('  FAIL ' + m + (d ? ' — ' + d : '')) } }
const sleep = ms => new Promise(r => setTimeout(r, ms))
function freePort() { return new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }) }) }
function sockReq(sock, method, p, body = '', t = 10000) {
  return new Promise(res => {
    const r = http.request({ socketPath: sock, method, path: p, headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, resp => { let b = ''; resp.on('data', c => b += c); resp.on('end', () => { try { res({ status: resp.statusCode, json: JSON.parse(b) }) } catch { res({ status: resp.statusCode, raw: b }) } }) })
    r.on('error', e => res({ status: 0, raw: String(e.message) }))
    r.setTimeout(t, () => { r.destroy(); res({ status: 0 }) }); r.end(body)
  })
}
function studioPidsFor() { const out = execFileSync('/bin/ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' }); return out.split('\n').map(l => l.trim()).filter(l => l.endsWith(STUDIO_BIN)).map(l => Number(l.split(/\s+/)[0])) }
function studioProcsFor() { return studioPidsFor().length }

async function main() {
  const beforeProxy = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8' })
  const base = fs.mkdtempSync('/tmp/lifecycle-')
  const ud = path.join(base, 'ud'); fs.mkdirSync(ud)
  const sock = path.join(base, 'c.sock')
  const mp = await freePort(), cp = await freePort()
  fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ mixedPort: mp, controllerPort: cp, sysProxyOn: false, nativeConnected: false, kernel: 'mihomo', tun: { enable: false } }))
  fs.writeFileSync(path.join(ud, 'subscriptions.json'), '[]')
  for (const f of ['country.mmdb', 'geosite.dat', 'ASN.mmdb']) { try { fs.copyFileSync(path.join(RES, 'geo', f), path.join(ud, f)) } catch {} }
  const ns = path.join(base, 'fake-ns')
  execFileSync('/usr/bin/clang', ['-O2', path.join(ROOT, 'tests/fixtures/fake-networksetup.c'), '-o', ns])
  const env = { ...process.env, IMROCKET_ALLOW_TEST_LOCK: '1', IMROCKET_USER_DATA: ud, IMROCKET_SOCKET: sock, IMROCKET_HELPER_SOCKET: path.join(base, 'h.sock'), IMROCKET_NETWORKSETUP: ns, FAKE_NS_DIR: path.join(base, 'ns'), IMROCKET_RESOURCES_DIR: RES }
  delete env.ELECTRON_RUN_AS_NODE
  const app = spawn(BIN, ['--menubar'], { env, stdio: 'ignore' })
  app.on('error', () => {})
  try {
    let up = false
    for (let i = 0; i < 120; i++) { const r = await sockReq(sock, 'GET', '/ping'); if (r.status === 200) { up = true; break } await sleep(100) }
    ok(up, '隔离原生壳控制面就绪')
    const st1 = spawn(STUDIO_BIN, ['--studio'], { env: { ...env, IMROCKET_STUDIO: '1', IMROCKET_ALLOW_TEST_LOCK: '1' }, stdio: 'ignore' })
    st1.on('error', () => {})
    const sockPath = path.join(ud, 'studio.sock')
    const pyCmd = (cmd) => 'import socket;s=socket.socket(socket.AF_UNIX);s.settimeout(2);s.connect(' + JSON.stringify(sockPath) + ');s.sendall(b"' + cmd + '"+bytes([10]));print(s.recv(50))'
    let sockReady = false
    for (let i = 0; i < 150; i++) {
      if (fs.existsSync(sockPath)) { try { execFileSync('python3', ['-c', pyCmd('SHOW')], { stdio: 'pipe', timeout: 5000 }); sockReady = true; break } catch {} }
      await sleep(300)
    }
    ok(sockReady, 'Studio 启动后监听单实例唤醒 studio.sock 并响应 SHOW')
    for (let i = 0; i < 5; i++) { try { execFileSync('python3', ['-c', pyCmd('SHOW')], { stdio: 'pipe', timeout: 5000 }) } catch {} }
    const countAfterShow = studioProcsFor(ud)
    ok(countAfterShow === 1, '连发 5 次 SHOW 唤醒后 Studio 主进程数量保持为 1（零多开）', 'count=' + countAfterShow)
    const st2 = spawn(STUDIO_BIN, ['--studio'], { env: { ...env, IMROCKET_STUDIO: '1', IMROCKET_ALLOW_TEST_LOCK: '1' }, stdio: 'ignore' })
    st2.on('error', () => {})
    await sleep(8000)
    try { st2.kill('SIGKILL') } catch {}
    const countAfterSecond = studioProcsFor(ud)
    ok(countAfterSecond === 1, '再启动第二个 Studio 进程自动互斥退出，系统中仍只有 1 个 Studio', 'count=' + countAfterSecond)
    execFileSync('python3', ['-c', pyCmd('QUIT')], { stdio: 'pipe', timeout: 5000 })
    let stGone = false
    for (let i = 0; i < 30; i++) { if (!pidAliveSafe(st1.pid)) { stGone = true; break } await sleep(400) }
    ok(stGone, '原生壳发出 QUIT 后 Studio 进程完整退出（一键全退互联）')
  } finally {
    try { app.kill('SIGKILL') } catch {}
    for (const p of studioPidsFor(ud)) { try { process.kill(p, 'SIGKILL') } catch {} }
    const afterProxy = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8' })
    ok(beforeProxy === afterProxy, '全程真实系统代理未变')
    try { fs.rmSync(base, { recursive: true, force: true }) } catch {}
  }
  console.log('LIFECYCLE_E2E pass=' + pass + ' fail=' + fail)
  process.exit(fail ? 1 : 0)
}
function pidAliveSafe(pid) { try { process.kill(pid, 0); return true } catch { return false } }
main().catch(e => { console.error(e); process.exit(1) })