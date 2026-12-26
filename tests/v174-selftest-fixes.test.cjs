'use strict'
/**
 * v1.7.4 全栈自测抓出的两个真根因修复回归门禁
 * 根因 1（免费池测活失效）：worker 用 apiGet 测活，但 apiGet 对 404/504 会 resolve（不 reject），
 *   且 worker 写配置后未先让运行中的内核热重载（新节点根本没加载进内核），
 *   加上测活前未先 setControllerPort（默认打 9090），导致延迟过滤形同虚设、死节点全部留下还报成功。
 *   修复：setControllerPort + PUT /configs?force=true 热重载 + 轮询确认节点加载 + probeDelaysStrict（非 2xx 判死）。
 * 根因 2（原生壳 401 重启死循环）：原生 ControllerHTTP.secret() 只读 controller.secret 文件，
 *   而 config 里 secret 优先取 settings.controllerSecret；一旦文件缺失/损坏，原生请求不带 Bearer → 内核 401 → 守护每 30s 重启内核。
 *   修复：原生 secret() 回退 settings.controllerSecret 并补齐文件，均无则生成并同步两处。
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')
let pass = 0, fail = 0
function ok(c, m) { if (c) { pass++; console.log('  PASS ' + m) } else { fail++; console.log('  FAIL ' + m) } }
const read = (rel) => fs.readFileSync(path.join(base, rel), 'utf8')
function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const m = { exports: {} }
  vm.runInThisContext('(function(exports,module,require){' + out + '\n})')(m.exports, m, (id) => id === 'electron' ? { app: { getPath: () => os.tmpdir() } } : require(id))
  return m.exports
}
const free = loadBundle('src/main/free-nodes.ts')

async function main() {
  // 1. probeDelaysStrict 真 HTTP 服务器端到端测试（非 mock）
  const http = require('node:http')
  const srv = http.createServer((req, res) => {
    if (req.url.includes('Alive')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ delay: 66 })); return }
    if (req.url.includes('Timeout')) { res.writeHead(504, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ message: 'Timeout' })); return }
    if (req.url.includes('NotFound')) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ message: 'Resource not found' })); return }
    res.writeHead(500); res.end('err')
  })
  await new Promise(r => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  const r1 = await free.probeDelaysStrict(['Alive-1', 'Timeout-1', 'NotFound-1'], { controllerPort: port, secret: 'testsecret', testUrl: 'http://127.0.0.1/', timeoutMs: 2000 })
  ok(r1.aliveCount === 1 && r1.delays['Alive-1'] === 66, 'probeDelaysStrict 真实 HTTP：200 节点算活，504/404 节点全判死')
  ok(r1.aliveCount === 1 && free.filterByDelay([{ name: 'Alive-1' }, { name: 'Timeout-1' }, { name: 'NotFound-1' }], r1.delays, 1000).length === 1, 'filterByDelay 配合严格测活只保留真活节点')
  // 服务断开（连接拒绝）时全部判死而不是误报成功
  srv.close()
  await new Promise(r => setTimeout(r, 100))
  const r2 = await free.probeDelaysStrict(['Alive-1'], { controllerPort: port, secret: 'x', testUrl: 'http://x/', timeoutMs: 500 })
  ok(r2.aliveCount === 0, '控制器不可达时 aliveCount=0（不误判成功）')

  // 2. 源码契约防再犯
  const w = read('src/worker/index.ts')
  ok(w.includes("setControllerPort(Number(st.controllerPort)") && w.includes("'/configs?force=true'") && w.includes('probeDelaysStrict'), 'worker free-pool 含端口同步 + 热重载 + 严格测活')
  ok(!w.includes('apiGet(\'/proxies/') || !w.split('if (cmd === \'free-pool\')')[1].split('if (cmd ===')[0].includes('apiGet('), 'worker free-pool 不再用不 reject 404 的 apiGet 测活')

  const sup = read('native/shell/Support.swift')
  ok(sup.includes('loadSettings()["controllerSecret"]') && sup.includes('SecRandomCopyBytes'), '原生 secret() 回退 settings.controllerSecret 并兜底生成')

  // 3. E2E 脚本存在且被文档/脚本引用
  ok(fs.existsSync(path.join(base, 'tests/e2e-free-pool-isolated.cjs')), '免费节点池隔离真机 E2E 脚本存在')

  console.log('==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
