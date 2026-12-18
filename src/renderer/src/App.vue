<script setup lang="ts">
import { onMounted, onBeforeUnmount, watch, nextTick, defineAsyncComponent } from 'vue'
import { S, loadSettings, loadCore, loadProxies, loadSubs, switchTab, go, toast, testAll, recordTrafficHistory } from './state'
import Icon from './components/Icon.vue'
import GlobalSearch from './components/GlobalSearch.vue'
import { installUiLifecycle } from './modal'
import { applyLanguage } from './i18n'
import HomeView from './views/HomeView.vue'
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
const RouteView = defineAsyncComponent(() => import('./views/RouteView.vue'))
const ScenesView = defineAsyncComponent(() => import('./views/ScenesView.vue'))
const MitmView = defineAsyncComponent(() => import('./views/MitmView.vue'))
const RewriteView = defineAsyncComponent(() => import('./views/RewriteView.vue'))
const HostsView = defineAsyncComponent(() => import('./views/HostsView.vue'))
const ScriptsView = defineAsyncComponent(() => import('./views/ScriptsView.vue'))
const ModulesView = defineAsyncComponent(() => import('./views/ModulesView.vue'))
const LicensesView = defineAsyncComponent(() => import('./views/LicensesView.vue'))

const tabs = [
  { id: 'home', label: '首页', icon: 'home' },
  { id: 'config', label: '配置', icon: 'folder' },
  { id: 'data', label: '数据', icon: 'activity' },
  { id: 'settings', label: '设置', icon: 'gear' }
]

// 二级页高亮所属 Tab（按页面归属固定，不随跳转来源变化）
const rootOf: Record<string, string> = {
  nodes: 'home', subs: 'settings', rules: 'config', conns: 'data', logs: 'data',
  dns: 'config', groups: 'config', route: 'home', scenes: 'home', mitm: 'data', rewrite: 'data', hosts: 'data', scripts: 'data', modules: 'data', licenses: 'settings'
}

// 主题：固定跟随系统（用户要求浅深自动适配，不提供手动切换与自定义配色）
watch(
  () => (S.settings as any)?.lang,
  (v) => { applyLanguage(v === 'en' ? 'en' : 'zh') },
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
let disposeUi: (() => void) | null = null

/** 每个页面记住自己的滚动位置：切 Tab 从顶部开始，返回上一级恢复原位置 */
const scrollByPage: Record<string, number> = {}
watch(
  () => S.page,
  async (to, from) => {
    const cur = document.querySelector('.screen') as HTMLElement | null
    if (!cur) return
    if (from) scrollByPage[from] = cur.scrollTop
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
  }
)

/** 机身等比缩放：窗口装不下 424×896 时整体缩小，保证 iPhone 机身始终完整可见 */

onMounted(async () => {
  disposeUi = installUiLifecycle()
  await Promise.all([loadSettings(), loadCore(), loadProxies(), loadSubs()])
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
  histTimer = setInterval(() => recordTrafficHistory(S.traffic.up, S.traffic.down), 1000)

  // 资源护栏：mihomo 每秒推送一次流量/连接/日志。
  // 直接逐条写响应式状态会让 Vue 每秒重算整棵依赖树 —— 改为节流 + 批量合并。
  let pendingTraffic: any = null
  let pendingConns: any = null
  const logBuffer: any[] = []
  let flushTimer: any = null

  function flush() {
    flushTimer = null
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
    if (flushTimer) return
    flushTimer = setTimeout(flush, 500)
  }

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
  offs.push(window.api.onNavigate((p: string) => { switchTab(p) }))
  // 状态栏「一键添加节点」：切到订阅页并聚焦导入框，避免用户再找入口
  offs.push(window.api.onAddNode(() => {
    switchTab('subs')
    setTimeout(() => {
      const el = document.querySelector('[aria-label="订阅或节点导入内容"]') as HTMLTextAreaElement | null
      if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.focus() }
    }, 180)
  }))
  offs.push(window.api.onSysProxy((on) => { S.settings.sysProxyOn = on }))
  // 托盘 / 主进程切换 TUN 后同步设置页与首页，避免状态栏与主界面各说各话
  offs.push(window.api.onTun((tun) => { if (S.settings && tun) S.settings.tun = tun; if (tun?.enable) S.settings.sysProxyOn = false; void loadCore() }))
  // 托盘 / URL Scheme / 场景切换节点后，主窗口重新拉取代理列表，首页当前节点与延迟立即联动
  offs.push(window.api.onProxiesChanged(() => { void loadProxies() }))
  offs.push(window.api.onCoreRunning((running: boolean) => {
    void loadCore().then(() => { if (running) return loadProxies() }).catch(() => {})
  }))
  offs.push(window.api.onSubsUpdated(() => { void loadSubs(); void loadProxies() }))
  // URL Scheme（shadowrocket:// / sub://）唤起：节点/订阅导入、连通性测试由渲染层执行，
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
  poll = setInterval(async () => {
    try {
      const c = await window.api.coreStatus()
      if (c.running !== S.core?.running || c.pid !== S.core?.pid) {
        S.core = c
        if (c.running) await loadProxies()
      }
    } catch {}
  }, 2000)
})

onBeforeUnmount(() => { offs.forEach((f) => f()); if (poll) clearInterval(poll); if (histTimer) clearInterval(histTimer); if (disposeUi) disposeUi() })
</script>

<template>
  <div class="app-shell" :class="{ wide: !!(S.settings as any)?.wideLayout }">
    <div class="mac-titlebar" aria-hidden="true"></div>
    <div class="phone">
      <div class="screen">
        <HomeView v-if="S.page === 'home'" />
        <ConfigView v-else-if="S.page === 'config'" />
        <DataView v-else-if="S.page === 'data'" />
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
        <RewriteView v-else-if="S.page === 'rewrite'" />
        <HostsView v-else-if="S.page === 'hosts'" />
        <ScriptsView v-else-if="S.page === 'scripts'" />
        <ModulesView v-else-if="S.page === 'modules'" />
        <LicensesView v-else-if="S.page === 'licenses'" />
      </div>

      <div class="tabbar">
        <div role="button" tabindex="0" v-kb v-for="t in tabs" :key="t.id" class="tab" :class="{ active: (rootOf[S.page] || S.page) === t.id }" @click="switchTab(t.id)" :aria-label="t.label">
          <Icon :name="t.icon" :size="24" />
          <span class="tab-label">{{ t.label }}</span>
        </div>
      </div>

    </div>

    <GlobalSearch v-if="S.searchOpen" @close="S.searchOpen = false" />
    <div v-if="S.toast" class="toast" :class="{ err: S.toastErr }">{{ S.toast }}</div>
  </div>
</template>
