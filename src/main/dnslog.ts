import dns from 'node:dns'
import { promises as dnsPromises } from 'node:dns'
import http from 'node:http'
import https from 'node:https'

export interface DnsLogEntry {
  ts: number
  domain: string
  result: string
  ms: number
  server: string
  error?: string
  /** 记录类型：A / AAAA（旧 UDP 路径缺省为 A） */
  type?: string
}

const MAX_ENTRIES = 500
let enabled = false
let servers: string[] = ['223.5.5.5', '119.29.29.29']
let corePort = 0
let coreSecret = ''
const entries: DnsLogEntry[] = []
const recent = new Map<string, number>()
const pending = new Set<string>()

export function setDnsLogConfig(nextEnabled: boolean, nextServers?: string[]): void {
  enabled = !!nextEnabled
  if (nextServers && nextServers.length) servers = nextServers.map((s) => String(s).trim()).filter(Boolean)
}

/** 由主进程在内核启动/停止时注入控制器端口与密钥：DNS 日志查询走真实 mihomo DNS 栈（支持 DoH/DoT/路由规则） */
export function setDnsLogCore(port: number, secret: string): void {
  corePort = Number(port) > 0 ? Number(port) : 0
  coreSecret = String(secret || '')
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

/** 归一化用户输入的域名：允许直接粘贴完整 URL，去掉协议、路径、末尾点与首尾空白 */
export function normalizeDnsDomain(raw: string): string {
  let s = String(raw || '').trim().toLowerCase()
  if (!s) return ''
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    try { s = new URL(s).hostname } catch { /* fall through */ }
  } else if (s.includes('/')) {
    s = s.split('/')[0]
  }
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1)
  return s.replace(/\.+$/, '')
}

export function isDnsLoggableHost(host: string): boolean {
  const h = String(host || '').trim().replace(/\.$/, '')
  if (!h || h.length > 253) return false
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return false
  if (h.includes(':') || h === 'localhost') return false
  if (!/^[a-z0-9][a-z0-9._-]*\.[a-z]{2,}$/i.test(h)) return false
  return true
}

/** 配置里的 DoH URL → 标准 JSON DNS 查询地址（AliDNS / Google 的 JSON API 在 /resolve） */
export function dohJsonUrl(raw: string, domain: string, type: 'A' | 'AAAA'): string | null {
  const s = String(raw || '').trim()
  if (!/^https?:\/\//i.test(s)) return null
  let u: URL
  try { u = new URL(s) } catch { return null }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const host = u.hostname.toLowerCase()
  if (host === 'dns.alidns.com' || host === 'dns.google' || host === 'dns.google.') u.pathname = '/resolve'
  else if (!u.pathname || u.pathname === '/') u.pathname = '/dns-query'
  u.search = ''
  u.searchParams.set('name', domain)
  u.searchParams.set('type', type)
  return u.toString()
}

interface DohAnswer {
  reachable: boolean
  status: number
  ips: string[]
  error: string
}

function parseDnsJson(buf: string, type: 'A' | 'AAAA'): Omit<DohAnswer, 'reachable'> {
  let data: any = null
  try { data = JSON.parse(buf) } catch { return { status: -1, ips: [], error: '返回格式无效' } }
  if (!data || typeof data !== 'object' || typeof data.Status !== 'number') return { status: -1, ips: [], error: '返回格式无效' }
  const answers = Array.isArray(data.Answer) ? data.Answer : []
  const ips: string[] = []
  for (const a of answers) {
    if (!a || typeof a.data !== 'string') continue
    const isV4 = Number(a.type) === 1 && /^\d{1,3}(\.\d{1,3}){3}$/.test(a.data)
    const isV6 = Number(a.type) === 28 && a.data.includes(':')
    if ((type === 'A' && isV4) || (type === 'AAAA' && isV6)) ips.push(a.data)
  }
  let error = ''
  if (data.Status === 3) error = 'NXDOMAIN'
  else if (data.Status === 2) error = 'SERVFAIL'
  else if (data.Status !== 0) error = 'DNS Status ' + data.Status
  return { status: data.Status, ips, error }
}

function dohJsonAsk(url: string, type: 'A' | 'AAAA', timeout = 2200): Promise<DohAnswer> {
  return new Promise((resolve) => {
    let settled = false
    const done = (r: DohAnswer): void => { if (!settled) { settled = true; resolve(r) } }
    const mod = url.startsWith('https:') ? https : http
    let req: any
    try {
      req = mod.get(url, { timeout, headers: { accept: 'application/dns-json' } }, (res: any) => {
        let buf = ''
        res.on('data', (c: any) => { if (buf.length < 65536) buf += c })
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 400) { done({ reachable: false, status: res.statusCode, ips: [], error: 'HTTP ' + res.statusCode }); return }
          done({ reachable: true, ...parseDnsJson(buf, type) })
        })
      })
    } catch (e: any) { done({ reachable: false, status: -1, ips: [], error: String(e && e.message || e) }); return }
    req.on('timeout', () => { req.destroy(); done({ reachable: false, status: -1, ips: [], error: 'timeout' }) })
    req.on('error', (e: any) => done({ reachable: false, status: -1, ips: [], error: String((e && e.code) || (e && e.message) || e) }))
  })
}

function dohServerLabel(raw: string): string {
  try {
    const u = new URL(raw)
    return (u.port ? u.hostname + ':' + u.port : u.hostname) + ' (DoH)'
  } catch { return 'DoH' }
}

function formatIps(ips: string[]): string {
  const head = ips.slice(0, 4).join(', ')
  return ips.length > 4 ? head + ' 等 ' + ips.length + ' 个' : head
}

/** 内核 DNS 不可用（上游被墙/超时/内核未运行）时的直连 DoH JSON 兜底：使用用户配置的加密 DNS 服务器 */
async function queryDohDns(domain: string, serverList: string[]): Promise<CoreResult | null> {
  const list = (serverList || []).map((x) => String(x || '').trim()).filter((x) => !!/^https?:\/\//i.test(x))
  if (!list.length) return null
  const t0 = Date.now()
  for (const raw of list) {
    const label = dohServerLabel(raw)
    const urlA = dohJsonUrl(raw, domain, 'A')
    if (!urlA) continue
    const a = await dohJsonAsk(urlA, 'A')
    if (!a.reachable) continue
    if (a.ips.length) return { reachable: true, result: formatIps(a.ips), type: 'A', ms: Date.now() - t0, server: label }
    if (a.error === 'NXDOMAIN') return { reachable: true, result: '', type: 'A', ms: Date.now() - t0, server: label, error: 'NXDOMAIN' }
    if (a.error) continue
    const url6 = dohJsonUrl(raw, domain, 'AAAA')
    if (!url6) continue
    const a6 = await dohJsonAsk(url6, 'AAAA')
    if (!a6.reachable) continue
    if (a6.ips.length) return { reachable: true, result: formatIps(a6.ips), type: 'AAAA', ms: Date.now() - t0, server: label }
    if (a6.error === 'NXDOMAIN') return { reachable: true, result: '', type: 'A', ms: Date.now() - t0, server: label, error: 'NXDOMAIN' }
  }
  return null
}

type ResolveFn = (host: string, server: string, port: number) => Promise<string>

async function defaultResolve(host: string, server: string, port: number): Promise<string> {
  const r = new dns.Resolver({ timeout: 2500, tries: 1 })
  r.setServers([port && port !== 53 ? `${server}:${port}` : server])
  const ips = await (r as any).resolve4(host)
  return (ips as string[])[0] || ''
}

interface CoreAnswer {
  reachable: boolean
  status: number
  ips: string[]
  error: string
}

/** 通过 mihomo 控制器 /dns/query 查询真实内核 DNS（DoH 上游、缓存、路由规则一致） */
function coreDnsAsk(domain: string, type: 'A' | 'AAAA', timeout = 1500): Promise<CoreAnswer> {
  return new Promise((resolve) => {
    if (!corePort) { resolve({ reachable: false, status: -1, ips: [], error: '内核未运行' }); return }
    const path = '/dns/query?name=' + encodeURIComponent(domain) + '&type=' + type
    const req = http.get({
      host: '127.0.0.1', port: corePort, path, timeout,
      headers: coreSecret ? { Authorization: 'Bearer ' + coreSecret } : {}
    }, (res) => {
      let buf = ''
      res.on('data', (c) => { buf += c })
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 400) {
          resolve({ reachable: false, status: res.statusCode, ips: [], error: 'HTTP ' + res.statusCode })
          return
        }
        let data: any = null
        try { data = JSON.parse(buf) } catch { /* ignore */ }
        if (!data || typeof data !== 'object' || typeof data.Status !== 'number') {
          resolve({ reachable: false, status: -1, ips: [], error: '返回格式无效' })
          return
        }
        const status = data.Status
        const answers = Array.isArray(data.Answer) ? data.Answer : []
        const ips: string[] = []
        for (const a of answers) {
          if (!a || typeof a.data !== 'string') continue
          const isV4 = a.type === 1 && /^\d{1,3}(\.\d{1,3}){3}$/.test(a.data)
          const isV6 = a.type === 28 && a.data.includes(':')
          if ((type === 'A' && isV4) || (type === 'AAAA' && isV6)) ips.push(a.data)
        }
        let error = ''
        if (status === 3) error = 'NXDOMAIN'
        else if (status === 2) error = 'SERVFAIL'
        else if (status !== 0) error = 'DNS Status ' + status
        resolve({ reachable: true, status, ips, error })
      })
    })
    req.on('timeout', () => { req.destroy(); resolve({ reachable: false, status: -1, ips: [], error: 'timeout' }) })
    req.on('error', (e: any) => resolve({ reachable: false, status: -1, ips: [], error: String((e && e.code) || (e && e.message) || e) }))
  })
}

interface CoreResult {
  reachable: boolean
  result: string
  type: string
  ms: number
  server: string
  error?: string
}

async function queryCoreDns(domain: string): Promise<CoreResult> {
  const t0 = Date.now()
  const base = (type: string, server = 'mihomo DNS') => ({ reachable: true, result: '', type, ms: Date.now() - t0, server })
  const a = await coreDnsAsk(domain, 'A')
  if (!a.reachable) return { ...base('A'), reachable: false, error: a.error || '内核不可达' }
  if (a.ips.length) return { ...base('A'), result: formatIps(a.ips) }
  if (a.error) return { ...base('A'), error: a.error }
  // A 无记录且不是错误：再问 AAAA（纯 IPv6 域名）
  const a6 = await coreDnsAsk(domain, 'AAAA')
  if (a6.reachable && a6.ips.length) return { ...base('AAAA'), result: formatIps(a6.ips) }
  if (a6.reachable && a6.error) return { ...base('A'), error: a6.error }
  return { ...base('A'), error: '无解析结果' }
}

/** 单次 DNS 查询并测响应时间（可注入 resolver 便于单测） */
export async function queryDns(domain: string, serverList: string[], resolveFn: ResolveFn = defaultResolve): Promise<DnsLogEntry> {
  const parsed = parseDnsServers(serverList)
  const t0 = Date.now()
  let lastErr = ''
  for (const s of parsed) {
    try {
      const ip = await resolveFn(domain, s.host, s.port)
      if (ip) return { ts: Date.now(), domain, result: ip, ms: Date.now() - t0, server: s.host + (s.port !== 53 ? ':' + s.port : ''), type: 'A' }
      lastErr = '空结果'
    } catch (e: any) { lastErr = String(e && e.code || e && e.message || e) }
  }
  // 备用：系统 DNS（手册要求覆写 DNS 失败时回退备用 DNS）
  try {
    const sys = await dnsPromises.lookup(domain, { family: 4 })
    return { ts: Date.now(), domain, result: sys.address, ms: Date.now() - t0, server: 'system（备用）', type: 'A' }
  } catch (e: any) {
    return { ts: Date.now(), domain, result: '', ms: Date.now() - t0, server: parsed[0]?.host || 'system', error: lastErr || String(e && e.code || e), type: 'A' }
  }
}

function pushEntry(e: DnsLogEntry): void {
  entries.push(e)
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES)
}

function coreResultToEntry(host: string, core: CoreResult): DnsLogEntry {
  const e: DnsLogEntry = { ts: Date.now(), domain: host, result: core.result, ms: core.ms, server: core.server, type: core.type }
  if (core.error) e.error = core.error
  return e
}

/**
 * 解析域名：mihomo 内核 DNS 优先；内核 120ms 内未给出结果才并发直连 DoH（避免内核上游被墙/断网时白等 2 秒），
 * 最后回退旧 UDP / 系统 DNS。这样在线时走真实内核 DNS，内核失败时仍能快速拿到结果。
 */
async function resolveHostEntry(host: string, resolveFn?: ResolveFn): Promise<DnsLogEntry> {
  if (!resolveFn) {
    const coreP = queryCoreDns(host)
    let timer: NodeJS.Timeout | null = null
    const dohP = new Promise<CoreResult | null>((resolve) => {
      timer = setTimeout(() => { timer = null; resolve(queryDohDns(host, servers)) }, 120)
    })
    const stopTimer = (): void => { if (timer) { clearTimeout(timer); timer = null } }
    type SourceResult = { src: 'core' | 'doh'; r: CoreResult }
    const coreOutcome: Promise<SourceResult> = coreP.then((r) => ({ src: 'core', r }))
    const dohOutcome: Promise<SourceResult> = dohP.then((r) => r ? ({ src: 'doh', r }) : coreP.then((cr) => ({ src: 'core', r: cr })))
    const first: SourceResult = await Promise.race([coreOutcome, dohOutcome])
    if (first.src === 'doh') { stopTimer(); return coreResultToEntry(host, first.r) }
    if (first.r.reachable) { stopTimer(); return coreResultToEntry(host, first.r) }
    // 内核快速失败（例如上游 500）：等 DoH 兜底；若 DoH 也失败再走旧 UDP/系统兜底
    const doh = await dohP
    stopTimer()
    if (doh) return coreResultToEntry(host, doh)
  }
  return queryDns(host, servers, resolveFn)
}

/** 从连接元数据收到域名时调用：记录 DNS 日志（去重 + 并发保护） */
export function dnsLogHost(host: string, resolveFn?: ResolveFn): Promise<DnsLogEntry | null> {
  if (!enabled) return Promise.resolve(null)
  const h = normalizeDnsDomain(host)
  if (!isDnsLoggableHost(h)) return Promise.resolve(null)
  const now = Date.now()
  if (recent.has(h) && now - (recent.get(h) || 0) < 60000) return Promise.resolve(null)
  if (pending.has(h)) return Promise.resolve(null)
  recent.set(h, now)
  pending.add(h)
  return resolveHostEntry(h, resolveFn)
    .then((e) => { pushEntry(e); pending.delete(h); return e })
    .catch(() => { pending.delete(h); return null })
}

/** 日志页「DNS 查询」手动查询：不套 60s 去重，结果立即写入列表 */
export async function queryDnsManual(rawDomain: string): Promise<DnsLogEntry> {
  const h = normalizeDnsDomain(rawDomain)
  if (!isDnsLoggableHost(h)) throw new Error('域名格式不正确')
  const entry = await resolveHostEntry(h)
  pushEntry(entry)
  return entry
}
