import dns from 'node:dns'
import { promises as dnsPromises } from 'node:dns'

export interface DnsLogEntry {
  ts: number
  domain: string
  result: string
  ms: number
  server: string
  error?: string
}

const MAX_ENTRIES = 500
let enabled = false
let servers: string[] = ['223.5.5.5', '119.29.29.29']
const entries: DnsLogEntry[] = []
const recent = new Map<string, number>()
const pending = new Set<string>()

export function setDnsLogConfig(nextEnabled: boolean, nextServers?: string[]): void {
  enabled = !!nextEnabled
  if (nextServers && nextServers.length) servers = nextServers.map((s) => String(s).trim()).filter(Boolean)
}

export function getDnsLogState(): { enabled: boolean; entries: DnsLogEntry[] } {
  return { enabled, entries: entries.slice() }
}

export function clearDnsLogs(): void {
  entries.length = 0
  recent.clear()
}

export function parseDnsServers(list: string[]): { host: string; port: number }[] {
  const out: { host: string; port: number }[] = []
  for (const raw of list || []) {
    const s = String(raw || '').trim().replace(/^udp:\/\//i, '').replace(/^system$/i, '')
    if (!s) continue
    // 支持 1.1.1.1 / 1.1.1.1:5353 / [::1]:53；DoH/DoT 等加密地址不走普通 UDP 查询，跳过
    if (/^(https?|tls|quic|h3):\/\//i.test(s)) continue
    const v6 = s.match(/^\[([^\]]+)\](?::(\d+))?$/)
    if (v6) { out.push({ host: v6[1], port: Number(v6[2] || 53) }); continue }
    const idx = s.lastIndexOf(':')
    if (idx > 0 && s.indexOf(':') === idx) {
      const host = s.slice(0, idx), port = Number(s.slice(idx + 1))
      if (host && Number.isFinite(port) && port > 0) { out.push({ host, port }); continue }
    }
    out.push({ host: s, port: 53 })
  }
  return out
}

export function isDnsLoggableHost(host: string): boolean {
  const h = String(host || '').trim().replace(/\.$/, '')
  if (!h || h.length > 253) return false
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return false
  if (h.includes(':') || h === 'localhost') return false
  if (!/^[a-z0-9][a-z0-9._-]*\.[a-z]{2,}$/i.test(h)) return false
  return true
}

type ResolveFn = (host: string, server: string, port: number) => Promise<string>

async function defaultResolve(host: string, server: string, port: number): Promise<string> {
  const r = new dns.Resolver({ timeout: 2500, tries: 1 })
  r.setServers([port && port !== 53 ? `${server}:${port}` : server])
  const ips = await (r as any).resolve4(host)
  return (ips as string[])[0] || ''
}

/** 单次 DNS 查询并测响应时间（可注入 resolver 便于单测） */
export async function queryDns(domain: string, serverList: string[], resolveFn: ResolveFn = defaultResolve): Promise<DnsLogEntry> {
  const parsed = parseDnsServers(serverList)
  const t0 = Date.now()
  let lastErr = ''
  for (const s of parsed) {
    try {
      const ip = await resolveFn(domain, s.host, s.port)
      if (ip) return { ts: Date.now(), domain, result: ip, ms: Date.now() - t0, server: s.host + (s.port !== 53 ? ':' + s.port : '') }
      lastErr = '空结果'
    } catch (e: any) { lastErr = String(e && e.code || e && e.message || e) }
  }
  // 备用：系统 DNS（手册要求覆写 DNS 失败时回退备用 DNS）
  try {
    const sys = await dnsPromises.lookup(domain, { family: 4 })
    return { ts: Date.now(), domain, result: sys.address, ms: Date.now() - t0, server: 'system（备用）' }
  } catch (e: any) {
    return { ts: Date.now(), domain, result: '', ms: Date.now() - t0, server: parsed[0]?.host || 'system', error: lastErr || String(e && e.code || e) }
  }
}

function pushEntry(e: DnsLogEntry): void {
  entries.push(e)
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES)
}

/** 从连接元数据收到域名时调用：记录 DNS 日志（去重 + 并发保护） */
export function dnsLogHost(host: string, resolveFn?: ResolveFn): Promise<DnsLogEntry | null> {
  if (!enabled) return Promise.resolve(null)
  const h = String(host || '').trim().toLowerCase().replace(/\.$/, '')
  if (!isDnsLoggableHost(h)) return Promise.resolve(null)
  const now = Date.now()
  if (recent.has(h) && now - (recent.get(h) || 0) < 60000) return Promise.resolve(null)
  if (pending.has(h)) return Promise.resolve(null)
  recent.set(h, now)
  pending.add(h)
  return queryDns(h, servers, resolveFn).then((e) => { pushEntry(e); pending.delete(h); return e }).catch(() => { pending.delete(h); return null })
}
