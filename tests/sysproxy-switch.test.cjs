/* 系统代理报错/不生效回归门禁：一键切换 TUN↔系统代理、失效残留清理、错误文案不自相矛盾 */
const fs = require('node:fs')
const path = require('node:path')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; failures.push(n + ': ' + e.message); console.log('  FAIL ' + n + ' -> ' + e.message) } }
const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
const sys = fs.readFileSync(path.join(base, 'src/main/sysproxy.ts'), 'utf-8')
const state = fs.readFileSync(path.join(base, 'src/renderer/src/state.ts'), 'utf-8')
const sv = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')

test('前端点击系统代理不再被 TUN 拦截报错', () => {
  const i = sv.indexOf('async function onToggleSysProxy')
  ok(i >= 0, '缺 onToggleSysProxy')
  const body = sv.slice(i, i + 260)
  ok(body.includes('await toggleSysProxy()'), '未调用统一 toggleSysProxy')
  ok(!/tun\?\.enable[\s\S]{0,80}return/.test(body), 'TUN 开启时仍直接 return 拒绝')
  ok(!sv.includes('请先关闭 TUN 模式'), '设置页仍残留「请先关闭 TUN 模式」报错文案')
  const t = state.indexOf('export async function toggleSysProxy')
  const tb = state.slice(t, t + 900)
  ok(!/tun\?\.enable[\s\S]{0,120}return/.test(tb), 'state.ts 仍在 TUN 开启时拒绝系统代理')
  ok(tb.includes('setSysProxy(next)') && tb.includes('switchedFromTun'), '未处理后端一键切换结果')
  ok(tb.includes("S.settings.tun.enable = false"), '切换成功后界面 TUN 开关未同步关闭')
})

test('主进程 sysproxy:set 走一键切换：先热关 TUN → 等路由撤回 → 再开系统代理', () => {
  const si = idx.indexOf("ipcMain.handle('sysproxy:set'")
  const sb = idx.slice(si, si + 1400)
  ok(sb.includes('switchToSystemProxyMode('), 'sysproxy:set 未走一键切换入口')
  ok(sb.includes('switchedFromTun'), '返回值无切换标记，界面无法同步')
  const sw = idx.indexOf('async function switchToSystemProxyMode')
  ok(sw >= 0, '缺 switchToSystemProxyMode')
  const swb = idx.slice(sw, sw + 1000)
  const stop = swb.indexOf('setTunSetting(false')
  const wait = swb.indexOf('waitForTunRoutesCleared')
  const on = swb.indexOf('enableSystemProxyNow({ skipTunCheck: switchedFromTun')
  ok(stop >= 0 && wait > stop && on > wait, '顺序应为 关 TUN→等路由撤回→开系统代理')
  ok(swb.includes('skipAutoProxy: true'), '切系统代理时关 TUN 不应并发自动开代理')
  const st = idx.indexOf('async function setTunSetting')
  const nextFn = idx.indexOf('\nfunction ', st + 30)
  const stb = idx.slice(st, nextFn > st ? nextFn : st + 6000)
  ok(stb.includes('opts?.skipAutoProxy'), 'setTunSetting 未支持跳过自动接管')
  ok(stb.includes('s.tun = next') && stb.includes('writeConfig()'), '关闭 TUN 未落盘设置/重建配置')
})

test('TUN 关闭后的热关闭路由等待有上限，不会无限卡住', () => {
  const i = idx.indexOf('async function waitForTunRoutesCleared')
  const b = idx.slice(i, i + 500)
  ok(/maxMs\s*=\s*2500/.test(b), '缺 2500ms 上限')
  ok(b.includes('readTunOccupancy()') && b.includes('occ.routes.length') && b.includes('occ.dnsHijacked'), '未检查路由/DNS 接管是否撤回')
})

test('失效本机代理残留不再阻断系统代理，并会被归一化清理', () => {
  ok(sys.includes('export async function detectForeignProxyInServices'), '缺死代理分析函数')
  ok(sys.includes('isLoopbackProxyHost') && sys.includes('probeLoopbackProxy'), '缺本机端口存活探测')
  ok(sys.includes('stale.push(item)'), '未把无监听本机代理归为 stale')
  ok(sys.includes('staleTargets.has(') && sys.includes('const isStale ='), '基线归一化未按地址+端口处理 stale')
  const h = idx.indexOf('async function enableSystemProxyNow')
  const hb = idx.slice(h, h + 2200)
  ok(hb.includes('detectForeignProxyInServices(currentSnap, port)'), '开启系统代理未使用死代理分析')
  ok(hb.includes('scan.stale') && hb.includes('captureBaselineSnapshot(currentSnap, scan.stale)'), '基线快照未传入 stale 清理列表')
  ok(hb.includes('scan.foreign'), '外来代理护栏仍使用 scan.foreign')
})

test('真监听的其他代理仍硬拒绝（不误抢）', () => {
  const a = sys.indexOf('export function assertProxySafe')
  const ab = sys.slice(a, a + 850)
  ok(ab.includes('if (!opts.coreRunning)') && ab.includes('if (f)'), '内核未就绪/外来冲突护栏缺失')
  ok(ab.includes('已拒绝接管系统代理'), '冲突时仍应拒绝')
  const d = sys.indexOf('export async function detectForeignProxyInServices')
  const db = sys.slice(d, d + 1200)
  ok(db.includes('if (!alive) { stale.push(item); continue }'), '仅无监听本机代理归为 stale')
  ok(db.includes('if (!foreign) foreign = item'), '存活的本机/远端代理仍记为 foreign')
})

test('托盘自动配置系统代理同样走一键切换', () => {
  const ti = idx.indexOf("action: 'auto' | 'clear' | 'keep' = 'auto'")
  const tb = idx.slice(ti, ti + 1100)
  ok(tb.includes('switchToSystemProxyMode()'), '托盘自动模式仍直接调用旧入口，TUN 下会报错')
})

console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log(failures.join('\n')); process.exit(1) }