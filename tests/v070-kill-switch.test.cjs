/* v0.7.0 断网保护（kill switch，系统代理模式 fail-closed）纯逻辑单测
 * 运行: node tests/v070-kill-switch.test.cjs
 * 离线：仅使用本机 127.0.0.1，不访问外网；TS 通过 esbuild bundle 后加载。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const http = require('node:http')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-v070-kill-'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })

esbuild.buildSync({
  entryPoints: [path.join(base, 'src/main/kill-switch.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'kill-switch.cjs'),
  nodePaths: [path.join(base, 'node_modules')]
})
const KS = require(path.join(tmp, 'kill-switch.cjs'))

let pass = 0, fail = 0
const failures = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function test(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }

/** 取一个空闲回环端口后立即关闭，返回端口号 */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => resolve(p))
    })
    s.on('error', reject)
  })
}

/** 连一次端口，等对端关闭/报错后 resolve（不关心错误码） */
function connectOnce(port) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1')
    const done = () => { s.destroy(); resolve() }
    s.once('close', done)
    s.once('error', done)
  })
}

(async () => {
  console.log('\n== A. normalizeKillSwitch 输入归一化 ==')
  await test('boolean / 对象 / undefined / null 只有显式 true 开启', () => {
    eq(KS.normalizeKillSwitch(true), { enable: true })
    eq(KS.normalizeKillSwitch(false), { enable: false })
    eq(KS.normalizeKillSwitch({ enable: true }), { enable: true })
    eq(KS.normalizeKillSwitch({ enable: false }), { enable: false })
    // 字符串 'true' 不是显式 true，按关闭处理
    eq(KS.normalizeKillSwitch({ enable: 'true' }), { enable: false })
    eq(KS.normalizeKillSwitch(undefined), { enable: false })
    eq(KS.normalizeKillSwitch(null), { enable: false })
    eq(KS.normalizeKillSwitch({}), { enable: false })
    eq(KS.normalizeKillSwitch(0), { enable: false })
    eq(KS.DEFAULT_KILL_SWITCH, { enable: false })
  })

  console.log('\n== B. decideCrashPolicy 真值表 ==')
  await test('断网保护 × 系统代理 × TUN 三态判定', () => {
    const row = (ks, sys, tun) => KS.decideCrashPolicy({ killSwitchEnabled: ks, sysProxyOn: sys, tunEnabled: tun })
    // 断网保护开 + 系统代理开 + 非 TUN → block（fail-closed）
    eq(row(true, true, false), 'block')
    // TUN 模式无 root/pf 无法阻断，保持 restore-proxy（能力边界）
    eq(row(true, true, true), 'restore-proxy')
    eq(row(true, false, false), 'none')
    eq(row(true, false, true), 'none')
    // 断网保护关闭：系统代理开 → restore-proxy（旧的 fail-open 保命行为）
    eq(row(false, true, false), 'restore-proxy')
    eq(row(false, true, true), 'restore-proxy')
    eq(row(false, false, false), 'none')
    // tunEnabled 缺省按非 TUN
    eq(KS.decideCrashPolicy({ killSwitchEnabled: true, sysProxyOn: true }), 'block')
  })

  console.log('\n== C. 真实 TCP 阻断（回环端口） ==')
  await test('engage 后 HTTP 连接快速失败、原始 TCP 连接被立即断开；解除后 ECONNREFUSED；再次 engage 恢复阻断', async () => {
    const p = await freePort()
    const k = KS.createKillSwitch({ port: p })
    let r = await k.engage()
    ok(r.ok, 'engage 应成功: ' + (r.error || ''))
    ok(k.isEngaged(), 'isEngaged() 应为 true')

    // HTTP 客户端：socket 被对端销毁后必须快速失败（不等满 2s 超时）
    const t0 = Date.now()
    const httpErr = await new Promise((resolve) => {
      const reqH = http.get({ host: '127.0.0.1', port: p, path: '/', timeout: 2000 }, () => {
        resolve(new Error('不应收到 HTTP 响应'))
      })
      reqH.once('error', (e) => resolve(e))
      reqH.once('timeout', () => { reqH.destroy(); resolve(new Error('HTTP 等待超时')) })
    })
    const httpMs = Date.now() - t0
    ok(httpErr && httpErr.message && !/等待超时/.test(httpErr.message), 'HTTP 应被对端断开: ' + (httpErr && httpErr.message))
    ok(httpMs < 1200, 'HTTP 应在 1200ms 内失败，实际 ' + httpMs + 'ms')

    // 原始 net.connect：150ms 内被对端关闭
    const rawMs = await new Promise((resolve) => {
      const s = net.connect(p, '127.0.0.1')
      const t = Date.now()
      const done = () => { s.destroy(); resolve(Date.now() - t) }
      s.once('close', done)
      s.once('error', done)
    })
    ok(rawMs < 150, '原始 TCP 应在 150ms 内断开，实际 ' + rawMs + 'ms')

    let st = k.status()
    ok(st.blockedCount >= 1, 'blockedCount ≥ 1，实际 ' + st.blockedCount)

    // disarm 后：端口无人监听，新连接得到 ECONNREFUSED
    await k.disarm()
    await new Promise((resolve, reject) => {
      const s = net.connect(p, '127.0.0.1')
      s.once('error', (e) => {
        ok(e.code === 'ECONNREFUSED', '解除后应为 ECONNREFUSED，实际 ' + e.code)
        s.destroy(); resolve()
      })
      s.once('close', () => reject(new Error('未收到 ECONNREFUSED 就关闭')))
    })

    // 再次 engage：阻断恢复
    r = await k.engage()
    ok(r.ok, '再次 engage 应成功')
    await connectOnce(p)
    await sleep(30)
    ok(k.status().blockedCount >= 1, '再次阻断后计数继续累计')
    await k.disarm()
  })

  console.log('\n== D. 端口被占用：临时占用重试成功 / 永久占用失败 ==')
  await test('内核刚退出端口延迟释放：重试窗口内等到端口空闲后 engage 成功', async () => {
    const p = await freePort()
    const dummy = net.createServer()
    await new Promise((res) => dummy.listen(p, '127.0.0.1', res))
    const k = KS.createKillSwitch({ port: p, retryMs: 1500 })
    setTimeout(() => { dummy.close() }, 350)
    const r = await k.engage()
    ok(r.ok, '端口释放后重试应成功: ' + (r.error || ''))
    ok(k.isEngaged(), '应处于监听状态')
    await k.disarm()
  })
  await test('端口被永久占用：retryMs 耗尽后 ok:false，错误信息含端口号', async () => {
    const p = await freePort()
    const dummy = net.createServer()
    await new Promise((res) => dummy.listen(p, '127.0.0.1', res))
    const k = KS.createKillSwitch({ port: p, retryMs: 300 })
    const r = await k.engage()
    ok(!r.ok, '永久占用应失败')
    ok(r.error && r.error.includes(String(p)), '错误应含端口号 ' + p + '：' + (r.error || ''))
    await k.disarm()
    dummy.close()
  })

  console.log('\n== E. 状态机：engage / release / reengage / onCoreStarted / 幂等 / 并发 ==')
  await test('状态流转与幂等、并发共享同一在飞 Promise', async () => {
    const p = await freePort()
    const k = KS.createKillSwitch({ port: p })
    let st = k.status()
    eq(st.wantEngage, false)
    eq(st.listening, false)

    let r = await k.engage()
    ok(r.ok)
    st = k.status()
    eq(st.wantEngage, true)
    eq(st.listening, true)

    await k.releaseForCoreStart()
    st = k.status()
    eq(st.wantEngage, true, 'release 保留阻断意图')
    eq(st.listening, false)

    r = await k.reengageIfNeeded()
    ok(r.ok)
    st = k.status()
    eq(st.listening, true)
    eq(st.wantEngage, true)

    await k.onCoreStarted()
    st = k.status()
    eq(st.wantEngage, false)
    eq(st.listening, false)

    // 重复 release / onCoreStarted 幂等不抛错
    await k.releaseForCoreStart()
    await k.releaseForCoreStart()
    await k.onCoreStarted()
    r = await k.engage()
    ok(r.ok)
    await k.releaseForCoreStart()
    await k.onCoreStarted()
    await k.disarm()

    // 并发两次 engage：共享在飞 Promise，只起一个监听
    const p2 = await freePort()
    const k2 = KS.createKillSwitch({ port: p2 })
    const [a, b] = await Promise.all([k2.engage(), k2.engage()])
    ok(a.ok && b.ok, '两次并发 engage 都应成功')
    ok(k2.isEngaged())
    // 同一端口再起一个 server 必须 EADDRINUSE，证明只有一个监听者
    const clash = net.createServer()
    const clashErr = await new Promise((resolve) => {
      clash.once('error', resolve)
      clash.listen(p2, '127.0.0.1')
    })
    ok(clashErr.code === 'EADDRINUSE', '第二个监听者应被拒绝: ' + clashErr.code)
    clash.close()
    await k2.disarm()
  })

  console.log('\n== F. status 字段类型与 blockedCount 累计 ==')
  await test('字段类型正确，连接数累计，disarm 清零', async () => {
    const p = await freePort()
    const k = KS.createKillSwitch({ port: p })
    await k.engage()
    await Promise.all([connectOnce(p), connectOnce(p), connectOnce(p)])
    await sleep(50)
    const st = k.status()
    eq(typeof st.wantEngage, 'boolean')
    eq(typeof st.listening, 'boolean')
    eq(typeof st.port, 'number')
    eq(typeof st.since, 'number')
    eq(typeof st.blockedCount, 'number')
    eq(typeof st.lastError, 'string')
    eq(st.port, p)
    ok(st.since > 0, 'since 应为监听开始时间戳')
    ok(st.blockedCount >= 3, 'blockedCount ≥ 3，实际 ' + st.blockedCount)

    await k.disarm()
    const after = k.status()
    eq(after.blockedCount, 0)
    eq(after.since, 0)
    eq(after.lastError, '')
    eq(after.wantEngage, false)
    eq(after.listening, false)
  })

  console.log('\n==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
})().catch((e) => { console.log('FATAL ' + (e && e.stack)); process.exit(1) })
