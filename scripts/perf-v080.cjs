// v0.8.0 可重复性能基准：启动耗时 / 包体 / 空闲内存 / 空闲 CPU（前台可见 & 窗口隐藏）
// 用法：node scripts/perf-v080.cjs [--runs=3] [--out=/tmp/perf.json] [--executable=/path/to/app]
// 单次运行约 40s（启动 + 可见空闲 15s + 隐藏空闲 15s）；默认 3 次约 2.5 分钟，测量期间不要并发跑构建/E2E
const path = require('path')
const fs = require('fs')
const os = require('os')
const { execFileSync } = require('child_process')
const ROOT = path.resolve(__dirname, '..')
const { _electron: electron } = require(path.join(ROOT, 'node_modules', 'playwright-core'))

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const m = a.match(/^--([^=]+)=?(.*)$/); return m ? [m[1], m[2] || '1'] : [a, '1'] }))
const RUNS = Number(args.runs || 3)
const OUT = args.out || ''
const EXE = args.executable || ''
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function dirBytes(dir) {
  let total = 0; let files = 0
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { total += fs.statSync(p).size; files++ } } }
  try { walk(dir) } catch {}
  return { bytes: total, files }
}
function psTable() {
  const out = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss=,time=', '-c'], { encoding: 'utf-8' })
  const map = new Map()
  for (const line of out.trim().split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+([\d:]+\.?\d*)$/)
    if (!m) continue
    let secs = 0
    for (const part of m[4].split(':')) secs = secs * 60 + parseFloat(part)

    map.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), rssKB: Number(m[3]), cpuSec: secs })
  }
  return map
}
function descendants(rootPid, table) {
  const res = new Set([rootPid])
  let changed = true
  while (changed) {
    changed = false
    for (const p of table.values()) if (!res.has(p.pid) && res.has(p.ppid)) { res.add(p.pid); changed = true }
  }
  return [...res].map((pid) => table.get(pid)).filter(Boolean)
}
function sample(rootPid) {
  const table = psTable()
  const list = descendants(rootPid, table)
  return { rssKB: list.reduce((a, b) => a + b.rssKB, 0), cpuSec: list.reduce((a, b) => a + b.cpuSec, 0), procs: list.length }
}

async function launchOnce(userData) {
  const t0 = Date.now()
  const app = await electron.launch({
    args: EXE ? ['--user-data-dir=' + userData, '--disable-gpu'] : [ROOT, '--user-data-dir=' + userData, '--disable-gpu'],
    cwd: ROOT,
    executablePath: EXE || undefined,
    env: { ...process.env, NODE_ENV: 'production', IMROCKET_E2E: '1' },
    timeout: 30000,
  })
  const tWindow = Date.now() - t0
  const win = await app.firstWindow({ timeout: 20000 })
  const tFirstWindow = Date.now() - t0
  await win.waitForLoadState('domcontentloaded')
  const tDom = Date.now() - t0
  await win.waitForSelector('.tab', { timeout: 15000 })
  const tShell = Date.now() - t0
  await win.waitForSelector('.home-empty, .home-hero, .home-grid, .home-wrap', { timeout: 8000 }).catch(() => {})
  const tHome = Date.now() - t0
  let tCore = 0
  const c0 = Date.now()
  while (Date.now() - c0 < 15000) {
    try { if ((await win.evaluate(() => window.api.coreStatus())).running) { tCore = Date.now() - t0; break } } catch {}
    await sleep(120)
  }
  const nav = await win.evaluate(() => {
    const n = performance.getEntriesByType('navigation')[0]
    return n ? { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd), now: Math.round(performance.now()) } : null
  })
  const mainPid = await app.evaluate(() => process.pid)
  return { app, win, mainPid, t: { tWindow, tFirstWindow, tDom, tShell, tHome, tCore }, nav }
}

async function idleMeasure(app, win, mainPid) {
  await sleep(6000)
  // 前台可见 15 秒
  const a0 = sample(mainPid); const w0 = Date.now()
  await sleep(15000)
  const a1 = sample(mainPid); const w1 = Date.now()
  const visible = { rssMB: +(a1.rssKB / 1024).toFixed(1), cpuPct: +(((a1.cpuSec - a0.cpuSec) / ((w1 - w0) / 1000)) * 100).toFixed(2), procs: a1.procs }
  // 窗口隐藏 15 秒
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; if (w) w.hide() })
  await sleep(2500)
  const b0 = sample(mainPid); const v0 = Date.now()
  await sleep(15000)
  const b1 = sample(mainPid); const v1 = Date.now()
  const hidden = { rssMB: +(b1.rssKB / 1024).toFixed(1), cpuPct: +(((b1.cpuSec - b0.cpuSec) / ((v1 - v0) / 1000)) * 100).toFixed(2), procs: b1.procs }
  return { visible, hidden }
}

;(async () => {
  const result = { at: new Date().toISOString(), version: JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8')).version, executable: EXE || 'dev(out/)', bundles: {}, startup: [], idle: null }
  if (!EXE) {
    result.bundles = {
      main: dirBytes(path.join(ROOT, 'out/main')),
      preload: dirBytes(path.join(ROOT, 'out/preload')),
      renderer: dirBytes(path.join(ROOT, 'out/renderer')),
    }
  }
  // 启动 N 次
  for (let i = 0; i < RUNS; i++) {
    const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-perf-'))
    fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ mixedPort: 27897, controllerPort: 29090, sysProxyOn: false, wideLayout: false, lang: 'zh', autoUpdateMin: 0, autoStart: false, notify: false }))
    const s = await launchOnce(ud)
    result.startup.push(s.t)
    if (i === 0) {
      result.nav = s.nav
      result.idle = await idleMeasure(s.app, s.win, s.mainPid)
    }
    try { await s.app.close() } catch {}
    await sleep(500)
    try { fs.rmSync(ud, { recursive: true, force: true }) } catch {}
  }
  const med = (arr) => { const a = [...arr].sort((x, y) => x - y); return a[Math.floor(a.length / 2)] }
  result.median = { tFirstWindow: med(result.startup.map((x) => x.tFirstWindow)), tDom: med(result.startup.map((x) => x.tDom)), tShell: med(result.startup.map((x) => x.tShell)), tHome: med(result.startup.map((x) => x.tHome)), tCore: med(result.startup.map((x) => x.tCore)) }
  const warm = result.startup.slice(1).length ? result.startup.slice(1) : result.startup
  result.steadyMedian = { tFirstWindow: med(warm.map((x) => x.tFirstWindow)), tDom: med(warm.map((x) => x.tDom)), tShell: med(warm.map((x) => x.tShell)), tHome: med(warm.map((x) => x.tHome)), tCore: med(warm.map((x) => x.tCore)) }
  const text = JSON.stringify(result, null, 2)
  if (OUT) fs.writeFileSync(OUT, text + '\n')
  console.log(text)
})().catch((e) => { console.error(e); process.exit(1) })
