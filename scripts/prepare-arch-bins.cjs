/**
 * 为 x64 / arm64 分架构打包准备精简的 resources/bin 镜像目录：
 * 每个架构包只带本架构的内核二进制（mihomo / sing-box）与通用授权助手、CLI 脚本；
 * universal 包仍使用完整 resources/bin（双架构内核）。
 */
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const src = path.join(root, 'resources', 'bin')

for (const arch of ['x64', 'arm64']) {
  const dst = path.join(root, 'build', 'bin-' + arch)
  fs.rmSync(dst, { recursive: true, force: true })
  fs.mkdirSync(dst, { recursive: true })
  const files = ['mihomo-' + arch, 'sing-box-' + arch, 'iMrocket授权', 'imrocket-helperd', 'imrocket-menubar', 'imrocket-mcp', 'imrocket-mcp.cjs', 'imrocket']
  for (const name of files) {
    const from = path.join(src, name)
    if (!fs.existsSync(from)) throw new Error('[prepare-arch-bins] 缺少源文件: ' + from)
    const to = path.join(dst, name)
    fs.copyFileSync(from, to)
    fs.chmodSync(to, 0o755)
  }
  console.log('[prepare-arch-bins] ' + arch + ' → ' + dst + '（' + fs.readdirSync(dst).join(', ') + '）')
}
