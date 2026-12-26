/* v0.8.0 审计与优化回归门禁（静态不变量 + 可核对的口径）
 * 运行: node tests/v080-audit.test.cjs
 */
const fs = require('node:fs')
const path = require('node:path')

const base = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(base, p), 'utf-8')

let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (a !== b) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' !== ' + JSON.stringify(b)) }

const idx = read('src/main/index.ts')
const streams = read('src/main/streams.ts')
const preload = read('src/preload/index.ts')
const env = read('src/renderer/src/env.d.ts')
const app = read('src/renderer/src/App.vue')
const state = read('src/renderer/src/state.ts')
const modal = read('src/renderer/src/modal.ts')
const settings = read('src/renderer/src/views/SettingsView.vue')
const dataView = read('src/renderer/src/views/DataView.vue')
const leakSheet = read('src/renderer/src/components/LeakDrillSheet.vue')
const mitm = read('src/renderer/src/views/MitmView.vue')

console.log('\n== A. 死代码 / 死事件清理 ==')
test('无订阅者的 evt:shortcuts / evt:rule-providers 发送已删除', () => {
  ok(!/send\('evt:shortcuts'/.test(idx), 'evt:shortcuts 仍在发送')
  ok(!/evt:rule-providers/.test(idx), 'evt:rule-providers 仍在发送')
  ok(!/emitShortcutsStatus/.test(idx), 'emitShortcutsStatus 残留')
  ok(idx.includes('shortcutsStatusPayload'), 'shortcuts:status 仍应使用 shortcutsStatusPayload')
})
test('modal.ts 不再暴露无人调用的 hasOpenModal', () => {
  ok(!/hasOpenModal/.test(modal), 'hasOpenModal 残留')
})
test('弹层观察者合并到动画帧并在清理时移除点击监听', () => {
  ok(modal.includes('function scheduleSync'), '缺少 rAF 合并')
  ok(/new MutationObserver\(\(\) => scheduleSync\(\)\)/.test(modal), 'MutationObserver 未走合并调度')
  ok(modal.includes('removeEventListener(\'click\', onDocClick, true)'), '清理未移除 click 监听')
})

console.log('\n== B. 性能优化点（行为 + 可复核的源码断言） ==')
test('高频流仅在窗口可见且未最小化时推送', () => {
  ok(streams.includes("new Set(['evt:traffic', 'evt:connections', 'evt:memory', 'evt:log'])"), '缺少高频通道白名单')
  ok(streams.includes('!w.isVisible() || w.isMinimized()'), '缺少可见性门控')
  ok(app.includes("document.addEventListener('visibilitychange'"), '渲染层回前台缺少对账')
  ok(app.includes('await window.api.traffic()') && app.includes('await window.api.connections()'), '回前台对账不完整')
})
test('后台轮询使用轻量 coreStatus(true)，不带 200 条日志', () => {
  ok(idx.includes('ipcMain.handle(\'core:status\', (_e, light?: boolean)'), 'core:status 未支持 light')
  ok(idx.includes('logs: light ? [] : coreState.logs.slice(-200)'), 'light 模式仍返回日志')
  ok(preload.includes('coreStatus: (light?: boolean) => ipcRenderer.invoke(\'core:status\', light === true)'), 'preload coreStatus 未透传 light')
  ok(env.includes('coreStatus: (light?: boolean) => Promise<any>'), 'env.d.ts coreStatus 类型未更新')
  ok(app.includes('await window.api.coreStatus(true)'), 'App.vue 轮询未使用轻量模式')
})
test('sub:list 不再把订阅正文经 IPC 下发（只给元数据）', () => {
  ok(idx.includes('const { content: _omit, ...meta } = s as any'), 'sub:list 仍在返回 content')
  ok(idx.includes('hasContent: contentBytes > 0, contentBytes'), 'sub:list 缺少 hasContent/contentBytes')
  const e2e = read('tests/e2e/smoke.cjs')
  ok(e2e.includes('hasContent: !!row.hasContent'), 'E2E 断言未同步到 hasContent')
  ok(!/window\.api\.listSubs\(\)[^)]*\)\.then\([^)]*content/.test(e2e), 'E2E 仍依赖 listSubs 的 content')
  ok(!/S\.subs[\s\S]{0,200}\.content\b/.test(state), 'state 仍读取订阅正文')
})
test('规则集轮询由 60s 降为 5 分钟，仍保留 unref 与启动补拉', () => {
  ok(idx.includes('ruleProviderTimer = setInterval(() => { void ruleProviderPass() }, 5 * 60 * 1000)'), '规则集轮询间隔未调整')
  ok(idx.includes('scheduleRuleProviderPass(8000)') && idx.includes('ruleProviderTimer.unref?.()'), '启动补拉 / unref 丢失')
  ok(!idx.includes("setInterval(() => { void ruleProviderPass() }, 60 * 1000)"), '旧的 60s 轮询仍在')
})
test('syncTrayState 只解析一次 settings', () => {
  const start = idx.indexOf('async function syncTrayState()')
  const end = idx.indexOf('/** 节点/策略组切换后', start)
  const fn = idx.slice(start, end)
  eq((fn.match(/loadSettings\(\)/g) || []).length, 1, 'syncTrayState 中 loadSettings 调用次数')
})
test('MITM 页：隐藏时不轮询、解密未运行时不拉记录', () => {
  ok(mitm.includes("setInterval(() => { if (!document.hidden) void load() }, 2000)"), 'MITM 轮询未判 document.hidden')
  ok(mitm.includes('if (st.value && st.value.running)'), 'MITM 未判 running 仍拉记录')
})

console.log('\n== C. 结构去重与状态一致性 ==')
test('泄漏演练最近结果收敛到共享状态 S.leakLatest', () => {
  ok(state.includes('leakLatest: any') && state.includes('export async function refreshLeakLatest'), 'state 缺少共享泄漏演练状态')
  ok(state.includes('export function fmtLeakTime'), 'state 缺少 fmtLeakTime')
  ok(dataView.includes('S.leakLatest') && !/const leakLatest = ref/.test(dataView), 'DataView 仍有本地 leakLatest')
  ok(settings.includes('S.leakLatest') && !/const leakLatest = ref/.test(settings), 'SettingsView 仍有本地 leakLatest')
  ok(leakSheet.includes('void refreshLeakLatest()'), 'LeakDrillSheet 未同步共享状态')
  ok(leakSheet.includes('S.leakLatest = null'), '清空演练历史未同步清空共享状态')
})
test('fmtBytes 只在 state.ts 维护一份（MitmView 走共享实现）', () => {
  ok(mitm.includes("import { toast, fmtBytes } from '../state'"), 'MitmView 未复用 state.fmtBytes')
  ok(!/function fmtBytes/.test(mitm), 'MitmView 仍保留本地 fmtBytes')
})
test('窄屏快捷键弹层说明文字使用弹层内边距（不再贴边）', () => {
  ok(settings.includes('class="section-footer sheet-foot"'), '快捷键弹层提示未加 sheet-foot')
  ok(settings.includes('.sheet-foot { padding: 8px 18px 0; }'), '缺少 sheet-foot 样式')
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }