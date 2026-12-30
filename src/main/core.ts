import { spawn, ChildProcess } from 'node:child_process'
import { app } from 'electron'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import net from 'node:net'
import os from 'node:os'
import { notify } from './notify'
import { assertTunSafe } from './tun-guard'
import { guardScript } from './lifecycle-guard'
import { ADMIN_PROMPTS, describeAdminAuthError, runAdminCommand } from './admin-auth'
import { buildHelperInstallCommand, resolveHelperDaemon, helperMatches, helperStart, helperStop, waitHelperReady } from './persistent-helper'
import { controllerAuthHeaders, ensureControllerSecret } from './controller-auth'
import { conciseTunError } from '../shared/tun-error'
import { normalizeKernel, kernelBinaryNames, kernelConfigFileName, kernelRunArgs, kernelCheckArgs, isMihomoCoreCommand as isMihomoCoreCommandImpl, isOwnedCoreCommand, type KernelKind } from './kernel'
import { traceStartup } from './startup-trace'
import { DEFAULT_MIXED_PORT } from './defaults'

export { describeAdminAuthError }

let controllerPortValue = 9090
/** 当前内核种类（由 index.ts 在启动/保存设置/写配置时按 settings.kernel 同步） */
let kernelKind: KernelKind = 'mihomo'
/** 设置当前内核（非法值归一化为 mihomo） */
export function setKernel(k: unknown): void { kernelKind = normalizeKernel(k) }
/** 读取当前内核 */
export function getKernel(): KernelKind { return kernelKind }
let mixedPortValue = DEFAULT_MIXED_PORT
let controllerSecretValue = ''
/** 读取本实例控制器密钥（首次调用时从 userData 读取/生成 0600 文件） */
export function getControllerSecret(): string {
  if (controllerSecretValue) return controllerSecretValue
  try { controllerSecretValue = ensureControllerSecret(app.getPath('userData')) } catch { /* 测试或未就绪环境降级为无鉴权 */ }
  return controllerSecretValue
}
/** 设置控制器端口（来自 settings.controllerPort；多实例/端口冲突时可改） */
export function setControllerPort(port: number): void {
  const n = Number(port)
  controllerPortValue = Number.isFinite(n) && n >= 1024 && n <= 65535 ? Math.round(n) : 9090
}
/** 设置混合代理端口（来自 settings.mixedPort），启动前做端口冲突探测用 */
export function setMixedPort(port: number): void {
  const n = Number(port)
  mixedPortValue = Number.isFinite(n) && n >= 1024 && n <= 65535 ? Math.round(n) : DEFAULT_MIXED_PORT
}
export function getControllerPort(): number { return controllerPortValue }
export const mixedPort = DEFAULT_MIXED_PORT

let child: ChildProcess | null = null
let intentionalStop = false
let restartTimer: ReturnType<typeof setTimeout> | null = null
/** 生命周期守护子进程：主程序被强杀时由它回收普通 mihomo 并按快照还原系统代理 */
let guardProc: ChildProcess | null = null
let guardStopTimer: ReturnType<typeof setTimeout> | null = null
let coreExitHook: (() => void) | null = null
export function setCoreExitHook(fn: () => void): void { coreExitHook = fn }
// 崩溃专用钩子：只在「非主动停止且退出码非 0」时触发（不变量 I3）
// 与 coreExitHook 区分：主动 stopCore / stopCoreElevated 不触发，避免热重载误关系统代理
let coreCrashHook: (() => void | Promise<void>) | null = null
export function setCoreCrashHook(fn: () => void | Promise<void>): void { coreCrashHook = fn }
// v0.7.0 断网保护：内核启动前释放被阻断服务器占住的混合端口（否则 preflight 会误判端口被占用）
let coreBeforeSpawnHook: (() => void | Promise<void>) | null = null
export function setCoreBeforeSpawnHook(fn: () => void | Promise<void>): void { coreBeforeSpawnHook = fn }
// v0.7.0：内核就绪钩子（解除断网保护意图 / 刷新状态）
let coreReadyHook: (() => void | Promise<void>) | null = null
export function setCoreReadyHook(fn: () => void | Promise<void>): void { coreReadyHook = fn }

export const coreState = {
  running: false,
  pid: 0,
  startedAt: 0,
  lastExit: null as number | null,
  lastError: '',
  version: '',
  logs: [] as string[]
}

export function coreBin(kernel: KernelKind = kernelKind): string {
  // 用户目录更新内核指针优先（内核更新装到用户目录，不修改 .app 内签名文件，免管理员密码）
  try {
    const pointer = path.join(coreHome(), 'kernel-bin-' + (kernel === 'singbox' ? 'singbox' : 'mihomo') + '.path')
    if (fs.existsSync(pointer)) {
      const custom = fs.readFileSync(pointer, 'utf-8').trim()
      if (custom && fs.existsSync(custom)) {
      // Windows 的 stat.mode 不反映可执行位，只校验文件存在；POSIX 仍要求可执行位
      if (process.platform === 'win32' || (fs.statSync(custom).mode & 0o111)) return custom
    }
    }
  } catch { /* 指针异常回退包内置内核 */ }
  // 双架构：优先当前 CPU 架构的独立内核（也承载内核自更新），再退回通用文件。
  // 这样 universal 包里 x64 / arm64 各跑各的二进制，内核在线升级也不会破坏另一种架构。
  // v0.9.0：按 settings.kernel 分派 mihomo-<arch> / sing-box-<arch>（打包态 resources/bin，开发态 resources/bin）。
  const names = kernelBinaryNames(kernel, process.arch)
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
  return path.join(app.getAppPath(), 'resources', 'bin', names[0])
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
export async function ensureGeoData(): Promise<void> {
  const home = coreHome()
  await fs.promises.mkdir(home, { recursive: true }).catch(() => {})
  await Promise.all(['ASN.mmdb', 'country.mmdb', 'geosite.dat'].map(async (name) => {
    try {
      const src = path.join(geoBundledDir(), name)
      const dst = path.join(home, name)
      if (!fs.existsSync(src)) return
      // 已有非空文件不覆盖；ASN.mmdb 若与内置大小不一致（典型是内核下载中断留下的残缺文件）则用内置覆盖
      if (fs.existsSync(dst) && fs.statSync(dst).size > 0 && !(name === 'ASN.mmdb' && fs.statSync(dst).size !== fs.statSync(src).size)) return
      await fs.promises.copyFile(src, dst)
    } catch { /* 尽力而为 */ }
  }))
}

export function configPath(kernel: KernelKind = kernelKind): string {
  // mihomo 保留 config.yaml 原路径不变；sing-box 使用独立的 config.json，两内核配置互不覆盖
  return path.join(coreHome(), kernelConfigFileName(kernel))
}

/** 生命周期守护的停止信号文件：主进程正常停止内核时写入，守护看到后立即退出且不做异常还原 */
export function guardStopFlagPath(): string {
  return path.join(coreHome(), 'core-guard.stop')
}

/** 结束生命周期守护（正常退出/停内核时调用，保证应用退出后没有关联后台残留） */
function stopLifecycleGuard(): void {
  if (guardStopTimer) { clearTimeout(guardStopTimer); guardStopTimer = null }
  const g = guardProc
  guardProc = null
  if (g && g.exitCode === null && g.pid) {
    // 先落停止信号，再发 SIGTERM：即使 SIGTERM 丢失，主进程退出后守护也不会误判为崩溃去还原/杀进程
    try { fs.writeFileSync(guardStopFlagPath(), String(Date.now())) } catch { /* 忽略 */ }
    try { process.kill(-g.pid, 'SIGTERM') } catch { try { g.kill('SIGTERM') } catch { /* 已退出 */ } }
    // 兜底：极端情况下 250ms 后仍在则强杀整个进程组（不阻塞退出流程）
    guardStopTimer = setTimeout(() => {
      guardStopTimer = null
      if (g.exitCode !== null || g.signalCode !== null) return
      try { process.kill(-g.pid!, 'SIGKILL') } catch { /* 已退出 */ }
    }, 250)
    guardStopTimer.unref?.()
  }
}

/** 启动生命周期守护：只在普通（非 root）内核成功启动后调用；TUN 内核由提权包装器负责清理 */
function startLifecycleGuard(corePid: number): void {
  stopLifecycleGuard()
  try { fs.rmSync(guardStopFlagPath(), { force: true }) } catch { /* 忽略 */ }
  if (!corePid) return
  try {
    const home = coreHome()
    const g = spawn('/bin/sh', ['-c', guardScript(), 'xhj', String(process.pid), String(corePid),
      path.join(home, 'sysproxy-snapshot.json'), path.join(home, 'sysproxy-guard.tsv'), guardStopFlagPath(), String(mixedPortValue)],
      { detached: true, stdio: 'ignore' })
    g.on('error', () => { if (guardProc === g) guardProc = null })
    g.unref()
    guardProc = g
  } catch { /* 守护启动失败不能影响内核主流程；下次启动仍会对账还原 */ }
}

/** 提权内核的停止信号文件：普通用户可写，root 包装器只读检查，用于免管理员授权停止 TUN 内核 */
function stopFlagPath(): string {
  return path.join(coreHome(), 'core.stop')
}

/** 提权内核的 PID 文件（包装器以 root 写入，普通用户可读） */
function elevatedPidPath(): string {
  return path.join(coreHome(), 'core-elevated.pid')
}

/** 提权内核日志（root 内核 stdout/stderr 重定向到这里，启动失败时可直接看到 mihomo 原始报错） */
export function elevatedLogPath(): string {
  return path.join(coreHome(), 'core-elevated.log')
}

/** 读取提权内核日志文本：macOS 合并写入 core-elevated.log；Windows 分别落 wrapper / stderr / stdout 三个文件 */
function readElevatedLogText(): string {
  const files = process.platform === 'win32'
    ? [elevatedLogPath(), path.join(coreHome(), 'core-elevated.err.log'), path.join(coreHome(), 'core-elevated.out.log')]
    : [elevatedLogPath()]
  const parts: string[] = []
  for (const f of files) {
    try {
      const text = fs.readFileSync(f, 'utf-8').trim()
      if (text) parts.push(text)
    } catch { /* 文件不存在或不可读 */ }
  }
  return parts.join('\n')
}

function readElevatedLogTail(max = 360): string {
  const text = readElevatedLogText().trim()
  if (!text) return ''
  const line = text.split('\n').filter(Boolean).slice(-6).join(' | ')
  return line.slice(-max)
}

/** 把提权内核原始日志归档到 coreState.logs（供日志页/诊断包查看），不拼接进 toast 文案 */
function archiveElevatedLog(reason: string): string {
  let tail = ''
  const text = readElevatedLogText().trim()
  if (text) {
    const lines = text.split('\n').filter(Boolean).slice(-30)
    tail = lines.slice(-4).join(' | ')
    pushLog('[tun] ' + reason)
    for (const line of lines) pushLog('[tun-log] ' + line.slice(0, 600))
  }
  return tail
}

/** Windows 提权内核依赖 wintun.dll：随包放在 resources/bin，内核被更新到用户目录时自动拷贝一份到同目录 */
function ensureWintunDll(bin: string): void {
  if (process.platform !== 'win32') return
  const targetDir = path.dirname(bin)
  const target = path.join(targetDir, 'wintun.dll')
  if (fs.existsSync(target)) return
  const candidates = [
    path.join(process.resourcesPath || '', 'bin', 'wintun.dll'),
    path.join(coreHome(), 'wintun.dll'),
    path.join(process.cwd(), 'resources', 'bin', 'wintun-x64.dll'),
    path.resolve(__dirname, '../../resources/bin/wintun-x64.dll')
  ].filter(Boolean)
  const src = candidates.find((p) => !!(p && p !== target && fs.existsSync(p)))
  if (!src) throw new Error('缺少 wintun.dll（Windows TUN 虚拟网卡组件），请重新安装 iMrocket 后再试')
  try {
    fs.mkdirSync(targetDir, { recursive: true })
    fs.copyFileSync(src, target)
  } catch (e: any) {
    throw new Error('准备 wintun.dll 失败：' + String((e && e.message) || e))
  }
}

/** 列出当前系统上处于启用状态的 TUN 虚拟网卡（用于确认 Windows TUN 真正创建成功，而不是仅配置字段为 true） */
function listWindowsTunIfaces(): string[] {
  if (process.platform !== 'win32') return []
  const names = new Set<string>()
  try {
    for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
      if (/mihomo|sing-box|wintun/i.test(name)) names.add(name)
      if ((addrs || []).some((a) => /^(198\.(18|19)\.|172\.19\.)/.test(String(a.address || '')))) names.add(name)
    }
  } catch { /* 无网络接口信息时继续用 PowerShell 探测 */ }
  try {
    // PowerShell 输出统一走 UTF-8 Base64，避开中文 Windows 默认代码页导致网卡名乱码
    const script = "Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' -and ($_.InterfaceDescription -match 'Wintun' -or $_.Name -match 'Mihomo|sing-box') } | ForEach-Object { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$_.Name)) }"
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf-8', timeout: 3500, windowsHide: true })
    for (const raw of String(out || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
      try { names.add(Buffer.from(raw, 'base64').toString('utf-8')) } catch { /* 忽略单行解码失败 */ }
    }
  } catch { /* PowerShell 不可用时由 os.networkInterfaces 兜底 */ }
  return Array.from(names)
}

function psSingleQuote(s: string): string {
  return "'" + String(s).replace(/'/g, "''") + "'"
}

export interface WindowsElevatedWrapperOpts {
  bin: string
  home: string
  config: string
  appPid: number
  stopFile: string
  pidFile: string
  wrapperPidFile: string
  exitFile: string
  logFile: string
  errLog: string
  outLog: string
  kernel: KernelKind
  killPids?: number[]
}

/** 生成 Windows 提权包装脚本：管理员会话内启动内核、写 PID、监听停止文件/主进程退出并清理 */
export function buildWindowsElevatedWrapperScript(opts: WindowsElevatedWrapperOpts): string {
  const q = psSingleQuote
  const rawArgs = kernelRunArgs(opts.kernel, opts.home, opts.config)
  const argLine = rawArgs.map((a) => (a.startsWith('-') || !/[\\/\s]/.test(a) ? a : '"' + a.replace(/"/g, '\\"') + '"')).join(' ')
  const kill = (opts.killPids || []).filter((n) => Number.isInteger(n) && n > 0)
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    `$bin = ${q(opts.bin)}`,
    `$coreHome = ${q(opts.home)}`,
    `$appPid = ${Number(opts.appPid) || 0}`,
    `$stop = ${q(opts.stopFile)}`,
    `$pidfile = ${q(opts.pidFile)}`,
    `$wrapperPid = ${q(opts.wrapperPidFile)}`,
    `$exitFile = ${q(opts.exitFile)}`,
    `$log = ${q(opts.logFile)}`,
    `$errLog = ${q(opts.errLog)}`,
    `$outLog = ${q(opts.outLog)}`,
    `$argLine = ${q(argLine)}`,
    "$id = [Security.Principal.WindowsIdentity]::GetCurrent()",
    "$pr = New-Object Security.Principal.WindowsPrincipal -ArgumentList $id",
    "if (-not $pr.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { try { Add-Content -LiteralPath $log -Value '[wrapper] not elevated, abort' -Encoding UTF8 } catch {}; exit 97 }",
    "function Write-WLog([string]$m) { try { Add-Content -LiteralPath $log -Value ('[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $m) -Encoding UTF8 } catch {} }",
    'Write-WLog "[wrapper] elevated pid=$PID launching $bin"',
    "try { Set-Content -LiteralPath $wrapperPid -Value $PID -Encoding ASCII } catch {}",
    "if (Test-Path -LiteralPath $stop) { Remove-Item -LiteralPath $stop -Force -ErrorAction SilentlyContinue; Remove-Item -LiteralPath $pidfile -Force -ErrorAction SilentlyContinue; Write-WLog '[wrapper] stop requested before start'; exit 0 }",
    `$killIds = @(${kill.join(',')})`,
    "foreach ($oldPid in $killIds) { if ($oldPid -gt 0 -and $oldPid -ne $PID) { try { Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue } catch {} } }",
    "try { Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { ($_.Name -like 'mihomo*' -or $_.Name -like 'sing-box*') -and $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.ToLower().Contains($coreHome.ToLower()) } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} } } catch {}",
    "Start-Sleep -Milliseconds 350",
    "if (Test-Path -LiteralPath $stop) { Remove-Item -LiteralPath $stop -Force -ErrorAction SilentlyContinue; Remove-Item -LiteralPath $pidfile -Force -ErrorAction SilentlyContinue; Write-WLog '[wrapper] stop requested before start'; exit 0 }",
    "Remove-Item -LiteralPath $pidfile -Force -ErrorAction SilentlyContinue",
    "Remove-Item -LiteralPath $outLog -Force -ErrorAction SilentlyContinue",
    "Remove-Item -LiteralPath $errLog -Force -ErrorAction SilentlyContinue",
    "try {",
    "  $p = Start-Process -FilePath $bin -ArgumentList $argLine -WorkingDirectory (Split-Path -Parent $bin) -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru -WindowStyle Hidden",
    "} catch {",
    "  Write-WLog ('[wrapper] start failed: ' + $_.Exception.Message)",
    "  try { Set-Content -LiteralPath $exitFile -Value 'start-failed' -Encoding ASCII } catch {}",
    "  exit 1",
    "}",
    "try { Set-Content -LiteralPath $pidfile -Value $p.Id -Encoding ASCII } catch {}",
    'Write-WLog "[wrapper] kernel started pid=$($p.Id)"',
    "while (-not $p.HasExited) {",
    "  Start-Sleep -Milliseconds 300",
    "  if (Test-Path -LiteralPath $stop) { break }",
    "  if ($appPid -gt 0 -and -not (Get-Process -Id $appPid -ErrorAction SilentlyContinue)) { break }",
    "}",
    "if (-not $p.HasExited) { try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {} }",
    "try { [void]$p.WaitForExit(3000) } catch {}",
    "Remove-Item -LiteralPath $stop -Force -ErrorAction SilentlyContinue",
    "Remove-Item -LiteralPath $pidfile -Force -ErrorAction SilentlyContinue",
    "try { Set-Content -LiteralPath $exitFile -Value 'exited' -Encoding ASCII } catch {}",
    "Write-WLog '[wrapper] kernel stopped'",
    "exit 0"
  ].join('\r\n')
}

/** 通过 Windows UAC 拉起隐藏的管理员 PowerShell（用 EncodedCommand 传脚本，避免落地可被篡改的提权脚本） */
function runWindowsElevation(script: string, timeoutMs = 120000): Promise<string> {
  const b64 = Buffer.from(script, 'utf16le').toString('base64')
  const launcher = [
    "$ErrorActionPreference = 'Stop'",
    "try {",
    `  $p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-EncodedCommand','${b64}') -Verb RunAs -WindowStyle Hidden -PassThru`,
    "  [Console]::Out.WriteLine('IMROCKET_UAC_OK:' + $p.Id)",
    "} catch {",
    "  [Console]::Out.WriteLine('IMROCKET_UAC_ERR:' + $_.Exception.Message)",
    "  exit 1",
    "}"
  ].join('\r\n')
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', launcher], { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const out = String(stdout || '').trim()
      const detail = (out + ' ' + String(stderr || '')).trim()
      if (!err && /IMROCKET_UAC_OK:/.test(out)) { resolve(out); return }
      if (/cancel|canceled|cancelled|取消|拒绝|declined|denied/i.test(detail)) {
        reject(new Error('已取消管理员授权（Windows UAC 确认框）'))
        return
      }
      reject(new Error('请求 Windows 管理员授权失败：' + (detail || String((err && err.message) || err || '未知错误'))))
    })
  })
}

async function launchWindowsElevatedCore(bin: string, home: string, config: string, killPids: number[]): Promise<void> {
  ensureWintunDll(bin)
  elevatedJobSubmitted = true
  const wrapperPidFile = path.join(home, 'core-elevated-wrapper.pid')
  const exitFile = path.join(home, 'core-elevated.exit')
  for (const f of [stopFlagPath(), elevatedPidPath(), wrapperPidFile, exitFile, path.join(home, 'core-elevated.out.log'), path.join(home, 'core-elevated.err.log')]) {
    try { fs.rmSync(f, { force: true }) } catch { /* 忽略 */ }
  }
  const script = buildWindowsElevatedWrapperScript({
    bin, home, config, appPid: process.pid,
    stopFile: stopFlagPath(), pidFile: elevatedPidPath(), wrapperPidFile, exitFile,
    logFile: elevatedLogPath(), errLog: path.join(home, 'core-elevated.err.log'), outLog: path.join(home, 'core-elevated.out.log'),
    kernel: kernelKind, killPids
  })
  pushLog('[tun] 请求 Windows 管理员授权（UAC）启动 TUN 内核')
  try {
    await runWindowsElevation(script)
  } catch (e) {
    try { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(stopFlagPath(), String(Date.now())) } catch { /* 忽略 */ }
    try { await stopCoreElevated({ allowPrompt: false, waitMs: 1800 }) } catch { /* 忽略 */ }
    throw e
  }
}

/** 读取进程真实 uid（用于确认提权内核确实是 root，而不是落在用户域的假提权） */
function pidUid(pid: number): number {
  try {
    const out = execFileSync('/bin/ps', ['-o', 'uid=', '-p', String(pid)], { encoding: 'utf-8' }).trim()
    const n = Number(out)
    return Number.isFinite(n) ? n : -1
  } catch { return -1 }
}

let elevatedStarted = false
/** 是否由持久化特权助手托管 TUN 内核（无 Developer ID 方案） */
let helperBackend = false
/** 已经发射过提权 launchd 作业（即使还没等到内核就绪），失败/回滚时也必须能收掉它 */
let elevatedJobSubmitted = false

function pushLog(line: string): void {
  coreState.logs.push(line)
  if (coreState.logs.length > 500) coreState.logs.shift()
}

export function apiGet(p: string, timeout = 4000): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: getControllerPort(), path: p, timeout, headers: controllerAuthHeaders(getControllerSecret()) }, (res) => {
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
      { host: '127.0.0.1', port: getControllerPort(), path: p, method, timeout: 6000, headers: { ...controllerAuthHeaders(getControllerSecret()), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } },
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
      { host: '127.0.0.1', port: getControllerPort(), path: p, method, timeout: 10000, headers: { ...controllerAuthHeaders(getControllerSecret()), 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(body) } },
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
  if (kernelKind === 'singbox') {
    // sing-box 1.14.10 的 clash_api 对 PUT/PATCH /configs 只回 204 不生效（实测），SIGHUP 才会重载 -c 指定的配置文件
    const proc = child
    const externalPid = process.env.IMROCKET_STUDIO === '1' ? Number(coreState.pid) || 0 : 0
    if ((!proc || proc.exitCode !== null) && !externalPid) return
    try { if (externalPid && (!proc || proc.exitCode !== null)) process.kill(externalPid, 'SIGHUP'); else if (proc && proc.exitCode === null) proc.kill('SIGHUP') } catch { return }
    await new Promise((r) => setTimeout(r, 250))
    const ready = await waitReady(8000, () => externalPid > 0 || (proc ? proc.exitCode === null : false))
    if (!ready) throw new Error('sing-box 热载后 controller 未恢复')
    return
  }
  await apiRequestRaw('PUT', '/configs?force=true', JSON.stringify({ path: configPath() }), 'application/json')
}
function waitReady(ms: number, alive?: () => boolean, abortIf?: () => boolean): Promise<boolean> {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const tick = (): void => {
      if (alive && !alive()) { resolve(false); return }
      if (abortIf && abortIf()) { resolve(false); return }
      apiGet('/version', 2500)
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

/** 列出当前系统 utun 设备（macOS TUN 启动校验用） */
function listUtunDevices(): string[] {
  try {
    const out = execFileSync('/sbin/ifconfig', ['-l'], { encoding: 'utf8', timeout: 3000 })
    return String(out || '').trim().split(/\s+/).filter((x) => /^utun\d+$/.test(x))
  } catch { return [] }
}

/** 本项目可能使用过的用户数据目录（品牌更名/旧版残留内核仍可能占用端口） */
function ownedCoreHomeDirs(): string[] {
  const cur = coreHome()
  const dirs = [cur]
  const own = path.basename(cur)
  // 只有正式品牌目录才把旧品牌目录算作自己的遗留内核；隔离测试/开发实例只匹配自己的 userData
  if (own === 'iMrocket' || own === '梦火箭' || own === 'imrocket' || own === 'xiaohuojian') {
    let base = ''
    try { base = app.getPath('appData') } catch { /* 忽略 */ }
    if (base) for (const n of ['iMrocket', '梦火箭', 'xiaohuojian', 'imrocket', '梦小火箭']) dirs.push(path.join(base, n))
  }
  return Array.from(new Set(dirs.filter(Boolean)))
}

interface StaleCoreProc { pid: number; uid: number; cmd: string }

/** 启动阶段端口瞬时占用（如 TUN 提权内核刚退出留下的跨用户 TIME_WAIT）的最长等待窗口 */
export const BIND_RETRY_WINDOW_MS = 18000
/** TUN 启动后等待 /configs 真正生效（utun 设备创建可能晚于 /version）的最长时间 */
export const TUN_READY_VERIFY_MS = 8000
/** 高负载宿主上 root wrapper fork/exec mihomo 可能 5–10 秒，PID 文件轮询窗口放宽到 30 秒 */
export const ELEVATED_PID_WAIT_MS = 30000

/** 判断命令行是否为本项目随包发布、以 -d 指定数据目录的 mihomo 内核（含 mihomo-x64 / mihomo-arm64 架构后缀） */
export function isMihomoCoreCommand(cmd: string): boolean {
  return isMihomoCoreCommandImpl(cmd)
}

/** Windows 下本应用可能遗留/在跑的内核进程（PowerShell CIM 读取 PID 与命令行，仅匹配 mihomo / sing-box 可执行名） */
function windowsCoreProcesses(): Array<{ pid: number; cmd: string }> {
  if (process.platform !== 'win32') return []
  try {
    // 每行用 UTF-8 Base64 回传：中文用户名/路径在 PowerShell 5.1 默认代码页下也不会乱码
    const script = 'Get-CimInstance Win32_Process | Where-Object { ($_.Name -like "mihomo*" -or $_.Name -like "sing-box*") -and $_.CommandLine } | ForEach-Object { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$_.ProcessId + "|" + [string]$_.CommandLine)) }'
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf-8', timeout: 8000, windowsHide: true })
    const list: Array<{ pid: number; cmd: string }> = []
    for (const raw of String(out || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
      let line = ''
      try { line = Buffer.from(raw, 'base64').toString('utf-8') } catch { continue }
      const m = line.match(/^(\d+)\|(.+)$/)
      if (m) list.push({ pid: Number(m[1]), cmd: m[2] })
    }
    return list
  } catch { return [] }
}

/** 把命令行里的 Windows 引号去掉，方便与数据目录路径比较 */
function normalizeWinCmd(cmd: string): string {
  return String(cmd || '').replace(/"/g, '')
}

/** 找到本应用遗留的 mihomo 进程（只认 mihomo 且 -d 指向本项目用户数据目录，避免误伤其他代理软件） */
function findStaleCoreProcesses(): Promise<StaleCoreProc[]> {
  return new Promise((resolve) => {
    const homes = ownedCoreHomeDirs()
    const mePid = process.pid
    if (process.platform === 'win32') {
      const list: StaleCoreProc[] = []
      for (const p of windowsCoreProcesses()) {
        if (!p.pid || p.pid === mePid || p.pid === coreState.pid || (child && p.pid === child.pid)) continue
        if (!isOwnedCoreCommand(p.cmd, homes.map((h) => h.replace(/\\/g, '\\\\')).concat(homes))) continue
        list.push({ pid: p.pid, uid: -1, cmd: p.cmd })
      }
      resolve(list)
      return
    }
    execFile('/bin/ps', ['-axo', 'pid=,uid=,command='], { encoding: 'utf-8', maxBuffer: 4 * 1024 * 1024 }, (err, out) => {
      if (err) { resolve([]); return }
      const list: StaleCoreProc[] = []
      for (const raw of String(out || '').split('\n')) {
        const m = raw.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)
        if (!m) continue
        const pid = Number(m[1])
        const uid = Number(m[2])
        const cmd = m[3]
        if (!pid || pid === mePid || pid === coreState.pid || (child && pid === child.pid)) continue
        // v0.9.0：同时识别本应用遗留的 mihomo（-d）与 sing-box（-D ... run）进程
        if (!isOwnedCoreCommand(cmd, homes)) continue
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
  if (process.platform === 'win32') {
    const pids = stale.map((p) => p.pid).filter((n) => Number.isInteger(n) && n > 0)
    // Windows 旧内核可能以管理员身份运行：交给即将拉起的 UAC 包装器一并结束，避免普通权限杀不掉
    if (deferRoot) return pids
  }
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
    // launchd 作业可能托管旧版提权内核（gui 用户域或 system 域）；一并撤掉并清理 plist，防止再次拉起
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501
    const cmd = 'launchctl bootout gui/' + uid + '/' + ELEVATED_LABEL + ' >/dev/null 2>&1 || true; launchctl remove ' + ELEVATED_LABEL + ' >/dev/null 2>&1 || true; launchctl bootout system/' + ELEVATED_LABEL + ' >/dev/null 2>&1 || true; rm -f ' + shQuote(elevatedPlistPath()) + '; kill -TERM ' + pids + ' >/dev/null 2>&1 || true; sleep 0.3; kill -KILL ' + pids + ' >/dev/null 2>&1 || true'
    await adminRun(cmd, ADMIN_PROMPTS.cleanup)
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

let startInFlight: Promise<void> | null = null
export async function startCore(): Promise<void> {
  if (child) return
  // 防止崩溃后的 2 秒自动重连与健康守护同拍触发两次并发启动（会互相抢端口/覆盖 child 状态）
  if (startInFlight) return startInFlight
  startInFlight = doStartCore(true).finally(() => { startInFlight = null })
  return startInFlight
}

/** 配置预校验缓存：配置内容 + 内核二进制大小/mtime 完全一致时跳过重复的 `mihomo -t`（约 200-400ms） */
function configVerifyCachePath(): string { return path.join(coreHome(), '.config-verified.json') }
function configVerifyKey(kernel: KernelKind, cfgFile: string, bin: string): string | null {
  try {
    const st = fs.statSync(bin)
    const cfg = fs.readFileSync(cfgFile)
    return crypto.createHash('sha256')
      .update(kernel + '\0' + st.size + '\0' + Math.trunc(st.mtimeMs) + '\0')
      .update(cfg)
      .digest('hex')
  } catch { return null }
}
function isConfigVerified(kernel: KernelKind, key: string | null): boolean {
  if (!key) return false
  try {
    const raw = JSON.parse(fs.readFileSync(configVerifyCachePath(), 'utf-8'))
    return !!raw && raw.kernel === kernel && raw.key === key
  } catch { return false }
}
function saveConfigVerified(kernel: KernelKind, key: string | null): void {
  if (!key) return
  try { fs.writeFileSync(configVerifyCachePath(), JSON.stringify({ kernel, key }), { encoding: 'utf-8', mode: 0o600 }) } catch { /* 缓存写失败不影响启动 */ }
}

async function doStartCore(allowRetry: boolean): Promise<void> {
  if (child) return
  const kernel = kernelKind
  const bin = coreBin(kernel)
  const cfgFile = configPath(kernel)
  if (!fs.existsSync(bin)) throw new Error((kernel === 'singbox' ? 'sing-box 内核二进制不存在: ' : '内核二进制不存在: ') + bin)
  if (!fs.existsSync(cfgFile)) throw new Error('配置不存在: ' + cfgFile)
  const verifyKey = configVerifyKey(kernel, cfgFile, bin)
  if (isConfigVerified(kernel, verifyKey)) {
    traceStartup('core-validate-cached')
  } else {
    traceStartup('core-validate-begin')
    const cfgErr = validateConfig(kernel)
    traceStartup('core-validate-done')
    if (cfgErr) {
      coreState.lastError = '配置校验失败：' + cfgErr
      throw new Error(coreState.lastError)
    }
    saveConfigVerified(kernel, verifyKey)
  }
  // 断网保护阻断服务器占着混合端口时必须先让出，否则 preflightCorePorts 会误判端口被占用
  try { await coreBeforeSpawnHook?.() } catch { /* 释放失败不阻断启动，由后续 preflight 报错 */ }
  traceStartup('core-preflight-begin')
  await preflightCorePorts()
  traceStartup('core-preflight-done')
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null }
  stopLifecycleGuard()
  intentionalStop = false
  let started = false
  let fatalBind = false
  // v0.9.0：mihomo `-d <home> -f <config.yaml>`；sing-box `-D <home> -c <config.json> run`
  const proc = spawn(bin, kernelRunArgs(kernel, coreHome(), cfgFile), { stdio: ['ignore', 'pipe', 'pipe'] })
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
        try { notify('iMrocket内核异常退出', '退出码 ' + code + '，2 秒后自动重连', true) } catch { /* 通知失败不影响重连 */ }
        if (restartTimer) clearTimeout(restartTimer)
        restartTimer = setTimeout(() => { restartTimer = null; startCore().catch((e) => { coreState.lastError = String(e) }) }, 2000)
      }
    }
  })
  traceStartup('core-spawned')
  const ok = await waitReady(30000, () => child === proc && proc.exitCode === null, () => fatalBind)
  traceStartup('core-wait-ready-done')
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
    // 刚切完 TUN/重启时端口可能还在收尾：先等进程退出；若没有活跃监听（端口处于 TIME_WAIT，
    // 尤其是刚停掉的 root TUN 内核留下的跨用户 TIME_WAIT），macOS 要等约 15 秒才允许重新绑定，
    // 期间循环重试而不是立刻报「端口被占用」。
    if (fatalBind && allowRetry) {
      // 这里必须直接看 proc 自身是否退出：child 在上面已被清空，若只看 child 会立刻跳过等待，
      // 把刚被我们 SIGKILL、尚在收尾的半死进程误判成“端口被其他程序占用”，从而放弃重试。
      const exitedAt = Date.now()
      while (proc.exitCode === null && Date.now() - exitedAt < 1500) {
        await new Promise((r) => setTimeout(r, 80))
      }
      const retryDeadline = Date.now() + BIND_RETRY_WINDOW_MS
      let listenerSince = 0
      while (Date.now() < retryDeadline) {
        const busy = await Promise.all([portListening(mixedPortValue), portListening(getControllerPort())])
        if (busy[0] || busy[1]) {
          // 真被别的监听进程占着：给 2 秒退出宽限，仍占用就明确失败；TIME_WAIT 不可 connect，不会走到这里
          if (!listenerSince) listenerSince = Date.now()
          if (Date.now() - listenerSince > 2000) throw new Error(coreState.lastError || '端口被占用')
          await new Promise((r) => setTimeout(r, 150))
          continue
        }
        listenerSince = 0
        try {
          return await doStartCore(false)
        } catch (retryErr: any) {
          const msg = String((retryErr && retryErr.message) || retryErr)
          if (!/内核端口绑定失败/.test(msg)) throw retryErr
          coreState.lastError = msg
        }
        await new Promise((r) => setTimeout(r, 800))
      }
      throw new Error(coreState.lastError || '内核端口绑定失败')
    }
    throw new Error(coreState.lastError)
  }
  started = true
  coreState.running = true
  coreState.startedAt = Date.now()
  coreState.lastError = ''
  try { const v = await apiGet('/version', 1500); coreState.version = (v && v.version) || '' } catch { /* 版本号读不到不影响运行 */ }
  try { await coreReadyHook?.() } catch { /* 就绪钩子失败不影响运行 */ }
  startLifecycleGuard(proc.pid ?? coreState.pid)
}

export async function stopCore(): Promise<void> {
  intentionalStop = true
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null }
  stopLifecycleGuard()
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


/** 通过原生中文授权助手获取管理员权限并执行命令；失败原因翻译成中文后抛出 */
async function adminRun(command: string, prompt: string): Promise<string> {
  pushLog('[auth] 请求管理员授权: ' + command.slice(0, 90))
  try {
    return await runAdminCommand(command, prompt)
  } catch (e: any) {
    throw new Error(describeAdminAuthError((e && e.message) || e))
  }
}

/** 是否启用持久化助手：打包态且随包二进制存在；开发态需显式 IMROCKET_USE_HELPER=1 才启用 */
function helperExpected(): boolean {
  if (!resolveHelperDaemon()) return false
  return !!app.isPackaged || process.env.IMROCKET_USE_HELPER === '1'
}

/**
 * 确保持久化助手已安装且配置匹配当前内核路径/数据目录。
 * 返回 true 表示本次 TUN 内核由助手托管；false 表示走旧的一次性授权 wrapper。
 * 首次安装仍弹一次系统管理员授权（复用原生中文授权助手），之后所有 TUN 启停都免密。
 */
/** 仅安装/修复持久化特权助手（供一次性 worker 调用；安装后不启动内核，由原生壳通过助手 socket 以自身 PID 启动） */
export async function ensurePersistentHelperForCurrentSettings(): Promise<boolean> {
  return await ensurePersistentHelper(coreBin(), coreHome())
}

async function ensurePersistentHelper(bin: string, home: string): Promise<boolean> {
  if (!helperExpected()) return false
  if (await helperMatches(bin, home)) return true
  const src = resolveHelperDaemon()
  if (!src) return false
  const uid = typeof process.getuid === 'function' ? process.getuid() : 501
  const cmd = buildHelperInstallCommand({
    uid,
    home,
    bin,
    config: configPath(),
    stopfile: stopFlagPath(),
    socket: '/var/run/imrocket-helper.sock'
  }, src)
  pushLog('[helper] 安装持久化特权助手（首次需要管理员授权，此后 TUN 启停不再弹窗）')
  await adminRun(cmd, ADMIN_PROMPTS.helper)
  const ready = await waitHelperReady(bin, home, 6000)
  if (!ready) throw new Error('持久化助手安装后未就绪，请在「系统设置 → 隐私与安全性」检查后台项目后重试')
  pushLog('[helper] 持久化特权助手就绪 protocol=' + ready.protocol + ' bin=' + path.basename(bin))
  return true
}

/** 当前 TUN 内核是否由持久化助手托管（供 index.ts 监控内核崩溃与 pf 断网保护） */
export function isPersistentHelperActive(): boolean {
  return helperBackend
}

/** 持久化助手报告 TUN 内核意外退出：重置核心运行标志，保留 helperBackend 以便还能经助手解除断网保护/重启 */
export function markElevatedCoreLost(): void {
  elevatedStarted = false
  elevatedJobSubmitted = false
  coreState.running = false
  coreState.pid = 0
  child = null
  stopLifecycleGuard()
  // 清掉陈旧 PID 文件，防止后续停止流程拿它去 kill 已被系统复用的无关进程
  try { fs.rmSync(elevatedPidPath(), { force: true }) } catch { /* 忽略 */ }
}

function shQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'"
}

/** 历史 launchd 标签：仅用于清理 v0.9.0 用户域 job / v0.9.1 LaunchDaemon 残留；现行提权走 detached root wrapper */
export const ELEVATED_LABEL = 'com.xiaohuojian.core'
export const ELEVATED_PLIST_DIR = '/Library/LaunchDaemons'
export function elevatedPlistPath(label = ELEVATED_LABEL): string {
  return ELEVATED_PLIST_DIR + '/' + label + '.plist'
}

export interface ElevatedLaunchOpts {
  bin: string
  home: string
  config: string
  appPid: number
  stopFile: string
  label?: string
}

/**
 * 提权内核的 shell 包装脚本（纯函数导出便于单测）：
 *  - 第一件事校验 `id -u`：不是 0 直接写日志失败退出，绝不允许用户域任务冒充 TUN 内核；
 *  - 脚本内不含单引号，可安全嵌入 root shell 的单引号 `sh -c '...'` 中；
 *  - 以 root 运行 mihomo，同时盯住主程序 PID 消失 / 普通用户写入 core.stop 两个退出条件；
 *  - 收尾清理内核、PID/stop 文件及历史遗留 LaunchDaemon plist。
 */
export function elevatedWrapperScript(): string {
  return 'umask 022; BIN="$1"; H="$2"; CFG="$3"; APP="$4"; STOP="$5"; LABEL="$6"; PIDFILE="$H/core-elevated.pid"; LOG="$H/core-elevated.log"; ' +
    'UID_NOW="$(id -u)"; ' +
    'if [ "$UID_NOW" != "0" ]; then printf "[wrapper] %s uid=%s 不是 root，拒绝启动（必须由管理员授权会话以 uid 0 运行）\n" "$(date +%Y-%m-%dT%H:%M:%S)" "$UID_NOW" >> "$LOG" 2>/dev/null; exit 1; fi; ' +
    'printf "[wrapper] %s uid=%s 通过管理员授权会话启动 %s\n" "$(date +%Y-%m-%dT%H:%M:%S)" "$UID_NOW" "$LABEL" >> "$LOG"; ' +
    'if [ -e "$STOP" ]; then rm -f "$STOP" "$PIDFILE" "/Library/LaunchDaemons/$LABEL.plist"; exit 0; fi; ' +
    'rm -f "$PIDFILE"; case "$CFG" in *.json) touch "$H/singbox-cache.db" 2>/dev/null; chmod 0666 "$H/singbox-cache.db" 2>/dev/null; "$BIN" -D "$H" -c "$CFG" run >> "$LOG" 2>&1 & MPID=$!;; *) "$BIN" -d "$H" -f "$CFG" >> "$LOG" 2>&1 & MPID=$!;; esac; echo "$MPID" > "$PIDFILE"; ' +
    'cleaned=0; cleanup() { [ "$cleaned" = 1 ] && return; cleaned=1; kill -TERM "$MPID" 2>/dev/null; sleep 0.6; kill -KILL "$MPID" 2>/dev/null; wait "$MPID" 2>/dev/null; rm -f "$STOP" "$PIDFILE" "/Library/LaunchDaemons/$LABEL.plist"; }; ' +
    'trap "cleanup; exit 0" TERM INT HUP; while kill -0 "$MPID" 2>/dev/null && kill -0 "$APP" 2>/dev/null && [ ! -e "$STOP" ]; do sleep 0.3; done; cleanup; exit 0'
}

/**
 * 构造一次管理员授权内完成的启动命令：
 *  - 提权 shell 本身是 uid 0，直接 nohup 拉起 root 包装器（脱离授权 helper 持续存活），
 *    绕开 LaunchDaemon / xpcproxy 在高负载下 50+ 秒的启动延迟；
 *  - 开头仍做一次旧版清理：bootstrap 过的 system 域 job、/Library/LaunchDaemons plist、gui 用户域旧 job；
 *  - 清理旧 root 内核与陈旧 stop/pid 文件，避免上一个失败 attempt 的 stop 文件把新包装器立刻劝退。
 */
export function buildElevatedLaunchCommand(opts: ElevatedLaunchOpts & { killPids?: number[]; appUid?: number }): string {
  const label = opts.label || ELEVATED_LABEL
  const plistPath = elevatedPlistPath(label)
  const logQ = shQuote(opts.home + '/core-elevated.log')
  const stamp = '$(/bin/date +%Y-%m-%dT%H:%M:%S)'
  const pids = (opts.killPids || []).filter((n) => Number.isInteger(n) && n > 0)
  const appUid = Number.isInteger(opts.appUid) && (opts.appUid as number) > 0 ? (opts.appUid as number) : (typeof process.getuid === 'function' ? process.getuid() : 501)
  let prefix = 'umask 022; if [ "$(id -u)" != "0" ]; then echo "' + stamp + ' [launch] 提权 shell uid=$(id -u) 不是 root，拒绝启动" >> ' + logQ + ' 2>/dev/null; exit 97; fi; '
  // 兼容清理历史 launchd 残留：v0.9.0 落在 gui 用户域的 job、v0.9.1 试过的 system LaunchDaemon
  prefix += '/bin/launchctl bootout system/' + label + ' >/dev/null 2>&1 || true; /bin/launchctl bootout gui/' + appUid + '/' + label + ' >/dev/null 2>&1 || true; /bin/launchctl remove ' + label + ' >/dev/null 2>&1 || true; /bin/rm -f ' + shQuote(plistPath) + '; '
  if (pids.length) {
    const list = pids.join(' ')
    prefix += 'kill -TERM ' + list + ' >/dev/null 2>&1 || true; sleep 0.4; kill -KILL ' + list + ' >/dev/null 2>&1 || true; sleep 0.2; '
  }
  // 兜底：扫掉任何仍以 root 运行、使用本用户数据目录的 mihomo，避免旧 job 重启后占住 7897/9090
  const homeQ = shQuote(opts.home)
  const scan = '/bin/ps -axo pid=,uid=,command= | /usr/bin/awk -v h=' + homeQ + " '$2==0 && ((/mihomo/ && index($0,\" -d \" h \" \")) || (/sing-box/ && index($0,\" -D \" h \" \"))) {print $1}'"
  prefix += 'for p in $(' + scan + '); do kill -TERM "$p" 2>/dev/null || true; done; sleep 0.3; for p in $(' + scan + '); do kill -KILL "$p" 2>/dev/null || true; done; '
  // 清掉上次超时留下的 stop/pid：否则新 wrapper 一启动就会看到 stop 立刻退出（真机踩过这个竞态）
  prefix += '/bin/rm -f ' + shQuote(opts.stopFile) + ' ' + shQuote(opts.home + '/core-elevated.pid') + '; '
  const wrapperQ = "'" + elevatedWrapperScript() + "'"
  const detached = '/usr/bin/nohup /bin/sh -c ' + wrapperQ + ' xhj ' + shQuote(opts.bin) + ' ' + shQuote(opts.home) + ' ' + shQuote(opts.config) + ' ' + String(opts.appPid) + ' ' + shQuote(opts.stopFile) + ' ' + label + ' </dev/null >/dev/null 2>&1 &'
  return prefix + detached
}

/** 以管理员权限启动内核（TUN 模式需要 root 才能创建 utun 设备与路由）
 *
 * 为什么用「授权 shell 里 nohup detached root wrapper」：
 * 1) 授权 shell 本身是 uid 0，nohup + 重定向让 wrapper 脱离 helper 持续存活；
 * 2) 不再走 launchctl submit / system LaunchDaemon：前者会落到 gui 用户域（uid 501），
 *    后者在高负载宿主上被 xpcproxy 启动延迟 50+ 秒拖到超时；
 * 3) 包装器为主程序 PID 与 core.stop 文件兜底，退出/切 TUN 无需再次输入密码。
 */
let elevatedStartInFlight: Promise<void> | null = null
export async function startCoreElevated(opts?: { skipGuard?: boolean }): Promise<void> {
  if (elevatedStartInFlight) return elevatedStartInFlight
  elevatedStartInFlight = doStartCoreElevated(opts).finally(() => { elevatedStartInFlight = null })
  return elevatedStartInFlight
}

async function doStartCoreElevated(opts?: { skipGuard?: boolean }): Promise<void> {
  if (process.platform !== 'darwin' && process.platform !== 'win32') throw new Error('TUN 模式当前支持 macOS / Windows；Linux 请使用系统代理模式。')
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
  try { await coreBeforeSpawnHook?.() } catch { /* 忽略 */ }
  const deferredRoot = await preflightCorePorts({ deferRootKill: true })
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
  const utunsBefore = process.platform === 'darwin' ? listUtunDevices() : []
  const winTunBefore = process.platform === 'win32' ? new Set(listWindowsTunIfaces()) : new Set<string>()
  for (const f of [stopFlagPath(), elevatedPidPath(), elevatedLogPath()]) { try { fs.rmSync(f, { force: true }) } catch { /* 忽略 */ } }
  if (process.platform === 'win32') {
    // Windows：UAC 拉起隐藏管理员 PowerShell 包装器，由它启动内核并监听 stop 文件/主程序退出
    await launchWindowsElevatedCore(bin, coreHome(), configPath(), deferredRoot)
  } else {
  // v1.0：优先走持久化特权助手（首次安装弹一次管理员授权，之后免密）；未打包/无助手/助手不可用时回退旧 wrapper
  let helper = false
  try {
    helper = await ensurePersistentHelper(bin, coreHome())
  } catch (e: any) {
    const msg = String((e && e.message) || e)
    // 用户主动取消管理员授权时不再二次弹窗；其余助手安装异常回退一次性授权，避免把 TUN 完全堵死
    if (/取消|管理员授权组件缺失/.test(msg)) throw e
    pushLog('[helper] 持久化助手安装失败，回退一次性授权：' + msg)
    helper = false
  }
  if (helper) {
    helperBackend = true
    const r = await helperStart(process.pid)
    if (!r.ok) {
      pushLog('[helper] 持久化助手启动内核失败，回退一次性授权：' + (r.error || '未知原因'))
      helperBackend = false
      helper = false
    } else {
      elevatedJobSubmitted = true
      if (r.corePid) coreState.pid = r.corePid
    }
  }
  if (!helper) {
    elevatedJobSubmitted = true
    const cmd = buildElevatedLaunchCommand({
      bin,
      home: coreHome(),
      config: configPath(),
      appPid: process.pid,
      stopFile: stopFlagPath(),
      killPids: deferredRoot
    })
    try {
      await adminRun(cmd, ADMIN_PROMPTS.tun)
    } catch (e) {
      // 授权超时/中断时 root wrapper 可能已经启动：写 stop 文件并立即收尾，避免与普通内核抢端口
      try { fs.mkdirSync(coreHome(), { recursive: true }); fs.writeFileSync(stopFlagPath(), String(Date.now())) } catch { /* 忽略 */ }
      try { await stopCoreElevated({ allowPrompt: false, waitMs: 1800 }) } catch { /* 忽略 */ }
      throw e
    }
  }
  }
  // 只认包装器写出的 root 内核 PID 文件，避免把同目录的普通内核误当提权内核；
  // 高负载宿主上 fork/exec mihomo 可能要 5–10 秒：轮询 30 秒，期间不反复同步 ps，超时才扫一次兜底
  const t0 = Date.now()
  const winExitFile = path.join(coreHome(), 'core-elevated.exit')
  while (Date.now() - t0 < ELEVATED_PID_WAIT_MS) {
    coreState.pid = readElevatedPid()
    if (coreState.pid > 0) break
    if (process.platform === 'win32' && fs.existsSync(winExitFile)) break
    await new Promise((r) => setTimeout(r, 200))
  }
  if (coreState.pid <= 0) coreState.pid = findCorePid(bin, coreHome(), true)
  if (coreState.pid <= 0 && process.platform === 'win32') coreState.pid = findCorePid(bin, coreHome(), false)
  // 双保险：macOS 校验 uid=0；Windows 校验命令行确实指向本应用内核与数据目录
  if (coreState.pid > 0) {
    if (process.platform === 'win32') {
      if (!pidIsElevatedCore(coreState.pid)) {
        archiveElevatedLog('提权内核 PID 校验失败 pid=' + coreState.pid)
        coreState.lastError = conciseTunError('内核未以管理员权限运行 pid=' + coreState.pid)
        await stopCoreElevated({ allowPrompt: false, waitMs: 1500 })
        throw new Error(coreState.lastError)
      }
    } else {
    const uid = pidUid(coreState.pid)
    if (uid > 0) {
      archiveElevatedLog('提权内核实际 uid=' + uid + '，不是 root，已中止')
      coreState.lastError = conciseTunError('内核未以管理员权限运行 uid=' + uid)
      await stopCoreElevated({ allowPrompt: false, waitMs: 1500 })
      throw new Error(coreState.lastError)
    }
    }
  }
  const alive = (): boolean => coreState.pid > 0 && isPidAlive(coreState.pid)
  const ok = await waitReady(60000, alive)
  if (!ok) {
    const gone = coreState.pid > 0 && !isPidAlive(coreState.pid)
    const baseMsg = gone ? 'TUN 内核启动失败（内核进程已退出）' : 'TUN 内核启动超时（可能 TUN 配置未生效或未获得管理员授权）'
    const tail = archiveElevatedLog(baseMsg)
    coreState.lastError = conciseTunError(baseMsg + ' ' + tail + ' ' + readElevatedLogTail(360))
    // 免授权收尾：写 stop 文件让包装器自己清理（包括撤掉 launchd job，避免 launchd 二次拉起占端口）
    await stopCoreElevated({ allowPrompt: false, waitMs: 2000 })
    throw new Error(coreState.lastError)
  }
  // 仅 /version 可访问还不够：必须确认 TUN 真正启用、代理端口真正监听，否则给出 root 内核原始日志。
  // mihomo 的 /version 会比 TUN 设备创建先就绪（utun 路由初始化慢几百毫秒），这里必须轮询等待，不能只查一次。
  let verifyErr = ''
  try {
    const verifyDeadline = Date.now() + TUN_READY_VERIFY_MS
    while (true) {
      if (kernelKind === 'singbox') {
        // sing-box 的 clash_api /configs 不返回 tun 与 mixed 端口（实测恒为 tun=null、mixed-port=0），
        // 改为校验：进程存活 + 混合端口真实监听 + 新 TUN 网卡出现（TUN 入站启动失败时进程会直接退出）。
        if (!alive()) {
          verifyErr = 'sing-box 进程已退出'
        } else {
          const portOk = await portListening(mixedPortValue)
          const newIface = process.platform === 'win32'
            ? (listWindowsTunIfaces().find((x) => !winTunBefore.has(x)) || '')
            : (process.platform === 'darwin' ? (listUtunDevices().find((x) => !utunsBefore.includes(x)) || '') : '')
          const tunUp = !!newIface
          if (portOk && tunUp) { verifyErr = ''; break }
          if (!portOk) verifyErr = 'sing-box 已启动但混合代理端口未监听（期望 ' + mixedPortValue + '）'
          else verifyErr = process.platform === 'win32'
            ? 'sing-box 已启动但尚未创建 Windows TUN 虚拟网卡（TUN 未真正生效）'
            : 'sing-box 已启动但尚未创建 utun 设备（TUN 未真正生效）'
        }
      } else {
        try {
          const live = await apiGet('/configs', 2500)
          const tunOn = !!(live && live.tun && live.tun.enable === true)
          const mp = Number(live && (live['mixed-port'] ?? live.mixedPort ?? 0))
          const winTunUp = process.platform !== 'win32' || listWindowsTunIfaces().some((x) => !winTunBefore.has(x))
          if (tunOn && mp === mixedPortValue && winTunUp) { verifyErr = ''; break }
          if (!tunOn) verifyErr = 'mihomo 已启动但 TUN 未真正启用（tun.enable=false）'
          else if (!winTunUp) verifyErr = 'mihomo 已启动但尚未创建 Windows TUN 虚拟网卡（TUN 未真正生效，请检查 wintun.dll 与管理员权限）'
          else verifyErr = '代理端口未按预期监听（期望 ' + mixedPortValue + '，实际 ' + mp + '）'
        } catch (e: any) {
          verifyErr = '读取运行配置失败：' + String((e && e.message) || e)
        }
      }
      if (Date.now() >= verifyDeadline) break
      await new Promise((r) => setTimeout(r, 200))
    }
  } catch (e: any) {
    verifyErr = '读取运行配置失败：' + String((e && e.message) || e)
  }
  if (verifyErr) {
    const tail = archiveElevatedLog('TUN 校验失败：' + verifyErr)
    coreState.lastError = conciseTunError(verifyErr + ' ' + tail + ' ' + readElevatedLogTail(360))
    await stopCoreElevated({ allowPrompt: false, waitMs: 2000 })
    throw new Error(coreState.lastError)
  }
  elevatedStarted = true
  elevatedJobSubmitted = true
  coreState.running = true
  coreState.startedAt = Date.now()
  coreState.lastError = ''
  try { const v = await apiGet('/version', 1500); coreState.version = (v && v.version) || '' } catch { /* 版本号读不到不影响运行 */ }
  try { await coreReadyHook?.() } catch { /* 就绪钩子失败不影响运行 */ }
}

/** 校验 pid 确实是本应用的 root 内核：uid=0 且命令行匹配当前内核二进制/数据目录。
 *  防陈旧 PID 文件 + PID 复用导致 root 误杀无关进程（第 83 轮 P2-9 修法，与 helperd.c pid_matches_core 同思路）。 */
export function pidIsElevatedCore(pid: number): boolean {
  if (!(Number.isFinite(pid) && pid > 0)) return false
  if (!isPidAlive(pid)) return false
  if (process.platform === 'win32') {
    try {
      const hit = windowsCoreProcesses().find((p) => p.pid === pid)
      if (!hit) return false
      const cmd = normalizeWinCmd(hit.cmd).toLowerCase()
      const bin = normalizeWinCmd(coreBin()).toLowerCase()
      const home = normalizeWinCmd(coreHome()).replace(/[\\/]+$/, '').toLowerCase()
      return cmd.startsWith(bin + ' ') && (!home || cmd.includes(home))
    } catch { return false }
  }
  if (pidUid(pid) !== 0) return false
  try {
    const cmd = execFileSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf-8' }).trim()
    if (!cmd) return false
    // 命令行必须指向当前内核二进制，且带本应用数据目录（-d <home> / -D <home>）
    const bin = coreBin()
    if (!cmd.startsWith(bin + ' ')) return false
    const home = coreHome()
    if (kernelKind === 'singbox') {
      return cmd.includes(' -D ' + home + ' ') && /\srun(\s|$)/.test(cmd)
    }
    return cmd.includes(' -d ' + home + ' ') && !/\s-t(\s|$)/.test(cmd)
  } catch { return false }
}

/** 读取包装器写出的提权内核 PID（确认进程还活着、uid=0 且命令行确实是自家内核，防 PID 复用误杀） */
function readElevatedPid(): number {
  try {
    const pid = Number(fs.readFileSync(elevatedPidPath(), 'utf-8').trim())
    if (!Number.isFinite(pid) || pid <= 0) return 0
    // Windows 轮询阶段先用轻量存活判断，避免每 200ms 启动一次 PowerShell 查命令行；拿到 PID 后再统一校验
    if (process.platform === 'win32') return isPidAlive(pid) ? pid : 0
    return pidIsElevatedCore(pid) ? pid : 0
  } catch { return 0 }
}

/** 从进程表里找内核 PID（不需要提权）；必须匹配真正的 mihomo 进程，排除 -t 校验与包装器 shell */
function findCorePid(bin: string, home?: string, rootOnly = false): number {
  if (process.platform === 'win32') return findCorePidWindows(bin, home, rootOnly)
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
      if (kernelKind === 'singbox') {
        // sing-box：<bin> -D <home> -c <config.json> run
        if (!cmd.includes(' -D ')) continue
        if (home && !cmd.includes(' -D ' + home + ' ')) continue
        if (!cmd.includes(' -c ')) continue
        if (!/\srun(\s|$)/.test(cmd)) continue
      } else {
        if (/\s-t(\s|$)/.test(cmd)) continue
        if (!cmd.includes(' -d ')) continue
        if (home && !cmd.includes(' -d ' + home + ' ')) continue
        if (!cmd.includes(' -f ')) continue
      }
      if (pid > 0) return pid
    }
    return 0
  } catch { return 0 }
}

/** Windows：用 PowerShell CIM 查进程命令行并匹配内核路径与数据目录 */
function findCorePidWindows(bin: string, home?: string, rootOnly = false): number {
  if (rootOnly) return 0
  const wantBin = normalizeWinCmd(bin).toLowerCase()
  const homeKey = home ? normalizeWinCmd(home).replace(/[\\/]+$/, '').toLowerCase() : ''
  for (const p of windowsCoreProcesses()) {
    // normalizeWinCmd 已去掉引号：路径即使带空格也能整段匹配（mihomo 用 -d / sing-box 用 -D）
    const cmd = normalizeWinCmd(p.cmd).toLowerCase()
    if (!cmd.startsWith(wantBin + ' ')) continue
    if (homeKey && !cmd.includes(' -d ' + homeKey)) continue
    if (p.pid > 0) return p.pid
  }
  return 0
}

/** 热改 TUN 开关（mihomo PATCH /configs）。已经在以 root 运行的核心里切换时用它 —— 不用重启、不用重新授权、不断网。 */
export async function setTunLive(enable: boolean, stack?: string): Promise<boolean> {
  // sing-box 1.14 的 clash_api 不支持 PATCH /configs 热改 TUN；返回 false 由调用方走重建配置 + 重启内核路径
  if (kernelKind === 'singbox') return false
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
  if (process.platform !== 'darwin' && process.platform !== 'win32') return
  // 普通内核模式（未提权）且没有提权启动记录时直接返回：不能清 child/状态，否则随后 stopCore() 会丢掉子进程句柄造成残留
  if (!isElevatedRunning() && !elevatedStarted && !elevatedJobSubmitted && !helperBackend) return
  if (process.platform === 'win32') { await stopCoreElevatedWindows(opts); return }
  // 持久化助手优先：通过 socket 收尾内核并解除 pf 断网保护，0 弹窗
  if (helperBackend) {
    try {
      const r = await helperStop()
      if (!r.ok) pushLog('[helper] 停止内核失败：' + (r.error || '未知错误'))
    } catch (e: any) {
      pushLog('[helper] 停止内核异常：' + String((e && e.message) || e))
    }
  }
  // 优先认包装器 PID 文件；不再把 coreState.pid 直接当提权内核 PID（失败回滚时它可能还是普通内核）
  const candidate = readElevatedPid() || (coreState.pid > 0 && coreState.pid !== (child && child.pid) ? coreState.pid : 0)
  // 只接受通过 uid=0 + 命令行校验的 PID；陈旧/复用 PID 一律丢弃（否则 adminRun 的 root kill 会误伤无关进程）
  const pid = candidate > 0 && pidIsElevatedCore(candidate) ? candidate : findCorePid(coreBin(), coreHome(), true)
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
    // 包装器已自行退出并撤掉 system 域作业与 plist；同用户下再调一次 bootout/remove 只是兜底
    try { execFileSync('/bin/launchctl', ['bootout', 'system/' + ELEVATED_LABEL], { stdio: 'ignore' }) } catch { /* 需要 root，忽略 */ }
    try { execFileSync('/bin/launchctl', ['remove', ELEVATED_LABEL], { stdio: 'ignore' }) } catch { /* 忽略 */ }
    try { fs.rmSync(elevatedPlistPath(), { force: true }) } catch { /* 仅 root 可删，包装器已删 */ }
    try { fs.rmSync(stopFlagPath(), { force: true }) } catch { /* 忽略 */ }
    try { fs.rmSync(elevatedPidPath(), { force: true }) } catch { /* 忽略 */ }
  } else if (opts?.allowPrompt !== false) {
    // 最后兜底：包装器异常时请求一次管理员授权撤 system 域 job + plist + kill，避免留下 TUN 后台残留
    try {
      const uid = typeof process.getuid === 'function' ? process.getuid() : 501
      const stopCmd = 'launchctl bootout system/' + ELEVATED_LABEL + ' >/dev/null 2>&1 || true; launchctl bootout gui/' + uid + '/' + ELEVATED_LABEL + ' >/dev/null 2>&1 || true; launchctl remove ' + ELEVATED_LABEL + ' >/dev/null 2>&1 || true; rm -f ' + shQuote(elevatedPlistPath()) + '; kill -TERM ' + pid + ' >/dev/null 2>&1 || true; sleep 0.5; kill -KILL ' + pid + ' >/dev/null 2>&1 || true'
      await adminRun(stopCmd, ADMIN_PROMPTS.cleanup)
      gone = await waitPidsGone([pid], 1500)
    } catch { /* 用户拒绝授权，由调用方决定是否提示 */ }
  }
  elevatedStarted = false
  elevatedJobSubmitted = false
  coreState.running = false
  coreState.pid = 0
  child = null
  stopLifecycleGuard()
}

async function stopCoreElevatedWindows(opts?: { allowPrompt?: boolean; waitMs?: number }): Promise<void> {
  const candidate = readElevatedPid() || (coreState.pid > 0 && coreState.pid !== (child && child.pid) ? coreState.pid : 0)
  const pid = candidate > 0 && pidIsElevatedCore(candidate) ? candidate : 0
  intentionalStop = true
  try { fs.writeFileSync(stopFlagPath(), String(Date.now())) } catch { /* 忽略 */ }
  let gone = pid > 0 ? await waitPidsGone([pid], opts?.waitMs ?? 4000) : true
  if (pid <= 0) {
    // 包装器刚提交还没写出 PID：等它看到 stop 文件后自行退出并清理
    const t0 = Date.now()
    const wait = Math.min(opts?.waitMs ?? 1500, 2000)
    while (fs.existsSync(stopFlagPath()) && Date.now() - t0 < wait) await new Promise((r) => setTimeout(r, 100))
    gone = !fs.existsSync(stopFlagPath())
  }
  if (!gone && opts?.allowPrompt !== false && pid > 0) {
    // 兜底：包装器异常时通过一次 UAC 强制结束内核
    try {
      await runWindowsElevation(`try { Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue } catch {}`)
      gone = await waitPidsGone([pid], 1500)
    } catch { /* 用户拒绝授权，由调用方决定是否提示 */ }
  }
  if (gone) {
    const home = coreHome()
    for (const f of [stopFlagPath(), elevatedPidPath(), path.join(home, 'core-elevated-wrapper.pid'), path.join(home, 'core-elevated.exit'), path.join(home, 'core-elevated.out.log'), path.join(home, 'core-elevated.err.log')]) {
      try { fs.rmSync(f, { force: true }) } catch { /* 忽略 */ }
    }
  }
  elevatedStarted = false
  elevatedJobSubmitted = false
  coreState.running = false
  coreState.pid = 0
  child = null
  stopLifecycleGuard()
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
  const bin = coreBin('mihomo')
  if (!fs.existsSync(bin)) return '内核二进制不存在'
  const r = spawnSync(bin, kernelCheckArgs('mihomo', coreHome(), cfgFile), { timeout: 60000, encoding: 'utf-8' })
  if (r.error) return '无法执行 mihomo -t：' + String(r.error.message || r.error)
  // stdout/stderr 都要看：mihomo 把 "test failed" 打在 stderr、错误日志也可能分开
  const out = String(r.stdout || '') + '\n' + String(r.stderr || '')
  return parseConfigTestOutput(out, r.status)
}

/** 解析 sing-box check 输出：exit 0 且无 FATAL/ERROR 才算通过，否则提取错误行 */
export function parseSingboxCheckOutput(output: string, exitCode: number | null): string | null {
  const out = String(output || '').trim()
  const badLine = out.split('\n').map((l) => l.trim()).filter((l) => /FATAL|ERROR/i.test(l)).pop()
  if (exitCode === 0 && !badLine) return null
  if (badLine) return badLine.replace(/^[A-Z]+\[\d+\]\s*/, '').slice(0, 500)
  const tail = out.split('\n').map((l) => l.trim()).filter(Boolean).slice(-3).join(' | ')
  return (tail || 'sing-box 配置校验失败') + (exitCode !== null && exitCode !== 0 ? ` (exit=${exitCode})` : '')
}

function runSingboxCheck(cfgFile: string): string | null {
  const bin = coreBin('singbox')
  if (!fs.existsSync(bin)) return 'sing-box 内核二进制不存在'
  const r = spawnSync(bin, kernelCheckArgs('singbox', coreHome(), cfgFile), { timeout: 60000, encoding: 'utf-8' })
  if (r.error) return '无法执行 sing-box check：' + String(r.error.message || r.error)
  const out = String(r.stdout || '') + '\n' + String(r.stderr || '')
  return parseSingboxCheckOutput(out, r.status)
}

/** 对给定配置文本跑当前内核的预校验；返回 null 表示可启动，否则返回错误文本。
 *  根因修复：之前在 coreHome()（生产目录）跑 mihomo -t，内核预校验会尝试打开正在运行的内核锁住的 cache.db（卡 1s 锁超时甚至失败）。
 *  改为使用独立临时目录（软链接内置 geo 库、不写生产 cache），零锁冲突、大幅提速。 */
export function validateConfigText(text: string): string | null {
  const kernel = kernelKind
  const tmpDir = fs.mkdtempSync(path.join(app.getPath('temp'), 'xhj-validate-'))
  const tmp = path.join(tmpDir, kernel === 'singbox' ? 'config.json' : 'config.yaml')
  try {
    // 软链接 geo 文件避免重复拷贝 20MB，同时禁止访问生产 cache.db
    const home = coreHome()
    for (const name of ['country.mmdb', 'geosite.dat', 'ASN.mmdb', 'geoip.metadb']) {
      try { fs.symlinkSync(path.join(home, name), path.join(tmpDir, name)) } catch { /* 不存在或权限受限时跳过 */ }
    }
    // cache.db 位于 -d 指定的工作目录，因此写入临时配置后 mihomo -t 只会操作 tmpDir/cache.db，绝不碰生产缓存
    fs.writeFileSync(tmp, String(text || ''), 'utf-8')
    return kernel === 'singbox' ? runSingboxCheckIn(tmpDir, tmp) : runMihomoTestIn(tmpDir, tmp)
  } catch (e: any) {
    return '配置预校验异常：' + String(e && e.message || e)
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

function runMihomoTestIn(homeDir: string, cfgFile: string): string | null {
  const bin = coreBin('mihomo')
  if (!fs.existsSync(bin)) return '内核二进制不存在'
  const r = spawnSync(bin, kernelCheckArgs('mihomo', homeDir, cfgFile), { timeout: 60000, encoding: 'utf-8' })
  if (r.error) return '无法执行 mihomo -t：' + String(r.error.message || r.error)
  return parseConfigTestOutput(String(r.stdout || '') + '\n' + String(r.stderr || ''), r.status)
}

function runSingboxCheckIn(homeDir: string, cfgFile: string): string | null {
  const bin = coreBin('singbox')
  if (!fs.existsSync(bin)) return 'sing-box 内核二进制不存在'
  const r = spawnSync(bin, kernelCheckArgs('singbox', homeDir, cfgFile), { timeout: 60000, encoding: 'utf-8' })
  if (r.error) return '无法执行 sing-box check：' + String(r.error.message || r.error)
  return parseSingboxCheckOutput(String(r.stdout || '') + '\n' + String(r.stderr || ''), r.status)
}

/** 用真实内核校验已生成配置（mihomo -t / sing-box check）；返回 null 表示可启动，否则返回错误文本 */
function validateConfig(kernel: KernelKind = kernelKind): string | null {
  const bin = coreBin(kernel)
  if (!fs.existsSync(bin)) return kernel === 'singbox' ? 'sing-box 内核二进制不存在' : '内核二进制不存在'
  return kernel === 'singbox' ? runSingboxCheck(configPath(kernel)) : runMihomoTest(configPath(kernel))
}
