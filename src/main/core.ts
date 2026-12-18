import { spawn, ChildProcess } from 'node:child_process'
import { app } from 'electron'
import path from 'node:path'
import http from 'node:http'
import fs from 'node:fs'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import net from 'node:net'
import { notify } from './notify'
import { assertTunSafe } from './tun-guard'

let controllerPortValue = 9090
let mixedPortValue = 7897
/** 设置控制器端口（来自 settings.controllerPort；多实例/端口冲突时可改） */
export function setControllerPort(port: number): void {
  const n = Number(port)
  controllerPortValue = Number.isFinite(n) && n >= 1024 && n <= 65535 ? Math.round(n) : 9090
}
/** 设置混合代理端口（来自 settings.mixedPort），启动前做端口冲突探测用 */
export function setMixedPort(port: number): void {
  const n = Number(port)
  mixedPortValue = Number.isFinite(n) && n >= 1024 && n <= 65535 ? Math.round(n) : 7897
}
export function getControllerPort(): number { return controllerPortValue }
export const mixedPort = 7897

let child: ChildProcess | null = null
let intentionalStop = false
let restartTimer: ReturnType<typeof setTimeout> | null = null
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
  // 双架构：优先当前 CPU 架构的独立内核（也承载内核自更新），再退回通用文件。
  // 这样 universal 包里 x64 / arm64 各跑各的二进制，内核在线升级也不会破坏另一种架构。
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  const names = ['mihomo-' + arch, 'mihomo']
  if (app.isPackaged) {
    for (const name of names) {
      const p = path.join(process.resourcesPath, 'bin', name)
      if (fs.existsSync(p)) return p
    }
  }
  for (const name of names) {
    const p = path.join(app.getAppPath(), 'resources', 'bin', name)
    if (fs.existsSync(p)) return p
  }
  return path.join(app.getAppPath(), 'resources', 'bin', 'mihomo-' + arch)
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

/** 提权内核的停止信号文件：普通用户可写，root 包装器只读检查，用于免管理员授权停止 TUN 内核 */
export function stopFlagPath(): string {
  return path.join(coreHome(), 'core.stop')
}

/** 提权内核的 PID 文件（包装器以 root 写入，普通用户可读） */
export function elevatedPidPath(): string {
  return path.join(coreHome(), 'core-elevated.pid')
}

/** 提权内核日志（root 内核 stdout/stderr 重定向到这里，启动失败时可直接看到 mihomo 原始报错） */
export function elevatedLogPath(): string {
  return path.join(coreHome(), 'core-elevated.log')
}

export function readElevatedLogTail(max = 360): string {
  try {
    const text = fs.readFileSync(elevatedLogPath(), 'utf-8').trim()
    if (!text) return ''
    const line = text.split('\n').filter(Boolean).slice(-6).join(' | ')
    return line.slice(-max)
  } catch { return '' }
}

let elevatedStarted = false
/** 已经发射过提权 launchd 作业（即使还没等到内核就绪），失败/回滚时也必须能收掉它 */
let elevatedJobSubmitted = false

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
function waitReady(ms: number, alive?: () => boolean, abortIf?: () => boolean): Promise<boolean> {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const tick = (): void => {
      if (alive && !alive()) { resolve(false); return }
      if (abortIf && abortIf()) { resolve(false); return }
      apiGet('/version', 1200)
        .then((v) => resolve(!!v && (!alive || alive())))
        .catch(() => {
          if (abortIf && abortIf()) { resolve(false); return }
          if (Date.now() - t0 > ms) resolve(false)
          else setTimeout(tick, 400)
        })
    }
    tick()
  })
}

/** 探测本机端口是否已有监听（只看 127.0.0.1，不修改任何网络配置） */
function portListening(port: number): Promise<boolean> {
  if (!Number.isFinite(port) || port <= 0 || port > 65535) return Promise.resolve(false)
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port })
    let settled = false
    const done = (v: boolean): void => {
      if (settled) return
      settled = true
      sock.destroy()
      resolve(v)
    }
    sock.setTimeout(500, () => done(false))
    sock.once('connect', () => done(true))
    sock.once('error', () => done(false))
  })
}

/** 本项目可能使用过的用户数据目录（品牌更名/旧版残留内核仍可能占用端口） */
function ownedCoreHomeDirs(): string[] {
  const cur = coreHome()
  const dirs = [cur]
  const own = path.basename(cur)
  // 只有正式品牌目录才把旧品牌目录算作自己的遗留内核；隔离测试/开发实例只匹配自己的 userData
  if (own === '梦火箭' || own === 'imrocket' || own === 'xiaohuojian') {
    let base = ''
    try { base = app.getPath('appData') } catch { /* 忽略 */ }
    if (base) for (const n of ['梦火箭', 'xiaohuojian', 'imrocket', '梦小火箭']) dirs.push(path.join(base, n))
  }
  return Array.from(new Set(dirs.filter(Boolean)))
}

interface StaleCoreProc { pid: number; uid: number; cmd: string }

/** 找到本应用遗留的 mihomo 进程（只认 mihomo 且 -d 指向本项目用户数据目录，避免误伤其他代理软件） */
function findStaleCoreProcesses(): Promise<StaleCoreProc[]> {
  return new Promise((resolve) => {
    execFile('/bin/ps', ['-axo', 'pid=,uid=,command='], { encoding: 'utf-8', maxBuffer: 4 * 1024 * 1024 }, (err, out) => {
      if (err) { resolve([]); return }
      const homes = ownedCoreHomeDirs()
      const mePid = process.pid
      const list: StaleCoreProc[] = []
      for (const raw of String(out || '').split('\n')) {
        const m = raw.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)
        if (!m) continue
        const pid = Number(m[1])
        const uid = Number(m[2])
        const cmd = m[3]
        if (!pid || pid === mePid || pid === coreState.pid || (child && pid === child.pid)) continue
        if (!/(^|\/)mihomo(\s|$)/.test(cmd)) continue
        const homeHit = homes.some((h) => cmd.includes('-d ' + h) || cmd.includes('-d "' + h) || cmd.includes("-d '" + h))
        if (!homeHit) continue
        list.push({ pid, uid, cmd })
      }
      resolve(list)
    })
  })
}

function waitPidsGone(pids: number[], timeoutMs = 1500): Promise<boolean> {
  if (!pids.length) return Promise.resolve(true)
  return new Promise((resolve) => {
    const t0 = Date.now()
    const check = (): void => {
      if (pids.every((pid) => !isPidAlive(pid))) { resolve(true); return }
      if (Date.now() - t0 >= timeoutMs) { resolve(false); return }
      setTimeout(check, 120)
    }
    check()
  })
}

/** 清理本应用遗留内核：同用户进程直接结束；旧版以管理员身份运行的内核才请求一次管理员授权。
 * deferRoot=true 时只返回 root 进程 PID，由调用方合并进同一次管理员授权命令里清理（避免连弹两次密码框）。 */
async function reclaimStaleCores(stale: StaleCoreProc[], deferRoot = false): Promise<number[]> {
  const sameUser = stale.filter((p) => p.uid !== 0)
  if (sameUser.length) {
    pushLog('[core] 清理同用户遗留内核 PID: ' + sameUser.map((p) => p.pid).join(' '))
    for (const p of sameUser) { try { process.kill(p.pid, 'SIGTERM') } catch { /* 已退出 */ } }
    if (!(await waitPidsGone(sameUser.map((p) => p.pid), 900))) {
      for (const p of sameUser) { try { process.kill(p.pid, 'SIGKILL') } catch { /* 已退出 */ } }
      await waitPidsGone(sameUser.map((p) => p.pid), 1000)
    }
  }
  const rootLeft = (await findStaleCoreProcesses()).filter((p) => p.uid === 0)
  if (!rootLeft.length) return []
  const rootPids = rootLeft.map((p) => p.pid)
  if (deferRoot) return rootPids
  const pids = rootPids.join(' ')
  pushLog('[core] 检测到管理员权限遗留内核 PID ' + pids + '，请求管理员权限清理')
  try {
    // launchctl 作业可能托管旧版提权内核；一并撤掉以防再次拉起
    const cmd = 'launchctl remove ' + ELEVATED_LABEL + ' >/dev/null 2>&1 || true; kill -TERM ' + pids + ' >/dev/null 2>&1 || true; sleep 0.3; kill -KILL ' + pids + ' >/dev/null 2>&1 || true'
    await osaRun('do shell script ' + JSON.stringify(cmd) + ' with administrator privileges')
    await waitPidsGone(rootLeft.map((p) => p.pid), 1800)
  } catch (e: any) {
    const msg = '检测到旧版内核仍在后台运行（PID ' + pids + '），清理失败：' + String((e && e.message) || e)
    coreState.lastError = msg
    throw new Error(msg)
  }
  if ((await findStaleCoreProcesses()).length) {
    const msg = '旧版内核未能完全退出（PID ' + pids + '），仍占用端口，请重启电脑后再试'
    coreState.lastError = msg
    throw new Error(msg)
  }
  return []
}

/**
 * 启动前端口自检：若控制/代理端口被本应用遗留内核占用，先尝试清理；被其他程序占用时给出明确错误，
 * 避免新内核绑定失败却因为旧服务仍在响应而被误判为启动成功。
 */
async function preflightCorePorts(opts?: { deferRootKill?: boolean }): Promise<number[]> {
  const ports = Array.from(new Set([getControllerPort(), mixedPortValue]))
  const busyOf = async (): Promise<number[]> => {
    const busy: number[] = []
    for (const p of ports) if (await portListening(p)) busy.push(p)
    return busy
  }
  let busy = await busyOf()
  if (!busy.length) return []
  // 先给本应用上一代提权包装器一个免授权退出的机会（写 stop 文件并短暂等待），
  // 避免应用异常退出后重启时把它当“外部遗留 root 内核”再弹一次管理员密码框。
  try { fs.writeFileSync(stopFlagPath(), String(Date.now())) } catch { /* 忽略 */ }
  // 包装器轮询 stop 文件最多 0.3s + 收尾最多 0.6s：轮询等待端口释放，避免误判成“端口被占用”
  const graceEnd = Date.now() + 1600
  while (busy.length && Date.now() < graceEnd) {
    await new Promise((r) => setTimeout(r, 120))
    busy = await busyOf()
  }
  if (!busy.length) return []
  const stale = await findStaleCoreProcesses()
  let deferredRoot: number[] = []
  if (stale.length) {
    deferredRoot = await reclaimStaleCores(stale, !!opts?.deferRootKill)
    busy = await busyOf()
  }
  if (busy.length && !(opts?.deferRootKill && deferredRoot.length)) {
    const detail = busy.map((p) => (p === getControllerPort() ? '控制端口 ' + p : '代理端口 ' + p)).join('、')
    const msg = '端口被占用：' + detail + ' 已被其他程序占用。请关闭占用端口的程序，或在「设置」中更换端口后重试'
    coreState.lastError = msg
    throw new Error(msg)
  }
  return deferredRoot
}

export async function startCore(): Promise<void> {
  return doStartCore(true)
}

async function doStartCore(allowRetry: boolean): Promise<void> {
  if (child) return
  const bin = coreBin()
  if (!fs.existsSync(bin)) throw new Error('内核二进制不存在: ' + bin)
  if (!fs.existsSync(configPath())) throw new Error('配置不存在: ' + configPath())
  const cfgErr = validateConfig()
  if (cfgErr) {
    coreState.lastError = '配置校验失败：' + cfgErr
    throw new Error(coreState.lastError)
  }
  await preflightCorePorts()
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null }
  intentionalStop = false
  let started = false
  let fatalBind = false
  const proc = spawn(bin, ['-d', coreHome(), '-f', configPath()], { stdio: ['ignore', 'pipe', 'pipe'] })
  child = proc
  coreState.pid = proc.pid ?? 0
  const onCoreData = (d: unknown): void => {
    const text = String(d)
    text.split('\n').filter(Boolean).forEach(pushLog)
    if (/External controller listen error|bind: address already in use/i.test(text)) fatalBind = true
  }
  proc.stdout?.on('data', onCoreData)
  proc.stderr?.on('data', onCoreData)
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
      // 只有成功就绪过的内核崩溃才自动重连；启动阶段就失败（缺端口/配置坏）由调用方报错，不能 2 秒循环重启
      if (started) {
        // 不变量 I3：内核崩溃后系统代理必须恢复（先关掉指向死端口的代理，重启成功后自动恢复）
        try { coreCrashHook && coreCrashHook() } catch { /* 崩溃钩子失败不影响自动重连 */ }
        try { notify('梦火箭内核异常退出', '退出码 ' + code + '，2 秒后自动重连', true) } catch { /* 通知失败不影响重连 */ }
        if (restartTimer) clearTimeout(restartTimer)
        restartTimer = setTimeout(() => { restartTimer = null; startCore().catch((e) => { coreState.lastError = String(e) }) }, 2000)
      }
    }
  })
  const ok = await waitReady(30000, () => child === proc && proc.exitCode === null, () => fatalBind)
  const exited = child !== proc || proc.exitCode !== null
  if (!ok || exited) {
    const tail = coreState.logs.slice(-6).join(' | ')
    coreState.lastError = fatalBind
      ? '内核端口绑定失败：' + (tail || 'address already in use')
      : exited
        ? '内核启动失败：' + (tail || '进程已退出')
        : '内核启动超时: ' + (tail || '无日志')
    // 启动失败必须释放半死进程，否则后续重试会被 child 非空直接挡回
    if (!exited && child === proc) {
      try { proc.kill('SIGKILL') } catch { /* 已退出 */ }
    }
    if (child === proc) child = null
    coreState.running = false
    coreState.pid = 0
    // 刚切完 TUN/重启时端口可能还在收尾：等内核真正退出、端口短暂释放后重试一次，避免一次抖动就判失败
    if (fatalBind && allowRetry) {
      const exitedAt = Date.now()
      while (child === proc && proc.exitCode === null && Date.now() - exitedAt < 800) {
        await new Promise((r) => setTimeout(r, 80))
      }
      const freeEnd = Date.now() + 2200
      while (Date.now() < freeEnd) {
        const busy = await Promise.all([portListening(mixedPortValue), portListening(getControllerPort())])
        if (!busy[0] && !busy[1]) break
        await new Promise((r) => setTimeout(r, 140))
      }
      return doStartCore(false)
    }
    throw new Error(coreState.lastError)
  }
  started = true
  coreState.running = true
  coreState.startedAt = Date.now()
  coreState.lastError = ''
  try { const v = await apiGet('/version', 1500); coreState.version = (v && v.version) || '' } catch { /* 版本号读不到不影响运行 */ }
}

export async function stopCore(): Promise<void> {
  intentionalStop = true
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null }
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
 * 提权内核的 shell 包装脚本（纯函数导出便于单测）：以 root 运行 mihomo 的同时盯住两个退出条件：
 *  1) 主程序 PID 消失（正常退出、崩溃、被强杀都算）—— 立刻 TERM/ KILL 内核，退出不留后台残留；
 *  2) 普通用户写入 core.stop 停止信号文件 —— 免管理员授权即可停止/重启 TUN 内核。
 * 这样退出/切 TUN/失败回滚都不需要再弹管理员授权框，也不会留下 root mihomo 占着 TUN 与端口。
 */
export function elevatedWrapperScript(): string {
  return 'umask 022; BIN="$1"; H="$2"; CFG="$3"; APP="$4"; STOP="$5"; LABEL="$6"; PIDFILE="$H/core-elevated.pid"; LOG="$H/core-elevated.log"; ' +
    'if [ -e "$STOP" ]; then rm -f "$STOP" "$PIDFILE"; if [ -n "$LABEL" ]; then /bin/launchctl remove "$LABEL" >/dev/null 2>&1; fi; exit 0; fi; ' +
    'rm -f "$PIDFILE"; "$BIN" -d "$H" -f "$CFG" >> "$LOG" 2>&1 & MPID=$!; echo "$MPID" > "$PIDFILE"; ' +
    'cleaned=0; cleanup() { [ "$cleaned" = 1 ] && return; cleaned=1; kill -TERM "$MPID" 2>/dev/null; sleep 0.6; kill -KILL "$MPID" 2>/dev/null; wait "$MPID" 2>/dev/null; rm -f "$STOP" "$PIDFILE"; if [ -n "$LABEL" ]; then /bin/launchctl remove "$LABEL" >/dev/null 2>&1; fi; }; ' +
    'trap "cleanup; exit 0" TERM INT HUP; while kill -0 "$MPID" 2>/dev/null && kill -0 "$APP" 2>/dev/null && [ ! -e "$STOP" ]; do sleep 0.3; done; cleanup; exit 0'
}

/** 构造一次管理员授权内完成的启动命令：先清理旧 job/遗留 root 内核（如有），再提交带自清理包装器的 launchd 作业 */
export function buildElevatedLaunchCommand(opts: { bin: string; home: string; config: string; appPid: number; stopFile: string; killPids?: number[]; label?: string }): string {
  const label = opts.label || ELEVATED_LABEL
  const pids = (opts.killPids || []).filter((n) => Number.isInteger(n) && n > 0)
  // 先撤旧 job，再杀旧进程：否则旧包装器可能在 kill 与 submit 之间被 launchd 重新拉起，抢回端口
  let prefix = 'launchctl remove ' + label + ' >/dev/null 2>&1 || true; sleep 0.3; '
  if (pids.length) {
    const list = pids.join(' ')
    prefix += 'kill -TERM ' + list + ' >/dev/null 2>&1 || true; sleep 0.4; kill -KILL ' + list + ' >/dev/null 2>&1 || true; sleep 0.2; '
  }
  // 兜底：扫掉任何仍以 root 运行、使用本用户数据目录的 mihomo，避免旧 job 重启后占住 7897/9090
  const homeQ = shQuote(opts.home)
  const scan = '/bin/ps -axo pid=,uid=,command= | /usr/bin/awk -v h=' + homeQ + " '$2==0 && /mihomo/ && index($0,\" -d \" h \" \") {print $1}'"
  prefix += 'for p in $(' + scan + '); do kill -TERM "$p" 2>/dev/null || true; done; sleep 0.3; for p in $(' + scan + '); do kill -KILL "$p" 2>/dev/null || true; done; '
  const inner = '/bin/sh -c ' + shQuote(elevatedWrapperScript()) + ' xhj ' + [opts.bin, opts.home, opts.config, String(opts.appPid), opts.stopFile, label].map(shQuote).join(' ')
  return prefix + 'launchctl submit -l ' + label + ' -- ' + inner
}

/** 以管理员权限启动内核（TUN 模式需要 root 才能创建 utun 设备与路由）
 *
 * 为什么用 launchctl submit + 自清理包装器：
 * 1) `do shell script` 会在命令结束时终止它启动的所有子进程，nohup 也拦不住；
 * 2) 直接把 mihomo 交给 launchd 后，退出/停止只能再弹一次管理员密码框（还经常关不干净）。
 * 包装器在主程序退出或收到 core.stop 信号时自动收掉 mihomo，退出与切 TUN 不再需要重复授权。
 */
let elevatedStartInFlight: Promise<void> | null = null
export async function startCoreElevated(opts?: { skipGuard?: boolean }): Promise<void> {
  if (elevatedStartInFlight) return elevatedStartInFlight
  elevatedStartInFlight = doStartCoreElevated(opts).finally(() => { elevatedStartInFlight = null })
  return elevatedStartInFlight
}

async function doStartCoreElevated(opts?: { skipGuard?: boolean }): Promise<void> {
  if (child) return
  if (coreState.running && !child) return
  const bin = coreBin()
  if (!fs.existsSync(bin)) throw new Error('内核二进制不存在: ' + bin)
  if (!fs.existsSync(configPath())) throw new Error('配置不存在: ' + configPath())
  const cfgErr = validateConfig()
  if (cfgErr) {
    coreState.lastError = '配置校验失败：' + cfgErr
    throw new Error(coreState.lastError)
  }
  // 遗留 root 内核不在这里单独弹框清理，合并进下面同一个管理员授权命令里执行
  const deferredRoot = await preflightCorePorts({ deferRootKill: true })
  // 安全红线：系统网络已被其他 VPN/TUN 接管时，绝不再叠加一层 TUN
  if (!opts?.skipGuard) {
    try {
      await assertTunSafe()
    } catch (e: any) {
      coreState.lastError = String((e && e.message) || e)
      throw e
    }
  }
  intentionalStop = false
  coreState.pid = 0
  elevatedJobSubmitted = false
  for (const f of [stopFlagPath(), elevatedPidPath(), elevatedLogPath()]) { try { fs.rmSync(f, { force: true }) } catch { /* 忽略 */ } }
  const cmd = buildElevatedLaunchCommand({
    bin,
    home: coreHome(),
    config: configPath(),
    appPid: process.pid,
    stopFile: stopFlagPath(),
    killPids: deferredRoot
  })
  await osaRun('do shell script ' + JSON.stringify(cmd) + ' with administrator privileges')
  elevatedJobSubmitted = true
  // 只认包装器写出的 root 内核 PID 文件，避免把同目录的普通内核误当提权内核
  const t0 = Date.now()
  while (Date.now() - t0 < 8000) {
    coreState.pid = readElevatedPid()
    if (coreState.pid > 0) break
    await new Promise((r) => setTimeout(r, 150))
  }
  if (coreState.pid <= 0) coreState.pid = findCorePid(bin, coreHome(), true)
  const alive = (): boolean => coreState.pid > 0 && isPidAlive(coreState.pid)
  const ok = await waitReady(30000, alive)
  if (!ok) {
    const gone = coreState.pid > 0 && !isPidAlive(coreState.pid)
    const logTail = readElevatedLogTail(360)
    const baseMsg = gone ? 'TUN 内核启动失败（内核进程已退出）' : 'TUN 内核启动超时（可能 TUN 配置未生效或未获得管理员授权）'
    coreState.lastError = baseMsg + (logTail ? '：' + logTail : '')
    // 免授权收尾：写 stop 文件让包装器自己清理（包括撤掉 launchd job，避免 launchd 二次拉起占端口）
    await stopCoreElevated({ allowPrompt: false, waitMs: 2000 })
    throw new Error(coreState.lastError)
  }
  // 仅 /version 可访问还不够：必须确认 TUN 真正启用、代理端口真正监听，否则给出 root 内核原始日志
  let verifyErr = ''
  try {
    const live = await apiGet('/configs', 2500)
    const tunOn = !!(live && live.tun && live.tun.enable === true)
    const mp = Number(live && (live['mixed-port'] ?? live.mixedPort ?? 0))
    if (!tunOn) verifyErr = 'mihomo 已启动但 TUN 未真正启用（tun.enable=false）'
    else if (mp !== mixedPortValue) verifyErr = '代理端口未按预期监听（期望 ' + mixedPortValue + '，实际 ' + mp + '）'
  } catch (e: any) {
    verifyErr = '读取运行配置失败：' + String((e && e.message) || e)
  }
  if (verifyErr) {
    const logTail = readElevatedLogTail(360)
    coreState.lastError = 'TUN 启动失败：' + verifyErr + (logTail ? '：' + logTail : '')
    await stopCoreElevated({ allowPrompt: false, waitMs: 2000 })
    throw new Error(coreState.lastError)
  }
  elevatedStarted = true
  elevatedJobSubmitted = true
  coreState.running = true
  coreState.startedAt = Date.now()
  coreState.lastError = ''
  try { const v = await apiGet('/version', 1500); coreState.version = (v && v.version) || '' } catch { /* 版本号读不到不影响运行 */ }
}

/** 读取包装器写出的提权内核 PID（并确认进程还活着） */
function readElevatedPid(): number {
  try {
    const pid = Number(fs.readFileSync(elevatedPidPath(), 'utf-8').trim())
    return Number.isFinite(pid) && pid > 0 && isPidAlive(pid) ? pid : 0
  } catch { return 0 }
}

/** 从进程表里找内核 PID（不需要提权）；必须匹配真正的 mihomo 进程，排除 -t 校验与包装器 shell */
function findCorePid(bin: string, home?: string, rootOnly = false): number {
  try {
    const out = execFileSync('/bin/ps', ['-Ao', 'pid=,user=,command='], { encoding: 'utf-8' })
    for (const raw of out.split('\n')) {
      const m = raw.trim().match(/^(\d+)\s+(\S+)\s+(.+)$/)
      if (!m) continue
      const pid = Number(m[1])
      const user = m[2]
      const cmd = m[3]
      if (rootOnly && user !== 'root') continue
      if (!cmd.startsWith(bin + ' ')) continue
      if (/\s-t(\s|$)/.test(cmd)) continue
      if (!cmd.includes(' -d ')) continue
      if (home && !cmd.includes(' -d ' + home + ' ')) continue
      if (!cmd.includes(' -f ')) continue
      if (pid > 0) return pid
    }
    return 0
  } catch { return 0 }
}

/** 热改 TUN 开关（mihomo PATCH /configs）。已经在以 root 运行的核心里切换时用它 —— 不用重启、不用重新授权、不断网。 */
export async function setTunLive(enable: boolean, stack?: string): Promise<boolean> {
  const body: Record<string, unknown> = { tun: { enable, ...(stack ? { stack } : {}) } }
  try {
    await apiRequest('PATCH', '/configs', body)
    // PATCH 返回 204 只代表接收成功：开启时轮询确认 TUN 真的起来了（否则日志里才有失败原因）
    if (!enable) return true
    const t0 = Date.now()
    while (Date.now() - t0 < 4000) {
      try {
        const live = await apiGet('/configs', 1500)
        if (live && live.tun && live.tun.enable === true) return true
      } catch { /* 接口短暂不可用继续等 */ }
      await new Promise((r) => setTimeout(r, 250))
    }
    return false
  } catch { return false }
}

/** 停止提权内核：优先写 core.stop 信号让 root 包装器免授权收尾；只有包装器失联且允许时才回退到管理员 kill。
 * 退出流程（before-quit）应传 allowPrompt:false —— 主程序退出后包装器也会凭 APP PID 消失自动清理。 */
export async function stopCoreElevated(opts?: { allowPrompt?: boolean; waitMs?: number }): Promise<void> {
  // 普通内核模式（未提权）且没有提权启动记录时直接返回：不能清 child/状态，否则随后 stopCore() 会丢掉子进程句柄造成残留
  if (!isElevatedRunning() && !elevatedStarted && !elevatedJobSubmitted) return
  // 优先认包装器 PID 文件；不再把 coreState.pid 直接当提权内核 PID（失败回滚时它可能还是普通内核）
  const pid = readElevatedPid() || (coreState.pid > 0 && coreState.pid !== (child && child.pid) ? coreState.pid : 0) || findCorePid(coreBin(), coreHome(), true)
  intentionalStop = true
  try { fs.mkdirSync(coreHome(), { recursive: true }); fs.writeFileSync(stopFlagPath(), String(Date.now())) } catch { /* 忽略 */ }
  let gone = pid > 0 ? await waitPidsGone([pid], opts?.waitMs ?? 4000) : true
  // pid 为 0 时（包装器刚提交还没写出 PID）等包装器看到 stop 文件自己退出并清理 job
  if (pid <= 0) {
    const t0 = Date.now()
    const wait = Math.min(opts?.waitMs ?? 1500, 2000)
    while (fs.existsSync(stopFlagPath()) && Date.now() - t0 < wait) await new Promise((r) => setTimeout(r, 100))
    gone = !fs.existsSync(stopFlagPath())
  }
  if (gone) {
    // 包装器已自行退出并撤掉 launchd job；同用户下再调一次 remove 只是兜底
    try { execFileSync('/bin/launchctl', ['remove', ELEVATED_LABEL], { stdio: 'ignore' }) } catch { /* 忽略 */ }
    try { fs.rmSync(stopFlagPath(), { force: true }) } catch { /* 忽略 */ }
    try { fs.rmSync(elevatedPidPath(), { force: true }) } catch { /* 忽略 */ }
  } else if (opts?.allowPrompt !== false) {
    // 最后兜底：包装器异常时请求一次管理员授权撤 job + kill，避免留下 TUN 后台残留
    try {
      await osaRun('do shell script "launchctl remove ' + ELEVATED_LABEL + ' >/dev/null 2>&1 || true; kill -TERM ' + pid + '; sleep 0.5; kill -KILL ' + pid + ' >/dev/null 2>&1 || true" with administrator privileges')
      gone = await waitPidsGone([pid], 1500)
    } catch { /* 用户拒绝授权，由调用方决定是否提示 */ }
  }
  elevatedStarted = false
  elevatedJobSubmitted = false
  coreState.running = false
  coreState.pid = 0
  child = null
}

/** 进程是否还活着（其他用户的进程 kill(pid,0) 会返回 EPERM，同样说明进程存在） */
function isPidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e: any) { return e && e.code === 'EPERM' }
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
