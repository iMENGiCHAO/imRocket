/**
 * 内核升级模块测试（core-updater.ts）
 *
 * 验证纪律：真下载（本地 HTTP + 真实 gzip 数据）、真替换二进制、真回滚。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const zlib = require('node:zlib')
const crypto = require('node:crypto')

let cu
test.before(async () => {
  const url = 'file://' + path.join(__dirname, '..', 'src', 'main', 'core-updater.ts')
  cu = await import(url)
})

test('平台标识对齐 mihomo 资产命名', () => {
  assert.equal(cu.detectPlatform('darwin', 'x64'), 'darwin-amd64')
  assert.equal(cu.detectPlatform('darwin', 'arm64'), 'darwin-arm64')
  assert.equal(cu.detectPlatform('linux', 'x64'), 'linux-amd64')
  assert.equal(cu.detectPlatform('win32', 'x64'), 'windows-amd64')
})

test('GitHub release 解析：挑当前平台资产并取 digest', () => {
  const gh = {
    tag_name: 'v1.20.0',
    published_at: '2026-12-20T00:00:00Z',
    body: 'fix stuff',
    assets: [
      { name: 'mihomo-linux-amd64-v1.20.0.gz', browser_download_url: 'https://x/l.gz' },
      { name: 'mihomo-darwin-amd64-compatible-v1.20.0.gz', browser_download_url: 'https://x/c.gz' },
      { name: 'mihomo-darwin-amd64-v1-go120-v1.20.0.gz', browser_download_url: 'https://x/g.gz' },
      { name: 'mihomo-darwin-amd64-v1.20.0.gz', browser_download_url: 'https://x/d.gz', digest: 'sha256:' + 'a'.repeat(64), size: 123 }
    ]
  }
  const info = cu.parseGhRelease(gh, 'darwin-amd64')
  assert.ok(info)
  assert.equal(info.version, '1.20.0')
  assert.equal(info.assetName, 'mihomo-darwin-amd64-v1.20.0.gz')
  assert.equal(info.sha256, 'a'.repeat(64))
  assert.equal(info.size, 123)
  assert.equal(cu.parseGhRelease(gh, 'windows-arm64'), null, '没有匹配资产应返回 null')
  assert.equal(cu.parseGhRelease(null), null)
  assert.equal(cu.parseGhRelease({ assets: [] }), null)
  assert.equal(cu.parseGhRelease({ tag_name: 'v1', assets: [{ name: 'x.gz', browser_download_url: 'ftp://a' }] }), null)
})

test('内核版本号提取', () => {
  assert.equal(cu.parseCoreVersion('Mihomo Meta v1.19.35 darwin amd64 with go1.26.12'), '1.19.35')
  assert.equal(cu.parseCoreVersion('Mihomo Meta v1.19.35-alpha.1'), '1.19.35-alpha.1')
  assert.equal(cu.parseCoreVersion('no version here'), '')
})

test('下载内核：真 gzip 下载 + 解压 + SHA-256 校验通过（按归档摘要校验，返回解压后摘要）', async () => {
  const raw = Buffer.from('FAKE-MIHOMO-BINARY-'.repeat(2000))
  const gz = zlib.gzipSync(raw)
  const archiveSha = crypto.createHash('sha256').update(gz).digest('hex')
  const rawSha = crypto.createHash('sha256').update(raw).digest('hex')
  const server = http.createServer((req, res) => { res.end(gz) })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-core-'))
  try {
    // GitHub Release 的 digest 对应上传的归档文件（.gz/.tar.gz），downloadCoreAsset 先校验归档再解压
    const info = { version: '1.20.0', assetName: 'mihomo-darwin-amd64-v1.20.0.gz', url: 'http://127.0.0.1:' + port + '/m.gz', sha256: archiveSha }
    const r = await cu.downloadCoreAsset(info, dir)
    assert.equal(r.ok, true, r.reason || '')
    assert.equal(fs.readFileSync(r.file).equals(raw), true, '解压后内容应与原始一致')
    assert.equal(r.sha256, rawSha, '返回的 sha256 应为解压后可执行文件的摘要')
    assert.equal(fs.statSync(r.file).mode & 0o111, 0o111, '新内核应可执行')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    server.close()
  }
})

test('下载内核：SHA-256 不匹配必须拒绝（不装坏内核）', async () => {
  const gz = zlib.gzipSync(Buffer.from('tampered'))
  const server = http.createServer((req, res) => { res.end(gz) })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-core2-'))
  const info = { version: '1.20.0', assetName: 'm.gz', url: 'http://127.0.0.1:' + server.address().port + '/m.gz', sha256: 'c'.repeat(64) }
  const r = await cu.downloadCoreAsset(info, dir)
  assert.equal(r.ok, false)
  assert.match(r.reason, /SHA-256/)
  fs.rmSync(dir, { recursive: true, force: true })
  server.close()
})

test('替换内核：旧版备份 + 新版就位；失败自动回滚', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-core3-'))
  const target = path.join(dir, 'mihomo')
  const fresh = path.join(dir, 'mihomo-new')
  fs.writeFileSync(target, 'OLD-BINARY')
  fs.writeFileSync(fresh, 'NEW-BINARY')
  const r = cu.installCoreBinary(target, fresh)
  assert.equal(r.ok, true, r.reason || '')
  assert.equal(fs.readFileSync(target, 'utf-8'), 'NEW-BINARY')
  assert.ok(r.backupPath && fs.existsSync(r.backupPath), '旧内核应留有备份')
  assert.equal(fs.readFileSync(r.backupPath, 'utf-8'), 'OLD-BINARY')
  // 回滚
  assert.equal(cu.rollbackCoreBinary(target, r.backupPath), true)
  assert.equal(fs.readFileSync(target, 'utf-8'), 'OLD-BINARY', '回滚后应恢复旧内核')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('替换内核：新文件不存在时不动现有内核', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-core4-'))
  const target = path.join(dir, 'mihomo')
  fs.writeFileSync(target, 'OLD-BINARY')
  const r = cu.installCoreBinary(target, path.join(dir, 'missing'))
  assert.equal(r.ok, false)
  assert.equal(fs.readFileSync(target, 'utf-8'), 'OLD-BINARY', '失败时现有内核必须保持原样')
  fs.rmSync(dir, { recursive: true, force: true })
})
