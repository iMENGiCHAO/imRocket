/**
 * macOS 安装器测试（installer.ts）
 *
 * 验证纪律：真挂载真实 DMG（dist 里的 139MB 包），真找 .app，真卸载。
 * **不触碰 /Applications**：提权安装路径只校验脚本拼装，不真的执行。
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

let installer
test.before(async () => {
  const url = 'file://' + path.join(__dirname, '..', 'src', 'main', 'installer.ts')
  installer = await import(url)
})

const pkg = require('../package.json')
function findDmg() {
  const dir = path.join(__dirname, '..', 'dist')
  // 构建产物为 iMrocket-<version>-universal.dmg（electron-builder artifactName）
  let all = []
  try { all = fs.readdirSync(dir).filter((f) => !f.startsWith('.') && f.endsWith('.dmg') && f.includes(pkg.version)) } catch { all = [] }
  const prefix = `${pkg.productName}-${pkg.version}`
  // 优先 universal 包；再退到同版本任意 dmg；最后回退到约定文件名（用于给出明确报错）
  const universal = all.find((f) => f.includes('universal'))
  return path.join(dir, universal || all[0] || `${prefix}.dmg`)
}
const DMG = findDmg()

test('shell 转义：空格/中文/单引号都不破命令', () => {
  assert.equal(installer.shellQuote('/Volumes/iMrocket 0.1.0'), "'/Volumes/iMrocket 0.1.0'")
  assert.equal(installer.shellQuote("a'b"), String.raw`'a'\''b'`)
})

test('挂载不存在文件要报错（不静默）', () => {
  assert.throws(() => installer.mountDmg('/nope/nothing.dmg'), /DMG 不存在/)
})

test('挂载不存在挂载点卸载返回 false（不抛）', () => {
  assert.equal(installer.detachDmg('/Volumes/不存在的卷-xyz'), false)
})

test('空目录里找不到 .app 返回 null', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-mnt-'))
  assert.equal(installer.findAppIn(d), null)
  fs.rmSync(d, { recursive: true, force: true })
})

test('真 DMG：挂载 → 找到 .app → 卸载（全程只读）', { timeout: 1200000, skip: !fs.existsSync(DMG) ? '未找到同版本 DMG（先打包再验收）：' + DMG : false }, () => {
  const m = installer.mountDmg(DMG)
  try {
    assert.ok(m.mountPoint.startsWith('/Volumes/'), '挂载点应在 /Volumes 下：' + m.mountPoint)
    assert.ok(fs.existsSync(m.mountPoint), '挂载点应真实存在')
    const app = installer.findAppIn(m.mountPoint)
    assert.ok(app, 'DMG 里应能找到 .app')
    assert.ok(app.endsWith('.app'))
    assert.ok(fs.existsSync(app))
    assert.ok(fs.existsSync(path.join(app, 'Contents', 'Info.plist')), '.app 结构应完整')
    const vr = installer.verifyAppSignature(app)
    assert.equal(vr.ok, true, '成品 DMG 内 .app 签名完整性应通过：' + (vr.reason || ''))
  } finally {
    const ok = installer.detachDmg(m.mountPoint)
    assert.equal(ok, true, '卸载应成功')
  }
  assert.equal(fs.existsSync(m.mountPoint), false, '卸载后挂载点应消失')
})
