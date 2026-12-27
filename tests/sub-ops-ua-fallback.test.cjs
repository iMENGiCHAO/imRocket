/* 订阅抓取 UA 回退：默认 UA 被 403/HTML 拦截时切换常见客户端 UA 重试；5xx 不重试 */
const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), vm = require('node:vm'), { createRequire } = require('node:module')
const ROOT = path.resolve(__dirname, '..')
const req = createRequire(path.join(ROOT, 'package.json'))
const esbuild = req('esbuild')
let pass = 0, fail = 0
function ok(c, m) { if (c) pass++; else { fail++; console.error('FAIL ' + m) } }
function loadTs(rel, ud) {
  const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'], absWorkingDir: ROOT, nodePaths: [path.join(ROOT, 'node_modules')] }).outputFiles[0].text
  const m = { exports: {} }
  vm.runInThisContext('(function(exports,module,require){' + out + '\n})')(m.exports, m, (id) => id === 'electron' ? { app: { isPackaged: false, getPath: () => ud, getAppPath: () => ROOT, getName: () => 'iMrocket' } } : require(id))
  return m.exports
}
;(async () => {
  const D = fs.mkdtempSync('/tmp/subua-')
  try {
    fs.writeFileSync(path.join(D, 'settings.json'), JSON.stringify({ mode: 'rule', mixedPort: 0, controllerPort: 0, kernel: 'mihomo' }))
    fs.writeFileSync(path.join(D, 'subscriptions.json'), '[]')
    const ops = loadTs('src/main/sub-ops.ts', D)
    const st = () => JSON.parse(fs.readFileSync(path.join(D, 'settings.json'), 'utf8'))
    const body = `proxies:\n  - { name: A, type: ss, server: 1.2.3.4, port: 443, cipher: aes-128-gcm, password: x }\n  - { name: B, type: trojan, server: 5.6.7.8, port: 443, password: y, sni: b.example.com }\n`

    // 1. 默认 UA 403，Shadowrocket UA 给正常内容；新增订阅应自动回退成功
    const seen = []
    let mode = 'ua403'
    const srv = http.createServer((q, res) => {
      seen.push(q.headers['user-agent'] || '')
      if (mode === 'ua403') {
        if (/Shadowrocket/i.test(q.headers['user-agent'] || '')) { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(body) }
        else { res.writeHead(403, { 'Content-Type': 'text/html' }); res.end('<html><body>forbidden</body></html>') }
      } else if (mode === 'html200') {
        if (/clash\.meta/i.test(q.headers['user-agent'] || '')) { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(body) }
        else { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><html><body>login</body></html>') }
      } else if (mode === '500') {
        res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('Bad Gateway')
      }
    })
    await new Promise(r => srv.listen(0, '127.0.0.1', r))
    const url = 'http://127.0.0.1:' + srv.address().port + '/sub'
    const r1 = await ops.addSubscriptionCore({ url, content: url }, st(), { coreRunning: false })
    ok(r1.ok && r1.nodeCount === 2, '403 时 UA 回退成功并解析 2 个节点')
    ok(seen.length >= 2 && /clash-verge/.test(seen[0]) && /Shadowrocket/.test(seen[seen.length - 1]), '先默认 UA 再切换 Shadowrocket UA：' + JSON.stringify(seen))

    // 2. 默认 UA 返回 200 HTML，clash.meta UA 正常；refresh 自动回退
    mode = 'html200'; seen.length = 0
    const id = JSON.parse(fs.readFileSync(path.join(D, 'subscriptions.json'), 'utf8'))[0].id
    const r2 = await ops.refreshSubscriptionCore(id, st(), { coreRunning: false })
    ok(r2.nodeCount === 2 && r2.changed === false, 'HTML 200 时 UA 回退刷新成功')
    ok(seen.length >= 2 && /clash\.meta/.test(seen[seen.length - 1]), '回退到 clash.meta UA：' + JSON.stringify(seen))

    // 3. 502 不重试：只请求一次
    mode = '500'; seen.length = 0
    let threw = false
    try { await ops.refreshSubscriptionCore(id, st(), { coreRunning: false }) } catch { threw = true }
    ok(threw && seen.length === 1, '502 不触发 UA 重试（请求次数=' + seen.length + '）')
    srv.close()
  } finally { fs.rmSync(D, { recursive: true, force: true }) }
  console.log('PASS=' + pass + ' FAIL=' + fail)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
