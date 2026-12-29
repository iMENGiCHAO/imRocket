'use strict'
/* 订阅存储并发与损坏恢复：跨进程锁内合并、网络刷新期间不覆盖别的订阅、主文件损坏自动从 .bak 恢复 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const esbuild = require('esbuild')
const vm = require('node:vm')
const ROOT = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(c, m) { if (c) pass++; else { fail++; console.error('FAIL ' + m) } }
function loadTs(rel, ud) {
  const out = esbuild.buildSync({
    entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs',
    platform: 'node', logLevel: 'silent', external: ['electron']
  }).outputFiles[0].text
  const m = { exports: {} }
  vm.runInThisContext('(function(exports,module,require){' + out + '\n})')(m.exports, m, (id) => id === 'electron'
    ? { app: { isPackaged: false, getPath: () => ud, getAppPath: () => ROOT, getName: () => 'iMrocket' } }
    : require(id))
  return m.exports
}

;(async () => {
  const D = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-sublock-'))
  const srv = http.createServer((q, res) => {
    if (String(q.url || '').startsWith('/broken')) {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('<html>not a subscription</html>')
      return
    }
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('ss://' + Buffer.from('aes-128-gcm:p').toString('base64') + '@192.0.2.9:8388#Fresh')
    }, 120)
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const url = 'http://127.0.0.1:' + srv.address().port + '/sub'
  try {
    fs.writeFileSync(path.join(D, 'settings.json'), JSON.stringify({ mode: 'rule', mixedPort: 0, controllerPort: 0, kernel: 'mihomo' }))
    const oldNode = 'ss://' + Buffer.from('aes-128-gcm:p').toString('base64') + '@192.0.2.1:8388#Old'
    fs.writeFileSync(path.join(D, 'subscriptions.json'), JSON.stringify([
      { id: 's1', name: '远程', url, content: oldNode, nodeCount: 1 }
    ]))
    const sub = loadTs('src/main/subscription.ts', D)
    const ops = loadTs('src/main/sub-ops.ts', D)
    const read = () => JSON.parse(fs.readFileSync(path.join(D, 'subscriptions.json'), 'utf8'))

    // 1. 网络刷新期间另一写者新增订阅：刷新只合并 s1，不覆盖 s2
    const pending = ops.refreshSubscriptionCore('s1', { mixedPort: 0, delayTestUrl: '' }, { coreRunning: false })
    sub.updateSubs((subs) => {
      subs.push({ id: 's2', name: '并发新增', content: oldNode, nodeCount: 1 })
    })
    const r = await pending
    let disk = read()
    ok(r.changed === true && r.nodeCount === 1, '刷新成功并返回新节点数')
    ok(disk.some((s) => s.id === 's1' && String(s.content).includes('Fresh')), '刷新结果写入 s1')
    ok(disk.some((s) => s.id === 's2' && s.name === '并发新增'), '刷新期间并发新增的 s2 不被旧快照覆盖')

    // 1b. 刷新失败：保留旧节点内容，只写 lastError / 退避状态
    const brokenUrl = 'http://127.0.0.1:' + srv.address().port + '/broken'
    sub.updateSubs((subs) => { const x = subs.find((s) => s.id === 's1'); if (x) { x.url = brokenUrl; x.content = oldNode; x.nodeCount = 1 } })
    const broken = ops.refreshSubscriptionCore('s1', { mixedPort: 0, delayTestUrl: '' }, { coreRunning: false })
    let refreshFailed = false
    try { await broken } catch { refreshFailed = true }
    disk = read()
    let s1AfterFail = disk.find((s) => s.id === 's1')
    ok(refreshFailed && String(s1AfterFail.content).includes('Old') && !String(s1AfterFail.content).includes('Fresh'), '刷新失败保留旧节点内容')
    ok(!!s1AfterFail.lastError && s1AfterFail.failCount >= 1, '刷新失败落盘错误状态与退避计数')
    sub.updateSubs((subs) => { const x = subs.find((s) => s.id === 's1'); if (x) { x.url = url; x.content = oldNode; x.nodeCount = 1; delete x.lastError; x.failCount = 0 } })

    // 2. 批量更新期间另一写者修改元信息：批量只合并目标记录，不丢名称修改
    fs.writeFileSync(path.join(D, 'subscriptions.json'), JSON.stringify([
      { id: 's1', name: '远程', url, content: oldNode, nodeCount: 1 },
      { id: 's2', name: '远程2', url, content: oldNode, nodeCount: 1 }
    ]))
    const bulk = ops.updateSubscriptionsCore({ mixedPort: 0, delayTestUrl: '', autoUpdateMin: 0 }, { via: 'direct' })
    sub.updateSubs((subs) => { const s = subs.find((x) => x.id === 's1'); if (s) s.name = '手动改名' })
    await bulk
    disk = read()
    ok(disk.find((s) => s.id === 's1').name === '手动改名', '批量刷新保留并发期间的订阅改名')
    ok(disk.filter((s) => String(s.content).includes('Fresh')).length === 2, '批量刷新两条订阅内容均已更新')

    // 3. 主文件损坏：自动从 .bak 恢复并原子修复主文件
    fs.writeFileSync(path.join(D, 'subscriptions.json.bak'), JSON.stringify([
      { id: 'bak', name: '备份恢复', content: oldNode, nodeCount: 1 }
    ]))
    fs.writeFileSync(path.join(D, 'subscriptions.json'), '{broken')
    const recovered = sub.loadSubs()
    ok(recovered.length === 1 && recovered[0].id === 'bak', '主文件损坏时从 .bak 恢复订阅列表')
    ok(read()[0].id === 'bak', '恢复后主文件已原子修复')
    ok(fs.readdirSync(D).some((f) => f.startsWith('subscriptions.json.corrupt-')), '损坏现场保留供排查')

    // 4. 损坏且无备份：返回空数组，不抛异常，不误写坏备份
    fs.rmSync(path.join(D, 'subscriptions.json.bak'), { force: true })
    fs.writeFileSync(path.join(D, 'subscriptions.json'), '[broken')
    const empty = sub.loadSubs()
    ok(Array.isArray(empty) && empty.length === 0, '损坏且无备份时安全返回空列表')
  } finally {
    srv.close()
    fs.rmSync(D, { recursive: true, force: true })
  }
  console.log('PASS=' + pass + ' FAIL=' + fail)
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })