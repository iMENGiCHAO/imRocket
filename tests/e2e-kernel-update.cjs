/* 内核在线升级真机隔离 E2E：/kernel-update -> 下载进度 -> 校验 -> 安装 -> 开启连接验证新内核版本 */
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
  const base = fs.mkdtempSync('/tmp/kupd-e2e-')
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
  const env = { ...process.env, IMROCKET_ALLOW_TEST_LOCK: '1', IMROCKET_USER_DATA: ud, IMROCKET_SOCKET: sock, IMROCKET_HELPER_SOCKET: path.join(base, 'h.sock'), IMROCKET_NETWORKSETUP: ns, FAKE_NS_DIR: path.join(base, 'ns'), IMROCKET_RESOURCES_DIR: RES, IMROCKET_CORE_UPDATE_PROXY: process.env.IMROCKET_CORE_UPDATE_PROXY || 'http://127.0.0.1:7897' }
  delete env.ELECTRON_RUN_AS_NODE
  const app = spawn(BIN, ['--menubar'], { env, stdio: 'ignore' })
  app.on('error', () => {})
  try {
    let up = false
    for (let i = 0; i < 100; i++) { const r = await sockReq(sock, 'GET', '/ping', '', 2000); if (r.status === 200) { up = true; break } await sleep(100) }
    ok(up, '隔离原生壳控制面就绪')
    const before = execFileSync(path.join(RES, 'bin/mihomo-x64'), ['-v'], { encoding: 'utf8' }).trim().split('\n')[0]
    ok(/v\d+\.\d+/.test(before), '当前 mihomo 内核版本可读取', before)
    const kick = await sockReq(sock, 'POST', '/kernel-update', '', 20000)
    ok(kick.status === 200 && kick.json && kick.json.ok === true, '/kernel-update 成功启动', JSON.stringify(kick.json))
    let phases = new Set(), sawProgress = false, final = null
    const t0 = Date.now()
    while (Date.now() - t0 < 600000) {
      const r = await sockReq(sock, 'GET', '/kernel-update-status', '', 5000)
      const st = r.json && r.json.status || {}
      if (st.phase) phases.add(st.phase)
      if (st.phase === 'downloading' && Number(st.percent) > 0) sawProgress = true
      if (st.phase === 'done' || st.phase === 'error') { final = st; break }
      await sleep(1000)
    }
    ok(!!final, '内核升级流程结束（未超时）', final ? JSON.stringify(final) : 'timeout')
    ok(sawProgress, '升级过程中收到真实下载进度（percent>0）')
    ok(phases.has('downloading') && (phases.has('verifying') || phases.has('installing') || phases.has('restarting')), '状态机经过 downloading 与后续阶段', [...phases].join('>'))
    if (final && final.phase === 'done') {
      const ptr = path.join(ud, 'kernel-bin-mihomo.path')
      ok(fs.existsSync(ptr) && fs.readFileSync(ptr, 'utf8').trim().length > 0, '用户目录内核指针已写入', fs.existsSync(ptr) ? fs.readFileSync(ptr, 'utf8').trim() : 'missing')
      const on = await sockReq(sock, 'POST', '/on', '', 90000)
      ok(on.status === 200, '升级后开启连接成功', JSON.stringify(on.json))
      const st1 = (await sockReq(sock, 'GET', '/status', '', 5000)).json || {}
      ok(st1.coreRunning === true && String(st1.coreVersion || '') !== '' && !before.includes(String(st1.coreVersion || '').replace(/^v/, '')), '开启后运行的是升级后的新内核', 'before=' + before + ' after=' + st1.coreVersion)
    }
  } finally {
    try { await sockReq(sock, 'POST', '/off', '', 20000) } catch {}
    try { app.kill('SIGKILL') } catch {}
    try { execFileSync('pkill', ['-9', '-f', ud + '/config']) } catch {}
    try { fs.rmSync(base, { recursive: true, force: true }) } catch {}
  }
  console.log('KERNEL_UPDATE_E2E pass=' + pass + ' fail=' + fail)
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })