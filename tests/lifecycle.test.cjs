/* 启停生命周期门禁：
 * 1) 启动即可用：自动模式在内核就绪后自动接管系统代理；有外代理/TUN 占用时不抢；
 * 2) 退出必干净：关闭主窗口即退出；退出/断开还原系统代理基线、停看门狗/流/MITM/提权内核/普通内核；
 * 3) 启动对账：上次异常退出遗留的代理先还原；归一化基线不把自己的端口当原设置。
 * 运行: node tests/lifecycle.test.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
async function test(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}

async function main() {
  const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const store = fs.readFileSync(path.join(base, 'src/main/store.ts'), 'utf-8')
  const spx = fs.readFileSync(path.join(base, 'src/main/sysproxy.ts'), 'utf-8')
  const settingsVue = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')
  const { migrateSettings, SETTINGS_SCHEMA_VERSION } = await import('file://' + path.join(base, 'src/main/settings-migrate.ts'))

  console.log('\n== A. 默认值 / 配置迁移 ==')
  await test('默认开启自动系统代理，关闭窗口不再隐藏到托盘', async () => {
    ok(/sysProxyMode:\s*'auto'/.test(store.slice(store.indexOf('export const DEFAULTS'))), 'DEFAULTS.sysProxyMode 应为 auto')
    ok(/closeToTray:\s*false/.test(store.slice(store.indexOf('export const DEFAULTS'))), 'DEFAULTS.closeToTray 应为 false')
  })
  await test('v4 → v5：旧默认 keep 迁移为 auto，closeToTray 关闭，保留 TUN 用户设置', async () => {
    ok(SETTINGS_SCHEMA_VERSION >= 5, 'schema 应 >= 5')
    const r = migrateSettings({ schemaVersion: 4, sysProxyMode: 'keep', closeToTray: true, tun: { enable: true, stack: 'gvisor' }, mixedPort: 7897, customRules: ['MATCH,DIRECT'] })
    ok(r.changed === true && r.to === SETTINGS_SCHEMA_VERSION, 'v4 应被迁移')
    ok(r.settings.sysProxyMode === 'auto', '旧默认 keep 应迁移为 auto: ' + r.settings.sysProxyMode)
    ok(r.settings.closeToTray === false, 'closeToTray 应迁移为 false')
    ok(r.settings.tun.enable === true && r.settings.tun.stack === 'gvisor', 'v5 迁移不应改写 v4 用户 TUN 设置')
    ok(r.settings.mixedPort === 7897 && r.settings.customRules[0] === 'MATCH,DIRECT', '不得丢用户数据')
  })
  await test('v4 → v5：显式 clear 保留；升级后再次加载幂等', async () => {
    const r = migrateSettings({ schemaVersion: 4, sysProxyMode: 'clear', closeToTray: true })
    ok(r.settings.sysProxyMode === 'clear', '显式清除系统代理应保留')
    const again = migrateSettings(r.settings)
    ok(again.changed === false, '已是 v5 不应重复迁移')
  })

  console.log('\n== B. 启动即可用 ==')
  await test('whenReady：先启动对账，再启动内核', async () => {
    const i = idx.indexOf('app.whenReady()')
    const j = idx.indexOf('await reconcileStaleProxyOnStartup()', i)
    // 只匹配 whenReady 顶层启动序列里的 startKernel（CLI 控制回调里也有嵌套的 await startKernel()）
    const k = idx.indexOf('  try {\n    await startKernel()\n  } catch', i)
    ok(i >= 0 && j >= 0 && k >= 0, '缺启动对账或 startKernel 调用')
    ok(j < k, '必须先对账还原遗留代理，再启动内核')
  })
  await test('startKernel：内核就绪后调用 ensureAutoSystemProxy', async () => {
    const i = idx.indexOf('async function startKernel')
    const body = idx.slice(i, i + 700)
    ok(/await startCoreBySettings\(\)/.test(body), 'startKernel 未启动内核')
    ok(/await ensureAutoSystemProxy\(\)/.test(body), 'startKernel 未按自动模式接管系统代理')
    ok(body.indexOf('startCoreBySettings()') < body.indexOf('ensureAutoSystemProxy()'), '必须先启动内核再接管代理')
  })
  await test('自动接管只作用于 auto 模式、TUN 关闭、内核 running', async () => {
    const i = idx.indexOf('async function doEnsureAutoSystemProxy')
    const body = idx.slice(i, i + 1600)
    ok(body.includes("s.tun?.enable) return false"), 'TUN 开启时不应叠加系统代理')
    ok(body.includes("(s.sysProxyMode || 'auto') !== 'auto'"), '非 auto 模式不应自动改系统代理')
    ok(body.includes('if (!coreState.running) return false'), '内核未就绪不应接管')
    ok(body.includes('readTunOccupancy()'), '自动接管前应检测其他 TUN/VPN 占用')
    ok(body.includes('enableSystemProxyNow('), '自动接管应复用统一开启入口')
  })
  await test('无可用节点：不接管系统代理，节点清空时释放已有接管', async () => {
    const i = idx.indexOf('async function doEnsureAutoSystemProxy')
    const body = idx.slice(i, i + 2700)
    const guard = body.indexOf('if (lastProxyCount <= 0)')
    const apply = body.indexOf('await enableSystemProxyNow(')
    ok(guard >= 0, '缺无节点护栏')
    ok(apply > guard, '无节点护栏必须在 enableSystemProxyNow 之前')
    ok(body.slice(guard, apply).includes('restoreSystemProxy()'), '节点清空后未还原系统代理')
  })
  await test('配置热重载：新增首个订阅自动接管、删空自动关 TUN 并释放系统代理', async () => {
    const i = idx.indexOf('async function applyConfigHot')
    const body = idx.slice(i, i + 3000)
    ok(/count <= 0[\s\S]{0,260}setTunSetting\(false/.test(body), '删空节点后未自动关闭 TUN')
    ok(/await ensureAutoSystemProxy\(\)/.test(body), '配置热重载后未同步系统代理接管状态')
  })
  await test('无可用节点禁止开启 TUN（设置页 / 托盘 / 启动兜底）', async () => {
    const set = idx.slice(idx.indexOf('async function setTunSetting'), idx.indexOf('async function reconcileStaleProxyOnStartup'))
    ok(/lastProxyCount <= 0/.test(set) && /还没有可用节点/.test(set), '设置页开启 TUN 缺无节点拦截')
    const start = idx.slice(idx.indexOf('async function startCoreBySettings'), idx.indexOf('async function startKernel'))
    ok(/lastProxyCount <= 0/.test(start) && /enable: false/.test(start), '启动 TUN 缺无节点自动回退')
  })
  await test('统一开启入口：TUN/外代理硬护栏 + 基线归一化 + 失败回滚', async () => {
    const i = idx.indexOf('async function enableSystemProxyNow')
    const body = idx.slice(i, i + 1900)
    ok(body.includes('readTunOccupancy()'), '开启前未检查其他 TUN/VPN')
    const read = body.indexOf('const currentSnap = await snapshotServices()')
    const det = body.indexOf('detectForeignProxyIn')
    const guard = body.indexOf('assertProxySafe')
    const snap = body.indexOf('captureBaselineSnapshot(currentSnap')
    const apply = body.indexOf('applyProxyAll')
    ok(read >= 0 && det > read && guard > det && snap > guard && apply > snap, '顺序应为 读快照→检测外代理→护栏→存基线→应用')
    ok(body.includes('restoreSystemProxy()'), '应用失败未回滚还原')
  })
  await test('基线快照：已有快照不覆盖，拍摄前归一化本应用残留与死代理', async () => {
    const i = idx.indexOf('async function captureBaselineSnapshot')
    const body = idx.slice(i, i + 420)
    ok(/if \(loadSnapshot\(\)\) return/.test(body), '已有基线快照不得被覆盖')
    ok(body.includes('prefetched ||') && body.includes('baselineSnapshot(snap'), '拍摄基线必须归一化')
    const b = idx.indexOf('async function baselineSnapshot')
    const base = idx.slice(b, b + 420)
    ok(base.includes('normalizeBaselineSnapshot(snap, proxyPort(), stale)'), '基线必须归一化本应用残留与死代理')
  })
  await test('退出后再次启动对账：恢复上次遗留，不覆盖其他程序', async () => {
    const i = idx.indexOf('async function reconcileStaleProxyOnStartup')
    const body = idx.slice(i, i + 800)
    ok(body.includes('s.sysProxyOn') && body.includes('loadSnapshot()'), '对账条件应同时看运行时标记与快照')
    ok(body.includes('restoreSystemProxy()'), '对账未还原系统代理')
    ok(body.includes('cur.sysProxyOn = false'), '对账后未复位运行时 sysProxyOn')
    ok(settingsVue.includes('启动接管') && settingsVue.includes('退出还原'), '设置页应说明自动模式行为')
  })

  console.log('\n== C. 关闭应用 = 全部退出且还原系统网络 ==')
  await test('关闭主窗口即退出应用，不再隐藏到托盘常驻', async () => {
    const i = idx.indexOf("win.on('close'")
    const body = idx.slice(i, i + 360)
    ok(body.includes('e.preventDefault()') && body.includes('app.quit()'), '关闭窗口应触发统一退出')
    ok(!body.includes('closeToTray'), '关闭窗口不得隐藏到托盘常驻')
    ok(!body.includes('win?.hide()') || body.indexOf('win?.hide()') < body.indexOf('app.quit()'), '收窗只用于退出前的即时过渡')
    const w = idx.indexOf("app.on('window-all-closed'")
    ok(w >= 0 && /app\.quit\(\)/.test(idx.slice(w, w + 180)), 'window-all-closed 应退出应用（含 macOS）')
    ok(!settingsVue.includes('关闭窗口时隐藏到托盘') && !settingsVue.includes('closeToTray'), '设置页不应再提供关闭隐藏到托盘')
  })
  await test('before-quit：防重入 + 还原代理 + 停看门狗/流/MITM + 清提权与普通内核 + 退出', async () => {
    const i = idx.indexOf("app.on('before-quit'")
    const j = idx.indexOf('// 系统注销/关机', i)
    const body = idx.slice(i, j)
    ok(body.includes('if (quitting) { e.preventDefault(); return }'), '清理期间二次退出必须拦截，不能跳过清理')
    ok(body.includes('stopHealthGuard()'), '退出未停看门狗')
    ok(body.includes('loadSettings().sysProxyOn || loadSnapshot()'), '退出应按快照/状态还原系统代理')
    ok(body.includes('restoreSystemProxy()'), '退出未还原系统代理')
    ok(body.includes('stopStreams()'), '退出未停流量流')
    ok(body.includes('stopMitm()'), '退出未停 MITM')
    ok(body.includes("stopCoreElevated({ allowPrompt: false"), '退出未免授权清理提权 TUN 内核')
    ok(body.includes('await stopCore()'), '退出未清理普通内核')
    ok(body.includes('app.exit(0)'), '清理后未退出进程')
    ok(body.indexOf('restoreSystemProxy()') < body.indexOf('app.exit(0)'), '必须先还原网络再退出')
  })
  await test('断开连接 / 调用 core:stop：还原代理基线并清理提权与普通内核', async () => {
    const i = idx.indexOf('async function stopKernel')
    const body = idx.slice(i, i + 1400)
    ok(body.includes('cur.sysProxyOn || loadSnapshot()'), '断开未检查快照')
    ok(body.includes('restoreSystemProxy()'), '断开未还原系统代理')
    ok(body.includes("stopCoreElevated({ allowPrompt: false"), '断开未清提权内核')
    ok(body.includes('await stopCore()'), '断开未清普通内核')
    ok(body.includes('s.sysProxyOn = false'), '断开未复位 sysProxyOn')
  })
  await test('连接/取消 TUN/热关 TUN/重建配置后都会恢复自动接管', async () => {
    const sc = idx.slice(idx.indexOf('async function setCoreRunning'), idx.indexOf('// ---- URL Scheme / IPC 共用动作实现 ----'))
    ok(sc.includes('await ensureAutoSystemProxy()'), 'setCoreRunning 未自动接管')
    const rb = idx.slice(idx.indexOf('async function rebuildAndRestart'), idx.indexOf('function proxyPort'))
    ok(rb.includes('if (!loadSettings().tun?.enable) await ensureAutoSystemProxy()'), 'rebuildAndRestart 关闭 TUN 后未恢复系统代理')
    const tun = idx.slice(idx.indexOf('async function setTunSetting'), idx.indexOf('async function startCoreBySettings'))
    ok(/if \(!enable[\s\S]{0,80}ensureAutoSystemProxy\(\)/.test(tun), '热关闭 TUN 后未切换回系统代理')
    const trayTun = idx.slice(idx.indexOf('// 菜单栏「TUN 模式」'), idx.indexOf('// 状态栏「一键添加节点」'))
    ok(trayTun.includes('if (!want) await ensureAutoSystemProxy()'), '托盘关闭 TUN 后未恢复系统代理')
    const start = idx.slice(idx.indexOf('app.whenReady()'), idx.indexOf('// 恢复脚本', idx.indexOf('app.whenReady()')))
    ok(start.includes('fallback') || start.includes("s.tun = { ...s.tun, enable: false }"), '启动 TUN 失败未回退普通模式')
  })
  await test('系统代理读取按行解析（Server 为空不会误读下一行 Port）', async () => {
    ok(/\^Server:/.test(spx) && /\^Port:/.test(spx), 'readService 应按行解析 Server/Port')
    ok(!/Server:\\s\*\(\\S\+\)/.test(spx), '仍存在跨行吞 Port 的旧正则')
    ok(spx.includes('if (failed) throw new Error'), '还原失败应保留快照并报错，不静默当成功')
    ok(spx.includes('cur.enabled && !isOwnProxyState(cur, ourPort)'), '还原时不得覆盖其他程序当前启用的代理')
  })

  console.log('\n==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
}
main().catch((e) => { console.error(e); process.exit(1) })
