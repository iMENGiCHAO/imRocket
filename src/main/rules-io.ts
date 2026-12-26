/**
 * 分流规则文件的导入 / 导出。
 * 支持两种格式：
 *   - .list 纯文本：一行一条规则，# 开头为注释
 *   - Clash YAML：取 rules: 数组
 * 纯函数实现，便于单测与门禁固化。
 */
import yaml from 'js-yaml'

export type RuleFileFormat = 'list' | 'yaml'

/** 支持的规则类型（与 UI 校验同源） */
export const RULE_TYPES = [
  'DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'IP-CIDR', 'IP-CIDR6',
  'GEOIP', 'GEOSITE', 'PROCESS-NAME', 'PROCESS-PATH', 'RULE-SET',
  'SRC-PORT', 'DST-PORT', 'MATCH'
]

/** 规则是否合法：类型必须命中白名单，且至少 type,payload[,target] 三段 */
export function isValidRule(line: string): boolean {
  const t = (line || '').trim()
  if (!t) return false
  const i = t.indexOf(',')
  if (i <= 0) return false
  const type = t.slice(0, i).trim().toUpperCase()
  if (!RULE_TYPES.includes(type)) return false
  const parts = t.split(',').map(s => s.trim())
  if (parts.filter(s => s.length > 0).length < 2) return false
  // MATCH / GEOIP / GEOSITE 允许两段（缺省目标由内核补 DIRECT/PROXY）
  return true
}

export interface ParsedRules {
  rules: string[]
  skipped: number
  format: RuleFileFormat
}

/** 解析规则文件内容，非法行计入 skipped，重复行去重 */
export function parseRuleFile(content: string): ParsedRules {
  const text = (content || '').replace(/^\uFEFF/, '')
  const trimmed = text.trim()
  let lines: string[] = []
  let format: RuleFileFormat = 'list'
  if (trimmed.startsWith('{') || /^rules\s*:/m.test(trimmed)) {
    try {
      const doc: any = yaml.load(trimmed)
      if (doc && Array.isArray(doc.rules)) {
        format = 'yaml'
        lines = doc.rules.map((r: any) => String(r == null ? '' : r)).filter((s: string) => s.trim())
      }
    } catch { /* 不是合法 YAML，退回逐行解析 */ }
  }
  if (format === 'list') {
    lines = text.split(/\r?\n/)
      .map(l => l.trim())
      .filter(l => l && !l.startsWith('#') && !l.startsWith(';'))
  }
  const out: string[] = []
  const seen = new Set<string>()
  let skipped = 0
  for (const raw of lines) {
    const r = raw.trim()
    if (!isValidRule(r)) { skipped++; continue }
    if (seen.has(r)) continue
    seen.add(r)
    out.push(r)
  }
  return { rules: out, skipped, format }
}

/** 序列化为规则文件文本 */
export function formatRuleFile(rules: string[], format: RuleFileFormat = 'list'): string {
  const clean = (rules || []).map(r => (r || '').trim()).filter(Boolean)
  if (format === 'yaml') {
    return '# iMrocket 分流规则\nrules:\n' + clean.map(r => '  - ' + JSON.stringify(r)).join('\n') + (clean.length ? '\n' : '')
  }
  return '# iMrocket 分流规则\n' + clean.join('\n') + (clean.length ? '\n' : '')
}
