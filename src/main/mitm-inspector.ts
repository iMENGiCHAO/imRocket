/**
 * v1.2.0 MITM Inspector 2.0：抓包记录导出 HAR 1.2 / 复制 cURL / 一键重放。
 * 均为独立纯函数（不依赖 Electron），便于测试与 CLI 复用。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { MitmRecord } from './mitm'

function headerPairs(headers: Record<string, string> | undefined): Array<{ name: string; value: string }> {
  return Object.entries(headers || {}).map(([name, value]) => ({ name, value: String(value) }))
}

/** MITM 记录 → HAR 1.2（Chrome DevTools / Charles / Proxyman / Fiddler 均可打开） */
export function buildHar(records: MitmRecord[], version = '1.2.0', now = Date.now()): Record<string, unknown> {
  const entries = (Array.isArray(records) ? records : []).map((r) => {
    let queryString: Array<{ name: string; value: string }> = []
    try {
      const u = new URL(r.url)
      queryString = [...u.searchParams.entries()].map(([name, value]) => ({ name, value }))
    } catch { /* URL 不合法时保留空 query */ }
    const resHeaders = headerPairs(r.respHeaders)
    const mimeType = String((r.respHeaders && (r.respHeaders['content-type'] || r.respHeaders['Content-Type'])) || '')
    const reqMime = String((r.reqHeaders && (r.reqHeaders['content-type'] || r.reqHeaders['Content-Type'])) || 'text/plain')
    const request: Record<string, unknown> = {
      method: r.method,
      url: r.url,
      httpVersion: 'HTTP/1.1',
      cookies: [],
      headers: headerPairs(r.reqHeaders),
      queryString,
      headersSize: -1,
      bodySize: Math.max(0, Number(r.reqBytes) || 0)
    }
    if (r.reqBody) request.postData = { mimeType: reqMime, text: r.reqBody }
    return {
      startedDateTime: new Date(Number(r.ts) || now).toISOString(),
      time: Math.max(0, Number(r.ms) || 0),
      request,
      response: {
        status: Number(r.status) || 0,
        statusText: '',
        httpVersion: 'HTTP/1.1',
        cookies: [],
        headers: resHeaders,
        content: {
          size: Math.max(0, Number(r.respBytes) || 0),
          mimeType,
          text: r.respBody || ''
        },
        redirectURL: String((r.respHeaders && (r.respHeaders.location || r.respHeaders.Location)) || ''),
        headersSize: -1,
        bodySize: Math.max(0, Number(r.respBytes) || 0)
      },
      cache: {},
      timings: { send: 0, wait: Math.max(0, Number(r.ms) || 0), receive: 0 }
    }
  })
  return {
    log: {
      // HAR 规范版本固定为 1.2；version 参数只作为 creator.version（应用版本）写入
      version: '1.2',
      creator: { name: 'iMrocket', version: String(version) },
      pages: [],
      entries
    }
  }
}

/** 单引号安全转义，供 POSIX shell / cURL 复制 */
function shellSingleQuote(value: string): string {
  return "'" + String(value ?? '').replace(/'/g, "'\\''") + "'"
}

const CURL_SKIP_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection'])

/** MITM 记录 → 可复制的 cURL 命令（终端可直接执行） */
export function buildCurlCommand(rec: MitmRecord): string {
  // 截断正文复制成 cURL 会发出不完整请求：明确提示，不假装可用
  if (rec.reqBodyTruncated) {
    return '# 请求体超过 64KB 展示上限，cURL 复制会失真已禁用；请使用「重放」或查看抓包记录\n# ' + String(rec.method || 'GET') + ' ' + String(rec.url || '')
  }
  const parts: string[] = ['curl', shellSingleQuote(rec.url)]
  const method = String(rec.method || 'GET').toUpperCase()
  if (method !== 'GET') parts.push('-X', shellSingleQuote(method))
  for (const [k, v] of Object.entries(rec.reqHeaders || {})) {
    if (!k || CURL_SKIP_HEADERS.has(k.toLowerCase())) continue
    parts.push('-H', shellSingleQuote(k + ': ' + String(v)))
  }
  // 二进制请求体（base64 原始字节与 UTF-8 展示不一致时）走 base64 管道，避免终端 cURL 失真
  let binaryB64 = ''
  if (rec.reqBodyB64) {
    try {
      const raw = Buffer.from(rec.reqBodyB64, 'base64')
      // 原始字节不能无损 UTF-8 往返（含非法序列/含 NUL）时按二进制走 base64 管道
      if (raw.length > 0 && (Buffer.from(raw.toString('utf-8'), 'utf-8').compare(raw) !== 0 || raw.includes(0))) binaryB64 = rec.reqBodyB64
    } catch { /* 非法 base64 回退文本 */ }
  }
  if (binaryB64) {
    parts.push('--data-binary', '@-', '<<< "$(printf %s ' + shellSingleQuote(binaryB64) + ' | base64 -d)"')
  } else if (rec.reqBody) parts.push('--data-raw', shellSingleQuote(rec.reqBody))
  return parts.join(' ')
}

export interface ReplayResult {
  ok: boolean
  status: number
  ms: number
  headers: Record<string, string>
  body: string
  bytes: number
  error?: string
}

export interface ReplayOptions {
  /** 0/省略 = 直连目标；>0 = 走本机 HTTP 代理（通常为本机 mixed-port） */
  proxyPort?: number
  timeoutMs?: number
  maxBytes?: number
  curlPath?: string
}

function parseReplayHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  const blocks = String(text || '').split(/\r?\n\r?\n/).filter((b) => /^HTTP\/\d/.test(b.trim()))
  const block = blocks[blocks.length - 1] || ''
  const lines = block.split(/\r?\n/)
  for (let i = 1; i < lines.length; i++) {
    const idx = lines[i].indexOf(':')
    if (idx <= 0) continue
    const k = lines[i].slice(0, idx).trim().toLowerCase()
    const v = lines[i].slice(idx + 1).trim()
    out[k] = out[k] ? out[k] + ', ' + v : v
  }
  return out
}

/** 用系统 curl 重放一条 MITM 请求（走当前代理或直连），返回状态码/头/正文预览 */
export function replayRecord(rec: MitmRecord, opts: ReplayOptions = {}): Promise<ReplayResult> {
  const timeoutMs = Math.max(1000, Math.round(opts.timeoutMs || 15000))
  const maxBytes = Math.max(1024, Math.round(opts.maxBytes || 512 * 1024))
  const curlPath = opts.curlPath || '/usr/bin/curl'
  const proxyPort = Number(opts.proxyPort || 0)
  // 只允许 http(s)：记录来自抓包，但防被篡改/构造的记录让 curl 走 file:// 等协议
  if (!/^https?:\/\//i.test(String(rec.url || ''))) {
    return Promise.resolve({ ok: false, status: 0, ms: 0, headers: {}, body: '', bytes: 0, error: '仅支持 http(s) 记录重放' })
  }
  // 原始请求体：优先用抓包时保留的原始字节（base64），避免二进制/压缩正文按 UTF-8 失真
  let bodyBytes: Buffer | null = null
  if (rec.reqBodyB64) {
    try { bodyBytes = Buffer.from(rec.reqBodyB64, 'base64') } catch { bodyBytes = null }
  }
  if (!bodyBytes && rec.reqBody) bodyBytes = Buffer.from(rec.reqBody, 'utf-8')
  const declaredBytes = Number(rec.reqBytes) || 0
  // 截断/超限时明确拒绝重放，绝不静默发送不完整正文制造“假成功”
  if (rec.reqBodyTruncated || (!rec.reqBodyB64 && declaredBytes > 0 && (!bodyBytes || bodyBytes.length < declaredBytes))) {
    return Promise.resolve({ ok: false, status: 0, ms: 0, headers: {}, body: '', bytes: 0, error: '原始请求体不完整或超过 1 MB 重放上限，已禁止重放以免发送截断正文' })
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-replay-'))
  const headerFile = path.join(tmp, 'headers.txt')
  const bodyFile = path.join(tmp, 'body.bin')
  const cleanup = () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ } }
  const args: string[] = [
    '-sS',
    '--max-time', String(Math.max(1, Math.ceil(timeoutMs / 1000))),
    '--compressed',
    '-D', headerFile,
    '-o', bodyFile,
    '-w', '%{http_code} %{time_total}',
    '-X', String(rec.method || 'GET').toUpperCase()
  ]
  if (proxyPort > 0) args.push('-x', 'http://127.0.0.1:' + proxyPort)
  for (const [k, v] of Object.entries(rec.reqHeaders || {})) {
    const low = k.toLowerCase()
    if (!k || CURL_SKIP_HEADERS.has(low) || low === 'accept-encoding') continue
    args.push('-H', k + ': ' + String(v))
  }
  const hasBody = !!bodyBytes && bodyBytes.length > 0
  if (hasBody) args.push('--data-binary', '@-')
  args.push(String(rec.url))
  const started = Date.now()
  return new Promise<ReplayResult>((resolve) => {
    let settled = false
    const finish = (r: ReplayResult) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(r)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(curlPath, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (e: any) {
      finish({ ok: false, status: 0, ms: 0, headers: {}, body: '', bytes: 0, error: String((e && e.message) || e) })
      return
    }
    let stdout = ''
    let stderr = ''
    let stdinErr = ''
    const killer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* ignore */ } }, timeoutMs + 3000)
    killer.unref?.()
    child.stdout?.on('data', (d) => { stdout += String(d) })
    child.stderr?.on('data', (d) => { stderr += String(d) })
    child.stdout?.on('error', () => { /* 读端错误不崩主进程 */ })
    child.stderr?.on('error', () => { /* 读端错误不崩主进程 */ })
    // P0：必须先挂 stdin error 监听——curl 提前退出/超时被杀时异步 EPIPE 会变成 uncaughtException 崩掉主进程
    child.stdin?.on('error', (e: any) => { stdinErr = String((e && e.message) || e) })
    child.on('error', (e: any) => {
      clearTimeout(killer)
      finish({ ok: false, status: 0, ms: Date.now() - started, headers: {}, body: '', bytes: 0, error: '无法启动 curl：' + String((e && e.message) || e) })
    })
    child.on('close', (code) => {
      clearTimeout(killer)
      if (code !== 0) {
        finish({ ok: false, status: 0, ms: Date.now() - started, headers: {}, body: '', bytes: 0, error: stderr.trim() || (stdinErr ? '请求体写入失败：' + stdinErr : ('curl 退出码 ' + code)) })
        return
      }
      try {
        const m = /^\s*(\d{3})\s+([\d.]+)\s*$/.exec(stdout.trim())
        const status = m ? Number(m[1]) : 0
        const timeSec = m ? Number(m[2]) : 0
        const headers = fs.existsSync(headerFile) ? parseReplayHeaders(fs.readFileSync(headerFile, 'utf-8')) : {}
        let body = ''
        let bytes = 0
        if (fs.existsSync(bodyFile)) {
          const st = fs.statSync(bodyFile)
          bytes = st.size
          const n = Math.min(bytes, maxBytes)
          const fd = fs.openSync(bodyFile, 'r')
          const buf = Buffer.alloc(n)
          try { fs.readSync(fd, buf, 0, n, 0) } finally { fs.closeSync(fd) }
          body = buf.toString('utf-8')
        }
        finish({ ok: status > 0, status, ms: Math.round((timeSec * 1000 || (Date.now() - started)) * 10) / 10, headers, body, bytes })
      } catch (e: any) {
        finish({ ok: false, status: 0, ms: Date.now() - started, headers: {}, body: '', bytes: 0, error: String((e && e.message) || e) })
      }
    })
    try {
      if (hasBody) child.stdin?.write(bodyBytes as Buffer, () => { /* 错误由 stdin error 监听捕获 */ })
      child.stdin?.end()
    } catch { /* stdin 已关闭时忽略 */ }
  })
}
