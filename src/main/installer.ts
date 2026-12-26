/**
 * macOS 应用安装（DMG → /Applications）
 *
 * 为什么自己写而不用现成库：
 * 这一步的坑全在系统细节上 —— hdiutil 的 plist 输出格式、DMG 里的 .app 名字带空格与中文、
 * /Applications 需要提权、以及**必须把用户电脑上正在跑的旧版本先挪走再放新的**（否则会失败）。
 * 自己实现能把这些坑显式写出来、可单测、可在失败时回滚。
 *
 * 安全边界：提权走系统原生中文授权窗口，**密码由用户本人输入**，程序不代输、不存储。
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { ADMIN_PROMPTS, describeAdminAuthError, runAdminCommandSync } from './admin-auth.ts'

export interface SignatureCheckResult {
  ok: boolean
  teamId?: string
  reason?: string
}

/** 读取 .app 的 Developer ID Team ID；ad-hoc 签名或未签名返回空字符串 */
export function readAppTeamId(appPath: string): string {
  try {
    const r = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', appPath], { encoding: 'utf-8', timeout: 20000 })
    if (r.status !== 0) return ''
    const text = String(r.stdout || '') + '\n' + String(r.stderr || '')
    const m = text.match(/TeamIdentifier=([^\r\n]+)/)
    const id = m ? m[1].trim() : ''
    return id && id !== 'not set' ? id : ''
  } catch { return '' }
}

/**
 * 安装前校验 DMG 内 .app 的代码签名完整性：
 * - 必须通过 `codesign --verify --deep --strict`；
 * - 当前应用本身带 Developer ID Team ID 时，新包必须是同一 Team，防止被替换成他人签名/山寨包；
 * - 本地 ad-hoc 开发包没有 Team ID，只做完整性校验（正式分发应配置 Developer ID 与公证）。
 */
export function verifyAppSignature(appPath: string, expectedTeamId = ''): SignatureCheckResult {
  if (!fs.existsSync(appPath)) return { ok: false, reason: '待安装的应用不存在' }
  try {
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], { encoding: 'utf-8', timeout: 900000, killSignal: 'SIGKILL' })
  } catch (e: any) {
    const detail = String(e?.stderr || e?.message || e || '').trim().split('\n')[0] || '未知错误'
    return { ok: false, reason: '更新包签名校验失败：' + detail.slice(0, 200) }
  }
  const teamId = readAppTeamId(appPath)
  const expected = String(expectedTeamId || '').trim()
  if (expected && teamId !== expected) {
    return { ok: false, reason: '更新包签名团队不匹配（期望 ' + expected + '，实际 ' + (teamId || '无 Team ID') + '），已拒绝安装' }
  }
  return { ok: true, teamId }
}

export interface MountedDmg {
  mountPoint: string
  device: string
}

/** shell 单引号转义（路径里有中文、空格、单引号都不怕） */
export function shellQuote(s: string): string {
  return "'" + String(s).replace(/'/g, "'\\''") + "'"
}

/** 挂载 DMG（只读、不进 Finder 侧边栏）。返回挂载点 */
export function mountDmg(dmgPath: string): MountedDmg {
  if (!fs.existsSync(dmgPath)) throw new Error('DMG 不存在：' + dmgPath)
  const out = execFileSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-plist', dmgPath], { encoding: 'utf-8' })
  // hdiutil 的 plist 用系统 plutil 转 JSON，避免自己写 XML 解析
  const json = execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], {
    input: out, encoding: 'utf-8'
  })
  const parsed = JSON.parse(json)
  const entities: any[] = parsed['system-entities'] || []
  const mountable = entities.find(e => e['potentially-mountable'] && e['mount-point'])
  if (!mountable) throw new Error('DMG 里没有可挂载的卷')
  return { mountPoint: String(mountable['mount-point']), device: String(mountable['dev-entry'] || '') }
}

/** 卸载 DMG */
export function detachDmg(mountPoint: string): boolean {
  // 慢盘/高负载下 hdiutil detach 可能瞬时返回「资源忙」；重试，最后强制卸载，避免 DMG 卷残留
  for (let i = 0; i < 3; i++) {
    try {
      execFileSync('/usr/bin/hdiutil', ['detach', mountPoint], { encoding: 'utf-8', stdio: 'ignore', timeout: 30000, killSignal: 'SIGKILL' })
      return true
    } catch { /* 重试 */ }
  }
  try {
    execFileSync('/usr/bin/hdiutil', ['detach', mountPoint, '-force'], { encoding: 'utf-8', stdio: 'ignore', timeout: 30000, killSignal: 'SIGKILL' })
    return true
  } catch {
    return false
  }
}

/** 在挂载点里找 .app（优先名字里带产品名的） */
export function findAppIn(mountPoint: string): string | null {
  let entries: string[] = []
  try { entries = fs.readdirSync(mountPoint) } catch { return null }
  const apps = entries.filter(e => e.endsWith('.app'))
  if (!apps.length) return null
  const preferred = apps.find(e => /iMrocket|imrocket|小火箭|shadowrocket|rocket/i.test(e))
  return path.join(mountPoint, preferred || apps[0])
}

export interface InstallResult {
  ok: boolean
  reason?: string
  mountedPath?: string
  appPath?: string
  targetPath?: string
}

/**
 * 从 DMG 安装应用到目标目录（默认 /Applications）。
 *
 * 提权方式：随应用分发的中文授权助手 —— 弹系统原生密码框（窗口标题与正文均为中文），
 * 用户本人输入；程序既不代输也不落盘任何凭据。
 *
 * 替换策略：先把旧版本改名为 .old-<时间戳>（同目录，原子改名，不丢数据），
 * 再把新版本复制到位；复制失败就把旧的改回来 —— **绝不留下装了一半的现场**。
 */
export function installAppFromDmg(dmgPath: string, targetDir = '/Applications', productName = 'iMrocket.app', opts?: { rollbackPath?: string; expectedTeamId?: string }): InstallResult {
  let mounted: MountedDmg | null = null
  try {
    mounted = mountDmg(dmgPath)
    const appPath = findAppIn(mounted.mountPoint)
    if (!appPath) return { ok: false, reason: 'DMG 里没有 .app', mountedPath: mounted.mountPoint }
    const sig = verifyAppSignature(appPath, opts?.expectedTeamId)
    if (!sig.ok) return { ok: false, reason: sig.reason || '更新包签名校验失败', mountedPath: mounted.mountPoint, appPath }
    const r = installFromApp(appPath, targetDir, productName, opts)
    return { ...r, mountedPath: mounted.mountPoint, appPath }
  } catch (e: any) {
    return { ok: false, reason: String(e?.message || e) }
  } finally {
    if (mounted) { try { detachDmg(mounted.mountPoint) } catch { /* ignore */ } }
  }
}

/** 从一个已解包的 .app 安装到目标目录（DMG 安装与更新回滚共用） */
export function installFromApp(appPath: string, targetDir = '/Applications', productName = 'iMrocket.app', opts?: { rollbackPath?: string }): InstallResult {
  try {
    if (!fs.existsSync(appPath)) return { ok: false, reason: '待安装的应用不存在：' + appPath }
    const targetPath = path.join(targetDir, productName)
    const backupPath = targetPath + '.old-' + Date.now()
    const parts = ['set -e']
    // 更新回滚能力：安装前把当前版本另存一份到用户目录的 rollback 位置，安装失败/新版本异常时可一键回退
    if (opts && opts.rollbackPath) {
      const rp = opts.rollbackPath
      const tmp = rp + '.tmp'
      parts.push('mkdir -p ' + shellQuote(path.dirname(rp)))
      parts.push('if [ -e ' + shellQuote(targetPath) + ' ]; then ditto ' + shellQuote(targetPath) + ' ' + shellQuote(tmp) + ' && rm -rf ' + shellQuote(rp) + ' && mv ' + shellQuote(tmp) + ' ' + shellQuote(rp) + '; fi')
    }
    parts.push('if [ -e ' + shellQuote(targetPath) + ' ]; then mv ' + shellQuote(targetPath) + ' ' + shellQuote(backupPath) + '; fi')
    parts.push('ditto ' + shellQuote(appPath) + ' ' + shellQuote(targetPath) + ' || { if [ -e ' + shellQuote(backupPath) + ' ]; then mv ' + shellQuote(backupPath) + ' ' + shellQuote(targetPath) + '; fi; exit 1; }')
    parts.push('rm -rf ' + shellQuote(backupPath))
    runAdminCommandSync(parts.join('; '), ADMIN_PROMPTS.install)
    return { ok: true, appPath, targetPath }
  } catch (e: any) {
    return { ok: false, reason: describeAdminAuthError(e?.message || e) }
  }
}

/** 回滚到上一版本：把备份的 .app 重新安装回目标目录（不再覆盖备份本身） */
export function rollbackApp(rollbackPath: string, targetDir = '/Applications', productName = 'iMrocket.app'): InstallResult {
  if (!fs.existsSync(rollbackPath)) return { ok: false, reason: '没有可回滚的上一版本备份' }
  return installFromApp(rollbackPath, targetDir, productName)
}
