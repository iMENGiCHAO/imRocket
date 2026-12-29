/**
 * Studio → 原生壳设置同步的分类器（纯函数，无 Electron 依赖，供单测）。
 *
 * 背景：Studio 的 settings:set 以前每改一个字段就调用原生 /apply-settings，原生壳无条件 rebuild 配置并热重载内核。
 * 改主题、语言、宽屏布局这类纯显示设置也重建配置，既浪费 CPU/磁盘，也可能让正在进行的连接抖动。
 * 只有真正影响内核配置或运行时行为的字段才返回 true；未知字段一律按 true 处理（宁可多刷新，不能漏生效）。
 */
export const UI_ONLY_SETTINGS_KEYS = [
  'wideLayout',
  'theme',
  'themeTokens',
  'lang',
  'notify',
  'traySpeed',
  'closeToTray',
  'autoClearLogs',
  'sortMode',
  'sortByPing',
  'folders',
  'updateFeedUrl',
  'updateChannel',
  'schemaVersion'
] as const

const UI_ONLY = new Set<string>(UI_ONLY_SETTINGS_KEYS)

export function settingsPatchNeedsNativeReload(patch: Record<string, unknown> | null | undefined): boolean {
  if (!patch || typeof patch !== 'object') return false
  for (const key of Object.keys(patch)) {
    if (!UI_ONLY.has(key)) return true
  }
  return false
}

/** 只有纯 UI 字段变化时，原生壳只需要刷新设置缓存与界面，不需要重建配置/重载内核 */
export function settingsPatchNeedsNativeApply(patch: Record<string, unknown> | null | undefined): boolean {
  if (!patch || typeof patch !== 'object') return false
  return Object.keys(patch).length > 0
}
