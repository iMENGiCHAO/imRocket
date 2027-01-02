'use strict'
/**
 * v1.7.1 原生 X / Instagram 风格与交互门禁
 * 锁定：XTheme 统一 Token、国旗头像与历史延迟、单节点测速、实时速率曲线、
 * 骨架微光、详情/添加订阅底部 Sheet 抓手、左滑/菜单动作、主题切换、CSS 微交互层。
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const ROOT = path.resolve(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0
function ok(cond, msg) { if (cond) { pass++; console.log('  PASS ' + msg) } else { fail++; console.log('  FAIL ' + msg) } }

const ui = read('native/shell/AppUI.swift')
const eng = read('native/shell/Engine.swift')
const css = read('src/renderer/src/style.css')
const runAll = read('tests/run-all.sh')

console.log('== v1.7.1 原生 X/IG 视觉与交互 ==')

ok(ui.includes('enum XTheme') && ui.includes('0.114, green: 0.608, blue: 0.941'), '原生统一 XTheme 设计 Token 与 #1D9BF0 X 蓝')
ok(ui.includes('static func flagEmoji(for name: String)') && ui.includes('struct NodeAvatar'), '节点国家 Emoji 国旗识别与柔和首字头像')
ok(ui.includes('f == "🇹🇼" ? "TW" : f') && ui.includes('flag != "TW"'), '台湾旗帜防系统区域屏蔽豆腐块（降级精致 TW 徽章）')
ok(ui.includes('w.setFrameAutosaveName("iMrocketNativeMain")') && ui.includes('w.frame.width < minW || w.frame.height < minH'), '原生窗口 autosave 记忆畸形小窗自动恢复默认尺寸')
ok(ui.includes('struct DelayPill') && ui.includes('struct SpeedSparkline') && ui.includes('line.addCurve('), '延迟彩色胶囊与原生 Canvas 速率曲线组件齐备')
ok(ui.includes('struct ShimmerSkeletonRow') && ui.includes('accessibilityReduceMotion'), '骨架微光组件尊重系统减弱动态效果')
ok(ui.includes('struct XToastModifier') && ui.includes('.xToast(') && ui.includes('dampingFraction: 0.82'), 'X 风顶部弹簧胶囊 Toast 反馈系统')

// 功能层：修复旧版原生节点 delay 恒 nil 的问题，并支持单节点测速与速率历史
ok(eng.includes('uiRateHistory') && eng.includes('hist.removeFirst(hist.count - 40)'), 'Engine 发布实时速率历史序列供首页曲线消费')
ok(eng.includes('func ensureItem') && eng.includes('func resolveFreshDelay') && eng.includes('let lastDelay = self.resolveFreshDelay(n, dict: dict, freshCached: freshCached, now: cacheNow)') && eng.includes('now - ht < 600'), '节点页分组列表只用 10 分钟内新鲜内核 history 延迟（过期正值不冒充当前网速）')
ok(eng.includes('pickDelayCache.filter { cacheNow - $0.value.1 < 600 }'), '首页汇总只使用 10 分钟内实测延迟，不拿过期历史值冒充当前网速')
ok(eng.includes('func testSingleDelay(_ name: String') && ui.includes('engine.testSingleDelay('), 'Engine 与原生 UI 接入单节点即时测速')

// 首页：服务器列表直达 + 下拉刷新 + 快捷工具
ok(!ui.includes('previewNodes') && !ui.includes('服务器列表直达'), '首页不再重复嵌入服务器列表（统一收进节点页）')
ok(ui.includes('private var liveItems: [NodeItem]') && ui.includes('全部订阅 · 当前有网速'), '节点页跨全部订阅扁平展示有效有网速节点并承接切换/测速')
ok(ui.includes('refreshSubscriptions()') && ui.includes('updateAllSubscriptions'), '节点页承接更新全部订阅与刷新测速入口')

// 节点页：排序分段 + 详情 Sheet + 下拉刷新联动 + 右键菜单
ok(ui.includes('enum NodeSortOrder') && ui.includes('case delay = "延迟"') && ui.includes('case name = "名称"'), '节点页默认/延迟/名称分段排序')
ok(ui.includes('struct NodeDetailSheet') && ui.includes('struct NodeDetailHost') && ui.includes('.overlay { if let n = detailNode { NodeDetailHost('), '节点详情改为随边栏自适应卡片/底部面板（宽屏居中、收起边栏底部弹出）')

// 订阅页：流量条 + 到期倒计时 + 底部 Sheet 添加 + 确认删除
ok(ui.includes('private var usageInfo: Usage?') && ui.includes('天后到期') && ui.includes('subscriptionFormView') && ui.includes('XModalHost(wideMode: wideMode, maxWidth: 440, maxHeight: 460'), '订阅卡片流量进度/到期倒计时与统一自适应弹层添加订阅')
ok(ui.includes('struct SubCard') && ui.includes('alert("移除这个订阅？"'), '订阅删除二次确认保护（防误删）')

// 设置与主题
ok(ui.includes('func applyAppTheme(_ theme: String)') && ui.includes('Picker("外观"') && ui.includes('NSAppearance(named: .darkAqua)'), '设置页外观三态（跟随系统/浅色/深色）实时生效')
ok(ui.includes('SettingsRowIcon(icon: icon, color: color)') && ui.includes('启用全局快捷键'), '设置页彩色图标分组且保留全局快捷键开关')

// Popover 与既有 AppKit 契约
ok(!ui.includes('paperplane') && ui.includes('BrandIcon.image') && ui.includes('tray-normal.png'), '主窗口/弹窗/菜单栏统一使用品牌火箭图标，无旧版红色飞机')
ok(ui.includes('if window?.isVisible ?? false { restoreMainAfterStudio = true }') && ui.includes('NSSelectorFromString("paste:")'), '工具箱恢复主窗口意图与标准编辑菜单快捷键完好')

// CSS 微交互层
ok(css.includes('骨架屏微光（替代干转菊花') && css.includes('will-change: transform'), '紧凑窗/Studio CSS 骨架微光层与硬件加速提示就位')
ok(css.includes('@keyframes sr-shimmer-sweep') && css.includes('.node-row:active') && css.includes('cubic-bezier(0.34, 1.45, 0.64, 1)'), '行按压缩放、弹簧 Toast 与分段按钮过渡 CSS 就位')
ok(css.split('\n').length < 1800, 'style.css 仍保持单一样式系统规模（< 1800 行）')
ok(/[\s"]v171-xig-native[\s"]/.test(runAll.split('\n').find(l => l.startsWith('SUITES=')) || ''), 'run-all.sh 已纳入 v171-xig-native 套件')

// 交互统一升级（梦哥接棒）：Electron 紧凑窗下拉刷新 + 节点左滑快捷操作 + iOS 长按菜单
const appVue = read('src/renderer/src/App.vue')
const homeVue = read('src/renderer/src/views/HomeView.vue')
const nodesVue = read('src/renderer/src/views/NodesView.vue')
const pullMod = read('src/renderer/src/composables/usePullRefresh.ts')
const iosNodes = read('ios/iMrocketLink/Views/NodesView.swift')
ok(pullMod.includes('export function usePullRefresh') && pullMod.includes('THRESHOLD') && pullMod.includes('onPointerDown'), 'iOS 式下拉刷新 composable（阈值+阻尼+指针手势）')
ok(appVue.includes('usePullRefresh') && appVue.includes('pull-refresh') && appVue.includes('onScreenPointerDown'), 'App.vue 紧凑窗 .screen 接入下拉刷新指示器与手势')
ok(nodesVue.includes('node-swipe-wrap') && nodesVue.includes('onRowPointerMove') && nodesVue.includes('swipeCopy'), 'Electron 节点页节点行左滑露出测速/复制链接')
ok(homeVue.includes('node-swipe-wrap home-swipe') && homeVue.includes('hsCopy') && homeVue.includes('hsSwiped'), 'Electron 首页节点行左滑快捷操作（含滑动后 click 抑制）')
ok(css.includes('.node-swipe-wrap.open > .node-row') && css.includes('.pull-refresh') && css.includes('.node-swipe-btn.copy'), '左滑与下拉刷新 CSS 到位')
ok(iosNodes.includes('.contextMenu') && iosNodes.includes('sensoryFeedback') && iosNodes.includes('UIImpactFeedbackGenerator'), 'iOS 节点行长按菜单与触感反馈')
ok(read('src/main/mitm-inspector.ts').includes("child.stdin?.on('error'") && read('src/main/mitm.ts').includes('LEAF_CACHE_MAX') && read('src/main/core.ts').includes('pidIsElevatedCore'), '审查遗留 P0/P2 修复在源码中存在（v172 详细断言）')

// Swift 真实编译器语法检查（AppUI + Engine）
execFileSync('xcrun', ['swiftc', '-frontend', '-parse', path.join(ROOT, 'native/shell/AppUI.swift'), path.join(ROOT, 'native/shell/Engine.swift')], { stdio: 'pipe' })
ok(true, 'AppUI.swift 与 Engine.swift 通过 swiftc 语法解析')

console.log('==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
process.exit(fail ? 1 : 0)
