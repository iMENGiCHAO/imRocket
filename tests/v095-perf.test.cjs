/* v0.9.5 启动关键路径优化静态回归（版本号断言随版升级）：
 *  - 渲染层就绪握手（首屏两帧后再开始配置/geo/内核）
 *  - 配置预校验缓存 + 配置未变跳过原子重写
 *  - 窗口 show:false + 首帧显示 + 2 秒显示兜底
 *  - 基准脚本支持打包态/递归进程树/可配置输出
 * 运行: node tests/v095-perf.test.cjs
 */
const fs = require('node:fs')
const path = require('node:path')

const base = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(base, p), 'utf-8')

let pass = 0, fail = 0
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; console.log('  FAIL ' + n + ' -> ' + e.message) } }
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }

test('渲染层首屏就绪后才通知主进程开始配置/内核启动', () => {
  const app = read('src/renderer/src/App.vue')
  const preload = read('src/preload/index.ts')
  const env = read('src/renderer/src/env.d.ts')
  const idx = read('src/main/index.ts')
  ok(/window\.api\.uiReady\?\.\(\)/.test(app), 'App.vue 应调用 uiReady')
  ok(/requestAnimationFrame\(\(\) => requestAnimationFrame/.test(app), '应在两帧绘制后发送')
  ok(/uiReady: \(\) => ipcRenderer\.send\('app:ui-ready'\)/.test(preload), 'preload 应暴露 uiReady')
  ok(/uiReady: \(\) => void/.test(env), 'env.d.ts 应声明 uiReady')
  ok(/ipcMain\.once\('app:ui-ready'/.test(idx), '主进程应监听 app:ui-ready')
  ok(/setTimeout\(kick, 3500\)/.test(idx), '应有 3.5s 兜底避免卡死')
})

test('启动阶段不阻塞首窗关键路径', () => {
  const idx = read('src/main/index.ts')
  const when = idx.slice(idx.lastIndexOf('app.whenReady().then'))
  const iCreate = when.indexOf('createWindow()')
  const iPolicy = when.indexOf('applySessionPolicy()', iCreate)
  const iDock = when.indexOf('app.dock.setIcon', iCreate)
  ok(iCreate > 0 && iPolicy > iCreate, 'applySessionPolicy 应移到 createWindow 之后')
  ok(iDock > iCreate, 'Dock 图标设置应移到 createWindow 之后')
  const beforeWin = when.slice(0, iCreate)
  ok(!/applySessionPolicy\(\)/.test(beforeWin), '窗口创建前不应初始化 session')
  ok(/migrateLegacyUserData/.test(beforeWin) && beforeWin.indexOf('migrateLegacyUserData') < beforeWin.indexOf('syncKernelFromSettings'), '用户数据迁移应先于 syncKernelFromSettings')
})

test('配置未变跳过重写 + 校验缓存', () => {
  const idx = read('src/main/index.ts')
  const core = read('src/main/core.ts')
  ok(/if \(oldConfig !== config\) writeWithBackup\(configPath\(\), config\)/.test(idx), '配置内容一致时应跳过写盘')
  ok(/configVerifyCachePath/.test(core) && /core-validate-cached/.test(core), '应有配置校验缓存')
  ok(/configVerifyKey[\s\S]*sha256[\s\S]*st\.size/.test(core), '缓存键应包含配置内容与内核二进制大小/mtime')
  ok(/saveConfigVerified\(kernel, verifyKey\)/.test(core), '校验通过后应写缓存')
})

test('隐藏创建窗口，首帧显示并带兜底', () => {
  const idx = read('src/main/index.ts')
  ok(/show: false,/.test(idx), 'BrowserWindow 应 show:false')
  ok(/win\.once\('ready-to-show'[\s\S]*revealWindow\(\)/.test(idx), '首帧后应 revealWindow')
  ok(/setTimeout\(revealWindow, 2000\)/.test(idx), '应有 2s 显示兜底')
})

test('基准脚本支持打包态与递归进程树', () => {
  const bench = read('scripts/bench-startup.cjs')
  ok(/--exe/.test(bench) && /executablePath: exe/.test(bench), '支持 --exe 测安装版/打包态')
  ok(/function collectProcessTree/.test(bench) && /byParent/.test(bench), '应递归统计整棵进程树')
  ok(/ci-startup-bench\.json/.test(bench), '默认输出中性命名 CI 基准文件')
  ok(/startupTrace: readTrace/.test(bench), '应采集主进程启动分段 trace')
})

test('networksetup 与 TUN 探测限流/单飞，避免启动子进程风暴', () => {
  const sp = read('src/main/sysproxy.ts')
  const tun = read('src/main/tun-guard.ts')
  ok(/NS_MAX_CONCURRENCY = 3/.test(sp) && /nsQueue/.test(sp), 'networksetup 应限制并发 3')
  ok(/snapshotAllInflight/.test(sp), '全量 snapshotServices 并发调用应单飞')
  ok(/tunOccupancyInflight/.test(tun), 'readTunOccupancy 并发调用应单飞')
})

test('性能回归门禁脚本与 CI 采样步骤', () => {
  const chk = read('scripts/check-perf.cjs')
  const ci = read('.github/workflows/ci.yml')
  const pkg = JSON.parse(read('package.json'))
  ok(/max-ready/.test(chk) && /processTreeRssMB/.test(chk), 'check-perf 应检查首屏与内存阈值')
  ok(/bench-startup\.cjs/.test(ci) && /check-perf\.cjs/.test(ci), 'CI 应采样并检查性能基线')
  ok(pkg.scripts['bench:startup'] && pkg.scripts['perf:check'], 'package.json 应暴露基准与门禁脚本')
  ok(/^\d+\.\d+\.\d+$/.test(pkg.version), '版本号应为 x.y.z')
})

console.log(`\nPASS=${pass} FAIL=${fail}`)
if (fail) process.exit(1)
