import yaml from 'js-yaml'
import { normalizeTlsFingerprint } from './tls-fingerprint'
import { parseHosts, toMihomoHosts } from './hosts'
import { moduleRules, moduleHosts } from './module'
import { splitRulesForMihomo } from './ruletypes'
import { normalizeNameserverPolicy, normalizeFakeIpFilter, normalizeFallbackIpcidr, validateFakeIpRange } from './dns-advanced'
import { applyMuxToProxies, normalizeSubHeaders } from './request-options'
import { app } from 'electron'
import fs from 'node:fs'
import { backupPathOf, withFileLock, writeFileAtomic, writeWithBackup } from './atomic-file'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import vm from 'node:vm'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import net from 'node:net'
import { extractRuleProviderEntries, ruleSetPath } from './rule-provider'
import { DEFAULT_DELAY_TEST_URL, DEFAULT_SUB_USER_AGENT, DEFAULT_MIXED_PORT } from './defaults'

export interface Subscription {
  id: string
  name: string
  url?: string
  content?: string
  updatedAt?: string
  nodeCount: number
  /** Shadowrocket 风格的订阅节点筛选：正则或 $server 批量整理脚本 */
  filter?: string
  /** 服务端 `subscription-userinfo` 响应头解析出的流量与到期信息 */
  usage?: SubscriptionUsage
  /** 最近一次拉取尝试时间（成功或失败都记录，用于失败退避） */
  lastAttemptAt?: string
  /** 最近一次拉取失败原因；成功后清除 */
  lastError?: string
  /** 连续失败次数（成功后归零） */
  failCount?: number
  /** 订阅级 User-Agent 覆盖（留空用设置里的全局 UA） */
  userAgent?: string
  /** 订阅级附加请求头覆盖（非空时替代全局 subHeaders） */
  headers?: Record<string, string>
}

/** 订阅自动更新失败后的指数退避：5 分钟起，逐次翻倍，最多 6 小时 */
export function subscriptionRetryDelayMs(failCount: number, baseMin = 5, maxMin = 360): number {
  const n = Math.max(1, Math.floor(Number(failCount) || 1))
  const base = Math.max(1, Number(baseMin) || 5)
  const cap = Math.max(base, Number(maxMin) || 360)
  return Math.min(cap, base * Math.pow(2, Math.min(10, n - 1))) * 60 * 1000
}

/**
 * 自动更新是否到期：
 * - 连续失败时按 lastAttemptAt + 指数退避，避免服务端故障时每分钟重试打爆网络/日志；
 * - 正常时按 updatedAt + 用户设置的间隔；
 * - 手动更新与首次导入不受影响。
 */
export function isSubscriptionAutoDue(
  sub: Pick<Subscription, 'url' | 'updatedAt' | 'lastAttemptAt' | 'failCount'>,
  nowMs: number,
  intervalMin: number
): boolean {
  if (!sub || !sub.url) return false
  const mins = Number(intervalMin) || 0
  if (mins < 5) return false
  const time = (v?: string): number => {
    const t = v ? Date.parse(v) : 0
    return Number.isFinite(t) && t > 0 ? t : 0
  }
  const fails = Math.max(0, Math.floor(Number(sub.failCount) || 0))
  if (fails > 0) {
    const lastAttempt = time(sub.lastAttemptAt)
    if (!lastAttempt) return true
    return nowMs - lastAttempt >= subscriptionRetryDelayMs(fails, Math.min(5, mins))
  }
  const updated = time(sub.updatedAt)
  if (!updated) return true
  return nowMs - updated >= mins * 60 * 1000
}

export function markSubscriptionSuccess(sub: Subscription, nowMs = Date.now()): void {
  const iso = new Date(nowMs).toISOString()
  sub.updatedAt = iso
  sub.lastAttemptAt = iso
  sub.failCount = 0
  delete sub.lastError
}

export function markSubscriptionFailure(sub: Subscription, error: unknown, nowMs = Date.now()): void {
  sub.lastAttemptAt = new Date(nowMs).toISOString()
  sub.failCount = (Math.max(0, Math.floor(Number(sub.failCount) || 0))) + 1
  sub.lastError = String((error as any)?.message || error || '未知错误').slice(0, 200)
}

export interface SubscriptionUsage {
  /** 已上传字节 */
  upload: number
  /** 已下载字节 */
  download: number
  /** 套餐总字节，0 表示服务端未提供 */
  total: number
  /** 到期时间（Unix 秒），0 表示服务端未提供 */
  expire: number
}

/** 解析 `subscription-userinfo: upload=1; download=2; total=3; expire=1700000000`；无有效字段返回 null */
export function parseUserInfo(raw: string | null | undefined): SubscriptionUsage | null {
  if (!raw || typeof raw !== 'string') return null
  const out: SubscriptionUsage = { upload: 0, download: 0, total: 0, expire: 0 }
  let seen = false
  for (const part of raw.split(';')) {
    const m = part.trim().match(/^([a-zA-Z]+)\s*=\s*(-?[0-9.]+)$/)
    if (!m) continue
    const key = m[1].toLowerCase()
    const n = Number(m[2])
    if (!Number.isFinite(n) || n < 0) continue
    const v = Math.floor(n)
    if (key === 'upload') { out.upload = v; seen = true }
    else if (key === 'download') { out.download = v; seen = true }
    else if (key === 'total') { out.total = v; seen = true }
    else if (key === 'expire') { out.expire = v; seen = true }
  }
  return seen ? out : null
}

export interface FetchResult {
  text: string
  headers: Record<string, string>
}

function userInfoHeader(headers: Record<string, unknown> | undefined | null): string {
  if (!headers) return ''
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === 'subscription-userinfo') {
      const v = headers[k]
      return Array.isArray(v) ? String(v[0] || '') : String(v || '')
    }
  }
  return ''
}

const subFile = (): string => path.join(app.getPath('userData'), 'subscriptions.json')
const subsLockFile = (): string => path.join(app.getPath('userData'), 'subscriptions.lock')

/** 订阅列表读取：主文件损坏时优先从 .bak 恢复，避免下一次写入把空数组覆盖回磁盘。
 *  insideLock=true 表示调用方已持有 subscriptions.lock，可直接原子修复主文件。 */
function loadSubsCore(insideLock: boolean): Subscription[] {
  const file = subFile()
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf-8')
  } catch (e: any) {
    if (e && e.code === 'ENOENT') return []
    console.error('[subs] subscriptions.json 读取失败:', e?.message || e)
    return []
  }
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) throw new Error('订阅数据不是数组')
    // 一次性迁移：旧版内置节点池已下线，只按稳定 id 过滤旧内置订阅，避免误删用户自建的同名订阅。
    // 落盘统一走 migrateLegacySubscriptions()（文件锁内），读盘函数不再绕过锁直接改写文件。
    return (parsed as Subscription[]).filter((x: any) => !(x && x.id === 'free-pool'))
  } catch (e: any) {
    // 保留损坏现场供排查，再尝试从上一份完整备份恢复
    try {
      if (raw.trim()) {
        const corrupt = file + '.corrupt-' + Date.now()
        fs.writeFileSync(corrupt, raw, { encoding: 'utf-8', mode: 0o600 })
      }
    } catch { /* 保留现场失败不阻断恢复 */ }
    try {
      const rawBak = fs.readFileSync(backupPathOf(file), 'utf-8')
      const parsedBak = JSON.parse(rawBak)
      if (!Array.isArray(parsedBak)) throw new Error('订阅备份不是数组')
      console.error('[subs] subscriptions.json 无法读取，已从备份恢复:', e?.message || e)
      if (insideLock) writeFileAtomic(file, rawBak)
      else return withFileLock(subsLockFile(), () => {
        // 拿到锁后先重读主文件：若别的进程已写入有效数据，不再用旧备份覆盖
        try {
          const current = JSON.parse(fs.readFileSync(file, 'utf-8'))
          if (Array.isArray(current)) return current as Subscription[]
        } catch { /* 仍损坏，执行修复 */ }
        writeFileAtomic(file, rawBak)
        return parsedBak as Subscription[]
      })
      return parsedBak as Subscription[]
    } catch (be) {
      console.error('[subs] 订阅备份也无法恢复:', (be as any)?.message || be)
      return []
    }
  }
}

export function loadSubs(): Subscription[] {
  return loadSubsCore(false)
}

/** 启动迁移：在 subscriptions.lock 内移除旧版内置订阅，并清掉旧配置备份，避免旧节点残留或绕过锁写盘。返回是否发生迁移。 */
export function migrateLegacySubscriptions(): boolean {
  let raw = ''
  try {
    raw = fs.readFileSync(subFile(), 'utf-8')
  } catch {
    return false
  }
  let hasLegacy = false
  try {
    const parsed = JSON.parse(raw)
    hasLegacy = Array.isArray(parsed) && parsed.some((x: any) => x && x.id === 'free-pool')
  } catch {
    return false
  }
  if (!hasLegacy) return false
  return withFileLock(subsLockFile(), () => {
    let latest: any[] = []
    try {
      const parsed = JSON.parse(fs.readFileSync(subFile(), 'utf-8'))
      if (!Array.isArray(parsed)) return false
      latest = parsed
    } catch {
      return false
    }
    if (!latest.some((x: any) => x && x.id === 'free-pool')) return false
    const kept = latest.filter((x: any) => !(x && x.id === 'free-pool'))
    saveSubsLocked(kept)
    // 旧配置与备份可能仍含已移除节点，下一次重建前删掉，避免被重新读回或保留在 .bak 里
    const dir = path.dirname(subFile())
    for (const name of ['config.yaml', 'config.json', 'config.yaml.bak', 'config.json.bak', 'config-direct.yaml', 'config-direct.json']) {
      try { fs.unlinkSync(path.join(dir, name)) } catch { /* 不存在时忽略 */ }
    }
    return true
  })
}

function saveSubsLocked(s: Subscription[]): void {
  // 原子写 + 备份：订阅写坏了会导致节点全丢，且启动时读它会抛异常
  writeWithBackup(subFile(), JSON.stringify(s, null, 2) + '\n')
}

/** 订阅文件唯一写入口：跨进程锁内读最新值 → 修改 → 写回。
 *  禁止在 mutator 里 await 异步任务；网络下载/测速必须先完成，再只在这里合并目标记录。 */
export function updateSubs<T>(mutator: (subs: Subscription[]) => T): T {
  return withFileLock(subsLockFile(), () => {
    const subs = loadSubsCore(true)
    const result = mutator(subs)
    saveSubsLocked(subs)
    return result
  })
}

/** 整表替换（仅用于备份恢复等明确覆盖场景），同样走跨进程锁。 */
export function replaceSubs(next: Subscription[]): void {
  withFileLock(subsLockFile(), () => saveSubsLocked(next))
}

function fetchErrorMessage(e: any): string {
  const msg = String((e && e.message) || e || '')
  const cause = String((e && e.cause && (e.cause.code || e.cause.message)) || '')
  const all = (msg + ' ' + cause).toLowerCase()
  if (all.includes('timeout') || all.includes('aborted') || (e && e.name === 'TimeoutError')) return '下载超时（20 秒），请检查网络或稍后重试'
  if (all.includes('enotfound') || all.includes('eai_again') || all.includes('getaddrinfo')) return '域名解析失败，请检查网络或链接是否正确'
  if (all.includes('econnrefused')) return '连接被拒绝，目标服务器未响应'
  if (all.includes('econnreset')) return '连接被重置，请检查网络或稍后重试'
  if (all.includes('certificate') || all.includes('ssl') || all.includes('tls')) return '证书校验失败：' + (cause || msg).slice(0, 80)
  if (all.includes('fetch failed') || all.includes('network')) return '网络请求失败，请检查网络连接'
  return (msg || cause || '未知网络错误').slice(0, 160)
}

function httpStatusError(status: number): Error {
  return new Error('订阅下载失败：HTTP ' + status + (status === 404 ? '（链接不存在或已失效）' : status === 403 ? '（被服务器拒绝，链接可能已失效）' : ''))
}

const SENSITIVE_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization'])
function dropSensitiveHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of Object.keys(headers)) if (!SENSITIVE_HEADERS.has(k.toLowerCase())) out[k] = headers[k]
  return out
}

/** 通过本机 HTTP 代理抓取（支持 http/https 与最多 5 次重定向），不依赖系统代理设置 */
function fetchViaProxyOnce(url: string, proxyUrl: string, userAgent: string, timeoutMs: number, redirects: number, extraHeaders: Record<string, string> = {}): Promise<FetchResult> {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const proxy = new URL(proxyUrl)
    const isHttps = target.protocol === 'https:'
    const targetPort = Number(target.port || (isHttps ? 443 : 80))
    const headers: Record<string, string | number> = { Host: target.host, Accept: '*/*', ...extraHeaders, 'User-Agent': userAgent, Connection: 'close' }
    const proxyAuth = proxy.username || proxy.password
      ? 'Basic ' + Buffer.from(decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password)).toString('base64')
      : ''
    let settled = false
    const fail = (e: any): void => { if (!settled) { settled = true; reject(e) } }
    const succeed = (text: string, hdrs?: Record<string, unknown>): void => { if (!settled) { settled = true; resolve({ text, headers: { 'subscription-userinfo': userInfoHeader(hdrs) } }) } }
    const handleResponse = (res: http.IncomingMessage): void => {
      const status = Number(res.statusCode || 0)
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume()
        if (redirects >= 5) return fail(new Error('订阅下载失败：重定向次数过多'))
        try {
          const next = new URL(String(res.headers.location), target)
          const nextExtra = next.origin === target.origin ? extraHeaders : dropSensitiveHeaders(extraHeaders)
          fetchViaProxyOnce(next.toString(), proxyUrl, userAgent, timeoutMs, redirects + 1, nextExtra).then((r) => succeed(r.text, r.headers), fail)
        } catch (e) { fail(e) }
        return
      }
      if (status < 200 || status >= 300) { res.resume(); return fail(httpStatusError(status)) }
      const chunks: Buffer[] = []
      let total = 0
      res.on('data', (c: Buffer) => {
        total += c.length
        if (total > 32 * 1024 * 1024) { res.destroy(); return fail(new Error('订阅下载失败：响应内容过大')) }
        chunks.push(c)
      })
      res.on('end', () => succeed(Buffer.concat(chunks).toString('utf8'), res.headers))
      res.on('error', (e) => fail(new Error('订阅下载失败：读取响应内容失败（' + fetchErrorMessage(e) + '）')))
    }
    try {
      if (!isHttps) {
        const req = http.request({
          host: proxy.hostname, port: Number(proxy.port || 80), method: 'GET',
          path: target.href,
          headers: proxyAuth ? { ...headers, 'Proxy-Authorization': proxyAuth } : headers
        }, handleResponse)
        req.on('error', (e) => fail(new Error('订阅下载失败（通过代理）：' + fetchErrorMessage(e))))
        req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')))
        req.end()
        return
      }
      const conn = http.request({
        host: proxy.hostname, port: Number(proxy.port || 80), method: 'CONNECT',
        path: target.hostname + ':' + targetPort,
        headers: proxyAuth ? { Host: target.hostname + ':' + targetPort, 'Proxy-Authorization': proxyAuth } : { Host: target.hostname + ':' + targetPort }
      })
      conn.on('connect', (res, socket, head) => {
        if (res.statusCode !== 200) { socket.destroy(); return fail(new Error('订阅下载失败（通过代理）：代理 CONNECT 返回 HTTP ' + res.statusCode)) }
        if (head && head.length) socket.unshift(head)
        const tlsSocket = tls.connect({ socket, servername: target.hostname, ALPNProtocols: ['http/1.1'] })
        const req = https.request({
          host: target.hostname, port: targetPort,
          path: target.pathname + target.search,
          method: 'GET', headers,
          createConnection: () => tlsSocket
        }, handleResponse)
        req.on('error', (e) => fail(new Error('订阅下载失败（通过代理）：' + fetchErrorMessage(e))))
        req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')))
        req.end()
      })
      conn.on('error', (e) => fail(new Error('订阅下载失败（通过代理）：' + fetchErrorMessage(e))))
      conn.setTimeout(timeoutMs, () => conn.destroy(new Error('timeout')))
      conn.end()
    } catch (e: any) {
      fail(new Error('订阅下载失败（通过代理）：' + fetchErrorMessage(e)))
    }
  })
}

export interface FetchUrlOptions { proxyUrl?: string; timeoutMs?: number; headers?: Record<string, string> }

export async function fetchUrlWithMeta(url: string, userAgent?: string, opts?: FetchUrlOptions): Promise<FetchResult> {
  const ua = userAgent || DEFAULT_SUB_USER_AGENT
  // 统一再清洗一次，避免调用方直接传入带 CR/LF 或 Host/Connection 的请求头
  const extraHeaders = normalizeSubHeaders(opts?.headers).headers
  if (opts && opts.proxyUrl) {
    return fetchViaProxyOnce(url, opts.proxyUrl, ua, (Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 20000), 0, extraHeaders)
  }
  const timeoutMs = Number(opts?.timeoutMs) > 0 ? Number(opts?.timeoutMs) : 20000
  const deadline = Date.now() + timeoutMs
  let current = url
  let curHeaders = extraHeaders
  let res: Response | null = null
  for (let redirects = 0; redirects <= 5; redirects++) {
    const remain = deadline - Date.now()
    if (remain <= 0) throw new Error('订阅下载失败：请求超时')
    try {
      res = await fetch(current, { headers: { ...curHeaders, 'User-Agent': ua }, redirect: 'manual', signal: AbortSignal.timeout(remain) })
    } catch (e: any) {
      throw new Error('订阅下载失败：' + fetchErrorMessage(e))
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location')
      if (!loc) throw httpStatusError(res.status)
      if (redirects >= 5) throw new Error('订阅下载失败：重定向次数过多')
      try {
        const from = new URL(current)
        const next = new URL(loc, from)
        if (next.origin !== from.origin) curHeaders = dropSensitiveHeaders(curHeaders)
        current = next.toString()
      } catch (e: any) {
        throw new Error('订阅下载失败：' + fetchErrorMessage(e))
      }
      try { await res.arrayBuffer() } catch { /* 丢弃重定向响应体 */ }
      res = null
      continue
    }
    break
  }
  if (!res) throw new Error('订阅下载失败：重定向次数过多')
  if (!res.ok) throw httpStatusError(res.status)
  const hdrs = { 'subscription-userinfo': res.headers.get('subscription-userinfo') || '' }
  try {
    return { text: await res.text(), headers: hdrs }
  } catch (e: any) {
    throw new Error('订阅下载失败：读取响应内容失败（' + fetchErrorMessage(e) + '）')
  }
}

export async function fetchUrl(url: string, userAgent?: string, opts?: FetchUrlOptions): Promise<string> {
  return (await fetchUrlWithMeta(url, userAgent, opts)).text
}

/**
 * 统一导入入口的类型识别：
 * - 单条 http(s) 链接默认按「订阅地址」处理；
 * - 仅当它结构上明显是 HTTP 代理节点（带账号密码或显式端口，且没有路径/查询参数）时按节点解析；
 * - 其余（节点 URI、多行链接、Clash/mihomo YAML、base64、SSD）一律按内容解析。
 */
export function detectImportInput(raw: string): { kind: 'url' | 'content'; value: string } {
  const text = String(raw ?? '').replace(/^\uFEFF/, '').trim()
  if (!text) return { kind: 'content', value: '' }
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines.length === 1 && /^https?:\/\//i.test(text) && !looksLikeHttpProxyUri(text)) {
    return { kind: 'url', value: text }
  }
  return { kind: 'content', value: text }
}

function looksLikeHttpProxyUri(uri: string): boolean {
  try {
    const u = new URL(uri)
    if (!u.hostname) return false
    const pathname = u.pathname || '/'
    const hasPath = pathname !== '/' && pathname !== ''
    if (hasPath || u.search || u.hash) return false
    const hasCred = !!u.username || !!u.password
    if (hasCred) return true
    // 无账号密码时，只有 http + IP 字面量 + 显式端口才当作 HTTP 代理节点；
    // https://sub.example.com:8443 这类域名端口地址更可能是订阅链接，不能再误判成代理节点。
    const host = u.hostname.replace(/^\[|\]$/g, '')
    const isIP = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')
    return u.protocol === 'http:' && isIP && !!u.port
  } catch { return false }
}

import { PROTO_URI_RE, parseExtraUri, toExtraUri, b64DecodeLoose } from './share-protocols'

function safeDecode(s: string): string {
  try { return decodeURIComponent(s) } catch { return s }
}

/** 解析 SS 插件串（SIP002 `?plugin=` 或 SSD plugin_opts）：obfs-local / simple-obfs / v2ray-plugin */
function applySsPlugin(proxy: any, raw: string): void {
  const toks = String(raw || '').split(';').map((s) => s.trim()).filter(Boolean)
  if (!toks.length) return
  const name = toks[0].toLowerCase()
  const kv: Record<string, string> = {}
  const flags = new Set<string>()
  for (const tok of toks.slice(1)) {
    const i = tok.indexOf('=')
    if (i > 0) kv[tok.slice(0, i).trim().toLowerCase()] = tok.slice(i + 1).trim()
    else flags.add(tok.toLowerCase())
  }
  if (name === 'obfs-local' || name === 'simple-obfs' || name === 'obfs') {
    const opts: any = { mode: kv.obfs || kv.mode || 'http' }
    const host = kv['obfs-host'] || kv.host
    if (host) opts.host = host
    proxy.plugin = 'obfs'
    proxy['plugin-opts'] = opts
  } else if (name === 'v2ray-plugin') {
    const opts: any = { mode: kv.mode || 'websocket' }
    if (flags.has('tls') || kv.tls === '1' || kv.tls === 'true') opts.tls = true
    if (kv.host) opts.host = kv.host
    if (kv.path) opts.path = kv.path
    if (kv.mux !== undefined) opts.mux = kv.mux === '1' || kv.mux === 'true'
    proxy.plugin = 'v2ray-plugin'
    proxy['plugin-opts'] = opts
  }
}

/** SSD 订阅格式：ssd://base64(JSON)，内含多台 ss 节点 */
function parseSsd(uri: string): any[] {
  try {
    const j: any = JSON.parse(b64DecodeLoose(uri.trim().slice('ssd://'.length)))
    const defPort = Number(j.port || 443)
    const defCipher = j.encryption || 'aes-256-cfb'
    const defPw = j.password || ''
    const out: any[] = []
    for (const s of Array.isArray(j.servers) ? j.servers : []) {
      if (!s || !s.server) continue
      const cipher = s.encryption || defCipher
      const password = s.password || defPw
      if (!cipher || !password) continue
      const p: any = {
        name: s.remarks || String(s.server),
        type: 'ss',
        server: String(s.server),
        port: Number(s.port || defPort),
        cipher,
        password,
        udp: true
      }
      if (s.plugin) applySsPlugin(p, s.plugin + ';' + (s.plugin_opts || s.plugin_options || ''))
      out.push(p)
    }
    return out
  } catch { return [] }
}

/** 把 sing-box 的时长写法（5m / 300s / 1h / 数字秒）换算成秒 */
function sbDurationSeconds(v: any, def: number): number {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return Math.round(v)
  const m = String(v || '').trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/)
  if (!m) return def
  const n = Number(m[1])
  const unit = m[2] || 's'
  const mul = unit === 'ms' ? 0.001 : unit === 's' ? 1 : unit === 'm' ? 60 : unit === 'h' ? 3600 : 86400
  const out = Math.round(n * mul)
  return out > 0 ? out : def
}

function sbDurationMs(v: any, def: number): number {
  const sec = sbDurationSeconds(v, 0)
  return sec > 0 ? sec * 1000 : def
}

function sbBase64Key32(raw: any): boolean {
  try {
    const k = String(raw || '').trim().replace(/-/g, '+').replace(/_/g, '/')
    return !!k && Buffer.from(k, 'base64').length === 32
  } catch { return false }
}
function sbValidRealityKey(pbk: any): boolean { return sbBase64Key32(pbk) }

function sbUtlsFp(tls: any): string {
  return tls && tls.utls && tls.utls.enabled && tls.utls.fingerprint ? String(tls.utls.fingerprint) : ''
}

/** 规范化 sing-box server_ports/ports（["20000:30000"] 或 "20000-30000,40000-41000"）为 mihomo ports 字符串 */
function sbPortRanges(input: any): string {
  const raw: string[] = []
  const push = (v: any) => {
    if (Array.isArray(v)) v.forEach(push)
    else if (typeof v === 'number') raw.push(String(v))
    else if (typeof v === 'string') for (const part of v.split(',')) raw.push(part.trim())
  }
  push(input)
  const out: string[] = []
  for (const item of raw) {
    if (!item) continue
    const m = item.match(/^(\d{1,5})(?:\s*[:-]\s*(\d{1,5}))?$/)
    if (!m) continue
    const a = Number(m[1]); const b = m[2] !== undefined ? Number(m[2]) : a
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b > 65535 || a > b) continue
    out.push(a === b ? String(a) : a + '-' + b)
  }
  return out.join(',')
}

function sbFirstPort(ranges: string): number {
  const m = String(ranges || '').match(/^(\d{1,5})/)
  return m ? Number(m[1]) : 0
}

function sbPortRangesToSingbox(input: any): string[] {
  const ranges = sbPortRanges(input)
  if (!ranges) return []
  return ranges.split(',').map((x) => x.trim()).filter(Boolean).map((x) => x.replace('-', ':'))
}

function sbDurationToSeconds(v: any): number {
  return sbDurationSeconds(v, 0)
}

function sbMbpsNumber(v: any): number {
  const m = String(v ?? '').trim().match(/(\d+(?:\.\d+)?)/)
  const n = m ? Number(m[1]) : 0
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
}

function sbUnsupportedTransport(o: any): string {
  const tr = o && o.transport
  if (!tr || typeof tr !== 'object' || !tr.type) return ''
  const type = String(tr.type).toLowerCase()
  if (['ws', 'httpupgrade', 'grpc', 'http'].includes(type)) return ''
  return '不支持的传输层 ' + type
}

function sbTransport(o: any): Record<string, any> | null {
  const tr = o && o.transport
  if (!tr || typeof tr !== 'object' || !tr.type) return null
  const type = String(tr.type).toLowerCase()
  const headerMap = (): Record<string, string> => {
    const out: Record<string, string> = {}
    const hs = tr.headers
    if (!hs || typeof hs !== 'object') return out
    for (const k of Object.keys(hs)) {
      const raw = (hs as any)[k]
      const v = Array.isArray(raw) ? String(raw[0] || '') : String(raw || '')
      if (!v) continue
      if (k.toLowerCase() === 'host') out.Host = v
      else out[k] = v
    }
    return out
  }
  if (type === 'ws' || type === 'httpupgrade') {
    const ws: any = { path: tr.path || '/' }
    const hdrs = headerMap()
    if (Object.keys(hdrs).length) ws.headers = hdrs
    if (tr.max_early_data) {
      ws['max-early-data'] = Number(tr.max_early_data) || 0
      ws['early-data-header-name'] = tr.early_data_header_name || 'Sec-WebSocket-Protocol'
    }
    if (type === 'httpupgrade') ws['v2ray-http-upgrade'] = true
    return { network: 'ws', 'ws-opts': ws }
  }
  if (type === 'grpc') {
    return { network: 'grpc', 'grpc-opts': { 'grpc-service-name': tr.service_name || '' } }
  }
  if (type === 'http') {
    const hosts = Array.isArray(tr.host) ? tr.host.filter(Boolean).map(String) : (tr.host ? [String(tr.host)] : [])
    const h2: any = { path: tr.path || '/' }
    if (hosts.length) h2.host = hosts
    return { network: 'h2', 'h2-opts': h2 }
  }
  return null
}

function sbTlsFields(o: any, opts?: { trojan?: boolean }): Record<string, any> {
  const tls = (o && o.tls && typeof o.tls === 'object') ? o.tls : {}
  const reality = (tls.reality && typeof tls.reality === 'object') ? tls.reality : null
  const enabled = tls.enabled === true || (reality && reality.enabled === true)
  if (!enabled) return {}
  const out: any = { tls: true }
  const sni = tls.server_name || (o && o.server) || ''
  if (sni) out[opts?.trojan ? 'sni' : 'servername'] = String(sni)
  if (tls.insecure === true) out['skip-cert-verify'] = true
  if (Array.isArray(tls.alpn) && tls.alpn.length) out.alpn = tls.alpn.map(String)
  const fp = sbUtlsFp(tls)
  if (fp) out['client-fingerprint'] = fp
  // 与 VLESS URI 解析保持一致：坏 REALITY 公钥退化为普通 TLS，绝不把会让内核整份配置失败的字段写进去
  if (reality && reality.enabled && sbValidRealityKey(reality.public_key)) {
    out['reality-opts'] = {
      'public-key': String(reality.public_key || ''),
      ...(reality.short_id ? { 'short-id': String(reality.short_id) } : {})
    }
    if (!out['client-fingerprint']) out['client-fingerprint'] = 'chrome'
  }
  return out
}

function sbMultiplex(o: any): Record<string, any> | null {
  const m = o && o.multiplex
  if (!m || m.enabled !== true) return null
  const proto = String(m.protocol || 'smux').toLowerCase()
  return {
    smux: {
      enabled: true,
      protocol: ['smux', 'yamux', 'h2mux'].includes(proto) ? proto : 'smux',
      ...(Number(m.max_connections) > 0 ? { 'max-connections': Math.min(128, Math.round(Number(m.max_connections))) } : {}),
      ...(Number(m.min_streams) > 0 ? { 'min-streams': Math.min(64, Math.round(Number(m.min_streams))) } : {}),
      ...(m.padding === true ? { padding: true } : {}),
      ...(m.statistic === true ? { statistic: true } : {})
    }
  }
}

/** 单个 sing-box 出站 → mihomo proxy；不支持的类型/字段返回 null（由调用方剔除，不拖垮整份配置） */
function singBoxOutboundToProxy(o: any, name: string): any | null {
  const type = String((o && o.type) || '').toLowerCase()
  const server = String(o.server || '').trim()
  const rawPort = Number(o.server_port ?? o.port ?? 0)
  const portOk = Number.isFinite(rawPort) && rawPort > 0 && rawPort <= 65535
  const base: any = { name, type, server, port: rawPort }
  const tls = (o.tls && typeof o.tls === 'object') ? o.tls : {}
  if (!server) return null
  if (sbUnsupportedTransport(o)) return null
  if (type === 'shadowsocks') {
    if (!portOk) return null
    const p: any = { ...base, type: 'ss', cipher: String(o.method || ''), password: String(o.password || ''), udp: true, ...(sbMultiplex(o) || {}) }
    if (o.plugin) applySsPlugin(p, String(o.plugin) + ';' + String(o.plugin_opts || ''))
    if (!p.cipher || !p.password) return null
    return p
  }
  if (type === 'vmess') {
    if (!portOk) return null
    const p: any = {
      ...base, type: 'vmess', uuid: String(o.uuid || ''), alterId: Number(o.alter_id || 0),
      cipher: String(o.security || 'auto'), udp: true,
      ...(o.packet_encoding ? { 'packet-encoding': String(o.packet_encoding) } : {}),
      ...sbTlsFields(o), ...(sbTransport(o) || {}), ...(sbMultiplex(o) || {})
    }
    if (!p.uuid) return null
    return p
  }
  if (type === 'vless') {
    if (!portOk) return null
    const p: any = {
      ...base, type: 'vless', uuid: String(o.uuid || ''), udp: true,
      ...(o.flow ? { flow: String(o.flow) } : {}),
      ...(o.packet_encoding ? { 'packet-encoding': String(o.packet_encoding) } : {}),
      ...sbTlsFields(o), ...(sbTransport(o) || {}), ...(sbMultiplex(o) || {})
    }
    if (!p.uuid) return null
    return p
  }
  if (type === 'trojan') {
    if (!portOk) return null
    const p: any = {
      ...base, type: 'trojan', password: String(o.password || ''), udp: true,
      ...(o.packet_encoding ? { 'packet-encoding': String(o.packet_encoding) } : {}),
      ...sbTlsFields(o, { trojan: true }), ...(sbTransport(o) || {}), ...(sbMultiplex(o) || {})
    }
    if (!p.password) return null
    // trojan 默认走 TLS；mihomo 不写 tls 字段（隐式为 true），sni 必填时由服务端地址兜底
    delete p.tls
    if (!p.sni) p.sni = server
    return p
  }
  if (type === 'hysteria2') {
    const ports = sbPortRanges(o.server_ports ?? o.ports)
    const port = portOk ? rawPort : sbFirstPort(ports)
    if (!port) return null
    const p: any = {
      ...base, port, type: 'hysteria2', password: String(o.password || ''),
      ...(o.obfs && o.obfs.type ? { obfs: String(o.obfs.type), 'obfs-password': String(o.obfs.password || '') } : {})
    }
    if (!p.password) return null
    if (tls.server_name) p.sni = String(tls.server_name)
    if (tls.insecure === true) p['skip-cert-verify'] = true
    if (Array.isArray(tls.alpn) && tls.alpn.length) p.alpn = tls.alpn.map(String)
    const fp = sbUtlsFp(tls)
    if (fp) p['client-fingerprint'] = fp
    if (Number(o.up_mbps) > 0) p.up = String(o.up_mbps) + ' Mbps'
    if (Number(o.down_mbps) > 0) p.down = String(o.down_mbps) + ' Mbps'
    if (ports) p.ports = ports
    const hop = sbDurationSeconds(o.hop_interval, 0)
    if (hop > 0) p['hop-interval'] = hop
    return p
  }
  if (type === 'hysteria') {
    if (!portOk) return null
    const p: any = {
      ...base, type: 'hysteria', 'auth-str': String(o.auth_str ?? o.auth ?? ''),
      ...(o.obfs ? { obfs: String(o.obfs) } : {}),
      ...(o.protocol ? { protocol: String(o.protocol) } : {})
    }
    if (!p['auth-str']) return null
    if (Number(o.up_mbps) > 0) p.up = String(o.up_mbps) + ' Mbps'
    if (Number(o.down_mbps) > 0) p.down = String(o.down_mbps) + ' Mbps'
    if (tls.server_name) p.sni = String(tls.server_name)
    if (tls.insecure === true) p['skip-cert-verify'] = true
    if (Array.isArray(tls.alpn) && tls.alpn.length) p.alpn = tls.alpn.map(String)
    return p
  }
  if (type === 'tuic') {
    if (!portOk) return null
    const p: any = {
      ...base, type: 'tuic', uuid: String(o.uuid || ''), password: String(o.password || ''),
      'congestion-controller': String(o.congestion_control || 'bbr'),
      'udp-relay-mode': String(o.udp_relay_mode || 'native'),
      ...(o.disable_sni === true ? { 'disable-sni': true } : {}),
      ...(o.reduce_rtt === true || o.zero_rtt_handshake === true ? { 'reduce-rtt': true } : {}),
      ...(o.udp_over_stream === true ? { 'udp-over-stream': true } : {})
    }
    if (!p.uuid || !p.password) return null
    const hb = sbDurationMs(o.heartbeat, 0)
    if (hb > 0) p['heartbeat-interval'] = hb
    p.sni = String(tls.server_name || server)
    p.alpn = Array.isArray(tls.alpn) && tls.alpn.length ? tls.alpn.map(String) : ['h3']
    if (tls.insecure === true) p['skip-cert-verify'] = true
    const fp = sbUtlsFp(tls)
    if (fp) p['client-fingerprint'] = fp
    return p
  }
  if (type === 'anytls') {
    if (!portOk) return null
    const p: any = { ...base, type: 'anytls', password: String(o.password || ''), udp: true }
    if (!p.password) return null
    if (tls.server_name) p.sni = String(tls.server_name)
    if (tls.insecure === true) p['skip-cert-verify'] = true
    if (Array.isArray(tls.alpn) && tls.alpn.length) p.alpn = tls.alpn.map(String)
    const fp = sbUtlsFp(tls)
    if (fp) p['client-fingerprint'] = fp
    return p
  }
  if (type === 'wireguard') {
    if (!portOk) return null
    const rawAddr = o.local_address ?? o.address
    const addrs = Array.isArray(rawAddr) ? rawAddr.map(String).filter(Boolean) : (rawAddr ? [String(rawAddr)] : [])
    const pub = String(o.public_key || o.peer_public_key || '')
    // mihomo wireguard 的 ip/ipv6 各自只接受一条网段，不能逗号拼接
    const ip4 = addrs.find((a) => !a.includes(':')) || ''
    const ip6 = addrs.find((a) => a.includes(':')) || ''
    const p: any = {
      ...base, type: 'wireguard', 'private-key': String(o.private_key || ''), 'public-key': pub,
      ...(ip4 ? { ip: ip4 } : {}),
      ...(ip6 ? { ipv6: ip6 } : {}),
      ...(Number(o.mtu) > 0 ? { mtu: Number(o.mtu) } : {}),
      ...(o.pre_shared_key && sbBase64Key32(o.pre_shared_key) ? { 'pre-shared-key': String(o.pre_shared_key) } : {}),
      udp: true
    }
    // 无效 WireGuard 密钥/地址会让 mihomo 拒绝整份配置，这里直接跳过该节点
    if (!sbBase64Key32(p['private-key']) || !sbBase64Key32(p['public-key']) || (!p.ip && !p.ipv6)) return null
    return p
  }
  // SOCKS/HTTP 的 TLS 在 mihomo 使用 sni 字段（与 URI 解析保持一致）
  const proxyTls = (): Record<string, any> => {
    const t = sbTlsFields(o)
    if (t.servername !== undefined) { t.sni = t.servername; delete t.servername }
    return t
  }
  if (type === 'socks') {
    if (!portOk) return null
    const ver = String(o.version ?? '5').toLowerCase()
    if (ver === '4' || ver === '4a') return null
    return {
      ...base, type: 'socks5', udp: true,
      ...(o.username ? { username: String(o.username) } : {}),
      ...(o.password ? { password: String(o.password) } : {}),
      ...proxyTls(), ...(sbMultiplex(o) || {})
    }
  }
  if (type === 'http') {
    if (!portOk) return null
    return {
      ...base, type: 'http',
      ...(o.username ? { username: String(o.username) } : {}),
      ...(o.password ? { password: String(o.password) } : {}),
      ...proxyTls(), ...(sbMultiplex(o) || {})
    }
  }
  return null
}

function explainSingBoxSkip(o: any): string {
  const type = String((o && o.type) || '').toLowerCase()
  const server = String(o.server || '').trim()
  const rawPort = Number(o.server_port ?? o.port ?? 0)
  const portOk = Number.isFinite(rawPort) && rawPort > 0 && rawPort <= 65535
  if (!server) return '缺少 server'
  const badTr = sbUnsupportedTransport(o)
  if (badTr) return badTr
  if (!['shadowsocks', 'vmess', 'vless', 'trojan', 'hysteria2', 'hysteria', 'tuic', 'anytls', 'wireguard', 'socks', 'http'].includes(type)) return '不支持的协议类型: ' + (type || '空')
  if (type !== 'hysteria2' && !portOk) return '端口无效'
  if (type === 'shadowsocks' && (!o.method || !o.password)) return '缺少加密方式或密码'
  if ((type === 'vmess' || type === 'vless') && !o.uuid) return '缺少 uuid'
  if (type === 'trojan' && !o.password) return '缺少密码'
  if (type === 'hysteria2' && (!o.password || (!portOk && !sbFirstPort(sbPortRanges(o.server_ports ?? o.ports))))) return '缺少密码或端口无效'
  if (type === 'hysteria' && !(o.auth_str ?? o.auth)) return '缺少 auth_str'
  if (type === 'tuic' && (!o.uuid || !o.password)) return '缺少 uuid 或密码'
  if (type === 'anytls' && !o.password) return '缺少密码'
  const rawAddr = o.local_address ?? o.address
  const addrs = Array.isArray(rawAddr) ? rawAddr.filter(Boolean) : (rawAddr ? [rawAddr] : [])
  if (type === 'wireguard' && (!o.private_key || !(o.public_key || o.peer_public_key) || !addrs.length)) return '缺少 wireguard 密钥或本地地址'
  if (type === 'wireguard' && (!sbBase64Key32(o.private_key) || !sbBase64Key32(o.public_key || o.peer_public_key))) return 'WireGuard 密钥必须是 32 字节 base64'
  if (type === 'socks' && ['4', '4a'].includes(String(o.version ?? '5').toLowerCase())) return '不支持 SOCKS4，仅支持 SOCKS5'
  return '字段缺失或无效'
}

export interface SingBoxSkip { tag: string; type: string; reason: string }
export interface SingBoxParseReport { outbounds: number; skipped: SingBoxSkip[] }

/** 解析 sing-box 完整配置（典型地址形如 /sing-box.json，返回 outbounds + selector/urltest 分组）。
 * 把节点与分组翻译成 mihomo 等价的 proxies / proxy-groups，规则沿用本应用内置分流，避免拉取不兼容的 .srs。
 * 传入 report 时记录被跳过的出站与原因，供订阅体检/诊断使用。 */
export function parseSingBoxConfig(input: any, report?: SingBoxParseReport): { proxies: any[]; rules: string[]; groups: any[] } {
  let doc = input
  if (typeof input === 'string') {
    try { doc = JSON.parse(input) } catch { doc = yaml.load(input) }
  }
  const rawOuts: any[] = doc && Array.isArray(doc.outbounds) ? doc.outbounds : []
  if (report) { report.outbounds = rawOuts.length; report.skipped = [] }
  for (const raw of rawOuts) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) report?.skipped.push({ tag: '', type: '', reason: '出站配置不是对象' })
  }
  const outs: any[] = rawOuts.filter((x: any) => x && typeof x === 'object' && !Array.isArray(x))
  if (!outs.length) return { proxies: [], rules: [], groups: [] }
  const RESERVED = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'PROXY', 'AUTO', 'GLOBAL'])
  const used = new Set<string>(RESERVED)
  const uniqueName = (raw: any): string => {
    const baseName = String(raw || '').trim() || '节点'
    let name = baseName
    let i = 2
    while (used.has(name)) name = baseName + '-' + i++
    used.add(name)
    return name
  }
  const GROUP_TYPES = new Set(['selector', 'urltest'])
  const SPECIAL: Record<string, string> = { direct: 'DIRECT', block: 'REJECT', reject: 'REJECT' }
  const proxies: any[] = []
  const nameByObj = new Map<any, string>()
  const specialTag = new Map<string, string>()
  // 第一遍：为所有节点与分组占好不冲突的最终名称，并建立 tag → 名称索引
  for (const o of outs) {
    const type = String(o.type || '').toLowerCase()
    const tag = String(o.tag || '')
    if (type === 'selector' || type === 'urltest') {
      const name = uniqueName(tag || (type === 'selector' ? '节点选择' : '自动选择'))
      nameByObj.set(o, name)
      if (tag && !specialTag.has(tag)) specialTag.set(tag, name)
      continue
    }
    if (SPECIAL[type] || type === 'dns') {
      if (tag) specialTag.set(tag, SPECIAL[type] || '')
      continue
    }
    const proxy = singBoxOutboundToProxy(o, uniqueName(tag || o.server || '节点'))
    if (!proxy) {
      report?.skipped.push({ tag, type: String(o.type || ''), reason: explainSingBoxSkip(o) })
      continue
    }
    proxies.push(proxy)
    nameByObj.set(o, proxy.name)
    if (tag && !specialTag.has(tag)) specialTag.set(tag, proxy.name)
  }
  const proxyNames = new Set(proxies.map((p) => p.name))
  const resolveRef = (ref: any): string => {
    const r = String(ref || '')
    if (!r) return ''
    if (specialTag.has(r)) return specialTag.get(r) || ''
    const lower = SPECIAL[r.toLowerCase()]
    if (lower) return lower
    return r
  }
  // 第二遍：生成 selector / url-test 分组（先保留所有候选，随后做可达性收敛）
  interface Candidate { name: string; type: string; proxies: string[]; url?: string; interval?: number; tolerance?: number }
  const candidates: Candidate[] = []
  const allGroupNames = new Set(outs.filter((x) => GROUP_TYPES.has(String(x.type || '').toLowerCase())).map((x) => nameByObj.get(x)).filter(Boolean) as string[])
  for (const o of outs) {
    const type = String(o.type || '').toLowerCase()
    if (!GROUP_TYPES.has(type)) continue
    const name = nameByObj.get(o)
    if (!name) continue
    const order = Array.isArray(o.outbounds) ? o.outbounds : []
    // 分组成员可能是协议节点、DIRECT/REJECT，也可能是其他分组（名称已在第一遍确定）
    let members = order.map(resolveRef).filter((m: string) => !!m && (proxyNames.has(m) || allGroupNames.has(m) || m === 'DIRECT' || m === 'REJECT' || m === 'REJECT-DROP') && m !== name)
    members = Array.from(new Set(members))
    const def = resolveRef(o.default)
    if (def && members.includes(def)) members = [def, ...members.filter((m: string) => m !== def)]
    if (!members.length) continue
    if (type === 'selector') {
      candidates.push({ name, type: 'select', proxies: members })
    } else {
      candidates.push({
        name, type: 'url-test', proxies: members,
        url: o.url ? String(o.url) : DEFAULT_DELAY_TEST_URL,
        interval: sbDurationSeconds(o.interval, 300),
        ...(Number.isFinite(Number(o.tolerance)) ? { tolerance: Number(o.tolerance) } : {})
      })
    }
  }
  const isLeafMember = (m: string): boolean => proxyNames.has(m) || m === 'DIRECT' || m === 'REJECT' || m === 'REJECT-DROP'
  const isUsableGroup = (m: string): boolean => m !== '' && allGroupNames.has(m)
  // 先剔除自身引用；可达性必须从「直接含节点/DIRECT」的分组向外扩散，
  // 否则像「自动选择 → 地区组 → 节点」这种两层以上分组会被误丢。
  for (const g of candidates) g.proxies = g.proxies.filter((m) => m !== g.name)
  const usable = new Set<string>()
  for (const g of candidates) {
    if (g.proxies.some(isLeafMember)) usable.add(g.name)
  }
  let changed = true
  for (let pass = 0; changed && pass < 16; pass++) {
    changed = false
    for (const g of candidates) {
      if (usable.has(g.name)) continue
      if (g.proxies.some((m) => isUsableGroup(m) && usable.has(m))) { usable.add(g.name); changed = true }
    }
  }
  const candidatesByName = new Map(candidates.map((g) => [g.name, g]))
  for (const g of candidates) {
    g.proxies = g.proxies.filter((m) => isLeafMember(m) || (isUsableGroup(m) && usable.has(m) && m !== g.name))
  }
  // 打破纯分组之间的环路（A→B→A）：删掉回边后，只剩空壳的分组会在下面被自然剔除
  const dfsState = new Map<string, 0 | 1 | 2>()
  const visitGroup = (name: string) => {
    dfsState.set(name, 1)
    const g = candidatesByName.get(name)
    if (g) {
      for (const m of [...g.proxies]) {
        if (!isUsableGroup(m) || !candidatesByName.has(m)) continue
        const st = dfsState.get(m) || 0
        if (st === 1) {
          g.proxies = g.proxies.filter((x) => x !== m)
        } else if (st === 0) {
          visitGroup(m)
        }
      }
    }
    dfsState.set(name, 2)
  }
  for (const g of candidates) if (!dfsState.get(g.name)) visitGroup(g.name)
  // 回边删除后重新做一遍可达性收敛，并过滤掉悬空/空分组
  const finalUsable = new Set<string>()
  for (const g of candidates) {
    if (g.proxies.some(isLeafMember)) finalUsable.add(g.name)
  }
  changed = true
  for (let pass = 0; changed && pass < 16; pass++) {
    changed = false
    for (const g of candidates) {
      if (finalUsable.has(g.name)) continue
      if (g.proxies.some((m) => isUsableGroup(m) && finalUsable.has(m))) { finalUsable.add(g.name); changed = true }
    }
  }
  const groups = candidates
    .filter((g) => finalUsable.has(g.name))
    .map((g) => {
      const members = g.proxies.filter((m) => isLeafMember(m) || (isUsableGroup(m) && finalUsable.has(m) && m !== g.name))
      const out: any = { name: g.name, type: g.type, proxies: Array.from(new Set(members)) }
      if (g.type === 'url-test') {
        out.url = g.url
        out.interval = g.interval
        if (typeof g.tolerance === 'number') out.tolerance = g.tolerance
      }
      return out
    })
    .filter((g) => g.proxies.length > 0)
  return { proxies, rules: [], groups }
}

/** sing-box 订阅体检：结构校验 + 可解析节点数 + 跳过出站原因清单（不抛异常） */
export function validateSingBoxConfig(input: any): { ok: boolean; outbounds: number; proxies: number; groups: number; skipped: SingBoxSkip[]; errors: string[] } {
  const errors: string[] = []
  let doc: any = input
  if (typeof input === 'string') {
    try { doc = JSON.parse(input) } catch {
      try { doc = yaml.load(input) } catch { errors.push('配置不是合法 JSON/YAML') }
    }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    if (!errors.length) errors.push('配置不是有效的 sing-box 对象')
    return { ok: false, outbounds: 0, proxies: 0, groups: 0, skipped: [], errors }
  }
  if (!Array.isArray(doc.outbounds)) errors.push('缺少 outbounds 数组')
  else if (!doc.outbounds.length) errors.push('outbounds 为空')
  const report: SingBoxParseReport = { outbounds: 0, skipped: [] }
  const parsed = doc && Array.isArray(doc.outbounds) && doc.outbounds.length ? parseSingBoxConfig(doc, report) : { proxies: [], groups: [] }
  if (doc && Array.isArray(doc.outbounds) && doc.outbounds.length && !parsed.proxies.length) errors.push('没有可用的代理节点（协议/传输层不支持或字段缺失）')
  return {
    ok: errors.length === 0,
    outbounds: report.outbounds,
    proxies: parsed.proxies.length,
    groups: parsed.groups.length,
    skipped: report.skipped,
    errors
  }
}


/** WireGuard / AmneziaWG 配置归一：兼容 YAML 单 peer 的 peers[]、address 数组、snake_case，保留 amnezia-wg-option */
function normalizeWireguardShape(raw: any): any {
  if (!raw || typeof raw !== 'object') return raw
  const t = String(raw.type || '').toLowerCase()
  if (t !== 'wireguard' && t !== 'amneziawg' && t !== 'awg') return raw
  const p: any = { ...raw }
  if (t !== 'wireguard') p.type = 'wireguard'
  if (!p['private-key']) {
    const pk = p.private_key ?? p.privateKey ?? p['private_key']
    if (pk) p['private-key'] = String(pk)
  }
  if (!p['public-key']) {
    const qk = p.public_key ?? p.peer_public_key ?? p.peerPublicKey ?? p['peer-public-key']
    if (qk) p['public-key'] = String(qk)
  }
  if (!p['amnezia-wg-option']) {
    const ao = p.amnezia_wg_option ?? p.amneziaWgOption ?? p['amnezia_wg_option']
    if (ao && typeof ao === 'object') p['amnezia-wg-option'] = ao
  }
  // 单 peer 的 mihomo YAML 写法：把 peer 字段提到顶层，避免只认 server/public-key 的校验误丢节点
  if (Array.isArray(p.peers) && p.peers.length === 1 && typeof p.peers[0] === 'object') {
    const q = p.peers[0]
    if (!p.server && q.server) p.server = String(q.server)
    if (!p.port && q.port) p.port = Number(q.port)
    if (!p['public-key']) { const x = q['public-key'] ?? q.public_key ?? q.peer_public_key; if (x) p['public-key'] = String(x) }
    if (!p['pre-shared-key']) { const x = q['pre-shared-key'] ?? q.preshared_key ?? q.presharedkey; if (x) p['pre-shared-key'] = String(x) }
    if (!p['allowed-ips'] && Array.isArray(q['allowed-ips'])) p['allowed-ips'] = q['allowed-ips']
    if (!p.reserved && Array.isArray(q.reserved)) p.reserved = q.reserved
    delete p.peers
  }
  // address / ip 可能是数组或逗号分隔；mihomo 的 ip / ipv6 各只能放一条网段
  const rawAddr = p.address ?? p.ip ?? p.ipv6
  const list: string[] = Array.isArray(rawAddr) ? rawAddr.map(String) : (rawAddr !== undefined && rawAddr !== null && String(rawAddr).trim() ? String(rawAddr).split(/[,\s]+/) : [])
  if (list.length) {
    const v4 = list.find((a) => !a.includes(':'))
    const v6 = list.find((a) => a.includes(':'))
    if (v4) p.ip = v4
    if (v6) p.ipv6 = v6
  }
  delete p.address
  return p
}

/** 订阅格式解析扩展：Clash/mihomo YAML、sing-box、V2Ray/Xray JSON、Surge / Quantumult X / Loon、proxy-providers、多层 base64 */
function _subStripText(raw: string): string {
  return String(raw || '').replace(/^\uFEFF/, '').replace(/[\u200B-\u200D\u2060]/g, '').trim()
}

function _subDecodePercent(s: string): string {
  try { return decodeURIComponent(s) } catch { return s }
}

function _subSplitCsv(s: string): string[] {
  const out: string[] = []
  let cur = '', quote = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quote) {
      cur += c
      if (c === quote) quote = ''
    } else if (c === '"' || c === "'") {
      quote = c; cur += c
    } else if (c === ',') {
      out.push(cur.trim()); cur = ''
    } else cur += c
  }
  if (cur.trim() || out.length) out.push(cur.trim())
  return out
}

function _subUnquote(s: unknown): string {
  return String(s ?? '').trim().replace(/^["']|["']$/g, '').trim()
}

function _subSplitHostPort(hp: string): { server: string; port: number } {
  const x = _subUnquote(hp).replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
  if (x.startsWith('[')) {
    const m = x.match(/^\[([^\]]+)\]:(\d+)$/)
    if (m) return { server: m[1], port: Number(m[2]) }
  }
  const i = x.lastIndexOf(':')
  if (i <= 0) return { server: '', port: 0 }
  return { server: x.slice(0, i).replace(/^\[|\]$/g, ''), port: Number(x.slice(i + 1)) }
}

function _subIsTruthy(v: unknown): boolean {
  return ['1', 'true', 'yes', 'on'].includes(String(v ?? '').trim().toLowerCase())
}

function _subNormalizeList(list: any[]): any[] {
  return (Array.isArray(list) ? list : [])
    .filter((x) => x && typeof x === 'object')
    .map(normalizeWireguardShape)
    .map(normalizeAdvancedShape)
    .filter(isValidProxy)
}

function _subProviderProxies(doc: any): any[] {
  const out: any[] = []
  if (!doc || typeof doc !== 'object') return out
  const prov = doc['proxy-providers'] || doc.proxyProviders
  if (!prov || typeof prov !== 'object' || Array.isArray(prov)) return out
  for (const key of Object.keys(prov)) {
    const p = (prov as any)[key]
    if (!p || typeof p !== 'object') continue
    if (Array.isArray(p.payload)) out.push(...p.payload)
    if (Array.isArray(p.proxies)) out.push(...p.proxies)
    if (p.payload && typeof p.payload === 'object' && Array.isArray(p.payload.proxies)) out.push(...p.payload.proxies)
    if (p.payload && typeof p.payload === 'string') {
      try {
        const d = yaml.load(p.payload) as any
        if (Array.isArray(d)) out.push(...d)
        else if (d && Array.isArray(d.proxies)) out.push(...d.proxies)
      } catch { /* ignore */ }
    }
  }
  return out
}

function _subXrayApplyStream(proxy: any, stream: any): void {
  if (!stream || typeof stream !== 'object') return
  const security = String(stream.security || '').trim().toLowerCase()
  const network = String(stream.network || 'tcp').trim().toLowerCase()
  if (security === 'tls' || security === 'reality') {
    proxy.tls = true
    const ts: any = security === 'reality' ? (stream.realitySettings || stream.reality || {}) : (stream.tlsSettings || stream.tls || {})
    const names = ts.serverNames || ts.serverName || ts.sni || ts.peekSni
    const sni = Array.isArray(names) ? names[0] : names
    if (sni) proxy.servername = String(sni)
    if (Array.isArray(ts.alpn) && ts.alpn.length) proxy.alpn = ts.alpn.map(String)
    const fp = ts.fingerprint || ts.fp
    if (fp) proxy['client-fingerprint'] = String(fp)
    if (ts.allowInsecure === true || ts.allowInsecure === 'true' || ts.skipCertVerify === true) proxy['skip-cert-verify'] = true
    if (security === 'reality') {
      const pbk = ts.publicKey || ts.public_key || ts.pbk || ''
      const sid = ts.shortId || ts.short_id || ts.sid || ''
      if (pbk && /^[A-Za-z0-9+/_=-]{40,}$/.test(String(pbk))) {
        proxy['reality-opts'] = { 'public-key': String(pbk), 'short-id': String(sid) }
      }
    }
  }
  if (network === 'ws' || network === 'websocket') {
    const w: any = stream.wsSettings || stream.ws || {}
    const ws: any = { path: w.path || '/' }
    const host = w.host || (w.headers && (w.headers.Host || w.headers.host || w.headers.hostname))
    if (host) ws.headers = { Host: Array.isArray(host) ? host.join(',') : String(host) }
    if (w.maxEarlyData > 0) { ws['max-early-data'] = Number(w.maxEarlyData); ws['early-data-header-name'] = 'Sec-WebSocket-Protocol' }
    proxy.network = 'ws'
    proxy['ws-opts'] = ws
  } else if (network === 'grpc') {
    const g: any = stream.grpcSettings || stream.grpc || {}
    proxy.network = 'grpc'
    proxy['grpc-opts'] = { 'grpc-service-name': String(g.serviceName || g.service_name || '') }
  } else if (network === 'httpupgrade') {
    const h: any = stream.httpupgradeSettings || stream.httpupgrade || {}
    const ws: any = { path: h.path || '/', 'v2ray-http-upgrade': true }
    const host = h.host || (h.headers && (h.headers.Host || h.headers.host))
    if (host) ws.headers = { Host: Array.isArray(host) ? host.join(',') : String(host) }
    proxy.network = 'ws'
    proxy['ws-opts'] = ws
  } else if (network === 'xhttp' || network === 'splithttp') {
    const x: any = stream.xhttpSettings || stream.splithttpSettings || stream.xhttp || {}
    const xo: any = { path: x.path || '/' }
    const host = x.host || (x.headers && (x.headers.Host || x.headers.host))
    if (host) xo.host = Array.isArray(host) ? host.join(',') : String(host)
    if (x.mode) xo.mode = String(x.mode)
    proxy.network = 'xhttp'
    proxy['xhttp-opts'] = xo
  } else if (network === 'h2' || network === 'http') {
    const hp: any = stream.httpSettings || stream.http || stream.h2Settings || {}
    const host = hp.host || (hp.headers && (hp.headers.Host || hp.headers.host))
    const hosts = Array.isArray(host) ? host.map(String) : (host ? String(host).split(',').map((v) => v.trim()).filter(Boolean) : [])
    if (network === 'h2') {
      const h2: any = { path: hp.path || '/' }
      if (hosts.length) h2.host = hosts
      proxy.network = 'h2'
      proxy['h2-opts'] = h2
    } else {
      const ho: any = { path: [hp.path || '/'] }
      if (hosts.length) ho.headers = { Host: hosts }
      proxy.network = 'http'
      proxy['http-opts'] = ho
    }
  } else if (network === 'tcp' || network === 'raw') {
    const tcp: any = stream.rawSettings || stream.tcpSettings || {}
    const hdr = tcp.header || {}
    if (String(hdr.type || '').toLowerCase() === 'http') {
      const req: any = hdr.request || {}
      const hp: any = { path: Array.isArray(req.path) && req.path.length ? req.path.map(String) : [req.path || '/'] }
      const host = req.headers && (req.headers.Host || req.headers.host)
      if (host) hp.headers = { Host: Array.isArray(host) ? host.map(String) : [String(host)] }
      proxy.network = 'http'
      proxy['http-opts'] = hp
    }
  } else if (network && network !== 'tcp' && network !== 'none') {
    // kcp / quic 等 mihomo 不支持的传输：保留 network，交给 isValidProxy 过滤，避免一个老节点拖垮整份配置
    proxy.network = network
  }
}

/** 解析 V2Ray / Xray JSON 配置（protocol + settings / streamSettings）为 mihomo 节点 */
export function parseXrayConfig(input: any): any[] {
  const doc = input && typeof input === 'object' ? input : {}
  const outbounds = Array.isArray(doc.outbounds) ? doc.outbounds : []
  const out: any[] = []
  for (const o of outbounds) {
    if (!o || typeof o !== 'object') continue
    const protocol = String(o.protocol || '').trim().toLowerCase()
    if (!protocol || o.type) continue
    if (['freedom', 'blackhole', 'dns', 'loopback', 'selector', 'urltest', 'loadbalance'].includes(protocol)) continue
    const st: any = o.settings && typeof o.settings === 'object' ? o.settings : {}
    const stream: any = o.streamSettings && typeof o.streamSettings === 'object' ? o.streamSettings : {}
    const tag = String(o.tag || '').trim()
    let p: any = null
    if (protocol === 'vmess' || protocol === 'vless') {
      const vnext: any = Array.isArray(st.vnext) && st.vnext[0] ? st.vnext[0] : null
      const user: any = (vnext && Array.isArray(vnext.users) && vnext.users[0]) ? vnext.users[0] : (st.user || {})
      const server = String((vnext && vnext.address) || st.address || '').trim()
      const port = Number((vnext && vnext.port) || st.port || 0)
      if (!server || !port) continue
      if (protocol === 'vmess') {
        const scy = String(user.security || 'auto').toLowerCase()
        p = {
          name: tag || ('vmess-' + (out.length + 1)),
          type: 'vmess', server, port,
          uuid: String(user.id || user.uuid || ''),
          alterId: Number(user.alterId || 0),
          cipher: /^(aes-128-gcm|chacha20-poly1305|none|zero)$/.test(scy) ? scy : 'auto',
          udp: true
        }
      } else {
        p = {
          name: tag || ('vless-' + (out.length + 1)),
          type: 'vless', server, port,
          uuid: String(user.id || user.uuid || ''),
          udp: true
        }
        if (user.flow) p.flow = String(user.flow)
        if (user.encryption && String(user.encryption).toLowerCase() !== 'none') p.encryption = String(user.encryption)
      }
      _subXrayApplyStream(p, stream)
    } else if (protocol === 'trojan') {
      const srv: any = (Array.isArray(st.servers) && st.servers[0]) ? st.servers[0] : st
      const server = String(srv.address || srv.server || '').trim()
      const port = Number(srv.port || 0)
      const password = String(srv.password || '')
      if (!server || !port || !password) continue
      p = { name: tag || ('trojan-' + (out.length + 1)), type: 'trojan', server, port, password, udp: true }
      _subXrayApplyStream(p, stream)
    } else if (protocol === 'shadowsocks') {
      const srv: any = (Array.isArray(st.servers) && st.servers[0]) ? st.servers[0] : st
      const server = String(srv.address || srv.server || '').trim()
      const port = Number(srv.port || 0)
      const method = String(srv.method || srv.cipher || '')
      const password = String(srv.password || '')
      if (!server || !port || !method || !password) continue
      p = { name: tag || ('ss-' + (out.length + 1)), type: 'ss', server, port, cipher: method, password, udp: true }
    } else if (protocol === 'socks' || protocol === 'http') {
      const srv: any = (Array.isArray(st.servers) && st.servers[0]) ? st.servers[0] : st
      const users: any[] = Array.isArray(srv.users) && srv.users[0] ? srv.users : (Array.isArray(st.users) && st.users[0] ? st.users : [])
      const user0: any = users[0] || {}
      const server = String(srv.address || srv.server || st.address || '').trim()
      const port = Number(srv.port || st.port || 0)
      const username = String(user0.user || user0.username || srv.username || st.username || '')
      const password = String(user0.pass || user0.password || srv.password || st.password || '')
      if (!server || !port || (protocol === 'socks' && !username && !password)) continue
      p = {
        name: tag || (protocol + '-' + (out.length + 1)),
        type: protocol === 'socks' ? 'socks5' : 'http',
        server, port, udp: protocol === 'socks'
      }
      if (username) p.username = username
      if (password) p.password = password
      if (protocol === 'http') { _subXrayApplyStream(p, stream); if (p.tls && !p.sni) p.sni = p.servername || '' }
      else if (String(stream.security || '').toLowerCase() === 'tls') { p.tls = true }
      if (p.sni === '') delete p.sni
    } else if (protocol === 'wireguard') {
      const peer: any = Array.isArray(st.peers) && st.peers[0] ? st.peers[0] : null
      const secret = st.secretKey || st.secret_key || st.privateKey || ''
      if (!peer || !secret || !peer.publicKey) continue
      const ep = _subSplitHostPort(String(peer.endpoint || ''))
      if (!ep.server || !ep.port) continue
      p = {
        name: tag || ('wireguard-' + (out.length + 1)),
        type: 'wireguard', server: ep.server, port: ep.port,
        'private-key': String(secret), 'public-key': String(peer.publicKey), udp: true
      }
      const addrs: string[] = Array.isArray(st.address) ? st.address.map(String) : (st.address ? [String(st.address)] : [])
      const v4 = addrs.find((a) => !a.includes(':'))
      const v6 = addrs.find((a) => a.includes(':'))
      if (v4) p.ip = v4.replace(/\/\d+$/, '')
      if (v6) p.ipv6 = v6.replace(/\/\d+$/, '')
      if (st.mtu) p.mtu = Number(st.mtu)
      const reserved = Array.isArray(peer.reserved) && peer.reserved.length === 3 ? peer.reserved.map(Number) : null
      if (reserved && reserved.every((n: number) => Number.isFinite(n))) p.reserved = reserved
    }
    if (p && p.server) out.push(p)
  }
  return _subNormalizeList(out)
}

function _subParseSurgeLine(line: string): any | null {
  const eq = line.indexOf('=')
  if (eq <= 0) return null
  const name = line.slice(0, eq).trim()
  if (!name || name.startsWith('#') || name.startsWith(';') || name.startsWith('//')) return null
  const parts = _subSplitCsv(line.slice(eq + 1).trim())
  if (parts.length < 3) return null
  const typeRaw = _subUnquote(parts[0]).toLowerCase()
  const typeMap: Record<string, string> = {
    shadowsocks: 'ss', shadowsocksr: 'ssr', socks: 'socks5', socks5: 'socks5', http: 'http', https: 'http',
    vmess: 'vmess', vless: 'vless', trojan: 'trojan', hysteria: 'hysteria', hysteria2: 'hysteria2', hy2: 'hysteria2',
    tuic: 'tuic', snell: 'snell', anytls: 'anytls', wireguard: 'wireguard'
  }
  const type = typeMap[typeRaw] || typeRaw
  const server = _subUnquote(parts[1])
  const port = Number(_subUnquote(parts[2]))
  if (!server || !Number.isFinite(port) || port <= 0 || port > 65535) return null
  const kv: Record<string, string> = {}
  const flags = new Set<string>()
  let posCipher = '', posPassword = ''
  for (let i = 3; i < parts.length; i++) {
    const r = parts[i]
    const j = r.indexOf('=')
    if (j > 0) kv[r.slice(0, j).trim().toLowerCase()] = _subUnquote(r.slice(j + 1))
    else if (r) {
      flags.add(_subUnquote(r).toLowerCase())
      // Loon：Shadowsocks, server, port, cipher, "password"
      if (i === 3 && !posCipher) posCipher = _subUnquote(r)
      else if (i === 4 && !posPassword) posPassword = _subUnquote(r)
    }
  }
  const val = (...keys: string[]): string => {
    for (const k of keys) { if (kv[k] !== undefined && kv[k] !== '') return kv[k] }
    return ''
  }
  const truthy = (k: string): boolean => _subIsTruthy(kv[k]) || flags.has(k)
  const p: any = { name, type, server, port, udp: true }
  if (typeRaw === 'https') p.tls = true
  if (type === 'ss') {
    p.cipher = val('encrypt-method', 'method', 'cipher') || posCipher
    p.password = val('password') || posPassword
    if (!p.cipher || !p.password) return null
    const obfs = val('obfs')
    if (obfs && obfs !== 'plain' && obfs !== 'none') {
      p.plugin = 'obfs'
      p['plugin-opts'] = { mode: obfs === 'tls' ? 'tls' : 'http' }
      if (val('obfs-host')) p['plugin-opts'].host = val('obfs-host')
    }
  } else if (type === 'ssr') {
    p.cipher = val('encrypt-method', 'method', 'cipher') || posCipher
    p.password = val('password') || posPassword
    p.protocol = val('protocol') || 'origin'
    p.obfs = val('obfs') || 'plain'
    if (!p.cipher || !p.password) return null
    if (val('protocol-param', 'protoparam')) p['protocol-param'] = val('protocol-param', 'protoparam')
    if (val('obfs-param', 'obfsparam')) p['obfs-param'] = val('obfs-param', 'obfsparam')
  } else if (type === 'vmess') {
    p.uuid = val('username', 'uuid', 'id')
    if (!p.uuid) return null
    p.alterId = Number(val('vmess-aeid', 'alterid', 'aid') || 0) || 0
    const c = val('encrypt-method', 'method', 'cipher')
    p.cipher = /^(auto|aes-128-gcm|chacha20-poly1305|none|zero)$/i.test(c) ? c.toLowerCase() : 'auto'
  } else if (type === 'vless') {
    p.uuid = val('username', 'uuid', 'id')
    if (!p.uuid) return null
    if (val('flow')) p.flow = val('flow')
  } else if (type === 'trojan') {
    p.password = val('password')
    if (!p.password) return null
    p.tls = true
  } else if (type === 'hysteria') {
    p['auth-str'] = val('auth', 'auth-str', 'password')
    if (!p['auth-str']) return null
    if (val('upmbps', 'up')) p.up = val('upmbps', 'up')
    if (val('downmbps', 'down')) p.down = val('downmbps', 'down')
    if (val('protocol')) p.protocol = val('protocol')
    if (val('obfs') && val('obfs') !== 'none') p.obfs = val('obfs')
  } else if (type === 'hysteria2') {
    p.password = val('password', 'auth')
    if (!p.password) return null
    p.tls = true
    if (val('obfs') && val('obfs') !== 'none') {
      p.obfs = val('obfs')
      if (val('obfs-password')) p['obfs-password'] = val('obfs-password')
    }
    if (val('ports', 'mport')) p.ports = val('ports', 'mport')
    if (Number(val('up')) > 0) p.up = Number(val('up'))
    if (Number(val('down')) > 0) p.down = Number(val('down'))
  } else if (type === 'tuic') {
    const token = val('token')
    const uuid = val('uuid', 'username')
    const pw = val('password')
    if (uuid && pw) { p.uuid = uuid; p.password = pw }
    else if (token) p.token = token
    else return null
    p.tls = true
    if (val('congestion-controller', 'congestion_control')) p['congestion-controller'] = val('congestion-controller', 'congestion_control')
    if (val('udp-relay-mode', 'udp_relay_mode')) p['udp-relay-mode'] = val('udp-relay-mode', 'udp_relay_mode')
  } else if (type === 'snell') {
    p.psk = val('psk', 'password')
    if (!p.psk) return null
    const v = Number(val('version'))
    if (Number.isFinite(v) && v > 0) p.version = v
    const obfs = val('obfs')
    if (obfs) {
      const oo: any = { mode: obfs }
      if (val('obfs-host')) oo.host = val('obfs-host')
      p['obfs-opts'] = oo
    }
  } else if (type === 'socks5' || type === 'http') {
    if (val('username', 'user')) p.username = val('username', 'user')
    if (val('password')) p.password = val('password')
  } else if (type === 'anytls') {
    p.password = val('password')
    if (!p.password) return null
    p.tls = true
  } else {
    return null
  }
  const obfs = String(val('obfs')).toLowerCase()
  const netStr = String(val('network', 'net')).toLowerCase()
  const ws = truthy('ws') || truthy('websocket') || netStr === 'ws' || netStr === 'wss' || obfs === 'ws' || obfs === 'wss'
  const tls = truthy('tls') || obfs === 'wss' || obfs === 'over-tls' || p.tls === true || (type === 'trojan' && !truthy('notls'))
  if (tls) p.tls = true
  if (type === 'http' && truthy('tls')) p.tls = true
  if (ws) {
    const wpath = val('ws-path', 'path', 'obfs-uri') || '/'
    let hostHeader = val('ws-headers-host', 'ws-host', 'obfs-host', 'ws-host')
    const wsh = val('ws-headers')
    if (wsh) {
      const hm = wsh.match(/host\s*:\s*([^|,;]+)/i)
      if (hm) hostHeader = hm[1].trim()
      else if (!hostHeader) hostHeader = wsh.trim()
    }
    if (!hostHeader) hostHeader = val('host')
    const wso: any = { path: wpath }
    if (hostHeader) wso.headers = { Host: hostHeader }
    p.network = 'ws'
    p['ws-opts'] = wso
  } else if (netStr === 'grpc') {
    p.network = 'grpc'
    p['grpc-opts'] = { 'grpc-service-name': val('grpc-service-name', 'service-name') || '' }
  } else if (netStr === 'h2') {
    const h2: any = { path: val('path') || '/' }
    const hh = val('host', 'ws-host'); if (hh) h2.host = hh.split(',').map((x) => x.trim()).filter(Boolean)
    p.network = 'h2'; p['h2-opts'] = h2
  }
  const sni = val('sni', 'tls-host', 'peer', 'servername')
  if (sni) {
    if (['trojan', 'hysteria2', 'anytls', 'tuic', 'snell', 'hysteria'].includes(type)) p.sni = sni
    else p.servername = sni
  }
  const tlsVerify = kv['tls-verification']
  if (truthy('skip-cert-verify') || (tlsVerify !== undefined && ['0', 'false', 'no'].includes(tlsVerify.toLowerCase()))) p['skip-cert-verify'] = true
  const alpn = val('alpn')
  if (alpn) p.alpn = alpn.split(',').map((x) => x.trim()).filter(Boolean)
  const fp = val('fingerprint', 'client-fingerprint'); if (fp) p['client-fingerprint'] = fp
  const pbk = val('public-key', 'pbk', 'reality-opts-public-key')
  if (pbk && type === 'vless') p['reality-opts'] = { 'public-key': pbk, 'short-id': val('short-id', 'sid', 'reality-opts-short-id') }
  if (truthy('udp-relay') || truthy('udp')) p.udp = true
  return p
}

function _subParseQuantumultLine(line: string): any | null {
  const m = line.match(/^\s*(shadowsocksr|shadowsocks|vmess|vless|trojan|hysteria2|hysteria|tuic|anytls|snell|socks5|socks|https?)\s*=\s*(.+)$/i)
  if (!m) return null
  const typeRaw = m[1].toLowerCase()
  const typeMap: Record<string, string> = {
    shadowsocks: 'ss', shadowsocksr: 'ssr', socks: 'socks5', socks5: 'socks5', http: 'http', https: 'http',
    vmess: 'vmess', vless: 'vless', trojan: 'trojan', hysteria: 'hysteria', hysteria2: 'hysteria2', tuic: 'tuic', anytls: 'anytls', snell: 'snell'
  }
  const type = typeMap[typeRaw] || typeRaw
  const parts = _subSplitCsv(m[2])
  if (!parts.length) return null
  const hp = _subSplitHostPort(parts[0])
  if (!hp.server || !hp.port) return null
  const kv: Record<string, string> = {}
  for (const r of parts.slice(1)) {
    const j = r.indexOf('=')
    if (j > 0) kv[r.slice(0, j).trim().toLowerCase()] = _subUnquote(r.slice(j + 1))
  }
  const val = (...keys: string[]): string => {
    for (const k of keys) { if (kv[k] !== undefined && kv[k] !== '') return kv[k] }
    return ''
  }
  const tag = val('tag') || 'qx-node'
  const p: any = { name: tag, type, server: hp.server, port: hp.port, udp: true }
  if (typeRaw === 'https') p.tls = true
  if (type === 'ss') {
    p.cipher = val('method', 'encrypt-method', 'cipher')
    p.password = val('password')
    if (!p.cipher || !p.password) return null
    const obfs = val('obfs')
    if (obfs && obfs !== 'plain' && obfs !== 'none') {
      p.plugin = 'obfs'
      p['plugin-opts'] = { mode: /tls/i.test(obfs) ? 'tls' : 'http' }
      if (val('obfs-host')) p['plugin-opts'].host = val('obfs-host')
    }
  } else if (type === 'ssr') {
    p.cipher = val('method', 'encrypt-method', 'cipher')
    p.password = val('password')
    if (!p.cipher || !p.password) return null
    p.protocol = val('ssr-protocol', 'protocol') || 'origin'
    p.obfs = val('obfs') || 'plain'
    if (val('ssr-protocol-param', 'protocol-param')) p['protocol-param'] = val('ssr-protocol-param', 'protocol-param')
    if (val('obfs-host', 'obfs-param')) p['obfs-param'] = val('obfs-host', 'obfs-param')
  } else if (type === 'vmess') {
    p.uuid = val('password', 'username', 'uuid', 'id')
    if (!p.uuid) return null
    p.alterId = Number(val('aeid', 'alterid', 'aid') || 0) || 0
    const c = val('method', 'encrypt-method', 'cipher', 'security')
    p.cipher = /^(auto|aes-128-gcm|chacha20-poly1305|none|zero)$/i.test(c) ? c.toLowerCase() : 'auto'
  } else if (type === 'vless') {
    p.uuid = val('password', 'username', 'uuid', 'id')
    if (!p.uuid) return null
    if (val('flow')) p.flow = val('flow')
  } else if (type === 'trojan') {
    p.password = val('password')
    if (!p.password) return null
    p.tls = true
  } else if (type === 'hysteria') {
    p['auth-str'] = val('auth', 'auth-str', 'password')
    if (!p['auth-str']) return null
    if (val('upmbps', 'up')) p.up = val('upmbps', 'up')
    if (val('downmbps', 'down')) p.down = val('downmbps', 'down')
  } else if (type === 'hysteria2') {
    p.password = val('password', 'auth')
    if (!p.password) return null
    p.tls = true
    if (val('obfs') && val('obfs') !== 'none') {
      p.obfs = val('obfs')
      if (val('obfs-password')) p['obfs-password'] = val('obfs-password')
    }
    if (Number(val('up')) > 0) p.up = Number(val('up'))
    if (Number(val('down')) > 0) p.down = Number(val('down'))
  } else if (type === 'tuic') {
    const token = val('token'); const uuid = val('uuid', 'username'); const pw = val('password')
    if (uuid && pw) { p.uuid = uuid; p.password = pw }
    else if (token) p.token = token
    else return null
    p.tls = true
  } else if (type === 'snell') {
    p.psk = val('psk', 'password')
    if (!p.psk) return null
    const v = Number(val('version')); if (Number.isFinite(v) && v > 0) p.version = v
    if (val('obfs')) {
      p['obfs-opts'] = { mode: val('obfs') }
      if (val('obfs-host')) p['obfs-opts'].host = val('obfs-host')
    }
  } else if (type === 'anytls') {
    p.password = val('password')
    if (!p.password) return null
    p.tls = true
  } else if (type === 'socks5' || type === 'http') {
    if (val('username', 'user')) p.username = val('username', 'user')
    if (val('password')) p.password = val('password')
    if (val('over-tls') === 'true' || val('tls') === 'true') p.tls = true
  } else return null
  const obfs = val('obfs').toLowerCase()
  const ws = obfs === 'ws' || obfs === 'wss' || val('network').toLowerCase() === 'ws'
  const tls = p.tls === true || obfs === 'over-tls' || obfs === 'wss' || val('tls') === 'true'
  if (tls) p.tls = true
  if (ws) {
    const wso: any = { path: val('obfs-uri', 'ws-path', 'path') || '/' }
    const wh = val('obfs-host', 'ws-host', 'host', 'tls-host')
    if (wh) wso.headers = { Host: wh }
    p.network = 'ws'
    p['ws-opts'] = wso
  }
  if (['trojan', 'hysteria2', 'anytls', 'tuic', 'snell', 'hysteria'].includes(type)) {
    const sni = val('tls-host', 'sni', 'peer'); if (sni) p.sni = sni
  } else {
    const sni = val('tls-host', 'sni', 'peer'); if (sni) p.servername = sni
  }
  const tv = val('tls-verification')
  if (tv && ['0', 'false', 'no'].includes(tv.toLowerCase())) p['skip-cert-verify'] = true
  const alpn = val('alpn'); if (alpn) p.alpn = alpn.split(',').map((x) => x.trim()).filter(Boolean)
  return p
}

function _subIniProxies(text: string): any[] {
  const out: any[] = []
  let inProxy = false
  const lines = text.split(/\r?\n/)
  for (const raw of lines) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith(';') || line.startsWith('//')) continue
    if (/^\[.+\]$/.test(line)) {
      const sec = line.toLowerCase()
      inProxy = /^\[(proxy|proxies|server_local|servers)\]$/.test(sec) || /\bproxy\b/.test(sec)
      continue
    }
    if (/^(shadowsocksr?|vmess|vless|trojan|hysteria2?|tuic|anytls|snell|socks5?|https?)\s*=/i.test(line)) {
      const q = _subParseQuantumultLine(line)
      if (q) out.push(q)
      continue
    }
    if (inProxy || /^\s*[^=[]+\s*=\s*(?:ss|ssr|vmess|vless|trojan|hysteria2?|tuic|snell|socks5|https?|shadowsocks|shadowsocksr)\s*,/i.test(line)) {
      const g = _subParseSurgeLine(line)
      if (g) out.push(g)
    }
  }
  return _subNormalizeList(out)
}

function _subUriLines(text: string): any[] {
  const out: any[] = []
  const findRe = /(?:^|\s)((?:vmess|vless|ss|ssr|trojan|hysteria2?|hy2?|tuic|anytls|snell|socks5h?|socks|https?|wireguard|awg|amneziawg|ssh|mieru):\/\/[^\s]+)/i
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim().replace(/^\uFEFF/, '')
    if (!line || line.startsWith('#') || line.startsWith(';') || line.startsWith('//')) continue
    if (/\s/.test(line)) {
      const m = line.match(findRe)
      if (m) line = m[1]
    }
    if (!PROTO_URI_RE.test(line) && /%3A%2F%2F/i.test(line)) line = _subDecodePercent(line)
    if (!PROTO_URI_RE.test(line)) continue
    if (/^ssd:\/\//i.test(line)) { out.push(...parseSsd(line)); continue }
    const p = parseNodeUri(line)
    if (p) out.push(p)
  }
  return out
}

function _subLooksLikeDecoded(d: string, depth = 0): boolean {
  const t = _subStripText(d)
  if (!t) return false
  if (PROTO_URI_RE.test(t) || /^ssd:\/\//i.test(t)) return true
  // 双层 base64：解码结果仍是一段 base64，继续看内层
  const flat = t.replace(/\s+/g, '')
  if (depth < 2 && /^[A-Za-z0-9+/_=-]{8,}$/.test(flat)) {
    try {
      const inner = _subStripText(b64DecodeLoose(flat))
      if (inner && inner !== t) return _subLooksLikeDecoded(inner, depth + 1)
    } catch { /* ignore */ }
  }
  if (/^\s*(proxies|outbounds|proxy-providers|Proxy|Proxy Group|Server)\s*:/mi.test(t)) return true
  if (/^\s*[[{]/.test(t)) return true
  if (/^\s*\[(Proxy|server_local|Proxy Group|Rule)\]/mi.test(t)) return true
  if (/^\s*(shadowsocksr?|vmess|vless|trojan|hysteria2?|tuic|anytls|snell|socks5?|https?)\s*=/mi.test(t)) return true
  if (/^\s*[^=\n]+\s*=\s*(ss|ssr|vmess|vless|trojan|hysteria2?|tuic|snell|socks5|https?|shadowsocks|shadowsocksr)\s*,/mi.test(t)) return true
  return false
}

function _subDecodeB64Candidate(text: string): string | null {
  const raw = text.trim()
  const cands: string[] = [raw]
  const pct = _subDecodePercent(raw)
  if (pct !== raw) cands.push(pct)
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const b64LineRe = /^[A-Za-z0-9+/_=-]+$/
  const b64Lines = lines.filter((l) => b64LineRe.test(l) && l.length >= 8)
  if (b64Lines.length > 1) cands.push(b64Lines.join(''))
  const tokens = raw.match(/[A-Za-z0-9+/_=-]{24,}/g) || []
  for (const tok of Array.from(new Set(tokens)).sort((a, b) => b.length - a.length).slice(0, 4)) cands.push(tok)
  const seen = new Set<string>()
  for (const c of cands) {
    const clean = c.replace(/\s+/g, '')
    if (!clean || clean.length < 8 || seen.has(clean)) continue
    seen.add(clean)
    if (!/^[A-Za-z0-9+/_=-]+$/.test(clean)) continue
    let dec = ''
    try { dec = b64DecodeLoose(clean) } catch { continue }
    const d = _subStripText(dec)
    if (!d || d === raw) continue
    if (_subLooksLikeDecoded(d)) return d
  }
  return null
}

function _subParseInner(text: string, depth: number): { proxies: any[]; rules: string[]; groups: any[] } | null {
  const t = _subStripText(text)
  if (!t || depth > 3) return null
  let yamlDoc: any = null
  try { yamlDoc = yaml.load(t, { json: true }) } catch { /* not yaml */ }
  if (yamlDoc && typeof yamlDoc === 'object') {
    if (Array.isArray(yamlDoc)) {
      const valid = _subNormalizeList(yamlDoc)
      if (valid.length) return { proxies: valid, rules: [], groups: [] }
    } else {
      // Clash / mihomo YAML：proxies
      if (Array.isArray(yamlDoc.proxies) && yamlDoc.proxies.length) {
        const rawProxies = yamlDoc.proxies.map(normalizeWireguardShape).map(normalizeAdvancedShape)
        const valid = rawProxies.filter(isValidProxy)
        if (valid.length) {
          return {
            proxies: valid,
            rules: Array.isArray(yamlDoc.rules) ? yamlDoc.rules : [],
            groups: Array.isArray(yamlDoc['proxy-groups']) ? yamlDoc['proxy-groups'] : []
          }
        }
        const rawTypes = Array.from(new Set(rawProxies.map((x: any) => normalizeProxyType(x && x.type)).filter(Boolean)))
        const badTypes = rawTypes.filter((x) => !MIHOMO_PROXY_TYPES.has(String(x)))
        if (badTypes.length) {
          throw new Error('订阅中的节点协议暂不支持：' + badTypes.join('、') + '（当前内核支持 ' + Array.from(MIHOMO_PROXY_TYPES).join(' / ') + '）')
        }
        throw new Error('订阅中的节点缺少必要字段（服务器 / 端口 / 凭据等），无法生成可用配置')
      }
      // Clash proxy-providers 内联 payload / proxies
      const provProxies = _subProviderProxies(yamlDoc)
      if (provProxies.length) {
        const valid = _subNormalizeList(provProxies)
        if (valid.length) {
          return {
            proxies: valid,
            rules: Array.isArray(yamlDoc.rules) ? yamlDoc.rules : [],
            groups: Array.isArray(yamlDoc['proxy-groups']) ? yamlDoc['proxy-groups'] : []
          }
        }
      }
      // sing-box / V2Ray / Xray：outbounds
      if (Array.isArray(yamlDoc.outbounds) && yamlDoc.outbounds.length) {
        const hasType = yamlDoc.outbounds.some((o: any) => o && typeof o === 'object' && o.type)
        if (hasType) {
          const sb = parseSingBoxConfig(yamlDoc)
          if (sb.proxies.length) return sb
        }
        const xr = parseXrayConfig(yamlDoc)
        if (xr.length) return { proxies: xr, rules: Array.isArray(yamlDoc.rules) ? yamlDoc.rules : [], groups: [] }
        if (!hasType) {
          const sb = parseSingBoxConfig(yamlDoc)
          if (sb.proxies.length) return sb
        }
      }
    }
  } else if (yamlDoc === null || typeof yamlDoc !== 'object') {
    // YAML 对带 `%` 或特殊结构的配置可能返回字符串或抛错，直接尝试原生 JSON
    try {
      const j: any = JSON.parse(t)
      if (j && typeof j === 'object') {
        if (Array.isArray(j)) { const v = _subNormalizeList(j); if (v.length) return { proxies: v, rules: [], groups: [] } }
        if (Array.isArray(j.proxies) && j.proxies.length) { const v = _subNormalizeList(j.proxies); if (v.length) return { proxies: v, rules: Array.isArray(j.rules) ? j.rules : [], groups: Array.isArray(j['proxy-groups']) ? j['proxy-groups'] : [] } }
        if (Array.isArray(j.outbounds) && j.outbounds.length) {
          const sb = parseSingBoxConfig(j); if (sb.proxies.length) return sb
          const xr = parseXrayConfig(j); if (xr.length) return { proxies: xr, rules: Array.isArray(j.rules) ? j.rules : [], groups: [] }
        }
        const pv = _subProviderProxies(j); if (pv.length) { const v = _subNormalizeList(pv); if (v.length) return { proxies: v, rules: Array.isArray(j.rules) ? j.rules : [], groups: Array.isArray(j['proxy-groups']) ? j['proxy-groups'] : [] } }
      }
    } catch { /* not json */ }
  }
  // 整段 URL 编码（常见于部分订阅面板 / 分享页跳转链接）
  if (/%[0-9a-f]{2}/i.test(t) && (/%3A%2F%2F/i.test(t) || /%0D|%0A/i.test(t) || /%2F%2F/i.test(t))) {
    const dec = _subStripText(_subDecodePercent(t))
    if (dec && dec !== t) {
      const r = _subParseInner(dec, depth + 1)
      if (r && r.proxies.length) return r
    }
  }
  // SSD
  if (/^ssd:\/\//i.test(t)) {
    const proxies = parseSsd(t)
    if (proxies.length) return { proxies, rules: [], groups: [] }
  }
  // 裸 URI 列表（允许每行带少量前缀 / 状态行 / 注释）
  const uris = _subUriLines(t)
  if (uris.length) return { proxies: uris, rules: [], groups: [] }
  // Surge / Quantumult X / Loon 配置
  const ini = _subIniProxies(t)
  if (ini.length) return { proxies: ini, rules: [], groups: [] }
  // base64（可能再包裹 YAML / JSON / Surge / 另一层 base64）
  if (depth < 3) {
    const dec = _subDecodeB64Candidate(t)
    if (dec) {
      const r = _subParseInner(dec, depth + 1)
      if (r && r.proxies.length) return r
    }
  }
  return null
}

export function parseSubscriptionText(text: string): { proxies: any[]; rules: string[]; groups: any[] } {
  const t = _subStripText(text)
  if (!t) return { proxies: [], rules: [], groups: [] }
  try {
    const r = _subParseInner(t, 0)
    if (r && r.proxies.length) return r
  } catch (e: any) {
    // 明确的中文解析错误（如不支持的节点协议）直接透出，便于用户定位
    if (e && typeof e.message === 'string' && /^订阅/.test(e.message)) throw e
  }
  throw new Error('无法识别的订阅格式（支持 Clash / mihomo YAML、sing-box / V2Ray / Xray JSON、Surge / Quantumult X 配置、base64 列表、SSD、裸 URI：VMess/VLESS/SS/SSR/Trojan/Hysteria/Hysteria2/TUIC/AnyTLS/Snell/SOCKS5/HTTP/WireGuard/AmneziaWG/SSH/Mieru/Tailscale）')
}

/** 节点有效性：必须有 server 和 port，否则 mihomo 会因空节点拒绝整份配置 */

/** 当前随包内核（mihomo）真正支持的出站类型白名单：未知协议不进入节点列表/配置，避免拖垮整份配置或虚增节点数 */
export const MIHOMO_PROXY_TYPES = new Set([
  'ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls',
  'snell', 'wireguard', 'http', 'socks5', 'mieru', 'zerotier', 'tailscale', 'ssh', 'masque', 'openvpn'
])

/** 类型别名归一（不区分大小写），返回 mihomo 认识的小写类型 */
export function normalizeProxyType(rawType: any): string {
  let t = String(rawType || '').trim().toLowerCase()
  if (t === 'shadowsocks') t = 'ss'
  else if (t === 'shadowsocksr') t = 'ssr'
  else if (t === 'socks') t = 'socks5'
  else if (t === 'amneziawg' || t === 'awg') t = 'wireguard'
  else if (t === 'zero-tier' || t === 'zerotier-one') t = 'zerotier'
  return t
}

/** ZeroTier / Mieru / Tailscale 长尾协议归一：小写类型、校验并规范字段（mihomo 原生支持） */
export function normalizeAdvancedShape(raw: any): any {
  if (!raw || typeof raw !== 'object') return raw
  const origType = String(raw.type || '').trim()
  const t = normalizeProxyType(origType)
  if (!t) return raw
  if (t !== 'zerotier' && t !== 'mieru' && t !== 'tailscale') {
    return origType === t ? raw : { ...raw, type: t }
  }
  if (t === 'tailscale') {
    // 只保留 mihomo tailscale 出站需要的白名单字段，避免订阅注入任意内核配置或 state-dir 路径
    const asBool = (v: any, def: boolean): boolean => {
      if (v === undefined || v === null || v === '') return def
      if (typeof v === 'boolean') return v
      const s = String(v).trim().toLowerCase()
      if (s === 'false' || s === '0' || s === 'no') return false
      if (s === 'true' || s === '1' || s === 'yes') return true
      return def
    }
    const authKey = String(raw['auth-key'] ?? raw.authKey ?? raw.auth_key ?? raw.privateKey ?? raw['private-key'] ?? '').trim()
    const hostRaw = String(raw.hostname ?? raw.host ?? '').trim()
    const hostname = hostRaw
      .replace(/[^A-Za-z0-9-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 63)
      .replace(/-+$/g, '')
    const exitNode = String(raw['exit-node'] ?? raw.exitNode ?? '').trim()
    const controlUrl = String(raw['control-url'] ?? raw.controlUrl ?? raw.controlURL ?? '').trim()
    const p: any = { name: raw.name, type: 'tailscale', 'auth-key': authKey }
    if (raw.__subId) p.__subId = raw.__subId
    if (hostname) p.hostname = hostname
    if (exitNode) p['exit-node'] = exitNode
    if (controlUrl) p['control-url'] = controlUrl
    p['accept-routes'] = asBool(raw['accept-routes'] ?? raw.acceptRoutes, true)
    p['exit-node-allow-lan-access'] = asBool(raw['exit-node-allow-lan-access'] ?? raw.exitNodeAllowLanAccess ?? raw.exitNodeAllowLANAccess, false)
    p.ephemeral = asBool(raw.ephemeral, false)
    p.udp = asBool(raw.udp, true)
    return p
  }
  const p: any = { ...raw, type: t }
  if (t === 'zerotier') {
    p.network = String(p.network ?? p.networkId ?? p.network_id ?? '').trim().toLowerCase()
    if (p['identity-secret'] === undefined) {
      const sec = p.identity_secret ?? p.identitySecret
      if (sec) p['identity-secret'] = String(sec)
    }
    delete p.networkId; delete p.network_id; delete p.identity_secret; delete p.identitySecret
    if (!p.mtu && p.physicalMTU) p.mtu = Number(p.physicalMTU)
    return p
  }
  // mieru：transport 必须大写 TCP/UDP；port 与 port-range 互斥（mihomo 校验会拒绝同时出现）
  const tr = String(p.transport ?? '').trim().toUpperCase()
  if (tr) p.transport = tr
  if (p['port-range'] === undefined) {
    const pr = p.portRange ?? p.port_range
    if (pr !== undefined && String(pr).trim() !== '') p['port-range'] = String(pr).trim()
  }
  delete p.portRange; delete p.port_range
  if (p['port-range'] !== undefined && String(p['port-range']).trim() !== '') {
    // mihomo 只认连字符区间（start-end），订阅里常见的冒号/空格写法统一规范
    p['port-range'] = String(p['port-range']).trim().replace(/\s*[:~～]\s*/g, '-').replace(/\s+/g, '').replace(/-+/g, '-')
    delete p.port
  } else delete p['port-range']
  if (!p['handshake-mode'] && p.handshakeMode) p['handshake-mode'] = String(p.handshakeMode)
  if (!p['traffic-pattern'] && p.trafficPattern) p['traffic-pattern'] = String(p.trafficPattern)
  delete p.handshakeMode; delete p.trafficPattern
  delete p.portRange; delete p.port_range
  return p
}

export function zerotierNetworkOk(net: any): boolean {
  return /^[0-9a-f]{16}$/.test(String(net || '').trim().toLowerCase())
}

export function tailscaleHostnameOk(host: any): boolean {
  const h = String(host || '').trim()
  return !h || /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(h)
}

export function tailscaleControlUrlOk(raw: any): boolean {
  const s = String(raw || '').trim()
  if (!s) return true
  try {
    const u = new URL(s)
    return (u.protocol === 'https:' || u.protocol === 'http:') && !!u.hostname
  } catch { return false }
}

/** Tailscale 设备在用户数据目录下拥有独立持久状态目录；不信任订阅里的 state-dir 路径 */
export function tailscaleDefaultHostname(name: string): string {
  return 'imrocket-' + crypto.createHash('sha1').update(String(name || '')).digest('hex').slice(0, 10)
}

export function tailscaleStateDir(name: string): string {
  let base = ''
  try { base = app.getPath('userData') || '' } catch { base = '' }
  if (!base) base = process.env.IMROCKET_USER_DATA || path.join(os.homedir(), 'Library', 'Application Support', 'iMrocket')
  const id = crypto.createHash('sha1').update(String(name || '')).digest('hex').slice(0, 16)
  return path.join(base, 'tailscale', id)
}

export function mieruPortRangeOk(raw: any): boolean {
  const v = String(raw ?? '').trim()
  if (!v) return true
  const m = v.match(/^(\d{1,5})\s*[-:]\s*(\d{1,5})$/)
  if (!m) return false
  const a = Number(m[1]), b = Number(m[2])
  return a >= 1 && a <= 65535 && b >= 1 && b <= 65535 && a <= b
}

export function isValidProxy(p: any): boolean {
  if (!p || typeof p !== 'object') return false
  const q = normalizeAdvancedShape(p)
  if (!q.type) return false
  if (!MIHOMO_PROXY_TYPES.has(String(q.type))) return false
  // ZeroTier / Tailscale 出站没有 server/port；必须放在通用 server/port 校验之前
  if (q.type === 'zerotier') return zerotierNetworkOk(q.network)
  if (q.type === 'tailscale') {
    const ak = String(q['auth-key'] || '').trim()
    if (ak.length < 8 || ak.length > 512 || /\s/.test(ak)) return false
    if (!tailscaleHostnameOk(q.hostname)) return false
    if (!tailscaleControlUrlOk(q['control-url'])) return false
    const ex = String(q['exit-node'] || '').trim()
    if (ex && (ex.length > 253 || /\s/.test(ex))) return false
    return true
  }
  if (!q.server || typeof q.server !== 'string') return false
  if (q.type === 'mieru') {
    if (!q.username || !q.password) return false
    if (q.transport !== 'TCP' && q.transport !== 'UDP') return false
    const pr = String(q['port-range'] ?? '').trim()
    if (pr) return mieruPortRangeOk(pr)
    const mp = Number(q.port)
    if (!Number.isFinite(mp) || mp <= 0 || mp > 65535) return false
    return true
  }
  const port = Number(q.port)
  if (!Number.isFinite(port) || port <= 0 || port > 65535) return false
  p = q
  // ss 必须有 cipher 和 password
  if (p.type === 'ss' && (!p.cipher || !p.password)) return false
  // vmess 必须有 uuid
  if (p.type === 'vmess' && !p.uuid) return false
  // vless 必须有 uuid
  if (p.type === 'vless' && !p.uuid) return false
  // trojan 必须有 password
  if (p.type === 'trojan' && !p.password) return false
  // hysteria v1 必须有 auth-str
  if (p.type === 'hysteria' && !p['auth-str']) return false
  // hysteria2 / anytls 必须有 password
  if ((p.type === 'hysteria2' || p.type === 'anytls') && !p.password) return false
  // wireguard 必须有私钥和地址（YAML 订阅常见）
  if (p.type === 'wireguard') {
    const w = normalizeWireguardShape(p)
    if (!sbBase64Key32(w['private-key']) || !(w.ip || w.ipv6 || w.address) || !sbBase64Key32(w['public-key'] || w['peer-public-key'])) return false
  }
  // ssr 必须有 cipher 和 password
  if (p.type === 'ssr' && (!p.cipher || !p.password)) return false
  // tuic 必须有 uuid 和 password（或 token）
  if (p.type === 'tuic' && ((!p.uuid || !p.password) && !p.token)) return false
  // snell 必须有 psk
  if (p.type === 'snell' && !p.psk) return false
  // masque：mihomo 要求本地 wireguard 密钥与地址，缺一会让整份配置预校验失败
  if (p.type === 'masque') {
    if (!p['private-key'] || !p['public-key'] || !p.ip) return false
  }
  // openvpn：ca 必填；证书与私钥必须成对出现（只有其一会被内核拒绝）
  if (p.type === 'openvpn') {
    if (!p.ca) return false
    const hasCert = !!p.cert, hasKey = !!p.key
    if (hasCert !== hasKey) return false
    if (p.proto && !['tcp', 'udp'].includes(String(p.proto).toLowerCase())) return false
  }
  // 传输层只保留 mihomo 支持的形态，避免一个 kcp/quic 老节点拖垮整份配置
  const net = String(p.network || '').toLowerCase()
  if (p.type === 'masque') {
    if (net && !['h2', 'h3', 'http', 'https'].includes(net)) return false
  } else if (net && !['tcp', 'ws', 'grpc', 'h2', 'http', 'xhttp'].includes(net)) return false
  return true
}

export function parseNodeUri(uri: string): any | null {
  try {
    const raw = (uri || '').trim()
    const low = raw.toLowerCase()
    let p: any = null
    if (low.startsWith('vmess://')) p = parseVmess(raw)
    else if (low.startsWith('ss://')) p = parseSS(raw)
    else if (low.startsWith('trojan://')) p = parseTrojan(raw)
    else if (low.startsWith('vless://')) p = parseVless(raw)
    else p = parseExtraUri(raw)
    return isValidProxy(p) ? p : null
  } catch { return null }
}

function boolParam(q: URLSearchParams, ...keys: string[]): boolean {
  for (const k of keys) {
    const v = q.get(k)
    if (v === '1' || v === 'true' || v === 'yes') return true
  }
  return false
}

function alpnList(v: string | null): string[] | undefined {
  if (!v) return undefined
  const arr = v.split(',').map((s) => s.trim()).filter(Boolean)
  return arr.length ? arr : undefined
}

function applyTransport(proxy: any, q: URLSearchParams, defaultHost?: string): void {
  const net = (q.get('type') || q.get('network') || q.get('net') || 'tcp').toLowerCase()
  const host = q.get('host') || defaultHost || ''
  if (net === 'ws') {
    const ws: any = { path: q.get('path') || '/' }
    if (host) ws.headers = { Host: host }
    proxy.network = 'ws'
    proxy['ws-opts'] = ws
  } else if (net === 'httpupgrade') {
    const ws: any = { path: q.get('path') || '/', 'v2ray-http-upgrade': true }
    if (host) ws.headers = { Host: host }
    proxy.network = 'ws'
    proxy['ws-opts'] = ws
  } else if (net === 'grpc') {
    proxy.network = 'grpc'
    proxy['grpc-opts'] = { 'grpc-service-name': q.get('serviceName') || q.get('path') || '' }
  } else if (net === 'h2') {
    const h2: any = { path: q.get('path') || '/' }
    if (host) h2.host = host.split(',').map((s) => s.trim()).filter(Boolean)
    proxy.network = 'h2'
    proxy['h2-opts'] = h2
  } else if (net === 'http') {
    const hp: any = { path: [q.get('path') || '/'] }
    if (host) hp.headers = { Host: host.split(',').map((s) => s.trim()).filter(Boolean) }
    proxy.network = 'http'
    proxy['http-opts'] = hp
  } else if (net === 'xhttp' || net === 'splithttp') {
    const xo: any = { path: q.get('path') || '/' }
    if (host) xo.host = host
    if (q.get('mode')) xo.mode = q.get('mode')
    proxy.network = 'xhttp'
    proxy['xhttp-opts'] = xo
  } else if (net !== 'tcp' && net !== 'none') {
    proxy.network = net
  }
}

function parseVmess(uri: string): any {
  const raw = uri.slice('vmess://'.length).trim()
  // ① 标准 vmess://base64(JSON)
  let json: any = null
  const vmessBody = raw.split('#')[0]
  try { json = JSON.parse(b64DecodeLoose(vmessBody)) } catch {
    // 兼容 URL 编码过的 base64（部分订阅面板会转义 = + /）
    try { json = JSON.parse(b64DecodeLoose(safeDecode(vmessBody))) } catch { /* 尝试 URI 形态 */ }
  }
  if (json && typeof json === 'object' && json.add) {
    const proxy: any = {
      name: json.ps || `${json.add}:${json.port}`,
      type: 'vmess',
      server: String(json.add).trim(),
      port: Number(json.port),
      uuid: json.id,
      alterId: Number(json.aid || 0),
      cipher: json.scy || 'auto',
      udp: true
    }
    if (json.tls && json.tls !== 'none') {
      proxy.tls = true
      const sni = json.sni || json.host
      if (sni) proxy.servername = sni
      const alpn = alpnList(json.alpn ? String(json.alpn) : null)
      if (alpn) proxy.alpn = alpn
      if (json.fp) proxy['client-fingerprint'] = json.fp
      if (json['skip-cert-verify'] || json.allowInsecure) proxy['skip-cert-verify'] = true
    }
    const net = String(json.net || 'tcp').toLowerCase()
    if (net === 'ws' || net === 'httpupgrade') {
      const ws: any = { path: json.path || '/' }
      if (json.host) ws.headers = { Host: json.host }
      if (net === 'httpupgrade') ws['v2ray-http-upgrade'] = true
      proxy.network = 'ws'
      proxy['ws-opts'] = ws
    } else if (net === 'grpc') {
      proxy.network = 'grpc'
      proxy['grpc-opts'] = { 'grpc-service-name': json.path || json.serviceName || '' }
    } else if (net === 'h2') {
      const h2: any = { path: json.path || '/' }
      if (json.host) h2.host = [json.host]
      proxy.network = 'h2'
      proxy['h2-opts'] = h2
    } else if (net === 'http') {
      const hp: any = { path: [json.path || '/'] }
      if (json.host) hp.headers = { Host: [json.host] }
      proxy.network = 'http'
      proxy['http-opts'] = hp
    } else if (net && net !== 'tcp') {
      proxy.network = net
    }
    return proxy
  }
  // ② URI 形态 vmess://uuid@host:port?security=tls&type=ws...
  if (raw.includes('@')) {
    const u = new URL('vmess://' + raw)
    const q = u.searchParams
    const proxy: any = {
      name: safeDecode(u.hash.slice(1)) || 'vmess-node',
      type: 'vmess',
      server: u.hostname,
      port: Number(u.port || 443),
      uuid: safeDecode(u.username || ''),
      alterId: Number(q.get('aid') || q.get('alterId') || 0) || 0,
      cipher: /^(auto|aes-128-gcm|chacha20-poly1305|none|zero)$/i.test(String(q.get('scy') || q.get('encryption') || q.get('cipher') || 'auto')) ? String(q.get('scy') || q.get('encryption') || q.get('cipher') || 'auto').toLowerCase() : 'auto',
      udp: true
    }
    const sec = (q.get('security') || '').toLowerCase()
    if (sec === 'tls' || sec === 'reality' || boolParam(q, 'tls')) {
      proxy.tls = true
      const sni = q.get('sni') || q.get('peer') || q.get('host')
      if (sni) proxy.servername = sni
      const alpn = alpnList(q.get('alpn')); if (alpn) proxy.alpn = alpn
      if (q.get('fp')) proxy['client-fingerprint'] = q.get('fp')
      if (boolParam(q, 'allowInsecure', 'insecure', 'skip-cert-verify')) proxy['skip-cert-verify'] = true
    }
    applyTransport(proxy, q, q.get('host') || undefined)
    return proxy
  }
  throw new Error('bad vmess uri')
}

function parseSS(uri: string): any {
  const rest = uri.slice('ss://'.length)
  const hashIdx = rest.indexOf('#')
  const name = hashIdx >= 0 ? safeDecode(rest.slice(hashIdx + 1)) : 'ss-node'
  let main = hashIdx >= 0 ? rest.slice(0, hashIdx) : rest
  let query = ''
  const qIdx = main.indexOf('?')
  if (qIdx >= 0) { query = main.slice(qIdx + 1); main = main.slice(0, qIdx) }
  main = main.replace(/\/+$/, '')
  let method = '', password = '', server = '', port = ''
  if (main.includes('@')) {
    const at = main.lastIndexOf('@')
    const userinfo = main.slice(0, at)
    const hostpart = main.slice(at + 1)
    // SIP002：userinfo 可为 base64(method:password) 或 URL 编码的明文 method:password
    let dec = ''
    const plain = safeDecode(userinfo)
    const pci = plain.indexOf(':')
    if (pci > 0) {
      method = plain.slice(0, pci); password = plain.slice(pci + 1)
    }
    if (!method) {
      dec = b64DecodeLoose(plain)
      const ci = dec.indexOf(':')
      if (ci > 0) { method = dec.slice(0, ci); password = dec.slice(ci + 1) }
    }
    if (hostpart.startsWith('[')) {
      const m = hostpart.match(/^\[(.+)\]:(\d+)$/)
      if (!m) throw new Error('bad ss ipv6')
      server = m[1]; port = m[2]
    } else {
      const hi = hostpart.lastIndexOf(':')
      if (hi < 0) throw new Error('bad ss host')
      server = hostpart.slice(0, hi)
      port = hostpart.slice(hi + 1).replace(/\/.*/, '')
    }
  } else {
    const dec = b64DecodeLoose(main)
    const m = dec.match(/^(.+?):(.+)@(.+):(\d+)$/)
    if (!m) throw new Error('bad ss uri')
    method = m[1]; password = m[2]; server = m[3]; port = m[4]
  }
  if (!method || !password || !server || !port) throw new Error('bad ss uri')
  const proxy: any = { name: name || 'ss-node', type: 'ss', server, port: Number(port), cipher: method, password, udp: true }
  if (query) {
    const q = new URLSearchParams(query)
    const plugin = q.get('plugin')
    if (plugin) applySsPlugin(proxy, plugin)
  }
  return proxy
}

function parseTrojan(uri: string): any {
  const u = new URL(uri)
  const q = u.searchParams
  const name = safeDecode(u.hash.slice(1)) || 'trojan-node'
  const proxy: any = { name, type: 'trojan', server: u.hostname, port: Number(u.port || 443), password: safeDecode(u.username) || q.get('password') || '', udp: true }
  const sni = q.get('sni') || q.get('peer')
  if (sni) proxy.sni = sni
  if (boolParam(q, 'allowInsecure', 'insecure', 'skip-cert-verify')) proxy['skip-cert-verify'] = true
  const alpn = alpnList(q.get('alpn')); if (alpn) proxy.alpn = alpn
  const fp = q.get('fp') || q.get('fingerprint'); if (fp) proxy['client-fingerprint'] = fp
  const host = q.get('host')
  applyTransport(proxy, q, host || undefined)
  return proxy
}

function parseVless(uri: string): any {
  const u = new URL(uri)
  const q = u.searchParams
  const name = safeDecode(u.hash.slice(1)) || 'vless-node'
  const proxy: any = { name, type: 'vless', server: u.hostname, port: Number(u.port || 443), uuid: safeDecode(u.username), udp: true }
  const security = (q.get('security') || (q.get('tls') === '1' ? 'tls' : '')).toLowerCase()
  if (security === 'tls' || security === 'reality') {
    proxy.tls = true
    const sni = q.get('sni') || q.get('peer')
    if (sni) proxy.servername = sni
    if (security === 'reality') {
      const pbk = q.get('pbk') || ''
      // 校验 32 字节 x25519 公钥，坏公钥会让 mihomo 整份配置校验失败；无效时退化为普通 TLS 节点
      let keyOk = false
      try {
        const k = pbk.replace(/-/g, '+').replace(/_/g, '/')
        keyOk = !!k && Buffer.from(k, 'base64').length === 32
      } catch { keyOk = false }
      if (keyOk) proxy['reality-opts'] = { 'public-key': pbk, 'short-id': q.get('sid') || '' }
    }
    const alpn = alpnList(q.get('alpn')); if (alpn) proxy.alpn = alpn
    const fp = q.get('fp') || q.get('fingerprint'); if (fp) proxy['client-fingerprint'] = fp
    if (boolParam(q, 'allowInsecure', 'insecure', 'skip-cert-verify')) proxy['skip-cert-verify'] = true
  }
  if (q.get('flow')) proxy.flow = q.get('flow')
  if (q.get('packetEncoding')) proxy['packet-encoding'] = q.get('packetEncoding')
  applyTransport(proxy, q, q.get('host') || undefined)
  return proxy
}

const CIPHER_ALIAS: Record<string, string> = {
  'chacha20-poly1305': 'chacha20-ietf-poly1305',
  'chacha20': 'chacha20-ietf-poly1305',
  'xchacha20-ietf-poly1305': 'chacha20-ietf-poly1305'
}

function normalizeCipher(p: any): any {
  if (p && p.type === 'ss' && typeof p.cipher === 'string' && CIPHER_ALIAS[p.cipher]) {
    return { ...p, cipher: CIPHER_ALIAS[p.cipher] }
  }
  return p
}

/**
 * 防断网基础规则：局域网 / 私有地址必须直连。
 * 缺了这些，访问路由器、NAS、局域网开发设备、内网服务会走代理而失败（实测会断网）。
 * 放在所有用户/模块/场景规则之前，保证优先级最高。
 */
/**
 * 需要直连的国外服务（不走代理）：
 *  - NVIDIA：DSH 用的 nvidia 免费模型 API 直连更快更稳，且走代理会换出口 IP 影响额度/风控判断
 * 放在 LAN 直连之后、用户规则之前。
 */
export const DIRECT_SERVICE_RULES = [
  'DOMAIN-SUFFIX,nvidia.com,DIRECT',
  'DOMAIN-SUFFIX,nvidia.cn,DIRECT',
  // 国内加密 DNS 上游直连（respect-rules 时避免绕代理导致解析变慢/失败）
  'DOMAIN-SUFFIX,alidns.com,DIRECT',
  'DOMAIN-SUFFIX,doh.pub,DIRECT',
  // 明文 DNS 53 端口显式直连，避免 UDP/53 落到无规则空桶
  'DST-PORT,53,DIRECT'
]

/**
 * 智能分流默认直连（国内/系统服务优先直连，省带宽、低延迟）：
 *  - private / cn / geolocation-cn 覆盖局域网与国内站点
 *  - apple / microsoft / tencent / alibaba / baidu / bilibili 覆盖国内可直连的生态与 CDN
 * 仅在随包 geosite.dat 与 sing-box srs 中已存在的分类里选择，双内核均可映射。
 * 位置：用户手写/场景规则之后、订阅自带规则之前（用户手写规则可覆盖这里）。
 */
export const SMART_DIRECT_RULES = [
  'GEOSITE,private,DIRECT',
  'GEOSITE,cn,DIRECT',
  'GEOSITE,geolocation-cn,DIRECT',
  'GEOSITE,apple,DIRECT',
  'GEOSITE,microsoft,DIRECT',
  'GEOSITE,tencent,DIRECT',
  'GEOSITE,alibaba,DIRECT',
  'GEOSITE,baidu,DIRECT',
  'GEOSITE,bilibili,DIRECT'
]

/**
 * 智能分流默认代理（海外核心服务强制走代理，避免被国内规则误判直连）：
 *  - category-ai-!cn / openai / github 等开发者与 AI 服务
 *  - google / youtube / netflix / twitter / facebook / instagram / telegram 等海外内容与社交
 *  - geolocation-!cn 兜底所有非中国大陆站点（严格模式下 MATCH,DIRECT 时仍保证海外走代理）
 * 位置：订阅规则之后、GEOIP,CN 与 MATCH 兜底之前。
 */
export const SMART_PROXY_RULES = [
  'GEOSITE,category-ai-!cn,PROXY',
  'GEOSITE,openai,PROXY',
  'GEOSITE,github,PROXY',
  'GEOSITE,google,PROXY',
  'GEOSITE,youtube,PROXY',
  'GEOSITE,netflix,PROXY',
  'GEOSITE,twitter,PROXY',
  'GEOSITE,facebook,PROXY',
  'GEOSITE,instagram,PROXY',
  'GEOSITE,telegram,PROXY',
  'GEOSITE,geolocation-!cn,PROXY'
]

/** 加密 DNS 预设（UI 一键切换；与 DnsView 中预设保持一致，门禁测试校验） */
export const DNS_PRESETS = {
  encrypted: {
    nameserver: ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'],
    fallback: ['https://cloudflare-dns.com/dns-query', 'https://dns.google/dns-query'],
    defaultNameserver: ['223.5.5.5', '119.29.29.29'],
    proxyServerNameserver: ['223.5.5.5', '119.29.29.29'],
    respectRules: true,
    fallbackFilterGeoip: true,
    fallbackFilterGeoipCode: 'CN',
    ipv6: false
  },
  cn: {
    nameserver: ['223.5.5.5', '119.29.29.29'],
    fallback: ['119.29.29.29', '223.5.5.5'],
    defaultNameserver: ['223.5.5.5', '119.29.29.29'],
    proxyServerNameserver: ['223.5.5.5', '119.29.29.29'],
    respectRules: false,
    fallbackFilterGeoip: true,
    fallbackFilterGeoipCode: 'CN',
    ipv6: false
  },
  proxy: {
    nameserver: ['https://dns.google/dns-query', 'https://cloudflare-dns.com/dns-query'],
    fallback: ['https://dns.google/dns-query', 'https://cloudflare-dns.com/dns-query'],
    defaultNameserver: ['223.5.5.5', '119.29.29.29'],
    proxyServerNameserver: ['223.5.5.5', '119.29.29.29'],
    respectRules: true,
    fallbackFilterGeoip: false,
    fallbackFilterGeoipCode: 'CN',
    ipv6: false
  }
} as const

/** 不应走 fake-ip 的本地/连通性探测域名（mihomo 推荐最小集） */
export const DEFAULT_FAKE_IP_FILTER = [
  '*.lan',
  '*.local',
  'localhost.ptlogin2.qq.com',
  '+.market.xiaomi.com',
  'time.*.com',
  'ntp.*.com',
  '+.ntp.org',
  '*.msftconnecttest.com',
  '*.msftncsi.com'
]

export const LAN_DIRECT_RULES = [
  'DOMAIN-SUFFIX,local,DIRECT',
  'IP-CIDR,0.0.0.0/8,DIRECT,no-resolve',
  'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
  'IP-CIDR,100.64.0.0/10,DIRECT,no-resolve',
  'IP-CIDR,127.0.0.0/8,DIRECT,no-resolve',
  'IP-CIDR,169.254.0.0/16,DIRECT,no-resolve',
  'IP-CIDR,172.16.0.0/12,DIRECT,no-resolve',
  'IP-CIDR,192.168.0.0/16,DIRECT,no-resolve',
  'IP-CIDR,224.0.0.0/4,DIRECT,no-resolve',
  'GEOIP,LAN,DIRECT,no-resolve'
]

/** 规则按「顶层逗号」拆 token：AND/OR/NOT 的逻辑括号内可以含逗号（如 AND,((DOMAIN,a.com),(DST-PORT,443)),PROXY） */
export function splitRuleTokens(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let depth = 0
  for (const ch of String(line || '')) {
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) { out.push(cur); cur = '' } else cur += ch
  }
  out.push(cur)
  return out
}

/** 单条规则替换命中策略（手册 §替换策略）：末位策略精确等于 from 才替换；保留 no-resolve 与原始空白风格 */
export function replaceRulePolicy(line: string, from: string, to: string): string {
  const f = String(from || '').trim()
  const t = String(to || '').trim()
  const src = String(line || '')
  if (!f || !t || f === t) return src
  const toks = splitRuleTokens(src)
  if (toks.length < 2) return src
  const type = toks[0].trim().toUpperCase()
  let idx: number
  if (type === 'MATCH') {
    if (toks.length < 2) return src
    idx = 1
  } else {
    let last = toks.length - 1
    if (toks[last].trim().toLowerCase() === 'no-resolve') last--
    // 合法非 MATCH 规则至少 3 段：类型,内容,策略（如 GEOIP,CN,DIRECT）；不足视为非法行原样返回
    if (last < 2) return src
    idx = last
  }
  if (idx <= 0 || idx >= toks.length) return src
  if (toks[idx].trim() !== f) return src
  const raw = toks[idx]
  const lead = raw.match(/^\s*/)?.[0] || ''
  const trail = raw.match(/\s*$/)?.[0] || ''
  toks[idx] = lead + t + trail
  return toks.join(',')
}

/** 批量替换策略：按顺序应用；传入 validPolicies 时，to 不在其中则跳过该条（防改成不存在的策略导致 mihomo 起不来） */
export function applyPolicyReplacements(rules: string[], reps: any, validPolicies?: Set<string> | string[]): string[] {
  if (!Array.isArray(rules)) return rules
  if (!Array.isArray(reps) || !reps.length) return rules
  const valid: Set<string> | null = validPolicies
    ? (validPolicies instanceof Set ? validPolicies : new Set(validPolicies))
    : null
  let out = [...rules]
  for (const rep of reps) {
    const f = String(rep?.from || '').trim()
    const t = String(rep?.to || '').trim()
    if (!f || !t || f === t) continue
    if (valid && !valid.has(t)) continue
    out = out.map((r) => replaceRulePolicy(r, f, t))
  }
  return out
}

/** 根据设置生成 mihomo DNS 配置（默认走加密 DoH，可由 UI 预设或手填覆盖） */
export function buildDnsConfig(settings: any): any {
  const dnsIn = (settings && settings.dns && typeof settings.dns === 'object') ? settings.dns : {}
  const pick = (key: string, fallback: string[]): string[] => {
    const v = dnsIn[key]
    return Array.isArray(v) && v.length ? v.map(String) : fallback.slice()
  }
  const nameserver = pick('nameserver', ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'])
  const defaultNameserver = pick('defaultNameserver', ['223.5.5.5', '119.29.29.29'])
  const respectRules = dnsIn.respectRules === true
  const enhancedMode = dnsIn.enhancedMode || 'fake-ip'
  // respect-rules + fake-ip 模式下，境外 DoH fallback（cloudflare-dns.com / dns.google）会被规则送进代理组；
  // 一旦当前节点较慢或失效，每次回退解析都要等 4-8 秒超时，TUN 首包访问被明显拖慢并刷大量重试日志。
  // fake-ip 下代理连接本身按域名交给远端解析，本地不依赖境外 fallback；仅在 fake-ip + respect-rules 时剔除这两个境外回退地址。
  const fallbackRaw = pick('fallback', ['https://cloudflare-dns.com/dns-query', 'https://dns.google/dns-query'])
  const fallback = (respectRules && enhancedMode === 'fake-ip')
    ? fallbackRaw.filter((u) => {
        const authority = String(u).split('#')[0].split('://')[1] || ''
        const host = authority.split('/')[0].split(':')[0].toLowerCase().replace(/\.$/, '')
        return host !== 'cloudflare-dns.com' && host !== 'dns.google'
      })
    : fallbackRaw
  // respect-rules 需要 proxy-server-nameserver 解析节点域名，缺失时补国内 IP DNS 兜底
  const proxyServerNameserver = pick('proxyServerNameserver', respectRules ? ['223.5.5.5', '119.29.29.29'] : [])
  const fakeRangeRes = validateFakeIpRange(dnsIn.fakeIpRange)
  const fakeIpRange = fakeRangeRes.ok ? fakeRangeRes.value : '198.18.0.1/16'
  // 进阶字段与 UI/主进程共用同一套校验；旧配置或手工改坏的设置不直接透传给内核
  const policyRes = normalizeNameserverPolicy(dnsIn.nameserverPolicy)
  const policy = policyRes.ok ? policyRes.value : {}
  const fbIpcidrRes = normalizeFallbackIpcidr(dnsIn.fallbackFilterIpcidr)
  const fallbackIpcidr = fbIpcidrRes.ok && fbIpcidrRes.value.length ? fbIpcidrRes.value : ['240.0.0.0/4']
  const dns: any = {
    enable: dnsIn.enable !== false,
    ipv6: !!dnsIn.ipv6,
    'enhanced-mode': enhancedMode,
    'fake-ip-range': fakeIpRange,
    'default-nameserver': defaultNameserver,
    nameserver,
    fallback,
    ...(respectRules ? { 'respect-rules': true } : {}),
    ...(proxyServerNameserver.length ? { 'proxy-server-nameserver': proxyServerNameserver } : {}),
    ...(Object.keys(policy).length ? { 'nameserver-policy': policy } : {}),
    ...(dnsIn.fallbackFilterGeoip !== false ? {
      'fallback-filter': {
        geoip: true,
        'geoip-code': String(dnsIn.fallbackFilterGeoipCode || 'CN').toUpperCase(),
        ipcidr: fallbackIpcidr
      }
    } : {})
  }
  if (enhancedMode === 'fake-ip') {
    const fakeRes = normalizeFakeIpFilter(dnsIn.fakeIpFilter)
    const fakeList = fakeRes.ok ? fakeRes.value : []
    dns['fake-ip-filter'] = fakeList.length ? fakeList : DEFAULT_FAKE_IP_FILTER.slice()
  }
  return dns
}

export function buildConfig(allProxies: any[], subRules: string[], settings: any, importedGroups: any[] = []): string {
  const seen = new Map<string, number>()
  const autoRename = settings.autoRename !== false
  const validProxies = allProxies.map(normalizeWireguardShape).map(normalizeAdvancedShape).filter(isValidProxy)
  /** 每条订阅最终落进 config 的节点名（含去重改名），供代理分组「订阅」开关筛范围 */
  const subNames: Record<string, string[]> = {}
  // 深拷贝后再做字段归一/去重/改写，避免修改调用方传入的节点对象（重复 buildConfig 结果稳定）
  const proxies = validProxies.map((raw) => JSON.parse(JSON.stringify(normalizeCipher(raw)))).map((p) => {
    const sid = p.__subId
    let out = p
    const n = seen.get(p.name)
    if (n !== undefined) {
      seen.set(p.name, n + 1)
      if (autoRename) out = { ...p, name: p.name + '-' + (n + 1) }
    } else seen.set(p.name, 0)
    if (sid) (subNames[sid] || (subNames[sid] = [])).push(out.name)
    delete out.__subId
    return out
  }).filter((p) => {
    // 实机排查：AmneziaWG 与实验性 MASQUE 节点会被 mihomo 在启动时全部初始化：
    // AmneziaWG 为每个节点建立多组 connected UDP socket 且失败后忙重试，实测 4 线程打满 60–110% CPU；
    // MASQUE 节点在不可达网络下持续输出 EOF / closed 错误（一次运行日志可涨 1.7 万行、拖慢内核冷启动并多吃内存）。
    // 两类节点当前均不可用，生成配置时剔除，避免内核空转烧 CPU、写爆日志与拖慢 TUN 启动；订阅数据本身保留。
    return !/^(AmneziaWG-|MASQUE_)/i.test(String(p.name || ''))
  })
  // Hosts 自定义解析（[Host] 语法）
  const modHostLines = moduleHosts(Array.isArray((settings as any).modules) ? (settings as any).modules : [])
  // Tailscale：为每个节点分配用户数据目录内独立持久状态目录与稳定 hostname；订阅只能提供 auth-key 与连接选项
  for (const p of proxies) {
    if (p.type !== 'tailscale') continue
    p['state-dir'] = tailscaleStateDir(String(p.name || ''))
    if (!p.hostname) p.hostname = tailscaleDefaultHostname(String(p.name || ''))
  }
  const hostEntries = parseHosts([...modHostLines, ...(Array.isArray((settings as any).hosts) ? (settings as any).hosts : [])])
  const mihomoHosts = toMihomoHosts(hostEntries).hosts
  const testUrl = settings.delayTestUrl || DEFAULT_DELAY_TEST_URL
  // 代理通过/代理链（手册 §代理通过/代理链）：settings.proxyChains[节点名] = 中转节点名
  const chains: Record<string, string> = (settings.proxyChains && typeof settings.proxyChains === 'object') ? settings.proxyChains : {}
  for (const p of proxies) {
    const via = chains[p.name]
    if (via && via !== p.name) p['dialer-proxy'] = via
  }
  // 关闭所有出站的隧道内 DNS 解析：订阅里的 MASQUE / WireGuard / OpenVPN 节点常带 remote-dns-resolve: true，
  // mihomo 会向隧道内 DNS（1.1.1.1/8.8.8.8）发 UDP 查询，该查询再被 TUN 送回并命中同一代理组，
  // 造成递归 DNS 风暴（日志刷屏、CPU/内存持续上涨、测速失败、系统卡顿）
  for (const p of proxies) {
    if (p['remote-dns-resolve'] === true) p['remote-dns-resolve'] = false
  }
  // WireGuard 兼容旧字段：统一成 mihomo 的 ip / public-key（旧数据带 address / peer-public-key）
  for (const p of proxies) {
    if (p.type !== 'wireguard') continue
    if (!p['public-key'] && p['peer-public-key']) p['public-key'] = p['peer-public-key']
    delete p['peer-public-key']
    delete p.address
    // 校验 amnezia-wg-option 必须为对象；其它未知协议字段不塞给内核
    if (p['amnezia-wg-option'] !== undefined && (typeof p['amnezia-wg-option'] !== 'object' || p['amnezia-wg-option'] === null)) delete p['amnezia-wg-option']
  }
  // Mux 常用参数：全局设置可给支持 smux 的协议统一开启，节点级 smux 参数优先且字段归一
  applyMuxToProxies(proxies, settings.mux)
  // v1.2.0 全局 TLS/Reality 指纹：节点未单独指定时统一回填 client-fingerprint（mihomo 已移除 global-client-fingerprint 字段）
  const globalFingerprint = normalizeTlsFingerprint(settings.tlsFingerprint)
  if (globalFingerprint) {
    for (const p of proxies) {
      if (!p['client-fingerprint']) p['client-fingerprint'] = globalFingerprint
    }
  }
  // 前置代理（手册 §前置代理）：所有流量先经过 HTTP/SOCKS5 前置代理再连节点
  const fp = settings.frontProxy
  let frontProxyObj: any = null
  if (fp && fp.enable && fp.server && Number(fp.port) > 0) {
    frontProxyObj = {
      name: '⛓ 前置代理',
      type: fp.type === 'http' ? 'http' : 'socks5',
      server: String(fp.server).trim(),
      port: Number(fp.port)
    }
    if (fp.username) frontProxyObj.username = String(fp.username)
    if (fp.password) frontProxyObj.password = String(fp.password)
    for (const p of proxies) p['dialer-proxy'] = frontProxyObj.name
  }
  // 代理链引用校验（不变量：dialer-proxy 必须指向配置里真实存在的其它节点，且不得成环）。
  // 旧实现把 settings.proxyChains 里的目标原样写入：目标节点被删/被 filter 过滤/因实验协议剔除后
  // 会留下悬空 dialer-proxy，mihomo 预校验直接失败导致整份配置起不来；互相指向还会形成环。
  if (!frontProxyObj) {
    const chainNames = new Set(proxies.map((p) => String(p.name || '')))
    for (const p of proxies) {
      if (p['dialer-proxy'] === undefined) continue
      const target = String(p['dialer-proxy'] || '').trim()
      if (!target || target === String(p.name || '') || !chainNames.has(target)) {
        delete p['dialer-proxy']
        continue
      }
      p['dialer-proxy'] = target
    }
    const nextHop = new Map<string, string>()
    for (const p of proxies) if (p['dialer-proxy']) nextHop.set(String(p.name), String(p['dialer-proxy']))
    const state = new Map<string, number>()
    for (const start of nextHop.keys()) {
      if (state.get(start) === 2) continue
      const path: string[] = []
      let cur: string | undefined = start
      while (cur !== undefined && nextHop.has(cur) && !state.get(cur)) {
        state.set(cur, 1)
        path.push(cur)
        cur = nextHop.get(cur)
      }
      if (cur !== undefined && state.get(cur) === 1) {
        // 找到环：断开环上最后一条边，保留从前驱到后续节点的单向链，配置始终无环
        const last = path[path.length - 1]
        const owner = proxies.find((p) => String(p.name) === last)
        if (owner) delete owner['dialer-proxy']
      }
      for (const n of path) state.set(n, 2)
    }
  }
  const cfg: any = {
    'mixed-port': settings.mixedPort || DEFAULT_MIXED_PORT,
    'external-controller': '127.0.0.1:' + (Number(settings.controllerPort) >= 1024 && Number(settings.controllerPort) <= 65535 ? Math.round(Number(settings.controllerPort)) : 9090),
    ...(settings.controllerSecret ? { secret: String(settings.controllerSecret) } : {}),
    mode: settings.mode || 'rule',
    'log-level': settings.logLevel || 'info',
    'allow-lan': !!settings.allowLan,
    'geodata-mode': false,
    'geo-auto-update': false,
    'geodata-loader': 'memconservative',
    'unified-delay': true,
    'tcp-concurrent': settings.tcpConcurrent !== false,
    ...(settings.ipv6 ? { ipv6: true } : {}),
    'find-process-mode': ['off', 'strict', 'always'].includes(String(settings.findProcessMode || '')) ? String(settings.findProcessMode) : 'strict',
    profile: { 'store-selected': true, 'store-fake-ip': true },
    dns: buildDnsConfig(settings),
    // 嗅探域名（TLS SNI / HTTP Host / QUIC），提升 IP 直连场景下的分流命中率
    sniffer: {
      enable: true,
      sniff: {
        HTTP: { ports: [80, 8080, 8880], 'override-destination': true },
        TLS: { ports: [443, 8443] },
        QUIC: { ports: [443, 8443] }
      }
    },
    proxies: frontProxyObj ? [frontProxyObj, ...proxies] : proxies
  }
  if (Object.keys(mihomoHosts).length) cfg.hosts = mihomoHosts
  if (settings.tun && settings.tun.enable) {
    cfg.tun = {
      enable: true,
      stack: ['mixed', 'system', 'gvisor', 'mips'].includes(settings.tun.stack) ? settings.tun.stack : 'mixed',
      'auto-route': true,
      'auto-detect-interface': true,
      'dns-hijack': ['any:53', 'tcp://any:53']
    }
    // 高级可选：指定只接管的 IPv4 网段（不填则默认全量接管，保持原行为不变）
    if (Array.isArray(settings.tun.inet4RouteAddress) && settings.tun.inet4RouteAddress.length) {
      const cidrs = settings.tun.inet4RouteAddress.map((s: unknown) => String(s).trim()).filter((s: string) => /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(s))
      if (cidrs.length) cfg.tun['inet4-route-address'] = cidrs
    }
  }
  // 规则集（mihomo rule-providers）：已通过 v0.4.0 下载校验并落盘缓存（带 sha256）的优先用 file 类型，
  // 由应用自己按间隔/退避更新并校验；尚未校验或旧数据回退 http 类型（实测 file/http + classical 均可用）。
  const rps = Array.isArray((settings as any).ruleProviders) ? (settings as any).ruleProviders : []
  const activeProviders = rps.filter((r: any) => r && r.enabled && r.name && r.url)
  if (activeProviders.length) {
    let userData = ''
    try { userData = app.getPath('userData') || '' } catch { userData = '' }
    const providers: Record<string, any> = {}
    for (const r of activeProviders) {
      const relPath = './ruleset/' + r.name + '.yaml'
      let cacheReady = false
      if (userData && r.sha256) {
        try {
          const st = fs.statSync(path.join(userData, 'ruleset', r.name + '.yaml'))
          cacheReady = st.isFile() && st.size > 0 && (!(Number(r.bytes) > 0) || st.size === Number(r.bytes))
        } catch { cacheReady = false }
      }
      if (cacheReady) {
        providers[r.name] = {
          type: 'file',
          path: relPath,
          behavior: r.behavior || 'classical',
          format: 'yaml'
        }
      } else {
        providers[r.name] = {
          type: 'http',
          url: r.url,
          path: relPath,
          interval: Number(r.interval) > 0 ? Number(r.interval) : 86400,
          behavior: r.behavior || 'classical',
          // 必须直连：内核拉规则集也走规则匹配，127.0.0.1 会被 MATCH,PROXY 打进代理节点（实测 EOF）
          proxy: 'DIRECT'
        }
      }
    }
    cfg['rule-providers'] = providers
  }
  const names = proxies.map((p) => p.name)
  // 手册 §346 兼容模式：旧版分流写法 FINAL 归一为 MATCH（关闭时 FINAL 由 splitRulesForMihomo 丢弃）
  const routeCompat = settings.routeCompat !== false
  const compatRule = (r: string): string => routeCompat ? String(r || '').replace(/^\s*FINAL\s*,/i, 'MATCH,') : r
  // 规则优先级：用户手写 > 规则集 > 场景分流；MATCH 一律作为最后的兜底，
  // 否则场景里的 MATCH 会把后面的规则集/订阅规则全部吃掉（实测踩坑）。
  // 兼容场景存储字段：buildConfig 旧读 settings.scenes，而场景管理页存储在 settings.netScenes，二者打通防「建场景但规则为空」伪功能
  const sceneLists = [
    ...(Array.isArray((settings as any).scenes) ? (settings as any).scenes : []),
    ...(Array.isArray((settings as any).netScenes) ? (settings as any).netScenes : [])
  ]
  const scene = sceneLists.find((x: any) => x && x.id === settings.currentScene) || null
  const sceneAll = scene && Array.isArray(scene.rules) ? scene.rules.filter(Boolean).map(compatRule) : []
  const isMatchRule = (r: string) => /^MATCH\s*,/i.test((r || '').trim())
  const sceneMatch = sceneAll.find(isMatchRule) || ''
  const sceneBody = sceneAll.filter((r: string) => !isMatchRule(r))
  const userRules = Array.isArray(settings.customRules) ? settings.customRules.filter(Boolean).map(compatRule) : []
  // 模块规则优先级最高（Shadowrocket：模块中的规则优先于配置文件）
  const modRules = moduleRules(Array.isArray((settings as any).modules) ? (settings as any).modules : [])
  const allUserRules = [...modRules, ...userRules]
  // mihomo 不支持的类型（USER-AGENT / URL-REGEX / MITM 层拒绝策略）不能写进 config.yaml（会让整个内核起不来），
  // 这里只写 native 规则；MITM 等效规则由 writeConfig 同步给 MITM 层执行，非法规则直接丢弃。
  const stunRules = settings.disableStun ? ['DST-PORT,3478,REJECT', 'DST-PORT,5349,REJECT', 'DST-PORT,19302,REJECT', 'DST-PORT,19303,REJECT'] : []
  const nativeUserRules = [...stunRules, ...splitRulesForMihomo(allUserRules).native]
  // 规则集 → 生成 RULE-SET 引用规则
  const ruleSetRules = activeProviders.map((r: any) => 'RULE-SET,' + r.name + ',' + (r.target || 'PROXY'))
  const ordered = [...nativeUserRules, ...ruleSetRules, ...sceneBody]
  const explicitMatch = ordered.find(isMatchRule) || ''
  // 规则分层（顺序即优先级，mihomo 自上而下首次命中即生效）：
  //   ① STUN 拦截（禁用 STUN 时最高优先）
  //   ② 模块规则（Shadowrocket 契约：模块规则优先级最高）
  //   ③ LAN/私有地址直连（防断网：访问路由器/NAS/内网服务不能走代理）
  //   ④ 需直连的国外服务（NVIDIA API 等）
  //   ⑤ 用户手写 + 规则集 + 场景规则
  const nativeMod = splitRulesForMihomo(modRules).native
  const orderedNoMatch = ordered.filter((r) => !isMatchRule(r))
  const modPart = nativeMod.filter((r) => orderedNoMatch.includes(r))
  const restPart = orderedNoMatch.filter((r) => !nativeMod.includes(r))
  // GEOIP,CN,DIRECT 统一放到链尾（这里先剔除，末尾只追加一次，避免出现两条一样的规则）
  const custom = Array.from(new Set([
    ...stunRules,
    ...modPart,
    ...LAN_DIRECT_RULES,
    ...DIRECT_SERVICE_RULES,
    ...restPart.filter((r) => r !== 'GEOIP,CN,DIRECT' && r !== 'GEOIP,CN,DIRECT,no-resolve'),
    ...SMART_DIRECT_RULES
  ]))
  if (!names.length) {
    cfg.rules = applyPolicyReplacements([...custom, 'MATCH,DIRECT'], (settings as any).policyReplacements, ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE'])
    return yaml.dump(cfg, { lineWidth: -1 })
  }

  const nameSet = new Set(names)
  const userGroups = Array.isArray(settings.groups) ? settings.groups : []
  const builtinNames = new Set(['PROXY', 'AUTO'])
  const customGroups: any[] = []
  const testInterval = Number(settings.delayTestInterval) > 0 ? Math.round(Number(settings.delayTestInterval)) : 300
  const rawTolerance = Number.isFinite(Number(settings.delayTestTolerance)) ? Number(settings.delayTestTolerance) : 50
  // 手册 §1694 温和策略：延迟差超过 tolerance 才切换；关闭时 tolerance=0（每次直接切最低延迟）
  const testTolerance = settings.gentlePolicy === false ? 0 : rawTolerance
  for (const g of userGroups) {
    if (!g || !g.name || builtinNames.has(g.name)) continue
    // 手册 §913 代理分组「订阅」开关：先把范围限定到所选订阅的节点
    let scope: string[] = names
    if (g.subId && subNames[g.subId] && subNames[g.subId].length) {
      const inSub = subNames[g.subId].filter((n) => nameSet.has(n))
      if (inSub.length) scope = inSub
    }
    let members = Array.isArray(g.members) && g.members.length ? g.members.filter((m: string) => nameSet.has(m)) : scope
    // 手册 §913 分组参数 policy-regex-filter：按正则筛节点名（非法正则忽略，不打断配置生成）
    if (typeof g.regex === 'string' && g.regex.trim()) {
      try {
        const re = new RegExp(g.regex.trim())
        members = members.filter((m: string) => re.test(m))
      } catch { /* 非法正则忽略 */ }
    }
    if (!members.length) members = (Array.isArray(g.regex) || g.subId) && scope.length ? scope : names
    if (!members.length) members = names
    const gg: any = { name: g.name, type: g.type || 'select', proxies: members }
    if (g.type === 'url-test' || g.type === 'fallback' || g.type === 'load-balance') {
      gg.url = g.url || testUrl
      gg.interval = g.interval || testInterval
      gg.tolerance = settings.gentlePolicy === false ? 0 : (typeof g.tolerance === 'number' ? g.tolerance : testTolerance)
      gg.lazy = g.lazy !== false
      // 健康检查超时默认 5s，失效节点会让首次测速拖到几分钟；1.2s 对可用节点足够，失效节点尽快失败
      gg.timeout = Math.min(Number(g.timeout) > 0 ? Number(g.timeout) : 5000, 1200)
    }
    customGroups.push(gg)
  }

  // 订阅里自带的策略组（若与内置/自定义冲突或与节点同名则跳过）
  const extraGroups: any[] = []
  const baseTargets = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE'])
  const reservedGroupNames = new Set<string>([...builtinNames, ...customGroups.map((g) => g.name)])
  // 两遍收集：先登记所有订阅分组名，允许「节点选择」引用排在后面的地区组（sing-box 常见顺序）
  const incoming: any[] = []
  const incomingNames = new Set<string>()
  for (const g of importedGroups || []) {
    if (!g || !g.name) continue
    const nm = String(g.name)
    if (reservedGroupNames.has(nm) || nameSet.has(nm) || incomingNames.has(nm)) continue
    incoming.push(g)
    incomingNames.add(nm)
  }
  // 先按订阅节点/内置目标/其它订阅组名筛出候选成员，再做迭代裁剪：
  // 某个订阅组若因节点被剔除（如实验性协议过滤）而为空，必须删掉该组并同步移除其它组对它的引用，
  // 否则会出现「组 A 引用已被删掉的组 B」导致 mihomo 预校验失败（proxy group[0]: ... not found）。
  const candidates = new Map<string, any>()
  for (const g of incoming) {
    // eslint-disable-next-line prefer-const -- 与已构建稳定包保持字节级一致，复核后统一改写
    let members = Array.from(new Set((g.proxies || []).filter((m: string) =>
      nameSet.has(m) || baseTargets.has(m) || incomingNames.has(m) || reservedGroupNames.has(m)
    )))
    if (!members.length) continue
    candidates.set(String(g.name), { ...g, proxies: members })
  }
  let pruned = true
  while (pruned) {
    pruned = false
    for (const [nm, g] of Array.from(candidates.entries())) {
      const members = Array.from(new Set((g.proxies || []).filter((m: string) =>
        nameSet.has(m) || baseTargets.has(m) || reservedGroupNames.has(m) || candidates.has(m)
      )))
      if (!members.length) {
        candidates.delete(nm)
        pruned = true
      } else if (members.length !== (g.proxies || []).length) {
        g.proxies = members
      }
    }
  }
  for (const g of incoming) {
    const extra = candidates.get(String(g.name))
    if (!extra) continue
    // 自动组默认懒测速：仅在该组被实际使用/手动测速时再请求，避免订阅自带 url-test 组常驻探测上百个节点
    if (extra.type === 'url-test' || extra.type === 'fallback' || extra.type === 'load-balance') {
      extra.lazy = true
      extra.timeout = 1200
      // 订阅自带自动组动辄上百成员：缩短周期测速会把 CPU 定期打满，改为小时级重新校准（首次仍会校准一次）
      const iv = Number(extra.interval) || testInterval
      extra.interval = Math.max(iv, 3600)
    }
    extraGroups.push(extra)
  }
  const proxyGroupNames = [...customGroups.map((g) => g.name), ...extraGroups.map((g) => g.name)]
  // 智能选优（组内/跨组合并）需要由原生引擎精确控制当前节点，必须把 PROXY 设为 select；
  // 否则 simpleMode 的 url-test 会无视分组边界总是全局测速，导致“仅组内选优”失效。
  const smartPick = !!(settings.smartPickGroup || settings.smartPickCross)
  // 固定节点：用户手动选中某个节点后写入 pinnedNode，主组必须保持 select 才能锁定在它上面，
  // 不能被 simpleMode 的 url-test 或智能选优覆盖；节点已不在当前节点池时视为失效固定，不强制 select。
  const pinnedRaw = typeof (settings as any).pinnedNode === 'string' ? String((settings as any).pinnedNode).trim() : ''
  const manualPin = !!pinnedRaw && names.includes(pinnedRaw)
  const simpleMode = !!settings.simpleMode && !smartPick && !manualPin
  // mihomo 的懒测速组在启动时仍会对全部成员做一次健康检查：订阅节点很多时会让内核占满 CPU 数分钟；
  // 自动选择组只保留最多 48 个候选（优先近期实测健康且延迟低的节点），其余节点仍保留在 PROXY 选择组里可手动切换。
  const autoNames = (() => {
    const cap = 48
    // 重型协议（WireGuard/MASQUE）握手慢、失败时内核会反复重试占 CPU，不放进自动测速组，仍保留在 PROXY 里可手选
    const heavy = (n: string) => /^(AmneziaWG-|MASQUE_)/i.test(n)
    const pool = names.filter((n) => !heavy(n))
    if (pool.length <= cap) return pool
    let quality: Record<string, any> = {}
    try {
      const qf = path.join(app.getPath('userData'), 'node-quality.json')
      if (fs.existsSync(qf)) quality = JSON.parse(fs.readFileSync(qf, 'utf8')).nodes || {}
    } catch { /* 质量文件缺失/损坏时回退到名称排序 */ }
    const good = pool.filter((n) => {
      const q = quality[n]
      return q && (q.samples || 0) >= 1 && (q.ewmaSuccess || 0) >= 0.5 && (q.ewmaDelayMs || 9999) < 2500
    }).sort((a, b) => (quality[a].ewmaDelayMs || 9999) - (quality[b].ewmaDelayMs || 9999))
    const chosen: string[] = []
    const seen = new Set<string>()
    const add = (n: string) => { if (!seen.has(n) && chosen.length < cap) { seen.add(n); chosen.push(n) } }
    good.forEach(add)
    // 质量数据不足时按原顺序补齐，不按节点名称前缀做特殊优待
    pool.forEach(add)
    return chosen.length ? chosen : names.slice(0, cap)
  })()
  const proxyGroup = simpleMode
    ? { name: 'PROXY', type: 'url-test', proxies: autoNames, url: testUrl, interval: testInterval, tolerance: testTolerance, lazy: true, timeout: 1200 }
    : { name: 'PROXY', type: 'select', proxies: ['AUTO', ...proxyGroupNames, ...names] }
  cfg['proxy-groups'] = [
    proxyGroup,
    ...(simpleMode ? [] : [{ name: 'AUTO', type: settings.enableFallback ? 'fallback' : 'url-test', proxies: autoNames, url: testUrl, interval: testInterval, tolerance: testTolerance, lazy: true, timeout: 1200 }]),
    ...customGroups,
    ...extraGroups
  ]

  // 过滤掉引用了不存在策略的规则，避免 mihomo 启动失败
  const allowedPolicies = new Set<string>(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'PROXY', 'AUTO', ...proxyGroupNames])
  const ruleOk = (r: string): boolean => {
    const toks = String(r).split(',').map((x) => x.trim())
    return toks.some((t) => allowedPolicies.has(t))
  }
  // 规则顺序 = 优先级（mihomo 自上而下首次命中即生效）：
  //   ① LAN/私有地址直连（防断网，最高优先）
  //   ② 需直连的国外服务（NVIDIA API 等）
  //   ③ 模块规则 > 用户手写规则 > 场景规则（Shadowrocket：模块规则优先）
  //   ④ 订阅自带规则
  //   ⑤ GEOIP,CN,DIRECT（国内直连）
  //   ⑥ MATCH 兜底（必须最后一条，否则会吃掉后面所有规则）
  // 全局去重：场景里已有 GEOIP,CN,DIRECT 时不再重复追加（实测曾出现两条一模一样的）
  // 把 custom 拆成「模块规则区」与「其余区」：
  // 模块规则必须排在 LAN 直连之前（Shadowrocket 契约：模块规则优先级最高，测试 P0-3① 锁定 rules[0]）。
  // 订阅自带规则可能引用它自己的 rule-providers（如 Warp.yaml 的 lan-ip/private/ads/cn-domain）；
  // 我们不合并第三方远程规则集，必须丢弃这类悬空 RULE-SET 引用，否则内核预校验会失败并让整次导入回滚。
  const activeProviderNames = new Set(activeProviders.map((r: any) => String(r.name)))
  const hasMissingRuleSet = (r: string): boolean => {
    const refs = Array.from(String(r || '').matchAll(/RULE-SET\s*,\s*([^,()\s]+)/gi)).map((m) => m[1])
    return refs.some((n) => !activeProviderNames.has(n))
  }
  const subNativeRaw = splitRulesForMihomo(subRules || []).native.filter(ruleOk).filter((r) => !hasMissingRuleSet(r))
  // 订阅自带规则里若含 MATCH / GEOIP,CN：剥出来单独作为兜底候选，避免出现两条 MATCH 或两条 GEOIP,CN
  const subMatch = subNativeRaw.find(isMatchRule) || ''
  const subNative = Array.from(new Set(subNativeRaw.filter((r) => !isMatchRule(r) && r !== 'GEOIP,CN,DIRECT' && r !== 'GEOIP,CN,DIRECT,no-resolve')))
  // 智能分流兜底：在订阅规则之后补上「海外核心服务 + 非 CN 站点走代理」，再以 GEOIP,CN 直连兜底
  const smartProxy = SMART_PROXY_RULES.filter((r) => !custom.includes(r) && !subNative.includes(r))
  // 兼容模式：未命中任何规则时按旧版习惯走代理（MATCH,PROXY）；严格模式（关闭）走直连
  const finalMatch = routeCompat
    ? (sceneMatch || explicitMatch || subMatch || 'MATCH,PROXY')
    : (sceneMatch || explicitMatch || subMatch || 'MATCH,DIRECT')
  cfg.rules = Array.from(new Set([...custom, ...subNative, ...smartProxy, 'GEOIP,CN,DIRECT', finalMatch]))
  // 替换策略（手册 §替换策略）：只在目标策略确实存在于当前配置时替换；保留上面字面量组装，便于 MATCH 兜底门禁校验
  cfg.rules = applyPolicyReplacements(cfg.rules, (settings as any).policyReplacements, new Set([...allowedPolicies, ...names]))
  return yaml.dump(cfg, { lineWidth: -1 })
}

// ===================== v0.9.0 sing-box 第二内核配置生成 =====================
// 第一版只覆盖主链路：mixed 入站 + 节点出站 + 规则分流（+ 本地 DNS 解析）。
// 明确不映射、不假装支持的能力（会写入 report 并落到主进程日志/设置页）：
//   - 规则：GEOIP / GEOSITE（sing-box 1.12+ 已移除旧 geoip 数据库，随包为 mihomo 的 country.mmdb/geosite.dat）、
//     RULE-SET 规则集（mihomo 规则集 YAML 与 sing-box rule_set 格式不兼容）、逻辑规则 AND/OR/NOT 等
//   - 节点：wireguard / hysteria(v1) / tuic / anytls / ssr / snell 及带未映射插件/传输层的节点
//   - 系统集成：TUN、DNS fake-ip/DoH 高级设置、节点选择记忆（store-selected）

export interface SingboxBuildReport {
  mode: string
  proxyCount: number
  outboundCount: number
  ruleCount: number
  final: string
  unsupportedProxies: { name: string; type: string; reason: string }[]
  unsupportedRules: { rule: string; reason: string }[]
  notes: string[]
}

export interface SingboxBuildResult {
  config: string
  proxyCount: number
  report: SingboxBuildReport
}

export interface SingboxBuildOptions {
  /** 用户数据目录（用于读取已缓存的 mihomo 规则集 YAML）；缺省取 electron app.getPath('userData') */
  userData?: string
  /** 额外/覆盖的 sing-box .srs 规则集目录（测试或打包环境可显式传入） */
  geoDirs?: string[]
}

function sbGeoDirs(opts: SingboxBuildOptions = {}): string[] {
  const dirs: string[] = []
  if (Array.isArray(opts.geoDirs)) dirs.push(...opts.geoDirs.map(String))
  try { if (app.isPackaged && process.resourcesPath) dirs.push(path.join(process.resourcesPath, 'geo', 'singbox')) } catch { /* ignore */ }
  try {
    const ap = typeof (app as any).getAppPath === 'function' ? (app as any).getAppPath() : ''
    if (ap) dirs.push(path.join(ap, 'resources', 'geo', 'singbox'))
  } catch { /* ignore */ }
  dirs.push(path.join(process.cwd(), 'resources', 'geo', 'singbox'))
  return Array.from(new Set(dirs.filter(Boolean)))
}

function sbUserData(opts: SingboxBuildOptions = {}): string {
  if (opts.userData) return opts.userData
  try { return app.getPath('userData') } catch { return '' }
}

export interface SbRuleCtx {
  geoDirs: string[]
  userData: string
  ruleSetDefs: any[]
  ruleSetTags: Set<string>
  providerTags: Map<string, string>
  providerErrors: Map<string, string>
  geoTagNames: Map<string, string>
  providerMeta: Map<string, any>
  notes: string[]
}

function createSbRuleCtx(settings: any, opts: SingboxBuildOptions): SbRuleCtx {
  const providerMeta = new Map<string, any>()
  for (const rp of (Array.isArray(settings?.ruleProviders) ? settings.ruleProviders : [])) {
    if (rp && rp.name) providerMeta.set(String(rp.name), rp)
  }
  return {
    geoDirs: sbGeoDirs(opts),
    userData: sbUserData(opts),
    ruleSetDefs: [],
    ruleSetTags: new Set(),
    providerTags: new Map(),
    providerErrors: new Map(),
    geoTagNames: new Map(),
    providerMeta,
    notes: []
  }
}

function sbFindGeoFile(ctx: SbRuleCtx, tag: string): string {
  for (const dir of ctx.geoDirs) {
    const p = path.join(dir, tag + '.srs')
    try { if (fs.existsSync(p) && fs.statSync(p).size > 0) return p } catch { /* ignore */ }
  }
  return ''
}

function sbFindUserGeoFile(ctx: SbRuleCtx, tag: string): string {
  if (!ctx.userData) return ''
  for (const dir of [path.join(ctx.userData, 'singbox-geo'), path.join(ctx.userData, 'ruleset-singbox')]) {
    const p = path.join(dir, tag + '.srs')
    try { if (fs.existsSync(p) && fs.statSync(p).size > 0) return p } catch { /* ignore */ }
  }
  return ''
}

function sbRegisterGeo(ctx: SbRuleCtx, kind: 'geoip' | 'geosite', rawName: string): string | null {
  const name = String(rawName || '').trim().toLowerCase()
  if (!name || !/^[a-z0-9_!+.-]+$/.test(name)) return null
  const tag = kind + '-' + name
  if (ctx.ruleSetTags.has(tag)) return tag
  const file = sbFindGeoFile(ctx, tag) || sbFindUserGeoFile(ctx, tag)
  if (!file) return null
  ctx.ruleSetDefs.push({ type: 'local', tag, format: 'binary', path: file })
  ctx.ruleSetTags.add(tag)
  ctx.geoTagNames.set(tag, name)
  return tag
}

function sbEscapeRegexLiteral(s: string): string {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function sbDomainPatternToMatcher(pattern: string): any | null {
  let p = String(pattern || '').trim().toLowerCase()
  if (!p) return null
  if (p.startsWith('domain:')) p = p.slice(7)
  if (p.startsWith('full:')) return { domain: [p.slice(5)] }
  if (p.startsWith('+.')) return { domain_suffix: [p.slice(2)] }
  if (p.startsWith('.')) return { domain_suffix: [p.slice(1)] }
  if (p.startsWith('*.')) return { domain_suffix: [p.slice(2)] }
  if (p.includes('*')) return { domain_regex: ['^' + p.split('*').map(sbEscapeRegexLiteral).join('[^.]+') + '$'] }
  return { domain: [p] }
}

function sbNormalizeCidrV4ToNetwork(cidr: string): string {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(String(cidr || '').trim())
  if (!m) return cidr
  const prefix = Number(m[5])
  if (prefix < 0 || prefix > 32) return cidr
  const ipNum = ((Number(m[1]) << 24) | (Number(m[2]) << 16) | (Number(m[3]) << 8) | Number(m[4])) >>> 0
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
  const netNum = (ipNum & mask) >>> 0
  const a = (netNum >>> 24) & 255, b = (netNum >>> 16) & 255, c = (netNum >>> 8) & 255, d = netNum & 255
  return a + '.' + b + '.' + c + '.' + d + '/' + prefix
}

function sbDnsServerFromUrl(raw: string, tag: string): { server?: any; reason?: string } {
  let s = String(raw || '').trim()
  if (!s) return { reason: '空 DNS 地址' }
  if (s.startsWith('#')) s = s.slice(1)
  const hash = s.indexOf('#')
  if (hash >= 0) s = s.slice(0, hash)
  s = s.trim()
  if (!s) return { reason: '空 DNS 地址' }
  if (/^(system|local)$/i.test(s) || /^dhcp:\/\/system$/i.test(s)) return { server: { type: 'local', tag } }
  if (/^rcode:\/\//i.test(s)) return { reason: 'sing-box 不直接支持 rcode DNS 地址' }
  let u: URL | null = null
  try { if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) u = new URL(s) } catch { u = null }
  if (u) {
    const proto = u.protocol.replace(':', '').toLowerCase()
    const host = u.hostname.replace(/^\[|\]$/g, '')
    if (!host) return { reason: 'DNS 地址缺少主机' }
    const isIp = net.isIP(host) !== 0
    const srv: any = { tag, server: host }
    if (u.port) {
      const port = Number(u.port)
      if (Number.isFinite(port) && port > 0 && port <= 65535) srv.server_port = port
    }
    if (!isIp) srv.domain_resolver = 'local-dns'
    if (proto === 'https' || proto === 'h3') {
      srv.type = proto === 'h3' ? 'h3' : 'https'
      srv.path = u.pathname && u.pathname !== '/' ? u.pathname : '/dns-query'
      return { server: srv }
    }
    if (proto === 'tls') { srv.type = 'tls'; return { server: srv } }
    if (proto === 'quic') { srv.type = 'quic'; return { server: srv } }
    if (proto === 'tcp') { srv.type = 'tcp'; return { server: srv } }
    if (proto === 'udp') { srv.type = 'udp'; return { server: srv } }
    if (proto === 'dhcp') { return { server: { type: 'dhcp', tag, ...(u.hostname ? { interface: u.hostname } : {}) } } }
    if (proto === 'http') { srv.type = 'udp'; srv.server_port = srv.server_port || 53; return { server: srv } }
    return { reason: '暂不支持的 DNS 协议 ' + proto }
  }
  let host = s
  let port = 0
  const hp = /^\[([0-9a-fA-F:]+)\](?::(\d+))?$/.exec(s) || /^([0-9a-fA-F:.]+)(?::(\d+))?$/.exec(s)
  if (hp) { host = hp[1]; if (hp[2]) port = Number(hp[2]) } else {
    const idx = s.lastIndexOf(':')
    if (idx > 0 && /^\d+$/.test(s.slice(idx + 1))) { host = s.slice(0, idx); port = Number(s.slice(idx + 1)) }
  }
  if (net.isIP(host)) {
    const srv: any = { type: 'udp', tag, server: host }
    if (port > 0 && port <= 65535) srv.server_port = port
    return { server: srv }
  }
  if (/^[a-zA-Z0-9.-]+$/.test(host)) {
    return { server: { type: 'udp', tag, server: host, ...(port > 0 && port <= 65535 ? { server_port: port } : {}), domain_resolver: 'local-dns' } }
  }
  return { reason: '无法解析 DNS 地址：' + raw }
}

/** 按 settings.dns 生成 sing-box 1.14 DNS 模块（fake-ip / DoH / DoT / DoQ / UDP / 策略 / fallback） */
export function buildSingboxDns(settings: any, ctx?: SbRuleCtx): { dns: any; notes: string[] } {
  const notes: string[] = []
  const raw = buildDnsConfig(settings)
  if (!raw.enable) {
    return { dns: { servers: [{ type: 'local', tag: 'local-dns' }], final: 'local-dns' }, notes: ['DNS 已关闭：使用系统本地解析'] }
  }
  const servers: any[] = [{ type: 'local', tag: 'local-dns' }]
  const byUrl = new Map<string, string>()
  let seq = 0
  const addServer = (addr: string): string | null => {
    const key = String(addr || '').trim()
    if (!key) return null
    if (byUrl.has(key)) return byUrl.get(key) || null
    const tag = 'dns-' + (++seq)
    const r = sbDnsServerFromUrl(key, tag)
    if (!r.server) { notes.push('DNS「' + key + '」未映射：' + (r.reason || '格式不支持')); byUrl.set(key, ''); return null }
    servers.push(r.server)
    byUrl.set(key, tag)
    return tag
  }
  const primaryList: string[] = Array.isArray(raw.nameserver) ? raw.nameserver.map(String) : []
  const fallbackList: string[] = Array.isArray(raw.fallback) ? raw.fallback.map(String) : []
  const primaryTags = primaryList.map(addServer).filter(Boolean) as string[]
  const fallbackTags = fallbackList.map(addServer).filter(Boolean) as string[]
  const localTag = 'local-dns'
  const rules: any[] = []
  const usingFakeIp = raw['enhanced-mode'] === 'fake-ip'
  let fakeTag = ''
  if (usingFakeIp) {
    const rangeRaw = String(raw['fake-ip-range'] || '198.18.0.1/16')
    const range = sbNormalizeCidrV4ToNetwork(rangeRaw)
    const fake: any = { type: 'fakeip', tag: 'fake-ip', inet4_range: range }
    if (raw.ipv6 === true) fake.inet6_range = 'fc00::/18'
    servers.push(fake)
    fakeTag = 'fake-ip'
  }
  const primaryFinal = primaryTags[0] || localTag
  const fallbackFinal = fallbackTags[0] || ''

  // ① fake-ip-filter：这些本地/探测域名走真实 DNS，不能分配 Fake IP
  if (usingFakeIp) {
    const filterRaw: string[] = Array.isArray(raw['fake-ip-filter']) ? raw['fake-ip-filter'].map(String) : []
    const fDomains: string[] = [], fSuffixes: string[] = [], fRegex: string[] = []
    for (const item of filterRaw) {
      const p = String(item || '').trim().toLowerCase()
      if (!p) continue
      if (p.startsWith('+.')) fSuffixes.push(p.slice(2))
      else if (p.startsWith('.')) fSuffixes.push(p.slice(1))
      else if (p.startsWith('*.')) fSuffixes.push(p.slice(2))
      else if (p.includes('*')) fRegex.push('^' + p.split('*').map(sbEscapeRegexLiteral).join('[^.]+') + '$')
      else fDomains.push(p)
    }
    const m: any = {}
    if (fDomains.length) m.domain = Array.from(new Set(fDomains))
    if (fSuffixes.length) m.domain_suffix = Array.from(new Set(fSuffixes))
    if (fRegex.length) m.domain_regex = Array.from(new Set(fRegex))
    if (Object.keys(m).length) rules.push({ ...m, server: localTag })
  }

  // ② nameserver-policy：域名/geosite/rule-set 定向 DNS
  const policy = (raw['nameserver-policy'] && typeof raw['nameserver-policy'] === 'object') ? raw['nameserver-policy'] : {}
  for (const [key, val] of Object.entries(policy)) {
    const vals = Array.isArray(val) ? val.map(String) : [String(val)]
    const tag = addServer(vals[0] || '')
    if (!tag) continue
    const k = String(key || '').trim()
    const gm = /^geosite:([^\s,]+)$/i.exec(k)
    if (gm) {
      const gt = ctx ? sbRegisterGeo(ctx, 'geosite', gm[1]) : null
      if (gt) { rules.push({ rule_set: [gt], server: tag }); continue }
      notes.push('nameserver-policy「' + k + '」缺少 sing-box geosite 规则集，未映射')
      continue
    }
    const rm = /^(?:rule-set|ruleset):([A-Za-z0-9_-]+)$/i.exec(k)
    if (rm && ctx) {
      const rt = sbRegisterProvider(ctx, rm[1])
      if (rt) { rules.push({ rule_set: [rt], server: tag }); continue }
      notes.push('nameserver-policy「' + k + '」对应的规则集未映射')
      continue
    }
    const matcher = sbDomainPatternToMatcher(k)
    if (!matcher) { notes.push('nameserver-policy「' + k + '」规则格式未识别，已忽略'); continue }
    rules.push({ ...matcher, server: tag })
  }

  // ③ 解析主 DNS 与 fallback：有 fallback 且随包 geosite-cn 可用时，国内域名走主 DNS，其余走 fallback
  let final = primaryFinal
  if (fallbackFinal && !usingFakeIp) {
    const cnTag = ctx ? sbRegisterGeo(ctx, 'geosite', 'cn') : null
    if (cnTag) {
      rules.push({ rule_set: [cnTag], server: primaryFinal })
      final = fallbackFinal
    } else {
      notes.push('DNS fallback 已映射为服务器列表，但缺少 geosite-cn 规则集，final 仍使用主 DNS')
    }
  } else if (fallbackFinal && usingFakeIp) {
    // fake-ip 模式下 A/AAAA 由 fake-ip 统一应答；真实解析交给各出站/本地解析器
    final = primaryFinal
  }

  // ④ Fake IP：A/AAAA 由 fake-ip 服务器应答（放在最后，前面的本地/策略规则优先）
  if (usingFakeIp && fakeTag) {
    rules.push({ query_type: raw.ipv6 === true ? ['A', 'AAAA'] : ['A'], server: fakeTag })
  }

  const dns: any = { servers, final }
  if (rules.length) dns.rules = rules
  if (usingFakeIp) notes.push('DNS 已映射为 sing-box 1.14 格式：fake-ip ' + servers.find((x: any) => x.tag === 'fake-ip')?.inet4_range + ' + 加密/本地上游')
  else notes.push('DNS 已映射为 sing-box 1.14 格式：' + (primaryList.length ? primaryList.join(' / ') : 'local') + (fallbackList.length ? '，fallback：' + fallbackList.join(' / ') : ''))
  return { dns, notes }
}

function sbSplitLogicalSubrules(payload: string): string[] {
  let p = String(payload || '').trim()
  if (p.startsWith('(') && p.endsWith(')')) p = p.slice(1, -1).trim()
  const out: string[] = []
  let cur = '', depth = 0
  for (const ch of p) {
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = '' } else cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out.map((x) => {
    let t = x.trim()
    if (t.startsWith('(') && t.endsWith(')')) t = t.slice(1, -1).trim()
    return t
  }).filter(Boolean)
}

function parseMihomoMatcher(typeRaw: string, payload: string, ctx?: SbRuleCtx): { matcher?: any; reason?: string } {
  const type = String(typeRaw || '').trim().toUpperCase()
  const val = String(payload || '').trim()
  if (type === 'DOMAIN') return { matcher: { domain: [val.toLowerCase()] } }
  if (type === 'DOMAIN-SUFFIX') return { matcher: { domain_suffix: [val.replace(/^(\+\.|\.)/, '').toLowerCase()] } }
  if (type === 'DOMAIN-KEYWORD') return { matcher: { domain_keyword: [val.toLowerCase()] } }
  if (type === 'DOMAIN-REGEX') {
    try { new RegExp(val) } catch { return { reason: 'DOMAIN-REGEX 正则非法：' + val } }
    return { matcher: { domain_regex: [val] } }
  }
  if (type === 'DOMAIN-WILDCARD') {
    const m = sbDomainPatternToMatcher(val)
    return m ? { matcher: m } : { reason: 'DOMAIN-WILDCARD 格式非法：' + val }
  }
  if (type === 'IP-CIDR' || type === 'IP-CIDR6') {
    if (!/^[0-9a-fA-F:.]+\/\d{1,3}$/.test(val)) return { reason: 'IP-CIDR 格式非法：' + val }
    return { matcher: { ip_cidr: [val] } }
  }
  if (type === 'SRC-IP-CIDR') {
    if (!/^[0-9a-fA-F:.]+\/\d{1,3}$/.test(val)) return { reason: 'SRC-IP-CIDR 格式非法：' + val }
    return { matcher: { source_ip_cidr: [val] } }
  }
  if (type === 'DST-PORT' || type === 'SRC-PORT') {
    const single = /^\d+$/.test(val) && Number(val) >= 0 && Number(val) <= 65535
    const range = /^(\d+)-(\d+)$/.exec(val)
    if (single) return { matcher: type === 'DST-PORT' ? { port: [Number(val)] } : { source_port: [Number(val)] } }
    if (range) return { matcher: type === 'DST-PORT' ? { port_range: [range[1] + ':' + range[2]] } : { source_port_range: [range[1] + ':' + range[2]] } }
    return { reason: type + ' 格式非法：' + val }
  }
  if (type === 'PROCESS-NAME') return { matcher: { process_name: [val] } }
  if (type === 'PROCESS-PATH') return { matcher: { process_path: [val] } }
  if (type === 'NETWORK') {
    const n = val.toLowerCase()
    if (n !== 'tcp' && n !== 'udp') return { reason: 'NETWORK 仅支持 tcp/udp：' + val }
    return { matcher: { network: [n] } }
  }
  if (type === 'IP-VERSION') {
    const v = val.replace(/^ip/i, '')
    if (v !== '4' && v !== '6') return { reason: 'IP-VERSION 格式非法：' + val }
    return { matcher: { ip_version: Number(v) } }
  }
  if (type === 'GEOIP' || type === 'SRC-GEOIP') {
    const code = val.toUpperCase()
    if (code === 'LAN' || code === 'PRIVATE') {
      // 显式列出 RFC1918/ULA/链路本地网段，不包含 127.0.0.0/8 与 ::1（回环由专门规则处理，避免把本机回环代理请求误判直连）
      const lan = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16', 'fc00::/7', 'fe80::/10']
      return { matcher: type === 'SRC-GEOIP' ? { source_ip_cidr: lan } : { ip_cidr: lan } }
    }
    if (type === 'SRC-GEOIP') return { reason: 'SRC-GEOIP 需要对应国家源地址规则集，sing-box 未映射' }
    const tag = ctx ? sbRegisterGeo(ctx, 'geoip', code.toLowerCase()) : null
    if (tag) return { matcher: { rule_set: [tag] } }
    return { reason: 'GEOIP,' + code + ' 缺少随包/本地 sing-box 规则集 geoip-' + code.toLowerCase() + '.srs，未映射' }
  }
  if (type === 'GEOSITE') {
    const tag = ctx ? sbRegisterGeo(ctx, 'geosite', val.toLowerCase()) : null
    if (tag) return { matcher: { rule_set: [tag] } }
    return { reason: 'GEOSITE,' + val + ' 缺少随包/本地 sing-box 规则集 geosite-' + val.toLowerCase() + '.srs，未映射' }
  }
  if (type === 'RULE-SET') {
    const tag = ctx ? sbRegisterProvider(ctx, val) : null
    if (tag) return { matcher: { rule_set: [tag] } }
    const err = ctx?.providerErrors.get(val) || '规则集缓存不存在或未启用'
    return { reason: 'RULE-SET,' + val + ' 未映射：' + err }
  }
  return { reason: '规则类型 ' + type + ' 第一版未映射到 sing-box' }
}

function sbParseLogicalRule(typeRaw: string, payload: string, ctx?: SbRuleCtx): { matcher?: any; reason?: string } {
  const type = String(typeRaw || '').trim().toUpperCase()
  const subs = sbSplitLogicalSubrules(payload)
  if (!subs.length) return { reason: '逻辑规则 ' + type + ' 缺少子规则' }
  const rules: any[] = []
  for (const sub of subs) {
    const toks = splitRuleTokens(sub).map((x) => x.trim())
    const st = (toks[0] || '').toUpperCase()
    if (st === 'AND' || st === 'OR' || st === 'NOT') {
      const nested = sbParseLogicalRule(st, toks[1] || '', ctx)
      if (!nested.matcher) return nested
      rules.push(nested.matcher)
    } else {
      const m = parseMihomoMatcher(st, toks[1] || '', ctx)
      if (!m.matcher) return m
      rules.push(m.matcher)
    }
  }
  const mode = type === 'OR' ? 'or' : 'and'
  const matcher: any = { type: 'logical', mode, rules }
  if (type === 'NOT') {
    if (rules.length !== 1) return { reason: 'NOT 逻辑规则只支持单个子条件' }
    matcher.mode = 'and'
    matcher.invert = true
  }
  return { matcher }
}

function sbMergeHeadlessRules(matchers: any[]): any[] {
  const grouped = new Map<string, any[]>()
  const complex: any[] = []
  for (const m of matchers) {
    if (!m || typeof m !== 'object') continue
    const keys = Object.keys(m)
    if (keys.length === 1 && keys[0] !== 'type' && !keys[0].startsWith('source_') && !keys[0].endsWith('_is_private') && keys[0] !== 'ip_version' && keys[0] !== 'rule_set') {
      const k = keys[0]
      const v = m[k]
      const arr = grouped.get(k) || []
      if (Array.isArray(v)) arr.push(...v); else arr.push(v)
      grouped.set(k, arr)
    } else complex.push(m)
  }
  const rules: any[] = []
  for (const [k, vals] of grouped) {
    const uniq = Array.from(new Set(vals.map((x) => typeof x === 'number' ? x : String(x))))
    if (uniq.length) rules.push({ [k]: uniq })
  }
  rules.push(...complex)
  return rules
}

function sbRegisterProvider(ctx: SbRuleCtx, rawName: string): string | null {
  const name = String(rawName || '').trim()
  if (!name) return null
  if (ctx.providerTags.has(name)) return ctx.providerTags.get(name) || null
  if (ctx.providerErrors.has(name)) return null
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(name)) { ctx.providerErrors.set(name, '规则集名称不合法'); return null }
  const meta = ctx.providerMeta.get(name)
  if (!meta) { ctx.providerErrors.set(name, '未找到已配置的规则集'); return null }
  const file = ctx.userData ? ruleSetPath(ctx.userData, name) : ''
  let text = ''
  try { if (file && fs.existsSync(file)) text = fs.readFileSync(file, 'utf-8') } catch { text = '' }
  if (!text.trim()) {
    ctx.providerErrors.set(name, '本地规则集缓存 ruleset/' + name + '.yaml 不存在，请先在规则集页更新下载')
    return null
  }
  let entries: string[] = []
  try { entries = extractRuleProviderEntries(text) } catch (e: any) {
    ctx.providerErrors.set(name, '规则集解析失败：' + String((e && e.message) || e))
    return null
  }
  const behavior = meta.behavior === 'domain' || meta.behavior === 'ipcidr' ? meta.behavior : 'classical'
  const matchers: any[] = []
  if (behavior === 'domain') {
    const domains: string[] = [], suffixes: string[] = [], regexes: string[] = []
    for (const e of entries) {
      const p = e.trim().toLowerCase()
      if (!p) continue
      if (p.startsWith('+.')) suffixes.push(p.slice(2))
      else if (p.startsWith('.')) suffixes.push(p.slice(1))
      else if (p.startsWith('*.')) suffixes.push(p.slice(2))
      else if (p.includes('*')) regexes.push('^' + p.split('*').map(sbEscapeRegexLiteral).join('[^.]+') + '$')
      else domains.push(p)
    }
    if (domains.length) matchers.push({ domain: Array.from(new Set(domains)) })
    if (suffixes.length) matchers.push({ domain_suffix: Array.from(new Set(suffixes)) })
    if (regexes.length) matchers.push({ domain_regex: Array.from(new Set(regexes)) })
  } else if (behavior === 'ipcidr') {
    const cidrs = entries.filter((e) => /^[0-9a-fA-F:.]+\/\d{1,3}$/.test(e.trim())).map((e) => e.trim())
    if (cidrs.length) matchers.push({ ip_cidr: Array.from(new Set(cidrs)) })
  } else {
    for (const line of entries) {
      const raw = String(line || '').trim()
      if (!raw) continue
      const toks = splitRuleTokens(raw).map((x) => x.trim())
      const t = (toks[0] || '').toUpperCase()
      if (t === 'MATCH' || t === 'FINAL') continue
      if (t === 'AND' || t === 'OR' || t === 'NOT') {
        const lg = sbParseLogicalRule(t, toks[1] || '', ctx)
        if (lg.matcher) matchers.push(lg.matcher)
        continue
      }
      if (toks.length < 2) continue
      const m = parseMihomoMatcher(t, toks[1] || '', ctx)
      if (m.matcher) matchers.push(m.matcher)
    }
  }
  const rules = sbMergeHeadlessRules(matchers)
  if (!rules.length) { ctx.providerErrors.set(name, '规则集无可用条目'); return null }
  const tag = 'rs-' + name
  ctx.ruleSetDefs.push({ type: 'inline', tag, rules })
  ctx.ruleSetTags.add(tag)
  ctx.providerTags.set(name, tag)
  ctx.notes.push('规则集「' + name + '」已转换为 sing-box inline rule_set（' + entries.length + ' 条目，behavior=' + behavior + '）')
  return tag
}

const SB_UTLS_FINGERPRINTS = new Set(['chrome', 'firefox', 'safari', 'ios', 'android', 'edge', '360', 'qq', 'random', 'randomized'])

function sbTlsFromMihomo(p: any, defaultServer: string, force = false): any | null {
  const ro = p['reality-opts']
  const tlsOn = force || p.tls === true || (ro && typeof ro === 'object')
  if (!tlsOn) return null
  const t: any = { enabled: true }
  const sni = String(p.servername || p.sni || p.peer || '').trim()
  if (sni) t.server_name = sni
  else if (defaultServer) t.server_name = defaultServer
  if (p['skip-cert-verify'] === true) t.insecure = true
  if (Array.isArray(p.alpn) && p.alpn.length) t.alpn = p.alpn.map(String)
  const fp = String(p['client-fingerprint'] || '').trim().toLowerCase()
  if (fp && SB_UTLS_FINGERPRINTS.has(fp)) t.utls = { enabled: true, fingerprint: fp }
  if (ro && typeof ro === 'object' && ro['public-key']) {
    const r: any = { enabled: true, public_key: String(ro['public-key']) }
    if (ro['short-id']) r.short_id = String(ro['short-id'])
    t.reality = r
  }
  return t
}

function sbTransportFromMihomo(p: any): { transport?: any; reason?: string } {
  const net = String(p.network || 'tcp').toLowerCase()
  if (!net || net === 'tcp' || net === 'none') return {}
  if (net === 'ws') {
    const wo = p['ws-opts'] || p['ws-opts-legacy'] || {}
    const path = String(wo.path || p['ws-path'] || '/')
    const ho = (wo.headers && typeof wo.headers === 'object') ? wo.headers : (p['ws-headers'] || {})
    const headers: Record<string, string> = {}
    for (const [k, v] of Object.entries(ho)) headers[String(k)] = String(Array.isArray(v) ? v[0] : v)
    if (wo['v2ray-http-upgrade'] === true) {
      const host = headers.Host || headers.host || ''
      return { transport: { type: 'httpupgrade', path, ...(host ? { host } : {}) } }
    }
    const t: any = { type: 'ws', path }
    if (Object.keys(headers).length) t.headers = headers
    if (Number(wo['max-early-data']) > 0) {
      t.max_early_data = Number(wo['max-early-data'])
      if (wo['early-data-header-name']) t.early_data_header_name = String(wo['early-data-header-name'])
    }
    return { transport: t }
  }
  if (net === 'grpc') {
    const go = p['grpc-opts'] || {}
    return { transport: { type: 'grpc', service_name: String(go['grpc-service-name'] || '') } }
  }
  if (net === 'h2' || net === 'http') {
    const o = net === 'h2' ? (p['h2-opts'] || {}) : (p['http-opts'] || {})
    const hosts = Array.isArray(o.host) ? o.host.map(String) : (o.host ? [String(o.host)] : [])
    const path = Array.isArray(o.path) ? String(o.path[0] || '/') : String(o.path || '/')
    const t: any = { type: 'http', path }
    if (hosts.length) t.host = hosts
    if (net === 'http' && o.headers && typeof o.headers === 'object') {
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries(o.headers)) headers[String(k)] = Array.isArray(v) ? v.map(String).join(',') : String(v)
      if (Object.keys(headers).length) t.headers = headers
    }
    return { transport: t }
  }
  return { reason: '传输层 ' + net + ' 第一版未映射' }
}

function sbMuxFromMihomo(p: any): any | null {
  const sm = p.smux
  if (!sm || sm.enable !== true) return null
  const m: any = { enabled: true, protocol: 'smux' }
  if (Number(sm['max-connections']) > 0) m.max_connections = Math.round(Number(sm['max-connections']))
  if (Number(sm['min-streams']) > 0) m.min_streams = Math.round(Number(sm['min-streams']))
  if (sm.padding === true) m.padding = true
  return m
}

/** 把一条 mihomo 节点（已 normalizeCipher 的 YAML 形态）转成 sing-box 出站；不支持时返回原因（绝不假装支持） */
export function mihomoProxyToSingboxOutbound(p: any, detour?: string): { outbound?: any; endpoint?: any; reason?: string } {
  const tag = String(p && p.name || '').trim()
  const type = String(p && p.type || '').toLowerCase()
  if (type === 'zerotier') return { reason: 'ZeroTier 仅支持 mihomo 内核（sing-box 无对应出站）' }
  if (type === 'mieru') return { reason: 'Mieru 仅支持 mihomo 内核（sing-box 无对应出站）' }
  if (type === 'tailscale') return { reason: 'Tailscale 仅支持 mihomo 内核（sing-box 无对应出站）' }
  if (type === 'amneziawg' || type === 'awg') return { reason: 'AmneziaWG 仅支持 mihomo 内核（sing-box 无对应出站）' }
  const server = String(p && p.server || '').trim()
  const port = Number(p && p.port)
  if (!tag || !server || !Number.isFinite(port) || port <= 0 || port > 65535) return { reason: '节点缺少名称/服务器/端口' }
  const base: any = { tag, server, server_port: Math.round(port) }
  if (detour) base.detour = detour
  if (type === 'ss') {
    if (!p.cipher || !p.password) return { reason: 'shadowsocks 缺少加密方式或密码' }
    const ob: any = { type: 'shadowsocks', ...base, method: String(p.cipher), password: String(p.password) }
    if (p.plugin) {
      const pn = String(p.plugin).toLowerCase()
      const po = (p['plugin-opts'] && typeof p['plugin-opts'] === 'object') ? p['plugin-opts'] : {}
      if (pn === 'obfs' || pn === 'obfs-local' || pn === 'simple-obfs') {
        const mode = String(po.mode || 'http').toLowerCase()
        if (mode !== 'http' && mode !== 'tls') return { reason: 'shadowsocks obfs 模式 ' + mode + ' 未映射' }
        ob.plugin = 'obfs-local'
        ob.plugin_opts = 'obfs=' + mode + (po.host ? ';obfs-host=' + String(po.host) : '')
      } else if (pn === 'v2ray-plugin') {
        const mode = String(po.mode || 'websocket').toLowerCase()
        if (mode !== 'websocket' && mode !== 'websocket-legacy') return { reason: 'shadowsocks v2ray-plugin 模式 ' + mode + ' 未映射' }
        const opts: string[] = ['mode=websocket']
        if (po.tls === true) opts.push('tls')
        if (po.host) opts.push('host=' + String(Array.isArray(po.host) ? po.host[0] : po.host))
        if (po.path) opts.push('path=' + String(po.path))
        if (po.mux === false) opts.push('mux=0')
        ob.plugin = 'v2ray-plugin'
        ob.plugin_opts = opts.join(';')
      } else {
        return { reason: 'shadowsocks 插件 ' + p.plugin + ' 未映射' }
      }
    }
    return { outbound: ob }
  }
  if (type === 'vmess') {
    if (!p.uuid) return { reason: 'vmess 缺少 uuid' }
    const tr = sbTransportFromMihomo(p); if (tr.reason) return { reason: tr.reason }
    const ob: any = { type: 'vmess', ...base, uuid: String(p.uuid), security: String(p.cipher || 'auto'), alter_id: Number(p.alterId ?? p.alter_id ?? 0) || 0 }
    const tls = sbTlsFromMihomo(p, server); if (tls) ob.tls = tls
    if (tr.transport) ob.transport = tr.transport
    const mx = sbMuxFromMihomo(p); if (mx) ob.multiplex = mx
    return { outbound: ob }
  }
  if (type === 'vless') {
    if (!p.uuid) return { reason: 'vless 缺少 uuid' }
    const tr = sbTransportFromMihomo(p); if (tr.reason) return { reason: tr.reason }
    const ob: any = { type: 'vless', ...base, uuid: String(p.uuid) }
    // sing-box 严格校验 flow 白名单：部分订阅在 mihomo 下写 xtls-rprx-vision-udp443 等变体，sing-box 会 FATAL 拒绝启动；
    // 对含 vision 的非标 flow 统一规整为标准 xtls-rprx-vision（或按规范丢弃非 vision 值），保证 sing-box 配置合法可切。
    if (p.flow) {
      const f = String(p.flow).trim().toLowerCase()
      if (f === 'xtls-rprx-vision') ob.flow = 'xtls-rprx-vision'
      else if (f.startsWith('xtls-rprx-vision')) ob.flow = 'xtls-rprx-vision'
    }
    const tls = sbTlsFromMihomo(p, server); if (tls) ob.tls = tls
    if (tr.transport) ob.transport = tr.transport
    const mx = sbMuxFromMihomo(p); if (mx) ob.multiplex = mx
    return { outbound: ob }
  }
  if (type === 'trojan') {
    if (!p.password) return { reason: 'trojan 缺少密码' }
    const tr = sbTransportFromMihomo(p); if (tr.reason) return { reason: tr.reason }
    const ob: any = { type: 'trojan', ...base, password: String(p.password), tls: sbTlsFromMihomo(p, server, true) }
    if (tr.transport) ob.transport = tr.transport
    const mx = sbMuxFromMihomo(p); if (mx) ob.multiplex = mx
    return { outbound: ob }
  }
  if (type === 'hysteria2') {
    if (!p.password) return { reason: 'hysteria2 缺少密码' }
    const ob: any = { type: 'hysteria2', ...base, password: String(p.password), tls: sbTlsFromMihomo(p, server, true) }
    if (p.obfs) ob.obfs = { type: String(p.obfs), password: String(p['obfs-password'] || '') }
    if (p.ports) {
      const sp = sbPortRangesToSingbox(p.ports)
      if (sp.length) { ob.server_ports = sp; delete ob.server_port }
    }
    if (p['hop-interval']) {
      const sec = sbDurationToSeconds(p['hop-interval'])
      if (sec > 0) ob.hop_interval = sec + 's'
    }
    if (p.up) ob.up_mbps = sbMbpsNumber(p.up)
    if (p.down) ob.down_mbps = sbMbpsNumber(p.down)
    return { outbound: ob }
  }
  if (type === 'hysteria') {
    if (!p['auth-str']) return { reason: 'hysteria 缺少 auth-str' }
    const ob: any = { type: 'hysteria', ...base, auth_str: String(p['auth-str']), tls: sbTlsFromMihomo(p, server, true) }
    if (p.obfs) ob.obfs = String(p.obfs)
    if (p.ports) {
      const sp = sbPortRangesToSingbox(p.ports)
      if (sp.length) { ob.server_ports = sp; delete ob.server_port }
    }
    if (p['hop-interval']) {
      const sec = sbDurationToSeconds(p['hop-interval'])
      if (sec > 0) ob.hop_interval = sec + 's'
    }
    const up = sbMbpsNumber(p.up), down = sbMbpsNumber(p.down)
    ob.up_mbps = up > 0 ? up : 10
    ob.down_mbps = down > 0 ? down : 50
    return { outbound: ob }
  }
  if (type === 'tuic') {
    if (!p.uuid || (!p.password && !p.token)) return { reason: 'tuic 缺少 uuid 或密码' }
    const tls = sbTlsFromMihomo(p, server, true)
    if (p['disable-sni'] === true && tls) tls.disable_sni = true
    const ob: any = { type: 'tuic', ...base, uuid: String(p.uuid), password: String(p.password || p.token || ''), tls }
    const cc = String(p['congestion-controller'] || 'cubic').toLowerCase()
    if (cc === 'cubic' || cc === 'new_reno' || cc === 'bbr') ob.congestion_control = cc
    if (p['udp-over-stream'] === true) ob.udp_over_stream = true
    else {
      const um = String(p['udp-relay-mode'] || 'native').toLowerCase()
      ob.udp_relay_mode = um === 'quic' ? 'quic' : 'native'
    }
    if (p['reduce-rtt'] === true) ob.zero_rtt_handshake = true
    if (p['heartbeat-interval']) {
      const sec = sbDurationToSeconds(p['heartbeat-interval'])
      if (sec > 0) ob.heartbeat = sec + 's'
    }
    return { outbound: ob }
  }
  if (type === 'anytls') {
    if (!p.password) return { reason: 'anytls 缺少密码' }
    const ob: any = { type: 'anytls', ...base, password: String(p.password), tls: sbTlsFromMihomo(p, server, true) }
    return { outbound: ob }
  }
  if (type === 'snell') {
    if (!p.psk) return { reason: 'snell 缺少 psk' }
    let ver = Number(p.version) > 0 ? Math.round(Number(p.version)) : 4
    if (ver === 5) ver = 4
    if (ver !== 4 && ver !== 6) return { reason: 'snell 版本 v' + ver + ' 未映射（sing-box 支持 v4/v6）' }
    const ob: any = { type: 'snell', ...base, version: ver, psk: String(p.psk) }
    if (ver === 4) {
      const oo = (p['obfs-opts'] && typeof p['obfs-opts'] === 'object') ? p['obfs-opts'] : {}
      const mode = String(oo.mode || '').toLowerCase()
      if (mode === 'http') {
        ob.obfs_mode = 'http'
        if (oo.host) ob.obfs_host = String(oo.host)
      }
    }
    return { outbound: ob }
  }
  if (type === 'zerotier') return { reason: 'ZeroTier 仅支持 mihomo 内核（sing-box 无对应出站）' }
  if (type === 'mieru') return { reason: 'Mieru 仅支持 mihomo 内核（sing-box 无对应出站）' }
  if (type === 'tailscale') return { reason: 'Tailscale 仅支持 mihomo 内核（sing-box 无对应出站）' }
  if (type === 'amneziawg' || type === 'awg') return { reason: 'AmneziaWG 仅支持 mihomo 内核（sing-box 无对应出站）' }
  if (type === 'wireguard') {
    if (p['amnezia-wg-option'] && typeof p['amnezia-wg-option'] === 'object') return { reason: 'AmneziaWG 仅支持 mihomo 内核（sing-box 无对应出站）' }
    if (!p['private-key'] || !p['public-key']) return { reason: 'wireguard 缺少密钥' }
    const addr = [p.ip, p.ipv6].filter((x) => x !== undefined && x !== null && String(x).trim() !== '').map(String)
    if (!addr.length) return { reason: 'wireguard 缺少本地地址' }
    const peer: any = { address: server, port: Math.round(port), public_key: String(p['public-key']), allowed_ips: ['0.0.0.0/0', '::/0'] }
    if (p['pre-shared-key']) peer.pre_shared_key = String(p['pre-shared-key'])
    const ep: any = { type: 'wireguard', tag, address: addr, private_key: String(p['private-key']), peers: [peer] }
    if (Number(p.mtu) > 0) ep.mtu = Math.round(Number(p.mtu))
    if (detour) ep.detour = detour
    return { endpoint: ep }
  }
  if (type === 'socks5' || type === 'socks') {
    const ob: any = { type: 'socks', ...base, version: '5' }
    if (p.username) ob.username = String(p.username)
    if (p.password) ob.password = String(p.password)
    const tls = sbTlsFromMihomo(p, server); if (tls) ob.tls = tls
    return { outbound: ob }
  }
  if (type === 'http') {
    const ob: any = { type: 'http', ...base }
    if (p.username) ob.username = String(p.username)
    if (p.password) ob.password = String(p.password)
    const tls = sbTlsFromMihomo(p, server); if (tls) ob.tls = tls
    return { outbound: ob }
  }
  return { reason: '协议 ' + (type || 'unknown') + ' 未映射到 sing-box 出站（sing-box 不支持该协议或字段）' }
}

function sbResolvePolicy(raw: string, validTags: Set<string>): string | null {
  const p = String(raw || '').trim()
  if (!p) return null
  const up = p.toUpperCase()
  if (up === 'DIRECT') return 'direct'
  if (up === 'REJECT' || up === 'REJECT-DROP') return 'REJECT'
  if (validTags.has(p)) return p
  for (const t of validTags) if (t.toLowerCase() === p.toLowerCase()) return t
  return null
}

/** 把一条 mihomo 规则转成 sing-box route 规则；不支持的规则类型返回明确原因（由调用方计入 report） */
export function mihomoRuleToSingbox(line: string, validTags: Set<string>, ctx?: SbRuleCtx): { rule?: any; final?: string; reason?: string } {
  const raw = String(line || '').trim()
  if (!raw) return { reason: '空规则' }
  const toks = splitRuleTokens(raw).map((x) => x.trim())
  const type = (toks[0] || '').toUpperCase()
  if (type === 'MATCH' || type === 'FINAL') {
    const target = sbResolvePolicy(toks[1] || '', validTags)
    if (!target) return { reason: '兜底策略不存在：' + (toks[1] || '空') }
    return { final: target }
  }
  if (toks.length < 3) return { reason: '规则格式不完整' }
  let pIdx = toks.length - 1
  if (toks[pIdx].toLowerCase() === 'no-resolve') pIdx--
  const payload = (toks[1] || '').trim()
  const policyRaw = (toks[pIdx] || '').trim()
  const target = sbResolvePolicy(policyRaw, validTags)
  if (!target) return { reason: '策略不存在：' + (policyRaw || '空') }
  if (type === 'AND' || type === 'OR' || type === 'NOT') {
    const lg = sbParseLogicalRule(type, payload, ctx)
    if (!lg.matcher) return { reason: lg.reason || ('逻辑规则 ' + type + ' 未映射') }
    return { rule: { ...lg.matcher, outbound: target } }
  }
  const m = parseMihomoMatcher(type, payload, ctx)
  if (!m.matcher) return { reason: m.reason || ('规则类型 ' + type + ' 未映射') }
  return { rule: { ...m.matcher, outbound: target } }
}

/** 把 sing-box 配置的 route.rules 还原成 mihomo 风格规则行（供「测试规则」本地匹配复用） */
export function singboxRulesToMihomoLines(doc: any): string[] {
  const targetOf = (t: any): string => {
    const s = String(t || '')
    if (s === 'direct') return 'DIRECT'
    if (s === 'REJECT') return 'REJECT'
    return s
  }
  const matcherLines = (r: any, policy: string, noPolicy = false): string[] => {
    if (!r || typeof r !== 'object') return []
    const out: string[] = []
    const push = (type: string, payload: string) => out.push(noPolicy ? type + ',' + payload : type + ',' + payload + ',' + policy)
    if (r.type === 'logical' && Array.isArray(r.rules)) {
      const mode = r.invert ? 'NOT' : (String(r.mode || 'and').toLowerCase() === 'or' ? 'OR' : 'AND')
      const subs: string[] = []
      for (const sub of r.rules) {
        const sl = matcherLines(sub, '', true)
        for (const x of sl) subs.push('(' + x + ')')
      }
      if (subs.length) push(mode, '(' + subs.join(',') + ')')
      return out
    }
    if (r.domain) for (const v of (Array.isArray(r.domain) ? r.domain : [r.domain])) push('DOMAIN', String(v))
    if (r.domain_suffix) for (const v of (Array.isArray(r.domain_suffix) ? r.domain_suffix : [r.domain_suffix])) push('DOMAIN-SUFFIX', String(v))
    if (r.domain_keyword) for (const v of (Array.isArray(r.domain_keyword) ? r.domain_keyword : [r.domain_keyword])) push('DOMAIN-KEYWORD', String(v))
    if (r.domain_regex) for (const v of (Array.isArray(r.domain_regex) ? r.domain_regex : [r.domain_regex])) push('DOMAIN-REGEX', String(v))
    if (r.ip_cidr) for (const v of (Array.isArray(r.ip_cidr) ? r.ip_cidr : [r.ip_cidr])) push('IP-CIDR', String(v))
    if (r.source_ip_cidr) for (const v of (Array.isArray(r.source_ip_cidr) ? r.source_ip_cidr : [r.source_ip_cidr])) push('SRC-IP-CIDR', String(v))
    if (r.port) for (const v of (Array.isArray(r.port) ? r.port : [r.port])) push('DST-PORT', String(v))
    if (r.port_range) for (const v of (Array.isArray(r.port_range) ? r.port_range : [r.port_range])) push('DST-PORT', String(v).replace(':', '-'))
    if (r.source_port) for (const v of (Array.isArray(r.source_port) ? r.source_port : [r.source_port])) push('SRC-PORT', String(v))
    if (r.process_name) for (const v of (Array.isArray(r.process_name) ? r.process_name : [r.process_name])) push('PROCESS-NAME', String(v))
    if (r.process_path) for (const v of (Array.isArray(r.process_path) ? r.process_path : [r.process_path])) push('PROCESS-PATH', String(v))
    if (r.network) for (const v of (Array.isArray(r.network) ? r.network : [r.network])) push('NETWORK', String(v))
    if (r.ip_version) push('IP-VERSION', 'IP' + String(r.ip_version))
    if (r.ip_is_private === true) push('GEOIP', 'LAN')
    if (r.source_ip_is_private === true) push('SRC-GEOIP', 'LAN')
    if (r.rule_set) {
      for (const tag of (Array.isArray(r.rule_set) ? r.rule_set : [r.rule_set])) {
        const t = String(tag || '')
        if (t.startsWith('geosite-')) push('GEOSITE', t.slice(8))
        else if (t.startsWith('geoip-')) push('GEOIP', t.slice(6).toUpperCase())
        else if (t.startsWith('rs-')) push('RULE-SET', t.slice(3))
      }
    }
    return out
  }
  const lines: string[] = []
  for (const r of (Array.isArray(doc && doc.route && doc.route.rules) ? doc.route.rules : [])) {
    if (!r || typeof r !== 'object') continue
    if (r.action === 'sniff' || r.action === 'hijack-dns') continue
    const policy = r.action === 'reject' ? 'REJECT' : (typeof r.outbound === 'string' ? targetOf(r.outbound) : '')
    if (!policy) continue
    lines.push(...matcherLines(r, policy))
  }
  const fin = doc && doc.route && doc.route.final
  if (fin) lines.push('MATCH,' + targetOf(fin))
  return lines
}

/** 生成 sing-box JSON 配置（不修改 buildConfig / config.yaml 的任何行为） */
export function buildSingboxConfig(allProxies: any[], subRules: string[], settings: any, importedGroups: any[] = [], opts: SingboxBuildOptions = {}): SingboxBuildResult {
  const report: SingboxBuildReport = { mode: 'rule', proxyCount: 0, outboundCount: 0, ruleCount: 0, final: 'direct', unsupportedProxies: [], unsupportedRules: [], notes: [] }
  const sbCtx = createSbRuleCtx(settings, opts)
  const autoRename = settings.autoRename !== false
  const valid = (allProxies || []).filter(isValidProxy)
  const seen = new Map<string, number>()
  const subNames: Record<string, string[]> = {}
  // 与前缀一致：深拷贝 + 归一 + 重名改名，避免改动调用方数据、保证重复生成结果稳定
  const proxies = valid.map((raw) => JSON.parse(JSON.stringify(normalizeCipher(raw)))).map((p) => {
    const sid = p.__subId
    let out = p
    const n = seen.get(p.name)
    if (n !== undefined) {
      seen.set(p.name, n + 1)
      if (autoRename) out = { ...p, name: p.name + '-' + (n + 1) }
    } else seen.set(p.name, 0)
    if (sid) (subNames[sid] || (subNames[sid] = [])).push(out.name)
    delete out.__subId
    return out
  })
  // 代理通过/代理链
  const chains: Record<string, string> = (settings.proxyChains && typeof settings.proxyChains === 'object') ? settings.proxyChains : {}
  for (const p of proxies) {
    const via = chains[p.name]
    if (via && via !== p.name) p['dialer-proxy'] = via
  }
  // v1.2.0 全局 TLS/Reality 指纹：sing-box 在节点未指定 client-fingerprint 时回填
  const sbGlobalFingerprint = normalizeTlsFingerprint(settings.tlsFingerprint)
  if (sbGlobalFingerprint) {
    for (const p of proxies) {
      if (!p['client-fingerprint']) p['client-fingerprint'] = sbGlobalFingerprint
    }
  }
  // 前置代理：转成独立 socks/http 出站，其余节点通过 detour 指向它
  const fp = settings.frontProxy
  let frontOutbound: any = null
  let frontTag = ''
  if (fp && fp.enable && fp.server && Number(fp.port) > 0) {
    frontTag = '⛓ 前置代理'
    const ftype = fp.type === 'http' ? 'http' : 'socks'
    frontOutbound = { type: ftype, tag: frontTag, server: String(fp.server).trim(), server_port: Math.round(Number(fp.port)) }
    if (ftype === 'socks') frontOutbound.version = '5'
    if (fp.username) frontOutbound.username = String(fp.username)
    if (fp.password) frontOutbound.password = String(fp.password)
    for (const p of proxies) p['dialer-proxy'] = frontTag
    report.notes.push('前置代理已映射为 sing-box detour 出站（' + ftype + '）')
  }
  const nodeOutbounds: any[] = []
  const nodeEndpoints: any[] = []
  const nodeNames: string[] = []
  const nodeNameSet = new Set<string>()
  // 两阶段映射：先确定真正能生成出站的节点，再校验 detour 目标。
  // 旧实现在生成单个节点时只检查目标名在 proxies 里存在：若目标是 ssr/tailscale 等 sing-box 不支持的协议，
  // 目标不会生成出站却仍被写成 detour，sing-box 预校验失败导致整个内核起不来。
  const mapped: Array<{ p: any; res: { outbound?: any; endpoint?: any; reason?: string }; ob: any }> = []
  const mappedTags = new Set<string>()
  for (const p of proxies) {
    const res = mihomoProxyToSingboxOutbound(p)
    const ob = res.outbound || res.endpoint
    if (!ob) {
      report.unsupportedProxies.push({ name: String(p.name || ''), type: String(p.type || ''), reason: res.reason || '未映射' })
      continue
    }
    mapped.push({ p, res, ob })
    mappedTags.add(String(ob.tag || ''))
  }
  const outboundByTag = new Map<string, any>()
  for (const item of mapped) outboundByTag.set(String(item.ob.tag || ''), item.ob)
  for (const { p, res } of mapped) {
    const ob = res.outbound || res.endpoint
    let detour: string | undefined
    const via = String(p['dialer-proxy'] || '').trim()
    if (via) {
      if (via === frontTag) detour = frontTag
      else if (via === String(p.name || '')) detour = undefined
      else if (mappedTags.has(via)) detour = via
      else report.notes.push('节点「' + p.name + '」的代理链目标「' + via + '」不存在或不被 sing-box 支持，已忽略 detour')
    }
    if (detour) ob.detour = detour
  }
  // 代理链不得成环（A→B→A 会被内核拒绝）；按确定性顺序断开环上最后一条边。
  const detourNext = new Map<string, string>()
  for (const { ob } of mapped) {
    if (ob.detour && ob.detour !== frontTag) detourNext.set(String(ob.tag), String(ob.detour))
  }
  const chainState = new Map<string, number>()
  for (const start of detourNext.keys()) {
    if (chainState.get(start) === 2) continue
    const path: string[] = []
    let cur: string | undefined = start
    while (cur !== undefined && detourNext.has(cur) && !chainState.get(cur)) {
      chainState.set(cur, 1)
      path.push(cur)
      cur = detourNext.get(cur)
    }
    if (cur !== undefined && chainState.get(cur) === 1) {
      const last = path[path.length - 1]
      const owner = outboundByTag.get(last)
      if (owner) delete owner.detour
    }
    for (const n of path) chainState.set(n, 2)
  }
  for (const { res, ob } of mapped) {
    if (res.endpoint) nodeEndpoints.push(ob)
    else nodeOutbounds.push(ob)
    nodeNames.push(ob.tag)
    nodeNameSet.add(ob.tag)
  }
  report.proxyCount = nodeNames.length

  const testUrl = settings.delayTestUrl || DEFAULT_DELAY_TEST_URL
  const testInterval = Number(settings.delayTestInterval) > 0 ? Math.round(Number(settings.delayTestInterval)) : 300
  const intervalStr = testInterval + 's'
  const rawTolerance = Number.isFinite(Number(settings.delayTestTolerance)) ? Number(settings.delayTestTolerance) : 50
  const testTolerance = settings.gentlePolicy === false ? 0 : rawTolerance
  const smartPick = !!(settings.smartPickGroup || settings.smartPickCross)
  const pinnedRaw = typeof (settings as any).pinnedNode === 'string' ? String((settings as any).pinnedNode).trim() : ''
  const pinnedName = pinnedRaw && nodeNames.includes(pinnedRaw) ? pinnedRaw : ''
  const manualPin = !!pinnedName
  const simpleMode = !!settings.simpleMode && !smartPick && !manualPin
  const builtinNames = new Set(['PROXY', 'AUTO'])
  const reserved = new Set<string>([...builtinNames, 'direct', 'REJECT', ...nodeNameSet])
  const groupOutbounds: any[] = []
  const groupNames: string[] = []
  const userGroups = Array.isArray(settings.groups) ? settings.groups : []
  const customNames: string[] = []
  for (const g of userGroups) {
    if (!g || !g.name || reserved.has(g.name)) continue
    let scope: string[] = nodeNames
    if (g.subId && subNames[g.subId] && subNames[g.subId].length) {
      const inSub = subNames[g.subId].filter((n) => nodeNameSet.has(n))
      if (inSub.length) scope = inSub
    }
    let members: string[] = Array.isArray(g.members) && g.members.length ? g.members.filter((m: string) => nodeNameSet.has(m) || groupNames.includes(m)) : scope
    if (typeof g.regex === 'string' && g.regex.trim()) {
      try { const re = new RegExp(g.regex.trim()); members = members.filter((m) => re.test(m)) } catch { /* 非法正则忽略 */ }
    }
    if (!members.length) members = (Array.isArray(g.regex) || g.subId) && scope.length ? scope : nodeNames
    if (!members.length) continue
    const isAuto = g.type === 'url-test' || g.type === 'fallback' || g.type === 'load-balance'
    const ob: any = isAuto
      ? { type: 'urltest', tag: g.name, outbounds: Array.from(new Set(members)), url: g.url || testUrl, interval: (Number(g.interval) > 0 ? Math.round(Number(g.interval)) : testInterval) + 's', tolerance: settings.gentlePolicy === false ? 0 : (typeof g.tolerance === 'number' ? g.tolerance : testTolerance) }
      : { type: 'selector', tag: g.name, outbounds: Array.from(new Set(members)) }
    if (isAuto && g.type !== 'url-test') report.notes.push('分组「' + g.name + '」在 mihomo 为 ' + g.type + '，sing-box 第一版按 urltest 实现')
    groupOutbounds.push(ob)
    groupNames.push(g.name)
    customNames.push(g.name)
    reserved.add(g.name)
  }
  // 订阅自带策略组（两遍收集名称，允许前向引用）
  const incoming: any[] = []
  const incomingNames = new Set<string>()
  for (const g of importedGroups || []) {
    if (!g || !g.name) continue
    const nm = String(g.name)
    if (reserved.has(nm) || incomingNames.has(nm)) continue
    incoming.push(g)
    incomingNames.add(nm)
  }
  const extraNames: string[] = []
  for (const g of incoming) {
    // 成员既可以是节点，也可以是策略组（保留名/组名冲突只针对「组名」，节点名本身可作成员）
    const candidates = new Set<string>([...nodeNameSet, ...customNames, ...extraNames, ...incomingNames, 'PROXY', 'AUTO'])
    const members = Array.from(new Set((g.proxies || []).filter((m: string) => candidates.has(m) && m !== g.name)))
    if (!members.length) continue
    const t = String(g.type || 'selector').toLowerCase()
    const isAuto = t === 'urltest' || t === 'url-test' || t === 'fallback' || t === 'load-balance'
    const ob: any = isAuto
      ? { type: 'urltest', tag: g.name, outbounds: members, url: g.url || testUrl, interval: (Number(g.interval) > 0 ? Math.round(Number(g.interval)) : testInterval) + 's', tolerance: testTolerance }
      : { type: 'selector', tag: g.name, outbounds: members }
    groupOutbounds.push(ob)
    extraNames.push(g.name)
    reserved.add(g.name)
  }

  const outbounds: any[] = []
  let finalFallback = 'direct'
  if (nodeNames.length) {
    if (simpleMode) {
      groupOutbounds.unshift({ type: 'urltest', tag: 'PROXY', outbounds: nodeNames.slice(), url: testUrl, interval: intervalStr, tolerance: testTolerance })
      finalFallback = 'PROXY'
    } else {
      const members = Array.from(new Set(['AUTO', ...customNames, ...extraNames, ...nodeNames]))
      // 固定节点：把已锁定节点放到 selector 首位，内核启动时默认选中它；运行时仍会再次 PUT 锁定
      if (pinnedName) {
        const pi = members.indexOf(pinnedName)
        if (pi > 0) { members.splice(pi, 1); members.unshift(pinnedName) }
      }
      groupOutbounds.unshift(
        { type: 'selector', tag: 'PROXY', outbounds: members },
        { type: 'urltest', tag: 'AUTO', outbounds: nodeNames.slice(), url: testUrl, interval: intervalStr, tolerance: testTolerance }
      )
      finalFallback = 'PROXY'
      if (settings.enableFallback) report.notes.push('mihomo 的 AUTO fallback 组在 sing-box 第一版按 urltest 实现')
    }
  }
  outbounds.push(...groupOutbounds, ...nodeOutbounds)
  if (frontOutbound) outbounds.push(frontOutbound)
  outbounds.push({ type: 'direct', tag: 'direct' })
  outbounds.push({ type: 'block', tag: 'REJECT' })
  const validTags = new Set<string>(['direct', 'REJECT', ...groupNames, ...extraNames, ...nodeNames, ...(nodeNames.length ? ['PROXY', 'AUTO'] : [])])
  if (frontOutbound) validTags.add(frontTag)

  const routeCompat = settings.routeCompat !== false
  const compatRule = (r: string): string => routeCompat ? String(r || '').replace(/^\s*FINAL\s*,/i, 'MATCH,') : r
  const isMatchRule = (r: string): boolean => (/^MATCH\s*,/i).test((r || '').trim())
  const scene = Array.isArray(settings.scenes) ? settings.scenes.find((x: any) => x.id === settings.currentScene) : null
  const sceneAll = scene && Array.isArray(scene.rules) ? scene.rules.filter(Boolean).map(compatRule) : []
  const sceneMatch = sceneAll.find(isMatchRule) || ''
  const sceneBody = sceneAll.filter((r: string) => !isMatchRule(r))
  const userRules = Array.isArray(settings.customRules) ? settings.customRules.filter(Boolean).map(compatRule) : []
  const modRules = moduleRules(Array.isArray(settings.modules) ? settings.modules : [])
  const allUserRules = [...modRules, ...userRules]
  const stunRules = settings.disableStun ? ['DST-PORT,3478,REJECT', 'DST-PORT,5349,REJECT', 'DST-PORT,19302,REJECT', 'DST-PORT,19303,REJECT'] : []
  const splitUser = splitRulesForMihomo(allUserRules)
  if (splitUser.mitm.length) report.notes.push('有 ' + splitUser.mitm.length + ' 条 MITM 规则（USER-AGENT/URL-REGEX 等）由应用侧 MITM 层处理，不写入 sing-box 内核配置')
  const nativeUserRules = [...stunRules, ...splitUser.native]
  const activeProviders = (Array.isArray(settings.ruleProviders) ? settings.ruleProviders : []).filter((r: any) => r && r.enabled && r.name && r.url)
  const ruleSetRules = activeProviders.map((r: any) => 'RULE-SET,' + r.name + ',' + (r.target || 'PROXY'))
  const ordered = [...nativeUserRules, ...ruleSetRules, ...sceneBody]
  const explicitMatch = ordered.find(isMatchRule) || ''
  const nativeMod = splitRulesForMihomo(modRules).native
  const orderedNoMatch = ordered.filter((r) => !isMatchRule(r))
  const modPart = nativeMod.filter((r) => orderedNoMatch.includes(r))
  const restPart = orderedNoMatch.filter((r) => !nativeMod.includes(r))
  const custom = Array.from(new Set([
    ...stunRules,
    ...modPart,
    ...LAN_DIRECT_RULES,
    ...DIRECT_SERVICE_RULES,
    ...restPart.filter((r) => r !== 'GEOIP,CN,DIRECT' && r !== 'GEOIP,CN,DIRECT,no-resolve'),
    ...SMART_DIRECT_RULES
  ]))
  let rawRules: string[] = []
  if (!nodeNames.length) {
    rawRules = applyPolicyReplacements([...custom, 'MATCH,DIRECT'], settings.policyReplacements, ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE'])
  } else {
    const allowedPolicies = new Set<string>(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'PROXY', 'AUTO', ...groupNames, ...extraNames])
    const ruleOk = (r: string): boolean => String(r).split(',').map((x) => x.trim()).some((t) => allowedPolicies.has(t))
    const activeProviderNames = new Set(activeProviders.map((r: any) => String(r.name)))
    const hasMissingRuleSet = (r: string): boolean => {
      const refs = Array.from(String(r || '').matchAll(/RULE-SET\s*,\s*([^,()\s]+)/gi)).map((m) => m[1])
      return refs.some((n) => !activeProviderNames.has(n))
    }
    const subNativeRaw = splitRulesForMihomo(subRules || []).native.filter(ruleOk).filter((r) => !hasMissingRuleSet(r))
    const subMatch = subNativeRaw.find(isMatchRule) || ''
    const subNative = Array.from(new Set(subNativeRaw.filter((r) => !isMatchRule(r) && r !== 'GEOIP,CN,DIRECT' && r !== 'GEOIP,CN,DIRECT,no-resolve')))
    const smartProxy = SMART_PROXY_RULES.filter((r) => !custom.includes(r) && !subNative.includes(r))
    const finalMatch = routeCompat
      ? (sceneMatch || explicitMatch || subMatch || 'MATCH,PROXY')
      : (sceneMatch || explicitMatch || subMatch || 'MATCH,DIRECT')
    rawRules = Array.from(new Set([...custom, ...subNative, ...smartProxy, 'GEOIP,CN,DIRECT', finalMatch]))
    rawRules = applyPolicyReplacements(rawRules, settings.policyReplacements, new Set([...allowedPolicies, ...nodeNames]))
  }

  const mode = settings.mode === 'global' || settings.mode === 'direct' ? settings.mode : 'rule'
  report.mode = mode
  const sbRules: any[] = []
  let final = finalFallback
  if (mode === 'direct') {
    final = 'direct'
  } else if (mode === 'global') {
    final = nodeNames.length ? (validTags.has('PROXY') ? 'PROXY' : nodeNames[0]) : 'direct'
  } else {
    let finalSet = false
    for (const line of rawRules) {
      const mapped = mihomoRuleToSingbox(line, validTags, sbCtx)
      if (mapped.rule) {
        if (finalSet) { report.unsupportedRules.push({ rule: line, reason: '兜底规则之后的规则不会命中，已忽略' }); continue }
        sbRules.push(mapped.rule)
      } else if (mapped.final) {
        if (!finalSet) { final = mapped.final; finalSet = true }
      } else {
        report.unsupportedRules.push({ rule: line, reason: mapped.reason || '未映射' })
      }
    }
    if (!finalSet) report.notes.push('配置中没有明确兜底规则，未命中流量默认走 ' + final)
  }
  report.final = final
  report.ruleCount = sbRules.length
  report.outboundCount = outbounds.length + nodeEndpoints.length

  const mixedPort = Number(settings.mixedPort) >= 1024 && Number(settings.mixedPort) <= 65535 ? Math.round(Number(settings.mixedPort)) : DEFAULT_MIXED_PORT
  const controllerPort = Number(settings.controllerPort) >= 1024 && Number(settings.controllerPort) <= 65535 ? Math.round(Number(settings.controllerPort)) : 9090
  const logLevelRaw = String(settings.logLevel || 'info').toLowerCase()
  const logLevel = ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'panic'].includes(logLevelRaw) ? logLevelRaw : (logLevelRaw === 'silent' ? 'error' : 'info')
  const clashApi: any = { external_controller: '127.0.0.1:' + controllerPort }
  if (settings.controllerSecret) clashApi.secret = String(settings.controllerSecret)
  // TUN 入站（sing-box 1.14）：auto_route + strict_route + mixed 栈；与 mihomo TUN 同语义
  const tunCfg = (settings.tun && typeof settings.tun === 'object') ? settings.tun : {}
  const tunEnabled = tunCfg.enable === true
  const inbounds: any[] = [{
    type: 'mixed',
    tag: 'mixed-in',
    listen: settings.allowLan ? '0.0.0.0' : '127.0.0.1',
    listen_port: mixedPort
  }]
  if (tunEnabled) {
    const stackRaw = String(tunCfg.stack || 'mixed').toLowerCase()
    const stack = stackRaw === 'system' || stackRaw === 'gvisor' || stackRaw === 'mixed' ? stackRaw : 'mixed'
    const mtuRaw = Number(tunCfg.mtu)
    const mtu = Number.isFinite(mtuRaw) && mtuRaw >= 1280 && mtuRaw <= 65535 ? Math.round(mtuRaw) : 9000
    inbounds.push({
      type: 'tun',
      tag: 'tun-in',
      address: ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'],
      mtu,
      auto_route: true,
      strict_route: true,
      stack
    })
    report.notes.push('TUN 已映射为 sing-box 1.14 tun 入站（auto_route + strict_route + ' + stack + '）')
  }
  // TUN 下需要嗅探协议并劫持发往内核的 53 端口 DNS 查询；mixed 模式同样启用嗅探便于按域名分流
  const routeRules: any[] = []
  if (tunEnabled) {
    routeRules.push({ action: 'sniff' }, { protocol: 'dns', action: 'hijack-dns' })
  }
  routeRules.push(...sbRules)

  const dnsBuilt = buildSingboxDns(settings, sbCtx)
  report.notes.push(...dnsBuilt.notes, ...sbCtx.notes)
  const route: any = {
    rules: routeRules,
    final,
    default_domain_resolver: { server: 'local-dns' }
  }
  if (sbCtx.ruleSetDefs.length) route.rule_set = sbCtx.ruleSetDefs
  if (tunEnabled) route.auto_detect_interface = true
  const cfg: any = {
    log: { level: logLevel, timestamp: true },
    dns: dnsBuilt.dns,
    inbounds,
    outbounds,
    ...(nodeEndpoints.length ? { endpoints: nodeEndpoints } : {}),
    route,
    experimental: {
      clash_api: clashApi,
      cache_file: { enabled: true, store_fakeip: true, path: path.join(sbUserData(opts) || '/tmp', 'singbox-cache.db') }
    }
  }
  return { config: JSON.stringify(cfg, null, 2) + '\n', proxyCount: nodeNames.length, report }
}

/** 供主进程：按当前订阅与设置生成 sing-box 配置（与 rebuildAll 同签名，返回 report 供日志/UI 展示） */
export function rebuildAllSingbox(subs: any[], settings: any, opts: SingboxBuildOptions = {}): { config: string; proxyCount: number; report: SingboxBuildReport } {
  let allProxies: any[] = []
  const allRules: string[] = []
  const allGroups: any[] = []
  for (const s of subs) {
    if (!s.content) continue
    try {
      const parsed = parseSubscriptionText(s.content)
      allProxies = allProxies.concat(applySubFilter(parsed.proxies, s.filter).map((p: any) => ({ ...p, __subId: s.id })))
      allRules.push(...parsed.rules)
      allGroups.push(...(parsed.groups || []))
    } catch { /* 单个订阅解析失败不影响其它订阅 */ }
  }
  return buildSingboxConfig(allProxies, allRules, settings, allGroups, opts)
}

export function applySubFilter(proxies: any[], filter?: string): any[] {
  const f = String(filter || "").trim();
  if (!f) return proxies;
  if (f.includes("$server")) {
    const out = [];
    for (const p of proxies) {
      const box = { ...p, title: p.name || "", host: p.server || "" };
      let keep;
      try {
        keep = vm.runInNewContext("(function($server){" + f + "\n})($server)", { $server: box, console: { log() {
        }, warn() {
        }, error() {
        } } }, { timeout: 100 });
      } catch (e) {
        throw new Error("筛选脚本执行失败：" + (e && (e as any).message || e));
      }
      if (keep === false) continue;
      const np = { ...p };
      const title = box.title;
      const host = box.host;
      delete box.title;
      delete box.host;
      delete box.name;
      delete box.server;
      const chain = box.chain;
      const mux = box.mux;
      delete box.chain;
      delete box.mux;
      Object.assign(np, box);
      if (typeof title === "string" && title) np.name = title;
      if (typeof host === "string" && host) np.server = host;
      if (mux) np.smux = { enable: true };
      if (chain) {
        const c = String(chain).trim();
        if (c) np["dialer-proxy"] = c.includes("/") ? c.slice(c.lastIndexOf("/") + 1) : c;
      }
      out.push(np);
    }
    return out;
  }
  let re;
  try {
    if (f.startsWith("/")) {
      const last = f.lastIndexOf("/");
      if (last > 0) re = new RegExp(f.slice(1, last), f.slice(last + 1));
      else re = new RegExp(f);
    } else re = new RegExp(f);
  } catch (e) {
    throw new Error("筛选正则无效：" + (e && (e as any).message || e));
  }
  return proxies.filter((p) => re.test(String(p && p.name || "")));
}

function subProxies(sub: any): any[] {
  if (!sub.content) return [];
  let parsed;
  try {
    parsed = parseSubscriptionText(sub.content);
  } catch {
    return [];
  }
  try {
    return applySubFilter(parsed.proxies, sub.filter);
  } catch {
    return parsed.proxies;
  }
}

export function rebuildAll(subs: any[], settings: any): { config: string; proxyCount: number } {
  let allProxies: any[] = [];
  const allRules = [];
  const allGroups = [];
  for (const s of subs) {
    if (!s.content) continue;
    try {
      const parsed = parseSubscriptionText(s.content);
      // 打上来源订阅 id（buildConfig 用完即删，不会写进 config.yaml）
      allProxies = allProxies.concat(applySubFilter(parsed.proxies, s.filter).map((p: any) => ({ ...p, __subId: s.id })));
      allRules.push(...parsed.rules);
      allGroups.push(...parsed.groups || []);
    } catch {
    }
  }
  const config = buildConfig(allProxies, allRules, settings, allGroups);
  return { config, proxyCount: allProxies.length };
}

export function proxyMeta(subs: any[]): Record<string, any> {
  const map: Record<string, any> = {};
  const seen = /* @__PURE__ */ new Map();
  for (const sub of subs) {
    try {
      for (const p of subProxies(sub)) {
        let name = p.name;
        const n = seen.get(name);
        if (n !== void 0) {
          seen.set(name, n + 1);
          name = name + "-" + (n + 1);
        } else seen.set(name, 0);
        map[name] = { ...p, name };
      }
    } catch {
    }
  }
  return map;
}

export function checkSubContent(text: string): string | null {
  const t = (text || "").trim();
  if (!t) return "订阅返回内容为空";
  if (/^<!doctype html/i.test(t) || /^<html/i.test(t) || /<body[\s>]/i.test(t)) {
    return "订阅返回的是 HTML 页面（可能被限流/需要登录/已过期），不是节点配置";
  }
  if (/^[{[]/.test(t) && !/"(proxies|outbounds|type)"\s*:/.test(t)) {
    try {
      JSON.parse(t);
      return "订阅返回的是 JSON，但不是节点配置";
    } catch {
    }
  }
  return null;
}

export function toNodeUri(p: any): string {
  if (!p || (!p.server && p.type !== 'tailscale')) return "";
  const extra = toExtraUri(p);
  if (extra) return extra;
  const name = encodeURIComponent(p.name || "");
  const hostPort = (server: string, port: any, def: number) => {
    const s = String(server || "").includes(":") && !String(server).startsWith("[") ? `[${server}]` : String(server)
    return s + ":" + (port || def)
  }
  if (p.type === "vmess") {
    const json: any = {
      v: "2",
      ps: p.name || "",
      add: p.server,
      port: String(p.port || ""),
      id: p.uuid || "",
      aid: String(p.alterId || 0),
      scy: p.cipher || "auto",
      net: p.network || "tcp",
      type: "none"
    };
    if (p.tls) {
      json.tls = "tls";
      const sni = p.servername || p.sni;
      if (sni) json.sni = sni;
      if (Array.isArray(p.alpn) && p.alpn.length) json.alpn = p.alpn.join(",");
      if (p["client-fingerprint"]) json.fp = p["client-fingerprint"];
      if (p["skip-cert-verify"]) json["skip-cert-verify"] = true;
    }
    if (p.network === "ws") {
      const wo = p["ws-opts"] || {};
      json.path = wo.path || "/";
      const h = wo.headers?.Host;
      if (h) json.host = h;
      if (wo["v2ray-http-upgrade"]) json.net = "httpupgrade";
    } else if (p.network === "grpc") {
      json.path = p["grpc-opts"]?.["grpc-service-name"] || "";
    } else if (p.network === "h2") {
      const ho = p["h2-opts"] || {};
      json.path = ho.path || "/";
      if (Array.isArray(ho.host) && ho.host.length) json.host = ho.host[0];
    } else if (p.network === "http") {
      const ho = p["http-opts"] || {};
      json.path = Array.isArray(ho.path) ? ho.path[0] : (ho.path || "/");
      const hh = ho.headers?.Host;
      if (Array.isArray(hh) && hh.length) json.host = hh[0];
    }
    return "vmess://" + Buffer.from(JSON.stringify(json), "utf-8").toString("base64");
  }
  if (p.type === "ss") {
    const userinfo = Buffer.from((p.cipher || "") + ":" + (p.password || ""), "utf-8").toString("base64");
    let qs = "";
    if (p.plugin === "obfs" && p["plugin-opts"]) {
      const o = p["plugin-opts"] || {};
      const parts = ["obfs-local", "obfs=" + (o.mode || "http")];
      if (o.host) parts.push("obfs-host=" + o.host);
      qs = "?plugin=" + encodeURIComponent(parts.join(";"));
    } else if (p.plugin === "v2ray-plugin" && p["plugin-opts"]) {
      const o = p["plugin-opts"] || {};
      const parts = ["v2ray-plugin", "mode=" + (o.mode || "websocket")];
      if (o.tls) parts.push("tls");
      if (o.host) parts.push("host=" + o.host);
      if (o.path) parts.push("path=" + o.path);
      if (o.mux !== undefined) parts.push("mux=" + (o.mux ? "1" : "0"));
      qs = "?plugin=" + encodeURIComponent(parts.join(";"));
    }
    return "ss://" + userinfo + "@" + hostPort(p.server, p.port, 443) + qs + "#" + name;
  }
  if (p.type === "trojan") {
    const q = new URLSearchParams();
    if (p.sni) q.set("sni", p.sni);
    if (p["skip-cert-verify"]) q.set("allowInsecure", "1");
    if (Array.isArray(p.alpn) && p.alpn.length) q.set("alpn", p.alpn.join(","));
    if (p["client-fingerprint"]) q.set("fp", p["client-fingerprint"]);
    if (p.network === "ws") {
      const wo = p["ws-opts"] || {};
      q.set("type", wo["v2ray-http-upgrade"] ? "httpupgrade" : "ws");
      if (wo.path) q.set("path", wo.path);
      if (wo.headers?.Host) q.set("host", wo.headers.Host);
    } else if (p.network === "grpc") {
      q.set("type", "grpc");
      q.set("serviceName", p["grpc-opts"]?.["grpc-service-name"] || "");
    } else if (p.network === "h2") {
      q.set("type", "h2");
      const ho = p["h2-opts"] || {};
      if (ho.path) q.set("path", ho.path);
      if (Array.isArray(ho.host) && ho.host.length) q.set("host", ho.host.join(","));
    } else if (p.network === "http") {
      q.set("type", "http");
      const ho = p["http-opts"] || {};
      const hp = Array.isArray(ho.path) ? ho.path[0] : ho.path;
      if (hp) q.set("path", hp);
      const hh = ho.headers?.Host;
      if (Array.isArray(hh) && hh.length) q.set("host", hh.join(","));
      else if (typeof hh === "string") q.set("host", hh);
    } else if (p.network === "xhttp") {
      q.set("type", "xhttp");
      const xo = p["xhttp-opts"] || {};
      if (xo.path) q.set("path", xo.path);
      if (xo.host) q.set("host", xo.host);
      if (xo.mode) q.set("mode", xo.mode);
    }
    const qs = q.toString();
    return "trojan://" + encodeURIComponent(p.password || "") + "@" + hostPort(p.server, p.port, 443) + (qs ? "?" + qs : "") + "#" + name;
  }
  if (p.type === "vless") {
    const q = new URLSearchParams();
    q.set("encryption", "none");
    if (p.flow) q.set("flow", p.flow);
    const net = p.network || "tcp";
    if (net === "ws") {
      const wo = p["ws-opts"] || {};
      if (wo["v2ray-http-upgrade"]) {
        q.set("type", "httpupgrade");
      } else {
        q.set("type", "ws");
      }
      if (wo.path) q.set("path", wo.path);
      if (wo.headers?.Host) q.set("host", wo.headers.Host);
    } else if (net === "grpc") {
      q.set("type", "grpc");
      q.set("serviceName", p["grpc-opts"]?.["grpc-service-name"] || "");
    } else if (net === "h2") {
      q.set("type", "h2");
      const ho = p["h2-opts"] || {};
      if (ho.path) q.set("path", ho.path);
      if (Array.isArray(ho.host) && ho.host.length) q.set("host", ho.host.join(","));
    } else if (net === "http") {
      q.set("type", "http");
      const ho = p["http-opts"] || {};
      const pp = Array.isArray(ho.path) ? ho.path[0] : ho.path;
      if (pp) q.set("path", pp);
      const hh = ho.headers?.Host;
      if (Array.isArray(hh) && hh.length) q.set("host", hh.join(","));
      else if (typeof hh === "string") q.set("host", hh);
    } else if (net === "xhttp") {
      q.set("type", "xhttp");
      const xo = p["xhttp-opts"] || {};
      if (xo.path) q.set("path", xo.path);
      if (xo.host) q.set("host", xo.host);
      if (xo.mode) q.set("mode", xo.mode);
    } else {
      q.set("type", net);
    }
    const ro = p["reality-opts"];
    if (p.tls) {
      q.set("security", ro && ro["public-key"] ? "reality" : "tls");
    }
    const sni = p.servername || p.sni;
    if (sni) q.set("sni", sni);
    if (ro) {
      if (ro["public-key"]) q.set("pbk", ro["public-key"]);
      if (ro["short-id"]) q.set("sid", ro["short-id"]);
    }
    if (p["client-fingerprint"]) q.set("fp", p["client-fingerprint"]);
    if (Array.isArray(p.alpn) && p.alpn.length) q.set("alpn", p.alpn.join(","));
    if (p["skip-cert-verify"]) q.set("allowInsecure", "1");
    if (p["packet-encoding"]) q.set("packetEncoding", p["packet-encoding"]);
    return "vless://" + (p.uuid || "") + "@" + hostPort(p.server, p.port, 443) + "?" + q.toString() + "#" + name;
  }
  return "";
}
