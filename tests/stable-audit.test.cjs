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
  ok(/private func pickFastestSync\(forceManual: Bool = false\)/.test(eng), 'pickFastestSync 支持手动强制模式')
  ok(eng.includes('if !forceManual && !groupMode && !crossMode && gTypeEarly != "Selector"'), '仅非手动场景才允许 url-test 早退')
  ok(eng.includes('if forceManual {\n            _ = updateSettings(["pinnedNode": best.key])\n            rebuildForPinIfNeeded()'), '手动模式会固定最优节点并重建为 Selector')
  ok(/pickFastestSync\(forceManual: true\)/.test(eng), '手动选优/控制接口调用强制模式')
  const lockedRebuild = (eng.match(/withWorkerWriteLock \{ .*runWorkerRaw\(\["rebuild"\]/g) || []).length
  ok(lockedRebuild >= 2, '配置重建与 worker 写锁串行（实际 ' + lockedRebuild + '）')
  ok(eng.includes('if !smart && !mainGroupIsSelector() { return }'), '自动组节点失效时不误记切回原节点')
})

console.log(`\nPASS=${pass} FAIL=${fail}`)
process.exit(fail ? 1 : 0)
