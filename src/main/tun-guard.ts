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

function execText(cmd: string, args: string[], timeout = 2500): Promise<string> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout }, (_err, stdout) => resolve(String(stdout || '')))
    } catch { resolve('') }
  })
}

/** 只读探测当前系统是否存在外部 TUN / 分流路由 / DNS 接管 */
export async function readTunOccupancy(): Promise<TunOccupancy> {
  const [netstat, scutil, resolv] = await Promise.all([
    execText('/usr/sbin/netstat', ['-rn', '-f', 'inet'], 3000),
    execText('/usr/sbin/scutil', ['--dns'], 3000),
    (() => { try { return fs.readFileSync('/etc/resolv.conf', 'utf-8') } catch { return '' } })()
  ])
  const routes = parseTunRoutes(netstat)
  const dnsServers = parseDnsServers(scutil, resolv)
  const ifaceMap: Record<string, string> = {}
  await Promise.all(dnsServers.slice(0, 4).map(async (ip) => {
    const o = await execText('/sbin/route', ['-n', 'get', ip], 1500)
    ifaceMap[ip] = parseRouteInterface(o)
  }))
  const dnsHijacked = dnsServers.slice(0, 4).some((ip) => {
    const iface = ifaceMap[ip] || ''
    return !!iface && !isPhysicalIface(iface) || isFakeIpDns(ip)
  }) || routeIfacesAreTun(ifaceMap)
  const first = routes[0]
  return {
    routes,
    dnsServers,
    dnsHijacked,
    iface: first ? first.iface : '',
    gateway: first ? first.gateway : ''
  }
}

/** 开启 TUN 前的硬护栏：命中其他代理/TUN 接管则抛错拒绝 */
export async function assertTunSafe(detect: () => Promise<TunOccupancy> = readTunOccupancy): Promise<void> {
  const occ = await detect()
  const msg = tunOccupancyMessage(occ)
  if (msg) throw new Error(msg)
}

interface ExitCache { at: number; ip: string; proxyPort: number }
let exitCache: ExitCache = { at: 0, ip: '', proxyPort: -1 }

function validIp(s: string): string {
  const v = String(s || '').trim()
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(v) || /^[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{0,4}){2,7}$/.test(v) ? v : ''
}

function curlIp(url: string, proxyPort?: number): Promise<string> {
  return new Promise((resolve) => {
    const args = ['-q', '-s', '--max-time', '3']
    if (proxyPort && proxyPort > 0) args.push('-x', 'http://127.0.0.1:' + proxyPort)
    args.push(url)
    try {
      execFile('/usr/bin/curl', args, { timeout: 4200 }, (_err, stdout) => resolve(validIp(String(stdout || ''))))
    } catch { resolve('') }
  })
}

/** 获取当前网络出口 IP（短时缓存 15 秒；有本地内核时经本机代理端口探测） */
export async function probeExitIp(proxyPort?: number): Promise<string> {
  const now = Date.now()
  const p = proxyPort && proxyPort > 0 ? proxyPort : 0
  if (exitCache.ip && now - exitCache.at < 15000 && exitCache.proxyPort === p) return exitCache.ip
  let ip = await curlIp('https://api.ipify.org', p)
  if (!ip) ip = await curlIp('https://ifconfig.me/ip', p)
  if (ip) exitCache = { at: now, ip, proxyPort: p }
  return ip
}