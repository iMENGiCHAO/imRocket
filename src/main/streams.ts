import WebSocket from 'ws'
import { getActivityStore, extractHost, connBytes } from './activity'
import { BrowserWindow, app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { dnsLogHost, setDnsLogCore } from './dnslog'
import { getControllerPort, getControllerSecret } from './core'
import { controllerAuthHeaders } from './controller-auth'
import { updateTrayTraffic } from './tray'
import { getTimeline } from './timeline'
import { FlowTracker, buildFlowRecord, flowRuntime, getFlowLedger } from './flow-ledger'
import { sampleProcessPortMap } from './netmon'

let streamGen = 0
// 进程归因：mihomo 在非 root 下拿不到 process，由 lsof 按本地源端口反查发起进程（TCP）
let processPortMap = new Map<number, string>()
let processPortSampledAt = 0
let processPortSampling = false
function refreshProcessPortMap(force = false): void {
  const now = Date.now()
  if (processPortSampling || (!force && now - processPortSampledAt < 2500)) return
  processPortSampling = true
  processPortSampledAt = now
  sampleProcessPortMap().then((m) => { if (m.size) processPortMap = m }).catch((e) => console.error('[process-attrib] lsof 采样失败:', e)).finally(() => { processPortSampling = false })
}
/** 给 mihomo 连接补上发起进程：优先内核自带 process，空时按 metadata.sourcePort 反查 lsof */
export function enrichConnectionProcess(list: any[]): void {
  let needSample = false
  for (const c of list) {
    const md = c && c.metadata
    if (!md || md.process || md.processPath) continue
    if (String(md.network || '') !== 'tcp') continue
    const port = Number(md.sourcePort) || 0
    if (port <= 0) continue
    const name = processPortMap.get(port)
    if (name) md.process = name
    else needSample = true
  }
  if (needSample) refreshProcessPortMap()
  try {
    flowTracker.enrichPendingProcess((c) => {
      const md = (c && c.metadata) || {}
      if (String(md.network || '') !== 'tcp') return ''
      return processPortMap.get(Number(md.sourcePort) || 0) || ''
    })
  } catch (e) { console.error('[process-attrib] 在表连接补归因失败:', e) }
}
// 流量账本：跟踪活跃连接生命周期（上秒在、这秒不在 = 已结束，按最终字节数记账）
let flowTracker = new FlowTracker()
/** 关闭/重新开启流量账本时丢弃在表连接，避免把禁用期间的关闭误算到开启之后 */
export function resetFlowTracking(): void {
  flowTracker = new FlowTracker()
}
function settleFlowConnections(closed: ReturnType<FlowTracker['flush']>): void {
  if (!closed.length) return
  try {
    const ledger = getFlowLedger()
    for (const c of closed) {
      try {
        ledger.record(buildFlowRecord(c.conn, { endAt: c.endAt, firstSeenAt: c.firstSeenAt, subLookup: flowRuntime.subLookup }))
      } catch (e) { console.error('[flow-ledger] 记录失败:', e) }
    }
  } catch (e) { console.error('[flow-ledger] 写入失败:', e) }
}
/** 原生壳常驻 worker 的账本采样器是否正在工作（避免 Studio 主进程与 worker 重复记账） */
let lastLockWarnAt = 0
function nativeFlowSamplerActive(): boolean {
  try {
    const f = path.join(app.getPath('userData'), 'flow-ledger', '.sampler.lock')
    // 没有锁文件是常态（Electron 桌面端 / 首次启动），直接返回 false，不当作异常刷日志
    if (!fs.existsSync(f)) return false
    return Date.now() - fs.statSync(f).mtimeMs < 15000
  } catch (e) {
    const now = Date.now()
    if (now - lastLockWarnAt > 60000) { lastLockWarnAt = now; console.error('[flow-ledger] 检查原生采样锁失败:', e) }
    return false
  }
}

let stopFlag = true
const sockets = new Map<string, WebSocket>()
const retryTimers = new Map<string, NodeJS.Timeout>()
// 当前活跃连接 id：每秒 /connections 全量快照里只处理新出现的连接，避免给长连接重复记账/重复去重
let activeConnIds = new Set<string>()

let lastTrafficSample = 0
let lastUpTotal = 0
let lastDownTotal = 0

export const trafficState = { up: 0, down: 0, upTotal: 0, downTotal: 0, memory: 0, connections: 0 }

// 每秒推送的高频流（最大的是 connections 全量数组）：窗口隐藏/最小化时不序列化、不过 IPC。
// 渲染层回前台时由 visibilitychange 调 traffic()/connections() 一次性对账（见 App.vue）。
const HIGH_FREQ_CHANNELS = new Set(['evt:traffic', 'evt:connections', 'evt:memory', 'evt:log'])

function send(channel: string, data: unknown): void {
  const visibleOnly = HIGH_FREQ_CHANNELS.has(channel)
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue
    if (visibleOnly && (!w.isVisible() || w.isMinimized())) continue
    w.webContents.send(channel, data)
  }
}

/**
 * 建立一条控制器 WebSocket 流。
 * 断线后按 generation 校验自动重连，且重连得到的新 socket 会写回 sockets 表，
 * 这样 stopStreams 能真正关掉它，不会留下旧连接偷偷推送数据。
 */
function connect(path: string, onMsg: (d: any) => void, myGen: number): WebSocket {
  const auth = controllerAuthHeaders(getControllerSecret())
  const ws = new WebSocket('ws://127.0.0.1:' + getControllerPort() + path, Object.keys(auth).length ? { headers: auth } : undefined)
  sockets.set(path, ws)
  ws.on('message', (buf: any) => {
    try { onMsg(JSON.parse(buf.toString())) } catch (e) { console.error('[streams] 忽略的异常:', e) }
  })
  ws.on('error', (e: any) => {
    console.error('[streams] ' + path + ' 连接错误:', (e && e.message) || e)
  })
  ws.on('close', () => {
    if (sockets.get(path) === ws) sockets.delete(path)
    if (stopFlag || myGen !== streamGen) return
    const timer = setTimeout(() => {
      retryTimers.delete(path)
      if (!stopFlag && myGen === streamGen) connect(path, onMsg, myGen)
    }, 2000)
    retryTimers.set(path, timer)
  })
  return ws
}

export function startStreams(): void {
  // 先清理旧连接与重连定时器（stopStreams 会把 stopFlag 置 true，必须在之后重置）
  stopStreams()
  stopFlag = false
  const myGen = ++streamGen
  setDnsLogCore(getControllerPort(), getControllerSecret())
  // 新内核从零开始统计，避免上一次内核的速率/累计值残留
  trafficState.up = 0
  trafficState.down = 0
  trafficState.upTotal = 0
  trafficState.downTotal = 0
  trafficState.memory = 0
  trafficState.connections = 0
  lastTrafficSample = 0
  lastUpTotal = 0
  lastDownTotal = 0
  activeConnIds = new Set<string>()
  send('evt:traffic', { ...trafficState })
  updateTrayTraffic(0, 0)

  connect('/traffic', (d) => {
    trafficState.up = Number(d.up) || 0
    trafficState.down = Number(d.down) || 0
    // mihomo /traffic 自带内核累计值；旧内核不返回该字段时才退回逐帧累加
    if (typeof d.upTotal === 'number' && d.upTotal >= 0) trafficState.upTotal = d.upTotal
    else trafficState.upTotal += Number(d.up) || 0
    if (typeof d.downTotal === 'number' && d.downTotal >= 0) trafficState.downTotal = d.downTotal
    else trafficState.downTotal += Number(d.down) || 0
    send('evt:traffic', { ...trafficState })
    updateTrayTraffic(trafficState.up, trafficState.down)
    // 每 60 秒落一条流量增量（分钟级流量历史）
    const now = Date.now()
    if (now - lastTrafficSample >= 60000) {
      if (lastTrafficSample > 0) {
        try {
          const dUp = Math.max(0, trafficState.upTotal - lastUpTotal)
          const dDown = Math.max(0, trafficState.downTotal - lastDownTotal)
          getActivityStore().recordTraffic(dUp, dDown)
        } catch (e) { console.error('[activity] 流量记录失败:', e) }
      }
      lastTrafficSample = now
      lastUpTotal = trafficState.upTotal
      lastDownTotal = trafficState.downTotal
    }
  }, myGen)

  connect('/logs?level=info', (d) => {
    try { getTimeline().recordLog(d) } catch (e) { console.error('[timeline] 记录日志失败:', e) }
    send('evt:log', d)
  }, myGen)

  connect('/connections', (d) => {
    const list: any[] = Array.isArray(d.connections) ? d.connections : []
    trafficState.connections = list.length
    if (typeof d.downloadTotal === 'number' && d.downloadTotal >= 0) trafficState.downTotal = d.downloadTotal
    if (typeof d.uploadTotal === 'number' && d.uploadTotal >= 0) trafficState.upTotal = d.uploadTotal
    try { enrichConnectionProcess(list) } catch (e) { console.error('[process-attrib] 连接进程归因失败:', e) }
    send('evt:connections', d)
    // 记录域名访问历史（同 host 幂等去重，内部 Set）。
    // 关键：mihomo 每秒推的是全量活跃连接，已处理过的长连接直接跳过（按 id 比对），
    // 否则每条长连接每秒都会重新构造事件、做去重、写时间线，白耗主进程 CPU。
    try {
      const store = getActivityStore()
      const nextActive = new Set<string>()
      for (const c of list) {
        const cid = c && typeof c.id === 'string' ? c.id : ''
        if (cid) {
          nextActive.add(cid)
          if (activeConnIds.has(cid)) continue
        }
        const host = extractHost(c)
        if (!host) continue
        try { getTimeline().recordConnection(c) } catch (e) { console.error('[timeline] 记录连接失败:', e) }
        try { void dnsLogHost(host) } catch (e) { console.error('[dnslog] 记录失败:', e) }
        store.recordVisit(
          host,
          Array.isArray(c.chains) ? c.chains : [],
          String(c.rule || ''),
          connBytes(c)
        )
      }
      activeConnIds = nextActive
    } catch (e) { console.error('[activity] 采集失败:', e) }
    // 流量账本：每秒快照对账，连接消失即结算成账本记录
    try {
      if (flowRuntime.config.enabled && !nativeFlowSamplerActive()) settleFlowConnections(flowTracker.ingest(list, Date.now()))
    } catch (e) { console.error('[flow-ledger] 采集失败:', e) }
  }, myGen)

  connect('/memory', (d) => {
    trafficState.memory = Number(d.inuse) || 0
    send('evt:memory', d)
  }, myGen)
}

/** 安全关闭一条流（含 CONNECTING 状态）：保留空 error 监听，避免 abortHandshake 的 nextTick error 变成 uncaughtException */
export function safeCloseSocket(ws: WebSocket): void {
  try {
    // 内核还没起来时 WebSocket 可能还在 CONNECTING，此时 close() 会触发
    // "WebSocket was closed before the connection was established" 的异步 error；
    // 旧代码先 removeAllListeners() 再 close()，该 error 无人接住 → uncaughtException，
    // 曾打断 startKernel 后续的看门狗/系统代理启动（装了应用却看门狗 stopped 的真实根因）。
    ;(ws as any).removeAllListeners('message')
    ;(ws as any).removeAllListeners('close')
    ;(ws as any).on('error', () => { /* 停止过程中的预期断开 */ })
    ws.close()
  } catch (e) { console.error('[streams] 关闭连接异常:', e) }
}

export function stopStreams(): void {
  stopFlag = true
  streamGen += 1
  setDnsLogCore(0, '')
  for (const timer of retryTimers.values()) clearTimeout(timer)
  retryTimers.clear()
  for (const ws of sockets.values()) safeCloseSocket(ws)
  sockets.clear()
  // 流量账本：流停止（内核重启 / 应用退出 / 切换）前把在表连接结算入账，避免丢账
  try {
    if (flowRuntime.config.enabled && !nativeFlowSamplerActive()) settleFlowConnections(flowTracker.flush(Date.now()))
  } catch (e) { console.error('[flow-ledger] 停止结算失败:', e) }
  flowTracker = new FlowTracker()
  activeConnIds = new Set<string>()
  // 断开内核后速度/连接/内存归零，避免界面停在最后一帧假数据
  trafficState.up = 0
  trafficState.down = 0
  trafficState.connections = 0
  trafficState.memory = 0
  send('evt:traffic', { ...trafficState })
}