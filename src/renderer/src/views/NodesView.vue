<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { S, nodeList, currentNode, delayClass, delayText, delayRank, testOne, testAll, selectNode, loadProxies, loadSubs, toast, sortNodes, setSortMode, runGroupTest, groupAvailable, groupDelayClass, pinnedNode, unpinNode } from '../state'
import Icon from '../components/Icon.vue'
import NavBar from '../components/NavBar.vue'
import AppSheet from '../components/AppSheet.vue'
import ConfirmSheet from '../components/ConfirmSheet.vue'
import IosSelect from '../components/IosSelect.vue'
import qrcode from 'qrcode-generator'

const q = ref('')
const pinName = computed(() => pinnedNode())
async function handleUnpin() { await unpinNode() }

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
  // 刚滑完浏览器还会补发一次 click：吞掉它，保持滑开状态（iOS 同款）
  if (swipeJustDone) { swipeJustDone = false; return }
  // 左滑操作已展开时，点行先收起（iOS 同款语义），不误触发切换节点
  if (swipeOpen.value) { swipeOpen.value = ''; return }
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
type NodeEditForm = {
  oldName: string; type: string; name: string; server: string; port: number
  uuid: string; password: string; hadPassword: boolean; username: string; cipher: string; alterId: number
  sni: string; sniKey: 'sni' | 'servername' | ''
  sniWarning: string; suggestedSni: string
  network: string; transport: string; portRange: string
  tailscaleAuthKey: string; tailscaleHostname: string; tailscaleExitNode: string; tailscaleControlUrl: string
  tailscaleAcceptRoutes: boolean; tailscaleAllowLan: boolean; tailscaleEphemeral: boolean
  tls: boolean; skipCertVerify: boolean; udp: boolean
  flags: { uuid: boolean; password: boolean; username: boolean; cipher: boolean; alterId: boolean; sni: boolean; tls: boolean; skipCertVerify: boolean; udp: boolean }
}
const editForm = ref<NodeEditForm | null>(null)
const editBusy = ref(false)
const editError = ref('')
const qr = ref<{ name: string; uri: string; svg: string } | null>(null)

// ---- iOS / Instagram 式左滑快捷操作：左滑节点行露出「测速 / 复制链接」按钮 ----
const swipeOpen = ref<string>('')
let swipeStartX = 0
let swipeStartY = 0
let swipeTracking = false
let swipeDelta = 0
let swipeAxisLocked = false
let swipeJustDone = false
function onRowPointerDown(e: PointerEvent, _name: string) {
  if (editMode.value) return
  if (e.pointerType === 'mouse' && e.button !== 0) return
  swipeStartX = e.clientX
  swipeStartY = e.clientY
  swipeDelta = 0
  swipeAxisLocked = false
  swipeTracking = true
}
function onRowPointerMove(e: PointerEvent, name: string) {
  void name
  if (!swipeTracking) return
  const dx = e.clientX - swipeStartX
  const dy = e.clientY - swipeStartY
  if (!swipeAxisLocked) {
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
    swipeAxisLocked = true
    // 纵向为主：放弃左滑，交给页面滚动
    if (Math.abs(dy) > Math.abs(dx)) { swipeTracking = false; return }
  }
  if (dx < 0) swipeDelta = Math.max(-96, dx)
  else swipeDelta = Math.min(0, dx)
  if (swipeDelta < -24) swipeOpen.value = name
  else if (swipeOpen.value === name && swipeDelta > -8) swipeOpen.value = ''
}
function onRowPointerUp(name: string) {
  if (!swipeTracking) return
  swipeTracking = false
  if (swipeDelta <= -40) { swipeOpen.value = name; swipeJustDone = true }
  else if (swipeOpen.value === name) swipeOpen.value = ''
  swipeDelta = 0
  swipeAxisLocked = false
}
function onRowPointerCancel() { swipeTracking = false; swipeDelta = 0; swipeAxisLocked = false }
async function swipeCopy(name: string) {
  swipeOpen.value = ''
  try {
    const r = await window.api.shareNode(name)
    if (!r?.ok) { toast(r?.message || '该节点不支持生成分享链接', true); return }
    await navigator.clipboard.writeText(r.uri)
    toast('已复制节点链接')
  } catch (e: any) { toast('复制失败：' + (e.message || e), true) }
}
function swipeTest(name: string) { swipeOpen.value = ''; testOne(name) }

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
async function openNodeEdit(n: any) {
  nodeMenu.value = null
  let p: any = n
  let sniWarning = ''
  let suggestedSni = ''
  try {
    const r: any = await window.api.getNodeDetail(n.name)
    if (r?.ok && r.proxy) p = r.proxy
    if (r?.ok && typeof r.sniWarning === 'string') sniWarning = r.sniWarning
    if (r?.ok && typeof r.suggestedSni === 'string') suggestedSni = r.suggestedSni
  } catch { /* 退化为列表里可见字段 */ }
  const type = String(p.type || n.type || '').toLowerCase()
  const sniKey: 'sni' | 'servername' | '' = typeof p.sni === 'string' ? 'sni' : typeof p.servername === 'string' ? 'servername' : (['vless', 'trojan', 'vmess'].includes(type) ? 'sni' : '')
  editForm.value = {
    oldName: n.name,
    type,
    name: p.name || n.name,
    server: p.server || n.server || '',
    port: Number(p.port || n.port || 0),
    uuid: typeof p.uuid === 'string' ? p.uuid : '',
    password: typeof p.password === 'string' ? p.password : '',
    hadPassword: typeof p.password === 'string',
    username: typeof p.username === 'string' ? p.username : '',
    cipher: typeof p.cipher === 'string' ? p.cipher : '',
    alterId: Number.isFinite(Number(p.alterId)) ? Number(p.alterId) : 0,
    sni: sniKey ? String(p[sniKey] || '') : '',
    sniKey,
    sniWarning,
    suggestedSni,
    network: typeof p.network === 'string' ? p.network : '',
    transport: typeof p.transport === 'string' ? p.transport.toUpperCase() : '',
    portRange: typeof p['port-range'] === 'string' ? p['port-range'] : '',
    tailscaleAuthKey: typeof p['auth-key'] === 'string' ? p['auth-key'] : '',
    tailscaleHostname: typeof p.hostname === 'string' ? p.hostname : '',
    tailscaleExitNode: typeof p['exit-node'] === 'string' ? p['exit-node'] : '',
    tailscaleControlUrl: typeof p['control-url'] === 'string' ? p['control-url'] : '',
    tailscaleAcceptRoutes: p['accept-routes'] === undefined ? true : !!p['accept-routes'],
    tailscaleAllowLan: !!p['exit-node-allow-lan-access'],
    tailscaleEphemeral: !!p.ephemeral,
    tls: !!p.tls,
    skipCertVerify: !!p['skip-cert-verify'],
    udp: type === 'tailscale' ? p.udp !== false : !!p.udp,
    flags: {
      uuid: type !== 'tailscale' && (typeof p.uuid === 'string' || ['vmess', 'vless'].includes(type)),
      password: type !== 'tailscale' && (typeof p.password === 'string' || ['trojan', 'ss', 'ssr', 'hysteria', 'hysteria2', 'tuic', 'snell', 'anytls', 'socks5', 'http', 'mieru'].includes(type)),
      username: type !== 'tailscale' && (typeof p.username === 'string' || ['socks5', 'http', 'mieru'].includes(type)),
      cipher: type !== 'tailscale' && (typeof p.cipher === 'string' || ['ss', 'ssr', 'vmess'].includes(type)),
      alterId: type !== 'tailscale' && (p.alterId !== undefined || type === 'vmess'),
      sni: type !== 'tailscale' && (!!sniKey || !!sniWarning),
      tls: type !== 'tailscale' && ('tls' in p || !!sniKey),
      skipCertVerify: type !== 'tailscale' && 'skip-cert-verify' in p,
      udp: type !== 'tailscale' && 'udp' in p
    }
  }
  editError.value = ''
}
function quickFixSni() {
  const f = editForm.value
  if (!f || !f.suggestedSni) return
  f.sniKey = f.sniKey || 'sni'
  f.flags.sni = true
  f.sni = f.suggestedSni
  if (f.flags.tls) f.tls = true
  void saveEdit()
}
function menuEdit() {
  const m = nodeMenu.value; nodeMenu.value = null
  if (m) void openNodeEdit(m.node)
}
async function saveEdit() {
  const f = editForm.value
  if (!f) return
  editError.value = ''
  if (!f.name.trim()) { editError.value = '节点名称不能为空'; return }
  const isZeroTier = f.type === 'zerotier'
  const isTailscale = f.type === 'tailscale'
  const patch: Record<string, any> = { name: f.name.trim() }
  if (isTailscale) {
    const ak = f.tailscaleAuthKey.trim()
    if (ak.length < 8 || ak.length > 512 || /\s/.test(ak)) { editError.value = 'Tailscale Auth Key 不能为空且不能包含空白'; return }
    const host = f.tailscaleHostname.trim()
    if (host && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(host)) { editError.value = 'Tailscale Hostname 只能包含字母、数字和连字符'; return }
    const ex = f.tailscaleExitNode.trim()
    if (ex.length > 253 || /\s/.test(ex)) { editError.value = 'Tailscale Exit Node 格式不正确'; return }
    const ctl = f.tailscaleControlUrl.trim()
    if (ctl) {
      try {
        const u = new URL(ctl)
        if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) throw new Error('bad')
      } catch { editError.value = 'Tailscale Control URL 必须是 http(s) 地址'; return }
    }
    patch['auth-key'] = ak
    patch.hostname = host
    patch['exit-node'] = ex
    patch['control-url'] = ctl
    patch['accept-routes'] = !!f.tailscaleAcceptRoutes
    patch['exit-node-allow-lan-access'] = !!f.tailscaleAllowLan
    patch.ephemeral = !!f.tailscaleEphemeral
    patch.udp = !!f.udp
  } else if (isZeroTier) {
    const net = f.network.trim().toLowerCase()
    if (!/^[0-9a-f]{16}$/.test(net)) { editError.value = 'ZeroTier Network ID 必须是 16 位十六进制'; return }
    patch.network = net
  } else {
    if (!f.server.trim()) { editError.value = '服务器地址不能为空'; return }
    patch.server = f.server.trim()
    const pr = f.portRange.trim()
    if (f.type === 'mieru' && pr) {
      const m = pr.match(/^(\d{1,5})\s*[-:]\s*(\d{1,5})$/)
      if (!m || Number(m[1]) < 1 || Number(m[2]) > 65535 || Number(m[1]) > Number(m[2])) { editError.value = 'Mieru 端口范围格式应为 起始-结束（1-65535）'; return }
      patch['port-range'] = pr.replace(/\s+/g, '').replace(':', '-')
    } else {
      const port = Number(f.port)
      if (!Number.isInteger(port) || port < 1 || port > 65535) { editError.value = '端口必须在 1-65535 之间'; return }
      patch.port = port
    }
  }
  if (f.flags.uuid) {
    if (!f.uuid.trim()) { editError.value = 'UUID 不能为空'; return }
    patch.uuid = f.uuid.trim()
  }
  if (f.flags.password) {
    const mustPassword = ['trojan', 'ss', 'ssr', 'hysteria', 'hysteria2', 'tuic', 'snell', 'anytls', 'mieru'].includes(f.type)
    if (mustPassword && !f.password.trim()) { editError.value = f.type === 'mieru' ? 'Mieru 密码不能为空' : '密码不能为空'; return }
    if (f.hadPassword || f.password.trim()) patch.password = f.password.trim()
  }
  if (f.flags.username) {
    if (f.type === 'mieru' && !f.username.trim()) { editError.value = 'Mieru 用户名不能为空'; return }
    patch.username = f.username.trim()
  }
  if (f.type === 'mieru') {
    const tr = f.transport.trim().toUpperCase()
    if (tr !== 'TCP' && tr !== 'UDP') { editError.value = 'Mieru 传输方式必须是 TCP 或 UDP'; return }
    patch.transport = tr
  }
  if (f.flags.cipher && f.cipher.trim()) patch.cipher = f.cipher.trim()
  if (f.flags.alterId) {
    const a = Number(f.alterId)
    if (!Number.isInteger(a) || a < 0 || a > 65535) { editError.value = 'alterId 必须是 0-65535 的整数'; return }
    patch.alterId = a
  }
  if (f.flags.sni && f.sniKey) patch[f.sniKey] = f.sni.trim()
  if (f.flags.tls) patch.tls = !!f.tls
  if (f.flags.skipCertVerify) patch['skip-cert-verify'] = !!f.skipCertVerify
  if (f.flags.udp) patch.udp = !!f.udp
  editBusy.value = true
  try {
    const r = await window.api.updateNode({ name: f.oldName, patch })
    if (!r?.ok) { editError.value = r?.message || '保存失败'; return }
    editForm.value = null
    toast('节点已保存：' + r.name)
    await loadProxies(); await loadSubs()
  } catch (e: any) { editError.value = '保存失败：' + (e.message || e) } finally { editBusy.value = false }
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

async function refresh() {
  await loadProxies(); await loadSubs()
  try { subNodesMap.value = await window.api.subNodes() } catch { /* 保留上次分组 */ }
  toast('节点列表已刷新')
}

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

// 按订阅链接来源分组：与 Mac 主打版一致，节点名沿用 sub:nodes 的去重命名；未归属节点单独成组
const subCollapsed = ref<Record<string, boolean>>({})
function toggleSub(id: string) { subCollapsed.value = { ...subCollapsed.value, [id]: !subCollapsed.value[id] } }
const subGroups = computed<any[]>(() => {
  const byName = new Map<string, any>()
  for (const n of filtered.value) byName.set(n.name, n)
  const used = new Set<string>()
  const groups: any[] = []
  for (const sub of S.subs || []) {
    const rows = subNodesMap.value[sub.id] || []
    const items: any[] = []
    for (const row of rows) {
      const name = String((row && row.name) || '')
      if (!name || used.has(name)) continue
      const n = byName.get(name)
      if (n) { used.add(name); items.push(n) }
    }
    if (items.length) groups.push({ id: String(sub.id || ('sub-' + groups.length)), name: String(sub.name || '订阅'), items })
  }
  const rest = filtered.value.filter((n: any) => !used.has(n.name))
  if (rest.length) groups.push({ id: '__other__', name: '其他节点', items: rest })
  return groups
})
// 窗口化：300 节点全渲染会吃内存，只先渲染前 50 个（按分组顺序共享预算）
const NODE_PAGE = 50
const shown = ref(NODE_PAGE)
const visibleGroups = computed<any[]>(() => {
  let budget = shown.value
  const out: any[] = []
  for (const g of subGroups.value) {
    if (budget <= 0) break
    const items = subCollapsed.value[g.id] ? [] : g.items.slice(0, budget)
    if (!subCollapsed.value[g.id]) budget -= items.length
    out.push({ ...g, items })
  }
  return out
})
function loadMore() { shown.value = Math.min(shown.value + NODE_PAGE, filtered.value.length) }
// provider 声明之后再建立 watch，避免 const 暂时性死区导致节点页白屏
watch([q, provider, delayFilter], () => { shown.value = NODE_PAGE })

function onFocusNode(e: Event) {
  const name = String((e as CustomEvent).detail || '')
  if (name) q.value = name
}
onBeforeUnmount(() => window.removeEventListener('xhj-focus-node', onFocusNode))
onMounted(async () => {
  window.addEventListener('xhj-focus-node', onFocusNode)
  const pending = (window as any).__xhjFocusNode
  if (pending) { delete (window as any).__xhjFocusNode; q.value = String(pending) }
  try { subNodesMap.value = await window.api.subNodes() } catch { /* 订阅节点缓存按需加载 */ }
})
</script>

<template>
  <NavBar title="节点" right-text="刷新" @right="refresh" />

  <div class="search-wrap">
    <span class="search-icon"><Icon name="search" :size="16" /></span>
    <input class="search-input" v-model="q" placeholder="搜索节点" />
  </div>

  <div class="section">
    <div class="group">
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">排序</div><div class="row-sub">测速后自动排序</div></div>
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
          <div class="node-name" data-no-i18n>{{ g.name }}</div>
          <div class="node-meta">{{ g.type }} · {{ g.all?.length || 0 }} 个节点 · 当前 {{ g.now }}</div>
        </div>
        <span v-if="groupAvailable(g.name) >= 0" class="pill" :class="groupDelayClass(g.name)" title="最近一次分组测速可用节点数">{{ groupAvailable(g.name) }} 可用</span>
        <span v-else class="pill" :class="g.type === 'URLTest' ? 'fast' : 'none'">{{ g.type === 'URLTest' ? '自动' : '手动' }}</span>
        <button v-if="isTestableGroup(g)" class="btn btn-sm" :disabled="!!S.testingGroup" @click.stop="onGroupTest(g)" :aria-label="'测速分组 ' + g.name" title="测速：测试该策略组全部成员延迟">{{ S.testingGroup === g.name ? '…' : '测速' }}</button>
      </div>
    </div>
  </div>

  <div class="section nodes-toolbar">
    <div class="nodes-count">节点<b>{{ filtered.length }}</b><span>/ {{ plainNodes.length }}</span></div>
    <div class="nodes-actions">
      <button class="btn btn-sm" @click="testAll" aria-label="全部测速">{{ S.testingAll ? '测速中…' : '全部测速' }}</button>
      <button class="btn btn-sm" :class="{ primary: editMode }" @click="toggleEdit" aria-label="编辑节点">{{ editMode ? '完成' : '编辑' }}</button>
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
            <div class="node-name" data-no-i18n>{{ f.name }}</div>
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
              <div class="node-name" data-no-i18n>{{ n.name }}<span v-if="pinName === n.name" class="node-pin-tag">已锁定</span></div>
              <div class="node-meta">{{ String(n.type || '').toUpperCase() }}<template v-if="n.server"> · {{ n.server }}{{ n.port ? ':' + n.port : '' }}</template></div>
            </div>
            <span class="pill" :class="delayClass(n.name)">{{ delayText(n.name) || '--' }}</span>
            <button v-if="!editMode" class="node-edit-btn" @click.stop="openNodeEdit(n)" :aria-label="'编辑节点 ' + n.name"><Icon name="edit" :size="15" /></button>
          </div>
        </div>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-header nodes-current-head">当前：{{ currentNode() || '未选择' }}<button v-if="pinName" type="button" class="node-pin-btn" @click="handleUnpin" aria-label="解除节点锁定" :title="'已锁定 ' + pinName + '，点击解除锁定'"><Icon name="shield" :size="12" />已锁定 · 解除</button></div>
    <div v-if="!filtered.length" class="group"><div class="empty">没有节点，请先到订阅页导入</div></div>
    <div v-for="g in visibleGroups" :key="g.id" class="group node-sub-group">
      <div role="button" tabindex="0" v-kb class="node-row folder-row" @click="toggleSub(g.id)" :aria-label="'展开或折叠订阅分组 ' + g.name">
        <span class="folder-chev" :style="{ transform: subCollapsed[g.id] ? 'none' : 'rotate(90deg)' }"><Icon name="chevron-right" :size="16" /></span>
        <div class="node-main">
          <div class="node-name" data-no-i18n>{{ g.name }}</div>
          <div class="node-meta">{{ g.items.length }} 个节点 · 点击{{ subCollapsed[g.id] ? '展开' : '收起' }}</div>
        </div>
      </div>
      <template v-if="!subCollapsed[g.id]">
        <div v-for="n in g.items" :key="n.name" class="node-swipe-wrap" :class="{ open: swipeOpen === n.name }">
          <div class="node-swipe-actions" aria-hidden="true">
            <button type="button" class="node-swipe-btn test" @click.stop="swipeTest(n.name)" :aria-label="'测速 ' + n.name"><Icon name="gauge" :size="16" />测速</button>
            <button type="button" class="node-swipe-btn copy" @click.stop="swipeCopy(n.name)" :aria-label="'复制链接 ' + n.name"><Icon name="link" :size="16" />链接</button>
          </div>
          <div role="button" tabindex="0" type="button" class="node-row" :class="{ current: n.name === currentNode(), selected: selected.includes(n.name), swiping: swipeOpen === n.name }"
            @click="onRowClick(n)" @keydown.enter.prevent="onRowClick(n)" @keydown.space.prevent="onRowClick(n)"
            @contextmenu.prevent="openNodeMenu($event, n)" :aria-label="'节点 ' + n.name"
            @pointerdown="onRowPointerDown($event, n.name)" @pointermove="onRowPointerMove($event, n.name)"
            @pointerup="onRowPointerUp(n.name)" @pointercancel="onRowPointerCancel">
            <span v-if="editMode" class="check-box" :class="{ on: selected.includes(n.name) }"><Icon v-if="selected.includes(n.name)" name="check" :size="14" /></span>
            <div class="node-main">
              <div class="node-name" data-no-i18n>{{ n.name }}<span v-if="pinName === n.name" class="node-pin-tag">已锁定</span></div>
              <div class="node-meta">{{ String(n.type || '').toUpperCase() }}<template v-if="n.server"> · {{ n.server }}{{ n.port ? ':' + n.port : '' }}</template></div>
            </div>
            <button v-if="!editMode" type="button" class="pill nd-pill-btn" :class="delayClass(n.name)" :disabled="S.testing"
              @click.stop="onTestClick(n.name)"
              @pointerdown.stop="startPress($event, n.name)"
              @pointerup.stop="endPress" @pointerleave="endPress" @pointercancel="endPress"
              title="点击测速该节点，长按切换测试方法" :aria-label="'测速节点 ' + n.name">{{ delayText(n.name) || '测速' }}</button>
            <span v-else class="pill" :class="delayClass(n.name)">{{ delayText(n.name) || '--' }}</span>
            <button v-if="!editMode" class="node-edit-btn" @click.stop="openNodeEdit(n)" :aria-label="'编辑节点 ' + n.name"><Icon name="edit" :size="15" /></button>
          </div>
        </div>
      </template>
    </div>
    <div v-if="filtered.length > shown" class="group"><div role="button" tabindex="0" v-kb class="empty load-more-node" @click="loadMore" aria-label="显示更多节点">
      显示更多（还有 {{ filtered.length - shown }} 个）
    </div></div>
  </div>

  <!-- 节点右键菜单：连接 / 测试延迟 / 拷贝链接 / 二维码 / 复制节点 / 编辑 / 删除 -->
  <div v-if="nodeMenu" class="ctx-mask" role="button" tabindex="0" v-kb @click="nodeMenu = null" @contextmenu.prevent="nodeMenu = null" aria-label="关闭节点菜单">
    <div class="ctx-menu" :style="{ left: nodeMenu.x + 'px', top: nodeMenu.y + 'px' }">
      <div class="ctx-title" data-no-i18n>{{ nodeMenu.node.name }}</div>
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
  <AppSheet v-if="chainForm" @close="chainForm = null">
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
  </AppSheet>

  <!-- 编辑节点 -->
  <AppSheet v-if="editForm" @close="editForm = null" sheet-class="edit-sheet">
    <div class="edit-head">
      <div>
        <div class="sr-sheet-title">编辑节点</div>
        <div class="edit-sub">修改后立即写回订阅并热重载</div>
      </div>
      <span v-if="editForm.type" class="edit-type-pill">{{ editForm.type.toUpperCase() }}</span>
    </div>

    <div v-if="editForm.sniWarning" class="edit-sni-warn" role="alert">
      <div class="edit-sni-warn-text">{{ editForm.sniWarning }}</div>
      <button v-if="editForm.suggestedSni" class="edit-sni-warn-btn" :disabled="editBusy" @click="quickFixSni" aria-label="一键补全 SNI">一键补全 SNI：{{ editForm.suggestedSni }}</button>
    </div>

    <div class="edit-block">
      <div class="edit-block-title">基础信息</div>
      <label class="edit-field"><span>节点名称</span><input class="field" v-model="editForm.name" placeholder="节点名称" aria-label="节点名称" /></label>
      <label v-if="editForm.type === 'zerotier'" class="edit-field"><span>Network ID</span><input class="field" v-model="editForm.network" placeholder="16 位十六进制 Network ID" aria-label="ZeroTier Network ID" autocomplete="off" spellcheck="false" /></label>
      <div v-else-if="editForm.type !== 'tailscale'" class="edit-two">
        <label class="edit-field"><span>服务器地址</span><input class="field" v-model="editForm.server" placeholder="服务器地址" aria-label="服务器地址" autocomplete="off" spellcheck="false" /></label>
        <label class="edit-field edit-port"><span>端口</span><input class="field" type="number" v-model.number="editForm.port" placeholder="端口" aria-label="端口" /></label>
      </div>
    </div>

    <div v-if="editForm.type === 'tailscale'" class="edit-block">
      <div class="edit-block-title">Tailscale</div>
      <label class="edit-field"><span>Auth Key</span><input class="field" type="password" v-model="editForm.tailscaleAuthKey" placeholder="tskey-auth-…" aria-label="Tailscale Auth Key" autocomplete="off" spellcheck="false" /></label>
      <div class="edit-two">
        <label class="edit-field"><span>Hostname（可选）</span><input class="field" v-model="editForm.tailscaleHostname" placeholder="留空自动生成" aria-label="Tailscale Hostname" autocomplete="off" spellcheck="false" /></label>
        <label class="edit-field"><span>Exit Node（可选）</span><input class="field" v-model="editForm.tailscaleExitNode" placeholder="例如 nas-1" aria-label="Tailscale Exit Node" autocomplete="off" spellcheck="false" /></label>
      </div>
      <label class="edit-field"><span>Control URL（可选）</span><input class="field" v-model="editForm.tailscaleControlUrl" placeholder="https://controlplane.tailscale.com" aria-label="Tailscale Control URL" autocomplete="off" spellcheck="false" /></label>
      <div class="edit-switches">
        <label class="edit-switch"><input type="checkbox" v-model="editForm.tailscaleAcceptRoutes" aria-label="接受子网路由" /><span>接受子网路由</span></label>
        <label class="edit-switch"><input type="checkbox" v-model="editForm.tailscaleAllowLan" aria-label="允许访问 Exit Node 局域网" /><span>允许访问 Exit Node 局域网</span></label>
        <label class="edit-switch"><input type="checkbox" v-model="editForm.tailscaleEphemeral" aria-label="临时设备" /><span>临时设备</span></label>
        <label class="edit-switch"><input type="checkbox" v-model="editForm.udp" aria-label="启用 UDP" /><span>启用 UDP</span></label>
      </div>
    </div>

    <div v-if="editForm.flags.uuid || editForm.flags.password || editForm.flags.username || editForm.flags.cipher || editForm.flags.alterId || editForm.flags.sni || editForm.flags.tls || editForm.flags.skipCertVerify || editForm.flags.udp || editForm.type === 'mieru'" class="edit-block">
      <div class="edit-block-title">协议与凭据</div>
      <label v-if="editForm.flags.uuid" class="edit-field"><span>UUID</span><input class="field" v-model="editForm.uuid" placeholder="UUID" aria-label="UUID" autocomplete="off" spellcheck="false" /></label>
      <label v-if="editForm.flags.password" class="edit-field"><span>密码</span><input class="field" v-model="editForm.password" placeholder="密码" aria-label="节点密码" autocomplete="off" spellcheck="false" /></label>
      <label v-if="editForm.flags.username" class="edit-field"><span>用户名</span><input class="field" v-model="editForm.username" placeholder="用户名" aria-label="用户名" autocomplete="off" spellcheck="false" /></label>
      <div v-if="editForm.flags.cipher || editForm.flags.alterId" class="edit-two">
        <label v-if="editForm.flags.cipher" class="edit-field"><span>加密方式</span><input class="field" v-model="editForm.cipher" placeholder="加密方式" aria-label="加密方式" autocomplete="off" spellcheck="false" /></label>
        <label v-if="editForm.flags.alterId" class="edit-field edit-port"><span>alterId</span><input class="field" type="number" v-model.number="editForm.alterId" placeholder="0" aria-label="alterId" /></label>
      </div>
      <label v-if="editForm.type === 'mieru'" class="edit-field"><span>端口范围（可选，与端口二选一）</span><input class="field" v-model="editForm.portRange" placeholder="例如 20000-30000" aria-label="Mieru 端口范围" autocomplete="off" spellcheck="false" /></label>
      <label v-if="editForm.type === 'mieru'" class="edit-field"><span>传输协议（TCP / UDP）</span>
        <select class="field" v-model="editForm.transport" aria-label="Mieru 传输协议">
          <option value="TCP">TCP</option>
          <option value="UDP">UDP</option>
        </select>
      </label>
      <label v-if="editForm.flags.sni && editForm.sniKey" class="edit-field"><span>SNI / 服务器名称</span><input class="field" v-model="editForm.sni" placeholder="例如 example.com" aria-label="SNI" autocomplete="off" spellcheck="false" /></label>
      <div v-if="editForm.flags.tls || editForm.flags.skipCertVerify || editForm.flags.udp" class="edit-switches">
        <label v-if="editForm.flags.tls" class="edit-switch"><input type="checkbox" v-model="editForm.tls" aria-label="启用 TLS" /><span>启用 TLS</span></label>
        <label v-if="editForm.flags.skipCertVerify" class="edit-switch"><input type="checkbox" v-model="editForm.skipCertVerify" aria-label="跳过证书校验" /><span>跳过证书校验</span></label>
        <label v-if="editForm.flags.udp" class="edit-switch"><input type="checkbox" v-model="editForm.udp" aria-label="启用 UDP" /><span>启用 UDP</span></label>
      </div>
    </div>

    <div v-if="editError" class="edit-error" role="alert">{{ editError }}</div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="editForm = null" aria-label="取消">取消</button>
      <button class="sr-sheet-btn primary" :disabled="editBusy" @click="saveEdit" aria-label="保存">{{ editBusy ? '保存中…' : '保存' }}</button>
    </div>
  </AppSheet>

  <!-- 二维码 -->
  <AppSheet v-if="qr" @close="qr = null">
    <div class="sr-sheet-title">二维码 · {{ qr.name }}</div>
    <!-- eslint-disable-next-line vue/no-v-html -- 二维码 SVG 由本地 qrcode-generator 生成，内容可信 -->
    <div class="qr-box" v-html="qr.svg"></div>
    <div class="section-footer" style="word-break:break-all;text-align:left;margin:8px 0">{{ qr.uri }}</div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="qr = null" aria-label="关闭">关闭</button>
      <button class="sr-sheet-btn primary" @click="copyQrUri" aria-label="复制节点链接">复制链接</button>
    </div>
  </AppSheet>

  <!-- 删除二选一：删除全部 / 只删超时节点 -->
  <AppSheet v-if="delDialog" @close="delDialog = false">
    <div class="sr-sheet-title">删除节点</div>
    <div class="section-footer" style="margin:8px 0;text-align:left">请选择删除方式，删除后无法撤销。</div>
    <div class="sr-sheet-btns" style="flex-direction:column">
      <button class="sr-sheet-btn danger" :disabled="delBusy" @click="removeAll" aria-label="删除全部节点">删除全部节点</button>
      <button class="sr-sheet-btn danger" :disabled="delBusy" @click="removeTimeouts" aria-label="只删超时节点">只删超时节点</button>
      <button class="sr-sheet-btn" @click="delDialog = false" aria-label="取消">取消</button>
    </div>
  </AppSheet>

  <!-- 折叠为分类 -->
  <AppSheet v-if="foldForm" @close="foldForm = null">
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
  </AppSheet>
  <ConfirmSheet :open="!!deleteConfirm" title="删除节点"
    :message="'将从订阅或本地节点中移除「' + (deleteConfirm?.name || '') + '」，此操作不可撤销。'"
    confirm-text="删除" @cancel="deleteConfirm = null" @confirm="confirmDeleteNode" />
</template>

<style scoped>
.nodes-toolbar {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  margin-top: 14px;
}
.nodes-count { padding-left: 4px; font-size: 13px; color: var(--secondary); font-weight: 500; }
.nodes-count b {
  font-size: 17px; font-weight: 600; color: var(--label);
  margin: 0 2px 0 6px; font-variant-numeric: tabular-nums;
}
.nodes-count span { color: var(--tertiary); }
.nodes-actions { display: flex; align-items: center; gap: 8px; }

.node-edit-btn {
  flex: none; width: 30px; height: 30px; border: 0; border-radius: 9px;
  display: inline-flex; align-items: center; justify-content: center;
  background: var(--fill); color: var(--secondary); cursor: pointer;
  transition: background .15s ease, color .15s ease;
}
.node-edit-btn:hover { background: var(--fill2); color: var(--label); }
.node-edit-btn:active { transform: scale(.95); }

.edit-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; padding: 2px 44px 8px 2px; }
.edit-head .sr-sheet-title { padding: 0; text-align: left; }
.edit-sub { margin-top: 4px; font-size: 12px; color: var(--tertiary); }
.edit-type-pill {
  flex: none; padding: 4px 9px; border-radius: 999px;
  font-size: 11px; font-weight: 700; letter-spacing: .04em;
  color: var(--blue); background: var(--inner-sm-bg, var(--fill));
}
.edit-block {
  margin-top: 10px; padding: 12px 12px 4px; border-radius: 14px;
  background: var(--fill); border: 0.5px solid var(--inner-border, var(--sep));
}
.edit-block-title { margin-bottom: 8px; font-size: 11px; font-weight: 700; letter-spacing: .05em; color: var(--tertiary); }
.edit-field { display: block; margin-bottom: 10px; }
.edit-field > span { display: block; margin: 0 0 5px 2px; font-size: 12px; font-weight: 600; color: var(--secondary); }
.edit-field .field {
  width: 100%; box-sizing: border-box; min-height: 38px; padding: 8px 10px;
  border-radius: 10px; border: 0.5px solid var(--inner-border, var(--border));
  background: var(--card); color: var(--label); font-size: 14px;
}
.edit-two { display: flex; gap: 8px; }
.edit-two .edit-field { flex: 1; min-width: 0; }
.edit-two .edit-port { max-width: 108px; }
.edit-switches { display: flex; flex-wrap: wrap; gap: 8px 14px; padding: 2px 2px 8px; }
.edit-switch { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--label); }
.edit-switch input { width: 16px; height: 16px; accent-color: var(--blue); }
.edit-sni-warn { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; padding: 10px 12px; border-radius: 10px; background: color-mix(in srgb, #f59e0b 12%, transparent); border: 1px solid color-mix(in srgb, #f59e0b 30%, transparent); }
.edit-sni-warn-text { font-size: 12px; line-height: 1.5; color: var(--primary, #1f2328); }
.edit-sni-warn-btn { align-self: flex-start; border: none; background: none; padding: 0; font-size: 12px; font-weight: 700; color: var(--accent, #0a84ff); cursor: pointer; }
.edit-error {
  margin-top: 10px; padding: 8px 10px; border-radius: 10px;
  font-size: 12.5px; color: var(--red); background: var(--red-tint);
}
.load-more-node { color: var(--blue); font-weight: 500; cursor: pointer; }
.load-more-node:active { background: var(--fill); }

.node-pin-tag {
  display: inline-flex; align-items: center; height: 18px; padding: 0 6px; margin-left: 6px; border-radius: 999px;
  background: rgba(255, 159, 10, .16); color: #c26a00; font-size: 10px; font-weight: 700; vertical-align: middle;
}
.nodes-current-head { display: flex; align-items: center; gap: 8px; }
.node-pin-btn {
  display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border-radius: 999px;
  border: 0.5px solid rgba(255, 159, 10, .45); background: rgba(255, 159, 10, .14); color: #c26a00;
  font-size: 11px; font-weight: 700; cursor: pointer;
}
</style>
