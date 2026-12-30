import net from 'node:net'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import dns from 'node:dns'
import { execFile } from 'node:child_process'
import { DEFAULT_DELAY_TEST_URL, DEFAULT_MIXED_PORT } from './defaults'

export type IpVersion = 0 | 4 | 6
export interface TraceInfo {
  ok: boolean
  ip: string
  loc: string
  colo: string
  ipVersion: IpVersion
  ms: number
  error?: string
}

export interface DnsPolicyAudit {
  mode: 'off' | 'encrypted' | 'partial' | 'plain'
  encrypted: boolean
  servers: string[]
  encryptedCount: number
  plainCount: number
  detail: string
}

export interface Ipv6LeakAudit {
  enabled: boolean
  tunEnabled: boolean
  directVersion: IpVersion
  proxyVersion: IpVersion
  risk: boolean
  detail: string
}

export interface ProxyCheckResult {
  ts: number
  coreRunning: boolean
  controller: { ok: boolean; ms: number }
  mixedPort: { ok: boolean; ms: number; port: number }
  proxy: { ok: boolean; status: number; ms: number; error?: string; url: string }
  dns: { ok: boolean; ip: string; ms: number; error?: string; host: string }
  systemProxy: { on: boolean; port: string }
  exit: {
    direct: TraceInfo
    proxy: TraceInfo
    changed: boolean
    sameIp: boolean
  }
  ipv6: Ipv6LeakAudit
  dnsPolicy: DnsPolicyAudit
  warnings: string[]
  grade: 'ok' | 'warn' | 'fail'
  summary: string
}

export type DetectResult = ProxyCheckResult

export function parseScutilProxy(text: string): { on: boolean; port: string } {
  const get = (k: string) => { const m = String(text || '').match(new RegExp('\\b' + k + '\\s*:\\s*(\\S+)')); return m ? m[1] : '' }
  const httpOn = get('HTTPEnable') === '1'
  const httpsOn = get('HTTPSEnable') === '1'
  const socksOn = get('SOCKSEnable') === '1'
  const port = (httpsOn && get('HTTPSPort')) || (httpOn && get('HTTPPort')) || (socksOn && get('SOCKSPort')) || ''
  return { on: httpOn || httpsOn || socksOn, port: String(port || '') }
}

/** 解析 Cloudflare /cdn-cgi/trace 文本（key=value 行） */
export function parseCloudflareTrace(text: string): { ip: string; loc: string; colo: string; warp: string; ipVersion: IpVersion } {
  const map: Record<string, string> = {}
  for (const line of String(text || '').split(/\r?\n/)) {
    const i = line.indexOf('=')
    if (i <= 0) continue
    map[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  const ip = map.ip || ''
  const ipVersion: IpVersion = ip.includes(':') ? 6 : (ip.includes('.') ? 4 : 0)
  return { ip, loc: map.loc || '', colo: map.colo || '', warp: map.warp || '', ipVersion }
}

/** DoH / DoT / DoQ 才算加密上游；tcp://、udp://、裸 IP、system 均为明文 */
export function isEncryptedDnsServer(server: string): boolean {
  return /^(https|tls|quic|h3):\/\//i.test(String(server || '').trim())
}

/** 审计当前 DNS 配置的加密覆盖情况（只统计实际参与解析的 nameserver + fallback） */
export function auditDnsPolicy(dnsIn: any): DnsPolicyAudit {
  const d = dnsIn && typeof dnsIn === 'object' ? dnsIn : {}
  if (d.enable === false) {
    return { mode: 'off', encrypted: false, servers: [], encryptedCount: 0, plainCount: 0, detail: 'DNS 模块已关闭，域名由系统或代理解析' }
  }
  const nameserver: string[] = Array.isArray(d.nameserver) && d.nameserver.length ? d.nameserver.map(String) : ['223.5.5.5']
  const fallback: string[] = Array.isArray(d.fallback) && d.fallback.length ? d.fallback.map(String) : ['8.8.8.8']
  const servers = [...nameserver, ...fallback]
  const encryptedCount = servers.filter(isEncryptedDnsServer).length
  const plainCount = servers.length - encryptedCount
  const encrypted = servers.length > 0 && plainCount === 0
  const mode: DnsPolicyAudit['mode'] = encrypted ? 'encrypted' : (encryptedCount > 0 ? 'partial' : 'plain')
  const detail = encrypted
    ? '全部 ' + servers.length + ' 个上游均已加密（DoH/DoT/DoQ）'
    : (encryptedCount > 0 ? '部分加密：' + encryptedCount + ' 个加密，' + plainCount + ' 个明文' : '明文 DNS：' + plainCount + ' 个上游未加密')
  return { mode, encrypted, servers, encryptedCount, plainCount, detail }
}

/** 评估 IPv6 泄漏风险：关闭 IPv6 且启用 TUN，但直连仍走 IPv6 时判为风险 */
export function evaluateIpv6Leak(settings: any, direct: TraceInfo | null | undefined, proxy: TraceInfo | null | undefined): Ipv6LeakAudit {
  const enabled = !!settings?.ipv6
  const tunEnabled = !!(settings?.tun && settings.tun.enable)
  const directVersion: IpVersion = direct?.ok ? direct.ipVersion : 0
  const proxyVersion: IpVersion = proxy?.ok ? proxy.ipVersion : 0
  const risk = !enabled && tunEnabled && directVersion === 6
  let detail = ''
  if (risk) {
    detail = 'IPv6 未启用但直连链路走 IPv6（' + (direct?.ip || '') + '），TUN 下可能绕过代理造成 IPv6 泄漏'
  } else if (!direct?.ok) {
    detail = '直连出口探测失败，暂无法判断 IPv6 泄漏风险'
  } else if (enabled) {
    detail = '已允许 IPv6 解析与转发' + (directVersion === 6 ? '（当前直连为 IPv6）' : '')
  } else if (directVersion === 6 && !tunEnabled) {
    detail = '当前网络直连优先 IPv6；已关闭 IPv6，开启 TUN 时会提示泄漏风险'
  } else if (directVersion === 6 && tunEnabled) {
    detail = '已关闭 IPv6，直连探测为 IPv6 但未命中泄漏判定'
  } else {
    detail = 'IPv6 已关闭，直连出口为 IPv4'
  }
  return { enabled, tunEnabled, directVersion, proxyVersion, risk, detail }
}

function tcpCheck(host: string, port: number, timeoutMs = 1500): Promise<{ ok: boolean; ms: number }> {
  return new Promise((resolve) => {
    const t0 = Date.now()
    let done = false
    const doneWith = (ok: boolean) => { if (done) return; done = true; try { sock.destroy() } catch { /* ignore */ } resolve({ ok, ms: Date.now() - t0 }) }
    const sock = net.createConnection({ host, port })
    sock.setTimeout(timeoutMs)
    sock.once('connect', () => doneWith(true))
    sock.once('timeout', () => doneWith(false))
    sock.once('error', () => doneWith(false))
  })
}

function proxyHttpCheck(port: number, url = DEFAULT_DELAY_TEST_URL, timeoutMs = 5000): Promise<{ ok: boolean; status: number; ms: number; error?: string }> {
  return new Promise((resolve) => {
    const t0 = Date.now()
    // HTTP 代理诊断走明文 HTTP 请求（https 目标需要 CONNECT 隧道，205 状态会被误报为失败）
    const pathUrl = String(url || '').replace(/^https:\/\//i, 'http://')
    const req = http.request({ host: '127.0.0.1', port, path: pathUrl, method: 'GET', timeout: timeoutMs }, (res) => {
      res.resume()
      const status = res.statusCode || 0
      resolve({ ok: status >= 200 && status < 400, status, ms: Date.now() - t0 })
    })
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 0, ms: Date.now() - t0, error: 'timeout' }) })
    req.on('error', (e: any) => resolve({ ok: false, status: 0, ms: Date.now() - t0, error: String(e && e.code || e && e.message || e) }))
    req.end()
  })
}

/** 直连抓 Cloudflare trace（不经过本地代理，用于对比出口 IP 与 IPv6 风险） */
export function fetchTraceDirect(url = 'https://www.cloudflare.com/cdn-cgi/trace', timeoutMs = 3500): Promise<TraceInfo> {
  const started = Date.now()
  return new Promise((resolve) => {
    let settled = false
    let req: http.ClientRequest | null = null
    const finish = (info: TraceInfo) => { if (settled) return; settled = true; try { req?.destroy() } catch { /* ignore */ } resolve(info) }
    const fail = (e: any) => finish({ ok: false, ip: '', loc: '', colo: '', ipVersion: 0, ms: Date.now() - started, error: String(e && (e.code || e.message) || e || 'error') })
    try {
      const u = new URL(url)
      const mod: any = u.protocol === 'http:' ? http : https
      const r = mod.request(u, {
        method: 'GET',
        headers: { 'User-Agent': 'iRocket-NetCheck/0.3.1', Accept: 'text/plain', Connection: 'close' },
        timeout: timeoutMs
      }, (res: http.IncomingMessage) => {
        const status = res.statusCode || 0
        const chunks: Buffer[] = []
        let total = 0
        res.on('data', (c: Buffer) => {
          total += c.length
          if (total > 65536) { try { res.destroy() } catch { /* ignore */ } fail(new Error('响应过大')); return }
          chunks.push(c)
        })
        res.on('end', () => {
          if (settled) return
          if (status < 200 || status >= 300) { fail(new Error('HTTP ' + status)); return }
          const t = parseCloudflareTrace(Buffer.concat(chunks).toString('utf-8'))
          if (!t.ip) { fail(new Error('无效的 trace 响应')); return }
          finish({ ok: true, ip: t.ip, loc: t.loc, colo: t.colo, ipVersion: t.ipVersion, ms: Date.now() - started })
        })
        res.on('error', fail)
      })
      req = r
      r.on('timeout', () => fail(new Error('timeout')))
      r.on('error', fail)
      r.end()
    } catch (e: any) { fail(e) }
  })
}

/** 经本机 mixed 代理（HTTPS CONNECT）抓 Cloudflare trace，获取真实代理出口 IP/地区 */
export function fetchTraceViaProxy(port: number, url = 'https://www.cloudflare.com/cdn-cgi/trace', timeoutMs = 4000, ca?: string | Buffer): Promise<TraceInfo> {
  const started = Date.now()
  return new Promise((resolve) => {
    let settled = false
    let conn: http.ClientRequest | null = null
    let tlsSock: tls.TLSSocket | null = null
    let req: http.ClientRequest | null = null
    let timer: NodeJS.Timeout | null = null
    const cleanup = () => {
      if (timer) { try { clearTimeout(timer) } catch { /* ignore */ } timer = null }
      try { req?.destroy() } catch { /* ignore */ }
      try { tlsSock?.destroy() } catch { /* ignore */ }
      try { conn?.destroy() } catch { /* ignore */ }
    }
    const finish = (info: TraceInfo) => { if (settled) return; settled = true; cleanup(); resolve(info) }
    const fail = (e: any) => finish({ ok: false, ip: '', loc: '', colo: '', ipVersion: 0, ms: Date.now() - started, error: String(e && (e.code || e.message) || e || 'error') })
    try {
      if (!Number.isInteger(port) || port <= 0 || port > 65535) { fail(new Error('内核未运行或端口无效')); return }
      const u = new URL(url)
      if (u.protocol !== 'https:') { fail(new Error('仅支持 HTTPS trace')); return }
      const host = u.hostname
      const targetPort = Number(u.port || 443)
      conn = http.request({
        host: '127.0.0.1', port, method: 'CONNECT', path: host + ':' + targetPort,
        headers: { Host: host + ':' + targetPort, 'User-Agent': 'iRocket-NetCheck/0.3.1' }
      })
      timer = setTimeout(() => fail(new Error('timeout')), timeoutMs)
      conn.on('connect', (res, socket, head) => {
        if (settled) { try { socket.destroy() } catch { /* ignore */ } return }
        if (res.statusCode !== 200) { try { socket.destroy() } catch { /* ignore */ } fail(new Error('代理 CONNECT 返回 HTTP ' + res.statusCode)); return }
        if (head && head.length) socket.unshift(head)
        tlsSock = tls.connect({ socket, servername: host, ALPNProtocols: ['http/1.1'], ...(ca ? { ca } : {}) })
        tlsSock.on('error', fail)
        tlsSock.once('secureConnect', () => {
          if (settled) { try { tlsSock?.destroy() } catch { /* ignore */ } return }
          const agent = new http.Agent({ keepAlive: false })
          ;(agent as any).createConnection = () => tlsSock
          req = http.request({
            host, port: targetPort, path: u.pathname + u.search, method: 'GET',
            headers: { Host: u.host, 'User-Agent': 'iRocket-NetCheck/0.3.1', Accept: 'text/plain', Connection: 'close' },
            agent
          }, (r) => {
            const status = r.statusCode || 0
            const chunks: Buffer[] = []
            let total = 0
            r.on('data', (c: Buffer) => {
              total += c.length
              if (total > 65536) { try { r.destroy() } catch { /* ignore */ } fail(new Error('响应过大')); return }
              chunks.push(c)
            })
            r.on('end', () => {
              if (settled) return
              if (status < 200 || status >= 300) { fail(new Error('HTTP ' + status)); return }
              const t = parseCloudflareTrace(Buffer.concat(chunks).toString('utf-8'))
              if (!t.ip) { fail(new Error('无效的 trace 响应')); return }
              finish({ ok: true, ip: t.ip, loc: t.loc, colo: t.colo, ipVersion: t.ipVersion, ms: Date.now() - started })
            })
            r.on('error', fail)
          })
          req.on('error', fail)
          req.end()
        })
      })
      conn.on('error', fail)
      conn.end()
    } catch (e: any) { fail(e) }
  })
}

function sysProxyInfoFromMac(): Promise<{ on: boolean; port: string }> {
  return new Promise((resolve) => {
    if (process.platform !== 'darwin') {
      // Windows 注册表 / Linux gsettings 也纳入体检，避免跨平台页面永远显示“系统代理未开启”
      // 延迟加载平台代理适配，避免纯体检/演练模块在导入期把 Electron 依赖带进来
      import('./sysproxy').then(({ snapshotPlatformProxy }) => snapshotPlatformProxy()).then((svc) => {
        const on = !!(svc.http.enabled || svc.https.enabled || svc.socks.enabled)
        const first = svc.http.enabled ? svc.http : svc.https.enabled ? svc.https : svc.socks
        resolve({ on, port: on && first.port ? String(first.port) : '' })
      }).catch(() => resolve({ on: false, port: '' }))
      return
    }
    execFile('scutil', ['--proxy'], { timeout: 2000 }, (err, stdout) => {
      if (err) resolve({ on: false, port: '' })
      else resolve(parseScutilProxy(String(stdout || '')))
    })
  })
}

/** 检测代理 + 网络体检：内核/控制器/混合端口/HTTP 代理/DNS/系统代理/出口 IP/IPv6 泄漏/加密 DNS */
export async function detectProxy(settings: any, coreRunning: boolean): Promise<DetectResult> {
  const mixedPort = Number(settings?.mixedPort || DEFAULT_MIXED_PORT)
  const controllerPort = Number(settings?.controllerPort || 9090)
  const testUrl = String(settings?.delayTestUrl || DEFAULT_DELAY_TEST_URL)
  const traceUrl = 'https://www.cloudflare.com/cdn-cgi/trace'
  const directTraceP = fetchTraceDirect(traceUrl, 3500)
  const proxyTraceP: Promise<TraceInfo> = coreRunning
    ? fetchTraceViaProxy(mixedPort, traceUrl, 4000)
    : Promise.resolve({ ok: false, ip: '', loc: '', colo: '', ipVersion: 0, ms: 0, error: '内核未运行' })
  const [controller, mixed, proxy, sys, directTrace, proxyTrace] = await Promise.all([
    tcpCheck('127.0.0.1', controllerPort),
    tcpCheck('127.0.0.1', mixedPort),
    proxyHttpCheck(mixedPort, testUrl),
    sysProxyInfoFromMac(),
    directTraceP,
    proxyTraceP
  ])
  const dnsT0 = Date.now()
  let dnsRes: { ok: boolean; ip: string; ms: number; error?: string; host: string } = { ok: false, ip: '', ms: 0, host: 'www.gstatic.com' }
  try {
    const r = await dns.promises.lookup('www.gstatic.com', { family: 4 })
    dnsRes = { ok: true, ip: r.address, ms: Date.now() - dnsT0, host: 'www.gstatic.com' }
  } catch (e: any) { dnsRes = { ok: false, ip: '', ms: Date.now() - dnsT0, host: 'www.gstatic.com', error: String(e && e.code || e) } }

  const dnsPolicy = auditDnsPolicy(settings?.dns)
  const ipv6 = evaluateIpv6Leak(settings, directTrace, proxyTrace)
  const sameIp = !!(proxyTrace.ok && directTrace.ok && proxyTrace.ip && directTrace.ip && proxyTrace.ip === directTrace.ip)
  const changed = !!(proxyTrace.ok && directTrace.ok && proxyTrace.ip && directTrace.ip && proxyTrace.ip !== directTrace.ip)
  const exit = { direct: directTrace, proxy: proxyTrace, changed, sameIp }

  const items = [coreRunning, controller.ok, mixed.ok, proxy.ok, dnsRes.ok]
  const okCount = items.filter(Boolean).length
  const summary = okCount === items.length ? '全部正常' : `异常 ${items.length - okCount} 项：` + [
    !coreRunning && '内核未运行', !controller.ok && '控制器不可达', !mixed.ok && '混合端口不可达',
    !proxy.ok && '代理请求失败', !dnsRes.ok && 'DNS 解析失败'
  ].filter(Boolean).join('、')

  const warnings: string[] = []
  if (dnsPolicy.mode === 'plain') warnings.push('DNS 上游为明文，建议在 DNS 设置中一键启用「加密 DNS」预设')
  else if (dnsPolicy.mode === 'partial') warnings.push('部分 DNS 上游仍为明文，建议全部使用 DoH/DoT/DoQ')
  else if (dnsPolicy.mode === 'off' && coreRunning) warnings.push('DNS 模块已关闭，域名可能由系统或代理解析，存在泄漏风险')
  if (ipv6.risk) warnings.push(ipv6.detail)
  if (sameIp) warnings.push('代理出口与直连出口 IP 相同，代理可能未生效')
  if (coreRunning && proxy.ok && !proxyTrace.ok) warnings.push('代理出口探测失败：' + (proxyTrace.error || '未知错误'))
  if (coreRunning && sys.on && sys.port && String(sys.port) !== String(mixedPort)) {
    warnings.push('系统代理指向端口 ' + sys.port + '，与混合端口 ' + mixedPort + ' 不一致')
  }
  const grade: DetectResult['grade'] = okCount < items.length ? 'fail' : (warnings.length ? 'warn' : 'ok')
  return {
    ts: Date.now(), coreRunning, controller, mixedPort: { ...mixed, port: mixedPort },
    proxy: { ...proxy, url: testUrl }, dns: dnsRes, systemProxy: sys,
    exit, ipv6, dnsPolicy, warnings, grade, summary
  }
}
