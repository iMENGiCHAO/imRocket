/**
 * 流量账本 Flow Ledger
 *
 * 传统连接列表只保留「实时连接」，连接一断就什么都没有。
 * 流量账本把每条代理连接在结束时结算成一条记录（上下行取最终值），按天分片写入 JSONL，
 * 默认滚动保留 30 天，支持按 域名 / 规则 / 订阅 / 节点 / 进程 聚合、筛选、导出 CSV/JSON。
 *
 * 设计约束：
 *  - 本模块保持纯 Node（fs / path），顶层不 import electron，方便单元测试；
 *    运行期单例通过 require('electron').app 惰性取 userData 目录。
 *  - 写入同步追加：连接关闭即落盘，进程退出/重启不丢已结算记录。
 *  - 同一连接 id 只记一次（幂等）；坏行跳过不影响其余记录读取。
 */
import fs from 'node:fs'
import path from 'node:path'

export interface FlowRecord {
  id: string
  host: string
  ip: string
  port: number
  network: string
  startAt: number
  endAt: number
  durationMs: number
  up: number
  down: number
  rule: string
  rulePayload: string
  chains: string[]
  subId: string
  subName: string
  nodeName: string
  process: string
  outbound: string
}

export interface FlowConfig {
  enabled: boolean
  retentionDays: number
}

export const DEFAULT_FLOW_CONFIG: FlowConfig = { enabled: true, retentionDays: 30 }

export function normalizeFlowConfig(input: any): FlowConfig {
  const src = input && typeof input === 'object' ? input : {}
  const enabled = src.enabled === undefined ? true : !!src.enabled
  let days = Number(src.retentionDays)
  if (!Number.isFinite(days) || days <= 0) days = DEFAULT_FLOW_CONFIG.retentionDays
  days = Math.max(1, Math.min(365, Math.round(days)))
  return { enabled, retentionDays: days }
}

/** 本地时区的日期键 YYYY-MM-DD（按用户看到的「今天」分片） */
export function localDayKey(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export interface FlowSubInfo {
  id: string
  name: string
}

function parseTime(v: any): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v
  if (typeof v === 'string' && v.trim()) {
    const t = Date.parse(v)
    if (Number.isFinite(t) && t > 0) return t
  }
  return null
}

function cleanIp(raw: any): string {
  let ip = String(raw || '').trim()
  // remoteDestination 可能是 "1.2.3.4:443"（IPv4:端口），去掉端口；IPv6 保留原样
  const m = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(ip)
  if (m) ip = m[1]
  return ip
}

function nonNeg(v: any): number {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** 把 mihomo /connections 的一条连接映射成账本记录 */
export function buildFlowRecord(
  conn: any,
  opts: {
    endAt: number
    firstSeenAt?: number
    subLookup?: ((nodeName: string) => FlowSubInfo | null) | null
  }
): FlowRecord {
  const md = (conn && conn.metadata) || {}
  const chains: string[] = Array.isArray(conn?.chains)
    ? conn.chains.map((x: any) => String(x || '').trim()).filter(Boolean)
    : []
  const nodeName = chains.length ? chains[0] : ''
  const outbound = chains.length ? chains[chains.length - 1] : ''
  const ip = cleanIp(md.destinationIP || md.remoteDestination || '')
  const host = String(md.host || md.sniffHost || ip || '').trim()
  const port = Math.max(0, Math.round(nonNeg(md.destinationPort)))
  const endAt = opts.endAt
  let startAt = parseTime(conn?.start)
  if (startAt === null) startAt = parseTime(opts.firstSeenAt) ?? endAt
  if (startAt > endAt) startAt = endAt
  const sub = nodeName && opts.subLookup ? opts.subLookup(nodeName) : null
  return {
    id: String(conn?.id || ''),
    host,
    ip,
    port,
    network: String(md.network || ''),
    startAt,
    endAt,
    durationMs: Math.max(0, endAt - startAt),
    up: nonNeg(conn?.upload),
    down: nonNeg(conn?.download),
    rule: String(conn?.rule || ''),
    rulePayload: String(conn?.rulePayload || ''),
    chains,
    subId: sub?.id || '',
    subName: sub?.name || '',
    nodeName,
    process: String(md.process || md.processPath || ''),
    outbound
  }
}

export interface ClosedConn {
  conn: any
  firstSeenAt: number
  endAt: number
}

/**
 * 连接生命周期跟踪器：内核 /connections 每秒推送全量活跃连接，
 * 我们只关心「上秒在、这秒不在」的连接——那才是真正结束、字节数已定型的连接。
 */
export class FlowTracker {
  private pending = new Map<string, { conn: any; firstSeenAt: number }>()
  private seq = 0

  private keyOf(conn: any): string {
    const id = conn && typeof conn.id === 'string' ? conn.id : ''
    if (id) return id
    const md = (conn && conn.metadata) || {}
    const k = [md.host || md.sniffHost || md.destinationIP || '', md.destinationPort || '', conn?.start || ''].join('|')
    if (k !== '||') return 'anon:' + k
    return 'anon:#' + (++this.seq)
  }

  ingest(list: any[], now: number): ClosedConn[] {
    const arr = Array.isArray(list) ? list : []
    const nextIds = new Set<string>()
    const closed: ClosedConn[] = []
    for (const raw of arr) {
      if (!raw || typeof raw !== 'object') continue
      const conn = raw.id ? raw : { ...raw, id: this.keyOf(raw) }
      const id = String(conn.id)
      nextIds.add(id)
      const cur = this.pending.get(id)
      if (cur) cur.conn = conn
      else this.pending.set(id, { conn, firstSeenAt: now })
    }
    for (const [id, cur] of Array.from(this.pending.entries())) {
      if (nextIds.has(id)) continue
      this.pending.delete(id)
      closed.push({ conn: cur.conn, firstSeenAt: cur.firstSeenAt, endAt: now })
    }
    return closed
  }

  /** 给在表连接补进程归因（例如内核 process 为空、由 lsof 源端口映射稍后补齐） */
  enrichPendingProcess(resolve: (conn: any) => string): void {
    for (const cur of this.pending.values()) {
      const md = cur.conn && cur.conn.metadata
      if (!md || md.process || md.processPath) continue
      const name = resolve(cur.conn)
      if (name) md.process = name
    }
  }

  /** 盲结算全部在表连接（流停止 / 应用退出 / 内核重启时调用） */
  flush(now: number): ClosedConn[] {
    const out: ClosedConn[] = []
    for (const cur of this.pending.values()) out.push({ conn: cur.conn, firstSeenAt: cur.firstSeenAt, endAt: now })
    this.pending.clear()
    return out
  }

  size(): number {
    return this.pending.size
  }

  activeIds(): string[] {
    return Array.from(this.pending.keys())
  }
}

export interface FlowQuery {
  since?: number
  until?: number
  host?: string
  rule?: string
  sub?: string
  node?: string
  process?: string
  ruleType?: string
  limit?: number
  offset?: number
}

export interface FlowSummary {
  connections: number
  up: number
  down: number
  bytes: number
  firstAt: number
  lastAt: number
}

export interface FlowQueryResult {
  total: number
  matched: number
  records: FlowRecord[]
  summary: FlowSummary
}

export type FlowGroupBy = 'domain' | 'rule' | 'sub' | 'node' | 'process'

export interface FlowAggregateRow {
  key: string
  connections: number
  up: number
  down: number
  total: number
  share: number
  lastAt: number
}

export interface FlowStats {
  records: number
  days: number
  up: number
  down: number
  bytes: number
  oldest: number
  newest: number
}

function parseFlowLine(line: string): FlowRecord | null {
  const s = String(line || '').trim()
  if (!s) return null
  try {
    const o = JSON.parse(s)
    if (!o || typeof o !== 'object' || !o.id) return null
    return {
      id: String(o.id),
      host: String(o.host || ''),
      ip: String(o.ip || ''),
      port: nonNeg(o.port),
      network: String(o.network || ''),
      startAt: parseTime(o.startAt) ?? 0,
      endAt: parseTime(o.endAt) ?? 0,
      durationMs: nonNeg(o.durationMs),
      up: nonNeg(o.up),
      down: nonNeg(o.down),
      rule: String(o.rule || ''),
      rulePayload: String(o.rulePayload || ''),
      chains: Array.isArray(o.chains) ? o.chains.map(String) : [],
      subId: String(o.subId || ''),
      subName: String(o.subName || ''),
      nodeName: String(o.nodeName || ''),
      process: String(o.process || ''),
      outbound: String(o.outbound || '')
    }
  } catch {
    return null
  }
}

function summaryOf(records: FlowRecord[]): FlowSummary {
  const s: FlowSummary = { connections: records.length, up: 0, down: 0, bytes: 0, firstAt: 0, lastAt: 0 }
  for (const r of records) {
    s.up += r.up
    s.down += r.down
    s.bytes += r.up + r.down
    if (!s.firstAt || r.startAt < s.firstAt) s.firstAt = r.startAt
    if (r.endAt > s.lastAt) s.lastAt = r.endAt
  }
  return s
}

function hasText(hay: string, needle?: string): boolean {
  if (!needle) return true
  return hay.toLowerCase().includes(String(needle).toLowerCase())
}

export function filterRecords(records: FlowRecord[], q: FlowQuery = {}): FlowRecord[] {
  const out: FlowRecord[] = []
  for (const r of records) {
    if (q.since !== undefined && r.endAt < q.since) continue
    if (q.until !== undefined && r.endAt > q.until) continue
    if (!hasText(r.host, q.host) && !hasText(r.ip, q.host)) continue
    if (!hasText(r.rule, q.rule) && !hasText(r.rule + ' ' + r.rulePayload, q.rule)) continue
    if (q.ruleType && !hasText(r.rule, q.ruleType)) continue
    if (q.sub && !hasText(r.subName, q.sub) && !hasText(r.subId, q.sub)) continue
    if (!hasText(r.nodeName, q.node)) continue
    if (!hasText(r.process, q.process)) continue
    out.push(r)
  }
  return out.sort((a, b) => b.endAt - a.endAt || b.startAt - a.startAt)
}

export function queryRecords(all: FlowRecord[], q: FlowQuery = {}): FlowQueryResult {
  const filtered = filterRecords(all, q)
  const limitRaw = Number(q.limit)
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(5000, Math.floor(limitRaw)) : 200
  const offset = Number.isFinite(Number(q.offset)) && Number(q.offset) > 0 ? Math.floor(Number(q.offset)) : 0
  return {
    total: all.length,
    matched: filtered.length,
    records: filtered.slice(offset, offset + limit),
    summary: summaryOf(filtered)
  }
}

export function flowGroupKey(r: FlowRecord, by: FlowGroupBy): string {
  switch (by) {
    case 'domain':
      return (r.host || '(未知域名)').toLowerCase()
    case 'rule':
      return (r.rule || '(未知规则)') + (r.rulePayload ? ' ' + r.rulePayload : '')
    case 'sub':
      return r.subName || r.subId || '(未归属订阅)'
    case 'node':
      return r.nodeName || '(未知节点)'
    case 'process':
      return r.process || '(未知进程)'
    default:
      return '(未知)'
  }
}

export function aggregateRecords(records: FlowRecord[], by: FlowGroupBy): FlowAggregateRow[] {
  const map = new Map<string, FlowAggregateRow>()
  let grand = 0
  for (const r of records) {
    const key = flowGroupKey(r, by)
    const total = r.up + r.down
    grand += total
    let row = map.get(key)
    if (!row) {
      row = { key, connections: 0, up: 0, down: 0, total: 0, share: 0, lastAt: 0 }
      map.set(key, row)
    }
    row.connections += 1
    row.up += r.up
    row.down += r.down
    row.total += total
    if (r.endAt > row.lastAt) row.lastAt = r.endAt
  }
  const rows = Array.from(map.values())
  for (const row of rows) row.share = grand > 0 ? Math.round((row.total / grand) * 1000) / 10 : 0
  rows.sort((a, b) => b.total - a.total || b.connections - a.connections || a.key.localeCompare(b.key))
  return rows
}

export const FLOW_CSV_HEADERS = [
  'id', 'host', 'ip', 'port', 'network', 'startAt', 'endAt', 'durationMs', 'up', 'down',
  'rule', 'rulePayload', 'chains', 'subId', 'subName', 'nodeName', 'process', 'outbound'
] as const

function csvEscape(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v)
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"'
  return s
}

/** 导出 CSV：默认带 UTF-8 BOM，Excel / Numbers 直接打开中文不乱码 */
export function toCsv(records: FlowRecord[], opts: { bom?: boolean } = {}): string {
  const lines: string[] = [FLOW_CSV_HEADERS.join(',')]
  for (const r of records) {
    lines.push([
      r.id, r.host, r.ip, r.port, r.network,
      new Date(r.startAt).toISOString(), new Date(r.endAt).toISOString(), r.durationMs,
      r.up, r.down, r.rule, r.rulePayload, r.chains.join(' → '),
      r.subId, r.subName, r.nodeName, r.process, r.outbound
    ].map(csvEscape).join(','))
  }
  const body = lines.join('\n') + '\n'
  return (opts.bom === false ? '' : '\uFEFF') + body
}

export function toJson(records: FlowRecord[], meta: Record<string, unknown> = {}): string {
  return JSON.stringify({ exportedAt: Date.now(), ...meta, count: records.length, records }, null, 2)
}

/**
 * 按天分片 JSONL 账本。所有方法同步执行（单机单实例，量级可控：30 天数万条记录）。
 */
export class FlowLedger {
  readonly dir: string
  private retentionDays: number
  private cache = new Map<string, FlowRecord[]>()
  private ids = new Set<string>()
  private loaded = false
  private lastPruneDay = ''

  constructor(dir: string, opts: { retentionDays?: number } = {}) {
    this.dir = dir
    this.retentionDays = normalizeFlowConfig({ retentionDays: opts.retentionDays }).retentionDays
  }

  setRetentionDays(days: number): void {
    this.retentionDays = normalizeFlowConfig({ retentionDays: days }).retentionDays
  }

  getRetentionDays(): number {
    return this.retentionDays
  }

  private cutoffDay(now: number): string {
    return localDayKey(now - (this.retentionDays - 1) * 86400000)
  }

  private shardNames(): string[] {
    try {
      return fs.readdirSync(this.dir).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort()
    } catch {
      return []
    }
  }

  private loadShard(name: string): FlowRecord[] {
    const out: FlowRecord[] = []
    try {
      const text = fs.readFileSync(path.join(this.dir, name), 'utf-8')
      for (const line of text.split('\n')) {
        const rec = parseFlowLine(line)
        if (rec) out.push(rec)
      }
    } catch {
      /* 文件半写/被删：跳过 */
    }
    return out
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    const cutoff = this.cutoffDay(Date.now())
    for (const name of this.shardNames()) {
      const day = name.slice(0, 10)
      if (day < cutoff) continue
      const recs = this.loadShard(name)
      this.cache.set(day, recs)
      for (const r of recs) this.ids.add(r.id)
    }
  }

  /** 记一条已结束连接；返回是否真正写入（重复 id 返回 false） */
  record(rec: FlowRecord): boolean {
    if (!rec || !rec.id) return false
    this.ensureLoaded()
    if (this.ids.has(rec.id)) return false
    const day = localDayKey(rec.endAt)
    try {
      fs.mkdirSync(this.dir, { recursive: true })
      fs.appendFileSync(path.join(this.dir, day + '.jsonl'), JSON.stringify(rec) + '\n', { encoding: 'utf-8', mode: 0o600 })
    } catch {
      return false
    }
    this.ids.add(rec.id)
    const list = this.cache.get(day)
    if (list) list.push(rec)
    else this.cache.set(day, [rec])
    const today = localDayKey(Date.now())
    if (this.lastPruneDay !== today) {
      this.lastPruneDay = today
      try { this.prune(Date.now()) } catch { /* ignore */ }
    }
    return true
  }

  allRecords(): FlowRecord[] {
    this.ensureLoaded()
    const out: FlowRecord[] = []
    for (const list of this.cache.values()) for (const r of list) out.push(r)
    return out
  }

  query(q: FlowQuery = {}): FlowQueryResult {
    return queryRecords(this.allRecords(), q)
  }

  aggregate(by: FlowGroupBy, q: FlowQuery = {}): FlowAggregateRow[] {
    return aggregateRecords(filterRecords(this.allRecords(), q), by)
  }

  exportRecords(q: FlowQuery = {}): FlowRecord[] {
    return filterRecords(this.allRecords(), q)
  }

  /** 删除保留窗口之外的分片文件；返回删除的文件数 */
  prune(now: number = Date.now()): number {
    const cutoff = this.cutoffDay(now)
    let removed = 0
    for (const name of this.shardNames()) {
      const day = name.slice(0, 10)
      if (day < cutoff) {
        try {
          fs.unlinkSync(path.join(this.dir, name))
          removed++
          this.cache.delete(day)
        } catch { /* ignore */ }
      }
    }
    if (removed && this.loaded) this.rebuildIds()
    return removed
  }

  private rebuildIds(): void {
    this.ids = new Set<string>()
    for (const list of this.cache.values()) for (const r of list) this.ids.add(r.id)
  }

  stats(now: number = Date.now()): FlowStats {
    this.ensureLoaded()
    const all = this.allRecords()
    const st: FlowStats = { records: all.length, days: this.cache.size, up: 0, down: 0, bytes: 0, oldest: 0, newest: 0 }
    for (const r of all) {
      st.up += r.up
      st.down += r.down
      st.bytes += r.up + r.down
      if (!st.oldest || r.endAt < st.oldest) st.oldest = r.endAt
      if (r.endAt > st.newest) st.newest = r.endAt
    }
    void now
    return st
  }

  clear(): void {
    for (const name of this.shardNames()) {
      try { fs.unlinkSync(path.join(this.dir, name)) } catch { /* ignore */ }
    }
    this.cache.clear()
    this.ids.clear()
    this.loaded = true
  }
}

// ---------------- 运行期单例（Electron 主进程用） ----------------

export interface FlowRuntime {
  config: FlowConfig
  subLookup: ((nodeName: string) => FlowSubInfo | null) | null
}

export const flowRuntime: FlowRuntime = {
  config: { ...DEFAULT_FLOW_CONFIG },
  subLookup: null
}

let singleton: FlowLedger | null = null

export function getFlowLedger(): FlowLedger {
  if (!singleton) {
    const { app } = require('electron')
    singleton = new FlowLedger(path.join(app.getPath('userData'), 'flow-ledger'), { retentionDays: flowRuntime.config.retentionDays })
  }
  return singleton
}

export function configureFlowLedger(input: { config?: any; subLookup?: ((nodeName: string) => FlowSubInfo | null) | null } = {}): FlowConfig {
  if (input.config !== undefined) flowRuntime.config = normalizeFlowConfig(input.config)
  if (input.subLookup !== undefined) flowRuntime.subLookup = input.subLookup
  if (singleton) singleton.setRetentionDays(flowRuntime.config.retentionDays)
  return flowRuntime.config
}

/** 测试用：丢弃单例 */
export function resetFlowLedgerForTests(): void {
  singleton = null
}