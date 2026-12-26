/**
 * iMrocket Link：局域网 HTTPS 远程控制服务，给 iPhone 伴侣（以及同一 Wi-Fi 下的快捷指令）用。
 *
 * 安全边界：
 *  - 只监听本机私有网段 IPv4（10/8、172.16/12、192.168/16），不绑定公网地址或 0.0.0.0
 *  - 自签名 TLS 证书 + SHA-256 证书指纹固定（iOS 端配对时记录指纹，后续连接校验）
 *  - 所有接口要求 Bearer Token（32 字节随机，常量时间比较）
 *  - 复用本机控制通道的解析与处理逻辑，协议与 CLI / MCP 完全一致
 */
import https from 'node:https'
import http from 'node:http'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { parseControlRequest, handleControlRequest, type ControlDeps } from './control-server'

export interface RemoteLinkInfo {
  ok: boolean
  running: boolean
  port: number
  token: string
  fingerprint: string
  urls: string[]
  pairUrl: string
  qrSvg: string
  message?: string
}

export interface StartRemoteLinkOptions {
  dataDir: string
  port: number
  token?: string
  /** 仅测试用：覆盖监听地址列表 */
  hosts?: string[]
}

export interface RemoteLinkHandle {
  info: RemoteLinkInfo
  close: () => Promise<void>
}

const MAX_BODY = 64 * 1024

/** 只取私有网段 IPv4：局域网伴侣用，避免把控制面暴露到公网网卡 */
export function listLanIPv4(ifaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()): string[] {
  const out: string[] = []
  for (const list of Object.values(ifaces)) {
    for (const it of list || []) {
      const fam = (it as any).family
      if (fam !== 'IPv4' && fam !== 4) continue
      if ((it as any).internal) continue
      const ip = String((it as any).address || '')
      const p = ip.split('.').map(Number)
      if (p.length !== 4 || p.some((n) => !Number.isFinite(n))) continue
      const priv = p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168)
      if (priv && !out.includes(ip)) out.push(ip)
    }
  }
  return out
}

function sha256Fingerprint(der: Buffer): string {
  return crypto.createHash('sha256').update(der).digest('hex').toUpperCase().match(/.{2}/g)!.join(':')
}

interface CertBundle { certPem: string; keyPem: string; fingerprint: string }

/** 缓存自签名证书：首次生成后复用，避免每次启动都重新生成导致 iOS 端需要重新配对 */
export function ensureRemoteCert(dataDir: string, ips: string[]): CertBundle {
  const certPath = path.join(dataDir, 'remote-link-cert.pem')
  const keyPath = path.join(dataDir, 'remote-link-key.pem')
  const fpPath = path.join(dataDir, 'remote-link-fp.txt')
  const hostsPath = path.join(dataDir, 'remote-link-hosts.json')
  const wantedHosts = Array.from(new Set(['127.0.0.1', ...ips])).sort()
  try {
    if (fs.existsSync(certPath) && fs.existsSync(keyPath) && fs.existsSync(fpPath) && fs.existsSync(hostsPath)) {
      const certPem = fs.readFileSync(certPath, 'utf-8')
      const keyPem = fs.readFileSync(keyPath, 'utf-8')
      const fp = fs.readFileSync(fpPath, 'utf-8').trim()
      const savedHosts = JSON.parse(fs.readFileSync(hostsPath, 'utf-8'))
      const sameHosts = Array.isArray(savedHosts) && JSON.stringify([...savedHosts].sort()) === JSON.stringify(wantedHosts)
      if (sameHosts && certPem.includes('BEGIN CERTIFICATE') && keyPem.includes('PRIVATE KEY') && /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(fp)) {
        try { fs.chmodSync(keyPath, 0o600) } catch { /* ignore */ }
        return { certPem, keyPem, fingerprint: fp }
      }
    }
  } catch { /* regenerate */ }

  const forge = require('node-forge')
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = crypto.randomBytes(8).toString('hex')
  cert.validity.notBefore = new Date(Date.now() - 24 * 3600 * 1000)
  cert.validity.notAfter = new Date(Date.now() + 10 * 365 * 24 * 3600 * 1000)
  const attrs = [{ name: 'commonName', value: 'iMrocket Remote Link' }, { name: 'organizationName', value: 'iMrocket' }]
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  const altNames: any[] = [{ type: 2, value: 'localhost' }]
  for (const ip of Array.from(new Set(['127.0.0.1', ...ips]))) altNames.push({ type: 7, ip })
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames }
  ])
  cert.sign(keys.privateKey, forge.md.sha256.create())
  const certPem = forge.pki.certificateToPem(cert)
  const keyPem = forge.pki.privateKeyToPem(keys.privateKey)
  // DER 直接用 Node 原生 X509 解析 PEM，拿到与 iOS SecCertificateCopyData 完全一致的字节再算 SHA-256
  const fingerprint = sha256Fingerprint(Buffer.from(new crypto.X509Certificate(certPem).raw))
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(certPath, certPem)
  fs.writeFileSync(keyPath, keyPem, { mode: 0o600 })
  try { fs.chmodSync(keyPath, 0o600) } catch { /* ignore */ }
  fs.writeFileSync(fpPath, fingerprint)
  try { fs.writeFileSync(hostsPath, JSON.stringify(wantedHosts)) } catch { /* ignore */ }
  return { certPem, keyPem, fingerprint }
}

function tokenEquals(a: string, b: string): boolean {
  if (!a || !b) return false
  const ha = crypto.createHash('sha256').update(a).digest()
  const hb = crypto.createHash('sha256').update(b).digest()
  return crypto.timingSafeEqual(ha, hb)
}

export function makeQrSvg(text: string): string {
  try {
    const qrcode = require('qrcode-generator')
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true })
  } catch {
    return ''
  }
}

export async function startRemoteLink(deps: ControlDeps, opts: StartRemoteLinkOptions): Promise<RemoteLinkHandle> {
  const hosts = opts.hosts && opts.hosts.length ? opts.hosts : listLanIPv4()
  const bindHosts = hosts.length ? hosts : ['127.0.0.1']
  const token = String(opts.token || '').trim() || crypto.randomBytes(24).toString('base64url')
  const bundle = ensureRemoteCert(opts.dataDir, bindHosts)
  const servers: https.Server[] = []
  let actualPort = Number(opts.port) || 47821

  const handler = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const send = (status: number, body: Record<string, any>): void => {
      const text = JSON.stringify(body)
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(text),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      })
      res.end(text)
    }
    // 1) 鉴权：Bearer 或 X-IMrocket-Token
    const auth = String(req.headers.authorization || '')
    const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : ''
    const headerToken = String(req.headers['x-imrocket-token'] || '').trim()
    if (!tokenEquals(bearer || headerToken, token)) {
      send(401, { ok: false, message: '未授权：配对令牌无效' })
      req.resume()
      return
    }
    const rawUrl = String(req.url || '/')
    const u = (() => { try { return new URL(rawUrl, 'https://localhost') } catch { return null } })()
    if (!u || !u.pathname.startsWith('/api/')) {
      send(404, { ok: false, message: '接口不存在（请使用 /api/ 前缀）' })
      req.resume()
      return
    }
    const internalUrl = u.pathname.slice(4) + u.search
    const chunks: Buffer[] = []
    let size = 0
    let tooLarge = false
    req.on('data', (c: Buffer | string) => {
      if (tooLarge) return
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(String(c))
      size += buf.length
      if (size > MAX_BODY) {
        tooLarge = true
        send(413, { ok: false, message: '请求体过大' })
        req.resume()
        return
      }
      chunks.push(buf)
    })
    req.on('end', async () => {
      if (tooLarge) return
      const bodyText = Buffer.concat(chunks).toString('utf-8')
      const reqInfo = parseControlRequest(req.method || 'GET', internalUrl, bodyText)
      const out = await handleControlRequest(reqInfo, deps)
      send(out.status, out.body)
    })
  }

  const listenOne = (host: string, port: number): Promise<https.Server> => new Promise((resolve, reject) => {
    const srv = https.createServer({ cert: bundle.certPem, key: bundle.keyPem, minVersion: 'TLSv1.2' }, handler)
    srv.requestTimeout = 150000
    srv.headersTimeout = 20000
    srv.keepAliveTimeout = 15000
    srv.once('error', reject)
    srv.listen(port, host, () => {
      srv.removeListener('error', reject)
      resolve(srv)
    })
  })

  try {
    for (let i = 0; i < bindHosts.length; i++) {
      const host = bindHosts[i]
      const port = i === 0 ? actualPort : actualPort
      const srv = await listenOne(host, port)
      const addr = srv.address()
      if (typeof addr === 'object' && addr && typeof addr.port === 'number') actualPort = addr.port
      servers.push(srv)
    }
  } catch (e: any) {
    await Promise.all(servers.map((s) => new Promise<void>((r) => s.close(() => r()))))
    return {
      info: { ok: false, running: false, port: actualPort, token, fingerprint: bundle.fingerprint, urls: [], pairUrl: '', qrSvg: '', message: String((e && e.message) || e) },
      close: async () => {}
    }
  }

  const urls = bindHosts.map((h) => `https://${h.includes(':') ? '[' + h + ']' : h}:${actualPort}`)
  const primaryHost = bindHosts[0]
  const pairUrl = `imrocketlink://pair?host=${encodeURIComponent(primaryHost)}&port=${actualPort}&token=${encodeURIComponent(token)}&fp=${encodeURIComponent(bundle.fingerprint)}`
  const info: RemoteLinkInfo = {
    ok: true, running: true, port: actualPort, token, fingerprint: bundle.fingerprint, urls, pairUrl, qrSvg: makeQrSvg(pairUrl)
  }
  return {
    info,
    close: async () => {
      await Promise.all(servers.map((s) => new Promise<void>((resolve) => {
        try { s.close(() => resolve()) } catch { resolve() }
        // 关闭所有 keep-alive 连接，避免进程退出被挂住
        try { (s as any).closeAllConnections?.() } catch { /* ignore */ }
      })))
    }
  }
}