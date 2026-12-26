#!/usr/bin/env node
/* 性能基准：冷启动到首屏可见耗时、空闲 4 秒后的 Electron 进程数 / 总工作集 / JS 堆。
 * 复现：node scripts/perf-bench.cjs --exe "/Applications/iMrocket.app/Contents/MacOS/iMrocket" --runs 3
 * 说明：每次使用全新临时 userData 与独立端口（17990/19190），不触碰用户真实配置与系统代理。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createRequire } = require('node:module')

const repo = path.resolve(__dirname, '..')
const req = createRequire(path.join(repo, 'package.json'))
const { _electron: electron } = req('playwright-core')
const pause = (ms) => new Promise((r) => setTimeout(r, ms))

function parseArgs() {
  const a = process.argv.slice(2)
  const out = { exe: '/Applications/iMrocket.app/Contents/MacOS/iMrocket', runs: 3, label: 'current', disableGpu: false }
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--exe') out.exe = a[++i]
    else if (a[i] === '--runs') out.runs = Math.max(1, Number(a[++i]) || 1)
    else if (a[i] === '--label') out.label = a[++i]
    else if (a[i] === '--disable-gpu') out.disableGpu = true
  }
  return out
}

async function runOnce(exe, label, disableGpu) {
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-perf-'))
  fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({
    mixedPort: 17990, controllerPort: 19190, sysProxyOn: false, wideLayout: false, lang: 'zh',
    autoUpdateMin: 0, autoStart: false, simpleMode: true, notify: false, overwriteExisting: false, mode: 'rule'
  }))
  let app = null
  const t0 = Date.now()
  try {
    const args = ['--user-data-dir=' + ud]
    if (disableGpu) args.push('--disable-gpu')
    app = await electron.launch({
      executablePath: exe, args,
      env: { ...process.env, NODE_ENV: 'production', IMROCKET_E2E: '1' }, timeout: 60000
    })
    const win = await app.firstWindow({ timeout: 30000 })
    await win.waitForSelector('.app-shell', { state: 'visible', timeout: 30000 })
    const tVisible = Date.now() - t0
    const renderer = await win.evaluate(() => {
      const n = performance.getEntriesByType('navigation')[0]
      const res = performance.getEntriesByType('resource').map((r) => (r.name || '').split('/').pop()).filter(Boolean)
      return {
        dclMs: Math.round(n.domContentLoadedEventEnd),
        loadMs: Math.round(n.loadEventEnd),
        domNodes: document.querySelectorAll('*').length,
        scripts: [...document.scripts].map((s) => s.src.split('/').pop()),
        resources: res.length
      }
    })
    await pause(4000)
    const metrics = await app.evaluate(({ app }) => {
      const ms = app.getAppMetrics()
      const round = (n) => Math.round(n * 10) / 10
      return {
        processes: ms.length,
        processTypes: ms.map((x) => x.type),
        workingSetMB: round(ms.reduce((a, x) => a + x.memory.workingSetSize, 0) / 1024),
        perProcessMB: ms.map((x) => ({ type: x.type, rssMB: round(x.memory.workingSetSize / 1024) }))
      }
    })
    const jsHeapMB = await win.evaluate(() => performance.memory
      ? Math.round((performance.memory.usedJSHeapSize / 1048576) * 10) / 10
      : null)
    await app.close()
    app = null
    await pause(400)
    return { label, tVisibleMs: tVisible, ...renderer, ...metrics, rendererJSHeapMB: jsHeapMB }
  } catch (e) {
    try { if (app) await app.close() } catch { /* ignore */ }
    throw e
  } finally {
    try { fs.rmSync(ud, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

function median(arr) {
  const a = [...arr].sort((x, y) => x - y)
  return a.length % 2 ? a[(a.length - 1) / 2] : Math.round(((a[a.length / 2 - 1] + a[a.length / 2]) / 2) * 10) / 10
}

async function main() {
  const opts = parseArgs()
  if (!fs.existsSync(opts.exe)) throw new Error('找不到可执行文件：' + opts.exe)
  const runs = []
  for (let i = 0; i < opts.runs; i++) {
    const r = await runOnce(opts.exe, opts.label, opts.disableGpu)
    runs.push(r)
    console.log(JSON.stringify(r))
  }
  if (runs.length > 1) {
    console.log(JSON.stringify({
      summary: opts.label,
      runs: runs.length,
      medianVisibleMs: median(runs.map((r) => r.tVisibleMs)),
      medianDclMs: median(runs.map((r) => r.dclMs)),
      medianLoadMs: median(runs.map((r) => r.loadMs)),
      medianWorkingSetMB: median(runs.map((r) => r.workingSetMB)),
      medianProcesses: median(runs.map((r) => r.processes)),
      medianJSHeapMB: median(runs.map((r) => r.rendererJSHeapMB))
    }))
  }
}

if (require.main === module) main().catch((e) => { console.error(e && e.stack || e); process.exit(1) })
module.exports = { runOnce }