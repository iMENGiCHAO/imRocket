/* 内核双向切换真机隔离 E2E：mihomo -> singbox -> mihomo -> singbox 连续 4 次切换验证 */
'use strict'
const fs = require('node:fs'), path = require('node:path'), net = require('node:net'), http = require('node:http'), { spawn, execFileSync } = require('node:child_process')
const ROOT = path.resolve(__dirname, '..')
const APP = process.env.IMROCKET_APP_PATH || path.join(ROOT, 'dist/mac-universal/iMrocket.app')
const BIN = path.join(APP, 'Contents/MacOS/iMrocketNative')
const RES = path.join(APP, 'Contents/Resources')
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

async function main() {
  const beforeProxy = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8' })
  const base = fs.mkdtempSync('/tmp/kswitch-')
  const ud = path.join(base, 'ud'); fs.mkdirSync(ud)
  const sock = path.join(base, 'c.sock')
  const mp = await freePort(), cp = await freePort()
  const u = Buffer.from('aes-128-gcm:p').toString('base64')
  const sub = 'ss://' + u + '@127.0.0.1:' + (mp + 10000) + '#LocalTest\n' +
    'vless://00000000-0000-0000-0000-000000000001@127.0.0.2:443?security=reality&type=tcp&flow=xtls-rprx-vision-udp443&sni=example.com#VisionUdpTest'
  fs.writeFileSync(path.join(ud, 'subscriptions.json'), JSON.stringify([{ id: 's1', name: 't', content: sub, nodeCount: 2 }]))
  fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ mixedPort: mp, controllerPort: cp, sysProxyOn: false, nativeConnected: false, kernel: 'mihomo', tun: { enable: false }, mode: 'rule' }))
  for (const f of ['country.mmdb', 'geosite.dat', 'ASN.mmdb']) { try { fs.copyFileSync(path.join(RES, 'geo', f), path.join(ud, f)) } catch {} }
  const ns = path.join(base, 'fake-ns')
  execFileSync('/usr/bin/clang', ['-O2', path.join(ROOT, 'tests/fixtures/fake-networksetup.c'), '-o', ns])
  const env = { ...process.env, IMROCKET_ALLOW_TEST_LOCK: '1', IMROCKET_USER_DATA: ud, IMROCKET_SOCKET: sock, IMROCKET_HELPER_SOCKET: path.join(base, 'h.sock'), IMROCKET_NETWORKSETUP: ns, FAKE_NS_DIR: path.join(base, 'ns'), IMROCKET_RESOURCES_DIR: RES }
  delete env.ELECTRON_RUN_AS_NODE
  const app = spawn(BIN, ['--menubar'], { env, stdio: 'ignore' })
  app.on('error', () => {})
  try {
    let up = false
    for (let i = 0; i < 100; i++) { const r = await sockReq(sock, 'GET', '/ping', '', 2000); if (r.status === 200) { up = true; break } await sleep(100) }
    ok(up, '隔离原生壳控制面就绪')
    // Turn on initial mihomo core so switch has a live running core to swap
    const on1 = await sockReq(sock, 'POST', '/on', '', 90000)
    ok(on1.status === 200, '初始 mihomo 内核拉起成功', JSON.stringify(on1.json))

    for (const target of ['sing-box', 'mihomo', 'sing-box', 'mihomo']) {
      const r = await sockReq(sock, 'POST', '/kernel', 'value=' + encodeURIComponent(target), 150000)
      await sleep(1500)
      const st = await sockReq(sock, 'GET', '/status', '', 5000)
      const info = st.json || {}
      const cfgPath = path.join(ud, target === 'sing-box' ? 'config.json' : 'config.yaml')
      const comm = info.corePid > 0 ? execFileSync('/bin/ps', ['-p', String(info.corePid), '-o', 'comm='], { encoding: 'utf8' }).trim() : ''
      const isSing = target === 'sing-box'
      ok(r.status === 200 && r.json?.ok === true && info.coreRunning === true && fs.existsSync(cfgPath) && (isSing ? comm.includes('sing-box') : comm.includes('mihomo')),
        '切换到 ' + target + ' 后真实运行目标内核且控制器在线',
        'http=' + r.status + ' ok=' + (r.json && r.json.ok) + ' msg=' + (r.json && r.json.message) + ' pid=' + info.corePid + ' comm=' + comm)
    }
  } finally {
    try { await sockReq(sock, 'POST', '/off', '', 20000) } catch {}
    try { app.kill('SIGKILL') } catch {}
    try { execFileSync('pkill', ['-9', '-f', ud + '/config']) } catch {}
    const afterProxy = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8' })
    ok(beforeProxy === afterProxy, '双向内核切换测试全程系统真实代理未变')
    try { fs.rmSync(base, { recursive: true, force: true }) } catch {}
  }
  console.log('KERNEL_SWITCH_E2E pass=' + pass + ' fail=' + fail)
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
