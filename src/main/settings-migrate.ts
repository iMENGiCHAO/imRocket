// 配置 schema 迁移：应用升级后旧配置必须能安全升级到当前 schema
// 规则：迁移只做「加字段 / 改语义 / 删已废弃字段」，不丢用户数据；迁移前由 atomic-file 备份。

export const SETTINGS_SCHEMA_VERSION = 5

export interface MigrationResult {
  settings: Record<string, any>
  changed: boolean
  from: number
  to: number
}

/** v1 → v2：移除已废弃的自定义配色字段，主题固定跟随系统（用户要求：不弄配色，浅深跟随系统） */
function v1ToV2(s: Record<string, any>): Record<string, any> {
  const next = { ...s }
  delete next.themeTokens
  next.theme = 'system'
  return next
}

/** v2 → v3：默认开启「智能选速」与「订阅自动更新（6 小时）」（旧版本默认关闭且入口隐蔽） */
function v2ToV3(s: Record<string, any>): Record<string, any> {
  const next = { ...s }
  if (!next.autoUpdateMin || !Number.isFinite(Number(next.autoUpdateMin)) || Number(next.autoUpdateMin) < 5) next.autoUpdateMin = 360
  if (next.simpleMode === false || next.simpleMode === undefined) next.simpleMode = true
  return next
}

/** v3 → v4：安全默认 —— 升级后先关闭 TUN，必须由用户显式重新开启（即使旧版本残留 tun.enable=true） */
function v3ToV4(s: Record<string, any>): Record<string, any> {
  const next = { ...s }
  next.tun = { ...(next.tun && typeof next.tun === 'object' ? next.tun : {}), enable: false }
  return next
}

/** v4 → v5：启动即可用 + 关窗口即退出 —— 默认自动配置系统代理；关闭窗口不再隐藏到托盘 */
function v4ToV5(s: Record<string, any>): Record<string, any> {
  const next = { ...s }
  next.closeToTray = false
  // 旧版本默认值是 keep；升级后统一改为 auto（用户显式选择过「清除系统代理」的保留 clear）
  next.sysProxyMode = next.sysProxyMode === 'clear' ? 'clear' : 'auto'
  return next
}

const MIGRATIONS: Record<number, (s: Record<string, any>) => Record<string, any>> = {
  1: v1ToV2,
  2: v2ToV3,
  3: v3ToV4,
  4: v4ToV5,
}

export function migrateSettings(raw: unknown): MigrationResult {
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? { ...(raw as Record<string, any>) } : {}
  const from = typeof src.schemaVersion === 'number' && Number.isFinite(src.schemaVersion) ? src.schemaVersion : 1
  if (from >= SETTINGS_SCHEMA_VERSION) {
    return { settings: src, changed: false, from, to: SETTINGS_SCHEMA_VERSION }
  }
  let cur = src
  for (let v = from; v < SETTINGS_SCHEMA_VERSION; v++) {
    const step = MIGRATIONS[v]
    if (!step) break
    cur = step(cur)
  }
  cur.schemaVersion = SETTINGS_SCHEMA_VERSION
  return { settings: cur, changed: true, from, to: SETTINGS_SCHEMA_VERSION }
}