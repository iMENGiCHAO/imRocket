'use strict'
/**
 * v1.6 单控制台整合 + 液态玻璃侧栏 + 红色有网小飞机 + 全站 Sheet 头部修复 门禁
 * 1) 主窗口是唯一控制台；Studio 以 ?toolbox=1 作为高级工具箱形态，退出可回到主窗口
 * 2) 菜单栏连接态红色实心小飞机；原生菜单含编辑/窗口（文本输入快捷键可用）
 * 3) AppSheet 统一圆形关闭按钮，不再覆盖 .sr-sheet-close 与标题重叠
 * 4) 用名统一：代码层不再出现旧称谓「高级工作台」
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0
const failures = []
function ok(cond, msg) { if (cond) pass++; else { fail++; failures.push(msg); console.log('  FAIL ' + msg) } }
function assert(c, m) { if (!c) throw new Error(m || 'assert failed') }
async function test(name, fn) {
  try { await fn(); console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message || e)); console.log('  FAIL ' + name + ' -> ' + (e && e.message || e)) }
}

async function main() {
  const appUI = read('native/shell/AppUI.swift')
  const appVue = read('src/renderer/src/App.vue')
  const mainTs = read('src/main/index.ts')
  const preload = read('src/preload/index.ts')
  const envDts = read('src/renderer/src/env.d.ts')
  const css = read('src/renderer/src/style.css')
  const sheet = read('src/renderer/src/components/AppSheet.vue')
  const home = read('src/renderer/src/views/HomeView.vue')
  const nodes = read('src/renderer/src/views/NodesView.vue')

  console.log('== v1.6 单控制台与原生界面一致性 ==')
  await test('单控制台：主窗口唯一控制台，Studio 以 toolbox 形态承载专业工具', () => {
    ok(appVue.includes("new URLSearchParams(window.location.search).get('toolbox') === '1'"), 'App.vue 未识别 ?toolbox=1')
    ok(appVue.includes('const toolboxGroups') && appVue.includes('监控与诊断') && appVue.includes('分流与网络') && appVue.includes('重写与增强'), '工具箱缺少三组专业工具导航')
    ok(!appVue.includes('class="ws-back"') && appVue.includes('class="mt-title"') && appVue.includes('closeWindow'), '工具箱顶栏精简为页面标题，关闭按钮即可返回主窗口')
    ok(appVue.includes("toolboxIds.has(saved) ? saved : 'insights'"), '工具箱默认页应为 insights')
    ok(mainTs.includes("loadFile(path.join(__dirname, '../renderer/index.html'), isStudio ? { query: { toolbox: '1' } } : undefined)"), '主进程未给 Studio 附带 toolbox=1')
    ok(mainTs.includes("ipcMain.handle('window:close'") && preload.includes("ipcRenderer.invoke('window:close')") && envDts.includes('closeWindow: () => Promise<any>'), 'window:close IPC 链路不完整')
    ok(mainTs.includes("title: isStudio ? 'iMrocket · 高级工具' : 'iMrocket'"), 'Studio 窗口标题未统一为高级工具')
    ok(mainTs.includes('if (isStudio) on = true'), '工具箱必须强制桌面宽屏形态')
    ok(appUI.includes('restoreMainAfterStudio') && appUI.includes('guard self.restoreMainAfterStudio || shouldRestore else { return }'), '重复进入工具箱会丢失退出后恢复主窗口的意图')
    ok(appUI.includes('if window?.isVisible ?? false { restoreMainAfterStudio = true }'), '未记录进入工具箱前主窗口是否可见')
  })

  await test('应用内品牌图标统一为同一枚火箭 LOGO，无旧版红色小飞机', () => {
    ok(!appUI.includes('paperplane'), '主应用壳已移除旧版 paperplane 小飞机符号')
    ok(!appUI.includes('func planeTint'), '已移除旧版红色飞机染色函数')
    ok(appUI.includes('struct MainStatusIcon') && appUI.includes('Image(nsImage: BrandIcon.image)'), '主窗口状态图标使用 BrandIcon 品牌 LOGO')
    ok(appUI.includes('BrandIcon.image') && appUI.includes('MenuBarPopoverView') && !appUI.includes('NSImage.SymbolConfiguration(paletteColors: [.systemRed])'), '菜单栏弹窗与兜底不再用系统红飞机')
  })

  await test('原生菜单含编辑/窗口，文本输入快捷键可用', () => {
    ok(appUI.includes('NSSelectorFromString("paste:")') && appUI.includes('NSSelectorFromString("copy:")') && appUI.includes('NSSelectorFromString("selectAll:")') && appUI.includes('NSSelectorFromString("undo:")'), '缺少标准编辑菜单动作')
    ok(appUI.includes('#selector(NSWindow.performClose(_:))') && appUI.includes('NSApp.windowsMenu = windowMenu'), '缺少标准窗口菜单')
  })

  await test('全站 Sheet 头部：统一圆形关闭按钮且不压标题', () => {
    ok(sheet.includes('class="sr-sheet-x"') && sheet.includes('showClose'), 'AppSheet 未内置统一关闭按钮')
    ok(/\.sr-sheet-x\s*\{[^}]*position:\s*absolute/.test(css), '.sr-sheet-x 必须绝对定位在右上角')
    ok(!/\.sr-sheet-close\b/.test(css) && !home.includes('sr-sheet-close'), '旧的 .sr-sheet-close 覆盖样式仍存在')
    ok(home.includes('AppSheet') && home.includes('detail.name') && !home.includes('<button class="sr-sheet-close"'), 'HomeView 节点详情仍有多余底部关闭按钮')
    ok(/\.edit-head\s*\{[^}]*44px/.test(nodes), '节点编辑弹层头部未为关闭按钮留出空间')
  })

  await test('HIG 功能层侧栏材质与用名统一', () => {
    ok(css.includes('.wide-side {') && !css.includes('@keyframes lg-ambient') && css.includes('prefers-reduced-motion'), 'HIG 侧栏样式或减弱动效兜底缺失，不应保留装饰光晕')
    ok(!appVue.includes('class="ws-back"') && appVue.includes('class="ws-scroll"'), '工具箱侧栏结构干净且无冗余返回按钮')
    const stale = ['src/main/index.ts', 'native/shell/Engine.swift', 'scripts/package-native-app.cjs'].filter((f) => read(f).includes('高级工作台'))
    ok(stale.length === 0, '代码层仍有旧称谓「高级工作台」: ' + stale.join(', '))
  })

  console.log('==============================')
  console.log(`PASS=${pass} FAIL=${fail}`)
  if (fail) process.exit(1)
}
main().catch((e) => { console.error(e); process.exit(1) })
