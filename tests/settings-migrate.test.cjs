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

  // v2 → v3：旧版默认关闭且入口隐蔽的智能选速/自动更新订阅，迁移后默认开启
  const r5 = migrateSettings({ schemaVersion: 2, autoUpdateMin: 0, simpleMode: false, mixedPort: 7897, customRules: ['MATCH,PROXY'] })
  ok(r5.changed === true && r5.from === 2 && r5.to === SETTINGS_SCHEMA_VERSION, 'v2 → v' + SETTINGS_SCHEMA_VERSION)
  ok(r5.settings.autoUpdateMin === 360, 'autoUpdateMin 迁移为 360: ' + r5.settings.autoUpdateMin)
  ok(r5.settings.simpleMode === true, 'simpleMode 迁移为 true')
  ok(r5.settings.mixedPort === 7897 && Array.isArray(r5.settings.customRules) && r5.settings.customRules.length === 1, 'v3 迁移不得丢用户数据')
  // 用户后续主动关闭后，再次加载不得被重复开启（幂等）
  const r6 = migrateSettings({ ...r5.settings, autoUpdateMin: 0, simpleMode: false })
  ok(r6.changed === false && r6.settings.autoUpdateMin === 0 && r6.settings.simpleMode === false, '已升级用户的选择应被尊重')

  // v3 → v4：安全默认，升级后 TUN 先关闭，必须用户显式重新开启
  const r7 = migrateSettings({ schemaVersion: 3, tun: { enable: true, stack: 'mixed' }, mixedPort: 7897 })
  ok(r7.changed === true && r7.from === 3 && r7.to === SETTINGS_SCHEMA_VERSION, 'v3 → v' + SETTINGS_SCHEMA_VERSION)
  ok(r7.settings.tun && r7.settings.tun.enable === false, '升级后 tun.enable 应强制为 false: ' + JSON.stringify(r7.settings.tun))
  ok(r7.settings.tun.stack === 'mixed' && r7.settings.mixedPort === 7897, 'v4 迁移不得丢 TUN 栈/端口设置')
  const r8 = migrateSettings({ ...r7.settings, tun: { enable: true, stack: 'mixed' } })
  ok(r8.changed === false && r8.settings.tun.enable === true, 'v4 用户显式重新开启 TUN 后应被尊重（不再被迁移关闭）')

  // v6 → v7：DNS 查询日志一次性默认开启，用户之后主动关闭必须被尊重
  const r9 = migrateSettings({ schemaVersion: 6, dnsLog: false, mixedPort: 7897, dns: { nameserver: ['https://dns.alidns.com/dns-query'] } })
  ok(r9.changed === true && r9.from === 6 && r9.to === SETTINGS_SCHEMA_VERSION, 'v6 → v' + SETTINGS_SCHEMA_VERSION)
  ok(r9.settings.dnsLog === true, '升级后 dnsLog 默认开启')
  ok(r9.settings.mixedPort === 7897 && r9.settings.dns.nameserver[0] === 'https://dns.alidns.com/dns-query', 'v7 迁移不得丢用户数据')
  const r10 = migrateSettings({ ...r9.settings, dnsLog: false })
  ok(r10.changed === false && r10.settings.dnsLog === false, '用户关闭 DNS 查询记录后不再被重复开启')

  console.log('\nPASS=' + pass + ' FAIL=' + fail)
  process.exit(fail > 0 ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })