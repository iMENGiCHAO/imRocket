/**
 * 订阅请求头与 Mux 参数归一（纯 TS，无 electron/node 依赖）。
 * 主进程设置校验、订阅抓取、配置生成与测试共用同一套规则。
 */

export interface SubHeadersResult {
  ok: boolean
  headers: Record<string, string>
  errors: string[]
}

export interface SubRequestOptions {
  userAgent: string
  headers: Record<string, string>
}

export const MAX_SUB_HEADERS = 20
export const MAX_HEADER_VALUE_LEN = 4096
const HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const CONTROL_RE = /[\x00-\x08\x0a-\x1f\x7f]/
// 这些头部由传输层或专用 UI 字段管理，允许用户自定义会破坏请求或产生歧义
const FORBIDDEN_HEADERS = new Set([
  'host', 'connection', 'content-length', 'transfer-encoding', 'upgrade',
  'proxy-authorization', 'proxy-connection', 'user-agent', 'te', 'trailer', 'keep-alive'
])

function rawEntries(input: unknown): Array<{ name: string; value: unknown; index: number }> {
  if (input == null) return []
  if (Array.isArray(input)) {
    return input.map((item: any, i) => ({
      name: String(item && typeof item === 'object' ? (item.name ?? item.key ?? '') : ''),
      value: item && typeof item === 'object' ? (item.value ?? item.val ?? '') : '',
      index: i + 1
    }))
  }
  if (typeof input === 'object') {
    return Object.keys(input as Record<string, unknown>).map((k, i) => ({ name: k, value: (input as Record<string, unknown>)[k], index: i + 1 }))
  }
  return [{ name: '', value: input, index: 1 }]
}

/** 校验并归一化自定义请求头（对象或 [{name,value}]）；键名大小写不敏感去重，禁止 Host/Connection/UA 等传输层头 */
export function normalizeSubHeaders(input: unknown): SubHeadersResult {
  const errors: string[] = []
  const headers: Record<string, string> = {}
  const byLower = new Map<string, string>()
  const entries = rawEntries(input)
  if (entries.length > MAX_SUB_HEADERS) errors.push('自定义请求头最多 ' + MAX_SUB_HEADERS + ' 项')
  for (const ent of entries) {
    const name = String(ent.name ?? '').trim()
    const value = String(ent.value ?? '').trim()
    if (!name) { errors.push('第 ' + ent.index + ' 项缺少请求头名称'); continue }
    if (!HEADER_NAME_RE.test(name)) { errors.push('请求头名称不合法：' + name.slice(0, 40)); continue }
    if (name.length > 64) { errors.push('请求头名称过长：' + name.slice(0, 40)); continue }
    const lower = name.toLowerCase()
    if (FORBIDDEN_HEADERS.has(lower)) { errors.push('不支持自定义请求头：' + name); continue }
    if (!value) { errors.push('请求头「' + name + '」的值不能为空'); continue }
    if (value.length > MAX_HEADER_VALUE_LEN) { errors.push('请求头「' + name + '」的值过长'); continue }
    if (CONTROL_RE.test(value)) { errors.push('请求头「' + name + '」的值包含非法控制字符'); continue }
    const prev = byLower.get(lower)
    if (prev && prev !== name) delete headers[prev]
    byLower.set(lower, name)
    headers[name] = value
  }
  return { ok: errors.length === 0, headers, errors }
}

/** 把多行「Name: Value」文本解析为请求头；空行与 # 注释忽略 */
export function parseHeaderLines(text: string): SubHeadersResult {
  const entries: Array<{ name: string; value: string }> = []
  const errors: string[] = []
  const lines = String(text ?? '').replace(/\r/g, '').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line || line.startsWith('#') || line.startsWith('//')) continue
    const idx = line.indexOf(':')
    if (idx <= 0) { errors.push('第 ' + (i + 1) + ' 行格式应为 Name: Value'); continue }
    entries.push({ name: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() })
  }
  const res = normalizeSubHeaders(entries)
  return { ok: errors.length === 0 && res.ok, headers: res.headers, errors: [...errors, ...res.errors] }
}

/** 归一化请求头对象为编辑文本（每行 Name: Value） */
export function headersToLines(input: unknown): string {
  const res = normalizeSubHeaders(input)
  return Object.keys(res.headers).map((k) => k + ': ' + res.headers[k]).join('\n')
}

/** User-Agent 清洗：去首尾空白、禁控制字符（含 CR/LF），超长截断；无效返回空串 */
export function sanitizeUserAgent(raw: unknown): string {
  const s = String(raw ?? '').trim()
  if (!s || CONTROL_RE.test(s)) return ''
  return s.slice(0, 256)
}

/** 订阅抓取时的有效 UA 与请求头：单订阅非空覆盖全局默认，最终校验后返回安全副本 */
export function resolveSubRequest(sub: any, settings: any): SubRequestOptions {
  const subUa = sanitizeUserAgent(sub && sub.userAgent)
  const globalUa = sanitizeUserAgent(settings && settings.subUserAgent)
  const subHeaders = normalizeSubHeaders(sub && sub.headers)
  const globalHeaders = normalizeSubHeaders(settings && settings.subHeaders)
  const useSub = !!(sub && sub.headers && typeof sub.headers === 'object' && Object.keys(sub.headers).length > 0)
  return {
    userAgent: subUa || globalUa,
    headers: useSub ? subHeaders.headers : globalHeaders.headers
  }
}

export type MuxProtocol = 'smux' | 'yamux' | 'h2mux'
export interface MuxSettings {
  enable: boolean
  protocol: MuxProtocol
  maxConnections: number
  minStreams: number
  padding: boolean
  statistic: boolean
}

export const MUX_PROTOCOLS: MuxProtocol[] = ['smux', 'yamux', 'h2mux']
export const DEFAULT_MUX_SETTINGS: MuxSettings = {
  enable: false,
  protocol: 'smux',
  maxConnections: 8,
  minStreams: 8,
  padding: false,
  statistic: false
}
// mihomo 中支持 smux 的 TCP 类协议（QUIC/UDP 类代理不带）
const SMUX_PROTOCOLS = new Set(['ss', 'vmess', 'vless', 'trojan', 'socks5', 'http'])

function clampInt(v: unknown, min: number, max: number, def: number): number {
  const n = Math.round(Number(v))
  if (!Number.isFinite(n)) return def
  return Math.max(min, Math.min(max, n))
}

export function normalizeMuxSettings(input: unknown): MuxSettings {
  const o = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const proto = String(o.protocol ?? '').toLowerCase()
  return {
    enable: o.enable === true,
    protocol: (MUX_PROTOCOLS as string[]).includes(proto) ? proto as MuxProtocol : DEFAULT_MUX_SETTINGS.protocol,
    maxConnections: clampInt(o.maxConnections, 1, 128, DEFAULT_MUX_SETTINGS.maxConnections),
    minStreams: clampInt(o.minStreams, 1, 64, DEFAULT_MUX_SETTINGS.minStreams),
    padding: o.padding === true,
    statistic: o.statistic === true
  }
}

/**
 * 把共享 Mux 设置落到代理对象：全局关闭时保留/归一节点自带 smux；
 * 全局开启时对支持 smux 的协议补齐参数（节点自带协议与参数优先，缺省用全局默认）。
 */
export function applyMuxToProxies(proxies: any[], input: unknown): void {
  const cfg = normalizeMuxSettings(input)
  for (const p of proxies) {
    if (!p || typeof p !== 'object' || !SMUX_PROTOCOLS.has(String(p.type || '').toLowerCase())) continue
    const raw = p.smux && typeof p.smux === 'object' ? { ...p.smux } : null
    if (!raw && !cfg.enable) continue
    const ex = raw || {}
    if (ex.enabled === undefined && ex.enable !== undefined) ex.enabled = !!ex.enable
    delete ex.enable
    const on = ex.enabled === true || (ex.enabled !== false && cfg.enable)
    if (!on) {
      if (raw) p.smux = { ...ex, enabled: false }
      continue
    }
    if (!cfg.enable) {
      // 全局关闭：只保留并归一节点自带的显式字段，不用全局默认值把缺省项固化下来
      const out: any = { ...ex, enabled: true }
      if (out.protocol !== undefined) {
        const proto = String(out.protocol).toLowerCase()
        out.protocol = (MUX_PROTOCOLS as string[]).includes(proto) ? proto : 'smux'
      }
      if (out['max-connections'] !== undefined) out['max-connections'] = clampInt(out['max-connections'], 1, 128, 8)
      if (out['min-streams'] !== undefined) out['min-streams'] = clampInt(out['min-streams'], 1, 64, 8)
      if (out.padding !== undefined) out.padding = out.padding === true
      if (out.statistic !== undefined) out.statistic = out.statistic === true
      p.smux = out
      continue
    }
    const proto = String(ex.protocol || cfg.protocol).toLowerCase()
    p.smux = {
      enabled: true,
      protocol: (MUX_PROTOCOLS as string[]).includes(proto) ? proto : cfg.protocol,
      'max-connections': clampInt(ex['max-connections'], 1, 128, cfg.maxConnections),
      'min-streams': clampInt(ex['min-streams'], 1, 64, cfg.minStreams),
      padding: typeof ex.padding === 'boolean' ? ex.padding : cfg.padding,
      statistic: typeof ex.statistic === 'boolean' ? ex.statistic : cfg.statistic
    }
  }
}
