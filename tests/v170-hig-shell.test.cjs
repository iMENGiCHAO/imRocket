'use strict'
/**
 * v1.7.1 Apple HIG 从零重构门禁：统一工具栏 + 标准可折叠侧栏 + 内容层标准材质 + 紧凑悬浮底栏
 * 防止退回：胶囊窄轨道、装饰彩色光晕、双套模式选择器、错误的路由模式文案、裸插槽图标错位
 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0
function ok(cond, msg) { if (cond) { pass++; console.log('  PASS ' + msg) } else { fail++; console.log('  FAIL ' + msg) } }

const appVue = read('src/renderer/src/App.vue')
const css = read('src/renderer/src/style.css')
const navBar = read('src/renderer/src/components/NavBar.vue')
const nodes = read('src/renderer/src/views/NodesView.vue')
const rules = read('src/renderer/src/views/RulesView.vue')
const mainTs = read('src/main/index.ts')
const home = read('src/renderer/src/views/HomeView.vue')
const appUI = read('native/shell/AppUI.swift')

console.log('== v1.7.1 Apple HIG 外壳与组件重构 ==')
ok(css.length > 20000 && css.split('\n').length < 1800, 'style.css 为单一设计系统而非叠加覆盖层')
ok(css.includes('--topbar-bg') && css.includes('--sidebar-bg') && css.includes('color-scheme'), 'HIG 语义材质 Token 完备')
ok(!css.includes('@keyframes lg-ambient') && !css.includes('radial-gradient(ellipse'), '内容层无装饰彩色光晕')
ok(!appVue.includes('railCompact') && !appVue.includes('ws-toggle') && !appVue.includes('sideCompact'), '旧 74px 胶囊轨道与边缘悬浮箭头已移除')

ok(appVue.includes('class="mac-topbar"') && appVue.includes('mt-traffic-pad') && css.includes('.mt-traffic-pad { flex: 0 0 64px; width: 64px;'), '宽屏统一工具栏前导避让红绿灯 64px')
ok(appVue.includes('sideCollapsed') && appVue.includes('imrocket.sidebar.collapsed') && appVue.includes("e.key === '\\\\'"), '侧栏可折叠、记忆状态并支持 ⌘\\ 快捷键')
ok(/--side-w:\s*208px/.test(css) && /\.wide-side\s*\{[^}]*flex:\s*0 0 var\(--side-w\)/.test(css) && /\.app-shell\.wide\.side-collapsed \.wide-side\s*\{[^}]*flex-basis:\s*0/.test(css), '宽屏侧栏默认 208px（对齐 Mac 主打版）、收起宽度归零')
ok(appVue.includes('mainNavGroups') && appVue.includes('onMainNav') && !appVue.includes('class="ws-back"') && appVue.includes('closeWindow'), '标准侧栏分组齐全且无冗余顶部返回按钮')
ok(appVue.includes("label: '规则'") && appVue.includes("label: '全局'") && appVue.includes("label: '直连'"), '工具栏路由模式文案正确为 规则/全局/直连')
ok(!appVue.includes("{ id: 'rule', label: '配置' }"), '路由模式不再误标为配置/代理')

ok(navBar.includes('<div v-if="slots.left" class="nav-left"><slot name="left" /></div>'), 'NavBar 自定义左插槽包裹在 .nav-left 内防止裸图标错位')
ok(/\.navbar \.nav-left\s*\{[^}]*left:\s*12px/.test(css) && css.includes('.mac-titlebar'), '紧凑窗口独立 28px 拖拽带与 12px 左对齐返回按钮')

ok(nodes.includes('nd-pill-btn') && !nodes.includes('aria-label="测速，长按可临时切换测试方法"'), '节点行延迟胶囊可直接测速，去掉重复测速文字按钮')
ok(nodes.includes('n.server') && !nodes.includes("{{ n.type }} · {{ n.server }}:{{ n.port }}"), '节点元信息缺失 server 时不渲染悬空 · :')
ok(css.includes('.nd-pill-btn.none') && css.includes('.pill.none { background: transparent'), '未测延迟胶囊不堆灰块')

ok(rules.includes('Array.isArray(cr) ? cr : []') && mainTs.includes("const c = loadSettings().customRules; return Array.isArray(c) ? c : []"), '自定义规则接口与视图均对非数组兜底')
ok(home.includes('autoExpandFirstForDesktop') && home.includes('expanded.value[S.subs[0].id] = true'), '宽屏首页默认展开首个订阅直显常用节点')
ok(appUI.includes('if !wideMode {') && appUI.includes('cornerRadius: 12'), '原生主窗口宽屏去掉卡片内重复模式选择器，卡片圆角统一 12pt')

ok(css.includes('.sr-logo-img { width: 44px; height: 44px;') && home.includes('class="sr-logo-hero"') && home.includes("import logoUrl from '../assets/logo.png'"), '品牌 Logo 统一使用 logo.png 且 About/Hero 尺寸固定不撑变形')
ok(css.includes('.sr-inline-input {') && css.includes('.sel-dot {') && css.includes('.rule-line {') && css.includes('.app-shell.wide .gs-sheet'), '补齐 sr-inline-input / sel-dot / rule-line 遗漏基础样式')
ok(appUI.includes('enum BrandIcon') && appUI.includes('BrandIcon.image') && appUI.includes('NSApp.applicationIconImage = BrandIcon.image'), '原生侧栏/设置页/应用图标统一使用 BrandIcon 官方图标')
const fsImg = fs.readdirSync(path.join(ROOT, 'src/renderer/src/views')).filter((f) => f.endsWith('.vue')).map((f) => read('src/renderer/src/views/' + f)).join('\n')
for (const m of fsImg.matchAll(/<img\b[^>]*class="([^"]+)"/g)) {
  for (const cls of m[1].split(/\s+/)) {
    const re = new RegExp('\\.' + cls + '\\s*\\{[^}]*width:\\s*\\d+px')
    ok(re.test(css), '所有视图 img 类 ' + cls + ' 必须显式约束像素宽度')
  }
}

ok(css.includes('--x-blue: #1D9BF0;') && css.includes('.app-shell:not(.wide) .tab.active { color: var(--x-blue); background: transparent; }') && css.includes('.app-shell:not(.wide) .tab:active { transform: scale(0.86); }'), '紧凑窗口 X/IG 风选中与图标按压回弹')
ok(css.includes('.app-shell:not(.wide) .sr-sheet::before') && css.includes('--x-bg: #000000;'), '紧凑窗口纯黑深色底与底部弹层抓手')
const iosTheme = read('ios/iMrocketLink/Views/Theme.swift')
const iosApp = read('ios/iMrocketLink/App/iMrocketLinkApp.swift')
ok(!iosTheme.includes('RadialGradient') && iosTheme.includes('minimizingTabBarOnScroll') && iosApp.includes('.minimizingTabBarOnScroll()') && iosApp.includes('.tint(XAccent)'), 'iOS 端去旧光晕并支持 iOS 26 滚动收起底栏与 X 蓝强调色')
{ const cp = require('node:child_process'); const files = []; (function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (p.endsWith('.swift')) files.push(p); } })(path.join(ROOT, 'ios/iMrocketLink')); cp.execFileSync('xcrun', ['swiftc', '-frontend', '-parse', ...files], { stdio: 'pipe' }); ok(true, 'iOS 全部 Swift 源文件通过 swiftc 语法解析'); }

const rulesSrc = read('src/renderer/src/views/RulesView.vue')
ok(rulesSrc.includes('.rule-policy :deep(select)') && rulesSrc.includes('width: 100%; max-width: 100%; min-width: 0; min-height: 32px') && rulesSrc.includes('overflow: hidden'), '规则策略 select 严格约束在 112px 胶囊内不越界压删除按钮')
console.log('==============================')
console.log(`PASS=${pass} FAIL=${fail}`)
if (fail) process.exit(1)
