/** Hosts 自定义解析（Shadowrocket [Host] 语法 → mihomo hosts 配置） */

export interface HostEntry { domain: string; ip?: string; server?: string }

/** 解析行：example.com = 1.2.3.4 或 example.com = server:1.2.3.4 */
export function parseHostLine(line: string): HostEntry | null {
  const t = (line || '').trim()
  if (!t || t.startsWith('#')) return null
  const i = t.indexOf('=')
  if (i < 0) return null
  const domain = t.slice(0, i).trim()
  const value = t.slice(i + 1).trim()
  if (!domain || !value) return null
  if (/^server:/i.test(value)) return { domain, server: value.slice(7).trim() }
  return { domain, ip: value }
}

export function parseHosts(lines: string[]): HostEntry[] {
  const out: HostEntry[] = []
  for (const l of lines || []) { const e = parseHostLine(l); if (e) out.push(e) }
  return out
}

/** 转 mihomo 的 hosts 映射：{ 'example.com': '1.2.3.4' }（server: 形式 mihomo hosts 不支持，跳过并返回 skipped） */
export function toMihomoHosts(entries: HostEntry[]): { hosts: Record<string, string>; skipped: string[] } {
  const hosts: Record<string, string> = {}
  const skipped: string[] = []
  for (const e of entries) {
    if (e.ip) hosts[e.domain] = e.ip
    else if (e.server) skipped.push(e.domain + '=server:' + e.server)
  }
  return { hosts, skipped }
}

export function formatHosts(entries: HostEntry[]): string[] {
  return entries.map(e => e.ip ? e.domain + ' = ' + e.ip : e.domain + ' = server:' + (e.server || ''))
}
