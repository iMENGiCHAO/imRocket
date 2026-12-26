#!/usr/bin/env node
/* v0.9.5 网络洞察 UI 静态结构门禁：视图接线 / IPC 调用 / 分段与空状态 / 图标与词条覆盖。
 * 运行: node tests/v094-insights-ui.test.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const base = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(base, p), 'utf-8')

let pass = 0, fail = 0
const failures = []
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; failures.push(n + ': ' + e.message); console.log('  FAIL ' + n + ' -> ' + e.message) } }

const view = read('src/renderer/src/views/InsightsView.vue')
const app = read('src/renderer/src/App.vue')
const data = read('src/renderer/src/views/DataView.vue')
const dict = read('src/renderer/src/i18n-dict.ts')
const iconSrc = read('src/renderer/src/components/Icon.vue')

console.log('\n== A. 视图接线 ==')
test('App 异步引入 InsightsView 并按 S.page === insights 渲染', () => {
  ok(app.includes("import('./views/InsightsView.vue')"), '缺少异步引入 InsightsView')
  ok(app.includes("S.page === 'insights'"), '缺少 insights 页面渲染分支')
})
test('侧栏 quickLinks 加入「网络洞察」，rootOf 归属 data', () => {
  ok(app.includes("id: 'insights'") && app.includes('网络洞察'), 'quickLinks 缺少网络洞察入口')
  ok(/insights:\s*'data'/.test(app), 'rootOf 未把 insights 归属 data')
})
test('DataView 提供「网络洞察」入口并跳转 go(insights)', () => {
  ok(data.includes("go('insights')"), 'DataView 缺少 go(insights)')
  ok(data.includes('网络洞察'), 'DataView 入口缺少网络洞察文案')
})

console.log('\n== B. 三段结构与 IPC 调用 ==')
test('顶部三个分段：规则体检 / 网络时间线 / 配置快照', () => {
  for (const label of ['规则体检', '网络时间线', '配置快照']) ok(view.includes(label), '缺少分段「' + label + '」')
})
test('规则体检调用 rulesAudit，含摘要、重新体检与样本局限说明', () => {
  ok(view.includes('window.api.rulesAudit()'), '缺少 rulesAudit 调用')
  ok(view.includes('重新体检'), '缺少重新体检按钮')
  ok(view.includes('基于当前连接样本，不代表历史从未命中'), '缺少样本局限说明')
  for (const label of ['未命中规则', '被遮挡规则', '规则冲突', '精简建议']) ok(view.includes(label), '体检缺少分区「' + label + '」')
})
test('时间线调用 timelineGet / timelineClear，含类型筛选、搜索、摘要与空状态', () => {
  ok(view.includes('window.api.timelineGet('), '缺少 timelineGet 调用')
  ok(view.includes('window.api.timelineClear()'), '缺少 timelineClear 调用')
  for (const label of ['连接', '告警', '日志', '模式', '出口 IP', '系统', '内核']) ok(view.includes(label), '时间线缺少类型「' + label + '」')
  ok(view.includes('搜索事件标题或详情'), '缺少时间线搜索框')
  ok(view.includes('暂无事件'), '缺少时间线空状态')
})
test('快照调用 snapshotsList / snapshotCapture / snapshotDiff / snapshotRollback / snapshotDelete', () => {
  for (const m of ['snapshotsList()', 'snapshotCapture(', 'snapshotDiff(', 'snapshotRollback(', 'snapshotDelete(']) {
    ok(view.includes('window.api.' + m), '缺少 ' + m)
  }
  ok(view.includes('与当前对比'), '缺少与当前对比操作')
  ok(view.includes('暂无配置快照，点击上方按钮创建'), '缺少快照空状态')
})
test('Diff 视图按文件分组展示 + / - / 空格行，统计新增与删除', () => {
  ok(view.includes('变更文件'), '缺少变更文件分区')
  ok(view.includes("ln.type === 'add' ? '+'"), '缺少新增行标记')
  ok(view.includes("ln.type === 'del' ? '-'"), '缺少删除行标记')
  ok(view.includes('两个配置一致，无变更'), '缺少无变更空状态')
})
test('回滚二次确认，成功后刷新全局设置并提示', () => {
  ok(view.includes('ConfirmSheet'), '缺少回滚/删除确认弹层')
  ok(view.includes('confirmRollback'), '缺少回滚确认处理')
  ok(view.includes('loadSettings()'), '回滚成功后未刷新全局设置')
})

console.log('\n== C. 词条与图标门禁 ==')
test('新增中文文案均进入 EN_DICT', () => {
  for (const k of ['网络洞察', '规则体检', '网络时间线', '配置快照', '变更文件', '快照已回滚', '快照已删除', '暂无事件', '命中率', '置信度']) {
    ok(dict.includes('"' + k + '":'), '词典缺少「' + k + '」')
  }
})
test('视图引用的图标均在 Icon.vue 中定义', () => {
  const defined = new Set([...iconSrc.matchAll(/name === '([^']+)'/g)].map((m) => m[1]))
  const used = [...view.matchAll(/<Icon[^>]*name="([a-z0-9-]+)"/g)].map((m) => m[1])
  const missing = [...new Set(used.filter((n) => !defined.has(n)))]
  ok(missing.length === 0, '缺失图标: ' + missing.join(', '))
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
