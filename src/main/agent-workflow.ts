/**
 * AI 智能体工作流（v1.4）：一键自愈。
 * 不依赖 Electron，所有系统动作由外部注入，便于单测与在 MCP/控制通道复用。
 *
 * 修复顺序（只做安全、可回读的动作）：
 *  1. 直连模式 / 无节点 → 不乱动；
 *  2. 内核没跑、系统代理/TUN 未接管、系统代理失效 → connect 一次；
 *  3. 内核在跑但当前节点延迟不通 → pickFastest 切最低延迟节点；
 *  4. 全部节点不可用 → disconnect 还原直连，先让人能上网；
 *  5. 回读最终状态，返回 remaining 问题清单（是否 repaired）。
 */

export interface AutoHealStatus {
  coreRunning?: boolean
  mode?: string
  node?: string
  sysProxyOn?: boolean
  sysProxyActive?: boolean
  tunEnabled?: boolean
  tunActive?: boolean
  exitIp?: string
  [k: string]: any
}

export interface AutoHealStep {
  action: 'connect' | 'disconnect' | 'pick_fastest' | 'none'
  ok: boolean
  detail: string
  data?: any
}

export interface AutoHealResult {
  ok: true
  repaired: boolean
  changed: boolean
  summary: string
  steps: AutoHealStep[]
  before: AutoHealStatus
  after: AutoHealStatus
  remaining: string[]
  durationMs: number
}

export interface AutoHealDeps {
  getStatus: () => Promise<AutoHealStatus>
  connect: () => Promise<{ ok: boolean; message?: string }>
  disconnect: () => Promise<{ ok: boolean; message?: string }>
  pickFastest: () => Promise<{ ok: boolean; name?: string; delay?: number; message?: string; [k: string]: any }>
  testDelay: (name: string) => Promise<{ ok?: boolean; delay?: number; message?: string; [k: string]: any }>
  now?: () => number
}

export function trafficCaptured(s: AutoHealStatus): boolean {
  // tunActive 是 v1.4 新增的实际生效字段；旧调用方只传 tunEnabled 时按“配置了 TUN”兼容
  if (s.tunActive === true) return true
  if (s.tunActive === undefined && s.tunEnabled === true) return true
  return !!s.sysProxyOn && s.sysProxyActive !== false
}

export function remainingIssues(s: AutoHealStatus): string[] {
  const out: string[] = []
  if (!s.coreRunning) out.push('内核未运行')
  const direct = s.mode === 'direct'
  if (s.coreRunning && !direct && !trafficCaptured(s)) out.push('流量未被系统代理或 TUN 接管')
  if (s.coreRunning && !direct && s.sysProxyOn && !s.tunActive && s.sysProxyActive === false) out.push('系统代理未生效')
  if (s.coreRunning && !direct && !String(s.node || '').trim()) out.push('没有可用节点')
  return out
}

export async function runAutoHeal(deps: AutoHealDeps): Promise<AutoHealResult> {
  const now = deps.now || (() => Date.now())
  const started = now()
  const steps: AutoHealStep[] = []
  const before = await deps.getStatus()
  let s: AutoHealStatus = before

  // 直连模式是用户明确选择：不自动切回代理，也不反复拉起内核
  if (s.mode === 'direct') {
    return {
      ok: true, repaired: true, changed: false,
      summary: '当前为直连模式，无需自愈',
      steps, before, after: s, remaining: [], durationMs: Math.max(0, now() - started)
    }
  }

  // 1) 内核 / 流量接管
  const needsConnect = !s.coreRunning || !trafficCaptured(s) || (!!s.sysProxyOn && s.sysProxyActive === false && !s.tunActive)
  if (needsConnect) {
    try {
      const r = await deps.connect()
      steps.push({ action: 'connect', ok: r.ok !== false, detail: r.message || (r.ok !== false ? '已开启连接' : '开启连接失败') })
    } catch (e: any) {
      steps.push({ action: 'connect', ok: false, detail: String((e && e.message) || e) })
    }
    s = await deps.getStatus()
  }

  if (!s.coreRunning) {
    const remaining = remainingIssues(s)
    return {
      ok: true, repaired: false, changed: steps.some((x) => x.ok),
      summary: '内核未能启动，需要人工检查内核日志或管理员授权',
      steps, before, after: s, remaining, durationMs: Math.max(0, now() - started)
    }
  }

  // 2) 节点可用性：当前节点不通或没有节点 → 全组实测切最快
  let needFastest = false
  const nodeName = String(s.node || '').trim()
  if (!nodeName) {
    needFastest = true
  } else {
    try {
      const d = await deps.testDelay(nodeName)
      if (!(d && d.ok !== false && typeof d.delay === 'number' && d.delay > 0)) needFastest = true
    } catch {
      needFastest = true
    }
  }

  const fallbackDisconnect = async (): Promise<void> => {
    // 全部节点不可用（包括测速过程抛错）：先断开还原系统代理，让用户能直连上网
    try {
      const off = await deps.disconnect()
      steps.push({ action: 'disconnect', ok: off.ok !== false, detail: off.message || (off.ok !== false ? '全部节点不可用，已还原直连' : '还原直连失败') })
    } catch (e: any) {
      steps.push({ action: 'disconnect', ok: false, detail: String((e && e.message) || e) })
    }
  }

  if (needFastest) {
    try {
      const r = await deps.pickFastest()
      const ok = r && r.ok !== false && !!r.name
      steps.push({
        action: 'pick_fastest', ok,
        detail: ok ? ('已切换到最低延迟节点：' + r.name + (typeof r.delay === 'number' ? '（' + r.delay + 'ms）' : '')) : String((r && r.message) || '没有可用节点'),
        data: r && { name: r.name, delay: r.delay, tested: r.tested, failed: r.failed }
      })
      if (!ok) await fallbackDisconnect()
    } catch (e: any) {
      steps.push({ action: 'pick_fastest', ok: false, detail: String((e && e.message) || e) })
      await fallbackDisconnect()
    }
    s = await deps.getStatus()
  }

  const disconnectedFallback = steps.some((x) => x.action === 'disconnect' && x.ok)
  const remaining = disconnectedFallback ? ['全部节点不可用，已还原直连'] : remainingIssues(s)
  let summary = '网络已恢复正常'
  if (disconnectedFallback) summary = '全部节点不可用，已断开代理并还原直连'
  else if (steps.length === 0) summary = '连接状态正常，无需修复'
  else if (remaining.length) summary = '已完成部分修复，仍有待处理项：' + remaining.join('；')
  else if (steps.some((x) => x.action === 'pick_fastest' && x.ok)) summary = '已自动切换到可用节点'
  return {
    ok: true,
    repaired: !disconnectedFallback && remaining.length === 0,
    changed: steps.some((x) => x.ok),
    summary,
    steps, before, after: s, remaining,
    durationMs: Math.max(0, now() - started)
  }
}
