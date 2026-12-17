import yaml from 'js-yaml'
import { parseHosts, toMihomoHosts } from './hosts'
import { moduleRules, moduleHosts } from './module'
import { splitRulesForMihomo } from './ruletypes'
import { app } from 'electron'
import fs from 'node:fs'
import { writeWithBackup } from './atomic-file'
import path from 'node:path'
import vm from 'node:vm'

export interface Subscription {
  id: string
  name: string
  url?: string
  content?: string
  updatedAt?: string
  nodeCount: number
  /** Shadowrocket 风格的订阅节点筛选：正则或 $server 批量整理脚本 */
  filter?: string
}

const subFile = (): string => path.join(app.getPath('userData'), 'subscriptions.json')

export function loadSubs(): Subscription[] {
  try { return JSON.parse(fs.readFileSync(subFile(), 'utf-8')) } catch { return [] }
}

function saveSubs(s: Subscription[]): void {
  // 原子写 + 备份：订阅写坏了会导致节点全丢，且启动时读它会抛异常
  writeWithBackup(subFile(), JSON.stringify(s, null, 2) + '\n')
}

export async function fetchUrl(url: string, userAgent?: string): Promise<string> {
  const res = await fetch(url, { headers: { 'User-Agent': userAgent || 'clash-verge/1.6.6' }, signal: AbortSignal.timeout(20000) })
  if (!res.ok) throw new Error('订阅下载失败 HTTP ' + res.status)
  return res.text()
}

import { PROTO_URI_RE, parseExtraUri, toExtraUri } from './share-protocols'

export function parseSubscriptionText(text: string): { proxies: any[]; rules: string[]; groups: any[] } {
  const t = (text || '').trim()
  if (!t) return { proxies: [], rules: [], groups: [] }
  try {
    const doc: any = yaml.load(t)
    if (doc && Array.isArray(doc.proxies) && doc.proxies.length) {
      const groups = Array.isArray(doc['proxy-groups']) ? doc['proxy-groups'] : []
      return { proxies: doc.proxies, rules: Array.isArray(doc.rules) ? doc.rules : [], groups }
    }
  } catch { /* not yaml */ }
  const tryB64 = (s: string): string | null => {
    try {
      const dec = Buffer.from(s.replace(/\s/g, ''), 'base64').toString('utf-8')
      return PROTO_URI_RE.test(dec) ? dec : null
    } catch { return null }
  }
  const uriText = PROTO_URI_RE.test(t) ? t : tryB64(t)
  if (uriText) {
    const proxies = uriText
      .split('\n').map((l) => l.trim()).filter(Boolean)
      .map(parseNodeUri).filter(Boolean)
    if (proxies.length) return { proxies, rules: [], groups: [] }
  }
  throw new Error('无法识别的订阅格式（支持 clash YAML / base64 节点列表 / 裸 URI）')
}

/** 节点有效性：必须有 server 和 port，否则 mihomo 会因空节点拒绝整份配置 */
export function isValidProxy(p: any): boolean {
  if (!p || typeof p !== 'object') return false
  if (!p.server || typeof p.server !== 'string') return false
  const port = Number(p.port)
  if (!Number.isFinite(port) || port <= 0 || port > 65535) return false
  if (!p.type) return false
  // ss 必须有 cipher 和 password
  if (p.type === 'ss' && (!p.cipher || !p.password)) return false
  // vmess 必须有 uuid
  if (p.type === 'vmess' && !p.uuid) return false
  // vless 必须有 uuid
  if (p.type === 'vless' && !p.uuid) return false
  // trojan 必须有 password
  if (p.type === 'trojan' && !p.password) return false
  // hysteria2 / anytls 必须有 password
  if ((p.type === 'hysteria2' || p.type === 'anytls') && !p.password) return false
  // ssr 必须有 cipher 和 password
  if (p.type === 'ssr' && (!p.cipher || !p.password)) return false
  // tuic 必须有 uuid 和 password
  if (p.type === 'tuic' && (!p.uuid || !p.password)) return false
  // snell 必须有 psk
  if (p.type === 'snell' && !p.psk) return false
  return true
}

export function parseNodeUri(uri: string): any | null {
  try {
    let p: any = null
    if (uri.startsWith('vmess://')) p = parseVmess(uri)
    else if (uri.startsWith('ss://')) p = parseSS(uri)
    else if (uri.startsWith('trojan://')) p = parseTrojan(uri)
    else if (uri.startsWith('vless://')) p = parseVless(uri)
    else p = parseExtraUri(uri)
    return isValidProxy(p) ? p : null
  } catch { return null }
}

function b64(s: string): string {
  return Buffer.from(s, 'base64').toString('utf-8')
}

function parseVmess(uri: string): any {
  const json = JSON.parse(b64(uri.slice('vmess://'.length)))
  const proxy: any = {
    name: json.ps || json.add,
    type: 'vmess',
    server: json.add,
    port: Number(json.port),
    uuid: json.id,
    alterId: Number(json.aid || 0),
    cipher: json.scy || 'auto',
    udp: true
  }
  if (json.tls === 'tls') { proxy.tls = true; if (json.host) proxy.servername = json.host }
  if (json.net && json.net !== 'tcp') {
    proxy.network = json.net
    if (json.net === 'ws') proxy['ws-opts'] = { path: json.path || '/', headers: json.host ? { Host: json.host } : undefined }
  }
  return proxy
}

function parseSS(uri: string): any {
  const rest = uri.slice('ss://'.length)
  const hashIdx = rest.indexOf('#')
  const name = hashIdx >= 0 ? decodeURIComponent(rest.slice(hashIdx + 1)) : 'ss-node'
  const main = hashIdx >= 0 ? rest.slice(0, hashIdx) : rest
  let method: string, password: string, server: string, port: string
  if (main.includes('@')) {
    const [userinfo, hostpart] = main.split('@')
    const dec = b64(userinfo)
    const ci = dec.indexOf(':')
    method = dec.slice(0, ci)
    password = dec.slice(ci + 1)
    const hi = hostpart.lastIndexOf(':')
    server = hostpart.slice(0, hi).replace(/\[|\]/g, '')
    port = hostpart.slice(hi + 1).replace(/\/.*/, '')
  } else {
    const dec = b64(main)
    const m = dec.match(/^(.+?):(.+)@(.+):(.+)$/)
    if (!m) throw new Error('bad ss uri')
    method = m[1]; password = m[2]; server = m[3]; port = m[4]
  }
  return { name, type: 'ss', server, port: Number(port), cipher: method, password, udp: true }
}

function parseTrojan(uri: string): any {
  const u = new URL(uri)
  const name = decodeURIComponent(u.hash.slice(1)) || 'trojan-node'
  const proxy: any = { name, type: 'trojan', server: u.hostname, port: Number(u.port || 443), password: decodeURIComponent(u.username), udp: true }
  const sni = u.searchParams.get('sni') || u.searchParams.get('peer')
  if (sni) proxy.sni = sni
  if (u.searchParams.get('allowInsecure') === '1') proxy['skip-cert-verify'] = true
  return proxy
}

function parseVless(uri: string): any {
  const u = new URL(uri)
  const name = decodeURIComponent(u.hash.slice(1)) || 'vless-node'
  const proxy: any = { name, type: 'vless', server: u.hostname, port: Number(u.port || 443), uuid: u.username, udp: true }
  const q = u.searchParams
  const security = q.get('security') || ''
  if (security === 'tls' || security === 'reality') {
    proxy.tls = true
    const sni = q.get('sni')
    if (sni) proxy.servername = sni
    if (security === 'reality') {
      proxy['reality-opts'] = { 'public-key': q.get('pbk') || '', 'short-id': q.get('sid') || '' }
    }
  }
  const net = q.get('type') || 'tcp'
  if (net !== 'tcp') {
    proxy.network = net
    if (net === 'ws') proxy['ws-opts'] = { path: q.get('path') || '/', headers: q.get('host') ? { Host: q.get('host') } : undefined }
  }
  if (q.get('flow')) proxy.flow = q.get('flow')
  return proxy
}

const CIPHER_ALIAS: Record<string, string> = {
  'chacha20-poly1305': 'chacha20-ietf-poly1305',
  'chacha20': 'chacha20-ietf-poly1305',
  'xchacha20-ietf-poly1305': 'chacha20-ietf-poly1305'
}

function normalizeCipher(p: any): any {
  if (p && p.type === 'ss' && typeof p.cipher === 'string' && CIPHER_ALIAS[p.cipher]) {
    return { ...p, cipher: CIPHER_ALIAS[p.cipher] }
  }
  return p
}

/**
 * 防断网基础规则：局域网 / 私有地址必须直连。
 * 缺了这些，访问路由器、NAS、局域网开发设备、内网服务会走代理而失败（实测会断网）。
 * 放在所有用户/模块/场景规则之前，保证优先级最高。
 */
/**
 * 需要直连的国外服务（不走代理）：
 *  - NVIDIA：DSH 用的 nvidia 免费模型 API 直连更快更稳，且走代理会换出口 IP 影响额度/风控判断
 * 放在 LAN 直连之后、用户规则之前。
 */
export const DIRECT_SERVICE_RULES = [
  'DOMAIN-SUFFIX,nvidia.com,DIRECT',
  'DOMAIN-SUFFIX,nvidia.cn,DIRECT'
]

export const LAN_DIRECT_RULES = [
  'DOMAIN-SUFFIX,local,DIRECT',
  'IP-CIDR,0.0.0.0/8,DIRECT,no-resolve',
  'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
  'IP-CIDR,100.64.0.0/10,DIRECT,no-resolve',
  'IP-CIDR,127.0.0.0/8,DIRECT,no-resolve',
  'IP-CIDR,169.254.0.0/16,DIRECT,no-resolve',
  'IP-CIDR,172.16.0.0/12,DIRECT,no-resolve',
  'IP-CIDR,192.168.0.0/16,DIRECT,no-resolve',
  'IP-CIDR,224.0.0.0/4,DIRECT,no-resolve',
  'GEOIP,LAN,DIRECT,no-resolve'
]

/** 规则按「顶层逗号」拆 token：AND/OR/NOT 的逻辑括号内可以含逗号（如 AND,((DOMAIN,a.com),(DST-PORT,443)),PROXY） */
export function splitRuleTokens(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let depth = 0
  for (const ch of String(line || '')) {
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) { out.push(cur); cur = '' } else cur += ch
  }
  out.push(cur)
  return out
}

/** 单条规则替换命中策略（手册 §替换策略）：末位策略精确等于 from 才替换；保留 no-resolve 与原始空白风格 */
export function replaceRulePolicy(line: string, from: string, to: string): string {
  const f = String(from || '').trim()
  const t = String(to || '').trim()
  const src = String(line || '')
  if (!f || !t || f === t) return src
  const toks = splitRuleTokens(src)
  if (toks.length < 2) return src
  const type = toks[0].trim().toUpperCase()
  let idx: number
  if (type === 'MATCH') {
    if (toks.length < 2) return src
    idx = 1
  } else {
    let last = toks.length - 1
    if (toks[last].trim().toLowerCase() === 'no-resolve') last--
    // 合法非 MATCH 规则至少 3 段：类型,内容,策略（如 GEOIP,CN,DIRECT）；不足视为非法行原样返回
    if (last < 2) return src
    idx = last
  }
  if (idx <= 0 || idx >= toks.length) return src
  if (toks[idx].trim() !== f) return src
  const raw = toks[idx]
  const lead = raw.match(/^\s*/)?.[0] || ''
  const trail = raw.match(/\s*$/)?.[0] || ''
  toks[idx] = lead + t + trail
  return toks.join(',')
}

/** 批量替换策略：按顺序应用；传入 validPolicies 时，to 不在其中则跳过该条（防改成不存在的策略导致 mihomo 起不来） */
export function applyPolicyReplacements(rules: string[], reps: any, validPolicies?: Set<string> | string[]): string[] {
  if (!Array.isArray(rules)) return rules
  if (!Array.isArray(reps) || !reps.length) return rules
  const valid: Set<string> | null = validPolicies
    ? (validPolicies instanceof Set ? validPolicies : new Set(validPolicies))
    : null
  let out = [...rules]
  for (const rep of reps) {
    const f = String(rep?.from || '').trim()
    const t = String(rep?.to || '').trim()
    if (!f || !t || f === t) continue
    if (valid && !valid.has(t)) continue
    out = out.map((r) => replaceRulePolicy(r, f, t))
  }
  return out
}

export function buildConfig(allProxies: any[], subRules: string[], settings: any, importedGroups: any[] = []): string {
  const seen = new Map<string, number>()
  const autoRename = settings.autoRename !== false
  const validProxies = allProxies.filter(isValidProxy)
  /** 每条订阅最终落进 config 的节点名（含去重改名），供代理分组「订阅」开关筛范围 */
  const subNames: Record<string, string[]> = {}
  const proxies = validProxies.map(normalizeCipher).map((p) => {
    const sid = p.__subId
    let out = p
    const n = seen.get(p.name)
    if (n !== undefined) {
      seen.set(p.name, n + 1)
      if (autoRename) out = { ...p, name: p.name + '-' + (n + 1) }
    } else seen.set(p.name, 0)
    if (sid) (subNames[sid] || (subNames[sid] = [])).push(out.name)
    delete out.__subId
    return out
  })
  const dnsIn = settings.dns || {}
  // Hosts 自定义解析（[Host] 语法）
  const modHostLines = moduleHosts(Array.isArray((settings as any).modules) ? (settings as any).modules : [])
  const hostEntries = parseHosts([...modHostLines, ...(Array.isArray((settings as any).hosts) ? (settings as any).hosts : [])])
  const mihomoHosts = toMihomoHosts(hostEntries).hosts
  const testUrl = settings.delayTestUrl || 'https://www.gstatic.com/generate_204'
  // 代理通过/代理链（手册 §代理通过/代理链）：settings.proxyChains[节点名] = 中转节点名
  const chains: Record<string, string> = (settings.proxyChains && typeof settings.proxyChains === 'object') ? settings.proxyChains : {}
  for (const p of proxies) {
    const via = chains[p.name]
    if (via && via !== p.name) p['dialer-proxy'] = via
  }
  // 前置代理（手册 §前置代理）：所有流量先经过 HTTP/SOCKS5 前置代理再连节点
  const fp = settings.frontProxy
  let frontProxyObj: any = null
  if (fp && fp.enable && fp.server && Number(fp.port) > 0) {
    frontProxyObj = {
      name: '⛓ 前置代理',
      type: fp.type === 'http' ? 'http' : 'socks5',
      server: String(fp.server).trim(),
      port: Number(fp.port)
    }
    if (fp.username) frontProxyObj.username = String(fp.username)
    if (fp.password) frontProxyObj.password = String(fp.password)
    for (const p of proxies) p['dialer-proxy'] = frontProxyObj.name
  }
  const cfg: any = {
    'mixed-port': settings.mixedPort || 7897,
    'external-controller': '127.0.0.1:9090',
    mode: settings.mode || 'rule',
    'log-level': settings.logLevel || 'info',
    'allow-lan': !!settings.allowLan,
    'geodata-mode': false,
    'geo-auto-update': false,
    'unified-delay': true,
    'tcp-concurrent': settings.tcpConcurrent !== false,
    ...(settings.ipv6 ? { ipv6: true } : {}),
    'find-process-mode': 'always',
    profile: { 'store-selected': true, 'store-fake-ip': true },
    dns: {
      enable: dnsIn.enable !== false,
      ipv6: !!dnsIn.ipv6,
      'enhanced-mode': dnsIn.enhancedMode || 'fake-ip',
      'fake-ip-range': dnsIn.fakeIpRange || '198.18.0.1/16',
      // 默认 DNS：用于解析上游 DNS 服务器本身的域名
      'default-nameserver': dnsIn.defaultNameserver?.length ? dnsIn.defaultNameserver : ['223.5.5.5', '119.29.29.29'],
      nameserver: dnsIn.nameserver && dnsIn.nameserver.length ? dnsIn.nameserver : ['223.5.5.5'],
      fallback: dnsIn.fallback && dnsIn.fallback.length ? dnsIn.fallback : ['8.8.8.8'],
      // DNS 劫持：所有 53 端口 DNS 请求强制走内核
      ...(dnsIn.hijackAnyPort ? { 'respect-rules': false } : {}),
      // 走代理的域名解析用哪个 DNS（避免 DNS 泄露）
      ...(dnsIn.proxyServerNameserver?.length ? { 'proxy-server-nameserver': dnsIn.proxyServerNameserver } : {}),
      // 域名策略：形如 { 'geosite:cn': ['223.5.5.5'] }
      ...(dnsIn.nameserverPolicy && Object.keys(dnsIn.nameserverPolicy).length
        ? { 'nameserver-policy': dnsIn.nameserverPolicy } : {}),
      // fallback 过滤：境外域名不走 fallback
      ...(dnsIn.fallbackFilterGeoip !== false ? {
        'fallback-filter': {
          geoip: true,
          'geoip-code': dnsIn.fallbackFilterGeoipCode || 'CN',
          ipcidr: dnsIn.fallbackFilterIpcidr || ['240.0.0.0/4']
        }
      } : {})
    },
    proxies: frontProxyObj ? [frontProxyObj, ...proxies] : proxies
  }
  if (Object.keys(mihomoHosts).length) cfg.hosts = mihomoHosts
  if (settings.tun && settings.tun.enable) {
    cfg.tun = {
      enable: true,
      stack: settings.tun.stack || 'mixed',
      'auto-route': true,
      'auto-detect-interface': true,
      'dns-hijack': ['any:53']
    }
  }
  // 规则集（mihomo rule-providers，实测 HTTP 类型 + classical behavior 可用）
  const rps = Array.isArray((settings as any).ruleProviders) ? (settings as any).ruleProviders : []
  const activeProviders = rps.filter((r: any) => r && r.enabled && r.name && r.url)
  if (activeProviders.length) {
    const providers: Record<string, any> = {}
    for (const r of activeProviders) {
      providers[r.name] = {
        type: 'http',
        url: r.url,
        path: './ruleset/' + r.name + '.yaml',
        interval: Number(r.interval) > 0 ? Number(r.interval) : 86400,
        behavior: r.behavior || 'classical',
        // 必须直连：内核拉规则集也走规则匹配，127.0.0.1 会被 MATCH,PROXY 打进代理节点（实测 EOF）
        proxy: 'DIRECT'
      }
    }
    cfg['rule-providers'] = providers
  }
  const names = proxies.map((p) => p.name)
  // 规则优先级：用户手写 > 规则集 > 场景分流；MATCH 一律作为最后的兜底，
  // 否则场景里的 MATCH 会把后面的规则集/订阅规则全部吃掉（实测踩坑）。
  const scene = Array.isArray((settings as any).scenes) ? (settings as any).scenes.find((x: any) => x.id === settings.currentScene) : null
  const sceneAll = scene && Array.isArray(scene.rules) ? scene.rules.filter(Boolean) : []
  const isMatchRule = (r: string) => /^MATCH\s*,/i.test((r || '').trim())
  const sceneMatch = sceneAll.find(isMatchRule) || ''
  const sceneBody = sceneAll.filter((r: string) => !isMatchRule(r))
  const userRules = Array.isArray(settings.customRules) ? settings.customRules.filter(Boolean) : []
  // 模块规则优先级最高（Shadowrocket：模块中的规则优先于配置文件）
  const modRules = moduleRules(Array.isArray((settings as any).modules) ? (settings as any).modules : [])
  const allUserRules = [...modRules, ...userRules]
  // mihomo 不支持的类型（USER-AGENT / URL-REGEX / MITM 层拒绝策略）不能写进 config.yaml（会让整个内核起不来），
  // 这里只写 native 规则；MITM 等效规则由 writeConfig 同步给 MITM 层执行，非法规则直接丢弃。
  const stunRules = settings.disableStun ? ['DST-PORT,3478,REJECT', 'DST-PORT,5349,REJECT', 'DST-PORT,19302,REJECT', 'DST-PORT,19303,REJECT'] : []
  const nativeUserRules = [...stunRules, ...splitRulesForMihomo(allUserRules).native]
  // 规则集 → 生成 RULE-SET 引用规则
  const ruleSetRules = activeProviders.map((r: any) => 'RULE-SET,' + r.name + ',' + (r.target || 'PROXY'))
  const ordered = [...nativeUserRules, ...ruleSetRules, ...sceneBody]
  const explicitMatch = ordered.find(isMatchRule) || ''
  // 规则分层（顺序即优先级，mihomo 自上而下首次命中即生效）：
  //   ① STUN 拦截（禁用 STUN 时最高优先）
  //   ② 模块规则（Shadowrocket 契约：模块规则优先级最高）
  //   ③ LAN/私有地址直连（防断网：访问路由器/NAS/内网服务不能走代理）
  //   ④ 需直连的国外服务（NVIDIA API 等）
  //   ⑤ 用户手写 + 规则集 + 场景规则
  const nativeMod = splitRulesForMihomo(modRules).native
  const orderedNoMatch = ordered.filter((r) => !isMatchRule(r))
  const modPart = nativeMod.filter((r) => orderedNoMatch.includes(r))
  const restPart = orderedNoMatch.filter((r) => !nativeMod.includes(r))
  // GEOIP,CN,DIRECT 统一放到链尾（这里先剔除，末尾只追加一次，避免出现两条一样的规则）
  const custom = Array.from(new Set([...stunRules, ...modPart, ...LAN_DIRECT_RULES, ...DIRECT_SERVICE_RULES, ...restPart.filter((r) => r !== 'GEOIP,CN,DIRECT')]))
  if (!names.length) {
    cfg.rules = applyPolicyReplacements([...custom, 'MATCH,DIRECT'], (settings as any).policyReplacements, ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE'])
    return yaml.dump(cfg, { lineWidth: -1 })
  }

  const nameSet = new Set(names)
  const userGroups = Array.isArray(settings.groups) ? settings.groups : []
  const builtinNames = new Set(['PROXY', 'AUTO'])
  const customGroups: any[] = []
  const testInterval = Number(settings.delayTestInterval) > 0 ? Math.round(Number(settings.delayTestInterval)) : 300
  const testTolerance = Number.isFinite(Number(settings.delayTestTolerance)) ? Number(settings.delayTestTolerance) : 50
  for (const g of userGroups) {
    if (!g || !g.name || builtinNames.has(g.name)) continue
    // 手册 §913 代理分组「订阅」开关：先把范围限定到所选订阅的节点
    let scope: string[] = names
    if (g.subId && subNames[g.subId] && subNames[g.subId].length) {
      const inSub = subNames[g.subId].filter((n) => nameSet.has(n))
      if (inSub.length) scope = inSub
    }
    let members = Array.isArray(g.members) && g.members.length ? g.members.filter((m: string) => nameSet.has(m)) : scope
    // 手册 §913 分组参数 policy-regex-filter：按正则筛节点名（非法正则忽略，不打断配置生成）
    if (typeof g.regex === 'string' && g.regex.trim()) {
      try {
        const re = new RegExp(g.regex.trim())
        members = members.filter((m: string) => re.test(m))
      } catch { /* 非法正则忽略 */ }
    }
    if (!members.length) members = (Array.isArray(g.regex) || g.subId) && scope.length ? scope : names
    if (!members.length) members = names
    const gg: any = { name: g.name, type: g.type || 'select', proxies: members }
    if (g.type === 'url-test' || g.type === 'fallback' || g.type === 'load-balance') {
      gg.url = g.url || testUrl
      gg.interval = g.interval || testInterval
      gg.tolerance = typeof g.tolerance === 'number' ? g.tolerance : testTolerance
      gg.lazy = g.lazy !== false
    }
    customGroups.push(gg)
  }

  // 订阅里自带的策略组（若与内置/自定义冲突则跳过）
  const extraGroups: any[] = []
  const groupNames = new Set<string>([...builtinNames, ...customGroups.map((g) => g.name)])
  for (const g of importedGroups || []) {
    if (!g || !g.name || groupNames.has(g.name)) continue
    const members = (g.proxies || []).filter((m: string) => nameSet.has(m) || groupNames.has(m))
    if (!members.length) continue
    extraGroups.push({ ...g, proxies: members })
    groupNames.add(g.name)
  }

  const proxyGroupNames = [...customGroups.map((g) => g.name), ...extraGroups.map((g) => g.name)]
  const simpleMode = !!settings.simpleMode
  const proxyGroup = simpleMode
    ? { name: 'PROXY', type: 'url-test', proxies: names, url: testUrl, interval: 600, tolerance: 0, lazy: false }
    : { name: 'PROXY', type: 'select', proxies: ['AUTO', ...proxyGroupNames, ...names] }
  cfg['proxy-groups'] = [
    proxyGroup,
    ...(simpleMode ? [] : [{ name: 'AUTO', type: settings.enableFallback ? 'fallback' : 'url-test', proxies: names, url: testUrl, interval: testInterval, tolerance: testTolerance, lazy: false }]),
    ...customGroups,
    ...extraGroups
  ]

  // 过滤掉引用了不存在策略的规则，避免 mihomo 启动失败
  const allowedPolicies = new Set<string>(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'PROXY', 'AUTO', ...proxyGroupNames])
  const ruleOk = (r: string): boolean => {
    const toks = String(r).split(',').map((x) => x.trim())
    return toks.some((t) => allowedPolicies.has(t))
  }
  // 规则顺序 = 优先级（mihomo 自上而下首次命中即生效）：
  //   ① LAN/私有地址直连（防断网，最高优先）
  //   ② 需直连的国外服务（NVIDIA API 等）
  //   ③ 模块规则 > 用户手写规则 > 场景规则（Shadowrocket：模块规则优先）
  //   ④ 订阅自带规则
  //   ⑤ GEOIP,CN,DIRECT（国内直连）
  //   ⑥ MATCH 兜底（必须最后一条，否则会吃掉后面所有规则）
  // 全局去重：场景里已有 GEOIP,CN,DIRECT 时不再重复追加（实测曾出现两条一模一样的）
  // 把 custom 拆成「模块规则区」与「其余区」：
  // 模块规则必须排在 LAN 直连之前（Shadowrocket 契约：模块规则优先级最高，测试 P0-3① 锁定 rules[0]）。
  const subNative = splitRulesForMihomo(subRules || []).native.filter(ruleOk)
  cfg.rules = [...custom, ...subNative, 'GEOIP,CN,DIRECT', sceneMatch || explicitMatch || 'MATCH,PROXY']
  // 替换策略（手册 §替换策略）：只在目标策略确实存在于当前配置时替换；保留上面字面量组装，便于 MATCH 兜底门禁校验
  cfg.rules = applyPolicyReplacements(cfg.rules, (settings as any).policyReplacements, new Set([...allowedPolicies, ...names]))
  return yaml.dump(cfg, { lineWidth: -1 })
}

export function applySubFilter(proxies: any[], filter?: string): any[] {
  const f = String(filter || "").trim();
  if (!f) return proxies;
  if (f.includes("$server")) {
    const out = [];
    for (const p of proxies) {
      const box = { ...p, title: p.name || "", host: p.server || "" };
      let keep;
      try {
        keep = vm.runInNewContext("(function($server){" + f + "\n})($server)", { $server: box, console: { log() {
        }, warn() {
        }, error() {
        } } }, { timeout: 100 });
      } catch (e) {
        throw new Error("筛选脚本执行失败：" + (e && (e as any).message || e));
      }
      if (keep === false) continue;
      const np = { ...p };
      const title = box.title;
      const host = box.host;
      delete box.title;
      delete box.host;
      delete box.name;
      delete box.server;
      const chain = box.chain;
      const mux = box.mux;
      delete box.chain;
      delete box.mux;
      Object.assign(np, box);
      if (typeof title === "string" && title) np.name = title;
      if (typeof host === "string" && host) np.server = host;
      if (mux) np.smux = { enable: true };
      if (chain) {
        const c = String(chain).trim();
        if (c) np["dialer-proxy"] = c.includes("/") ? c.slice(c.lastIndexOf("/") + 1) : c;
      }
      out.push(np);
    }
    return out;
  }
  let re;
  try {
    if (f.startsWith("/")) {
      const last = f.lastIndexOf("/");
      if (last > 0) re = new RegExp(f.slice(1, last), f.slice(last + 1));
      else re = new RegExp(f);
    } else re = new RegExp(f);
  } catch (e) {
    throw new Error("筛选正则无效：" + (e && (e as any).message || e));
  }
  return proxies.filter((p) => re.test(String(p && p.name || "")));
}

function subProxies(sub: any): any[] {
  if (!sub.content) return [];
  let parsed;
  try {
    parsed = parseSubscriptionText(sub.content);
  } catch {
    return [];
  }
  try {
    return applySubFilter(parsed.proxies, sub.filter);
  } catch {
    return parsed.proxies;
  }
}

export function saveSubContent(subs: any[]): void {
  saveSubs(subs);
}

export function rebuildAll(subs: any[], settings: any): { config: string; proxyCount: number } {
  let allProxies: any[] = [];
  const allRules = [];
  const allGroups = [];
  for (const s of subs) {
    if (!s.content) continue;
    try {
      const parsed = parseSubscriptionText(s.content);
      // 打上来源订阅 id（buildConfig 用完即删，不会写进 config.yaml）
      allProxies = allProxies.concat(applySubFilter(parsed.proxies, s.filter).map((p: any) => ({ ...p, __subId: s.id })));
      allRules.push(...parsed.rules);
      allGroups.push(...parsed.groups || []);
    } catch {
    }
  }
  const config = buildConfig(allProxies, allRules, settings, allGroups);
  return { config, proxyCount: allProxies.length };
}

export function proxyMeta(subs: any[]): Record<string, any> {
  const map: Record<string, any> = {};
  const seen = /* @__PURE__ */ new Map();
  for (const sub of subs) {
    try {
      for (const p of subProxies(sub)) {
        let name = p.name;
        const n = seen.get(name);
        if (n !== void 0) {
          seen.set(name, n + 1);
          name = name + "-" + (n + 1);
        } else seen.set(name, 0);
        map[name] = { ...p, name };
      }
    } catch {
    }
  }
  return map;
}

export function checkSubContent(text: string): string | null {
  const t = (text || "").trim();
  if (!t) return "订阅返回内容为空";
  if (/^<!doctype html/i.test(t) || /^<html/i.test(t) || /<body[\s>]/i.test(t)) {
    return "订阅返回的是 HTML 页面（可能被限流/需要登录/已过期），不是节点配置";
  }
  if (/^[{[]/.test(t) && !/"(proxies|type)"\s*:/.test(t)) {
    try {
      JSON.parse(t);
      return "订阅返回的是 JSON，但不是节点配置";
    } catch {
    }
  }
  return null;
}

export function toNodeUri(p: any): string {
  if (!p || !p.server) return "";
  const extra = toExtraUri(p);
  if (extra) return extra;
  const name = encodeURIComponent(p.name || "");
  if (p.type === "vmess") {
    const json: any = {
      v: "2",
      ps: p.name || "",
      add: p.server,
      port: String(p.port || ""),
      id: p.uuid || "",
      aid: String(p.alterId || 0),
      scy: p.cipher || "auto",
      net: p.network || "tcp",
      type: "none"
    };
    if (p.tls) {
      json.tls = "tls";
      if (p.servername) json.host = p.servername;
    }
    if (p.network === "ws") {
      const wo = p["ws-opts"] || {};
      json.path = wo.path || "/";
      const h = wo.headers?.Host;
      if (h) json.host = h;
    }
    return "vmess://" + Buffer.from(JSON.stringify(json), "utf-8").toString("base64");
  }
  if (p.type === "ss") {
    const userinfo = Buffer.from((p.cipher || "") + ":" + (p.password || ""), "utf-8").toString("base64");
    return "ss://" + userinfo + "@" + p.server + ":" + (p.port || 443) + "#" + name;
  }
  if (p.type === "trojan") {
    const q = new URLSearchParams();
    if (p.sni) q.set("sni", p.sni);
    if (p["skip-cert-verify"]) q.set("allowInsecure", "1");
    const qs = q.toString();
    return "trojan://" + encodeURIComponent(p.password || "") + "@" + p.server + ":" + (p.port || 443) + (qs ? "?" + qs : "") + "#" + name;
  }
  if (p.type === "vless") {
    const q = new URLSearchParams();
    q.set("encryption", "none");
    if (p.flow) q.set("flow", p.flow);
    if (p.network === "ws") {
      q.set("type", "ws");
      const wo = p["ws-opts"] || {};
      if (wo.path) q.set("path", wo.path);
      if (wo.headers?.Host) q.set("host", wo.headers.Host);
    } else if (p.network === "grpc") {
      q.set("type", "grpc");
      q.set("serviceName", p["grpc-opts"]?.["grpc-service-name"] || "");
    } else {
      q.set("type", "tcp");
    }
    if (p.tls) q.set("security", "tls");
    if (p.sni) q.set("sni", p.sni);
    if (p.flow === "xtls-rprx-vision") q.set("security", "reality");
    if (p["reality-opts"]) {
      const ro = p["reality-opts"];
      if (ro["public-key"]) q.set("pbk", ro["public-key"]);
      if (ro["short-id"]) q.set("sid", ro["short-id"]);
    }
    if (p["skip-cert-verify"]) q.set("allowInsecure", "1");
    return "vless://" + (p.uuid || "") + "@" + p.server + ":" + (p.port || 443) + "?" + q.toString() + "#" + name;
  }
  return "";
}

