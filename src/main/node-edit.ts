/**
 * 单节点读取 / 编辑（主进程 IPC 与原生壳一次性 worker 共用）。
 * 写回所属订阅内容，并在改名时同步所有引用（不变量 I5）。
 */
import yaml from 'js-yaml'
import { parseSubscriptionText, proxyMeta } from './subscription'
import { syncSubGroupRefs, syncSettingsNodeRefs } from './node-refs'

export interface NodeTarget {
  sub: any
  parsed: { proxies: any[]; rules: string[]; groups: any[] }
  index: number
  proxy: any
}

/** 在订阅列表里定位节点（复刻 proxyMeta 的重名编号规则，保证与列表展示的名字一致） */
export function findNodeTarget(subs: any[], name: string): NodeTarget | null {
  const seen = new Map<string, number>()
  for (const s of subs) {
    if (!s.content) continue
    let parsed: any
    try { parsed = parseSubscriptionText(s.content) } catch { continue }
    for (let i = 0; i < parsed.proxies.length; i++) {
      const p = parsed.proxies[i]
      let eff = p.name || ''
      const n = seen.get(eff)
      if (n !== undefined) { seen.set(eff, n + 1); eff = eff + '-' + (n + 1) } else seen.set(eff, 0)
      if (eff === name) return { sub: s, parsed, index: i, proxy: p }
    }
  }
  return null
}

export function dumpSubProxies(sub: any, parsed: any, proxies: any[]): void {
  sub.content = yaml.dump({ proxies, 'proxy-groups': parsed.groups || [], rules: parsed.rules || [] }, { lineWidth: -1 })
  sub.nodeCount = proxies.length
}


/** 判断字符串是否为 IPv4 / IPv6 字面量（含方括号） */
export function isIpLiteral(host: string): boolean {
  const h = String(host || '').trim().replace(/^\[|\]$/g, '')
  if (!h) return false
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return h.split('.').every((x) => Number(x) >= 0 && Number(x) <= 255)
  if (!h.includes(':')) return false
  // IPv6 允许 16 位十六进制分组与压缩 ::
  return /^[0-9a-fA-F:]+$/.test(h) && (h.match(/::/g) || []).length <= 1 && h.split('::').every((part) => part === '' || part.split(':').every((g) => /^[0-9a-fA-F]{1,4}$/.test(g)))
}

const TLS_ALWAYS = new Set(['trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls'])

/** TLS 走 IP 且没有 SNI 的节点在 mihomo 下极易握手失败；给出可读告警 + 从节点名提取的候选 SNI */
export function analyzeNodeTls(p: any): { sniWarning?: string; suggestedSni?: string } {
  if (!p || typeof p !== 'object') return {}
  const type = String(p.type || '').toLowerCase()
  if (type === 'wireguard' || type === 'ss' || type === 'ssr' || type === 'snell' || type === 'socks5' || type === 'http') return {}
  const server = String(p.server || '').trim()
  if (!isIpLiteral(server)) return {}
  const hasSni = !!(String(p.sni || '').trim() || String(p.servername || '').trim())
  if (hasSni) return {}
  const tlsOn = p.tls === true || TLS_ALWAYS.has(type)
  if (!tlsOn) return {}
  let suggested = ''
  const name = String(p.name || '')
  const m = name.match(/\b((?:[a-zA-Z](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63})\b/)
  if (m && !isIpLiteral(m[1])) suggested = m[1].toLowerCase()
  return {
    sniWarning: suggested
      ? '服务器是 IP 且未设置 SNI，TLS 握手可能失败；可一键把节点名中的域名填入 SNI。'
      : '服务器是 IP 且未设置 SNI，TLS 握手可能失败；请在编辑节点中填写服务器域名对应的 SNI。',
    ...(suggested ? { suggestedSni: suggested } : {})
  }
}

export function getNodeDetail(subs: any[], name: string): { ok: boolean; proxy?: any; message?: string } {
  const hit = findNodeTarget(subs, String(name || ''))
  if (!hit) return { ok: false, message: '节点不存在' }
  const p = hit.proxy || {}
  const tlsMeta = analyzeNodeTls(p)
  return { ok: true, proxy: JSON.parse(JSON.stringify(p)), ...tlsMeta }
}

/** 校验并应用节点编辑；成功后写回 hit.sub（需要调用方保存订阅/配置） */
export function applyNodePatch(subs: any[], settings: any, oldName: string, patch: Record<string, any>): { ok: boolean; name?: string; oldName?: string; renamed?: boolean; message?: string } {
  const hit = findNodeTarget(subs, oldName)
  if (!hit) return { ok: false, message: '节点不存在：' + oldName }
  const p = patch || {}
  const newName = String(p.name ?? oldName).trim() || oldName
  const newServer = String(p.server ?? hit.proxy.server ?? '').trim()
  const newPort = Number(p.port ?? hit.proxy.port)
  if (!newServer) return { ok: false, message: '服务器地址不能为空' }
  if (!Number.isInteger(newPort) || newPort < 1 || newPort > 65535) return { ok: false, message: '端口必须在 1-65535 之间' }
  if (newName !== oldName && proxyMeta(subs)[newName]) return { ok: false, message: '节点名称已存在：' + newName }
  const cleanPatch: Record<string, any> = { name: newName, server: newServer, port: newPort }
  for (const k of ['uuid', 'password', 'username', 'cipher', 'flow', 'sni', 'servername', 'network']) {
    if (typeof p[k] === 'string') cleanPatch[k] = p[k].trim()
  }
  if (p.alterId !== undefined) {
    const a = Number(p.alterId)
    if (!Number.isInteger(a) || a < 0 || a > 65535) return { ok: false, message: 'alterId 必须是 0-65535 的整数' }
    cleanPatch.alterId = a
  }
  for (const k of ['tls', 'skip-cert-verify', 'udp']) {
    if (typeof p[k] === 'boolean') cleanPatch[k] = p[k]
  }
  if (typeof p.uuid === 'string' && p.uuid.trim() === '') return { ok: false, message: 'UUID 不能为空' }
  const proxies = hit.parsed.proxies.map((x: any, i: number) => i === hit.index ? { ...x, ...cleanPatch } : x)
  dumpSubProxies(hit.sub, hit.parsed, proxies)
  hit.sub.updatedAt = new Date().toISOString()
  if (newName !== oldName) {
    // 不变量 I5：改名要同步所有引用（folders / 自定义组成员 / 代理链 / 订阅内 proxy-groups）
    syncSettingsNodeRefs(settings, { from: oldName, to: newName }, new Set<string>())
    syncSubGroupRefs(hit.parsed, { from: oldName, to: newName }, new Set<string>())
    dumpSubProxies(hit.sub, hit.parsed, proxies)
  }
  return { ok: true, name: newName, oldName, renamed: newName !== oldName }
}
