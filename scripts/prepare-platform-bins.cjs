/**
 * 为 Windows / Linux 桌面打包准备目标平台内核与通用资源。
 *
 * 只在目标平台 runner 上执行（Windows 用 tar.exe 解 zip，Linux 用 gunzip/tar），
 * 下载后立即在本机执行 `--version` 验证二进制确实能在目标平台/架构运行。
 *
 * 用法: node scripts/prepare-platform-bins.cjs --target win-x64|linux-x64
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const zlib = require('node:zlib')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const MIHOMO_VERSION = 'v1.19.36'
const SINGBOX_VERSION = 'v1.14.12'
const TARGETS = {
  'win-x64': {
    platform: 'win32',
    mihomoUrl: `https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/mihomo-windows-amd64-${MIHOMO_VERSION}.zip`,
    mihomoName: 'mihomo-x64.exe',
    singboxUrl: `https://github.com/SagerNet/sing-box/releases/download/${SINGBOX_VERSION}/sing-box-${SINGBOX_VERSION.slice(1)}-windows-amd64.zip`,
    singboxName: 'sing-box-x64.exe'
  },
  'linux-x64': {
    platform: 'linux',
    mihomoUrl: `https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/mihomo-linux-amd64-${MIHOMO_VERSION}.gz`,
    mihomoName: 'mihomo-x64',
    singboxUrl: `https://github.com/SagerNet/sing-box/releases/download/${SINGBOX_VERSION}/sing-box-${SINGBOX_VERSION.slice(1)}-linux-amd64.tar.gz`,
    singboxName: 'sing-box-x64'
  }
}

function parseTarget() {
  const i = process.argv.indexOf('--target')
  const raw = i >= 0 ? process.argv[i + 1] : (process.argv.find((a) => a.startsWith('--target=')) || '').split('=')[1]
  const t = TARGETS[raw]
  if (!t) throw new Error('用法: node scripts/prepare-platform-bins.cjs --target win-x64|linux-x64')
  if (t.platform !== process.platform) throw new Error(`目标 ${raw} 必须在 ${t.platform} 主机上准备（当前 ${process.platform}）`)
  return { id: raw, ...t }
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function download(url, dest) {
  if (fs.existsSync(dest) && fs.statSync(dest).size > 1024 * 1024) return
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  console.log('[prepare-bins] 下载 ' + url)
  const tmp = dest + '.part'
  try { fs.rmSync(tmp, { force: true }) } catch { /* ignore */ }
  execFileSync('curl', ['-fL', '--retry', '3', '--retry-delay', '3', '--connect-timeout', '20', '-o', tmp, url], { stdio: 'inherit' })
  fs.renameSync(tmp, dest)
}

function walk(dir) {
  const out = []
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) out.push(...walk(p))
    else out.push(p)
  }
  return out
}

function extractArchive(archive, kind, workDir) {
  fs.mkdirSync(workDir, { recursive: true })
  if (kind === 'zip') {
    // Windows 用系统自带 bsdtar（显式绝对路径，避免 Git Bash 的 GNU tar 把 D:\ 当成远程主机）
    if (process.platform === 'win32') {
      const sysTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
      execFileSync(fs.existsSync(sysTar) ? sysTar : 'tar.exe', ['-xf', archive, '-C', workDir], { stdio: 'inherit' })
    } else execFileSync('unzip', ['-q', '-o', archive, '-d', workDir], { stdio: 'inherit' })
  } else if (kind === 'tar.gz') {
    execFileSync('tar', ['-xzf', archive, '-C', workDir], { stdio: 'inherit' })
  }
  return walk(workDir)
}

function verifyBinary(bin, args, label) {
  const out = String(execFileSync(bin, args, { encoding: 'utf-8', timeout: 15000, windowsHide: true }) || '').trim()
  const first = out.split(/\r?\n/)[0] || ''
  console.log(`[prepare-bins] ${label} 可执行校验通过: ${first}`)
  if (!first) throw new Error(label + ' 版本输出为空')
}

function main() {
  const t = parseTarget()
  const outDir = path.join(ROOT, 'build', 'platform-bins', t.id)
  const dlDir = path.join(ROOT, 'build', 'platform-downloads', t.id)
  const workDir = path.join(ROOT, 'build', 'platform-extract', t.id)
  fs.rmSync(outDir, { recursive: true, force: true })
  fs.rmSync(workDir, { recursive: true, force: true })
  fs.mkdirSync(outDir, { recursive: true })
  fs.mkdirSync(dlDir, { recursive: true })

  // 1) mihomo
  const mihomoDl = path.join(dlDir, path.basename(t.mihomoUrl))
  download(t.mihomoUrl, mihomoDl)
  const mihomoOut = path.join(outDir, t.mihomoName)
  if (mihomoDl.endsWith('.gz')) {
    fs.writeFileSync(mihomoOut, zlib.gunzipSync(fs.readFileSync(mihomoDl)))
  } else {
    const files = extractArchive(mihomoDl, 'zip', path.join(workDir, 'mihomo'))
    const hit = files.find((f) => /mihomo.*\.exe$/i.test(path.basename(f)))
    if (!hit) throw new Error('mihomo zip 内未找到 exe')
    fs.copyFileSync(hit, mihomoOut)
  }
  if (process.platform !== 'win32') fs.chmodSync(mihomoOut, 0o755)
  if (fs.statSync(mihomoOut).size < 10 * 1024 * 1024) throw new Error('mihomo 二进制体积异常')
  verifyBinary(mihomoOut, ['-v'], 'mihomo')

  // 2) sing-box
  const sbDl = path.join(dlDir, path.basename(t.singboxUrl))
  download(t.singboxUrl, sbDl)
  const sbOut = path.join(outDir, t.singboxName)
  const sbFiles = extractArchive(sbDl, sbDl.endsWith('.zip') ? 'zip' : 'tar.gz', path.join(workDir, 'singbox'))
  const sbHit = sbFiles.find((f) => /(^|[\\/])sing-box(\.exe)?$/i.test(f))
  if (!sbHit) throw new Error('sing-box 压缩包内未找到可执行文件')
  fs.copyFileSync(sbHit, sbOut)
  if (process.platform !== 'win32') fs.chmodSync(sbOut, 0o755)
  if (fs.statSync(sbOut).size < 10 * 1024 * 1024) throw new Error('sing-box 二进制体积异常')
  verifyBinary(sbOut, ['version'], 'sing-box')

  // 2.5) Windows TUN 依赖 wintun.dll（与内核二进制同目录；macOS/Linux 不需要）
  if (t.platform === 'win32') {
    const wintunSrc = path.join(ROOT, 'resources', 'bin', 'wintun-x64.dll')
    if (!fs.existsSync(wintunSrc) || fs.statSync(wintunSrc).size < 100 * 1024) throw new Error('缺少 Windows TUN 依赖: ' + wintunSrc)
    fs.copyFileSync(wintunSrc, path.join(outDir, 'wintun.dll'))
  }

  // 3) 通用脚本与授权文件（与 macOS 包共用同一份 worker / MCP / 技能说明）
  const common = ['imrocket-worker.cjs', 'imrocket-worker-preload.cjs', 'imrocket-mcp.cjs', 'imrocket-skill.md']
  for (const name of common) {
    const from = path.join(ROOT, 'resources', 'bin', name)
    if (!fs.existsSync(from)) throw new Error('缺少通用资源: ' + from)
    fs.copyFileSync(from, path.join(outDir, name))
  }

  // 4) 平台 MCP 启动器（Electron 二进制作为 Node 运行；没有 Electron 时回退系统 node）
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(outDir, 'imrocket-mcp.cmd'), [
      '@echo off',
      'setlocal',
      'set "DIR=%~dp0"',
      'set "APP=%DIR%..\\..\\iMrocket.exe"',
      'if exist "%APP%" (',
      '  set ELECTRON_RUN_AS_NODE=1',
      '  "%APP%" "%DIR%imrocket-mcp.cjs" %*',
      ') else (',
      '  node "%DIR%imrocket-mcp.cjs" %*',
      ')',
      ''
    ].join('\r\n'))
  } else {
    const launcher = path.join(outDir, 'imrocket-mcp')
    fs.writeFileSync(launcher, [
      '#!/bin/sh',
      '# iMrocket MCP 启动器：打包环境用内置 Electron 作为 Node，缺少时回退系统 node。',
      'DIR="$(cd "$(dirname "$0")" && pwd)"',
      'APP_BIN="$DIR/../../iMrocket"',
      'if [ -x "$APP_BIN" ]; then',
      '  ELECTRON_RUN_AS_NODE=1 exec "$APP_BIN" "$DIR/imrocket-mcp.cjs" "$@"',
      'elif command -v node >/dev/null 2>&1; then',
      '  exec node "$DIR/imrocket-mcp.cjs" "$@"',
      'else',
      '  echo "imrocket-mcp: 找不到 iMrocket 应用或 node 运行环境" >&2',
      '  exit 1',
      'fi',
      ''
    ].join('\n'))
    fs.chmodSync(launcher, 0o755)
  }

  console.log('[prepare-bins] 完成 → ' + outDir)
  for (const name of fs.readdirSync(outDir)) {
    const f = path.join(outDir, name)
    console.log(`  ${name}  ${fs.statSync(f).size} bytes  sha256=${sha256(f).slice(0, 16)}…`)
  }
}

main()