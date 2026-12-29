/**
 * v1.2.0 进程级实时网络监视器：
 * 解析 macOS 自带 /usr/bin/nettop 的两帧累计字节，算出每个进程（按应用名聚合）的实时上行/下行速率。
 * 不依赖 root，不修改任何系统状态；只读采样。
 */
import { execFile } from 'node:child_process'

export interface ProcessNetRow {
  name: string
  pids: number[]
  downRate: number
  upRate: number
  totalDown: number
  totalUp: number
}

export interface NetmonSnapshot {
  ok: boolean
  ts: number
  intervalMs: number
  processes: ProcessNetRow[]
  totalDownRate: number
  totalUpRate: number
  error?: string
  available: boolean
}

interface RawProcess { pid: number; name: string; bytesIn: number; bytesOut: number }

/** 解析单帧 nettop CSV 行：`name.pid,bytes_in,bytes_out,` → Map<pid, RawProcess> */
function parseNettopFrame(lines: string[]): Map<number, RawProcess> {
  const out = new Map<number, RawProcess>()
  for (const line of lines) {
    if (!line || line.startsWith(',')) continue
    const m = /^(.*)\.(\d+),(\d+),(\d+),?\s*$/.exec(line)
    if (!m) continue
    const pid = Number(m[2])
    const name = m[1].trim()
    if (!name || !Number.isFinite(pid)) continue
    out.set(pid, { pid, name, bytesIn: Number(m[3]) || 0, bytesOut: Number(m[4]) || 0 })
  }
  return out
}

/** 解析 `nettop -P -L 2 -s 1 -n -t wifi -t wired -J bytes_in,bytes_out` 输出为速率行 */
export function parseNettopSamples(output: string, intervalMs = 1000): NetmonSnapshot {
  const lines = String(output || '').split(/\r?\n/)
  const headerIdx: number[] = []
  lines.forEach((l, i) => { if (/^\s*,bytes_in,bytes_out/.test(l)) headerIdx.push(i) })
  if (!headerIdx.length) return { ok: false, ts: Date.now(), intervalMs, processes: [], totalDownRate: 0, totalUpRate: 0, available: true, error: 'nettop 输出无法解析' }
  const frames: Array<Map<number, RawProcess>> = []
  for (let k = 0; k < headerIdx.length; k++) {
    const start = headerIdx[k] + 1
    const end = k + 1 < headerIdx.length ? headerIdx[k + 1] : lines.length
    frames.push(parseNettopFrame(lines.slice(start, end)))
  }
  const first = frames[0]
  const second = frames[frames.length - 1]
  const sec = Math.max(0.05, intervalMs / 1000)
  const byName = new Map<string, ProcessNetRow>()
  for (const [pid, cur] of second) {
    const prev = first.get(pid)
    // 采样中途新启动的进程只有第二个帧：没有基线，首帧按 0 计（避免把进程生命周期累计值当瞬时速率）
    const dIn = prev ? Math.max(0, cur.bytesIn - prev.bytesIn) : 0
    const dOut = prev ? Math.max(0, cur.bytesOut - prev.bytesOut) : 0
    if (dIn === 0 && dOut === 0) continue
    const row = byName.get(cur.name) || { name: cur.name, pids: [], downRate: 0, upRate: 0, totalDown: 0, totalUp: 0 }
    if (!row.pids.includes(pid)) row.pids.push(pid)
    row.downRate += dIn / sec
    row.upRate += dOut / sec
    row.totalDown += dIn
    row.totalUp += dOut
    byName.set(cur.name, row)
  }
  const processes = [...byName.values()].sort((a, b) => (b.downRate + b.upRate) - (a.downRate + a.upRate))
  const totalDownRate = processes.reduce((n, r) => n + r.downRate, 0)
  const totalUpRate = processes.reduce((n, r) => n + r.upRate, 0)
  return { ok: true, ts: Date.now(), intervalMs, processes, totalDownRate, totalUpRate, available: true }
}

/** 解析 lsof -nP -iTCP -sTCP:ESTABLISHED 输出：本地源端口 → 进程名（用于把 mihomo 连接归因到发起进程） */
export function parseLsofProcessPorts(output: string): Map<number, string> {
  const map = new Map<number, string>()
  for (const line of String(output || '').split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 9 || parts[0] === 'COMMAND') continue
    const name = parts.find((x) => x.includes('->')) || ''
    const m = /:(\d+)->/.exec(name)
    if (!m) continue
    const port = Number(m[1])
    if (Number.isFinite(port) && port > 0 && !map.has(port)) map.set(port, parts[0])
  }
  return map
}

/** 采样当前 ESTABLISHED TCP 的本地端口 → 进程名映射（lsof 普通用户可用，不依赖 root） */
export function sampleProcessPortMap(timeoutMs = 4000): Promise<Map<number, string>> {
  if (process.platform !== 'darwin') return Promise.resolve(new Map())
  return new Promise((resolve) => {
    execFile('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:ESTABLISHED'], {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      encoding: 'utf-8'
    }, (err, stdout) => {
      if (err && !stdout) { resolve(new Map()); return }
      resolve(parseLsofProcessPorts(stdout || ''))
    })
  })
}

/** 采集一次真实进程级流量快照（macOS nettop，两帧 1 秒间隔） */
export function sampleProcessNet(intervalSec = 1): Promise<NetmonSnapshot> {
  const intervalMs = Math.max(1, Math.round(intervalSec)) * 1000
  const empty = (error: string, available = true): NetmonSnapshot => ({ ok: false, ts: Date.now(), intervalMs, processes: [], totalDownRate: 0, totalUpRate: 0, available, error })
  if (process.platform !== 'darwin') return Promise.resolve(empty('仅支持 macOS nettop', false))
  return new Promise((resolve) => {
    execFile('/usr/bin/nettop', ['-P', '-L', '2', '-s', String(intervalSec), '-n', '-t', 'wifi', '-t', 'wired', '-J', 'bytes_in,bytes_out'], {
      timeout: 15000,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf-8'
    }, (err, stdout) => {
      if (err && !stdout) { resolve(empty('nettop 采样失败：' + String(err.message || err))); return }
      const snap = parseNettopSamples(stdout || '', intervalMs)
      if (!snap.ok) snap.error = snap.error || 'nettop 无输出'
      resolve(snap)
    })
  })
}