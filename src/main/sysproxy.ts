import { execFile } from 'node:child_process'
import { app } from 'electron'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { serializeGuardSnapshot } from './lifecycle-guard'
import { DEFAULT_MIXED_PORT } from './defaults'

/** 单个协议（http/https/socks）的代理设置快照 */
export interface ProtoState {
  enabled: boolean
  server: string
  port: number
}

/** 一个网络服务（Wi-Fi / Ethernet / …）的完整代理快照 */
export interface SvcState {
  service: string
  http: ProtoState
  https: ProtoState
  socks: ProtoState
  /** GNOME 系统代理原始模式（none / manual / auto），仅 Linux 使用 */
  mode?: string
  /** Windows Internet Settings 原始 ProxyOverride，仅 Windows 使用 */
  proxyOverride?: string
}

const SET_CMD = { http: '-setwebproxy', https: '-setsecurewebproxy', socks: '-setsocksfirewallproxy' }
const OFF_CMD = { http: '-setwebproxystate', https: '-setsecurewebproxystate', socks: '-setsocksfirewallproxystate' }
const GET_CMD = { http: '-getwebproxy', https: '-getsecurewebproxy', socks: '-getsocksfirewallproxy' }
const KEYS = ['http', 'https', 'socks'] as const
/** 允许测试注入假 networksetup（生产默认系统路径；也供隔离实测自动接管/还原链路） */
const NS = process.env.IMROCKET_NETWORKSETUP || '/usr/sbin/networksetup'

// networksetup 在 macOS 上由 SystemConfiguration 串行处理，并发 10 个只会堆进程、吃内存还可能互相拖慢；
// 全局限流到 3 个，既保留并行收益又避免启动/刷新时的子进程风暴。
const NS_MAX_CONCURRENCY = 3
let nsActive = 0
const nsQueue: Array<() => void> = []
function runNs(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const start = (): void => {
      nsActive++
      execFile(NS, args, { timeout: 20000 }, (err, stdout, stderr) => {
        nsActive = Math.max(0, nsActive - 1)
        const next = nsQueue.shift()
        if (next) next()
        if (err) reject(new Error(stderr || err.message))
        else resolve(stdout)
      })
    }
    if (nsActive < NS_MAX_CONCURRENCY) start()
    else nsQueue.push(start)
  })
}

function run(cmd: string, args: string[]): Promise<string> {
  if (cmd === NS) return runNs(args)
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 20000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message))
      else resolve(stdout)
    })
  })
}

/**
 * Windows / Linux 系统代理适配（macOS 继续走 networksetup）。
 * 纯解析函数与可注入 exec 的执行函数分开，便于在 macOS 开发机上做行为回归测试。
 */
export type ProxyExec = (cmd: string, args: string[]) => Promise<string>
export const WIN_INET_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
export const WIN_PROXY_SERVICE = 'Windows 系统代理'
export const GNOME_PROXY_SERVICE = 'GNOME 系统代理'

/** 解析 `reg query` 单值输出，返回原始字符串值（找不到返回 null） */
export function parseRegQueryValue(out: string, name: string): string | null {
  const want = name.toLowerCase()
  for (const line of String(out || '').split(/\r?\n/)) {
    const t = line.trim()
    if (t.toLowerCase().slice(0, want.length) !== want) continue
    if (t.length > want.length && !/\s/.test(t[want.length])) continue
    const m = t.slice(want.length).trim().match(/^REG_[A-Z0-9_]+\s+(.*)$/i)
    if (m) return m[1].trim()
  }
  return null
}

export interface HostPort { host: string; port: number }

function parseHostPort(raw: string): HostPort | null {
  const s = String(raw || '').trim().replace(/^"|"$/g, '')
  if (!s) return null
  let host = ''
  let portStr = ''
  if (s.startsWith('[')) {
    const end = s.indexOf(']')
    if (end > 0 && s[end + 1] === ':') { host = s.slice(1, end); portStr = s.slice(end + 2) }
  } else {
    const i = s.lastIndexOf(':')
    if (i > 0) { host = s.slice(0, i); portStr = s.slice(i + 1) }
  }
  const port = Number(portStr)
  if (!host || !Number.isFinite(port) || port <= 0 || port > 65535) return null
  return { host, port }
}

/** 解析 Windows ProxyServer：支持 `host:port` 与 `http=...;https=...;socks=...` 两种写法 */
export function parseWindowsProxyServer(raw: string): Record<'http' | 'https' | 'socks', HostPort> {
  const out: Record<'http' | 'https' | 'socks', HostPort> = {
    http: { host: '', port: 0 }, https: { host: '', port: 0 }, socks: { host: '', port: 0 }
  }
  const text = String(raw || '').trim().replace(/^"|"$/g, '')
  if (!text) return out
  if (text.includes('=')) {
    for (const part of text.split(';')) {
      const i = part.indexOf('=')
      if (i < 0) continue
      const k = part.slice(0, i).trim().toLowerCase()
      const v = parseHostPort(part.slice(i + 1))
      if (v && (k === 'http' || k === 'https' || k === 'socks')) out[k] = v
    }
    return out
  }
  const v = parseHostPort(text)
  if (v) { out.http = { ...v }; out.https = { ...v }; out.socks = { ...v } }
  return out
}

/** 把三协议状态编码为 Windows ProxyServer 字符串（全空返回空串，表示删除该值） */
export function buildWindowsProxyServer(state: SvcState): string {
  const parts: string[] = []
  for (const k of KEYS) {
    const p = state[k]
    if (p.server || p.port) parts.push(k + '=' + p.server + ':' + p.port)
  }
  return parts.join(';')
}

/** 解析 gsettings get 的 GVariant 标量输出（'manual' / int32 7897 / @as [] 等） */
export function parseGsettingsValue(out: string): string {
  let s = String(out || '').trim()
  s = s.replace(/^(?:@\w+\s+|int32\s+|uint32\s+|int64\s+|uint64\s+|double\s+)/, '')
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    s = s.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, '\\')
  }
  return s
}

function gvariantString(s: string): string {
  return "'" + String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"
}

function regSet(exec: ProxyExec, name: string, value: string, type: 'REG_SZ' | 'REG_DWORD'): Promise<void> {
  if (value === '') {
    return exec('reg', ['delete', WIN_INET_KEY, '/v', name, '/f']).then(() => undefined).catch(() => undefined)
  }
  return exec('reg', ['add', WIN_INET_KEY, '/v', name, '/t', type, '/d', value, '/f']).then(() => undefined)
}

/** 通知 WinINet 立即刷新代理（InternetSetOption 37/39）；失败不推翻已写入的注册表值 */
async function notifyWindowsWinInet(exec: ProxyExec): Promise<void> {
  const script = [
    "$sig='[DllImport(\"wininet.dll\", SetLastError=true)] public static extern bool InternetSetOption(IntPtr hInternet, int dwOption, IntPtr lpBuffer, int dwBufferLength);'",
    '$n=Add-Type -MemberDefinition $sig -Name WinInet -Namespace IM -PassThru',
    '[void]$n::InternetSetOption([IntPtr]::Zero,39,[IntPtr]::Zero,0)',
    '[void]$n::InternetSetOption([IntPtr]::Zero,37,[IntPtr]::Zero,0)'
  ].join('; ')
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  try {
    await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded])
  } catch { /* 无 PowerShell 时注册表已写入，新开应用生效 */ }
}

async function snapshotWindowsProxy(exec: ProxyExec): Promise<SvcState> {
  const query = async (name: string): Promise<string | null> => {
    const out = await exec('reg', ['query', WIN_INET_KEY, '/v', name]).catch(() => '')
    return parseRegQueryValue(out, name)
  }
  const [enRaw, serverRaw, overrideRaw] = await Promise.all([
    query('ProxyEnable'), query('ProxyServer'), query('ProxyOverride')
  ])
  const enabled = !!enRaw && (/^0x1$/i.test(enRaw.trim()) || enRaw.trim() === '1')
  const map = parseWindowsProxyServer(serverRaw || '')
  const mk = (k: 'http' | 'https' | 'socks'): ProtoState => ({
    enabled: enabled && !!map[k].port && !!map[k].host,
    server: map[k].host,
    port: map[k].port
  })
  const out: SvcState = { service: WIN_PROXY_SERVICE, http: mk('http'), https: mk('https'), socks: mk('socks') }
  if (overrideRaw !== null) out.proxyOverride = overrideRaw
  return out
}

async function applyWindowsProxy(state: SvcState, exec: ProxyExec): Promise<void> {
  const anyOn = KEYS.some((k) => state[k].enabled)
  await regSet(exec, 'ProxyEnable', anyOn ? '1' : '0', 'REG_DWORD')
  await regSet(exec, 'ProxyServer', buildWindowsProxyServer(state), 'REG_SZ')
  if (state.proxyOverride !== undefined) await regSet(exec, 'ProxyOverride', state.proxyOverride, 'REG_SZ')
  await notifyWindowsWinInet(exec)
}

async function snapshotLinuxProxy(exec: ProxyExec): Promise<SvcState> {
  const read = async (key: string): Promise<string> => {
    const out = await exec('gsettings', ['get', 'org.gnome.system.proxy', key])
    return parseGsettingsValue(out)
  }
  let mode = ''
  try {
    mode = await read('mode')
  } catch {
    throw new Error('未检测到 GNOME 系统代理接口（gsettings）。请安装 gsettings 或在系统网络设置中手动配置代理。')
  }
  const mk = async (k: 'http' | 'https' | 'socks'): Promise<ProtoState> => {
    const [host, portRaw] = await Promise.all([
      read(k + '.host').catch(() => ''),
      read(k + '.port').catch(() => '0')
    ])
    const port = parseInt(portRaw, 10) || 0
    return { enabled: mode === 'manual' && !!host && port > 0, server: host, port }
  }
  const [http, https, socks] = await Promise.all([mk('http'), mk('https'), mk('socks')])
  return { service: GNOME_PROXY_SERVICE, http, https, socks, mode: mode || 'none' }
}

async function applyLinuxProxy(state: SvcState, exec: ProxyExec): Promise<void> {
  const set = (key: string, value: string): Promise<string> => exec('gsettings', ['set', 'org.gnome.system.proxy', key, value])
  try {
    for (const k of KEYS) {
      const p = state[k]
      await set(k + '.host', gvariantString(p.server || ''))
      await set(k + '.port', String(p.port || 0))
    }
    // 先写地址端口再切模式，避免系统代理短暂指向空地址/旧端口
    const mode = state.mode || (KEYS.some((k) => state[k].enabled) ? 'manual' : 'none')
    await set('mode', gvariantString(mode))
  } catch (e: any) {
    const port = state.http.port || state.https.port || state.socks.port || ''
    throw new Error('无法写入 GNOME 系统代理设置（' + String((e && e.message) || e) + '）。请确认已安装 gsettings 且运行在 GNOME 桌面；也可在系统网络设置中手动配置 HTTP/HTTPS 代理 127.0.0.1:' + (port || '混合端口'))
  }
}

export function platformProxyServiceName(platform: NodeJS.Platform = process.platform): string | null {
  if (platform === 'win32') return WIN_PROXY_SERVICE
  if (platform === 'linux') return GNOME_PROXY_SERVICE
  return null
}

/** 读取当前平台系统代理（macOS 请走 networksetup 路径，本函数只处理 Windows / Linux） */
export async function snapshotPlatformProxy(platform: NodeJS.Platform = process.platform, exec: ProxyExec = run): Promise<SvcState> {
  if (platform === 'win32') return snapshotWindowsProxy(exec)
  if (platform === 'linux') return snapshotLinuxProxy(exec)
  throw new Error('当前平台没有独立的系统代理适配器')
}

/** 把给定的精确状态写回当前平台系统代理（Windows 注册表 / Linux gsettings） */
export async function applyPlatformProxy(state: SvcState, platform: NodeJS.Platform = process.platform, exec: ProxyExec = run): Promise<void> {
  if (platform === 'win32') { await applyWindowsProxy(state, exec); return }
  if (platform === 'linux') { await applyLinuxProxy(state, exec); return }
  throw new Error('当前平台没有独立的系统代理适配器')
}

/** 快照文件路径（用户数据目录，跨会话保留，用于精确还原用户原有设置） */
function snapshotPath(): string {
  const dir = (() => { try { return app.getPath('userData') } catch { return process.cwd() } })()
  return path.join(dir, 'sysproxy-snapshot.json')
}

/** 生命周期守护脚本使用的 TSV 快照路径（不依赖 Electron，可在主进程被强杀后还原系统代理） */
export function guardSnapshotPath(): string {
  const dir = (() => { try { return app.getPath('userData') } catch { return process.cwd() } })()
  return path.join(dir, 'sysproxy-guard.tsv')
}

/** 列出所有网络服务（* 开头表示已停用，跳过） */
export async function listServices(): Promise<string[]> {
  const other = platformProxyServiceName()
  if (other) return [other]
  const out = await run(NS, ['-listallnetworkservices']).catch(() => '')
  return out
    .split('\n')
    .slice(1)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('*'))
}

/** 解析当前默认路由对应的网络服务名（Wi-Fi / Ethernet …）；失败返回 null，调用方回退为全服务判断 */
export async function activeServiceName(): Promise<string | null> {
  const other = platformProxyServiceName()
  if (other) return other
  try {
    const routeOut = await run('/sbin/route', ['-n', 'get', 'default'])
    const dm = routeOut.match(/interface:\s*(\S+)/)
    if (!dm) return null
    const dev = dm[1]
    const order = await runNs(['-listnetworkserviceorder'])
    let cur = ''
    for (const raw of order.split('\n')) {
      const line = raw.trim()
      const sm = line.match(/^\(\d+\)\s+(.+)$/)
      if (sm) { cur = sm[1].trim(); continue }
      if (cur && new RegExp('Device:\\s*' + dev.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\)').test(line)) return cur
    }
  } catch { /* 路由/服务顺序查询失败时回退 */ }
  return null
}

/** 读取单个服务的代理设置 */
export async function readService(svc: string): Promise<SvcState> {
  const otherSvc = platformProxyServiceName()
  if (otherSvc) {
    try { return await snapshotPlatformProxy() } catch {
      return { service: otherSvc, http: { enabled: false, server: '', port: 0 }, https: { enabled: false, server: '', port: 0 }, socks: { enabled: false, server: '', port: 0 } }
    }
  }
  const mk = async (k: 'http' | 'https' | 'socks'): Promise<ProtoState> => {
    const o = await run(NS, [GET_CMD[k], svc]).catch(() => '')
    // 按行解析：Server 为空时 \s* 会跨行把下一行 "Port: 0" 当成服务器地址（实测踩坑）
    const m = o.match(/^Server:[ \t]*(.*)$/m)
    const p = o.match(/^Port:[ \t]*(\d+)/m)
    return {
      enabled: /^Enabled:[ \t]*Yes/m.test(o),
      server: m ? m[1].trim() : '',
      port: p ? parseInt(p[1], 10) || 0 : 0
    }
  }
  // 三种协议只读查询互不影响，并行取可把「读取一个网络服务」的耗时降到约三分之一
  const [http, https, socks] = await Promise.all([mk('http'), mk('https'), mk('socks')])
  return { service: svc, http, https, socks }
}

let snapshotAllInflight: Promise<SvcState[]> | null = null

async function snapshotServicesNow(services?: string[]): Promise<SvcState[]> {
  const other = platformProxyServiceName()
  if (other) {
    try { return [await snapshotPlatformProxy()] } catch {
      return [{ service: other, http: { enabled: false, server: '', port: 0 }, https: { enabled: false, server: '', port: 0 }, socks: { enabled: false, server: '', port: 0 } }]
    }
  }
  const list = services && services.length ? services : await listServices()
  // 所有服务只读查询并行执行（原来逐服务串行会拖慢首页/设置页状态刷新 1~4 秒）；顺序仍按原服务列表返回
  return Promise.all(list.map(async (svc) => {
    try { return await readService(svc) } catch {
      return { service: svc, http: { enabled: false, server: '', port: 0 }, https: { enabled: false, server: '', port: 0 }, socks: { enabled: false, server: '', port: 0 } }
    }
  }))
}

/** 快照所有（或指定）网络服务的代理设置；全量读取并发调用合并为一次单飞，避免启动时多路调用各自拉起一套 networksetup */
export async function snapshotServices(services?: string[]): Promise<SvcState[]> {
  if (services && services.length) return snapshotServicesNow(services)
  if (snapshotAllInflight) return snapshotAllInflight
  snapshotAllInflight = snapshotServicesNow().finally(() => { snapshotAllInflight = null })
  return snapshotAllInflight
}

/** 把快照落盘（覆盖式，供关闭/退出时精确还原；同时写 TSV 供异常退出守护脚本读取） */
export function saveSnapshot(snap: SvcState[]): void {
  try { fs.writeFileSync(snapshotPath(), JSON.stringify(snap, null, 2)) } catch { /* 存不了也不能影响主流程 */ }
  try { fs.writeFileSync(guardSnapshotPath(), serializeGuardSnapshot(snap), 'utf-8') } catch { /* 存不了也不能影响主流程 */ }
}

/** 读取上次保存的快照 */
export function loadSnapshot(): SvcState[] | null {
  try {
    const raw = fs.readFileSync(snapshotPath(), 'utf-8')
    const arr = JSON.parse(raw)
    return Array.isArray(arr) && arr.length ? (arr as SvcState[]) : null
  } catch { return null }
}

/** 清除快照（还原成功后调用） */
export function clearSnapshot(): void {
  try { fs.unlinkSync(snapshotPath()) } catch { /* 本来就没有 */ }
  try { fs.unlinkSync(guardSnapshotPath()) } catch { /* 本来就没有 */ }
}

/**
 * 开启系统代理：对**所有**启用的网络服务都设置。
 * 只改一个服务会导致「走的网卡没设上代理 → 表现为连不上网」（实测踩坑）。
 */
export async function applyProxyAll(port: number, server = '127.0.0.1'): Promise<string[]> {
  const other = platformProxyServiceName()
  if (other) {
    const cur = await snapshotPlatformProxy().catch(() => null)
    const desired: SvcState = {
      service: other,
      ...(cur?.mode !== undefined ? { mode: 'manual' } : {}),
      ...(cur?.proxyOverride !== undefined ? { proxyOverride: cur.proxyOverride } : {}),
      http: { enabled: true, server, port },
      https: { enabled: true, server, port },
      socks: { enabled: true, server, port }
    }
    await applyPlatformProxy(desired)
    return [other]
  }
  const services = await listServices()
  const done: string[] = []
  for (const svc of services) {
    // 逐协议串行下发：netsetup 写入的是同一份系统配置，并发改写偶发互相覆盖/锁等待
    let failed = false
    for (const k of KEYS) {
      try { await run(NS, [SET_CMD[k], svc, server, String(port)]) } catch { failed = true }
    }
    if (!failed) done.push(svc)
  }
  return done
}

/** 是否为指向本应用混合端口的本机代理（含已关闭但字段仍残留的旧配置） */
export function isOwnProxyState(p: ProtoState | undefined, ourPort: number): boolean {
  if (!p || !ourPort || p.port !== ourPort) return false
  return isLoopbackProxyHost(p.server)
}

/**
 * 把当前系统代理读成「原始基线」：
 * 如果界面上还残留着指向本应用的条目（例如上次崩溃 / 旧版本只关了开关没清地址），
 * 一律归一化成「关闭 + 空白」，绝不能把 127.0.0.1:本应用端口 当成用户的原设置保存下来。
 * 其他代理软件（v2rayN 等）的地址/端口/开关原样保留。
 *
 * stale 为已确认「指向本机但无程序监听」的失效残留（旧版本/验收遗留），
 * 同样归一化为关闭空白，避免接管后再把死端口还原回去继续断网。
 */
export function normalizeBaselineSnapshot(snap: SvcState[], ourPort = DEFAULT_MIXED_PORT, stale?: Array<{ server: string; port: number }>): SvcState[] {
  const normHost = (s: string): string => String(s || '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  const staleTargets = new Set((stale || []).map((s) => normHost(s.server) + ':' + Number(s.port || 0)))
  return (snap || []).map((svc) => {
    const out: SvcState = {
      service: svc.service,
      http: { ...svc.http },
      https: { ...svc.https },
      socks: { ...svc.socks }
    }
    if (svc.proxyOverride !== undefined) out.proxyOverride = svc.proxyOverride
    if (svc.mode !== undefined) out.mode = svc.mode
    for (const k of KEYS) {
      const cur = out[k]
      const isStale = isLoopbackProxyHost(cur.server) && staleTargets.has(normHost(cur.server) + ':' + Number(cur.port || 0))
      // 任何本机回环代理（无论是本应用端口、关闭残留，还是 v2rayN 等留下的 127.0.0.1:10808）都不作为退出基线还原：
      // 这些端口退出时往往已无人监听，还原过去会把整机网络导向死端口；退出统一关闭并清空。
      // 远端公司代理配置（非回环地址）仍原样保留并还原。
      const localLoopback = isLoopbackProxyHost(cur.server)
      if (isOwnProxyState(cur, ourPort) || isStale || localLoopback) out[k] = { enabled: false, server: '', port: 0 }
    }
    // GNOME mode=manual 但三协议已全部归一化为关闭时，基线应落回 none，避免还原出一个“manual 但空代理”
    if (out.mode === 'manual' && !KEYS.some((k) => out[k].enabled)) out.mode = 'none'
    return out
  })
}

/** 把单个协议恢复到目标状态：先写回地址端口，再设置启用/关闭，关闭时也不给系统留本应用地址 */
async function restoreProto(svc: string, k: 'http' | 'https' | 'socks', st: ProtoState): Promise<void> {
  if (st.enabled && st.port) {
    await run(NS, [SET_CMD[k], svc, st.server || '127.0.0.1', String(st.port)])
    return
  }
  // 先关闭再写地址：networksetup -setwebproxy 会隐式启用代理，顺序反了会把系统代理
  // 短暂指向旧地址（死端口）造成瞬断。关闭目标里的本机残留地址一律清成空白，避免再被短暂启用。
  await run(NS, [OFF_CMD[k], svc, 'off'])
  const keepServer = !isLoopbackProxyHost(st.server) && (!!st.server || !!st.port)
  if (keepServer) await run(NS, [SET_CMD[k], svc, st.server, String(st.port || 0)])
  else await run(NS, [SET_CMD[k], svc, '', '0'])
  await run(NS, [OFF_CMD[k], svc, 'off'])
}

/**
 * 关闭系统代理 / 启动对账：关闭并清空本应用设置的系统代理，退出后绝不还原失效的本机回环代理。
 * 远端代理（公司代理等非回环地址）才按快照还原；任何 127.0.0.1/localhost/::1 快照一律清空。
 *
 * 安全约束：
 * 1) 快照里没有的当前网络服务：只清掉指向本应用端口的残留，不碰其他程序；
 * 2) 当前某个协议被其他程序启用（不是本应用端口）：即使它在旧快照里，也不覆盖 —
 *    用户可能在iMrocket崩溃/关闭期间改用了 v2rayN 等，退出时不能把对方配置冲掉；
 * 3) 传入显式 snap 时（如内核崩溃瞬时还原）不删磁盘快照；无参调用还原持久快照后清理文件；
 *    有服务还原失败时保留快照，下一次启动/退出可以重试。
 */
export async function restoreServices(snap?: SvcState[], opts?: { ourPort?: number; keepSnapshot?: boolean }): Promise<string[]> {
  const ourPort = opts?.ourPort || DEFAULT_MIXED_PORT
  const explicit = Array.isArray(snap) && snap.length > 0
  // 磁盘上的旧版快照可能带关闭态本机残留（127.0.0.1:10808 等）：还原前统一归一化，既不瞬断也不留脏配置
  const list = normalizeBaselineSnapshot(explicit ? (snap as SvcState[]) : (loadSnapshot() || []), ourPort)
  const other = platformProxyServiceName()
  if (other) {
    if (!list.length) {
      if (!explicit && !opts?.keepSnapshot) clearSnapshot()
      return []
    }
    const target = list.find((x) => x.service === other) || list[0]
    const clearDisk = (): void => { if (!explicit && !opts?.keepSnapshot) clearSnapshot() }
    let cur: SvcState | null = null
    try { cur = await snapshotPlatformProxy() } catch { cur = null }
    if (cur) {
      const same = KEYS.every((k) => cur![k].enabled === target[k].enabled &&
        String(cur![k].server || '').trim().toLowerCase() === String(target[k].server || '').trim().toLowerCase() &&
        Number(cur![k].port || 0) === Number(target[k].port || 0)) && (target.mode === undefined || cur.mode === target.mode)
      if (!same) {
        // 当前有不是本应用的启用代理（用户切换到 v2rayN 等）：不覆盖对方配置
        const foreign = KEYS.some((k) => cur![k].enabled && !isOwnProxyState(cur![k], ourPort))
        if (!foreign) {
          try {
            await applyPlatformProxy(target)
            clearDisk()
            return [target.service]
          } catch { throw new Error('系统代理设置还原失败，已保留原始快照以便重试') }
        }
      }
    } else {
      // 读不到当前状态时不能假装还原成功：保留快照供下次启动重试
      throw new Error('无法读取当前系统代理状态，已保留原始快照以便重试')
    }
    clearDisk()
    return []
  }
  const currentServices = await listServices()
  const currentSet = new Set(currentServices)
  const byName = new Map(list.map((x) => [x.service, x]))
  const done = new Set<string>()
  let failed = false
  // 一次性并行读取所有当前网络服务：避免逐服务读取产生数秒退出等待；
  // 读取只是只读查询，真正写入仍按服务顺序执行，防止同时改写系统配置互相打架。
  const curStates = new Map<string, SvcState>()
  await Promise.all(currentServices.map(async (svc) => {
    try { curStates.set(svc, await readService(svc)) } catch { /* 单个服务读取失败按未知处理 */ }
  }))

  for (const snapSvc of list) {
    if (!currentSet.has(snapSvc.service)) continue
    const current: SvcState | null = curStates.get(snapSvc.service) || null
    // 逐协议串行还原，避免并发改写同一份系统配置；跨服务仍顺序
    for (const k of KEYS) {
      const cur = current ? current[k] : null
      const target = snapSvc[k]
      // 当前已经是目标状态：不重复下发命令（避免无谓耗时和「先开后关」的瞬断）
      if (cur && cur.enabled === target.enabled &&
        String(cur.server || '').trim().toLowerCase() === String(target.server || '').trim().toLowerCase() &&
        (cur.port || 0) === (target.port || 0)) continue
      // 其他程序当前启用的代理不是iMrocket的：不抢、不覆盖
      if (cur && cur.enabled && !isOwnProxyState(cur, ourPort)) continue
      try {
        await restoreProto(snapSvc.service, k, target)
        done.add(snapSvc.service)
      } catch { failed = true }
    }
  }

  // 快照拍摄之后新增的网络服务：只清理指向本应用端口的字段
  for (const svc of currentServices) {
    if (byName.has(svc)) continue
    const cur = curStates.get(svc)
    if (!cur) continue
    try {
      let touched = false
      for (const k of KEYS) {
        if (isOwnProxyState(cur[k], ourPort)) {
          await restoreProto(svc, k, { enabled: false, server: '', port: 0 })
          touched = true
        }
      }
      if (touched) done.add(svc)
    } catch { /* 单个服务清理失败不阻塞其他服务 */ }
  }

  if (!failed && !explicit && !opts?.keepSnapshot) clearSnapshot()
  if (failed) throw new Error('部分网络服务的代理设置还原失败，已保留原始快照以便重试')
  return Array.from(done)
}

/**
 * 冲突检测：系统代理已指向别的端口（且该端口不是我们的），
 * 说明有其他代理软件（v2rayN 等）在用，提示用户避免同时开。
 */
/**
 * 系统代理安全护栏：设代理前必须同时满足两个条件，否则宁可不动。
 *
 * 1) 内核已就绪 —— 否则系统代理指向没人监听的端口，浏览器立刻断网。
 * 2) 没有外来代理 —— 用户已有 v2rayN 等在用系统代理时抢过来，他的浏览器同样断网。
 *
 * 这条护栏是硬拒绝（抛错），不是记日志后继续。
 */
export function assertProxySafe(opts: {
  coreRunning: boolean
  foreign: { service: string; proto: string; server: string; port: number } | null
}): void {
  if (!opts.coreRunning) {
    throw new Error('内核尚未就绪，已拒绝修改系统代理（否则浏览器会断网）')
  }
  const f = opts.foreign
  if (f) {
    throw new Error(
      '检测到 ' + f.service + ' 的 ' + f.proto + ' 代理已被占用（' + f.server + ':' + f.port + '），' +
      '已拒绝接管系统代理。请先关闭另一个代理软件再开启，避免浏览器断网。'
    )
  }
}
export interface ForeignProxy {
  service: string
  proto: string
  server: string
  port: number
}

/** 指向本机但端口无人监听的失效残留（旧版本/异常退出/验收脚本遗留） */
export type StaleLocalProxy = ForeignProxy

export interface ForeignProxyScan {
  /** 真正正在运行并占用系统代理的其他代理（必须硬拒绝，不能抢） */
  foreign: ForeignProxy | null
  /** 指向本机却无程序监听的死代理条目（会阻断系统代理，应视为可清理残留） */
  stale: StaleLocalProxy[]
}

/** 是否指向本机回环地址（localhost / 127.x / ::1） */
function parseIpv6Hextets(raw: string): number[] | null {
  let h = String(raw || '').toLowerCase()
  const zone = h.indexOf('%')
  if (zone >= 0) h = h.slice(0, zone)
  if (h.indexOf(':') < 0) return null
  const halves = h.split('::')
  if (halves.length > 2) return null
  const parseSide = (side: string): number[] | null => {
    if (!side) return []
    const out: number[] = []
    for (const part of side.split(':')) {
      if (part.includes('.')) {
        const v4 = part.split('.')
        if (v4.length !== 4 || !v4.every((x) => /^\d{1,3}$/.test(x) && Number(x) <= 255)) return null
        out.push((Number(v4[0]) << 8) | Number(v4[1]), (Number(v4[2]) << 8) | Number(v4[3]))
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(part)) return null
        out.push(parseInt(part, 16))
      }
    }
    return out
  }
  const left = parseSide(halves[0])
  const right = halves.length === 2 ? parseSide(halves[1]) : []
  if (!left || !right) return null
  const missing = 8 - left.length - right.length
  if (halves.length === 2 ? missing < 0 : missing !== 0) return null
  return [...left, ...new Array(missing).fill(0), ...right]
}

/**
 * 判断代理主机是否为本机回环地址（退出还原时必须清空，绝不能把系统代理指向这里）。
 * 覆盖 IPv4 127/8（含 127.1 与补零写法）、localhost / *.localhost、IPv6 ::1 任意展开写法
 * 以及 IPv4 映射/兼容形式（::ffff:127.0.0.1、::7f00:1）。
 */
export function isLoopbackProxyHost(server: string): boolean {
  let host = String(server || '').trim().toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  if (!host) return false
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  const v4 = host.split('.')
  if (v4.length >= 1 && v4.length <= 4 && v4.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) {
    if (v4[0] === '127') return true
  }
  const h = parseIpv6Hextets(host)
  if (!h) return false
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return true
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff && ((h[6] >> 8) & 255) === 127) return true
  if (h.slice(0, 6).every((x) => x === 0) && ((h[6] >> 8) & 255) === 127) return true
  return false
}

/** 探测本机端口是否有程序监听（用于区分「另一个代理软件正在用」与「死代理残留」） */
export function probeLoopbackProxy(server: string, port: number, timeoutMs = 350): Promise<boolean> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return Promise.resolve(false)
  const raw = String(server || '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  const host = raw === '::1' ? '::1' : '127.0.0.1'
  return new Promise((resolve) => {
    let settled = false
    const sock = net.connect({ host, port })
    const finish = (alive: boolean): void => {
      if (settled) return
      settled = true
      try { sock.destroy() } catch { /* 已关闭 */ }
      resolve(alive)
    }
    sock.setTimeout(timeoutMs, () => finish(false))
    sock.once('connect', () => finish(true))
    sock.once('error', () => finish(false))
  })
}

/**
 * 扫描系统代理冲突：
 *  - 远端代理 / 本机端口仍在监听的其他代理 → foreign（硬拒绝，避免抢断别人的代理）；
 *  - 指向本机但端口无人监听的条目 → stale（比如旧版或验收脚本留下的 127.0.0.1:17901，
 *    它本身已经让网络不通，不应再当成「别人的代理」把系统代理开关卡死）。
 */
export async function detectForeignProxyInServices(
  states: SvcState[],
  ourPort: number,
  probe: (server: string, port: number) => Promise<boolean> = probeLoopbackProxy
): Promise<ForeignProxyScan> {
  let foreign: ForeignProxy | null = null
  const stale: StaleLocalProxy[] = []
  const aliveCache = new Map<string, boolean>()
  for (const st of states || []) {
    for (const k of KEYS) {
      const p = st[k]
      if (!p || !p.enabled || !p.port) continue
      // 只有本机回环地址 + 本应用端口才是我们自己的代理；远端主机即使端口号碰巧相同也不能当成自己的
      if (p.port === ourPort && isLoopbackProxyHost(p.server)) continue
      const item: ForeignProxy = { service: st.service, proto: k, server: p.server, port: p.port }
      if (isLoopbackProxyHost(p.server)) {
        const key = String(p.server || '').trim().toLowerCase() + ':' + p.port
        let alive = aliveCache.get(key)
        if (alive === undefined) {
          alive = await probe(p.server, p.port)
          aliveCache.set(key, alive)
        }
        if (!alive) { stale.push(item); continue }
      }
      if (!foreign) foreign = item
    }
  }
  return { foreign, stale }
}

export async function detectForeignProxy(ourPort: number): Promise<ForeignProxy | null> {
  return (await detectForeignProxyInServices(await snapshotServices(), ourPort)).foreign
}
