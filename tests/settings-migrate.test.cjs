// 配置 schema 迁移门禁：升级后旧配置不得丢数据、不得残留废弃字段
const path = require('node:path')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const BASE = path.resolve(__dirname, '..')

let pass = 0, fail = 0
function ok(cond, msg) {
  if (cond) { pass++; console.log('  PASS ' + msg) }
  else { fail++; console.log('  FAIL ' + msg) }
}

async function main() {
  // Node 24 原生剥离 TS 类型，直接 import 真实模块（不复制实现）
  const url = 'file://' + path.join(BASE, 'src/main/settings-migrate.ts')
  const mod = await import(url)
  const { migrateSettings, SETTINGS_SCHEMA_VERSION } = mod

  console.log('== 配置 schema 迁移 ==')
  ok(typeof migrateSettings === 'function', '导出 migrateSettings')
  ok(SETTINGS_SCHEMA_VERSION >= 2, '当前 schema 版本 >= 2')

  const old = { theme: 'dark', themeTokens: { blue: '#ff0000' }, mixedPort: 7897, sysProxyOn: true }
  const r1 = migrateSettings(old)
  ok(r1.changed === true, '旧配置被标记为已变更')
  ok(r1.from === 1 && r1.to === SETTINGS_SCHEMA_VERSION, '版本号 1 → ' + SETTINGS_SCHEMA_VERSION)
  ok(r1.settings.theme === 'system', '主题迁移为 system（跟随系统）')
  ok(r1.settings.themeTokens === undefined, '废弃的 themeTokens 已清除')
  ok(r1.settings.mixedPort === 7897 && r1.settings.sysProxyOn === true, '用户数据未丢失')
  ok(r1.settings.schemaVersion === SETTINGS_SCHEMA_VERSION, '写入新 schemaVersion')

  const r2 = migrateSettings(r1.settings)
  ok(r2.changed === false, '已是当前版本则不重复迁移（幂等）')
  ok(r2.settings.theme === 'system', '幂等后主题不变')

  const r3 = migrateSettings(null)
  ok(r3.settings && typeof r3.settings === 'object', 'null 输入返回安全对象')
  ok(r3.settings.schemaVersion === SETTINGS_SCHEMA_VERSION, 'null 输入也写入 schemaVersion')
  const r4 = migrateSettings([1, 2, 3])
  ok(r4.settings && !Array.isArray(r4.settings), '数组输入被规整为对象')

  console.log('\nPASS=' + pass + ' FAIL=' + fail)
  process.exit(fail > 0 ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })