import WebSocket from 'ws'
import { getActivityStore, extractHost, connBytes } from './activity'
import { BrowserWindow } from 'electron'
import { dnsLogHost } from './dnslog'
import { getControllerPort } from './core'

let trafficWs: WebSocket | null = null
let logsWs: WebSocket | null = null
let connsWs: WebSocket | null = null
let memWs: WebSocket | null = null
let stopFlag = false

let lastTrafficSample = 0
let lastUpTotal = 0
let lastDownTotal = 0

export const trafficState = { up: 0, down: 0, upTotal: 0, downTotal: 0, memory: 0, connections: 0 }

function send(channel: string, data: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, data)
  }
}

function connect(path: string, onMsg: (d: any) => void): WebSocket {
  const ws = new WebSocket('ws://127.0.0.1:' + getControllerPort() + path)
  ws.on('message', (buf: any) => {
    try { onMsg(JSON.parse(buf.toString())) } catch (e) { console.error('[streams] 忽略的异常:', e) }
  })
  ws.on('error', () => { /* will retry */ })
  ws.on('close', () => {
    if (!stopFlag) setTimeout(() => { if (!stopFlag) connect(path, onMsg) }, 2000)
  })
  return ws
}

export function startStreams(): void {
  stopFlag = false
  stopStreams()
  trafficWs = connect('/traffic', (d) => {
    trafficState.up = d.up || 0
    trafficState.down = d.down || 0
    trafficState.upTotal += d.up || 0
    trafficState.downTotal += d.down || 0
    send('evt:traffic', { ...trafficState })
    // 每 60 秒落一条流量增量（分钟级流量历史）
    const now = Date.now()
    if (now - lastTrafficSample >= 60000) {
      if (lastTrafficSample > 0) {
        try {
          // 首采样记「启动至今累计」，之后记增量
          const dUp = Math.max(0, trafficState.upTotal - lastUpTotal)
          const dDown = Math.max(0, trafficState.downTotal - lastDownTotal)
          getActivityStore().recordTraffic(
            lastTrafficSample === 0 ? trafficState.upTotal : dUp,
            lastTrafficSample === 0 ? trafficState.downTotal : dDown
          )
        } catch (e) { console.error('[activity] 流量记录失败:', e) }
      }
      lastTrafficSample = now
      lastUpTotal = trafficState.upTotal
      lastDownTotal = trafficState.downTotal
    }
  })
  logsWs = connect('/logs?level=info', (d) => {
    send('evt:log', d)
  })
  connsWs = connect('/connections', (d) => {
    trafficState.connections = (d.connections || []).length
    trafficState.downTotal = d.downloadTotal || trafficState.downTotal
    trafficState.upTotal = d.uploadTotal || trafficState.upTotal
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
  })
  memWs = connect('/memory', (d) => {
    trafficState.memory = d.inuse || 0
    send('evt:memory', d)
  })
  // 供 DNS 日志页面轮询/推送使用（轻量轮询即可）
}

export function stopStreams(): void {
  stopFlag = true
  for (const ws of [trafficWs, logsWs, connsWs, memWs]) {
    try { (ws as any)?.removeAllListeners(); ws?.close() } catch (e) { console.error('[streams] 忽略的异常:', e) }
  }
  trafficWs = logsWs = connsWs = memWs = null
}
