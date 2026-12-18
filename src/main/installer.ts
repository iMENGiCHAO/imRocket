/**
 * macOS 应用安装（DMG → /Applications）
 *
 * 为什么自己写而不用现成库：
 * 这一步的坑全在系统细节上 —— hdiutil 的 plist 输出格式、DMG 里的 .app 名字带空格与中文、
 * /Applications 需要提权、以及**必须把用户电脑上正在跑的旧版本先挪走再放新的**（否则会失败）。
 * 自己实现能把这些坑显式写出来、可单测、可在失败时回滚。
 *
 * 安全边界：提权走系统原生 osascript 弹窗，**密码由用户本人输入**，程序不代输、不存储。
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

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
  try {
    execFileSync('/usr/bin/hdiutil', ['detach', mountPoint], { encoding: 'utf-8', stdio: 'ignore' })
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
  const preferred = apps.find(e => /梦火箭|imrocket|小火箭|shadowrocket|rocket/i.test(e))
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
 * 提权方式：osascript 的 `with administrator privileges` —— 弹系统原生密码框，
 * 用户本人输入；程序既不代输也不落盘任何凭据。
 *
 * 替换策略：先把旧版本改名为 .old-<时间戳>（同目录，原子改名，不丢数据），
 * 再把新版本复制到位；复制失败就把旧的改回来 —— **绝不留下装了一半的现场**。
 */
export function installAppFromDmg(dmgPath: string, targetDir = '/Applications', productName = '梦火箭.app'): InstallResult {
  let mounted: MountedDmg | null = null
  try {
    mounted = mountDmg(dmgPath)
    const appPath = findAppIn(mounted.mountPoint)
    if (!appPath) return { ok: false, reason: 'DMG 里没有 .app', mountedPath: mounted.mountPoint }
    const targetPath = path.join(targetDir, productName)
    const backupPath = targetPath + '.old-' + Date.now()
    const script = [
      'set -e',
      'if [ -e ' + shellQuote(targetPath) + ' ]; then mv ' + shellQuote(targetPath) + ' ' + shellQuote(backupPath) + '; fi',
      'ditto ' + shellQuote(appPath) + ' ' + shellQuote(targetPath) + ' || { if [ -e ' + shellQuote(backupPath) + ' ]; then mv ' + shellQuote(backupPath) + ' ' + shellQuote(targetPath) + '; fi; exit 1; }',
      'rm -rf ' + shellQuote(backupPath)
    ].join('; ')
    execFileSync('/usr/bin/osascript', ['-e', 'do shell script ' + JSON.stringify(script) + ' with administrator privileges'], { encoding: 'utf-8' })
    return { ok: true, mountedPath: mounted.mountPoint, appPath, targetPath }
  } catch (e: any) {
    return { ok: false, reason: String(e?.message || e) }
  } finally {
    if (mounted) { try { detachDmg(mounted.mountPoint) } catch { /* ignore */ } }
  }
}
