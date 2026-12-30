import os from 'node:os'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'


/** 模块脚本信息（注入沙箱为只读 $module，仅当前模块脚本可见） */
export interface ModuleScriptInfo {
  name: string
  desc: string
  arguments: Record<string, string>
  scriptPath: string
}

/** 脚本自身元信息（注入沙箱为只读 $script） */
export interface ScriptMeta {
  name: string
  type: string
  /** 启动时间：Surge 规范为 epoch 秒（脚本内 $script.startTime） */
  startTime?: string | number
  startTimeEpoch?: number
  sessionID?: string
  binaryBodyMode?: boolean
}

/** Shadowrocket [Script] 定义（type=rule,script-path=rule.js） */
export interface ScriptDef {
  id: string
  name: string
  type: 'http-request' | 'http-response' | 'rule' | 'dns' | 'cron' | 'event'
  engine: 'auto' | 'jsc' | 'webview'
  pattern: string      // URL 正则（http-request / http-response 用）
  code: string         // 脚本源码（JS）
  enabled: boolean
  cron?: string        // cron 表达式（cron 类型用）
  scriptPath?: string  // 模块 [Script] 的 script-path（本地路径或远程 URL）
  moduleMeta?: ModuleScriptInfo  // 所属模块信息（模块脚本专用）
  arguments?: Record<string, string>  // script 行内 argument=... 覆盖值
}

export interface ScriptRunResult {
  ok: boolean
  output: any
  logs: string[]
  error?: string
  ms: number
}

export const SCRIPT_TYPES = ['http-request', 'http-response', 'rule', 'dns', 'cron', 'event'] as const
export const SCRIPT_ENGINES = ['auto', 'jsc', 'webview'] as const

const DEFAULT_TIMEOUT = 3000

/** 解析 argument=key:value, key2=value2 形态（冒号/等号分隔，逗号/分号分组，去引号） */
export function parseArgumentSpec(spec: string): Record<string, string> {
  const out: Record<string, string> = {}
  const s = String(spec || '').trim().replace(/^["']|["']$/g, '')
  if (!s) return out
  for (const pair of s.split(/[,;]/)) {
    const p = pair.trim()
    if (!p) continue
    const m = /^([^:=]+)\s*[:=]\s*(.*)$/.exec(p)
    if (m) out[m[1].trim()] = m[2].trim().replace(/^["']|["']$/g, '')
  }
  return out
}

/**
 * 合并模块参数与脚本行内参数：脚本行内值覆盖模块默认/用户填写值；
 * 全部转字符串；无参时返回空对象（注入沙箱后为只读冻结对象）。
 */
export function mergeScriptArguments(moduleArgs?: Record<string, string>, scriptArgs?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(moduleArgs || {})) {
    if (k && v !== undefined && v !== null) out[k] = String(v)
  }
  for (const [k, v] of Object.entries(scriptArgs || {})) {
    if (k && v !== undefined && v !== null) out[k] = String(v)
  }
  return out
}

/** 解析 Shadowrocket 的 script = type=rule,script-path=rule.js,argument=k:v 参数行 */
export function parseScriptSpec(spec: string): Partial<ScriptDef> | null {
  const t = (spec || '').trim()
  if (!t) return null
  const out: any = {}
  let pendingArgs: Record<string, string> | null = null
  for (const part of t.split(',')) {
    const i = part.indexOf('=')
    if (i < 0) {
      // argument 取值内的逗号分隔片段（无 = 时续接到上一段参数）
      if (pendingArgs) Object.assign(pendingArgs, parseArgumentSpec(part))
      continue
    }
    const k = part.slice(0, i).trim()
    const v = part.slice(i + 1).trim()
    if (k === 'type') out.type = v
    else if (k === 'script-path') { out.scriptPath = v; out.name = v.split('/').pop() || v }
    else if (k === 'engine') out.engine = v
    else if (k === 'pattern') out.pattern = v
    else if (k === 'argument' || k === 'arguments') {
      pendingArgs = parseArgumentSpec(v)
      out.arguments = pendingArgs
    } else { pendingArgs = null }
  }
  return Object.keys(out).length ? out : null
}

/** 简易持久化 KV（$persistentStore） */
export function makePersistentStore(file: string) {
  let data: Record<string, string> = {}
  try { if (fs.existsSync(file)) data = JSON.parse(fs.readFileSync(file, 'utf-8')) || {} } catch { data = {} }
  const save = () => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const tmp = file + '.tmp-' + process.pid + '-' + Date.now()
      fs.writeFileSync(tmp, JSON.stringify(data), { encoding: 'utf-8', mode: 0o600 })
      try { fs.chmodSync(tmp, 0o600) } catch { /* ignore */ }
      fs.renameSync(tmp, file)
    } catch { /* ignore */ }
  }
  return {
    read(key: string): string | null { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null },
    write(value: string, key: string): boolean { data[String(key)] = String(value); save(); return true },
    remove(key: string): boolean { delete data[String(key)]; save(); return true },
    keys(): string[] { return Object.keys(data) }
  }
}

function snapshotStore(store: any): Record<string, string> {
  const out: Record<string, string> = {}
  if (!store) return out
  try {
    const keys = typeof store.keys === 'function' ? store.keys() : []
    for (const k of Array.isArray(keys) ? keys : []) {
      try { const v = store.read(String(k)); if (v !== null && v !== undefined) out[String(k)] = String(v) } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return out
}

function applyStoreOps(store: any, ops: any[]): void {
  if (!store || !Array.isArray(ops)) return
  for (const op of ops) {
    if (!Array.isArray(op)) continue
    try {
      if (op[0] === 'w' && op.length >= 3) store.write(String(op[2]), String(op[1]))
      else if (op[0] === 'd' && op.length >= 2) store.remove(String(op[1]))
    } catch { /* ignore */ }
  }
}

export interface ScriptRunOptions {
  timeoutMs?: number
  store?: any
  onNotify?: (t: string, s: string, b: string) => void
  /** 内核运行时的本机 mixed 端口，$httpClient/$task 优先经它出网；0=直连 */
  proxyPort?: number
  /** 所属模块信息；仅模块脚本传入，注入只读 $module */
  module?: ModuleScriptInfo
  /** 脚本行内参数（覆盖模块默认/用户填写值） */
  arguments?: Record<string, string>
  /** 脚本元信息（name/type）；缺省回退空串 */
  scriptMeta?: ScriptMeta
  /** 追加到 $environment 的额外字段（已有 system/language 不被覆盖） */
  environment?: Record<string, string>
  /** Clash API 控制器端口/密钥（$httpAPI / $surge 使用）；缺省取模块级 setScriptControllerAuth 注入值 */
  controllerPort?: number
  controllerSecret?: string
  /** iMrocket 本机 Unix Socket 控制通道路径；缺省取模块级 setScriptControlSocket 注入值 */
  controlSocket?: string
  /** 脚本触发方式（写入 $trigger，例如 http-api / editor / button） */
  trigger?: string
}

/**
 * 在独立 Worker 中执行 Shadowrocket 脚本：硬超时 + V8 内存上限 + 与主进程隔离。
 * 主线程通过 SharedArrayBuffer 阻塞等待结果，保持原有同步 API；
 * Worker 内再套一层 node:vm 沙箱，支持 $httpClient / $task.fetch / 异步 $done / setTimeout。
 */
function prepareScriptRun(code: string, context: Record<string, any>, opts: ScriptRunOptions) {
  const started = Date.now()
  const timeoutMs = Math.max(50, Math.min(30000, Number(opts.timeoutMs) || DEFAULT_TIMEOUT))
  const reserved = new Set([
    '$done', '$notify', '$persistentStore', '$environment', '$httpClient', '$task',
    '$argument', '$module', '$script', '$prefs'
  ])
  const rawContext: Record<string, any> = {}
  for (const [k, v] of Object.entries(context || {})) {
    if (/^\$[A-Za-z][A-Za-z0-9_]*$/.test(k) && !reserved.has(k)) rawContext[k] = v
  }
  // 模块参数（默认/用户填写）⊕ 脚本行内覆盖；无参即为空对象
  const argument = mergeScriptArguments(opts.module?.arguments, opts.arguments)
  const mod = opts.module || null
  const scriptMeta: ScriptMeta = {
    name: opts.scriptMeta?.name || '',
    type: opts.scriptMeta?.type || '',
    startTime: opts.scriptMeta?.startTime || new Date(started).toISOString()
  }
  const environment: Record<string, string> = {}
  if (mod) {
    environment.module = mod.name
    environment.arguments = JSON.stringify(mod.arguments || {})
  }
  if (opts.environment) Object.assign(environment, opts.environment)
  const aux = {
    argument,
    module: mod ? { name: mod.name, desc: mod.desc, arguments: mod.arguments || {}, scriptPath: mod.scriptPath } : null,
    script: scriptMeta,
    environment,
    trigger: opts.trigger
  }
  const runId = process.pid + '-' + Date.now() + '-' + crypto.randomBytes(6).toString('hex')
  const controllerPort = Number(opts.controllerPort ?? scriptControllerPort) || 0
  const controllerSecret = String(opts.controllerSecret ?? scriptControllerSecret) || ''
  const controlSocket = String(opts.controlSocket ?? scriptControlSocket ?? '') || ''
  const geoDir = resolveGeoDir()
  aux.script.startTime = Math.floor(started / 1000)
  aux.script.sessionID = crypto.randomBytes(4).toString('hex')
  aux.script.binaryBodyMode = false
  aux.trigger = opts.trigger
  return {
    started,
    timeoutMs,
    runId,
    resultFile: path.join(os.tmpdir(), 'xhj-script-' + runId + '.json'),
    code: String(code || ''),
    context: rawContext,
    aux,
    storeData: snapshotStore(opts.store),
    proxyPort: Number(opts.proxyPort) || 0,
    controllerPort,
    controllerSecret,
    controlSocket,
    geoDir
  }
}

/** 定位随包 geo 数据目录（country.mmdb / ASN.mmdb / geosite.dat） */
function resolveGeoDir(): string {
  const dirs: string[] = []
  try { if (process.resourcesPath) dirs.push(path.join(process.resourcesPath, 'geo')) } catch { /* ignore */ }
  dirs.push(path.join(process.cwd(), 'resources', 'geo'))
  for (const d of dirs) {
    try { if (fs.existsSync(path.join(d, 'country.mmdb')) || fs.existsSync(path.join(d, 'ASN.mmdb'))) return d } catch { /* ignore */ }
  }
  return dirs[0] || ''
}

function parseWorkerResult(raw: string, opts: ScriptRunOptions, started: number): ScriptRunResult {
  const parsed = JSON.parse(raw)
  if (Array.isArray(parsed.storeOps)) applyStoreOps(opts.store, parsed.storeOps)
  const logs: string[] = Array.isArray(parsed.logs) ? parsed.logs.map(String) : []
  if (Array.isArray(parsed.notifications) && opts.onNotify) {
    for (const n of parsed.notifications) {
      if (Array.isArray(n)) { try { opts.onNotify(String(n[0] ?? ''), String(n[1] ?? ''), String(n[2] ?? '')) } catch { /* ignore */ } }
    }
  }
  return {
    ok: !!parsed.ok,
    output: parsed.output,
    logs,
    error: parsed.error ? String(parsed.error) : undefined,
    ms: Math.max(0, Number(parsed.ms) || (Date.now() - started))
  }
}

const WORKER_RESOURCE_LIMITS = { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 }

/**
 * 同步版脚本执行（测试/兼容旧调用）：在独立 Worker 中执行，主线程通过 SharedArrayBuffer 阻塞等待。
 * 应用内事件/测试接口/MITM 走 runScriptAsync，避免阻塞主线程。
 */
export function runScript(code: string, context: Record<string, any>, opts: ScriptRunOptions = {}): ScriptRunResult {
  const p = prepareScriptRun(code, context, opts)
  const signalSab = new SharedArrayBuffer(4)
  const signal = new Int32Array(signalSab)
  let worker: Worker | null = null
  try {
    worker = new Worker('(' + scriptWorkerMain.toString() + ')()', {
      eval: true,
      workerData: {
        code: p.code,
        context: p.context,
        aux: p.aux,
        storeData: p.storeData,
        timeoutMs: p.timeoutMs,
        resultFile: p.resultFile,
        signalSab,
        proxyPort: p.proxyPort,
        controllerPort: p.controllerPort,
        controllerSecret: p.controllerSecret,
        controlSocket: p.controlSocket,
        geoDir: p.geoDir,
        asyncMode: false
      },
      resourceLimits: WORKER_RESOURCE_LIMITS
    })
    worker.on('error', () => { /* 主线程等待超时后统一报错，避免未处理 error 事件导致进程崩溃 */ })
    worker.unref()
    const waitResult = Atomics.wait(signal, 0, 0, p.timeoutMs + 1200)
    let raw = ''
    try { raw = fs.readFileSync(p.resultFile, 'utf-8') } catch { /* 未产出结果 */ }
    if (!raw) {
      return {
        ok: false,
        output: undefined,
        logs: [],
        error: waitResult === 'timed-out' ? '脚本执行超时或超出内存上限，已终止隔离进程' : '脚本进程异常退出（可能超出内存上限）',
        ms: Date.now() - p.started
      }
    }
    return parseWorkerResult(raw, opts, p.started)
  } catch (e: any) {
    return { ok: false, output: undefined, logs: [], error: '脚本沙箱启动失败：' + String(e?.message || e), ms: Date.now() - p.started }
  } finally {
    try { if (worker) void worker.terminate() } catch { /* ignore */ }
    try { if (fs.existsSync(p.resultFile)) fs.unlinkSync(p.resultFile) } catch { /* ignore */ }
  }
}

/**
 * 异步版脚本执行：同样在独立 Worker（含 V8 内存上限 + vm 沙箱）中执行，但不阻塞主线程，
 * 供 MITM、cron、事件脚本和 UI「测试脚本」使用。
 */
export function runScriptAsync(code: string, context: Record<string, any>, opts: ScriptRunOptions = {}): Promise<ScriptRunResult> {
  return new Promise((resolve) => {
    const p = prepareScriptRun(code, context, opts)
    let worker: Worker
    let settled = false
    let timer: any = null
    const finishOnce = (res: ScriptRunResult): void => {
      if (settled) return
      settled = true
      if (timer) { try { clearTimeout(timer) } catch { /* ignore */ } }
      try { void worker.terminate() } catch { /* ignore */ }
      try { if (fs.existsSync(p.resultFile)) fs.unlinkSync(p.resultFile) } catch { /* ignore */ }
      resolve(res)
    }
    try {
      worker = new Worker('(' + scriptWorkerMain.toString() + ')()', {
        eval: true,
        workerData: {
          code: p.code,
          context: p.context,
          aux: p.aux,
          storeData: p.storeData,
          timeoutMs: p.timeoutMs,
          resultFile: p.resultFile,
          signalSab: null,
          proxyPort: p.proxyPort,
          controllerPort: p.controllerPort,
          controllerSecret: p.controllerSecret,
          controlSocket: p.controlSocket,
          geoDir: p.geoDir,
          asyncMode: true
        },
        resourceLimits: WORKER_RESOURCE_LIMITS
      })
    } catch (e: any) {
      resolve({ ok: false, output: undefined, logs: [], error: '脚本沙箱启动失败：' + String(e?.message || e), ms: Date.now() - p.started })
      return
    }
    timer = setTimeout(() => finishOnce({
      ok: false, output: undefined, logs: [], error: '脚本执行超时或超出内存上限，已终止隔离进程', ms: Date.now() - p.started
    }), p.timeoutMs + 1200)
    worker.on('message', (msg: any) => {
      try { finishOnce(parseWorkerResult(String(msg), opts, p.started)) }
      catch (e: any) { finishOnce({ ok: false, output: undefined, logs: [], error: '脚本结果解析失败：' + String(e?.message || e), ms: Date.now() - p.started }) }
    })
    worker.on('error', (e: any) => finishOnce({
      ok: false, output: undefined, logs: [], error: '脚本沙箱异常：' + String(e?.message || e), ms: Date.now() - p.started
    }))
    worker.on('exit', () => {
      if (!settled) {
        let raw = ''
        try { raw = fs.readFileSync(p.resultFile, 'utf-8') } catch { /* ignore */ }
        if (raw) {
          try { finishOnce(parseWorkerResult(raw, opts, p.started)); return } catch { /* ignore */ }
        }
        finishOnce({ ok: false, output: undefined, logs: [], error: '脚本进程异常退出（可能超出内存上限）', ms: Date.now() - p.started })
      }
    })
    if (typeof (worker as any).unref !== 'function') { /* keep referenced while awaiting */ }
  })
}

/** 该函数会被 toString() 后放进独立 Worker 执行，内部禁止引用外部模块变量 */
function scriptWorkerMain(): void {
  const { workerData, parentPort } = require('node:worker_threads') as typeof import('node:worker_threads')
  const vm = require('node:vm')
  const fs = require('node:fs')
  const http = require('node:http')
  const https = require('node:https')
  const tls = require('node:tls')
  const zlib = require('node:zlib')
  const cp = require('node:child_process')
  const osmod = require('node:os')
  const dnsmod = require('node:dns')
  const pathmod = require('node:path')
  const netmod = require('node:net')
  const { URL } = require('node:url')

  const data = workerData || {}
  const code = String(data.code || '')
  const ctxJson = JSON.stringify(data.context || {})
  const auxJson = JSON.stringify(data.aux || {})
  const storeMap: Record<string, string> = Object.assign(Object.create(null), data.storeData || {})
  const timeoutMs = Math.max(50, Number(data.timeoutMs) || 3000)
  const resultFile = String(data.resultFile || '')
  const proxyPort = Number(data.proxyPort) || 0
  const controllerPort = Number(data.controllerPort) || 0
  const controllerSecret = String(data.controllerSecret || '')
  const controlSocket = String(data.controlSocket || '')
  const geoDir = String(data.geoDir || '')
  const signal = data.signalSab ? new Int32Array(data.signalSab) : null
  const started = Date.now()
  const logs: string[] = []
  const notifications: string[][] = []
  const storeOps: any[] = []
  let finished = false
  let doneCalled = false
  let doneValue: any = undefined
  let error: string | undefined
  let pending = 0
  let evalDone = false
  const timers = new Map<number, any>()
  let timerSeq = 0

  /** 宿主函数去掉原型链并吞掉异常，防止脚本通过 fn.constructor.constructor 逃逸或拿到宿主 Error 对象 */
  function safeHost(fn: (...args: any[]) => any): (...args: any[]) => any {
    const wrapper = (...args: any[]) => {
      try { return fn(...args) } catch { return undefined }
    }
    try { Object.setPrototypeOf(wrapper, null) } catch { /* ignore */ }
    return Object.freeze(wrapper)
  }

  function finish(forceErr?: string): void {
    if (finished) return
    finished = true
    if (forceErr && !error) error = forceErr
    for (const t of timers.values()) { try { clearTimeout(t) } catch { /* ignore */ } }
    timers.clear()
    let payload: string
    try {
      payload = JSON.stringify({ ok: !error, output: doneCalled ? doneValue : undefined, logs, notifications, storeOps, error: error || undefined, ms: Date.now() - started })
    } catch (e: any) {
      payload = JSON.stringify({ ok: false, output: undefined, logs, notifications, storeOps, error: '脚本返回值无法序列化：' + String(e && e.message || e), ms: Date.now() - started })
    }
    if (resultFile) {
      try { fs.writeFileSync(resultFile, payload, { encoding: 'utf-8', mode: 0o600 }) } catch { /* ignore */ }
    }
    if (parentPort) {
      try { parentPort.postMessage(payload) } catch { /* ignore */ }
    }
    try { if (signal) { Atomics.store(signal, 0, 1); Atomics.notify(signal, 0) } } catch { /* ignore */ }
  }
  function maybeFinish(): void {
    if (evalDone && !finished && !doneCalled && pending === 0) finish()
  }
  function normalizeHeaders(h: any): Record<string, any> {
    const out: Record<string, any> = {}
    if (!h || typeof h !== 'object') return out
    for (const k of Object.keys(h)) {
      const v = h[k]
      if (v === undefined || v === null) continue
      out[k] = Array.isArray(v) ? v.map(String) : String(v)
    }
    return out
  }
  function requestOnce(u: any, method: string, headers: Record<string, any>, body: any, reqTimeout: number, cb: (err: any, res?: any) => void, reqOpts: any = {}): void {
    const isHttps = u.protocol === 'https:'
    const insecure = !!reqOpts.insecure
    const autoRedirect = reqOpts.autoRedirect !== false
    const hdrs: Record<string, any> = Object.assign({}, headers || {})
    if (body !== undefined && body !== null && hdrs['Content-Length'] === undefined && hdrs['content-length'] === undefined) hdrs['Content-Length'] = Buffer.byteLength(String(body))
    if (!Object.keys(hdrs).some((k) => k.toLowerCase() === 'user-agent')) hdrs['User-Agent'] = 'Shadowrocket/2.2.93'
    let settled = false
    let timer: any = null
    let tunnelSocket: any = null
    const done = (err: any, res?: any) => {
      if (settled) return
      settled = true
      if (timer) { try { clearTimeout(timer) } catch { /* ignore */ } }
      try { if (tunnelSocket) tunnelSocket.destroy() } catch { /* ignore */ }
      cb(err, res)
    }
    const arm = (req: any) => {
      if (timer) { try { clearTimeout(timer) } catch { /* ignore */ } }
      timer = setTimeout(() => { try { req.destroy(new Error('请求超时')) } catch { /* ignore */ } }, reqTimeout)
    }
    const handleRes = (res: any, finalUrl: string) => {
      const status = Number(res.statusCode) || 0
      const loc = res.headers && res.headers.location
      if (autoRedirect && [301, 302, 303, 307, 308].includes(status) && loc) {
        res.resume()
        let nextUrl = ''
        try { nextUrl = new URL(String(loc), finalUrl).toString() } catch { done(new Error('无效的重定向地址')); return }
        const nextMethod = (status === 303 || ((status === 301 || status === 302) && method === 'POST')) ? 'GET' : method
        done(null, { redirect: nextUrl, method: nextMethod, body: nextMethod === 'GET' ? undefined : body })
        return
      }
      const chunks: any[] = []
      let total = 0
      res.on('data', (c: any) => {
        total += c.length
        if (total > 4 * 1024 * 1024) { try { res.destroy() } catch { /* ignore */ } done(new Error('响应超过 4MB 上限')); return }
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      })
      res.on('end', () => {
        if (!settled) {
          const raw = Buffer.concat(chunks)
          done(null, { status, statusCode: status, headers: res.headers || {}, body: raw.toString('utf-8'), bodyRaw: raw, url: finalUrl })
        }
      })
      res.on('error', (e: any) => done(e))
    }
    const sendBody = (req: any) => {
      if (body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD') req.write(String(body))
      req.end()
    }
    try {
      if (proxyPort > 0 && !isHttps) {
        const req = http.request({ host: '127.0.0.1', port: proxyPort, method, path: u.href, headers: Object.assign({}, hdrs, { Host: u.host }) }, (res: any) => handleRes(res, u.href))
        req.on('error', (e: any) => done(e))
        arm(req)
        sendBody(req)
        return
      }
      if (proxyPort > 0 && isHttps) {
        const targetPort = Number(u.port || 443)
        const conn = http.request({ host: '127.0.0.1', port: proxyPort, method: 'CONNECT', path: u.hostname + ':' + targetPort, headers: { Host: u.hostname + ':' + targetPort } })
        conn.on('connect', (res: any, socket: any, head: any) => {
          if (res.statusCode !== 200) { try { socket.destroy() } catch { /* ignore */ } done(new Error('代理 CONNECT 返回 HTTP ' + res.statusCode)); return }
          if (head && head.length) socket.unshift(head)
          tunnelSocket = socket
          const tlsSock = tls.connect({ socket, servername: u.hostname, ALPNProtocols: ['http/1.1'], rejectUnauthorized: !insecure })
          tlsSock.on('error', (e: any) => done(e))
          tlsSock.once('secureConnect', () => {
            if (settled) { try { tlsSock.destroy() } catch { /* ignore */ } return }
            const agent = new http.Agent({ keepAlive: false })
            ;(agent as any).createConnection = () => tlsSock
            const req = http.request({ host: u.hostname, port: targetPort, path: u.pathname + u.search, method, headers: Object.assign({}, hdrs, { Host: u.host }), agent }, (res2: any) => handleRes(res2, u.href))
            req.on('error', (e: any) => done(e))
            arm(req)
            sendBody(req)
          })
        })
        conn.on('error', (e: any) => done(e))
        if (timer) { try { clearTimeout(timer) } catch { /* ignore */ } }
        timer = setTimeout(() => { try { conn.destroy(new Error('代理连接超时')) } catch { /* ignore */ } }, reqTimeout)
        conn.end()
        return
      }
      const mod = isHttps ? https : http
      const directOpts: any = { method, headers: hdrs }
      if (isHttps) directOpts.rejectUnauthorized = !insecure
      const req = mod.request(u, directOpts, (res: any) => handleRes(res, u.href))
      req.on('error', (e: any) => done(e))
      arm(req)
      sendBody(req)
    } catch (e: any) { done(e) }
  }

  function performHttp(method: string, urlStr: string, headers: any, body: any, reqTimeout: number, redirects: number, cb: (err: any, res?: any) => void, reqOpts: any = {}): void {
    let u: any
    try { u = new URL(urlStr) } catch { cb(new Error('无效的 URL：' + urlStr)); return }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') { cb(new Error('仅支持 HTTP/HTTPS：' + u.protocol)); return }
    requestOnce(u, method, normalizeHeaders(headers), body, reqTimeout, (err: any, res: any) => {
      if (err) { cb(err); return }
      if (res && res.redirect) {
        if (reqOpts.autoRedirect === false) { cb(null, res); return }
        if (redirects >= 5) { cb(new Error('重定向次数过多')); return }
        performHttp(res.method || method, res.redirect, headers, res.body, reqTimeout, redirects + 1, cb, reqOpts)
        return
      }
      cb(null, res)
    }, reqOpts)
  }

  function startRequest(method: string, opts: any, cb: (err: string | null, res?: any) => void): void {
    const obj = typeof opts === 'string' ? { url: opts } : (opts && typeof opts === 'object' ? opts : {})
    const urlStr = String(obj.url || obj.uri || '')
    if (!urlStr) { cb('缺少 url', null); return }
    let body: any = obj.body
    if (body !== undefined && body !== null && typeof body !== 'string') { try { body = JSON.stringify(body) } catch { body = String(body) } }
    // Surge 的 timeout 单位是秒；旧调用/测试也传毫秒（>60 视为毫秒），两者兼容
    const tval = Number(obj.timeout)
    const reqTimeout = Math.min(15000, Math.max(300, tval > 0 ? (tval <= 60 ? tval * 1000 : tval) : 8000))
    const reqOpts = {
      insecure: !!(obj.insecure || obj['insecure']),
      autoRedirect: obj['auto-redirect'] === false || obj.autoRedirect === false ? false : true
    }
    pending++
    performHttp(String(method || 'GET').toUpperCase(), urlStr, obj.headers || {}, body, reqTimeout, 0, (err: any, res: any) => {
      pending--
      if (finished) return
      if (err) { try { cb(String(err && err.message || err), null) } catch { /* ignore */ } }
      else { try { cb(null, res) } catch (e: any) { if (!error) error = String(e && e.message || e) } }
      setImmediate(maybeFinish)
    }, reqOpts)
  }

  const sandbox: Record<string, any> = Object.create(null)
  sandbox.__ctxJson = ctxJson
  sandbox.__auxJson = auxJson
  sandbox.__log = safeHost((level: unknown, text: unknown) => { if (typeof level === 'string' && typeof text === 'string') logs.push(level + ': ' + text) })
  sandbox.__done = safeHost((raw: unknown) => {
    if (typeof raw !== 'string') return
    doneCalled = true
    if (!raw) { doneValue = undefined; finish(); return }
    try { doneValue = JSON.parse(raw) } catch { doneValue = undefined }
    finish()
  })
  sandbox.__notify = safeHost((raw: unknown) => {
    if (typeof raw !== 'string') return
    try {
      const a = JSON.parse(raw)
      if (Array.isArray(a)) notifications.push([String(a[0] ?? ''), String(a[1] ?? ''), String(a[2] ?? '')])
    } catch { /* ignore */ }
  })
  sandbox.__storeRead = safeHost((key: unknown) => {
    if (typeof key !== 'string') return null
    return Object.prototype.hasOwnProperty.call(storeMap, key) ? storeMap[key] : null
  })
  sandbox.__storeWrite = safeHost((value: unknown, key: unknown) => {
    if (typeof value !== 'string' || typeof key !== 'string') return false
    storeMap[key] = value
    storeOps.push(['w', key, value])
    return true
  })
  sandbox.__storeRemove = safeHost((key: unknown) => {
    if (typeof key !== 'string') return false
    delete storeMap[key]
    storeOps.push(['d', key])
    return true
  })
  sandbox.__storeKeys = safeHost(() => { try { return JSON.stringify(Object.keys(storeMap)) } catch { return '[]' } })
  sandbox.__atob = safeHost((s: unknown) => { if (typeof s !== 'string') return null; try { return Buffer.from(s, 'base64').toString('latin1') } catch { return null } })
  sandbox.__btoa = safeHost((s: unknown) => { if (typeof s !== 'string') return null; try { return Buffer.from(s, 'latin1').toString('base64') } catch { return null } })
  sandbox.__httpRequest = safeHost((method: unknown, optsJson: unknown, cb: unknown) => {
    if (typeof cb !== 'function') return
    let opts: any = {}
    try { opts = JSON.parse(String(optsJson || '{}')) } catch { opts = {} }
    startRequest(String(method || 'GET'), opts, (err, res) => {
      const out: any = { error: err || null }
      const binary = !!(opts && (opts['binary-mode'] || opts.binaryMode))
      if (!err && res) {
        out.res = { statusCode: res.status, status: res.status, headers: res.headers }
        if (binary) {
          const rb = res.bodyRaw ? res.bodyRaw : Buffer.from(String(res.body || ''), 'utf8')
          out.res.bodyBase64 = Buffer.from(rb).toString('base64')
        } else {
          out.res.body = res.body
        }
      }
      let raw = '{"error":"脚本回调失败"}'
      try { raw = JSON.stringify(out) } catch { /* keep fallback */ }
      try { (cb as any)(raw) } catch { /* ignore */ }
    })
  })
  // ================= v1.1 Surge 脚本 API 宿主能力（MMDB / 控制器 / 网络信息） =================
  const mmdbCache: Record<string, any> = {}
  function mmdbParse(name: string): any {
    if (Object.prototype.hasOwnProperty.call(mmdbCache, name)) return mmdbCache[name]
    let buf: Buffer | null = null
    try { buf = fs.readFileSync(pathmod.join(geoDir, name)) } catch { buf = null }
    if (!buf) { mmdbCache[name] = null; return null }
    const b: Buffer = buf
    const db: any = { nodeCount: 0, recordSize: 0, treeSize: 0, dataStart: 0, ipVersion: 0 }
    function dec(off: number, base: number, depth = 0): any {
      if (depth > 64) throw new Error('mmdb depth')
      const c = b[off++]; let t = c >> 5; let sz = c & 0x1f
      if (t === 0) t = b[off++] + 7
      if (t === 1) {
        const ps = (c >> 3) & 3; let packed = 0
        if (ps === 0) packed = ((c & 7) << 8) | b[off++]
        else if (ps === 1) { packed = ((c & 7) << 16) | b.readUInt16BE(off); off += 2 }
        else if (ps === 2) { packed = ((c & 7) << 24) | b.readUIntBE(off, 3); off += 3 }
        else { packed = b.readUInt32BE(off); off += 4 }
        const after = off
        const pv = dec(base + [0, 2048, 526336, 0][ps] + packed, base, depth + 1)
        return [pv[0], after]
      }
      if (sz === 29) sz = 29 + b[off++]
      else if (sz === 30) { sz = 285 + b.readUInt16BE(off); off += 2 }
      else if (sz === 31) { sz = 65821 + b.readUIntBE(off, 3); off += 3 }
      switch (t) {
        case 2: return [b.slice(off, off + sz).toString('utf8'), off + sz]
        case 3: return [b.readDoubleBE(off), off + 8]
        case 4: return [b.slice(off, off + sz), off + sz]
        case 5: case 6: case 9: { let v = 0; for (let i = 0; i < sz; i++) v = v * 256 + b[off + i]; return [v, off + sz] }
        case 7: { const o: any = {}; for (let i = 0; i < sz; i++) { let k: any, v: any; [k, off] = dec(off, base, depth + 1); [v, off] = dec(off, base, depth + 1); o[k] = v } return [o, off] }
        case 8: { let v = 0; for (let i = 0; i < sz; i++) v = v * 256 + b[off + i]; if (sz && (b[off] & 0x80)) v -= Math.pow(2, 8 * sz); return [v, off + sz] }
        case 11: { const a: any[] = []; for (let i = 0; i < sz; i++) { let v: any; [v, off] = dec(off, base, depth + 1); a.push(v) } return [a, off] }
        case 14: return [sz !== 0, off]
        case 15: return [b.readFloatBE(off), off + 4]
        default: throw new Error('mmdb type ' + t)
      }
    }
    try {
      const marker = Buffer.from('ABCDEF4D61784D696E642E636F6D', 'hex')
      const mStart = b.lastIndexOf(marker) + marker.length
      if (mStart < marker.length) throw new Error('no meta')
      const meta = dec(mStart, mStart)[0]
      db.nodeCount = Number(meta.node_count) || 0; db.recordSize = Number(meta.record_size) || 0
      db.ipVersion = Number(meta.ip_version) || 0
      db.treeSize = db.nodeCount * db.recordSize / 4; db.dataStart = db.treeSize + 16
      db.dec = (off: number) => dec(off, db.dataStart)[0]
      db.readNode = (node: number, bit: number) => {
        if (db.recordSize === 24) { const p = node * 6; return bit ? b.readUIntBE(p + 3, 3) : b.readUIntBE(p, 3) }
        if (db.recordSize === 28) { const p = node * 7; return bit ? (((b[p + 3] & 0x0F) << 24) | b.readUIntBE(p + 4, 3)) : (((b[p + 3] & 0xF0) << 20) | b.readUIntBE(p, 3)) }
        const p = node * 8; return bit ? b.readUInt32BE(p + 4) : b.readUInt32BE(p)
      }
    } catch { mmdbCache[name] = null; return null }
    mmdbCache[name] = db
    return db
  }
  function ipBytes(ipStr: string): { raw: Buffer; v4: boolean } | null {
    const ip = String(ipStr || '').trim(); const fam = netmod.isIP(ip)
    if (fam === 4) return { raw: Buffer.from(ip.split('.').map(Number)), v4: true }
    if (fam === 6) {
      let str = ip
      if (str.includes('.')) {
        const idx = str.lastIndexOf(':'); const v4 = str.slice(idx + 1).split('.').map(Number)
        str = str.slice(0, idx) + ':' + ((v4[0] << 8) | v4[1]).toString(16) + ':' + ((v4[2] << 8) | v4[3]).toString(16)
      }
      const parts = str.split('::'); const L = parts[0] ? parts[0].split(':') : []; const R = parts[1] ? parts[1].split(':') : []
      const fill = parts.length > 1 ? 8 - L.length - R.length : 0
      const all = [...L, ...Array(Math.max(0, fill)).fill('0'), ...R]
      const raw = Buffer.alloc(16)
      for (let i = 0; i < 8; i++) raw.writeUInt16BE(parseInt(all[i] || '0', 16), i * 2)
      return { raw, v4: false }
    }
    return null
  }
  function mmdbLookup(name: string, ipStr: string): any {
    const db = mmdbParse(name); if (!db) return null
    const parsed = ipBytes(ipStr); if (!parsed) return null
    const { raw, v4 } = parsed; const nc = db.nodeCount; let node = 0
    try {
      if (v4 && db.ipVersion === 6) { for (let i = 0; i < 96 && node < nc; i++) node = db.readNode(node, 0) }
      const bits = v4 ? 32 : 128
      for (let i = 0; i < bits && node < nc; i++) { const bit = (raw[i >> 3] >> (7 - (i & 7))) & 1; node = db.readNode(node, bit) }
      if (node > nc) return db.dec(db.treeSize + node - nc)
      return null
    } catch { return null }
  }

  function clashSync(method: string, apiPath: string, body?: any): { status: number; text: string; json: any } {
    if (!controllerPort) return { status: 0, text: '', json: null }
    const args = ['-sS', '-m', '2', '-X', method, '-w', '\n%{http_code}']
    if (controllerSecret) args.push('-H', 'Authorization: Bearer ' + controllerSecret)
    if (body !== undefined && body !== null) args.push('-H', 'Content-Type: application/json', '--data-binary', typeof body === 'string' ? body : JSON.stringify(body))
    args.push('http://127.0.0.1:' + controllerPort + apiPath)
    const curlBin = process.platform === 'win32' ? 'curl.exe' : '/usr/bin/curl'
    const r = cp.spawnSync(curlBin, args, { encoding: 'utf8', timeout: 2500, maxBuffer: 8 * 1024 * 1024 })
    const rawOut = String(r.stdout || '')
    const nl = rawOut.lastIndexOf('\n')
    const httpCode = Number(nl >= 0 ? rawOut.slice(nl + 1) : (rawOut ? 200 : 0)) || 0
    const text = nl >= 0 ? rawOut.slice(0, nl) : rawOut
    let json: any = null
    try { json = text ? JSON.parse(text) : null } catch { json = null }
    const exit = r.status === null ? -1 : r.status
    return { status: exit === 0 ? httpCode : (httpCode || -1), text, json }
  }
  function controlSync(method: string, apiPath: string, form: Record<string, string> = {}): any {
    if (!controlSocket) return null
    const args = ['-sS', '-m', '3', '--unix-socket', controlSocket, '-X', method]
    for (const k of Object.keys(form)) args.push('--data-urlencode', k + '=' + form[k])
    args.push('http://localhost' + apiPath)
    const curlBin = process.platform === 'win32' ? 'curl.exe' : '/usr/bin/curl'
    const r = cp.spawnSync(curlBin, args, { encoding: 'utf8', timeout: 3500, maxBuffer: 2 * 1024 * 1024 })
    if (r.status !== 0) return null
    const text = String(r.stdout || '')
    try { return text ? JSON.parse(text) : null } catch { return null }
  }
  function controllerHttp(method: string, apiPath: string, body: any, cb: (status: number, json: any, text: string) => void): void {
    if (!controllerPort) { cb(0, null, ''); return }
    const payload = body === undefined || body === null ? '' : (typeof body === 'string' ? body : JSON.stringify(body))
    const headers: any = {}
    if (controllerSecret) headers['Authorization'] = 'Bearer ' + controllerSecret
    if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(payload) }
    const req = http.request({ host: '127.0.0.1', port: controllerPort, path: apiPath, method, headers }, (res: any) => {
      const chunks: any[] = []
      res.on('data', (c: any) => chunks.push(Buffer.from(c)))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json: any = null
        try { json = text ? JSON.parse(text) : null } catch { json = null }
        cb(Number(res.statusCode) || 0, json, text)
      })
    })
    req.on('error', (e: any) => cb(0, null, String(e && e.message || e)))
    const timer = setTimeout(() => { try { req.destroy(new Error('timeout')) } catch { /* ignore */ } }, 3000)
    if (timer && typeof (timer as any).unref === 'function') (timer as any).unref()
    if (payload) req.write(payload)
    req.end()
  }
  const modeC2S = (m: string): string => (m === 'global' ? 'global-proxy' : (m === 'direct' ? 'direct' : 'rule'))
  const modeS2C = (m: string): string => (m === 'global-proxy' || m === 'global' ? 'global' : (m === 'direct' ? 'direct' : 'rule'))
  function surgeApiHandle(method: string, rawPath: string, body: any, cb: (status: number, text: string, json: any) => void): void {
    let p = String(rawPath || '/'); if (p.charAt(0) !== '/') p = '/' + p
    let pathname = p; let query = ''
    const qi = p.indexOf('?'); if (qi >= 0) { pathname = p.slice(0, qi); query = p.slice(qi + 1) }
    let qs: any
    try { qs = new URLSearchParams(query) } catch { qs = { get: () => null } }
    const replyJson = (obj: any, status = 200) => { let text = '{}'; try { text = JSON.stringify(obj === undefined ? {} : obj) } catch { text = '{}' } cb(status, text, obj) }
    const fail = (msg: string, status = 400) => replyJson({ error: msg }, status)
    const proxiesObj = () => { const r = clashSync('GET', '/proxies'); return r.status >= 200 && r.status < 300 && r.json && typeof r.json === 'object' ? (r.json.proxies || r.json) : null }
    const findGroupName = (ps: any): string => {
      if (!ps) return ''
      for (const cand of ['PROXY', 'GLOBAL', 'Proxy', 'Global', 'AUTO']) if (ps[cand] && Array.isArray(ps[cand].all)) return cand
      for (const k of Object.keys(ps)) if (ps[k] && Array.isArray(ps[k].all)) return k
      return ''
    }
    if (method === 'GET' && (pathname === '/v1/outbound' || pathname === '/v1/outbound/')) {
      const r = clashSync('GET', '/configs')
      if (r.status >= 200 && r.status < 300 && r.json) return replyJson({ mode: modeC2S(String(r.json.mode || 'rule')) })
      return fail('controller unavailable', 503)
    }
    if (method === 'POST' && (pathname === '/v1/outbound' || pathname === '/v1/outbound/')) {
      const mode = body && typeof body === 'object' ? String(body.mode || '') : ''
      if (!mode) return fail('missing mode')
      const clashMode = modeS2C(mode)
      if (controlSocket) {
        const res = controlSync('POST', '/mode', { value: clashMode })
        if (res && res.ok) return replyJson({})
      }
      const r = clashSync('PATCH', '/configs', { mode: clashMode })
      if (r.status >= 200 && r.status < 300) return replyJson({})
      return fail('failed to switch outbound mode', 500)
    }
    if (method === 'GET' && pathname === '/v1/outbound/global') {
      const ps = proxiesObj(); const g = findGroupName(ps)
      return replyJson({ policy: g && ps[g] ? String(ps[g].now || '') : '' })
    }
    if (method === 'POST' && pathname === '/v1/outbound/global') {
      const policy = body && typeof body === 'object' ? String(body.policy || '') : ''
      if (!policy) return fail('missing policy')
      const ps = proxiesObj(); const g = findGroupName(ps)
      if (!g) return fail('no select group', 404)
      const r = clashSync('PUT', '/proxies/' + encodeURIComponent(g), { name: policy })
      if (r.status >= 200 && r.status < 300) return replyJson({})
      return fail('failed to set policy', 500)
    }
    if (method === 'GET' && pathname === '/v1/policies') {
      const ps = proxiesObj()
      if (!ps) return fail('controller unavailable', 503)
      const proxies: string[] = []; const groups: string[] = []
      for (const k of Object.keys(ps)) {
        if (ps[k] && Array.isArray(ps[k].all)) groups.push(k); else proxies.push(k)
      }
      return replyJson({ proxies, 'policy-groups': groups })
    }
    if (method === 'GET' && pathname === '/v1/policy_groups') {
      const ps = proxiesObj()
      if (!ps) return fail('controller unavailable', 503)
      const groups: any[] = []
      for (const k of Object.keys(ps)) {
        const v = ps[k]
        if (v && Array.isArray(v.all)) groups.push({ name: k, type: v.type || 'Selector', policies: v.all, selected: v.now || '' })
      }
      return replyJson({ groups, 'policy-groups': groups.map((g) => g.name) })
    }
    if (method === 'GET' && pathname === '/v1/policy_groups/select') {
      const g = String(qs.get('group_name') || qs.get('group') || '')
      if (!g) return fail('missing group_name')
      const r = clashSync('GET', '/proxies/' + encodeURIComponent(g))
      if (r.status >= 200 && r.status < 300 && r.json) return replyJson({ policy: String(r.json.now || '') })
      return fail('group not found', 404)
    }
    if (method === 'POST' && pathname === '/v1/policy_groups/select') {
      const group = body && typeof body === 'object' ? String(body.group_name || body.group || '') : ''
      const policy = body && typeof body === 'object' ? String(body.policy || '') : ''
      if (!group || !policy) return fail('missing group_name or policy')
      const r = clashSync('PUT', '/proxies/' + encodeURIComponent(group), { name: policy })
      if (r.status >= 200 && r.status < 300) return replyJson({})
      return fail('failed to set policy', 500)
    }
    if (method === 'POST' && pathname === '/v1/stop') {
      const res = controlSync('POST', '/off')
      if (res && res.ok) return replyJson({})
      return fail('failed to stop', 500)
    }
    if (method === 'GET' && pathname === '/v1/features') {
      return replyJson({ mitm: false, rewrite: false, 'enhanced-mode': false, 'http-capture': false, 'cellular-mode': false })
    }
    if (pathname.startsWith('/v1/')) return fail('unsupported endpoint: ' + pathname, 404)
    // 非 /v1 路径直接透传 Clash API，方便高级脚本复用
    if (method === 'GET') {
      const r = clashSync('GET', p)
      return cb(r.status || 502, r.text || '{}', r.json || {})
    }
    const r = clashSync(method, p, body)
    return cb(r.status || 502, r.text || '{}', r.json || {})
  }
  function networkInfo(): any {
    const out: any = { wifi: { ssid: '', bssid: '' }, v4: { primaryAddress: '', primaryInterface: '', primaryRouter: '' }, v6: { primaryAddress: '', primaryInterface: '' }, dns: [] }
    try {
      const ifs = osmod.networkInterfaces() || {}
      for (const name of Object.keys(ifs)) {
        for (const it of (ifs[name] || [])) {
          if (it.family === 'IPv4' && !it.internal && !out.v4.primaryAddress) { out.v4.primaryAddress = it.address; out.v4.primaryInterface = name }
          if (it.family === 'IPv6' && !it.internal && !String(it.address).startsWith('fe80') && !out.v6.primaryAddress) { out.v6.primaryAddress = it.address; out.v6.primaryInterface = name }
        }
      }
      try { out.dns = dnsmod.getServers() } catch { out.dns = [] }
      try {
        const r = cp.spawnSync('/sbin/route', ['-n', 'get', 'default'], { encoding: 'utf8', timeout: 800 })
        const m = String(r.stdout || '').match(/gateway:\s*([0-9a-fA-F:.]+)/)
        if (m) out.v4.primaryRouter = m[1]
      } catch { /* ignore */ }
    } catch { /* ignore */ }
    return out
  }

  sandbox.__geoip = safeHost((ip: unknown) => {
    const s = String(ip || '')
    const rec = mmdbLookup('GeoLite2-Country.mmdb', s) || mmdbLookup('country.mmdb', s)
    if (!rec) return null
    const code = (rec.country && rec.country.iso_code) || (rec.registered_country && rec.registered_country.iso_code) || null
    if (!code || code === 'PRIVATE') return null
    return String(code)
  })
  sandbox.__ipasn = safeHost((ip: unknown) => {
    const r = mmdbLookup('ASN.mmdb', String(ip || ''))
    return r && r.autonomous_system_number !== undefined ? Number(r.autonomous_system_number) : null
  })
  sandbox.__ipaso = safeHost((ip: unknown) => {
    const r = mmdbLookup('ASN.mmdb', String(ip || ''))
    return r && r.autonomous_system_organization ? String(r.autonomous_system_organization) : null
  })
  sandbox.__ungzip = safeHost((u8: any) => {
    try {
      let buf: Buffer
      if (Buffer.isBuffer(u8)) buf = u8
      else if (u8 instanceof Uint8Array) buf = Buffer.from(u8)
      else if (u8 && u8.buffer) buf = Buffer.from(new Uint8Array(u8.buffer))
      else return null
      const out = zlib.gunzipSync(buf)
      return out.toString('base64')
    } catch { return null }
  })
  sandbox.__networkInfo = safeHost(() => { try { return JSON.stringify(networkInfo()) } catch { return '{}' } })
  sandbox.__surgeApi = safeHost((method: unknown, p: unknown, bodyJson: unknown, cb: unknown) => {
    if (typeof cb !== 'function') return
    let body: any = null
    try { body = JSON.parse(String(bodyJson || 'null')) } catch { body = null }
    surgeApiHandle(String(method || 'GET').toUpperCase(), String(p || '/'), body, (status, text, json) => {
      try { (cb as any)(JSON.stringify(json !== null ? json : { error: text || ('HTTP ' + status) })) } catch { /* ignore */ }
    })
  })
  sandbox.__surgeSelectDetails = safeHost(() => {
    try {
      const r = clashSync('GET', '/proxies')
      const ps = r.status >= 200 && r.status < 300 && r.json ? (r.json.proxies || r.json) : null
      const groups: any = {}; const decisions: any = {}
      if (ps && typeof ps === 'object') {
        for (const k of Object.keys(ps)) {
          const v = ps[k]
          if (v && Array.isArray(v.all)) { groups[k] = v.all; decisions[k] = v.now || '' }
        }
      }
      return JSON.stringify({ groups, decisions })
    } catch { return '{"groups":{},"decisions":{}}' }
  })
  sandbox.__surgeSetPolicy = safeHost((group: unknown, policy: unknown) => {
    const g = String(group || ''); const pol = String(policy || '')
    if (!g || !pol) return false
    const r = clashSync('PUT', '/proxies/' + encodeURIComponent(g), { name: pol })
    return r.status >= 200 && r.status < 300
  })
  sandbox.__surgeSetMode = safeHost((mode: unknown) => {
    const m = String(mode || '')
    if (!m) return false
    if (controlSocket) {
      const res = controlSync('POST', '/mode', { value: m === 'global-proxy' ? 'global' : m })
      if (res && res.ok) return true
    }
    const r = clashSync('PATCH', '/configs', { mode: modeS2C(m) })
    return r.status >= 200 && r.status < 300
  })
  sandbox.__surgeRetest = safeHost((group: unknown, cb: unknown) => {
    if (typeof cb !== 'function') return
    pending++
    const done = (names: string[]) => {
      pending--
      try { (cb as any)(JSON.stringify({ availablePolicyNames: names })) } catch { /* ignore */ }
      setImmediate(maybeFinish)
    }
    const g = encodeURIComponent(String(group || ''))
    controllerHttp('GET', '/group/' + g + '/delay?timeout=5000&url=' + encodeURIComponent('http://www.gstatic.com/generate_204'), null, (_status, json) => {
      let names: string[] = []
      if (json && typeof json === 'object') {
        names = Object.keys(json).filter((k) => Number((json as any)[k]) > 0)
      }
      done(names)
    })
  })
  sandbox.__surgeLog = safeHost((content: unknown) => {
    if (typeof content === 'string') logs.push('logbook: ' + content.slice(0, 4000))
    return true
  })

  sandbox.__scheduleTimer = safeHost((fn: unknown, ms: unknown) => {
    if (typeof fn !== 'function') return 0
    const id = ++timerSeq
    const wait = Math.max(0, Math.min(60000, Number(ms) || 0))
    pending++
    const t = setTimeout(() => {
      if (!timers.delete(id)) return
      pending--
      try { (fn as any)() } catch (e: any) { if (!error) error = String(e && e.message || e) }
      setImmediate(maybeFinish)
    }, wait)
    timers.set(id, t)
    return id
  })
  sandbox.__clearTimer = safeHost((id: unknown) => {
    const n = Number(id)
    const t = timers.get(n)
    if (t) { clearTimeout(t); timers.delete(n); pending--; setImmediate(maybeFinish) }
  })

  const prelude = `
    (function () {
      var data = JSON.parse(globalThis.__ctxJson);
      delete globalThis.__ctxJson;
      for (var k in data) {
        if (Object.prototype.hasOwnProperty.call(data, k)) globalThis[k] = data[k];
      }
      var aux = {};
      try { aux = JSON.parse(globalThis.__auxJson || '{}') || {}; } catch (e) { aux = {}; }
      delete globalThis.__auxJson;
      var logFn = globalThis.__log; delete globalThis.__log;
      function fmt(v) {
        if (typeof v === 'string') return v;
        try { var s = JSON.stringify(v); return s === undefined ? String(v) : s; } catch (e) { return String(v); }
      }
      function emit(level) { return function () {
        var out = []; for (var i = 0; i < arguments.length; i++) out.push(fmt(arguments[i]));
        logFn(level, out.join(' ').slice(0, 4000));
      }; }
      globalThis.console = Object.freeze({ log: emit('log'), warn: emit('warn'), error: emit('error'), info: emit('info') });
      var doneFn = globalThis.__done; delete globalThis.__done;
      function normalizeDone(v) {
        if (!v || typeof v !== 'object') return v;
        var out = Object.assign({}, v);
        if (v.response && typeof v.response === 'object') {
          if (out.status === undefined && v.response.status !== undefined) out.status = v.response.status;
          if (out.statusCode === undefined && v.response.statusCode !== undefined) out.statusCode = v.response.statusCode;
          if (out.headers === undefined && v.response.headers !== undefined) out.headers = v.response.headers;
          if (out.body === undefined && v.response.body !== undefined) out.body = v.response.body;
        }
        if (v.request && typeof v.request === 'object') {
          if (out.url === undefined && v.request.url !== undefined) out.url = v.request.url;
          if (out.method === undefined && v.request.method !== undefined) out.method = v.request.method;
          if (out.headers === undefined && v.request.headers !== undefined) out.headers = v.request.headers;
          if (out.body === undefined && v.request.body !== undefined) out.body = v.request.body;
        }
        return out;
      }
      globalThis.$done = function (v) {
        if (v === undefined) { doneFn(''); return; }
        try { doneFn(JSON.stringify(normalizeDone(v))); } catch (e) { doneFn(''); }
      };
      var notifyFn = globalThis.__notify; delete globalThis.__notify;
      globalThis.$notify = function (title, subtitle, body) {
        try { notifyFn(JSON.stringify([String(title || ''), String(subtitle || ''), String(body || '')])); } catch (e) {}
      };
      globalThis.$notification = Object.freeze({
        post: function (title, subtitle, body, options) {
          try { notifyFn(JSON.stringify([String(title || ''), String(subtitle || ''), String(body || '')])); } catch (e) {}
          return true;
        }
      });
      var readFn = globalThis.__storeRead, writeFn = globalThis.__storeWrite, removeFn = globalThis.__storeRemove, keysFn = globalThis.__storeKeys;
      delete globalThis.__storeRead; delete globalThis.__storeWrite; delete globalThis.__storeRemove; delete globalThis.__storeKeys;
      globalThis.$persistentStore = Object.freeze({
        read: function (k) { return readFn(String(k)); },
        write: function (v, k) { return writeFn(String(v), String(k)); },
        remove: function (k) { return removeFn(String(k)); },
        keys: function () { try { return JSON.parse(keysFn()); } catch (e) { return []; } }
      });
      // Surge 风格 $prefs：与 $persistentStore 共用同一持久化 KV 后端
      globalThis.$prefs = Object.freeze({
        valueForKey: function (k) { return readFn(String(k)); },
        setValueForKey: function (v, k) { return writeFn(String(v), String(k)); },
        removeValueForKey: function (k) { return removeFn(String(k)); },
        allKeys: function () { try { return JSON.parse(keysFn()); } catch (e) { return []; } }
      });
      var atobFn = globalThis.__atob, btoaFn = globalThis.__btoa;
      delete globalThis.__atob; delete globalThis.__btoa;
      globalThis.atob = function (s) { var r = atobFn(String(s)); if (r === null) throw new Error('invalid base64'); return r; };
      globalThis.btoa = function (s) { var r = btoaFn(String(s)); if (r === null) throw new Error('invalid latin1'); return r; };
      var httpHost = globalThis.__httpRequest; delete globalThis.__httpRequest;
      function httpCall(method, opts, cb) {
        var payload = opts;
        if (typeof payload === 'string') payload = { url: payload };
        var meta = '{}';
        try { meta = JSON.stringify(payload || {}); } catch (e) { meta = '{}'; }
        var done = function (metaJson) {
          var m; try { m = JSON.parse(metaJson); } catch (e) { m = { error: 'bad response' }; }
          try {
            if (m.error) { if (typeof cb === 'function') cb(m.error, null, null); }
            else if (m.res) {
              var bodyOut = m.res.body;
              if (m.res.bodyBase64 !== undefined && m.res.bodyBase64 !== null) {
                var bin = atobFn(m.res.bodyBase64), arr = new Uint8Array(bin.length);
                for (var bi = 0; bi < bin.length; bi++) arr[bi] = bin.charCodeAt(bi) & 0xff;
                bodyOut = arr;
              }
              if (typeof cb === 'function') cb(null, { status: m.res.statusCode, statusCode: m.res.statusCode, headers: m.res.headers }, bodyOut);
            }
            else if (typeof cb === 'function') cb('empty response', null, null);
          } catch (e) { try { console.error(e && e.message || e); } catch (e2) {} }
        };
        try { httpHost(String(method || 'GET'), meta, done); }
        catch (e) { try { if (typeof cb === 'function') cb(String(e), null, null); } catch (e2) {} }
      }
      globalThis.$httpClient = Object.freeze({
        get: function (opts, cb) { httpCall('GET', opts, cb); },
        post: function (opts, cb) { httpCall('POST', opts, cb); },
        put: function (opts, cb) { httpCall('PUT', opts, cb); },
        delete: function (opts, cb) { httpCall('DELETE', opts, cb); },
        patch: function (opts, cb) { httpCall('PATCH', opts, cb); },
        head: function (opts, cb) { httpCall('HEAD', opts, cb); },
        options: function (opts, cb) { httpCall('OPTIONS', opts, cb); }
      });
      globalThis.$task = Object.freeze({
        fetch: function (opts) {
          return new Promise(function (resolve, reject) {
            httpCall((opts && opts.method) || 'GET', opts, function (err, res, body) {
              if (err) { reject({ error: String(err) }); return; }
              resolve({ statusCode: res.statusCode, status: res.status, headers: res.headers, body: body });
            });
          });
        }
      });
      var scheduleFn = globalThis.__scheduleTimer, clearFn = globalThis.__clearTimer;
      delete globalThis.__scheduleTimer; delete globalThis.__clearTimer;
      globalThis.setTimeout = function (fn, ms) { return scheduleFn(fn, ms); };
      globalThis.clearTimeout = function (id) { return clearFn(id); };
      // $argument：模块默认/用户填写值 ⊕ 脚本行内覆盖，纯字符串只读对象；无参为空对象
      globalThis.$argument = Object.freeze(Object.assign({}, aux.argument || {}));
      // $module：仅模块脚本可见；非模块脚本为 undefined，不携带其他模块参数
      if (aux.module && typeof aux.module === 'object') {
        globalThis.$module = Object.freeze({
          name: aux.module.name,
          desc: aux.module.desc,
          arguments: Object.freeze(Object.assign({}, aux.module.arguments || {})),
          scriptPath: aux.module.scriptPath
        });
      } else {
        globalThis.$module = undefined;
      }
      // $script：脚本名 / 类型 / 启动时间（Surge 规范：epoch 秒）/ 会话 ID
      var sm = aux.script || {};
      var scriptStart = typeof sm.startTime === 'number' ? sm.startTime : Math.floor(Date.now() / 1000);
      globalThis.$script = Object.freeze({
        name: sm.name || '', type: sm.type || '',
        startTime: scriptStart,
        startTimeEpoch: scriptStart,
        sessionID: sm.sessionID || '',
        binaryBodyMode: false
      });
      // $environment：保留既有 system/language，补 Surge 版本/设备字段、模块名、参数与调用方附加字段
      var envBase = {
        system: 'macOS', language: 'zh-CN',
        'surge-version': '5.0.0', 'surge-build': 'iMrocket-1.1', 'device-model': 'Mac'
      };
      var envExtra = aux.environment || {};
      globalThis.$environment = Object.freeze(Object.assign({}, envExtra, envBase));
      // $trigger：调用来源（脚本编辑器/按钮/事件/HTTP API 等）
      globalThis.$trigger = aux.trigger === undefined || aux.trigger === null ? undefined : String(aux.trigger);
      // $network：主网卡地址 / 网关 / DNS；WiFi SSID 需系统定位权限，未授权时留空
      var netObj = { wifi: { ssid: '', bssid: '' }, v4: { primaryAddress: '', primaryInterface: '', primaryRouter: '' }, v6: { primaryAddress: '', primaryInterface: '' }, dns: [] };
      try {
        var netHost = globalThis.__networkInfo; delete globalThis.__networkInfo;
        var parsedNet = JSON.parse(netHost());
        if (parsedNet && typeof parsedNet === 'object') netObj = Object.assign(netObj, parsedNet);
      } catch (e) {}
      globalThis.$network = Object.freeze(netObj);
      // $utils：geoip / ipasn / ipaso / ungzip（本地 GeoLite2 + ASN MMDB，不联网）
      var geoHost = globalThis.__geoip, asnHost = globalThis.__ipasn, asoHost = globalThis.__ipaso, ungzipHost = globalThis.__ungzip;
      delete globalThis.__geoip; delete globalThis.__ipasn; delete globalThis.__ipaso; delete globalThis.__ungzip;
      globalThis.$utils = Object.freeze({
        geoip: function (ip) { try { return geoHost(String(ip || '')); } catch (e) { return null; } },
        ipasn: function (ip) { try { return asnHost(String(ip || '')); } catch (e) { return null; } },
        ipaso: function (ip) { try { return asoHost(String(ip || '')); } catch (e) { return null; } },
        ungzip: function (data) {
          try {
            var b64 = ungzipHost(data);
            if (typeof b64 !== 'string') return null;
            var bin = atobFn(b64), arr = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i) & 0xff;
            return arr;
          } catch (e) { return null; }
        }
      });
      // $surge：策略组 / 出站模式 / 重测 / 日志（未实现能力诚实返回 false）
      var sDetails = globalThis.__surgeSelectDetails, sSetPolicy = globalThis.__surgeSetPolicy, sSetMode = globalThis.__surgeSetMode, sRetest = globalThis.__surgeRetest, sLog = globalThis.__surgeLog;
      delete globalThis.__surgeSelectDetails; delete globalThis.__surgeSetPolicy; delete globalThis.__surgeSetMode; delete globalThis.__surgeRetest; delete globalThis.__surgeLog;
      globalThis.$surge = Object.freeze({
        selectGroupDetails: function () { try { return JSON.parse(sDetails()); } catch (e) { return { groups: {}, decisions: {} }; } },
        setSelectGroupPolicy: function (group, policy) { try { return !!sSetPolicy(String(group || ''), String(policy || '')); } catch (e) { return false; } },
        retestGroup: function (group, cb) { try { sRetest(String(group || ''), function (json) { var o = { availablePolicyNames: [] }; try { o = JSON.parse(json); } catch (e) {} if (typeof cb === 'function') cb(o); }); } catch (e) {} },
        setOutboundMode: function (mode) { try { return !!sSetMode(String(mode || '')); } catch (e) { return false; } },
        setHTTPCaptureEnabled: function () { return false; },
        setRewriteEnabled: function () { return false; },
        setEnhancedModeEnabled: function () { return false; },
        setCellularModeEnabled: function () { return false; },
        logbook: function (content) { try { sLog(String(content || '')); } catch (e) {} return true; }
      });
      // $httpAPI：Surge 本地 HTTP API（/v1/outbound、/v1/policies、/v1/policy_groups/select、/v1/stop）
      var apiHost = globalThis.__surgeApi; delete globalThis.__surgeApi;
      globalThis.$httpAPI = function (method, path, body, callback) {
        var cb = typeof body === 'function' ? body : callback;
        var payload = typeof body === 'function' ? null : body;
        var mth = String(method || 'GET').toUpperCase();
        var pth = String(path || '/');
        if (mth === 'GET' && payload && typeof payload === 'object') {
          var pairs = [];
          for (var k in payload) if (Object.prototype.hasOwnProperty.call(payload, k)) pairs.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(payload[k])));
          if (pairs.length) pth += (pth.indexOf('?') >= 0 ? '&' : '?') + pairs.join('&');
          payload = null;
        }
        var meta = null;
        try { meta = payload === undefined ? null : payload; } catch (e) { meta = null; }
        return new Promise(function (resolve) {
          apiHost(mth, pth, JSON.stringify(meta), function (raw) {
            var r; try { r = JSON.parse(raw); } catch (e) { r = { error: 'bad response' }; }
            try { if (typeof cb === 'function') cb(r); } catch (e) {}
            resolve(r);
          });
        });
      };
    })();
  `
  try {
    const ctx = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } })
    vm.runInContext(prelude, ctx, { timeout: 1000 })
    const script = new vm.Script(code, { filename: 'shadowrocket-script.js' })
    script.runInContext(ctx, { timeout: timeoutMs })
  } catch (e: any) {
    const msg = String(e && e.message || e)
    error = /timed out/i.test(msg) ? '脚本执行超时（' + timeoutMs + 'ms）' : msg
  }
  evalDone = true
  if (finished) return
  if (error) { finish(); return }
  if (pending === 0) { finish(); return }
  const hard = setTimeout(() => { finish('脚本执行超时（' + timeoutMs + 'ms）') }, Math.max(50, timeoutMs - (Date.now() - started)))
  if (hard && typeof (hard as any).unref === 'function') (hard as any).unref()
}

/** 内核运行时由主进程写入，供 MITM 脚本的 $httpClient/$task.fetch 走本机 mixed 端口出网 */
let scriptProxyPort = 0
export function setScriptProxyPort(port: number): void {
  scriptProxyPort = Number.isInteger(port) && port > 0 && port < 65536 ? port : 0
}

/** Clash API 控制器端口/密钥：供脚本 $httpAPI / $surge 访问本机控制接口 */
let scriptControllerPort = 0
let scriptControllerSecret = ''
export function setScriptControllerAuth(port: number, secret = ''): void {
  scriptControllerPort = Number.isInteger(port) && port > 0 && port < 65536 ? port : 0
  scriptControllerSecret = String(secret || '')
}

/** iMrocket 本机 CLI 控制 Unix Socket：$surge.setOutboundMode 等跨内核控制走它 */
let scriptControlSocket = ''
export function setScriptControlSocket(sockPath: string): void {
  scriptControlSocket = String(sockPath || '')
}

/** 脚本定义上的模块信息/行内参数/脚本元信息，随包装选项透传进沙箱 */
function wrapperMeta(script: ScriptDef): Pick<ScriptRunOptions, 'module' | 'arguments' | 'scriptMeta'> {
  return {
    module: script.moduleMeta,
    arguments: script.arguments,
    scriptMeta: { name: script.name || '', type: script.type || '' }
  }
}

/** http-request 脚本：返回 { url?, headers?, body?, reject? } */
export function runHttpRequestScript(script: ScriptDef, req: { url: string; method: string; headers: Record<string, any>; body: string }, store?: any): ScriptRunResult {
  const $request = { url: req.url, method: req.method, headers: { ...req.headers }, body: req.body }
  return runScript(script.code, { $request }, { store, proxyPort: scriptProxyPort, ...wrapperMeta(script) })
}

/** http-response 脚本：返回 { status?, headers?, body? } */
export function runHttpResponseScript(script: ScriptDef, res: { status: number; headers: Record<string, any>; body: string }, store?: any): ScriptRunResult {
  const $response = { status: res.status, headers: { ...res.headers }, body: res.body }
  return runScript(script.code, { $response }, { store, proxyPort: scriptProxyPort, ...wrapperMeta(script) })
}

/** 异步版 http-request 脚本（MITM 使用，不阻塞主线程） */
export function runHttpRequestScriptAsync(script: ScriptDef, req: { url: string; method: string; headers: Record<string, any>; body: string }, store?: any): Promise<ScriptRunResult> {
  const $request = { url: req.url, method: req.method, headers: { ...req.headers }, body: req.body }
  return runScriptAsync(script.code, { $request }, { store, proxyPort: scriptProxyPort, ...wrapperMeta(script) })
}

/** 异步版 http-response 脚本 */
export function runHttpResponseScriptAsync(script: ScriptDef, res: { status: number; headers: Record<string, any>; body: string }, store?: any): Promise<ScriptRunResult> {
  const $response = { status: res.status, headers: { ...res.headers }, body: res.body }
  return runScriptAsync(script.code, { $response }, { store, proxyPort: scriptProxyPort, ...wrapperMeta(script) })
}

/** 异步版 rule 脚本 */
export function runRuleScriptAsync(script: ScriptDef, req: { url: string; method: string; headers: Record<string, any>; body: string }, store?: any): Promise<ScriptRunResult> {
  const $request = { url: req.url, method: req.method, headers: { ...req.headers }, body: req.body }
  return runScriptAsync(script.code, { $request }, { store, proxyPort: scriptProxyPort, ...wrapperMeta(script) })
}

/** 异步版 dns 脚本 */
export function runDnsScriptAsync(script: ScriptDef, domain: string, type = 'A', store?: any): Promise<ScriptRunResult> {
  return runScriptAsync(script.code, { $domain: domain, $dnsQuery: { domain, type } }, { store, proxyPort: scriptProxyPort, ...wrapperMeta(script) })
}

/** 异步版 event 脚本 */
export function runEventScriptAsync(script: ScriptDef, event: string, payload: Record<string, any> = {}, opts: { store?: any; onNotify?: (t: string, s: string, b: string) => void } = {}): Promise<ScriptRunResult> {
  return runScriptAsync(script.code, { $event: event, $payload: payload }, { store: opts.store, proxyPort: scriptProxyPort, onNotify: opts.onNotify, ...wrapperMeta(script) })
}

/** 判断 URL 是否命中脚本 pattern */
export function scriptMatches(script: ScriptDef, url: string): boolean {
  if (!script.enabled) return false
  if (!script.pattern) return true
  try { return new RegExp(script.pattern).test(url) } catch { return url.includes(script.pattern) }
}

// ================= cron 表达式（cron 类型脚本调度） =================
export interface CronSpec {
  minutes: Set<number>
  hours: Set<number>
  doms: Set<number>
  months: Set<number>
  dows: Set<number>
  domAny: boolean
  dowAny: boolean
}

function parseCronField(src: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>()
  for (const part of String(src).split(',')) {
    const p = part.trim()
    if (!p) return null
    const [range, stepRaw] = p.split('/')
    const step = stepRaw === undefined ? 1 : Number(stepRaw)
    if (!Number.isInteger(step) || step <= 0) return null
    let lo = min, hi = max
    if (range !== '*') {
      const m = range.match(/^(\d+)(?:-(\d+))?$/)
      if (!m) return null
      lo = Number(m[1]); hi = m[2] !== undefined ? Number(m[2]) : (stepRaw !== undefined ? max : lo)
      if (lo < min || hi > max || lo > hi) return null
    }
    for (let v = lo; v <= hi; v += step) out.add(v)
  }
  return out.size ? out : null
}

/** 解析 5 段 cron：分 时 日 月 周（周 0/7 都是周日），非法返回 null */
export function parseCron(expr: string): CronSpec | null {
  const fields = String(expr || '').trim().split(/\s+/)
  if (fields.length !== 5) return null
  const minutes = parseCronField(fields[0], 0, 59)
  const hours = parseCronField(fields[1], 0, 23)
  const doms = parseCronField(fields[2], 1, 31)
  const months = parseCronField(fields[3], 1, 12)
  const dowsRaw = parseCronField(fields[4], 0, 7)
  if (!minutes || !hours || !doms || !months || !dowsRaw) return null
  const dows = new Set<number>()
  for (const d of dowsRaw) dows.add(d === 7 ? 0 : d)
  return { minutes, hours, doms, months, dows, domAny: fields[2].trim() === '*', dowAny: fields[4].trim() === '*' }
}

/** 某个本地时间点是否命中 cron（日/周都有限定时按标准 cron 取 OR） */
export function cronMatches(expr: string, date: Date): boolean {
  const s = parseCron(expr)
  if (!s) return false
  if (!s.minutes.has(date.getMinutes()) || !s.hours.has(date.getHours())) return false
  if (!s.months.has(date.getMonth() + 1)) return false
  const domOk = s.doms.has(date.getDate())
  const dowOk = s.dows.has(date.getDay())
  if (!s.domAny && !s.dowAny) return domOk || dowOk
  return domOk && dowOk
}

/** 距离下一次命中的毫秒数（从下一分钟整开始找）；找不到或非法返回 -1 */
export function nextCronDelay(expr: string, now: Date = new Date(), maxDays = 370): number {
  if (!parseCron(expr)) return -1
  const t = new Date(now.getTime())
  t.setSeconds(0, 0)
  t.setMinutes(t.getMinutes() + 1)
  const limit = maxDays * 24 * 60
  for (let i = 0; i < limit; i++) {
    if (cronMatches(expr, t)) return Math.max(1, t.getTime() - now.getTime())
    t.setMinutes(t.getMinutes() + 1)
  }
  return -1
}

/** rule 类型脚本：在 MITM 请求阶段执行，可返回 reject / status / headers / body */
export function runRuleScript(script: ScriptDef, req: { url: string; method: string; headers: Record<string, any>; body: string }, store?: any): ScriptRunResult {
  const $request = { url: req.url, method: req.method, headers: { ...req.headers }, body: req.body }
  return runScript(script.code, { $request }, { store, proxyPort: scriptProxyPort, ...wrapperMeta(script) })
}

/** event 类型脚本：应用启动 / 内核就绪 / 网络变化等事件触发 */
export function runEventScript(script: ScriptDef, event: string, payload: Record<string, any> = {}, opts: { store?: any; onNotify?: (t: string, s: string, b: string) => void } = {}): ScriptRunResult {
  return runScript(script.code, { $event: event, $payload: payload }, { store: opts.store, proxyPort: scriptProxyPort, onNotify: opts.onNotify, ...wrapperMeta(script) })
}

/** dns 类型脚本：传入 $domain / $dnsQuery，脚本可 $done({address:'1.2.3.4'}) 或 {reject:true} */
export function runDnsScript(script: ScriptDef, domain: string, type = 'A', store?: any): ScriptRunResult {
  return runScript(script.code, { $domain: domain, $dnsQuery: { domain, type } }, { store, proxyPort: scriptProxyPort, ...wrapperMeta(script) })
}
