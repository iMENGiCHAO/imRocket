/**
 * Windows / Linux 平台包 afterPack 自检：
 * 内核文件存在、体积正常、文件头与目标平台匹配（PE MZ / ELF）、worker/geo/许可齐全。
 */
const fs = require('node:fs')
const path = require('node:path')

const REQUIRED_GEO = ['ASN.mmdb', 'country.mmdb', 'GeoLite2-Country.mmdb', 'geosite.dat', 'singbox/geosite-cn.srs', 'singbox/geoip-cn.srs', 'singbox/geosite-geolocation-!cn.srs']

module.exports = async function afterPackPlatform(context) {
  const platform = context.electronPlatformName
  if (platform !== 'win32' && platform !== 'linux') return
  const resources = path.join(context.appOutDir, 'resources')
  const binDir = path.join(resources, 'bin')
  const ext = platform === 'win32' ? '.exe' : ''
  const expectMagic = platform === 'win32' ? Buffer.from('MZ') : Buffer.from([0x7f, 0x45, 0x4c, 0x46])

  for (const name of ['mihomo-x64' + ext, 'sing-box-x64' + ext]) {
    const file = path.join(binDir, name)
    if (!fs.existsSync(file)) throw new Error(`[afterPack] 缺少内核：${name}`)
    const size = fs.statSync(file).size
    if (size < 10 * 1024 * 1024) throw new Error(`[afterPack] ${name} 体积异常：${size}`)
    const fd = fs.openSync(file, 'r')
    const head = Buffer.alloc(4)
    fs.readSync(fd, head, 0, 4, 0)
    fs.closeSync(fd)
    if (!head.subarray(0, expectMagic.length).equals(expectMagic)) {
      throw new Error(`[afterPack] ${name} 文件头与 ${platform} 平台不匹配: ${head.toString('hex')}`)
    }
    if (platform !== 'win32') fs.chmodSync(file, 0o755)
  }

  if (platform === 'win32') {
    const wintun = path.join(binDir, 'wintun.dll')
    if (!fs.existsSync(wintun) || fs.statSync(wintun).size < 100 * 1024) throw new Error('[afterPack] 缺少 Windows TUN 依赖：wintun.dll')
  }

  for (const name of ['imrocket-worker.cjs', 'imrocket-worker-preload.cjs', 'imrocket-mcp.cjs']) {
    const f = path.join(binDir, name)
    if (!fs.existsSync(f) || fs.statSync(f).size < 500) throw new Error(`[afterPack] 缺少或损坏资源：${name}`)
  }

  for (const name of REQUIRED_GEO) {
    const f = path.join(resources, 'geo', name)
    if (!fs.existsSync(f) || fs.statSync(f).size < 100) throw new Error(`[afterPack] 缺少 geo 数据：${name}`)
  }
  for (const name of ['THIRD-PARTY-NOTICES.md', 'LICENSE']) {
    const f = path.join(resources, 'licenses', name)
    if (!fs.existsSync(f) || fs.statSync(f).size < 100) throw new Error(`[afterPack] 缺少许可文件：${name}`)
  }
  for (const name of platform === 'win32' ? ['icon.png', 'icon.ico'] : ['icon.png']) {
    const icon = path.join(resources, name)
    if (!fs.existsSync(icon)) throw new Error(`[afterPack] 缺少 ${name}`)
  }

  console.log(`[afterPack] ${platform} / ${context.arch} 资源校验通过：内核文件头、worker、geo、许可齐全`)
}