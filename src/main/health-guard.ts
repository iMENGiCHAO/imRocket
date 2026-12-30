/**
 * 网络自愈看门狗（health guard）
 *
 * 解决三件用户真实遇到的问题：
 *  1. 内核跑一段时间崩了 → 代理还指着死端口 → 整机断网（大爷实测踩过）
 *  2. 选中的节点突然不可用 → 不会自动切到能用的节点，一直挂着
 *  3. 代理链路整体失效 → 宁可恢复直连，也不能把人困在断网状态
 *
 * 设计原则（来自大爷原话「不要把我断网了」）：
 *  - 先保命：链路不通时优先**还原系统代理**，让用户能直连，而不是死守一个死端口
 *  - 再恢复：内核起不来就重启；节点不通就切到 AUTO 组
 *  - 不打扰：一切正常时完全静默，不打扰用户
 *
 * 所有依赖都从外部注入，便于单测（不依赖真实网络与管理员权限）。
 */

export interface GuardDeps {
  /** 内核当前是否在跑 */
  isCoreRunning: () => boolean
  /** 是否正在切换/启动（如等待 TUN 管理员授权）：期间跳过看门狗，避免重复拉起与重复弹窗 */
  isBusy?: () => boolean
  /** 用户是否手动锁定节点：锁定期间只检查内核/系统代理由，不自动切节点、不回退直连 */
  isNodePinned?: () => boolean
  /** 重启内核（内部已含提权与日志） */
  restartCore: () => Promise<void>
  /** 当前生效的代理组与选中的节点（读 mihomo API）；auto=true 表示当前组本身是 url-test/fallback 自动组 */
  currentSelection: () => Promise<{ group: string; now: string; auto?: boolean } | null>
  /** 探测某节点连通性，返回延迟 ms；不通返回 null */
  probeNode: (name: string) => Promise<number | null>
  /** 把代理组切到指定成员（写 mihomo API） */
  selectMember: (group: string, member: string) => Promise<void>
  /** 自动组兜底：对该组测速并返回延迟最低的节点名，没有可用节点返回 null */
  pickFastest?: (group: string) => Promise<string | null>
  /** 系统代理当前是否开着 */
  isProxyOn: () => boolean
  /** v0.7.0 断网保护：返回 true 时拦截「还原系统代理保命」，保持 fail-closed（不回落直连） */
  killSwitchBlocksRestore?: () => boolean
  /** 还原系统代理原始设置（保命动作）；断网保护开启时由调用方改为保持阻断 */
  restoreProxy: () => Promise<void>
  /** 重新套用系统代理（指向本机代理口） */
  applyProxy: () => Promise<void>
  /** 检查系统代理是否仍由本机接管；true=正常，false=已被关闭/重置，null=不适用（TUN 模式或外部代理占用） */
  sysProxyState?: () => Promise<boolean | null> | boolean | null
  /** 自动故障转移用的兜底组名 */
  fallbackGroup?: string
  /** 检查间隔 ms */
  intervalMs?: number
  /** 单次探测超时 ms */
  probeTimeoutMs?: number
  /** 连续失败几次才判定节点已死（避免抖动误切） */
  failureThreshold?: number
  /** 日志 */
  log?: (msg: string) => void
}

export interface GuardStats {
  running: boolean
  ticks: number
  coreRestarts: number
  nodeSwitches: number,
  proxyRestores: number,
  proxyReapplies: number
  lastCheckAt: number
  lastAction: string
  lastError: string | null
}

const stats: GuardStats = {
  running: false,
  ticks: 0,
  coreRestarts: 0,
  nodeSwitches: 0,
  proxyRestores: 0,
  proxyReapplies: 0,
  lastCheckAt: 0,
  lastAction: 'idle',
  lastError: null
}

let timer: NodeJS.Timeout | null = null
let consecutiveNodeFailures = 0

export function getGuardStats(): GuardStats {
  return { ...stats }
}

/** 节点恢复/仍健康时，如果系统代理被系统或其他工具关掉，重新接管；外部代理占用时不动 */
async function ensureProxyActive(deps: GuardDeps, log: (msg: string) => void): Promise<void> {
  if (!deps.sysProxyState || !deps.applyProxy) return
  let active: boolean | null = null
  try { active = await deps.sysProxyState() } catch { return }
  if (active !== false) return
  try {
    await deps.applyProxy()
    stats.proxyReapplies++
    stats.lastAction = 'reapply-proxy'
    log('[guard] 系统代理已被关闭或重置，已重新接管')
  } catch (e: any) {
    stats.lastError = String((e && e.message) || e)
    log('[guard] 重新接管系统代理失败：' + stats.lastError)
  }
}

/** 单轮检查（抽出来便于单测） */
export async function guardTick(deps: GuardDeps): Promise<void> {
  const fallbackGroup = deps.fallbackGroup || 'AUTO'
  const threshold = deps.failureThreshold ?? 2
  const log = deps.log || (() => {})
  if (deps.isBusy && deps.isBusy()) {
    stats.lastAction = 'busy-skip'
    return
  }
  stats.ticks++
  stats.lastCheckAt = Date.now()

  // ① 内核不在跑 → 重启它；起不来就还原系统代理（宁可直连也别断网）
  if (!deps.isCoreRunning()) {
    stats.lastAction = 'restart-core'
    try {
      await deps.restartCore()
      stats.coreRestarts++
      log('[guard] 内核未运行，已尝试重启')
    } catch (e: any) {
      stats.lastError = String((e && e.message) || e)
      log('[guard] 内核重启失败：' + stats.lastError)
    }
    if (!deps.isCoreRunning() && deps.isProxyOn()) {
      if (deps.killSwitchBlocksRestore?.()) {
        // 断网保护：宁可断网也不回落直连；保持系统代理指向本机端口并重新占位阻断
        try {
          await deps.restoreProxy()
          stats.lastAction = 'hold-kill-switch(core-down)'
          log('[kill-switch] 断网保护开启：内核仍不可用，保持阻断不回落直连')
        } catch (e: any) {
          stats.lastError = String((e && e.message) || e)
        }
        return
      }
      try {
        await deps.restoreProxy()
        stats.proxyRestores++
        stats.lastAction = 'restore-proxy(core-down)'
        log('[guard] 内核起不来，已还原系统代理，避免整机断网')
      } catch (e: any) {
        stats.lastError = String((e && e.message) || e)
      }
    }
    return
  }

  // 用户锁定节点：出口 IP 必须保持不变，即使探测失败也不自动换节点或回落直连
  if (deps.isNodePinned?.()) {
    consecutiveNodeFailures = 0
    stats.lastAction = 'pinned-hold'
    await ensureProxyActive(deps, log)
    return
  }

  // ② 内核在跑 → 看当前选中的节点通不通
  let sel: { group: string; now: string; auto?: boolean } | null = null
  try {
    sel = await deps.currentSelection()
  } catch (e: any) {
    stats.lastError = String((e && e.message) || e)
  }
  if (!sel || !sel.now) {
    consecutiveNodeFailures = 0
    return
  }

  let delay: number | null = null
  try {
    delay = await deps.probeNode(sel.now)
  } catch (e: any) {
    stats.lastError = String((e && e.message) || e)
  }

  if (delay !== null) {
    consecutiveNodeFailures = 0
    await ensureProxyActive(deps, log)
    return
  }

  consecutiveNodeFailures++
  if (consecutiveNodeFailures < threshold) {
    stats.lastAction = 'node-probe-failed(' + consecutiveNodeFailures + '/' + threshold + ')'
    return
  }

  // ②-1 当前组是自动组（智能选速 url-test / fallback）：立即全组测速挑最快的活节点。
  // 若全组都不可用，再还原系统代理保命（不能把用户困在死链路上）。
  if (sel.auto) {
    consecutiveNodeFailures = 0
    let best: string | null = null
    try {
      if (deps.pickFastest) best = await deps.pickFastest(sel.group)
    } catch (e: any) {
      stats.lastError = String((e && e.message) || e)
    }
    if (best) {
      try {
        await deps.selectMember(sel.group, best)
        stats.nodeSwitches++
        stats.lastAction = 'auto-pick-' + best
        log('[guard] 自动组 ' + sel.group + ' 当前节点不可用，已自动切换到最优节点「' + best + '」')
        // 之前全组不可用时可能已还原系统代理保命，这里换到活节点后要把系统代理重新接回来
        await ensureProxyActive(deps, log)
        return
      } catch (e: any) {
        stats.lastError = String((e && e.message) || e)
      }
    }
    if (deps.isProxyOn()) {
      if (deps.killSwitchBlocksRestore?.()) {
        try {
          await deps.restoreProxy()
          stats.lastAction = 'hold-kill-switch(auto-all-dead)'
          log('[kill-switch] 断网保护开启：自动组无可用节点，保持阻断不回落直连')
        } catch (e: any) {
          stats.lastError = String((e && e.message) || e)
        }
        return
      }
      try {
        await deps.restoreProxy()
        stats.proxyRestores++
        stats.lastAction = 'restore-proxy(auto-all-dead)'
        log('[guard] 自动组没有可用节点，已还原系统代理，避免整机断网')
      } catch (e: any) {
        stats.lastError = String((e && e.message) || e)
      }
    }
    return
  }

  // 保命：已经切到 AUTO 组仍不可用 → 不能再守着死链路，改为还原系统代理让人能直连
  if (sel.now === fallbackGroup) {
    if (deps.isProxyOn()) {
      if (deps.killSwitchBlocksRestore?.()) {
        try {
          await deps.restoreProxy()
          stats.lastAction = 'hold-kill-switch(all-dead)'
          log('[kill-switch] 断网保护开启：全部节点不可用，保持阻断不回落直连')
        } catch (e: any) {
          stats.lastError = String((e && e.message) || e)
        }
        consecutiveNodeFailures = 0
        return
      }
      try {
        await deps.restoreProxy()
        stats.proxyRestores++
        stats.lastAction = 'restore-proxy(all-dead)'
        log('[guard] 全部节点不可用，已还原系统代理，避免整机断网')
      } catch (e: any) {
        stats.lastError = String((e && e.message) || e)
      }
    }
    consecutiveNodeFailures = 0
    return
  }

  // ③ 节点连续探测失败 → 切到 AUTO 组（url-test 自动选最快的可用节点）
  consecutiveNodeFailures = 0
  try {
    await deps.selectMember(sel.group, fallbackGroup)
    stats.nodeSwitches++
    stats.lastAction = 'switch-to-' + fallbackGroup
    log('[guard] 节点「' + sel.now + '」连续探测失败，已自动切到 ' + fallbackGroup)
  } catch (e: any) {
    stats.lastError = String((e && e.message) || e)
    stats.lastAction = 'switch-failed'
    log('[guard] 自动切换失败：' + stats.lastError)
  }
}

/** 启动看门狗 */
export function startHealthGuard(deps: GuardDeps): void {
  if (timer) return
  // 每次重新启动看门狗都从干净状态开始：避免上一轮残留的连续失败计数把新连接的正常节点误判为“死了”
  consecutiveNodeFailures = 0
  stats.ticks = 0
  stats.coreRestarts = 0
  stats.nodeSwitches = 0
  stats.proxyRestores = 0
  stats.proxyReapplies = 0
  stats.lastAction = 'idle'
  stats.lastError = null
  stats.running = true
  const ms = deps.intervalMs || 30000
  timer = setInterval(() => {
    void guardTick(deps).catch(() => { /* 看门狗自身不抛错到外部 */ })
  }, ms)
  if (typeof timer.unref === 'function') timer.unref()
}

/** 停止看门狗 */
export function stopHealthGuard(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  consecutiveNodeFailures = 0
  stats.running = false
  stats.lastAction = 'stopped'
}