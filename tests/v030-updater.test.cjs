#!/usr/bin/env node
/* v0.3.0：更新链路代理回退/限流/缓存、下载与核心代理、签名校验、备份与临时目录清理。
 * 全部用本地真实 HTTP/HTTPS/CONNECT 代理与真实 codesign 验证，不访问公网。 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const { execFileSync } = require('node:child_process')
const forge = require('node-forge')
const base = path.resolve(__dirname, '..')

let proxyHttp, updater, coreUpdater, installer, backup
let pass = 0, fail = 0
const failures = []
async function test(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (a !== b) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }
function match(s, re, msg) { if (!re.test(String(s))) throw new Error((msg || 'no match') + ': ' + String(s)) }
function listen(server) { return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))) }
function close(server) { return new Promise((resolve) => server.close(() => resolve())) }
function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)) }

function makeSelfSigned() {
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 86400000)
  cert.validity.notAfter = new Date(Date.now() + 86400000)
  const attrs = [{ name: 'commonName', value: 'localhost' }]
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  cert.setExtensions([
    { name: 'basicConstraints', cA: true },
    { name: 'keyUsage', keyCertSign: true, digitalSignature: true },
    { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }] }
  ])
  cert.sign(keys.privateKey, forge.md.sha256.create())
  return {
    key: forge.pki.privateKeyToPem(keys.privateKey),
    cert: forge.pki.certificateToPem(cert)
  }
}

function startProxy(httpHandler) {
  const server = http.createServer(httpHandler)
  server.on('connect', (req, clientSocket, head) => {
    let host = ''
    let port = 0
    try {
      const i = req.url.lastIndexOf(':')
      host = req.url.slice(0, i)
      port = Number(req.url.slice(i + 1))
    } catch { /* ignore */ }
    const upstream = net.connect(port, host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head && head.length) upstream.write(head)
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
    upstream.on('error', () => clientSocket.destroy())
    clientSocket.on('error', () => upstream.destroy())
  })
  return server
}

;(async () => {
  proxyHttp = await import('file://' + path.join(base, 'src/main/proxy-http.ts'))
  updater = await import('file://' + path.join(base, 'src/main/updater.ts'))
  coreUpdater = await import('file://' + path.join(base, 'src/main/core-updater.ts'))
  installer = await import('file://' + path.join(base, 'src/main/installer.ts'))
  backup = await import('file://' + path.join(base, 'src/main/backup.ts'))

  const tlsPair = makeSelfSigned()
  const tlsServer = https.createServer({ key: tlsPair.key, cert: tlsPair.cert }, (req, res) => {
    res.setHeader('content-type', 'text/plain')
    res.end('SECURE-OK:' + req.url)
  })
  const tlsPort = await listen(tlsServer)

  const feed = { tag_name: 'v9.9.9', body: 'fix', assets: [{ name: 'App-universal.dmg', browser_download_url: 'http://pkg.invalid/app.dmg', digest: 'sha256:' + 'a'.repeat(64) }] }
  const proxy = startProxy((req, res) => {
    const u = req.url || ''
    if (u === 'http://redirect.invalid/start') { res.statusCode = 302; res.setHeader('location', 'http://feed.invalid/feed.json'); res.end(); return }
    if (u === 'http://feed.invalid/feed.json') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(feed)); return }
    if (u === 'http://big.invalid/big') { res.end(Buffer.alloc(8192, 1)); return }
    if (u === 'http://pkg.invalid/app.dmg') { res.end(Buffer.from('PKG-FROM-PROXY')); return }
    if (u.startsWith('http://api.github.com/')) {
      res.statusCode = 403
      res.setHeader('x-ratelimit-reset', String(Math.floor(Date.now() / 1000) + 610))
      res.end('rate limited')
      return
    }
    if (u.startsWith('http://core.invalid/')) {
      res.end(zlib.gzipSync(Buffer.from('CORE-FROM-PROXY'.repeat(50))))
      return
    }
    if (u.startsWith('http://fail.invalid/')) { res.statusCode = 502; res.end('bad'); return }
    res.statusCode = 404; res.end('not found')
  })
  const proxyPort = await listen(proxy)
  const proxyUrl = 'http://127.0.0.1:' + proxyPort

  console.log('\n== 1. proxy-http 真实代理 ==')
  await test('HTTP 代理：绝对 URI 请求 + 302 跟随 + 响应头归一化', async () => {
    const r = await proxyHttp.proxyFetchBuffer('http://redirect.invalid/start', { proxyUrl, timeoutMs: 5000 })
    eq(r.status, 200)
    eq(r.finalUrl, 'http://feed.invalid/feed.json')
    eq(JSON.parse(r.body.toString()).tag_name, 'v9.9.9')
    eq(r.headers['content-type'], 'application/json')
  })
  await test('HTTP 代理：超过 maxBytes 直接拒绝，不无限吃内存', async () => {
    let err = null
    try { await proxyHttp.proxyFetchBuffer('http://big.invalid/big', { proxyUrl, timeoutMs: 5000, maxBytes: 1024 }) } catch (e) { err = e }
    ok(err && /过大/.test(err.message), '应报响应过大: ' + (err && err.message))
  })
  await test('HTTPS CONNECT：CONNECT 隧道 + TLS 证书校验真实可用', async () => {
    const r = await proxyHttp.proxyFetchBuffer('https://localhost:' + tlsPort + '/secure?q=1', { proxyUrl, timeoutMs: 8000, ca: tlsPair.cert })
    eq(r.status, 200)
    eq(r.body.toString(), 'SECURE-OK:/secure?q=1')
  })
  await test('HTTPS CONNECT：不信任自签 CA 时必须失败（不放宽证书校验）', async () => {
    let err = null
    try { await proxyHttp.proxyFetchBuffer('https://localhost:' + tlsPort + '/secure', { proxyUrl, timeoutMs: 8000 }) } catch (e) { err = e }
    ok(err, '未提供 CA 时应因证书校验失败')
  })
  await test('downloadViaProxy：流式落盘；404 失败并清理半截文件', async () => {
    const dir = tmpDir('xhj-v030-dl-')
    const f = path.join(dir, 'pkg.dmg')
    const r = await proxyHttp.downloadViaProxy('http://pkg.invalid/app.dmg', f, { proxyUrl, timeoutMs: 5000 })
    eq(r.bytes, Buffer.byteLength('PKG-FROM-PROXY'))
    eq(fs.readFileSync(f, 'utf-8'), 'PKG-FROM-PROXY')
    const f2 = path.join(dir, 'missing.dmg')
    let err = null
    try { await proxyHttp.downloadViaProxy('http://fail.invalid/x.dmg', f2, { proxyUrl, timeoutMs: 5000 }) } catch (e) { err = e }
    ok(err && /502/.test(err.message), '应包含 HTTP 502: ' + (err && err.message))
    ok(!fs.existsSync(f2), '失败不得留半截文件')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  console.log('\n== 2. 更新检查：代理优先、直连回退、限流中文提示、缓存 ==')
  await test('fetchUpdateInfo 经本机代理访问（目标域名直连不可解析也能拿到）', async () => {
    const info = await updater.fetchUpdateInfo('http://feed.invalid/feed.json', 5000, { proxyUrl })
    eq(info.version, '9.9.9')
    eq(info.sha256, 'a'.repeat(64))
  })
  await test('代理不通时自动回退直连；directFallback=false 时不回退', async () => {
    const dir = tmpDir('xhj-v030-feed-')
    const srv = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ version: '2.0.0', url: 'https://example.com/a.dmg', sha256: 'b'.repeat(64) })) })
    const port = await listen(srv)
    const info = await updater.fetchUpdateInfo('http://127.0.0.1:' + port + '/feed.json', 5000, { proxyUrl: 'http://127.0.0.1:1', directFallback: true })
    eq(info.version, '2.0.0', '代理失败后应回退直连')
    let err = null
    try { await updater.fetchUpdateInfo('http://127.0.0.1:' + port + '/feed.json', 5000, { proxyUrl: 'http://127.0.0.1:1', directFallback: false }) } catch (e) { err = e }
    ok(err, '禁止回退时应失败')
    await close(srv)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await test('GitHub API 403 且带 x-ratelimit-reset：返回中文限流与恢复分钟数', async () => {
    let err = null
    try { await updater.fetchUpdateInfo('http://api.github.com/repos/iMENGiCHAO/imRocket/releases/latest', 5000, { proxyUrl, directFallback: false }) } catch (e) { err = e }
    ok(err, '应抛错')
    match(err.message, /限流/)
    match(err.message, /分钟/)
  })
  await test('updateHttpError：404 给出仓库未发布提示，普通状态码保留原样', () => {
    match(updater.updateHttpError(404, {}, true).message, /还没有发布 Release/)
    match(updater.updateHttpError(500, {}, false).message, /HTTP 500/)
    match(updater.updateHttpError(429, {}, true).message, /限流/)
  })
  await test('更新缓存：0600 写入、同源可读、异源/过期/损坏/非法字段全部拒绝', () => {
    const dir = tmpDir('xhj-v030-cache-')
    const file = path.join(dir, 'update-cache.json')
    const info = { version: '0.3.0', url: 'https://example.com/a.dmg', sha256: 'c'.repeat(64), notes: 'x', size: 12 }
    ok(updater.saveUpdateCache(file, 'feed-a', info))
    eq(fs.statSync(file).mode & 0o777, 0o600)
    eq(updater.loadUpdateCache(file, 'feed-a').version, '0.3.0')
    eq(updater.loadUpdateCache(file, 'feed-b'), null, '异源缓存不可用')
    eq(updater.loadUpdateCache(file, 'feed-a', 1000, Date.now() + 3600000), null, '过期缓存不可用')
    fs.writeFileSync(file, '{broken')
    eq(updater.loadUpdateCache(file, 'feed-a'), null, '损坏缓存不可用')
    fs.writeFileSync(file, JSON.stringify({ feed: 'feed-a', savedAt: new Date().toISOString(), info: { version: '1.0.0', url: 'ftp://x' } }))
    eq(updater.loadUpdateCache(file, 'feed-a'), null, '非法 url 缓存不可用')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  console.log('\n== 3. 更新下载：代理优先、失败回退、校验与清理 ==')
  await test('downloadUpdate 走代理（目标域名直连不可解析也能成功），返回 via=proxy', async () => {
    const dir = tmpDir('xhj-v030-dl2-')
    const payload = Buffer.from('PKG-FROM-PROXY')
    const info = { version: '9.9.9', url: 'http://pkg.invalid/app.dmg', sha256: crypto.createHash('sha256').update(payload).digest('hex') }
    const r = await updater.downloadUpdate(info, dir, 5000, { proxyUrl })
    ok(r.ok, r.reason)
    eq(r.via, 'proxy')
    eq(fs.readFileSync(r.file, 'utf-8'), 'PKG-FROM-PROXY')
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await test('downloadUpdate 代理失败回退直连并成功，返回 via=direct', async () => {
    const payload = Buffer.from('DIRECT-BODY')
    const srv = http.createServer((req, res) => res.end(payload))
    const port = await listen(srv)
    const dir = tmpDir('xhj-v030-dl3-')
    const info = { version: '9.9.9', url: 'http://127.0.0.1:' + port + '/app.dmg', sha256: crypto.createHash('sha256').update(payload).digest('hex') }
    // 本地 URL 走用户自填的不可用代理，代理失败 → 直连
    const r = await updater.downloadUpdate(info, dir, 5000, { proxyUrl: 'http://127.0.0.1:1', directFallback: true })
    ok(r.ok, r.reason)
    eq(r.via, 'direct')
    await close(srv)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await test('downloadUpdate 走代理但 SHA-256 不匹配：失败、不留 .part、不落正式文件', async () => {
    const dir = tmpDir('xhj-v030-dl4-')
    const info = { version: '9.9.9', url: 'http://pkg.invalid/app.dmg', sha256: 'd'.repeat(64) }
    const r = await updater.downloadUpdate(info, dir, 5000, { proxyUrl, directFallback: false })
    eq(r.ok, false)
    match(r.reason, /SHA-256/)
    eq(fs.readdirSync(dir).filter(f => f.includes('app.dmg')).length, 0, '失败后不得残留 app.dmg / .part')
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await test('cleanupUpdaterTemp 只清理两个更新临时目录，不影响其他文件', () => {
    const root = tmpDir('xhj-v030-tmp-')
    fs.mkdirSync(path.join(root, 'xiaohuojian-update'))
    fs.writeFileSync(path.join(root, 'xiaohuojian-update', 'a.dmg'), 'x')
    fs.mkdirSync(path.join(root, 'xiaohuojian-core'))
    fs.writeFileSync(path.join(root, 'xiaohuojian-core', 'm.gz'), 'x')
    fs.writeFileSync(path.join(root, 'keep.txt'), 'ok')
    const removed = updater.cleanupUpdaterTemp(root)
    eq(removed.length, 2)
    ok(!fs.existsSync(path.join(root, 'xiaohuojian-update')))
    ok(!fs.existsSync(path.join(root, 'xiaohuojian-core')))
    ok(fs.existsSync(path.join(root, 'keep.txt')))
    fs.rmSync(root, { recursive: true, force: true })
  })

  console.log('\n== 4. 内核升级走代理 ==')
  await test('downloadCoreAsset 经代理下载 gzip、校验并解压为可执行文件', async () => {
    const raw = Buffer.from('CORE-FROM-PROXY'.repeat(50))
    const dir = tmpDir('xhj-v030-core-')
    const info = { version: '1.20.0', assetName: 'mihomo-darwin-amd64-v1.20.0.gz', url: 'http://core.invalid/m.gz', sha256: crypto.createHash('sha256').update(zlib.gzipSync(raw)).digest('hex') }
    const r = await coreUpdater.downloadCoreAsset(info, dir, 5000, { proxyUrl })
    ok(r.ok, r.reason)
    eq(r.via, 'proxy')
    eq(fs.readFileSync(r.file).equals(raw), true)
    ok(!fs.existsSync(path.join(dir, 'mihomo-new.gz')), '临时 gz 应清理')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  console.log('\n== 5. 安装前签名校验（真实 codesign） ==')
  await test('verifyAppSignature / readAppTeamId：ad-hoc 包完整性通过，被篡改包拒绝，Team 不匹配拒绝', async () => {
    const root = tmpDir('xhj-v030-sig-')
    const app = path.join(root, 'Test.app')
    fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true })
    fs.copyFileSync('/bin/echo', path.join(app, 'Contents', 'MacOS', 'Test'))
    fs.chmodSync(path.join(app, 'Contents', 'MacOS', 'Test'), 0o755)
    fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.example.test</string><key>CFBundleExecutable</key><string>Test</string><key>CFBundleName</key><string>Test</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>1.0</string></dict></plist>`)
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app], { stdio: 'ignore' })
    const good = installer.verifyAppSignature(app)
    ok(good.ok, good.reason)
    eq(good.teamId, '', 'ad-hoc 包 Team ID 应为空')
    eq(installer.readAppTeamId(app), '')
    const mismatch = installer.verifyAppSignature(app, 'TEAM123456')
    eq(mismatch.ok, false)
    match(mismatch.reason, /团队不匹配/)
    const bin = path.join(app, 'Contents', 'MacOS', 'Test')
    fs.appendFileSync(bin, 'tampered')
    const bad = installer.verifyAppSignature(app)
    eq(bad.ok, false)
    match(bad.reason, /签名校验失败/)
    const missing = installer.verifyAppSignature(path.join(root, 'Nope.app'))
    eq(missing.ok, false)
    fs.rmSync(root, { recursive: true, force: true })
  })

  console.log('\n== 6. 备份快照保留策略 ==')
  await test('pruneRestoreSnapshots：只保留最新 3 份快照，旧目录删除；普通文件不动', () => {
    const root = tmpDir('xhj-v030-snap-')
    for (const name of ['2026-12-17T01-00-00', '2026-12-18T01-00-00', '2026-12-19T01-00-00', '2026-12-20T01-00-00', '2026-12-21T01-00-00']) {
      fs.mkdirSync(path.join(root, name))
      fs.writeFileSync(path.join(root, name, 'settings.json'), name)
    }
    fs.writeFileSync(path.join(root, 'README.txt'), 'keep')
    const removed = backup.pruneRestoreSnapshots(root, 3)
    eq(removed.length, 2)
    eq(fs.readdirSync(root).sort().join(','), '2026-12-19T01-00-00,2026-12-20T01-00-00,2026-12-21T01-00-00,README.txt')
    eq(backup.pruneRestoreSnapshots(path.join(root, 'nope'), 3).length, 0)
    fs.rmSync(root, { recursive: true, force: true })
  })

  console.log('\n== 7. 主进程/界面接线 ==')
  await test('index.ts 接入代理选项、缓存回退、签名 Team 校验、启动清理与快照清理', () => {
    const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
    ok(/function updateNetOptions/.test(idx), '缺 updateNetOptions')
    ok(/fetchUpdateInfo\(feedUrl, 15000, updateNetOptions\(feedUrl\)\)/.test(idx), '更新检查未传网络选项')
    ok(/downloadUpdate\(info, dir, 600000, updateNetOptions\(info\.url\)\)/.test(idx), '更新下载未传网络选项')
    ok(/fetchLatestCoreRelease\(repo, undefined, 20000, updateNetOptions\(apiUrl\), kernel\)/.test(idx), '内核检查未传网络选项')
    ok(/downloadCoreAsset\(info, dir, 600000, updateNetOptions\(info\.url\), kernel\)/.test(idx), '内核下载未传网络选项')
    ok(/loadUpdateCache\(updateCachePath\(\), feedUrl\)/.test(idx), '缺缓存回退')
    ok(/fromCache: true/.test(idx), '缓存命中未标记 fromCache')
    ok(/expectedTeamId: currentAppTeamId\(\)/.test(idx), '安装未校验 Team ID')
    ok(/cleanupUpdaterTemp\(app\.getPath\('temp'\)\)/.test(idx), '启动未清理更新临时目录')
    ok(/pruneRestoreSnapshots\(snapRoot, 3\)/.test(idx), '恢复后未清理旧快照')
    ok(/startsWith\(updDir \+ path\.sep\)/.test(idx), '安装后未限制只删除更新临时目录')
  })
  await test('设置页提示缓存结果，i18n 词典包含新文案', () => {
    const view = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')
    ok(view.includes("r.fromCache ? '（缓存）' : ''"), '设置页未显示缓存标记')
    const dict = fs.readFileSync(path.join(base, 'src/renderer/src/i18n-dict.ts'), 'utf-8')
    ok(dict.includes('"（缓存）": " (cached)"'), 'i18n 缺缓存翻译')
  })

  try { proxy.closeAllConnections?.() } catch { /* ignore */ }
  try { tlsServer.closeAllConnections?.() } catch { /* ignore */ }
  console.log('\n==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)) }
  // CONNECT 隧道与 keep-alive 套接字可能让 server.close 长时间等待；测试结论已确定，直接退出
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error('FATAL', e); process.exit(1) })