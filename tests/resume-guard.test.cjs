#!/usr/bin/env node
/* 睡眠唤醒自愈：决策表覆盖 TUN / 主动断开 / 内核半死 / 系统代理丢失 / 外来代理共存 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-resume-'))
const out = path.join(tmp, 'resume.cjs')
esbuild.buildSync({
  entryPoints: [path.join(base, 'src/main/resume-guard.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out
})
const m = require(out)

let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function eq(a, b, msg) { if (a !== b) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }

function state(over = {}) {
  return {
    tunEnabled: false,
    guardRunning: true,
    coreRunning: true,
    coreReachable: true,
    sysProxyMode: 'auto',
    sysProxyOn: true,
    nodeCount: 3,
    ownProxyActive: true,
    foreignProxy: false,
    ...over
  }
}

console.log('\n== 1. 常规与保护分支 ==')
test('TUN 模式不擅自改系统代理（由增强守护继续检查）', () => {
  const p = m.planResumeRecovery(state({ tunEnabled: true, sysProxyOn: false }))
  eq(p.core, 'none'); eq(p.proxy, 'none'); eq(p.reason, 'tun-managed')
})
test('用户主动断开（守护已停）时唤醒不重新连接', () => {
  const p = m.planResumeRecovery(state({ guardRunning: false, coreRunning: false, sysProxyOn: false }))
  eq(p.core, 'none'); eq(p.proxy, 'none'); eq(p.reason, 'user-disconnected')
})
test('一切正常时不做任何操作', () => {
  const p = m.planResumeRecovery(state())
  eq(p.core, 'none'); eq(p.proxy, 'none'); eq(p.reason, 'healthy')
})

console.log('\n== 2. 内核半死 / 停止 ==')
test('内核进程在但控制器无响应 → 重启内核', () => {
  const p = m.planResumeRecovery(state({ coreReachable: false }))
  eq(p.core, 'restart'); eq(p.proxy, 'none'); eq(p.reason, 'core-unresponsive')
})
test('内核进程不在了（守护仍在）→ 启动内核', () => {
  const p = m.planResumeRecovery(state({ coreRunning: false, coreReachable: false }))
  eq(p.core, 'start'); eq(p.proxy, 'none'); eq(p.reason, 'core-stopped')
})
test('主动断开且内核不在 → 不重启（优先于 core-stopped）', () => {
  const p = m.planResumeRecovery(state({ guardRunning: false, coreRunning: false }))
  eq(p.core, 'none'); eq(p.reason, 'user-disconnected')
})

console.log('\n== 3. 系统代理核对 ==')
test('自动模式且有节点，但新网络服务没写代理 → 补写系统代理', () => {
  const p = m.planResumeRecovery(state({ ownProxyActive: false }))
  eq(p.core, 'none'); eq(p.proxy, 'reapply'); eq(p.reason, 'proxy-missing')
})
test('自动模式、sysProxyOn=false（系统代理被清掉）→ 走自动接管', () => {
  const p = m.planResumeRecovery(state({ sysProxyOn: false, ownProxyActive: false }))
  eq(p.core, 'none'); eq(p.proxy, 'ensure-auto'); eq(p.reason, 'proxy-off')
})
test('手动模式（keep/clear）→ 不碰系统代理', () => {
  for (const mode of ['keep', 'clear']) {
    const p = m.planResumeRecovery(state({ sysProxyMode: mode, sysProxyOn: false, ownProxyActive: false }))
    eq(p.proxy, 'skip-mode', mode)
    eq(p.reason, 'manual-proxy-mode')
  }
})
test('其他代理/TUN 占用时绝不抢系统代理', () => {
  const p = m.planResumeRecovery(state({ foreignProxy: true, ownProxyActive: false }))
  eq(p.proxy, 'skip-foreign'); eq(p.reason, 'foreign-proxy')
})
test('没有节点时不会把系统代理指向空配置', () => {
  const p = m.planResumeRecovery(state({ nodeCount: 0, sysProxyOn: false, ownProxyActive: false }))
  eq(p.proxy, 'no-nodes'); eq(p.reason, 'no-nodes')
})
test('外来代理占用优先于「补写」判断（避免争抢）', () => {
  const p = m.planResumeRecovery(state({ sysProxyOn: true, ownProxyActive: false, foreignProxy: true }))
  eq(p.proxy, 'skip-foreign')
})

console.log('\n== 4. 主进程接线 ==')
const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
test('注册 powerMonitor resume 事件并调用 reconcileAfterResume', () => {
  ok(idx.includes("powerMonitor.on('resume'"), '未监听 resume')
  ok(idx.includes('reconcileAfterResume()'), 'resume 未接自愈函数')
})
test('唤醒自愈延迟等待网络恢复，并在 TUN/断开/忙碌时安全退出', () => {
  const start = idx.indexOf('async function reconcileAfterResume')
  const block = idx.slice(start, start + 4200)
  ok(/setTimeout\(r, 1800\)/.test(block), '缺少网络恢复等待')
  ok(/if \(s\.tun\?\.enable\)/.test(block), '缺少 TUN 分支')
  ok(/planResumeRecovery\(\{/.test(block), '未使用决策函数')
  ok(/guardRunning: !!getGuardStats\(\)\.running/.test(block), '未读取健康守护状态区分主动断开')
  ok(/foreignProxy: !!\(insp\?\.foreign \|\| insp\?\.foreignTun\)/.test(block), '未把其他 TUN 计入外来占用')
  ok(/await stopKernel\(\)[\s\S]{0,80}await startKernel\(\)/.test(block), '内核半死重启路径缺失')
  ok(/applyProxyAll\(proxyPort\(\)\)/.test(block), '补写系统代理路径缺失')
  ok(/refreshNetScene\(true\)/.test(block), '唤醒后未刷新网络场景')
})

fs.rmSync(tmp, { recursive: true, force: true })
console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }