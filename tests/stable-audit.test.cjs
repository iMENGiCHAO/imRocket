'use strict'
// v2.0.1 稳定版巡检：设置页排版、重复入口收敛、自动选最快与设置并发写保护
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..')
function read(p) { return fs.readFileSync(path.join(ROOT, p), 'utf8') }
let pass = 0, fail = 0
function ok(cond, label) { if (cond) { pass++; console.log('  PASS ' + label) } else { fail++; console.log('  FAIL ' + label) } }
function test(name, fn) { console.log('\n' + name); try { fn() } catch (e) { fail++; console.log('  FAIL exception: ' + (e && e.message || e)) } }

test('设置页：智能选优说明单行居中', () => {
  const ui = read('native/shell/AppUI.swift')
  const idx = ui.indexOf('未开启，可手动选优')
  ok(idx > 0, '设置页存在智能选优状态说明')
  const before = ui.slice(Math.max(0, idx - 900), idx)
  const after = ui.slice(idx, idx + 500)
  const rowStart = before.lastIndexOf('HStack')
  ok(rowStart >= 0 && /Spacer\(minLength: 0\)/.test(before.slice(rowStart)), '说明文字左侧有居中 Spacer')
  ok(/Spacer\(minLength: 0\)/.test(after), '说明文字右侧有居中 Spacer')
  ok(after.includes('.multilineTextAlignment(.center)'), '说明文字声明居中对齐')
  ok(after.includes('.lineLimit(1)'), '说明文字仍保持单行')
})

test('UI 入口收敛：侧栏不再重复高级工具箱，设置版本只显示一次', () => {
  const ui = read('native/shell/AppUI.swift')
  ok(!ui.includes('tabs.tab = .settings; engine.presentStudio()'), '侧栏高级工具箱不再同时切换设置页')
  const versionRows = (ui.match(/Text\("iMrocket \\\(appVersion\)"\)/g) || []).length
  ok(versionRows === 1, '设置页应用版本只保留一处（实际 ' + versionRows + '）')
})

test('自动选最快：默认 url-test 模式下强制实测并固定最优节点', () => {
  const eng = read('native/shell/Engine.swift')
  ok(eng.includes('settingsWriteLock.lock()'), 'settings 更新有串行写锁')
  ok(/private func pickFastestSync\(forceManual: Bool = false, autoMode: Bool = false, referenceDelay: Int = 0\)/.test(eng), 'pickFastestSync 支持手动强制与后台自动模式')
  ok(eng.includes('if !forceManual && !groupMode && !crossMode && gTypeEarly != "Selector"'), '仅非手动场景才允许 url-test 早退')
  ok(eng.includes('if forceManual {\n            _ = updateSettings(["pinnedNode": best.name])\n            rebuildForPinIfNeeded()'), '手动模式会固定最优节点并重建为 Selector')
  ok(/pickFastestSync\(forceManual: true\)/.test(eng), '手动选优/控制接口调用强制模式')
  const lockedRebuild = (eng.match(/withWorkerWriteLock \{ .*runWorkerRaw\(\["rebuild"\]/g) || []).length
  ok(lockedRebuild >= 2, '配置重建与 worker 写锁串行（实际 ' + lockedRebuild + '）')
  ok(eng.includes('if !smart && !mainGroupIsSelector() { return }'), '自动组节点失效时不误记切回原节点')
})

test('选优与守护：滞回、长冷却、连续失败确认与指数退避', () => {
  const eng = read('native/shell/Engine.swift')
  ok(eng.includes('best.quality <= curQuality * 0.78'), '自动选优要求新节点质量分好至少 22%')
  ok(eng.includes('smartPickPendingNode == best.name && pickNow - smartPickPendingAt <= 900'), '连续两轮同一候选才切换')
  ok(eng.includes('node-quality.json') && eng.includes('recordNodeQuality'), '真实探测写入节点历史质量并持久化')
  ok(eng.includes('let interval: TimeInterval = slowNow ? 60 : (pendingConfirm ? 60 : 180)') && eng.includes('d >= 900'), '自动选优 3 分钟复评且慢节点 60 秒复评')
  ok(eng.includes('if autoMode && gTypeEarly != "Selector"'), '后台自动选优不重建配置')
  ok(eng.includes('let pickLimit = autoMode ? 24'), '后台自动选优现场测 24 个短名单')
  ok(eng.includes('let neededFailures = coreProcessAlive ? 3 : 2'), '守护连续失败确认')
  ok(eng.includes('min(1800.0, baseCooldown * pow(2.0'), '内核重启指数退避')
  ok(eng.includes('proxyReapplyStreak >= 2 && nowSec - lastProxyReapplyAt >= backoff'), '系统代理重写确认与退避')
})

test('归因与免费池：进程端口反查、空规则不硬归因、协议白名单', () => {
  const netmon = read('src/main/netmon.ts')
  const streams = read('src/main/streams.ts')
  const audit = read('src/main/rule-audit.ts')
  const sub = read('src/main/subscription.ts')
  ok(netmon.includes('export function sampleProcessPortMap'), 'lsof 进程端口采样存在')
  ok(streams.includes('enrichConnectionProcess(list)') && streams.includes('flowTracker.enrichPendingProcess'), '连接链路接入进程归因')
  ok(audit.includes('if (!rawRule) return null'), '空 rule 记录不再按 host/port 猜规则')
  ok(!fs.existsSync(path.join(ROOT, 'src/main/free-nodes.ts')), '免费节点池模块已移除')
  ok(!read('src/main/index.ts').includes("ipcMain.handle('free:"), '主进程不再注册免费池 IPC')
  ok(sub.includes("'DST-PORT,53,DIRECT'"), 'DNS 53 端口显式直连规则')
})


test('全栈稳定审计：TUN 无节点拦截 / 死节点自动退出 / 助手绑定校验', () => {
  const eng = read('native/shell/Engine.swift')
  const sup = read('native/shell/Support.swift')
  const idx = read('src/main/index.ts')
  const worker = read('src/worker/index.ts')
  ok(eng.includes('availableProxyNodeCount()') && eng.includes('没有可用节点，无法开启 TUN'), '原生开启 TUN 缺空节点拦截')
  ok(eng.includes('configuredProxyNodeCount()') && eng.includes('节点已清空，已自动关闭 TUN 并恢复网络'), '删空节点后未自动关闭 TUN')
  ok(eng.includes('tunEgressDeadStreak >= 2') && eng.includes('suspend-tun') && eng.includes('自动关闭 TUN 并恢复系统网络'), 'TUN 出口持续无响应未自动关 TUN 保网络')
  ok(eng.includes('let rolled = self.setTunSync(false)') && eng.includes('tun-rollback'), 'TUN 热载路由未生效未回滚')
  ok(sup.includes('static func identity()') && sup.includes('static func matches(bin: String, home: String)'), 'HelperBridge 缺身份/绑定校验')
  ok(eng.includes('let bound = hs.ok && HelperBridge.matches(bin: coreBinPath(), home: userData)'), 'startCoreViaHelper 未校验助手绑定')
  ok(eng.includes('helper binding mismatch') && eng.includes('helper binding mismatch -> restart core'), '热载未拦截助手绑定失配')
  ok(idx.includes('shortlistPickCandidates(candidates, limit, loadNodeQualityForPick())') && idx.includes("from './node-shortlist'"), 'Electron 智能选优短名单未覆盖等距抽样')
  ok(worker.includes('function buildConfigWithPrunedRefs()') && /remove-sub[\s\S]{0,900}buildConfigWithPrunedRefs\(\)/.test(worker), 'remove-sub 未在预校验前清理悬空引用')
})

console.log(`\nPASS=${pass} FAIL=${fail}`)
process.exit(fail ? 1 : 0)
