/**
 * 断网保护（kill switch，系统代理模式 fail-closed）纯逻辑模块。
 *
 * 背景：mihomo 内核崩溃后，系统代理仍指向 127.0.0.1:混合端口。旧行为是先把系统代理
 * 还原成直连（fail-open），避免整机断网；断网保护开关开启后，改为在本机占住同一个
 * 代理端口，任何走系统代理的连接被接受后立即断开（不回落直连、不转发字节），即
 * fail-closed——宁可断网也不让流量泄露到直连链路。
 *
 * 安全边界（诚实声明，不夸大能力）：
 *  - 本模块只在「系统代理模式 + 本机回环端口」上做阻断；TUN 模式下流量由虚拟网卡接管，
 *    没有 root/pf 规则无法在本机阻断，因此 TUN 保持原有 restore-proxy 行为，不做 block。
 *  - 阻断服务器只接受并立即销毁连接，不写任何字节、不代理任何数据；它不识别目标地址，
 *    也不区分应用，任何打到该回环端口的 TCP 连接都会被断开。
 *  - 内核重启前必须先 releaseForCoreStart() 释放端口，否则内核无法重新绑定；内核起不来
 *    时再 reengageIfNeeded() 恢复阻断；内核成功启动后调 onCoreStarted() 解除。
 *
 * 本模块只依赖 node:net 等内置模块，不 import electron，便于主进程与离线单测共用。
 */

import net from 'node:net'

/** 断网保护设置（落盘/从设置读取的归一化形态） */
export interface KillSwitchSettings {
  enable: boolean
}

/** 默认关闭：不改变旧的 fail-open 保命行为 */
export const DEFAULT_KILL_SWITCH: KillSwitchSettings = { enable: false }

/**
 * 归一化断网保护设置。
 * 接受 boolean / { enable: boolean } / undefined / null；只有显式 true 才开启，
 * 其余形态（false、字符串 'true'、数字、空对象、null、undefined）一律按关闭处理。
 */
export function normalizeKillSwitch(input: any): KillSwitchSettings {
  if (input === true) return { enable: true }
  if (input === false) return { enable: false }
  if (input && typeof input === 'object' && 'enable' in input) {
    return { enable: input.enable === true }
  }
  return { enable: false }
}

/** 崩溃策略：block=占住端口阻断；restore-proxy=还原系统代理直连；none=不处理代理 */
export type CrashPolicy = 'block' | 'restore-proxy' | 'none'

/**
 * 内核崩溃时按当前形态决定代理处置策略。
 *
 * 判定顺序：
 *  - 断网保护开启 + 系统代理开 + 非 TUN → 'block'（fail-closed，占住回环端口阻断）
 *  - 系统代理开（其余情形：TUN 模式、或断网保护关闭）→ 'restore-proxy'（fail-open，还原直连）
 *  - 系统代理未开 → 'none'
 *
 * 注意：TUN 模式下没有 root/pf 无法阻断，即使断网保护开启也保持 restore-proxy，
 * 这是能力边界，不是漏判。
 */
export function decideCrashPolicy(input: {
  killSwitchEnabled: boolean
  sysProxyOn: boolean
  tunEnabled?: boolean
}): CrashPolicy {
  const tunEnabled = input.tunEnabled === true
  if (input.killSwitchEnabled === true && input.sysProxyOn === true && !tunEnabled) {
    return 'block'
  }
  if (input.sysProxyOn === true) {
    return 'restore-proxy'
  }
  return 'none'
}

/** 阻断服务器对外暴露的只读状态 */
export interface KillSwitchStatus {
  /** 是否处于「应保持阻断」的意图（用户开启保护且尚未解除） */
  wantEngage: boolean
  /** 阻断服务器当前是否真的在监听 */
  listening: boolean
  /** 阻断占用的回环端口（与内核混合端口一致） */
  port: number
  /** 当前监听开始时间戳；0 表示未在监听 */
  since: number
  /** 累计被阻断的连接数（disarm 后清零） */
  blockedCount: number
  /** 最近一次错误的中文可读描述；空串表示无错误 */
  lastError: string
}

export interface KillSwitch {
  /**
   * 置阻断意图并启动本机阻断服务器。
   * 端口被暂时占用（内核刚退出、端口释放有延迟）时，在 retryMs 内每约 120ms 重试；
   * 成功后 listening=true、since 记录开始时间。任何失败都返回 {ok:false,error}，不抛异常。
   * 并发调用共享同一 in-flight Promise，不会重复起监听。
   */
  engage(): Promise<{ ok: boolean; error?: string }>
  /**
   * 保留阻断意图，关闭服务器并等待 close 完成，释放端口供内核重新绑定；listening=false。
   * 幂等：未监听时直接返回。
   */
  releaseForCoreStart(): Promise<void>
  /** 阻断意图仍在且当前未监听时重新 engage；否则直接返回 {ok:true}。 */
  reengageIfNeeded(): Promise<{ ok: boolean; error?: string }>
  /** 内核已成功启动：解除阻断意图，关闭服务器，listening=false。 */
  onCoreStarted(): Promise<void>
  /** 用户关闭断网保护或手动恢复正常：解除意图、关闭服务器并清零计数/时间/错误。 */
  disarm(): Promise<void>
  /** 当前状态快照（返回副本，外部改动不影响内部状态）。 */
  status(): KillSwitchStatus
  /** 是否正在阻断（= listening）。 */
  isEngaged(): boolean
}

export interface KillSwitchOptions {
  /** 要占住的回环端口（与内核混合端口一致） */
  port: number
  /** 监听地址，默认 127.0.0.1 */
  host?: string
  /** 端口暂时占用时的重试总时长 ms，默认 1500 */
  retryMs?: number
  /** 日志回调，可选 */
  log?: (msg: string) => void
}

/** 重试间隔 ms：内核刚退出时端口释放有延迟，给一个短周期重试窗口 */
const RETRY_INTERVAL_MS = 120

/**
 * 创建断网保护器。
 * 生命周期与内核崩溃/重启链路绑定：崩溃时 engage 阻断 → 启动内核前 releaseForCoreStart
 * 释放端口 → 内核起不来 reengageIfNeeded 恢复阻断 → 内核就绪 onCoreStarted 解除。
 */
export function createKillSwitch(opts: KillSwitchOptions): KillSwitch {
  const port = opts.port
  const host = opts.host || '127.0.0.1'
  const retryMs = typeof opts.retryMs === 'number' && opts.retryMs >= 0 ? opts.retryMs : 1500
  const log = opts.log || (() => {})

  let wantEngage = false
  let listening = false
  let blockedCount = 0
  let since = 0
  let lastError = ''
  let server: net.Server | null = null
  const sockets = new Set<net.Socket>()
  /** 并发 engage 共享的在飞 Promise，避免重复起监听 */
  let engagePromise: Promise<{ ok: boolean; error?: string }> | null = null

  /** 关闭内部服务器并销毁已接受的 socket，等待 close 完成；幂等。 */
  function closeServer(): Promise<void> {
    return new Promise((resolve) => {
      if (!server) {
        listening = false
        resolve()
        return
      }
      const srv = server
      server = null
      // 先销毁所有已接受连接，否则 server.close 会等它们自然结束
      for (const s of sockets) {
        try { s.destroy() } catch { /* 已销毁 */ }
      }
      sockets.clear()
      srv.close(() => {
        listening = false
        resolve()
      })
    })
  }

  /** 单次 listen：listening 兑现，error 拒绝（带原始 errno，供上层判断 EADDRINUSE）。 */
  function listenOnce(srv: net.Server): Promise<void> {
    return new Promise((resolve, reject) => {
      const onListening = (): void => {
        srv.off('listening', onListening)
        srv.off('error', onError)
        resolve()
      }
      const onError = (err: NodeJS.ErrnoException): void => {
        srv.off('listening', onListening)
        srv.off('error', onError)
        reject(err)
      }
      srv.once('listening', onListening)
      srv.once('error', onError)
      srv.listen(port, host)
    })
  }

  async function engageOnce(): Promise<{ ok: boolean; error?: string }> {
    wantEngage = true
    if (listening && server) return { ok: true }
    await closeServer()

    const deadline = Date.now() + retryMs
    for (;;) {
      const srv = net.createServer((socket) => {
        // 阻断语义：计数后立即销毁，不写任何字节、不代理、不回响应
        blockedCount++
        sockets.add(socket)
        socket.once('close', () => { sockets.delete(socket) })
        try { socket.destroy() } catch { /* 已销毁 */ }
      })
      server = srv
      try {
        await listenOnce(srv)
        listening = true
        since = Date.now()
        lastError = ''
        log('[kill-switch] 已阻断 ' + host + ':' + port)
        return { ok: true }
      } catch (err: any) {
        srv.close(() => {})
        server = null
        // 端口暂时占用（内核刚退出、端口收尾延迟）：在重试窗口内按固定间隔再试
        if (err && err.code === 'EADDRINUSE' && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, RETRY_INTERVAL_MS))
          continue
        }
        listening = false
        since = 0
        lastError = '阻断服务器启动失败（端口 ' + port + '）：' + String((err && err.message) || err)
        log('[kill-switch] ' + lastError)
        return { ok: false, error: lastError }
      }
    }
  }

  function engage(): Promise<{ ok: boolean; error?: string }> {
    if (engagePromise) return engagePromise
    engagePromise = engageOnce().finally(() => { engagePromise = null })
    return engagePromise
  }

  async function releaseForCoreStart(): Promise<void> {
    // 不复位 wantEngage：内核起来前先释放端口，内核起不来还要靠 reengageIfNeeded 恢复阻断
    await closeServer()
    listening = false
  }

  async function reengageIfNeeded(): Promise<{ ok: boolean; error?: string }> {
    if (wantEngage && !listening) return engage()
    return { ok: true }
  }

  async function onCoreStarted(): Promise<void> {
    wantEngage = false
    await closeServer()
    listening = false
  }

  async function disarm(): Promise<void> {
    wantEngage = false
    await closeServer()
    listening = false
    blockedCount = 0
    since = 0
    lastError = ''
  }

  function status(): KillSwitchStatus {
    return {
      wantEngage,
      listening,
      port,
      since,
      blockedCount,
      lastError
    }
  }

  function isEngaged(): boolean {
    return listening
  }

  return {
    engage,
    releaseForCoreStart,
    reengageIfNeeded,
    onCoreStarted,
    disarm,
    status,
    isEngaged
  }
}
