/* 彻底退出清理 E2E：/quit -> 原生壳退出、内核退出、Studio 退出、无残留进程 */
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
function sockReq(sock, method, p, body = '', t = 120000) {
  return new Promise(resolve => {
    const r = http.request({ socketPath: sock, method, path: p, headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, resp => { let b = ''; resp.on('data', c => b += c); resp.on('end', () => { try { resolve({ status: resp.statusCode, json: JSON.parse(b) }) } catch { resolve({ status: resp.statusCode, raw: b }) } }) })
    r.on('error', e => resolve({ status: 0, raw: String(e.message) }))
    r.setTimeout(t, () => { r.destroy(); resolve({ status: 0, raw: 'timeout' }) }); r.end(body)
  })
}
function alive(pid) { try { process.kill(pid, 0); return true } catch { return false } }
function procsMatching(marker) {
  try { const out = execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }); return out.split('\n').filter(l => l.includes(marker) && !l.includes('ps -axo')) } catch { return [] }
}
async function main() {
  const beforeProxy = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8' })
  const base = fs.mkdtempSync('/tmp/quit-e2e-')
  const ud = path.join(base, 'ud'); fs.mkdirSync(ud)
  const sock = path.join(base, 'c.sock')
  const mp = await freePort(), cp = await freePort()
  const u = Buffer.from('aes-128-gcm:p').toString('base64')
  const sub = 'ss://' + u + '@127.0.0.1:' + (mp + 10000) + '#LocalTest'
  fs.writeFileSync(path.join(ud, 'subscriptions.json'), JSON.stringify([{ id: 's1', name: 't', content: sub, nodeCount: 1 }]))
  fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ mixedPort: mp, controllerPort: cp, sysProxyOn: false, nativeConnected: false, kernel: 'mihomo', tun: { enable: false }, mode: 'rule' }))
  for (const f of ['country.mmdb', 'geosite.dat', 'ASN.mmdb']) { try { fs.copyFileSync(path.join(RES, 'geo', f), path.join(ud, f)) } catch {} }
  const ns = path.join(base, 'fake-ns')
  execFileSync('/usr/bin/clang', ['-O2', path.join(ROOT, 'tests/fixtures/fake-networksetup.c'), '-o', ns])
  const env = { ...process.env, IMROCKET_ALLOW_TEST_LOCK: '1', IMROCKET_USER_DATA: ud, IMROCKET_SOCKET: sock, IMROCKET_HELPER_SOCKET: path.join(base, 'h.sock'), IMROCKET_NETWORKSETUP: ns, FAKE_NS_DIR: path.join(base, 'ns'), IMROCKET_RESOURCES_DIR: RES }
  delete env.ELECTRON_RUN_AS_NODE
  const app = spawn(BIN, ['--menubar'], { env, stdio: 'ignore' }); app.on('error', () => {})
  let studio = null
  try {
    let up = false
    for (let i = 0; i < 120; i++) { const r = await sockReq(sock, 'GET', '/ping', '', 2000); if (r.status === 200) { up = true; break } await sleep(100) }
    ok(up, '隔离原生壳控制面就绪')
    const on = await sockReq(sock, 'POST', '/on', '', 90000)
    ok(on.status === 200, '内核已启动', JSON.stringify(on.json))
    const st = (await sockReq(sock, 'GET', '/status', '', 5000)).json || {}
    const corePid = Number(st.corePid || 0)
    ok(corePid > 0, '已拿到内核 PID', String(corePid))
    studio = spawn(STUDIO_BIN, ['--studio'], { env: { ...env, IMROCKET_STUDIO: '1' }, stdio: 'ignore' }); studio.on('error', () => {})
    const studioSock = path.join(ud, 'studio.sock')
    let ready = false
    for (let i = 0; i < 150; i++) { if (fs.existsSync(studioSock)) { ready = true; break } await sleep(200) }
    ok(ready, 'Studio 已启动并监听单实例 socket')
    await sleep(1500)
    const q = await sockReq(sock, 'POST', '/quit', '', 10000)
    ok(q.status === 200 && q.json && q.json.ok === true, '/quit 控制路由被接受', JSON.stringify(q.json))
    let nativeGone = false, coreGone = false, studioGone = false
    for (let i = 0; i < 120; i++) { if (!alive(app.pid)) nativeGone = true; if (!alive(corePid)) coreGone = true; if (studio && !alive(studio.pid)) studioGone = true; if (nativeGone && coreGone && studioGone) break; await sleep(250) }
    ok(nativeGone, '退出后原生壳进程已消失')
    ok(coreGone, '退出后内核进程已消失')
    ok(studioGone, '退出后 Studio 进程已消失', studio ? 'pid=' + studio.pid : '')
    await sleep(600)
    const leftover = procsMatching(ud)
    ok(leftover.length === 0, '退出后无指向本 userData 的残留进程', leftover.slice(0, 3).join(' | ').slice(0, 300))
    const afterProxy = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8' })
    ok(beforeProxy === afterProxy, '退出全程真实系统代理未变')
  } finally {
    try { app.kill('SIGKILL') } catch {}
    try { if (studio) studio.kill('SIGKILL') } catch {}
    try { execFileSync('pkill', ['-9', '-f', ud]) } catch {}
    try { fs.rmSync(base, { recursive: true, force: true }) } catch {}
  }
  console.log('QUIT_CLEANUP_E2E pass=' + pass + ' fail=' + fail)
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })