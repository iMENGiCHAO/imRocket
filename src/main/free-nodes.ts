import http from "node:http"
/**
 * 免费节点池（v1.7.1）：借鉴 Aggregator（github.com/wzdnzd/aggregator，Apache-2.0）的
 * 「多源聚合 → 去重 → 测活过滤 → 生成订阅」管线，用 TypeScript 原生实现精简版：
 *  - 内置公开免费订阅源（GitHub 公开仓库），失败源不影响其他源
 *  - 复用 subscription.ts 的解析器 / 校验，不引入 Python 依赖
 *  - 产出一个系统内置「免费节点池」订阅，走既有节点/策略组/重建配置链路
 *
 * 说明：免费节点来自公开共享，不保证稳定与隐私安全；默认延迟过滤 + 明确提示。
 */
import { parseSubscriptionText, isValidProxy } from './subscription'

export interface FreeNodeSource {
  id: string
  name: string
  url: string
  /** 是否启用（缺省=true）。用户可在「管理免费源」里逐个开关 */
  enabled?: boolean
}

/** 内置公开免费节点源（GitHub raw，无需凭据）—— 仅作为「默认预设」，用户可在设置里增删改源、开关或恢复默认。 */
export const FREE_NODE_SOURCES: FreeNodeSource[] = [
  { id: 'freefq', name: 'freefq/free', url: 'https://raw.githubusercontent.com/freefq/free/master/v2' },
  { id: 'pawdroid', name: 'Pawdroid/Free-servers', url: 'https://raw.githubusercontent.com/Pawdroid/Free-servers/main/sub' },
  { id: 'ripaojiedian', name: 'ripaojiedian/freenode', url: 'https://raw.githubusercontent.com/ripaojiedian/freenode/main/sub' },
  { id: 'ermaozi', name: 'ermaozi/get_subscribe', url: 'https://raw.githubusercontent.com/ermaozi/get_subscribe/main/subscribe/v2ray.txt' }
]

/** 单个源地址合法性：必须 http(s)，且不能是内网/环回/元数据地址（防止把用户骗去拉本地服务）。
 *  例外：仅当显式设置环境变量 IMROCKET_ALLOW_LOCAL_FREE_SOURCES=1（隔离 E2E 测试）时放行回环地址。 */
export function isAllowedFreeSourceUrl(url: string): boolean {
  let u: URL
  try { u = new URL(String(url || '').trim()) } catch { return false }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  // 免费源链接不允许内嵌账号密码，避免凭据写入配置或日志
  if (u.username || u.password) return false
  const host = u.hostname.toLowerCase()
  if (process.env.IMROCKET_ALLOW_LOCAL_FREE_SOURCES === '1' && (host === '127.0.0.1' || host === 'localhost' || host === '::1')) return true
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const p = host.split('.').map(Number)
    if (p[0] === 10 || p[0] === 127 || (p[0] === 192 && p[1] === 168) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || p[0] === 169 || p[0] === 0) return false
  }
  if (host === '::1' || host === '[::1]' || host.endsWith('.internal')) return false
  return true
}

/** 归一化用户配置的免费源：校验 URL、去重、限制数量；非法条目被丢弃（不抛错） */
export function normalizeFreeSources(raw: any): FreeNodeSource[] {
  const list = Array.isArray(raw) ? raw : []
  const seenUrl = new Set<string>()
  const out: FreeNodeSource[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const url = String(item.url || '').trim()
    if (!isAllowedFreeSourceUrl(url) || seenUrl.has(url)) continue
    seenUrl.add(url)
    const rawName = String(item.name || '').trim()
    const name = rawName || url
    let id = String(item.id || '').trim()
    if (!id) {
      // 稳定 id：按 URL 的简单哈希，避免依赖随机数导致每次刷新配置变化
      let h = 0
      for (let i = 0; i < url.length; i++) h = (h * 31 + url.charCodeAt(i)) >>> 0
      id = 'src-' + h.toString(36)
    }
    out.push({ id, name, url, enabled: item.enabled !== false })
    if (out.length >= 40) break
  }
  return out
}

/** 从设置里解析生效的免费源：用户配置了 freePool.sources 就用它（空数组=用户删光了，不回落默认）；否则用内置默认 */
export function resolveFreeSources(settings: any): FreeNodeSource[] {
  const fp = settings && typeof settings === 'object' ? settings.freePool : null
  if (fp && Array.isArray(fp.sources)) return normalizeFreeSources(fp.sources)
  return FREE_NODE_SOURCES.map((s) => ({ ...s, enabled: s.enabled !== false }))
}

/** 源是否启用 */
export function isSourceEnabled(s: FreeNodeSource): boolean { return s.enabled !== false }

export const FREE_POOL_SUB_ID = 'free-pool'
export const FREE_POOL_SUB_NAME = '免费节点池'

export interface FreeSourceResult {
  id: string
  name: string
  url: string
  ok: boolean
  count: number
  error?: string
  ms: number
}

/** 免费池协议白名单：免费公开源里 MASQUE/WireGuard/OpenVPN/ZeroTier 绝大多数无法在本机直连存活，
 *  且大量 504/0ms 会污染测速与智能选优候选池，入库前直接剔除（内核仍支持，用户自有付费订阅不受影响）。 */
export const FREE_POOL_EXCLUDED_TYPES = new Set(['masque', 'wireguard', 'openvpn', 'zerotier'])

export function isFreePoolSupportedType(p: any): boolean {
  const t = String((p && p.type) || '').toLowerCase()
  return !!t && !FREE_POOL_EXCLUDED_TYPES.has(t)
}

export interface FreePoolFetchResult {
  proxies: any[]
  rawCount: number
  duplicateCount: number
  invalidCount: number
  excludedCount: number
  sources: FreeSourceResult[]
}

/** 去重键：协议|地址|端口|凭据指纹（uuid/password/psk 等），保证同节点不同备注只留一条 */
export function proxyDedupeKey(p: any): string {
  if (!p || typeof p !== 'object') return ''
  const type = String(p.type || '').toLowerCase()
  const server = String(p.server || '').toLowerCase()
  const port = Number(p.port) || 0
  const cred = String(p.uuid || p.password || p.psk || p['private-key'] || p.token || p.username || '')
  const net = String(p.network || '')
  const path = String((p['ws-opts'] && p['ws-opts'].path) || (p['grpc-opts'] && p['grpc-opts']['grpc-service-name']) || '')
  return [type, server, port, cred, net, path].join('|')
}

/** 纯函数：去重 + 校验，返回保留的节点与统计 */
export function dedupeAndValidate(proxies: any[]): { proxies: any[]; duplicateCount: number; invalidCount: number; excludedCount: number } {
  const seen = new Set<string>()
  const out: any[] = []
  let invalidCount = 0
  let duplicateCount = 0
  let excludedCount = 0
  for (const p of (Array.isArray(proxies) ? proxies : [])) {
    if (!isValidProxy(p)) { invalidCount++; continue }
    if (!isFreePoolSupportedType(p)) { excludedCount++; continue }
    const key = proxyDedupeKey(p)
    if (!key || seen.has(key)) { duplicateCount++; continue }
    seen.add(key)
    out.push(p)
  }
  return { proxies: out, duplicateCount, invalidCount, excludedCount }
}

/** 纯函数：把节点数组序列化成可被 parseSubscriptionText 再次解析的订阅正文（Clash JSON 是合法 YAML） */
export function buildFreeSubContent(proxies: any[]): string {
  return JSON.stringify({ proxies: Array.isArray(proxies) ? proxies : [] }, null, 1)
}

/** 免费节点统一加「免费·」前缀并保证名字唯一（避免与付费订阅重名、避免延迟探测串名） */
export function normalizeFreePoolNames(proxies: any[]): any[] {
  const seen = new Set<string>()
  return (Array.isArray(proxies) ? proxies : []).map((p) => {
    const base = String(p.name || (p.server ? p.server + ':' + p.port : 'free')).trim()
    let name = base.startsWith('免费·') ? base : '免费·' + base
    let i = 1
    while (seen.has(name)) { i++; name = '免费·' + base + '-' + i }
    seen.add(name)
    return { ...p, name }
  })
}

/** 抓取单个源：失败返回空数组 + 错误文本，绝不抛出让整次聚合失败 */
export async function fetchFreeSource(
  src: FreeNodeSource,
  fetchText: (url: string, timeoutMs: number) => Promise<string>,
  timeoutMs = 20000
): Promise<{ proxies: any[]; result: FreeSourceResult }> {
  const started = Date.now()
  try {
    const text = await fetchText(src.url, timeoutMs)
    const parsed = parseSubscriptionText(String(text || ''))
    const proxies = Array.isArray(parsed.proxies) ? parsed.proxies : []
    return {
      proxies,
      result: { id: src.id, name: src.name, url: src.url, ok: proxies.length > 0, count: proxies.length, error: proxies.length ? undefined : '解析后没有节点', ms: Date.now() - started }
    }
  } catch (e: any) {
    return {
      proxies: [],
      result: { id: src.id, name: src.name, url: src.url, ok: false, count: 0, error: String((e && e.message) || e), ms: Date.now() - started }
    }
  }
}

/** 聚合所有源：并发抓取 → 合并去重校验 → 返回结果与每源统计 */
export async function fetchFreePool(
  fetchText: (url: string, timeoutMs: number) => Promise<string>,
  sources?: FreeNodeSource[],
  timeoutMs = 20000
): Promise<FreePoolFetchResult> {
  // 传了 sources（哪怕空数组）就按它来；undefined 才回落内置默认源。只抓启用的源。
  const list = (Array.isArray(sources) ? sources : FREE_NODE_SOURCES).filter((s) => isSourceEnabled(s))
  const settled = await Promise.all(list.map((s) => fetchFreeSource(s, fetchText, timeoutMs)))
  const raw: any[] = []
  for (const s of settled) raw.push(...s.proxies)
  const ded = dedupeAndValidate(raw)
  return {
    proxies: normalizeFreePoolNames(ded.proxies),
    rawCount: raw.length,
    duplicateCount: ded.duplicateCount,
    invalidCount: ded.invalidCount,
    excludedCount: ded.excludedCount,
    sources: settled.map((s) => s.result)
  }
}

/** 按延迟阈值过滤（仅保留已测出且 <= maxDelayMs 的节点；0/未测节点默认丢弃，除非 includeUntested） */
export function filterByDelay(proxies: any[], delays: Record<string, number>, maxDelayMs: number, includeUntested = false): any[] {
  const max = Number(maxDelayMs) || 0
  if (max <= 0) return proxies
  return proxies.filter((p) => {
    const d = Number(delays[String(p.name || '')]) || 0
    if (d <= 0) return includeUntested
    return d <= max
  })
}


/** 严格测活：请求控制器 /proxies/<name>/delay，只有 HTTP 2xx 且 body.delay 为 >0 的数字才算活着。
 *  修复根因：apiGet 对 HTTP 404/504 会 resolve({message:...})（不 reject），导致拿错端口/未加载节点时 delay 恒 0 却按「测过」处理。 */
export async function probeDelaysStrict(
  names: string[],
  opts: { controllerPort: number; secret: string; testUrl: string; timeoutMs?: number; concurrency?: number; httpGet?: (url: string, headers: Record<string, string>, timeoutMs: number) => Promise<{ status: number; body: string }> }
): Promise<{ delays: Record<string, number>; aliveCount: number; samples: string[] }> {
  const timeoutMs = Math.max(1000, Number(opts.timeoutMs) || 5000)
  const conc = Math.max(1, Math.min(32, Number(opts.concurrency) || 16))
  const get = opts.httpGet || defaultControllerGet
  const delays: Record<string, number> = {}
  const samples: string[] = []
  let aliveCount = 0
  let idx = 0
  const headers: Record<string, string> = { Authorization: 'Bearer ' + String(opts.secret || '') }
  const q = '?url=' + encodeURIComponent(opts.testUrl) + '&timeout=' + timeoutMs
  const base = 'http://127.0.0.1:' + opts.controllerPort + '/proxies/'
  const run = async (): Promise<void> => {
    while (idx < names.length) {
      const n = names[idx++]
      try {
        const r = await get(base + encodeURIComponent(n) + '/delay' + q, headers, timeoutMs + 3000)
        if (r.status >= 200 && r.status < 300) {
          const j = JSON.parse(r.body)
          const d = Number(j && j.delay)
          delays[n] = Number.isFinite(d) && d > 0 ? d : 0
        } else {
          delays[n] = 0
          if (samples.length < 3) samples.push(n + ' HTTP ' + r.status + ': ' + r.body.slice(0, 120))
        }
      } catch (e: any) { delays[n] = 0; if (samples.length < 3) samples.push(n + ' ERR: ' + String(e && e.message || e)) }
      if (delays[n] > 0) aliveCount++
    }
  }
  await Promise.all(Array.from({ length: Math.min(conc, Math.max(1, names.length)) }, () => run()))
  return { delays, aliveCount, samples }
}

function defaultControllerGet(url: string, headers: Record<string, string>, timeoutMs: number): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      let b = ''
      res.on('data', (c) => { b += c })
      res.on('end', () => resolve({ status: Number(res.statusCode) || 0, body: b }))
    })
    req.on('error', reject)
    req.setTimeout(timeoutMs, () => { req.destroy(new Error('probe timeout')) })
  })
}
