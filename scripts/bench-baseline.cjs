'use strict'
/**
 * 极限重构性能基准脚本（同等条件测量：基线、第1轮、第2轮、第3轮使用同一脚本）
 * 测量方式全部隔离进行（独立 userData / socket / 假 networksetup / 动态端口），绝不触碰线上代理。
 * 输出 JSON：原生壳 RSS、原生+内核总 RSS、冷启动到 /ping 毫秒数、/status 延迟均值与 p95、代理本地吞吐 MB/s、包体大小。
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const net = require('node:net')
const { spawn, execFileSync, execFile } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const APP = process.env.IMROCKET_APP_PATH || path.join(ROOT, 'dist', 'mac-universal', 'iMrocket.app')
const BIN = path.join(APP, 'Contents', 'MacOS', 'iMrocketNative')
const RES = path.join(APP, 'Contents', 'Resources')
const SAMPLES = Number(process.env.BENCH_SAMPLES || 3)
const STATS_ITERS = Number(process.env.BENCH_STATS_ITERS || 200)
const THROUGHPUT_MB = Number(process.env.BENCH_THROUGHPUT_MB || 32)

function rssKb(pid) {
  try { return Number(execFileSync('/bin/ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim()) || 0 } catch { return 0 }
}
function childCorePid(ud) {
  try {
    const out = execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
    for (const line of out.split('\n')) {
      if (line.includes('mihomo') && line.includes(ud + '/config.yaml')) {
        const m = line.trim().match(/^(\d+)\s+/)
        if (m) return Number(m[1])
      }
    }
  } catch { /* ignore */ }
  return 0
}
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
  })
}
function sockReq(sock, method, p, timeoutMs = 10000) {
  const t0 = performance.now()
  return new Promise((resolve) => {
    const req = http.request({ socketPath: sock, method, path: p, headers: { Connection: 'close' } }, (res) => {
      res.on('data', () => {})
      res.on('end', () => resolve({ status: res.statusCode, ms: performance.now() - t0 }))
    })
    req.on('error', () => resolve({ status: 0, ms: performance.now() - t0 }))
    req.setTimeout(timeoutMs, () => { req.destroy() })
    req.end()
  })
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const median = (a) => { const b = [...a].sort((x, y) => x - y); return b.length % 2 ? b[(b.length - 1) / 2] : (b[b.length / 2 - 1] + b[b.length / 2]) / 2 }
const round1 = (n) => Math.round(n * 10) / 10

async function runOne(iter) {
  const base = fs.mkdtempSync('/tmp/perfbench-')
  const ud = path.join(base, 'ud'), sock = path.join(base, 'c.sock'), nsDir = path.join(base, 'ns')
  fs.mkdirSync(ud, { recursive: true }); fs.mkdirSync(nsDir, { recursive: true })
  fs.writeFileSync(path.join(nsDir, 'services'), 'Wi-Fi\n')
  const nsBin = path.join(base, 'fake-ns')
  execFileSync('/usr/bin/clang', ['-O2', path.join(ROOT, 'tests/fixtures/fake-networksetup.c'), '-o', nsBin], { stdio: 'pipe' })
  const [mixedPort, controllerPort, targetPort] = [await freePort(), await freePort(), await freePort()]
  fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ mixedPort, controllerPort, sysProxyOn: false, kernel: 'mihomo', mode: 'rule', tun: { enable: false }, customRules: ['DOMAIN-SUFFIX,openai.com,PROXY','GEOIP,CN,DIRECT','GEOSITE,cn,DIRECT'] }))
  const uinfo = Buffer.from('aes-128-gcm:benchpass').toString('base64')
  const NODES = Number(process.env.BENCH_NODES || 200)
  const uris = Array.from({ length: NODES }, (_, i) => 'ss://' + uinfo + '@192.0.2.' + ((i % 200) + 1) + ':' + (20000 + i) + '#Bench-' + i).join('\n')
  fs.writeFileSync(path.join(ud, 'subscriptions.json'), JSON.stringify([{ id: 'b1', name: 'bench', content: uris, nodeCount: NODES }]))
  for (const g of ['country.mmdb','ASN.mmdb','geosite.dat']) { try { fs.copyFileSync(path.join(RES, 'geo', g), path.join(ud, g)) } catch {} }
  const env = { ...process.env, IMROCKET_USER_DATA: ud, IMROCKET_SOCKET: sock, IMROCKET_HELPER_SOCKET: path.join(base, 'h.sock'), IMROCKET_NETWORKSETUP: nsBin, FAKE_NS_DIR: nsDir, IMROCKET_RESOURCES_DIR: RES }
  delete env.ELECTRON_RUN_AS_NODE

  // 本地大文件服务器用于代理吞吐测试
  const buf = Buffer.alloc(1024 * 1024, 7)
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': THROUGHPUT_MB * buf.length })
    for (let i = 0; i < THROUGHPUT_MB; i++) res.write(buf)
    res.end()
  })
  await new Promise(r => srv.listen(targetPort, '127.0.0.1', r))

  await new Promise((res) => execFile(path.join(APP, 'Contents/Helpers/iMrocketStudio.app/Contents/MacOS/iMrocket'), ['-r', path.join(RES, 'bin/imrocket-worker-preload.cjs'), path.join(RES, 'bin/imrocket-worker.cjs'), 'rebuild'], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 90000 }, () => res()))
  const tLaunch = performance.now()
  const child = spawn(BIN, [], { env, stdio: 'ignore' })
  try {
  let pingMs = 0
  for (let i = 0; i < 200; i++) {
    const r = await sockReq(sock, 'GET', '/ping', 1000)
    if (r.status === 200) { pingMs = performance.now() - tLaunch; break }
    await sleep(25)
  }
  // 等待 NativeEngine.bootstrap 完成接管（早期 /ping 在 Engine 接管前即 200，而 /status 需 Engine 接管后才是 200）
  for (let i = 0; i < 200; i++) {
    const st = await sockReq(sock, 'GET', '/status', 1000)
    if (st.status === 200) break
    await sleep(25)
  }
  // /on 拉起真内核
  const tOnStart = performance.now()
  await new Promise((resolve) => {
    const req = http.request({ socketPath: sock, method: 'POST', path: '/on' }, (res) => { res.on('data', () => {}); res.on('end', resolve) })
    req.on('error', resolve); req.setTimeout(60000, () => { req.destroy(); resolve() }); req.end()
  })
  // 轮询等待内核控制器 /version 真正就绪（真实连接就绪时间）
  let coreReadyMs = 0
  for (let i = 0; i < 300; i++) {
    const st = await sockReq(sock, 'GET', '/status', 1000)
    if (st.status === 200 && childCorePid(ud) > 0) { coreReadyMs = performance.now() - tOnStart; break }
    await sleep(100)
  }
  await sleep(6000)
  const stChk = await sockReq(sock, 'GET', '/status', 3000)
  const nativeRssMb = rssKb(child.pid) / 1024
  const cpid = childCorePid(ud)
  const coreRssMb = cpid ? rssKb(cpid) / 1024 : 0

  // /status 延迟
  const times = []
  for (let i = 0; i < STATS_ITERS; i++) {
    const r = await sockReq(sock, 'GET', '/status', 3000)
    times.push(r.ms)
  }
  const sorted = [...times].sort((a, b) => a - b)
  const statusMean = times.reduce((a, b) => a + b, 0) / times.length
  const statusP95 = sorted[Math.floor(sorted.length * 0.95)] || 0

  // 代理吞吐：给订阅加一个本地 DIRECT 组（直接 MATCH 直连已够测代理端口转发吞吐，或走 /configs）
  // 直接测混合端口代理转发到本地 targetPort（默认规则含 IP-CIDR 127.0.0.0/8 DIRECT，经 mixed-port 转发链路同样经过 mihomo）
  const t0 = performance.now()
  let receivedBytes = 0
  let tpStatus = 0
  await new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: mixedPort, method: 'GET', headers: { Host: '127.0.0.1:' + targetPort }, path: 'http://127.0.0.1:' + targetPort + '/data' }, (res) => {
      tpStatus = res.statusCode
      res.on('data', (c) => { receivedBytes += c.length })
      res.on('end', resolve)
    })
    req.on('error', resolve)
    req.setTimeout(30000, () => { req.destroy(); resolve() })
    req.end()
  })
  const tpSec = (performance.now() - t0) / 1000
  const throughputMbps = tpSec > 0 ? THROUGHPUT_MB / tpSec : 0
  if (!stChk || stChk.status !== 200 || coreRssMb <= 0 || tpStatus !== 200 || receivedBytes < THROUGHPUT_MB * 1024 * 1024) {
    throw new Error(`无效基准样本：内核或代理链路未就绪 coreStatus=${stChk && stChk.status} coreRss=${coreRssMb} tpStatus=${tpStatus} received=${receivedBytes}`)
  }

  // /off 与清理
  const wrT=[]
  for (let k=0;k<3;k++){ const tW=performance.now(); await new Promise(r=>execFile(path.join(APP,'Contents/Helpers/iMrocketStudio.app/Contents/MacOS/iMrocket'),['-r',path.join(RES,'bin/imrocket-worker-preload.cjs'),path.join(RES,'bin/imrocket-worker.cjs'),'rebuild'],{env:{...env,ELECTRON_RUN_AS_NODE:'1'},timeout:90000},()=>r())) ; wrT.push(performance.now()-tW) }
  await sockReq(sock, 'POST', '/off', 15000)
  try { child.kill('SIGKILL') } catch {}
  try { execFileSync('/usr/bin/pkill', ['-9', '-f', '-d ' + ud], { stdio: 'ignore' }) } catch {}
  srv.close()
  try { fs.rmSync(base, { recursive: true, force: true }) } catch {}
  return { coreRunning: stChk.status === 200, nativeRssMb, coreRssMb, totalNativeCoreRssMb: nativeRssMb + coreRssMb, coldStartPingMs: pingMs, coreReadyAfterOnMs: coreReadyMs, statusMeanMs: statusMean, statusP95Ms: statusP95, proxyThroughputMBs: throughputMbps, workerRebuildMs: wrT.sort((a,b)=>a-b)[1] || 0 }
  } catch (e) {
    try { child.kill('SIGKILL') } catch {}
    try { execFileSync('/usr/bin/pkill', ['-9', '-f', '-d ' + ud], { stdio: 'ignore' }) } catch {}
    try { srv.close() } catch {}
    try { fs.rmSync(base, { recursive: true, force: true }) } catch {}
    throw e
  }
}

async function main() {
  const appSize = (() => { for (const p of [path.join(RES, 'app.asar'), path.join(APP, 'Contents/Helpers/iMrocketStudio.app/Contents/Resources/app.asar')]) { try { return fs.statSync(p).size } catch {} } return 0 })()
  const runs = []
  for (let i = 0; i < SAMPLES; i++) {
    const r = await runOne(i)
    runs.push(r)
    console.log('sample', i + 1, JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, round1(v)]))))
    await sleep(1000)
  }
  const out = {
    meta: { date: new Date().toISOString(), appPath: APP, samples: SAMPLES, statsIters: STATS_ITERS, throughputMB: THROUGHPUT_MB },
    nativeRssMb: round1(median(runs.map(r => r.nativeRssMb))),
    coreRssMb: round1(median(runs.map(r => r.coreRssMb))),
    totalNativeCoreRssMb: round1(median(runs.map(r => r.totalNativeCoreRssMb))),
    coldStartPingMs: round1(median(runs.map(r => r.coldStartPingMs))),
    statusMeanMs: round1(median(runs.map(r => r.statusMeanMs))),
    statusP95Ms: round1(median(runs.map(r => r.statusP95Ms))),
    proxyThroughputMBs: round1(median(runs.map(r => r.proxyThroughputMBs))),
    workerRebuildMs: round1(median(runs.map(r => r.workerRebuildMs))),
    appAsarBytes: appSize
  }
  fs.mkdirSync(path.dirname(process.env.BENCH_OUT || path.join(ROOT, 'docs/benchmarks/latest.json')), { recursive: true })
  fs.writeFileSync(process.env.BENCH_OUT || path.join(ROOT, 'docs/benchmarks/latest.json'), JSON.stringify(out, null, 2) + '\n')
  console.log('BENCH_RESULT ' + JSON.stringify(out))
}
main().catch(e => { console.error(e); process.exit(1) })
