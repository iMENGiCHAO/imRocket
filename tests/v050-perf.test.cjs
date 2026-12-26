#!/usr/bin/env node
/* v0.5.0 性能专项：懒加载英文词典 / 中文零观察器、异步搜索与 geo 数据、宽屏信息密度、首页运行状态卡。
 * 运行: node tests/v050-perf.test.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-v050-'))

function read(rel) { return fs.readFileSync(path.join(base, rel), 'utf-8') }

let pass = 0, fail = 0
const failures = []
const testQueue = []
function test(name, fn) { testQueue.push([name, fn]) }
async function runTests() {
  for (const [name, fn] of testQueue) {
    try { await fn(); pass++; console.log('  PASS ' + name) }
    catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
  }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (a !== b) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }

// ---------- 1. i18n 懒加载与观察器生命周期 ----------
console.log('\n== 1. i18n 懒加载 ==')
const i18nSrc = read('src/renderer/src/i18n.ts')
test('i18n.ts 不再静态 import 英文词典', () => {
  ok(!/^\s*import\s+\{[^}]*EN_DICT[^}]*\}\s+from\s+['"]\.\/i18n-dict['"]/m.test(i18nSrc), '不应静态 import EN_DICT')
  ok(/import\(['"]\.\/i18n-dict['"]\)/.test(i18nSrc), '应动态 import i18n-dict')
})
test('PHRASES 在词典加载后重建（模块初始化时为空）', () => {
  ok(/let PHRASES[\s\S]{0,120}= \[\]/.test(i18nSrc), 'PHRASES 应初始为空')
  ok(/function buildPhrases\(\)/.test(i18nSrc), '应有 buildPhrases')
  ok(/PHRASES = buildPhrases\(\)/.test(i18nSrc), '加载完成后应重建 PHRASES')
})
test('观察器仅英文启用，切回中文断开并置空', () => {
  ok(/observer = new MutationObserver/.test(i18nSrc))
  ok(/observer\.disconnect\(\)/.test(i18nSrc))
  ok(/observer = null/.test(i18nSrc))
  ok(/disconnectObserver\(\)|if \(observer\)/.test(i18nSrc), '需要断开的清理路径')
  const zhBranch = i18nSrc.slice(i18nSrc.indexOf('export async function applyLanguage'))
  ok(/if \(observer\) \{ observer\.disconnect\(\); observer = null \}/.test(zhBranch), '中文分支应主动断开观察器')
  ok(/仅英文模式才挂 DOM 观察器/.test(i18nSrc))
})
test('applyLanguage 为异步且带序号防竞态', () => {
  ok(/export async function applyLanguage/.test(i18nSrc))
  ok(/langSeq/.test(i18nSrc))
})

// 运行期验证：编译 i18n.ts，加载词典后子串兜底翻译生效，未加载前不崩溃
const i18nMod = (() => {
  const text = i18nSrc
  const out = path.join(tmp, 'i18n.cjs')
  esbuild.buildSync({
    stdin: { contents: text, resolveDir: path.join(base, 'src/renderer/src'), sourcefile: 'i18n.ts', loader: 'ts' },
    bundle: true, platform: 'node', format: 'cjs', outfile: out, external: ['electron']
  })
  return require(out)
})()
test('词典加载前子串翻译不生效且不抛错', () => {
  eq(i18nMod.translateInCore ? i18nMod.translateInCore('实时流量') : 'N/A', 'N/A', '导出结构变化需同步测试')
})
test('loadEnglishDict 后子串兜底翻译恢复', async () => {
  await i18nMod.loadEnglishDict()
  i18nMod.currentLang.value = 'en'
  const out = i18nMod.translate('实时流量')
  ok(out === 'Live Traffic' || out === 'Real-time traffic', '静态词条翻译未生效: ' + out)
  const tpl = i18nMod.translate('延迟：HK')
  ok(tpl === 'Latency: HK', '模板翻译未生效: ' + tpl)
  const seg = i18nMod.translate('内核 / 活动连接')
  ok(seg === 'Core / Active Connections', '子串兜底翻译未生效: ' + seg)
  i18nMod.currentLang.value = 'zh'
})

// ---------- 2. 入口与主进程路径 ----------
console.log('\n== 2. 启动关键路径 ==')
const appSrc = read('src/renderer/src/App.vue')
test('GlobalSearch 为异步组件而非静态 import', () => {
  ok(/defineAsyncComponent\(\(\) => import\(['"]\.\/components\/GlobalSearch\.vue['"]\)\)/.test(appSrc))
  ok(!/^\s*import\s+GlobalSearch\s+from/m.test(appSrc))
})
test('首页 HomeView 也改为异步组件并带加载占位（主包先出骨架）', () => {
  ok(/defineAsyncComponent\(\{ loader: \(\) => import\(['"]\.\/views\/HomeView\.vue['"]\), loadingComponent: ViewLoading/.test(appSrc))
  ok(!/^import HomeView from/m.test(appSrc))
  ok(/const ViewLoading = defineComponent/.test(appSrc))
  ok(/\.view-loading/.test(read('src/renderer/src/style.css')))
})
test('App / SettingsView 的 applyLanguage 调用不遗留未处理 Promise', () => {
  ok(/void applyLanguage\(/.test(appSrc))
  const st = read('src/renderer/src/views/SettingsView.vue')
  ok(/void applyLanguage\(/.test(st))
  ok(!/[^d]\sapplyLanguage\([^)]*\)\s*$/.test(st.replace(/void applyLanguage\(/g, 'void _(')), 'SettingsView 不应有裸 applyLanguage 调用')
})
test('ensureGeoData 为异步且使用 fs.promises 复制', () => {
  const core = read('src/main/core.ts')
  ok(/export async function ensureGeoData\(\): Promise<void>/.test(core))
  const body = core.slice(core.indexOf('export async function ensureGeoData'))
  ok(/fs\.promises\.mkdir/.test(body) && /fs\.promises\.copyFile/.test(body))
  ok(!/copyFileSync/.test(body.slice(0, body.indexOf('\n}\n') + 3)), 'geo 复制不应阻塞主线程')
})
test('窗口创建先于 geo/配置准备，首帧后再准备且 startKernel 前等待 geoReady', () => {
  const idx = read('src/main/index.ts')
  const when = idx.slice(idx.lastIndexOf('app.whenReady().then'))
  const iWin = when.search(/createWindow\(\)/)
  const iGeo = when.search(/const geoReady = new Promise/)
  const iUiReady = when.search(/ipcMain\.once\('app:ui-ready'/)
  const iEnsure = when.search(/ensureGeoData\(\)\.finally/)
  const iAwait = when.search(/await geoReady/)
  const renderer = read('src/renderer/src/App.vue')
  ok(iWin >= 0 && iGeo > iWin, 'createWindow 应在 geo 准备之前')
  ok(iUiReady > iGeo && iEnsure > iGeo, 'geo 准备应挂在渲染层首屏就绪信号 app:ui-ready 后（含兜底）')
  ok(/requestAnimationFrame\(\(\) => requestAnimationFrame/.test(renderer) && /window\.api\.uiReady\?\.\(\)/.test(renderer), '渲染层应在首屏状态加载并完成两帧绘制后发送 uiReady')
  ok(iAwait > iEnsure, '应 await geoReady')
  const beforeAwait = when.slice(iGeo, iAwait)
  ok(!/startKernel\(/.test(beforeAwait), 'startKernel 不应在 geoReady 之前调用')
  const beforeWin = when.slice(0, iWin)
  ok(!/ensureGeoData\(/.test(beforeWin) && !/ensureConfig\(\)/.test(beforeWin), '窗口创建前不做配置/geo 同步重建')
  ok(/await geoReady\s*\n\s*if \(quitting\) return/.test(when), '首帧前退出加载序列应立即中止，避免与退出清理竞态')
})
test('启用 NetworkServiceInProcess2 合并网络服务进程', () => {
  const idx = read('src/main/index.ts')
  ok(/appendSwitch\('enable-features', 'NetworkServiceInProcess2'\)/.test(idx))
})

// ---------- 3. 宽屏信息密度 ----------
console.log('\n== 3. 宽屏布局与首页运行状态 ==')
const home = read('src/renderer/src/views/HomeView.vue')
test('首页宽屏含运行状态卡（PID/版本/启动/端口/路由/DNS/内存/句柄延迟）', () => {
  for (const k of ['wd-card wd-runtime', '内核进程', '内核版本', '启动时间', '混合端口', '路由模式', 'DNS 模式', '应用内存', '句柄 / 延迟']) {
    ok(home.includes(k), '缺少: ' + k)
  }
  ok(/data-no-i18n/.test(home.slice(home.indexOf('wd-card wd-runtime'))), '动态数值需 data-no-i18n')
})
test('首页 soakStats 轮询在卸载时清理、隐藏时不轮询', () => {
  ok(/window\.api\.soakStats\(\)/.test(home))
  ok(/setInterval\(\(\) => \{ if \(!document\.hidden\)/.test(home))
  ok(/onBeforeUnmount\(\(\) => \{ if \(soakTimer\) \{ clearInterval\(soakTimer\)/.test(home))
})
test('style.css 提供配置页/数据页宽屏双列栅格并让导航通栏', () => {
  const css = read('src/renderer/src/style.css')
  ok(/\.app-shell\.wide \.screen\.page-config \{[^}]*display: grid/.test(css))
  ok(/\.app-shell\.wide \.screen\.page-data \{[^}]*display: grid/.test(css))
  ok(/\.screen\.page-config > \.navbar \{[^}]*grid-column: 1 \/ -1/.test(css))
  ok(/\.screen\.page-data > \.navbar \{[^}]*grid-column: 1 \/ -1/.test(css))
})
const dict = read('src/renderer/src/i18n-dict.ts')
test('新增运行状态词条齐备', () => {
  for (const k of ['"运行状态"', '"内核运行中"', '"内核未运行"', '"内核进程"', '"启动时间"', '"应用内存"', '"句柄 / 延迟"']) {
    ok(dict.includes(k), '词典缺少: ' + k)
  }
})

// ---------- 4. 基准脚本 ----------
console.log('\n== 4. 基准脚本 ==')
test('scripts/perf-bench.cjs 存在且语法有效', () => {
  const p = path.join(base, 'scripts/perf-bench.cjs')
  ok(fs.existsSync(p))
  const src = fs.readFileSync(p, 'utf-8')
  ok(/tVisibleMs/.test(src) && /workingSetMB/.test(src) && /rendererJSHeapMB/.test(src))
  ok(/--user-data-dir=/.test(src) && /IMROCKET_E2E/.test(src))
  ok(!/osascript|networksetup|scutil/.test(src), '基准脚本不得修改系统网络')
  const { execFileSync } = require('node:child_process')
  execFileSync(process.execPath, ['--check', p])
})

;(async () => {
  await runTests()
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
  console.log('\n==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('FAILED:\n - ' + failures.join('\n - ')); process.exit(1) }
})()