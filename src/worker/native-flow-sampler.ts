/**
 * 原生壳常驻流量账本采样器。
 *
 * 原生 Swift 壳只常驻一个 `imrocket-worker.cjs __serve__` 子进程，不会启动 Electron 主进程的 streams 流；
 * 以前流量账本只在打开 Studio 时才会写入。这里在 worker 常驻进程里轮询内核 `/connections`（活跃时 3 秒，空闲时退避到 6 秒），
 * 用与 streams 完全相同的 FlowTracker / FlowLedger / buildFlowRecord 口径结算；lsof 进程归因只在有缺进程名的 TCP 连接时每 15 秒补一次。
 * 账本以写模式构造，不把 30 天历史常驻内存，避免常驻 worker 随账本增长吃掉数百 MB。
 * 同时写 `.sampler.lock`，Studio 主进程打开时看到该锁会跳过账本结算，避免同一连接被两个进程重复记账。
 */
import fs from 'node:fs'
import path from 'node:path'
import { loadSettings } from '../main/store'
import { loadSubs, parseSubscriptionText, applySubFilter } from '../main/subscription'
import { apiRequestRaw, setControllerPort, setKernel, setMixedPort } from '../main/core'
import { DEFAULT_MIXED_PORT } from '../main/defaults'
import { FlowLedger, FlowTracker, buildFlowRecord, normalizeFlowConfig, type FlowConfig, type FlowSubInfo } from '../main/flow-ledger'
import { sampleProcessPortMap } from '../main/netmon'

export const NATIVE_FLOW_LOCK = '.sampler.lock'

export interface NativeFlowSamplerHandle {
  stop: () => void
  tick: () => Promise<void>
}

export function startNativeFlowSampler(userData: string, intervalMs = 3000): NativeFlowSamplerHandle {
  const ledgerDir = path.join(userData, 'flow-ledger')
  const lockFile = path.join(ledgerDir, NATIVE_FLOW_LOCK)
  let cfg: FlowConfig = normalizeFlowConfig(loadSettings().flowLedger)
  let ledger = new FlowLedger(ledgerDir, { retentionDays: cfg.retentionDays, writeOnly: true })
  let ledgerRetention = cfg.retentionDays
  let tracker = new FlowTracker()
  let timer: NodeJS.Timeout | null = null
  let busy = false
  let lastSettingsAt = 0
  let lastLockAt = 0
  let lastPortAt = 0
  let nextFetchAt = 0
  let portBusy = false
  let processPortMap = new Map<number, string>()
  let stopped = false
  let subCache: { at: number; map: Map<string, FlowSubInfo> } | null = null
  let wasEnabled = cfg.enabled

  const touchLock = (): void => {
    const now = Date.now()
    if (now - lastLockAt < 5000) return
    lastLockAt = now
    try {
      fs.mkdirSync(ledgerDir, { recursive: true })
      fs.writeFileSync(lockFile, `${process.pid} ${now}\n`, { mode: 0o600 })
    } catch (e) {
      console.error('[native-flow] 写采样锁失败:', e)
    }
  }

  const subLookup = (nodeName: string): FlowSubInfo | null => {
    const now = Date.now()
    if (!subCache || now - subCache.at > 300000) {
      const map = new Map<string, FlowSubInfo>()
      try {
        const autoRename = loadSettings().autoRename !== false
        const seen = new Map<string, number>()
        for (const sub of loadSubs()) {
          if (!sub.content) continue
          let proxies: any[] = []
          try { proxies = applySubFilter(parseSubscriptionText(sub.content).proxies, sub.filter) } catch { proxies = [] }
          for (const p of proxies) {
            if (!p || !p.name) continue
            let name = String(p.name)
            const n = seen.get(name)
            if (n !== undefined) {
              seen.set(name, n + 1)
              if (autoRename) name = name + '-' + (n + 1)
            } else seen.set(name, 0)
            if (!map.has(name)) map.set(name, { id: sub.id, name: sub.name })
          }
        }
      } catch { /* 订阅解析失败不影响账本写入 */ }
      subCache = { at: now, map }
    }
    return subCache.map.get(nodeName) || null
  }

  const flush = (now: number): void => {
    try {
      for (const c of tracker.flush(now)) {
        try {
          ledger.record(buildFlowRecord(c.conn, { endAt: c.endAt, firstSeenAt: c.firstSeenAt, subLookup }))
        } catch (e) { console.error('[native-flow] 记录失败:', e) }
      }
    } catch (e) { console.error('[native-flow] 结算失败:', e) }
    tracker = new FlowTracker()
  }

  const tick = async (): Promise<void> => {
    if (busy || stopped) return
    busy = true
    try {
      const now = Date.now()
      touchLock()
      if (now - lastSettingsAt >= 10000) {
        lastSettingsAt = now
        try {
          const st = loadSettings()
          cfg = normalizeFlowConfig(st.flowLedger)
          setControllerPort(Number(st.controllerPort) || 9090)
          setMixedPort(Number(st.mixedPort) || DEFAULT_MIXED_PORT)
          setKernel(st.kernel)
          if (cfg.retentionDays !== ledgerRetention) {
            ledger = new FlowLedger(ledgerDir, { retentionDays: cfg.retentionDays, writeOnly: true })
            ledgerRetention = cfg.retentionDays
          }
        } catch (e) {
          console.error('[native-flow] 读取设置失败:', e)
        }
      }
      if (wasEnabled && !cfg.enabled) flush(now)
      wasEnabled = cfg.enabled
      if (!cfg.enabled) return

      if (now < nextFetchAt) return
      const d = await apiRequestRaw('GET', '/connections', '', 'application/json')
      const list: any[] = d && Array.isArray(d.connections) ? d.connections : []
      const needProcess = list.some((c) => {
        const md = c && c.metadata
        return md && !md.process && !md.processPath && String(md.network || '') === 'tcp' && Number(md.sourcePort) > 0
      })
      if (needProcess && !portBusy && now - lastPortAt >= 15000) {
        portBusy = true
        lastPortAt = now
        sampleProcessPortMap().then((m) => { if (m.size) processPortMap = m }).catch((e) => console.error('[native-flow] lsof 采样失败:', e)).finally(() => { portBusy = false })
      }
      nextFetchAt = list.length ? 0 : now + 6000
      for (const c of list) {
        const md = c && c.metadata
        if (!md || md.process || md.processPath) continue
        if (String(md.network || '') !== 'tcp') continue
        const port = Number(md.sourcePort) || 0
        if (port > 0) {
          const name = processPortMap.get(port)
          if (name) md.process = name
        }
      }
      tracker.enrichPendingProcess((c) => {
        const md = (c && c.metadata) || {}
        if (String(md.network || '') !== 'tcp') return ''
        return processPortMap.get(Number(md.sourcePort) || 0) || ''
      })
      for (const c of tracker.ingest(list, now)) {
        try {
          ledger.record(buildFlowRecord(c.conn, { endAt: c.endAt, firstSeenAt: c.firstSeenAt, subLookup }))
        } catch (e) { console.error('[native-flow] 记录失败:', e) }
      }
    } catch {
      /* 内核未启动/切换中：静默等下一轮，避免每秒刷错误日志 */
    } finally {
      busy = false
    }
  }

  timer = setInterval(() => { void tick() }, intervalMs)
  if (typeof timer.unref === 'function') timer.unref()
  void tick()

  const onExit = (): void => { try { fs.unlinkSync(lockFile) } catch { /* ignore */ } }
  const stop = (): void => {
    if (stopped) return
    stopped = true
    if (timer) clearInterval(timer)
    timer = null
    try { process.removeListener('exit', onExit) } catch { /* ignore */ }
    flush(Date.now())
    try { fs.unlinkSync(lockFile) } catch { /* 锁文件可能已不存在 */ }
  }
  process.once('exit', onExit)
  return { stop, tick }
}