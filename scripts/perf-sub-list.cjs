#!/usr/bin/env node
// v0.8.0 sub:list IPC 载荷基准：对比「整包下发订阅正文」与「只下发元数据」的序列化字节数与 structuredClone 耗时。
// 用法：node scripts/perf-sub-list.cjs <subscriptions.json 路径> [迭代次数]
// 说明：只读指定文件，不写盘、不启动应用（传入真实用户数据路径也是只读）。
const fs = require('node:fs')
const { performance } = require('node:perf_hooks')

const file = process.argv[2]
const N = Number(process.argv[3] || 20)
if (!file) { console.error('usage: node scripts/perf-sub-list.cjs <subscriptions.json> [N]'); process.exit(2) }
const raw = fs.readFileSync(file, 'utf-8')

function oldMap() {
  const subs = JSON.parse(raw)
  return subs.map((s) => { let name = s.name || ''; if (/^https?:\/\//i.test(name)) { try { name = new URL(name).hostname || name } catch {} } return { ...s, name } })
}
function newMap() {
  const subs = JSON.parse(raw)
  return subs.map((s) => {
    let name = s.name || ''
    if (/^https?:\/\//i.test(name)) { try { name = new URL(name).hostname || name } catch {} }
    const content = s.content
    const { content: _omit, ...meta } = s
    const contentBytes = typeof content === 'string' ? Buffer.byteLength(content) : 0
    return { ...meta, name, hasContent: contentBytes > 0, contentBytes }
  })
}
function bench(fn) {
  const times = []
  let payload
  for (let i = 0; i < N; i++) {
    const t0 = performance.now()
    payload = fn()
    // Electron IPC 走 structured clone：用 structuredClone 测量渲染层收到的克隆成本
    structuredClone(payload)
    times.push(performance.now() - t0)
  }
  times.sort((a, b) => a - b)
  const bytes = Buffer.byteLength(JSON.stringify(payload))
  return { bytes, medianMs: +times[Math.floor(N / 2)].toFixed(2) }
}
const a = bench(oldMap)
const b = bench(newMap)
const src = fs.statSync(file)
console.log(JSON.stringify({
  file, fileBytes: src.size, iterations: N,
  before: { ipcBytes: a.bytes, cloneAndBuildMs: a.medianMs },
  after: { ipcBytes: b.bytes, cloneAndBuildMs: b.medianMs },
  savedPct: +((1 - b.bytes / a.bytes) * 100).toFixed(2)
}, null, 2))
