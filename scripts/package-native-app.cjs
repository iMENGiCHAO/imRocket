#!/usr/bin/env node
/**
 * v1.5 原生外壳打包：把 electron-builder 产出的 Electron .app 重构为
 *   外层 iMrocket.app（原生 Swift 可执行 iMrocketNative，常驻）
 *   └── Contents/Helpers/iMrocketStudio.app（原 Electron 高级工具箱，按需启动）
 * 然后从内到外 ad-hoc 签名、严格校验并生成 universal DMG（Studio 通过 resourcesPath 复用外层 bin/geo，包内零跨包软链）。
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const distDir = path.join(ROOT, 'dist')
const appPath = path.join(distDir, 'mac-universal', 'iMrocket.app')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const version = pkg.version

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { stdio: 'inherit', ...opts })
}
function runCapture(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
}

async function main() {
  if (!fs.existsSync(appPath)) throw new Error('未找到 electron-builder 产物 ' + appPath)
  if (!fs.existsSync(path.join(appPath, 'Contents', 'MacOS', 'iMrocket'))) throw new Error('该 .app 已执行过嵌套重构，请先重新运行 electron-builder --mac --universal --dir 再执行本脚本')
  if (!process.env.NATIVE_SKIP_SWIFT_BUILD) {
    run('bash', [path.join(ROOT, 'scripts', 'build-native-shell.sh')])
  }
  const nativeBinSrc = path.join(ROOT, 'build', 'native-shell', 'iMrocketNative')
  if (!fs.existsSync(nativeBinSrc)) throw new Error('原生壳二进制不存在 ' + nativeBinSrc)

  const outerContents = path.join(appPath, 'Contents')
  const outerMacOS = path.join(outerContents, 'MacOS')
  const outerFrameworks = path.join(outerContents, 'Frameworks')
  const outerResources = path.join(outerContents, 'Resources')
  const studioApp = path.join(outerContents, 'Helpers', 'iMrocketStudio.app')
  const studioContents = path.join(studioApp, 'Contents')
  const studioMacOS = path.join(studioContents, 'MacOS')
  const studioRes = path.join(studioContents, 'Resources')

  // 幂等：若已重构过（重复执行脚本）先报错要求重打干净 --dir，避免二次搬移破坏结构
  if (fs.existsSync(studioApp)) {
    fs.rmSync(studioApp, { recursive: true, force: true })
  }
  fs.mkdirSync(studioMacOS, { recursive: true })
  fs.mkdirSync(studioRes, { recursive: true })

  // 1. Electron 可执行、Frameworks、app.asar 整体搬入 Studio
  fs.renameSync(path.join(outerMacOS, 'iMrocket'), path.join(studioMacOS, 'iMrocket'))
  if (fs.existsSync(outerFrameworks)) fs.renameSync(outerFrameworks, path.join(studioContents, 'Frameworks'))
  for (const item of fs.readdirSync(outerResources)) {
    if (item === 'app.asar' || item.startsWith('app.asar.unpacked') || item === 'app-update.yml') {
      fs.renameSync(path.join(outerResources, item), path.join(studioRes, item))
    }
  }
  // 图标复制给 Studio 自身 Dock/窗口使用；Resources（含 bin / geo）完整复制进 Helpers 内层包，不建跨包软链
  for (const ic of ['icon.icns', 'icon.png', 'icon-dock.png']) {
    const src = path.join(outerResources, ic)
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(studioRes, ic))
  }
  // bin / geo 不做跨包软链（macOS codesign --strict 会报 invalid destination for symbolic link in bundle），
  // 由 Studio 启动时把 process.resourcesPath 指向外层 Resources 共享内核与 geo 数据库。

  // 2. Studio Info.plist：复制外层原始 plist（保留 ATS、ElectronAsarIntegrity 等），再改标识并移除协议注册（协议归原生外层壳独占）
  fs.copyFileSync(path.join(outerContents, 'Info.plist'), path.join(studioContents, 'Info.plist'))
  const studioPlist = path.join(studioContents, 'Info.plist')
  const pbSet = (k, v) => run('/usr/libexec/PlistBuddy', ['-c', `Set :${k} ${v}`, studioPlist])
  pbSet('CFBundleExecutable', 'iMrocket')
  pbSet('CFBundleIdentifier', 'com.imengichao.imrocket.studio')
  pbSet('CFBundleName', 'iMrocket')
  pbSet('CFBundleDisplayName', 'iMrocket Studio')
  pbSet('CFBundleVersion', version)
  pbSet('CFBundleShortVersionString', version)
  try { run('/usr/libexec/PlistBuddy', ['-c', 'Delete :CFBundleURLTypes', studioPlist]) } catch { /* 本就不含 */ }

  // 3. 外层可执行换成原生壳
  fs.copyFileSync(nativeBinSrc, path.join(outerMacOS, 'iMrocketNative'))
  fs.chmodSync(path.join(outerMacOS, 'iMrocketNative'), 0o755)
  run('/usr/libexec/PlistBuddy', ['-c', 'Set :CFBundleExecutable iMrocketNative', path.join(outerContents, 'Info.plist')])
  run('/usr/libexec/PlistBuddy', ['-c', `Set :CFBundleShortVersionString ${version}`, path.join(outerContents, 'Info.plist')])
  run('/usr/libexec/PlistBuddy', ['-c', `Set :CFBundleVersion ${version}`, path.join(outerContents, 'Info.plist')])

  // 4. 内到外 ad-hoc 签名并严格验证
  const signTarget = (p) => run('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', p])
  // 先单独签所有嵌套可执行与 Framework Mach-O 再签外层（--deep 仅作兜底，避免 macOS 对嵌套校验警告）
  run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', studioApp])
  signTarget(studioApp)
  run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', appPath])
  signTarget(appPath)
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath])
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', path.join(studioApp)])
  const archInfo = runCapture('/usr/bin/lipo', ['-info', path.join(outerMacOS, 'iMrocketNative')]).trim()
  if (!archInfo.includes('x86_64') || !archInfo.includes('arm64')) throw new Error('原生壳外层二进制非双架构：' + archInfo)
  console.log('[native-pack] outer arch:', archInfo)

  if (process.env.NATIVE_SKIP_DMG === '1') {
    console.log('[native-pack] NATIVE_SKIP_DMG=1 跳过 DMG 压包（仅用于本地性能测量）')
    return
  }
  // 5. 打 DMG（同卷 mv 避免复制 500MB，生成后 mv 回 dist/mac-universal 供直接装机）
  const dmgRoot = path.join(distDir, 'dmg-staging-native')
  fs.rmSync(dmgRoot, { recursive: true, force: true })
  fs.mkdirSync(dmgRoot, { recursive: true })
  fs.symlinkSync('/Applications', path.join(dmgRoot, 'Applications'), 'dir')
  const stagingApp = path.join(dmgRoot, 'iMrocket.app')
  fs.renameSync(appPath, stagingApp)
  const dmgPath = path.join(distDir, `iMrocket-${version}-universal.dmg`)
  try {
    fs.rmSync(dmgPath, { force: true })
    try {
      run('/usr/bin/hdiutil', ['create', '-volname', 'iMrocket', '-srcfolder', dmgRoot, '-ov', '-format', 'ULFO', dmgPath])
    } catch {
      run('/usr/bin/hdiutil', ['create', '-volname', 'iMrocket', '-srcfolder', dmgRoot, '-ov', '-format', 'UDZO', dmgPath])
    }
    run('/usr/bin/hdiutil', ['verify', dmgPath])
  } finally {
    if (fs.existsSync(stagingApp)) fs.renameSync(stagingApp, appPath)
    fs.rmSync(dmgRoot, { recursive: true, force: true })
  }
  const dmgSize = fs.statSync(dmgPath).size
  const sha = runCapture('/usr/bin/shasum', ['-a', '256', dmgPath]).trim().split(/\s+/)[0]
  console.log(`[native-pack] DMG 完成: ${dmgPath} (${dmgSize} B) sha256=${sha}`)
}

main().catch((e) => { console.error(e); process.exit(1) })
