#!/usr/bin/env node
/**
 * 72 小时长稳报告：读取 userData/soak-stats.json，输出人类可读摘要或 JSON。
 * 用法：
 *   node scripts/soak-report.cjs [--file=~/Library/Application Support/iMrocket/soak-stats.json]
 *        [--json] [--require-hours=72] [--out=PATH]
 * 退出码：1 = 样本缺失/损坏；2 = 未达到要求覆盖时长（默认不启用，仅传 --require-hours 时检查）。
 * 指标公式与 src/main/soak.ts 的 summarizeSoak() 保持一致。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const arg = (name, def) => {
  const hit = process.argv.find(a => a === '--' + name || a.startsWith('--' + name + '='))
  if (!hit) return def
  return hit === '--' + name ? true : hit.slice(name.length + 3)
}
const expand = p => String(p).replace(/^~(?=$|\/)/, os.homedir())
const defaultFile = path.join(os.homedir(), 'Library', 'Application Support', 'iMrocket', 'soak-stats.json')
const file = path.resolve(expand(arg('file', defaultFile)))
const requireHours = Number(arg('require-hours', 0))
const round = (v, d) => { const p = 10 ** d; return Math.round(v * p) / p }
const num = v => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : 0 }
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0
function percentile(sorted, p) {
  if (!sorted.length) return 0
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p / 100) - 1))]
}
function summarize(state) {
  const list = (state && Array.isArray(state.samples) ? state.samples : []).filter(s => s && typeof s === 'object')
  const n = list.length
  if (!n) return { samples: 0, windowHours: 0, error: '没有有效样本' }
  const first = list[0], last = list[n - 1]
  const rss = list.map(s => num(s.rssMB)), heap = list.map(s => num(s.heapMB)), hand = list.map(s => num(s.handles))
  const lags = list.map(s => num(s.lagMs)).sort((a, b) => a - b)
  let coreDownSamples = 0, crashEvents = 0
  for (let i = 0; i < n; i++) {
    if (!list[i].core) coreDownSamples++
    if (i > 0 && num(list[i].crashBytes) > num(list[i - 1].crashBytes)) crashEvents++
  }
  const edge = Math.max(1, Math.floor(n * 0.1))
  const head = rss.slice(0, edge), tail = rss.slice(-edge)
  const rssTrendMB = round(avg(tail) - avg(head), 1)
  const hHead = hand.slice(0, edge), hTail = hand.slice(-edge)
  const handlesTrend = Math.round(avg(hTail) - avg(hHead))
  const leakSuspect = n >= 10 && ((rssTrendMB > Math.max(60, avg(head) * 0.35)) || (handlesTrend >= 50 && hTail.every(v => v > Math.max(...hHead))))
  return {
    samples: n, windowHours: round(Math.max(0, num(last.t) - num(first.t)) / 3600000, 2),
    firstAt: first.t, lastAt: last.t,
    rssLast: round(rss[n - 1], 1), rssAvg: round(avg(rss), 1), rssMax: round(Math.max(...rss), 1),
    heapLast: round(heap[n - 1], 1), heapMax: round(Math.max(...heap), 1),
    handlesLast: Math.round(hand[n - 1]), handlesMax: Math.round(Math.max(...hand)),
    lagP95: round(percentile(lags, 95), 2), lagMax: round(Math.max(...lags), 2),
    coreDownSamples, crashEvents, rssTrendMB, handlesTrend, leakSuspect
  }
}
let state
try { state = JSON.parse(fs.readFileSync(file, 'utf-8')) } catch (e) {
  console.error('SOAK FAIL: 读取失败 ' + file + ' — ' + e.message); process.exit(1)
}
const s = summarize(state)
if (!s.samples) { console.error('SOAK FAIL: ' + file + ' 中没有有效样本'); process.exit(1) }
const verdict = s.leakSuspect ? 'SUSPECT' : 'OK'
const lines = [
  `SOAK ${verdict}: ${s.samples} 条样本，覆盖 ${s.windowHours}h（${new Date(s.firstAt).toISOString()} → ${new Date(s.lastAt).toISOString()}）`,
  `  主进程 RSS: 末 ${s.rssLast}MB / 均 ${s.rssAvg}MB / 峰 ${s.rssMax}MB，首尾趋势 ${s.rssTrendMB >= 0 ? '+' : ''}${s.rssTrendMB}MB`,
  `  JS 堆: 末 ${s.heapLast}MB / 峰 ${s.heapMax}MB；句柄: 末 ${s.handlesLast} / 峰 ${s.handlesMax} / 趋势 ${s.handlesTrend >= 0 ? '+' : ''}${s.handlesTrend}`,
  `  事件循环延迟 P95 ${s.lagP95}ms / 最大 ${s.lagMax}ms；内核掉线样本 ${s.coreDownSamples}；崩溃日志增长 ${s.crashEvents} 次`,
  `  泄漏判定: ${s.leakSuspect ? '疑似持续增长' : '未见可疑泄漏'}`
]
const out = arg('out', '')
if (out) {
  const p = path.resolve(expand(out))
  fs.writeFileSync(p, JSON.stringify({ file, summary: s, verdict, generatedAt: new Date().toISOString() }, null, 2))
  lines.push('  JSON 写入: ' + p)
}
if (arg('json', false)) console.log(JSON.stringify(s, null, 2))
else console.log(lines.join('\n'))
if (requireHours > 0 && s.windowHours < requireHours) {
  console.error(`SOAK 未达覆盖要求: ${s.windowHours}h < ${requireHours}h`); process.exit(2)
}
