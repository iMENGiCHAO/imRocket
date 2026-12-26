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
  action: 'delete' | 'merge' | 'observe'
  type: string
  payload: string
  proxy: string
  reason: string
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

/** 规则类型归一化：归入 domain/ip/port/process/geo/rule-set/logical/final/other */
export function classifyRuleType(type: string): RuleClass {
  const t = String(type || '').trim().toUpperCase()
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
  return String(type || '').trim().toUpperCase()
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

function parseCidr(cidr: string): { base: number; mask: number; bits: number } | null {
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
