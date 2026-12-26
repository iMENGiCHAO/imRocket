/* v1.1：Surge 脚本 API 完整补齐 —— $httpAPI / $surge / $utils / $network / $notification / $trigger
 * 运行: node tests/v110-surge-api.test.cjs
 * 真实拉起本地 Clash API 控制器、Unix Socket 控制通道、HTTP 回显服务；全部走 runScriptAsync 实跑。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const zlib = require('node:zlib')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')

function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const mod = { exports: {} }
  const fn = new (require('node:vm').Script)('(function(exports, module, require){' + out + '\n})').runInThisContext()
  fn(mod.exports, mod, require)
  return mod.exports
}
const sc = loadBundle('src/main/script.ts')

let pass = 0, fail = 0
const failures = []
async function test(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (a !== b) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }

;(async () => {
  const cleanup = []
  let state = { mode: 'rule', proxies: { PROXY: { type: 'Selector', all: ['HK 01', 'US 01'], now: 'HK 01' }, 'HK 01': { type: 'Shadowsocks' }, 'US 01': { type: 'Vless' } } }
  const clash = http.createServer((rq, rs) => {
    let b = ''
    rq.on('data', (c) => { b += c })
    rq.on('end', () => {
      const send = (code, obj) => {
        const t = obj === undefined ? '' : JSON.stringify(obj)
        rs.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(t) })
        rs.end(t)
      }
      if (rq.headers.authorization !== 'Bearer sec') return send(401, { message: 'unauth' })
      const p = new URL(rq.url, 'http://x').pathname
      if (rq.method === 'GET' && p === '/configs') return send(200, { mode: state.mode })
      if (rq.method === 'PATCH' && p === '/configs') { state.mode = JSON.parse(b || '{}').mode; return send(204) }
      if (rq.method === 'GET' && p === '/proxies') return send(200, { proxies: state.proxies })
      const mg = p.match(/^\/proxies\/(.+)$/)
      if (mg) {
        const g = decodeURIComponent(mg[1])
        if (rq.method === 'GET') return send(200, state.proxies[g] || {})
        if (rq.method === 'PUT') { state.proxies[g].now = JSON.parse(b).name; return send(204) }
      }
      const md = p.match(/^\/group\/(.+)\/delay$/)
      if (md) return send(200, { 'HK 01': 35, 'US 01': 0 })
      return send(404, { message: 'not found' })
    })
  })
  const sock = path.join(os.tmpdir(), 'imr-v110-' + process.pid + '.sock')
  try { fs.unlinkSync(sock) } catch { /* ignore */ }
  const ctl = http.createServer((rq, rs) => {
    let b = ''
    rq.on('data', (c) => { b += c })
    rq.on('end', () => {
      const obj = { ok: true }
      if (rq.url === '/mode') { const v = new URLSearchParams(b).get('value'); state.mode = v; obj.mode = v }
      if (rq.url === '/off') obj.stopped = true
      const t = JSON.stringify(obj)
      rs.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(t) })
      rs.end(t)
    })
  })
  const echo = http.createServer((rq, rs) => {
    if (rq.url === '/redir') { rs.writeHead(302, { Location: '/target' }); return rs.end('move') }
    if (rq.url === '/bin') { rs.writeHead(200); return rs.end(Buffer.from([0, 1, 2, 255, 65])) }
    rs.end('ok')
  })
  try {
    await new Promise((r) => clash.listen(0, '127.0.0.1', r))
    await new Promise((r) => ctl.listen(sock, r))
    await new Promise((r) => echo.listen(0, '127.0.0.1', r))
    cleanup.push(() => clash.close(), () => ctl.close(), () => echo.close(), () => { try { fs.unlinkSync(sock) } catch { /* ignore */ } })
    const controllerPort = clash.address().port
    const echoPort = echo.address().port
    const common = { timeoutMs: 15000, controllerPort, controllerSecret: 'sec', controlSocket: sock, trigger: 'editor' }

    console.log('\n== A. $script / $environment / $trigger / $network ==')
    await test('$script 为 Surge 规范（epoch 秒 + sessionID），$environment 带版本/设备字段，$trigger 可注入', async () => {
      const r = await sc.runScriptAsync('$done({ start: $script.startTime, typ: typeof $script.startTime, sid: $script.sessionID, sv: $environment["surge-version"], sb: $environment["surge-build"], model: $environment["device-model"], sys: $environment.system, trig: $trigger })', {}, common)
      ok(r.ok, r.error)
      ok(typeof r.output.start === 'number' && r.output.start > 1700000000, 'startTime 应为 epoch 秒')
      eq(r.output.typ, 'number')
      ok(typeof r.output.sid === 'string' && r.output.sid.length > 0)
      ok(typeof r.output.sv === 'string' && r.output.sv.length > 0)
      ok(typeof r.output.sb === 'string' && r.output.sb.length > 0)
      ok(typeof r.output.model === 'string' && r.output.model.length > 0)
      eq(r.output.sys, 'macOS')
      eq(r.output.trig, 'editor')
    })
    await test('$network 暴露主网卡 v4/v6、网关与 DNS 字段', async () => {
      const r = await sc.runScriptAsync('$done({ net: $network })', {}, common)
      ok(r.ok, r.error)
      ok(r.output.net && r.output.net.v4 && typeof r.output.net.v4.primaryAddress === 'string' && r.output.net.v4.primaryAddress.length > 0, 'v4.primaryAddress 应存在')
      ok(typeof r.output.net.v4.primaryInterface === 'string')
      ok(Array.isArray(r.output.net.dns) && r.output.net.dns.length > 0, 'dns 应非空')
      ok(r.output.net.wifi && typeof r.output.net.wifi.ssid === 'string')
      ok(r.output.net.v6 && typeof r.output.net.v6.primaryAddress === 'string')
    })

    console.log('\n== B. $utils：本地 MMDB 查询 + ungzip ==')
    await test('geoip / ipasn / ipaso 返回真实查询结果（8.8.8.8 / 223.5.5.5 / 私网）', async () => {
      const r = await sc.runScriptAsync('$done({ us: $utils.geoip("8.8.8.8"), cn: $utils.geoip("223.5.5.5"), priv: $utils.geoip("192.168.1.1"), v6: $utils.geoip("2001:4860:4860::8888"), asn: $utils.ipasn("8.8.8.8"), aso: $utils.ipaso("8.8.8.8") })', {}, common)
      ok(r.ok, r.error)
      eq(r.output.us, 'US')
      eq(r.output.cn, 'CN')
      eq(r.output.priv, null)
      eq(r.output.v6, 'US')
      eq(r.output.asn, 15169)
      ok(/Google/i.test(r.output.aso || ''), 'ipaso: ' + r.output.aso)
    })
    await test('ungzip 返回解压后的 Uint8Array 字节', async () => {
      const raw = Buffer.from([0, 1, 2, 3, 255, 128, 65])
      const gz = zlib.gzipSync(raw).toString('base64')
      const r = await sc.runScriptAsync('var s = atob("' + gz + '"); var u = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); var out = $utils.ungzip(u); $done({ u8: out instanceof Uint8Array, len: out ? out.length : -1, bytes: out ? Array.from(out) : null })', {}, common)
      ok(r.ok, r.error)
      eq(r.output.u8, true)
      eq(r.output.len, raw.length)
      eq(JSON.stringify(r.output.bytes), JSON.stringify(Array.from(raw)))
    })

    console.log('\n== C. $notification / $httpClient 选项 ==')
    await test('$notification.post 进入 onNotify 通知队列', async () => {
      const notes = []
      const r = await sc.runScriptAsync('$notification.post("标题", "副标题", "正文"); $done({ ok: true })', {}, { ...common, onNotify: (t, s, b) => notes.push([t, s, b]) })
      ok(r.ok, r.error)
      eq(JSON.stringify(notes), JSON.stringify([['标题', '副标题', '正文']]))
    })
    await test('$httpClient 支持 auto-redirect:false / binary-mode / timeout 秒', async () => {
      const code = `$httpClient.get({ url: "http://127.0.0.1:${echoPort}/redir", "auto-redirect": false, timeout: 3 }, function (e, r, b) {
        $httpClient.get({ url: "http://127.0.0.1:${echoPort}/bin", "binary-mode": true, timeout: 3 }, function (e2, r2, b2) {
          $done({ st: r && r.status, loc: r && r.headers && r.headers.location, b: b, isU8: b2 instanceof Uint8Array, bytes: b2 ? Array.from(b2) : null })
        })
      })`
      const r = await sc.runScriptAsync(code, {}, common)
      ok(r.ok, r.error)
      eq(r.output.st, 302)
      eq(r.output.loc, '/target')
      eq(r.output.b, 'move')
      eq(r.output.isU8, true)
      eq(JSON.stringify(r.output.bytes), JSON.stringify([0, 1, 2, 255, 65]))
    })

    console.log('\n== D. $httpAPI：Surge HTTP API 完整映射 ==')
    await test('GET/POST /v1/outbound 读取并切换出站模式（经本机控制通道跨内核生效）', async () => {
      state.mode = 'rule'
      const r = await sc.runScriptAsync('$httpAPI("GET", "/v1/outbound", function (a) { $httpAPI("POST", "/v1/outbound", { mode: "global-proxy" }, function (b) { $httpAPI("GET", "/v1/outbound", function (c) { $done({ a: a, b: b, c: c, stateMode: null }) }) }) })', {}, common)
      ok(r.ok, r.error)
      eq(r.output.a.mode, 'rule')
      eq(r.output.c.mode, 'global-proxy')
      eq(state.mode, 'global')
    })
    await test('GET/POST /v1/policy_groups/select + /v1/policies + /v1/outbound/global', async () => {
      state.proxies.PROXY.now = 'HK 01'
      const code = `$httpAPI("GET", "/v1/policies", function (p) {
        $httpAPI("GET", "/v1/policy_groups/select", { group_name: "PROXY" }, function (a) {
          $httpAPI("POST", "/v1/policy_groups/select", { group_name: "PROXY", policy: "US 01" }, function (b) {
            $httpAPI("GET", "/v1/outbound/global", function (c) {
              $httpAPI("POST", "/v1/outbound/global", { policy: "HK 01" }, function (d) {
                $httpAPI("GET", "/v1/policy_groups", function (e) { $done({ p: p, a: a, b: b, c: c, d: d, e: e }) })
              })
            })
          })
        })
      })`
      const r = await sc.runScriptAsync(code, {}, common)
      ok(r.ok, r.error)
      ok(r.output.p.proxies.includes('HK 01') && r.output.p.proxies.includes('US 01'))
      ok(r.output.p['policy-groups'].includes('PROXY'))
      eq(r.output.a.policy, 'HK 01')
      eq(r.output.c.policy, 'US 01')
      eq(state.proxies.PROXY.now, 'HK 01')
      ok(r.output.e.groups.some((g) => g.name === 'PROXY' && Array.isArray(g.policies)))
    })
    await test('POST /v1/stop 触发本机控制通道停止；未知端点返回 error', async () => {
      const r = await sc.runScriptAsync('$httpAPI("GET", "/v1/not-exist", function (a) { $httpAPI("POST", "/v1/stop", function (b) { $done({ a: a, b: b }) }) })', {}, common)
      ok(r.ok, r.error)
      ok(r.output.a && /unsupported/.test(r.output.a.error || ''), '未知端点应报错: ' + JSON.stringify(r.output.a))
      eq(JSON.stringify(r.output.b), '{}')
    })
    await test('控制器鉴权失败时返回 error 而非崩溃', async () => {
      const r = await sc.runScriptAsync('$httpAPI("GET", "/v1/outbound", function (a) { $done({ a: a }) })', {}, { ...common, controllerSecret: 'wrong' })
      ok(r.ok, r.error)
      ok(r.output.a && r.output.a.error, '错误密钥应返回 error')
    })

    console.log('\n== E. $surge：策略组 / 重测 / 模式 / 日志 ==')
    await test('selectGroupDetails / setSelectGroupPolicy 读写真实策略组', async () => {
      state.proxies.PROXY.now = 'HK 01'
      const r = await sc.runScriptAsync('var d = $surge.selectGroupDetails(); var ok = $surge.setSelectGroupPolicy("PROXY", "US 01"); $done({ d: d, ok: ok })', {}, common)
      ok(r.ok, r.error)
      eq(JSON.stringify(r.output.d.groups.PROXY), JSON.stringify(['HK 01', 'US 01']))
      eq(r.output.d.decisions.PROXY, 'HK 01')
      eq(r.output.ok, true)
      eq(state.proxies.PROXY.now, 'US 01')
    })
    await test('retestGroup 异步回调 availablePolicyNames（过滤掉超时节点）', async () => {
      const r = await sc.runScriptAsync('$surge.retestGroup("PROXY", function (a) { $done({ a: a }) })', {}, common)
      ok(r.ok, r.error)
      eq(JSON.stringify(r.output.a), JSON.stringify({ availablePolicyNames: ['HK 01'] }))
    })
    await test('setOutboundMode 映射 Surge 模式并跨内核生效；未实现开关诚实返回 false；logbook 进入日志', async () => {
      state.mode = 'rule'
      const r = await sc.runScriptAsync('$done({ m: $surge.setOutboundMode("direct"), cap: $surge.setHTTPCaptureEnabled(), rw: $surge.setRewriteEnabled(), em: $surge.setEnhancedModeEnabled(), cell: $surge.setCellularModeEnabled(), log: $surge.logbook("surge-api-log") })', {}, common)
      ok(r.ok, r.error)
      eq(r.output.m, true)
      eq(r.output.cap, false)
      eq(r.output.rw, false)
      eq(r.output.em, false)
      eq(r.output.cell, false)
      eq(r.output.log, true)
      eq(state.mode, 'direct')
      ok(r.logs.some((l) => l.includes('surge-api-log')), 'logbook 应写入日志')
    })
  } finally {
    for (const fn of cleanup) { try { fn() } catch { /* ignore */ } }
  }
  console.log('\nPASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.error(failures.join('\n')); process.exit(1) }
})()
