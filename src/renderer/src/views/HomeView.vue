<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { S, toggleConnect, loadProxies, loadSubs, toast, delayClass, delayText, testAll, go, sortNodes, setSortMode } from '../state'
import Icon from '../components/Icon.vue'
import ConfirmSheet from '../components/ConfirmSheet.vue'

const running = computed(() => !!S.core?.running)
const currentGate = computed(() => {
  const p = S.proxies?.proxies || {}
  const g = p['PROXY']
  if (!g) return '—'
  if (g.now === 'AUTO' || g.now === '低延迟优选') return p[g.now]?.now || g.now
  return g.now
})
const routeLabel = computed(() => ({ rule: '配置', global: '代理', direct: '直连', scene: '场景' } as any)[S.settings?.mode] || '配置')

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

onMounted(async () => {
  try { subNodes.value = await window.api.subNodes() } catch {}
})

async function toggleExpand(id: string) {
  expanded.value[id] = !expanded.value[id]
  if (expanded.value[id]) {
    try { subNodes.value = await window.api.subNodes() } catch {}
    await loadProxies()
  }
}

// 从节点名推断国旗（iOS 小火箭节点行左侧显示国旗）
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
  [/印尼|Jakarta|ID\b/i, '🇮🇩'], [/柬埔寨|KH\b/i, '🇰🇭'],
  [/澳门|台湾|台北/i, '🇨🇳']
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

// 与 iOS 小火箭一致：TYPE / [flow 优先, 否则 network] / UDP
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
  try {
    await window.api.selectProxy('PROXY', name)
    await loadProxies()
    toast('已连接节点：' + name)
  } catch (e: any) { toast('切换失败', true) }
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

/** 左上角扫码：跳到订阅页并自动打开二维码图片选择 */
function openScan() {
  go('subs')
  setTimeout(() => window.dispatchEvent(new CustomEvent('xhj-scan-qr')), 60)
}

async function toggleConnection() { await toggleConnect() }
</script>

<template>
  <div class="navbar">
    <div class="nav-left">
      <button class="nav-iconbtn" @click="openScan" aria-label="扫码导入" title="扫码导入订阅或节点"><Icon name="scan" :size="22" /></button>
    </div>
    <div class="nav-title">梦火箭</div>
    <div class="nav-right">
      <button class="nav-iconbtn" @click="go('subs')" aria-label="添加订阅或节点" title="添加订阅或节点"><Icon name="plus" :size="23" /></button>
    </div>
  </div>

  <!-- ===== 顶部状态卡：未连接 / 全局路由 / 连通性测试 ===== -->
  <div class="sr-top-card">
    <div class="sr-top-row">
      <Icon name="rocket" :size="22" class="sr-ic" />
      <div class="sr-top-name">{{ running ? '已连接' : '未连接' }}</div>
      <span v-if="running && currentGate && currentGate !== '—'" class="sr-top-sub">{{ currentGate }}</span>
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

  <!-- ===== 灰带工具区（右对齐：测速 / 更新订阅 / 更多） ===== -->
  <div class="home-tools">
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
            <div class="sub-head-name">{{ s.name }}</div>
            <div class="sub-head-time">{{ fmtSubTime(s.updatedAt) }}</div>
          </div>
          <button class="row-act" @click.stop="refreshSub(s.id)" aria-label="刷新订阅" title="更新该订阅"><Icon name="refresh" :size="17" /></button>
          <button class="row-act" @click.stop="subMenu = subMenu?.id === s.id ? null : s" aria-label="订阅详情" title="订阅详情与操作"><Icon name="info" :size="18" /></button>
        </div>

        <template v-if="expanded[s.id]">
          <div role="button" tabindex="0" type="button" v-for="n in visibleNodes(s.id)" :key="n.name" class="row node-item" :class="{ active: currentGate === n.name }" @click="pickNode(n.name)" @keydown.enter.prevent="pickNode(n.name)" @keydown.space.prevent="pickNode(n.name)" aria-label="连接节点">
            <span v-if="currentGate === n.name" class="node-sel"></span>
            <span class="node-item-flag">{{ flagOf(n.name) }}</span>
            <div class="node-item-main">
              <div class="node-item-name">{{ n.name }}</div>
              <div class="node-item-proto">{{ protoLine(n) }}</div>
            </div>
            <span class="node-delay" :class="delayCls(n.name)" role="button" tabindex="0" v-kb @click.stop="singleTest(n.name)" aria-label="测试该节点延迟" title="测速：测试该节点延迟">{{ testingNode === n.name ? '…' : (delayOf(n.name) || '—') }}</span>
            <button class="row-act" @click.stop="openDetail(n)" aria-label="节点详情" title="节点详情"><Icon name="info" :size="18" /></button>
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

  <!-- 订阅右键 / 点 ⓘ / 点 ⋯ 的菜单 -->
  <div v-if="subMenu" class="sr-sheet-mask" @click="subMenu = null">
    <div class="sr-sheet" @click.stop>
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
    </div>
  </div>

  <ConfirmSheet :open="!!confirmRemoveSub" title="删除订阅"
    :message="'将删除「' + (confirmRemoveSub?.name || '') + '」及其节点，本地节点数据无法恢复。'"
    confirm-text="删除" @cancel="confirmRemoveSub = null" @confirm="confirmRemoveSub && removeSub(confirmRemoveSub.id); confirmRemoveSub = null" />

  <div v-if="!S.subs.length" class="home-empty">
    <div class="home-empty-orb"><Icon name="rocket" :size="34" /></div>
    <div class="home-empty-title">还没有订阅或节点</div>
    <div class="home-empty-sub">点击右上角 + 添加订阅链接、节点链接或扫码导入</div>
  </div>

  <!-- 排序与更多（对应「服务器」右侧 ⋯） -->
  <div v-if="showMore" class="sr-sheet-mask" @click="showMore = false">
    <div class="sr-sheet" @click.stop>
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
    </div>
  </div>

  <!-- 分享链接（剪贴板不可用时的降级展示） -->
  <div v-if="shareUri" class="sr-sheet-mask" @click="closeShare">
    <div class="sr-sheet" @click.stop>
      <div class="sr-sheet-title">分享 {{ shareName }}</div>
      <div class="field-box" style="margin:10px 0">
        <textarea class="field" readonly :value="shareUri" rows="4" @focus="($event.target as HTMLTextAreaElement).select()"></textarea>
      </div>
      <div class="section-footer" style="margin-bottom:8px">点击文本框全选后复制，或用 ⌘C。</div>
      <div class="sr-sheet-btns">
        <button class="sr-sheet-btn" @click="closeShare" aria-label="关闭">关闭</button>
        <button class="sr-sheet-btn primary" aria-label="复制分享链接" @click="copyShare">复制</button>
      </div>
    </div>
  </div>

  <!-- 节点详情 -->
  <div v-if="detail" class="sr-sheet-mask" @click="closeDetail">
    <div class="sr-sheet" @click.stop>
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
        <button class="sr-sheet-btn primary" @click="pickNode(detail.name); closeDetail()" aria-label="连接">连接</button>
      </div>
      <button class="sr-sheet-close" @click="closeDetail" aria-label="关闭">关闭</button>
    </div>
  </div>
</template>


<style scoped>
.home-sort { display: flex; gap: 2px; margin-left: auto; padding: 2px; border-radius: 9px; background: var(--fill); }
.home-sort button { border: none; background: none; padding: 4px 9px; border-radius: 7px; font-size: 11.5px; font-weight: 600; color: var(--secondary); cursor: pointer; }
.home-sort button.active { background: var(--card); color: var(--blue); box-shadow: 0 1px 4px rgba(15,23,42,.10); }
.home-empty { margin: 14px 16px 0; padding: 34px 20px 30px; text-align: center; border-radius: 20px; background: var(--card); box-shadow: 0 4px 16px rgba(31,56,102,.05); }
.home-empty-orb { width: 64px; height: 64px; margin: 0 auto; border-radius: 50%; background: linear-gradient(145deg,#E6F0FC,#F4F8FE); display: flex; align-items: center; justify-content: center; color: #3B82D8; }
.home-empty-title { font-size: 16px; font-weight: 700; margin-top: 12px; color: var(--label); }
.home-empty-sub { font-size: 12.5px; color: #8A94A6; margin-top: 5px; line-height: 1.5; }
.sr-sheet-mask { position: fixed; inset: 0; background: rgba(15,23,42,.4); display: flex; align-items: flex-end; z-index: 200; }
.sr-sheet { width: 100%; background: var(--card); border-radius: 20px 20px 0 0; padding: 18px 18px 24px; }
.sr-sheet-title { font-size: 17px; font-weight: 700; margin-bottom: 12px; word-break: break-all; }
.sr-sheet-rows { border-top: .5px solid var(--sep); }
.sr-sheet-row { display: flex; justify-content: space-between; gap: 12px; padding: 12px 0; border-bottom: .5px solid var(--sep); font-size: 15px; cursor: pointer; }
.sr-sheet-row span { color: var(--label); flex: none; }
.sr-sheet-row b { font-weight: 600; text-align: right; color: var(--blue); word-break: break-all; }
.sr-sheet-row b.fast { color: #1E8E3E; } .sr-sheet-row b.mid { color: #B35B00; } .sr-sheet-row b.slow { color: var(--red); }
.sr-sheet-btns { display: flex; gap: 8px; margin-top: 14px; }
.sr-sheet-btn { flex: 1; border: none; background: var(--fill); color: var(--label); border-radius: 12px; padding: 11px 0; font-size: 15px; font-weight: 600; }
.sr-sheet-btn.primary { background: linear-gradient(135deg,#2F73CC,#5AA6F2); color: #fff; }
.sr-sheet-close { width: 100%; margin-top: 10px; border: none; background: none; color: var(--secondary); font-size: 14px; padding: 6px 0; }
</style>
