/**
 * DNS 进阶配置的纯校验/归一化模块（不依赖 electron / node 内置模块）。
 * 主进程（dns:set 校验、buildDnsConfig 透传）与渲染层（DNS 设置页即时校验）共用，
 * 保证 UI 校验与落盘/生成配置使用同一套规则，避免「界面能存、内核起不来」。
 */

export type DnsResult<T> = { ok: true; value: T } | { ok: false; error: string }

export interface DnsPolicyRow {
  match: string
  servers: string | string[]
}

const ok = <T>(value: T): DnsResult<T> => ({ ok: true, value })
const err = <T = never>(error: string): DnsResult<T> => ({ ok: false, error })

const POLICY_MAX_KEYS = 200
const POLICY_MAX_SERVERS = 16
const FAKE_FILTER_MAX = 500
const FALLBACK_IPCIDR_MAX = 100
const SERVER_LIST_MAX = 32

const INVALID_CHARS = /[\s,|<>"'\\]/
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

/** 严格 IPv4（四段十进制，每段 0–255，拒绝前导零） */
export function isIPv4(raw: string): boolean {
  const s = String(raw || '')
  const parts = s.split('.')
  if (parts.length !== 4) return false
  return parts.every((p) => /^\d{1,3}$/.test(p) && (p === '0' || !p.startsWith('0')) && Number(p) <= 255)
}

/** 严格 IPv6（支持 :: 压缩与末尾 IPv4 映射） */
export function isIPv6(raw: string): boolean {
  const s = String(raw || '')
  if (!s || !s.includes(':') || !/^[0-9a-fA-F:.]+$/.test(s)) return false
  const parseGroups = (part: string, allowV4Tail: boolean): number | null => {
    if (!part) return 0
    const pieces = part.split(':')
    let count = 0
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i]
      if (!p) return null
      if (p.includes('.')) {
        if (!allowV4Tail || i !== pieces.length - 1 || !isIPv4(p)) return null
        count += 2
      } else if (/^[0-9a-fA-F]{1,4}$/.test(p)) {
        count += 1
      } else return null
    }
    return count
  }
  const halves = s.split('::')
  if (halves.length > 2) return false
  if (halves.length === 2) {
    const left = parseGroups(halves[0], false)
    const right = parseGroups(halves[1], true)
    return left != null && right != null && left + right < 8
  }
  return parseGroups(s, true) === 8
}

function normalizeHostname(raw: string): string | null {
  const s = String(raw || '').toLowerCase().replace(/\.$/, '')
  if (!s || s.length > 253) return null
  const labels = s.split('.')
  if (labels.some((l) => !l || l.length > 63 || !/^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(l))) return null
  return s
}

function parsePort(raw: string): number | null {
  if (!/^\d{1,5}$/.test(raw)) return null
  const n = Number(raw)
  return n >= 1 && n <= 65535 ? n : null
}

/** 校验单个 DNS 上游地址：IP / IP:port / IPv6 / 常见加密 DNS URL / system / dhcp://网卡，可带 #策略 后缀 */
export function validateDnsServer(raw: unknown): DnsResult<string> {
  const s = String(raw ?? '').trim()
  if (!s) return err('DNS 地址不能为空')
  if (s.length > 512) return err('DNS 地址过长')
  if (CONTROL_CHARS.test(s) || INVALID_CHARS.test(s) || s.includes('@')) return err('DNS 地址包含非法字符')
  if (s.toLowerCase() === 'system') return ok('system')
  const firstHash = s.indexOf('#')
  if (firstHash >= 0 && (firstHash === s.length - 1 || s.indexOf('#', firstHash + 1) >= 0)) return err('DNS 地址包含非法字符')

  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(.*)$/.exec(s)
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase()
    const rest = schemeMatch[2]
    if (!['udp', 'tcp', 'tls', 'quic', 'h3', 'http', 'https', 'dhcp'].includes(scheme)) {
      return err(`不支持的 DNS 协议：${scheme}`)
    }
    if (scheme === 'dhcp') {
      const iface = rest.split('#')[0]
      if (!iface || !/^[A-Za-z0-9_.:-]{1,32}$/.test(iface)) return err('DHCP 网卡名称格式无效')
      return ok('dhcp://' + iface)
    }
    try {
      const u = new URL(s)
      if (!u.hostname) return err('DNS 地址格式无效')
    } catch {
      return err('DNS 地址格式无效')
    }
    return ok(scheme + '://' + rest)
  }

  let base = s
  let suffix = ''
  const hashAt = s.indexOf('#')
  if (hashAt >= 0) {
    base = s.slice(0, hashAt)
    suffix = s.slice(hashAt + 1)
    if (!suffix || suffix.includes('#') || suffix.length > 80) return err('DNS 地址格式无效')
  }
  if (!base) return err('DNS 地址格式无效')

  const bracket = /^\[([0-9a-fA-F:.]+)\](?::([^:]+))?$/.exec(base)
  if (bracket) {
    if (!isIPv6(bracket[1])) return err('DNS 地址格式无效')
    if (bracket[2] !== undefined && parsePort(bracket[2]) == null) return err('DNS 端口无效')
    return ok(`[${bracket[1]}]${bracket[2] ? ':' + bracket[2] : ''}${suffix ? '#' + suffix : ''}`)
  }
  if (isIPv6(base)) return ok(base + (suffix ? '#' + suffix : ''))
  if (base.includes('[') || base.includes(']')) return err('DNS 地址格式无效')

  const parts = base.split(':')
  if (parts.length > 2) return err('DNS 地址格式无效')
  const host = parts[0]
  let hostNorm = ''
  if (isIPv4(host)) hostNorm = host
  else {
    const hn = normalizeHostname(host)
    if (!hn) return err('DNS 地址格式无效')
    hostNorm = hn
  }
  let portPart = ''
  if (parts.length === 2) {
    const port = parsePort(parts[1])
    if (port == null) return err('DNS 端口无效')
    portPart = ':' + port
  }
  return ok(hostNorm + portPart + (suffix ? '#' + suffix : ''))
}

/** 校验默认 DNS（mihomo 要求 default-nameserver 必须是 IP，可带端口） */
export function validateDnsIp(raw: unknown): DnsResult<string> {
  const s = String(raw ?? '').trim()
  if (!s) return err('默认 DNS 不能为空')
  if (s.length > 128 || CONTROL_CHARS.test(s) || INVALID_CHARS.test(s) || s.includes('@')) return err('默认 DNS 包含非法字符')
  const bracket = /^\[([0-9a-fA-F:.]+)\](?::([^:]+))?$/.exec(s)
  if (bracket) {
    if (!isIPv6(bracket[1])) return err('默认 DNS 必须是 IP 地址（可带端口）')
    if (bracket[2] !== undefined) {
      const port = parsePort(bracket[2])
      if (port == null) return err('默认 DNS 端口无效')
      return ok(`[${bracket[1]}]:${port}`)
    }
    return ok(`[${bracket[1]}]`)
  }
  if (isIPv6(s)) return ok(s)
  const parts = s.split(':')
  if (parts.length > 2) return err('默认 DNS 必须是 IP 地址（可带端口）')
  if (!isIPv4(parts[0])) return err('默认 DNS 必须是 IP 地址（可带端口）')
  if (parts.length === 2) {
    const port = parsePort(parts[1])
    if (port == null) return err('默认 DNS 端口无效')
    return ok(parts[0] + ':' + port)
  }
  return ok(parts[0])
}

/** 校验域名匹配规则：geosite:/rule-set:/domain:、+.example.com、*.example.com、time.*.com 或普通域名 */
export function validateDnsMatcher(raw: unknown): DnsResult<string> {
  const s = String(raw ?? '').trim()
  if (!s) return err('匹配规则不能为空')
  if (s.length > 253) return err('匹配规则过长')
  if (CONTROL_CHARS.test(s) || INVALID_CHARS.test(s)) return err('匹配规则包含非法字符')
  const low = s.toLowerCase().replace(/\.$/, '')
  const special = /^(geosite|rule-set|domain):(.*)$/.exec(low)
  if (special) {
    const kind = special[1]
    const name = special[2]
    if (!name) return err('匹配规则格式无效')
    if (kind === 'domain') {
      const hn = name.includes('*') ? null : normalizeHostname(name)
      if (!hn) return err('匹配规则格式无效')
      return ok('domain:' + hn)
    }
    if (!/^[a-z0-9](?:[a-z0-9_.-]{0,62}[a-z0-9])?$/.test(name) || name.includes('..')) return err('匹配规则格式无效')
    return ok(kind + ':' + name)
  }
  const plus = low.startsWith('+.')
  const body = plus ? low.slice(2) : low
  if (!body) return err('匹配规则格式无效')
  const labels = body.split('.')
  if (labels.length > 20) return err('匹配规则格式无效')
  for (const label of labels) {
    if (!label) return err('匹配规则格式无效')
    if (label === '*') continue
    if (!/^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label)) return err(`域名标签「${label}」格式无效`)
  }
  if (labels.length === 1 && labels[0] === '*') return err('匹配规则格式无效')
  return ok((plus ? '+.' : '') + labels.join('.'))
}

function isCidr(raw: unknown): DnsResult<string> {
  const s = String(raw ?? '').trim()
  if (!s || s.length > 80 || CONTROL_CHARS.test(s) || INVALID_CHARS.test(s)) return err('CIDR 格式无效')
  const parts = s.split('/')
  if (parts.length !== 2) return err('CIDR 格式无效（示例 240.0.0.0/4）')
  const [addr, prefixStr] = parts
  if (!/^\d{1,3}$/.test(prefixStr)) return err('CIDR 前缀无效')
  const prefix = Number(prefixStr)
  if (isIPv4(addr)) {
    if (prefix > 32) return err('CIDR 前缀无效')
    return ok(addr + '/' + prefix)
  }
  if (isIPv6(addr)) {
    if (prefix > 128) return err('CIDR 前缀无效')
    return ok(addr + '/' + prefix)
  }
  return err('CIDR 格式无效（示例 240.0.0.0/4）')
}

/** 校验 fake-ip 地址段（必须为 CIDR） */
export function validateFakeIpRange(raw: unknown): DnsResult<string> {
  const s = String(raw ?? '').trim()
  if (!s) return err('fake-ip 地址段不能为空')
  const r = isCidr(s)
  if (!r.ok) return err('fake-ip 地址段格式无效（示例 198.18.0.1/16）')
  return r
}

/** 校验 fallback-filter.geoip-code */
export function validateCountryCode(raw: unknown): DnsResult<string> {
  const s = String(raw ?? '').trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(s)) return err('国家代码应为 2 位字母')
  return ok(s)
}

function splitListInput(input: unknown): string[] | null {
  if (input == null) return []
  if (Array.isArray(input)) return input.map((x) => String(x ?? '').trim()).filter(Boolean)
  if (typeof input === 'string') return input.split(/[,\n，|]/).map((x) => x.trim()).filter(Boolean)
  return null
}

/** 校验并归一化 DNS 服务器列表（nameserver / fallback / proxyServerNameserver） */
export function normalizeDnsServerList(input: unknown, label = 'DNS 地址'): DnsResult<string[]> {
  const list = splitListInput(input)
  if (!list) return err(`${label}列表格式无效`)
  if (list.length > SERVER_LIST_MAX) return err(`${label}最多 ${SERVER_LIST_MAX} 条`)
  const out: string[] = []
  for (let i = 0; i < list.length; i++) {
    const r = validateDnsServer(list[i])
    if (!r.ok) return err(`${label}第 ${i + 1} 项：${r.error}`)
    if (!out.includes(r.value)) out.push(r.value)
  }
  return ok(out)
}

/** 校验并归一化默认 DNS 列表（仅 IP，可带端口） */
export function normalizeDnsIpList(input: unknown): DnsResult<string[]> {
  const list = splitListInput(input)
  if (!list) return err('默认 DNS 列表格式无效')
  if (list.length > SERVER_LIST_MAX) return err(`默认 DNS 最多 ${SERVER_LIST_MAX} 条`)
  const out: string[] = []
  for (let i = 0; i < list.length; i++) {
    const r = validateDnsIp(list[i])
    if (!r.ok) return err(`默认 DNS 第 ${i + 1} 项：${r.error}`)
    if (!out.includes(r.value)) out.push(r.value)
  }
  return ok(out)
}

/**
 * 校验并归一化 nameserver-policy：
 * 接受 Record<匹配规则, string | string[]>；合并归一化后重名的键；每个匹配最多 16 个 DNS。
 */
export function normalizeNameserverPolicy(input: unknown): DnsResult<Record<string, string[]>> {
  if (input == null) return ok({})
  if (typeof input !== 'object' || Array.isArray(input)) return err('域名策略格式无效')
  const entries = Object.entries(input as Record<string, unknown>)
  if (entries.length > POLICY_MAX_KEYS) return err(`域名策略最多 ${POLICY_MAX_KEYS} 条`)
  const out: Record<string, string[]> = {}
  for (const [rawKey, rawVal] of entries) {
    const keyRes = validateDnsMatcher(rawKey)
    if (!keyRes.ok) return err(`域名策略「${String(rawKey).slice(0, 60)}」：${keyRes.error}`)
    const key = keyRes.value
    const servers = splitListInput(rawVal)
    if (!servers || !servers.length) return err(`域名策略「${key}」：至少填写一个 DNS 地址`)
    if (servers.length > POLICY_MAX_SERVERS) return err(`域名策略「${key}」最多 ${POLICY_MAX_SERVERS} 个 DNS 地址`)
    const list: string[] = out[key] || []
    for (const rawServer of servers) {
      const sRes = validateDnsServer(rawServer)
      if (!sRes.ok) return err(`域名策略「${key}」：${sRes.error}`)
      if (!list.includes(sRes.value)) list.push(sRes.value)
    }
    if (list.length > POLICY_MAX_SERVERS) return err(`域名策略「${key}」最多 ${POLICY_MAX_SERVERS} 个 DNS 地址`)
    out[key] = list
  }
  return ok(out)
}

/** 校验并归一化 DNS 设置页的结构化域名策略行（空行跳过，重复匹配规则报错） */
export function normalizePolicyRows(rows: unknown): DnsResult<Record<string, string[]>> {
  if (!Array.isArray(rows)) return err('域名策略格式无效')
  if (rows.length > POLICY_MAX_KEYS) return err(`域名策略最多 ${POLICY_MAX_KEYS} 条`)
  const out: Record<string, string[]> = {}
  for (let i = 0; i < rows.length; i++) {
    const row = (rows[i] || {}) as DnsPolicyRow
    const rawMatch = String(row.match ?? '').trim()
    const rawServers = row.servers
    const serverText = Array.isArray(rawServers) ? rawServers.join(',') : String(rawServers ?? '')
    if (!rawMatch && !serverText.trim()) continue
    if (!rawMatch) return err(`域名策略第 ${i + 1} 行：匹配规则不能为空`)
    const keyRes = validateDnsMatcher(rawMatch)
    if (!keyRes.ok) return err(`域名策略第 ${i + 1} 行：${keyRes.error}`)
    const key = keyRes.value
    if (Object.prototype.hasOwnProperty.call(out, key)) return err(`域名策略第 ${i + 1} 行：匹配规则「${key}」重复`)
    const servers = splitListInput(rawServers)
    if (!servers || !servers.length) return err(`域名策略第 ${i + 1} 行：至少填写一个 DNS 地址`)
    if (servers.length > POLICY_MAX_SERVERS) return err(`域名策略第 ${i + 1} 行：最多 ${POLICY_MAX_SERVERS} 个 DNS 地址`)
    const list: string[] = []
    for (const rawServer of servers) {
      const sRes = validateDnsServer(rawServer)
      if (!sRes.ok) return err(`域名策略第 ${i + 1} 行：${sRes.error}`)
      if (!list.includes(sRes.value)) list.push(sRes.value)
    }
    out[key] = list
  }
  return ok(out)
}

/** 校验并归一化 fake-ip-filter（空列表表示使用内置默认保护列表） */
export function normalizeFakeIpFilter(input: unknown): DnsResult<string[]> {
  const list = splitListInput(input)
  if (!list) return err('fake-ip 过滤列表格式无效')
  if (list.length > FAKE_FILTER_MAX) return err(`fake-ip 过滤列表最多 ${FAKE_FILTER_MAX} 条`)
  const out: string[] = []
  for (let i = 0; i < list.length; i++) {
    const r = validateDnsMatcher(list[i])
    if (!r.ok) return err(`fake-ip 过滤规则第 ${i + 1} 条：${r.error}`)
    if (!out.includes(r.value)) out.push(r.value)
  }
  return ok(out)
}

/** 校验并归一化 fallback-filter.ipcidr（空列表表示使用默认 240.0.0.0/4） */
export function normalizeFallbackIpcidr(input: unknown): DnsResult<string[]> {
  const list = splitListInput(input)
  if (!list) return err('回退 IP 段列表格式无效')
  if (list.length > FALLBACK_IPCIDR_MAX) return err(`回退 IP 段最多 ${FALLBACK_IPCIDR_MAX} 条`)
  const out: string[] = []
  for (let i = 0; i < list.length; i++) {
    const r = isCidr(list[i])
    if (!r.ok) return err(`回退 IP 段第 ${i + 1} 条：${r.error}`)
    if (!out.includes(r.value)) out.push(r.value)
  }
  return ok(out)
}

/**
 * 校验 dns:set 提交的部分更新：
 * - 已知字段严格校验并归一化；
 * - 未识别字段原样透传（保证前后端/未来版本字段在保存与往返中不丢失）；
 * - 原型污染键直接忽略。
 */
export function normalizeDnsPatch(patch: unknown): DnsResult<Record<string, any>> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return err('DNS 设置格式无效')
  const src = patch as Record<string, any>
  const out: Record<string, any> = {}
  for (const key of Object.keys(src)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    const v = src[key]
    if (key === 'enable' || key === 'ipv6' || key === 'respectRules' || key === 'fallbackFilterGeoip') {
      if (typeof v !== 'boolean') return err(`字段 ${key} 应为布尔值`)
      out[key] = v
    } else if (key === 'enhancedMode') {
      if (v !== 'fake-ip' && v !== 'redir-host') return err('增强模式只支持 fake-ip 或 redir-host')
      out[key] = v
    } else if (key === 'nameserver' || key === 'fallback' || key === 'proxyServerNameserver') {
      const label = key === 'nameserver' ? '名称服务器' : key === 'fallback' ? '备用 DNS' : '代理 DNS'
      const r = normalizeDnsServerList(v, label)
      if (!r.ok) return r
      out[key] = r.value
    } else if (key === 'defaultNameserver') {
      const r = normalizeDnsIpList(v)
      if (!r.ok) return r
      out[key] = r.value
    } else if (key === 'fallbackFilterGeoipCode') {
      const r = validateCountryCode(v)
      if (!r.ok) return r
      out[key] = r.value
    } else if (key === 'nameserverPolicy') {
      const r = normalizeNameserverPolicy(v)
      if (!r.ok) return r
      out[key] = r.value
    } else if (key === 'fakeIpFilter') {
      const r = normalizeFakeIpFilter(v)
      if (!r.ok) return r
      out[key] = r.value
    } else if (key === 'fallbackFilterIpcidr') {
      const r = normalizeFallbackIpcidr(v)
      if (!r.ok) return r
      out[key] = r.value
    } else if (key === 'fakeIpRange') {
      const r = validateFakeIpRange(v)
      if (!r.ok) return r
      out[key] = r.value
    } else if (key === 'preset') {
      if (v == null) out[key] = ''
      else if (typeof v === 'string' && /^[a-z0-9_-]{0,32}$/i.test(v.trim())) out[key] = v.trim()
      else return err('DNS 预设标识格式无效')
    } else {
      out[key] = v
    }
  }
  return ok(out)
}