/**
 * 网络路径变化事件源（macOS `route -n monitor` 路由套接字监听）。
 *
 * 背景：场景模式过去靠每 10 秒起一次 `networksetup` 轮询，切 Wi-Fi / 插拔网线 / 换蜂窝后最多要等 10 秒
 * 才切换路由，而且空转轮询会反复拉起子进程。macOS 的 `route -n monitor` 会以事件流形式输出内核路由表变更
 * （RTM_IFINFO / RTM_NEWADDR / RTM_DELADDR / RTM_ADD / RTM_DELETE / RTM_CHANGE），普通用户权限即可运行。
 *
 * 本模块只做纯逻辑与子进程生命周期管理（spawn 可注入，便于单测与混沌测试）：
 *  - 解析 RTM_* 行，过滤启动预热期的噪声；
 *  - 事件去抖 + 最小触发间隔节流，把一次切网产生的连续路由消息合并成一次场景刷新；
 *  - 子进程异常退出按指数退避自动重启（1s → 60s），正常 stop 后绝不重启；
 *  - stop() 彻底清理子进程与全部定时器，退出后不留后台进程 / 句柄。
 */
import { spawn as nodeSpawn } from 'node:child_process'

export type RouteEventKind = 'ifinfo' | 'newaddr' | 'deladdr' | 'add' | 'delete' | 'change' | 'other'

export interface RouteEventStats {
  running: boolean
  pid: number
  startedAt: number
  events: number
  significantEvents: number
  triggers: number
  starts: number
  restarts: number
  exits: number
  lastEventAt: number
  lastEventKind: RouteEventKind | ''
  lastTriggerAt: number
  lastTriggerReason: string
  lastError: string
  backoffMs: number
  uptimeMs: number
  byKind: Record<RouteEventKind, number>
}

export interface RouteChildLike {
  pid?: number
  stdout?: { on?: (event: string, cb: (chunk: any) => void) => any } | null
  stderr?: { on?: (event: string, cb: (chunk: any) => void) => any } | null
  on: (event: string, cb: (...args: any[]) => void) => any
  kill: (signal?: string) => any
}

export interface RouteMonitorOptions {
  /** 子进程工厂，默认 spawn('/sbin/route', ['-n', 'monitor']) */
  spawnFn?: (cmd: string, args: string[]) => RouteChildLike
  /** 路由事件触发场景刷新（已去抖/节流） */
  onTrigger: (reason: string, kind: RouteEventKind) => void
  /** 启动后忽略事件流的预热时间（ms），默认 2000 */
  warmupMs?: number
  /** 去抖时间（ms），默认 1200 */
  debounceMs?: number
  /** 两次触发之间的最小间隔（ms），默认 3000 */
  minGapMs?: number
  /** 子进程异常退出后的首次重启延迟（ms），默认 1000 */
  restartMinMs?: number
  /** 重启退避上限（ms），默认 60000 */
  restartMaxMs?: number
  /** 日志 */
  log?: (msg: string) => void
  /** 可注入时钟（测试用），默认 Date.now */
  now?: () => number
}

const ROUTE_BIN = '/sbin/route'
const ROUTE_ARGS = ['-n', 'monitor']

function emptyByKind(): Record<RouteEventKind, number> {
  return { ifinfo: 0, newaddr: 0, deladdr: 0, add: 0, delete: 0, change: 0, other: 0 }
}

/** 解析单行 `route -n monitor` 输出；不是 RTM_* 行返回 null */
export function parseRouteEventLine(line: string): RouteEventKind | null {
  const s = String(line || '').trim()
  const m = s.match(/^(RTM_[A-Z0-9_]+)\s*:/)
  if (!m) return null
  const tag = m[1].toUpperCase()
  if (tag === 'RTM_IFINFO' || tag === 'RTM_IFINFO2') return 'ifinfo'
  if (tag === 'RTM_NEWADDR') return 'newaddr'
  if (tag === 'RTM_DELADDR') return 'deladdr'
  if (tag === 'RTM_ADD') return 'add'
  if (tag === 'RTM_DELETE') return 'delete'
  if (tag === 'RTM_CHANGE') return 'change'
  return 'other'
}

/** 只有真正代表网络路径变化的类型才触发场景刷新（其它 RTM 消息只计数） */
export function isSignificantRouteEvent(kind: RouteEventKind | null): boolean {
  return kind === 'ifinfo' || kind === 'newaddr' || kind === 'deladdr' || kind === 'add' || kind === 'delete' || kind === 'change'
}

export class RouteMonitor {
  private opts: RouteMonitorOptions
  private child: RouteChildLike | null = null
  private stopping = false
  private started = false
  private startedAt = 0
  private childSpawnedAt = 0
  private buf = ''
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private pendingKind: RouteEventKind | null = null
  private restartDelay: number
  private stats: RouteEventStats = this.freshStats()

  constructor(opts: RouteMonitorOptions) {
    this.opts = opts
    this.restartDelay = this.opts.restartMinMs ?? 1000
  }

  private freshStats(): RouteEventStats {
    return {
      running: false, pid: 0, startedAt: 0, events: 0, significantEvents: 0, triggers: 0,
      starts: 0, restarts: 0, exits: 0, lastEventAt: 0, lastEventKind: '', lastTriggerAt: 0,
      lastTriggerReason: '', lastError: '', backoffMs: 0, uptimeMs: 0, byKind: emptyByKind()
    }
  }

  /** 测试可注入时钟（默认 Date.now） */
  private now(): number { return this.opts.now ? this.opts.now() : Date.now() }

  start(): void {
    if (this.started) return
    this.stopping = false
    this.started = true
    this.startedAt = this.now()
    this.stats = this.freshStats()
    this.stats.startedAt = this.startedAt
    this.restartDelay = this.opts.restartMinMs ?? 1000
    this.spawnChild()
  }

  stop(): void {
    this.stopping = true
    this.started = false
    if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null }
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null }
    const child = this.child
    this.child = null
    this.stats.running = false
    this.stats.pid = 0
    this.stats.backoffMs = 0
    this.buf = ''
    this.pendingKind = null
    if (child) {
      // route -n monitor 无状态且对 SIGTERM 偶尔响应慢：先 TERM 再立即 KILL，保证退出/关监听后零残留子进程
      try { child.kill('SIGTERM') } catch { /* 已退出 */ }
      try { child.kill('SIGKILL') } catch { /* 已退出 */ }
    }
  }

  isRunning(): boolean { return !!(this.child && this.stats.running) }

  getStats(): RouteEventStats {
    const st: any = { ...this.stats, byKind: { ...this.stats.byKind } }
    st.uptimeMs = this.startedAt ? Math.max(0, this.now() - this.startedAt) : 0
    return st as RouteEventStats
  }

  private spawnChild(): void {
    if (!this.started || this.stopping) return
    const spawnFn = this.opts.spawnFn || ((cmd: string, args: string[]) => nodeSpawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }) as unknown as RouteChildLike)
    let child: RouteChildLike
    try {
      child = spawnFn(ROUTE_BIN, ROUTE_ARGS)
    } catch (e: any) {
      this.stats.lastError = String((e && e.message) || e)
      this.scheduleRestart()
      return
    }
    this.child = child
    this.childSpawnedAt = this.now()
    this.buf = ''
    this.stats.starts++
    if (this.stats.starts > 1) this.stats.restarts++
    this.stats.running = true
    this.stats.pid = Number(child.pid) || 0
    this.stats.backoffMs = 0
    try {
      child.stdout?.on?.('data', (chunk: any) => this.onData(chunk))
      child.stderr?.on?.('data', (chunk: any) => {
        const s = String(chunk || '').trim()
        if (s) this.stats.lastError = s.slice(0, 200)
      })
      child.on('error', (err: any) => {
        this.stats.lastError = String((err && err.message) || err || 'route monitor error')
      })
      child.on('exit', (code: any, signal: any) => this.onChildExit(child, code, signal))
    } catch (e: any) {
      this.stats.lastError = String((e && e.message) || e)
    }
  }

  private onData(chunk: any): void {
    this.buf += String(chunk || '')
    // 防止异常长输出撑爆内存：只保留最后 64KB 未处理尾巴
    if (this.buf.length > 65536) this.buf = this.buf.slice(-65536)
    const lines = this.buf.split(/\r?\n/)
    this.buf = lines.pop() || ''
    for (const line of lines) this.onLine(line)
  }

  /** 公开给单测直接喂事件流（不经子进程） */
  feedLine(line: string): void { this.onLine(line) }
  feedChunk(chunk: string): void { this.onData(chunk) }

  private onLine(line: string): void {
    if (this.stopping || !this.started) return
    const kind = parseRouteEventLine(line)
    if (!kind) return
    const now = this.now()
    this.stats.events++
    this.stats.byKind[kind]++
    this.stats.lastEventAt = now
    this.stats.lastEventKind = kind
    // 预热期：route monitor 刚启动时常会输出一次历史 RTM_DELETE 噪声，不触发刷新
    if (now - this.startedAt < (this.opts.warmupMs ?? 2000)) return
    if (!isSignificantRouteEvent(kind)) return
    this.stats.significantEvents++
    this.pendingKind = kind
    this.scheduleTrigger()
  }

  private scheduleTrigger(): void {
    if (!this.started || this.stopping) return
    const now = this.now()
    const debounce = Math.max(0, this.opts.debounceMs ?? 1200)
    const minGap = Math.max(0, this.opts.minGapMs ?? 3000)
    const sinceLast = this.stats.lastTriggerAt ? now - this.stats.lastTriggerAt : Infinity
    let delay = debounce
    if (sinceLast + delay < minGap) delay = Math.max(0, minGap - sinceLast)
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => { this.fireTrigger() }, delay)
  }

  private fireTrigger(): void {
    this.debounceTimer = null
    if (!this.started || this.stopping) return
    const kind = this.pendingKind
    this.pendingKind = null
    if (!kind) return
    const now = this.now()
    const minGap = Math.max(0, this.opts.minGapMs ?? 3000)
    if (this.stats.lastTriggerAt && now - this.stats.lastTriggerAt < minGap) {
      // 节流兜底：事件在计时器等待期间又到达时，补一次尾部触发
      this.pendingKind = kind
      this.debounceTimer = setTimeout(() => this.fireTrigger(), minGap - (now - this.stats.lastTriggerAt))
      return
    }
    this.stats.triggers++
    this.stats.lastTriggerAt = now
    this.stats.lastTriggerReason = 'route:' + kind
    try { this.opts.onTrigger('route:' + kind, kind) } catch (e: any) { this.stats.lastError = String((e && e.message) || e) }
  }

  private onChildExit(child: RouteChildLike, code: any, signal: any): void {
    if (this.child !== child) return
    this.child = null
    this.stats.exits++
    this.stats.running = false
    this.stats.pid = 0
    if (this.stopping || !this.started) return
    this.stats.lastError = 'route monitor exited (' + String(signal || (code ?? 'unknown')) + ')'
    // 若子进程稳定运行超过 30s 才挂，重新从最小退避开始
    const alive = this.now() - this.childSpawnedAt
    if (alive > 30000) this.restartDelay = this.opts.restartMinMs ?? 1000
    this.scheduleRestart()
  }

  private scheduleRestart(): void {
    if (this.stopping || !this.started) return
    if (this.restartTimer) clearTimeout(this.restartTimer)
    const min = Math.max(10, this.opts.restartMinMs ?? 1000)
    const max = Math.max(min, this.opts.restartMaxMs ?? 60000)
    const delay = Math.min(max, Math.max(min, this.restartDelay))
    this.stats.backoffMs = delay
    this.restartDelay = Math.min(max, delay * 2)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (this.stopping || !this.started) return
      this.spawnChild()
    }, delay)
  }
}

export function createRouteMonitor(opts: RouteMonitorOptions): RouteMonitor {
  return new RouteMonitor(opts)
}