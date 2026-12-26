#!/usr/bin/env node
/**
 * 真实冷启动/内存基准（隔离 userData，不读用户真实数据、不碰系统代理）。
 * 用法：
 *   npm run build && node scripts/bench-startup.cjs --runs=3
 *   node scripts/bench-startup.cjs --exe=/Applications/iMrocket.app/Contents/MacOS/iMrocket --runs=3 --out=docs/benchmarks/ci-startup-bench.json
 * 选项：--runs=N（1-6，默认 3）、--exe=PATH（测安装版/打包态；不传则从仓库 root 启动 Electron）、
 *       --out=PATH（默认 docs/benchmarks/ci-startup-bench.json）、--settle=MS（首屏后等待内存稳定，默认 3000）、
 *       --disable-gpu（保留旧基准口径；默认真实启用 GPU）。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { _electron: electron } = require('playwright-core')

const root = path.resolve(__dirname, '..')
const arg = (name, fallback) => {
  const hit = process.argv.find(a => a === '--' + name || a.startsWith('--' + name + '='))
  if (!hit) return fallback
  if (hit === '--' + name) return true
  return hit.slice(name.length + 3)
}
const runs = Math.max(1, Math.min(6, Number(arg('runs', 3)) || 3))
const exe = arg('exe', '') || ''
const out = path.resolve(root, String(arg('out', 'docs/benchmarks/ci-startup-bench.json')))
const settleMs = Math.max(200, Number(arg('settle', 3000)) || 3000)
const disableGpu = !!arg('disable-gpu', false)
const pause = (ms) => new Promise(r => setTimeout(r, ms))
const pkgVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8')).version

/** 递归收集进程树（包含 mihomo/守护脚本等孙进程，避免此前只算直接子进程的低估） */
function collectProcessTree(rootPid) {
  const raw = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss=,args='], { encoding: 'utf-8' })
  const rows = []
  for (const line of raw.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/)
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), rssKB: Number(m[3]), args: m[4].trim() })
  }
  const byParent = new Map()
  for (const r of rows) {
    if (!byParent.has(r.ppid)) byParent.set(r.ppid, [])
    byParent.get(r.ppid).push(r)
  }
  const picked = []
  const queue = [Number(rootPid)]
  const seen = new Set()
  while (queue.length) {
    const pid = queue.shift()
    if (seen.has(pid)) continue
    seen.add(pid)
    const self = rows.find(r => r.pid === pid)
    if (self) picked.push(self)
    for (const c of byParent.get(pid) || []) queue.push(c.pid)
  }
  return picked.map(p => ({
    pid: p.pid,
    rssMB: Math.round(p.rssKB / 1024 * 10) / 10,
    name: processDisplayName(p.args).slice(0, 80)
  }))
}

/** 进程可读名；仓库位于带空格的卷（/Volumes/Time Machine），不能按空格切第一段取 basename */
function processDisplayName(args) {
  const a = String(args || '').trim()
  const app = a.match(/^(.+?\.app)\/Contents\/MacOS\/(.+?)(?:\s+--?\S|$)/)
  if (app) return path.basename(app[1]) + ' / ' + path.basename(app[2])
  const bin = a.match(/^(.+?\/bin\/[^\s]+)/)
  if (bin) return path.basename(bin[1])
  const first = a.startsWith('/') ? a : a.split(/\s+/)[0]
  return path.basename(first || a)
}

/** macOS 物理内存占用（Activity Monitor 口径；避免多进程 RSS 重复计算共享框架页） */
function footprintMB(pid) {
  try {
    const out = execFileSync('/usr/bin/footprint', ['-p', String(pid)], { encoding: 'utf-8', timeout: 5000 })
    const matches = [...out.matchAll(/phys_footprint:\s+([\d.]+)\s*(KB|MB|GB)/g)]
    if (!matches.length) return null
    const m = matches[matches.length - 1]
    const n = Number(m[1])
    const unit = m[2]
    const mb = unit === 'GB' ? n * 1024 : unit === 'KB' ? n / 1024 : n
    return Math.round(mb * 10) / 10
  } catch { return null }
}

function readTrace(file) {
  try {
    const marks = {}
    for (const line of fs.readFileSync(file, 'utf-8').split('\n')) {
      const m = line.match(/^\[startup\]\s+(\S+)\s+([\d.]+)ms/)
      if (m && marks[m[1]] == null) marks[m[1]] = Math.round(Number(m[2]))
    }
    return marks
  } catch { return {} }
}

async function once(i) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-bench-'))
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    mixedPort: 19897 + i, controllerPort: 19190 + i, sysProxyOn: false, wideLayout: false, lang: 'zh',
    autoUpdateMin: 0, autoStart: false, simpleMode: true, notify: false, overwriteExisting: false
  }, null, 2))
  const traceFile = path.join(userData, 'startup-trace.log')
  const launchArgs = exe ? [] : [root]
  launchArgs.push('--user-data-dir=' + userData)
  if (disableGpu) launchArgs.push('--disable-gpu')
  let app = null
  const t0 = performance.now()
  try {
    app = await electron.launch({
      ...(exe ? { executablePath: exe } : {}),
      args: launchArgs,
      ...(exe ? {} : { cwd: root }),
      env: {
        ...process.env, NODE_ENV: 'production', IMROCKET_E2E: '1',
        IMROCKET_STARTUP_TRACE: '1', IMROCKET_STARTUP_TRACE_FILE: traceFile
      },
      timeout: 60000
    })
    const tLaunch = Math.round(performance.now() - t0)
    const win = await app.firstWindow({ timeout: 60000 })
    const tWindow = Math.round(performance.now() - t0)
    await win.waitForLoadState('domcontentloaded')
    const tDom = Math.round(performance.now() - t0)
    await win.waitForFunction(() => document.body && document.body.innerText.length > 20 && !!window.api, null, { timeout: 30000 }).catch(() => {})
    const tReady = Math.round(performance.now() - t0)
    await pause(settleMs)
    const info = await win.evaluate(() => ({
      title: document.title,
      bodyChars: document.body.innerText.length,
      heap: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576 * 10) / 10 : null,
      dcl: Math.round(performance.timing.domContentLoadedEventEnd - performance.timing.navigationStart),
      load: Math.round(performance.timing.loadEventEnd - performance.timing.navigationStart),
      nodes: document.getElementsByTagName('*').length
    }))
    // 多次采样取中位数，过滤启动后短时 networksetup/scutil 子进程带来的毛刺
    const memSamples = []
    try {
      for (let s = 0; s < 5; s++) {
        if (s > 0) await pause(700)
        const ps = collectProcessTree(app.process().pid)
        memSamples.push({ rssMB: Math.round(ps.reduce((n, p) => n + p.rssMB, 0) * 10) / 10, ps })
      }
    } catch { /* ignore */ }
    const sorted = memSamples.slice().sort((a, b) => a.rssMB - b.rssMB)
    const median = sorted[Math.floor(sorted.length / 2)] || { rssMB: null, ps: [] }
    const rssMB = median.rssMB, procCount = median.ps.length
    const processes = median.ps.map(p => ({ ...p, footprintMB: footprintMB(p.pid) }))
    const fpVals = processes.map(p => p.footprintMB).filter(v => v != null)
    const treeFootprintMB = fpVals.length ? Math.round(fpVals.reduce((a, b) => a + b, 0) * 10) / 10 : null
    return {
      run: i + 1, tLaunch, tWindow, tDom, tReady, ...info, rssMB, procCount, processes, treeFootprintMB,
      footprintMissing: processes.length - fpVals.length,
      rssMinMB: sorted.length ? sorted[0].rssMB : null,
      rssMaxMB: sorted.length ? sorted[sorted.length - 1].rssMB : null,
      startupTrace: readTrace(traceFile), hostLoad1: Math.round(Math.max(os.loadavg()[0], os.loadavg()[1]) * 100) / 100
    }
  } finally {
    try { if (app) await app.close() } catch { /* ignore */ }
    await pause(400)
    try { fs.rmSync(userData, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

;(async () => {
  const results = []
  for (let i = 0; i < runs; i++) {
    const r = await once(i)
    results.push(r)
    console.log(`run ${r.run}: launch=${r.tLaunch}ms window=${r.tWindow}ms dom=${r.tDom}ms ready=${r.tReady}ms heap=${r.heap}MB rss=${r.rssMB}MB procs=${r.procCount}`)
  }
  const avg = (k) => Math.round(results.reduce((n, r) => n + (Number(r[k]) || 0), 0) / results.length)
  const avgTrace = (name) => {
    const vals = results.map(r => Number(r.startupTrace && r.startupTrace[name])).filter(Number.isFinite)
    return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null
  }
  const summary = {
    generatedAt: new Date().toISOString(), appVersion: pkgVersion,
    electron: require('electron/package.json').version,
    mode: exe ? 'packaged' : 'repo-source',
    executable: exe || 'electron + repo root',
    gpuDisabled: disableGpu,
    host: { platform: process.platform, arch: process.arch, cpus: os.cpus().length, totalMemMB: Math.round(os.totalmem() / 1048576) },
    runs: results.length,
    avg: {
      launchMs: avg('tLaunch'), windowMs: avg('tWindow'), domMs: avg('tDom'), readyMs: avg('tReady'),
      pageDclMs: avg('dcl'), rendererHeapMB: avg('heap'), processTreeRssMB: avg('rssMB'), processTreeFootprintMB: avg('treeFootprintMB'), processCount: avg('procCount'),
      mainModuleLoadedMs: avgTrace('main-module-loaded'), whenReadyMs: avgTrace('whenReady'),
      windowShownMs: avgTrace('window-shown'), readyToShowMs: avgTrace('ready-to-show'), uiReadyMs: avgTrace('ui-ready'),
      kernelStartReturnedMs: avgTrace('kernel-start-returned')
    },
    results
  }
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, JSON.stringify(summary, null, 2))
  console.log('AVG: ' + JSON.stringify(summary.avg))
  console.log('written: ' + out)
})().catch(e => { console.error(e); process.exit(1) })
