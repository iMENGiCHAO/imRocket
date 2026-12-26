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
  fs.writeFileSync(f, 'hello imrocket')
  const expect = crypto.createHash('sha256').update('hello imrocket').digest('hex')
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

test('下载：缺少 SHA-256 直接拒绝，绝不发起请求', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-dl0-'))
  // 端口 1 不可达；如果实现先发请求，会得到网络错误而不是 SHA-256 错误
  const dl = await updater.downloadUpdate({ version: '1.0.0', url: 'http://127.0.0.1:1/x.dmg' }, dir)
  assert.equal(dl.ok, false)
  assert.match(dl.reason, /SHA-256/)
  assert.equal(fs.readdirSync(dir).length, 0, '拒绝时不应落任何文件')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('下载：HTTP 非 2xx 要报错且不留残骸', async () => {
  const server = http.createServer((req, res) => { res.statusCode = 404; res.end('nope') })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-dl3-'))
  const dl = await updater.downloadUpdate({ version: '1.0.0', url: 'http://127.0.0.1:' + port + '/x.dmg', sha256: 'a'.repeat(64) }, dir)
  assert.equal(dl.ok, false)
  assert.match(dl.reason, /404/)
  assert.equal(fs.readdirSync(dir).filter(f => f.endsWith('.part')).length, 0)
  fs.rmSync(dir, { recursive: true, force: true })
  server.close()
})

test('默认更新源指向用户 GitHub 仓库 iMENGiCHAO/imRocket 的 latest release', () => {
  assert.equal(updater.DEFAULT_UPDATE_FEED, 'https://api.github.com/repos/iMENGiCHAO/imRocket/releases/latest')
})

test('解析 GitHub Release：选 .dmg 资产 + tag_name + digest sha256 + notes', () => {
  const rel = {
    tag_name: 'v0.2.0',
    body: '新增站点分流与测速排序',
    published_at: '2026-12-18T00:00:00Z',
    assets: [
      { name: 'iMrocket-0.2.0.zip', browser_download_url: 'https://github.com/iMENGiCHAO/imRocket/releases/download/v0.2.0/app.zip', size: 10 },
      { name: 'iMrocket-0.2.0.dmg', browser_download_url: 'https://github.com/iMENGiCHAO/imRocket/releases/download/v0.2.0/app.dmg', size: 123456, digest: 'sha256:' + 'A'.repeat(64) }
    ]
  }
  const info = updater.parseFeed(rel)
  assert.ok(info)
  assert.equal(info.version, '0.2.0')
  assert.match(info.url, /app\.dmg$/)
  assert.equal(info.sha256, 'a'.repeat(64))
  assert.equal(info.size, 123456)
  assert.equal(info.notes, '新增站点分流与测速排序')
  assert.equal(info.publishedAt, '2026-12-18T00:00:00Z')
})

test('GitHub Release：无 dmg 资产 / 无 tag / 非 http 链接一律拒绝', () => {
  assert.equal(updater.parseFeed({ tag_name: 'v1.0.0', assets: [{ name: 'a.zip', browser_download_url: 'https://x/a.zip' }] }), null)
  assert.equal(updater.parseFeed({ tag_name: '', assets: [{ name: 'a.dmg', browser_download_url: 'https://x/a.dmg' }] }), null)
  assert.equal(updater.parseFeed({ tag_name: 'v1.0.0', assets: [{ name: 'a.dmg', browser_download_url: 'ftp://x/a.dmg' }] }), null)
})

test('GitHub Release：按当前架构挑 dmg（x64→x64>universal；arm64→arm64>universal）', () => {
  const rel = {
    tag_name: 'v0.10.0',
    assets: [
      { name: 'iMrocket-arm64.dmg', browser_download_url: 'https://x/arm64.dmg' },
      { name: 'iMrocket-x64.dmg', browser_download_url: 'https://x/x64.dmg' },
      { name: 'iMrocket-universal.dmg', browser_download_url: 'https://x/universal.dmg' }
    ]
  }
  const x64 = updater.parseFeed(rel, 'x64')
  assert.equal(x64.url, 'https://x/x64.dmg')
  assert.equal(x64.sha256, undefined)
  const arm = updater.parseFeed(rel, 'arm64')
  assert.equal(arm.url, 'https://x/arm64.dmg')
  // 只有 universal 时两种架构都能用
  const uniOnly = { tag_name: 'v0.10.0', assets: [rel.assets[2]] }
  assert.equal(updater.parseFeed(uniOnly, 'x64').url, 'https://x/universal.dmg')
  assert.equal(updater.parseFeed(uniOnly, 'arm64').url, 'https://x/universal.dmg')
  // x64 机器：只有 arm64+universal → 选 universal，不选 arm64
  const armPlusUni = { tag_name: 'v0.10.0', assets: [rel.assets[0], rel.assets[2]] }
  assert.equal(updater.parseFeed(armPlusUni, 'x64').url, 'https://x/universal.dmg')
  // 历史单包未标架构：视为通用包兼容
  const legacy = { tag_name: 'v0.9.0', assets: [{ name: 'iMrocket-0.9.0.dmg', browser_download_url: 'https://x/legacy.dmg' }] }
  assert.equal(updater.parseFeed(legacy, 'x64').url, 'https://x/legacy.dmg')
  assert.equal(updater.parseFeed(legacy, 'arm64').url, 'https://x/legacy.dmg')
})

test('GitHub Release：架构不匹配必须明确中文报错，绝不降级到第一个 dmg', () => {
  const armOnly = { tag_name: 'v1.0.0', assets: [{ name: 'imRocket-1.0.0-arm64.dmg', browser_download_url: 'https://x/arm64.dmg' }] }
  assert.throws(() => updater.parseFeed(armOnly, 'x64'), (e) => /当前系统架构（x64）没有可用的安装包/.test(e.message) && /arm64\.dmg/.test(e.message) && /避免安装错误架构/.test(e.message))
  const x64Only = { tag_name: 'v1.0.0', assets: [{ name: 'imRocket-1.0.0-x64.dmg', browser_download_url: 'https://x/x64.dmg' }] }
  assert.throws(() => updater.parseFeed(x64Only, 'arm64'), (e) => /当前系统架构（arm64）没有可用的安装包/.test(e.message))
  // 混合「未标架构 + arm64」且目标 x64：不能拿未标架构冒险，必须报错
  const ambiguous = { tag_name: 'v1.0.0', assets: [{ name: 'app.dmg', browser_download_url: 'https://x/a.dmg' }, { name: 'app-arm64.dmg', browser_download_url: 'https://x/b.dmg' }] }
  assert.throws(() => updater.parseFeed(ambiguous, 'x64'), /没有可用的安装包/)
})

test('fetchUpdateInfo：真实 HTTP 拉取 GitHub Release JSON 并支持留空默认源常量', async () => {
  const server = http.createServer((req, res) => {
    assert.equal(req.headers['user-agent'], 'iRocket-Updater')
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ tag_name: 'v1.2.3', assets: [{ name: 'iMrocket-1.2.3.dmg', browser_download_url: 'https://example.com/app.dmg', digest: 'sha256:' + 'b'.repeat(64) }] }))
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const info = await updater.fetchUpdateInfo('http://127.0.0.1:' + server.address().port + '/releases/latest')
  assert.equal(info.version, '1.2.3')
  assert.equal(info.sha256, 'b'.repeat(64))
  server.close()
})
