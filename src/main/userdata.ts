import fs from 'node:fs'
import path from 'node:path'

/** Chromium 缓存/会话类文件，迁移用户数据时跳过（体积大且会与旧进程冲突） */
const SKIP_NAMES = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
  'blob_storage', 'Session Storage', 'Local Storage', 'Shared Dictionary',
  'Network Persistent State', 'Cookies', 'Cookies-journal',
  'Trust Tokens', 'Trust Tokens-journal', 'SharedStorage', 'Preferences',
  'DevToolsActivePort', 'SingletonLock', 'SingletonSocket', 'SingletonCookie'
])

// 旧书面品牌与历史上用过的 userData 目录名；升级到 iMrocket 后新目录为空时按顺序迁入
const LEGACY_DIRS = ['梦火箭', 'xiaohuojian', 'imrocket', '梦小火箭']

function hasUserData(dir: string): boolean {
  try {
    return ['settings.json', 'subscriptions.json', 'profiles.json'].some((f) => fs.existsSync(path.join(dir, f)))
  } catch { return false }
}

/** 只复制目标目录里不存在的文件，避免覆盖新版本已经写入的数据 */
function copyMissing(src: string, dest: string): void {
  let stat: fs.Stats
  try { stat = fs.lstatSync(src) } catch { return }
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true })
    for (const name of fs.readdirSync(src)) {
      if (SKIP_NAMES.has(name)) continue
      copyMissing(path.join(src, name), path.join(dest, name))
    }
    return
  }
  if (!stat.isFile()) return
  if (fs.existsSync(dest)) return
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.copyFileSync(src, dest)
  try { fs.chmodSync(dest, stat.mode & 0o777) } catch { /* 权限保留尽力而为 */ }
}

/**
 * 书面品牌统一为「iMrocket」后，Electron 默认 userData 目录名会跟着 productName 改变。
 * 升级时若新目录还没有用户数据，把旧目录（梦火箭 / xiaohuojian / imrocket / 梦小火箭）里的
 * 设置、订阅、配置、规则集等完整迁入，避免升级后节点和设置“凭空消失”。
 * 返回迁入的旧目录；未迁移返回空字符串。
 */
export function migrateLegacyUserData(opts: { userData: string; appData: string; appName: string }): string {
  const { userData, appData, appName } = opts
  if (appName !== 'iMrocket' && appName !== 'imrocket') return ''
  if (hasUserData(userData)) return ''
  for (const name of LEGACY_DIRS) {
    const legacy = path.join(appData, name)
    if (path.resolve(legacy) === path.resolve(userData)) continue
    if (!hasUserData(legacy)) continue
    try {
      copyMissing(legacy, userData)
      return legacy
    } catch (e) {
      console.error('[userdata] 旧用户数据迁移失败:', e)
    }
  }
  return ''
}