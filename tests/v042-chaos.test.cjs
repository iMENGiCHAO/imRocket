/* v0.4.2 切网混沌 + 72 小时长稳加速测试
 * 1) 真实 RouteMonitor 状态机 + 假 route 子进程：200 次切网/突发事件/子进程反复退出重启，场景命中最终必须正确；
 * 2) 72 小时（4320 样本）加速长稳模拟：环形保留、内存/句柄趋势、崩溃记录、损坏恢复、落盘 0600 往返；
 * 3) 高频追加/摘要迭代不泄漏句柄与堆。
 * 运行: node tests/v042-chaos.test.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-v042-chaos-'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })
function bundle(rel, out) {
  esbuild.buildSync({ entryPoints: [path.join(base, rel)], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, out), nodePaths: [path.join(base, 'node_modules')] })
  return require(path.join(tmp, out))
}
const NE = bundle('src/main/net-events.ts', 'net-events.cjs')
const NS = bundle('src/main/net-scenes.ts', 'net-scenes.cjs')
const SOAK = bundle('src/main/soak.ts', 'soak.cjs')
const AF = bundle('src/main/atomic-file.ts', 'atomic-file.cjs')

let pass = 0, fail = 0
const failures = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function test(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }

let pidSeq = 5000
class FakeChild extends EventEmitter {
  constructor() { super(); this.pid = ++pidSeq; this.stdout = new EventEmitter(); this.stderr = new EventEmitter(); this.kills = []; this.exited = false }
  kill(sig) { this.kills.push(sig || 'SIGTERM'); return true }
  emitExit(code = 1, signal = null) { if (this.exited) return; this.exited = true; this.emit('exit', code, signal) }
  write(s) { this.stdout.emit('data', Buffer.from(s)) }
}

(async () => {
  console.log('\n== A. 切网混沌：200 次网络切换 / 突发路由事件 / 子进程反复崩溃 ==')
  await test('200 次切网混沌后命中场景正确、事件被去抖节流、子进程退避自愈、停止后零触发', async () => {
    const scenes = [
      { id: 'home', name: '家里', kind: 'wifi', ssid: 'Home-5G', mode: 'direct' },
      { id: 'corp', name: '公司', kind: 'wifi', ssid: 'Corp-WiFi', mode: 'rule' },
      { id: 'cafe', name: '咖啡', kind: 'wifi', ssid: 'Cafe-Free', mode: 'global' },
      { id: 'def', name: '默认', kind: 'default', mode: 'rule' }
    ]
    let ctx = { ssid: 'Home-5G', cellularIface: '' }
    const children = []
    const applied = []
    let refreshCount = 0
    let lastError = null
    const m = NE.createRouteMonitor({
      spawnFn: () => { const c = new FakeChild(); children.push(c); return c },
      onTrigger: (reason) => {
        try {
          refreshCount++
          const sc = NS.matchNetScene(scenes, ctx)
          applied.push(sc ? sc.id : '')
        } catch (e) { lastError = e; throw e }
      },
      warmupMs: 20, debounceMs: 8, minGapMs: 12, restartMinMs: 10, restartMaxMs: 30
    })
    m.start()
    await sleep(35) // 过预热期
    const kinds = ['RTM_IFINFO', 'RTM_NEWADDR', 'RTM_DELADDR', 'RTM_CHANGE', 'RTM_ADD', 'RTM_DELETE']
    const ssids = ['Home-5G', 'Corp-WiFi', 'Cafe-Free', 'Home-5G', 'Corp-WiFi']
    const SWITCHES = 200
    let exits = 0
    for (let i = 0; i < SWITCHES; i++) {
      const c = children[children.length - 1]
      ctx = { ssid: ssids[i % ssids.length], cellularIface: '' }
      // 每次切换伴随 1~6 条路由消息（模拟真实切网时内核连发多条 RTM）
      let chunk = ''
      const burst = 1 + (i % 6)
      for (let j = 0; j < burst; j++) chunk += kinds[(i + j) % kinds.length] + ': route event ' + i + '/' + j + '\n'
      // 夹杂半行分片
      if (i % 11 === 5) {
        const cut = Math.floor(chunk.length / 2)
        let nl = chunk.lastIndexOf('\n', cut)
        if (nl < 0) nl = chunk.indexOf('\n')
        c.write(chunk.slice(0, nl + 1))
        c.write(chunk.slice(nl + 1))
      } else c.write(chunk)
      if (i % 29 === 28) { c.emitExit(1, null); exits++ } // 每 29 次切网模拟一次监听子进程崩溃
      await sleep(i % 9 === 0 ? 18 : 3)
    }
    await sleep(120) // 等待最后一次去抖/尾部触发
    if (lastError) throw lastError
    const finalScene = NS.matchNetScene(scenes, ctx)
    eq(finalScene.id, 'corp', '测试终点应命中公司场景')
    ok(applied.length > 0, '应至少触发一次场景刷新')
    eq(applied[applied.length - 1], 'corp', '混沌结束后最终应用场景必须正确')
    ok(applied.length < SWITCHES, '突发事件应被合并/节流，实际触发 ' + applied.length + '/' + SWITCHES)
    const st = m.getStats()
    ok(m.isRunning(), '混沌结束后监听应仍在运行')
    ok(st.restarts >= Math.floor(SWITCHES / 29), '子进程崩溃后应自动重启，restarts=' + st.restarts)
    eq(st.starts, st.restarts + 1, 'starts 应等于 restarts + 1')
    eq(st.exits, exits, '退出次数应等于注入的崩溃次数')
    ok(st.events >= SWITCHES, '事件计数应覆盖全部消息')
    const sumKinds = Object.values(st.byKind).reduce((a, b) => a + b, 0)
    eq(sumKinds, st.events, 'byKind 合计应等于 events')
    ok(refreshCount === applied.length, 'refresh 与 applied 计数一致')
    // 停止后不再触发、不再拉起子进程
    const beforeStop = children.length
    const beforeApplied = applied.length
    m.stop()
    eq(m.getStats().running, false)
    await sleep(70)
    eq(children.length, beforeStop, 'stop 后不得再拉起子进程')
    eq(applied.length, beforeApplied, 'stop 后不得再触发场景刷新')
  })
  await test('极短时间 60 条突发事件只触发一次（去抖合并上限）', async () => {
    let n = 0
    const children = []
    const m = NE.createRouteMonitor({
      spawnFn: () => { const c = new FakeChild(); children.push(c); return c },
      onTrigger: () => { n++ }, warmupMs: 0, debounceMs: 10, minGapMs: 20, restartMinMs: 20
    })
    m.start()
    for (let i = 0; i < 60; i++) children[0].write('RTM_IFINFO: burst ' + i + '\n')
    await sleep(50)
    eq(n, 1, '同一突发事件只应触发一次，实际 ' + n)
    eq(m.getStats().events, 60)
    eq(m.getStats().significantEvents, 60)
    m.stop()
  })
  await test('模式切换 50 轮（start/stop）无异常、无重复子进程残留', async () => {
    const children = []
    let triggered = 0
    for (let i = 0; i < 50; i++) {
      const m = NE.createRouteMonitor({
        spawnFn: () => { const c = new FakeChild(); children.push(c); return c },
        onTrigger: () => { triggered++ }, warmupMs: 0, debounceMs: 3, minGapMs: 3, restartMinMs: 5
      })
      m.start()
      children[children.length - 1].write('RTM_NEWADDR: x\n')
      if (i % 2 === 0) await sleep(8)
      m.stop()
    }
    const count = children.length
    await sleep(40)
    eq(children.length, count, '全部停止后不应再有新子进程')
    ok(children.every((c) => c.kills.includes('SIGTERM')), '每个子进程都应收到 SIGTERM')
    ok(triggered <= 50, '触发次数不应超过轮数')
  })

  console.log('\n== B. 72 小时长稳模拟（每分钟 1 样本 = 4320 条）==')
  const T0 = 1766000000000
  await test('4320 条 72 小时样本：窗口上限、均值/峰值/P95/内核状态/无泄漏判定正确', () => {
    let st = SOAK.emptySoakState(T0)
    for (let i = 0; i < SOAK.SOAK_MAX_SAMPLES; i++) {
      st = SOAK.appendSoakSample(st, {
        t: T0 + i * 60000,
        rssMB: 300 + Math.sin(i / 20) * 6,
        heapMB: 85 + Math.cos(i / 30) * 4,
        handles: 90 + (i % 3),
        lagMs: i === 1234 ? 48 : 2 + (i % 5) * 0.5,
        core: i % 500 !== 0,
        crashBytes: 4096
      })
    }
    eq(st.samples.length, 4320, '应保留 4320 条')
    eq(SOAK.SOAK_MAX_SAMPLES, 4320, '默认上限应为 4320（72h × 60/min）')
    const s = SOAK.summarizeSoak(st)
    eq(s.samples, 4320)
    ok(s.windowHours >= 71.9 && s.windowHours <= 72.0, 'windowHours=' + s.windowHours)
    ok(s.rssAvg >= 295 && s.rssAvg <= 305, 'rssAvg=' + s.rssAvg)
    ok(s.rssMax >= 305 && s.rssMax <= 307, 'rssMax=' + s.rssMax)
    ok(s.lagMax === 48, 'lagMax 应捕捉尖峰 48，实际 ' + s.lagMax)
    ok(s.lagP95 > 2 && s.lagP95 < 10, 'lagP95=' + s.lagP95)
    eq(s.coreDownSamples, 9, 'i=0,500,...,4000 共 9 条内核未运行样本')
    eq(s.crashEvents, 0, '崩溃日志无增长则 crashEvents=0')
    eq(s.leakSuspect, false, '平稳内存/句柄不应误报泄漏')
    ok(JSON.stringify(s).indexOf('null') < 0 && !Object.values(s).some((v) => typeof v === 'number' && !Number.isFinite(v)), '摘要不得含 NaN/Infinity')
  })
  await test('超过 72 小时继续采样：始终只保留最近 4320 条且 startedAt 跟随窗口', () => {
    let st = SOAK.emptySoakState(T0)
    for (let i = 0; i < 4320; i++) st = SOAK.appendSoakSample(st, { t: T0 + i * 60000, rssMB: 200, heapMB: 60, handles: 80, lagMs: 1, core: true, crashBytes: 0 })
    for (let i = 4320; i < 4320 + 180; i++) st = SOAK.appendSoakSample(st, { t: T0 + i * 60000, rssMB: 201, heapMB: 60, handles: 80, lagMs: 1, core: true, crashBytes: 0 })
    eq(st.samples.length, 4320, '3 小时新样本后仍应只保留 4320 条')
    eq(st.samples[0].t, T0 + 180 * 60000, '最老样本应被裁掉')
    ok(st.startedAt >= T0 + 180 * 60000, 'startedAt 应跟随保留窗口')
    ok(SOAK.summarizeSoak(st).windowHours >= 71.9, '窗口仍覆盖约 72 小时')
  })
  await test('崩溃记录：相邻样本 crashBytes 增长计为一次崩溃', () => {
    let st = SOAK.emptySoakState(T0)
    let b = 1000
    for (let i = 0; i < 30; i++) {
      if (i === 5) b += 800
      if (i === 17) b += 1500
      st = SOAK.appendSoakSample(st, { t: T0 + i * 60000, rssMB: 300, heapMB: 80, handles: 90, lagMs: 1, core: true, crashBytes: b })
    }
    eq(SOAK.summarizeSoak(st).crashEvents, 2)
  })
  await test('内存/句柄持续增长可被判定 leakSuspect；仅内存或仅句柄异常都能识别', () => {
    let st = SOAK.emptySoakState(T0)
    for (let i = 0; i < 200; i++) st = SOAK.appendSoakSample(st, { t: T0 + i * 60000, rssMB: 200 + i * 1.5, heapMB: 80, handles: 90, lagMs: 1, core: true, crashBytes: 0 })
    const s1 = SOAK.summarizeSoak(st)
    ok(s1.leakSuspect, '内存线性增长应判定可疑')
    ok(s1.rssTrendMB > 200, 'rssTrendMB=' + s1.rssTrendMB)
    let st2 = SOAK.emptySoakState(T0)
    for (let i = 0; i < 200; i++) st2 = SOAK.appendSoakSample(st2, { t: T0 + i * 60000, rssMB: 300, heapMB: 80, handles: 80 + Math.floor(i / 2), lagMs: 1, core: true, crashBytes: 0 })
    const s2 = SOAK.summarizeSoak(st2)
    ok(s2.leakSuspect, '句柄持续增长应判定可疑')
    ok(s2.handlesTrend >= 50, 'handlesTrend=' + s2.handlesTrend)
  })
  await test('损坏/脏数据状态恢复：丢弃非法样本、裁剪超限、非数值归零、不抛错', () => {
    const raw = { version: 1, startedAt: 'bad', samples: [
      null, {}, { t: 'x' }, { t: -5 },
      { t: T0 + 120000, rssMB: '12.34', heapMB: Infinity, handles: -9, lagMs: 'oops', core: 1, crashBytes: -7 },
      { t: T0 + 60000, rssMB: 200, heapMB: 50, handles: 70, lagMs: 1, core: true, crashBytes: 10 }
    ] }
    const st = SOAK.sanitizeSoakState(raw, T0 + 1000000)
    eq(st.samples.length, 2, '只保留 2 条合法样本')
    eq(st.samples[0].t, T0 + 60000, '按时间排序')
    const bad = st.samples[1]
    eq(bad.rssMB, 12.3); eq(bad.heapMB, 0); eq(bad.handles, 0); eq(bad.lagMs, 0); eq(bad.crashBytes, 0); eq(bad.core, true)
    eq(SOAK.sanitizeSoakState(null).samples, [])
    eq(SOAK.sanitizeSoakState({ samples: 'nope' }).samples, [])
    let many = { version: 1, startedAt: T0, samples: [] }
    for (let i = 0; i < 5000; i++) many.samples.push({ t: T0 + i * 60000, rssMB: 1, heapMB: 1, handles: 1, lagMs: 1, core: true, crashBytes: 0 })
    const kept = SOAK.sanitizeSoakState(many, T0 + 5000 * 60000)
    ok(kept.samples.length <= 4320, '应裁剪到 4320 以内，实际 ' + kept.samples.length)
    eq(SOAK.shouldSample(0, 123), true)
    eq(SOAK.shouldSample(1000, 1000 + 59999), false)
    eq(SOAK.shouldSample(1000, 1000 + 60000), true)
  })
  await test('原子落盘往返：JSON 合法、文件权限 0600、损坏文件读取不抛错', () => {
    const file = path.join(tmp, 'soak-stats.json')
    let st = SOAK.emptySoakState(T0)
    for (let i = 0; i < 120; i++) st = SOAK.appendSoakSample(st, { t: T0 + i * 60000, rssMB: 301.5 + i * 0.01, heapMB: 88.2, handles: 91, lagMs: 2.2, core: true, crashBytes: 0 })
    AF.writeJsonAtomic(file, st)
    const mode = fs.statSync(file).mode & 0o777
    eq(mode, 0o600, '长稳文件权限应为 0600，实际 ' + mode.toString(8))
    const back = SOAK.sanitizeSoakState(JSON.parse(fs.readFileSync(file, 'utf-8')))
    eq(back.samples.length, 120)
    eq(back.samples[119].rssMB, st.samples[119].rssMB)
    eq(SOAK.summarizeSoak(back).samples, 120)
    fs.writeFileSync(file, '{broken json')
    let loaded = null
    try { loaded = SOAK.sanitizeSoakState(JSON.parse(fs.readFileSync(file, 'utf-8'))) } catch { loaded = SOAK.emptySoakState() }
    eq(loaded.samples, [], '损坏文件应降级为空状态')
    ok(fs.statSync(file).size < 200 * 1024, '120 条样本 JSON 应小于 200KB，实际 ' + fs.statSync(file).size)
  })
  await test('高频 5000 轮追加+摘要：活动句柄不增长、堆增量受控', () => {
    const handles0 = process._getActiveHandles ? process._getActiveHandles().length : 0
    const heap0 = process.memoryUsage().heapUsed
    let st = SOAK.emptySoakState(T0)
    let sum = null
    let t = T0
    for (let i = 0; i < 5000; i++) {
      t += 60000
      st = SOAK.appendSoakSample(st, { t, rssMB: 300 + (i % 7), heapMB: 80, handles: 90, lagMs: 1 + (i % 3), core: true, crashBytes: 0 }, { maxSamples: 500 })
      if (i % 25 === 0) sum = SOAK.summarizeSoak(st)
    }
    const handles1 = process._getActiveHandles ? process._getActiveHandles().length : 0
    const heap1 = process.memoryUsage().heapUsed
    ok(sum && sum.samples === 500, '环形上限 500 应保持')
    ok(Math.abs(handles1 - handles0) <= 2, '句柄不应增长: ' + handles0 + ' -> ' + handles1)
    ok(heap1 - heap0 < 120 * 1024 * 1024, '堆增量应受控: ' + Math.round((heap1 - heap0) / 1048576) + 'MB')
  })

  console.log('\n==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
})().catch((e) => { console.log('FATAL ' + (e && e.stack)); process.exit(1) })