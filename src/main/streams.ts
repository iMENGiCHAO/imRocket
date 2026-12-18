import WebSocket from 'ws'
import { getActivityStore, extractHost, connBytes } from './activity'
import { BrowserWindow } from 'electron'
import { dnsLogHost } from './dnslog'
import { getControllerPort } from './core'
import { updateTrayTraffic } from './tray'

let streamGen = 0
let stopFlag = true
const sockets = new Map<string, WebSocket>()
const retryTimers = new Map<string, NodeJS.Timeout>()

let lastTrafficSample = 0
let lastUpTotal = 0
let lastDownTotal = 0

export const trafficState = { up: 0, down: 0, upTotal: 0, downTotal: 0, memory: 0, connections: 0 }

function send(channel: string, data: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, data)
  }
}

/**
 * 建立一条控制器 WebSocket 流。
 * 断线后按 generation 校验自动重连，且重连得到的新 socket 会写回 sockets 表，
 * 这样 stopStreams 能真正关掉它，不会留下旧连接偷偷推送数据。
 */
function connect(path: string, onMsg: (d: any) => void, myGen: number): WebSocket {
  const ws = new WebSocket('ws://127.0.0.1:' + getControllerPort() + path)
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
    send('evt:log', d)
  }, myGen)

  connect('/connections', (d) => {
    trafficState.connections = Array.isArray(d.connections) ? d.connections.length : 0
    if (typeof d.downloadTotal === 'number' && d.downloadTotal >= 0) trafficState.downTotal = d.downloadTotal
    if (typeof d.uploadTotal === 'number' && d.uploadTotal >= 0) trafficState.upTotal = d.uploadTotal
    send('evt:connections', d)
    // 记录域名访问历史（同 host 幂等去重，内部 Set）
    try {
      const store = getActivityStore()
      for (const c of (d.connections || [])) {
        const host = extractHost(c)
        if (!host) continue
        try { void dnsLogHost(host) } catch (e) { console.error('[dnslog] 记录失败:', e) }
        store.recordVisit(
          host,
          Array.isArray(c.chains) ? c.chains : [],
          String(c.rule || ''),
          connBytes(c)
        )
      }
    } catch (e) { console.error('[activity] 采集失败:', e) }
  }, myGen)

  connect('/memory', (d) => {
    trafficState.memory = Number(d.inuse) || 0
    send('evt:memory', d)
  }, myGen)
}

export function stopStreams(): void {
  stopFlag = true
  streamGen += 1
  for (const timer of retryTimers.values()) clearTimeout(timer)
  retryTimers.clear()
  for (const ws of sockets.values()) {
    try {
      ;(ws as any).removeAllListeners()
      ws.close()
    } catch (e) { console.error('[streams] 关闭连接异常:', e) }
  }
  sockets.clear()
  // 断开内核后速度/连接/内存归零，避免界面停在最后一帧假数据
  trafficState.up = 0
  trafficState.down = 0
  trafficState.connections = 0
  trafficState.memory = 0
  send('evt:traffic', { ...trafficState })
}