/* 真实回归：WebSocket 还在 CONNECTING 时停止流，不能产生 uncaughtException，也不能打断内核启动后的看门狗启动
 * 运行: node tests/streams-stop.test.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const WebSocket = req('ws')

let pass = 0, fail = 0
const failures = []
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
async function test(n, fn) { try { await fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; failures.push(n + ': ' + e.message); console.log('  FAIL ' + n + ' -> ' + e.message) } }
function pause(ms) { return new Promise(r => setTimeout(r, ms)) }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imr-streams-stop-'))
const stub = path.join(tmp, 'electron-stub.cjs')
fs.writeFileSync(stub, `
const handler = { get(t, p) { if (p in t) return t[p]; return () => {} } };
const base = { app: { getPath: () => ${JSON.stringify(tmp)}, on() {}, whenReady: async () => {} }, BrowserWindow: { getAllWindows: () => [] }, nativeImage: { createFromBuffer: () => ({}) }, Menu: { buildFromTemplate: () => ({ items: [] }) }, ipcMain: { handle() {}, on() {} } };
module.exports = new Proxy(base, handler);
`)
const out = esbuild.buildSync({ entryPoints: [path.join(base, 'src/main/streams.ts')], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', alias: { electron: stub } }).outputFiles[0].text
const mod = { exports: {} }
vm.runInThisContext('(function(exports,module,require){' + out + '\n})')(mod.exports, mod, require)
const streams = mod.exports

;(async () => {
  const uncaught = []
  const onUncaught = (e) => { uncaught.push(String(e && e.message || e)) }
  process.on('uncaughtException', onUncaught)
  // 一个只接受 TCP 但不完成 HTTP Upgrade 的“假内核”：让 ws 稳稳停在 CONNECTING
  const server = net.createServer((sock) => { sock.on('error', () => {}) })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    await test('安全关闭 CONNECTING 中的 WebSocket：无 uncaughtException 且连接被关闭', async () => {
      const ws = new WebSocket('ws://127.0.0.1:' + port + '/traffic')
      ws.on('error', () => {})
      await pause(30)
      ok(ws.readyState === WebSocket.CONNECTING, '测试前提：ws 应仍在 CONNECTING，实际 ' + ws.readyState)
      streams.safeCloseSocket(ws)
      await pause(80)
      ok(uncaught.length === 0, '产生了未捕获异常: ' + uncaught.join(' | '))
      ok(ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED, '连接未被关闭: ' + ws.readyState)
    })
    await test('修复后的 streams 源码：stopStreams 不再 removeAllListeners() + close() 裸奔', () => {
      const src = fs.readFileSync(path.join(base, 'src/main/streams.ts'), 'utf-8')
      ok(src.includes('export function safeCloseSocket'), '缺少 safeCloseSocket')
      ok(!/removeAllListeners\(\)\s*\n\s*\(ws as any\)\.close\(\)/.test(src) && !/removeAllListeners\(\)[\s\S]{0,40}ws\.close\(\)/.test(src), '仍残留 removeAllListeners() + close()')
      ok(src.includes("(ws as any).on('error'"), '缺少停止期间的空 error 监听')
    })
    await test('startKernel / setCoreRunning：看门狗和代理接管不会被流量流异常阻断', () => {
      const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
      const start = idx.indexOf('async function startKernel')
      const body = idx.slice(start, start + 1400)
      ok(body.includes('startAppHealthGuard()') && body.indexOf('startAppHealthGuard()') < body.indexOf('startStreams()'), 'startKernel 应先启动看门狗再启动流量流')
      ok(body.includes('try { startStreams() } catch'), 'startKernel 未隔离 startStreams 异常')
      ok(body.includes('await ensureAutoSystemProxy()'), 'startKernel 遗留：代理接管丢失')
      const setCr = idx.slice(idx.indexOf('async function setCoreRunning'), idx.indexOf('async function setCoreRunning') + 1500)
      ok(setCr.includes('try { startStreams() } catch'), 'setCoreRunning 未隔离 startStreams 异常')
      ok(setCr.includes('startAppHealthGuard()'), 'setCoreRunning 未恢复看门狗')
    })
    await test('看门狗 currentSelection：只拉 PROXY 组/目标组，不再每 30s 拉全量 /proxies', () => {
      const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
      const s = idx.indexOf('currentSelection: async () => {')
      const body = idx.slice(s, s + 900)
      ok(body.includes("apiGet('/proxies/PROXY')"), '未按组拉取 PROXY')
      ok(!body.includes("apiGet('/proxies')"), '仍在拉全量 /proxies')
      ok(body.includes("'/proxies/' + encodeURIComponent(cur)"), '未按当前组精确查询')
    })
  } finally {
    process.removeListener('uncaughtException', onUncaught)
    try { server.close() } catch {}
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  }
  console.log('\nPASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log(failures.join('\n')); process.exit(1) }
  process.exit(0)
})().catch((e) => { console.log('FATAL ' + (e && e.stack)); process.exit(1) })
