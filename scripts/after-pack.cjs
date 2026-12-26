/**
 * afterPack：打包内容自检
 *
 * 1. 双架构内核对齐：x64 / arm64 两个 mihomo 都必须进包，中文授权助手必须是通用二进制
 * 2. ad-hoc 签名：arm64 macOS 会拒绝执行未签名二进制
 * 3. geo 数据库齐全，否则 IP-ASN / GEOSITE 规则会在用户机器上静默失效
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const REQUIRED_BINS = {
  'mihomo-x64': ['x86_64'],
  'mihomo-arm64': ['arm64'],
  // v0.9.0 第二内核 sing-box：x64 / arm64 都必须进包，缺一个就拒绝出包
  'sing-box-x64': ['x86_64'],
  'sing-box-arm64': ['arm64'],
  // 中文管理员授权助手：通用二进制，x64/arm64 两个切片都必须齐全
  'iMrocket授权': ['x86_64', 'arm64'],
  // 持久化特权助手（无 Developer ID 方案）：通用二进制，TUN 免密启停 + pf 级断网保护
  'imrocket-helperd': ['x86_64', 'arm64'],
  // v1.1 原生 SwiftUI/AppKit 菜单栏伴侣：通用二进制
  'imrocket-menubar': ['x86_64', 'arm64']
}
const REQUIRED_GEO = ['ASN.mmdb', 'country.mmdb', 'GeoLite2-Country.mmdb', 'geosite.dat', 'singbox/geosite-cn.srs', 'singbox/geoip-cn.srs', 'singbox/geosite-geolocation-!cn.srs']
const ARCH_LABEL = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' }

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return

  const appName = context.packager.appInfo.productFilename
  const resources = path.join(context.appOutDir, `${appName}.app`, 'Contents', 'Resources')
  const binDir = path.join(resources, 'bin')

  // 分架构包只携带本架构内核；universal(4) 必须双架构齐全
  const arch = context.arch
  const expected = {}
  for (const [name, arches] of Object.entries(REQUIRED_BINS)) {
    if (arch === 1 && name.endsWith('-arm64')) continue
    if (arch === 3 && name.endsWith('-x64')) continue
    expected[name] = arches
  }
  for (const [name, arches] of Object.entries(expected)) {
    const file = path.join(binDir, name)
    if (!fs.existsSync(file)) throw new Error(`[afterPack] 缺少随包二进制：${name}（${context.arch}）`)
    fs.chmodSync(file, 0o755)
    const info = execFileSync('/usr/bin/file', ['-b', file], { encoding: 'utf-8' })
    for (const arch of arches) {
      if (!info.includes(arch)) throw new Error(`[afterPack] ${name} 缺少 ${arch} 架构：${info.trim()}`)
    }
  }

  // universal 构建会先分别打 x64 / arm64 两个切片再合并：非本架构的内核也必须在两个切片里
  // 被一致地 ad-hoc 签名，否则合并时同一文件 SHA 不同会触发 lipo 同架构错误。
  for (const name of Object.keys(REQUIRED_BINS)) {
    const file = path.join(binDir, name)
    if (!fs.existsSync(file)) continue
    fs.chmodSync(file, 0o755)
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', file], { stdio: 'ignore' })
  }

  for (const script of ['imrocket', 'imrocket-mcp', 'imrocket-mcp.cjs']) {
    const file = path.join(binDir, script)
    if (!fs.existsSync(file)) throw new Error(`[afterPack] 缺少随包控制脚本：${script}`)
    fs.chmodSync(file, 0o755)
  }

  const geoDir = path.join(resources, 'geo')
  for (const name of REQUIRED_GEO) {
    if (!fs.existsSync(path.join(geoDir, name))) throw new Error(`[afterPack] 缺少 geo 数据：${name}`)
  }

  console.log(`[afterPack] ${ARCH_LABEL[context.arch] || context.arch} 内核与 geo 校验通过`)
}