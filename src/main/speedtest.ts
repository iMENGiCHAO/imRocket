/**
 * v1.2.0 专业网络测速引擎：
 * - 不依赖系统 curl / 浏览器：原生 net/tls 走 HTTP(S)，可选经由本机 HTTP 代理（CONNECT 隧道）
 * - 真实测量：连接/首包延迟、抖动、并行下载吞吐、并行上传吞吐（Cloudflare speed 端点）
 * - 结果落盘到 userData/speed-history.json（最多保留 30 条），供界面展示趋势
 * 说明：测试环境可用 opts.baseUrl 指向本地 HTTP 服务器完成端到端校验。
 */
import net from 'node:net'
import tls from 'node:tls'
import fs from 'node:fs'
import path from 'node:path'

export const DEFAULT_SPEEDTEST_BASE = 'https://speed.cloudflare.com'

export interface SpeedtestOptions {
  proxyHost?: string
  proxyPort?: number
  baseUrl?: string
  timeoutMs?: number
  /** 下载总字节数（默认 25 MB） */
  downBytes?: number
  /** 上传总字节数（默认 10 MB） */
  upBytes?: number
  /** 并行流数（默认 4） */
  streams?: number
  /** 延迟采样次数（默认 5，不含预热） */
  latencySamples?: number
  /** 下载/上传慢速窗口（毫秒，默认 12000）：到窗口按已传输字节结算，避免慢链路固定包超时 */
  windowMs?: number
  /** 主测速端点被拦截（例如 Cloudflare 403 人机校验）时是否自动切备用线路；自定义 baseUrl 默认关闭 */
  enableFallback?: boolean
  /** 备用线路静态下载文件（默认 CacheFly 5MB，按窗口截断） */
  fallbackDownloadUrl?: string
  /** 备用线路上传接收端点（默认 httpbin POST） */
  fallbackUploadUrl?: string
  onPhase?: (p: SpeedtestPhase) => void
}

export type SpeedtestPhaseName = 'trace' | 'latency' | 'download' | 'upload' | 'done' | 'error'

export interface SpeedtestPhase {
  phase: SpeedtestPhaseName
  /** 当前阶段进度 0..1（仅 download / upload 有意义） */
  progress?: number
  result?: SpeedtestResult
  error?: string
}

export interface SpeedtestResult {
  ts: number
  via: 'proxy' | 'direct'
  server: string
  ip: string
  colo: string
  latencyMs: number | null
  jitterMs: number | null
  downMbps: number | null
  upMbps: number | null
  downBytes: number
  upBytes: number
  samples: number[]
  durationMs: number
  /** 主测速端点不可用时是否已自动切到备用线路 */
  fallback?: boolean
  error?: string
}

export interface RawHttpResponse {
  status: number
  headers: Record<string, string>
  body: Buffer
  /** 发出请求到收到首字节（不含建连/TLS 握手） */
  ttfbMs: number
  /** 含建连/TLS 握手的总耗时 */
  totalMs: number
}

function headerValue(headers: Record<string, string>, name: string): string {
  const k = name.toLowerCase()
  return headers[k] || ''
}

function parseHeaderBlock(text: string): { status: number; headers: Record<string, string> } {
  const lines = text.split('\r\n')
  const m = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(lines[0] || '')
  if (!m) throw new Error('无效的 HTTP 响应：' + (lines[0] || '空'))
  const headers: Record<string, string> = {}
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const k = line.slice(0, idx).trim().toLowerCase()
    const v = line.slice(idx + 1).trim()
    headers[k] = headers[k] ? headers[k] + ', ' + v : v
  }
  return { status: Number(m[1]), headers }
}

/** 解码 HTTP/1.1 chunked 响应体（速度端点与真实站点均可能返回 chunked） */
export function decodeChunked(buf: Buffer): Buffer {
  const out: Buffer[] = []
  let i = 0
  while (i < buf.length) {
    const lineEnd = buf.indexOf('\r\n', i)
    if (lineEnd < 0) break
    const sizeLine = buf.subarray(i, lineEnd).toString('latin1').split(';')[0].trim()
    const size = parseInt(sizeLine, 16)
    if (!Number.isFinite(size) || size <= 0) break
    const start = lineEnd + 2
    const end = Math.min(buf.length, start + size)
    if (end > start) out.push(buf.subarray(start, end))
    i = end + 2
    if (i > buf.length) break
  }
  return Buffer.concat(out)
}

function openTunnel(proxyHost: string, proxyPort: number, host: string, port: number, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect(proxyPort, proxyHost)
    let buf = Buffer.alloc(0)
    let done = false
    const timer = setTimeout(() => fail(new Error('代理 CONNECT 超时')), timeoutMs)
    const cleanup = () => {
      clearTimeout(timer)
      s.removeListener('data', onData)
      s.removeListener('error', onError)
      s.removeListener('close', onClose)
    }
    const fail = (e: Error) => {
      if (done) return
      done = true
      cleanup()
      s.destroy()
      reject(e)
    }
    const onError = (e: Error) => fail(new Error('连接代理失败：' + (e.message || String(e))))
    const onClose = () => fail(new Error('代理连接已关闭'))
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d])
      const idx = buf.indexOf('\r\n\r\n')
      if (idx < 0) {
        if (buf.length > 32 * 1024) fail(new Error('代理 CONNECT 响应头过长'))
        return
      }
      const head = buf.subarray(0, idx).toString('latin1')
      if (!/^HTTP\/1\.[01]\s+200/.test(head)) {
        fail(new Error('代理 CONNECT 失败：' + (head.split('\r\n')[0] || '未知状态')))
        return
      }
      done = true
      cleanup()
      const rest = buf.subarray(idx + 4)
      if (rest.length) s.unshift(rest)
      resolve(s)
    }
    s.once('connect', () => {
      s.write('CONNECT ' + host + ':' + port + ' HTTP/1.1\r\nHost: ' + host + ':' + port + '\r\nProxy-Connection: keep-alive\r\n\r\n')
    })
    s.on('data', onData)
    s.once('error', onError)
    s.once('close', onClose)
  })
}

function connectTls(socket: net.Socket, host: string): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const t = tls.connect({ socket, servername: host, ALPNProtocols: ['http/1.1'], rejectUnauthorized: true }, () => resolve(t))
    t.once('error', (e) => reject(new Error('TLS 握手失败：' + (e.message || String(e)))))
  })
}

function connectDirect(host: string, port: number, secure: boolean, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => { if (!settled) { settled = true; sock.destroy(); reject(new Error('连接超时')) } }, timeoutMs)
    const sock: net.Socket = secure
      ? tls.connect({ host, port, servername: host, ALPNProtocols: ['http/1.1'], rejectUnauthorized: true })
      : net.connect(port, host)
    const ok = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(sock)
    }
    sock.once(secure ? 'secureConnect' : 'connect', ok)
    sock.once('error', (e) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error((secure ? 'TLS 连接失败：' : '连接失败：') + (e.message || String(e))))
    })
  })
}

/**
 * 发送一次原始 HTTP/1.1 请求（支持 http/https，支持经 HTTP 代理 CONNECT）。
 * 只用于测速与自检：请求头强制 Connection: close / Accept-Encoding: identity。
 */
export async function rawHttpRequest(opts: {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: Buffer
  proxyHost?: string
  proxyPort?: number
  timeoutMs?: number
  /** 到达该时长后：若已收到 2xx 响应头，则按已接收字节返回部分结果（慢速链路窗口测速） */
  deadlineMs?: number
  onData?: (bytes: number) => void
}): Promise<RawHttpResponse> {
  const u = new URL(opts.url)
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('仅支持 http/https')
  const secure = u.protocol === 'https:'
  const host = u.hostname
  const port = Number(u.port || (secure ? 443 : 80))
  const timeoutMs = opts.timeoutMs && opts.timeoutMs > 0 ? opts.timeoutMs : 30000
  const proxyHost = opts.proxyHost || '127.0.0.1'
  const proxyPort = Number(opts.proxyPort || 0)
  const started = Date.now()

  let sock: net.Socket
  if (proxyPort > 0) {
    const tun = await openTunnel(proxyHost, proxyPort, host, port, timeoutMs)
    sock = secure ? await connectTls(tun, host) : tun
  } else {
    sock = await connectDirect(host, port, secure, timeoutMs)
  }

  const body = opts.body && opts.body.length ? opts.body : null
  const headers: Record<string, string> = {
    Host: u.host,
    'User-Agent': 'iMrocket-Speedtest/1.2',
    Accept: '*/*',
    'Accept-Encoding': 'identity',
    Connection: 'close',
    ...(opts.headers || {})
  }
  if (body) headers['Content-Length'] = String(body.length)
  const method = (opts.method || (body ? 'POST' : 'GET')).toUpperCase()
  const pathWithQuery = u.pathname + u.search
  let head = method + ' ' + pathWithQuery + ' HTTP/1.1\r\n'
  for (const [k, v] of Object.entries(headers)) {
    if (/[\r\n]/.test(k) || /[\r\n]/.test(String(v))) throw new Error('请求头包含非法换行')
    head += k + ': ' + String(v) + '\r\n'
  }
  head += '\r\n'

  return new Promise<RawHttpResponse>((resolve, reject) => {
    let settled = false
    let headerBuf = Buffer.alloc(0)
    let headerDone = false
    let status = 0
    let respHeaders: Record<string, string> = {}
    const chunks: Buffer[] = []
    let writeAt = 0
    let ttfbMs = 0
    let deadlineTimer: NodeJS.Timeout | null = null
    const timer = setTimeout(() => finishErr(new Error('请求超时')), timeoutMs)
    const finishErr = (e: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (deadlineTimer) clearTimeout(deadlineTimer)
      try { sock.destroy() } catch { /* ignore */ }
      reject(e)
    }
    const finishOk = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (deadlineTimer) clearTimeout(deadlineTimer)
      try { sock.destroy() } catch { /* ignore */ }
      try {
        let raw: Buffer = Buffer.concat(chunks)
        if (/chunked/i.test(headerValue(respHeaders, 'transfer-encoding'))) raw = decodeChunked(raw)
        resolve({ status, headers: respHeaders, body: raw, ttfbMs, totalMs: Date.now() - started })
      } catch (e: any) {
        reject(e)
      }
    }
    const consume = (d: Buffer) => {
      if (!d.length) return
      if (!ttfbMs) ttfbMs = Math.max(1, Date.now() - writeAt)
      if (!headerDone) {
        headerBuf = Buffer.concat([headerBuf, d])
        const idx = headerBuf.indexOf('\r\n\r\n')
        if (idx < 0) {
          if (headerBuf.length > 64 * 1024) finishErr(new Error('响应头过长'))
          return
        }
        try {
          const parsed = parseHeaderBlock(headerBuf.subarray(0, idx).toString('latin1'))
          status = parsed.status
          respHeaders = parsed.headers
        } catch (e: any) { finishErr(e); return }
        headerDone = true
        const rest = headerBuf.subarray(idx + 4)
        headerBuf = Buffer.alloc(0)
        if (rest.length) { chunks.push(rest); if (opts.onData) opts.onData(rest.length) }
        // 无响应体：HEAD / 204 / 304 / Content-Length: 0
        const cl = headerValue(respHeaders, 'content-length')
        if (method === 'HEAD' || status === 204 || status === 304 || cl === '0') { finishOk(); return }
        return
      }
      chunks.push(d)
      if (opts.onData) opts.onData(d.length)
      const cl = Number(headerValue(respHeaders, 'content-length'))
      if (Number.isFinite(cl) && cl > 0) {
        const have = chunks.reduce((n, b) => n + b.length, 0)
        if (have >= cl) finishOk()
      }
    }
    sock.on('data', consume)
    sock.once('error', (e) => finishErr(new Error((e && e.message) || String(e))))
    sock.once('end', () => { if (settled) return; if (!headerDone) finishErr(new Error('响应不完整')); else finishOk() })
    sock.once('close', () => { if (!settled) { if (!headerDone) finishErr(new Error('连接被关闭')); else finishOk() } })
    if (opts.deadlineMs && opts.deadlineMs > 0) {
      deadlineTimer = setTimeout(() => {
        if (settled) return
        // 只对已经拿到 2xx 响应头的下载流做窗口截断；其余情况按超时失败处理
        if (headerDone && status >= 200 && status < 300) finishOk()
        else finishErr(new Error('请求超时'))
      }, Math.max(1, opts.deadlineMs))
    }
    writeAt = Date.now()
    sock.write(head)
    if (body) sock.write(body)
  })
}


/**
 * 有窗口上限的上传测速：按 64KB 分块写，尊重 TCP 背压，统计真正写出到内核的字节数。
 * 慢速链路上到达 windowMs 或写完全部字节后返回已完成字节，不把整个固定包压进硬超时。
 */
function uploadWindow(opts: {
  url: string
  proxyHost: string
  proxyPort: number
  bytes: number
  timeoutMs: number
  windowMs: number
  onData?: (n: number) => void
}): Promise<{ bytes: number; status: number; elapsedMs: number }> {
  return new Promise((resolve, reject) => {
    const u = new URL(opts.url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') { reject(new Error('仅支持 http/https')); return }
    const secure = u.protocol === 'https:'
    const host = u.hostname
    const port = Number(u.port || (secure ? 443 : 80))
    const timeoutMs = opts.timeoutMs > 0 ? opts.timeoutMs : 30000
    const windowMs = Math.max(100, opts.windowMs)
    const started = Date.now()
    let sock: net.Socket | null = null
    let settled = false
    let sent = 0
    let status = 0
    let headerDone = false
    let headerBuf = Buffer.alloc(0)
    let remaining = Math.max(0, opts.bytes)
    let deadlineTimer: NodeJS.Timeout | null = null
    let graceTimer: NodeJS.Timeout | null = null
    const finish = (err?: Error) => {
      if (settled) return
      settled = true
      if (deadlineTimer) clearTimeout(deadlineTimer)
      if (graceTimer) clearTimeout(graceTimer)
      try { sock?.destroy() } catch { /* ignore */ }
      if (err) reject(err)
      else resolve({ bytes: sent, status, elapsedMs: Math.max(1, Date.now() - started) })
    }
    const onResponse = (d: Buffer) => {
      if (settled) return
      if (!headerDone) {
        headerBuf = Buffer.concat([headerBuf, d])
        const idx = headerBuf.indexOf('\r\n\r\n')
        if (idx < 0) { if (headerBuf.length > 64 * 1024) finish(new Error('响应头过长')); return }
        try { status = parseHeaderBlock(headerBuf.subarray(0, idx).toString('latin1')).status }
        catch (e: any) { finish(e); return }
        headerDone = true
        if (status >= 400) { finish(new Error('HTTP ' + status)); return }
        if (sent >= opts.bytes) { finish(); return }
      }
    }
    const connected = (s: net.Socket) => {
      sock = s
      s.setNoDelay(true)
      const pathWithQuery = u.pathname + u.search
      const headers = [
        'POST ' + pathWithQuery + ' HTTP/1.1',
        'Host: ' + u.host,
        'User-Agent: iMrocket-Speedtest/1.2',
        'Accept: */*',
        'Accept-Encoding: identity',
        'Content-Type: application/octet-stream',
        'Content-Length: ' + opts.bytes,
        'Connection: close',
        '', ''
      ].join('\r\n')
      s.on('data', onResponse)
      s.once('error', (e: Error) => finish(new Error((e && e.message) || String(e))))
      s.once('end', () => finish())
      s.once('close', () => finish())
      deadlineTimer = setTimeout(() => finish(), windowMs)
      s.write(headers)
      if (remaining <= 0) { finish(); return }
      const chunk = Buffer.alloc(Math.min(65536, remaining), 0x61)
      const pump = () => {
        if (settled) return
        while (remaining > 0) {
          const n = Math.min(remaining, chunk.length)
          remaining -= n
          const buf = n === chunk.length ? chunk : chunk.subarray(0, n)
          const ok = s.write(buf, () => {
            if (settled) return
            sent += n
            if (opts.onData) { try { opts.onData(n) } catch { /* ignore */ } }
            if (sent >= opts.bytes && !graceTimer) {
              // 已全部写出：短暂等响应状态码（拒绝时能报错），随后按写出完成时间结算
              graceTimer = setTimeout(() => finish(), 350)
            }
          })
          if (!ok) { s.once('drain', pump); return }
        }
      }
      pump()
    }
    try {
      if (opts.proxyPort > 0) {
        openTunnel(opts.proxyHost, opts.proxyPort, host, port, timeoutMs)
          .then(async (tun): Promise<net.Socket> => secure ? await connectTls(tun, host) : tun)
          .then(connected)
          .catch((e: any) => finish(new Error((e && e.message) || String(e))))
      } else {
        connectDirect(host, port, secure, timeoutMs).then(connected).catch((e: any) => finish(new Error((e && e.message) || String(e))))
      }
    } catch (e: any) { finish(e) }
  })
}

function parseTrace(text: string): { ip: string; colo: string } {
  const out = { ip: '', colo: '' }
  for (const line of String(text || '').split(/\r?\n/)) {
    const i = line.indexOf('=')
    if (i <= 0) continue
    const k = line.slice(0, i).trim()
    const v = line.slice(i + 1).trim()
    if (k === 'ip') out.ip = v
    else if (k === 'colo') out.colo = v
  }
  return out
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

/** 汇总延迟样本：平均延迟 + 相邻样本绝对差均值作为抖动 */
export function summarizeLatency(samples: number[]): { latencyMs: number | null; jitterMs: number | null } {
  const xs = samples.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n >= 0)
  if (!xs.length) return { latencyMs: null, jitterMs: null }
  const avg = xs.reduce((a, b) => a + b, 0) / xs.length
  let jitter: number | null = null
  if (xs.length >= 2) {
    let d = 0
    for (let i = 1; i < xs.length; i++) d += Math.abs(xs[i] - xs[i - 1])
    jitter = round1(d / (xs.length - 1))
  }
  return { latencyMs: round1(avg), jitterMs: jitter }
}

/**
 * 运行完整测速。不会抛出异常：网络/权限失败会落入 result.error，
 * 已完成阶段的数据（例如延迟成功但下载失败）仍会返回。
 */
export async function runSpeedtest(opts: SpeedtestOptions = {}): Promise<SpeedtestResult> {
  const base = String(opts.baseUrl || DEFAULT_SPEEDTEST_BASE).replace(/\/+$/, '')
  const proxyPort = Number(opts.proxyPort || 0)
  const proxyHost = opts.proxyHost || '127.0.0.1'
  const timeoutMs = opts.timeoutMs || 30000
  const streams = Math.max(1, Math.min(8, Math.round(opts.streams || 4)))
  const downTotal = Math.max(1024, Math.round(opts.downBytes || 25_000_000))
  const upTotal = Math.max(1024, Math.round(opts.upBytes || 10_000_000))
  const latSamples = Math.max(1, Math.min(12, Math.round(opts.latencySamples || 5)))
  // 生产默认访问 Cloudflare 测速端点：被 403 / 人机校验拦截时自动切备用线路；
  // 自定义 baseUrl（本地测试、企业私有部署、IMROCKET_SPEEDTEST_BASE 隔离验收）默认不访问外部备用服务器。
  const allowFallback = opts.enableFallback === true || (opts.enableFallback !== false && !opts.baseUrl)
  const fbDownUrl = opts.fallbackDownloadUrl || 'https://cachefly.cachefly.net/5mb.test'
  const fbUpUrl = opts.fallbackUploadUrl || 'https://httpbin.org/post'
  const fbStreams = Math.max(1, Math.min(2, streams))
  const emit = (p: SpeedtestPhase) => { try { if (opts.onPhase) opts.onPhase(p) } catch { /* UI 回调异常不影响测速 */ } }
  const errText = (e: any) => String((e && e.message) || e)
  const started = Date.now()
  const result: SpeedtestResult = {
    ts: started,
    via: proxyPort > 0 ? 'proxy' : 'direct',
    server: base,
    ip: '',
    colo: '',
    latencyMs: null,
    jitterMs: null,
    downMbps: null,
    upMbps: null,
    downBytes: 0,
    upBytes: 0,
    samples: [],
    durationMs: 0
  }
  const errors: string[] = []
  const baseReq = { proxyHost, proxyPort, timeoutMs }
  let fallbackUsed = false

  // 1) trace：出口 IP / Cloudflare 边缘节点（本地测试服务器没有该路径时忽略）
  emit({ phase: 'trace' })
  try {
    const tr = await rawHttpRequest({ ...baseReq, url: base + '/cdn-cgi/trace', timeoutMs: Math.min(timeoutMs, 8000) })
    if (tr.status === 200) {
      const info = parseTrace(tr.body.toString('utf-8'))
      result.ip = info.ip
      result.colo = info.colo
    }
  } catch { /* 非致命 */ }

  // 2) 延迟：1 次预热 + N 次采样。主端点用 0 字节下载；备用线路用大文件 HEAD（只收响应头）。
  const measureLatency = async (fb: boolean): Promise<number[]> => {
    const xs: number[] = []
    for (let i = 0; i <= latSamples; i++) {
      let r: RawHttpResponse
      if (fb) {
        r = await rawHttpRequest({ ...baseReq, url: fbDownUrl, method: 'HEAD', timeoutMs: Math.min(timeoutMs, 10000) })
      } else {
        r = await rawHttpRequest({ ...baseReq, url: base + '/__down?bytes=0', timeoutMs: Math.min(timeoutMs, 10000) })
      }
      if (r.status < 200 || r.status >= 300) throw new Error('HTTP ' + r.status)
      if (i > 0) xs.push(round1(r.ttfbMs))
    }
    return xs
  }
  emit({ phase: 'latency' })
  try {
    result.samples = await measureLatency(false)
  } catch (e1: any) {
    if (allowFallback) {
      try {
        result.samples = await measureLatency(true)
        fallbackUsed = true
      } catch (e2: any) {
        errors.push('延迟：' + errText(e1) + '；备用线路：' + errText(e2))
        result.durationMs = Date.now() - started
        result.error = errors.join('；')
        emit({ phase: 'error', error: result.error, result })
        emit({ phase: 'done', result })
        return result
      }
    } else {
      errors.push('延迟：' + errText(e1))
      result.durationMs = Date.now() - started
      result.error = errors.join('；')
      emit({ phase: 'error', error: result.error, result })
      emit({ phase: 'done', result })
      return result
    }
  }
  {
    const s = summarizeLatency(result.samples)
    result.latencyMs = s.latencyMs
    result.jitterMs = s.jitterMs
  }

  const windowMs = Math.max(1000, Math.round(opts.windowMs || 12000))

  // 3) 下载：主端点并行下载；被拦截/失败时切备用静态文件（窗口内已接收字节结算）
  const runDownload = async (fb: boolean) => {
    emit({ phase: 'download', progress: 0 })
    const useStreams = fb ? fbStreams : streams
    const per = fb ? 5_000_000 : Math.max(1, Math.ceil(downTotal / useStreams))
    const target = Math.max(1, per * useStreams)
    let progressed = 0
    const rs = await Promise.all(Array.from({ length: useStreams }, () => rawHttpRequest({
      ...baseReq,
      url: fb ? fbDownUrl : base + '/__down?bytes=' + per,
      timeoutMs: Math.max(timeoutMs, windowMs + 8000),
      deadlineMs: windowMs,
      onData: (n) => {
        progressed += n
        emit({ phase: 'download', progress: Math.max(0, Math.min(1, progressed / target)) })
      }
    })))
    const bad = rs.find((r) => r.status < 200 || r.status >= 300)
    if (bad) throw new Error('HTTP ' + bad.status)
    const bytes = rs.reduce((n, r) => n + r.body.length, 0)
    if (bytes <= 0) throw new Error('未收到下载数据')
    const elapsedMs = Math.max(1, ...rs.map((r) => r.totalMs))
    result.downBytes = bytes
    result.downMbps = round1((bytes * 8) / (elapsedMs / 1000) / 1e6)
    emit({ phase: 'download', progress: 1 })
  }
  try {
    if (fallbackUsed) {
      await runDownload(true)
    } else {
      try {
        await runDownload(false)
      } catch (e1: any) {
        if (allowFallback) {
          try {
            await runDownload(true)
            fallbackUsed = true
          } catch (e2: any) {
            errors.push('下载：' + errText(e1) + '；备用线路：' + errText(e2))
          }
        } else {
          errors.push('下载：' + errText(e1))
        }
      }
    }
  } catch (e: any) {
    errors.push('下载：' + errText(e))
  }

  // 4) 上传：主端点并行分块流；失败时切备用上传端点，按窗口内真正写出的字节计算吞吐
  const runUpload = async (fb: boolean) => {
    emit({ phase: 'upload', progress: 0 })
    const useStreams = fb ? fbStreams : streams
    const targetBytes = fb ? Math.min(upTotal, 4_000_000) : upTotal
    const per = Math.max(1, Math.ceil(targetBytes / useStreams))
    let progressed = 0
    const rs = await Promise.all(Array.from({ length: useStreams }, () => uploadWindow({
      url: fb ? fbUpUrl : base + '/__up',
      proxyHost,
      proxyPort,
      bytes: per,
      timeoutMs: Math.max(timeoutMs, windowMs + 10000),
      windowMs,
      onData: (n) => {
        progressed += n
        emit({ phase: 'upload', progress: Math.max(0, Math.min(1, progressed / targetBytes)) })
      }
    })))
    const bytes = rs.reduce((n, r) => n + r.bytes, 0)
    if (bytes <= 0) throw new Error('未写入上传数据')
    const elapsedMs = Math.max(1, ...rs.map((r) => r.elapsedMs))
    result.upBytes = bytes
    result.upMbps = round1((bytes * 8) / (elapsedMs / 1000) / 1e6)
    emit({ phase: 'upload', progress: 1 })
  }
  try {
    if (fallbackUsed) {
      await runUpload(true)
    } else {
      try {
        await runUpload(false)
      } catch (e1: any) {
        if (allowFallback) {
          try {
            await runUpload(true)
            fallbackUsed = true
          } catch (e2: any) {
            errors.push('上传：' + errText(e1) + '；备用线路：' + errText(e2))
          }
        } else {
          errors.push('上传：' + errText(e1))
        }
      }
    }
  } catch (e: any) {
    errors.push('上传：' + errText(e))
  }

  if (fallbackUsed) result.fallback = true
  result.durationMs = Date.now() - started
  if (errors.length) result.error = errors.join('；')
  if (errors.length) emit({ phase: 'error', error: result.error, result })
  emit({ phase: 'done', result })
  return result
}

/** 测速历史文件（userData 下，最多 30 条） */
export function speedHistoryPath(userData: string): string {
  return path.join(userData, 'speed-history.json')
}

export function loadSpeedHistory(userData: string): SpeedtestResult[] {
  try {
    const raw = fs.readFileSync(speedHistoryPath(userData), 'utf-8')
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr.filter((x) => x && typeof x === 'object').slice(0, 30) as SpeedtestResult[] : []
  } catch {
    return []
  }
}

export function appendSpeedHistory(userData: string, result: SpeedtestResult): SpeedtestResult[] {
  if (!userData) return [result]
  const prev = loadSpeedHistory(userData)
  const next = [result, ...prev].slice(0, 30)
  try {
    fs.mkdirSync(userData, { recursive: true })
    const p = speedHistoryPath(userData)
    const tmp = p + '.tmp-' + process.pid + '-' + Date.now()
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf-8')
    fs.renameSync(tmp, p)
  } catch { /* 历史落盘失败不影响测速结果 */ }
  return next
}