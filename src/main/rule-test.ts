/** 配置 > 测试规则（手册 §测试规则）：按当前生效规则本地匹配指定请求，返回命中规则与最终策略。
 *  纯逻辑，便于单测；mihomo 自己不支持按任意 host 测试，所以在应用侧按已生成 config.yaml 的 rules 列表计算。 */
export interface RuleTestInput {
  host?: string
  port?: number
  url?: string
  userAgent?: string
  process?: string
  srcPort?: number
}
export interface RuleTestResult {
  matched: boolean
  rule: string | null
  type: string
  payload: string
  policy: string
  index: number
  skipped: number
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

function matchCidr(ip: string, cidr: string): boolean | null {
  const [base, bitsRaw] = String(cidr || '').split('/')
  const bits = Number(bitsRaw)
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return null
  const a = v4ToInt(ip); const b = v4ToInt(base)
  if (a === null || b === null) return null
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
  return (a & mask) === (b & mask)
}

function wildcardToRe(pattern: string): RegExp {
  const esc = String(pattern || '').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp('^' + esc + '$', 'i')
}

/** 单条规则匹配：返回 true/false；无法本地判定的规则（GEOIP/RULE-SET 等）返回 null */
export function matchSingleRule(rule: string, input: RuleTestInput): boolean | null {
  const raw = String(rule || '').trim()
  if (!raw) return false
  const parts = raw.split(',').map((x) => x.trim())
  const type = (parts[0] || '').toUpperCase()
  if (type === 'MATCH' || type === 'FINAL') return true
  const payload = parts[1] || ''
  const host = String(input.host || '').trim().toLowerCase().replace(/\.$/, '')
  const port = Number(input.port || 0)
  switch (type) {
    case 'DOMAIN': return host === payload.toLowerCase()
    case 'DOMAIN-SUFFIX': { const p = payload.toLowerCase(); return !!host && (host === p || host.endsWith('.' + p)) }
    case 'DOMAIN-KEYWORD': return !!host && host.includes(payload.toLowerCase())
    case 'DOMAIN-WILDCARD': try { return wildcardToRe(payload).test(host) } catch { return null }
    case 'DOMAIN-REGEX': try { return new RegExp(payload, 'i').test(host) } catch { return null }
    case 'IP-CIDR': {
      const ip = /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host : (input as any).ip
      return ip ? matchCidr(ip, payload) : false
    }
    case 'GEOIP': case 'GEOSITE': case 'RULE-SET': case 'IP-ASN': case 'AND': case 'OR': case 'NOT':
      return null
    case 'DST-PORT': {
      const m = payload.match(/^(\d+)(?:-(\d+))?$/)
      if (!m || !port) return false
      const lo = Number(m[1]); const hi = m[2] ? Number(m[2]) : lo
      return port >= lo && port <= hi
    }
    case 'SRC-PORT': {
      const sp = Number(input.srcPort || 0); if (!sp) return false
      const m = payload.match(/^(\d+)(?:-(\d+))?$/); if (!m) return false
      const lo = Number(m[1]); const hi = m[2] ? Number(m[2]) : lo
      return sp >= lo && sp <= hi
    }
    case 'PROCESS-NAME': return input.process ? String(input.process).toLowerCase() === payload.toLowerCase() : false
    case 'USER-AGENT': return input.userAgent ? wildcardToRe(payload).test(input.userAgent) : false
    case 'URL-REGEX': try { return input.url ? new RegExp(payload, 'i').test(input.url) : false } catch { return false }
    default: return null
  }
}

export function evaluateRules(rules: string[], input: RuleTestInput): RuleTestResult {
  let skipped = 0
  const list = Array.isArray(rules) ? rules : []
  for (let i = 0; i < list.length; i++) {
    const rule = String(list[i] || '').trim()
    if (!rule) continue
    const parts = rule.split(',').map((x) => x.trim())
    const type = (parts[0] || '').toUpperCase()
    if (type === 'MATCH' || type === 'FINAL') {
      const policy = type === 'FINAL' ? (parts[1] || 'DIRECT') : (parts[1] || 'DIRECT')
      return { matched: true, rule, type: 'MATCH', payload: '', policy, index: i, skipped }
    }
    const ok = matchSingleRule(rule, input)
    if (ok === null) { skipped++; continue }
    if (ok) return { matched: true, rule, type, payload: parts[1] || '', policy: parts[2] || 'DIRECT', index: i, skipped }
  }
  return { matched: false, rule: null, type: '', payload: '', policy: 'DIRECT', index: -1, skipped }
}
