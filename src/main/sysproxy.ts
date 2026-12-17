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
    const m = o.match(/Server:\s*(\S+)/)
    const p = o.match(/Port:\s*(\d+)/)
    return {
      enabled: /Enabled:\s*Yes/.test(o),
      server: m ? m[1] : '',
      port: p ? parseInt(p[1], 10) || 0 : 0
    }
  }
  return {
    service: svc,
    http: await mk('http'),
    https: await mk('https'),
    socks: await mk('socks')
  }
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
      for (const k of KEYS) await run('/usr/sbin/networksetup', [SET_CMD[k], svc, server, String(port)])
      done.push(svc)
    } catch { /* 单个服务失败不阻塞其他服务 */ }
  }
  return done
}

/**
 * 关闭系统代理：**精确还原**用户原有设置（开关 + 地址 + 端口），
 * 而不是简单设为 off —— 否则会把用户 v2rayN 等其他代理软件的设置清掉。
 */
export async function restoreServices(snap?: SvcState[]): Promise<string[]> {
  const list = snap && snap.length ? snap : loadSnapshot()
  if (!list || !list.length) return []
  const done: string[] = []
  for (const s of list) {
    try {
      for (const k of KEYS) {
        const st = s[k]
        if (st && st.enabled && st.port) {
          await run('/usr/sbin/networksetup', [SET_CMD[k], s.service, st.server || '127.0.0.1', String(st.port)])
        } else {
          await run('/usr/sbin/networksetup', [OFF_CMD[k], s.service, 'off'])
        }
      }
      done.push(s.service)
    } catch { /* 单个服务失败不阻塞其他服务 */ }
  }
  clearSnapshot()
  return done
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
export async function detectForeignProxy(ourPort: number): Promise<{ service: string; proto: string; server: string; port: number } | null> {
  const list = await listServices()
  for (const svc of list) {
    const st = await readService(svc)
    for (const k of KEYS) {
      const p = st[k]
      if (p && p.enabled && p.port && p.port !== ourPort) {
        return { service: svc, proto: k, server: p.server, port: p.port }
      }
    }
  }
  return null
}
