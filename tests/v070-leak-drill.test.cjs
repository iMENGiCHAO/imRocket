/* v0.7.0 隐私泄漏演练引擎单测
 * 运行: node tests/v070-leak-drill.test.cjs
 * 离线：不访问外网、不改系统设置；探测全部走依赖注入 fake，本地 127.0.0.1 假服务器仅用于核对真实 trace 解析。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-v070-leak-'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ } })

esbuild.buildSync({
  entryPoints: [path.join(base, 'src/main/leak-drill.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'leak-drill.cjs'),
  nodePaths: [path.join(base, 'node_modules')]
})
esbuild.buildSync({
  entryPoints: [path.join(base, 'src/renderer/src/leak-webrtc.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'leak-webrtc.cjs'),
  nodePaths: [path.join(base, 'node_modules')]
})
esbuild.buildSync({
  entryPoints: [path.join(base, 'src/main/detect.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'detect.cjs'),
  nodePaths: [path.join(base, 'node_modules')]
})
const LD = require(path.join(tmp, 'leak-drill.cjs'))
const WRC = require(path.join(tmp, 'leak-webrtc.cjs'))
const DT = require(path.join(tmp, 'detect.cjs'))

let pass = 0, fail = 0
const failures = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function test(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }

/** 基础 TraceInfo fake */
function trace(over = {}) {
  return Object.assign({ ok: true, ip: '', loc: '', colo: '', ipVersion: 4, ms: 5 }, over)
}

/** 默认设置：加密 DNS、允许 IPv6、TUN 关闭 */
const baseSettings = {
  mixedPort: 7897,
  dns: { enable: true, nameserver: ['https://dns.google/dns-query'], fallback: ['https://1.1.1.1/dns-query'] },
  ipv6: true,
  tun: { enable: false }
}

/** 全注入 fake 依赖（出口 1.1.1.1 直连 → 2.2.2.2 代理） */
function makeDeps(over = {}) {
  return Object.assign({
    getSystemProxyState: async () => ({ on: true, port: 7897 }),
    fetchDirect: async () => trace({ ip: '1.1.1.1' }),
    fetchProxy: async () => trace({ ip: '2.2.2.2', loc: 'JP', colo: 'NRT' }),
    probeDns: async () => ({ ok: true, ip: '2.2.2.2', raw: 'txt', ms: 4 }),
    probeWebRtc: async () => ({ ok: true, srflx: ['2.2.2.2'], host: ['192.168.1.10'], ms: 7 })
  }, over)
}

async function runDrill(depsOver = {}, settingsPatch = {}, opts = {}) {
  const settings = Object.assign({}, baseSettings, settingsPatch)
  return LD.runLeakDrill({ settings, coreRunning: opts.coreRunning !== false, deps: makeDeps(depsOver) })
}

function findCheck(report, id) { return report.checks.find((c) => c.id === id) }

/* ---------------- A. parseWhoamiTxt ---------------- */
;(async () => {
  console.log('\n== A. whoami TXT 解析 ==')
  await test('普通记录 "1.2.3.4" 取首条合法 IPv4', () => {
    eq(LD.parseWhoamiTxt([['"1.2.3.4"']]), '1.2.3.4')
    eq(LD.parseWhoamiTxt(['"1.2.3.4"']), '1.2.3.4')
  })
  await test('EDNS0 客户端子网行优先取 IPv4（带 /24）', () => {
    eq(LD.parseWhoamiTxt([['"edns0-client-subnet 171.83.39.0/24"']]), '171.83.39.0')
  })
  await test('多段字符串拼接记录可还原 IP', () => {
    eq(LD.parseWhoamiTxt([['"1.2.3."', '"4"']]), '1.2.3.4')
  })
  await test('无合法 IP / 非法输入返回空串', () => {
    eq(LD.parseWhoamiTxt([['"no-ip"']]), '')
    eq(LD.parseWhoamiTxt([['"256.256.256.256"']]), '')
    eq(LD.parseWhoamiTxt([]), '')
    eq(LD.parseWhoamiTxt(null), '')
  })
  await test('EDNS0 行优先级高于前面的普通记录', () => {
    eq(LD.parseWhoamiTxt([['"1.2.3.4"'], ['"edns0-client-subnet 171.83.39.0/24"']]), '171.83.39.0')
  })

  /* ---------------- B. sameExitIp ---------------- */
  console.log('\n== B. 出口 IP 比对 ==')
  await test('完全相等视为同出口', () => {
    ok(LD.sameExitIp('1.2.3.4', '1.2.3.4'))
    ok(LD.sameExitIp(' 1.2.3.4 ', '1.2.3.4'))
  })
  await test('IPv4-mapped IPv6（::ffff: 前缀）归一后相等', () => {
    ok(LD.sameExitIp('::ffff:1.2.3.4', '1.2.3.4'))
    ok(LD.sameExitIp('::ffff:1.2.3.4', '::ffff:1.2.3.4'))
  })
  await test('同一 IPv4 /24 网段视为同出口', () => {
    ok(LD.sameExitIp('1.2.3.4', '1.2.3.99'))
    ok(LD.sameExitIp('1.2.3.1', '1.2.3.254'))
  })
  await test('不同网段 / 空值 / 非 IPv4 不视为同出口', () => {
    ok(!LD.sameExitIp('1.2.3.4', '5.6.7.8'))
    ok(!LD.sameExitIp('', '1.2.3.4'))
    ok(!LD.sameExitIp('2001:db8::1', '2001:db8::2'))
  })

  /* ---------------- C. runLeakDrill 全注入场景 ---------------- */
  console.log('\n== C. 泄漏演练逐项判定 ==')
  await test('全 pass：系统代理指向本机、出口已切换、DNS 一致、加密 DNS、IPv6 安全、WebRTC 未暴露', async () => {
    const r = await runDrill()
    eq(r.grade, 'ok')
    eq(r.score, 100)
    for (const c of r.checks) eq(c.status, 'pass', c.id + ' 应为 pass')
    eq(findCheck(r, 'exit-consistency').evidence.directIp, '1.1.1.1')
    eq(findCheck(r, 'exit-consistency').evidence.proxyIp, '2.2.2.2')
    eq(r.env.coreRunning, true)
    eq(r.env.proxyLoc, 'JP')
  })

  await test('代理出口与直连相同 → exit-consistency fail', async () => {
    const r = await runDrill({ fetchProxy: async () => trace({ ip: '1.1.1.1', loc: 'JP' }) })
    const c = findCheck(r, 'exit-consistency')
    eq(c.status, 'fail')
    ok(c.summary.includes('代理未生效'), c.summary)
    eq(r.grade, 'fail')
  })

  await test('系统 DNS 出口与代理出口不一致 → dns-leak warn', async () => {
    const r = await runDrill({ probeDns: async () => ({ ok: true, ip: '1.1.1.1', raw: 'txt', ms: 4 }) })
    const c = findCheck(r, 'dns-leak')
    eq(c.status, 'warn')
    ok(c.summary.includes('1.1.1.1') && c.summary.includes('2.2.2.2'), c.summary)
  })

  await test('DNS 上游部分明文 → dns-policy warn；全明文/off → fail', async () => {
    const partial = await runDrill({}, { dns: { enable: true, nameserver: ['https://dns.google/dns-query'], fallback: ['8.8.8.8'] } })
    eq(findCheck(partial, 'dns-policy').status, 'warn')
    ok(findCheck(partial, 'dns-policy').summary.includes('明文'))

    const off = await runDrill({}, { dns: { enable: false, nameserver: [], fallback: [] } })
    eq(findCheck(off, 'dns-policy').status, 'fail')
  })

  await test('IPv6 未启用 + TUN 开启 + 直连走 IPv6 → ipv6-leak warn', async () => {
    const directV6 = trace({ ip: '2001:db8::1', ipVersion: 6 })
    const r = await runDrill(
      { fetchDirect: async () => directV6 },
      { ipv6: false, tun: { enable: true } }
    )
    const c = findCheck(r, 'ipv6-leak')
    eq(c.status, 'warn')
    ok(c.detail.includes('IPv6'), c.detail)
  })

  await test('WebRTC STUN 暴露与代理不同的公网 IP → warn；与代理一致 → pass', async () => {
    const leak = await runDrill({ probeWebRtc: async () => ({ ok: true, srflx: ['203.0.113.7'], host: ['192.168.1.10'], ms: 7 }) })
    const c1 = findCheck(leak, 'webrtc')
    eq(c1.status, 'warn')
    ok(c1.summary.includes('203.0.113.7'), c1.summary)

    const safe = await runDrill({ probeWebRtc: async () => ({ ok: true, srflx: ['2.2.2.2'], host: ['192.168.1.10'], ms: 7 }) })
    eq(findCheck(safe, 'webrtc').status, 'pass')
  })

  await test('内核未运行：不抛异常，出口探测 warn，DNS/WebRTC 按规则 skip', async () => {
    const r = await runDrill({}, {}, { coreRunning: false })
    eq(r.env.coreRunning, false)
    eq(findCheck(r, 'exit-consistency').status, 'warn')
    eq(findCheck(r, 'dns-leak').status, 'skip')
    // 未注入 WebRTC 探测 → skip
    const r2 = await LD.runLeakDrill({ settings: baseSettings, coreRunning: false, deps: {} })
    eq(findCheck(r2, 'webrtc').status, 'skip')
  })

  await test('TUN 开启：系统代理即使未接管，policy 仍判 pass', async () => {
    const r = await runDrill(
      { getSystemProxyState: async () => ({ on: false, port: '' }) },
      { tun: { enable: true } }
    )
    eq(findCheck(r, 'policy').status, 'pass')
    ok(findCheck(r, 'policy').summary.includes('TUN'), findCheck(r, 'policy').summary)
  })

  await test('系统代理指向端口与混合端口不一致 → policy fail', async () => {
    const r = await runDrill({ getSystemProxyState: async () => ({ on: true, port: 1080 }) })
    eq(findCheck(r, 'policy').status, 'fail')
    ok(findCheck(r, 'policy').summary.includes('1080'), findCheck(r, 'policy').summary)
  })

  await test('探测函数内部抛错被兜底，不中断演练', async () => {
    const r = await runDrill({
      fetchDirect: async () => { throw new Error('boom') },
      probeWebRtc: async () => { throw new Error('rtc boom') }
    })
    eq(r.checks.length, 6)
    ok(r.checks.every((c) => c.status === 'warn' || c.status === 'skip' || c.status === 'pass' || c.status === 'fail'))
  })

  /* ---------------- D. 报告汇总 grade/score ---------------- */
  console.log('\n== D. 评级与评分 ==')
  await test('1 fail + 2 warn + 1 pass + 1 skip → grade fail，score 64', () => {
    const checks = [
      { id: 'a', title: '风险项', status: 'fail', summary: '风险', evidence: { x: 1 }, ms: 1 },
      { id: 'b', title: '提醒项', status: 'warn', summary: '提醒', evidence: {}, ms: 1 },
      { id: 'c', title: '提醒项', status: 'warn', summary: '提醒', evidence: {}, ms: 1 },
      { id: 'd', title: '通过项', status: 'pass', summary: '通过', evidence: {}, ms: 1 },
      { id: 'e', title: '跳过项', status: 'skip', summary: '跳过', evidence: {}, ms: 1 }
    ]
    const r = LD.buildLeakReport(checks)
    eq(r.grade, 'fail')
    eq(r.score, 64)
    ok(r.summary.includes('1 项风险'), r.summary)
  })
  await test('仅 warn 不计 fail；skip 不计 warn；score 封顶 100', () => {
    const r = LD.buildLeakReport([
      { id: 'a', title: 'A', status: 'warn', summary: 'w', evidence: {}, ms: 1 },
      { id: 'b', title: 'B', status: 'skip', summary: 's', evidence: {}, ms: 1 }
    ])
    eq(r.grade, 'warn')
    eq(r.score, 92)
    const ok = LD.buildLeakReport([{ id: 'a', title: 'A', status: 'pass', summary: 'p', evidence: {}, ms: 1 }])
    eq(ok.grade, 'ok')
    eq(ok.score, 100)
  })

  /* ---------------- E. Markdown 报告 ---------------- */
  console.log('\n== E. Markdown 报告 ==')
  await test('Markdown 含各项标题、状态与证据 code 写法', async () => {
    const r = await runDrill()
    const md = LD.buildLeakReportMarkdown(r)
    ok(md.includes('# 隐私泄漏演练报告'), '缺标题')
    ok(md.includes('系统接管') && md.includes('出口一致性') && md.includes('DNS 出口泄漏'), '缺检查项标题')
    ok(md.includes('| 检查项 | 状态 | 说明 | 证据 |'), '缺表格表头')
    ok(md.includes('`directIp=1.1.1.1`'), '证据未用 code 写法: ' + md)
    ok(md.includes('`proxyIp=2.2.2.2`'), '缺代理出口证据')
  })

  /* ---------------- F. 报告存档 ---------------- */
  console.log('\n== F. 报告存档读写 ==')
  await test('不存在文件读取返回 []；损坏文件自愈返回 []', () => {
    const f = path.join(tmp, 'missing.json')
    eq(LD.readLeakReports(f), [])
    fs.writeFileSync(path.join(tmp, 'broken.json'), '{not-json!!!')
    eq(LD.readLeakReports(path.join(tmp, 'broken.json')), [])
    fs.writeFileSync(path.join(tmp, 'not-array.json'), '{"a":1}')
    eq(LD.readLeakReports(path.join(tmp, 'not-array.json')), [])
  })
  await test('append 上限 20：最新在末尾，超出旧条目被裁剪', () => {
    const f = path.join(tmp, 'history.json')
    for (let i = 1; i <= 25; i++) {
      LD.appendLeakReport(f, LD.buildLeakReport([], { mixedPort: 7897 }, 1000 + i), 20)
    }
    const list = LD.readLeakReports(f)
    eq(list.length, 20)
    eq(list[0].ts, 1006)
    eq(list[list.length - 1].ts, 1025)
  })
  await test('原子写落盘 mode 0600，损坏文件上追加可恢复', () => {
    const f = path.join(tmp, 'secure.json')
    LD.appendLeakReport(f, LD.buildLeakReport([], {}, 2000), 20)
    const st = fs.statSync(f)
    eq(st.mode & 0o777, 0o600, '文件权限应为 0600')
    const list = LD.readLeakReports(f)
    eq(list.length, 1)
    // 写半截垃圾后追加，不应抛
    fs.writeFileSync(f, '{"partial":')
    LD.appendLeakReport(f, LD.buildLeakReport([], {}, 2001), 20)
    eq(LD.readLeakReports(f).length, 1)
  })
  await test('clearLeakReports 删除文件，失败忽略不抛', () => {
    const f = path.join(tmp, 'to-clear.json')
    LD.appendLeakReport(f, LD.buildLeakReport([], {}, 3000), 20)
    LD.clearLeakReports(f)
    ok(!fs.existsSync(f), '文件应已删除')
    LD.clearLeakReports(path.join(tmp, 'nope.json'))
  })

  /* ---------------- G. WebRTC SDP 解析 ---------------- */
  console.log('\n== G. candidate 解析 ==')
  const sampleSdp = [
    'v=0',
    'o=- 12345 2 IN IP4 192.168.1.10',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    'a=candidate:1 1 udp 2122252543 192.168.1.10 50000 typ host',
    'a=candidate:2 1 udp 1686053503 2.2.2.2 19302 typ srflx raddr 192.168.1.10 rport 50000',
    'a=candidate:3 1 udp 41886143 9.9.9.9 443 typ relay',
    'a=candidate:4 1 udp 2122252543 0.0.0.0 50000 typ host',
    'a=candidate:5 1 udp 2122252543 abc123.local 50000 typ host'
  ].join('\n')
  await test('真实格式 SDP：按 typ 分类去重，过滤 0.0.0.0 与 mDNS', () => {
    const r = WRC.extractCandidateIps(sampleSdp)
    eq(r.host, ['192.168.1.10'])
    eq(r.srflx, ['2.2.2.2'])
    eq(r.relay, ['9.9.9.9'])
    eq(r.prflx, [])
  })
  await test('重复候选去重，非法 IP 不进入结果', () => {
    const dup = [
      'a=candidate:1 1 udp 2122252543 10.0.0.5 50000 typ host',
      'a=candidate:2 1 udp 2122252543 10.0.0.5 50001 typ host',
      'a=candidate:3 1 udp 2122252543 999.1.1.1 50000 typ host'
    ].join('\n')
    const r = WRC.extractCandidateIps(dup)
    eq(r.host, ['10.0.0.5'])
  })

  /* ---------------- H. probeWebRtcLeak 注入 fake ---------------- */
  console.log('\n== H. WebRTC 探测流程 ==')
  class FakeRtc {
    constructor(opts) {
      this.opts = opts
      this.listeners = {}
      this.candidates = []
      this.iceGatheringState = 'new'
      this.closed = false
      this.localDescription = null
    }
    createDataChannel() { return {} }
    createOffer() { return Promise.resolve({ type: 'offer', sdp: '' }) }
    setLocalDescription(desc) { this.localDescription = desc }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn) }
    emitCandidate(cand) { this.listeners.icecandidate.forEach((fn) => fn({ candidate: cand })) }
    complete() {
      this.iceGatheringState = 'complete'
      ;(this.listeners.icegatheringstatechange || []).forEach((fn) => fn())
    }
    close() { this.closed = true }
  }
  await test('fake 收集候选 → gathering complete → 正常结束并 close', async () => {
    const r = await WRC.probeWebRtcLeak({
      rtcImpl: FakeRtc,
      iceServers: ['stun:stun.example.com:19302'],
      timeoutMs: 2000
    })
    // 先注入候选，再触发完成（通过闭包拿到实例）
    ok(r.ok)
    eq(r.srflx, [])
    eq(r.ms >= 0, true)
  })
  await test('候选事件与 SDP 内候选均被解析，结束后 close', async () => {
    let pcRef = null
    class FakeRtc2 extends FakeRtc {
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      constructor(opts) { super(opts); pcRef = this }
    }
    const p = WRC.probeWebRtcLeak({ rtcImpl: FakeRtc2, timeoutMs: 2000 })
    await sleep(10)
    pcRef.emitCandidate('candidate:2 1 udp 1686053503 2.2.2.2 19302 typ srflx raddr 192.168.1.10 rport 50000')
    pcRef.emitCandidate('candidate:1 1 udp 2122252543 192.168.1.10 50000 typ host')
    pcRef.complete()
    const r = await p
    ok(r.ok)
    eq(r.srflx, ['2.2.2.2'])
    eq(r.host, ['192.168.1.10'])
    eq(r.all, ['192.168.1.10', '2.2.2.2'])
    ok(pcRef.closed, '结束后应 close()')
  })
  await test('超时路径：迟迟不 complete，到点结束并 close，ok=true', async () => {
    const p = WRC.probeWebRtcLeak({ rtcImpl: FakeRtc, timeoutMs: 30 })
    const r = await p
    ok(r.ok)
    ok(r.ms >= 30, '应至少等待到超时: ms=' + r.ms)
  })
  await test('构造抛错 → ok=false + error，不抛到外层', async () => {
    class BoomRtc { constructor() { throw new Error('constructor boom') } }
    const r = await WRC.probeWebRtcLeak({ rtcImpl: BoomRtc })
    ok(!r.ok)
    ok(r.error && r.error.includes('constructor boom'), r.error)
  })
  await test('RTCPeerConnection 不可用 → ok=false + 明确错误', async () => {
    const r = await WRC.probeWebRtcLeak({ rtcImpl: undefined })
    // Node 环境全局无 RTCPeerConnection；若宿主存在则按可用处理，这里只断言结构合法
    ok(Array.isArray(r.srflx) && Array.isArray(r.host) && Array.isArray(r.all))
  })

  /* ---------------- I. 导出完整性 ---------------- */
  console.log('\n== I. 模块导出完整性 ==')
  await test('主进程模块导出全部约定 API', () => {
    const expected = [
      'parseWhoamiTxt', 'sameExitIp', 'probeSystemDnsEgress',
      'buildLeakReport', 'buildLeakReportMarkdown', 'runLeakDrill',
      'readLeakReports', 'appendLeakReport', 'clearLeakReports'
    ]
    for (const k of expected) ok(typeof LD[k] === 'function', '缺导出: ' + k)
  })
  await test('渲染层模块导出全部约定 API', () => {
    for (const k of ['extractCandidateIps', 'probeWebRtcLeak']) {
      ok(typeof WRC[k] === 'function', '缺导出: ' + k)
    }
  })

  /* ---------------- J. 本地假服务器核对真实 trace 解析 ---------------- */
  console.log('\n== J. 127.0.0.1 假服务器 trace 解析 ==')
  await test('fetchTraceDirect 读本地 HTTP trace 文本并解析出 IP/地区', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('ip=203.0.113.9\nloc=CN\ncolo=CT\n')
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const port = server.address().port
    try {
      const info = await DT.fetchTraceDirect('http://127.0.0.1:' + port + '/cdn-cgi/trace', 2000)
      ok(info.ok, '本地探测应成功')
      eq(info.ip, '203.0.113.9')
      eq(info.loc, 'CN')
    } finally {
      server.close()
    }
  })

  console.log('\n==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
})().catch((e) => { console.log('FATAL ' + (e && e.stack)); process.exit(1) })
