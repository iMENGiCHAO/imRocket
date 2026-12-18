import { execFile } from 'node:child_process'
import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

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
}

const SET_CMD = { http: '-setwebproxy', https: '-setsecurewebproxy', socks: '-setsocksfirewallproxy' }
const OFF_CMD = { http: '-setwebproxystate', https: '-setsecurewebproxystate', socks: '-setsocksfirewallproxystate' }
const GET_CMD = { http: '-getwebproxy', https: '-getsecurewebproxy', socks: '-getsocksfirewallproxy' }
const KEYS = ['http', 'https', 'socks'] as const

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 20000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message))
      else resolve(stdout)
    })
  })
}

/** 快照文件路径（用户数据目录，跨会话保留，用于精确还原用户原有设置） */
function snapshotPath(): string {
  const dir = (() => { try { return app.getPath('userData') } catch { return process.cwd() } })()
  return path.join(dir, 'sysproxy-snapshot.json')
}

/** 列出所有网络服务（* 开头表示已停用，跳过） */
export async function listServices(): Promise<string[]> {
  const out = await run('/usr/sbin/networksetup', ['-listallnetworkservices']).catch(() => '')
  return out
    .split('\n')
    .slice(1)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('*'))
}

/** 读取单个服务的代理设置 */
export async function readService(svc: string): Promise<SvcState> {
  const mk = async (k: 'http' | 'https' | 'socks'): Promise<ProtoState> => {
    const o = await run('/usr/sbin/networksetup', [GET_CMD[k], svc]).catch(() => '')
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

/** 快照所有（或指定）网络服务的代理设置 */
export async function snapshotServices(services?: string[]): Promise<SvcState[]> {
  const list = services && services.length ? services : await listServices()
  const out: SvcState[] = []
  for (const svc of list) out.push(await readService(svc))
  return out
}

/** 把快照落盘（覆盖式，供关闭/退出时精确还原） */
export function saveSnapshot(snap: SvcState[]): void {
  try { fs.writeFileSync(snapshotPath(), JSON.stringify(snap, null, 2)) } catch { /* 存不了也不能影响主流程 */ }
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
}

/**
 * 开启系统代理：对**所有**启用的网络服务都设置。
 * 只改一个服务会导致「走的网卡没设上代理 → 表现为连不上网」（实测踩坑）。
 */
export async function applyProxyAll(port: number, server = '127.0.0.1'): Promise<string[]> {
  const services = await listServices()
  const done: string[] = []
  for (const svc of services) {
    try {
      // 同一服务的 http/https/socks 可并行下发；跨服务顺序执行，避免同时改写系统配置互相打架
      await Promise.all(KEYS.map((k) => run('/usr/sbin/networksetup', [SET_CMD[k], svc, server, String(port)])))
      done.push(svc)
    } catch { /* 单个服务失败不阻塞其他服务 */ }
  }
  return done
}

/** 是否为指向本应用混合端口的本机代理（含已关闭但字段仍残留的旧配置） */
export function isOwnProxyState(p: ProtoState | undefined, ourPort: number): boolean {
  if (!p || !ourPort || p.port !== ourPort) return false
  const host = String(p.server || '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  return host === '127.0.0.1' || host === 'localhost' || host === '::1'
}

/**
 * 把当前系统代理读成「原始基线」：
 * 如果界面上还残留着指向本应用的条目（例如上次崩溃 / 旧版本只关了开关没清地址），
 * 一律归一化成「关闭 + 空白」，绝不能把 127.0.0.1:本应用端口 当成用户的原设置保存下来。
 * 其他代理软件（v2rayN 等）的地址/端口/开关原样保留。
 */
export function normalizeBaselineSnapshot(snap: SvcState[], ourPort = 7897): SvcState[] {
  return (snap || []).map((svc) => {
    const out: SvcState = {
      service: svc.service,
      http: { ...svc.http },
      https: { ...svc.https },
      socks: { ...svc.socks }
    }
    for (const k of KEYS) {
      if (isOwnProxyState(out[k], ourPort)) out[k] = { enabled: false, server: '', port: 0 }
    }
    return out
  })
}

/** 把单个协议恢复到目标状态：先写回地址端口，再设置启用/关闭，关闭时也不给系统留本应用地址 */
async function restoreProto(svc: string, k: 'http' | 'https' | 'socks', st: ProtoState): Promise<void> {
  if (st.enabled && st.port) {
    await run('/usr/sbin/networksetup', [SET_CMD[k], svc, st.server || '127.0.0.1', String(st.port)])
    return
  }
  await run('/usr/sbin/networksetup', [SET_CMD[k], svc, st.server || '', String(st.port || 0)])
  await run('/usr/sbin/networksetup', [OFF_CMD[k], svc, 'off'])
}

/**
 * 关闭系统代理 / 启动对账：精确还原用户原有设置（开关 + 地址 + 端口）。
 *
 * 安全约束：
 * 1) 快照里没有的当前网络服务：只清掉指向本应用端口的残留，不碰其他程序；
 * 2) 当前某个协议被其他程序启用（不是本应用端口）：即使它在旧快照里，也不覆盖 —
 *    用户可能在梦火箭崩溃/关闭期间改用了 v2rayN 等，退出时不能把对方配置冲掉；
 * 3) 传入显式 snap 时（如内核崩溃瞬时还原）不删磁盘快照；无参调用还原持久快照后清理文件；
 *    有服务还原失败时保留快照，下一次启动/退出可以重试。
 */
export async function restoreServices(snap?: SvcState[], opts?: { ourPort?: number; keepSnapshot?: boolean }): Promise<string[]> {
  const ourPort = opts?.ourPort || 7897
  const explicit = Array.isArray(snap) && snap.length > 0
  const list = explicit ? (snap as SvcState[]) : (loadSnapshot() || [])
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
    // 同一服务三个协议并行还原，缩短退出等待（跨服务仍顺序）
    await Promise.all(KEYS.map(async (k) => {
      const cur = current ? current[k] : null
      const target = snapSvc[k]
      // 当前已经是目标状态：不重复下发命令（避免无谓耗时和「先开后关」的瞬断）
      if (cur && cur.enabled === target.enabled &&
        String(cur.server || '').trim().toLowerCase() === String(target.server || '').trim().toLowerCase() &&
        (cur.port || 0) === (target.port || 0)) return
      // 其他程序当前启用的代理不是梦火箭的：不抢、不覆盖
      if (cur && cur.enabled && !isOwnProxyState(cur, ourPort)) return
      try {
        await restoreProto(snapSvc.service, k, target)
        done.add(snapSvc.service)
      } catch { failed = true }
    }))
  }

  // 快照拍摄之后新增的网络服务：只清理指向本应用端口的字段
  for (const svc of currentServices) {
    if (byName.has(svc)) continue
    const cur = curStates.get(svc)
    if (!cur) continue
    try {
      let touched = false
      await Promise.all(KEYS.map(async (k) => {
        if (isOwnProxyState(cur[k], ourPort)) {
          await restoreProto(svc, k, { enabled: false, server: '', port: 0 })
          touched = true
        }
      }))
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
export function detectForeignProxyIn(
  states: SvcState[],
  ourPort: number
): { service: string; proto: string; server: string; port: number } | null {
  for (const st of states || []) {
    for (const k of KEYS) {
      const p = st[k]
      if (p && p.enabled && p.port && p.port !== ourPort) {
        return { service: st.service, proto: k, server: p.server, port: p.port }
      }
    }
  }
  return null
}
export async function detectForeignProxy(ourPort: number): Promise<{ service: string; proto: string; server: string; port: number } | null> {
  return detectForeignProxyIn(await snapshotServices(), ourPort)
}
