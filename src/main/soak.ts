/**
 * 长稳监测（soak monitor）纯逻辑：
 *  - 每分钟记录一条运行样本：主进程 RSS / JS 堆、活动句柄数、事件循环延迟、内核是否在跑、崩溃日志大小；
 *  - 最多保留 72 小时（4320 条）环形窗口，落盘到 userData/soak-stats.json（原子写，损坏自动恢复空状态）；
 *  - summarizeSoak() 给出窗口覆盖率、内存/句柄峰值与均值、延迟 P95，以及内存/句柄持续增长的可疑泄漏判定。
 * 不依赖 electron/fs，便于单测与 72 小时加速混沌模拟。
 */

export interface SoakSample {
  /** 采样时间戳 ms */
  t: number
  /** 主进程 RSS（MB，保留 1 位小数） */
  rssMB: number
  /** V8 堆已用（MB，保留 1 位小数） */
  heapMB: number
  /** 活动句柄数 */
  handles: number
  /** 事件循环延迟（ms，保留 2 位） */
  lagMs: number
  /** 内核是否运行 */
  core: boolean
  /** 崩溃日志字节数（用于检测采样周期内是否新增崩溃记录） */
  crashBytes: number
}

export interface SoakState {
  version: 1
  startedAt: number
  samples: SoakSample[]
}

export interface SoakSummary {
  startedAt: number
  updatedAt: number
  samples: number
  windowHours: number
  firstAt: number
  lastAt: number
  rssLast: number
  rssAvg: number
  rssMax: number
  heapLast: number
  heapMax: number
  handlesLast: number
  handlesMax: number
  lagP95: number
  lagMax: number
  coreDownSamples: number
  /** 窗口内崩溃日志新增次数（相邻样本 crashBytes 增长的次数） */
  crashEvents: number
  /** 首尾 10% 样本的 RSS 均值差（MB，>0 表示上涨） */
  rssTrendMB: number
  /** 首尾 10% 样本的句柄均值差（>0 表示上涨） */
  handlesTrend: number
  /** 可疑泄漏：样本足够（>=10）且内存趋势或句柄趋势持续上涨 */
  leakSuspect: boolean
}

export const SOAK_INTERVAL_MS = 60_000
export const SOAK_MAX_SAMPLES = 4320
export const SOAK_RETENTION_MS = 72 * 3600 * 1000

export function emptySoakState(now = Date.now()): SoakState {
  return { version: 1, startedAt: now, samples: [] }
}

function round(v: number, digits: number): number {
  const p = Math.pow(10, digits)
  return Math.round(v * p) / p
}

function finiteNonNeg(v: unknown, fallback = 0): number {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

/** 清洗单个样本；非法样本返回 null */
export function sanitizeSoakSample(raw: any): SoakSample | null {
  if (!raw || typeof raw !== 'object') return null
  const t = Number(raw.t)
  if (!Number.isFinite(t) || t <= 0) return null
  return {
    t: Math.round(t),
    rssMB: round(finiteNonNeg(raw.rssMB), 1),
    heapMB: round(finiteNonNeg(raw.heapMB), 1),
    handles: Math.round(finiteNonNeg(raw.handles)),
    lagMs: round(finiteNonNeg(raw.lagMs), 2),
    core: !!raw.core,
    crashBytes: Math.round(finiteNonNeg(raw.crashBytes))
  }
}

/** 清洗磁盘读到的状态：损坏/脏条目自动丢弃并裁剪到 72h / 4320 条 */
export function sanitizeSoakState(raw: any, now = Date.now()): SoakState {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.samples)) return emptySoakState(now)
  const samples: SoakSample[] = []
  for (const r of raw.samples) {
    const s = sanitizeSoakSample(r)
    if (s) samples.push(s)
  }
  samples.sort((a, b) => a.t - b.t)
  const last = samples.length ? samples[samples.length - 1].t : 0
  const kept = samples.filter((s) => s.t >= last - SOAK_RETENTION_MS).slice(-SOAK_MAX_SAMPLES)
  const startedRaw = Number(raw.startedAt)
  let startedAt = Number.isFinite(startedRaw) && startedRaw > 0 ? startedRaw : (kept[0]?.t || now)
  if (now - startedAt > SOAK_RETENTION_MS) startedAt = kept[0]?.t || now
  return { version: 1, startedAt, samples: kept }
}

/** 追加样本：按时间清理过期样本并限制上限，不修改入参 */
export function appendSoakSample(state: SoakState, raw: SoakSample, opts: { maxSamples?: number; retentionMs?: number } = {}): SoakState {
  const maxSamples = Math.max(1, opts.maxSamples ?? SOAK_MAX_SAMPLES)
  const retentionMs = Math.max(0, opts.retentionMs ?? SOAK_RETENTION_MS)
  const sample = sanitizeSoakSample(raw)
  const base = state && Array.isArray(state.samples) ? state.samples : []
  if (!sample) return { version: 1, startedAt: state?.startedAt || Date.now(), samples: base.slice() }
  const minT = sample.t - retentionMs
  let samples = base.filter((s) => s && Number.isFinite(s.t) && s.t >= minT && s.t <= sample.t + 1000)
  // 同一时间戳重复采样：替换最后一条，避免密集重复
  if (samples.length && samples[samples.length - 1].t === sample.t) samples[samples.length - 1] = sample
  else samples.push(sample)
  if (samples.length > maxSamples) samples = samples.slice(-maxSamples)
  const startedAt = state && Number.isFinite(state.startedAt) && state.startedAt > 0 && sample.t - state.startedAt <= retentionMs
    ? state.startedAt
    : sample.t
  return { version: 1, startedAt, samples }
}

function avg(vals: number[]): number {
  if (!vals.length) return 0
  let sum = 0
  for (const v of vals) sum += v
  return sum / vals.length
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

export function summarizeSoak(state: SoakState): SoakSummary {
  const list = (state && Array.isArray(state.samples) ? state.samples : []).filter(Boolean)
  const n = list.length
  if (!n) {
    return {
      startedAt: state?.startedAt || 0, updatedAt: 0, samples: 0, windowHours: 0, firstAt: 0, lastAt: 0,
      rssLast: 0, rssAvg: 0, rssMax: 0, heapLast: 0, heapMax: 0, handlesLast: 0, handlesMax: 0,
      lagP95: 0, lagMax: 0, coreDownSamples: 0, crashEvents: 0, rssTrendMB: 0, handlesTrend: 0, leakSuspect: false
    }
  }
  const first = list[0]
  const last = list[n - 1]
  const rssVals = list.map((s) => finiteNonNeg(s.rssMB))
  const heapVals = list.map((s) => finiteNonNeg(s.heapMB))
  const handVals = list.map((s) => finiteNonNeg(s.handles))
  const lags = list.map((s) => finiteNonNeg(s.lagMs)).sort((a, b) => a - b)
  let coreDownSamples = 0
  let crashEvents = 0
  for (let i = 0; i < n; i++) {
    if (!list[i].core) coreDownSamples++
    if (i > 0 && finiteNonNeg(list[i].crashBytes) > finiteNonNeg(list[i - 1].crashBytes)) crashEvents++
  }
  const edge = Math.max(1, Math.floor(n * 0.1))
  const head = rssVals.slice(0, edge)
  const tail = rssVals.slice(-edge)
  const rssTrendMB = round(avg(tail) - avg(head), 1)
  const hHead = handVals.slice(0, edge)
  const hTail = handVals.slice(-edge)
  const handlesTrend = Math.round(avg(hTail) - avg(hHead))
  const spanMs = Math.max(0, last.t - first.t)
  const leakSuspect = n >= 10 && ((rssTrendMB > Math.max(60, avg(head) * 0.35)) || (handlesTrend >= 50 && hTail.every((v) => v > Math.max(...hHead))))
  return {
    startedAt: state.startedAt || first.t,
    updatedAt: last.t,
    samples: n,
    windowHours: round(spanMs / 3600000, 2),
    firstAt: first.t,
    lastAt: last.t,
    rssLast: round(rssVals[n - 1], 1),
    rssAvg: round(avg(rssVals), 1),
    rssMax: round(Math.max(...rssVals), 1),
    heapLast: round(heapVals[n - 1], 1),
    heapMax: round(Math.max(...heapVals), 1),
    handlesLast: Math.round(handVals[n - 1]),
    handlesMax: Math.round(Math.max(...handVals)),
    lagP95: round(percentile(lags, 95), 2),
    lagMax: round(Math.max(...lags), 2),
    coreDownSamples,
    crashEvents,
    rssTrendMB,
    handlesTrend,
    leakSuspect
  }
}

/** 是否到了下一次采样时间（首条样本立即采样） */
export function shouldSample(lastSampleAt: number, now: number, intervalMs = SOAK_INTERVAL_MS): boolean {
  if (!lastSampleAt || !Number.isFinite(lastSampleAt)) return true
  return now - lastSampleAt >= Math.max(1000, intervalMs)
}

/** 默认采样器：收集 Node/Electron 当前进程指标（可由主进程注入 core 状态与崩溃日志大小） */
export function collectProcessSample(input: { core: boolean; crashBytes?: number; now?: number }): SoakSample {
  const now = input.now ?? Date.now()
  const mem = process.memoryUsage()
  let handles = 0
  try {
    const h = (process as any)._getActiveHandles ? (process as any)._getActiveHandles() : []
    handles = Array.isArray(h) ? h.length : 0
  } catch { handles = 0 }
  return {
    t: now,
    rssMB: round(mem.rss / 1048576, 1),
    heapMB: round(mem.heapUsed / 1048576, 1),
    handles,
    lagMs: 0,
    core: !!input.core,
    crashBytes: Math.max(0, Math.round(input.crashBytes || 0))
  }
}