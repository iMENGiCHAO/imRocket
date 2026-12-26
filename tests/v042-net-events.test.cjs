/* v0.4.2 事件驱动场景监听（net-events）单测 + 接线门禁
 * 运行: node tests/v042-net-events.test.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-v042-events-'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })

esbuild.buildSync({
  entryPoints: [path.join(base, 'src/main/net-events.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'net-events.cjs'),
  nodePaths: [path.join(base, 'node_modules')]
})
const NE = require(path.join(tmp, 'net-events.cjs'))

let pass = 0, fail = 0
const failures = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function test(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }

let pidSeq = 1000
class FakeChild extends EventEmitter {
  constructor() {
    super()
    this.pid = ++pidSeq
    this.stdout = new EventEmitter()
    this.stderr = new EventEmitter()
    this.kills = []
    this.exited = false
  }
  kill(sig) { this.kills.push(sig || 'SIGTERM'); return true }
  emitExit(code = 0, signal = null) { if (this.exited) return; this.exited = true; this.emit('exit', code, signal) }
  write(s) { this.stdout.emit('data', Buffer.from(s)) }
}

(async () => {
  console.log('\n== A. 路由事件行解析 ==')
  await test('解析 RTM_IFINFO / RTM_NEWADDR / RTM_DELADDR / RTM_ADD / RTM_DELETE / RTM_CHANGE', () => {
    eq(NE.parseRouteEventLine('RTM_IFINFO: Interface en0 ...'), 'ifinfo')
    eq(NE.parseRouteEventLine('RTM_NEWADDR: New Address: len 20'), 'newaddr')
    eq(NE.parseRouteEventLine('RTM_DELADDR: Delete Address'), 'deladdr')
    eq(NE.parseRouteEventLine('RTM_ADD: Add Route: len 140'), 'add')
    eq(NE.parseRouteEventLine('RTM_DELETE: Delete Route: len 140'), 'delete')
    eq(NE.parseRouteEventLine('RTM_CHANGE: Change metrics'), 'change')
    eq(NE.parseRouteEventLine('RTM_GET: Report Routes'), 'other')
    eq(NE.parseRouteEventLine('got message of size 140'), null)
    eq(NE.parseRouteEventLine(''), null)
  })
  await test('只有网络路径类事件算 significant', () => {
    for (const k of ['ifinfo', 'newaddr', 'deladdr', 'add', 'delete', 'change']) ok(NE.isSignificantRouteEvent(k), k)
    ok(!NE.isSignificantRouteEvent('other'))
    ok(!NE.isSignificantRouteEvent(null))
  })

  console.log('\n== B. 去抖 / 节流 / 预热 / 停止 ==')
  await test('预热期事件只计数不触发；预热后突发事件合并为一次触发', async () => {
    const children = []
    const triggers = []
    const m = NE.createRouteMonitor({
      spawnFn: () => { const c = new FakeChild(); children.push(c); return c },
      onTrigger: (reason, kind) => triggers.push({ reason, kind }),
      warmupMs: 40, debounceMs: 15, minGapMs: 55, restartMinMs: 20, restartMaxMs: 60
    })
    m.start()
    ok(m.isRunning(), '启动后 running')
    eq(m.getStats().starts, 1)
    children[0].write('RTM_DELETE: Delete Route: warmup noise\n')
    await sleep(15)
    eq(triggers.length, 0, '预热期不应触发')
    ok(m.getStats().events === 1, '预热期事件仍应计数')
    await sleep(35)
    children[0].write('RTM_IFINFO: en0\nRTM_NEWADDR: a\nRTM_NEWADDR: b\nRTM_CHANGE: c\n')
    await sleep(35)
    eq(triggers.length, 1, '突发事件应合并为一次触发')
    eq(triggers[0].reason, 'route:change')
    const st = m.getStats()
    eq(st.triggers, 1); eq(st.byKind.ifinfo, 1); eq(st.byKind.newaddr, 2); eq(st.byKind.change, 1)
    eq(st.events, 5)
    // 最小间隔内再次事件 → 尾部补触发
    children[0].write('RTM_NEWADDR: c\n')
    await sleep(75)
    eq(triggers.length, 2, '最小间隔后应补触发一次')
    m.stop()
    eq(m.isRunning(), false, 'stop 后 running=false')
    ok(children[0].kills.includes('SIGTERM'), 'stop 应发 SIGTERM')
    children[0].write('RTM_NEWADDR: after stop\n')
    await sleep(30)
    eq(triggers.length, 2, 'stop 后事件不再触发')
  })
  await test('stdout 分片 / CRLF 行边界正确解析', async () => {
    const children = []; const triggers = []
    const m = NE.createRouteMonitor({
      spawnFn: () => { const c = new FakeChild(); children.push(c); return c },
      onTrigger: (r, k) => triggers.push(r), warmupMs: 0, debounceMs: 5, minGapMs: 5, restartMinMs: 20
    })
    m.start()
    children[0].write('RTM_IF')
    children[0].write('INFO: en1\r\nRTM_NEW')
    children[0].write('ADDR: x\r\n')
    await sleep(30)
    eq(m.getStats().byKind.ifinfo, 1)
    eq(m.getStats().byKind.newaddr, 1)
    eq(triggers.length, 1)
    m.stop()
  })

  console.log('\n== C. 子进程异常退出自动重启与退避 ==')
  await test('子进程退出按退避重启；stop 后不再重启', async () => {
    const children = []
    const m = NE.createRouteMonitor({
      spawnFn: () => { const c = new FakeChild(); children.push(c); return c },
      onTrigger: () => {}, warmupMs: 0, debounceMs: 5, minGapMs: 5, restartMinMs: 15, restartMaxMs: 40
    })
    m.start()
    eq(children.length, 1)
    children[0].emitExit(1, null)
    eq(m.isRunning(), false)
    ok(m.getStats().backoffMs >= 15 && m.getStats().backoffMs <= 40, 'backoff=' + m.getStats().backoffMs)
    await sleep(35)
    eq(children.length, 2, '第一次重启应发生')
    eq(m.getStats().restarts, 1); eq(m.getStats().exits, 1); ok(m.isRunning())
    children[1].emitExit(0, 'SIGTERM')
    await sleep(65)
    eq(children.length, 3, '第二次重启应发生（退避后）')
    eq(m.getStats().restarts, 2)
    m.stop()
    children[2].emitExit(0, null)
    await sleep(80)
    eq(children.length, 3, 'stop 后退出不得重启')
    eq(m.getStats().running, false)
  })
  await test('spawn 抛错不崩溃并进入退避；stop 清理定时器', async () => {
    let calls = 0
    const m = NE.createRouteMonitor({
      spawnFn: () => { calls++; throw new Error('spawn EACCES') },
      onTrigger: () => {}, warmupMs: 0, debounceMs: 5, restartMinMs: 12, restartMaxMs: 24
    })
    m.start()
    ok(m.getStats().lastError.includes('spawn EACCES'), '记录 lastError')
    await sleep(30)
    ok(calls >= 2, '应尝试重启，calls=' + calls)
    m.stop()
    const after = calls
    await sleep(50)
    eq(calls, after, 'stop 后不再 spawn')
  })
  await test('stop 幂等；重复 start 不重复拉起子进程', async () => {
    const children = []
    const m = NE.createRouteMonitor({ spawnFn: () => { const c = new FakeChild(); children.push(c); return c }, onTrigger: () => {}, warmupMs: 0, debounceMs: 5, minGapMs: 5, restartMinMs: 15 })
    m.start(); m.start(); m.start()
    eq(children.length, 1, '重复 start 只拉一个子进程')
    m.stop(); m.stop(); m.stop()
    ok(children[0].kills.length >= 1)
    eq(m.getStats().running, false)
  })

  console.log('\n== D. 主进程 / 渲染层 / 诊断接线门禁 ==')
  const rd = (rel) => fs.readFileSync(path.join(base, rel), 'utf-8')
  await test('主进程：事件驱动监听接线 + 退出清理', () => {
    const main = rd('src/main/index.ts')
    ok(main.includes("from './net-events'") && main.includes('createRouteMonitor('), '未接入 RouteMonitor')
    ok(main.includes('ensureNetSceneWatcher()') && main.includes('netSceneWatcherDesired()'), '缺按需启停逻辑')
    ok(main.includes('startNetSceneWatcher()'), '缺启动入口')
    ok(main.includes('stopNetSceneWatcher()') && main.includes('stopSoakMonitor()'), '退出未清理监听与长稳监测')
    ok(main.includes("powerMonitor.on('resume', () => { ensureNetSceneWatcher()"), '唤醒未重置监听')
    ok(main.includes("ipcMain.handle('soak:stats'"), '缺 soak:stats IPC')
    ok(main.includes('soak: summarizeSoak(soakState)'), '诊断导出缺 soak 摘要')
    ok(main.includes('soak-stats.json'), '缺长稳落盘文件')
    ok(!main.includes('netSceneTimer'), '不应再有旧 10 秒轮询定时器')
    ok(main.includes('startSoakMonitor()'), '启动未开启长稳监测')
    ok(main.includes('if (patch.mode !== undefined || patch.netScenes !== undefined) ensureNetSceneWatcher()'), '设置保存未同步监听启停')
  })
  await test('preload / env / ScenesView / SettingsView / 诊断模块全部接线', () => {
    ok(rd('src/preload/index.ts').includes('soakStats:'), 'preload 缺 soakStats')
    ok(rd('src/renderer/src/env.d.ts').includes('soakStats:'), 'env.d.ts 缺 soakStats')
    const sv = rd('src/renderer/src/views/ScenesView.vue')
    ok(sv.includes('网络路径监听') && sv.includes('事件驱动') && sv.includes('最近触发'), '场景页缺事件监听状态')
    ok(sv.includes('onNetScene(') && sv.includes('onUnmounted('), '场景页缺事件监听刷新/卸载清理')
    ok(!sv.includes('每 10 秒检测一次网络变化'), '场景页仍残留旧 10 秒轮询文案')
    const stv = rd('src/renderer/src/views/SettingsView.vue')
    ok(stv.includes('长稳监测') && stv.includes('soakStats()'), '设置页缺长稳监测入口')
    const diag = rd('src/main/diagnostics.ts')
    ok(diag.includes('soak?:') && diag.includes('soak: input.soak'), '诊断模块缺 soak 字段')
  })

  console.log('\n==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
})().catch((e) => { console.log('FATAL ' + (e && e.stack)); process.exit(1) })