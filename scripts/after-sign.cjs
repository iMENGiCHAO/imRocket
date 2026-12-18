/**
 * afterSign：签名兜底 + 公证
 *
 * - 本机没有 Developer ID 证书时：做 ad-hoc 签名，保证 arm64 能启动、codesign 可校验；
 *   同时在日志里明确标注「仅本机可用」，避免把未公证产物当成可分发版本。
 * - 有证书 + 三件套环境变量时：走 Apple 公证并 staple 到 app。
 *
 * 需要的环境变量：
 *   APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID
 * 签名证书可以是钥匙串里的 Developer ID Application，也可以用 CSC_LINK/CSC_KEY_PASSWORD。
 */
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { notarize } = require('@electron/notarize')

function findDeveloperId() {
  try {
    const out = execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf-8' })
    return /Developer ID Application/.test(out)
  } catch {
    return false
  }
}

module.exports = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') return

  const appName = context.packager.appInfo.productFilename
  const appPath = path.join(context.appOutDir, `${appName}.app`)
  const hasDeveloperId = findDeveloperId()

  if (!hasDeveloperId) {
    console.warn('[sign] 未找到 Developer ID 证书 → 执行 ad-hoc 签名（仅本机可运行，不能直接对外分发）')
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' })
  }

  // 无论正式签名还是 ad-hoc，都做一次严格校验，签名坏了当场失败
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], { stdio: 'inherit' })
  console.log('[sign] 签名校验通过')

  const { APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID } = process.env
  if (!APPLE_ID || !APPLE_APP_SPECIFIC_PASSWORD || !APPLE_TEAM_ID) {
    console.warn('[notarize] 未配置 APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID，跳过公证')
    return
  }
  if (!hasDeveloperId) {
    console.warn('[notarize] 当前是 ad-hoc 签名，Apple 不会接受公证；请安装 Developer ID 证书后重跑')
    return
  }

  console.log('[notarize] 提交 Apple 公证…')
  await notarize({
    appPath,
    appleId: APPLE_ID,
    appleIdPassword: APPLE_APP_SPECIFIC_PASSWORD,
    teamId: APPLE_TEAM_ID
  })
  execFileSync('/usr/bin/xcrun', ['stapler', 'staple', appPath], { stdio: 'inherit' })
  console.log('[notarize] 公证完成并已 staple')
}