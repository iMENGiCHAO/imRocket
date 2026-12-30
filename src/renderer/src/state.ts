import { reactive } from 'vue'
import { conciseTunError } from '../../shared/tun-error'

export type ToastKind = 'success' | 'error' | 'info' | 'loading'
export interface ToastOptions {
  kind?: ToastKind
  actionLabel?: string
  action?: () => void
  duration?: number
}

export interface AppState {
  page: string
  settings: any
  core: any
  proxies: any
  traffic: any
  delays: Record<string, number | 'timeout'>
  conns: any[]
  connsTotal: any
  logs: any[]
  subs: any[]
  rules: any[]
  toast: string
  toastErr: boolean
  toastKind: ToastKind
  toastId: number
  toastAction: { label: string; run: () => void } | null
  toastDuration: number
  toastPaused: boolean
  testingAll: boolean
  tunBusy: boolean
  testing: boolean
  testingGroup: string
  groupDelays: Record<string, Record<string, number | 'timeout'>>
  loaded: boolean
  sortMode: 'default' | 'delay' | 'name'
  /** 订阅页待执行动作：跨异步视图传递，避免 setTimeout 抢跑导致点击无效 */
  subsIntent: '' | 'add' | 'scan'
  /** 全局搜索弹层是否打开（⌘F / ⌘K） */
  searchOpen: boolean
  /** 系统代理与网络接管实时状态（只读检查结果） */
  proxyStatus: any
  /** 跨页打开日志页时预选的标签页（DNS 查询 / 运行日志） */
  logsTab?: '' | 'kernel' | 'dns'
  /** 正在接管系统代理 */
  proxyBusy: boolean
  /** 泄漏演练弹层是否打开 */
  leakDrillOpen: boolean
  /** 打开弹层后是否自动执行一次演练 */
  leakDrillAuto: boolean
  /** 最近一次泄漏演练报告（设置页 / 数据页 / 演练弹层共用，演练或清空后立即一致） */
  leakLatest: any
}

/** 页面栈：保证二级页能「返回上一级」，而不是乱跳 */
export const pageStack: string[] = []

export function go(page: string): void {
  if (S.page === page) return
  pageStack.push(S.page)
  S.page = page
}

/** 高级工具箱（?toolbox=1）里没有首页；返回栈为空时回到工具箱首页，避免落回重复的主控制台首页 */
const TOOLBOX_MODE = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('toolbox') === '1'

export function back(): void {
  const prev = pageStack.pop()
  S.page = prev || (TOOLBOX_MODE ? 'insights' : 'home')
}

export function switchTab(page: string): void {
  pageStack.length = 0
  S.page = page
}

export const S = reactive<AppState>({
  page: 'home',
  settings: null,
  core: null,
  proxies: null,
  traffic: { up: 0, down: 0, upTotal: 0, downTotal: 0, memory: 0, connections: 0 },
  delays: {},
  conns: [],
  connsTotal: { upload: 0, download: 0 },
  logs: [],
  subs: [],
  rules: [],
  toast: '',
  toastErr: false,
  toastKind: 'success',
  toastId: 0,
  toastAction: null,
  toastDuration: 0,
  toastPaused: false,
  testingAll: false,
  tunBusy: false,
  testing: false,
  testingGroup: '',
  groupDelays: {},
  loaded: false,
  sortMode: 'default',
  subsIntent: '',
  searchOpen: false,
  proxyStatus: null,
  proxyBusy: false,
  leakDrillOpen: false,
  leakDrillAuto: false,
  leakLatest: null
})

/** 延迟值：未测/超时排最后 */
export function delayRank(name: string): number {
  const v = S.delays[name]
  if (typeof v === 'number') return v
  if (v === 'timeout') return Number.MAX_SAFE_INTEGER
  // 重启后 S.delays 为空：回退到 mihomo /proxies 里保留的上次延迟历史，保证「根据 Ping 排序」立即生效
  const p: any = S.proxies?.proxies?.[name]
  const h = p?.history
  const d = Array.isArray(h) && h.length ? h[h.length - 1]?.delay : undefined
  if (typeof d === 'number' && d > 0) return d
  return Number.MAX_SAFE_INTEGER
}

/** 按当前排序模式排节点（SSOT：首页与节点页共用） */
export function sortNodes<T extends { name: string }>(list: T[]): T[] {
  const out = [...list]
  const mode = S.settings?.sortByPing ? 'delay' : S.sortMode
  if (mode === 'delay') out.sort((a, b) => delayRank(a.name) - delayRank(b.name))
  else if (mode === 'name') out.sort((a, b) => (a.name || '').localeCompare(b.name || ''))
  return out
}

export const TRAFFIC_HISTORY_POINTS = 48
/** 最近 48 秒实时速率采样：由 App 统一采样，切页不丢历史 */
export const trafficHistory = reactive({ up: [] as number[], down: [] as number[] })
export function recordTrafficHistory(up: number, down: number): void {
  trafficHistory.up.push(Number(up) || 0)
  trafficHistory.down.push(Number(down) || 0)
  if (trafficHistory.up.length > TRAFFIC_HISTORY_POINTS) trafficHistory.up.splice(0, trafficHistory.up.length - TRAFFIC_HISTORY_POINTS)
  if (trafficHistory.down.length > TRAFFIC_HISTORY_POINTS) trafficHistory.down.splice(0, trafficHistory.down.length - TRAFFIC_HISTORY_POINTS)
}

let toastTimer: any = null
let toastDeadline = 0
let toastRemaining = 0

function clearToastTimer(): void {
  if (toastTimer) { clearTimeout(toastTimer); toastTimer = null }
}
function scheduleToast(ms: number): void {
  clearToastTimer()
  toastDeadline = Date.now() + ms
  toastTimer = setTimeout(() => {
    S.toast = ''
    S.toastAction = null
    S.toastPaused = false
    toastDeadline = 0
    toastRemaining = 0
    toastTimer = null
  }, ms)
}

/**
 * 轻量胶囊提示：默认成功态，错误传 true（兼容旧调用）或 opts.kind='error'。
 * loading 态常驻直到被成功/失败提示替换；action 可附带一个即时操作按钮。
 */
export function toast(t: string, errOrOpts: boolean | ToastOptions = false): void {
  const opts: ToastOptions = typeof errOrOpts === 'boolean'
    ? { kind: errOrOpts ? 'error' : 'success' }
    : (errOrOpts || {})
  const kind = opts.kind || 'success'
  clearToastTimer()
  S.toast = t
  S.toastKind = kind
  S.toastErr = kind === 'error'
  S.toastAction = opts.action && opts.actionLabel ? { label: opts.actionLabel, run: opts.action } : null
  S.toastId += 1
  const duration = kind === 'loading' ? 0 : Math.max(1200, opts.duration ?? (kind === 'error' ? 4200 : 2600))
  S.toastDuration = duration
  S.toastPaused = false
  toastRemaining = duration
  if (duration > 0) scheduleToast(duration)
  else toastDeadline = 0
}

export function pauseToast(): void {
  if (!S.toast || S.toastPaused || !toastDeadline) return
  clearToastTimer()
  toastRemaining = Math.max(240, toastDeadline - Date.now())
  S.toastPaused = true
}

export function resumeToast(): void {
  if (!S.toast || !S.toastPaused) return
  S.toastPaused = false
  if (S.toastKind !== 'loading' && toastRemaining > 0) scheduleToast(toastRemaining)
}

function dismissToast(): void {
  clearToastTimer()
  S.toast = ''
  S.toastAction = null
  S.toastPaused = false
  S.toastDuration = 0
  toastDeadline = 0
  toastRemaining = 0
}

export function runToastAction(): void {
  const action = S.toastAction
  dismissToast()
  if (action) void action.run()
}

/** 打开泄漏演练弹层；auto=true 时组件挂载后自动跑一次演练 */
export function openLeakDrill(auto = true): void {
  S.leakDrillAuto = auto
  S.leakDrillOpen = true
}

/** 把最近一次泄漏演练结果同步到全局状态（演练完成 / 清空历史 / 进入页面时调用） */
export async function refreshLeakLatest(): Promise<void> {
  try {
    const list = await window.api.leakDrillHistory()
    S.leakLatest = Array.isArray(list) && list.length ? list[list.length - 1] : null
  } catch { /* 保留上次结果 */ }
}

/** 演练时间：当天只显示时分，跨天带月-日 */
export function fmtLeakTime(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  if (d.toDateString() === new Date().toDateString()) return hh + ':' + mm
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const dy = String(d.getDate()).padStart(2, '0')
  return mo + '-' + dy + ' ' + hh + ':' + mm
}

export async function loadSettings(): Promise<void> {
  S.settings = await window.api.getSettings()
  const st: any = S.settings || {}
  S.sortMode = st.sortByPing ? 'delay' : (st.sortMode === 'name' ? 'name' : st.sortMode === 'delay' ? 'delay' : 'default')
}

/** 切换排序模式并持久化（排序设置与按延迟排序联动） */
export async function setSortMode(mode: 'default' | 'delay' | 'name'): Promise<void> {
  S.sortMode = mode
  try {
    S.settings = await window.api.setSettings({ sortMode: mode, sortByPing: mode === 'delay' })
  } catch { /* 内存态已切换，落盘失败不阻断 */ }
}

/** 设置 > 订阅 > 根据 Ping 排序 开关：开=按延迟升序(超时最后)，关=恢复默认顺序 */
export async function toggleSortByPing(): Promise<void> {
  const next = !S.settings?.sortByPing
  const mode: 'default' | 'delay' | 'name' = next ? 'delay' : (S.settings?.sortMode === 'name' ? 'name' : 'default')
  try {
    S.settings = await window.api.setSettings({ sortByPing: next, sortMode: mode })
    S.sortMode = mode
    toast(next ? '已开启：根据 Ping 排序' : '已关闭：根据 Ping 排序')
  } catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}

export async function loadCore(): Promise<void> {
  S.core = await window.api.coreStatus()
}

/** 当前是否处于「其他代理/TUN 占用、iMrocket尚未接管」的共存状态 */
export function getProxyConflict(): any {
  if (!S.core?.running || S.settings?.tun?.enable) return null
  if ((S.settings?.sysProxyMode || 'auto') !== 'auto') return null
  const ps = S.proxyStatus
  if (!ps || ps.ownActive) return null
  if (ps.foreign) return ps.foreign
  if (ps.foreignTun) return { tun: true }
  return null
}

/** 只读刷新系统代理状态；失败时保留上次结果，不打断界面 */
export async function loadProxyStatus(): Promise<void> {
  try { S.proxyStatus = await window.api.inspectSysProxy() } catch { /* 保留上次状态 */ }
}

/** 用户明确的「由iMrocket接管」：可临时接管其他代理占用的系统代理，退出/关闭自动还原 */
export async function takeoverSysProxy(): Promise<void> {
  if (S.proxyBusy) return
  S.proxyBusy = true
  try {
    const r = await window.api.takeoverSysProxy()
    if (r?.ok) {
      try { S.settings = await window.api.getSettings() } catch { if (S.settings) S.settings.sysProxyOn = true }
      await loadCore()
      await loadProxyStatus()
      toast(r.service || '已接管系统代理')
    } else {
      toast(r?.message || '暂时无法接管系统代理', true)
      await loadProxyStatus()
    }
  } catch (e: any) {
    toast('暂时无法接管系统代理：' + (e.message || e), true)
  } finally { S.proxyBusy = false }
}

export async function loadProxies(): Promise<void> {
  try { S.proxies = await window.api.listProxies() } catch { S.proxies = null }
}

export async function loadSubs(): Promise<void> {
  S.subs = await window.api.listSubs()
}

export async function loadRules(): Promise<void> {
  try { const r = await window.api.listRules(); S.rules = r?.rules || [] } catch { S.rules = [] }
}

export function group(): any {
  return S.proxies?.proxies?.['PROXY'] || null
}

export function nodeList(): any[] {
  const g = group()
  if (!g) return []
  const all = S.proxies?.proxies || {}
  return (g.all || []).filter((n: string) => n !== 'AUTO').map((n: string) => all[n]).filter(Boolean)
}

export function currentNode(): string {
  return group()?.now || ''
}

export function delayClass(name: string): string {
  const d = S.delays[name]
  if (d === undefined) return 'none'
  if (d === 'timeout') return 'slow'
  if (d <= 200) return 'fast'
  if (d <= 500) return 'mid'
  return 'slow'
}

export function delayText(name: string): string {
  const d = S.delays[name]
  if (d === undefined) return ''
  if (d === 'timeout') return '超时'
  return d + ' ms'
}

export async function testOne(name: string, method?: 'CONNECT' | 'TCP' | 'ICMP'): Promise<void> {
  S.testing = true
  try {
    const r = await window.api.testDelay(name, method)
    S.delays[name] = (r && typeof r.delay === 'number' && r.delay > 0) ? r.delay : 'timeout'
  } catch { S.delays[name] = 'timeout' }
  S.testing = false
}

// 测速并发上限：300 个节点同时发请求会打满 CPU/网络/文件描述符
const TEST_CONCURRENCY = 16

export async function testAll(): Promise<void> {
  if (S.testingAll) return
  S.testingAll = true
  const list = nodeList()
  try {
    // 分批并发测速：每批 16 个，避免瞬时打满资源
    for (let i = 0; i < list.length; i += TEST_CONCURRENCY) {
      const batch = list.slice(i, i + TEST_CONCURRENCY)
      await Promise.all(batch.map(async (n: any) => {
        try {
          const r = await window.api.testDelay(n.name)
          S.delays[n.name] = typeof r?.delay === 'number' ? r.delay : 'timeout'
        } catch { S.delays[n.name] = 'timeout' }
      }))
      // 让出主线程，保持界面响应
      await new Promise((r) => setTimeout(r, 0))
    }
    const okCount = Object.values(S.delays).filter((d) => typeof d === 'number').length
    // 测速完自动按延迟从低到高重排并持久化（未测/超时排最后）；
    // 之前只改内存态，重启就回到默认顺序，几百个节点又要重新翻。
    const keepName = S.sortMode === 'name'
    if (!keepName) await setSortMode('delay')
    toast(okCount ? '测速完成：' + okCount + ' 个节点可用' + (keepName ? '' : '，已按延迟排序') : '全部节点测速失败', !okCount)
  } catch { toast('测速失败', true) }
  S.testingAll = false
}

export interface GroupTestResult {
  ok: boolean
  available: number
  total: number
  best: string
  bestDelay: number
  selected: boolean
  error: string
}

/** 分组测速：结果写入 S.groupDelays 共享给节点页/策略组页，具体节点延迟同步进 S.delays */
export async function runGroupTest(name: string, autoPick = false): Promise<GroupTestResult> {
  const fail = (error: string): GroupTestResult => ({ ok: false, available: 0, total: 0, best: '', bestDelay: 0, selected: false, error })
  if (!name) return fail('缺少分组名')
  if (S.testingGroup) return fail('正在测速：' + S.testingGroup)
  S.testingGroup = name
  try {
    const raw = await window.api.testGroup(name)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('测速失败')
    // mihomo 在组内全部节点超时的情况下返回 { message: "get delay: all proxies timeout" }，
    // 这不是测速接口失败，而是「测速完成但全部不可用」，应把每个成员标成超时而不是报错。
    const rawMsg = typeof (raw as any).message === 'string' ? (raw as any).message : ''
    if (rawMsg && !/timeout|deadline exceeded/i.test(rawMsg)) return fail(rawMsg)
    const r: any = rawMsg ? {} : raw
    const all = S.proxies?.proxies || {}
    const g = all[name]
    const members: string[] = Array.isArray(g?.all) ? g.all.map((x: any) => String(x)) : Object.keys(r)
    const map: Record<string, number | 'timeout'> = {}
    let available = 0, best = '', bestDelay = Infinity
    for (const n of members) {
      const d = r[n]
      const target = all[n]
      const concrete = !target || !Array.isArray(target.all)
      if (typeof d === 'number' && d > 0) {
        map[n] = d
        available++
        if (d < bestDelay) { best = n; bestDelay = d }
        if (concrete) S.delays[n] = d
      } else {
        map[n] = 'timeout'
        if (concrete) S.delays[n] = 'timeout'
      }
    }
    S.groupDelays[name] = map
    let selected = false
    if (autoPick && best) {
      try { await window.api.selectGroup(name, best); selected = true } catch { /* 自动组不支持手动指定时仅展示结果 */ }
    }
    // URLTest/Fallback 测速后内核可能已切到最快节点，刷新代理列表使当前节点同步
    if (available > 0) { try { await loadProxies() } catch { /* 忽略刷新失败 */ } }
    // 分组测速完成后自动切换为按延迟排序（持久化），展开的策略组成员立即可按快慢查看
    if (available > 0 && S.sortMode !== 'name') { try { await setSortMode('delay') } catch { /* 忽略 */ } }
    return { ok: true, available, total: members.length, best, bestDelay: Number.isFinite(bestDelay) ? bestDelay : 0, selected, error: '' }
  } catch (e: any) {
    return fail(String((e && e.message) || e || '测速失败'))
  } finally {
    S.testingGroup = ''
  }
}

export function groupAvailable(name: string): number {
  const m = S.groupDelays[name]
  if (!m) return -1
  return Object.values(m).filter((v) => typeof v === 'number').length
}

export function groupDelayClass(name: string): string {
  const m = S.groupDelays[name]
  if (!m) return 'none'
  const nums = Object.values(m).filter((v): v is number => typeof v === 'number')
  if (!nums.length) return 'slow'
  const best = Math.min(...nums)
  return best <= 200 ? 'fast' : best <= 500 ? 'mid' : 'slow'
}

/** 已手动锁定的节点名（空串=未锁定，允许智能选优自动切换） */
export function pinnedNode(): string {
  const raw = (S.settings as any)?.pinnedNode
  return typeof raw === 'string' ? raw.trim() : ''
}

/** 轻微刷新设置（仅更新 UI 所需字段，不触发额外弹窗） */
export async function reloadSettingsQuiet(): Promise<void> {
  try { S.settings = await window.api.getSettings() } catch { /* 保留上次设置 */ }
}

/** 手动选择节点：主进程自动写入 pinnedNode，成功后只更新状态与徽标，不再弹成功提示 */
export async function selectNode(name: string): Promise<void> {
  try {
    await window.api.selectProxy('PROXY', name)
    await Promise.all([loadProxies(), reloadSettingsQuiet()])
  } catch (e: any) { toast('切换失败：' + (e.message || e), true) }
}

/** 固定/锁定当前或指定节点，状态由主界面徽标展示，无弹窗 */
export async function pinCurrentNode(name?: string): Promise<void> {
  try {
    await window.api.pinNode(name)
    await Promise.all([loadProxies(), reloadSettingsQuiet()])
  } catch (e: any) { toast('锁定失败：' + (e.message || e), true) }
}

/** 解除锁定，恢复按智能选优策略自动跳转；无成功弹窗 */
export async function unpinNode(): Promise<void> {
  try {
    await window.api.unpinNode()
    await Promise.all([loadProxies(), reloadSettingsQuiet()])
  } catch (e: any) { toast('解除锁定失败：' + (e.message || e), true) }
}

export async function setMode(m: string): Promise<void> {
  try {
    await window.api.setMode(m)
    S.settings.mode = m
    toast('出站模式：' + ({ rule: '配置', global: '代理', direct: '直连', scene: '场景' } as any)[m])
  } catch (e: any) { toast('模式切换失败：' + (e.message || e), true) }
}

export async function toggleSysProxy(): Promise<void> {
  if (S.proxyBusy) return
  S.proxyBusy = true
  try {
    const next = !S.settings.sysProxyOn
    const r = await window.api.setSysProxy(next)
    S.settings.sysProxyOn = next
    if (next && r?.switchedFromTun) {
      if (S.settings.tun) S.settings.tun.enable = false
      await loadCore()
    }
    await loadProxyStatus()
    toast(next
      ? (r?.tookOverForeign ? '已由iMrocket接管系统代理，退出时自动恢复原代理' : (r?.switchedFromTun ? '已切换为系统代理（' : '系统代理已开启（') + (r.service || '') + '）')
      : '系统代理已关闭')
  } catch (e: any) { toast('系统代理暂时无法设置：' + (e.message || e), true); await loadProxyStatus() }
  finally { S.proxyBusy = false }
}

export async function toggleTun(): Promise<void> {
  if (S.tunBusy) return
  const next = !S.settings.tun?.enable
  S.tunBusy = true
  try {
    // 授权窗口由系统弹出，应用内只保留一条简短进度提示；详细说明留在设置行与日志里
    if (next) toast('等待管理员授权…', { kind: 'loading' })
    const r = await window.api.setTun(next)
    S.settings.tun = r
    if (next) S.settings.sysProxyOn = false
    await loadCore()
    toast(next ? 'TUN 模式已开启' : 'TUN 模式已关闭', { kind: 'success' })
  } catch (e: any) {
    toast(conciseTunError(e?.message || e), true)
    try { await Promise.all([loadSettings(), loadCore()]) } catch { /* 忽略刷新失败 */ }
  } finally {
    S.tunBusy = false
  }
}

export async function toggleConnect(): Promise<void> {
  try {
    // 以主进程实时状态为准：启动/重启瞬间渲染层的 S.core 事件可能尚未到达，
    // 若用旧状态判断会把「断开」点成「连接」，表现为开关点了没反应（E2E 实测竞态）。
    const live = await window.api.coreStatus()
    if (live?.running) {
      await window.api.coreStop()
      toast('已断开连接')
    } else {
      await window.api.coreStart()
      toast('已连接')
    }
    await Promise.all([loadCore(), loadProxies()])
  } catch (e: any) {
    toast('操作失败：' + (e.message || e), true)
  }
}

export async function restartCore(): Promise<void> {
  try { await window.api.coreRestart(); await loadCore(); await loadProxies(); toast('内核已重启') }
  catch (e: any) { toast('内核重启失败：' + (e.message || e), true) }
}

export function fmtBytes(n: number): string {
  if (!n) return '0 B'
  if (n < 1024) return n + ' B'
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB'
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB'
  return (n / 1073741824).toFixed(2) + ' GB'
}

export function fmtSpeed(n: number): string {
  if (!n) return '0 B/s'
  if (n < 1024) return n + ' B/s'
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB/s'
  return (n / 1048576).toFixed(2) + ' MB/s'
}

