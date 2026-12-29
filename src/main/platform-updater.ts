/**
 * Windows / Linux 应用内更新安装（macOS 见 installer.ts 的 DMG 流程）
 *
 * - Windows：下载 portable zip，退出旧进程后由 PowerShell 脚本覆盖应用目录并重新拉起（NSIS 安装目录与 zip 目录结构一致）
 * - Linux：运行 AppImage 时原子替换文件并重启；deb / tar.gz 运行态不强行改系统目录，明确提示手动下载安装包
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

export interface PlatformInstallResult {
  ok: boolean
  reason?: string
  targetPath?: string
  /** 是否由外部脚本负责在旧进程退出后重新启动（Windows） */
  relaunchByHelper?: boolean
}

/** 生成 Windows 更新辅助脚本内容（独立导出便于测试） */
export function buildWindowsUpdateScript(): string {
  return [
    'param([int]$AppPid,[string]$Zip,[string]$AppDir,[string]$Exe)',
    '$ErrorActionPreference = "Stop"',
    'try {',
    '  $p = Get-Process -Id $AppPid -ErrorAction SilentlyContinue',
    '  if ($p) { [void]$p.WaitForExit(30000) }',
    '} catch {}',
    'Start-Sleep -Milliseconds 1200',
    '$ErrorActionPreference = "Stop"',
    'Expand-Archive -LiteralPath $Zip -DestinationPath $AppDir -Force',
    'Start-Process -FilePath $Exe -WorkingDirectory $AppDir',
    'Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue',
  ].join('\r\n')
}

/** 校验 Windows 更新包：必须是 zip 且文件存在 */
export function validateWindowsUpdateFile(zipPath: string): { ok: boolean; reason?: string } {
  if (!fs.existsSync(zipPath)) return { ok: false, reason: '更新包不存在，请先下载' }
  if (!/\.zip$/i.test(zipPath)) return { ok: false, reason: 'Windows 更新包格式不正确（需要 .zip 便携包）' }
  try {
    const st = fs.statSync(zipPath)
    if (!st.isFile() || st.size < 1024) return { ok: false, reason: 'Windows 更新包不完整' }
    const fd = fs.openSync(zipPath, 'r')
    const buf = Buffer.alloc(4)
    try { fs.readSync(fd, buf, 0, 4, 0) } finally { fs.closeSync(fd) }
    if (buf[0] !== 0x50 || buf[1] !== 0x4b) return { ok: false, reason: 'Windows 更新包不是有效 zip 文件' }
  } catch (e: any) {
    return { ok: false, reason: '读取更新包失败：' + String(e?.message || e) }
  }
  return { ok: true }
}

/** Windows：写入 PowerShell 辅助脚本并脱离主进程启动，待旧进程退出后覆盖安装并重启 */
export function launchWindowsZipUpdate(opts: { zipPath: string; appDir: string; execPath: string; scriptPath: string; pid?: number }): PlatformInstallResult {
  const check = validateWindowsUpdateFile(opts.zipPath)
  if (!check.ok) return check
  if (!fs.existsSync(opts.execPath)) return { ok: false, reason: '找不到当前应用可执行文件，无法自动重启' }
  if (!fs.existsSync(opts.appDir)) return { ok: false, reason: '找不到当前应用安装目录，无法覆盖更新' }
  try {
    fs.writeFileSync(opts.scriptPath, '\ufeff' + buildWindowsUpdateScript(), 'utf-8')
    const args = [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', opts.scriptPath,
      '-AppPid', String(opts.pid ?? process.pid),
      '-Zip', opts.zipPath,
      '-AppDir', opts.appDir,
      '-Exe', opts.execPath,
    ]
    const child = spawn('powershell.exe', args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      cwd: path.dirname(opts.scriptPath),
    })
    child.unref()
    return { ok: true, relaunchByHelper: true }
  } catch (e: any) {
    return { ok: false, reason: '启动更新脚本失败：' + String(e?.message || e) }
  }
}

/** Linux：仅当当前进程以 AppImage 运行（存在 APPIMAGE 环境变量）时原位替换并重启 */
export function installLinuxAppImageUpdate(newFile: string, appImagePath: string): PlatformInstallResult {
  if (!fs.existsSync(newFile)) return { ok: false, reason: '更新包不存在，请先下载' }
  if (!/\.appimage$/i.test(newFile) && !/\.appimage$/i.test(appImagePath)) {
    return { ok: false, reason: 'Linux 自动更新需要 AppImage 包；debian 包或解压版请从 Releases 下载新版本安装' }
  }
  const current = String(appImagePath || '').trim()
  if (!current || !fs.existsSync(current)) {
    return { ok: false, reason: '当前不是以 AppImage 方式运行，无法原位更新；请从 Releases 下载新版本手动安装（可选 AppImage / deb / tar.gz）' }
  }
  try {
    const st = fs.statSync(newFile)
    if (!st.isFile() || st.size < 1024) return { ok: false, reason: '更新包不完整' }
    const fd = fs.openSync(newFile, 'r')
    const magic = Buffer.alloc(4)
    try { fs.readSync(fd, magic, 0, 4, 0) } finally { fs.closeSync(fd) }
    if (!(magic[0] === 0x7f && magic[1] === 0x45 && magic[2] === 0x4c && magic[3] === 0x46)) {
      return { ok: false, reason: '更新包不是有效的 AppImage（缺少 ELF 文件头）' }
    }
    const dir = path.dirname(current)
    const base = path.basename(current)
    const staged = path.join(dir, '.' + base + '.new')
    const backup = path.join(dir, '.' + base + '.bak')
    fs.copyFileSync(newFile, staged)
    fs.chmodSync(staged, 0o755)
    try { if (fs.existsSync(backup)) fs.unlinkSync(backup) } catch { /* ignore */ }
    fs.renameSync(current, backup)
    try {
      fs.renameSync(staged, current)
    } catch (e) {
      try { fs.renameSync(backup, current) } catch { /* 尽力恢复 */ }
      try { fs.unlinkSync(staged) } catch { /* ignore */ }
      throw e
    }
    fs.chmodSync(current, 0o755)
    // 旧进程退出后再启动新 AppImage（由退出流程或主进程定时器触发）
    setTimeout(() => {
      try {
        const child = spawn(current, [], { detached: true, stdio: 'ignore' })
        child.unref()
      } catch { /* ignore */ }
    }, 600)
    return { ok: true, targetPath: current }
  } catch (e: any) {
    return { ok: false, reason: '替换 AppImage 失败：' + String(e?.message || e) }
  }
}