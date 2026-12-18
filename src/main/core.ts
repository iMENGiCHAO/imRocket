import { spawn, ChildProcess } from 'node:child_process'
import { app } from 'electron'
import path from 'node:path'
import http from 'node:http'
import fs from 'node:fs'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { notify } from './notify'

let controllerPortValue = 9090
/** 设置控制器端口（来自 settings.controllerPort；多实例/端口冲突时可改） */
export function setControllerPort(port: number): void {
  const n = Number(port)
  controllerPortValue = Number.isFinite(n) && n >= 1024 && n <= 65535 ? Math.round(n) : 9090
}
export function getControllerPort(): number { return controllerPortValue }
export const mixedPort = 7897

let child: ChildProcess | null = null
let intentionalStop = false
let coreExitHook: (() => void) | null = null
export function setCoreExitHook(fn: () => void): void { coreExitHook = fn }
// 崩溃专用钩子：只在「非主动停止且退出码非 0」时触发（不变量 I3）
// 与 coreExitHook 区分：主动 stopCore / stopCoreElevated 不触发，避免热重载误关系统代理
let coreCrashHook: (() => void | Promise<void>) | null = null
export function setCoreCrashHook(fn: () => void | Promise<void>): void { coreCrashHook = fn }

export const coreState = {
  running: false,
  pid: 0,
  startedAt: 0,
  lastExit: null as number | null,
  lastError: '',
  version: '',
  logs: [] as string[]
}

export function coreBin(): string {
  if (app.isPackaged) {
    const p = path.join(process.resourcesPath, 'bin', 'mihomo')
    if (fs.existsSync(p)) return p
  }
  return path.join(app.getAppPath(), 'resources', 'bin', 'mihomo')
}

export function coreHome(): string {
  return app.getPath('userData')
}

/** 应用内置的 geo 数据库目录（打包后在 Resources/geo，开发态在 resources/geo） */
export function geoBundledDir(): string {
  if (app.isPackaged) {
    const p = path.join(process.resourcesPath, 'geo')
    if (fs.existsSync(p)) return p
  }
  return path.join(app.getAppPath(), 'resources', 'geo')
}

/**
 * 把内置 geo 数据库部署到内核工作目录（IP-ASN 需要 ASN.mmdb，GEOIP/GEOSITE 需要 country.mmdb / geosite.dat）。
 * 缺失或大小不一致时覆盖；失败不抛错（不影响其余功能）。
 */
export function ensureGeoData(): void {
  const home = coreHome()
  for (const name of ['ASN.mmdb', 'country.mmdb', 'geosite.dat']) {
    try {
      const src = path.join(geoBundledDir(), name)
      const dst = path.join(home, name)
      if (!fs.existsSync(src)) continue
      // 已有非空文件不覆盖；ASN.mmdb 若与内置大小不一致（典型是内核下载中断留下的残缺文件）则用内置覆盖
      if (fs.existsSync(dst) && fs.statSync(dst).size > 0 && !(name === 'ASN.mmdb' && fs.statSync(dst).size !== fs.statSync(src).size)) continue
      fs.mkdirSync(home, { recursive: true })
      fs.copyFileSync(src, dst)
    } catch { /* 尽力而为 */ }
  }
}

export function configPath(): string {
  return path.join(coreHome(), 'config.yaml')
}

function pushLog(line: string): void {
  coreState.logs.push(line)
  if (coreState.logs.length > 500) coreState.logs.shift()
}

export function apiGet(p: string, timeout = 4000): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: getControllerPort(), path: p, timeout }, (res) => {
      let buf = ''
      res.on('data', (c) => (buf += c))
      res.on('end', () => {
        try { resolve(JSON.parse(buf)) } catch { resolve(buf) }
      })
    })
    req.on('timeout', () => { req.destroy(); reject(new Error('api timeout')) })
    req.on('error', reject)
  })
}

export function apiRequest(method: string, p: string, body?: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body)
    const req = http.request(
      { host: '127.0.0.1', port: getControllerPort(), path: p, method, timeout: 6000, headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} },
      (res) => {
        let buf = ''
        res.on('data', (c) => (buf += c))
        res.on('end', () => {
          try { resolve(buf ? JSON.parse(buf) : null) } catch { resolve(buf) }
        })
      }
    )
    req.on('timeout', () => { req.destroy(); reject(new Error('api timeout')) })
    req.on('error', reject)
    if (data) req.write(data)
    req.end()
  })
}

export function apiRequestRaw(method: string, p: string, body: string, contentType: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: getControllerPort(), path: p, method, timeout: 10000, headers: { 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(body) } },
      (res) => {
        let buf = ''
        res.on('data', (c) => { (buf) += c })
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 400) { reject(new Error('HTTP ' + res.statusCode + ' ' + buf.slice(0, 120))); return }
          try { resolve(buf ? JSON.parse(buf) : null) } catch { resolve(buf) }
        })
      }
    )
    req.on('timeout', () => { req.destroy(); reject(new Error('api timeout')) })
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

/**
 * 热重载配置：不重启内核进程，因此不需要管理员授权，也不会断开 utun。
 * mihomo 的 PUT /configs 接受 JSON 信封 {path}（从磁盘重载）或 {payload}（从字符串）。
 * 这里用 path：配置文件已由 writeConfig 落盘，让内核自己读，避免重复传输。
 */
export async function reloadConfig(): Promise<void> {
  await apiRequestRaw('PUT', '/configs?force=true', JSON.stringify({ path: configPath() }), 'application/json')
}
function waitReady(ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const tick = (): void => {
      apiGet('/version', 1200)
        .then((v) => resolve(!!v))
        .catch(() => {
          if (Date.now() - t0 > ms) resolve(false)
          else setTimeout(tick, 400)
        })
    }
    tick()
  })
}

export async function startCore(): Promise<void> {
  if (child) return
  const bin = coreBin()
  if (!fs.existsSync(bin)) throw new Error('内核二进制不存在: ' + bin)
  if (!fs.existsSync(configPath())) throw new Error('配置不存在: ' + configPath())
  const cfgErr = validateConfig()
  if (cfgErr) {
    coreState.lastError = '配置校验失败：' + cfgErr
    throw new Error(coreState.lastError)
  }
  intentionalStop = false
  const proc = spawn(bin, ['-d', coreHome(), '-f', configPath()], { stdio: ['ignore', 'pipe', 'pipe'] })
  child = proc
  coreState.pid = proc.pid ?? 0
  proc.stdout?.on('data', (d) => String(d).split('\n').filter(Boolean).forEach(pushLog))
  proc.stderr?.on('data', (d) => String(d).split('\n').filter(Boolean).forEach(pushLog))
  proc.on('exit', (code) => {
    // 旧进程在 stopCore 之后才退出时（子进程退出事件异步到达），不能影响已经启动的新内核
    if (child !== proc) return
    pushLog('[core] exited code=' + code)
    coreState.running = false
    coreState.pid = 0
    try { coreExitHook && coreExitHook() } catch { /* hook 失败不影响退出处理 */ }
    coreState.lastExit = code === null ? null : code
    child = null
    if (!intentionalStop && code !== 0) {
      // 不变量 I3：内核崩溃后系统代理必须恢复（先关掉指向死端口的代理，重启成功后自动恢复）
      try { coreCrashHook && coreCrashHook() } catch { /* 崩溃钩子失败不影响自动重连 */ }
      try { notify('梦火箭内核异常退出', '退出码 ' + code + '，2 秒后自动重连', true) } catch { /* 通知失败不影响重连 */ }
      setTimeout(() => { startCore().catch((e) => { coreState.lastError = String(e) }) }, 2000)
    }
  })
  const ok = await waitReady(30000)
  if (!ok) {
    coreState.lastError = '内核启动超时: ' + coreState.logs.slice(-3).join(' | ')
    // 启动失败必须释放半死进程，否则后续重试会被 child 非空直接挡回
    if (child === proc) {
      try { proc.kill('SIGKILL') } catch { /* 已退出 */ }
      child = null
    }
    coreState.running = false
    coreState.pid = 0
    throw new Error(coreState.lastError)
  }
  coreState.running = true
  coreState.startedAt = Date.now()
  coreState.lastError = ''
  try { const v = await apiGet('/version', 1500); coreState.version = (v && v.version) || '' } catch { /* 版本号读不到不影响运行 */ }
}

export async function stopCore(): Promise<void> {
  intentionalStop = true
  const proc = child
  child = null
  coreState.running = false
  coreState.pid = 0
  if (proc && proc.exitCode === null) {
    // 等旧进程真正退出，避免紧接着 startCore 时旧进程还占着端口/在退出回调里误伤新进程
    await new Promise<void>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null
      const done = (): void => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        resolve()
      }
      proc.once('exit', done)
      timer = setTimeout(() => {
        try { if (proc.exitCode === null) proc.kill('SIGKILL') } catch { /* 已退出 */ }
        done()
      }, 1200)
      try { proc.kill('SIGTERM') } catch { done() }
    })
  }
  try { coreExitHook && coreExitHook() } catch { /* hook 失败不影响停止 */ }
}


/**
 * 把 macOS 提权（osascript）返回的原始错误翻译成用户看得懂的中文原因。
 *
 * 保留原始信息：未知错误一律带上原文，不吞原因（大爷要「真实原因」）。
 */
export function describeAdminAuthError(raw: unknown): string {
  const s = String(raw ?? '').trim()
  if (!s) return '未知的管理员授权错误'
  const lower = s.toLowerCase()
  if (lower.includes('user canceled') || s.includes('(-128)') || lower.includes('-128')) {
    return '已取消管理员授权（未输入 Mac 密码）'
  }
  if (lower.includes('not allowed to do a shell script') || lower.includes('not authorized') || lower.includes('not permitted')) {
    return '系统未允许本应用执行提权操作。请到「系统设置 → 隐私与安全性」中允许梦火箭后再试。'
  }
  if (lower.includes('user timeout') || lower.includes('timed out') || lower.includes('timeout')) {
    return '等待管理员授权超时（120 秒内未响应），请重试'
  }
  if (lower.includes('authorization') || lower.includes('privilege')) {
    return '管理员授权失败：' + s
  }
  return '管理员授权失败：' + s
}
function osaRun(script: string): Promise<string> {
  pushLog('[auth] 请求管理员授权: ' + script.slice(0, 90))
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/osascript', ['-e', script], { timeout: 120000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(describeAdminAuthError((stderr || err.message).trim())))
      else resolve(String(stdout).trim())
    })
  })
}

function shQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'"
}

/** launchd 作业标签：提权内核由 launchd 托管，进程不会随 osascript 的 shell 一起被杀 */
export const ELEVATED_LABEL = 'com.xiaohuojian.core'

/**
/** 以管理员权限启动内核（TUN 模式需要 root 才能创建 utun 设备与路由）
 *
 * 为什么要用 launchctl submit 而不是 nohup &：
 * `do shell script` 会在命令结束时终止它启动的所有子进程 —— nohup 也拦不住（终端不是 TTY，
 * nohup 只能打印「can't detach from console」）。结果是内核起来就被连带杀掉，表现为
 * 「TUN 启动失败」且每次重试都再弹一次密码框。
 * 交给 launchd 托管后，进程由系统管理，生命周期与这个 shell 完全解耦。
 */
export async function startCoreElevated(): Promise<void> {
  if (child) return
  const bin = coreBin()
  if (!fs.existsSync(bin)) throw new Error('内核二进制不存在: ' + bin)
  if (!fs.existsSync(configPath())) throw new Error('配置不存在: ' + configPath())
  intentionalStop = false
  // 先清掉可能残留的同名作业，避免重复启动
  try { execFileSync('/bin/launchctl', ['remove', ELEVATED_LABEL], { stdio: 'ignore' }) } catch { /* 没有残留作业 */ }
  const cmd = 'launchctl submit -l ' + ELEVATED_LABEL + ' -- ' + shQuote(bin) + ' -d ' + shQuote(coreHome()) + ' -f ' + shQuote(configPath())
  await osaRun('do shell script ' + JSON.stringify(cmd) + ' with administrator privileges')
  // PID 从 ps 读（任何用户都能看，不需要再提权一次）
  coreState.pid = await findCorePid(bin)
  const ok = await waitReady(30000)
  if (!ok) {
    coreState.lastError = 'TUN 内核启动超时（可能缺少管理员授权）'
    // 起不来就把作业撤掉，别留一个反复重启的僵尸
    try { await osaRun('do shell script "launchctl remove ' + ELEVATED_LABEL + '" with administrator privileges') } catch { /* ignore */ }
    throw new Error(coreState.lastError)
  }
  coreState.running = true
  coreState.startedAt = Date.now()
  coreState.lastError = ''
  try { const v = await apiGet('/version', 1500); coreState.version = (v && v.version) || '' } catch { /* 版本号读不到不影响运行 */ }
}

/** 从进程表里找内核 PID（不需要提权） */
function findCorePid(bin: string): number {
  try {
    const out = execFileSync('/bin/ps', ['-Ao', 'pid=,command='], { encoding: 'utf-8' })
    const hit = out.split('\n').map(l => l.trim()).find(l => l.includes(bin))
    if (!hit) return 0
    return Number(hit.split(/\s+/)[0]) || 0
  } catch { return 0 }
}

/**
/** 热改 TUN 开关（mihomo PATCH /configs）。
 * 已经在以 root 运行的核心里切换时用它 —— 不用重启、不用重新授权、不断网。
 */
export async function setTunLive(enable: boolean, stack?: string): Promise<boolean> {
  const body: Record<string, unknown> = { tun: { enable, ...(stack ? { stack } : {}) } }
  try {
    await apiRequest('PATCH', '/configs', body)
    return true
  } catch { return false }
}

export async function stopCoreElevated(): Promise<void> {
  // 只有提权启动的内核才需要处理。普通内核由 stopCore() 处理，
  // 否则每次普通重启（例如更新订阅）都会弹管理员授权框——实测痛点。
  if (!isElevatedRunning()) return
  intentionalStop = true
  // 先尝试不加密码地撤掉 launchd 作业（同一用户建立的作业可以直接撤）
  try { execFileSync('/bin/launchctl', ['remove', ELEVATED_LABEL], { stdio: 'ignore' }) } catch { /* 撤不掉就退到提权 kill */ }
  const pid = coreState.pid
  if (pid > 0 && isPidAlive(pid)) {
    try { await osaRun('do shell script "kill -TERM ' + pid + '" with administrator privileges') } catch { /* 可能已退出 */ }
  }
  coreState.running = false
  coreState.pid = 0
  child = null
}

/** 进程是否还活着 */
function isPidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

export function isElevatedRunning(): boolean {
  return coreState.running && !child
}


/** 解析 mihomo -t 的输出文本（§1 硬纪律：失败时可能仍返回 exit 0，必须以文本为准） */
export function parseConfigTestOutput(output: string, exitCode: number | null): string | null {
  const out = String(output || '')
  const ok = /test is successful/i.test(out) && !/test failed/i.test(out)
  if (ok) return null
  const lines = out.split('\n').map((l) => l.trim()).filter(Boolean)
  // 优先取 mihomo 的 level=error msg="..."（最精确的原因）
  const msgLines = lines
    .map((l) => l.match(/msg="([^"]+)"/))
    .filter((m): m is RegExpMatchArray => !!m && /error|unsupported|invalid|unknown|failed/i.test(m[1]))
    .map((m) => m[1].trim())
  if (msgLines.length) return msgLines[msgLines.length - 1].slice(0, 500)
  // 其次取普通 error 行（排除 "configuration file ... test failed" 这种总结行）
  const errLines = lines.filter((l) => /error|invalid|unsupported|unknown/i.test(l) && !/test failed/i.test(l))
  if (errLines.length) return errLines[errLines.length - 1].slice(0, 500)
  const tail = out.trim().slice(-300)
  return (tail || '配置校验失败') + (exitCode !== 0 && exitCode !== null ? ` (exit=${exitCode})` : '')
}

function runMihomoTest(cfgFile: string): string | null {
  const bin = coreBin()
  if (!fs.existsSync(bin)) return '内核二进制不存在'
  const r = spawnSync(bin, ['-t', '-d', coreHome(), '-f', cfgFile], { timeout: 60000, encoding: 'utf-8' })
  if (r.error) return '无法执行 mihomo -t：' + String(r.error.message || r.error)
  // stdout/stderr 都要看：mihomo 把 "test failed" 打在 stderr、错误日志也可能分开
  const out = String(r.stdout || '') + '\n' + String(r.stderr || '')
  return parseConfigTestOutput(out, r.status)
}

/** 对给定配置文本跑 mihomo -t 预校验；返回 null 表示可启动，否则返回错误文本 */
export function validateConfigText(text: string): string | null {
  const tmp = path.join(app.getPath('temp'), 'xhj-validate-' + process.pid + '-' + Date.now() + '.yaml')
  try {
    fs.writeFileSync(tmp, String(text || ''), 'utf-8')
    return runMihomoTest(tmp)
  } catch (e: any) {
    return '配置预校验异常：' + String(e && e.message || e)
  } finally {
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
  }
}

/** 用 mihomo -t 校验已生成配置，返回 null 表示可启动，否则返回错误文本 */
export function validateConfig(): string | null {
  const bin = coreBin()
  if (!fs.existsSync(bin)) return '内核二进制不存在'
  return runMihomoTest(configPath())
}
