/**
 * 通过本机 HTTP 代理（mihomo mixed 端口）发起 GET 请求与文件下载。
 *
 * 为什么不用全局 fetch：
 * - Node 的全局 fetch 不读取系统代理，也不支持自动走本机 mixed 端口；
 * - 更新检查/安装包下载不能为了走代理去修改系统网络设置，只能显式连接 127.0.0.1 上的本地代理；
 * - 支持 HTTP 绝对 URI 与 HTTPS CONNECT 隧道，逐跳处理重定向，流式写文件不把大包读进内存。
 */
import fs from 'node:fs'
import http from 'node:http'
import tls from 'node:tls'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'

export interface ProxyRequestOptions {
  proxyUrl: string
  timeoutMs?: number
  maxRedirects?: number
  maxBytes?: number
  headers?: Record<string, string>
  /** 仅测试用：信任自签 CA；生产不传，保持系统默认证书校验 */
  ca?: string | Buffer | Array<string | Buffer>
  /** 下载进度回调（已接收字节数、总字节数；总长度未知时为 0） */
  onProgress?: (received: number, total: number) => void
  /** 连接/空闲超时：超过该时间没有任何新数据即判定失败（默认取 timeoutMs），用于坏代理快速回退直连 */
  idleTimeoutMs?: number
}

export interface ProxyFetchResult {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
  finalUrl: string
}

export interface ProxyDownloadResult {
  status: number
  headers: Record<string, string | string[] | undefined>
  bytes: number
  finalUrl: string
}

function normalizeHeaders(h: http.IncomingHttpHeaders): Record<string, string | string[] | undefined> {
  const out: Record<string, string | string[] | undefined> = {}
  for (const k of Object.keys(h)) out[k.toLowerCase()] = h[k]
  return out
}

function proxyAuthHeader(proxy: URL): Record<string, string> {
  if (!proxy.username && !proxy.password) return {}
  const raw = decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password)
  return { 'Proxy-Authorization': 'Basic ' + Buffer.from(raw).toString('base64') }
}

/** 单跳请求：返回响应流（3xx 由调用方处理重定向） */
function requestThroughProxy(target: URL, opts: ProxyRequestOptions): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    let proxy: URL
    try {
      proxy = new URL(opts.proxyUrl)
      if (proxy.protocol !== 'http:') throw new Error('仅支持本机 HTTP 代理')
      if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new Error('仅支持 HTTP/HTTPS 地址')
    } catch (e: any) {
      reject(new Error('代理地址无效：' + String(e?.message || e)))
      return
    }
    const timeout = Math.max(1000, Number(opts.idleTimeoutMs) || Number(opts.timeoutMs) || 15000)
    const isHttps = target.protocol === 'https:'
    const targetPort = Number(target.port || (isHttps ? 443 : 80))
    const headers: Record<string, string> = {
      Host: target.host,
      'User-Agent': 'iRocket-Updater',
      Accept: '*/*',
      Connection: 'close',
      ...(opts.headers || {})
    }
    const proxyHeaders = proxyAuthHeader(proxy)
    let settled = false
    const succeed = (res: http.IncomingMessage): void => { if (!settled) { settled = true; resolve(res) } }
    const fail = (e: any): void => {
      if (settled) return
      settled = true
      reject(e instanceof Error ? e : new Error(String(e?.message || e || '代理请求失败')))
    }
    try {
      if (!isHttps) {
        const req = http.request({
          host: proxy.hostname,
          port: Number(proxy.port || 80),
          method: 'GET',
          path: target.href,
          headers: { ...headers, ...proxyHeaders }
        }, (res) => succeed(res))
        req.on('error', fail)
        req.setTimeout(timeout, () => req.destroy(new Error('请求超时')))
        req.end()
        return
      }
      const conn = http.request({
        host: proxy.hostname,
        port: Number(proxy.port || 80),
        method: 'CONNECT',
        path: target.hostname + ':' + targetPort,
        headers: { Host: target.hostname + ':' + targetPort, ...proxyHeaders }
      })
      conn.on('connect', (res, socket, head) => {
        if (res.statusCode !== 200) {
          socket.destroy()
          fail(new Error('代理 CONNECT 返回 HTTP ' + res.statusCode))
          return
        }
        if (head && head.length) socket.unshift(head)
        const tlsSocket = tls.connect({
          socket,
          servername: target.hostname,
          ALPNProtocols: ['http/1.1'],
          ...(opts.ca ? { ca: opts.ca } : {})
        })
        tlsSocket.on('error', fail)
        tlsSocket.setTimeout(timeout, () => tlsSocket.destroy(new Error('请求超时')))
        // 已在 CONNECT 隧道内完成 TLS，用 http.Agent 复用该 TLSSocket 发普通 HTTP/1.1 请求，
        // 避免 https.request 再建一条直连 TLS（会绕过代理并丢失自定义 CA）
        const agent = new http.Agent({ keepAlive: false })
        ;(agent as any).createConnection = () => tlsSocket
        const req = http.request({
          host: target.hostname,
          port: targetPort,
          path: target.pathname + target.search,
          method: 'GET',
          headers,
          agent
        }, (innerRes) => succeed(innerRes))
        req.on('error', fail)
        req.setTimeout(timeout, () => req.destroy(new Error('请求超时')))
        req.end()
      })
      conn.on('error', fail)
      conn.setTimeout(timeout, () => conn.destroy(new Error('请求超时')))
      conn.end()
    } catch (e) {
      fail(e)
    }
  })
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308
}

async function followRedirect(url: string, opts: ProxyRequestOptions, onResponse: (res: http.IncomingMessage, finalUrl: string) => Promise<any>): Promise<any> {
  const maxRedirects = Math.min(10, Math.max(0, Number(opts.maxRedirects) || 5))
  let current = url
  for (let i = 0; i <= maxRedirects; i++) {
    const target = new URL(current)
    const res = await requestThroughProxy(target, opts)
    const status = Number(res.statusCode || 0)
    if (isRedirect(status) && res.headers.location) {
      res.resume()
      if (i === maxRedirects) throw new Error('重定向次数过多')
      current = new URL(String(res.headers.location), current).toString()
      continue
    }
    return await onResponse(res, current)
  }
  throw new Error('重定向次数过多')
}

/** 通过代理抓取小响应体（更新源 JSON 等），带大小上限 */
export async function proxyFetchBuffer(url: string, opts: ProxyRequestOptions): Promise<ProxyFetchResult> {
  const maxBytes = Math.max(1024, Number(opts.maxBytes) || 8 * 1024 * 1024)
  return followRedirect(url, opts, async (res, finalUrl) => {
    const status = Number(res.statusCode || 0)
    const chunks: Buffer[] = []
    let total = 0
    for await (const chunk of res) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buf.length
      if (total > maxBytes) {
        res.destroy()
        throw new Error('响应内容过大')
      }
      chunks.push(buf)
    }
    return { status, headers: normalizeHeaders(res.headers), body: Buffer.concat(chunks), finalUrl }
  })
}

/** 通过代理流式下载文件；非 2xx 返回错误（错误信息含 HTTP 状态码），失败时清理半截文件 */
export async function downloadViaProxy(url: string, destPath: string, opts: ProxyRequestOptions): Promise<ProxyDownloadResult> {
  try {
    return await followRedirect(url, opts, async (res, finalUrl) => {
      const status = Number(res.statusCode || 0)
      if (status < 200 || status >= 300) {
        res.resume()
        throw new Error('下载失败 HTTP ' + status)
      }
      const lenHeader = Number(res.headers['content-length'] || 0)
      const maxBytes = Number(opts.maxBytes) || 0
      if (maxBytes > 0 && lenHeader > maxBytes) {
        res.destroy()
        throw new Error('更新包过大')
      }
      let received = 0
      let lastReport = 0
      const total = lenHeader || 0
      const counter = new Transform({
        transform(chunk, _enc, cb) {
          received += chunk.length
          const now = Date.now()
          if (opts.onProgress && now - lastReport >= 120) { lastReport = now; opts.onProgress(received, total) }
          cb(null, chunk)
        },
        flush(cb) { if (opts.onProgress) opts.onProgress(received, total); cb() }
      })
      await pipeline(res, counter, fs.createWriteStream(destPath))
      const bytes = fs.statSync(destPath).size
      if (maxBytes > 0 && bytes > maxBytes) throw new Error('更新包过大')
      return { status, headers: normalizeHeaders(res.headers), bytes, finalUrl }
    })
  } catch (e) {
    try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath) } catch { /* ignore */ }
    throw e
  }
}