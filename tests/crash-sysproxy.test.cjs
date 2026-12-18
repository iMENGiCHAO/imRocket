/* 不变量 I3 回归测试：内核崩溃后系统代理必恢复（红队 P1-5）
 * 运行: node tests/crash-sysproxy.test.cjs
 * 这条测试是在修复前写成、修复后变绿的 —— 先红后绿，禁止删除。
 */
const fs = require('node:fs')
const path = require('node:path')

const base = path.resolve(__dirname, '..')
const core = fs.readFileSync(path.join(base, 'src/main/core.ts'), 'utf-8')
const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')

let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }

test('core.ts 提供崩溃专用钩子 setCoreCrashHook（与 coreExitHook 区分）', () => {
  ok(/export function setCoreCrashHook/.test(core), 'core.ts 缺 setCoreCrashHook')
  ok(/let coreCrashHook:/.test(core), 'core.ts 缺 coreCrashHook 变量')
  ok(/export function setCoreExitHook/.test(core), 'core.ts 缺 setCoreExitHook（不能被替换掉）')
})

test('崩溃分支（非 intentionalStop 且退出码非 0）必须触发崩溃钩子', () => {
  // 定位 exit handler 里的崩溃分支
  const m = core.match(/if \(!intentionalStop && code !== 0\) \{[\s\S]{0,600}?\n    \}/)
  ok(m, 'core.ts 里找不到「非主动停止且退出码非 0」的崩溃分支')
  ok(/coreCrashHook/.test(m[0]), '崩溃分支没有调用 coreCrashHook → 内核崩溃后系统代理不会恢复（I3 违反）')
})

test('主动停止路径不触发崩溃钩子（避免热重载误关系统代理）', () => {
  // stopCore / stopCoreElevated 里设置 intentionalStop = true，且不得调用 coreCrashHook
  const stops = core.match(/export async function stopCore[\s\S]*?\n}/g) || []
  ok(stops.length >= 1, '找不到 stopCore')
  for (const s of stops) {
    ok(!/coreCrashHook/.test(s), 'stopCore 里调用了 coreCrashHook → 主动停止会误关系统代理')
  }
})

test('index.ts 注册了崩溃处理且崩溃时还原系统代理', () => {
  ok(/setCoreCrashHook/.test(idx), 'index.ts 没注册 setCoreCrashHook')
  ok(/handleCoreCrash/.test(idx), 'index.ts 缺 handleCoreCrash')
  ok(/await (restoreSystemProxy|restoreServices)\(/.test(idx), 'handleCoreCrash 没在崩溃时还原系统代理（I3 违反）')
  ok(/await applyProxyAll\(/.test(idx), 'handleCoreCrash 没在内核重启后恢复系统代理')
})

test('崩溃恢复流程：先关后开，且重启失败时保持关闭', () => {
  const m = idx.match(/async function handleCoreCrash[\s\S]*?\n}/)
  ok(m, '找不到 handleCoreCrash 实现')
  const body = m[0]
  const mOff = body.match(/restore(SystemProxy|Services)\(/)
  const iOff = mOff ? (mOff.index ?? 0) : -1
  const iOn = body.indexOf('applyProxyAll(proxyPort())')
  ok(iOff >= 0 && iOn >= 0, 'handleCoreCrash 必须同时有关闭与恢复两处')
  ok(iOff < iOn, '必须先关闭（崩溃瞬间）再恢复（重启成功后），顺序反了会把流量打进死端口')
  ok(body.includes('keepSnapshot: true'), '崩溃瞬时还原必须保留原始基线快照，重启后退出才能再次还原')
  ok(/coreState\.running/.test(body), '恢复前必须等内核真的 running')
  ok(/for \(let i = 0/.test(body), '缺轮询等待内核重启的逻辑')
})

test('崩溃钩子调用不阻断内核自动重连（失败要兜 try/catch）', () => {
  const m = core.match(/if \(!intentionalStop && code !== 0\) \{[\s\S]{0,700}?\n    \}/)
  ok(m, '找不到崩溃分支')
  const hookIdx = m[0].indexOf('coreCrashHook')
  const startIdx = m[0].indexOf('startCore()')
  ok(hookIdx >= 0 && startIdx >= 0, '崩溃分支结构变了')
  ok(/try \{ coreCrashHook/.test(m[0]), '崩溃钩子必须包在 try/catch 里，否则钩子报错会吃掉自动重连')
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }