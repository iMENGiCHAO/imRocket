'use strict'
/**
 * 用户自带 WebDAV 加密备份：配置校验、Basic Auth、自动 MKCOL、PUT/GET、错误提示、上限保护、与备份加解密衔接
 * 运行: node tests/webdav.test.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { execFileSync } = require('node:child_process')
const ROOT = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function test(name, fn) { try { fn(); pass++; console.log('  PASS ' + name) } catch (e) { fail++; failures.push(name + ': ' + (e && e.message || e)); console.log('  FAIL ' + name + ' -> ' + (e && e.message || e)) } }
function assert(c, m) { if (!c) throw new Error(m || 'assert failed') }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-dav-'))
const js = path.join(tmp, 'webdav.cjs')
execFileSync(path.join(ROOT, 'node_modules/.bin/esbuild'), [path.join(ROOT, 'src/main/webdav.ts'), '--bundle', '--platform=node', '--format=cjs', '--outfile=' + js], { stdio: 'ignore' })
const wd = require(js)
const backupJs = path.join(tmp, 'backup.cjs')
execFileSync(path.join(ROOT, 'node_modules/.bin/esbuild'), [path.join(ROOT, 'src/main/backup.ts'), '--bundle', '--platform=node', '--format=cjs', '--outfile=' + backupJs], { stdio: 'ignore' })
const bk = require(backupJs)

test('源码接线：主进程 IPC / preload / 设置页 / i18n 已接入 WebDAV 加密备份', () => {
  const main = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8')
  assert(/backup:webdav-upload/.test(main) && /backup:webdav-download/.test(main) && /backup:webdav-test/.test(main), 'main IPC')
  assert(/WebDAV 备份必须设置至少/.test(main) && /BACKUP_MIN_PASSWORD/.test(main), 'upload requires encryption password')
  const pre = fs.readFileSync(path.join(ROOT, 'src/preload/index.ts'), 'utf8')
  assert(/webdavUpload/.test(pre) && /webdavDownload/.test(pre) && /webdavTest/.test(pre), 'preload exposed')
  const view = fs.readFileSync(path.join(ROOT, 'src/renderer/src/views/SettingsView.vue'), 'utf8')
  assert(/WebDAV 加密备份/.test(view) && /doWebdavUpload/.test(view) && /doWebdavDownload/.test(view), 'settings UI')
  const dict = fs.readFileSync(path.join(ROOT, 'src/renderer/src/i18n-dict.ts'), 'utf8')
  assert(/"WebDAV 加密备份": "WebDAV Encrypted Backup"/.test(dict), 'i18n entry')
})

// 本地极简 WebDAV 服务：/dav 为根，支持 Basic Auth、PROPFIND、MKCOL、PUT、GET
const state = { files: new Map(), dirExists: false, auth: 'Basic ' + Buffer.from('alice:s3cret').toString('base64') }
const server = http.createServer((req, res) => {
  const okAuth = req.headers.authorization === state.auth
  if (!okAuth) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="dav"' }); res.end('unauthorized'); return }
  const u = decodeURIComponent(req.url.split('?')[0])
  if (u === '/dav' || u === '/dav/') {
    if (req.method === 'PROPFIND') {
      if (!state.dirExists) { res.writeHead(404); res.end(); return }
      res.writeHead(207, { 'Content-Type': 'application/xml' }); res.end('<d:multistatus/>'); return
    }
    if (req.method === 'MKCOL') {
      if (state.dirExists) { res.writeHead(405); res.end(); return }
      state.dirExists = true; res.writeHead(201); res.end(); return
    }
    res.writeHead(405); res.end(); return
  }
  if (u.startsWith('/dav/')) {
    const name = u.slice(5)
    if (req.method === 'PUT') {
      if (!state.dirExists) { res.writeHead(409); res.end(); return }
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => { const b = Buffer.concat(chunks); if (b.length > 5 * 1024 * 1024) { res.writeHead(507); res.end(); return } state.files.set(name, b); res.writeHead(201); res.end() })
      return
    }
    if (req.method === 'GET') {
      const b = state.files.get(name)
      if (!b) { res.writeHead(404); res.end(); return }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(b.length) }); res.end(b); return
    }
  }
  res.writeHead(404); res.end()
})

;(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  const base = `http://127.0.0.1:${port}/dav`

  test('normalizeWebdavConfig: 去尾斜杠、拒绝非 http(s)、内嵌账号、空地址', () => {
    const a = wd.normalizeWebdavConfig({ url: ' https://dav.example.com/imrocket/ ', user: ' u ', pass: ' p ' })
    assert(a.ok && a.config.url === 'https://dav.example.com/imrocket' && a.config.user === 'u' && a.config.pass === ' p ', 'normalize')
    assert(!wd.normalizeWebdavConfig({ url: '' }).ok, 'empty')
    assert(!wd.normalizeWebdavConfig({ url: 'ftp://x/y' }).ok, 'ftp')
    assert(!wd.normalizeWebdavConfig({ url: 'https://u:p@dav.example.com/x' }).ok, 'embedded creds')
    assert(!wd.normalizeWebdavConfig({ url: 'not a url' }).ok, 'invalid')
  })


  await (async () => {
    // 认证失败
    try {
      const r = await wd.webdavTest({ url: base, user: 'alice', pass: 'wrong' })
      assert(!r.ok && r.status === 401 && /认证被拒绝/.test(r.reason || '') && !/wrong/.test(r.reason || ''), 'bad auth reason: ' + JSON.stringify(r))
      pass++; console.log('  PASS 认证失败返回可读 401 提示（不泄露密码）')
    } catch (e) { fail++; failures.push('auth: ' + e.message); console.log('  FAIL auth -> ' + e.message) }

    const cfg = { url: base, user: 'alice', pass: 's3cret' }
    // 目录不存在时上传自动 MKCOL 后重试
    const payload = { hello: '世界', n: 42 }
    const rr = await wd.webdavPutBackup(cfg, JSON.stringify(payload))
    if (rr.ok && rr.data.bytes > 0 && state.files.has('imrocket-backup-latest.json')) { pass++; console.log('  PASS 上传前自动 MKCOL 并完成 PUT') }
    else { fail++; failures.push('put+mkcol ' + JSON.stringify(rr)); console.log('  FAIL 上传前自动 MKCOL 并完成 PUT -> ' + JSON.stringify(rr)) }

    // 测试连接
    const tt = await wd.webdavTest(cfg)
    if (tt.ok && tt.status === 207) { pass++; console.log('  PASS PROPFIND 测试连接（207）') }
    else { fail++; failures.push('test conn ' + JSON.stringify(tt)); console.log('  FAIL PROPFIND 测试连接 -> ' + JSON.stringify(tt)) }

    // 下载并核对完整字节
    const gg = await wd.webdavGetBackup(cfg, 1024 * 1024)
    if (gg.ok && JSON.stringify(JSON.parse(gg.data.text)) === JSON.stringify(payload) && gg.data.bytes === Buffer.byteLength(JSON.stringify(payload))) { pass++; console.log('  PASS GET 下载内容与上传一致（含 UTF-8）') }
    else { fail++; failures.push('get ' + JSON.stringify(gg)); console.log('  FAIL GET 下载内容一致 -> ' + JSON.stringify(gg)) }

    // 超过上限拒绝
    state.files.set('big.json', Buffer.alloc(2048, 1))
    state.files.set('imrocket-backup-latest.json', Buffer.alloc(2048, 1))
    const big = await wd.webdavGetBackup(cfg, 1024)
    if (!big.ok && /过大/.test(big.reason || '')) { pass++; console.log('  PASS 超过大小上限直接拒绝并给出原因') }
    else { fail++; failures.push('oversize ' + JSON.stringify(big)); console.log('  FAIL 超过上限 -> ' + JSON.stringify(big)) }

    // 404 提示
    state.files.delete('imrocket-backup-latest.json')
    const nf = await wd.webdavGetBackup(cfg, 1024 * 1024)
    if (!nf.ok && nf.status === 404 && /不存在/.test(nf.reason || '')) { pass++; console.log('  PASS 远端无备份时返回 404 可读提示') }
    else { fail++; failures.push('404 ' + JSON.stringify(nf)); console.log('  FAIL 404 -> ' + JSON.stringify(nf)) }

    // 与加密备份衔接：加密上传后下载，用同一口令解密并校验摘要
    const p = bk.createBackupPayload({ appVersion: '2.0.1', settings: { a: 1 }, subscriptions: [], profiles: { profiles: [], activeId: '' } })
    const env = bk.encryptBackupPayload(p, 'pass1234')
    const up2 = await wd.webdavPutBackup(cfg, JSON.stringify(env))
    assert(up2.ok, 'encrypted upload')
    const got2 = await wd.webdavGetBackup(cfg, 1024 * 1024)
    assert(got2.ok && bk.isEncryptedBackup(JSON.parse(got2.data.text)), 'remote encrypted')
    const dec = bk.decryptBackupEnvelope(JSON.parse(got2.data.text), 'pass1234')
    assert(dec.ok && dec.payload.data.settings.a === 1, 'decrypt remote payload')
    const wrong = bk.decryptBackupEnvelope(JSON.parse(got2.data.text), 'wrongpass')
    assert(!wrong.ok, 'wrong pass rejected')
    pass++; console.log('  PASS WebDAV 远端密文可解密恢复，错误口令被拒')
  })().catch((e) => { fail++; failures.push('async: ' + e.message); console.log('  FAIL async -> ' + e.message) })
  server.close()
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log(`\nPASS=${pass} FAIL=${fail}`)
  if (fail) { console.log('FAILURES:'); for (const f of failures) console.log('  - ' + f); process.exit(1) }
})()
