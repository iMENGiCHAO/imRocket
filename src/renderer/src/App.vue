<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch, nextTick, computed, defineAsyncComponent, defineComponent, h } from 'vue'
import { S, loadSettings, loadCore, loadProxies, loadSubs, loadProxyStatus, switchTab, go, toast, testAll, setMode, recordTrafficHistory, toggleConnect, openLeakDrill, pauseToast, resumeToast, runToastAction, pinnedNode, unpinNode } from './state'
import Icon from './components/Icon.vue'
import logoUrl from './assets/logo.png'
import { installUiLifecycle } from './modal'
import { applyLanguage } from './i18n'
import { usePullRefresh } from './composables/usePullRefresh'
const ViewLoading = defineComponent({ name: 'ViewLoading', render: () => h('div', { class: 'view-loading', 'aria-hidden': 'true' }, [h(Icon, { name: 'rocket', size: 36 })]) })
// 非首屏视图按需分包加载：首屏渲染包从 1.1MB 单块拆成主包 + 各视图 chunk
const NodesView = defineAsyncComponent(() => import('./views/NodesView.vue'))
const RulesView = defineAsyncComponent(() => import('./views/RulesView.vue'))
const ConnectionsView = defineAsyncComponent(() => import('./views/ConnectionsView.vue'))
const SettingsView = defineAsyncComponent(() => import('./views/SettingsView.vue'))
const SubsView = defineAsyncComponent(() => import('./views/SubsView.vue'))
const DnsView = defineAsyncComponent(() => import('./views/DnsView.vue'))
const LogsView = defineAsyncComponent(() => import('./views/LogsView.vue'))
const GroupsView = defineAsyncComponent(() => import('./views/GroupsView.vue'))
const ConfigView = defineAsyncComponent(() => import('./views/ConfigView.vue'))
const DataView = defineAsyncComponent(() => import('./views/DataView.vue'))
const InsightsView = defineAsyncComponent(() => import('./views/InsightsView.vue'))
const RouteView = defineAsyncComponent(() => import('./views/RouteView.vue'))
const ScenesView = defineAsyncComponent(() => import('./views/ScenesView.vue'))
const MitmView = defineAsyncComponent(() => import('./views/MitmView.vue'))
const NetmonView = defineAsyncComponent(() => import('./views/NetmonView.vue'))
const FlowLedgerView = defineAsyncComponent(() => import('./views/FlowLedgerView.vue'))
const RewriteView = defineAsyncComponent(() => import('./views/RewriteView.vue'))
const HostsView = defineAsyncComponent(() => import('./views/HostsView.vue'))
const ScriptsView = defineAsyncComponent(() => import('./views/ScriptsView.vue'))
const ModulesView = defineAsyncComponent(() => import('./views/ModulesView.vue'))
const LicensesView = defineAsyncComponent(() => import('./views/LicensesView.vue'))
const AgentView = defineAsyncComponent(() => import('./views/AgentView.vue'))
const GlobalSearch = defineAsyncComponent(() => import('./components/GlobalSearch.vue'))
const LeakDrillSheet = defineAsyncComponent(() => import('./components/LeakDrillSheet.vue'))
// 首页也按需加载：主包先画出顶栏/底栏/侧栏骨架，首页 chunk 随后填充，缩短首屏可见时间
const HomeView = defineAsyncComponent({ loader: () => import('./views/HomeView.vue'), loadingComponent: ViewLoading, delay: 0 })

const tabs = [
  { id: 'home', label: '首页', icon: 'home' },
  { id: 'config', label: '配置', icon: 'folder' },
  { id: 'data', label: '数据', icon: 'activity' },
  { id: 'settings', label: '设置', icon: 'gear' }
]
const quickLinks = [
  { id: 'nodes', label: '节点', icon: 'nodes' },
  { id: 'groups', label: '策略组', icon: 'list' },
  { id: 'subs', label: '订阅', icon: 'link' },
  { id: 'rules', label: '分流规则', icon: 'rules' },
  { id: 'conns', label: '连接', icon: 'activity' },
  { id: 'logs', label: '日志', icon: 'doc-text' },
  { id: 'insights', label: '网络洞察', icon: 'chart' }
]

// 高级工具箱形态（由原生主窗口进入 Studio 时附带 ?toolbox=1）：单一控制台原则——
// 主窗口负责首页/节点/订阅/设置；工作台不再复制一套导航，而是只承载原生主窗口没有的专业工具。
const isToolbox = new URLSearchParams(window.location.search).get('toolbox') === '1'
const toolboxGroups = [
  {
    cap: '监控与诊断',
    items: [
      { id: 'conns', label: '实时连接', icon: 'activity' },
      { id: 'insights', label: '网络洞察', icon: 'chart' },
      { id: 'logs', label: '运行日志', icon: 'doc-text' },
      { id: 'netmon', label: '进程流量', icon: 'gauge' },
      { id: 'flow', label: '流量账本', icon: 'clock' }
    ]
  },
  {
    cap: '分流与网络',
    items: [
      { id: 'rules', label: '分流规则', icon: 'rules' },
      { id: 'groups', label: '策略组', icon: 'list' },
      { id: 'dns', label: 'DNS 进阶', icon: 'globe' },
      { id: 'route', label: '全局路由', icon: 'compass' },
      { id: 'scenes', label: '场景', icon: 'bolt' }
    ]
  },
  {
    cap: '重写与增强',
    items: [
      { id: 'rewrite', label: '重写', icon: 'swap' },
      { id: 'scripts', label: '脚本', icon: 'flask' },
      { id: 'modules', label: '模块', icon: 'cube' },
      { id: 'hosts', label: 'Hosts', icon: 'server' },
      { id: 'mitm', label: 'HTTPS 解密', icon: 'shield' }
    ]
  }
] as const
const toolboxIds = new Set<string>(toolboxGroups.flatMap((g) => g.items.map((i) => i.id)))
if (isToolbox) {
  let saved = ''
  try { saved = localStorage.getItem('imrocket.toolbox.page') || '' } catch { /* 私密模式下 localStorage 可能不可用 */ }
  switchTab(toolboxIds.has(saved) ? saved : 'insights')
}
async function closeToolbox() {
  try { await window.api.closeWindow?.() } catch { /* 主进程已退出时忽略 */ }
}

const isWide = computed(() => isToolbox || !!(S.settings as any)?.wideLayout)
const sideRunning = computed(() => !!S.core?.running)
const sidePinned = computed(() => pinnedNode())
async function handleSideUnpin() { await unpinNode() }
const sideCurrent = computed(() => {
  const p = S.proxies?.proxies || {}
  const g = p['PROXY']
  if (!g) return ''
  if (g.now === 'AUTO' || g.now === '低延迟优选') return p[g.now]?.now || g.now
  return g.now || ''
})


// 二级页高亮所属 Tab（按页面归属固定，不随跳转来源变化）
const rootOf: Record<string, string> = {
  nodes: 'home', subs: 'settings', rules: 'config', conns: 'data', logs: 'data',
  dns: 'config', groups: 'config', route: 'home', scenes: 'home', mitm: 'data', netmon: 'data', flow: 'data', rewrite: 'data', hosts: 'data', scripts: 'data', modules: 'data', licenses: 'settings', insights: 'data', agent: 'settings'
}

// 主题：固定跟随系统（用户要求浅深自动适配，不提供手动切换与自定义配色）
watch(
  () => (S.settings as any)?.lang,
  (v) => { void applyLanguage(v === 'en' ? 'en' : 'zh') },
  { immediate: true }
)
watch(
  () => S.settings?.theme,
  () => { document.documentElement.setAttribute('data-theme', 'system') },
  { immediate: true }
)
// 已移除自定义配色：界面固定使用系统浅/深色与 Apple 风格默认色

let offs: Array<() => void> = []
let poll: any = null
let histTimer: any = null
let updateAutoTimer: any = null
let updateAutoInterval: any = null
let disposeUi: (() => void) | null = null

/** Studio 后台更新巡检：启动 25s 后首查，之后每 6 小时查一次应用与内核；发现新版用带“查看”的提示引导到设置页 */
async function autoCheckUpdates() {
  const found: string[] = []
  let needApp = false
  let needCore = false
  try {
    const r: any = await window.api.checkUpdate()
    if (r?.ok && r.hasUpdate) { found.push('应用 v' + r.info.version); needApp = true }
  } catch { /* 后台巡检不打扰用户 */ }
  try {
    const r: any = await window.api.checkCoreUpdate()
    if (r?.ok && r.hasUpdate) { found.push('内核 v' + r.info.version); needCore = true }
  } catch { /* ignore */ }
  if (!found.length) return
  toast('发现新版本：' + found.join(' / '), {
    kind: 'info',
    duration: 9000,
    actionLabel: '查看',
    action: () => {
      if (needApp) (window as any).__xhjAutoCheckUpdate = true
      switchTab('settings')
      setTimeout(() => {
        if (needApp) window.dispatchEvent(new CustomEvent('xhj-check-update'))
        if (needCore) window.dispatchEvent(new CustomEvent('xhj-check-core-update'))
      }, 150)
    }
  })
}

/** 每个页面记住自己的滚动位置：切 Tab 从顶部开始，返回上一级恢复原位置 */
const scrollByPage: Record<string, number> = {}

// v1.2.0 底栏自动收缩（X / Instagram / Apple 应用交互）：向上滑动内容时收起为一个「主页」按钮，
// 向下滑动内容或点击主页按钮时恢复完整底栏。只在滚动方向持续超过阈值时切换，避免惯性抖动误触。
const tabbarCollapsed = ref(false)
const tabbarRoot = computed(() => rootOf[S.page] || S.page)

// macOS 侧边栏（Apple HIG Sidebars）：默认保持展开、可发现；点工具栏侧栏按钮或按 ⌘\ 收起/展开。
const sideCollapsed = ref(false)
try { sideCollapsed.value = localStorage.getItem('imrocket.sidebar.collapsed') === '1' } catch { /* 私密模式 */ }
function toggleSidebar() {
  sideCollapsed.value = !sideCollapsed.value
  try { localStorage.setItem('imrocket.sidebar.collapsed', sideCollapsed.value ? '1' : '0') } catch { /* ignore */ }
}
function onSideKey(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key === '\\') { e.preventDefault(); toggleSidebar() }
}

// 桌面宽屏侧边栏分组：主流程聚合，不堆砌低频入口
const mainNavGroups = [
  // 与 Mac 主打版侧栏一致：概览固定为 首页 / 节点 / 连接 / 订阅
  { cap: '概览', items: [tabs[0], quickLinks[0], quickLinks[4], quickLinks[2]] },
  { cap: '工具', items: [quickLinks[1], quickLinks[3], quickLinks[6], quickLinks[5]] },
  { cap: '系统', items: [tabs[1], tabs[2], tabs[3]] }
]
function onMainNav(id: string) {
  if (tabs.some((t) => t.id === id)) switchTab(id)
  else go(id)
}
const modeSegs = [
  { id: 'rule', label: '规则' },
  { id: 'global', label: '全局' },
  { id: 'direct', label: '直连' }
]
// 窗口标题用当前页面名，不用应用名（Apple HIG Toolbars / Windows）
const pageTitles: Record<string, string> = (() => {
  const m: Record<string, string> = {}
  for (const t of tabs) m[t.id] = t.label
  for (const q of quickLinks) if (!(q.id in m)) m[q.id] = q.label
  for (const g of toolboxGroups) for (const it of g.items) if (!(it.id in m)) m[it.id] = it.label
  m.dns = 'DNS 进阶'
  m.licenses = '开源许可'
  return m
})()
const currentTitle = computed(() => pageTitles[S.page] || (isToolbox ? '高级工具' : '首页'))
const sideKernelLabel = computed(() => (sideRunning.value ? '内核运行中' : '内核未运行') + (S.subs.length ? ' · ' + S.subs.length + ' 个订阅' : ''))
let screenEl: HTMLElement | null = null
let lastScrollTop = 0
// iOS / Instagram 式下拉刷新：紧凑窗口顶部下拉 64px 松手刷新当前页数据
const pullRefresh = usePullRefresh(() => screenEl, async () => {
  if (S.page === 'nodes') await loadProxies()
  else if (S.page === 'subs') { await loadSubs(); await loadProxies() }
  else if (S.page === 'home') { await loadProxyStatus(); await loadProxies(); await loadSubs() }
  else { await Promise.all([loadSettings(), loadCore(), loadProxies(), loadSubs()]); await loadProxyStatus() }
  toast('已刷新')
})
function onScreenPointerDown(e: PointerEvent) { if (!isWide.value) pullRefresh.onPointerDown(e) }
function onScreenPointerMove(e: PointerEvent) { if (!isWide.value) pullRefresh.onPointerMove(e) }
function onScreenPointerUp() { if (!isWide.value) void pullRefresh.onPointerUp() }
function onScreenPointerCancel() { if (!isWide.value) pullRefresh.onPointerCancel() }
let scrollDirAccum = 0
// 只有用户主动滚动（滚轮/触控/键盘）才允许收起底栏；切页恢复位置、聚焦输入框等程序化滚动不误触发
let lastUserScrollAt = 0
function markUserScrollIntent() { lastUserScrollAt = Date.now() }
// 只把真正的滚动按键算作滚动意图；普通打字引发的聚焦滚动不应让底栏收起
const SCROLL_KEYS = new Set(['PageDown', 'PageUp', 'Home', 'End', 'ArrowDown', 'ArrowUp', ' '])
function onScrollKeydown(e: KeyboardEvent) {
  if (SCROLL_KEYS.has(e.key)) lastUserScrollAt = Date.now()
}

function resetTabbarScrollState(el?: HTMLElement | null) {
  const node = el || screenEl
  tabbarCollapsed.value = false
  scrollDirAccum = 0
  lastUserScrollAt = 0
  lastScrollTop = node ? node.scrollTop : 0
}

function expandTabbar() {
  tabbarCollapsed.value = false
  scrollDirAccum = 0
  lastUserScrollAt = 0
  if (screenEl) lastScrollTop = screenEl.scrollTop
}

function onScreenScroll() {
  if (!screenEl || isWide.value) return
  const top = screenEl.scrollTop
  const delta = top - lastScrollTop
  lastScrollTop = top
  if (top <= 8) {
    if (tabbarCollapsed.value) tabbarCollapsed.value = false
    scrollDirAccum = 0
    return
  }
  if (delta === 0) return
  if (Date.now() - lastUserScrollAt > 700) {
    // 程序化滚动只同步位置，不改变底栏形态
    lastScrollTop = top
    scrollDirAccum = 0
    return
  }
  if ((delta > 0 && scrollDirAccum < 0) || (delta < 0 && scrollDirAccum > 0)) scrollDirAccum = 0
  scrollDirAccum += delta
  if (delta > 0) {
    if (!tabbarCollapsed.value && scrollDirAccum > 28 && top > 48) {
      tabbarCollapsed.value = true
      scrollDirAccum = 0
    }
  } else {
    if (tabbarCollapsed.value && scrollDirAccum < -14) {
      tabbarCollapsed.value = false
      scrollDirAccum = 0
    }
  }
}
watch(
  () => S.page,
  async (to, from) => {
    const cur = document.querySelector('.screen') as HTMLElement | null
    if (!cur) return
    if (isToolbox) {
      if (!toolboxIds.has(to)) { switchTab('insights'); return }
      try { localStorage.setItem('imrocket.toolbox.page', to) } catch { /* 忽略 */ }
    }
    if (from) scrollByPage[from] = cur.scrollTop
    if (to === 'home') void loadProxyStatus()
    await nextTick()
    const el = document.querySelector('.screen') as HTMLElement | null
    if (!el) return
    const saved = scrollByPage[to] || 0
    // 全局 .screen 开启了 scroll-behavior: smooth；切页恢复必须瞬时跳转，否则会看到页面自己滚动
    const prev = el.style.scrollBehavior
    el.style.scrollBehavior = 'auto'
    el.scrollTop = Math.min(saved, Math.max(0, el.scrollHeight - el.clientHeight))
    void el.offsetHeight
    el.style.scrollBehavior = prev
    // 切页后恢复完整底栏，避免带着上一页的收起状态进入新页面
    resetTabbarScrollState(el)
    // 微交互：页面切换淡入上移（Web Animations，尊重「减弱动态效果」）
    if (to !== from) {
      try {
        if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          el.animate(
            [{ opacity: 0.35, transform: 'translate3d(0, 6px, 0)' }, { opacity: 1, transform: 'translate3d(0, 0, 0)' }],
            { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
          )
        }
      } catch { /* 旧内核不支持 Web Animations 时跳过 */ }
    }
  }
)
watch(isWide, (wide) => { if (wide) tabbarCollapsed.value = false })

/** 机身等比缩放：窗口装不下 424×896 时整体缩小，保证 iPhone 机身始终完整可见 */

onMounted(async () => {
  window.addEventListener('keydown', onSideKey)
  disposeUi = installUiLifecycle()
  screenEl = document.querySelector('.screen') as HTMLElement | null
  lastScrollTop = screenEl ? screenEl.scrollTop : 0
  screenEl?.addEventListener('scroll', onScreenScroll, { passive: true })
  screenEl?.addEventListener('pointerdown', onScreenPointerDown, { passive: true })
  screenEl?.addEventListener('pointermove', onScreenPointerMove, { passive: true })
  screenEl?.addEventListener('pointerup', onScreenPointerUp, { passive: true })
  screenEl?.addEventListener('pointercancel', onScreenPointerCancel, { passive: true })
  for (const ev of ['wheel', 'touchstart', 'touchmove']) screenEl?.addEventListener(ev, markUserScrollIntent, { passive: true })
  screenEl?.addEventListener('keydown', onScrollKeydown)
  try {
    await Promise.all([loadSettings(), loadCore(), loadProxies(), loadSubs()])
  } finally {
    // 首屏状态已就绪：等两帧真正绘制完成后再通知主进程开始重建配置/启动内核，
    // 避免启动阶段同步校验/写盘抢占主线程，拖慢首屏加载。
    void nextTick().then(() => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        try { window.api.uiReady?.() } catch { /* ignore */ }
      }))
    })
  }
  void loadProxyStatus()
  // 原生菜单栏（编辑 / 显示 / 窗口 / 帮助）：动作统一转到渲染层
  offs.push(window.api.onMenu((action: string) => {
    if (action === 'search') S.searchOpen = true
    else if (action === 'settings') switchTab('settings')
    else if (action === 'licenses') go('licenses')
    else if (action === 'check-update') {
      ;(window as any).__xhjAutoCheckUpdate = true
      switchTab('settings')
      setTimeout(() => window.dispatchEvent(new CustomEvent('xhj-check-update')), 120)
    }
  }))
  // 流量曲线历史独立于「数据」页生命周期：切走再切回仍有最近 48 秒曲线，开机即开始采样
  histTimer = setInterval(() => { if (!document.hidden) recordTrafficHistory(S.traffic.up, S.traffic.down) }, 1000)
  // 应用与内核版本后台巡检：先等首屏稳定，避免启动阶段抢网络/主线程
  updateAutoTimer = setTimeout(() => { void autoCheckUpdates() }, 25000)
  updateAutoInterval = setInterval(() => { void autoCheckUpdates() }, 6 * 3600 * 1000)

  // 资源护栏：mihomo 每秒推送一次流量/连接/日志。
  // 直接逐条写响应式状态会让 Vue 每秒重算整棵依赖树 —— 改为节流 + 批量合并。
  let pendingTraffic: any = null
  let pendingConns: any = null
  const logBuffer: any[] = []
  let flushTimer: any = null

  function flush() {
    flushTimer = null
    // 窗口在后台/最小化时不再把每秒的内核推送到 Vue 响应式状态，省 CPU 与电量
    if (document.hidden) {
      pendingTraffic = null
      pendingConns = null
      logBuffer.length = 0
      return
    }
    if (pendingTraffic) {
      // 原地改字段，不替换对象引用：避免触发依赖该对象的 computed 全部失效
      const t = S.traffic
      t.up = pendingTraffic.up || 0
      t.down = pendingTraffic.down || 0
      t.upTotal = pendingTraffic.upTotal || 0
      t.downTotal = pendingTraffic.downTotal || 0
      t.memory = pendingTraffic.memory || 0
      t.connections = pendingTraffic.connections || 0
      pendingTraffic = null
    }
    if (pendingConns) {
      S.conns = pendingConns.connections || []
      S.connsTotal = { upload: pendingConns.uploadTotal || 0, download: pendingConns.downloadTotal || 0 }
      pendingConns = null
    }
    if (logBuffer.length) {
      // 批量追加一次性触发更新，而不是每条日志一次
      S.logs.push(...logBuffer.splice(0, logBuffer.length))
      if (S.logs.length > 500) S.logs.splice(0, S.logs.length - 500)
    }
  }
  function scheduleFlush() {
    if (document.hidden || flushTimer) return
    flushTimer = setTimeout(flush, 500)
  }
  // 回到前台时一次性对账，补上后台期间跳过的流量/连接/状态
  const onVisibilityChange = async () => {
    if (document.hidden) return
    try {
      const t = await window.api.traffic()
      const cur = S.traffic
      cur.up = t.up || 0; cur.down = t.down || 0; cur.upTotal = t.upTotal || 0; cur.downTotal = t.downTotal || 0; cur.memory = t.memory || 0; cur.connections = t.connections || 0
    } catch { /* ignore */ }
    try {
      const c: any = await window.api.connections()
      if (c) {
        S.conns = c.connections || []
        S.connsTotal = { upload: c.uploadTotal || 0, download: c.downloadTotal || 0 }
      }
    } catch { /* ignore */ }
    void loadCore(); void loadProxyStatus()
    if (S.core?.running) void loadProxies()
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  offs.push(() => document.removeEventListener('visibilitychange', onVisibilityChange))

  offs.push(window.api.onTraffic((d) => { pendingTraffic = d; scheduleFlush() }))
  offs.push(window.api.onLog((d) => { logBuffer.push(d); scheduleFlush() }))
  offs.push(window.api.onConnections((d) => { pendingConns = d; scheduleFlush() }))
  offs.push(window.api.onMemory((d) => {
    if (!pendingTraffic) pendingTraffic = { ...S.traffic }
    pendingTraffic.memory = d.inuse || 0
    scheduleFlush()
  }))
  offs.push(window.api.onMode((m) => { S.settings.mode = m }))
  // 场景（手册 §376）：网络变化触发场景切换时提示当前场景
  offs.push(window.api.onNetScene((d: any) => { if (d && d.name) toast('已自动切换场景：' + d.name) }))
  offs.push(window.api.onNavigate((p: string) => { if (isToolbox && !toolboxIds.has(p)) return; switchTab(p) }))
  // 状态栏「一键添加节点」：切到订阅页并聚焦导入框，用共享 intent 等异步视图挂载后再执行
  offs.push(window.api.onAddNode(() => {
    S.subsIntent = 'add'
    switchTab('subs')
  }))
  offs.push(window.api.onSysProxy((on) => { S.settings.sysProxyOn = on; void loadProxyStatus() }))
  // 全局快捷键「立即泄漏演练」：打开演练弹层并自动执行一次
  offs.push(window.api.onLeakDrill(() => openLeakDrill(true)))
  // 托盘 / 主进程切换 TUN 后同步设置页与首页，避免状态栏与主界面各说各话
  offs.push(window.api.onTun((tun) => { if (S.settings && tun) S.settings.tun = tun; if (tun?.enable) S.settings.sysProxyOn = false; void loadCore(); void loadProxyStatus() }))
  // 托盘 / URL Scheme / 场景切换节点后，主窗口重新拉取代理列表，首页当前节点与延迟立即联动
  offs.push(window.api.onProxiesChanged(() => { void loadProxies() }))
  offs.push(window.api.onCoreRunning((running: boolean) => {
    void loadCore().then(() => { if (running) return loadProxies() }).catch(() => {})
    void loadProxyStatus()
  }))
  offs.push(window.api.onSubsUpdated(() => { void loadSubs(); void loadProxies() }))
  // URL Scheme（历史兼容前缀 / sub://）唤起：节点/订阅导入、连通性测试由渲染层执行，
  // 完成后 schemeDone 回执主进程（主进程据此决定 autoclose 与 X-callback-url 回调）
  offs.push(window.api.onSchemeUrl(async (d: any) => {
    const reqId = d && typeof d.reqId === 'number' ? d.reqId : null
    const done = async (ok: boolean, message: string): Promise<void> => {
      if (reqId == null) return
      try { await window.api.schemeDone({ reqId, ok, message }) } catch { /* 主进程已超时，忽略 */ }
    }
    try {
      if (!d) return
      if (d.kind === 'connectivity-test') {
        switchTab('nodes')
        await testAll()
        await done(true, '连通性测试完成')
        return
      }
      if (!d.value) return
      const r = await window.api.addSub(d.kind === 'sub' ? { name: 'URL Scheme 订阅', url: d.value } : { name: 'URL Scheme 节点', content: d.value })
      toast('已通过链接导入，共 ' + (r?.proxyCount || 0) + ' 个节点')
      await loadSubs()
      await loadProxies()
      await done(true, '已导入 ' + (r?.proxyCount || 0) + ' 个节点')
    } catch (e: any) {
      toast('链接导入失败：' + (e.message || e), true)
      await done(false, String((e && e.message) || e))
    }
  }))
  // 主进程执行完 scheme 动作（连接/断开/路由/选节点/更新订阅/安装配置或模块等）后的结果：失败弹原因，成功同步界面状态
  offs.push(window.api.onSchemeResult(async (d: any) => {
    if (!d) return
    if (!d.ok) toast(d.message || '链接动作执行失败', true)
    else if (d.message) toast(d.message)
    try {
      await loadSettings()
      await loadCore()
      if (S.core?.running) await loadProxies()
      if (d.kind === 'node' || d.kind === 'sub' || d.kind === 'update-subs') await loadSubs()
    } catch { /* 同步状态失败不影响动作结果 */ }
  }))
  try { const t = await window.api.traffic(); S.traffic = t } catch {}
  // 启动时内核/系统代理由主进程异步拉起：稍后再对账一次真实接管状态
  setTimeout(() => { void loadCore(); void loadProxyStatus() }, 1800)
  poll = setInterval(async () => {
    if (document.hidden) return
    try {
      // 轻量状态：只取 running/pid，不带 200 条日志（完整状态由 loadCore() 在状态变化时拉取）
      const c = await window.api.coreStatus(true)
      if (c.running !== S.core?.running || c.pid !== S.core?.pid) {
        S.core = c
        if (c.running) await loadProxies()
      }
    } catch {}
  }, 5000)
})

onBeforeUnmount(() => { window.removeEventListener('keydown', onSideKey); offs.forEach((f) => f()); if (poll) clearInterval(poll); if (histTimer) clearInterval(histTimer); if (updateAutoTimer) clearTimeout(updateAutoTimer); if (updateAutoInterval) clearInterval(updateAutoInterval); if (disposeUi) disposeUi(); screenEl?.removeEventListener('scroll', onScreenScroll); screenEl?.removeEventListener('pointerdown', onScreenPointerDown); screenEl?.removeEventListener('pointermove', onScreenPointerMove); screenEl?.removeEventListener('pointerup', onScreenPointerUp); screenEl?.removeEventListener('pointercancel', onScreenPointerCancel); for (const ev of ['wheel', 'touchstart', 'touchmove']) screenEl?.removeEventListener(ev, markUserScrollIntent); screenEl?.removeEventListener('keydown', onScrollKeydown); screenEl = null })
</script>

<template>
  <!-- 桌面宽屏：统一顶部工具栏 + 可折叠标准侧栏 + 标准材质内容区（遵循 Apple HIG Layout / Sidebars / Toolbars / Materials） -->
  <div v-if="isWide" class="app-shell wide" :class="{ 'side-collapsed': sideCollapsed }">
    <header class="mac-topbar">
      <div class="mt-leading">
        <span class="mt-traffic-pad" aria-hidden="true"></span>
        <button type="button" class="tb-iconbtn" :aria-label="sideCollapsed ? '展开侧边栏' : '收起侧边栏'" :title="sideCollapsed ? '展开侧边栏' : '收起侧边栏'" :aria-expanded="!sideCollapsed" @click="toggleSidebar">
          <Icon name="sidebar" :size="18" />
        </button>
        <span class="mt-title">{{ currentTitle }}</span>
      </div>
      <div class="mt-trailing">
        <div class="seg-control" role="radiogroup" aria-label="全局路由">
          <button v-for="m in modeSegs" :key="m.id" type="button" role="radio" :aria-label="m.label" :class="{ active: S.settings?.mode === m.id }" :aria-checked="S.settings?.mode === m.id" @click="setMode(m.id)">{{ m.label }}</button>
        </div>
        <span class="mt-sep" aria-hidden="true"></span>
        <button type="button" class="tb-iconbtn" aria-label="搜索" title="搜索" @click="S.searchOpen = true">
          <Icon name="search" :size="17" />
        </button>
        <button type="button" class="mt-connect" :class="{ on: sideRunning, pinned: !!sidePinned }" :title="sidePinned ? '当前节点已锁定：' + sidePinned : (sideRunning ? '已连接' : '立即连接')" :aria-label="sideRunning ? '断开连接' : '立即连接'" @click="toggleConnect">
          <span class="mt-dot" aria-hidden="true"></span>
          <span>{{ sideRunning ? '已连接' : '未连接' }}</span>
        </button>
      </div>
    </header>

    <div class="mac-workspace">
      <aside class="wide-side" :class="{ 'toolbox-rail': isToolbox }" aria-label="侧边栏">
        <div class="ws-inner">
          <div class="ws-brand">
            <img :src="logoUrl" alt="" class="ws-logo-img" />
            <div class="ws-brand-txt">
              <span class="ws-name">iMrocket</span>
              <span class="ws-sub-row">
                <span class="ws-sub" data-no-i18n>{{ isToolbox ? '高级工具' : (sideCurrent || '尚未选择节点') }}</span>
                <button v-if="!isToolbox && sidePinned" type="button" class="ws-pin-badge" @click="handleSideUnpin" :aria-label="'已锁定节点，点击解除锁定'" :title="'已锁定 ' + sidePinned + '，不会随网速自动切换；点击解除锁定'"><Icon name="shield" :size="11" /><span>已锁定</span></button>
              </span>
            </div>
          </div>
          <div class="ws-scroll">
            <template v-if="!isToolbox">
              <div v-for="g in mainNavGroups" :key="g.cap" class="ws-group">
                <div class="ws-cap">{{ g.cap }}</div>
                <button v-for="it in g.items" :key="it.id" type="button" class="ws-item" :class="{ active: S.page === it.id }" :aria-current="S.page === it.id ? 'page' : undefined" :aria-label="it.label" @click="onMainNav(it.id)">
                  <Icon :name="it.icon" :size="16" /><span class="ws-label">{{ it.label }}</span>
                </button>
              </div>
            </template>
            <template v-else>
              <!-- 配置/订阅与专业工具统一在高级工具箱分组 -->
              <div v-for="g in toolboxGroups" :key="g.cap" class="ws-group">
                <div class="ws-cap">{{ g.cap }}</div>
                <button v-for="it in g.items" :key="it.id" type="button" class="ws-item" :class="{ active: S.page === it.id }" :aria-current="S.page === it.id ? 'page' : undefined" :aria-label="it.label" @click="go(it.id)">
                  <Icon :name="it.icon" :size="16" /><span class="ws-label">{{ it.label }}</span>
                </button>
              </div>
            </template>
          </div>
          <!-- 侧栏底部：工具箱模式下唯一的「回到主窗口」入口（宽屏不再每页重复返回按钮） -->
          <div class="ws-foot">
            <button v-if="isToolbox" type="button" class="ws-back-main" aria-label="返回主窗口" title="关闭工具箱并回到主控制台" @click="closeToolbox">
              <Icon name="chevron-left" :size="14" /><span>主窗口</span>
            </button>
            <span class="ws-kernel-label">{{ sideKernelLabel }}</span>
          </div>
        </div>
      </aside>

      <div class="phone">
        <div class="screen" :class="'page-' + S.page">
          <HomeView v-if="S.page === 'home'" />
          <ConfigView v-else-if="S.page === 'config'" />
          <DataView v-else-if="S.page === 'data'" />
          <InsightsView v-else-if="S.page === 'insights'" />
          <ConnectionsView v-else-if="S.page === 'conns'" />
          <SettingsView v-else-if="S.page === 'settings'" />
          <NodesView v-else-if="S.page === 'nodes'" />
          <RulesView v-else-if="S.page === 'rules'" />
          <SubsView v-else-if="S.page === 'subs'" />
          <DnsView v-else-if="S.page === 'dns'" />
          <LogsView v-else-if="S.page === 'logs'" />
          <GroupsView v-else-if="S.page === 'groups'" />
          <RouteView v-else-if="S.page === 'route'" />
          <ScenesView v-else-if="S.page === 'scenes'" />
          <MitmView v-else-if="S.page === 'mitm'" />
          <NetmonView v-else-if="S.page === 'netmon'" />
          <FlowLedgerView v-else-if="S.page === 'flow'" />
          <RewriteView v-else-if="S.page === 'rewrite'" />
          <HostsView v-else-if="S.page === 'hosts'" />
          <ScriptsView v-else-if="S.page === 'scripts'" />
          <ModulesView v-else-if="S.page === 'modules'" />
          <LicensesView v-else-if="S.page === 'licenses'" />
          <AgentView v-else-if="S.page === 'agent'" />
        </div>
      </div>
    </div>

    <GlobalSearch v-if="S.searchOpen" @close="S.searchOpen = false" />
    <LeakDrillSheet v-if="S.leakDrillOpen" :auto-run="S.leakDrillAuto" @close="S.leakDrillOpen = false" />
    <Transition name="toast" mode="out-in">
      <div v-if="S.toast" :key="S.toastId" class="toast" :class="[S.toastKind, { err: S.toastErr, 'has-action': !!S.toastAction }]"
        role="status" aria-live="polite" @mouseenter="pauseToast" @mouseleave="resumeToast">
        <span class="toast-icon" aria-hidden="true">
          <Icon v-if="S.toastKind === 'loading'" name="refresh" :size="15" class="toast-spin" />
          <Icon v-else-if="S.toastKind === 'error'" name="alert" :size="15" />
          <Icon v-else-if="S.toastKind === 'info'" name="info" :size="15" />
          <Icon v-else name="check" :size="15" />
        </span>
        <span class="toast-text" :title="S.toast">{{ S.toast }}</span>
        <button v-if="S.toastAction" class="toast-action" type="button" :aria-label="S.toastAction.label" @click="runToastAction">{{ S.toastAction.label }}</button>
        <span v-if="S.toastKind !== 'loading' && S.toastDuration > 0" class="toast-progress" aria-hidden="true"
          :style="{ animationDuration: S.toastDuration + 'ms', animationPlayState: S.toastPaused ? 'paused' : 'running' }"></span>
      </div>
    </Transition>
  </div>

  <!-- 紧凑窗口（宽屏关闭）：iOS 式分组列表 + 上滑收缩到左侧主页胶囊的底栏 -->
  <div v-else class="app-shell">
    <div class="mac-titlebar" aria-hidden="true"></div>
    <div class="phone">
      <div v-if="!isWide" class="pull-refresh" :class="{ active: pullRefresh.pulling.value || pullRefresh.refreshing.value }"
        :style="{ height: (pullRefresh.pulling.value || pullRefresh.refreshing.value ? pullRefresh.distance.value : 0) + 'px' }" aria-hidden="true">
        <span class="pull-refresh-inner" :class="{ spin: pullRefresh.refreshing.value }">
          <Icon :name="pullRefresh.refreshing.value ? 'refresh' : 'down'" :size="16" />
        </span>
      </div>
      <div class="screen" :class="'page-' + S.page">
          <HomeView v-if="S.page === 'home'" />
          <ConfigView v-else-if="S.page === 'config'" />
          <DataView v-else-if="S.page === 'data'" />
          <InsightsView v-else-if="S.page === 'insights'" />
          <ConnectionsView v-else-if="S.page === 'conns'" />
          <SettingsView v-else-if="S.page === 'settings'" />
          <NodesView v-else-if="S.page === 'nodes'" />
          <RulesView v-else-if="S.page === 'rules'" />
          <SubsView v-else-if="S.page === 'subs'" />
          <DnsView v-else-if="S.page === 'dns'" />
          <LogsView v-else-if="S.page === 'logs'" />
          <GroupsView v-else-if="S.page === 'groups'" />
          <RouteView v-else-if="S.page === 'route'" />
          <ScenesView v-else-if="S.page === 'scenes'" />
          <MitmView v-else-if="S.page === 'mitm'" />
          <NetmonView v-else-if="S.page === 'netmon'" />
          <FlowLedgerView v-else-if="S.page === 'flow'" />
          <RewriteView v-else-if="S.page === 'rewrite'" />
          <HostsView v-else-if="S.page === 'hosts'" />
          <ScriptsView v-else-if="S.page === 'scripts'" />
          <ModulesView v-else-if="S.page === 'modules'" />
          <LicensesView v-else-if="S.page === 'licenses'" />
          <AgentView v-else-if="S.page === 'agent'" />
      </div>
      <nav class="tabbar" :class="{ collapsed: tabbarCollapsed }" :inert="tabbarCollapsed" :aria-hidden="tabbarCollapsed ? 'true' : undefined" aria-label="底部标签栏">
        <div role="button" tabindex="0" v-kb v-for="t in tabs" :key="t.id" class="tab" :class="{ active: tabbarRoot === t.id }" @click="switchTab(t.id)" :aria-label="t.label">
          <Icon :name="t.icon" :size="22" />
          <span class="tab-label">{{ t.label }}</span>
        </div>
      </nav>
      <Transition name="tab-fab">
        <button v-if="tabbarCollapsed" type="button" class="tabbar-home-fab" :class="{ active: tabbarRoot === 'home' }" @click="expandTabbar" aria-label="展开底部菜单" title="展开底部菜单">
          <Icon name="home" :size="20" />
          <span class="tabbar-home-label">主页</span>
        </button>
      </Transition>
    </div>

    <GlobalSearch v-if="S.searchOpen" @close="S.searchOpen = false" />
    <LeakDrillSheet v-if="S.leakDrillOpen" :auto-run="S.leakDrillAuto" @close="S.leakDrillOpen = false" />
    <Transition name="toast" mode="out-in">
      <div v-if="S.toast" :key="S.toastId" class="toast" :class="[S.toastKind, { err: S.toastErr, 'has-action': !!S.toastAction }]"
        role="status" aria-live="polite" @mouseenter="pauseToast" @mouseleave="resumeToast">
        <span class="toast-icon" aria-hidden="true">
          <Icon v-if="S.toastKind === 'loading'" name="refresh" :size="15" class="toast-spin" />
          <Icon v-else-if="S.toastKind === 'error'" name="alert" :size="15" />
          <Icon v-else-if="S.toastKind === 'info'" name="info" :size="15" />
          <Icon v-else name="check" :size="15" />
        </span>
        <span class="toast-text" :title="S.toast">{{ S.toast }}</span>
        <button v-if="S.toastAction" class="toast-action" type="button" :aria-label="S.toastAction.label" @click="runToastAction">{{ S.toastAction.label }}</button>
        <span v-if="S.toastKind !== 'loading' && S.toastDuration > 0" class="toast-progress" aria-hidden="true"
          :style="{ animationDuration: S.toastDuration + 'ms', animationPlayState: S.toastPaused ? 'paused' : 'running' }"></span>
      </div>
    </Transition>
  </div>
</template>
