/**
 * afterPack：打包内容自检
 *
 * 1. 双架构内核对齐：x64 / arm64 两个 mihomo 都必须进包，架构不能错
 * 2. ad-hoc 签名：arm64 macOS 会拒绝执行未签名二进制
 * 3. geo 数据库齐全，否则 IP-ASN / GEOSITE 规则会在用户机器上静默失效
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const REQUIRED_BINS = {
  'mihomo-x64': 'x86_64',
  'mihomo-arm64': 'arm64'
}
const REQUIRED_GEO = ['ASN.mmdb', 'country.mmdb', 'geosite.dat']
const ARCH_LABEL = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' }

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return

  const appName = context.packager.appInfo.productFilename
  const resources = path.join(context.appOutDir, `${appName}.app`, 'Contents', 'Resources')
  const binDir = path.join(resources, 'bin')

  for (const [name, arch] of Object.entries(REQUIRED_BINS)) {
    const file = path.join(binDir, name)
    if (!fs.existsSync(file)) throw new Error(`[afterPack] 缺少内核：${name}（${context.arch}）`)
    fs.chmodSync(file, 0o755)
    const info = execFileSync('/usr/bin/file', ['-b', file], { encoding: 'utf-8' })
    if (!info.includes(arch)) throw new Error(`[afterPack] ${name} 架构不符：${info.trim()}`)
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', file], { stdio: 'ignore' })
  }

  const geoDir = path.join(resources, 'geo')
  for (const name of REQUIRED_GEO) {
    if (!fs.existsSync(path.join(geoDir, name))) throw new Error(`[afterPack] 缺少 geo 数据：${name}`)
  }

  console.log(`[afterPack] ${ARCH_LABEL[context.arch] || context.arch} 内核与 geo 校验通过`)
}