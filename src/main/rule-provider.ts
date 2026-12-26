/**
 * 规则集（mihomo rule-providers）下载、校验与本地缓存管理。
 *
 * 设计目标：
 * - 下载走条件请求（ETag / If-Modified-Since），304 直接复用旧缓存；
 * - 响应体流式读取并限制上限，防止超大响应打爆内存；
 * - 解析 YAML payload 并按 behavior 校验条目，HTML 错误页/截断/空内容一律拒绝；
 * - 校验通过后才原子替换 ruleset/<name>.yaml；失败保留旧文件不动，返回中文原因供界面审计；
 * - 计算 SHA-256 供元数据与备份/界面展示。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import net from 'node:net'
import yaml from 'js-yaml'
import { DEFAULT_SUB_USER_AGENT } from './defaults'

export const RULESET_MAX_BYTES = 4 * 1024 * 1024
export const RULESET_TIMEOUT_MS = 15000
export const RULESET_MAX_ENTRIES = 200000
export const RULESET_USER_AGENT = DEFAULT_SUB_USER_AGENT

export type RuleProviderBehavior = 'domain' | 'ipcidr' | 'classical'

export interface RuleProviderUpdateOptions {
  userData: string
  name: string
  url: string
  behavior?: string
  etag?: string
  lastModified?: string
  sha256?: string
  bytes?: number
  entries?: number
  updatedAt?: string
  timeoutMs?: number
  maxBytes?: number
  now?: number
}

export interface RuleProviderUpdateResult {
  ok: boolean
  status: 'updated' | 'not-modified' | 'failed'
  name: string
  httpStatus?: number
  etag?: string
  lastModified?: string
  sha256?: string
  bytes?: number
  entries?: number
  keptOld: boolean
  hasOld: boolean
  updatedAt?: string
  lastAttemptAt: string
  reason?: string
}

function isNonNegInt(v: unknown): boolean {
  return Number.isInteger(v) && Number(v) >= 0
}

export function ruleSetDir(userData: string): string {
  return path.join(userData, 'ruleset')
}

export function ruleSetPath(userData: string, name: string): string {
  return path.join(ruleSetDir(userData), name + '.yaml')
}

export function isValidRuleProviderName(name: unknown): boolean {
  return typeof name === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(name)
}

function normalizeBehavior(v: unknown): RuleProviderBehavior {
  return v === 'domain' || v === 'ipcidr' ? v : 'classical'
}

/** 把规则集文本解析为条目数组（预览与校验共用）；解析失败或结构不是 payload 列表时抛错 */
export function extractRuleProviderEntries(text: string): string[] {
  const src = String(text || '').replace(/^\uFEFF/, '')
  if (!src.trim()) throw new Error('规则集内容为空')
  if (src.includes('\u0000')) throw new Error('规则集包含二进制内容')
  let doc: any
  try { doc = yaml.load(src) } catch (e: any) { throw new Error('不是有效的 YAML：' + String((e && e.message) || e)) }
  let list: any[]
  if (Array.isArray(doc)) list = doc
  else if (doc && typeof doc === 'object' && Array.isArray(doc.payload)) list = doc.payload
  else throw new Error('缺少 payload 列表')
  if (list.length > RULESET_MAX_ENTRIES) throw new Error('规则条目数量超过上限 ' + RULESET_MAX_ENTRIES)
  const out: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') throw new Error('规则条目必须是字符串')
    const s = item.trim()
    if (!s || s.startsWith('#')) continue
    if (/[\u0000-\u001f]/.test(s)) throw new Error('规则条目包含控制字符')
    out.push(s)
  }
  if (!out.length) throw new Error('规则集条目为空')
  return out
}

function validIpCidr(entry: string): boolean {
  const parts = entry.split('/')
  if (parts.length > 2) return false
  const ip = parts[0]
  const family = net.isIP(ip)
  if (!family) return false
  if (parts.length === 1) return true
  if (!/^\d{1,3}$/.test(parts[1])) return false
  const prefix = Number(parts[1])
  return prefix >= 0 && prefix <= (family === 6 ? 128 : 32)
}

function validateEntriesForBehavior(entries: string[], behavior: RuleProviderBehavior): void {
  if (behavior === 'ipcidr') {
    const bad = entries.find((e) => !validIpCidr(e))
    if (bad) throw new Error('ipcidr 规则集包含无效 IP/CIDR：' + bad.slice(0, 80))
    return
  }
  if (behavior === 'domain') {
    const bad = entries.find((e) => e.length > 255 || /[\s,]/.test(e) || /[<>]/.test(e))
    if (bad) throw new Error('domain 规则集包含无效域名条目：' + bad.slice(0, 80))
    return
  }
  // classical：至少形如 TYPE,payload；拒绝 HTML 错误页与无类型前缀的垃圾文本
  const bad = entries.find((e) => e.length > 4096 || !/^[A-Z][A-Z0-9-]*\s*,/.test(e) || /[<>]/.test(e))
  if (bad) throw new Error('classical 规则集包含无效规则：' + bad.slice(0, 80))
}

export function validateRuleProviderContent(text: string, behavior?: string): { ok: true; entries: string[] } | { ok: false; reason: string } {
  try {
    const entries = extractRuleProviderEntries(text)
    validateEntriesForBehavior(entries, normalizeBehavior(behavior))
    return { ok: true, entries }
  } catch (e: any) {
    return { ok: false, reason: String((e && e.message) || e) }
  }
}

async function readBodyLimited(res: Response, maxBytes: number): Promise<Buffer> {
  const cl = Number(res.headers.get('content-length') || 0)
  if (Number.isFinite(cl) && cl > maxBytes) throw new Error(`规则集超过大小上限（${maxBytes} 字节）`)
  const body: any = res.body
  if (!body || typeof body.getReader !== 'function') {
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length > maxBytes) throw new Error(`规则集超过大小上限（${maxBytes} 字节）`)
    return buf
  }
  const reader = body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || !value.byteLength) continue
      total += value.byteLength
      if (total > maxBytes) {
        try { await reader.cancel() } catch { /* ignore */ }
        throw new Error(`规则集超过大小上限（${maxBytes} 字节）`)
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    try { reader.releaseLock() } catch { /* ignore */ }
  }
  return Buffer.concat(chunks, total)
}

function describeFetchError(e: any): string {
  const msg = String((e && e.message) || e || '')
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError' || /aborted|timeout/i.test(msg)) return '请求超时'
  const cause = e?.cause
  if (cause?.code) return String(cause.code)
  return msg || '网络错误'
}

/**
 * 下载并校验一个规则集到 userData/ruleset/<name>.yaml。
 * 任何失败都返回 ok:false 且不触碰旧文件；只有校验通过后才原子替换。
 */
export async function updateRuleProviderFile(opts: RuleProviderUpdateOptions): Promise<RuleProviderUpdateResult> {
  const now = Number.isFinite(opts.now) ? Number(opts.now) : Date.now()
  const lastAttemptAt = new Date(now).toISOString()
  const name = String(opts.name || '')
  const behavior = normalizeBehavior(opts.behavior)
  const target = ruleSetPath(String(opts.userData || ''), name)
  const inspectOld = (): { hasOld: boolean; bytes: number } => {
    try {
      const st = fs.statSync(target)
      return { hasOld: st.isFile() && st.size > 0, bytes: st.isFile() ? st.size : 0 }
    } catch { return { hasOld: false, bytes: 0 } }
  }
  const fail = (reason: string, httpStatus?: number): RuleProviderUpdateResult => {
    const old = inspectOld()
    return { ok: false, status: 'failed', name, httpStatus, keptOld: old.hasOld, hasOld: old.hasOld, reason, lastAttemptAt }
  }
  if (!isValidRuleProviderName(name)) return fail('规则集名称不合法')
  let parsedUrl: URL
  try { parsedUrl = new URL(String(opts.url || '')) } catch { return fail('规则集地址无效') }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return fail('规则集地址必须是 http/https 链接')
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : RULESET_MAX_BYTES
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : RULESET_TIMEOUT_MS

  const old = inspectOld()
  // 条件请求只在有旧缓存时有意义；若服务器回 304 但本地缓存丢失，会退回无条件再请求一次
  for (let attempt = 0; attempt < 2; attempt++) {
    const headers: Record<string, string> = {
      'User-Agent': RULESET_USER_AGENT,
      'Accept': 'application/yaml, text/yaml, text/plain, application/json, */*'
    }
    if (attempt === 0 && old.hasOld) {
      if (opts.etag) headers['If-None-Match'] = String(opts.etag)
      if (opts.lastModified) headers['If-Modified-Since'] = String(opts.lastModified)
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let res: Response
    try {
      res = await fetch(parsedUrl.toString(), { method: 'GET', headers, redirect: 'follow', signal: controller.signal })
    } catch (e: any) {
      clearTimeout(timer)
      return fail('下载失败：' + describeFetchError(e))
    }
    try {
      if (res.status === 304) {
        if (old.hasOld) {
          return {
            ok: true, status: 'not-modified', name, httpStatus: 304,
            etag: res.headers.get('etag') || opts.etag,
            lastModified: res.headers.get('last-modified') || opts.lastModified,
            sha256: opts.sha256, bytes: opts.bytes && opts.bytes > 0 ? opts.bytes : old.bytes,
            entries: isNonNegInt(opts.entries) ? Number(opts.entries) : undefined,
            keptOld: false, hasOld: true, updatedAt: opts.updatedAt, lastAttemptAt
          }
        }
        if (attempt === 0) continue
        return fail('服务器返回 304 但本地没有缓存', 304)
      }
      if (!res.ok) return fail(`HTTP ${res.status}`, res.status)
      let buf: Buffer
      try { buf = await readBodyLimited(res, maxBytes) } catch (e: any) {
        const raw = String((e && e.message) || e || '')
        if (/大小上限/.test(raw) || /aborted|timeout/i.test(raw)) return fail(raw.includes('大小上限') ? raw : '读取响应超时', res.status)
        return fail('读取响应失败：' + raw, res.status)
      }
      if (!buf.length) return fail('规则集内容为空', res.status)
      const text = buf.toString('utf8')
      const checked = validateRuleProviderContent(text, behavior)
      if (!checked.ok) return fail('规则集格式校验失败：' + checked.reason, res.status)
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex')
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
        const tmp = path.join(path.dirname(target), '.' + name + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex'))
        fs.writeFileSync(tmp, buf, { mode: 0o600 })
        try { fs.chmodSync(tmp, 0o600) } catch { /* 某些卷不支持 chmod */ }
        fs.renameSync(tmp, target)
        try { fs.chmodSync(target, 0o600) } catch { /* 同上 */ }
      } catch (e: any) {
        return fail('写入本地缓存失败：' + String((e && e.message) || e), res.status)
      }
      return {
        ok: true, status: 'updated', name, httpStatus: res.status,
        etag: res.headers.get('etag') || undefined,
        lastModified: res.headers.get('last-modified') || undefined,
        sha256, bytes: buf.length, entries: checked.entries.length,
        keptOld: false, hasOld: true, updatedAt: new Date(now).toISOString(), lastAttemptAt
      }
    } finally {
      clearTimeout(timer)
      try { if (res.body && res.status !== 304) await res.body.cancel() } catch { /* 已消费完或已关闭 */ }
    }
  }
  return fail('规则集更新失败')
}

/** 连续失败退避：基础间隔至少 60 秒；有失败时从 5 分钟起翻倍，最高 6 小时 */
export function ruleProviderRetryDelayMs(failCount: number, intervalSec: number): number {
  const base = Math.max(60, Number(intervalSec) > 0 ? Number(intervalSec) : 86400)
  const n = Math.max(0, Math.floor(Number(failCount) || 0))
  if (n <= 0) return base * 1000
  // 5 分钟起翻倍（300 -> 600 -> ...），足够多次后封顶 6 小时；大 interval 失败时也最多 6 小时重试
  const step = Math.min(8, n)
  return Math.min(21600, Math.max(300, base) * Math.pow(2, step - 1)) * 1000
}

export function isRuleProviderDue(p: any, now = Date.now()): boolean {
  if (!p || !p.enabled || !p.name || !p.url) return false
  if (!p.lastAttemptAt) return true
  const last = Date.parse(String(p.lastAttemptAt))
  if (!Number.isFinite(last)) return true
  const intervalSec = Math.max(60, Number(p.interval) > 0 ? Number(p.interval) : 86400)
  const delay = p.failCount > 0 ? ruleProviderRetryDelayMs(p.failCount, intervalSec) : intervalSec * 1000
  return now - last >= delay
}

/** 启动/恢复后判断是否需要刷新：从未缓存、缺校验摘要、或已到间隔/退避时间 */
export function ruleProviderNeedsRefresh(p: any, userData: string, now = Date.now()): boolean {
  if (!p || !p.enabled || !p.name || !p.url) return false
  const cache = ruleSetPath(userData, p.name)
  let hasCache = false
  let cacheBytes = 0
  try { const st = fs.statSync(cache); hasCache = st.isFile() && st.size > 0; cacheBytes = st.size } catch { hasCache = false }
  if (!hasCache || !p.sha256) return true
  // 缓存大小与元数据不一致（被内核旧 http 流程覆盖/磁盘损坏/手工改动）→ 立即重新校验拉取
  if (Number(p.bytes) > 0 && cacheBytes !== Number(p.bytes)) return true
  return isRuleProviderDue(p, now)
}
