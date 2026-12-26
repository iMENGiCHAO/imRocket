/**
 * 网络时间线：把连接、内核日志/告警、模式切换、系统代理/TUN 状态和出口 IP 变化
 * 统一成一条可筛选的事件流（纯逻辑 + 可选 JSON 持久化），供主进程与测试共用。
 */
import fs from 'node:fs'
import path from 'node:path'
import { extractHost } from './activity'

export type TimelineType = 'connection' | 'alert' | 'log' | 'mode' | 'exit-ip' | 'system' | 'core'
export type TimelineLevel = 'info' | 'warn' | 'error'

export interface TimelineEvent {
  id: string
  ts: number
  type: TimelineType
  level: TimelineLevel
  title: string
  detail?: string
  meta?: Record<string, any>
}

export interface TimelineQuery {
  type?: string
  level?: string
  q?: string
  since?: number
  limit?: number
}

export interface TimelineSummary {
  total: number
  byType: Record<string, number>
  byLevel: Record<string, number>
  lastExitIp: string
  lastMode: string
  lastEventAt: number
  alerts: number
}

export const TIMELINE_TYPES: TimelineType[] = ['connection', 'alert', 'log', 'mode', 'exit-ip', 'system', 'core']
export const TIMELINE_MAX = 1000

type NowFn = () => number
let seq = 0

function norm(s: unknown): string {
  return String(s ?? '').replace(/\s+/g, ' ').trim()
}

export function makeTimelineEvent(
  type: TimelineType,
  title: string,
  detail = '',
  level: TimelineLevel = 'info',
  meta?: Record<string, any>,
  now: NowFn = Date.now
): TimelineEvent {
  const ts = Number(now()) || Date.now()
  seq = (seq + 1) % 1_000_000
  const id = ts.toString(36) + '-' + seq.toString(36) + '-' + Math.random().toString(36).slice(2, 7)
  const ev: TimelineEvent = { id, ts, type, level, title: norm(title) || '事件' }
  if (detail) ev.detail = norm(detail).slice(0, 1200)
  if (meta && typeof meta === 'object') ev.meta = meta
  return ev
}

/** 从 mihomo/sing-box 日志对象或文本判断级别 */
export function classifyLogLevel(raw: any): TimelineLevel {
  const lv = norm(raw && typeof raw === 'object' ? raw.type || raw.level : '')
  const msg = norm(raw && typeof raw === 'object' ? raw.payload || raw.message : raw)
  if (/error|err|fatal/i.test(lv) || /level=(error|fatal)/i.test(msg) || /\[(error|err|fatal)\]/i.test(msg)) return 'error'
  if (/warn/i.test(lv) || /level=warn/i.test(msg) || /\[warn\]/i.test(msg)) return 'warn'
  return 'info'
}

/** 连接事件 → 时间线事件；无主机名返回 null */
export function makeConnectionEvent(raw: any, now: NowFn = Date.now): TimelineEvent | null {
  if (!raw || typeof raw !== 'object') return null
  const host = extractHost(raw)
  if (!host) return null
  const chains = Array.isArray(raw.chains) ? raw.chains.map(String) : []
  const rule = norm(raw.rule) + (raw.rulePayload ? ' ' + norm(raw.rulePayload) : '')
  return makeTimelineEvent(
    'connection',
    host,
    [rule ? '规则 ' + rule : '', chains.length ? '链路 ' + chains.join(' → ') : ''].filter(Boolean).join(' · '),
    'info',
    { host, chains, rule: norm(raw.rule), rulePayload: norm(raw.rulePayload), id: norm(raw.id) },
    now
  )
}

/** 过滤 + 倒序 + limit；q 对标题/详情/meta.host 做不区分大小写包含匹配 */
export function filterTimeline(events: TimelineEvent[], query: TimelineQuery = {}): TimelineEvent[] {
  const type = norm(query.type).toLowerCase()
  const level = norm(query.level).toLowerCase()
  const q = norm(query.q).toLowerCase()
  const since = Number(query.since) || 0
  const limit = Math.max(1, Math.min(2000, Number(query.limit) || 300))
  return (Array.isArray(events) ? events : [])
    .filter((e) => {
      if (!e || typeof e !== 'object') return false
      if (type && type !== 'all' && e.type !== type) return false
      if (level && level !== 'all' && e.level !== level) return false
      if (since && (Number(e.ts) || 0) < since) return false
      if (q) {
        const hay = (e.title + ' ' + (e.detail || '') + ' ' + ((e.meta && (e.meta.host || e.meta.rule)) || '')).toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    .sort((a, b) => b.ts - a.ts)
    .slice(0, limit)
}

export function summarizeTimeline(events: TimelineEvent[]): TimelineSummary {
  const list = Array.isArray(events) ? events : []
  const byType: Record<string, number> = {}
  const byLevel: Record<string, number> = {}
  let lastExitIp = '', lastMode = '', lastEventAt = 0, alerts = 0, lastExitAt = 0, lastModeAt = 0
  for (const e of list) {
    if (!e) continue
    byType[e.type] = (byType[e.type] || 0) + 1
    byLevel[e.level] = (byLevel[e.level] || 0) + 1
    if (e.level === 'warn' || e.level === 'error' || e.type === 'alert') alerts++
    if (e.ts > lastEventAt) lastEventAt = e.ts
    if (e.type === 'exit-ip' && e.meta && e.meta.ip && e.ts > lastExitAt) { lastExitIp = String(e.meta.ip); lastExitAt = e.ts }
    if (e.type === 'mode' && e.meta && e.meta.mode && e.ts > lastModeAt) { lastMode = String(e.meta.mode); lastModeAt = e.ts }
  }
  return { total: list.length, byType, byLevel, lastExitIp, lastMode, lastEventAt, alerts }
}

export function sanitizeTimelineEvent(raw: any): TimelineEvent | null {
  if (!raw || typeof raw !== 'object') return null
  const type = TIMELINE_TYPES.includes(raw.type) ? raw.type : 'log'
  const level: TimelineLevel = raw.level === 'warn' || raw.level === 'error' ? raw.level : 'info'
  const ts = Number(raw.ts)
  if (!Number.isFinite(ts) || ts <= 0) return null
  const ev: TimelineEvent = {
    id: norm(raw.id) || ts.toString(36) + '-' + Math.random().toString(36).slice(2, 8),
    ts, type, level, title: norm(raw.title).slice(0, 300) || '事件'
  }
  if (raw.detail) ev.detail = norm(raw.detail).slice(0, 1200)
  if (raw.meta && typeof raw.meta === 'object') ev.meta = raw.meta
  return ev
}

export class TimelineStore {
  private events: TimelineEvent[] = []
  private readonly seenConn = new Set<string>()
  private exitIp = ''
  private mode = ''
  private saveTimer: any = null
  private readonly max: number
  private readonly file: string

  constructor(file = '', max = TIMELINE_MAX) {
    this.max = Math.max(50, Math.min(5000, Number(max) || TIMELINE_MAX))
    this.file = file || ''
    if (this.file) this.load()
  }

  load(): void {
    if (!this.file) return
    try {
      if (!fs.existsSync(this.file)) return
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf-8'))
      const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.events) ? raw.events : [])
      this.events = list.map(sanitizeTimelineEvent).filter(Boolean).slice(-this.max) as TimelineEvent[]
      this.events.sort((a, b) => b.ts - a.ts)
    } catch { this.events = [] }
  }

  private scheduleSave(): void {
    if (!this.file || this.saveTimer) return
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.flush() }, 300)
    try { this.saveTimer.unref?.() } catch { /* ignore */ }
  }

  flush(): void {
    if (!this.file) return
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = this.file + '.tmp-' + process.pid + '-' + Date.now()
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, events: this.events.slice(0, this.max) }), { encoding: 'utf-8', mode: 0o600 })
      fs.renameSync(tmp, this.file)
    } catch { /* 时间线落盘失败不影响主流程 */ }
  }

  add(ev: TimelineEvent | null): TimelineEvent | null {
    if (!ev) return null
    this.events.unshift(ev)
    if (this.events.length > this.max) this.events.length = this.max
    this.scheduleSave()
    return ev
  }

  record(type: TimelineType, title: string, detail = '', level: TimelineLevel = 'info', meta?: Record<string, any>): TimelineEvent {
    return this.add(makeTimelineEvent(type, title, detail, level, meta)) as TimelineEvent
  }

  /** 只有出口 IP 相对上次发生变化才记录（忽略空值） */
  recordExitIp(ip: string): TimelineEvent | null {
    const v = norm(ip)
    if (!v || v === this.exitIp) return null
    const prev = this.exitIp
    this.exitIp = v
    return this.record('exit-ip', '出口 IP ' + (prev ? '变化' : '已确认') + '：' + v, prev ? '上一出口 ' + prev : '', 'info', { ip: v, prev })
  }

  recordMode(mode: string, detail = ''): TimelineEvent | null {
    const m = norm(mode)
    if (!m) return null
    if (m === this.mode) return null
    this.mode = m
    return this.record('mode', '路由模式切换为「' + m + '」', detail, 'info', { mode: m })
  }

  /** 新连接按连接 id 去重；没有 id 时按 host|rule 在短窗口内去重 */
  recordConnection(raw: any): TimelineEvent | null {
    // 热路径：先看 id，命中就刷新 LRU 位置并直接返回，不再构造事件/解析主机名。
    // 刷新 LRU 还能防止长连接在大量新连接把 FIFO 挤满后被当成新连接重复记录。
    const rawId = norm(raw && typeof raw === 'object' ? raw.id : '')
    const idKey = rawId ? 'id:' + rawId : ''
    if (idKey && this.seenConn.has(idKey)) {
      this.seenConn.delete(idKey)
      this.seenConn.add(idKey)
      return null
    }
    const ev = makeConnectionEvent(raw)
    if (!ev) return null
    const meta: any = ev.meta || {}
    const key = idKey || ('hr:' + meta.host + '|' + meta.rule + '|' + meta.rulePayload)
    if (this.seenConn.has(key)) return null
    this.seenConn.add(key)
    if (this.seenConn.size > 2000) {
      const first = this.seenConn.values().next().value
      if (first !== undefined) this.seenConn.delete(first)
    }
    return this.add(ev)
  }

  recordLog(raw: any): TimelineEvent | null {
    const msg = norm(raw && typeof raw === 'object' ? raw.payload || raw.message : raw)
    if (!msg) return null
    const level = classifyLogLevel(raw)
    // 普通 info 内核日志量很大：只记录启动/监听/接管/状态类关键行，warn/error 全记
    if (level === 'info' && !/listening|start|config|tun|proxy|dns|provider|rule|^\[(sysproxy|tun|guard|scene|kill-switch|resume|ruleset|sub|singbox|shortcut)\]/i.test(msg)) {
      return null
    }
    return this.record('log', msg.slice(0, 240), '', level, { source: 'core', raw: msg.slice(0, 800) })
  }

  recordAlert(title: string, detail = '', level: TimelineLevel = 'warn', meta?: Record<string, any>): TimelineEvent {
    return this.record('alert', title, detail, level === 'info' ? 'warn' : level, meta)
  }

  query(q: TimelineQuery = {}): { events: TimelineEvent[]; total: number; summary: TimelineSummary } {
    const events = filterTimeline(this.events, q)
    return { events, total: this.events.length, summary: summarizeTimeline(this.events) }
  }

  summary(): TimelineSummary {
    return summarizeTimeline(this.events)
  }

  clear(): void {
    this.events = []
    this.seenConn.clear()
    this.exitIp = ''
    this.mode = ''
    this.scheduleSave()
  }
}

let singleton: TimelineStore | null = null

export function initTimeline(file: string): TimelineStore {
  if (!singleton) singleton = new TimelineStore(file)
  return singleton
}

export function getTimeline(): TimelineStore {
  if (!singleton) singleton = new TimelineStore('')
  return singleton
}
