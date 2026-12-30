/**
 * 规则类型支持层（纯函数，无 Electron / 网络依赖，可直接单测）
 *
 * 背景：mihomo 不支持 Shadowrocket 的部分规则类型/拒绝策略（§6 实测）：
 *   - 不支持规则类型：USER-AGENT / URL-REGEX / PROTOCOL
 *   - 不支持拒绝策略：REJECT-IMG / REJECT-VIDEO / REJECT-TINYGIF / REJECT-DICT / REJECT-ARRAY / REJECT-200 / REJECT-NO-DROP
 * 直接写进 config.yaml 会导致整个内核起不来。因此这里做「策略层自动降级」：
 *   - 原生支持的类型 → 原样写入 config.yaml（native）
 *   - 不支持但有 MITM 等效路径的 → 转成 MitmRule，由 MITM 层在请求/响应阶段执行（mitm）
 *   - 彻底无法实现或格式非法 → invalid（调用方拒绝保存并明确报错）
 */

export const NATIVE_RULE_TYPES = [
  'DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-WILDCARD', 'DOMAIN-REGEX', 'GEOSITE', 'GEOIP',
  'IP-CIDR', 'IP-CIDR6', 'IP-ASN', 'DST-PORT', 'SRC-PORT', 'AND', 'OR', 'NOT', 'PROCESS-NAME', 'PROCESS-PATH',
  'IN-TYPE', 'RULE-SET', 'MATCH', 'NETWORK'
]

/** MITM 层可执行「按 Content-Type 丢弃」的拒绝策略 */
export const CONTENT_TYPE_POLICIES = ['REJECT-IMG', 'REJECT-VIDEO', 'REJECT-TINYGIF']
/** MITM 层请求阶段直接合成响应的拒绝策略 */
export const REQUEST_PHASE_POLICIES = ['REJECT-DICT', 'REJECT-ARRAY', 'REJECT-200', 'REJECT-NO-DROP']
export const MITM_REJECT_POLICIES = [...CONTENT_TYPE_POLICIES, ...REQUEST_PHASE_POLICIES]

/** MITM 层能自行判断域名的匹配类型 */
export const MITM_MATCHABLE_TYPES = ['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-WILDCARD', 'DOMAIN-REGEX']

/** USER-AGENT / URL-REGEX 在 MITM 层只实现「拒绝」语义 */
const REJECT_TARGETS = new Set(['REJECT', 'REJECT-DROP', 'REJECT-200', 'REJECT-NO-DROP'])

export type MitmRuleKind = 'user-agent' | 'url-regex' | 'reject-type'

export interface MitmRule {
  id: string
  kind: MitmRuleKind
  /** 域名匹配类型（user-agent/url-regex 时为自身类型） */
  matchType: string
  pattern: string
  /** 命中后执行的策略：REJECT / REJECT-IMG / ... */
  policy: string
  /** 来源规则原文，便于记录与排错 */
  source: string
  /** Shadowrocket 的 pre-matching：请求匹配前优先执行 */
  preMatching?: boolean
}

export type RuleKind = 'native' | 'mitm' | 'invalid'

export interface RuleAnalysis {
  line: string
  kind: RuleKind
  mitmRule?: MitmRule
  reason?: string
}

export interface SplitResult {
  native: string[]
  mitm: MitmRule[]
  invalid: { line: string; reason: string }[]
}

/** 按顶层逗号切分规则，括号内的逗号不切（AND/OR/NOT 的子规则带逗号） */
export function splitRuleArgs(line: string): string[] {
  const s = String(line || '').trim()
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of s) {
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = '' }
    else cur += ch
  }
  out.push(cur.trim())
  return out
}

/** 解析一条规则 → { type, payload, target }；无法解析返回 null */
export function parseRuleLine(line: string): { type: string; payload: string; target: string } | null {
  const raw = String(line || '').trim()
  if (!raw || raw.startsWith('#') || raw.startsWith('//') || raw.startsWith(';')) return null
  const args = splitRuleArgs(raw)
  const typeRaw = (args[0] || '').toUpperCase()
  const type = typeRaw === 'FINAL' ? 'MATCH' : typeRaw
  if (!type) return null
  if (type === 'MATCH') {
    if (args.length < 2 || !args[1]) return null
    return { type, payload: '', target: args[1] }
  }
  if (type === 'AND' || type === 'OR' || type === 'NOT') {
    if (args.length < 3 || !args[1] || !args[2]) return null
    return { type, payload: args[1], target: args[2] }
  }
  if (args.length < 3 || !args[1] || !args[2]) return null
  return { type, payload: args[1], target: args[2] }
}

function looksLikeRegex(p: string): boolean {
  return p.length > 0
}

function tryRegExp(pattern: string, flags = 'i'): RegExp | null {
  try { return new RegExp(pattern, flags) } catch { return null }
}

export function wildcardToRegExp(pattern: string): RegExp | null {
  const p = String(pattern || '').trim()
  if (!p) return null
  // 通配符 * 与 ?（Surge 的 USER-AGENT / DOMAIN-WILDCARD 语义）
  const body = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return tryRegExp('^' + body + '$', 'i')
}

/** 提取并校验规则尾部扩展参数（no-resolve / extended-matching / pre-matching） */
function ruleTail(args: string[], start: number): { flags: string[]; preMatching: boolean; extendedMatching: boolean } {
  const flags = args.slice(start).map(x => String(x || '').trim()).filter(Boolean)
  return {
    flags,
    preMatching: flags.some(f => f.toLowerCase() === 'pre-matching'),
    extendedMatching: flags.some(f => f.toLowerCase() === 'extended-matching')
  }
}

/** Shadowrocket 逻辑规则里的 PROTOCOL,UDP/TCP 在 mihomo 中写作 NETWORK,UDP/TCP */
export function translateNestedProtocol(payload: string): string {
  return String(payload || '').replace(/\(PROTOCOL\s*,\s*(UDP|TCP)\s*\)/gi, '(NETWORK,$1)')
}

/** 归一化写入内核的规则：FINAL→MATCH、逻辑子规则 PROTOCOL→NETWORK、剔除仅前端语义的标记 */
function normalizeRule(line: string): { normalized: string; preMatching: boolean } {
  const parsed = parseRuleLine(line)
  if (!parsed) return { normalized: String(line || '').trim(), preMatching: false }
  const raw = String(line || '').trim()
  const args = splitRuleArgs(raw)
  if (parsed.type === 'MATCH') return { normalized: 'MATCH,' + parsed.target, preMatching: false }
  const payload = translateNestedProtocol(parsed.payload)
  // mihomo 没有 REJECT-NO-DROP；逻辑规则里用 REJECT 等价阻断（如 QUIC 443）
  const target = (parsed.type === 'AND' || parsed.type === 'OR' || parsed.type === 'NOT') && parsed.target.toUpperCase() === 'REJECT-NO-DROP'
    ? 'REJECT'
    : parsed.target
  const tail = ruleTail(args, 3)
  const keptFlags = tail.flags.filter(f => {
    const k = f.toLowerCase()
    return k !== 'pre-matching' && k !== 'extended-matching'
  })
  // 只有 REJECT 规则的 pre-matching 才有优先阻断语义，其他策略即使带标记也按原顺序执行
  return {
    normalized: [parsed.type, payload, target, ...keptFlags].join(','),
    preMatching: tail.preMatching && /^REJECT/i.test(target)
  }
}

export function normalizeRuleLine(line: string): string {
  return normalizeRule(line).normalized
}

/**
 * 分析单条规则：
 *   native  → 原样写 config.yaml
 *   mitm    → 转 MitmRule（USER-AGENT / URL-REGEX / REJECT-<TYPE> 策略）
 *   invalid → 明确原因（调用方保存前报错）
 */
export function analyzeRule(line: string): RuleAnalysis {
  const raw = String(line || '').trim()
  const parsed = parseRuleLine(raw)
  if (!parsed) return { line: raw, kind: 'invalid', reason: '无法解析：需要「类型,内容,策略」格式' }
  const { type, payload, target } = parsed
  const args = splitRuleArgs(raw)

  // 1) 不支持的策略本身先拦：PROTOCOL 只能嵌套
  if (type === 'PROTOCOL') {
    return { line: raw, kind: 'invalid', reason: 'PROTOCOL 不能单独使用，只能嵌套在 AND/OR/NOT 里（如 AND,((PROTOCOL,UDP),(DST-PORT,443)),REJECT）' }
  }

  // 2) USER-AGENT / URL-REGEX：mihomo 不支持 → MITM 等效
  if (type === 'USER-AGENT' || type === 'URL-REGEX') {
    if (!REJECT_TARGETS.has(target)) {
      return { line: raw, kind: 'invalid', reason: `${type} 规则 mihomo 不支持，MITM 等效路径目前只支持 REJECT 目标（当前目标：${target}）` }
    }
    if (!looksLikeRegex(payload)) return { line: raw, kind: 'invalid', reason: `${type} 规则缺少匹配内容` }
    if (type === 'URL-REGEX' && !tryRegExp(payload)) return { line: raw, kind: 'invalid', reason: `URL-REGEX 正则非法：${payload}` }
    return {
      line: raw, kind: 'mitm',
      mitmRule: { id: '', kind: type === 'USER-AGENT' ? 'user-agent' : 'url-regex', matchType: type, pattern: payload, policy: target, source: raw, preMatching: ruleTail(args, 3).preMatching }
    }
  }

  // 逻辑规则里的 REJECT-NO-DROP：mihomo 无该策略，归一化成 REJECT 原生执行
  if ((type === 'AND' || type === 'OR' || type === 'NOT') && target.toUpperCase() === 'REJECT-NO-DROP') {
    return { line: raw, kind: 'native' }
  }

  // 3) MITM 层拒绝策略（REJECT-IMG / VIDEO / ...）
  if (MITM_REJECT_POLICIES.includes(target)) {
    if (!MITM_MATCHABLE_TYPES.includes(type)) {
      return { line: raw, kind: 'invalid', reason: `策略 ${target} 走 MITM 层按 Content-Type 处理，仅支持 ${MITM_MATCHABLE_TYPES.join('/')} 匹配类型（当前：${type}）` }
    }
    if (!payload) return { line: raw, kind: 'invalid', reason: `规则缺少匹配内容` }
    if (type === 'DOMAIN-REGEX' && !tryRegExp(payload)) return { line: raw, kind: 'invalid', reason: `DOMAIN-REGEX 正则非法：${payload}` }
    return {
      line: raw, kind: 'mitm',
      mitmRule: { id: '', kind: 'reject-type', matchType: type, pattern: payload, policy: target, source: raw, preMatching: ruleTail(args, 3).preMatching }
    }
  }

  // 4) mihomo 原生支持的类型
  if (NATIVE_RULE_TYPES.includes(type)) {
    if (type === 'MATCH') return { line: raw, kind: 'native' }
    if (type === 'AND' || type === 'OR' || type === 'NOT') {
      if (!/^\(.*\)$/.test(payload)) return { line: raw, kind: 'invalid', reason: `${type} 规则的子规则需写成 ((类型,内容),(类型,内容)) 形式` }
      const remainingProtocol = payload.replace(/\(PROTOCOL\s*,\s*(UDP|TCP)\s*\)/gi, '')
      if (/\bPROTOCOL\s*,/i.test(remainingProtocol)) {
        return { line: raw, kind: 'invalid', reason: 'PROTOCOL 子规则只支持 UDP 或 TCP' }
      }
    }
    if (type === 'DOMAIN-WILDCARD' && !wildcardToRegExp(payload)) return { line: raw, kind: 'invalid', reason: 'DOMAIN-WILDCARD 缺少通配内容' }
    if (type === 'DOMAIN-REGEX' && !tryRegExp(payload)) return { line: raw, kind: 'invalid', reason: `DOMAIN-REGEX 正则非法：${payload}` }
    return { line: raw, kind: 'native' }
  }

  return { line: raw, kind: 'invalid', reason: `mihomo 不支持规则类型 ${type}` }
}

/**
 * 把用户规则列表拆成：native（写入 config.yaml）/ mitm（MITM 层执行）/ invalid（拒绝保存并报错）
 * invalid 行不会进入 config.yaml，避免内核起不来。
 */
export function splitRulesForMihomo(rules: string[]): SplitResult {
  const native: string[] = []
  const preNative: string[] = []
  const mitm: MitmRule[] = []
  const preMitm: MitmRule[] = []
  const invalid: { line: string; reason: string }[] = []
  const seen = new Set<string>()
  for (const r of rules || []) {
    const raw = String(r || '').trim()
    if (!raw) continue
    if (seen.has(raw)) continue
    seen.add(raw)
    const a = analyzeRule(raw)
    if (a.kind === 'native') {
      // FINAL 是 Shadowrocket 写法，等价 mihomo 的 MATCH；PROTOCOL 子规则转 NETWORK；标记不写入内核
      const { normalized, preMatching } = normalizeRule(raw)
      if (preMatching) preNative.push(normalized)
      else native.push(normalized)
    } else if (a.kind === 'mitm' && a.mitmRule) {
      const mr = { ...a.mitmRule, id: 'mitm-' + mitm.length + '-' + a.mitmRule.kind }
      if (mr.preMatching) preMitm.push(mr)
      else mitm.push(mr)
    } else {
      invalid.push({ line: raw, reason: a.reason || '不支持的规则' })
    }
  }
  // pre-matching 在正常规则之前生效；MITM 层同样优先执行
  return { native: [...preNative, ...native], mitm: [...preMitm, ...mitm], invalid }
}

/** 只提取 MITM 等效规则（运行时用） */
export function collectMitmRules(rules: string[]): MitmRule[] {
  return splitRulesForMihomo(rules).mitm
}

// ---------------- 匹配与执行（MITM 层用） ----------------

export function hostFromUrl(url: string): string {
  try { return new URL(url).hostname.toLowerCase() } catch { return '' }
}

function normHost(h: string): string {
  return String(h || '').trim().toLowerCase().replace(/\.$/, '')
}

/** 判断 host 是否命中域名类匹配（DOMAIN / DOMAIN-SUFFIX / DOMAIN-KEYWORD / DOMAIN-WILDCARD / DOMAIN-REGEX） */
export function matchDomainRule(matchType: string, pattern: string, hostRaw: string): boolean {
  const host = normHost(hostRaw)
  if (!host) return false
  const p = normHost(pattern)
  const t = String(matchType || '').toUpperCase()
  if (t === 'DOMAIN') return host === p
  if (t === 'DOMAIN-SUFFIX') return host === p || host.endsWith('.' + p)
  if (t === 'DOMAIN-KEYWORD') return host.includes(p)
  if (t === 'DOMAIN-WILDCARD') { const re = wildcardToRegExp(pattern); return !!re && re.test(host) }
  if (t === 'DOMAIN-REGEX') { const re = tryRegExp(pattern); return !!re && re.test(host) }
  return false
}

function headerValue(headers: Record<string, any> | undefined, name: string): string {
  if (!headers) return ''
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return Array.isArray(v) ? v.join(', ') : String(v ?? '')
  }
  return ''
}

export interface MitmRequestInfo {
  url: string
  host?: string
  headers?: Record<string, any>
}

function ruleHostMatches(rule: MitmRule, req: MitmRequestInfo): boolean {
  const host = req.host || hostFromUrl(req.url)
  return matchDomainRule(rule.matchType, rule.pattern, host)
}

/** 请求阶段命中：USER-AGENT（按 UA 通配拒绝）、URL-REGEX（按 URL 正则拒绝）、请求阶段合成响应的拒绝策略 */
export function evaluateMitmRequestRules(rules: MitmRule[], req: MitmRequestInfo): MitmRule | null {
  for (const r of rules || []) {
    if (r.kind === 'user-agent') {
      const ua = headerValue(req.headers, 'user-agent')
      if (!ua) continue
      const re = wildcardToRegExp(r.pattern)
      if (re && re.test(ua)) return r
    } else if (r.kind === 'url-regex') {
      const re = tryRegExp(r.pattern)
      if (re && re.test(req.url)) return r
    } else if (r.kind === 'reject-type' && REQUEST_PHASE_POLICIES.includes(r.policy)) {
      if (ruleHostMatches(r, req)) return r
    }
  }
  return null
}

/** 响应阶段命中：REJECT-IMG / REJECT-TINYGIF（image/*）、REJECT-VIDEO（video/*）按 Content-Type 丢弃 */
export function evaluateMitmResponseRules(rules: MitmRule[], req: { url: string; host?: string; contentType: string }): MitmRule | null {
  const ct = String(req.contentType || '').toLowerCase()
  if (!ct) return null
  for (const r of rules || []) {
    if (r.kind !== 'reject-type' || !CONTENT_TYPE_POLICIES.includes(r.policy)) continue
    if (!ruleHostMatches(r, { url: req.url, host: req.host })) continue
    if (contentTypeMatchesPolicy(r.policy, ct)) return r
  }
  return null
}

export function contentTypeMatchesPolicy(policy: string, contentType: string): boolean {
  const ct = String(contentType || '').toLowerCase()
  if (policy === 'REJECT-IMG' || policy === 'REJECT-TINYGIF') return ct.startsWith('image/')
  if (policy === 'REJECT-VIDEO') return ct.startsWith('video/')
  return false
}

const TINY_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
// 最小空白 MP4（只有 ftyp box，浏览器/播放器可识别为 mp4 容器）
const BLANK_MP4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex')

export interface RejectResponse {
  status: number
  headers: Record<string, string>
  body: Buffer
}

/**
 * 生成拒绝策略对应的合成响应（对齐 Shadowrocket 文档语义）：
 *   REJECT-IMG / REJECT-TINYGIF → 200 + 1 像素 GIF
 *   REJECT-VIDEO → 200 + 空白 MP4
 *   REJECT-DICT → 200 + {}
 *   REJECT-ARRAY → 200 + []
 *   REJECT-200 → 200 空响应
 *   REJECT-NO-DROP / REJECT → 403 空响应
 */
export function rejectResponseFor(policy: string): RejectResponse {
  const p = String(policy || 'REJECT').toUpperCase()
  if (p === 'REJECT-IMG' || p === 'REJECT-TINYGIF') {
    return { status: 200, headers: { 'content-type': 'image/gif' }, body: TINY_GIF }
  }
  if (p === 'REJECT-VIDEO') {
    return { status: 200, headers: { 'content-type': 'video/mp4' }, body: BLANK_MP4 }
  }
  if (p === 'REJECT-DICT') {
    return { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, body: Buffer.from('{}', 'utf-8') }
  }
  if (p === 'REJECT-ARRAY') {
    return { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' }, body: Buffer.from('[]', 'utf-8') }
  }
  if (p === 'REJECT-200') {
    return { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: Buffer.alloc(0) }
  }
  return { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: Buffer.alloc(0) }
}
/** 把模块规则 + 用户规则合成为 MITM 层要执行的规则集（供 index.syncMitmRules 使用） */
export function resolveMitmRules(modRules: string[], userRules: string[]): { mitm: MitmRule[]; native: string[]; invalid: { line: string; reason: string }[] } {
  const all = [...(modRules || []), ...(userRules || [])].map(x => String(x)).filter(Boolean)
  const r = splitRulesForMihomo(all)
  return { mitm: r.mitm, native: r.native, invalid: r.invalid }
}
