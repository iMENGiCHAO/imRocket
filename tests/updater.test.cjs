/**
 * 自动更新模块测试（updater.ts）
 *
 * 验证纪律：直接动态 import 真实现，不复制实现逻辑。
 * 下载链路用本地 http 服务真跑一遍（真 HTTP + 真落盘 + 真校验 + 真清理）。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const crypto = require('node:crypto')

let updater
test.before(async () => {
  const url = 'file://' + path.join(__dirname, '..', 'src', 'main', 'updater.ts')
  updater = await import(url)
})

test('版本比较：数值段按大小，预发布段排在正式版之前', () => {
  assert.equal(updater.compareVersions('0.2.0', '0.1.9'), 1)
  assert.equal(updater.compareVersions('0.1.9', '0.2.0'), -1)
  assert.equal(updater.compareVersions('0.10.0', '0.9.0'), 1)
  assert.equal(updater.compareVersions('1.0.0', '1.0.0'), 0)
  assert.equal(updater.compareVersions('1.0.1', '1.0'), 1)
  assert.equal(updater.compareVersions('0.2.0-beta.1', '0.2.0'), -1)
  assert.equal(updater.compareVersions('v1.2.3', '1.2.3'), 0)
})

test('是否更新：只认更高版本，绝不降级', () => {
  assert.equal(updater.isNewer('0.2.0', '0.1.0'), true)
  assert.equal(updater.isNewer('0.1.0', '0.2.0'), false)
  assert.equal(updater.isNewer('0.2.0', '0.2.0'), false)
  assert.equal(updater.isNewer('', '0.2.0'), false)
  assert.equal(updater.isNewer('0.2.0', ''), true)
})

test('更新源解析：缺字段/非法 url 一律拒绝（失败即不更新）', () => {
  assert.equal(updater.parseFeed(null), null)
  assert.equal(updater.parseFeed([]), null)
  assert.equal(updater.parseFeed({ version: '0.2.0' }), null)
  assert.equal(updater.parseFeed({ url: 'https://x/y.dmg' }), null)
  assert.equal(updater.parseFeed({ version: '0.2.0', url: 'ftp://x/y' }), null)
  const good = updater.parseFeed({ version: '0.2.0', url: 'https://x/y.dmg', sha256: 'A'.repeat(64), notes: '修 bug' })
  assert.ok(good)
  assert.equal(good.version, '0.2.0')
  assert.equal(good.sha256, 'a'.repeat(64))
  assert.equal(good.notes, '修 bug')
  const badSha = updater.parseFeed({ version: '0.2.0', url: 'https://x/y.dmg', sha256: 'zz' })
  assert.equal(badSha.sha256, undefined, '非法 sha256 应被忽略而不是放行')
})

test('SHA-256 校验：正确通过 / 错误拒绝 / 文件缺失拒绝', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-upd-'))
  const f = path.join(dir, 'a.bin')
  fs.writeFileSync(f, 'hello 小火箭')
  const expect = crypto.createHash('sha256').update('hello 小火箭').digest('hex')
  assert.equal(updater.sha256File(f), expect)
  assert.equal(updater.verifyChecksum(f, expect).ok, true)
  assert.equal(updater.verifyChecksum(f, expect.toUpperCase()).ok, true)
  assert.equal(updater.verifyChecksum(f, 'b'.repeat(64)).ok, false)
  assert.equal(updater.verifyChecksum(f).ok, true, '没给期望值时只回报实际值')
  assert.equal(updater.verifyChecksum(path.join(dir, 'nope.bin'), expect).ok, false)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('下载：真 HTTP 下载 + 校验通过才落正式文件名', async () => {
  const payload = Buffer.from('DMG-CONTENT-'.repeat(5000))
  const sha = crypto.createHash('sha256').update(payload).digest('hex')
  const server = http.createServer((req, res) => {
    if (req.url === '/feed.json') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ version: '9.9.9', url: 'http://127.0.0.1:' + server.address().port + '/pkg.dmg', sha256: sha })); return }
    res.setHeader('content-type', 'application/octet-stream')
    res.end(payload)
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-dl-'))
  const info = await updater.fetchUpdateInfo('http://127.0.0.1:' + port + '/feed.json')
  assert.equal(info.version, '9.9.9')
  assert.equal(info.sha256, sha)
  const dl = await updater.downloadUpdate(info, dir)
  assert.equal(dl.ok, true, dl.reason || '')
  assert.equal(dl.bytes, payload.length)
  assert.ok(fs.existsSync(dl.file))
  assert.ok(!fs.existsSync(dl.file + '.part'), '成功后不应残留 .part')
  assert.equal(updater.sha256File(dl.file), sha)
  fs.rmSync(dir, { recursive: true, force: true })
  server.close()
})

test('下载：校验不通过必须失败并清理半截文件', async () => {
  const payload = Buffer.from('tampered')
  const server = http.createServer((req, res) => { res.end(payload) })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-dl2-'))
  const info = { version: '1.0.0', url: 'http://127.0.0.1:' + port + '/pkg.dmg', sha256: 'c'.repeat(64) }
  const dl = await updater.downloadUpdate(info, dir)
  assert.equal(dl.ok, false)
  assert.match(dl.reason, /SHA-256/)
  const left = fs.readdirSync(dir)
  assert.equal(left.filter(f => f.endsWith('.part')).length, 0, '失败后不得残留 .part')
  fs.rmSync(dir, { recursive: true, force: true })
  server.close()
})

test('下载：HTTP 非 2xx 要报错且不留残骸', async () => {
  const server = http.createServer((req, res) => { res.statusCode = 404; res.end('nope') })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-dl3-'))
  const dl = await updater.downloadUpdate({ version: '1.0.0', url: 'http://127.0.0.1:' + port + '/x.dmg' }, dir)
  assert.equal(dl.ok, false)
  assert.match(dl.reason, /404/)
  assert.equal(fs.readdirSync(dir).filter(f => f.endsWith('.part')).length, 0)
  fs.rmSync(dir, { recursive: true, force: true })
  server.close()
})
