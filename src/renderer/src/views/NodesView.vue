<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { S, nodeList, currentNode, delayClass, delayText, delayRank, testOne, testAll, selectNode, loadProxies, loadSubs, toast, back, sortNodes, setSortMode, runGroupTest, groupAvailable, groupDelayClass } from '../state'
import Icon from '../components/Icon.vue'
import ConfirmSheet from '../components/ConfirmSheet.vue'
import IosSelect from '../components/IosSelect.vue'
import qrcode from 'qrcode-generator'

const q = ref('')

// 策略组列表：简单模式下 PROXY 本身就是自动测速组；复杂模式下包含 PROXY 内嵌的策略组
function isTestableGroup(g: any): boolean {
  return !!g && (g.type === 'URLTest' || g.type === 'Fallback' || g.type === 'LoadBalance')
}
const policyGroups = computed<any[]>(() => {
  const g = S.proxies?.proxies?.['PROXY']
  if (!g) return []
  const all = S.proxies?.proxies || {}
  const out: any[] = []
  if (isTestableGroup(g)) out.push({ ...g, __self: true })
  for (const n of g.all || []) {
    const x = all[n]
    if (x?.all && !out.some((y) => y.name === x.name)) out.push(x)
  }
  return out
})

async function onGroupTest(g: any) {
  const r = await runGroupTest(g.name)
  if (!r.ok) { toast('分组测速失败：' + (r.error || ''), true); return }
  if (!r.available) { toast('分组测速完成：没有可用节点', true); return }
  toast('分组测速完成：' + r.available + '/' + r.total + ' 可用' + (r.best ? '，最快 ' + r.best + '（' + r.bestDelay + ' ms）' : ''))
}

const plainNodes = computed<any[]>(() => nodeList().filter((n: any) => !n.all))


// ---- 连通性测试长按：临时切换测试方法（CONNECT / TCP / ICMP），仅本次生效 ----
const methodMenu = ref<{ name: string; x: number; y: number } | null>(null)
const TEST_METHODS = ['CONNECT', 'TCP', 'ICMP'] as const
type TestMethod = (typeof TEST_METHODS)[number]
let pressTimer: ReturnType<typeof setTimeout> | null = null
let longPressed = false
function startPress(e: PointerEvent, name: string) {
  const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 168))
  const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 176))
  longPressed = false
  endPress()
  pressTimer = setTimeout(() => {
    pressTimer = null
    longPressed = true
    methodMenu.value = { name, x, y }
  }, 520)
}
function endPress() {
  if (pressTimer) { clearTimeout(pressTimer); pressTimer = null }
}
function onTestClick(name: string) {
  if (longPressed) { longPressed = false; return }  // 长按刚弹过菜单，吞掉这次 click
  testOne(name)
}
async function pickTestMethod(m: TestMethod) {
  const cur = methodMenu.value
  methodMenu.value = null
  longPressed = false
  if (!cur) return
  await testOne(cur.name, m)
  toast('已用 ' + m + ' 测试：' + cur.name)
}
// ---- 编辑模式 / 多选 / 批量动作（交互-P0-2） ----
const editMode = ref(false)
const selected = ref<string[]>([])
const delDialog = ref(false)
const delBusy = ref(false)

const folders = computed<any[]>(() => Array.isArray(S.settings?.folders) ? S.settings.folders : [])
const foldedNames = computed<Set<string>>(() => {
  const set = new Set<string>()
  for (const f of folders.value) for (const n of (f.names || [])) set.add(n)
  return set
})

function toggleEdit() {
  editMode.value = !editMode.value
  if (!editMode.value) selected.value = []
}
function toggleSelect(name: string) {
  const i = selected.value.indexOf(name)
  if (i >= 0) selected.value.splice(i, 1)
  else selected.value.push(name)
}
function onRowClick(n: any) {
  if (editMode.value) toggleSelect(n.name)
  else selectNode(n.name)
}
const allVisibleSelected = computed(() => filtered.value.length > 0 && filtered.value.every((n: any) => selected.value.includes(n.name)))
function toggleSelectAll() {
  if (allVisibleSelected.value) selected.value = []
  else selected.value = filtered.value.map((n: any) => n.name)
}

async function copySelected() {
  const names = selected.value.slice()
  if (!names.length) { toast('请先勾选要复制的节点', true); return }
  const lines: string[] = []
  for (const name of names) {
    try {
      const r = await window.api.shareNode(name)
      if (r?.ok && r.uri) lines.push(r.uri)
    } catch { /* 单节点分享失败不影响其余 */ }
  }
  if (!lines.length) { toast('所选节点均不支持生成分享链接', true); return }
  try {
    await navigator.clipboard.writeText(lines.join('\n'))
    toast('已复制 ' + lines.length + ' 条节点链接')
  } catch { toast('复制失败，请检查剪贴板权限', true) }
}

async function removeTimeouts() {
  delBusy.value = true
  const names = Object.keys(S.delays).filter((n) => S.delays[n] === 'timeout')
  if (!names.length) { delBusy.value = false; delDialog.value = false; toast('没有超时节点'); return }
  try {
    const r = await window.api.removeNodes(names)
    toast('已删除 ' + (r?.removed ?? names.length) + ' 个超时节点')
    delDialog.value = false
    selected.value = []
    await loadProxies(); await loadSubs()
  } catch (e: any) { toast('删除失败：' + (e.message || e), true) }
  delBusy.value = false
}

async function removeAll() {
  delBusy.value = true
  try {
    await window.api.deleteAllNodes()
    toast('已删除全部节点')
    delDialog.value = false
    selected.value = []
    await loadProxies(); await loadSubs()
  } catch (e: any) { toast('删除失败：' + (e.message || e), true) }
  delBusy.value = false
}

// ---- 折叠分类 ----
const foldForm = ref<{ name: string; source: 'selected' | 'local' | 'sub' } | null>(null)
const subNodesMap = ref<Record<string, any[]>>({})

async function openFold() {
  try {
    await loadSubs()
    subNodesMap.value = await window.api.subNodes()
  } catch { subNodesMap.value = {} }
  foldForm.value = { name: '', source: selected.value.length ? 'selected' : 'sub' }
}

async function saveFold() {
  const form = foldForm.value
  if (!form) return
  const name = form.name.trim()
  if (!name) { toast('请输入分类名称', true); return }
  let names: string[] = []
  if (form.source === 'selected') names = selected.value.slice()
  else if (form.source === 'local') {
    for (const s of S.subs) if (!s.url) for (const n of (subNodesMap.value[s.id] || [])) names.push(n.name)
  } else {
    for (const s of S.subs) if (s.url) for (const n of (subNodesMap.value[s.id] || [])) names.push(n.name)
  }
  names = Array.from(new Set(names))
  if (!names.length) { toast('该来源下没有节点可折叠', true); return }
  const old = folders.value.slice()
  if (old.some((f: any) => f.name === name)) { toast('已存在同名分类', true); return }
  const foldersNext = [...old, { id: 'fold-' + Date.now(), name, names, source: form.source }]
  try {
    S.settings = await window.api.setSettings({ folders: foldersNext })
    foldForm.value = null
    editMode.value = false
    selected.value = []
    toast('已创建分类：' + name + '（' + names.length + ' 个节点）')
  } catch (e: any) { toast('创建分类失败：' + (e.message || e), true) }
}

async function removeFolder(id: string) {
  try {
    S.settings = await window.api.setSettings({ folders: folders.value.filter((f: any) => f.id !== id) })
    toast('分类已删除，节点已回到列表')
  } catch (e: any) { toast('删除分类失败：' + (e.message || e), true) }
}
const openFolders = ref<Record<string, boolean>>({})
function toggleFolder(id: string) { openFolders.value = { ...openFolders.value, [id]: !openFolders.value[id] } }
function folderNodes(f: any): any[] {
  const map = new Map<string, any>()
  for (const n of plainNodes.value) map.set(n.name, n)
  return (f.names || []).map((n: string) => map.get(n)).filter(Boolean)
}

// ---- 节点右键菜单（交互-P0-1） ----
const nodeMenu = ref<{ x: number; y: number; node: any } | null>(null)
const deleteConfirm = ref<any | null>(null)
const editForm = ref<{ oldName: string; name: string; server: string; port: number } | null>(null)
const qr = ref<{ name: string; uri: string; svg: string } | null>(null)

function openNodeMenu(ev: MouseEvent, n: any) {
  const x = Math.min(ev.clientX, window.innerWidth - 190)
  const y = Math.min(ev.clientY, window.innerHeight - 280)
  nodeMenu.value = { x: Math.max(8, x), y: Math.max(8, y), node: n }
}
function menuConnect() { const m = nodeMenu.value; nodeMenu.value = null; if (m) selectNode(m.node.name) }
function menuTest() { const m = nodeMenu.value; nodeMenu.value = null; if (m) testOne(m.node.name) }
async function menuCopy() {
  const m = nodeMenu.value; nodeMenu.value = null
  if (!m) return
  try {
    const r = await window.api.shareNode(m.node.name)
    if (!r?.ok) { toast(r?.message || '该节点不支持生成分享链接', true); return }
    await navigator.clipboard.writeText(r.uri)
    toast('已复制节点链接')
  } catch (e: any) { toast('复制失败：' + (e.message || e), true) }
}
async function menuQr() {
  const m = nodeMenu.value; nodeMenu.value = null
  if (!m) return
  try {
    const r = await window.api.shareNode(m.node.name)
    if (!r?.ok) { toast(r?.message || '该节点不支持生成二维码', true); return }
    const code = qrcode(0, 'M')
    code.addData(r.uri)
    code.make()
    qr.value = { name: m.node.name, uri: r.uri, svg: code.createSvgTag({ cellSize: 5, margin: 8, scalable: true }) }
  } catch (e: any) { toast('二维码生成失败：' + (e.message || e), true) }
}
async function copyQrUri() {
  if (!qr.value) return
  try { await navigator.clipboard.writeText(qr.value.uri); toast('已复制节点链接') } catch { toast('复制失败', true) }
}
async function menuDuplicate() {
  const m = nodeMenu.value; nodeMenu.value = null
  if (!m) return
  try {
    const r = await window.api.duplicateNode(m.node.name)
    if (!r?.ok) { toast(r?.message || '复制节点失败', true); return }
    toast('已复制节点：' + r.name)
    await loadProxies(); await loadSubs()
  } catch (e: any) { toast('复制节点失败：' + (e.message || e), true) }
}
const chainForm = ref<{ name: string; via: string } | null>(null)
function menuChain() {
  const m = nodeMenu.value; nodeMenu.value = null
  if (!m) return
  const cur = (S.settings as any)?.proxyChains?.[m.node.name] || ''
  chainForm.value = { name: m.node.name, via: cur }
}
async function saveChain() {
  const f = chainForm.value
  if (!f) return
  try {
    const r = await window.api.setNodeChain({ name: f.name, via: f.via })
    if (!r?.ok) { toast(r?.message || '保存失败', true); return }
    S.settings = await window.api.getSettings()
    chainForm.value = null
    toast(r.via ? '已设置代理通过：' + f.name + ' → ' + r.via : '已取消代理通过')
    await loadProxies()
  } catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}
function menuEdit() {
  const m = nodeMenu.value; nodeMenu.value = null
  if (!m) return
  editForm.value = { oldName: m.node.name, name: m.node.name, server: m.node.server || '', port: Number(m.node.port || 0) }
}
async function saveEdit() {
  const f = editForm.value
  if (!f) return
  if (!f.name.trim()) { toast('节点名称不能为空', true); return }
  if (!f.server.trim()) { toast('服务器地址不能为空', true); return }
  try {
    const r = await window.api.updateNode({ name: f.oldName, patch: { name: f.name.trim(), server: f.server.trim(), port: Number(f.port) } })
    if (!r?.ok) { toast(r?.message || '保存失败', true); return }
    editForm.value = null
    toast('节点已保存：' + r.name)
    await loadProxies(); await loadSubs()
  } catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}
function menuDelete() {
  const m = nodeMenu.value; nodeMenu.value = null
  if (m) deleteConfirm.value = m.node
}
async function confirmDeleteNode() {
  const node = deleteConfirm.value
  deleteConfirm.value = null
  if (!node) return
  try {
    const r = await window.api.removeNodes([node.name])
    toast(r?.removed ? '节点已删除' : '节点不存在或已删除')
    selected.value = selected.value.filter((n) => n !== node.name)
    await loadProxies(); await loadSubs()
  } catch (e: any) { toast('删除失败：' + (e.message || e), true) }
}

// 快速筛选：大订阅动辄几百个节点，配合排序与搜索先把不可用/慢节点筛掉
const delayFilter = ref<'all' | 'alive' | 'fast' | 'timeout'>('all')
const filtered = computed(() => {
  const kw = q.value.trim().toLowerCase()
  let list = plainNodes.value.filter((n: any) => !foldedNames.value.has(n.name))
  if (kw) list = list.filter((n: any) => (n.name || '').toLowerCase().includes(kw))
  if (providerNodes.value) list = list.filter((n: any) => providerNodes.value!.has(n.name))
  if (delayFilter.value === 'alive') list = list.filter((n: any) => delayRank(n.name) < Number.MAX_SAFE_INTEGER)
  else if (delayFilter.value === 'fast') list = list.filter((n: any) => delayRank(n.name) <= 200)
  else if (delayFilter.value === 'timeout') list = list.filter((n: any) => S.delays[n.name] === 'timeout')
  return sortNodes(list)
})

async function refresh() { await loadProxies(); await loadSubs(); toast('节点列表已刷新') }

// 按来源(provider)筛选：mihomo /providers/proxies
const providers = ref<any[]>([])
const provider = ref('')
async function loadProviders() {
  try {
    const d = await window.api.proxyProviders()
    providers.value = Object.entries(d?.providers || {}).map(([k, v]: any) => ({
      key: k, name: v.name || k, type: v.type || '', count: (v.proxies || []).length,
      nodes: v.proxies || []
    })).filter((x: any) => x.count > 0)
  } catch { providers.value = [] }
}
loadProviders()

// provider 内的节点名集合
const providerNodes = computed<Set<string> | null>(() => {
  if (!provider.value) return null
  const p = providers.value.find((x: any) => x.key === provider.value)
  if (!p) return null
  return new Set(p.nodes || [])
})

// 窗口化：300 节点全渲染会吃内存，只先渲染前 50 个
const NODE_PAGE = 50
const shown = ref(NODE_PAGE)
const visible = computed(() => filtered.value.slice(0, shown.value))
function loadMore() { shown.value = Math.min(shown.value + NODE_PAGE, filtered.value.length) }
// provider 声明之后再建立 watch，避免 const 暂时性死区导致节点页白屏
watch([q, provider, delayFilter], () => { shown.value = NODE_PAGE })

onMounted(async () => {
  try { subNodesMap.value = await window.api.subNodes() } catch { /* 订阅节点缓存按需加载 */ }
})
</script>

<template>
  <div class="navbar">
    <div role="button" tabindex="0" v-kb class="nav-left" @click="back()" aria-label="nav-left"><span class="chevron-back"><Icon name="chevron-left" :size="20" /></span>返回</div>
    <div class="nav-title">节点</div>
    <div role="button" tabindex="0" v-kb class="nav-right" @click="refresh" aria-label="nav-right">刷新</div>
  </div>

  <div class="search-wrap">
    <span class="search-icon"><Icon name="search" :size="16" /></span>
    <input class="search-input" v-model="q" placeholder="搜索节点" />
  </div>

  <div class="section">
    <div class="group">
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">排序</div><div class="row-sub">测速完成后自动按延迟从低到高排序并记住</div></div>
        <div class="segmented" style="width:200px">
          <button :class="{ active: S.sortMode === 'default' }" @click="setSortMode('default')" aria-label="默认">默认</button>
          <button :class="{ active: S.sortMode === 'delay' }" @click="setSortMode('delay')" aria-label="按延迟">延迟</button>
          <button :class="{ active: S.sortMode === 'name' }" @click="setSortMode('name')" aria-label="按名称">名称</button>
        </div>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">筛选</div><div class="row-sub">当前显示 {{ filtered.length }} / {{ plainNodes.length }} 个</div></div>
        <div class="segmented" style="width:250px">
          <button :class="{ active: delayFilter === 'all' }" @click="delayFilter = 'all'" aria-label="全部节点">全部</button>
          <button :class="{ active: delayFilter === 'alive' }" @click="delayFilter = 'alive'" aria-label="仅可用节点">可用</button>
          <button :class="{ active: delayFilter === 'fast' }" @click="delayFilter = 'fast'" aria-label="仅低延迟节点">快</button>
          <button :class="{ active: delayFilter === 'timeout' }" @click="delayFilter = 'timeout'" aria-label="仅超时节点">超时</button>
        </div>
      </div>
    </div>
  </div>

  <div v-if="providers.length" class="section">
    <div class="group">
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">来源</div></div>
        <IosSelect v-model="provider" label="来源">
          <option value="">全部（{{ plainNodes.length }}）</option>
          <option v-for="p in providers" :key="p.key" :value="p.key">{{ p.name }}（{{ p.count }}）</option>
        </IosSelect>
      </div>
    </div>
  </div>

  <!-- 策略组：可切换出站，也可直接对分组测速 -->
  <div class="section" v-if="policyGroups.length">
    <div class="section-header">策略组（点击切换出站）</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb v-for="g in policyGroups" :key="g.name" class="node-row" :class="{ current: g.__self || g.name === currentNode() }" @click="g.__self ? undefined : selectNode(g.name)" aria-label="node-row">
        <div class="node-main">
          <div class="node-name">{{ g.name }}</div>
          <div class="node-meta">{{ g.type }} · {{ g.all?.length || 0 }} 个节点 · 当前 {{ g.now }}</div>
        </div>
        <span v-if="groupAvailable(g.name) >= 0" class="pill" :class="groupDelayClass(g.name)" title="最近一次分组测速可用节点数">{{ groupAvailable(g.name) }} 可用</span>
        <span v-else class="pill" :class="g.type === 'URLTest' ? 'fast' : 'none'">{{ g.type === 'URLTest' ? '自动' : '手动' }}</span>
        <button v-if="isTestableGroup(g)" class="btn btn-sm" :disabled="!!S.testingGroup" @click.stop="onGroupTest(g)" :aria-label="'测速分组 ' + g.name" title="测速：测试该策略组全部成员延迟">{{ S.testingGroup === g.name ? '…' : '测速' }}</button>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="segmented">
      <button class="active" aria-label="节点列表">节点 ({{ filtered.length }}/{{ plainNodes.length }})</button>
      <button @click="testAll" aria-label="全部测速">{{ S.testingAll ? '测速中…' : '全部测速' }}</button>
      <button :class="{ active: editMode }" @click="toggleEdit" aria-label="编辑节点">{{ editMode ? '完成' : '编辑' }}</button>
    </div>
  </div>

  <!-- 编辑态工具条：全选 / 复制 / 删除 / 折叠 -->
  <div v-if="editMode" class="section edit-bar">
    <div class="edit-bar-row">
      <button class="btn btn-sm" @click="toggleSelectAll" aria-label="全选或取消全选">{{ allVisibleSelected ? '取消全选' : '全选' }}</button>
      <span class="edit-count">已选 {{ selected.length }} 个</span>
      <button class="btn btn-sm" @click="copySelected" aria-label="复制所选节点链接">复制</button>
      <button class="btn btn-sm danger" @click="delDialog = true" aria-label="删除节点">删除</button>
      <button class="btn btn-sm" @click="openFold" aria-label="折叠为分类">折叠</button>
    </div>
  </div>

  <!-- 折叠分类：持久化在 settings.folders，重启后仍显示 -->
  <div class="section" v-if="folders.length">
    <div class="section-header">分类（已折叠 {{ folders.length }} 个）</div>
    <div class="group">
      <div v-for="f in folders" :key="f.id">
        <div role="button" tabindex="0" v-kb class="node-row folder-row" @click="toggleFolder(f.id)" aria-label="展开或折叠分类">
          <span class="folder-chev" :style="{ transform: openFolders[f.id] ? 'rotate(90deg)' : 'none' }"><Icon name="chevron-right" :size="16" /></span>
          <div class="node-main">
            <div class="node-name">{{ f.name }}</div>
            <div class="node-meta">{{ (f.names || []).length }} 个节点 · 点击展开</div>
          </div>
          <button class="btn btn-sm danger" @click.stop="removeFolder(f.id)" aria-label="删除分类">删除</button>
        </div>
        <div v-if="openFolders[f.id]" class="folder-body">
          <div v-if="!folderNodes(f).length" class="empty">分类内节点已不存在</div>
          <div role="button" tabindex="0" type="button" v-for="n in folderNodes(f)" :key="n.name" class="node-row" :class="{ current: n.name === currentNode() }"
            @click="onRowClick(n)" @keydown.enter.prevent="onRowClick(n)" @keydown.space.prevent="onRowClick(n)"
            @contextmenu.prevent="openNodeMenu($event, n)" aria-label="操作">
            <span v-if="editMode" class="check-box" :class="{ on: selected.includes(n.name) }"><Icon v-if="selected.includes(n.name)" name="check" :size="14" /></span>
            <div class="node-main">
              <div class="node-name">{{ n.name }}</div>
              <div class="node-meta">{{ n.type }} · {{ n.server }}:{{ n.port }}</div>
            </div>
            <span class="pill" :class="delayClass(n.name)">{{ delayText(n.name) || '--' }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">当前：{{ currentNode() || '未选择' }}</div>
    <div class="group">
      <div v-if="!filtered.length" class="empty">没有节点，请先到订阅页导入</div>
      <div role="button" tabindex="0" type="button" v-for="n in visible" :key="n.name" class="node-row" :class="{ current: n.name === currentNode(), selected: selected.includes(n.name) }"
        @click="onRowClick(n)" @keydown.enter.prevent="onRowClick(n)" @keydown.space.prevent="onRowClick(n)"
        @contextmenu.prevent="openNodeMenu($event, n)" :aria-label="'节点 ' + n.name">
        <span v-if="editMode" class="check-box" :class="{ on: selected.includes(n.name) }"><Icon v-if="selected.includes(n.name)" name="check" :size="14" /></span>
        <div class="node-main">
          <div class="node-name">{{ n.name }}</div>
          <div class="node-meta">{{ String(n.type || '').toUpperCase() }} · {{ n.server }}:{{ n.port }}</div>
        </div>
        <span class="pill" :class="delayClass(n.name)">{{ delayText(n.name) || '--' }}</span>
        <button v-if="!editMode" class="btn btn-sm" :disabled="S.testing"
          @click.stop="onTestClick(n.name)"
          @pointerdown.stop="startPress($event, n.name)"
          @pointerup.stop="endPress" @pointerleave="endPress" @pointercancel="endPress"
          aria-label="测速，长按可临时切换测试方法">测速</button>
      </div>
      <div v-if="filtered.length > shown" class="empty" style="cursor:pointer" @click="loadMore">
        显示更多（还有 {{ filtered.length - shown }} 个）
      </div>
    </div>
  </div>

  <!-- 节点右键菜单：连接 / 测试延迟 / 拷贝链接 / 二维码 / 复制节点 / 编辑 / 删除 -->
  <div v-if="nodeMenu" class="ctx-mask" role="button" tabindex="0" v-kb @click="nodeMenu = null" @contextmenu.prevent="nodeMenu = null" aria-label="关闭节点菜单">
    <div class="ctx-menu" :style="{ left: nodeMenu.x + 'px', top: nodeMenu.y + 'px' }">
      <div class="ctx-title">{{ nodeMenu.node.name }}</div>
      <button class="ctx-item" @click="menuConnect" aria-label="连接">连接</button>
      <button class="ctx-item" @click="menuTest" aria-label="测试延迟">测试延迟</button>
      <button class="ctx-item" @click="menuCopy" aria-label="拷贝链接">拷贝链接</button>
      <button class="ctx-item" @click="menuQr" aria-label="二维码">二维码</button>
      <button class="ctx-item" @click="menuChain" aria-label="代理通过">代理通过</button>
      <button class="ctx-item" @click="menuDuplicate" aria-label="复制节点">复制节点</button>
      <button class="ctx-item" @click="menuEdit" aria-label="编辑">编辑</button>
      <button class="ctx-item danger" @click="menuDelete" aria-label="删除">删除</button>
    </div>
  </div>

  <!-- 连通性测试长按：选择本次测试方法 -->
  <div v-if="methodMenu" class="ctx-mask" role="button" tabindex="0" v-kb @click="methodMenu = null" @contextmenu.prevent="methodMenu = null" aria-label="关闭测试方法菜单">
    <div class="ctx-menu method-menu" :style="{ left: methodMenu.x + 'px', top: methodMenu.y + 'px' }">
      <div class="ctx-title">{{ methodMenu.name }}</div>
      <button v-for="m in TEST_METHODS" :key="m" class="ctx-item" @click="pickTestMethod(m)" :aria-label="'用 ' + m + ' 测试'">{{ m }}</button>
    </div>
  </div>

  <!-- 代理通过/代理链 -->
  <div v-if="chainForm" class="sr-sheet-mask" @click="chainForm = null">
    <div class="sr-sheet" @click.stop>
      <div class="sr-sheet-title">代理通过 · {{ chainForm.name }}</div>
      <div class="section-footer" style="text-align:left;margin:8px 0">选择流量先经过的中转节点（写入 mihomo dialer-proxy）；当前节点不能选择自身。</div>
      <div class="group" style="margin-top:8px">
        <div class="row no-icon"><div class="row-main"><div class="row-title">中转节点</div></div>
          <IosSelect v-model="chainForm.via" label="代理通过节点" inline>
            <option value="">不使用（取消代理通过）</option>
            <option v-for="n in plainNodes.filter((x:any)=>x.name!==chainForm!.name)" :key="n.name" :value="n.name">{{ n.name }}</option>
          </IosSelect>
        </div>
      </div>
      <div class="sr-sheet-btns">
        <button class="sr-sheet-btn" @click="chainForm = null" aria-label="取消代理通过">取消</button>
        <button class="sr-sheet-btn primary" @click="saveChain" aria-label="保存代理通过">保存</button>
      </div>
    </div>
  </div>

  <!-- 编辑节点 -->
  <div v-if="editForm" class="sr-sheet-mask" @click="editForm = null">
    <div class="sr-sheet" @click.stop>
      <div class="sr-sheet-title">编辑节点</div>
      <div class="group" style="margin-top:10px">
        <div class="row"><div class="row-main"><input class="field" v-model="editForm.name" placeholder="节点名称" aria-label="节点名称" /></div></div>
        <div class="row"><div class="row-main"><input class="field" v-model="editForm.server" placeholder="服务器地址" aria-label="服务器地址" /></div></div>
        <div class="row"><div class="row-main"><input class="field" type="number" v-model.number="editForm.port" placeholder="端口" aria-label="端口" /></div></div>
      </div>
      <div class="sr-sheet-btns">
        <button class="sr-sheet-btn" @click="editForm = null" aria-label="取消">取消</button>
        <button class="sr-sheet-btn primary" @click="saveEdit" aria-label="保存">保存</button>
      </div>
    </div>
  </div>

  <!-- 二维码 -->
  <div v-if="qr" class="sr-sheet-mask" @click="qr = null">
    <div class="sr-sheet" @click.stop>
      <div class="sr-sheet-title">二维码 · {{ qr.name }}</div>
      <div class="qr-box" v-html="qr.svg"></div>
      <div class="section-footer" style="word-break:break-all;text-align:left;margin:8px 0">{{ qr.uri }}</div>
      <div class="sr-sheet-btns">
        <button class="sr-sheet-btn" @click="qr = null" aria-label="关闭">关闭</button>
        <button class="sr-sheet-btn primary" @click="copyQrUri" aria-label="复制节点链接">复制链接</button>
      </div>
    </div>
  </div>

  <!-- 删除二选一：删除全部 / 只删超时节点 -->
  <div v-if="delDialog" class="sr-sheet-mask" @click="delDialog = false">
    <div class="sr-sheet" @click.stop>
      <div class="sr-sheet-title">删除节点</div>
      <div class="section-footer" style="margin:8px 0;text-align:left">请选择删除方式，删除后无法撤销。</div>
      <div class="sr-sheet-btns" style="flex-direction:column">
        <button class="sr-sheet-btn danger" :disabled="delBusy" @click="removeAll" aria-label="删除全部节点">删除全部节点</button>
        <button class="sr-sheet-btn danger" :disabled="delBusy" @click="removeTimeouts" aria-label="只删超时节点">只删超时节点</button>
        <button class="sr-sheet-btn" @click="delDialog = false" aria-label="取消">取消</button>
      </div>
    </div>
  </div>

  <!-- 折叠为分类 -->
  <div v-if="foldForm" class="sr-sheet-mask" @click="foldForm = null">
    <div class="sr-sheet" @click.stop>
      <div class="sr-sheet-title">折叠为分类</div>
      <div class="group" style="margin-top:10px">
        <div class="row"><div class="row-main"><input class="field" v-model="foldForm.name" placeholder="分类名称" aria-label="分类名称" /></div></div>
      </div>
      <div class="sr-sheet-rows" style="margin-top:8px">
        <div role="button" tabindex="0" v-kb class="sr-sheet-row" @click="foldForm.source = 'selected'" aria-label="包含已选节点"><span>包含已选节点（{{ selected.length }}）</span><b v-if="foldForm.source === 'selected'">✓</b></div>
        <div role="button" tabindex="0" v-kb class="sr-sheet-row" @click="foldForm.source = 'local'" aria-label="包含本地节点"><span>包含全部本地节点</span><b v-if="foldForm.source === 'local'">✓</b></div>
        <div role="button" tabindex="0" v-kb class="sr-sheet-row" @click="foldForm.source = 'sub'" aria-label="包含订阅节点"><span>包含全部订阅节点</span><b v-if="foldForm.source === 'sub'">✓</b></div>
      </div>
      <div class="sr-sheet-btns">
        <button class="sr-sheet-btn" @click="foldForm = null" aria-label="取消">取消</button>
        <button class="sr-sheet-btn primary" @click="saveFold" aria-label="保存分类">保存</button>
      </div>
    </div>
  </div>
  <ConfirmSheet :open="!!deleteConfirm" title="删除节点"
    :message="'将从订阅或本地节点中移除「' + (deleteConfirm?.name || '') + '」，此操作不可撤销。'"
    confirm-text="删除" @cancel="deleteConfirm = null" @confirm="confirmDeleteNode" />
</template>
