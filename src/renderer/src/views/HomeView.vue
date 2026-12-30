<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { S, toggleConnect, loadProxies, loadSubs, loadProxyStatus, takeoverSysProxy, toast, delayClass, delayText, testAll, go, sortNodes, setSortMode, fmtBytes, fmtSpeed, trafficHistory, TRAFFIC_HISTORY_POINTS, getProxyConflict, pinnedNode, selectNode, unpinNode } from '../state'
import Icon from '../components/Icon.vue'
import NavBar from '../components/NavBar.vue'
import AppSheet from '../components/AppSheet.vue'
import logoUrl from '../assets/logo.png'
import ConfirmSheet from '../components/ConfirmSheet.vue'

// ---- iOS / Instagram 式左滑快捷操作（首页节点行：测速 / 复制链接） ----
const homeSwipeOpen = ref<string>('')
let hsStartX = 0
let hsStartY = 0
let hsTracking = false
let hsDelta = 0
let hsAxis = false
let hsSwiped = false
function hsDown(e: PointerEvent) {
  if (e.pointerType === 'mouse' && e.button !== 0) return
  hsStartX = e.clientX; hsStartY = e.clientY; hsDelta = 0; hsAxis = false; hsTracking = true
}
function hsMove(e: PointerEvent, name: string) {
  if (!hsTracking) return
  const dx = e.clientX - hsStartX
  const dy = e.clientY - hsStartY
  if (!hsAxis) {
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
    hsAxis = true
    if (Math.abs(dy) > Math.abs(dx)) { hsTracking = false; return }
  }
  hsDelta = dx < 0 ? Math.max(-96, dx) : Math.min(0, dx)
  if (hsDelta < -24) homeSwipeOpen.value = name
  else if (homeSwipeOpen.value === name && hsDelta > -8) homeSwipeOpen.value = ''
}
function hsUp(name: string) {
  if (!hsTracking) return
  hsTracking = false
  if (hsDelta <= -40) { homeSwipeOpen.value = name; hsSwiped = true }
  else if (homeSwipeOpen.value === name) homeSwipeOpen.value = ''
  hsDelta = 0; hsAxis = false
}
function hsCancel() { hsTracking = false; hsDelta = 0; hsAxis = false }
async function hsCopy(name: string) {
  homeSwipeOpen.value = ''
  try {
    const r = await window.api.shareNode(name)
    if (!r?.ok) { toast(r?.message || '该节点不支持分享', true); return }
    await navigator.clipboard.writeText(r.uri)
    toast('已复制节点链接')
  } catch (e: any) { toast('复制失败：' + (e.message || e), true) }
}
function hsTest(name: string) { homeSwipeOpen.value = ''; void singleTest(name) }
function hsRowClick(name: string) {
  // 刚滑完浏览器还会补发一次 click：吞掉它，保持滑开状态（iOS 同款）
  if (hsSwiped) { hsSwiped = false; return }
  if (homeSwipeOpen.value) { homeSwipeOpen.value = ''; return }
  void pickNode(name)
}

const running = computed(() => !!S.core?.running)
const pinName = computed(() => pinnedNode())
const currentGate = computed(() => {
  const p = S.proxies?.proxies || {}
  const g = p['PROXY']
  if (!g) return '—'
  if (g.now === 'AUTO' || g.now === '低延迟优选') return p[g.now]?.now || g.now
  return g.now
})
const routeLabel = computed(() => ({ rule: '配置', global: '代理', direct: '直连', scene: '场景' } as any)[S.settings?.mode] || '配置')
const isWide = computed(() => !!(S.settings as any)?.wideLayout)
const currentNodeInfo = computed(() => (S.proxies?.proxies || {})[currentGate.value] || null)
const currentDelayText = computed(() => {
  const name = currentGate.value
  if (!name || name === '—') return '未选择'
  const v = delayOf(name)
  return v || '未测'
})
const allNodeList = computed(() => {
  const all = (S.proxies?.proxies || {}) as any
  const g = all['PROXY']
  if (!g || !Array.isArray(g.all)) return []
  return g.all.filter((n: string) => !all[n]?.all).map((n: string) => all[n]).filter(Boolean)
})
const nodeCount = computed(() => allNodeList.value.length)
const availableCount = computed(() => {
  const all = (S.proxies?.proxies || {}) as any
  let ok = 0
  for (const n of allNodeList.value) {
    const v = S.delays[n.name]
    if (typeof v === 'number') { ok++; continue }
    if (v === undefined) {
      const h = all[n.name]?.history
      const d = Array.isArray(h) && h.length ? h[h.length - 1]?.delay : undefined
      if (typeof d === 'number' && d > 0) ok++
    }
  }
  return ok
})
const proxyConflict = computed(() => getProxyConflict())
const proxyStateText = computed(() => {
  if (!running.value) return '连接后自动接管网络'
  if (S.settings?.tun?.enable) return '虚拟网卡模式已接管全部流量'
  if (!S.subs.length) return '添加订阅后自动接管网络'
  if (!nodeCount.value && S.proxies) return '添加可用节点后自动接管网络'
  if (S.proxyStatus?.ownActive) return '系统代理已生效 · 127.0.0.1:' + (S.proxyStatus?.port || S.settings?.mixedPort || 7897)
  if (proxyConflict.value) return proxyConflict.value.tun ? '检测到其他 VPN / TUN 正在接管网络' : '系统代理被 ' + proxyConflict.value.server + ':' + proxyConflict.value.port + ' 占用'
  if ((S.settings?.sysProxyMode || 'auto') !== 'auto') return '系统代理未开启（保持系统原设置）'
  return '正在应用系统代理…'
})
const proxyStateOn = computed(() => !!((running.value && (S.settings?.tun?.enable || S.proxyStatus?.ownActive))))
const proxyPillText = computed(() => {
  if (S.settings?.tun?.enable) return 'TUN 接管'
  if (proxyStateOn.value) return '系统代理'
  if (!S.subs.length && running.value) return '待配置'
  if (proxyConflict.value) return '待接管'
  return '未接管'
})
function sparkPoints(arr: number[]): string {
  const tail = arr.slice(-TRAFFIC_HISTORY_POINTS)
  const padded: number[] = [...new Array(Math.max(0, TRAFFIC_HISTORY_POINTS - tail.length)).fill(0), ...tail]
  const max = Math.max(2048, ...padded)
  const w = 280, h = 64, step = w / Math.max(1, padded.length - 1)
  return padded.map((v, i) => (i * step).toFixed(1) + ',' + (h - 2 - Math.sqrt(v / max) * (h - 9)).toFixed(1)).join(' ')
}
const downSpark = computed(() => sparkPoints(trafficHistory.down))
const upSpark = computed(() => sparkPoints(trafficHistory.up))
const hasLiveFlow = computed(() => Math.max(0, ...trafficHistory.up, ...trafficHistory.down) > 0)
const recentConns = computed(() => (S.conns || []).slice(0, 4))
function connHost(c: any): string {
  return (c?.metadata?.host || c?.metadata?.destinationIP || '未知目标') + (c?.metadata?.destinationPort ? ':' + c.metadata.destinationPort : '')
}
function connMeta(c: any): string {
  const chain = Array.isArray(c?.chains) && c.chains.length ? c.chains.join(' ← ') : ''
  const rule = [c?.rule, c?.rulePayload].filter(Boolean).join(' ')
  return [chain, rule].filter(Boolean).join(' · ') || '直连 / 规则匹配'
}
function cleanLog(l: any): { level: string; text: string } {
  const raw = String(l?.payload || l || '')
  const m = raw.match(/^time="[^"]*"\s+level=(\w+)\s+msg=(.*)$/)
  let text = m ? m[2] : raw
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1)
  return { level: m ? m[1] : (l?.type || 'info'), text: text.slice(0, 140) }
}
const recentLogs = computed(() => S.logs.slice(-5).reverse().map(cleanLog))
const topSubs = computed(() => S.subs.slice(0, 4))
function subUsedPct(s: any): number {
  const u = s?.usage
  if (!u || !(Number(u.total) > 0)) return 0
  const used = (Number(u.upload) || 0) + (Number(u.download) || 0)
  return Math.max(0, Math.min(100, (used / Number(u.total)) * 100))
}
function subUsageShort(s: any): string {
  const u = s?.usage
  if (!u) return ''
  const used = (Number(u.upload) || 0) + (Number(u.download) || 0)
  return Number(u.total) > 0 ? fmtBytes(used) + ' / ' + fmtBytes(Number(u.total)) : '已用 ' + fmtBytes(used)
}
const soak = ref<any>(null)
let soakTimer: ReturnType<typeof setInterval> | null = null
async function loadSoak() {
  try { const v = await window.api.soakStats(); if (v) soak.value = v } catch { /* 长稳数据拿不到不影响首页 */ }
}
const coreStartedText = computed(() => {
  const t = Number(S.core?.startedAt || 0)
  if (!t) return '—'
  const d = new Date(t)
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
})
const dnsModeText = computed(() => String(S.settings?.dns?.enhancedMode || 'fake-ip'))
async function doTakeover() { await takeoverSysProxy() }

const expanded = ref<Record<string, boolean>>({})
const subNodes = ref<Record<string, any[]>>({})
const testing = ref(false)
const ctBusy = ref(false)
const ctPressed = ref(false)
const refreshing = ref(false)
const testingNode = ref('')
const detail = ref<any | null>(null)
const subMenu = ref<any | null>(null)
const confirmRemoveSub = ref<any | null>(null)
const showMore = ref(false)

async function reloadHome() {
  try {
    await loadProxies()
    subNodes.value = await window.api.subNodes()
    toast('已刷新')
  } catch { toast('刷新失败', true) }
}

// 窗口化渲染：300 节点一次性全渲染会吃掉 100MB+ 内存，只渲染视口附近的
const NODE_WINDOW = 40
const nodeLimit = ref<Record<string, number>>({})

function visibleNodes(subId: string): any[] {
  const all = sortNodes(subNodes.value[subId] || [])
  const lim = nodeLimit.value[subId] || NODE_WINDOW
  return all.slice(0, lim)
}

function loadMoreNodes(subId: string, total: number) {
  const cur = nodeLimit.value[subId] || NODE_WINDOW
  if (cur >= total) return
  nodeLimit.value = { ...nodeLimit.value, [subId]: Math.min(cur + NODE_WINDOW, total) }
}
const detailDelay = ref<string>('')

let autoExpandedFirst = false
function autoExpandFirstForDesktop() {
  if (!isWide.value || autoExpandedFirst || Object.values(expanded.value).some(Boolean) || !S.subs.length) return
  autoExpandedFirst = true
  expanded.value[S.subs[0].id] = true
}
watch(() => [isWide.value, S.subs.length], () => autoExpandFirstForDesktop())
onMounted(async () => {
  try { subNodes.value = await window.api.subNodes() } catch {}
  autoExpandFirstForDesktop()
  void loadSoak()
  soakTimer = setInterval(() => { if (!document.hidden) void loadSoak() }, 30000)
})
onBeforeUnmount(() => { if (soakTimer) { clearInterval(soakTimer); soakTimer = null } })

async function toggleExpand(id: string) {
  expanded.value[id] = !expanded.value[id]
  if (expanded.value[id]) {
    try { subNodes.value = await window.api.subNodes() } catch {}
    await loadProxies()
  }
}

// 从节点名推断国旗（节点行左侧显示国旗）
const FLAG_MAP: [RegExp, string][] = [
  [/日本|东京|大阪|JP\b/i, '🇯🇵'], [/韩国|首尔|春川|KR\b/i, '🇰🇷'],
  [/新加坡|狮城|SG\b/i, '🇸🇬'], [/美国|洛杉矶|硅谷|纽约|达拉斯|US\b|USA/i, '🇺🇸'],
  [/英国|伦敦|UK\b|GB/i, '🇬🇧'], [/德国|法兰克福|DE\b/i, '🇩🇪'],
  [/法国|巴黎|FR\b/i, '🇫🇷'], [/荷兰|阿姆斯特丹|NL\b/i, '🇳🇱'],
  [/加拿大|多伦多|温哥华|CA\b/i, '🇨🇦'], [/澳大利亚|悉尼|墨尔本|AU\b/i, '🇦🇺'],
  [/俄罗斯|莫斯科|RU\b/i, '🇷🇺'], [/印度|孟买|IN\b/i, '🇮🇳'],
  [/土耳其|伊斯坦布尔|TR\b/i, '🇹🇷'], [/意大利|米兰|IT\b/i, '🇮🇹'],
  [/西班牙|马德里|ES\b/i, '🇪🇸'], [/瑞士|苏黎世|CH\b/i, '🇨🇭'],
  [/瑞典|斯德哥尔摩|SE\b/i, '🇸🇪'], [/芬兰|赫尔辛基|FI\b/i, '🇫🇮'],
  [/以色列|IL\b/i, '🇮🇱'], [/爱沙尼亚|EE\b/i, '🇪🇪'],
  [/拉脱维亚|LV\b/i, '🇱🇻'], [/立陶宛|LT\b/i, '🇱🇹'],
  [/乌克兰|基辅|UA\b/i, '🇺🇦'], [/波兰|华沙|PL\b/i, '🇵🇱'],
  [/爱尔兰|都柏林|IE\b/i, '🇮🇪'], [/巴西|圣保罗|BR\b/i, '🇧🇷'],
  [/阿根廷|AR\b/i, '🇦🇷'], [/墨西哥|MX\b/i, '🇲🇽'],
  [/南非|ZA\b/i, '🇿🇦'], [/埃及|EG\b/i, '🇪🇬'],
  [/新西兰|NZ\b/i, '🇳🇿'], [/台湾|台北|TW\b/i, '🇨🇳'],
  [/香港|HK\b/i, '🇭🇰'], [/澳门|MO\b/i, '🇲🇴'],
  [/泰国|曼谷|TH\b/i, '🇹🇭'], [/马来西亚|吉隆坡|MY\b/i, '🇲🇾'],
  [/越南|VN\b/i, '🇻🇳'], [/菲律宾|PH\b/i, '🇵🇭'],
  [/印尼|Jakarta|ID\b/i, '🇮🇩'], [/柬埔寨|KH\b/i, '🇰🇭']
]

function flagOf(name: string): string {
  const n = String(name || '')
  // 名字里已有 emoji 国旗直接用
  const m = n.match(/[\u{1F1E6}-\u{1F1FF}]{2}/u)
  if (m) return m[0]
  for (const [re, f] of FLAG_MAP) if (re.test(n)) return f
  return '🌐'
}

const TYPE_LABEL: Record<string, string> = {
  ss: 'SHADOWSOCKS', vless: 'VLESS', vmess: 'VMESS', trojan: 'TROJAN',
  hysteria2: 'HYSTERIA2', snell: 'SNELL', http: 'HTTP', socks5: 'SOCKS5'
}

// 节点元信息格式：TYPE / [flow 优先, 否则 network] / UDP
function protoLine(n: any): string {
  const t = TYPE_LABEL[String(n.type || '').toLowerCase()] || String(n.type || '').toUpperCase()
  const flow = String(n.flow || '').toLowerCase()
  let mid = ''
  if (flow) mid = flow.toUpperCase().replace(/-/g, '-')
  else {
    const net = String(n.network || '').toLowerCase()
    if (net && net !== 'tcp') mid = net.toUpperCase()
  }
  return [t, mid, n.udp !== false ? 'UDP' : ''].filter(Boolean).join(' / ')
}

function delayOf(name: string): string {
  if (S.delays[name] === 'timeout') return '超时'
  if (S.delays[name] === undefined) {
    // 从 /proxies 历史里读一次已有延迟
    const p = S.proxies?.proxies?.[name]
    const h = p?.history
    if (Array.isArray(h) && h.length) {
      const d = h[h.length - 1]?.delay
      if (typeof d === 'number' && d > 0) return d + ' ms'
    }
    return ''
  }
  return delayText(name)
}

function isTimeout(name: string): boolean { return S.delays[name] === 'timeout' }

function delayCls(name: string): string {
  if (isTimeout(name)) return 'slow'
  if (S.delays[name] !== undefined) return delayClass(name)
  const p = S.proxies?.proxies?.[name]
  const h = p?.history
  const d = Array.isArray(h) && h.length ? h[h.length - 1]?.delay : undefined
  if (typeof d === 'number' && d > 0) return d <= 200 ? 'fast' : d <= 500 ? 'mid' : 'slow'
  return 'none'
}

async function testSub(id: string) {
  const nodes = subNodes.value[id] || []
  if (!nodes.length) return
  testing.value = true
  let ok = 0
  // 订阅节点通常很多：分批 16 并发测速，避免瞬间打满句柄/网络
  for (let i = 0; i < nodes.length; i += 16) {
    const batch = nodes.slice(i, i + 16)
    await Promise.all(batch.map(async (n: any) => {
      try {
        const r = await window.api.testDelay(n.name)
        if (typeof r?.delay === 'number') { S.delays[n.name] = r.delay; ok++ }
        else S.delays[n.name] = 'timeout'
      } catch { S.delays[n.name] = 'timeout' }
    }))
  }
  if (S.sortMode !== 'name') await setSortMode('delay')
  toast('测试完成：' + ok + '/' + nodes.length + ' 可用' + (S.sortMode === 'delay' ? '，已按延迟排序' : ''))
  testing.value = false
}

async function refreshSub(id: string) {
  testing.value = true
  try { await window.api.refreshSub(id); await loadSubs(); subNodes.value = await window.api.subNodes(); await loadProxies(); toast('订阅已更新') }
  catch (e: any) { toast('更新失败：' + (e.message || e), true) }
  testing.value = false
}

// 首页灰带刷新按钮：更新全部订阅（秒表测速复用 state.testAll）
async function refreshAll() {
  if (testing.value || refreshing.value) return
  testing.value = true
  refreshing.value = true
  try {
    const r = await window.api.updateAllSubs()
    await loadSubs(); subNodes.value = await window.api.subNodes(); await loadProxies()
    const ok = Number(r?.ok) || 0
    const fail = Number(r?.fail) || 0
    if (fail > 0) {
      const first = Array.isArray(r?.failures) && r.failures.length ? r.failures[0] : null
      const why = first ? '（' + first.name + '：' + first.error + '）' : ''
      toast('订阅更新：成功 ' + ok + ' 个，失败 ' + fail + ' 个' + why, true)
    } else if (!ok) toast('没有可更新的远程订阅')
    else toast('订阅已更新：成功 ' + ok + ' 个')
  } catch (e: any) { toast('更新失败：' + (e.message || e), true) }
  finally { testing.value = false; refreshing.value = false }
}

async function connectivityTest() {
  if (ctBusy.value) return
  if (testing.value) { toast('正在执行其他测试，请稍候'); return }
  ctBusy.value = true
  testing.value = true
  try {
    await loadProxies()
    const g = S.proxies?.proxies?.['PROXY']
    const all = S.proxies?.proxies || {}
    const nodes = (g?.all || []).filter((n: string) => !all[n]?.all).map((n: string) => all[n])
    if (!nodes.length) { toast('还没有节点，请先添加节点', true); return }
    let ok = 0, fail = 0
    for (let i = 0; i < nodes.length; i += 16) {
      const batch = nodes.slice(i, i + 16)
      await Promise.all(batch.map(async (n: any) => {
        try {
          const r = await window.api.testDelay(n.name)
          if (typeof r?.delay === 'number') { S.delays[n.name] = r.delay; ok++ }
          else { S.delays[n.name] = 'timeout'; fail++ }
        } catch { S.delays[n.name] = 'timeout'; fail++ }
      }))
    }
    if (S.sortMode !== 'name') await setSortMode('delay')
    toast('连通性测试：' + ok + ' 个可用，' + fail + ' 个超时' + (S.sortMode === 'delay' ? '，已按延迟排序' : ''))
  } catch { toast('测试失败', true) }
  finally { testing.value = false; ctBusy.value = false; ctPressed.value = false }
}

async function singleTest(name: string) {
  testingNode.value = name
  try {
    const r = await window.api.testDelay(name)
    if (typeof r?.delay === 'number') S.delays[name] = r.delay
    else S.delays[name] = 'timeout'
  } catch { S.delays[name] = 'timeout' }
  testingNode.value = ''
}

async function openDetail(n: any) {
  detail.value = n
  detailDelay.value = delayOf(n.name)
}

function closeDetail() { detail.value = null }

async function copyDetail(text: string) {
  try { await navigator.clipboard.writeText(text); toast('已复制') } catch { toast('复制失败', true) }
}

async function copySubUrl(s: any) {
  try { await navigator.clipboard.writeText(s.url || ''); toast('已复制订阅链接') } catch { toast('复制失败', true) }
}

async function removeSub(id: string) {
  try { await window.api.removeSub(id); await loadSubs(); await loadProxies(); subNodes.value = await window.api.subNodes(); toast('已删除订阅') }
  catch (e: any) { toast('删除失败：' + (e.message || e), true) }
}

async function pickNode(name: string) {
  await selectNode(name)
}
async function handleUnpin() {
  await unpinNode()
}

const shareUri = ref('')
const shareName = ref('')

async function shareNode(name: string) {
  try {
    const r = await window.api.shareNode(name)
    if (!r?.ok) { toast(r?.message || '该节点不支持分享', true); return }
    shareUri.value = r.uri
    shareName.value = r.name || name
    // 剪贴板可用就直接复制；不可用（如窗口失焦）则弹文本框让用户手动复制
    try {
      await navigator.clipboard.writeText(r.uri)
      toast('分享链接已复制')
      shareUri.value = ''
    } catch {
      // 降级：展示可选择的链接文本
    }
  } catch (e: any) { toast('分享失败：' + (e.message || e), true) }
}

function closeShare() { shareUri.value = '' }

async function copyShare() {
  try { await navigator.clipboard.writeText(shareUri.value); toast('已复制'); closeShare() }
  catch { toast('复制失败，请手动选择文本', true) }
}

function fmtSubTime(t: any): string {
  if (!t) return ''
  const d = new Date(t)
  if (isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
}

/** 空状态直达：订阅页是异步视图，用共享 intent 确保挂载后执行动作，不用定时器赌加载速度 */
function goAddSub() {
  S.subsIntent = 'add'
  go('subs')
}

/** 左上角扫码：跳到订阅页并自动打开二维码图片选择 */
function openScan() {
  S.subsIntent = 'scan'
  go('subs')
}

async function toggleConnection() { await toggleConnect() }
</script>

<template>
  <NavBar :back="false">
    <template #left>
      <button class="nav-iconbtn" @click="openScan" aria-label="扫码导入" title="扫码导入订阅或节点"><Icon name="scan" :size="22" /></button>
    </template>
    <template #center><div class="nav-title">iMrocket</div></template>
    <template #right>
      <button class="nav-iconbtn" @click="goAddSub" aria-label="添加订阅或节点" title="添加订阅或节点"><Icon name="plus" :size="23" /></button>
    </template>
  </NavBar>

  <div class="home-layout" :class="{ wide: isWide }">
    <div class="home-main">
      <!-- ===== 顶部状态卡：未连接 / 全局路由 / 连通性测试 ===== -->
      <div class="sr-top-card">
        <div class="sr-top-row">
          <img :src="logoUrl" alt="" class="sr-logo-hero" />
          <div class="sr-top-name">{{ running ? (S.subs.length ? '已连接' : '已就绪') : '未连接' }}</div>
          <span v-if="running && currentGate && currentGate !== '—'" class="sr-top-sub">{{ currentGate }}</span>
          <button v-if="running && currentGate && currentGate !== '—' && pinName" type="button" class="sr-pin-badge" @click.stop="handleUnpin" :aria-label="'已锁定节点 IP，点击解除锁定'" :title="'已锁定 ' + pinName + '，不会随网速自动切换；点击解除锁定'">
            <Icon name="shield" :size="12" /><span>已锁定</span>
          </button>
          <button class="sr-switch" :class="{ on: running }" @click.stop="toggleConnection" :aria-label="running ? '断开连接' : '连接'" :title="running ? '点击断开连接' : '点击开始连接'"></button>
        </div>
        <div role="button" tabindex="0" v-kb class="sr-top-row" @click="go('route')" aria-label="全局路由">
          <Icon name="compass" :size="20" class="sr-ic" />
          <span class="sr-top-label">全局路由</span>
          <span class="sr-top-val">{{ routeLabel }}</span>
          <Icon name="chevron-right" :size="14" class="sr-arrow" />
        </div>
        <div role="button" tabindex="0" v-kb class="sr-top-row ct-row" :class="{ pressed: ctPressed, busy: ctBusy }"
          @pointerdown="ctPressed = true" @pointerup="ctPressed = false" @pointerleave="ctPressed = false" @pointercancel="ctPressed = false"
          @click="connectivityTest" aria-label="连通性测试">
          <Icon name="gauge" :size="20" class="sr-ic" />
          <span class="sr-top-label">{{ ctBusy ? '正在测试…' : '连通性测试' }}</span>
          <span v-if="ctBusy" class="sr-ct-badge">测试中</span>
          <span class="sr-ct-icons" :class="{ testing: ctBusy || testing }">
            <span class="sr-ct-tower"><Icon name="tower" :size="20" /></span>
            <span class="sr-ct-target"><Icon name="target" :size="20" /></span>
          </span>
        </div>
      </div>

      <!-- 被其他代理/VPN 占用时的温和提示（不报错、不弹窗；系统代理可一键接管，退出自动恢复） -->
      <div v-if="proxyConflict" class="proxy-note" role="status">
        <div class="proxy-note-ico"><Icon name="info" :size="18" /></div>
        <div v-if="proxyConflict.tun" class="proxy-note-main">
          <div class="proxy-note-title">其他 VPN / TUN 正在接管系统网络</div>
          <div class="proxy-note-sub">iMrocket已就绪，但不会叠加接管以免断网。请先关闭其他 VPN 的 TUN 模式，再点击右侧重新检测。</div>
        </div>
        <div v-else class="proxy-note-main">
          <div class="proxy-note-title">系统代理正被其他软件使用</div>
          <div class="proxy-note-sub">{{ proxyConflict.service }} · {{ proxyConflict.server }}:{{ proxyConflict.port }}，iMrocket暂未接管。点击右侧按钮可立即切换，退出时自动恢复原设置。</div>
        </div>
        <button v-if="proxyConflict.tun" class="proxy-note-btn" @click="loadProxyStatus" aria-label="重新检测">重新检测</button>
        <button v-else class="proxy-note-btn" :disabled="S.proxyBusy" @click="doTakeover" aria-label="接管系统代理">{{ S.proxyBusy ? '接管中…' : '接管系统代理' }}</button>
      </div>

      <!-- ===== 灰带工具区（右对齐：测速 / 更新订阅 / 更多）；没有订阅时无测试/更新目标，直接隐藏 ===== -->
      <div class="home-tools" v-if="S.subs.length">
        <span class="home-tools-cap">快捷操作</span>
        <button class="home-tool" :disabled="testing || S.testingAll" @click="testAll" aria-label="测试全部节点延迟" title="测速：测试全部节点延迟"><Icon name="timer" :size="22" /></button>
        <button class="home-tool" :class="{ spin: refreshing }" :disabled="testing || refreshing" @click="refreshAll" aria-label="更新全部订阅" title="更新全部订阅"><Icon name="refresh" :size="20" /></button>
        <button class="home-tool" @click="showMore = true" aria-label="更多操作" title="更多：排序 / 刷新 / 全部测速"><Icon name="ellipsis" :size="22" /></button>
      </div>

      <!-- ===== 服务器分组：所有订阅 + 节点在同一个分组列表里 ===== -->
      <div class="section" v-if="S.subs.length">
        <div class="srv-header">
          <span class="srv-title">服务器</span>
          <div class="home-sort" role="tablist" aria-label="节点排序">
            <button :class="{ active: S.sortMode === 'default' }" @click="setSortMode('default')" aria-label="默认排序">默认</button>
            <button :class="{ active: S.sortMode === 'delay' }" @click="setSortMode('delay')" aria-label="按延迟排序">延迟</button>
            <button :class="{ active: S.sortMode === 'name' }" @click="setSortMode('name')" aria-label="按名称排序">名称</button>
          </div>
          <button class="cg-iconbtn" @click="showMore = true" aria-label="排序与更多" title="排序与更多"><Icon name="ellipsis" :size="18" /></button>
        </div>
        <div class="group">
          <template v-for="s in S.subs" :key="s.id">
            <div class="row sub-head-row" @contextmenu.prevent="subMenu = subMenu?.id === s.id ? null : s">
              <button class="sub-expand" :class="{ open: expanded[s.id] }" @click="toggleExpand(s.id)" aria-label="展开或折叠订阅节点" :title="expanded[s.id] ? '收起订阅节点' : '展开订阅节点'">
                <span class="rot"><Icon name="chevron-right" :size="16" /></span>
              </button>
              <div role="button" tabindex="0" v-kb class="sub-head-main" @click="toggleExpand(s.id)" aria-label="展开订阅">
                <div class="sub-head-name" data-no-i18n>{{ s.name }}</div>
                <div class="sub-head-time">{{ fmtSubTime(s.updatedAt) }}</div>
              </div>
              <button class="row-act" @click.stop="refreshSub(s.id)" aria-label="刷新订阅" title="更新该订阅"><Icon name="refresh" :size="17" /></button>
              <button class="row-act" @click.stop="subMenu = subMenu?.id === s.id ? null : s" aria-label="订阅详情" title="订阅详情与操作"><Icon name="info" :size="18" /></button>
            </div>

            <template v-if="expanded[s.id]">
              <div v-for="n in visibleNodes(s.id)" :key="n.name" class="node-swipe-wrap home-swipe" :class="{ open: homeSwipeOpen === n.name }">
                <div class="node-swipe-actions" aria-hidden="true">
                  <button type="button" class="node-swipe-btn test" @click.stop="hsTest(n.name)" :aria-label="'测速 ' + n.name"><Icon name="gauge" :size="16" />测速</button>
                  <button type="button" class="node-swipe-btn copy" @click.stop="hsCopy(n.name)" :aria-label="'复制链接 ' + n.name"><Icon name="link" :size="16" />链接</button>
                </div>
                <div role="button" tabindex="0" type="button" class="row node-item" :class="{ active: currentGate === n.name, swiping: homeSwipeOpen === n.name }" @click="hsRowClick(n.name)" @keydown.enter.prevent="pickNode(n.name)" @keydown.space.prevent="pickNode(n.name)" aria-label="连接节点"
                  @pointerdown="hsDown" @pointermove="hsMove($event, n.name)" @pointerup="hsUp(n.name)" @pointercancel="hsCancel">
                  <span v-if="currentGate === n.name" class="node-sel"></span>
                  <span class="node-item-flag">{{ flagOf(n.name) }}</span>
                  <div class="node-item-main">
                    <div class="node-item-name" data-no-i18n>{{ n.name }}<span v-if="pinName === n.name" class="node-pin-tag" title="节点已锁定，不会自动切换">已锁定</span></div>
                    <div class="node-item-proto">{{ protoLine(n) }}</div>
                  </div>
                  <span class="node-delay" :class="delayCls(n.name)" role="button" tabindex="0" v-kb @click.stop="singleTest(n.name)" aria-label="测试该节点延迟" title="测速：测试该节点延迟">{{ testingNode === n.name ? '…' : (delayOf(n.name) || '—') }}</span>
                  <button class="row-act" @click.stop="openDetail(n)" aria-label="节点详情" title="节点详情"><Icon name="info" :size="18" /></button>
                </div>
              </div>
              <div v-if="(subNodes[s.id] || []).length > (nodeLimit[s.id] || 40)" role="button" tabindex="0" v-kb class="row load-more"
                @click="loadMoreNodes(s.id, (subNodes[s.id] || []).length)"
                aria-label="显示更多节点">
                显示更多（还有 {{ (subNodes[s.id] || []).length - (nodeLimit[s.id] || 40) }} 个）
              </div>
            </template>
          </template>
        </div>
      </div>

      <div v-if="!S.subs.length" class="home-empty">
        <div class="home-empty-orb"><img :src="logoUrl" alt="" class="sr-logo-empty" /></div>
        <div class="home-empty-title">还没有订阅或节点</div>
        <div class="home-empty-sub">导入订阅链接、节点链接或配置文件，也可以扫码导入。</div>
        <div class="home-empty-actions">
          <button class="home-empty-btn primary" @click="goAddSub" aria-label="添加订阅"><Icon name="plus" :size="16" /><span>添加订阅</span></button>
          <button class="home-empty-btn" @click="openScan" aria-label="扫码导入"><Icon name="scan" :size="16" /><span>扫码导入</span></button>
        </div>
        <div class="home-empty-note">导入后会自动选择可用节点并接管网络，退出时自动还原。</div>
      </div>
    </div>

    <!-- ===== 宽屏专用：实时数据仪表盘（全部来自真实内核状态） ===== -->
    <aside v-if="isWide" class="home-aside" aria-label="实时概览">
      <section class="wd-card wd-runtime" aria-label="运行状态">
        <div class="wd-head">
          <span class="wd-title">运行状态</span>
          <span class="wd-pill" :class="{ on: running }">{{ running ? '内核运行中' : '内核未运行' }}</span>
        </div>
        <div class="wd-kv-grid">
          <div class="wd-kv"><span class="k">内核进程</span><span class="v" data-no-i18n>{{ S.core?.pid ? 'PID ' + S.core.pid : '—' }}</span></div>
          <div class="wd-kv"><span class="k">内核版本</span><span class="v" data-no-i18n>{{ S.core?.version || '—' }}</span></div>
          <div class="wd-kv"><span class="k">启动时间</span><span class="v" data-no-i18n>{{ coreStartedText }}</span></div>
          <div class="wd-kv"><span class="k">混合端口</span><span class="v" data-no-i18n>{{ S.settings?.mixedPort || 7897 }}</span></div>
          <div class="wd-kv"><span class="k">路由模式</span><span class="v">{{ routeLabel }}</span></div>
          <div class="wd-kv"><span class="k">DNS 模式</span><span class="v" data-no-i18n>{{ dnsModeText }}</span></div>
          <div class="wd-kv"><span class="k">应用内存</span><span class="v" data-no-i18n>{{ soak ? soak.rssLast + ' MB' : '—' }}</span></div>
          <div class="wd-kv"><span class="k">句柄 / 延迟</span><span class="v" data-no-i18n>{{ soak ? soak.handlesLast + ' · ' + Math.round(soak.lagP95 || 0) + ' ms' : '—' }}</span></div>
        </div>
      </section>

      <section class="wd-card wd-flow">
        <div class="wd-head">
          <span class="wd-title">实时流量</span>
          <span class="wd-live"><i></i>实时</span>
        </div>
        <div class="wd-speed-row">
          <div class="wd-speed up"><span class="arr">↑</span><div><div class="k">上传</div><div class="v">{{ fmtSpeed(S.traffic.up) }}</div></div></div>
          <div class="wd-speed down"><span class="arr">↓</span><div><div class="k">下载</div><div class="v">{{ fmtSpeed(S.traffic.down) }}</div></div></div>
        </div>
        <div class="wd-chart-wrap">
          <svg class="wd-chart" viewBox="0 0 280 64" preserveAspectRatio="none" aria-label="最近 48 秒实时流量曲线">
            <line x1="0" y1="16" x2="280" y2="16" class="wd-grid" />
            <line x1="0" y1="32" x2="280" y2="32" class="wd-grid" />
            <line x1="0" y1="48" x2="280" y2="48" class="wd-grid" />
            <polyline :points="downSpark" fill="none" stroke="var(--blue)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" />
            <polyline :points="upSpark" fill="none" stroke="var(--orange)" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" />
          </svg>
          <div v-if="!hasLiveFlow" class="wd-chart-empty">开始上网后自动绘制实时曲线</div>
        </div>
        <div class="wd-legend"><span><i class="up"></i>上传</span><span><i class="down"></i>下载</span><span class="wd-legend-note">最近 48 秒</span></div>
        <div class="wd-stats">
          <div class="wd-stat"><div class="v">{{ fmtBytes(S.traffic.upTotal || 0) }}</div><div class="l">累计上传</div></div>
          <div class="wd-stat"><div class="v">{{ fmtBytes(S.traffic.downTotal || 0) }}</div><div class="l">累计下载</div></div>
          <div class="wd-stat"><div class="v">{{ S.traffic.connections ?? S.conns.length }}<small v-if="S.conns.length !== undefined"> · {{ S.conns.length }}</small></div><div class="l">内核 / 活动连接</div></div>
          <div class="wd-stat"><div class="v">{{ fmtBytes(S.traffic.memory || 0) }}</div><div class="l">内核内存</div></div>
        </div>
      </section>

      <section class="wd-card">
        <div class="wd-head">
          <span class="wd-title">当前线路</span>
          <span class="wd-pill" :class="{ on: proxyStateOn, warn: !!proxyConflict }">{{ proxyPillText }}</span>
        </div>
        <div class="wd-exit-name" :title="currentGate">{{ running ? (currentGate || '未选择节点') : '未连接' }}</div>
        <div class="wd-exit-meta">
          <span>出口路由：{{ routeLabel }}</span>
          <span>延迟：{{ currentDelayText }}</span>
          <span>可用节点：{{ availableCount }}/{{ nodeCount }}</span>
          <span v-if="currentNodeInfo?.type">协议：{{ protoLine(currentNodeInfo) }}</span>
        </div>
        <div class="wd-net-row">
          <span class="wd-net-dot" :class="{ on: proxyStateOn, warn: !!proxyConflict }"></span>
          <span class="wd-net-text">{{ proxyStateText }}</span>
        </div>
        <div v-if="proxyConflict" class="wd-actions">
          <button v-if="proxyConflict.tun" class="wd-btn primary" @click="loadProxyStatus" aria-label="重新检测">重新检测</button>
          <button v-else class="wd-btn primary" :disabled="S.proxyBusy" @click="doTakeover" aria-label="接管系统代理">{{ S.proxyBusy ? '接管中…' : '接管系统代理' }}</button>
        </div>
        <div class="wd-actions">
          <button class="wd-btn" @click="go('nodes')" aria-label="节点列表">节点列表</button>
          <button class="wd-btn" :disabled="testing || S.testingAll" @click="testAll" aria-label="全部测速">{{ testing || S.testingAll ? '测速中…' : '全部测速' }}</button>
          <button class="wd-btn" @click="go('groups')" aria-label="策略组">策略组</button>
        </div>
      </section>

      <section class="wd-card">
        <div class="wd-head">
          <span class="wd-title">活跃连接</span>
          <button class="wd-link" @click="go('conns')" aria-label="查看全部连接">查看全部</button>
        </div>
        <div v-if="!recentConns.length" class="wd-empty">暂无活动连接，打开网页后会实时出现。</div>
        <div v-for="c in recentConns" :key="c.id" class="wd-conn">
          <div class="wd-conn-host">{{ connHost(c) }}</div>
          <div class="wd-conn-meta">{{ connMeta(c) }}</div>
          <div class="wd-conn-bytes">↑ {{ fmtBytes(c.upload || 0) }} · ↓ {{ fmtBytes(c.download || 0) }}<span v-if="c.network"> · {{ c.network }}</span></div>
        </div>
      </section>

      <section class="wd-card">
        <div class="wd-head">
          <span class="wd-title">订阅</span>
          <button class="wd-link" @click="go('subs')" aria-label="管理订阅">管理订阅</button>
        </div>
        <div v-if="!topSubs.length" class="wd-empty">还没有订阅，点击右上角 + 添加。</div>
        <div v-for="sub in topSubs" :key="sub.id" class="wd-sub">
          <div class="wd-sub-top">
            <span class="wd-sub-name" data-no-i18n>{{ sub.name }}</span>
            <span class="wd-sub-count">{{ sub.nodeCount ?? 0 }} 节点</span>
          </div>
          <div v-if="sub.usage && Number(sub.usage.total) > 0" class="wd-sub-bar"><div class="wd-sub-fill" :style="{ width: subUsedPct(sub) + '%' }"></div></div>
          <div v-if="sub.usage" class="wd-sub-usage">{{ subUsageShort(sub) }}</div>
        </div>
        <div v-if="S.subs.length > topSubs.length" class="wd-more">另有 {{ S.subs.length - topSubs.length }} 个订阅</div>
      </section>

      <section class="wd-card">
        <div class="wd-head">
          <span class="wd-title">最近日志</span>
          <button class="wd-link" @click="go('logs')" aria-label="全部日志">全部日志</button>
        </div>
        <div v-if="!recentLogs.length" class="wd-empty">暂无日志。</div>
        <div v-for="(l, i) in recentLogs" :key="i" class="wd-log">
          <span class="wd-log-level" :class="l.level">{{ l.level || 'info' }}</span>
          <span class="wd-log-text" :title="l.text">{{ l.text }}</span>
        </div>
      </section>
    </aside>
  </div>

  <!-- 订阅右键 / 点 ⓘ / 点 ⋯ 的菜单 -->
  <AppSheet v-if="subMenu" @close="subMenu = null">
    <div class="sr-sheet-title">{{ subMenu.name }}</div>
    <div class="sr-sheet-rows">
      <div role="button" tabindex="0" v-kb class="sr-sheet-row" @click="refreshSub(subMenu.id); subMenu = null" aria-label="更新订阅"><span>更新订阅</span></div>
      <div role="button" tabindex="0" v-kb class="sr-sheet-row" @click="testSub(subMenu.id); subMenu = null" aria-label="测试延迟"><span>测试延迟</span></div>
      <div role="button" tabindex="0" v-kb class="sr-sheet-row" @click="copySubUrl(subMenu); subMenu = null" aria-label="复制链接"><span>复制链接</span></div>
      <div role="button" tabindex="0" v-kb class="sr-sheet-row" @click="go('subs'); subMenu = null" aria-label="管理订阅"><span>管理订阅</span></div>
      <div role="button" tabindex="0" v-kb class="sr-sheet-row" @click="confirmRemoveSub = subMenu; subMenu = null" aria-label="删除订阅"><span style="color:var(--red)">删除订阅</span></div>
    </div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="subMenu = null" aria-label="取消">取消</button>
    </div>
  </AppSheet>

  <ConfirmSheet :open="!!confirmRemoveSub" title="删除订阅"
    :message="'将删除「' + (confirmRemoveSub?.name || '') + '」及其节点，本地节点数据无法恢复。'"
    confirm-text="删除" @cancel="confirmRemoveSub = null" @confirm="confirmRemoveSub && removeSub(confirmRemoveSub.id); confirmRemoveSub = null" />

  <!-- 排序与更多（对应「服务器」右侧 ⋯） -->
  <AppSheet v-if="showMore" @close="showMore = false">
    <div class="sr-sheet-title">排序方式</div>
    <div class="sr-sheet-rows">
      <div role="button" tabindex="0" v-kb class="sr-sheet-row" @click="setSortMode('default'); showMore = false" aria-label="默认排序"><span>默认</span><b v-if="S.sortMode === 'default'">✓</b></div>
      <div role="button" tabindex="0" v-kb class="sr-sheet-row" @click="setSortMode('delay'); showMore = false" aria-label="按延迟排序"><span>延迟</span><b v-if="S.sortMode === 'delay'">✓</b></div>
      <div role="button" tabindex="0" v-kb class="sr-sheet-row" @click="setSortMode('name'); showMore = false" aria-label="按名称排序"><span>名称</span><b v-if="S.sortMode === 'name'">✓</b></div>
    </div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="showMore = false; testAll()" aria-label="全部节点测速">全部节点测速</button>
      <button class="sr-sheet-btn" @click="showMore = false; reloadHome()" aria-label="刷新">刷新</button>
      <button class="sr-sheet-btn primary" @click="showMore = false" aria-label="关闭">完成</button>
    </div>
  </AppSheet>

  <!-- 分享链接（剪贴板不可用时的降级展示） -->
  <AppSheet v-if="shareUri" @close="closeShare">
    <div class="sr-sheet-title">分享 {{ shareName }}</div>
    <div class="field-box" style="margin:10px 0">
      <textarea class="field" readonly :value="shareUri" rows="4" @focus="($event.target as HTMLTextAreaElement).select()"></textarea>
    </div>
    <div class="section-footer" style="margin-bottom:8px">点击文本框全选后复制，或用 ⌘C。</div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="closeShare" aria-label="关闭">关闭</button>
      <button class="sr-sheet-btn primary" aria-label="复制分享链接" @click="copyShare">复制</button>
    </div>
  </AppSheet>

  <!-- 节点详情 -->
  <AppSheet v-if="detail" @close="closeDetail">
    <div class="sr-sheet-title">{{ detail.name }}</div>
    <div class="sr-sheet-rows">
      <div class="sr-sheet-row"><span>协议</span><b>{{ protoLine(detail) }}</b></div>
      <div class="sr-sheet-row"><span>服务器</span><b>{{ detail.server || '—' }}</b></div>
      <div class="sr-sheet-row"><span>端口</span><b>{{ detail.port || '—' }}</b></div>
      <div v-if="detail.sni" class="sr-sheet-row"><span>SNI</span><b>{{ detail.sni }}</b></div>
      <div class="sr-sheet-row"><span>延迟</span><b :class="delayCls(detail.name)">{{ detailDelay || '未测' }}</b></div>
    </div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="singleTest(detail.name); detailDelay = delayOf(detail.name)" aria-label="测速">测速</button>
      <button class="sr-sheet-btn" @click="copyDetail(detail.server + ':' + detail.port)" aria-label="复制地址">复制地址</button>
      <button class="sr-sheet-btn" @click="shareNode(detail.name)" aria-label="分享">分享</button>
      <button v-if="pinName !== detail.name" class="sr-sheet-btn primary" @click="pickNode(detail.name); closeDetail()" aria-label="锁定并连接">锁定并连接</button>
      <button v-else class="sr-sheet-btn primary" @click="handleUnpin(); closeDetail()" aria-label="解除锁定">解除锁定</button>
    </div>
  </AppSheet>
</template>


<style scoped>
.home-layout { display: block; }
.home-layout.wide {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 336px;
  gap: 20px;
  align-items: start;
  padding: 0 0 8px;
}
.home-layout.wide .home-main { min-width: 0; }
.home-layout.wide .sr-top-card {
  margin: 6px 0 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  background: var(--card);
  border: 0.5px solid var(--card-border);
  border-radius: 12px;
  box-shadow: none;
  overflow: hidden;
}
.home-layout.wide .sr-top-card > .sr-top-row:first-child {
  grid-column: 1 / -1;
  min-height: 64px;
  padding: 14px 16px;
}
.home-layout.wide .sr-top-card > .sr-top-row:nth-child(2),
.home-layout.wide .sr-top-card > .sr-top-row:nth-child(3) {
  min-height: 50px;
  padding: 11px 16px;
  border-top: 0.5px solid var(--sep);
}
.home-layout.wide .sr-top-card > .sr-top-row:nth-child(3) { border-left: 0.5px solid var(--sep); }
.home-layout.wide .sr-top-card .sr-top-name { font-size: 16px; font-weight: 600; color: var(--label); }
.home-layout.wide .sr-top-sub { display: inline-block; font-size: 11.5px; color: var(--secondary); margin-left: 6px; }
.home-layout.wide .sr-top-card .sr-switch { margin-left: auto; }
.home-layout.wide .sr-top-card .sr-top-label { font-size: 12.5px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.home-layout.wide .sr-top-card .sr-top-val { font-size: 12px; color: var(--secondary); white-space: nowrap; max-width: 110px; overflow: hidden; text-overflow: ellipsis; }
.home-layout.wide .sr-ct-icons { margin-left: auto; gap: 6px; }
.home-layout.wide .sr-top-card .sr-ct-tower :deep(svg),
.home-layout.wide .sr-top-card .sr-ct-target :deep(svg) { width: 16px; height: 16px; }
.home-layout.wide .home-tools {
  width: 100%; margin: 8px 0 0; padding: 0 2px;
  justify-content: flex-end; align-items: center; gap: 4px;
  background: transparent; border: none; box-shadow: none;
}
.home-tools-cap { display: none; }
.home-layout.wide .home-tools-cap { display: none; }
.home-layout.wide .home-tool {
  width: 30px; height: 28px; border-radius: 7px;
  background: transparent; color: var(--secondary); box-shadow: none;
}
.home-layout.wide .home-tool:hover { background: var(--fill2); color: var(--label); }
.home-layout.wide .section { margin: 14px 0 0; }
.home-layout.wide .home-empty { margin: 14px 0 0; }
.proxy-note {
  display: flex; align-items: center; gap: 10px;
  margin: 0 0 12px; padding: 11px 13px;
  border-radius: 14px;
  background: color-mix(in srgb, var(--orange) 10%, var(--card));
  border: 0.5px solid color-mix(in srgb, var(--orange) 34%, transparent);
  color: var(--label);
}
.proxy-note-ico { flex: none; width: 30px; height: 30px; border-radius: 9px; display: flex; align-items: center; justify-content: center; background: color-mix(in srgb, var(--orange) 18%, transparent); color: var(--mid-text); }
.proxy-note-main { flex: 1; min-width: 0; }
.proxy-note-title { font-size: 13.5px; font-weight: 600; color: var(--label); }
.proxy-note-sub { font-size: 11.5px; line-height: 1.45; color: var(--secondary); margin-top: 2px; }
.proxy-note-btn { flex: none; border: none; border-radius: 9px; padding: 8px 12px; font-size: 12.5px; font-weight: 600; color: #fff; background: var(--blue); cursor: pointer; white-space: nowrap; }
.proxy-note-btn:disabled { opacity: 0.55; cursor: default; }
.home-aside { display: flex; flex-direction: column; gap: 12px; min-width: 0; position: static; align-self: start; padding: 6px 0 0; }
.home-aside::-webkit-scrollbar { display: none; }
.home-aside::-webkit-scrollbar-thumb { background: var(--fill2); border-radius: 3px; }
.wd-kv-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 12px; }
.wd-kv { min-width: 0; padding: 8px 9px; border-radius: 10px; background: var(--fill); }
.wd-kv .k { display: block; font-size: 10.5px; color: var(--secondary); margin-bottom: 3px; }
.wd-kv .v { display: block; font-size: 12.5px; font-weight: 600; color: var(--label); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wd-card {
  background: var(--card);
  border: 0.5px solid var(--card-border);
  border-radius: 14px;
  padding: 14px 15px;
  box-shadow: none;
}
.home-layout.wide .wd-card { border-radius: 12px; padding: 13px 14px; box-shadow: none; }
.home-layout.wide .home-aside { gap: 12px; padding-top: 6px; }

.home-layout.wide .srv-header { padding-left: 4px; padding-right: 4px; }
.wd-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
.wd-title { font-size: 13px; font-weight: 650; color: var(--label); letter-spacing: -0.01em; }
.wd-live { display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px; font-weight: 600; color: var(--green); background: color-mix(in srgb, var(--green) 12%, transparent); padding: 3px 7px; border-radius: 999px; }
.wd-live i { width: 5px; height: 5px; border-radius: 50%; background: var(--green); }
.wd-link { border: none; background: none; padding: 0; font-size: 11.5px; color: var(--blue); cursor: pointer; }
.wd-pill { font-size: 10.5px; font-weight: 600; color: var(--secondary); background: var(--fill); padding: 3px 8px; border-radius: 999px; }
.wd-pill.on { color: var(--green); background: color-mix(in srgb, var(--green) 12%, transparent); }
.wd-pill.warn { color: var(--mid-text); background: color-mix(in srgb, var(--orange) 14%, transparent); }
.wd-speed-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.wd-speed { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 11px; background: var(--fill); min-width: 0; }
.wd-speed .arr { font-size: 15px; font-weight: 700; flex: none; }
.wd-speed.up .arr { color: var(--orange); }
.wd-speed.down .arr { color: var(--blue); }
.wd-speed .k { font-size: 10.5px; color: var(--secondary); }
.wd-speed .v { font-size: 16px; font-weight: 650; font-variant-numeric: tabular-nums; color: var(--label); white-space: nowrap; }
.wd-speed.up { background: color-mix(in srgb, var(--orange) 7%, var(--fill)); }
.wd-speed.down { background: color-mix(in srgb, var(--blue) 6%, var(--fill)); }
.wd-chart-wrap { position: relative; margin-top: 10px; height: 74px; }
.wd-chart { width: 100%; height: 74px; display: block; }
.wd-grid { stroke: var(--sep); stroke-width: 0.6; stroke-dasharray: 3 4; }
.wd-chart-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 11px; color: var(--tertiary); pointer-events: none; }
.wd-legend { display: flex; align-items: center; gap: 12px; font-size: 10.5px; color: var(--secondary); margin-top: 4px; }
.wd-legend span { display: inline-flex; align-items: center; gap: 5px; }
.wd-legend i { width: 8px; height: 3px; border-radius: 2px; display: inline-block; }
.wd-legend i.up { background: var(--orange); }
.wd-legend i.down { background: var(--blue); }
.wd-legend-note { margin-left: auto; color: var(--tertiary); }
.wd-stats { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 12px; margin-top: 10px; padding-top: 10px; border-top: 0.5px solid var(--sep); }
.wd-stat .v { font-size: 13.5px; font-weight: 650; font-variant-numeric: tabular-nums; color: var(--label); white-space: nowrap; }
.wd-stat .v small { font-size: 10.5px; font-weight: 500; color: var(--secondary); }
.wd-stat .l { font-size: 10.5px; color: var(--secondary); margin-top: 1px; }
.wd-exit-name { font-size: 15px; font-weight: 650; color: var(--label); line-height: 1.35; word-break: break-word; }
.wd-exit-meta { display: grid; grid-template-columns: 1fr 1fr; gap: 5px 10px; margin-top: 8px; font-size: 11.5px; color: var(--secondary); }
.wd-exit-meta span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wd-net-row { display: flex; align-items: center; gap: 7px; margin-top: 10px; padding: 8px 10px; border-radius: 10px; background: var(--fill); }
.wd-net-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--tertiary); flex: none; }
.wd-net-dot.on { background: var(--green); }
.wd-net-dot.warn { background: var(--orange); }
.wd-net-text { font-size: 11.5px; color: var(--secondary); line-height: 1.35; word-break: break-word; }
.wd-actions { display: flex; gap: 7px; margin-top: 10px; flex-wrap: wrap; }
.wd-btn { flex: 1; min-width: 72px; border: none; border-radius: 9px; padding: 7px 8px; font-size: 11.5px; font-weight: 600; color: var(--fg-2); background: var(--fill); cursor: pointer; white-space: nowrap; }
.wd-btn:hover { background: var(--fill2); }
.wd-btn:disabled { opacity: 0.5; cursor: default; }
.wd-btn.primary { background: var(--blue); color: #fff; flex: 1 1 100%; }
.wd-empty { font-size: 11.5px; color: var(--tertiary); line-height: 1.5; padding: 2px 0; }
.wd-conn { padding: 8px 0; border-top: 0.5px solid var(--sep); min-width: 0; }
.wd-conn:first-of-type { border-top: none; padding-top: 0; }
.wd-conn-host { font-size: 12px; font-weight: 600; color: var(--label); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wd-conn-meta { font-size: 10.5px; color: var(--secondary); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wd-conn-bytes { font-size: 10.5px; color: var(--tertiary); margin-top: 2px; font-variant-numeric: tabular-nums; }
.wd-sub { padding: 8px 0; border-top: 0.5px solid var(--sep); }
.wd-sub:first-of-type { border-top: none; padding-top: 0; }
.wd-sub-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.wd-sub-name { font-size: 12px; font-weight: 600; color: var(--label); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wd-sub-count { font-size: 10.5px; color: var(--secondary); flex: none; }
.wd-sub-bar { height: 4px; border-radius: 2px; background: var(--fill); overflow: hidden; margin-top: 6px; }
.wd-sub-fill { height: 100%; border-radius: 2px; background: var(--blue); }
.wd-sub-usage { font-size: 10.5px; color: var(--secondary); margin-top: 3px; font-variant-numeric: tabular-nums; }
.wd-more { font-size: 10.5px; color: var(--tertiary); padding-top: 6px; border-top: 0.5px solid var(--sep); }
.wd-log { display: flex; align-items: flex-start; gap: 7px; padding: 6px 0; border-top: 0.5px solid var(--sep); min-width: 0; }
.wd-log:first-of-type { border-top: none; padding-top: 0; }
.wd-log-level { flex: none; font-size: 9.5px; font-weight: 650; text-transform: uppercase; padding: 2px 5px; border-radius: 5px; background: var(--fill); color: var(--secondary); margin-top: 1px; }
.wd-log-level.warn, .wd-log-level.warning { color: var(--mid-text); background: color-mix(in srgb, var(--orange) 14%, transparent); }
.wd-log-level.error { color: var(--mid-text); background: color-mix(in srgb, var(--orange) 16%, transparent); }
.wd-log-text { font-size: 10.5px; line-height: 1.45; color: var(--secondary); font-family: "SF Mono", Menlo, monospace; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; word-break: break-word; }
.home-sort { display: flex; gap: 2px; margin-left: auto; padding: 2px; border-radius: 9px; background: var(--fill); }
.home-sort button { border: none; background: none; padding: 4px 9px; border-radius: 7px; font-size: 11.5px; font-weight: 600; color: var(--secondary); cursor: pointer; }
.home-sort button.active { background: var(--seg-active-bg); color: var(--label); font-weight: 600; box-shadow: var(--seg-thumb-shadow); }
.home-empty { margin: 10px 16px 0; padding: 22px 18px 20px; text-align: center; border-radius: 14px; background: var(--card); border: 0.5px solid var(--card-border); box-shadow: none; }
.home-empty-orb { width: 52px; height: 52px; margin: 0 auto; border-radius: 50%; background: linear-gradient(145deg, color-mix(in srgb, var(--blue) 14%, var(--card)), color-mix(in srgb, var(--blue) 4%, var(--card))); display: flex; align-items: center; justify-content: center; color: var(--blue); }
.home-empty-title { font-size: 16px; font-weight: 700; margin-top: 10px; color: var(--label); }
.home-empty-sub { font-size: 12.5px; color: var(--secondary); margin-top: 5px; line-height: 1.55; }
.home-empty-actions { display: flex; justify-content: center; gap: 10px; margin-top: 14px; }
.home-empty-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 40px; padding: 0 17px; border: none; border-radius: 999px; background: var(--fill); color: var(--label); font-size: 13.5px; font-weight: 600; cursor: pointer; transition: transform .12s ease, background .12s ease; }
.home-empty-btn:active { transform: scale(.97); }
.home-empty-btn.primary { background: var(--blue); color: #fff; box-shadow: 0 4px 12px rgba(0,122,255,.22); }
.home-empty-note { margin-top: 10px; font-size: 11.5px; line-height: 1.5; color: var(--tertiary); }

.sr-pin-badge {
  display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px;
  border-radius: 999px; border: 0.5px solid rgba(255, 159, 10, .45);
  background: rgba(255, 159, 10, .14); color: #c26a00; font-size: 11px; font-weight: 700;
  cursor: pointer; flex-shrink: 0;
}
.sr-pin-badge:active { transform: scale(.97); }
.node-item-name { display: flex; align-items: center; gap: 6px; min-width: 0; }
.node-pin-tag {
  display: inline-flex; align-items: center; height: 18px; padding: 0 6px; border-radius: 999px;
  background: rgba(255, 159, 10, .16); color: #c26a00; font-size: 10px; font-weight: 700; flex-shrink: 0;
}
:global(html[data-theme="dark"]) .sr-pin-badge,
:global(html[data-theme="dark"]) .node-pin-tag { color: #ffb340; }
</style>
