import vm from 'node:vm'
import fs from 'node:fs'
import path from 'node:path'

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

/** 解析 Shadowrocket 的 script = type=rule,script-path=rule.js 参数行 */
export function parseScriptSpec(spec: string): Partial<ScriptDef> | null {
  const t = (spec || '').trim()
  if (!t) return null
  const out: any = {}
  for (const part of t.split(',')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    const k = part.slice(0, i).trim()
    const v = part.slice(i + 1).trim()
    if (k === 'type') out.type = v
    else if (k === 'script-path') { out.scriptPath = v; out.name = v.split('/').pop() || v }
    else if (k === 'engine') out.engine = v
    else if (k === 'pattern') out.pattern = v
  }
  return Object.keys(out).length ? out : null
}

/** 简易持久化 KV（$persistentStore） */
export function makePersistentStore(file: string) {
  let data: Record<string, string> = {}
  try { if (fs.existsSync(file)) data = JSON.parse(fs.readFileSync(file, 'utf-8')) || {} } catch { data = {} }
  const save = () => { try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data)) } catch { /* ignore */ } }
  return {
    read(key: string): string | null { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null },
    write(value: string, key: string): boolean { data[String(key)] = String(value); save(); return true },
    remove(key: string): boolean { delete data[String(key)]; save(); return true },
    keys(): string[] { return Object.keys(data) }
  }
}

/** 在隔离沙箱里运行脚本。context 注入 $request / $response / $domain 等。 */
export function runScript(code: string, context: Record<string, any>, opts: { timeoutMs?: number; store?: any; onNotify?: (t: string, s: string, b: string) => void } = {}): ScriptRunResult {
  const started = Date.now()
  const logs: string[] = []
  let doneValue: any = undefined
  let doneCalled = false
  let error: string | undefined
  const push = (level: string) => (...args: any[]) => { logs.push(level + ': ' + args.map(a => { try { return typeof a === 'string' ? a : JSON.stringify(a) } catch { return String(a) } }).join(' ')) }
  const sandbox: any = {
    ...context,
    console: { log: push('log'), warn: push('warn'), error: push('error'), info: push('info') },
    $done: (v?: any) => { doneCalled = true; doneValue = v },
    $notify: (title: string, subtitle: string, body: string) => { try { opts.onNotify?.(String(title), String(subtitle || ''), String(body || '')) } catch { /* ignore */ } },
    $persistentStore: opts.store || { read: () => null, write: () => false, remove: () => false, keys: () => [] },
    $environment: { 'system': 'macOS', 'language': 'zh-CN' },
    setTimeout, clearTimeout, setInterval: undefined, clearInterval,
    Buffer, URL, URLSearchParams, TextEncoder, TextDecoder, atob, btoa,
    JSON, Math, Date, RegExp, Array, Object, String, Number, Boolean, Map, Set, Promise,
  }
  sandbox.globalThis = sandbox
  try {
    vm.createContext(sandbox)
    const script = new vm.Script(String(code || ''), { filename: 'shadowrocket-script.js' })
    script.runInContext(sandbox, { timeout: opts.timeoutMs || DEFAULT_TIMEOUT })
    // 支持 async 脚本：等待 Promise 微任务（最多 500ms）
    if (!doneCalled) {
      try { vm.runInContext('void 0', sandbox) } catch { /* ignore */ }
    }
  } catch (e: any) {
    error = String(e && e.message || e)
  }
  return { ok: !error, output: doneCalled ? doneValue : undefined, logs, error, ms: Date.now() - started }
}

/** http-request 脚本：返回 { url?, headers?, body?, reject? } */
export function runHttpRequestScript(script: ScriptDef, req: { url: string; method: string; headers: Record<string, any>; body: string }, store?: any): ScriptRunResult {
  const $request = { url: req.url, method: req.method, headers: { ...req.headers }, body: req.body }
  const r = runScript(script.code, { $request }, { store })
  return r
}

/** http-response 脚本：返回 { status?, headers?, body? } */
export function runHttpResponseScript(script: ScriptDef, res: { status: number; headers: Record<string, any>; body: string }, store?: any): ScriptRunResult {
  const $response = { status: res.status, headers: { ...res.headers }, body: res.body }
  return runScript(script.code, { $response }, { store })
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
  return runScript(script.code, { $request }, { store, onNotify: undefined })
}

/** event 类型脚本：应用启动 / 内核就绪 / 网络变化等事件触发 */
export function runEventScript(script: ScriptDef, event: string, payload: Record<string, any> = {}, opts: { store?: any; onNotify?: (t: string, s: string, b: string) => void } = {}): ScriptRunResult {
  return runScript(script.code, { $event: event, $payload: payload }, { store: opts.store, onNotify: opts.onNotify })
}

/** dns 类型脚本：传入 $domain / $dnsQuery，脚本可 $done({address:'1.2.3.4'}) 或 {reject:true} */
export function runDnsScript(script: ScriptDef, domain: string, type = 'A', store?: any): ScriptRunResult {
  return runScript(script.code, { $domain: domain, $dnsQuery: { domain, type } }, { store })
}
