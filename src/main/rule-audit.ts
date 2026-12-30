/**
 * v0.9.5 规则体检引擎（纯函数；无 Electron / 网络依赖，可直接单测）
 *
 * 输入：mihomo `/rules` 的规则列表与 `/connections` 的连接样本（字段可能不齐）。
 * 输出：命中/未命中、被遮挡、冲突、精简建议，以及按策略/类型的统计。
 *
 * 口径约定：
 *  - 连接样本只覆盖「当前在线连接」，未命中不等于规则无用；所有结论都带样本局限说明。
 *  - 无法本地判定的规则（GEOIP/GEOSITE/RULE-SET/AND/OR/NOT 等）保守处理，不参与遮挡推断。
 *  - MATCH/FINAL 为兜底规则，永远不进删除/降级建议。
 */

export interface AuditRuleInput {
  type: string
  payload: string
  proxy: string
  size?: number
  /** 内核 /rules 的 extra 字段（hitCount / hitAt / missCount）：规则归因用 */
  extra?: {
    hitCount?: number
    hitAt?: string
    missCount?: number
    disabled?: boolean
  }
  /** 扁平化兼容：直接传 hitCount / missCount */
  hitCount?: number
  missCount?: number
}

export interface AuditConnectionInput {
  host?: string
  destinationIP?: string
  destinationPort?: string | number
  network?: string
  rule?: string
  rulePayload?: string
  chains?: string[]
  upload?: number
  download?: number
}

export type AuditConfidence = 'high' | 'medium' | 'low'

export interface UnhitEntry {
  index: number
  type: string
  payload: string
  proxy: string
  size?: number
  confidence: AuditConfidence
  note: string
}

export interface ShadowedEntry {
  index: number
  type: string
  payload: string
  proxy: string
  shadowedBy: number
  reason: string
}

export interface ConflictEntry {
  kind: 'same-payload-different-proxy' | 'same-match-condition-different-proxy'
  indexes: number[]
  type: string
  payload: string
  proxies: string[]
  reason: string
}

export interface AuditSuggestion {
  index: number
  action: 'delete' | 'merge' | 'observe' | 'order'
  type: string
  payload: string
  proxy: string
  reason: string
  /** 流量归因附加字段（旧调用方可不关心） */
  hits?: number
  bytes?: number
  kernelHits?: number | null
  confidence?: AuditConfidence
}

export interface RuleCoverage {
  totalConnections: number
  unmatchedRuleCount: number
  rate: number
}

export interface RuleAuditResult {
  total: number
  hitCount: number
  unhitCount: number
  unhit: UnhitEntry[]
  shadowed: ShadowedEntry[]
  conflicts: ConflictEntry[]
  suggestions: AuditSuggestion[]
  byStrategy: Record<string, number>
  byType: Record<string, number>
  hitRate: number
  coverage: RuleCoverage
  generatedAt: string
}

/** 规则大类：便于按维度遮挡分析 */
export type RuleClass = 'domain' | 'ip' | 'port' | 'process' | 'geo' | 'rule-set' | 'logical' | 'final' | 'other'

const DOMAIN_TYPES = new Set(['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-WILDCARD', 'DOMAIN-REGEX'])
const IP_TYPES = new Set(['IP-CIDR', 'IP-CIDR6', 'IP-ASN'])
const PORT_TYPES = new Set(['DST-PORT', 'SRC-PORT'])
const PROCESS_TYPES = new Set(['PROCESS-NAME', 'PROCESS-PATH'])
const GEO_TYPES = new Set(['GEOIP', 'GEOSITE'])
const RULE_SET_TYPES = new Set(['RULE-SET', 'RULE-SET-PROVIDER'])
const LOGICAL_TYPES = new Set(['AND', 'OR', 'NOT', 'IN-TYPE'])
const FINAL_TYPES = new Set(['MATCH', 'FINAL'])

/**
 * mihomo 内核 /rules 返回的是驼峰类型名（DomainSuffix / GeoSite / IPCIDR / DstPort…），
 * 而规则文件里写的是大写连字符（DOMAIN-SUFFIX / GEOSITE / IP-CIDR / DST-PORT）。
 * 统一归一成大写连字符，避免类型判类/匹配漏判。
 */
const TYPE_ALIASES: Record<string, string> = {
  DOMAINSUFFIX: 'DOMAIN-SUFFIX',
  DOMAINKEYWORD: 'DOMAIN-KEYWORD',
  DOMAINWILDCARD: 'DOMAIN-WILDCARD',
  DOMAINREGEX: 'DOMAIN-REGEX',
  IPCIDR: 'IP-CIDR',
  IPCIDR6: 'IP-CIDR6',
  IPASN: 'IP-ASN',
  SRCIPCIDR: 'SRC-IP-CIDR',
  DSTPORT: 'DST-PORT',
  SRCPORT: 'SRC-PORT',
  PROCESSNAME: 'PROCESS-NAME',
  PROCESSPATH: 'PROCESS-PATH',
  RULESET: 'RULE-SET',
  RULESETPROVIDER: 'RULE-SET',
  INTYPE: 'IN-TYPE',
  SUBRULE: 'SUB-RULE',
  SRCGEOIP: 'SRC-GEOIP'
}

/** 规则类型归一化：驼峰/下划线/短横线统一样式 */
export function normalizeRuleType(type: string): string {
  const raw = String(type || '').trim().toUpperCase().replace(/[_\s]+/g, '-')
  return TYPE_ALIASES[raw] || raw
}

/** 规则类型归一化：归入 domain/ip/port/process/geo/rule-set/logical/final/other */
export function classifyRuleType(type: string): RuleClass {
  const t = normalizeRuleType(type)
  if (FINAL_TYPES.has(t)) return 'final'
  if (DOMAIN_TYPES.has(t)) return 'domain'
  if (IP_TYPES.has(t)) return 'ip'
  if (PORT_TYPES.has(t)) return 'port'
  if (PROCESS_TYPES.has(t)) return 'process'
  if (GEO_TYPES.has(t)) return 'geo'
  if (RULE_SET_TYPES.has(t)) return 'rule-set'
  if (LOGICAL_TYPES.has(t)) return 'logical'
  return 'other'
}

function normType(type: string): string {
  return normalizeRuleType(type)
}

function normPayload(payload: string): string {
  return String(payload || '').trim().toLowerCase().replace(/\.$/, '')
}

/** 规则匹配条件键（不含策略）：用于重复与冲突分组 */
export function ruleKey(rule: AuditRuleInput): string {
  return `${normType(rule.type)}::${normPayload(rule.payload)}`
}

function identityKey(rule: AuditRuleInput): string {
  return `${ruleKey(rule)}::${String(rule.proxy || '').trim()}`
}

function v4ToInt(ip: string): number | null {
  const p = String(ip || '').trim().split('.')
  if (p.length !== 4) return null
  let n = 0
  for (const x of p) {
    if (!/^\d{1,3}$/.test(x)) return null
    const v = Number(x)
    if (v < 0 || v > 255) return null
    n = n * 256 + v
  }
  return n >>> 0
}

export function parseCidr(cidr: string): { base: number; mask: number; bits: number } | null {
  const [base, bitsRaw] = String(cidr || '').split('/')
  const bits = Number(bitsRaw)
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return null
  const b = v4ToInt(base)
  if (b === null) return null
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
  return { base: b, mask, bits }
}

/** child 网段是否被 parent 网段包含（仅 IPv4；无法判定返回 null） */
function cidrSubset(childCidr: string, parentCidr: string): boolean | null {
  const c = parseCidr(childCidr)
  const p = parseCidr(parentCidr)
  if (!c || !p) return null
  if (p.bits > c.bits) return null
  return (c.base & p.mask) === (p.base & p.mask)
}

function domainSubset(child: string, parent: string): boolean {
  if (!child || !parent) return false
  return child === parent || child.endsWith('.' + parent)
}

function wildcardToRe(pattern: string): RegExp {
  const esc = String(pattern || '').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp('^' + esc + '$', 'i')
}

function parsePortRange(payload: string): { lo: number; hi: number } | null {
  const m = String(payload || '').trim().match(/^(\d+)(?:-(\d+))?$/)
  if (!m) return null
  const lo = Number(m[1])
  const hi = m[2] ? Number(m[2]) : lo
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null
  return { lo, hi }
}

/** 连接主机名：优先扁平字段，其次嵌套 metadata；去尾点、小写 */
function connHost(conn: AuditConnectionInput): string {
  const meta = (conn as { metadata?: Record<string, unknown> }).metadata
  const host = String(conn.host ?? meta?.host ?? '').trim().toLowerCase().replace(/\.$/, '')
  if (host) return host
  return String(conn.destinationIP ?? meta?.destinationIP ?? '').trim().toLowerCase().replace(/\.$/, '')
}

function connPort(conn: AuditConnectionInput): number {
  const meta = (conn as { metadata?: Record<string, unknown> }).metadata
  const p = Number(conn.destinationPort ?? meta?.destinationPort ?? 0)
  return Number.isFinite(p) && p > 0 ? Math.trunc(p) : 0
}

/**
 * 单条规则对连接的保守匹配：
 *  - 明确可判定返回 true/false；
 *  - 复杂逻辑 / 规则集 / 内核侧规则（GEOIP 等）返回 null 表示未知。
 */
export function ruleMatchesConnection(rule: AuditRuleInput, conn: AuditConnectionInput): boolean | null {
  if (!rule || !conn) return null
  const type = normType(rule.type)
  const payload = normPayload(rule.payload)
  if (FINAL_TYPES.has(type)) return true
  const host = connHost(conn)
  const port = connPort(conn)
  switch (type) {
    case 'DOMAIN': return !!host && host === payload
    case 'DOMAIN-SUFFIX': return !!host && (host === payload || host.endsWith('.' + payload))
    case 'DOMAIN-KEYWORD': return !!host && host.includes(payload)
    case 'DOMAIN-WILDCARD': {
      try { return !!host && wildcardToRe(rule.payload).test(host) } catch { return null }
    }
    case 'DOMAIN-REGEX': {
      try { return !!host && new RegExp(rule.payload, 'i').test(host) } catch { return null }
    }
    case 'IP-CIDR':
    case 'IP-CIDR6': {
      const ip = /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host : String(conn.destinationIP || '').trim()
      if (!ip) return false
      const c = parseCidr(`${ip}/${type === 'IP-CIDR6' ? '128' : '32'}`)
      const r = parseCidr(rule.payload)
      if (!c || !r) return null
      return (c.base & r.mask) === (r.base & r.mask)
    }
    case 'DST-PORT': {
      if (!port) return null
      const r = parsePortRange(rule.payload)
      return r ? port >= r.lo && port <= r.hi : null
    }
    case 'SRC-PORT': return null
    case 'PROCESS-NAME':
    case 'PROCESS-PATH': return null
    default: return null
  }
}

/** 受保护规则：不参与删除/降级建议 */
function isProtected(rule: AuditRuleInput): boolean {
  const cls = classifyRuleType(rule.type)
  return cls === 'geo' || cls === 'rule-set' || cls === 'logical' || cls === 'final'
}

function normalizeRules(input: AuditRuleInput[] | { rules?: AuditRuleInput[] } | undefined | null): AuditRuleInput[] {
  if (!input) return []
  if (Array.isArray(input)) return input.filter((r): r is AuditRuleInput => !!r && typeof r === 'object')
  if (Array.isArray(input.rules)) return input.rules.filter((r): r is AuditRuleInput => !!r && typeof r === 'object')
  return []
}

function normalizeConnections(input: AuditConnectionInput[] | { connections?: AuditConnectionInput[] } | undefined | null): AuditConnectionInput[] {
  if (!input) return []
  if (Array.isArray(input)) return input.filter((c): c is AuditConnectionInput => !!c && typeof c === 'object')
  if (Array.isArray(input.connections)) return input.connections.filter((c): c is AuditConnectionInput => !!c && typeof c === 'object')
  return []
}

/** 在规则列表里定位连接命中的规则下标；先按连接自带的 rule/rulePayload 对齐，再做保守匹配兜底 */
function locateRuleIndex(rules: AuditRuleInput[], conn: AuditConnectionInput): number | null {
  const rt = normType(conn.rule || '')
  const rp = normPayload(conn.rulePayload || '')
  if (rt && rp) {
    const byName = rules.findIndex((r) => normType(r.type) === rt && normPayload(r.payload) === rp)
    if (byName >= 0) return byName
  }
  for (let i = 0; i < rules.length; i++) {
    const m = ruleMatchesConnection(rules[i], conn)
    if (m === true) return i
  }
  return null
}

/** 规则体检主入口：传入 `{rules, connections}` 或已归一化的两个数组 */
export function auditRules(
  rules?: AuditRuleInput[] | { rules?: AuditRuleInput[]; connections?: AuditConnectionInput[] },
  connections?: AuditConnectionInput[]
): RuleAuditResult {
  const ruleList = normalizeRules(rules)
  const connList = connections
    ? normalizeConnections(connections)
    : normalizeConnections((rules as { connections?: AuditConnectionInput[] } | null | undefined)?.connections)

  const hitSet = new Set<number>()
  let unmatchedRuleCount = 0

  for (const conn of connList) {
    if (!String(conn.rule || '').trim()) unmatchedRuleCount++
    const idx = locateRuleIndex(ruleList, conn)
    if (idx !== null) hitSet.add(idx)
  }

  const unhit: UnhitEntry[] = []
  const byStrategy: Record<string, number> = {}
  const byType: Record<string, number> = {}

  ruleList.forEach((rule, index) => {
    const cls = classifyRuleType(rule.type)
    byType[cls] = (byType[cls] || 0) + 1
    const proxy = String(rule.proxy || '').trim() || '(空)'
    byStrategy[proxy] = (byStrategy[proxy] || 0) + 1

    // MATCH/FINAL 为兜底规则，视为恒命中，不进未命中清单
    if (FINAL_TYPES.has(normType(rule.type))) {
      hitSet.add(index)
      return
    }
    if (hitSet.has(index)) return

    let confidence: AuditConfidence
    let note: string
    if (connList.length === 0) {
      confidence = 'low'
      note = '当前没有连接样本，无法判断规则是否生效；样本有限，不代表规则无用'
    } else if (typeof rule.size === 'number' && rule.size > 0) {
      confidence = 'low'
      note = '内核 size 记录 >0，但当前连接样本未覆盖；样本仅反映当前在线连接，不能据此判定无用'
    } else {
      confidence = 'medium'
      note = '当前连接样本未命中，且无 size 记录；建议继续观察，样本有限，不等于绝对无用'
    }

    unhit.push({
      index,
      type: String(rule.type || ''),
      payload: String(rule.payload || ''),
      proxy: String(rule.proxy || ''),
      ...(typeof rule.size === 'number' ? { size: rule.size } : {}),
      confidence,
      note
    })
  })

  const shadowed: ShadowedEntry[] = []
  const conflicts: ConflictEntry[] = []

  // 1) 前序 MATCH/FINAL 兜底：其后所有规则都不会被走到（顺序放错时如实报出）
  for (let i = 0; i < ruleList.length; i++) {
    if (FINAL_TYPES.has(normType(ruleList[i].type))) {
      for (let j = i + 1; j < ruleList.length; j++) {
        shadowed.push({
          index: j,
          type: String(ruleList[j].type || ''),
          payload: String(ruleList[j].payload || ''),
          proxy: String(ruleList[j].proxy || ''),
          shadowedBy: i,
          reason: `前序兜底规则 ${normType(ruleList[i].type)} 之后的规则不会被走到`
        })
      }
      break
    }
  }

  // 2) 同类规则的包含关系遮挡（保守：前序/后序都必须是本地可判定类型）
  const localable = (r: AuditRuleInput): boolean => {
    const cls = classifyRuleType(r.type)
    return cls === 'domain' || cls === 'ip' || cls === 'port'
  }
  for (let i = 0; i < ruleList.length; i++) {
    const earlier = ruleList[i]
    if (!localable(earlier)) continue
    for (let j = i + 1; j < ruleList.length; j++) {
      const later = ruleList[j]
      if (!localable(later)) continue
      const eCls = classifyRuleType(earlier.type)
      const lCls = classifyRuleType(later.type)
      let reason = ''
      if (eCls === 'domain' && lCls === 'domain') {
        if (normType(earlier.type) === 'DOMAIN-SUFFIX' && domainSubset(normPayload(later.payload), normPayload(earlier.payload))) {
          reason = `前序域名后缀 *.${normPayload(earlier.payload)} 覆盖后序 ${normPayload(later.payload)}`
        }
      } else if (eCls === 'ip' && lCls === 'ip') {
        const sub = cidrSubset(normPayload(later.payload), normPayload(earlier.payload))
        if (sub === true) reason = `前序网段 ${later.payload} 被包含在 ${earlier.payload} 内`
      } else if (eCls === 'port' && lCls === 'port') {
        const ep = parsePortRange(earlier.payload)
        const lp = parsePortRange(later.payload)
        if (ep && lp && ep.lo <= lp.lo && ep.hi >= lp.hi) {
          reason = `前序端口段 ${earlier.payload} 完全包含后序端口段 ${later.payload}`
        }
      }
      if (reason) {
        shadowed.push({ index: j, type: String(later.type || ''), payload: String(later.payload || ''), proxy: String(later.proxy || ''), shadowedBy: i, reason })
      }
    }
  }

  // 3) 冲突：同一匹配条件指向不同策略
  const byKey = new Map<string, number[]>()
  ruleList.forEach((rule, index) => {
    const k = ruleKey(rule)
    const arr = byKey.get(k) || []
    arr.push(index)
    byKey.set(k, arr)
  })
  for (const [, indexes] of byKey) {
    if (indexes.length < 2) continue
    const proxies = Array.from(new Set(indexes.map((i) => String(ruleList[i].proxy || '').trim())))
    if (proxies.length > 1) {
      const first = ruleList[indexes[0]]
      conflicts.push({
        kind: 'same-payload-different-proxy',
        indexes,
        type: String(first.type || ''),
        payload: String(first.payload || ''),
        proxies,
        reason: '同一规则条件命中后被指向不同策略，需确认哪一条优先'
      })
    }
  }
  // 域名后缀包含但策略不同（前宽后窄、策略分叉）也算条件冲突
  for (let i = 0; i < ruleList.length; i++) {
    const earlier = ruleList[i]
    if (normType(earlier.type) !== 'DOMAIN-SUFFIX') continue
    for (let j = i + 1; j < ruleList.length; j++) {
      const later = ruleList[j]
      if (normType(later.type) !== 'DOMAIN-SUFFIX') continue
      if (String(earlier.proxy || '') === String(later.proxy || '')) continue
      if (domainSubset(normPayload(later.payload), normPayload(earlier.payload))) {
        conflicts.push({
          kind: 'same-match-condition-different-proxy',
          indexes: [i, j],
          type: 'DOMAIN-SUFFIX',
          payload: `${earlier.payload} ⊃ ${later.payload}`,
          proxies: [String(earlier.proxy || ''), String(later.proxy || '')],
          reason: '前序宽后缀与后序窄子域策略不同，子域会被前序规则先行接管'
        })
      }
    }
  }

  // 4) 精简建议：严格重复删除；相邻同策略后缀合并；未命中且 size=0 的低风险规则转观察
  const suggestions: AuditSuggestion[] = []
  const identityGroups = new Map<string, number[]>()
  ruleList.forEach((rule, index) => {
    const k = identityKey(rule)
    const arr = identityGroups.get(k) || []
    arr.push(index)
    identityGroups.set(k, arr)
  })
  for (const [, indexes] of identityGroups) {
    for (let n = 1; n < indexes.length; n++) {
      const dup = ruleList[indexes[n]]
      suggestions.push({
        index: indexes[n],
        action: 'delete',
        type: String(dup.type || ''),
        payload: String(dup.payload || ''),
        proxy: String(dup.proxy || ''),
        reason: '与前序规则严格重复，保留第一条即可'
      })
    }
  }

  // 相邻同策略域名后缀可合并（仅当两条都未被命中也不冲突时给观察/合并提示）
  for (let i = 0; i < ruleList.length - 1; i++) {
    const a = ruleList[i]
    const b = ruleList[i + 1]
    if (normType(a.type) !== 'DOMAIN-SUFFIX' || normType(b.type) !== 'DOMAIN-SUFFIX') continue
    if (String(a.proxy || '') !== String(b.proxy || '')) continue
    if (hitSet.has(i) || hitSet.has(i + 1)) continue
    suggestions.push({
      index: i + 1,
      type: String(b.type || ''),
      payload: String(b.payload || ''),
      proxy: String(b.proxy || ''),
      action: 'merge',
      reason: '与前序相邻规则同策略、同类型，可合并到同一后缀列表'
    })
  }

  // 未命中且无 size 记录的本地可判定规则 → 观察（不建议直接删）
  for (const entry of unhit) {
    const rule = ruleList[entry.index]
    if (isProtected(rule)) continue
    if (typeof rule.size === 'number' && rule.size > 0) continue
    suggestions.push({
      index: entry.index,
      action: 'observe',
      type: entry.type,
      payload: entry.payload,
      proxy: entry.proxy,
      reason: '当前样本未命中且无 size 记录，建议观察一段时间再决定是否清理'
    })
  }

  const total = ruleList.length
  const hitCount = hitSet.size
  const unhitCount = unhit.length
  const hitRate = total > 0 ? Math.round((hitCount / total) * 1000) / 10 : 0
  const coverage: RuleCoverage = {
    totalConnections: connList.length,
    unmatchedRuleCount,
    rate: connList.length > 0 ? Math.round((unmatchedRuleCount / connList.length) * 1000) / 10 : 0
  }

  return {
    total,
    hitCount,
    unhitCount,
    unhit,
    shadowed,
    conflicts,
    suggestions,
    byStrategy,
    byType,
    hitRate,
    coverage,
    generatedAt: new Date().toISOString()
  }
}

/** 一句中文摘要：明确标注样本局限 */
export function summarizeRuleAudit(result: RuleAuditResult): string {
  const deleteCount = result.suggestions.filter((s) => s.action === 'delete').length
  const observeCount = result.suggestions.filter((s) => s.action === 'observe').length
  let s = `共 ${result.total} 条规则，当前样本命中 ${result.hitCount} 条（命中率 ${result.hitRate}%）；未命中 ${result.unhitCount} 条，被遮挡 ${result.shadowed.length} 条，冲突 ${result.conflicts.length} 条。`
  if (deleteCount > 0 || observeCount > 0) {
    s += `另有 ${deleteCount} 条严格重复建议删除、${observeCount} 条低风险规则建议观察。`
  }
  s += '以上结论受当前在线连接样本覆盖范围限制，未命中不代表规则无用。'
  return s
}

/** 精简/降级建议（保守）：只给严格重复删除与未命中低风险规则的观察项，不动兜底/规则集/地理/逻辑规则 */
export function suggestPruning(result: RuleAuditResult): AuditSuggestion[] {
  return result.suggestions.filter((s) => s.action === 'delete' || s.action === 'observe')
}

// ============================================================================
// 规则体检 2.0：基于「流量账本」（已结束连接）的规则归因与清理建议
// ============================================================================

export interface FlowAttributionRecord {
  rule?: string
  rulePayload?: string
  host?: string
  port?: number
  up?: number
  down?: number
  startAt?: number
  endAt?: number
  process?: string
  network?: string
  chains?: string[]
}

export interface RuleAttributionEntry {
  index: number
  type: string
  payload: string
  proxy: string
  hits: number
  up: number
  down: number
  bytes: number
  share: number
  lastHitAt: number
  kernelHits: number | null
  kernelMissCount: number | null
  protected: boolean
}

export interface FlowAttributionSummary {
  records: number
  matched: number
  unmatched: number
  bytes: number
  firstAt: number
  lastAt: number
}

export interface RuleRecommendation {
  id: string
  type: string
  payload: string
  proxy: string
  hits: number
  bytes: number
  confidence: AuditConfidence
  reason: string
}

export interface FlowAttributionResult {
  entries: RuleAttributionEntry[]
  flowSuggestions: AuditSuggestion[]
  recommendations: RuleRecommendation[]
  summary: FlowAttributionSummary
}

function numOrNull(v: unknown): number | null {
  const n = Number(v)
  return v !== undefined && v !== null && Number.isFinite(n) ? n : null
}

function kernelHitsOf(rule: AuditRuleInput): number | null {
  return numOrNull(rule.extra?.hitCount !== undefined ? rule.extra.hitCount : rule.hitCount)
}

function kernelMissOf(rule: AuditRuleInput): number | null {
  return numOrNull(rule.extra?.missCount !== undefined ? rule.extra.missCount : rule.missCount)
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

/** 用账本里的 (rule, rulePayload) 定位规则下标；内核给的 rule 是权威来源，找不到就记未归因。
 *  注意：空 rule 的流量（UDP/DNS 等内核未回填 rule）必须计入未归因，绝不能按 host/port 猜一条规则硬算命中。 */
function locateFlowIndex(rules: AuditRuleInput[], f: FlowAttributionRecord): number | null {
  const rawRule = String(f.rule || '').trim()
  if (!rawRule) return null
  const rt = normType(rawRule)
  const rp = normPayload(f.rulePayload || '')
  if (rt) {
    const isFinal = FINAL_TYPES.has(rt)
    const idx = rules.findIndex((r) => normType(r.type) === rt && (isFinal || normPayload(r.payload) === rp))
    if (idx >= 0) return idx
  }
  return null
}

/**
 * 规则流量归因：每条规则在账本窗口内命中多少条连接、上下行流量、最近命中时间；
 * 并给出基于真实流量的建议：
 *  - delete：账本 0 命中 且 内核 hitCount=0（非受保护规则）
 *  - order ：0 命中，但前序更宽规则已接管了本应命中它的流量（顺序放错）
 *  - merge ：相邻同策略 DOMAIN-SUFFIX 且都 0 命中
 * 无账本样本时保守：只出 entries，不出任何清理建议。
 */
export function attributeRules(
  rules: AuditRuleInput[] | { rules?: AuditRuleInput[] } | undefined | null,
  flows?: FlowAttributionRecord[] | null
): FlowAttributionResult {
  const ruleList = normalizeRules(rules)
  const flowList = Array.isArray(flows) ? flows.filter((f) => !!f && typeof f === 'object') : []

  const entries: RuleAttributionEntry[] = ruleList.map((rule, index) => ({
    index,
    type: normType(rule.type),
    payload: String(rule.payload ?? ''),
    proxy: String(rule.proxy ?? ''),
    hits: 0,
    up: 0,
    down: 0,
    bytes: 0,
    share: 0,
    lastHitAt: 0,
    kernelHits: kernelHitsOf(rule),
    kernelMissCount: kernelMissOf(rule),
    protected: isProtected(rule)
  }))

  let matched = 0
  let totalBytes = 0
  let firstAt = 0
  let lastAt = 0
  const hitsByRule: Array<Array<{ host: string; port: number }>> = ruleList.map(() => [])

  for (const f of flowList) {
    const up = numOrNull(f.up) ?? 0
    const down = numOrNull(f.down) ?? 0
    const bytes = Math.max(0, up) + Math.max(0, down)
    totalBytes += bytes
    const startAt = numOrNull(f.startAt) ?? 0
    const endAt = numOrNull(f.endAt) ?? 0
    if (startAt && (!firstAt || startAt < firstAt)) firstAt = startAt
    if (endAt > lastAt) lastAt = endAt
    const idx = locateFlowIndex(ruleList, f)
    if (idx === null) continue
    matched++
    const e = entries[idx]
    e.hits += 1
    e.up += Math.max(0, up)
    e.down += Math.max(0, down)
    e.bytes += bytes
    if (endAt > e.lastHitAt) e.lastHitAt = endAt
    hitsByRule[idx].push({ host: String(f.host || ''), port: numOrNull(f.port) ?? 0 })
  }

  for (const e of entries) e.share = totalBytes > 0 ? round1((e.bytes / totalBytes) * 100) : 0

  const flowSuggestions: AuditSuggestion[] = []
  const summary: FlowAttributionSummary = {
    records: flowList.length,
    matched,
    unmatched: flowList.length - matched,
    bytes: totalBytes,
    firstAt,
    lastAt
  }

  if (flowList.length > 0) {
    const zeroOf = (e: RuleAttributionEntry): boolean => e.hits === 0 && (e.kernelHits === null || e.kernelHits === 0)

    // 1) 顺序可疑：0 命中，但前序不同策略的规则接管了本应命中它的流量
    const orderSuspect = new Map<number, { earlier: number; hosts: string[] }>()
    for (let j = 0; j < ruleList.length; j++) {
      const ej = entries[j]
      if (ej.protected || !zeroOf(ej)) continue
      for (let i = 0; i < j; i++) {
        const ei = entries[i]
        if (ei.hits === 0) continue
        if (String(ruleList[i].proxy || '').trim() === String(ruleList[j].proxy || '').trim()) continue
        const taken: string[] = []
        for (const h of hitsByRule[i]) {
          const m = ruleMatchesConnection(ruleList[j], { host: h.host, destinationPort: h.port })
          if (m === true) {
            const label = h.host || ('端口 ' + h.port)
            if (!taken.includes(label)) taken.push(label)
          }
        }
        if (taken.length) {
          orderSuspect.set(j, { earlier: i, hosts: taken })
          break
        }
      }
    }
    for (const [j, info] of orderSuspect) {
      const e = entries[j]
      const earlier = entries[info.earlier]
      const sample = info.hosts.slice(0, 3).join('、') + (info.hosts.length > 3 ? ' 等' : '')
      flowSuggestions.push({
        index: j,
        action: 'order',
        type: e.type,
        payload: e.payload,
        proxy: e.proxy,
        hits: 0,
        bytes: 0,
        kernelHits: e.kernelHits,
        confidence: 'high',
        reason: `顺序可疑：前序第 ${earlier.index} 条（${earlier.type} ${earlier.payload} → ${earlier.proxy}）已接管了本应命中本规则的流量（${sample}），策略为 ${e.proxy}；建议把本规则前移到第 ${earlier.index} 条之前，或确认后删除`
      })
    }

    // 2) 可合并：相邻同策略 DOMAIN-SUFFIX 且都 0 命中（后一条给合并建议）
    const mergeTargets = new Set<number>()
    for (let i = 0; i < ruleList.length - 1; i++) {
      const a = ruleList[i]
      const b = ruleList[i + 1]
      if (normType(a.type) !== 'DOMAIN-SUFFIX' || normType(b.type) !== 'DOMAIN-SUFFIX') continue
      if (String(a.proxy || '').trim() !== String(b.proxy || '').trim()) continue
      if (!zeroOf(entries[i]) || !zeroOf(entries[i + 1])) continue
      mergeTargets.add(i + 1)
      const e = entries[i + 1]
      flowSuggestions.push({
        index: i + 1,
        action: 'merge',
        type: e.type,
        payload: e.payload,
        proxy: e.proxy,
        hits: 0,
        bytes: 0,
        kernelHits: e.kernelHits,
        confidence: 'medium',
        reason: `与相邻规则（${entries[i].type} ${entries[i].payload}）同策略且账本窗口均 0 命中，可合并到同一后缀列表后清理`
      })
    }

    // 3) 0 命中可删：非受保护、非顺序可疑、非合并目标
    for (const e of entries) {
      if (e.protected) continue
      if (!zeroOf(e)) continue
      if (orderSuspect.has(e.index) || mergeTargets.has(e.index)) continue
      const parts = ['账本窗口 0 命中']
      if (e.kernelHits !== null) parts.push(`内核 hitCount=${e.kernelHits}`)
      if (e.kernelMissCount !== null) parts.push(`missCount=${e.kernelMissCount}`)
      parts.push(`样本 ${flowList.length} 条`)
      flowSuggestions.push({
        index: e.index,
        action: 'delete',
        type: e.type,
        payload: e.payload,
        proxy: e.proxy,
        hits: 0,
        bytes: 0,
        kernelHits: e.kernelHits,
        confidence: e.kernelHits === 0 && (e.kernelMissCount === null || e.kernelMissCount > 0) ? 'high' : 'medium',
        reason: parts.join('；') + '；建议清理（可在自定义规则中删除，并支持快照一键回滚）'
      })
    }
  }

  // 4) 流量账本驱动的规则推荐：未归因流量里高流量域名/进程，给出可新增的候选规则（不自动写入）
  const recommendations: RuleRecommendation[] = []
  if (flowList.length > 0 && summary.unmatched > 0) {
    const defaultProxy = (() => {
      const known = new Set<string>()
      for (const r of ruleList) {
        const px = String(r.proxy || '').trim()
        if (px && !BUILTIN_POLICIES.has(px.toUpperCase())) known.add(px)
      }
      if (known.has('PROXY')) return 'PROXY'
      if (known.size) return Array.from(known)[0]
      return 'PROXY'
    })()
    const groups = new Map<string, { type: string; payload: string; hits: number; bytes: number; proxies: Map<string, number> }>()
    for (const f of flowList) {
      if (locateFlowIndex(ruleList, f) !== null) continue
      const host = String(f.host || '').trim().toLowerCase()
      const proc = String(f.process || '').trim()
      const isDomain = !!host && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) && host.includes('.')
      if (isDomain) {
        // 已经有显式规则能命中这个域名，就不再重复推荐
        const covered = ruleList.some((r) => {
          const rt = normType(r.type)
          if (FINAL_TYPES.has(rt)) return false
          return ruleMatchesConnection(r, { host, destinationPort: numOrNull(f.port) ?? 0 }) === true
        })
        if (covered) continue
      }
      let key = ''
      let type = ''
      let payload = ''
      if (isDomain) { key = 'domain:' + host; type = 'DOMAIN-SUFFIX'; payload = host }
      else if (proc) { key = 'process:' + proc; type = 'PROCESS-NAME'; payload = proc }
      else continue
      const g = groups.get(key) || { type, payload, hits: 0, bytes: 0, proxies: new Map<string, number>() }
      g.hits += 1
      g.bytes += Math.max(0, numOrNull(f.up) ?? 0) + Math.max(0, numOrNull(f.down) ?? 0)
      const chain0 = Array.isArray(f.chains) && f.chains.length ? String(f.chains[0] || '').trim() : ''
      const px = chain0 || defaultProxy
      g.proxies.set(px, (g.proxies.get(px) || 0) + 1)
      groups.set(key, g)
    }
    const sorted = Array.from(groups.entries()).sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 8)
    for (const [key, g] of sorted) {
      const proxy = Array.from(g.proxies.entries()).sort((a, b) => b[1] - a[1])[0][0]
      const mb = g.bytes >= 1048576 ? (Math.round((g.bytes / 1048576) * 10) / 10) + ' MB' : Math.round(g.bytes / 1024) + ' KB'
      recommendations.push({
        id: key,
        type: g.type,
        payload: g.payload,
        proxy,
        hits: g.hits,
        bytes: g.bytes,
        confidence: g.hits >= 3 || g.bytes >= 1048576 ? 'high' : 'medium',
        reason: `账本里 ${g.hits} 条未归因连接、${mb}；建议新增 ${g.type},${g.payload},${proxy}（仅推荐，不自动写入）`
      })
    }
  }

  return { entries, flowSuggestions, recommendations, summary }
}

// ---------------- 规则行解析与「一键清理」应用（纯函数） ----------------

export interface ParsedRuleLine {
  type: string
  payload: string
  proxy: string
}

const BUILTIN_POLICIES = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE'])

function normProxy(p: string): string {
  const s = String(p || '').trim()
  const up = s.toUpperCase()
  if (BUILTIN_POLICIES.has(up) && s === up) return up
  if (BUILTIN_POLICIES.has(up)) return up
  return s
}

/** 解析规则行：TYPE,PAYLOAD,PROXY[,options]；MATCH/FINAL 支持两段写法 */
export function parseRuleLine(line: string): ParsedRuleLine | null {
  const raw = String(line || '').trim()
  if (!raw || raw.startsWith('#')) return null
  const parts = raw.split(',').map((s) => s.trim())
  if (parts.length < 2) return null
  const type = normalizeRuleType(parts[0])
  if (FINAL_TYPES.has(type)) {
    if (parts.length >= 3) return { type, payload: parts[1], proxy: parts[2] }
    return { type, payload: '', proxy: parts[1] }
  }
  if (parts.length < 3) return null
  return { type, payload: parts[1], proxy: parts[2] }
}

export function ruleLineKey(x: { type: string; payload?: string; proxy?: string }): string {
  return `${normalizeRuleType(x.type)}::${normPayload(x.payload || '')}::${normProxy(x.proxy || '')}`
}

/**
 * 把规则体检的清理目标应用到用户自定义规则（customRules）：
 * 只删除能解析且与目标（类型/条件/策略）一致的规则行；MATCH/FINAL 等兜底规则永不删除；
 * 其它来源（内置/场景/规则集）不在 customRules 里，自然不受影响。
 */
export function applyRuleAuditActions(
  customRules: string[],
  targets: Array<{ type: string; payload?: string; proxy?: string }>
): { rules: string[]; removed: string[] } {
  const targetKeys = new Set((Array.isArray(targets) ? targets : []).map((t) => ruleLineKey(t)))
  const rules: string[] = []
  const removed: string[] = []
  for (const raw of Array.isArray(customRules) ? customRules : []) {
    const line = String(raw ?? '')
    const parsed = parseRuleLine(line)
    if (!parsed) { rules.push(line); continue }
    if (FINAL_TYPES.has(parsed.type)) { rules.push(line); continue }
    if (targetKeys.has(ruleLineKey(parsed))) { removed.push(line); continue }
    rules.push(line)
  }
  return { rules, removed }
}
