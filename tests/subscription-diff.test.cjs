/* 订阅更新真伪防回归：无变化不假报更新、失败保留旧节点、精确返回增删节点数 */
const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), vm = require('node:vm'), esbuild = require('esbuild')
const ROOT = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(c, m) { if (c) pass++; else { fail++; console.error('FAIL ' + m) } }
function loadTs(rel, ud) {
  const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const m = { exports: {} }
  vm.runInThisContext('(function(exports,module,require){' + out + '\n})')(m.exports, m, (id) => id === 'electron' ? { app: { isPackaged: false, getPath: () => ud, getAppPath: () => ROOT, getName: () => 'iMrocket' } } : require(id))
  return m.exports
}
;(async () => {
  const D = fs.mkdtempSync('/tmp/subdiff-')
  try {
    const u = Buffer.from('aes-128-gcm:p').toString('base64')
    const make = n => Array.from({ length: n }, (_, i) => 'ss://' + u + '@192.0.2.' + (i + 1) + ':8388#Node-' + i).join('\n')
    let body = make(3), status = 200
    const srv = http.createServer((q, res) => { res.writeHead(status, { 'Content-Type': 'text/plain' }); res.end(body) })
    await new Promise(r => srv.listen(0, '127.0.0.1', r))
    const url = 'http://127.0.0.1:' + srv.address().port + '/sub'
    fs.writeFileSync(path.join(D, 'settings.json'), JSON.stringify({ mode: 'rule', mixedPort: 0, controllerPort: 0, kernel: 'mihomo' }))
    fs.writeFileSync(path.join(D, 'subscriptions.json'), JSON.stringify([{ id: 'sub1', name: 'A', url, content: make(3), nodeCount: 3 }]))
    const ops = loadTs('src/main/sub-ops.ts', D)
    const st = () => JSON.parse(fs.readFileSync(path.join(D, 'settings.json'), 'utf8'))
    const r1 = await ops.refreshSubscriptionCore('sub1', st(), {})
    ok(r1.changed === false && r1.nodeDelta === 0, '相同内容 refresh 返回 changed=false（不假报更新）')
    body = make(5)
    const r2 = await ops.refreshSubscriptionCore('sub1', st(), {})
    ok(r2.changed === true && r2.nodeCount === 5 && r2.nodeDelta === 2, '新增 2 节点时 nodeDelta=+2、changed=true')
    status = 502; body = 'Bad Gateway'
    let threw = false
    try { await ops.refreshSubscriptionCore('sub1', st(), {}) } catch { threw = true }
    const subDisk = JSON.parse(fs.readFileSync(path.join(D, 'subscriptions.json'), 'utf8'))[0]
    ok(threw && subDisk.nodeCount === 5 && !!subDisk.lastError, '502 失败保留旧 5 节点并记录 lastError')
    status = 200; body = make(5)
    const b1 = await ops.updateSubscriptionsCore(st(), { via: 'direct' })
    ok(b1.ok === 1 && b1.contentChangedCount === 0 && b1.unchangedCount === 1, '批量无变化时 unchangedCount=1、contentChangedCount=0')
    body = make(7)
    const b2 = await ops.updateSubscriptionsCore(st(), { via: 'direct' })
    ok(b2.contentChangedCount === 1 && b2.nodeDeltaTotal === 2 && b2.totalNodes === 7, '批量变化统计精确（净变化+2、共7节点）')
    status = 503
    const b3 = await ops.updateSubscriptionsCore(st(), { via: 'direct' })
    ok(b3.ok === 0 && b3.fail === 1 && b3.failures.length === 1, '批量全败时 ok=0、fail=1、返回具体失败明细')
    srv.close()
  } finally { fs.rmSync(D, { recursive: true, force: true }) }
  console.log('PASS=' + pass + ' FAIL=' + fail)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
