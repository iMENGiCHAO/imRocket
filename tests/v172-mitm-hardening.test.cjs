'use strict'
/**
 * v1.7.2 MITM 域与 PID 误杀修复回归门禁（梦哥第 81/83 轮派活单落地）
 * - P0-1: replayRecord 向 curl stdin 写 body 的异步 EPIPE 不再崩主进程
 * - P1-2: 二进制/超限请求体重放保真（base64 原字节；截断明确拒绝）
 * - P1-3: 流式转发背压（res.write 返回 false 时 pause，drain 后 resume）
 * - P1-4: 客户端取消中止上游
 * - P2-5: 叶证书缓存 LRU 上限 256
 * - P2-6: 上游 CONNECT 超时清理 timer 并 unref
 * - P2-7: tunnelOnly 上游超时 + 分块头解析
 * - 不足-8: $done({url}) 同 host 路径改写真正生效
 * - P2-9: readElevatedPid 校验 uid=0 + 命令行；markElevatedCoreLost 清 PID 文件
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }
function test(name, fn) {
  return Promise.resolve().then(fn).then(() => { pass++; console.log('  PASS ' + name) },
    (e) => { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) })
}
const vm = require('node:vm')
function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const mitm = loadBundle('src/main/mitm.ts')
const inspector = loadBundle('src/main/mitm-inspector.ts')
const read = (rel) => fs.readFileSync(path.join(base, rel), 'utf8')

function listen(srv) { return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port))) }
function closeServer(srv) { return new Promise((r) => { try { srv.close(() => r()) } catch { r() } }) }

async function main() {
  console.log('== A. P0：stdin EPIPE 不再崩主进程 ==')
  await test('P0-1 replayRecord 挂了 stdin error 监听（静态源码契约）', () => {
    const s = read('src/main/mitm-inspector.ts')
    ok(s.includes("child.stdin?.on('error'"), '未给 curl stdin 挂 error 监听（P0 未修）')
    ok(s.includes('stdinErr'), '未记录 stdin 写入错误')
  })
  await test('P0-1 curl 提前退出触发 EPIPE：不产生 uncaughtException 且返回失败结果', async () => {
    // 用一个立即退出、不读 stdin 的假 curl：向已关闭 stdin 写入大 body 会触发 EPIPE
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-epipe-'))
    const fake = path.join(dir, 'fake-curl.sh')
    fs.writeFileSync(fake, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const big = 'x'.repeat(512 * 1024)
    let uncaught = null
    const onUncaught = (e) => { uncaught = e }
    process.on('uncaughtException', onUncaught)
    try {
      const rec = { id: 1, ts: Date.now(), method: 'POST', url: 'http://127.0.0.1:1/x', host: '127.0.0.1', status: 0, reqHeaders: {}, respHeaders: {}, reqBody: big.slice(0, 64 * 1024), respBody: '', reqBytes: big.length, respBytes: 0, ms: 0, reqBodyB64: Buffer.from(big).toString('base64') }
      const r = await inspector.replayRecord(rec, { proxyPort: 0, timeoutMs: 2000, curlPath: fake })
      await new Promise((res) => setTimeout(res, 300))
      ok(!uncaught, '出现未捕获异常（EPIPE 会崩主进程）: ' + String(uncaught && uncaught.message))
      ok(typeof r.ok === 'boolean', '未返回结构化结果')
    } finally { process.removeListener('uncaughtException', onUncaught); fs.rmSync(dir, { recursive: true, force: true }) }
  })

  console.log('\n== B. P1-2：二进制/超限请求体重放保真 ==')
  await test('二进制请求体按原始字节重放（不按 UTF-8 失真）', async () => {
    // 目标回显原始字节的十六进制
    const srv = http.createServer((rq, rs) => {
      const cs = []; rq.on('data', (c) => cs.push(c)); rq.on('end', () => { rs.writeHead(200, { 'content-type': 'application/json' }); rs.end(JSON.stringify({ hex: Buffer.concat(cs).toString('hex'), len: Buffer.concat(cs).length })) })
    })
    const port = await listen(srv)
    try {
      const raw = Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x7f, 0x10, 0x00, 0xaa])
      const rec = { id: 2, ts: Date.now(), method: 'POST', url: 'http://127.0.0.1:' + port + '/bin', host: '127.0.0.1', status: 200, reqHeaders: { 'Content-Type': 'application/octet-stream' }, respHeaders: {}, reqBody: raw.toString('utf-8'), respBody: '', reqBytes: raw.length, respBytes: 0, ms: 0, reqBodyB64: raw.toString('base64') }
      const r = await inspector.replayRecord(rec, { proxyPort: 0, timeoutMs: 5000 })
      ok(r.ok, '重放失败: ' + r.error)
      eq(JSON.parse(r.body).hex, raw.toString('hex'), '重放字节失真')
    } finally { await closeServer(srv) }
  })
  await test('请求体被截断/超限时明确拒绝重放（不静默发截断正文）', async () => {
    const rec = { id: 3, ts: Date.now(), method: 'POST', url: 'http://127.0.0.1:1/x', host: '127.0.0.1', status: 0, reqHeaders: {}, respHeaders: {}, reqBody: 'part', respBody: '', reqBytes: 200000, respBytes: 0, ms: 0, reqBodyTruncated: true }
    const r = await inspector.replayRecord(rec, { proxyPort: 0, timeoutMs: 1000 })
    ok(!r.ok, '截断正文应拒绝重放')
    ok(String(r.error || '').includes('截断') || String(r.error || '').includes('上限'), '错误文案未说明截断: ' + r.error)
  })
  await test('非 http(s) URL 拒绝重放（防 file:// 等协议）', async () => {
    const rec = { id: 4, ts: Date.now(), method: 'GET', url: 'file:///etc/passwd', host: '', status: 0, reqHeaders: {}, respHeaders: {}, reqBody: '', respBody: '', reqBytes: 0, respBytes: 0, ms: 0 }
    const r = await inspector.replayRecord(rec, { proxyPort: 0, timeoutMs: 1000 })
    ok(!r.ok, '非 http(s) 应拒绝')
  })
  await test('buildCurlCommand 对截断正文给出明确禁用提示', () => {
    const rec = { id: 5, ts: Date.now(), method: 'POST', url: 'http://x/y', host: 'x', status: 0, reqHeaders: {}, respHeaders: {}, reqBody: 'part', respBody: '', reqBytes: 200000, respBytes: 0, ms: 0, reqBodyTruncated: true }
    const cmd = inspector.buildCurlCommand(rec)
    ok(cmd.startsWith('#') && cmd.includes('失真'), '截断正文未给禁用提示: ' + cmd.slice(0, 80))
  })
  await test('buildCurlCommand 二进制正文用 base64 管道（不按 UTF-8 失真）', () => {
    const raw = Buffer.from([0x00, 0xff, 0x80])
    const rec = { id: 6, ts: Date.now(), method: 'POST', url: 'http://x/y', host: 'x', status: 0, reqHeaders: {}, respHeaders: {}, reqBody: raw.toString('utf-8'), respBody: '', reqBytes: raw.length, respBytes: 0, ms: 0, reqBodyB64: raw.toString('base64') }
    const cmd = inspector.buildCurlCommand(rec)
    ok(cmd.includes('base64 -d') && cmd.includes('--data-binary'), '二进制未走 base64 管道: ' + cmd.slice(0, 120))
  })

  console.log('\n== C. P1-3 / P1-4：背压与客户端取消 ==')
  await test('P1-3 流式转发实现了背压（pause/drain/resume）', () => {
    const s = read('src/main/mitm.ts')
    ok(s.includes("res.write(c) === false") && s.includes("upRes.pause()") && s.includes("res.once('drain'"), '流式转发未实现背压')
  })
  await test('P1-4 客户端关闭时中止上游请求', () => {
    const s = read('src/main/mitm.ts')
    ok(s.includes("res.on('close'") && s.includes('res.writableEnded') && s.includes('upReq.destroy()'), '客户端取消未中止上游')
  })

  console.log('\n== D. P2-5/P2-6/P2-7：缓存上限与超时清理 ==')
  await test('P2-5 叶证书缓存 LRU 上限 256（超过淘汰最久未用）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-lru-'))
    try {
      mitm.ensureCA(dir)
      for (let i = 0; i < 300; i++) mitm.leafFor('h' + i + '.example.com', dir)
      ok(mitm.leafCacheSize() <= mitm.LEAF_CACHE_MAX, '缓存超上限: ' + mitm.leafCacheSize())
      eq(mitm.LEAF_CACHE_MAX, 256)
      // 最近使用的仍命中（同一张证书）
      const a = mitm.leafFor('h299.example.com', dir)
      const b = mitm.leafFor('h299.example.com', dir)
      eq(a.cert, b.cert)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
  await test('P2-6 connectUpstream 超时 timer unref + 清理', () => {
    const s = read('src/main/mitm.ts')
    ok(s.includes('timer.unref?.()') && s.includes('clearTimeout(timer)'), 'CONNECT 超时 timer 未 unref/清理')
  })
  await test('P2-7 tunnelOnly 有超时与分块头解析', () => {
    const s = read('src/main/mitm.ts')
    ok(s.includes('function tunnelOnly') && s.includes("buf.indexOf('\\r\\n\\r\\n')"), 'tunnelOnly 未分块解析响应头')
  })

  console.log('\n== E. 不足-8：$done({url}) 同 host 路径改写 ==')
  await test('http-request 脚本改 URL：同 host 生效、跨 host 明确记录不静默', () => {
    const s = read('src/main/mitm.ts')
    ok(s.includes('req.url = next.pathname + next.search'), '同 host 路径改写未落地')
    ok(s.includes('SCRIPT URL REWRITE IGNORED'), '跨 host 未明确提示')
  })

  console.log('\n== F. P2-9：陈旧 PID 误杀链 ==')
  await test('readElevatedPid 校验 uid=0 + 命令行；markElevatedCoreLost 清 PID 文件', () => {
    const s = read('src/main/core.ts')
    ok(s.includes('export function pidIsElevatedCore'), '缺少 PID 校验纯函数')
    ok(s.includes('pidUid(pid) !== 0'), '未校验 uid=0')
    ok(s.includes('cmd.startsWith(bin + \' \')'), '未校验命令行前缀')
    ok(s.includes('pidIsElevatedCore(pid) ? pid : 0'), 'readElevatedPid 未用校验')
    ok(s.includes("fs.rmSync(elevatedPidPath(), { force: true })"), 'markElevatedCoreLost 未清 PID 文件')
  })

  console.log('\nPASS=' + pass + ' FAIL=' + fail)
  if (fail) { failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
}
main().catch(e => { console.error(e); process.exit(1) })
