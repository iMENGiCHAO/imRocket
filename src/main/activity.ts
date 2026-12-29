/**
 * 活动记录：域名访问历史 + 分钟级流量历史。
 * 纯逻辑（解析/裁剪/取主机名）与文件 IO 分离，便于单测。
 * 落盘为 JSONL（每行一条记录），带滚动窗口上限。
 */
import fs from 'node:fs'
import path from 'node:path'

export interface VisitRecord {
  t: 'visit'
  ts: number
  host: string
  chains: string[]
  rule: string
  bytes: number
}

export interface TrafficRecord {
  t: 'traffic'
  ts: number
  up: number
  down: number
}

export type ActivityRecord = VisitRecord | TrafficRecord

export const MAX_VISIT = 2000
export const MAX_TRAFFIC = 720

export function serialize(r: ActivityRecord): string {
  return JSON.stringify(r)
}

/** 解析 JSONL，坏行跳过 */
export function parseLines(text: string): ActivityRecord[] {
  const out: ActivityRecord[] = []
  for (const line of (text || '').split('\n')) {
    const s = line.trim()
    if (!s) continue
    try {
      const o: any = JSON.parse(s)
      if (o && o.t === 'visit' && typeof o.host === 'string' && o.host) {
        out.push({
          t: 'visit', ts: Number(o.ts) || 0, host: o.host,
          chains: Array.isArray(o.chains) ? o.chains.map(String) : [],
          rule: String(o.rule || ''), bytes: Number(o.bytes) || 0
        })
      } else if (o && o.t === 'traffic') {
        out.push({ t: 'traffic', ts: Number(o.ts) || 0, up: Number(o.up) || 0, down: Number(o.down) || 0 })
      }
    } catch { /* 坏行跳过 */ }
  }
  return out
}

/** 滚动窗口裁剪：分别限制 visit / traffic 条数，保持时间倒序 */
export function capRecords(list: ActivityRecord[], maxVisit = MAX_VISIT, maxTraffic = MAX_TRAFFIC): ActivityRecord[] {
  const visits = list.filter(r => r.t === 'visit').slice(0, maxVisit)
  const traffic = list.filter(r => r.t === 'traffic').slice(0, maxTraffic)
  return [...visits, ...traffic].sort((a, b) => b.ts - a.ts)
}

/** 从 mihomo 连接项里取主机名（优先 host，其次域名形式的 destinationIP） */
export function extractHost(conn: any): string {
  const md = conn && conn.metadata
  if (!md) return ''
  if (typeof md.host === 'string' && md.host) return md.host
  const ip = String(md.destinationIP || '')
  const port = md.destinationPort
  if (!ip) return ''
  // 内网 IP 直接带端口，外网 IP 只记 IP（无法反查域名，不猜）
  if (port) return ip + ':' + port
  return ip
}

/** 连接累计流量字节数 */
export function connBytes(conn: any): number {
  const t = conn && conn.download
  const u = conn && conn.upload
  return (Number(t) || 0) + (Number(u) || 0)
}

/** 人类可读字节 */
export function formatBytes(n: number): string {
  const v = Number(n) || 0
  if (v < 1024) return v + ' B'
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB'
  if (v < 1024 * 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB'
  return (v / 1024 / 1024 / 1024).toFixed(2) + ' GB'
}

export class ActivityStore {
  private readonly file: string
  private readonly seenHosts = new Set<string>()
  private loaded = false

  constructor(userDataDir: string) {
    this.file = path.join(userDataDir, 'activity.jsonl')
  }

  private load(): ActivityRecord[] {
    if (this.loaded) return []
    this.loaded = true
    try {
      const text = fs.readFileSync(this.file, 'utf-8')
      for (const r of parseLines(text)) {
        if (r.t === 'visit') this.seenHosts.add(r.host)
      }
    } catch { /* 文件不存在即空 */ }
    return []
  }

  /** 读全部记录（倒序） */
  readAll(): ActivityRecord[] {
    this.load()
    try {
      const text = fs.readFileSync(this.file, 'utf-8')
      return capRecords(parseLines(text))
    } catch {
      return []
    }
  }

  /** 记录一次访问；同一 host 在窗口内只记一次（幂等） */
  recordVisit(host: string, chains: string[] = [], rule = '', bytes = 0): boolean {
    if (!host) return false
    this.load()
    if (this.seenHosts.has(host)) return false
    this.seenHosts.add(host)
    const rec: VisitRecord = { t: 'visit', ts: Date.now(), host, chains: chains.map(String), rule: String(rule || ''), bytes: Number(bytes) || 0 }
    this.append(rec)
    return true
  }

  /** 记录一分钟流量采样 */
  recordTraffic(up: number, down: number): void {
    this.load()
    this.append({ t: 'traffic', ts: Date.now(), up: Number(up) || 0, down: Number(down) || 0 })
  }

  private append(rec: ActivityRecord): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.appendFileSync(this.file, serialize(rec) + '\n', { encoding: 'utf-8', mode: 0o600 })
    } catch (e) { console.error('[activity] 写盘失败:', e) }
  }

  /** 裁剪磁盘文件，防止无限增长 */
  trim(): void {
    try {
      const all = this.readAll()
      const text = all.map(serialize).join('\n') + (all.length ? '\n' : '')
      fs.writeFileSync(this.file, text, { encoding: 'utf-8', mode: 0o600 })
      this.seenHosts.clear()
      for (const r of all) if (r.t === 'visit') this.seenHosts.add(r.host)
    } catch { /* 忽略 */ }
  }

  /** 清空 */
  clear(): void {
    try { fs.writeFileSync(this.file, '', { encoding: 'utf-8', mode: 0o600 }) } catch { /* 忽略 */ }
    this.seenHosts.clear()
    this.loaded = true
  }
}

let singleton: ActivityStore | null = null

/** 惰性单例：userData/activity.jsonl（electron 仅在调用时才 require，便于纯逻辑单测） */
export function getActivityStore(): ActivityStore {
  if (!singleton) {
    const { app } = require('electron')
    singleton = new ActivityStore(app.getPath('userData'))
  }
  return singleton
}
