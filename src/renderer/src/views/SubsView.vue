<script setup lang="ts">
import { ref, computed, onMounted, watch, nextTick } from 'vue'
import { S, loadSubs, loadProxies, toast, setSortMode } from '../state'
import Icon from '../components/Icon.vue'
import NavBar from '../components/NavBar.vue'
import AppSheet from '../components/AppSheet.vue'
import ConfirmSheet from '../components/ConfirmSheet.vue'
import jsQR from 'jsqr'
import { headersToText, parseHeaderText } from '../header-utils'

const addText = ref('')
const addName = ref('')
/** 列表里脱敏展示订阅/源链接：只保留 host + 截断 path，query/fragment 用 ••• 代替 */
function maskUrl(raw: string): string {
  try {
    const u = new URL(String(raw || '').trim())
    if (!u.host) return '—'
    const p = u.pathname && u.pathname !== '/' ? (u.pathname.length > 18 ? u.pathname.slice(0, 18) + '…' : u.pathname) : ''
    return u.host + p + (u.search || u.hash ? '?•••' : '')
  } catch { return '—' }
}
const addTextarea = ref<HTMLTextAreaElement | null>(null)
const busy = ref('')
const autoSubText = computed(() => {
  const m = Number((S.settings as any)?.autoUpdateMin) || 0
  if (m < 5) return '自动更新已关闭（设置 > 订阅可开启）'
  if (m % 1440 === 0) return '每 ' + (m / 1440) + ' 天自动更新'
  if (m % 60 === 0) return '每 ' + (m / 60) + ' 小时自动更新'
  return '每 ' + m + ' 分钟自动更新'
})

/** 单一输入口：订阅链接、节点链接、Clash/mihomo YAML、base64、SSD 都由后台自动识别 */
async function importInput() {
  const raw = addText.value.trim()
  if (!raw) { toast('请粘贴订阅链接、节点链接或配置内容', true); return }
  busy.value = 'add'
  try {
    const r = await window.api.addSub({ name: addName.value.trim() || undefined, content: raw })
    const label = r?.updated ? '已更新订阅，共 ' : (r?.kind === 'subscription' ? '订阅已导入，共 ' : '节点已导入，共 ')
    toast(label + (r?.proxyCount || 0) + ' 个节点')
    addText.value = ''; addName.value = ''
    await loadSubs(); await loadProxies()
  } catch (e: any) { toast('导入失败：' + (e.message || e), true) }
  busy.value = ''
}

// ---- 二维码图片扫码导入（MATRIX 能力边界：扫码导入） ----
const qrPreview = ref<{ kind: 'node' | 'sub'; text: string; file: string } | null>(null)
const NODE_URI_RE = /^(vmess|vless|ss|ssr|trojan|hysteria|hysteria2|hy2|tuic|anytls|snell|socks5|socks):\/\//i

function classifyQrText(text: string): 'node' | 'sub' {
  if (NODE_URI_RE.test(text)) return 'node'
  if (/^https?:\/\//i.test(text)) {
    try {
      const u = new URL(text)
      const path = u.pathname || '/'
      const authority = text.replace(/^https?:\/\//i, '').split(/[/?#]/)[0]
      const hasCred = !!u.username || !!u.password
      const explicitPort = /:\d+$/.test(authority)
      // 带路径/查询参数的 https 链接几乎都是订阅地址；无路径且带账号或端口的才当 HTTP 代理节点
      return (hasCred || explicitPort) && path === '/' && !u.search && !u.hash ? 'node' : 'sub'
    } catch { return 'sub' }
  }
  return 'node'
}

async function decodeQrFromDataUrl(dataUrl: string): Promise<string> {
  const img = new Image()
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve()
    img.onerror = () => reject(new Error('图片解码失败'))
    img.src = dataUrl
  })
  const w = img.naturalWidth || img.width
  const h = img.naturalHeight || img.height
  if (!w || !h) throw new Error('图片尺寸无效')
  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('无法创建画布')
  ctx.drawImage(img, 0, 0, w, h)
  const data = ctx.getImageData(0, 0, w, h)
  const res = jsQR(data.data, w, h)
  return res?.data ? String(res.data).trim() : ''
}

async function scanQr() {
  busy.value = 'qr'
  try {
    const r = await window.api.pickQrImage()
    if (!r || r.canceled) { busy.value = ''; return }
    if (!r.ok || !r.dataUrl) { toast('读取图片失败：' + (r.message || ''), true); busy.value = ''; return }
    const text = await decodeQrFromDataUrl(r.dataUrl)
    if (!text) { toast('图片里没有识别到二维码', true); busy.value = ''; return }
    if (NODE_URI_RE.test(text) || /^https?:\/\//i.test(text)) qrPreview.value = { kind: classifyQrText(text), text, file: r.name || '' }
    else { toast('二维码内容不是节点或订阅链接：' + text.slice(0, 60), true) }
  } catch (e: any) { toast('扫码失败：' + (e.message || e), true) }
  busy.value = ''
}

/** 消费来自首页/托盘的导航动作：订阅页是异步视图，等挂载完成再聚焦或打开扫码，避免定时器抢跑 */
async function consumeSubsIntent() {
  const intent = S.subsIntent
  if (!intent) return
  S.subsIntent = ''
  if (intent === 'scan') { void scanQr(); return }
  await nextTick()
  const el = addTextarea.value
  if (!el) return
  el.scrollIntoView({ block: 'center', behavior: 'smooth' })
  el.focus({ preventScroll: true })
}
watch(() => S.subsIntent, (v) => { if (v) void consumeSubsIntent() })
// ---- 免费节点池（v1.7.1）：聚合公开免费源 → 去重 → 测活过滤 → 内置订阅 ----
const freeStatus = ref<any>(null)
const freeBusy = ref(false)
const freeMaxDelay = ref(0)
// 延迟过滤下拉变化即保存（只传 maxDelayMs，不改源列表）；初始加载回填不触发保存
let freeDelayLoaded = false
watch(freeMaxDelay, (v) => {
  if (!freeDelayLoaded) return
  void window.api.freeSaveSources({ maxDelayMs: Number(v) || 0 }).catch(() => {})
})
async function loadFreeStatus() {
  try {
    const st = await window.api.freePoolStatus()
    freeStatus.value = st
    if (st && st.maxDelayMs) freeMaxDelay.value = Number(st.maxDelayMs) || 0
    freeDelayLoaded = true
  } catch { /* 旧版后端无此接口时忽略 */ }
}
async function refreshFreePool() {
  if (freeBusy.value) return
  freeBusy.value = true
  try {
    const r = await window.api.freePoolRefresh({ maxDelayMs: Number(freeMaxDelay.value) || 0, probe: true })
    if (!r?.ok) { toast(r?.error || '免费节点采集失败', true); return }
    const srcOk = (r.sources || []).filter((x: any) => x.ok).length
    toast('免费节点池已更新：' + r.count + ' 个节点（' + srcOk + '/' + (r.sources || []).length + ' 个源可用）' + (r.note ? ' · ' + r.note : ''), !!r.note)
    await loadSubs(); await loadProxies(); await loadFreeStatus()
  } catch (e: any) { toast('免费节点采集失败：' + (e.message || e), true) }
  finally { freeBusy.value = false }
}

// ---- 免费源管理（可配置，不再硬编码）：增删改源 / 开关 / 单源测试 / 恢复默认 ----
const freeSourcesOpen = ref(false)
const freeSources = ref<any[]>([])
const freeSourcesDefaults = ref<any[]>([])
const freeSourcesCustom = ref(false)
const freeNewName = ref('')
const freeNewUrl = ref('')
const freeTestingUrl = ref('')
const freeTestResult = ref<Record<string, any>>({})
async function openFreeSources() {
  freeSourcesOpen.value = true
  await loadFreeSources()
}
async function loadFreeSources() {
  try {
    const r = await window.api.freeSources()
    freeSources.value = (r?.sources || []).map((s: any) => ({ ...s }))
    freeSourcesDefaults.value = r?.defaults || []
    freeSourcesCustom.value = !!r?.custom
    if (r?.maxDelayMs) freeMaxDelay.value = Number(r.maxDelayMs) || 0
  } catch (e: any) { toast('读取免费源失败：' + (e.message || e), true) }
}
async function saveFreeSources() {
  try {
    await window.api.freeSaveSources({ sources: freeSources.value, maxDelayMs: Number(freeMaxDelay.value) || 0 })
    toast('免费源已保存')
    await loadFreeSources()
  } catch (e: any) { toast('保存免费源失败：' + (e.message || e), true) }
}
async function resetFreeSources() {
  try {
    await window.api.freeResetSources()
    toast('已恢复默认免费源')
    await loadFreeSources()
  } catch (e: any) { toast('恢复默认失败：' + (e.message || e), true) }
}
async function addFreeSource() {
  const url = freeNewUrl.value.trim()
  if (!url) { toast('请填写免费源链接', true); return }
  const dup = freeSources.value.some((s: any) => s.url === url)
  if (dup) { toast('该链接已在源列表中', true); return }
  try {
    const r = await window.api.freeTestSource(url)
    if (!r?.ok) { toast('该链接不可用：' + (r?.error || '未解析到节点'), true); return }
    freeSources.value.push({ id: 'src-' + Date.now(), name: freeNewName.value.trim() || url, url, enabled: true, last: { ok: r.ok, count: r.count, ms: r.ms } })
    freeNewName.value = ''; freeNewUrl.value = ''
    await saveFreeSources()
    toast('已添加免费源：' + r.count + ' 个节点')
  } catch (e: any) { toast('添加失败：' + (e.message || e), true) }
}
async function removeFreeSource(i: number) {
  freeSources.value.splice(i, 1)
  await saveFreeSources()
}
async function toggleFreeSource(s: any) {
  s.enabled = s.enabled === false ? true : false
  await saveFreeSources()
}
async function testFreeSource(url: string) {
  freeTestingUrl.value = url
  freeTestResult.value = { ...freeTestResult.value, [url]: null }
  try {
    const r = await window.api.freeTestSource(url)
    freeTestResult.value = { ...freeTestResult.value, [url]: r }
    toast(r?.ok ? ('该源可用：' + r.count + ' 个节点（' + (r.ms || 0) + 'ms）') : ('该源不可用：' + (r?.error || '')), !r?.ok)
  } catch (e: any) { toast('测试失败：' + (e.message || e), true) }
  finally { freeTestingUrl.value = '' }
}

onMounted(() => { void loadSubs(); void consumeSubsIntent(); void loadFreeStatus() })

async function importQr() {
  const p = qrPreview.value
  if (!p) return
  busy.value = 'qr-import'
  try {
    // 也走统一识别：扫码内容交给后台判断订阅 / 节点 / 配置
    const payload: any = { name: p.kind === 'node' ? '扫码节点' : undefined, content: p.text }
    const r = await window.api.addSub(payload)
    toast((p.kind === 'sub' ? '扫码订阅导入成功，共 ' : '扫码节点导入成功，共 ') + (r?.proxyCount || 0) + ' 个节点')
    qrPreview.value = null
    await loadSubs(); await loadProxies()
  } catch (e: any) { toast('扫码导入失败：' + (e.message || e), true) }
  busy.value = ''
}

async function refresh(id: string) {
  busy.value = id
  try { const r = await window.api.refreshSub(id); toast('已更新，共 ' + r.proxyCount + ' 个节点'); await loadSubs(); await loadProxies() }
  catch (e: any) { toast('更新失败：' + (e.message || e), true) }
  busy.value = ''
}

// ---- 订阅流量 / 到期（服务端 subscription-userinfo 响应头）与拖拽排序 ----
function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)) + ' ' + units[i]
}
function usageText(s: any): string {
  const u = s?.usage
  if (!u) return ''
  const used = (Number(u.upload) || 0) + (Number(u.download) || 0)
  const total = Number(u.total) || 0
  const parts: string[] = []
  if (total > 0) parts.push('已用 ' + fmtBytes(used) + ' / ' + fmtBytes(total) + '（剩余 ' + fmtBytes(Math.max(0, total - used)) + '）')
  else parts.push('已用 ' + fmtBytes(used))
  if (Number(u.expire) > 0) {
    const d = new Date(Number(u.expire) * 1000)
    const date = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
    parts.push(d.getTime() < Date.now() ? '已过期 ' + date : '到期 ' + date)
  }
  return parts.join(' · ')
}
function usagePct(s: any): number {
  const u = s?.usage
  if (!u) return 0
  const total = Number(u.total) || 0
  if (total <= 0) return 0
  const used = (Number(u.upload) || 0) + (Number(u.download) || 0)
  return Math.max(0, Math.min(100, (used / total) * 100))
}
const dragId = ref<string | null>(null)
const dragOverId = ref<string | null>(null)
function onSubDragStart(e: DragEvent, s: any) {
  dragId.value = s.id
  if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', s.id) }
}
function onSubDragOver(s: any) { if (dragId.value && dragId.value !== s.id) dragOverId.value = s.id }
async function onSubDrop(s: any) {
  const from = dragId.value
  dragId.value = null
  dragOverId.value = null
  if (!from || from === s.id) return
  const ids: string[] = S.subs.map((x: any) => x.id)
  const a = ids.indexOf(from)
  const b = ids.indexOf(s.id)
  if (a < 0 || b < 0) return
  ids.splice(b, 0, ids.splice(a, 1)[0])
  S.subs = ids.map((id: string) => S.subs.find((x: any) => x.id === id)).filter(Boolean)
  try { await window.api.reorderSubs(ids) } catch (e: any) { toast('排序保存失败：' + (e.message || e), true); await loadSubs() }
}
function onSubDragEnd() { dragId.value = null; dragOverId.value = null }

async function updateAll() {
  busy.value = 'all'
  try {
    const r = await window.api.updateAllSubs()
    const ok = Number(r?.ok) || 0
    const fail = Number(r?.fail) || 0
    if (!ok && !fail) toast('没有可更新的远程订阅')
    else if (fail > 0) {
      const first = Array.isArray(r?.failures) && r.failures.length ? r.failures[0] : null
      const why = first ? '（' + first.name + '：' + first.error + '）' : ''
      toast('更新完成：成功 ' + ok + '，失败 ' + fail + why, true)
    } else toast('更新完成：成功 ' + ok + '，失败 0')
    await loadSubs(); await loadProxies()
  } catch (e: any) { toast('更新失败：' + (e.message || e), true) }
  busy.value = ''
}

async function remove(id: string) {
  busy.value = id
  try { await window.api.removeSub(id); toast('订阅已删除'); await loadSubs(); await loadProxies() }
  catch (e: any) { toast('删除失败：' + (e.message || e), true) }
  busy.value = ''
}

// ---- 订阅右键菜单（交互-P0-1）：更新 / 测试全部 / 编辑 / 删除 ----
const subMenu = ref<{ x: number; y: number; sub: any } | null>(null)
const removeConfirm = ref<any | null>(null)
const editForm = ref<{ id: string; name: string; url: string; userAgent: string; headersText: string } | null>(null)

function openSubMenu(ev: MouseEvent, s: any) {
  const x = Math.min(ev.clientX, window.innerWidth - 190)
  const y = Math.min(ev.clientY, window.innerHeight - 220)
  subMenu.value = { x: Math.max(8, x), y: Math.max(8, y), sub: s }
}

async function testSub(s: any) {
  subMenu.value = null
  busy.value = s.id
  try {
    const map = await window.api.subNodes()
    const nodes = map[s.id] || []
    if (!nodes.length) { toast('该订阅没有节点'); busy.value = ''; return }
    let ok = 0
    for (let i = 0; i < nodes.length; i += 8) {
      const batch = nodes.slice(i, i + 8)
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
  } catch (e: any) { toast('测试失败：' + (e.message || e), true) }
  busy.value = ''
}

function menuEdit(s: any) {
  subMenu.value = null
  editForm.value = { id: s.id, name: s.name || '', url: s.url || '', userAgent: s.userAgent || '', headersText: headersToText(s.headers) }
}

async function saveEdit() {
  const f = editForm.value
  if (!f) return
  if (!f.name.trim()) { toast('订阅名称不能为空', true); return }
  try {
    const headers = parseHeaderText(f.headersText)
    await window.api.updateSubMeta({ id: f.id, name: f.name.trim(), url: f.url.trim(), userAgent: f.userAgent.trim(), headers })
    editForm.value = null
    toast('订阅已保存')
    await loadSubs()
  } catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}

// 订阅节点筛选：正则或 $server 批量整理脚本
const filterForm = ref<{ id: string; name: string; filter: string } | null>(null)
function menuFilter(s: any) {
  subMenu.value = null
  filterForm.value = { id: s.id, name: s.name || '', filter: s.filter || '' }
}
async function saveFilter() {
  const f = filterForm.value
  if (!f) return
  busy.value = 'filter'
  try {
    const r = await window.api.setSubFilter({ id: f.id, filter: f.filter })
    filterForm.value = null
    toast('筛选已保存，保留 ' + r.nodeCount + ' 个节点')
    await loadSubs(); await loadProxies()
  } catch (e: any) { toast('筛选失败：' + (e.message || e), true) }
  busy.value = ''
}

function menuRemove(s: any) {
  subMenu.value = null
  removeConfirm.value = s
}
async function confirmRemove() {
  const s = removeConfirm.value
  removeConfirm.value = null
  if (s) await remove(s.id)
}
</script>

<template>
  <NavBar title="订阅" :right-text="busy === 'all' ? '…' : '全部更新'" @right="updateAll" />

  <div class="section">
    <div class="section-header">我的订阅（{{ S.subs.length }}）</div>
    <div class="group">
      <div v-if="!S.subs.length" class="empty">还没有订阅</div>
      <div v-for="s in S.subs" :key="s.id" class="row sub-row" :class="{ dragging: dragId === s.id, dragover: dragOverId === s.id }"
        draggable="true" @dragstart="onSubDragStart($event, s)" @dragover.prevent="onSubDragOver(s)" @drop.prevent="onSubDrop(s)" @dragend="onSubDragEnd"
        @contextmenu.prevent="openSubMenu($event, s)">
        <div class="icon"><Icon name="cloud" :size="18" /></div>
        <div class="row-main">
          <div class="row-title" data-no-i18n>{{ s.name }}</div>
          <div class="row-sub">{{ s.url ? '远程订阅' : '本地节点' }} · {{ s.updatedAt ? new Date(s.updatedAt).toLocaleString() : '未更新' }}{{ (s.userAgent || (s.headers && Object.keys(s.headers).length)) ? ' · 自定义请求' : '' }}</div>
          <div v-if="s.filter" class="row-sub">筛选：{{ s.filter.slice(0, 48) }}{{ s.filter.length > 48 ? '…' : '' }}</div>
          <div v-if="s.lastError" class="row-sub sub-error-line"><span>上次更新失败：</span><span data-no-i18n>{{ s.lastError }}</span></div>
          <div v-if="s.usage" class="sub-usage">
            <div v-if="s.usage.total > 0" class="sub-usage-bar" role="progressbar" :aria-valuenow="Math.round(usagePct(s))" aria-valuemin="0" aria-valuemax="100" aria-label="订阅流量使用比例">
              <div class="sub-usage-fill" :class="{ over: usagePct(s) >= 90 }" :style="{ width: usagePct(s) + '%' }"></div>
            </div>
            <div class="sub-usage-text">{{ usageText(s) }}</div>
          </div>
        </div>
        <button class="row-act" :disabled="!!busy" @click.stop="refresh(s.id)" aria-label="更新订阅"><Icon name="refresh" :size="17" /></button>
        <button class="row-act" @click.stop="openSubMenu($event, s)" aria-label="订阅更多操作"><Icon name="ellipsis" :size="18" /></button>
      </div>
    </div>
    <div class="section-footer">节点自动更新：{{ autoSubText }} · 拖动订阅可调整顺序</div>
  </div>


  <div class="section">
    <div class="section-header">免费节点池（预筛选）</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="tower" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">免费节点池（预筛选）</div>
          <div class="row-sub" v-if="freeStatus?.exists">{{ freeStatus.count }} 个节点 · 更新于 {{ freeStatus.updatedAt ? new Date(freeStatus.updatedAt).toLocaleString() : '—' }}</div>
          <div class="row-sub" v-else>预筛选池：从你维护的采集源抓取、去重并用内核真实测活</div>
        </div>
        <button class="btn btn-sm" :disabled="freeBusy" @click="openFreeSources" aria-label="手动采集免费节点">手动采集</button>
        <button class="btn btn-sm primary" :disabled="freeBusy" @click="refreshFreePool" aria-label="自动采集免费节点">{{ freeBusy ? '采集中…' : '自动采集' }}</button>
      </div>
      <div class="row">
        <div class="row-main"><div class="row-sub">延迟过滤（筛选时用当前内核真实测活剔除超时节点；选择阈值会同时限制延迟上限）</div></div>
        <select class="sr-inline-input" v-model.number="freeMaxDelay" aria-label="免费节点延迟过滤">
          <option :value="0">仅测活（不限延迟）</option>
          <option :value="300">≤ 300ms</option>
          <option :value="500">≤ 500ms</option>
          <option :value="800">≤ 800ms</option>
          <option :value="1500">≤ 1500ms</option>
        </select>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openFreeSources" @keydown.enter.prevent="openFreeSources" aria-label="管理免费源">
        <div class="icon"><Icon name="server" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">管理免费源</div>
          <div class="row-sub">手动维护采集源（增删改 / 开关 / 单源测试 / 恢复默认），不做全网自动发现</div>
        </div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
    <div class="section-footer">免费节点来自公开共享，稳定性与隐私无法保证，请勿用于登录或支付等敏感场景。</div>
  </div>

  <div class="section">
    <div class="section-header">添加订阅 / 节点</div>
    <div class="sub-add-card">
      <div class="sub-field">
        <div class="sub-field-label">备注名（可选，留空自动命名）</div>
        <input class="field-box" v-model="addName" placeholder="留空自动命名" aria-label="订阅备注名" />
      </div>
      <div class="sub-field">
        <div class="sub-field-label">订阅链接 / 节点链接 / 配置内容</div>
        <textarea ref="addTextarea" class="sub-textarea" v-model="addText" rows="4" aria-label="订阅或节点导入内容"
          placeholder="粘贴订阅链接、节点链接或配置内容（自动识别类型，节点链接可多行）"></textarea>
      </div>
      <button class="btn primary sub-import-btn" :disabled="busy === 'add'" @click="importInput" aria-label="导入订阅或节点">{{ busy === 'add' ? '识别并导入中…' : '导入订阅 / 节点' }}</button>
      <div role="button" tabindex="0" v-kb class="sub-qr-row" @click="scanQr" aria-label="二维码图片扫码导入">
        <div class="sub-qr-ico"><Icon name="scan" :size="18" /></div>
        <div class="sub-qr-main">{{ busy === 'qr' ? '识别中…' : '从二维码图片扫码导入' }}</div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
    <div class="section-footer">支持 vmess / vless / ss / ssr / trojan / hysteria2 / tuic / anytls / snell / socks5 / http(s) / wireguard 节点，以及 Clash/mihomo YAML、sing-box、V2Ray/Xray JSON、Surge、Quantumult X、Loon、base64 节点列表和 SSD。</div>
  </div>

  <!-- 订阅右键菜单 -->
  <div v-if="subMenu" class="ctx-mask" role="button" tabindex="0" v-kb @click="subMenu = null" @contextmenu.prevent="subMenu = null" aria-label="关闭订阅菜单">
    <div class="ctx-menu" :style="{ left: subMenu.x + 'px', top: subMenu.y + 'px' }">
      <div class="ctx-title" data-no-i18n>{{ subMenu.sub.name }}</div>
      <button class="ctx-item" @click="refresh(subMenu.sub.id); subMenu = null" aria-label="更新订阅菜单">更新</button>
      <button class="ctx-item" @click="testSub(subMenu.sub)" aria-label="测试全部节点">测试全部</button>
      <button class="ctx-item" @click="menuFilter(subMenu.sub)" aria-label="过滤订阅节点">过滤</button>
      <button class="ctx-item" @click="menuEdit(subMenu.sub)" aria-label="编辑订阅">编辑</button>
      <button class="ctx-item danger" @click="menuRemove(subMenu.sub)" aria-label="删除订阅菜单">删除</button>
    </div>
  </div>

  <!-- 管理免费源（可配置） -->
  <AppSheet v-if="freeSourcesOpen" @close="freeSourcesOpen = false">
    <div class="sr-sheet-title">管理免费源</div>
    <div class="section-footer" style="text-align:left;margin:6px 0 10px">勾选启用；每个源会单独显示最近一次采集结果。留空/删光时不会回落默认源（可用「恢复默认」一键复原）。</div>
    <div class="group">
      <div v-for="(s, i) in freeSources" :key="s.id || s.url" class="row" :class="{ disabled: s.enabled === false }">
        <label class="free-src-check" style="display:flex;align-items:center;gap:8px;flex:1;min-width:0">
          <input type="checkbox" :checked="s.enabled !== false" @change="toggleFreeSource(s)" :aria-label="'启用免费源 ' + s.name" />
          <span style="min-width:0">
            <span class="row-title" style="display:block">{{ s.name }}</span>
            <span class="row-sub" style="display:block;word-break:break-all">{{ maskUrl(s.url) }}</span>
            <span v-if="s.last" class="row-sub" style="display:block">{{ s.last.ok ? ('上次：' + s.last.count + ' 个节点 · ' + (s.last.ms || 0) + 'ms') : ('上次失败：' + (s.last.error || '无节点')) }}</span>
            <span v-if="freeTestResult[s.url]" class="row-sub" style="display:block">{{ freeTestResult[s.url].ok ? ('测试：' + freeTestResult[s.url].count + ' 个节点') : ('测试失败：' + (freeTestResult[s.url].error || '')) }}</span>
          </span>
        </label>
        <button class="btn btn-sm" :disabled="freeTestingUrl === s.url" @click.stop="testFreeSource(s.url)" :aria-label="'测试免费源 ' + s.name">{{ freeTestingUrl === s.url ? '…' : '测试' }}</button>
        <button class="row-act" @click.stop="removeFreeSource(i)" :aria-label="'删除免费源 ' + s.name"><Icon name="trash" :size="16" /></button>
      </div>
      <div v-if="!freeSources.length" class="empty">没有免费源，请添加或点「恢复默认源」</div>
    </div>
    <div class="free-add-card">
      <div class="free-add-head">
        <div class="free-add-icon"><Icon name="plus" :size="16" /></div>
        <div>
          <div class="free-add-title">添加免费采集源</div>
          <div class="free-add-sub">支持订阅链接 / Base64 节点列表 / Clash YAML，保存前会真实抓取测试</div>
        </div>
      </div>
      <div class="free-add-field">
        <label class="free-add-label" for="free-new-name">名称（可选）</label>
        <input id="free-new-name" class="field-box" v-model="freeNewName" placeholder="例如：公开节点合集" aria-label="新免费源名称" />
      </div>
      <div class="free-add-field">
        <label class="free-add-label" for="free-new-url">源链接</label>
        <input id="free-new-url" class="field-box" v-model="freeNewUrl" placeholder="https:// 免费节点源链接" aria-label="新免费源链接" />
      </div>
      <button class="btn primary free-add-submit" @click="addFreeSource" aria-label="添加免费源">测试并添加采集源</button>
    </div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="resetFreeSources" aria-label="恢复默认免费源">恢复默认源</button>
    </div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="freeSourcesOpen = false" aria-label="关闭免费源管理">关闭</button>
    </div>
  </AppSheet>

  <!-- 扫码识别结果确认 -->
  <AppSheet v-if="qrPreview" @close="qrPreview = null">
    <div class="sr-sheet-title">扫码结果 · {{ qrPreview.kind === 'sub' ? '订阅链接' : '节点链接' }}</div>
    <div class="section-footer" style="text-align:left;margin:8px 0;word-break:break-all;max-height:120px;overflow:auto">{{ qrPreview.text.slice(0, 300) }}</div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="qrPreview = null" aria-label="取消扫码导入">取消</button>
      <button class="sr-sheet-btn primary" :disabled="busy === 'qr-import'" @click="importQr" aria-label="确认导入扫码内容">{{ busy === 'qr-import' ? '导入中…' : '导入' }}</button>
    </div>
  </AppSheet>

  <!-- 订阅节点过滤 -->
  <AppSheet v-if="filterForm" @close="filterForm = null">
    <div class="sr-sheet-title">过滤节点 · {{ filterForm.name }}</div>
    <div class="group" style="margin-top:10px">
      <div class="row"><div class="row-main">
        <textarea class="field" v-model="filterForm.filter" rows="5" aria-label="订阅筛选规则"
          placeholder="留空=不过滤；正则示例：&#10;/A|B/  保留含 A 或 B 的节点&#10;/^((?!(A|B)).)*$/  排除含 A 或 B 的节点&#10;批量脚本示例：&#10;$server.title = 'abc' + $server.title&#10;$server.chain = '订阅名/节点名'&#10;$server.mux = 1"></textarea>
      </div></div>
    </div>
    <div class="section-footer" style="text-align:left;margin-top:8px">普通文本按节点名正则过滤；含 $server 时按脚本逐节点执行，可改 title / host / reserved / mux / chain。</div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="filterForm = null" aria-label="取消过滤">取消</button>
      <button class="sr-sheet-btn primary" :disabled="busy === 'filter'" @click="saveFilter" aria-label="保存订阅筛选">{{ busy === 'filter' ? '保存中…' : '保存' }}</button>
    </div>
  </AppSheet>

  <!-- 编辑订阅 -->
  <AppSheet v-if="editForm" @close="editForm = null">
    <div class="sr-sheet-title">编辑订阅</div>
    <div class="group" style="margin-top:10px">
      <div class="row"><div class="row-main"><input class="field" v-model="editForm.name" placeholder="订阅名称" aria-label="订阅名称" /></div></div>
      <div class="row"><div class="row-main"><input class="field" v-model="editForm.url" placeholder="订阅链接（本地节点可留空）" aria-label="订阅链接" /></div></div>
      <div class="row"><div class="row-main"><input class="field" v-model="editForm.userAgent" placeholder="自定义 User-Agent（留空使用全局设置）" aria-label="订阅 User-Agent" /></div></div>
      <div class="row no-icon"><div class="row-main">
        <div class="row-title">自定义请求头</div>
        <div class="row-sub">每行一条 Name: Value，仅用于此订阅，留空使用全局设置</div>
        <textarea class="field" rows="3" v-model="editForm.headersText" placeholder="X-Device-Id: abc123" aria-label="订阅请求头"></textarea>
      </div></div>
    </div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="editForm = null" aria-label="取消">取消</button>
      <button class="sr-sheet-btn primary" @click="saveEdit" aria-label="保存">保存</button>
    </div>
  </AppSheet>
  <ConfirmSheet :open="!!removeConfirm" title="删除订阅"
    :message="'将删除「' + (removeConfirm?.name || '') + '」及其节点，本地节点数据无法恢复。'"
    confirm-text="删除" @cancel="removeConfirm = null" @confirm="confirmRemove" />
</template>

<style scoped>
.free-add-card { margin-top: 12px; padding: 14px; border-radius: 16px; background: var(--lg-surface); border: 1px solid var(--hairline, rgba(128,128,128,.18)); display: flex; flex-direction: column; gap: 10px; }
.free-add-head { display: flex; align-items: center; gap: 10px; }
.free-add-icon { width: 30px; height: 30px; border-radius: 9px; background: rgba(10,132,255,.14); color: var(--blue); display: flex; align-items: center; justify-content: center; flex: none; }
.free-add-title { font-size: 14px; font-weight: 600; }
.free-add-sub { font-size: 11.5px; color: var(--text-2, #8e8e93); margin-top: 2px; line-height: 1.4; }
.free-add-field { display: flex; flex-direction: column; gap: 5px; }
.free-add-label { font-size: 11.5px; font-weight: 600; color: var(--text-2, #8e8e93); padding-left: 2px; }
.free-add-card .field-box { width: 100%; box-sizing: border-box; min-height: 40px; border-radius: 11px; padding: 0 12px; background: var(--bg, rgba(128,128,128,.08)); border: 1px solid var(--hairline, rgba(128,128,128,.18)); color: inherit; font-size: 14px; }
.free-add-card .field-box:focus { outline: none; border-color: var(--blue); }
.free-add-submit { width: 100%; min-height: 40px; border-radius: 12px; font-weight: 600; }
</style>
<style scoped>
.sub-row .row-act {
  width: 30px; height: 30px; border-radius: 9px;
  background: var(--lg-surface-soft); color: var(--blue);
}
.sub-row .row-act + .row-act { margin-left: -2px; }
.sub-add-card {
  background: var(--lg-surface);
  border: 0.5px solid var(--inner-border);
  border-radius: 16px;
  padding: 14px;
  box-shadow: var(--inner-shadow);
}
.sub-field + .sub-field { margin-top: 11px; }
.sub-field-label {
  font-size: 11.5px; font-weight: 600; color: var(--secondary);
  letter-spacing: .01em; margin: 0 2px 6px;
}
.sub-add-card .field-box { width: 100%; font-size: 14px; }
.sub-textarea {
  box-sizing: border-box; display: block; width: 100%;
  min-height: 104px; max-height: 200px; resize: vertical;
  border: 0.5px solid var(--lg-line-outer); border-radius: 12px;
  background: var(--lg-surface-soft); color: var(--label);
  font: inherit; font-size: 14px; line-height: 1.5;
  padding: 10px 12px; outline: none;
}
.sub-textarea::placeholder { color: var(--tertiary); }
.sub-textarea:focus { border-color: var(--blue); box-shadow: 0 0 0 3px rgba(0,122,255,.12); }
.sub-import-btn { width: 100%; margin-top: 12px; min-height: 44px; border-radius: 12px; }
.btn.primary.sub-import-btn:disabled { background: var(--fill) !important; color: var(--tertiary) !important; opacity: 1 !important; }
.sub-qr-row {
  display: flex; align-items: center; gap: 10px; margin-top: 10px;
  padding: 10px 11px; border-radius: 12px; background: var(--lg-surface-soft);
  cursor: pointer; -webkit-user-select: none;
}
.sub-qr-row:active { background: var(--lg-surface-hover); }
.sub-qr-ico {
  width: 30px; height: 30px; flex: none; border-radius: 8px;
  display: flex; align-items: center; justify-content: center;
  background: rgba(0,122,255,.10); color: var(--blue);
}
.sub-qr-main { flex: 1; min-width: 0; font-size: 14px; font-weight: 500; color: var(--label); }
.sub-qr-row .chev { color: var(--tertiary); display: flex; margin-right: -2px; }
@media (prefers-color-scheme: dark) {
  .sub-add-card { box-shadow: none; }
  .sub-qr-ico { background: rgba(10,132,255,.18); }
}
.sub-row.dragging { opacity: 0.45; }
.sub-row.dragover { box-shadow: inset 0 0 0 1.5px var(--blue); border-radius: 12px; }
.sub-usage { margin-top: 5px; display: flex; flex-direction: column; gap: 4px; }
.sub-usage-bar { height: 4px; border-radius: 2px; background: var(--fill); overflow: hidden; }
.sub-usage-fill { height: 100%; border-radius: 2px; background: var(--blue); transition: width 0.2s; }
.sub-usage-fill.over { background: var(--red); }
.sub-usage-text { font-size: 11px; color: var(--secondary); line-height: 1.35; }
.sub-error-line { color: var(--secondary); word-break: break-word; }
</style>
