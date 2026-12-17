import http from 'node:http'
import net from 'node:net'
import tls from 'node:tls'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import * as forge from 'node-forge'
import { applyUrlRewrite, applyHeaderRewrite, applyBodyRewrite, applyMapLocal, matchesUrl, emptyRewrite } from './rewrite'
import type { RewriteConfig } from './rewrite'
import { runHttpRequestScript, runHttpResponseScript, runRuleScript, runDnsScript, scriptMatches } from './script'
import type { ScriptDef } from './script'
import { evaluateMitmRequestRules, evaluateMitmResponseRules, rejectResponseFor } from './ruletypes'
import type { MitmRule } from './ruletypes'

/** 解密记录（内存环形，最多 500 条） */
export interface MitmRecord {
  id: number
  ts: number
  method: string
  url: string
  host: string
  status: number
  reqHeaders: Record<string, string>
  respHeaders: Record<string, string>
  reqBody: string
  respBody: string
  reqBytes: number
  respBytes: number
  ms: number
}

export const mitmState = {
  enabled: false,
  port: 7898,
  hostnames: [] as string[],
  caPath: '',
  caInstalled: false,
  records: [] as MitmRecord[]
}

const MAX_RECORDS = 500
const BODY_CAP = 64 * 1024
let nextId = 1

export function mitmDir(userData: string): string {
  const d = path.join(userData, 'mitm')
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true })
  return d
}

/** 模块证书（PKCS12）转 PEM：提取 CA 证书与私钥 */
export function p12ToPem(p12Base64: string, passphrase = ''): { cert: string; key: string } {
  const raw = String(p12Base64 || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, '')
  if (!raw) throw new Error('ca-p12 为空')
  const der = forge.util.decode64(raw)
  const asn1 = forge.asn1.fromDer(der)
  let p12: any
  try { p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, String(passphrase || '')) }
  catch (e: any) { throw new Error('PKCS12 解析失败（密码错误或内容无效）：' + String(e && e.message || e)) }
  const certBags: any[] = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag]) || []
  const keyBags: any[] = [
    ...((p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]) || []),
    ...((p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag]) || [])
  ]
  if (!certBags.length) throw new Error('PKCS12 中缺少证书')
  const isCA = (c: any) => {
    try { const ex = (c.getExtension && c.getExtension('basicConstraints')) || null; return !!(ex && ex.cA) } catch { return false }
  }
  let chosen = certBags.map(b => b.cert).find(isCA) || certBags[0].cert
  let key: any = null
  for (const b of keyBags) {
    const k = b.key
    if (!k) continue
    if (k.n && chosen.publicKey && chosen.publicKey.n && String(k.n) === String(chosen.publicKey.n)) { key = k; break }
    if (!key) key = k
  }
  if (!key) {
    // 无匹配私钥时退回按 CA 标志重新选与第一把私钥匹配的证书
    key = keyBags[0] && keyBags[0].key
    if (key && key.n) {
      const match = certBags.map(b => b.cert).find(c => c.publicKey && c.publicKey.n && String(c.publicKey.n) === String(key.n))
      if (match) chosen = match
    }
  }
  if (!key) throw new Error('PKCS12 中缺少私钥')
  return { cert: forge.pki.certificateToPem(chosen), key: forge.pki.privateKeyToPem(key) }
}

/** 当前 CA 来源：self（应用自签）或 module（证书模块 ca-p12） */
export const caState = { source: 'self' as 'self' | 'module' }
let moduleCA: { cert: string; key: string; path: string } | null = null

/** 启用模块证书模块：用 ca-p12 + ca-passphrase 作为 MITM 根 CA（签发叶证书） */
export function setModuleCAFromP12(userData: string, p12Base64: string, passphrase = ''): { cert: string; key: string; caPath: string } {
  const pem = p12ToPem(p12Base64, passphrase)
  const d = mitmDir(userData)
  const certPath = path.join(d, 'module-ca.pem')
  fs.writeFileSync(certPath, pem.cert)
  moduleCA = { cert: pem.cert, key: pem.key, path: certPath }
  caState.source = 'module'
  caCert = null; caKey = null; leafCache.clear()
  return { cert: pem.cert, key: pem.key, caPath: certPath }
}

/** 清除模块 CA，回退到自签 CA */
export function clearModuleCA(): void {
  if (!moduleCA && caState.source === 'self') return
  moduleCA = null
  caState.source = 'self'
  caCert = null; caKey = null; leafCache.clear()
}

/** 生成（或读取）根 CA（若模块证书已启用则优先使用模块证书） */
export function ensureCA(userData: string): { cert: string; key: string; caPath: string } {
  if (moduleCA) return { cert: moduleCA.cert, key: moduleCA.key, caPath: moduleCA.path }
  const d = mitmDir(userData)
  const certPath = path.join(d, 'ca.pem')
  const keyPath = path.join(d, 'ca.key')
  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    return { cert: fs.readFileSync(certPath, 'utf-8'), key: fs.readFileSync(keyPath, 'utf-8'), caPath: certPath }
  }
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date()
  cert.validity.notAfter = new Date(Date.now() + 3650 * 24 * 3600 * 1000)
  const attrs = [
    { name: 'commonName', value: 'XiaoHuoJian MITM Root CA' },
    { name: 'organizationName', value: 'XiaoHuoJian' }
  ]
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  cert.setExtensions([
    { name: 'basicConstraints', cA: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, digitalSignature: true },
    { name: 'subjectKeyIdentifier' }
  ])
  cert.sign(keys.privateKey, forge.md.sha256.create())
  const certPem = forge.pki.certificateToPem(cert)
  const keyPem = forge.pki.privateKeyToPem(keys.privateKey)
  fs.writeFileSync(certPath, certPem)
  fs.writeFileSync(keyPath, keyPem, { mode: 0o600 })
  return { cert: certPem, key: keyPem, caPath: certPath }
}

let caCert: forge.pki.Certificate | null = null
let caKey: forge.pki.PrivateKey | null = null
const leafCache = new Map<string, { cert: string; key: string }>()
let leafKeyPair: forge.pki.rsa.KeyPair | null = null

function loadCA(userData: string): void {
  if (caCert && caKey) return
  const ca = ensureCA(userData)
  caCert = forge.pki.certificateFromPem(ca.cert)
  caKey = forge.pki.privateKeyFromPem(ca.key)
}

/** 按域名签发叶证书（缓存） */
export function leafFor(host: string, userData: string): { cert: string; key: string } {
  const hit = leafCache.get(host)
  if (hit) return hit
  loadCA(userData)
  if (!leafKeyPair) leafKeyPair = forge.pki.rsa.generateKeyPair(2048)
  const cert = forge.pki.createCertificate()
  cert.publicKey = leafKeyPair.publicKey
  cert.serialNumber = crypto.randomBytes(8).toString('hex')
  cert.validity.notBefore = new Date(Date.now() - 24 * 3600 * 1000)
  cert.validity.notAfter = new Date(Date.now() + 365 * 24 * 3600 * 1000)
  cert.setSubject([{ name: 'commonName', value: host }])
  cert.setIssuer(caCert!.subject.attributes)
  const alt: any[] = [{ type: 2, value: host }]
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) alt.push({ type: 7, ip: host })
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames: alt }
  ])
  cert.sign(caKey as forge.pki.rsa.PrivateKey, forge.md.sha256.create())
  const out = { cert: forge.pki.certificateToPem(cert), key: forge.pki.privateKeyToPem(leafKeyPair.privateKey) }
  leafCache.set(host, out)
  return out
}

function shouldMitm(host: string): boolean {
  if (!mitmState.enabled) return false
  const h = host.toLowerCase()
  for (const raw of mitmState.hostnames) {
    const p = raw.trim().toLowerCase()
    if (!p) continue
    if (p === '*' || p === h) return true
    if (p.startsWith('*.')) { const suf = p.slice(1); if (h.endsWith(suf) || h === p.slice(2)) return true }
    if (p.startsWith('.')) { if (h.endsWith(p) || h === p.slice(1)) return true }
  }
  return false
}

/** 通过 mihomo 混合端口开一条 CONNECT 隧道 */
function connectUpstream(host: string, port: number, upstreamPort: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect(upstreamPort, '127.0.0.1')
    let buf = ''
    const onData = (d: Buffer) => {
      buf += d.toString('latin1')
      const i = buf.indexOf('\r\n\r\n')
      if (i < 0) return
      s.off('data', onData)
      const head = buf.slice(0, i)
      if (!/^HTTP\/1\.[01] 200/.test(head)) { s.destroy(); reject(new Error('上游 CONNECT 失败: ' + head.split('\r\n')[0])); return }
      resolve(s)
    }
    s.on('data', onData)
    s.once('error', reject)
    s.once('connect', () => { s.write('CONNECT ' + host + ':' + port + ' HTTP/1.1\r\nHost: ' + host + ':' + port + '\r\n\r\n') })
    setTimeout(() => { if (!s.destroyed) { s.destroy(); reject(new Error('上游 CONNECT 超时')) } }, 15000)
  })
}

function pushRecord(r: MitmRecord): void {
  mitmState.records.unshift(r)
  if (mitmState.records.length > MAX_RECORDS) mitmState.records.length = MAX_RECORDS
}

let scriptCfg: ScriptDef[] = []
export function setScripts(list: ScriptDef[]): void { scriptCfg = Array.isArray(list) ? list : [] }

let rewriteCfg: RewriteConfig = emptyRewrite()
export function setRewriteConfig(cfg: RewriteConfig): void { rewriteCfg = cfg || emptyRewrite() }

// USER-AGENT / URL-REGEX / REJECT-IMG... 等降级规则的 MITM 层配置
let ruleCfg: MitmRule[] = []
export function setMitmRules(rules: MitmRule[]): void { ruleCfg = Array.isArray(rules) ? rules : [] }
export function getMitmRules(): MitmRule[] { return ruleCfg }

let server: http.Server | null = null
let onRecord: ((r: MitmRecord) => void) | null = null

export function setMitmListener(cb: (r: MitmRecord) => void): void { onRecord = cb }

/** 启动中间人代理（监听 127.0.0.1:mitmState.port） */
export function startMitm(userData: string, upstreamPort: number): Promise<number> {
  return new Promise((resolve, reject) => {
    if (server) { resolve(mitmState.port); return }
    loadCA(userData)
    const srv = http.createServer()
    server = srv
    srv.on('request', (req, res) => { handleRequest(req, res, userData, upstreamPort) })
    srv.on('connect', (req, clientSocket, head) => {
      const hp = (req.url || '').split(':')
      const host = hp[0]
      const port = Number(hp[1] || 443)
      if (!shouldMitm(host)) { tunnelOnly(clientSocket as unknown as net.Socket, host, port, upstreamPort); return }
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      try {
        const lf = leafFor(host, userData)
        const ctx = tls.createSecureContext({ key: lf.key, cert: lf.cert + '\n' + ensureCA(userData).cert })
        const tlsSocket = new tls.TLSSocket(clientSocket, { isServer: true, secureContext: ctx })
        tlsSocket.on('error', () => { try { clientSocket.destroy() } catch { /* ignore */ } })
        srv.emit('connection', tlsSocket as unknown as net.Socket)
      } catch (e) { try { clientSocket.destroy() } catch { /* ignore */ } }
    })
    srv.on('error', (e) => { server = null; reject(e) })
    srv.listen(mitmState.port, '127.0.0.1', () => { mitmState.enabled = true; resolve(mitmState.port) })
  })
}

export function stopMitm(): void {
  if (server) { try { server.close() } catch { /* ignore */ } server = null }
  mitmState.enabled = false
}

/** 不在解密名单的主机：纯 TCP 隧道透传给 mihomo */
function tunnelOnly(clientSocket: net.Socket, host: string, port: number, upstreamPort: number): void {
  const up = net.connect(upstreamPort, '127.0.0.1')
  up.once('connect', () => {
    up.write('CONNECT ' + host + ':' + port + ' HTTP/1.1\r\nHost: ' + host + ':' + port + '\r\n\r\n')
    up.once('data', (d: Buffer) => {
      if (!/^HTTP\/1\.[01] 200/.test(d.toString('latin1'))) { clientSocket.destroy(); up.destroy(); return }
      clientSocket.write(d)
      up.pipe(clientSocket)
      clientSocket.pipe(up)
    })
  })
  up.on('error', () => { try { clientSocket.destroy() } catch { /* ignore */ } })
  clientSocket.on('error', () => { try { up.destroy() } catch { /* ignore */ } })
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
  })
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse, userData: string, upstreamPort: number): Promise<void> {
  const started = Date.now()
  const hostHeader = String(req.headers.host || '')
  const host = hostHeader.split(':')[0]
  const isTls = !!(req.socket as tls.TLSSocket).encrypted
  const url = isTls ? 'https://' + hostHeader + (req.url || '/') : (req.url || '/')
  const reqBody = await readBody(req)
  const rec: MitmRecord = {
    id: nextId++, ts: started, method: req.method || 'GET', url, host,
    status: 0, reqHeaders: {}, respHeaders: {},
    reqBody: reqBody.slice(0, BODY_CAP).toString('utf-8'),
    respBody: '', reqBytes: reqBody.length, respBytes: 0, ms: 0
  }
  const hh: Record<string, string> = {}
  for (const [k, v] of Object.entries(req.headers)) hh[k] = Array.isArray(v) ? v.join(', ') : String(v)
  rec.reqHeaders = hh

  try {
    // ---- 规则类型降级规则（USER-AGENT / URL-REGEX / REJECT-200 等）：命中直接合成响应，不发上游 ----
    const hitRule = evaluateMitmRequestRules(ruleCfg, { url, host, headers: hh })
    if (hitRule) {
      const out = rejectResponseFor(hitRule.policy)
      rec.status = out.status
      rec.respBytes = out.body.length
      rec.respBody = out.body.length ? out.body.slice(0, BODY_CAP).toString('utf-8') : `REJECT BY MITM RULE (${hitRule.policy}): ${hitRule.source}`
      rec.respHeaders = { ...out.headers }
      res.writeHead(out.status, { ...out.headers, 'content-length': String(out.body.length) })
      res.end(out.body)
      rec.ms = Date.now() - started
      pushRecord(rec); try { if (onRecord) onRecord(rec) } catch { /* ignore */ }
      return
    }
    // ---- URL 重写：命中直接 302/307 或 REJECT，不发上游 ----
    const ur = applyUrlRewrite(rewriteCfg.urlRewrites || [], url)
    if (ur) {
      if (ur.kind === 'reject') { rec.status = 404; rec.respBody = 'REJECT'; res.writeHead(404); res.end() }
      else { rec.status = 302; rec.respBody = ur.value; res.writeHead(302, { location: ur.value }); res.end() }
      rec.ms = Date.now() - started
      pushRecord(rec); try { if (onRecord) onRecord(rec) } catch { /* ignore */ }
      return
    }
    // ---- 本地映射：命中直接返回本地内容 ----
    const ml = applyMapLocal(rewriteCfg.mapLocals || [], url)
    if (ml) {
      rec.status = 200; rec.respBytes = ml.body.length; rec.respBody = ml.body.slice(0, BODY_CAP).toString('utf-8')
      res.writeHead(200, { 'content-type': ml.contentType, 'content-length': String(ml.body.length) })
      res.end(ml.body)
      rec.ms = Date.now() - started
      pushRecord(rec); try { if (onRecord) onRecord(rec) } catch { /* ignore */ }
      return
    }
    // ---- 请求头重写 ----
    let reqHeaders: Record<string, any> = applyHeaderRewrite(rewriteCfg.headerRewrites || [], 'http-request', req.headers, url)
    // ---- 请求体重写 ----
    let outBody = reqBody
    if (reqBody.length) {
      const text = reqBody.toString('utf-8')
      const rewritten = applyBodyRewrite(rewriteCfg.bodyRewrites || [], 'http-request', text, url)
      if (rewritten !== text) outBody = Buffer.from(rewritten, 'utf-8')
    }
    // ---- rule 类型脚本（MITM 请求阶段等效规则脚本：可 reject / 直接合成响应 / 改请求） ----
    for (const sc of scriptCfg) {
      if (sc.type !== 'rule' || !sc.enabled) continue
      if (!scriptMatches(sc, url)) continue
      const rr = runRuleScript(sc, { url, method: req.method || 'GET', headers: reqHeaders, body: outBody.toString('utf-8') })
      if (rr.logs && rr.logs.length) console.log('[rule-script] ' + sc.name + ' ' + rr.logs.slice(0, 3).join(' | ').slice(0, 200))
      const o = rr.output
      if (o && typeof o === 'object') {
        if (o.reject || o.action === 'REJECT') {
          rec.status = 403; rec.respBody = 'REJECT BY RULE SCRIPT'
          res.writeHead(403); res.end('REJECT BY RULE SCRIPT')
          rec.ms = Date.now() - started; pushRecord(rec); try { if (onRecord) onRecord(rec) } catch { /* ignore */ }
          return
        }
        if (o.headers && typeof o.headers === 'object') reqHeaders = { ...reqHeaders, ...o.headers }
        if (typeof o.body === 'string') outBody = Buffer.from(o.body, 'utf-8')
        if (typeof o.status === 'number' || typeof o.body === 'string' || o.headers) {
          const st = typeof o.status === 'number' ? o.status : 200
          const body = typeof o.body === 'string' ? o.body : (o.body !== undefined ? JSON.stringify(o.body) : '')
          const h: Record<string, any> = { 'content-type': typeof o.body === 'object' ? 'application/json' : 'text/plain; charset=utf-8', ...(o.headers || {}) }
          h['content-length'] = String(Buffer.byteLength(body))
          rec.status = st; rec.respBytes = Buffer.byteLength(body); rec.respBody = body.slice(0, BODY_CAP)
          res.writeHead(st, h); res.end(body)
          rec.ms = Date.now() - started; pushRecord(rec); try { if (onRecord) onRecord(rec) } catch { /* ignore */ }
          return
        }
      }
    }
    // ---- dns 类型脚本（MITM 请求阶段解析覆盖：$done({address:'127.0.0.1'}) 或 {reject:true}） ----
    let connectHost = host
    for (const sc of scriptCfg) {
      if (sc.type !== 'dns' || !sc.enabled) continue
      let hit = true
      if (sc.pattern) { try { hit = new RegExp(sc.pattern).test(host) || new RegExp(sc.pattern).test(url) } catch { hit = host.includes(sc.pattern) } }
      if (!hit) continue
      const dr = runDnsScript(sc, host, 'A')
      const o = dr.output
      if (o && typeof o === 'object') {
        if (o.reject) {
          rec.status = 403; rec.respBody = 'REJECT BY DNS SCRIPT'
          res.writeHead(403); res.end('REJECT BY DNS SCRIPT')
          rec.ms = Date.now() - started; pushRecord(rec); try { if (onRecord) onRecord(rec) } catch { /* ignore */ }
          return
        }
        if (typeof o.address === 'string' && o.address) connectHost = o.address
      }
    }
    // ---- http-request 脚本 ----
    for (const sc of scriptCfg) {
      if (sc.type !== 'http-request' || !sc.enabled) continue
      if (!scriptMatches(sc, url)) continue
      const r = runHttpRequestScript(sc, { url, method: req.method || 'GET', headers: reqHeaders, body: outBody.toString('utf-8') })
      if (r.logs && r.logs.length) console.log('[script] ' + sc.name + ' ' + r.logs.slice(0, 3).join(' | ').slice(0, 200))
      const o = r.output
      if (o && typeof o === 'object') {
        if (typeof o.url === 'string' && o.url) { /* 脚本改 URL：仅支持同 host 路径改写 */ }
        if (o.headers && typeof o.headers === 'object') reqHeaders = { ...reqHeaders, ...o.headers }
        if (typeof o.body === 'string') outBody = Buffer.from(o.body, 'utf-8')
        if (o.reject) { rec.status = 403; rec.respBody = 'REJECT BY SCRIPT'; res.writeHead(403); res.end(); rec.ms = Date.now() - started; pushRecord(rec); try { if (onRecord) onRecord(rec) } catch { /* ignore */ } return }
      }
    }
    if (isTls) {
      const sock = await connectUpstream(connectHost, Number(hostHeader.split(':')[1] || 443), upstreamPort)
      const tlsSock = tls.connect({ socket: sock, servername: host, rejectUnauthorized: false })
      await new Promise<void>((resolve, reject) => { tlsSock.once('secureConnect', () => resolve()); tlsSock.once('error', reject) })
      const upReq = http.request({
        createConnection: () => tlsSock,
        method: req.method,
        path: req.url,
        headers: reqHeaders
      })
      await relay(upReq, outBody, res, rec)
    } else {
      // 普通 HTTP：直接用 mihomo 的 HTTP 代理转发
      const upReq = http.request({
        host: '127.0.0.1', port: upstreamPort,
        method: req.method, path: url,
        headers: reqHeaders
      })
      await relay(upReq, outBody, res, rec)
    }
  } catch (e: any) {
    rec.status = 502
    rec.respBody = 'MITM 转发失败: ' + String(e && e.message || e)
    console.error('[mitm] 转发失败', e && e.stack || e)
    try { res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' }); res.end(rec.respBody) } catch { /* ignore */ }
  }
  rec.ms = Date.now() - started
  pushRecord(rec)
  try { if (onRecord) onRecord(rec) } catch { /* ignore */ }
}

function relay(upReq: http.ClientRequest, reqBody: Buffer, res: http.ServerResponse, rec: MitmRecord): Promise<void> {
  return new Promise((resolve) => {
    upReq.on('response', (upRes) => {
      rec.status = upRes.statusCode || 0
      const rh: Record<string, string> = {}
      for (const [k, v] of Object.entries(upRes.headers)) rh[k] = Array.isArray(v) ? v.join(', ') : String(v)
      rec.respHeaders = rh
      // ---- 规则类型降级：REJECT-IMG / REJECT-VIDEO / REJECT-TINYGIF 按 Content-Type 丢弃 ----
      const hitResp = evaluateMitmResponseRules(ruleCfg, { url: rec.url, host: rec.host, contentType: String(upRes.headers['content-type'] || '') })
      if (hitResp) {
        const out = rejectResponseFor(hitResp.policy)
        upRes.resume()
        rec.status = out.status
        rec.respBytes = out.body.length
        rec.respBody = `REJECT BY MITM RULE (${hitResp.policy}): ${hitResp.source}`
        rec.respHeaders = { ...rh, ...out.headers }
        res.writeHead(out.status, { ...out.headers, 'content-length': String(out.body.length) })
        res.end(out.body)
        resolve()
        return
      }
      const outRespHeaders = applyHeaderRewrite(rewriteCfg.headerRewrites || [], 'http-response', upRes.headers, rec.url)
      const hasRespScript = scriptCfg.some(sc => sc.type === 'http-response' && sc.enabled && scriptMatches(sc, rec.url))
      const hasBodyRule = (rewriteCfg.bodyRewrites || []).some(r => r.direction === 'http-response' && (!r.pattern || matchesUrl(r.pattern, rec.url))) || hasRespScript
      if (!hasBodyRule) {
        // 无需改写正文：流式转发（大文件不占内存）
        res.writeHead(upRes.statusCode || 200, outRespHeaders)
        const chunks: Buffer[] = []
        let total = 0
        upRes.on('data', (c: Buffer) => { total += c.length; if (total <= BODY_CAP) chunks.push(c); res.write(c) })
        upRes.on('end', () => {
          rec.respBytes = total
          rec.respBody = Buffer.concat(chunks).slice(0, BODY_CAP).toString('utf-8')
          res.end()
          resolve()
        })
        return
      }
      // 需要改写正文：先缓冲再改写，一次性写出
      const chunks: Buffer[] = []
      let total = 0
      upRes.on('data', (c: Buffer) => { total += c.length; chunks.push(c) })
      upRes.on('end', () => {
        const raw = Buffer.concat(chunks)
        const text = raw.toString('utf-8')
        let rewritten = text
        // ---- http-response 脚本 ----
        for (const sc of scriptCfg) {
          if (sc.type !== 'http-response' || !sc.enabled) continue
          if (!scriptMatches(sc, rec.url)) continue
          const r = runHttpResponseScript(sc, { status: upRes.statusCode || 200, headers: upRes.headers, body: rewritten })
          if (r.logs && r.logs.length) console.log('[script] ' + sc.name + ' ' + r.logs.slice(0, 3).join(' | ').slice(0, 200))
          const o = r.output
          if (o && typeof o === 'object' && typeof o.body === 'string') rewritten = o.body
        }
        rewritten = applyBodyRewrite(rewriteCfg.bodyRewrites || [], 'http-response', rewritten, rec.url)
        const out = rewritten === text ? raw : Buffer.from(rewritten, 'utf-8')
        rec.respBytes = total
        rec.respBody = rewritten.slice(0, BODY_CAP)
        const headers = { ...outRespHeaders }
        delete headers['content-length']
        delete headers['transfer-encoding']
        headers['content-length'] = String(out.length)
        res.writeHead(upRes.statusCode || 200, headers)
        res.end(out)
        resolve()
      })
    })
    upReq.on('error', (e) => { rec.status = 502; rec.respBody = String(e && e.message || e); try { res.writeHead(502); res.end(rec.respBody) } catch { /* ignore */ } resolve() })
    upReq.end(reqBody)
  })
}

export function clearRecords(): void { mitmState.records.length = 0 }

export function setHostnames(list: string[]): void {
  mitmState.hostnames = (list || []).map((s) => String(s).trim()).filter(Boolean)
}
