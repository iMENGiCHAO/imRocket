/* v0.7.0 快捷键纯逻辑（shortcuts）+ 托盘格式化纯函数（tray-format）单测
 * 运行: node tests/v070-native.test.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-v070-'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })

esbuild.buildSync({
  entryPoints: [path.join(base, 'src/main/shortcuts.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'shortcuts.cjs'),
  nodePaths: [path.join(base, 'node_modules')]
})
esbuild.buildSync({
  entryPoints: [path.join(base, 'src/main/tray-format.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'tray-format.cjs'),
  nodePaths: [path.join(base, 'node_modules')]
})
const SH = require(path.join(tmp, 'shortcuts.cjs'))
const TF = require(path.join(tmp, 'tray-format.cjs'))

const DEFAULT = SH.DEFAULT_SHORTCUTS

let pass = 0, fail = 0
const failures = []
async function test(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }

;(async () => {
  console.log('\n== A. validateAccelerator 校验与规范化 ==')
  await test('合法加速键通过；修饰键按固定顺序重排', () => {
    const v = SH.validateAccelerator('Option+Command+R')
    ok(v.ok, v.error)
    eq(v.value, 'Command+Option+R')
    const v2 = SH.validateAccelerator('Shift+Option+Command+R')
    ok(v2.ok, v2.error)
    eq(v2.value, 'Command+Option+Shift+R')
  })
  await test('修饰键别名归一：Cmd/Ctrl/Alt/Super', () => {
    const v = SH.validateAccelerator('Alt+Ctrl+Cmd+K')
    ok(v.ok, v.error)
    eq(v.value, 'Command+Control+Option+K')
    const v2 = SH.validateAccelerator('Super+Shift+Space')
    ok(v2.ok, v2.error)
    eq(v2.value, 'Command+Shift+Space')
  })
  await test('大小写不敏感', () => {
    const v = SH.validateAccelerator('option+command+r')
    ok(v.ok, v.error)
    eq(v.value, 'Command+Option+R')
    const v2 = SH.validateAccelerator('Command+Option+Space')
    ok(v2.ok, v2.error)
    eq(v2.value, 'Command+Option+Space')
  })
  await test('无修饰键拒绝', () => {
    const v = SH.validateAccelerator('R')
    ok(!v.ok)
    ok(/修饰键/.test(v.error), v.error)
  })
  await test('无主键拒绝', () => {
    const v = SH.validateAccelerator('Command')
    ok(!v.ok)
    ok(/主键/.test(v.error), v.error)
  })
  await test('多个主键拒绝', () => {
    const v = SH.validateAccelerator('Command+R+K')
    ok(!v.ok)
    ok(/多个主键/.test(v.error), v.error)
  })
  await test('未知按键拒绝', () => {
    ok(!SH.validateAccelerator('Command+F99').ok)
    ok(!SH.validateAccelerator('Command+Zzz').ok)
    ok(!SH.validateAccelerator('Command+Control+').ok)
  })
  await test('空串合法（表示不绑定）', () => {
    const v = SH.validateAccelerator('')
    ok(v.ok)
    eq(v.value, '')
  })
  await test('F 键：F1/F24 通过，F25 拒绝', () => {
    ok(SH.validateAccelerator('Command+F1').ok)
    ok(SH.validateAccelerator('Command+F24').ok)
    ok(!SH.validateAccelerator('Command+F25').ok)
  })
  await test('命名键通过（Space/Enter/Backquote 等）', () => {
    for (const k of ['Space', 'Tab', 'Enter', 'Escape', 'Backspace', 'Delete', 'Left', 'Right', 'Up', 'Down', 'Plus', 'Comma', 'Period', 'Slash', 'Backslash', 'Semicolon', 'Quote', 'BracketLeft', 'BracketRight', 'Minus', 'Equal', 'Backquote']) {
      const v = SH.validateAccelerator('Command+' + k)
      ok(v.ok, k + ' -> ' + v.error)
      eq(v.value, 'Command+' + k)
    }
    ok(SH.validateAccelerator('Command+backquote').ok)
  })
  await test('超长 / 非法长串被拒绝', () => {
    const long = 'Command+Option+Shift+' + 'X'.repeat(70)
    ok(!SH.validateAccelerator(long).ok)
  })

  console.log('\n== B. normalizeShortcutSettings 归一化 ==')
  await test('非法值清空；errors 带动作名前缀；cleared 记录', () => {
    const r = SH.normalizeShortcutSettings({ showWindow: 'Command+R+K' })
    eq(r.settings.showWindow, '')
    ok(r.cleared.includes('显示主窗口'))
    ok(r.errors.some((e) => e.startsWith('显示主窗口：') && /主键/.test(e)), JSON.stringify(r.errors))
  })
  await test('重复冲突先到先得：后出现的清空并记冲突', () => {
    const r = SH.normalizeShortcutSettings({
      showWindow: 'Command+K',
      toggleConnection: 'Command+K'
    })
    eq(r.settings.showWindow, 'Command+K')
    eq(r.settings.toggleConnection, '')
    ok(r.cleared.includes('连接或断开'))
    ok(r.errors.some((e) => /冲突/.test(e) && /显示主窗口/.test(e)), JSON.stringify(r.errors))
  })
  await test('enable 仅布尔 true 生效', () => {
    eq(SH.normalizeShortcutSettings({ enable: 1 }).settings.enable, false)
    eq(SH.normalizeShortcutSettings({ enable: 'true' }).settings.enable, false)
    eq(SH.normalizeShortcutSettings({ enable: 0 }).settings.enable, false)
    eq(SH.normalizeShortcutSettings({ enable: false }).settings.enable, false)
    eq(SH.normalizeShortcutSettings({ enable: true }).settings.enable, true)
  })
  await test('缺省字段回退默认值', () => {
    const r = SH.normalizeShortcutSettings({})
    eq(r.settings.showWindow, DEFAULT.showWindow)
    eq(r.settings.toggleConnection, DEFAULT.toggleConnection)
    eq(r.settings.toggleSysProxy, DEFAULT.toggleSysProxy)
    eq(r.settings.toggleMode, DEFAULT.toggleMode)
    eq(r.settings.runLeakDrill, DEFAULT.runLeakDrill)
    eq(r.settings.enable, false)
  })
  await test('不修改输入对象', () => {
    const input = { toggleConnection: 'Command+X', enable: true }
    const before = JSON.stringify(input)
    SH.normalizeShortcutSettings(input)
    eq(JSON.stringify(input), before)
  })

  console.log('\n== C. findShortcutConflicts ==')
  await test('重复绑定返回冲突组，无冲突返回空', () => {
    const conflicts = SH.findShortcutConflicts({
      enable: true,
      showWindow: 'Command+K',
      toggleConnection: 'Command+K',
      toggleSysProxy: 'Command+P',
      toggleMode: '',
      runLeakDrill: ''
    })
    eq(conflicts.length, 1)
    eq(conflicts[0].accelerator, 'Command+K')
    eq(conflicts[0].actions, ['showWindow', 'toggleConnection'])
    eq(SH.findShortcutConflicts(DEFAULT).length, 0)
  })

  console.log('\n== D. applyShortcuts 注入式注册 ==')
  await test('成功注册：先 unregisterAll，五个绑定全部 ok', () => {
    let unreg = 0
    const binds = []
    const res = SH.applyShortcuts({
      settings: { ...DEFAULT, enable: true },
      actions: fakeActions(),
      register: (a, cb) => { binds.push({ a, cb }); return true },
      unregisterAll: () => { unreg++ },
      log: () => {}
    })
    eq(res.enabled, true)
    eq(res.registered.length, 5)
    ok(res.registered.every((r) => r.ok), JSON.stringify(res.registered))
    eq(unreg, 1)
    eq(binds.length, 5)
  })
  await test('回调触发对应 action', () => {
    const calls = []
    const binds = []
    SH.applyShortcuts({
      settings: { ...DEFAULT, enable: true },
      actions: {
        showWindow: () => calls.push('showWindow'),
        toggleConnection: () => calls.push('conn'),
        toggleSysProxy: () => calls.push('proxy'),
        toggleMode: () => calls.push('mode'),
        runLeakDrill: () => calls.push('drill')
      },
      register: (a, cb) => { binds.push({ a, cb }); return true },
      unregisterAll: () => {},
      log: () => {}
    })
    binds[0].cb()
    binds[1].cb()
    eq(calls, ['showWindow', 'conn'])
  })
  await test('register 返回 false 记失败并 log 中文提示', () => {
    const logs = []
    const res = SH.applyShortcuts({
      settings: { ...DEFAULT, enable: true },
      actions: fakeActions(),
      register: () => false,
      unregisterAll: () => {},
      log: (m) => logs.push(m)
    })
    ok(res.registered.every((r) => !r.ok))
    ok(logs.some((m) => m.includes('注册失败（可能被占用）') && m.includes('Option+Command+R')), JSON.stringify(logs))
  })
  await test('register 抛错被捕获，不崩溃且记失败', () => {
    const logs = []
    const res = SH.applyShortcuts({
      settings: { ...DEFAULT, enable: true },
      actions: fakeActions(),
      register: () => { throw new Error('occupied') },
      unregisterAll: () => {},
      log: (m) => logs.push(m)
    })
    ok(res.registered.every((r) => !r.ok))
    ok(logs.some((m) => m.includes('注册失败')), JSON.stringify(logs))
  })
  await test('disabled 只清理旧绑定，不注册任何快捷键', () => {
    let unreg = 0, regCalls = 0
    const res = SH.applyShortcuts({
      settings: { ...DEFAULT, enable: false },
      actions: fakeActions(),
      register: () => { regCalls++; return true },
      unregisterAll: () => { unreg++ },
      log: () => {}
    })
    eq(res.enabled, false)
    eq(res.registered.length, 0)
    eq(unreg, 1)
    eq(regCalls, 0)
  })
  await test('action 抛错不影响其他快捷键动作', () => {
    const calls = []
    const binds = []
    SH.applyShortcuts({
      settings: { ...DEFAULT, enable: true },
      actions: {
        showWindow: () => { throw new Error('boom') },
        toggleConnection: () => calls.push('conn'),
        toggleSysProxy: () => calls.push('proxy'),
        toggleMode: () => calls.push('mode'),
        runLeakDrill: () => calls.push('drill')
      },
      register: (a, cb) => { binds.push({ a, cb }); return true },
      unregisterAll: () => {},
      log: () => {}
    })
    binds[0].cb() // 抛错被吞掉
    binds[1].cb()
    binds[2].cb()
    eq(calls, ['conn', 'proxy'])
  })

  console.log('\n== E. describeShortcut macOS 符号 ==')
  await test('常用组合符号化', () => {
    eq(SH.describeShortcut('Option+Command+R'), '⌥⌘R')
    eq(SH.describeShortcut('Shift+Command+Space'), '⇧⌘Space')
    eq(SH.describeShortcut('Control+Option+K'), '⌃⌥K')
  })
  await test('无法识别原样返回', () => {
    eq(SH.describeShortcut('Command+Zzz'), 'Command+Zzz')
    eq(SH.describeShortcut(''), '')
  })

  console.log('\n== F. formatRateShort 速率格式化 ==')
  await test('NaN / 非正数 → 0 B/s', () => {
    eq(TF.formatRateShort(NaN), '0 B/s')
    eq(TF.formatRateShort(-5), '0 B/s')
    eq(TF.formatRateShort(0), '0 B/s')
    eq(TF.formatRateShort(-0.5), '0 B/s')
  })
  await test('各量级格式', () => {
    eq(TF.formatRateShort(512), '512 B/s')
    eq(TF.formatRateShort(1536), '1.5 KB/s')
    eq(TF.formatRateShort(3 * 1024 * 1024), '3.0 MB/s')
    eq(TF.formatRateShort(1.5 * 1024 * 1024 * 1024), '1.5 GB/s')
  })

  console.log('\n== G. formatTrayTitle 托盘标题 ==')
  await test('连接状态下拼上下行；未连接 / 开关关闭留空', () => {
    const mb = 3 * 1024 * 1024
    eq(TF.formatTrayTitle(1200, mb, { running: true, hasNode: true }), '↑1.2 KB/s ↓3.0 MB/s')
    eq(TF.formatTrayTitle(1200, mb, { running: false, hasNode: true }), '')
    eq(TF.formatTrayTitle(1200, mb, { running: true, hasNode: false }), '')
    eq(TF.formatTrayTitle(1200, mb, { running: true, hasNode: true, enabled: false }), '')
  })

  console.log('\n== H. formatTrayTooltip 提示文案 ==')
  await test('中文三态', () => {
    eq(TF.formatTrayTooltip({ connected: true, tun: false }), 'iMrocket · 已连接')
    eq(TF.formatTrayTooltip({ connected: false, tun: true }), 'iMrocket · TUN 模式（未连接）')
    eq(TF.formatTrayTooltip({ connected: false, tun: false }), 'iMrocket · 未连接')
  })
  await test('英文三态', () => {
    eq(TF.formatTrayTooltip({ connected: true, tun: false, lang: 'en' }), 'iMrocket · Connected')
    eq(TF.formatTrayTooltip({ connected: false, tun: true, lang: 'en' }), 'iMrocket · TUN mode (disconnected)')
    eq(TF.formatTrayTooltip({ connected: false, tun: false, lang: 'en' }), 'iMrocket · Disconnected')
  })
  await test('已连接带速率追加一行上下行', () => {
    const t = TF.formatTrayTooltip({ connected: true, tun: false, up: 1200, down: 3 * 1024 * 1024 })
    ok(t.endsWith('\n↑ 1.2 KB/s ↓ 3.0 MB/s'), t)
    const tEn = TF.formatTrayTooltip({ connected: true, tun: false, lang: 'en', up: 0, down: 1024 })
    ok(tEn.endsWith('\n↑ 0 B/s ↓ 1.0 KB/s'), tEn)
    const tOff = TF.formatTrayTooltip({ connected: false, tun: false, up: 1200, down: 3072 })
    ok(!tOff.includes('↑'), tOff)
  })

  console.log('\n== I. normalizeTraySpeed 开关归一化 ==')
  await test('缺省 true；仅显式关闭值为 false', () => {
    eq(TF.normalizeTraySpeed(undefined), true)
    eq(TF.normalizeTraySpeed(null), true)
    eq(TF.normalizeTraySpeed(true), true)
    eq(TF.normalizeTraySpeed(1), true)
    eq(TF.normalizeTraySpeed('true'), true)
    eq(TF.normalizeTraySpeed(false), false)
    eq(TF.normalizeTraySpeed(0), false)
    eq(TF.normalizeTraySpeed('0'), false)
    eq(TF.normalizeTraySpeed('false'), false)
  })

  console.log('\n==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
})().catch((e) => { console.log('FATAL ' + (e && e.stack)); process.exit(1) })

function fakeActions() {
  return {
    showWindow: () => {},
    toggleConnection: () => {},
    toggleSysProxy: () => {},
    toggleMode: () => {},
    runLeakDrill: () => {}
  }
}
