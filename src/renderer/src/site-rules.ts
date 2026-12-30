/**
 * 站点分流快速添加：把用户输入的网站/域名/完整 URL 归一化成 mihomo 规则。
 * 纯函数实现，供规则页 UI 与单测共用。
 */

export const SITE_TARGETS = ['PROXY', 'DIRECT', 'REJECT'] as const
export type SiteTarget = (typeof SITE_TARGETS)[number]

const RULE_TYPE_RE = /^[A-Z][A-Z0-9-]*(?:$|,)/
const KNOWN_RULE_TYPES = new Set([
  'DOMAIN-SUFFIX', 'DOMAIN', 'DOMAIN-KEYWORD', 'DOMAIN-WILDCARD', 'DOMAIN-REGEX',
  'GEOSITE', 'GEOIP', 'IP-CIDR', 'IP-CIDR6', 'IP-ASN', 'DST-PORT', 'SRC-PORT',
  'AND', 'OR', 'NOT', 'PROCESS-NAME', 'IN-TYPE', 'MATCH', 'RULE-SET',
  'USER-AGENT', 'URL-REGEX'
])

export interface ParsedSiteRules {
  rules: string[]
  invalid: string[]
}

function stripHost(raw: string): string | null {
  let s = String(raw || '').trim()
  if (!s) return null
  // 去掉协议、//、路径、query、hash
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    try { s = new URL(s).hostname } catch { return null }
  } else if (s.startsWith('//')) {
    try { s = new URL('https:' + s).hostname } catch { return null }
  } else {
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    const cut = s.search(/[/?#]/)
    if (cut >= 0) s = s.slice(0, cut)
  }
  s = s.split('@').pop() || ''
  s = s.trim().toLowerCase().replace(/\.+$/, '')
  if (s.startsWith('*.')) s = s.slice(2)
  if (s.startsWith('.')) s = s.slice(1)
  // 去端口（保留 IPv6 方括号内结构）
  if (s.startsWith('[')) {
    const end = s.indexOf(']')
    s = end > 0 ? s.slice(1, end) : s.slice(1)
  } else if ((s.match(/:/g) || []).length === 1) {
    s = s.replace(/:\d+$/, '')
  }
  if (!s) return null
  // 去掉常见 www. 前缀，让 DOMAIN-SUFFIX 同时覆盖裸域和子域
  if (s.startsWith('www.')) s = s.slice(4)
  // IDN 转 punycode（URL 对无 scheme 的纯域名加 https 也能转换）
  if (/[^\x00-\x7f]/.test(s)) {
    try { s = new URL('https://' + s).hostname } catch { return null }
  }
  return s || null
}

function isIPv4(s: string): boolean {
  const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  return !!m && m.slice(1).every((x) => Number(x) >= 0 && Number(x) <= 255)
}
function isIPv6(s: string): boolean {
  return s.includes(':') && /^[0-9a-f:]+$/i.test(s) && s.split(':').length >= 3
}
function isDomain(s: string): boolean {
  if (s === 'localhost') return true
  if (s.length > 253) return false
  return /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(s)
}

/** 把一行输入转成一条规则；已经是完整规则（如 DOMAIN-SUFFIX,a.com,PROXY）则原样规范化保留 */
export function siteLineToRule(raw: string, target: string = 'PROXY'): string | null {
  const line = String(raw || '').trim().replace(/\s*,\s*/g, ',')
  if (!line || line.startsWith('#')) return null
  if (RULE_TYPE_RE.test(line)) {
    const first = line.split(',')[0].trim()
    if (KNOWN_RULE_TYPES.has(first)) {
      const parts = line.split(',').map((p) => p.trim()).filter(Boolean)
      if (first === 'MATCH' && parts.length >= 2) return line
      if (parts.length >= 3) return line
      return null
    }
  }
  const host = stripHost(line)
  if (!host) return null
  const t = String(target || 'PROXY').trim() || 'PROXY'
  if (isIPv4(host)) return 'IP-CIDR,' + host + '/32,' + t
  if (isIPv6(host)) return 'IP-CIDR6,' + host + '/128,' + t
  if (!isDomain(host)) return null
  return 'DOMAIN-SUFFIX,' + host + ',' + t
}

/** 解析多行/逗号/空白分隔的站点输入，去重并返回有效规则与无法识别的原始行 */
export function parseSiteRules(text: string, target: string = 'PROXY'): ParsedSiteRules {
  const rules: string[] = []
  const invalid: string[] = []
  const seen = new Set<string>()
  const raw = String(text || '')
  const lines = raw.split(/[\n\r]+/).map((x) => x.trim()).filter(Boolean)
  const push = (piece: string): void => {
    const r = siteLineToRule(piece, target)
    if (!r) { invalid.push(piece); return }
    const key = r.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    rules.push(r)
  }
  for (const line of lines) {
    if (line.startsWith('#')) continue
    // 完整规则行（DOMAIN-SUFFIX,a.com,PROXY）保留逗号结构，不能按逗号拆开
    const first = line.split(',')[0].trim().toUpperCase()
    if (line.includes(',') && KNOWN_RULE_TYPES.has(first)) { push(line); continue }
    for (const chunk of line.split(/[,，;；]+/).map((x) => x.trim()).filter(Boolean)) {
      if (chunk.includes(',') && KNOWN_RULE_TYPES.has(chunk.split(',')[0].trim().toUpperCase())) { push(chunk); continue }
      for (const piece of chunk.split(/\s+/).filter(Boolean)) push(piece)
    }
  }
  return { rules, invalid }
}

/** 按顶层逗号切分规则（尊重 AND/OR/NOT 里的括号与嵌套逗号） */
export function splitRuleTokens(rule: string): string[] {
  const tokens: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of String(rule || '')) {
    if (ch === '(') { depth++; cur += ch }
    else if (ch === ')') { depth = Math.max(0, depth - 1); cur += ch }
    else if (ch === ',' && depth === 0) { tokens.push(cur.trim()); cur = '' }
    else cur += ch
  }
  tokens.push(cur.trim())
  return tokens
}

function targetIndex(tokens: string[]): number {
  if (tokens.length < 2) return -1
  let i = tokens.length - 1
  while (i >= 1 && /^(no-resolve|src|dscp|pre-matching|extended-matching)$/i.test(tokens[i])) i--
  return i >= 1 ? i : -1
}

/** 读取规则当前的命中策略（例如 DOMAIN-SUFFIX,a.com,PROXY → PROXY） */
export function ruleTargetOf(rule: string): string {
  const t = splitRuleTokens(rule)
  const i = targetIndex(t)
  return i >= 0 ? t[i] : ''
}

/** 修改规则命中策略并保留其它字段（如 no-resolve / 嵌套逻辑规则） */
export function retargetRule(rule: string, target: string): string | null {
  const next = String(target || '').trim()
  if (!next) return null
  const t = splitRuleTokens(rule)
  const i = targetIndex(t)
  if (i < 0) return null
  t[i] = next
  return t.join(',')
}

/** 常用站点预设：点一下填入输入框，确认目标后统一添加（target 可顺手切换命中策略） */
export const SITE_PRESETS: { name: string; domains: string[]; target?: 'PROXY' | 'DIRECT' | 'REJECT' }[] = [
  { name: 'Google', domains: ['google.com', 'googleapis.com', 'gstatic.com', 'googlevideo.com', 'youtube.com', 'ytimg.com'] },
  { name: 'Telegram', domains: ['telegram.org', 't.me', 'telegram.me', 'tdesktop.com'] },
  { name: 'GitHub', domains: ['github.com', 'githubusercontent.com', 'githubassets.com'] },
  { name: 'OpenAI', domains: ['openai.com', 'chatgpt.com', 'oaistatic.com', 'oaiusercontent.com'] },
  { name: 'X / Twitter', domains: ['x.com', 'twitter.com', 'twimg.com'] },
  { name: 'Netflix', domains: ['netflix.com', 'nflxvideo.net', 'nflximg.net'] },
  { name: 'NVIDIA 免费模型', domains: ['nvidia.com', 'nvidia.cn'], target: 'DIRECT' },
  { name: '小红书', domains: ['xiaohongshu.com', 'xhscdn.com'] },
  { name: '微信', domains: ['weixin.qq.com', 'wechat.com', 'qq.com'] }
]
