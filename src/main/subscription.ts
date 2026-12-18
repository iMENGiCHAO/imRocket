import yaml from 'js-yaml'
import { parseHosts, toMihomoHosts } from './hosts'
import { moduleRules, moduleHosts } from './module'
import { splitRulesForMihomo } from './ruletypes'
import { app } from 'electron'
import fs from 'node:fs'
import { writeWithBackup } from './atomic-file'
import path from 'node:path'
import vm from 'node:vm'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'

export interface Subscription {
  id: string
  name: string
  url?: string
  content?: string
  updatedAt?: string
  nodeCount: number
  /** Shadowrocket 风格的订阅节点筛选：正则或 $server 批量整理脚本 */
  filter?: string
  /** 服务端 `subscription-userinfo` 响应头解析出的流量与到期信息 */
  usage?: SubscriptionUsage
}

export interface SubscriptionUsage {
  /** 已上传字节 */
  upload: number
  /** 已下载字节 */
  download: number
  /** 套餐总字节，0 表示服务端未提供 */
  total: number
  /** 到期时间（Unix 秒），0 表示服务端未提供 */
  expire: number
}

/** 解析 `subscription-userinfo: upload=1; download=2; total=3; expire=1700000000`；无有效字段返回 null */
export function parseUserInfo(raw: string | null | undefined): SubscriptionUsage | null {
  if (!raw || typeof raw !== 'string') return null
  const out: SubscriptionUsage = { upload: 0, download: 0, total: 0, expire: 0 }
  let seen = false
  for (const part of raw.split(';')) {
    const m = part.trim().match(/^([a-zA-Z]+)\s*=\s*(-?[0-9.]+)$/)
    if (!m) continue
    const key = m[1].toLowerCase()
    const n = Number(m[2])
    if (!Number.isFinite(n) || n < 0) continue
    const v = Math.floor(n)
    if (key === 'upload') { out.upload = v; seen = true }
    else if (key === 'download') { out.download = v; seen = true }
    else if (key === 'total') { out.total = v; seen = true }
    else if (key === 'expire') { out.expire = v; seen = true }
  }
  return seen ? out : null
}

export interface FetchResult {
  text: string
  headers: Record<string, string>
}

function userInfoHeader(headers: Record<string, unknown> | undefined | null): string {
  if (!headers) return ''
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === 'subscription-userinfo') {
      const v = headers[k]
      return Array.isArray(v) ? String(v[0] || '') : String(v || '')
    }
  }
  return ''
}

const subFile = (): string => path.join(app.getPath('userData'), 'subscriptions.json')

export function loadSubs(): Subscription[] {
  try { return JSON.parse(fs.readFileSync(subFile(), 'utf-8')) } catch { return [] }
}

function saveSubs(s: Subscription[]): void {
  // 原子写 + 备份：订阅写坏了会导致节点全丢，且启动时读它会抛异常
  writeWithBackup(subFile(), JSON.stringify(s, null, 2) + '\n')
}

function fetchErrorMessage(e: any): string {
  const msg = String((e && e.message) || e || '')
  const cause = String((e && e.cause && (e.cause.code || e.cause.message)) || '')
  const all = (msg + ' ' + cause).toLowerCase()
  if (all.includes('timeout') || all.includes('aborted') || (e && e.name === 'TimeoutError')) return '下载超时（20 秒），请检查网络或稍后重试'
  if (all.includes('enotfound') || all.includes('eai_again') || all.includes('getaddrinfo')) return '域名解析失败，请检查网络或链接是否正确'
  if (all.includes('econnrefused')) return '连接被拒绝，目标服务器未响应'
  if (all.includes('econnreset')) return '连接被重置，请检查网络或稍后重试'
  if (all.includes('certificate') || all.includes('ssl') || all.includes('tls')) return '证书校验失败：' + (cause || msg).slice(0, 80)
  if (all.includes('fetch failed') || all.includes('network')) return '网络请求失败，请检查网络连接'
  return (msg || cause || '未知网络错误').slice(0, 160)
}

function httpStatusError(status: number): Error {
  return new Error('订阅下载失败：HTTP ' + status + (status === 404 ? '（链接不存在或已失效）' : status === 403 ? '（被服务器拒绝，链接可能已失效）' : ''))
}

/** 通过本机 HTTP 代理抓取（支持 http/https 与最多 5 次重定向），不依赖系统代理设置 */
function fetchViaProxyOnce(url: string, proxyUrl: string, userAgent: string, timeoutMs: number, redirects: number): Promise<FetchResult> {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const proxy = new URL(proxyUrl)
    const isHttps = target.protocol === 'https:'
    const targetPort = Number(target.port || (isHttps ? 443 : 80))
    const headers: Record<string, string | number> = { Host: target.host, 'User-Agent': userAgent, Connection: 'close', Accept: '*/*' }
    const proxyAuth = proxy.username || proxy.password
      ? 'Basic ' + Buffer.from(decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password)).toString('base64')
      : ''
    let settled = false
    const fail = (e: any): void => { if (!settled) { settled = true; reject(e) } }
    const succeed = (text: string, hdrs?: Record<string, unknown>): void => { if (!settled) { settled = true; resolve({ text, headers: { 'subscription-userinfo': userInfoHeader(hdrs) } }) } }
    const handleResponse = (res: http.IncomingMessage): void => {
      const status = Number(res.statusCode || 0)
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume()
        if (redirects >= 5) return fail(new Error('订阅下载失败：重定向次数过多'))
        try {
          const nextUrl = new URL(String(res.headers.location), target).toString()
          fetchViaProxyOnce(nextUrl, proxyUrl, userAgent, timeoutMs, redirects + 1).then((r) => succeed(r.text, r.headers), fail)
        } catch (e) { fail(e) }
        return
      }
      if (status < 200 || status >= 300) { res.resume(); return fail(httpStatusError(status)) }
      const chunks: Buffer[] = []
      let total = 0
      res.on('data', (c: Buffer) => {
        total += c.length
        if (total > 32 * 1024 * 1024) { res.destroy(); return fail(new Error('订阅下载失败：响应内容过大')) }
        chunks.push(c)
      })
      res.on('end', () => succeed(Buffer.concat(chunks).toString('utf8'), res.headers))
      res.on('error', (e) => fail(new Error('订阅下载失败：读取响应内容失败（' + fetchErrorMessage(e) + '）')))
    }
    try {
      if (!isHttps) {
        const req = http.request({
          host: proxy.hostname, port: Number(proxy.port || 80), method: 'GET',
          path: target.href,
          headers: proxyAuth ? { ...headers, 'Proxy-Authorization': proxyAuth } : headers
        }, handleResponse)
        req.on('error', (e) => fail(new Error('订阅下载失败（通过代理）：' + fetchErrorMessage(e))))
        req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')))
        req.end()
        return
      }
      const conn = http.request({
        host: proxy.hostname, port: Number(proxy.port || 80), method: 'CONNECT',
        path: target.hostname + ':' + targetPort,
        headers: proxyAuth ? { Host: target.hostname + ':' + targetPort, 'Proxy-Authorization': proxyAuth } : { Host: target.hostname + ':' + targetPort }
      })
      conn.on('connect', (res, socket, head) => {
        if (res.statusCode !== 200) { socket.destroy(); return fail(new Error('订阅下载失败（通过代理）：代理 CONNECT 返回 HTTP ' + res.statusCode)) }
        if (head && head.length) socket.unshift(head)
        const tlsSocket = tls.connect({ socket, servername: target.hostname, ALPNProtocols: ['http/1.1'] })
        const req = https.request({
          host: target.hostname, port: targetPort,
          path: target.pathname + target.search,
          method: 'GET', headers,
          createConnection: () => tlsSocket
        }, handleResponse)
        req.on('error', (e) => fail(new Error('订阅下载失败（通过代理）：' + fetchErrorMessage(e))))
        req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')))
        req.end()
      })
      conn.on('error', (e) => fail(new Error('订阅下载失败（通过代理）：' + fetchErrorMessage(e))))
      conn.setTimeout(timeoutMs, () => conn.destroy(new Error('timeout')))
      conn.end()
    } catch (e: any) {
      fail(new Error('订阅下载失败（通过代理）：' + fetchErrorMessage(e)))
    }
  })
}

export async function fetchUrlWithMeta(url: string, userAgent?: string, opts?: { proxyUrl?: string; timeoutMs?: number }): Promise<FetchResult> {
  const ua = userAgent || 'clash-verge/1.6.6'
  if (opts && opts.proxyUrl) {
    return fetchViaProxyOnce(url, opts.proxyUrl, ua, Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 20000, 0)
  }
  let res: Response
  try {
    res = await fetch(url, { headers: { 'User-Agent': ua }, signal: AbortSignal.timeout(Number(opts?.timeoutMs) > 0 ? Number(opts?.timeoutMs) : 20000) })
  } catch (e: any) {
    throw new Error('订阅下载失败：' + fetchErrorMessage(e))
  }
  if (!res.ok) throw httpStatusError(res.status)
  const headers = { 'subscription-userinfo': res.headers.get('subscription-userinfo') || '' }
  try {
    return { text: await res.text(), headers }
  } catch (e: any) {
    throw new Error('订阅下载失败：读取响应内容失败（' + fetchErrorMessage(e) + '）')
  }
}

export async function fetchUrl(url: string, userAgent?: string, opts?: { proxyUrl?: string; timeoutMs?: number }): Promise<string> {
  return (await fetchUrlWithMeta(url, userAgent, opts)).text
}

/**
 * 统一导入入口的类型识别：
 * - 单条 http(s) 链接默认按「订阅地址」处理；
 * - 仅当它结构上明显是 HTTP 代理节点（带账号密码或显式端口，且没有路径/查询参数）时按节点解析；
 * - 其余（节点 URI、多行链接、Clash/mihomo YAML、base64、SSD）一律按内容解析。
 */
export function detectImportInput(raw: string): { kind: 'url' | 'content'; value: string } {
  const text = String(raw ?? '').replace(/^\uFEFF/, '').trim()
  if (!text) return { kind: 'content', value: '' }
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines.length === 1 && /^https?:\/\//i.test(text) && !looksLikeHttpProxyUri(text)) {
    return { kind: 'url', value: text }
  }
  return { kind: 'content', value: text }
}

function looksLikeHttpProxyUri(uri: string): boolean {
  try {
    const u = new URL(uri)
    if (!u.hostname) return false
    const pathname = u.pathname || '/'
    const hasPath = pathname !== '/' && pathname !== ''
    if (hasPath || u.search || u.hash) return false
    const hasCred = !!u.username || !!u.password
    const authority = uri.replace(/^https?:\/\//i, '').split(/[/?#]/)[0]
    const explicitPort = /:\d+$/.test(authority)
    return hasCred || explicitPort
  } catch { return false }
}

import { PROTO_URI_RE, parseExtraUri, toExtraUri, b64DecodeLoose } from './share-protocols'

function safeDecode(s: string): string {
  try { return decodeURIComponent(s) } catch { return s }
}

/** 解析 SS 插件串（SIP002 `?plugin=` 或 SSD plugin_opts）：obfs-local / simple-obfs / v2ray-plugin */
function applySsPlugin(proxy: any, raw: string): void {
  const toks = String(raw || '').split(';').map((s) => s.trim()).filter(Boolean)
  if (!toks.length) return
  const name = toks[0].toLowerCase()
  const kv: Record<string, string> = {}
  const flags = new Set<string>()
  for (const tok of toks.slice(1)) {
    const i = tok.indexOf('=')
    if (i > 0) kv[tok.slice(0, i).trim().toLowerCase()] = tok.slice(i + 1).trim()
    else flags.add(tok.toLowerCase())
  }
  if (name === 'obfs-local' || name === 'simple-obfs' || name === 'obfs') {
    const opts: any = { mode: kv.obfs || kv.mode || 'http' }
    const host = kv['obfs-host'] || kv.host
    if (host) opts.host = host
    proxy.plugin = 'obfs'
    proxy['plugin-opts'] = opts
  } else if (name === 'v2ray-plugin') {
    const opts: any = { mode: kv.mode || 'websocket' }
    if (flags.has('tls') || kv.tls === '1' || kv.tls === 'true') opts.tls = true
    if (kv.host) opts.host = kv.host
    if (kv.path) opts.path = kv.path
    if (kv.mux !== undefined) opts.mux = kv.mux === '1' || kv.mux === 'true'
    proxy.plugin = 'v2ray-plugin'
    proxy['plugin-opts'] = opts
  }
}

/** SSD 订阅格式：ssd://base64(JSON)，内含多台 ss 节点 */
function parseSsd(uri: string): any[] {
  try {
    const j: any = JSON.parse(b64DecodeLoose(uri.trim().slice('ssd://'.length)))
    const defPort = Number(j.port || 443)
    const defCipher = j.encryption || 'aes-256-cfb'
    const defPw = j.password || ''
    const out: any[] = []
    for (const s of Array.isArray(j.servers) ? j.servers : []) {
      if (!s || !s.server) continue
      const cipher = s.encryption || defCipher
      const password = s.password || defPw
      if (!cipher || !password) continue
      const p: any = {
        name: s.remarks || String(s.server),
        type: 'ss',
        server: String(s.server),
        port: Number(s.port || defPort),
        cipher,
        password,
        udp: true
      }
      if (s.plugin) applySsPlugin(p, s.plugin + ';' + (s.plugin_opts || s.plugin_options || ''))
      out.push(p)
    }
    return out
  } catch { return [] }
}

export function parseSubscriptionText(text: string): { proxies: any[]; rules: string[]; groups: any[] } {
  const t = (text || '').replace(/^\uFEFF/, '').trim()
  if (!t) return { proxies: [], rules: [], groups: [] }
  try {
    const doc: any = yaml.load(t)
    if (doc && Array.isArray(doc.proxies) && doc.proxies.length) {
      const groups = Array.isArray(doc['proxy-groups']) ? doc['proxy-groups'] : []
      return { proxies: doc.proxies, rules: Array.isArray(doc.rules) ? doc.rules : [], groups }
    }
  } catch { /* not yaml */ }
  if (/^ssd:\/\//i.test(t)) {
    const proxies = parseSsd(t)
    if (proxies.length) return { proxies, rules: [], groups: [] }
  }
  const tryB64 = (s: string): string | null => {
    if (!/^[A-Za-z0-9+/_=\-\s]+$/.test(s)) return null
    try {
      const dec = b64DecodeLoose(s)
      return dec && (PROTO_URI_RE.test(dec) || /^ssd:\/\//i.test(dec.trim())) ? dec : null
    } catch { return null }
  }
  const uriText: string | null = PROTO_URI_RE.test(t) ? t : tryB64(t)
  if (uriText) {
    const trimmedUri = uriText.trim()
    if (/^ssd:\/\//i.test(trimmedUri)) {
      const proxies = parseSsd(trimmedUri)
      if (proxies.length) return { proxies, rules: [], groups: [] }
    }
    const proxies = uriText
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^\uFEFF/, ''))
      .filter((l) => l && !l.startsWith('#') && !l.startsWith(';') && !l.startsWith('//'))
      .map(parseNodeUri).filter(Boolean)
    if (proxies.length) return { proxies, rules: [], groups: [] }
  }
  throw new Error('无法识别的订阅格式（支持 Clash / mihomo YAML、base64 节点列表、SSD、裸 URI：VMess/VLESS/SS/Trojan/Hysteria/Hysteria2/TUIC/AnyTLS/SSR/Snell/SOCKS5/HTTP）')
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
  // hysteria v1 必须有 auth-str
  if (p.type === 'hysteria' && !p['auth-str']) return false
  // hysteria2 / anytls 必须有 password
  if ((p.type === 'hysteria2' || p.type === 'anytls') && !p.password) return false
  // wireguard 必须有私钥和地址（YAML 订阅常见）
  if (p.type === 'wireguard' && (!p['private-key'] || !p.address)) return false
  // ssr 必须有 cipher 和 password
  if (p.type === 'ssr' && (!p.cipher || !p.password)) return false
  // tuic 必须有 uuid 和 password（或 token）
  if (p.type === 'tuic' && ((!p.uuid || !p.password) && !p.token)) return false
  // snell 必须有 psk
  if (p.type === 'snell' && !p.psk) return false
  // 传输层只保留 mihomo 支持的形态，避免一个 kcp/quic 老节点拖垮整份配置
  if (p.network && !['tcp', 'ws', 'grpc', 'h2', 'http', 'xhttp'].includes(String(p.network).toLowerCase())) return false
  return true
}

export function parseNodeUri(uri: string): any | null {
  try {
    const raw = (uri || '').trim()
    const low = raw.toLowerCase()
    let p: any = null
    if (low.startsWith('vmess://')) p = parseVmess(raw)
    else if (low.startsWith('ss://')) p = parseSS(raw)
    else if (low.startsWith('trojan://')) p = parseTrojan(raw)
    else if (low.startsWith('vless://')) p = parseVless(raw)
    else p = parseExtraUri(raw)
    return isValidProxy(p) ? p : null
  } catch { return null }
}

function boolParam(q: URLSearchParams, ...keys: string[]): boolean {
  for (const k of keys) {
    const v = q.get(k)
    if (v === '1' || v === 'true' || v === 'yes') return true
  }
  return false
}

function alpnList(v: string | null): string[] | undefined {
  if (!v) return undefined
  const arr = v.split(',').map((s) => s.trim()).filter(Boolean)
  return arr.length ? arr : undefined
}

function applyTransport(proxy: any, q: URLSearchParams, defaultHost?: string): void {
  const net = (q.get('type') || q.get('network') || q.get('net') || 'tcp').toLowerCase()
  const host = q.get('host') || defaultHost || ''
  if (net === 'ws') {
    const ws: any = { path: q.get('path') || '/' }
    if (host) ws.headers = { Host: host }
    proxy.network = 'ws'
    proxy['ws-opts'] = ws
  } else if (net === 'httpupgrade') {
    const ws: any = { path: q.get('path') || '/', 'v2ray-http-upgrade': true }
    if (host) ws.headers = { Host: host }
    proxy.network = 'ws'
    proxy['ws-opts'] = ws
  } else if (net === 'grpc') {
    proxy.network = 'grpc'
    proxy['grpc-opts'] = { 'grpc-service-name': q.get('serviceName') || q.get('path') || '' }
  } else if (net === 'h2') {
    const h2: any = { path: q.get('path') || '/' }
    if (host) h2.host = host.split(',').map((s) => s.trim()).filter(Boolean)
    proxy.network = 'h2'
    proxy['h2-opts'] = h2
  } else if (net === 'http') {
    const hp: any = { path: [q.get('path') || '/'] }
    if (host) hp.headers = { Host: host.split(',').map((s) => s.trim()).filter(Boolean) }
    proxy.network = 'http'
    proxy['http-opts'] = hp
  } else if (net === 'xhttp' || net === 'splithttp') {
    const xo: any = { path: q.get('path') || '/' }
    if (host) xo.host = host
    if (q.get('mode')) xo.mode = q.get('mode')
    proxy.network = 'xhttp'
    proxy['xhttp-opts'] = xo
  } else if (net !== 'tcp' && net !== 'none') {
    proxy.network = net
  }
}

function parseVmess(uri: string): any {
  const raw = uri.slice('vmess://'.length).trim()
  // ① 标准 vmess://base64(JSON)
  let json: any = null
  try { json = JSON.parse(b64DecodeLoose(raw.split('#')[0])) } catch { /* 尝试 URI 形态 */ }
  if (json && typeof json === 'object' && json.add) {
    const proxy: any = {
      name: json.ps || `${json.add}:${json.port}`,
      type: 'vmess',
      server: String(json.add).trim(),
      port: Number(json.port),
      uuid: json.id,
      alterId: Number(json.aid || 0),
      cipher: json.scy || 'auto',
      udp: true
    }
    if (json.tls && json.tls !== 'none') {
      proxy.tls = true
      const sni = json.sni || json.host
      if (sni) proxy.servername = sni
      const alpn = alpnList(json.alpn ? String(json.alpn) : null)
      if (alpn) proxy.alpn = alpn
      if (json.fp) proxy['client-fingerprint'] = json.fp
      if (json['skip-cert-verify'] || json.allowInsecure) proxy['skip-cert-verify'] = true
    }
    const net = String(json.net || 'tcp').toLowerCase()
    if (net === 'ws') {
      const ws: any = { path: json.path || '/' }
      if (json.host) ws.headers = { Host: json.host }
      proxy.network = 'ws'
      proxy['ws-opts'] = ws
    } else if (net === 'grpc') {
      proxy.network = 'grpc'
      proxy['grpc-opts'] = { 'grpc-service-name': json.path || json.serviceName || '' }
    } else if (net === 'h2') {
      const h2: any = { path: json.path || '/' }
      if (json.host) h2.host = [json.host]
      proxy.network = 'h2'
      proxy['h2-opts'] = h2
    } else if (net === 'http') {
      const hp: any = { path: [json.path || '/'] }
      if (json.host) hp.headers = { Host: [json.host] }
      proxy.network = 'http'
      proxy['http-opts'] = hp
    } else if (net && net !== 'tcp') {
      proxy.network = net
    }
    return proxy
  }
  // ② URI 形态 vmess://uuid@host:port?security=tls&type=ws...
  if (raw.includes('@')) {
    const u = new URL('vmess://' + raw)
    const q = u.searchParams
    const proxy: any = {
      name: safeDecode(u.hash.slice(1)) || 'vmess-node',
      type: 'vmess',
      server: u.hostname,
      port: Number(u.port || 443),
      uuid: safeDecode(u.username || ''),
      alterId: 0,
      cipher: 'auto',
      udp: true
    }
    const sec = (q.get('security') || '').toLowerCase()
    if (sec === 'tls' || sec === 'reality' || boolParam(q, 'tls')) {
      proxy.tls = true
      const sni = q.get('sni') || q.get('peer') || q.get('host')
      if (sni) proxy.servername = sni
      const alpn = alpnList(q.get('alpn')); if (alpn) proxy.alpn = alpn
      if (q.get('fp')) proxy['client-fingerprint'] = q.get('fp')
      if (boolParam(q, 'allowInsecure', 'insecure', 'skip-cert-verify')) proxy['skip-cert-verify'] = true
    }
    applyTransport(proxy, q, q.get('host') || undefined)
    return proxy
  }
  throw new Error('bad vmess uri')
}

function parseSS(uri: string): any {
  const rest = uri.slice('ss://'.length)
  const hashIdx = rest.indexOf('#')
  const name = hashIdx >= 0 ? safeDecode(rest.slice(hashIdx + 1)) : 'ss-node'
  let main = hashIdx >= 0 ? rest.slice(0, hashIdx) : rest
  let query = ''
  const qIdx = main.indexOf('?')
  if (qIdx >= 0) { query = main.slice(qIdx + 1); main = main.slice(0, qIdx) }
  main = main.replace(/\/+$/, '')
  let method = '', password = '', server = '', port = ''
  if (main.includes('@')) {
    const at = main.lastIndexOf('@')
    const userinfo = main.slice(0, at)
    const hostpart = main.slice(at + 1)
    // SIP002：userinfo 可为 base64(method:password) 或 URL 编码的明文 method:password
    let dec = ''
    const plain = safeDecode(userinfo)
    const pci = plain.indexOf(':')
    if (pci > 0) {
      method = plain.slice(0, pci); password = plain.slice(pci + 1)
    }
    if (!method) {
      dec = b64DecodeLoose(plain)
      const ci = dec.indexOf(':')
      if (ci > 0) { method = dec.slice(0, ci); password = dec.slice(ci + 1) }
    }
    if (hostpart.startsWith('[')) {
      const m = hostpart.match(/^\[(.+)\]:(\d+)$/)
      if (!m) throw new Error('bad ss ipv6')
      server = m[1]; port = m[2]
    } else {
      const hi = hostpart.lastIndexOf(':')
      if (hi < 0) throw new Error('bad ss host')
      server = hostpart.slice(0, hi)
      port = hostpart.slice(hi + 1).replace(/\/.*/, '')
    }
  } else {
    const dec = b64DecodeLoose(main)
    const m = dec.match(/^(.+?):(.+)@(.+):(\d+)$/)
    if (!m) throw new Error('bad ss uri')
    method = m[1]; password = m[2]; server = m[3]; port = m[4]
  }
  if (!method || !password || !server || !port) throw new Error('bad ss uri')
  const proxy: any = { name: name || 'ss-node', type: 'ss', server, port: Number(port), cipher: method, password, udp: true }
  if (query) {
    const q = new URLSearchParams(query)
    const plugin = q.get('plugin')
    if (plugin) applySsPlugin(proxy, plugin)
  }
  return proxy
}

function parseTrojan(uri: string): any {
  const u = new URL(uri)
  const q = u.searchParams
  const name = safeDecode(u.hash.slice(1)) || 'trojan-node'
  const proxy: any = { name, type: 'trojan', server: u.hostname, port: Number(u.port || 443), password: safeDecode(u.username), udp: true }
  const sni = q.get('sni') || q.get('peer')
  if (sni) proxy.sni = sni
  if (boolParam(q, 'allowInsecure', 'insecure', 'skip-cert-verify')) proxy['skip-cert-verify'] = true
  const alpn = alpnList(q.get('alpn')); if (alpn) proxy.alpn = alpn
  const fp = q.get('fp') || q.get('fingerprint'); if (fp) proxy['client-fingerprint'] = fp
  const host = q.get('host')
  applyTransport(proxy, q, host || undefined)
  return proxy
}

function parseVless(uri: string): any {
  const u = new URL(uri)
  const q = u.searchParams
  const name = safeDecode(u.hash.slice(1)) || 'vless-node'
  const proxy: any = { name, type: 'vless', server: u.hostname, port: Number(u.port || 443), uuid: safeDecode(u.username), udp: true }
  const security = (q.get('security') || (q.get('tls') === '1' ? 'tls' : '')).toLowerCase()
  if (security === 'tls' || security === 'reality') {
    proxy.tls = true
    const sni = q.get('sni') || q.get('peer')
    if (sni) proxy.servername = sni
    if (security === 'reality') {
      const pbk = q.get('pbk') || ''
      // 校验 32 字节 x25519 公钥，坏公钥会让 mihomo 整份配置校验失败；无效时退化为普通 TLS 节点
      let keyOk = false
      try {
        const k = pbk.replace(/-/g, '+').replace(/_/g, '/')
        keyOk = !!k && Buffer.from(k, 'base64').length === 32
      } catch { keyOk = false }
      if (keyOk) proxy['reality-opts'] = { 'public-key': pbk, 'short-id': q.get('sid') || '' }
    }
    const alpn = alpnList(q.get('alpn')); if (alpn) proxy.alpn = alpn
    const fp = q.get('fp') || q.get('fingerprint'); if (fp) proxy['client-fingerprint'] = fp
    if (boolParam(q, 'allowInsecure', 'insecure', 'skip-cert-verify')) proxy['skip-cert-verify'] = true
  }
  if (q.get('flow')) proxy.flow = q.get('flow')
  if (q.get('packetEncoding')) proxy['packet-encoding'] = q.get('packetEncoding')
  applyTransport(proxy, q, q.get('host') || undefined)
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
    'external-controller': '127.0.0.1:' + (Number(settings.controllerPort) >= 1024 && Number(settings.controllerPort) <= 65535 ? Math.round(Number(settings.controllerPort)) : 9090),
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
    ? { name: 'PROXY', type: 'url-test', proxies: names, url: testUrl, interval: testInterval, tolerance: testTolerance, lazy: false }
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
  const hostPort = (server: string, port: any, def: number) => {
    const s = String(server || "").includes(":") && !String(server).startsWith("[") ? `[${server}]` : String(server)
    return s + ":" + (port || def)
  }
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
      const sni = p.servername || p.sni;
      if (sni) json.sni = sni;
      if (Array.isArray(p.alpn) && p.alpn.length) json.alpn = p.alpn.join(",");
      if (p["client-fingerprint"]) json.fp = p["client-fingerprint"];
      if (p["skip-cert-verify"]) json["skip-cert-verify"] = true;
    }
    if (p.network === "ws") {
      const wo = p["ws-opts"] || {};
      json.path = wo.path || "/";
      const h = wo.headers?.Host;
      if (h) json.host = h;
      if (wo["v2ray-http-upgrade"]) json.net = "httpupgrade";
    } else if (p.network === "grpc") {
      json.path = p["grpc-opts"]?.["grpc-service-name"] || "";
    } else if (p.network === "h2") {
      const ho = p["h2-opts"] || {};
      json.path = ho.path || "/";
      if (Array.isArray(ho.host) && ho.host.length) json.host = ho.host[0];
    } else if (p.network === "http") {
      const ho = p["http-opts"] || {};
      json.path = Array.isArray(ho.path) ? ho.path[0] : (ho.path || "/");
      const hh = ho.headers?.Host;
      if (Array.isArray(hh) && hh.length) json.host = hh[0];
    }
    return "vmess://" + Buffer.from(JSON.stringify(json), "utf-8").toString("base64");
  }
  if (p.type === "ss") {
    const userinfo = Buffer.from((p.cipher || "") + ":" + (p.password || ""), "utf-8").toString("base64");
    let qs = "";
    if (p.plugin === "obfs" && p["plugin-opts"]) {
      const o = p["plugin-opts"] || {};
      const parts = ["obfs-local", "obfs=" + (o.mode || "http")];
      if (o.host) parts.push("obfs-host=" + o.host);
      qs = "?plugin=" + encodeURIComponent(parts.join(";"));
    } else if (p.plugin === "v2ray-plugin" && p["plugin-opts"]) {
      const o = p["plugin-opts"] || {};
      const parts = ["v2ray-plugin", "mode=" + (o.mode || "websocket")];
      if (o.tls) parts.push("tls");
      if (o.host) parts.push("host=" + o.host);
      if (o.path) parts.push("path=" + o.path);
      if (o.mux !== undefined) parts.push("mux=" + (o.mux ? "1" : "0"));
      qs = "?plugin=" + encodeURIComponent(parts.join(";"));
    }
    return "ss://" + userinfo + "@" + hostPort(p.server, p.port, 443) + qs + "#" + name;
  }
  if (p.type === "trojan") {
    const q = new URLSearchParams();
    if (p.sni) q.set("sni", p.sni);
    if (p["skip-cert-verify"]) q.set("allowInsecure", "1");
    if (Array.isArray(p.alpn) && p.alpn.length) q.set("alpn", p.alpn.join(","));
    if (p["client-fingerprint"]) q.set("fp", p["client-fingerprint"]);
    if (p.network === "ws") {
      q.set("type", "ws");
      const wo = p["ws-opts"] || {};
      if (wo.path) q.set("path", wo.path);
      if (wo.headers?.Host) q.set("host", wo.headers.Host);
    } else if (p.network === "grpc") {
      q.set("type", "grpc");
      q.set("serviceName", p["grpc-opts"]?.["grpc-service-name"] || "");
    }
    const qs = q.toString();
    return "trojan://" + encodeURIComponent(p.password || "") + "@" + hostPort(p.server, p.port, 443) + (qs ? "?" + qs : "") + "#" + name;
  }
  if (p.type === "vless") {
    const q = new URLSearchParams();
    q.set("encryption", "none");
    if (p.flow) q.set("flow", p.flow);
    const net = p.network || "tcp";
    if (net === "ws") {
      const wo = p["ws-opts"] || {};
      if (wo["v2ray-http-upgrade"]) {
        q.set("type", "httpupgrade");
      } else {
        q.set("type", "ws");
      }
      if (wo.path) q.set("path", wo.path);
      if (wo.headers?.Host) q.set("host", wo.headers.Host);
    } else if (net === "grpc") {
      q.set("type", "grpc");
      q.set("serviceName", p["grpc-opts"]?.["grpc-service-name"] || "");
    } else if (net === "h2") {
      q.set("type", "h2");
      const ho = p["h2-opts"] || {};
      if (ho.path) q.set("path", ho.path);
      if (Array.isArray(ho.host) && ho.host.length) q.set("host", ho.host.join(","));
    } else if (net === "http") {
      q.set("type", "http");
      const ho = p["http-opts"] || {};
      const pp = Array.isArray(ho.path) ? ho.path[0] : ho.path;
      if (pp) q.set("path", pp);
      const hh = ho.headers?.Host;
      if (Array.isArray(hh) && hh.length) q.set("host", hh.join(","));
      else if (typeof hh === "string") q.set("host", hh);
    } else if (net === "xhttp") {
      q.set("type", "xhttp");
      const xo = p["xhttp-opts"] || {};
      if (xo.path) q.set("path", xo.path);
      if (xo.host) q.set("host", xo.host);
      if (xo.mode) q.set("mode", xo.mode);
    } else {
      q.set("type", net);
    }
    const ro = p["reality-opts"];
    if (p.tls) {
      q.set("security", ro && ro["public-key"] ? "reality" : "tls");
    }
    const sni = p.servername || p.sni;
    if (sni) q.set("sni", sni);
    if (ro) {
      if (ro["public-key"]) q.set("pbk", ro["public-key"]);
      if (ro["short-id"]) q.set("sid", ro["short-id"]);
    }
    if (p["client-fingerprint"]) q.set("fp", p["client-fingerprint"]);
    if (Array.isArray(p.alpn) && p.alpn.length) q.set("alpn", p.alpn.join(","));
    if (p["skip-cert-verify"]) q.set("allowInsecure", "1");
    if (p["packet-encoding"]) q.set("packetEncoding", p["packet-encoding"]);
    return "vless://" + (p.uuid || "") + "@" + hostPort(p.server, p.port, 443) + "?" + q.toString() + "#" + name;
  }
  return "";
}

