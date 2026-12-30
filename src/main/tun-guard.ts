// TUN 安全护栏：开启 TUN 前检查系统网络是否已被其他代理软件接管。
// 不改动任何系统设置，只做只读探测（netstat / scutil / route）。
import { execFile } from 'node:child_process'
import fs from 'node:fs'

export interface TunRoute {
  dest: string
  gateway: string
  iface: string
  split: boolean
  isDefault: boolean
}

export interface TunOccupancy {
  routes: TunRoute[]
  dnsServers: string[]
  dnsHijacked: boolean
  iface: string
  gateway: string
  /** 任一关键探测命令失败时为 true：无法确认网络是否安全，必须 fail-closed 拒绝开启 TUN */
  probeFailed?: boolean
  probeError?: string
}

const SPLIT_RE = /^(?:0(?:\/1|\.0\.0\.0\/1)|128(?:\.0(?:\.0\.0)?)?\/1)$/
const DEFAULT_RE = /^(?:default|0\/0|0\.0\.0\.0\/0)$/

function isPhysicalIface(iface: string): boolean {
  return /^(?:en\d+|lo\d*)$/.test(iface)
}

function isTunIface(iface: string): boolean {
  return /^(?:utun\d*|tun\d*|ppp\d*|wg\d*|ipsec\d*|tap\d*)$/.test(iface)
}

/** 解析 `netstat -rn -f inet` 输出：找出非物理网卡持有的 0.0.0.0/1、128.0.0.0/1 分流路由或 utun 默认路由 */
export function parseTunRoutes(netstatText: string): TunRoute[] {
  const out: TunRoute[] = []
  const seen = new Set<string>()
  for (const raw of String(netstatText || '').split('\n')) {
    const line = raw.trim()
    if (!line || /^Routing tables/i.test(line) || /^Internet:/i.test(line) || /^Destination/i.test(line)) continue
    const cols = line.split(/\s+/)
    if (cols.length < 4) continue
    const dest = cols[0]
    const split = SPLIT_RE.test(dest)
    const isDefault = DEFAULT_RE.test(dest)
    if (!split && !isDefault) continue
    const gateway = cols[1] || ''
    const iface = cols.find((c, i) => i >= 2 && /^(?:en\d+|lo\d*|utun\d*|tun\d*|ppp\d*|wg\d*|ipsec\d*|tap\d*|bridge\d*|awdl\d*|llw\d*|ap\d*|p2p\d*|anpi\d*|gif\d*|stf\d*)$/.test(c)) || cols[3] || ''
    if (!iface || isPhysicalIface(iface)) continue
    if (split) {
      // 要求：非 en* 网卡持有 0.0.0.0/1 或 128.0.0.0/1
      if (iface === 'lo0') continue
    } else if (!(isTunIface(iface) || /^(?:bridge|gif|stf)/.test(iface))) {
      continue
    }
    const key = dest + '|' + iface
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ dest, gateway, iface, split, isDefault })
  }
  return out
}

/** 解析 `scutil --dns` 与 `/etc/resolv.conf` 中的 DNS 服务器（去重，保持顺序） */
export function parseDnsServers(scutilText: string, resolvText = ''): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (ip: string): void => {
    const v = ip.trim().replace(/^\[|\]$/g, '')
    if (!v || seen.has(v)) return
    if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(v) && !/^[0-9a-fA-F:]+$/.test(v)) return
    seen.add(v)
    out.push(v)
  }
  for (const m of String(scutilText || '').matchAll(/nameserver\[\d+\]\s*:\s*([^\s]+)/g)) add(m[1])
  for (const m of String(resolvText || '').matchAll(/^\s*nameserver\s+([^\s#]+)/gm)) add(m[1])
  return out
}

/** 解析 `route -n get <ip>` 的接口名 */
export function parseRouteInterface(routeText: string): string {
  const m = /^\s*interface:\s*(\S+)/m.exec(String(routeText || ''))
  return m ? m[1] : ''
}

function isFakeIpDns(ip: string): boolean {
  // Clash / mihomo fake-ip 默认段 198.18.0.0/15，sing-box 常见 172.19.0.0/16
  const m = /^(\d+)\.(\d+)\./.exec(ip)
  if (!m) return false
  const a = Number(m[1])
  const b = Number(m[2])
  return (a === 198 && (b === 18 || b === 19)) || (a === 172 && b === 19)
}

function routeIfacesAreTun(ifaceMap: Record<string, string>): boolean {
  return Object.values(ifaceMap).some((i) => !!i && !isPhysicalIface(i))
}

/** 生成拒绝开启 TUN 的中文原因；未检测到接管返回 null */
export function tunOccupancyMessage(occ: TunOccupancy): string | null {
  if (occ.probeFailed) {
    return '无法确认系统网络是否被其他代理软件接管（' + (occ.probeError || '探测命令失败') + '），为安全起见已拒绝开启 TUN。请检查系统网络状态后重试。'
  }
  const routes = occ.routes || []
  const dnsHijacked = !!occ.dnsHijacked
  if (!routes.length && !dnsHijacked) return null
  const parts: string[] = []
  if (routes.length) {
    const ifaces = Array.from(new Set(routes.map((r) => r.iface))).join('/')
    const dests = routes.map((r) => r.dest).join('、')
    const gw = occ.gateway || routes[0]?.gateway || ''
    parts.push((ifaces || 'utun') + (gw ? '，网关 ' + gw : '') + '，分流路由 ' + dests)
  }
  if (dnsHijacked) {
    const list = (occ.dnsServers || []).slice(0, 3).join('、')
    parts.push('系统 DNS 已被接管' + (list ? '（' + list + '）' : ''))
  }
  return '系统网络已被接管：检测到其他代理软件正在接管系统网络（' + parts.join('；') + '），已拒绝开启 TUN。请先关闭该代理软件后重试。'
}

interface CmdResult { ok: boolean; text: string; error?: string }
export interface TunProbeDeps {
  execText?: (cmd: string, args: string[], timeout?: number) => Promise<CmdResult>
  readResolv?: () => CmdResult
  /** 关键探测短重试次数（默认 3 次，覆盖 route/scutil 瞬态抖动） */
  attempts?: number
  /** 重试间隔毫秒（默认 120ms） */
  retryDelayMs?: number
  /** 平台覆盖（测试注入；生产默认当前平台） */
  platform?: NodeJS.Platform
}

function execText(cmd: string, args: string[], timeout = 2500): Promise<CmdResult> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout }, (err, stdout) => {
        if (!err) { resolve({ ok: true, text: String(stdout || '') }); return }
        const e: any = err
        const why = e.killed ? ('timeout ' + timeout + 'ms') : String(e.code || e.signal || e.message || 'failed')
        resolve({ ok: false, text: String(stdout || ''), error: why })
      })
    } catch (e: any) {
      resolve({ ok: false, text: '', error: String((e && e.message) || e || 'spawn failed') })
    }
  })
}

function readResolvText(): CmdResult {
  try {
    return { ok: true, text: fs.readFileSync('/etc/resolv.conf', 'utf-8') }
  } catch {
    return { ok: false, text: '' }
  }
}

/**
 * 只读探测当前系统是否存在外部 TUN / 分流路由 / DNS 接管。
 * macOS 走 netstat/scutil/route；Windows 暂时返回“未探测到 TUN 占用”，由提权后的内核创建与网卡校验兜底；
 * Linux 桌面版暂不提供 TUN（由 assertTunSafe 拒绝）。macOS 上关键探测任一失败都标记 probeFailed，
 * 调用方必须按「无法确认安全」拒绝放行。
 */
export async function probeTunOccupancy(deps: TunProbeDeps = {}): Promise<TunOccupancy> {
  const platform = deps.platform || process.platform
  if (platform !== 'darwin') {
    return { routes: [], dnsServers: [], dnsHijacked: false, iface: '', gateway: '', probeFailed: false }
  }
  const exec = deps.execText || execText
  const readResolv = deps.readResolv || readResolvText
  const attempts = Math.max(1, Math.min(5, Math.round(Number(deps.attempts) || 3)))
  const retryDelayMs = Math.max(0, Number(deps.retryDelayMs ?? 120))
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const execRetry = async (cmd: string, args: string[], timeout: number): Promise<CmdResult> => {
    let last: CmdResult = { ok: false, text: '' }
    for (let i = 0; i < attempts; i++) {
      last = await exec(cmd, args, timeout)
      if (last.ok) return last
      if (i < attempts - 1 && retryDelayMs > 0) await sleep(retryDelayMs)
    }
    return last
  }
  const [netstat, scutil] = await Promise.all([
    execRetry('/usr/sbin/netstat', ['-rn', '-f', 'inet'], 5000),
    execRetry('/usr/sbin/scutil', ['--dns'], 5000)
  ])
  const resolv = readResolv()
  const failures: string[] = []
  if (!netstat.ok) failures.push('路由表探测（netstat）失败' + (netstat.error ? '（' + netstat.error + '）' : ''))
  if (!scutil.ok && !resolv.ok) failures.push('DNS 配置探测（scutil / resolv.conf）失败' + (scutil.error ? '（' + scutil.error + '）' : ''))
  const routes = netstat.ok ? parseTunRoutes(netstat.text) : []
  const dnsServers = parseDnsServers(scutil.ok ? scutil.text : '', resolv.ok ? resolv.text : '')
  const ifaceMap: Record<string, string> = {}
  const probes = await Promise.all(dnsServers.slice(0, 4).map(async (ip) => {
    // 高负载宿主上 route 单次可达 2s+；放宽到 5.5s 并保留 3 次重试，只有连续失败才按“无法确认”处理
    const o = await execRetry('/sbin/route', ['-n', 'get', ip], 5500)
    return { ip, res: o }
  }))
  let routeProbeFailed = false
  let routeErr = ''
  for (const { ip, res } of probes) {
    if (!res.ok) { routeProbeFailed = true; routeErr = res.error || 'failed'; continue }
    ifaceMap[ip] = parseRouteInterface(res.text)
  }
  if (routeProbeFailed) failures.push('DNS 出口路由探测（route）失败' + (routeErr ? '（' + routeErr + '）' : ''))
  const first = routes[0]
  const occ: TunOccupancy = {
    routes,
    dnsServers,
    dnsHijacked: false,
    iface: first ? first.iface : '',
    gateway: first ? first.gateway : ''
  }
  if (failures.length) {
    occ.probeFailed = true
    occ.probeError = failures.join('、')
    return occ
  }
  occ.dnsHijacked = dnsServers.slice(0, 4).some((ip) => {
    const iface = ifaceMap[ip] || ''
    return !!iface && !isPhysicalIface(iface) || isFakeIpDns(ip)
  }) || routeIfacesAreTun(ifaceMap)
  return occ
}

let tunOccupancyInflight: Promise<TunOccupancy> | null = null
/** 只读探测单飞：启动/首页刷新并发调用时共享同一次 netstat/scutil/route 探测，避免子进程成倍叠加 */
export async function readTunOccupancy(): Promise<TunOccupancy> {
  if (tunOccupancyInflight) return tunOccupancyInflight
  tunOccupancyInflight = probeTunOccupancy().finally(() => { tunOccupancyInflight = null })
  return tunOccupancyInflight
}

/** tun:status 展示用护栏文案：自家 TUN 正在运行时不能把自家 utun 当外部接管拦掉 */
export function statusGuardMessage(occ: TunOccupancy, ownTun: boolean): string {
  if (ownTun) return ''
  return tunOccupancyMessage(occ) || ''
}

/** 开启 TUN 前的硬护栏：命中其他代理/TUN 接管则抛错拒绝 */
export async function assertTunSafe(detect: () => Promise<TunOccupancy> = readTunOccupancy): Promise<void> {
  // Linux 桌面版暂只提供系统代理；Windows 走 UAC 提权内核 + wintun.dll 方案
  if (process.platform !== 'darwin' && process.platform !== 'win32') {
    throw new Error('TUN 模式当前支持 macOS / Windows；Linux 请使用系统代理模式。')
  }
  const occ = await detect()
  const msg = tunOccupancyMessage(occ)
  if (msg) throw new Error(msg)
}

interface ExitCache { at: number; ip: string; proxyPort: number }
let exitCache: ExitCache = { at: 0, ip: '', proxyPort: -1 }
let exitProbe: Promise<string> | null = null
const EXIT_CACHE_MS = 60_000

function validIp(s: string): string {
  const v = String(s || '').trim()
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(v) || /^[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{0,4}){2,7}$/.test(v) ? v : ''
}

function curlIp(url: string, proxyPort?: number): Promise<string> {
  return new Promise((resolve) => {
    const args = ['-q', '-s', '--connect-timeout', '1', '--max-time', '2']
    if (proxyPort && proxyPort > 0) args.push('-x', 'http://127.0.0.1:' + proxyPort)
    args.push(url)
    // Windows System32 自带 curl.exe；Linux/macOS 走系统 /usr/bin/curl
    const curlBin = process.platform === 'win32' ? 'curl.exe' : '/usr/bin/curl'
    try {
      execFile(curlBin, args, { timeout: 2600 }, (_err, stdout) => resolve(validIp(String(stdout || ''))))
    } catch { resolve('') }
  })
}

/** 同步读取出口 IP 缓存，不发起网络请求；fresh=false 时由调用方决定是否后台刷新 */
export function peekExitIp(proxyPort?: number): { ip: string; fresh: boolean; probing: boolean } {
  const p = proxyPort && proxyPort > 0 ? proxyPort : 0
  const fresh = Date.now() - exitCache.at < EXIT_CACHE_MS && exitCache.proxyPort === p
  return {
    ip: exitCache.proxyPort === p ? exitCache.ip : '',
    fresh,
    probing: !!exitProbe
  }
}

/** 获取当前网络出口 IP（短时缓存 60 秒，同端口并发去重；有本地内核时经本机代理端口探测） */
export async function probeExitIp(proxyPort?: number): Promise<string> {
  const p = proxyPort && proxyPort > 0 ? proxyPort : 0
  const cached = peekExitIp(p)
  if (cached.fresh) return cached.ip
  if (exitProbe) return exitProbe
  // 并行探测并优先返回 IPv4：IPv6 地址太长，在设置页里换行难看；纯 IPv6 环境仍可回退显示
  exitProbe = (async () => {
    const ips = await Promise.all([
      curlIp('https://api.ipify.org', p),
      curlIp('https://ipv4.icanhazip.com', p),
      curlIp('https://api64.ipify.org', p)
    ])
    const ip = ips.find((s) => /^(?:\d{1,3}\.){3}\d{1,3}$/.test(s)) || ips.find(Boolean) || ''
    exitCache = { at: Date.now(), ip, proxyPort: p }
    return ip
  })().finally(() => { exitProbe = null })
  return exitProbe
}