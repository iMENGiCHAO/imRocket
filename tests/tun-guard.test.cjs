/* TUN 安全护栏门禁（P0 安全红线）：
 * 系统网络已被其他 VPN/TUN 接管时，拒绝开启本应用 TUN；升级后 tun.enable 默认 false。
 * 只做纯函数/假数据验证，不执行任何会修改系统网络、路由或 DNS 的命令。
 * 运行: node tests/tun-guard.test.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')
let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
const tests = []
function test(name, fn) { tests.push([name, fn]) }
function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}

const tg = loadBundle('src/main/tun-guard.ts')
const NETSTAT_TUN = `Routing tables

Internet:
Destination        Gateway            Flags               Netif Expire
default            192.168.1.1        UGScg                 en1
127                127.0.0.1          UCS                   lo0
0/1                198.18.0.1         UGScg               utun4
128.0/1            198.18.0.1         UGScg               utun4
`
const NETSTAT_CLEAN = `Routing tables

Internet:
Destination        Gateway            Flags               Netif Expire
default            192.168.1.1        UGScg                 en1
127                127.0.0.1          UCS                   lo0
192.168.1          link#4             UCS                   en1
`

console.log('\n== A. 路由探测（纯解析）==')
test('非 en* 网卡的 0/1 与 128.0/1 分流路由被识别为 TUN 接管', () => {
  const routes = tg.parseTunRoutes(NETSTAT_TUN)
  ok(routes.length === 2, '应识别到 2 条分流路由，实际 ' + routes.length)
  ok(routes.every((r) => r.iface === 'utun4'), '网卡应为 utun4')
  ok(routes.every((r) => r.split === true), '应标记为分流路由')
  ok(routes.every((r) => r.gateway === '198.18.0.1'), '应记录网关')
})
test('正常 en1 默认路由不算接管', () => {
  const routes = tg.parseTunRoutes(NETSTAT_CLEAN)
  ok(routes.length === 0, '正常路由表不应命中，实际 ' + JSON.stringify(routes))
})
test('utun 持有 default 路由也算接管', () => {
  const routes = tg.parseTunRoutes('default 198.18.0.1 UGScg utun3\n')
  ok(routes.length === 1 && routes[0].isDefault === true && routes[0].iface === 'utun3', 'utun 默认路由未识别')
})
test('0.0.0.0/1 与 128.0.0.0/1 变体同样识别', () => {
  const routes = tg.parseTunRoutes('0.0.0.0/1 10.0.0.1 UGScg utun9\n128.0.0.0/1 10.0.0.1 UGScg utun9\n')
  ok(routes.length === 2, '未识别长格式分流路由')
})

console.log('\n== B. DNS 劫持探测（纯解析）==')
test('从 scutil --dns 与 resolv.conf 提取 DNS 并去重', () => {
  const scutil = `DNS configuration\n  resolver #1\n    nameserver[0] : 198.18.0.51\n    nameserver[1] : 114.114.114.114\n  resolver #2\n    nameserver[0] : 114.114.114.114\n`
  const servers = tg.parseDnsServers(scutil, 'nameserver 223.5.5.5\n')
  ok(servers.includes('198.18.0.51') && servers.includes('114.114.114.114') && servers.includes('223.5.5.5'), 'DNS 未全部提取: ' + JSON.stringify(servers))
  ok(servers.filter((x) => x === '114.114.114.114').length === 1, 'DNS 未去重')
})
test('route -n get 输出解析接口名', () => {
  ok(tg.parseRouteInterface('   route to: 198.18.0.51\ninterface: utun4\n') === 'utun4', '接口解析失败')
})

console.log('\n== C. 护栏拒绝逻辑 ==')
test('无接管时放行', async () => {
  const msg = tg.tunOccupancyMessage({ routes: [], dnsServers: ['114.114.114.114'], dnsHijacked: false, iface: '', gateway: '' })
  ok(msg === null, '无接管却返回错误: ' + msg)
})
test('外部 TUN 占用时生成明确中文拒绝原因（含 utun/网关/系统网络已被接管）', () => {
  const occ = {
    routes: tg.parseTunRoutes(NETSTAT_TUN),
    dnsServers: ['198.18.0.51'],
    dnsHijacked: true,
    iface: 'utun4',
    gateway: '198.18.0.1'
  }
  const msg = tg.tunOccupancyMessage(occ)
  ok(msg && msg.includes('系统网络已被接管'), '缺少「系统网络已被接管」: ' + msg)
  ok(msg.includes('检测到其他代理软件正在接管系统网络'), '缺少统一提示语: ' + msg)
  ok(msg.includes('utun4') && msg.includes('198.18.0.1'), '缺少接管网卡/网关: ' + msg)
  ok(msg.includes('已拒绝开启 TUN'), '缺少拒绝说明: ' + msg)
  ok(msg.includes('DNS'), '缺少 DNS 劫持说明: ' + msg)
})
test('仅 DNS 被劫持也会拒绝', () => {
  const msg = tg.tunOccupancyMessage({ routes: [], dnsServers: ['198.18.0.2'], dnsHijacked: true, iface: '', gateway: '' })
  ok(msg && msg.includes('DNS') && msg.includes('已拒绝开启 TUN'), 'DNS 劫持未拒绝: ' + msg)
})

console.log('\n== D. RED → GREEN：assertTunSafe 行为 ==')
test('检测到外部 TUN 占用 → assertTunSafe 抛错拒绝（RED→GREEN）', async () => {
  let threw = false, msg = ''
  try {
    await tg.assertTunSafe(async () => ({
      routes: tg.parseTunRoutes(NETSTAT_TUN), dnsServers: [], dnsHijacked: false, iface: 'utun4', gateway: '198.18.0.1'
    }))
  } catch (e) { threw = true; msg = String(e && e.message || e) }
  ok(threw, '检测到外部 TUN 占用却放行了 TUN（违反安全红线）')
  ok(msg.includes('系统网络已被接管') && msg.includes('utun4'), '拒绝原因不明确: ' + msg)
})
test('系统干净 → assertTunSafe 放行', async () => {
  await tg.assertTunSafe(async () => ({ routes: [], dnsServers: [], dnsHijacked: false, iface: '', gateway: '' }))
})
test('探测失败（netstat 失败）→ fail-closed：标记 probeFailed 并拒绝开启 TUN', async () => {
  const occ = await tg.probeTunOccupancy({
    execText: async (cmd) => {
      if (/netstat/.test(cmd)) return { ok: false, text: '' }
      if (/scutil/.test(cmd)) return { ok: true, text: 'nameserver[0] : 114.114.114.114' }
      return { ok: true, text: 'interface: en0' }
    },
    readResolv: () => ({ ok: true, text: 'nameserver 114.114.114.114' })
  })
  ok(occ.probeFailed === true, 'netstat 失败必须标记 probeFailed，实际: ' + JSON.stringify(occ))
  const msg = tg.tunOccupancyMessage(occ)
  ok(msg && /无法确认系统网络/.test(msg) && /已拒绝开启 TUN/.test(msg), '拒绝原因未说明探测失败: ' + msg)
  let threw = false, m = ''
  try { await tg.assertTunSafe(async () => occ) } catch (e) { threw = true; m = String(e && e.message || e) }
  ok(threw && /无法确认系统网络/.test(m) && /netstat/.test(m), '探测失败却放行了 TUN（fail-open）: ' + m)
})
test('探测失败（DNS 探测全失败）→ fail-closed 拒绝', async () => {
  const occ = await tg.probeTunOccupancy({
    execText: async (cmd) => {
      if (/netstat/.test(cmd)) return { ok: true, text: NETSTAT_CLEAN }
      if (/scutil/.test(cmd)) return { ok: false, text: '' }
      return { ok: true, text: 'interface: en0' }
    },
    readResolv: () => ({ ok: false, text: '' })
  })
  ok(occ.probeFailed === true, 'DNS 探测失败必须标记 probeFailed')
  ok(/DNS 配置探测/.test(String(occ.probeError || '')), 'probeError 缺少 DNS 原因: ' + occ.probeError)
  ok(!!tg.tunOccupancyMessage(occ), 'DNS 探测失败却返回放行')
})
test('探测失败（route 查询失败）→ fail-closed 拒绝', async () => {
  const occ = await tg.probeTunOccupancy({
    execText: async (cmd) => {
      if (/netstat/.test(cmd)) return { ok: true, text: NETSTAT_CLEAN }
      if (/scutil/.test(cmd)) return { ok: true, text: 'nameserver[0] : 114.114.114.114' }
      if (/route/.test(cmd)) return { ok: false, text: '' }
      return { ok: true, text: '' }
    },
    readResolv: () => ({ ok: true, text: '' })
  })
  ok(occ.probeFailed === true, 'route 探测失败必须标记 probeFailed')
  ok(/route/.test(String(occ.probeError || '')), 'probeError 缺少 route 原因: ' + occ.probeError)
  ok(!!tg.tunOccupancyMessage(occ), 'route 探测失败却返回放行')
})
test('route 瞬态失败：重试后成功应放行，不因一次抖动误杀 TUN', async () => {
  let routeCalls = 0
  const occ = await tg.probeTunOccupancy({
    attempts: 3, retryDelayMs: 5,
    execText: async (cmd) => {
      if (/netstat/.test(cmd)) return { ok: true, text: NETSTAT_CLEAN }
      if (/scutil/.test(cmd)) return { ok: true, text: 'nameserver[0] : 114.114.114.114' }
      if (/route/.test(cmd)) { routeCalls++; return routeCalls === 1 ? { ok: false, text: '' } : { ok: true, text: 'interface: en1' } }
      return { ok: true, text: '' }
    },
    readResolv: () => ({ ok: true, text: '' })
  })
  ok(routeCalls === 2, 'route 应重试一次后成功，实际调用 ' + routeCalls + ' 次')
  ok(!occ.probeFailed, '瞬态 route 失败重试成功后不应 probeFailed: ' + occ.probeError)
  ok(!tg.tunOccupancyMessage(occ), '瞬态抖动不应拒绝开启 TUN')
})
test('route 连续失败（3 次）才 fail-closed 拒绝', async () => {
  let routeCalls = 0
  const occ = await tg.probeTunOccupancy({
    attempts: 3, retryDelayMs: 5,
    execText: async (cmd) => {
      if (/netstat/.test(cmd)) return { ok: true, text: NETSTAT_CLEAN }
      if (/scutil/.test(cmd)) return { ok: true, text: 'nameserver[0] : 114.114.114.114' }
      if (/route/.test(cmd)) { routeCalls++; return { ok: false, text: '' } }
      return { ok: true, text: '' }
    },
    readResolv: () => ({ ok: true, text: '' })
  })
  ok(routeCalls === 3, 'route 应连续尝试 3 次，实际 ' + routeCalls)
  ok(occ.probeFailed === true && /route/.test(String(occ.probeError || '')), '连续失败必须 fail-closed')
  ok(!!tg.tunOccupancyMessage(occ), '持续失败必须有拒绝提示')
})
test('netstat 瞬态失败重试后可放行', async () => {
  let n = 0
  const occ = await tg.probeTunOccupancy({
    attempts: 2, retryDelayMs: 5,
    execText: async (cmd) => {
      if (/netstat/.test(cmd)) { n++; return n === 1 ? { ok: false, text: '' } : { ok: true, text: NETSTAT_CLEAN } }
      if (/scutil/.test(cmd)) return { ok: true, text: 'nameserver[0] : 114.114.114.114' }
      return { ok: true, text: 'interface: en1' }
    },
    readResolv: () => ({ ok: true, text: '' })
  })
  ok(!occ.probeFailed, 'netstat 重试成功后应放行')
})
test('探测成功且外部 TUN 仍在：仍按原逻辑识别占用（不因 fail-closed 改动误伤）', async () => {
  const occ = await tg.probeTunOccupancy({
    execText: async (cmd) => {
      if (/netstat/.test(cmd)) return { ok: true, text: NETSTAT_TUN }
      if (/scutil/.test(cmd)) return { ok: true, text: 'nameserver[0] : 198.18.0.51' }
      if (/route/.test(cmd)) return { ok: true, text: 'interface: utun4' }
      return { ok: true, text: '' }
    },
    readResolv: () => ({ ok: true, text: '' })
  })
  ok(!occ.probeFailed, '正常探测不应标记 probeFailed: ' + occ.probeError)
  ok(occ.routes.length === 2 && occ.dnsHijacked === true, '外部 TUN 占用识别回归')
})

console.log('\n== E. 全链路接线（源码不变量）==')
const core = fs.readFileSync(path.join(base, 'src/main/core.ts'), 'utf-8')
const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
const mig = fs.readFileSync(path.join(base, 'src/main/settings-migrate.ts'), 'utf-8')
const preload = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8')
const envd = fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8')
const settingsVue = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')

test('core.ts：startCoreElevated 在提权启动前调用 assertTunSafe', () => {
  ok(/import \{ assertTunSafe \} from '\.\/tun-guard'/.test(core), 'core.ts 未导入 assertTunSafe')
  const i = core.indexOf('export async function startCoreElevated')
  ok(i >= 0, '缺 startCoreElevated')
  const j = core.indexOf('async function doStartCoreElevated')
  ok(j >= 0, '缺 doStartCoreElevated')
  const body = core.slice(j, j + 4200)
  const g = body.indexOf('assertTunSafe')
  const helper = body.indexOf('ensurePersistentHelper')
  const osa = body.indexOf('adminRun(')
  ok(g >= 0, 'doStartCoreElevated 未调用 assertTunSafe')
  ok(helper > g && osa > g, '护栏必须在调用持久化助手/提权拉起内核之前调用')
})
test('index.ts：setTunSetting 在任何开启动作之前先过 assertTunSafe，且关闭 TUN 不被拦', () => {
  ok(/ipcMain\.handle\('tun:set', async \(_e, enable: boolean, stack\?: string\) => setTunSetting\(enable, stack\)\)/.test(idx), 'tun:set 未委托 setTunSetting')
  const i = idx.indexOf('async function setTunSetting')
  ok(i >= 0, '缺 setTunSetting')
  const nextFn = idx.indexOf('\nfunction ', i + 30)
  const body = idx.slice(i, nextFn > i ? nextFn : i + 6000)
  const g = body.indexOf('assertTunSafe')
  const live = body.indexOf('setTunLive')
  ok(g >= 0 && live > g, 'tun:set 护栏必须在 setTunLive 之前')
  ok(/if \(enable && !s\.tun\?\.enable\)/.test(body), '护栏只应拦「从未开启到开启」')
  ok(body.indexOf('s.tun = prev') >= 0, '失败回滚逻辑丢失')
})
test('index.ts：启动流程使用护栏并回退普通模式（不叠加 TUN）', () => {
  const i = idx.indexOf('async function startCoreBySettings')
  ok(i >= 0, '缺 startCoreBySettings')
  const body = idx.slice(i, i + 1200)
  ok(/assertTunSafe/.test(body), '启动流程未调用 assertTunSafe')
  ok(/enable: false/.test(body) && /saveSettings\(s\)/.test(body), '被接管时未关闭 tun.enable')
  ok(/await startCore\(\)/.test(body), '被接管时未回退普通模式')
  const k = idx.indexOf('async function startKernel')
  ok(k >= 0 && /startCoreBySettings\(\)/.test(idx.slice(k, k + 240)), 'startKernel 未接入 startCoreBySettings')
  ok(/await startCoreBySettings\(\)/.test(idx.slice(idx.indexOf('async function setCoreRunning'), idx.indexOf('async function setCoreRunning') + 1600)), 'setCoreRunning 未接入 startCoreBySettings')
})
test('index.ts：tun:status 提供接管状态与出口 IP', () => {
  const i = idx.indexOf("ipcMain.handle('tun:status'")
  ok(i >= 0, '缺 tun:status IPC')
  const nextFn = idx.indexOf('\nfunction ', i + 30)
  const body = idx.slice(i, nextFn > i ? nextFn : i + 6000)
  ok(/readTunOccupancy/.test(body) && /probeExitIp/.test(body), 'tun:status 未探测接管或出口 IP')
  ok(/foreignTun/.test(body) && /exitIp/.test(body) && /summary/.test(body), 'tun:status 返回字段不完整')
})
test('index.ts：托盘 TUN 开关同样过护栏并提示原因', () => {
  const i = idx.indexOf('// 菜单栏「TUN 模式」')
  ok(i >= 0, '缺托盘 TUN 分支')
  const body = idx.slice(i, i + 1600)
  ok(/if \(want\) await assertTunSafe\(\)/.test(body), '托盘开启 TUN 未过护栏')
  ok(/已拒绝开启 TUN/.test(body), '托盘拒绝开启时未提示')
  ok(body.includes('lastProxyCount <= 0'), '托盘开启 TUN 前未检查是否有可用节点')
})
test('settings-migrate.ts：schema ≥ v4，升级后强制关闭 TUN（安全默认）', () => {
  ok(Number((mig.match(/SETTINGS_SCHEMA_VERSION = (\d+)/) || [])[1] || 0) >= 4, 'schema 版本应 >= 4')
  ok(/function v3ToV4/.test(mig) && /enable: false/.test(mig), '缺少 v3→v4 关闭 TUN 的迁移')
})
test('preload / env.d.ts：暴露 tunStatus', () => {
  ok(/tunStatus: \(\) => ipcRenderer\.invoke\('tun:status'\)/.test(preload), 'preload 未暴露 tunStatus')
  ok(/tunStatus: \(\) => Promise<any>/.test(envd), 'env.d.ts 未声明 tunStatus')
})
test('tun:status：立即返回接管状态，出口 IP 后台探测不阻塞设置页', () => {
  const body = idx.slice(idx.indexOf("ipcMain.handle('tun:status'"), idx.indexOf("ipcMain.handle('tun:status'") + 2600)
  ok(/peekExitIp\(/.test(body) && /void probeExitIp\(/.test(body) && /exitProbing/.test(body), 'tun:status 应立即返回状态并后台探测出口 IP')
  ok(/exitState\.fresh/.test(body), 'tun:status 未检查出口 IP 缓存新鲜度')
})
test('tun-guard：peekExitIp 首次同步返回空缓存，不发起任何探测', () => {
  const p = tg.peekExitIp(17999)
  ok(p && p.ip === '' && p.fresh === false && p.probing === false, '首次 peekExitIp 应为空且未在探测')
})
test('设置页：TUN 开关旁显示接管状态与出口 IP', () => {
  ok(/tunStatus/.test(settingsVue) && /window\.api\.tunStatus\(\)/.test(settingsVue), '设置页未调用 tunStatus')
  ok(/网络接管状态/.test(settingsVue), '设置页缺接管状态展示')
  ok(/当前出口 IP/.test(settingsVue) && /出口 IP：/.test(settingsVue), '设置页缺出口 IP 展示')
  ok(/aria-label="TUN 模式开关"/.test(settingsVue), 'TUN 开关丢失')
})

test('非 macOS 平台：占用探测不调用 macOS 命令、不标记 probeFailed，避免启动自动系统代理被卡死', async () => {
  for (const platform of ['win32', 'linux']) {
    let calls = 0
    const occ = await tg.probeTunOccupancy({ platform, execText: async () => { calls++; return { ok: false, text: '', error: 'should not run' } } })
    ok(calls === 0, platform + ' 不应执行 netstat/scutil/route')
    ok(occ && occ.probeFailed !== true, platform + ' 不应返回 probeFailed')
    ok(Array.isArray(occ.routes) && occ.routes.length === 0 && occ.dnsHijacked === false, platform + ' 应返回无 TUN 占用')
  }
})
test('macOS 探测失败仍保持 fail-closed（probeFailed=true）', async () => {
  const occ = await tg.probeTunOccupancy({ platform: 'darwin', attempts: 1, retryDelayMs: 0, execText: async () => ({ ok: false, text: '', error: 'boom' }), readResolv: () => ({ ok: false, text: '' }) })
  ok(occ && occ.probeFailed === true, 'macOS 关键探测失败必须标记 probeFailed')
})

;(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); pass++; console.log('  PASS ' + name) }
    catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
  }
  console.log('\nPASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
})()