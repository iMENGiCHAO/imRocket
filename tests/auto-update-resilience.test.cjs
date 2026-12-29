#!/usr/bin/env node
/* 订阅自动更新容错：失败指数退避、到期判定、成功/失败状态转移，以及主进程接线检查 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-subauto-'))
const out = path.join(tmp, 'subscription.cjs')
esbuild.buildSync({
  entryPoints: [path.join(base, 'src/main/subscription.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out, external: ['electron']
})
const src = fs.readFileSync(path.join(base, 'src/main/subscription.ts'), 'utf-8')
  .replace("import { app } from 'electron'", 'const app = { getPath: () => ' + JSON.stringify(tmp) + ' }')
esbuild.buildSync({
  stdin: { contents: src, resolveDir: path.join(base, 'src/main'), sourcefile: 'subscription.ts', loader: 'ts' },
  bundle: true, platform: 'node', format: 'cjs', outfile: out, external: ['electron']
})
const m = require(out)

let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (a !== b) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }

const MIN = 60 * 1000
const NOW = Date.parse('2026-12-21T12:00:00.000Z')

console.log('\n== 1. 失败退避 ==')
test('首次失败 5 分钟，逐次翻倍，封顶 6 小时', () => {
  eq(m.subscriptionRetryDelayMs(1), 5 * MIN)
  eq(m.subscriptionRetryDelayMs(2), 10 * MIN)
  eq(m.subscriptionRetryDelayMs(3), 20 * MIN)
  eq(m.subscriptionRetryDelayMs(8), 360 * MIN)
  eq(m.subscriptionRetryDelayMs(99), 360 * MIN)
})
test('非法失败次数按 1 次处理', () => {
  eq(m.subscriptionRetryDelayMs(0), 5 * MIN)
  eq(m.subscriptionRetryDelayMs(-3), 5 * MIN)
  eq(m.subscriptionRetryDelayMs(NaN), 5 * MIN)
})

console.log('\n== 2. 自动更新到期判定 ==')
test('本地订阅与空链接不参与自动更新', () => {
  ok(!m.isSubscriptionAutoDue({ url: '', updatedAt: '', failCount: 0 }, NOW, 60))
  ok(!m.isSubscriptionAutoDue({ url: undefined, updatedAt: '', failCount: 0 }, NOW, 60))
})
test('间隔小于 5 分钟不启用（防止滥用）', () => {
  ok(!m.isSubscriptionAutoDue({ url: 'https://x/sub', updatedAt: '', failCount: 0 }, NOW, 4))
  ok(!m.isSubscriptionAutoDue({ url: 'https://x/sub', updatedAt: '', failCount: 0 }, NOW, 0))
})
test('正常订阅按 updatedAt + 间隔到期', () => {
  const recent = new Date(NOW - 30 * MIN).toISOString()
  const old = new Date(NOW - 61 * MIN).toISOString()
  ok(!m.isSubscriptionAutoDue({ url: 'https://x/sub', updatedAt: recent, failCount: 0 }, NOW, 60))
  ok(m.isSubscriptionAutoDue({ url: 'https://x/sub', updatedAt: old, failCount: 0 }, NOW, 60))
})
test('失败订阅不再按旧 updatedAt 每分钟重试，而是按 lastAttemptAt + 退避', () => {
  const sub = {
    url: 'https://x/sub',
    updatedAt: new Date(NOW - 10 * 60 * MIN).toISOString(),
    lastAttemptAt: new Date(NOW - 9 * MIN).toISOString(),
    failCount: 2
  }
  // 2 次失败退避 10 分钟，才过 9 分钟不该重试（旧实现会因 updatedAt 很旧每分钟打一次）
  ok(!m.isSubscriptionAutoDue(sub, NOW, 60))
  sub.lastAttemptAt = new Date(NOW - 10 * MIN).toISOString()
  ok(m.isSubscriptionAutoDue(sub, NOW, 60))
})
test('失败记录缺 lastAttemptAt 时允许立即重试', () => {
  ok(m.isSubscriptionAutoDue({ url: 'https://x/sub', updatedAt: '', failCount: 1 }, NOW, 60))
})

console.log('\n== 3. 成功/失败状态转移 ==')
test('成功后写入 updatedAt/lastAttemptAt 并清除错误与失败计数', () => {
  const sub = { url: 'https://x/sub', updatedAt: '', lastAttemptAt: '', lastError: 'boom', failCount: 3 }
  m.markSubscriptionSuccess(sub, NOW)
  eq(sub.updatedAt, new Date(NOW).toISOString())
  eq(sub.lastAttemptAt, new Date(NOW).toISOString())
  eq(sub.failCount, 0)
  ok(!('lastError' in sub), 'lastError 应被删除')
})
test('失败后保留旧 updatedAt，累加 failCount 与错误信息', () => {
  const old = new Date(NOW - 120 * MIN).toISOString()
  const sub = { url: 'https://x/sub', updatedAt: old, failCount: 1 }
  m.markSubscriptionFailure(sub, new Error('HTTP 502'), NOW)
  eq(sub.updatedAt, old)
  eq(sub.lastAttemptAt, new Date(NOW).toISOString())
  eq(sub.failCount, 2)
  eq(sub.lastError, 'HTTP 502')
})
test('错误信息截断到 200 字符，避免撑爆设置/订阅文件', () => {
  const sub = { url: 'https://x/sub' }
  m.markSubscriptionFailure(sub, new Error('x'.repeat(500)), NOW)
  eq(sub.failCount, 1)
  eq(sub.lastError.length, 200)
})

console.log('\n== 4. 主进程接线检查 ==')
const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
test('自动更新走 fetchSubUrl（带代理回退与 UA）并解析流量头', () => {
  const block = idx.slice(idx.indexOf('async function autoUpdatePass'), idx.indexOf('/**', idx.indexOf('async function autoUpdatePass') + 10))
  ok(/fetchSubUrl\(s\.url/.test(block), 'autoUpdatePass 未使用 fetchSubUrl')
  ok(/parseUserInfo\(fetched\.headers\['subscription-userinfo'\]\)/.test(block), 'automatic update should parse subscription-userinfo')
  ok(/isSubscriptionAutoDue\(s, now, mins\)/.test(block), 'autoUpdatePass 未使用到期判定函数')
  ok(/markSubscriptionFailure\(s, o\.error, now\)/.test(block), 'autoUpdatePass 失败未记录状态与退避')
})
test('手动刷新失败会落盘错误状态并广播刷新事件', () => {
  const start = idx.indexOf("ipcMain.handle('sub:refresh'")
  const block = idx.slice(start, start + 2600)
  // v1.5 重构后核心刷新下沉到 sub-ops.ts 的 refreshSubscriptionCore；处理器与核心函数共同满足不变量
  const coreSrc = fs.readFileSync(path.join(base, 'src/main/sub-ops.ts'), 'utf8')
  const cStart = coreSrc.indexOf('export async function refreshSubscriptionCore')
  const coreBlock = cStart >= 0 ? coreSrc.slice(cStart, cStart + 4200) : ''
  ok(/refreshSubscriptionCore/.test(block) && /markFailure\(e\)/.test(coreBlock) && /markSubscriptionFailure\(cur, err\)/.test(coreBlock), 'sub:refresh 失败未记录')
  ok(/evt:subs-updated/.test(block), 'sub:refresh 失败未通知渲染层')
  // 失败只走 markFailure 更新错误状态，不写 s.content；成功内容覆盖必须发生在 checkSubContent 校验通过之后
  const checkPos = coreBlock.indexOf('checkSubContent(fresh)')
  const contentAssign = coreBlock.indexOf('s.content = fresh')
  const failPos = coreBlock.indexOf('markFailure(e)')
  ok(checkPos > 0 && contentAssign > checkPos && failPos > 0, '保留旧节点内容：失败路径不得覆盖 s.content')
})
test('订阅页展示上次失败原因（用户数据 data-no-i18n 保护）', () => {
  const vue = fs.readFileSync(path.join(base, 'src/renderer/src/views/SubsView.vue'), 'utf-8')
  ok(vue.includes('s.lastError'), 'SubsView 未展示失败原因')
  ok(vue.includes('上次更新失败：'), '缺少失败前缀文案')
  ok(/sub-error-line[\s\S]{0,160}data-no-i18n/.test(vue), '错误详情未做 data-no-i18n 保护')
})
test('修改订阅链接时校验协议并清掉旧地址的失败退避', () => {
  // 编辑订阅逻辑已抽到主进程与 worker 共用的 sub-ops.ts，主进程 IPC 只做薄封装
  const ops = fs.readFileSync(path.join(base, 'src/main/sub-ops.ts'), 'utf-8')
  const start = ops.indexOf('export function updateSubscriptionMetaCore')
  const block = ops.slice(start, start + 1500)
  ok(start >= 0 && /http:\/\/ 或 https:\/\/ 开头/.test(block), '缺少 URL 协议校验')
  ok(/delete next\.lastError/.test(block) && /next\.failCount = 0/.test(block), '换链接后未重置失败状态')
  ok(/updateSubscriptionMetaCore\(payload\)/.test(idx), '主进程 sub:updateMeta 未接入共用编辑逻辑')
})

fs.rmSync(tmp, { recursive: true, force: true })
console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }