/* 异常退出生命周期守护门禁：
 * 1) 快照 TSV 编码（服务名空格/特殊字符安全）；
 * 2) 主进程被强杀后：守护回收普通内核、按基线还原系统代理并清理快照；
 * 3) 其他程序已启用代理时不覆盖（安全约束与 restoreServices 一致）；
 * 4) 正常停止信号下守护直接退出，不碰内核与快照。
 * 运行: node tests/lifecycle-guard.test.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')
let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
const queue = []
function test(name, fn) { queue.push([name, fn]) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function alive(pid) { try { process.kill(pid, 0); return true } catch (e) { return e && e.code === 'EPERM' } }
async function waitFor(fn, timeout = 6000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) { if (await fn()) return true; await sleep(40) }
  return false
}
function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}

async function runTests() {
  const lg = loadBundle('src/main/lifecycle-guard.ts')
  const coreSrc = fs.readFileSync(path.join(base, 'src/main/core.ts'), 'utf-8')
  const spSrc = fs.readFileSync(path.join(base, 'src/main/sysproxy.ts'), 'utf-8')

  test('快照 TSV：0x1f 分隔保留空格与空字段，异常字符被清洗', () => {
    const snap = [{
      service: 'USB 10/100/1000 LAN',
      http: { enabled: false, server: '', port: 0 },
      https: { enabled: true, server: '127.0.0.1', port: 8080 },
      socks: { enabled: false, server: '', port: 0 }
    }]
    const lines = lg.serializeGuardSnapshot(snap).trim().split('\n')
    ok(lines.length === 3, '应输出 3 个协议行')
    const cols = lines[0].split('\u001f')
    ok(cols[0] === 'USB 10/100/1000 LAN' && cols[1] === 'http' && cols[2] === '0' && cols[3] === '' && cols[4] === '0', 'http 列错误: ' + JSON.stringify(cols))
    const cols1 = lines[1].split('\u001f')
    ok(cols1[1] === 'https' && cols1[2] === '1' && cols1[3] === '127.0.0.1' && cols1[4] === '8080', 'https 列错误: ' + JSON.stringify(cols1))
    ok(!lg.serializeGuardSnapshot([{ service: 'A\tB\nC', http: { enabled: false, server: '', port: 0 }, https: { enabled: false, server: '', port: 0 }, socks: { enabled: false, server: '', port: 0 } }]).includes('\t'), '分隔符/换行应被清洗')
  })

  test('守护脚本接线：内核启动成功后拉起，停止/退出时结束，快照清理同步 TSV', () => {
    ok(/startLifecycleGuard\(proc\.pid/.test(coreSrc), '内核就绪后未启动守护')
    ok(/export async function stopCore\(\): Promise<void> \{[\s\S]*?stopLifecycleGuard\(\)/.test(coreSrc), 'stopCore 未停止守护')
    ok(/detached:\s*true/.test(coreSrc) && /guardScript\(\)/.test(coreSrc), '守护未以 detached 方式运行')
    ok(spSrc.includes('serializeGuardSnapshot') && spSrc.includes('sysproxy-guard.tsv'), 'sysproxy 未写出守护 TSV 快照')
    ok(/clearSnapshot\(\): void \{[\s\S]*?sysproxy-guard\.tsv|clearSnapshot\(\): void \{[\s\S]*?guardSnapshotPath\(\)/.test(spSrc), 'clearSnapshot 未清理守护 TSV')
  })

  test('主进程强杀：守护回收内核、按基线还原全部协议并删除快照', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-guard-crash-'))
    const log = path.join(tmp, 'ns.log')
    const fakeNs = path.join(tmp, 'fake-networksetup.sh')
    fs.writeFileSync(fakeNs, '#!/bin/sh\n' +
      'if [ "$1" = "-getwebproxy" ] || [ "$1" = "-getsecurewebproxy" ] || [ "$1" = "-getsocksfirewallproxy" ]; then\n' +
      '  echo "Enabled: ${FAKE_ENABLED:-No}"; echo "Server: ${FAKE_SERVER:-}"; echo "Port: ${FAKE_PORT:-0}"; exit 0\n' +
      'fi\n' +
      'printf "%s|" "$@" >> "$FAKE_LOG"; echo >> "$FAKE_LOG"\n', { mode: 0o755 })
    const snapJson = path.join(tmp, 'sysproxy-snapshot.json')
    const snapTsv = path.join(tmp, 'sysproxy-guard.tsv')
    const stop = path.join(tmp, 'core-guard.stop')
    fs.writeFileSync(snapJson, JSON.stringify([{ service: 'Wi-Fi' }]))
    fs.writeFileSync(snapTsv, lg.serializeGuardSnapshot([{
      service: 'Wi-Fi',
      http: { enabled: false, server: '', port: 0 },
      https: { enabled: false, server: '', port: 0 },
      socks: { enabled: false, server: '', port: 0 }
    }]))
    const app = spawn('/bin/sleep', ['30'], { stdio: 'ignore' })
    const core = spawn('/bin/sleep', ['30'], { stdio: 'ignore' })
    const guard = spawn('/bin/sh', ['-c', lg.guardScript(), 'xhj', String(app.pid), String(core.pid), snapJson, snapTsv, stop, '7897'], {
      env: { ...process.env, IMROCKET_NETWORKSETUP: fakeNs, IMROCKET_GUARD_INTERVAL: '0.05', FAKE_LOG: log }, stdio: 'ignore'
    })
    try {
      await sleep(150)
      const appGone = new Promise((resolve) => app.once('exit', resolve))
      app.kill('SIGKILL')
      await Promise.race([appGone, sleep(2000)])
      ok(await waitFor(() => guard.exitCode !== null, 60000), '守护未在主进程消失后退出')
      ok(await waitFor(() => !alive(core.pid), 5000), '守护未回收孤儿内核')
      const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf-8').trim().split('\n').filter(Boolean) : []
      ok(lines.length === 6, '应依次还原 3 个协议（set+off 共 6 条命令），实际 ' + lines.length + ': ' + lines.join(' / '))
      ok(lines[0] === '-setwebproxy|Wi-Fi||0|' && lines[1] === '-setwebproxystate|Wi-Fi|off|', 'http 还原命令异常: ' + lines[0] + ' / ' + lines[1])
      ok(lines[4] === '-setsocksfirewallproxy|Wi-Fi||0|', 'socks 还原命令异常: ' + lines[4])
      ok(!fs.existsSync(snapJson) && !fs.existsSync(snapTsv), '还原成功后应清理 JSON 与 TSV 快照')
    } finally {
      try { app.kill('SIGKILL') } catch { /* ignore */ }
      try { core.kill('SIGKILL') } catch { /* ignore */ }
      try { guard.kill('SIGKILL') } catch { /* ignore */ }
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  test('守护不覆盖其他程序已启用的代理（外部 8888）', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-guard-foreign-'))
    const log = path.join(tmp, 'ns.log')
    const fakeNs = path.join(tmp, 'fake-networksetup.sh')
    fs.writeFileSync(fakeNs, '#!/bin/sh\n' +
      'if [ "$1" = "-getwebproxy" ] || [ "$1" = "-getsecurewebproxy" ] || [ "$1" = "-getsocksfirewallproxy" ]; then\n' +
      '  echo "Enabled: Yes"; echo "Server: 10.0.0.1"; echo "Port: 8888"; exit 0\n' +
      'fi\n' +
      'printf "%s|" "$@" >> "$FAKE_LOG"; echo >> "$FAKE_LOG"\n', { mode: 0o755 })
    const snapJson = path.join(tmp, 'sysproxy-snapshot.json')
    const snapTsv = path.join(tmp, 'sysproxy-guard.tsv')
    const stop = path.join(tmp, 'core-guard.stop')
    fs.writeFileSync(snapJson, '[]')
    fs.writeFileSync(snapTsv, lg.serializeGuardSnapshot([{
      service: 'Wi-Fi',
      http: { enabled: false, server: '', port: 0 },
      https: { enabled: false, server: '', port: 0 },
      socks: { enabled: false, server: '', port: 0 }
    }]))
    const app = spawn('/bin/sleep', ['30'], { stdio: 'ignore' })
    const core = spawn('/bin/sleep', ['30'], { stdio: 'ignore' })
    const guard = spawn('/bin/sh', ['-c', lg.guardScript(), 'xhj', String(app.pid), String(core.pid), snapJson, snapTsv, stop, '7897'], {
      env: { ...process.env, IMROCKET_NETWORKSETUP: fakeNs, IMROCKET_GUARD_INTERVAL: '0.05', FAKE_LOG: log }, stdio: 'ignore'
    })
    try {
      await sleep(150)
      const appGone = new Promise((resolve) => app.once('exit', resolve))
      app.kill('SIGKILL')
      await Promise.race([appGone, sleep(2000)])
      ok(await waitFor(() => guard.exitCode !== null, 60000), '守护未退出')
      ok(!fs.existsSync(log) || fs.readFileSync(log, 'utf-8').trim() === '', '不应写入外部代理设置')
      ok(await waitFor(() => !alive(core.pid), 5000), '仍应回收内核')
    } finally {
      try { app.kill('SIGKILL') } catch { /* ignore */ }
      try { core.kill('SIGKILL') } catch { /* ignore */ }
      try { guard.kill('SIGKILL') } catch { /* ignore */ }
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  test('正常停止信号：守护立即退出，不杀内核不改代理', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-guard-stop-'))
    const snapJson = path.join(tmp, 'sysproxy-snapshot.json')
    const snapTsv = path.join(tmp, 'sysproxy-guard.tsv')
    const stop = path.join(tmp, 'core-guard.stop')
    fs.writeFileSync(snapJson, '[]')
    fs.writeFileSync(snapTsv, '')
    fs.writeFileSync(stop, String(Date.now()))
    const app = spawn('/bin/sleep', ['30'], { stdio: 'ignore' })
    const core = spawn('/bin/sleep', ['30'], { stdio: 'ignore' })
    const guard = spawn('/bin/sh', ['-c', lg.guardScript(), 'xhj', String(app.pid), String(core.pid), snapJson, snapTsv, stop, '7897'], {
      env: { ...process.env, IMROCKET_GUARD_INTERVAL: '0.05' }, stdio: 'ignore'
    })
    try {
      ok(await waitFor(() => guard.exitCode !== null, 30000), '收到停止信号后守护未退出')
      ok(guard.exitCode === 0, '守护应正常退出，实际 code=' + guard.exitCode)
      ok(alive(core.pid), '正常停止信号不应误杀内核')
      ok(fs.existsSync(snapJson) && fs.existsSync(snapTsv), '正常停止信号不应删除快照（由主进程统一还原清理）')
    } finally {
      try { app.kill('SIGKILL') } catch { /* ignore */ }
      try { core.kill('SIGKILL') } catch { /* ignore */ }
      try { guard.kill('SIGKILL') } catch { /* ignore */ }
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  for (const [name, fn] of queue.splice(0)) {
    try { await fn(); pass++; console.log('  PASS ' + name) }
    catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
  }
  if (fail) { console.log('失败明细:'); failures.forEach(f => console.log(' - ' + f)) }
  console.log('PASS=' + pass + ' FAIL=' + fail)
  process.exit(fail ? 1 : 0)
}
runTests().catch((e) => { console.error(e); process.exit(1) })