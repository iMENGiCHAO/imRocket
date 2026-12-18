import { reactive } from 'vue'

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
  testingAll: boolean
  tunBusy: boolean
  testing: boolean
  testingGroup: string
  groupDelays: Record<string, Record<string, number | 'timeout'>>
  loaded: boolean
  sortMode: 'default' | 'delay' | 'name'
  /** 全局搜索弹层是否打开（⌘F / ⌘K） */
  searchOpen: boolean
}

/** 页面栈：保证二级页能「返回上一级」，而不是乱跳 */
export const pageStack: string[] = []

export function go(page: string): void {
  if (S.page === page) return
  pageStack.push(S.page)
  S.page = page
}

export function back(): void {
  const prev = pageStack.pop()
  S.page = prev || 'home'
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
  testingAll: false,
  tunBusy: false,
  testing: false,
  testingGroup: '',
  groupDelays: {},
  loaded: false,
  sortMode: 'default',
  searchOpen: false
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
export function toast(t: string, err = false): void {
  S.toast = t
  S.toastErr = err
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { S.toast = '' }, 3500)
}

export async function loadSettings(): Promise<void> {
  S.settings = await window.api.getSettings()
  const st: any = S.settings || {}
  S.sortMode = st.sortByPing ? 'delay' : (st.sortMode === 'name' ? 'name' : st.sortMode === 'delay' ? 'delay' : 'default')
}

/** 切换排序模式并持久化（小火箭设置 > 订阅 > 根据 Ping 排序 与之联动） */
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
    // 测速完自动按延迟从低到高重排并持久化（未测/超时排最后）—— 与 iOS 小火箭一致；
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

export async function selectNode(name: string): Promise<void> {
  try {
    await window.api.selectProxy('PROXY', name)
    await loadProxies()
    toast('已切换节点：' + name)
  } catch (e: any) { toast('切换失败：' + (e.message || e), true) }
}

export async function setMode(m: string): Promise<void> {
  try {
    await window.api.setMode(m)
    S.settings.mode = m
    toast('出站模式：' + ({ rule: '配置', global: '代理', direct: '直连', scene: '场景' } as any)[m])
  } catch (e: any) { toast('模式切换失败：' + (e.message || e), true) }
}

export async function toggleSysProxy(): Promise<void> {
  try {
    const next = !S.settings.sysProxyOn
    if (next && S.settings?.tun?.enable) {
      toast('TUN 模式已接管系统全部流量，无需再开系统代理；请先关闭 TUN 模式', true)
      return
    }
    const r = await window.api.setSysProxy(next)
    S.settings.sysProxyOn = next
    toast(next ? '系统代理已开启（' + (r.service || '') + '）' : '系统代理已关闭')
  } catch (e: any) { toast('系统代理设置失败：' + (e.message || e), true) }
}

export async function toggleTun(): Promise<void> {
  if (S.tunBusy) return
  const next = !S.settings.tun?.enable
  S.tunBusy = true
  try {
    // 开启 TUN 需要 root，会弹系统授权窗口；先告诉用户为什么，避免被突然弹窗吓到
    if (next) toast((S.settings?.sysProxyOn ? '开启 TUN 将自动关闭系统代理；' : '') + '首次启用 TUN 需要 Mac 管理员密码，即将弹出系统授权窗口')
    const r = await window.api.setTun(next)
    S.settings.tun = r
    if (next) S.settings.sysProxyOn = false
    await loadCore()
    toast(next ? 'TUN 模式已开启（已接管系统全部流量）' : 'TUN 模式已关闭')
  } catch (e: any) {
    toast('TUN 切换失败：' + (e.message || e), true)
    try { await Promise.all([loadSettings(), loadCore()]) } catch { /* 忽略刷新失败 */ }
  } finally {
    S.tunBusy = false
  }
}

export async function toggleConnect(): Promise<void> {
  try {
    if (S.core?.running) {
      await window.api.coreStop()
      toast('已断开连接')
    } else {
      await window.api.coreStart()
      toast('已连接')
    }
    await loadCore()
    await loadProxies()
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

