#!/usr/bin/env node
/* 完整备份/恢复：结构校验、危险运行态归一化、导出/导入接线与界面入口 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-backup-'))
const out = path.join(tmp, 'backup.cjs')
esbuild.buildSync({
  entryPoints: [path.join(base, 'src/main/backup.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: out
})
const m = require(out)

let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (a !== b) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }

function sample(overrides = {}) {
  return m.createBackupPayload({
    appVersion: '0.2.2',
    exportedAt: '2026-12-21T10:00:00.000Z',
    settings: {
      mixedPort: 7897,
      sysProxyOn: true,
      sysProxyMode: 'auto',
      tun: { enable: true, stack: 'system' },
      mitm: { enable: true, port: 7898 },
      customRules: ['DOMAIN,example.com,PROXY', 'MATCH,DIRECT'],
      modules: [{ id: 'm1' }],
      scripts: [{ id: 's1' }],
      updateFeedUrl: 'https://evil.example/feed',
      themeTokens: { old: 1 }
    },
    subscriptions: [{ id: 'sub-1', name: '机场', url: 'https://sub.example/x', content: 'ss://abc', nodeCount: 2 }],
    profiles: { activeId: 'default', profiles: [{ id: 'default', name: '默认配置', content: '{}' }] },
    ...overrides
  })
}

console.log('\n== 1. 备份创建 ==')
test('创建标准备份头、数据与默认时间', () => {
  const p = m.createBackupPayload({ appVersion: '0.2.2', settings: { a: 1 }, subscriptions: [] })
  eq(p.format, 'imrocket-backup')
  eq(p.version, 1)
  eq(p.appVersion, '0.2.2')
  ok(!!Date.parse(p.exportedAt), 'exportedAt 应为有效时间')
  eq(p.data.settings.a, 1)
  eq(p.data.subscriptions.length, 0)
  ok(!('profiles' in p.data), '未传 profiles 时不应写空字段')
})
test('完整备份校验通过并统计摘要', () => {
  const r = m.validateBackupPayload(sample())
  ok(r.ok, r.error)
  eq(r.summary.subscriptions, 1)
  eq(r.summary.profiles, 1)
  eq(r.summary.customRules, 2)
  eq(r.summary.moduleCount, 1)
  eq(r.summary.scriptCount, 1)
  eq(r.summary.tunWasEnabled, true)
  eq(r.summary.mitmWasEnabled, true)
  eq(r.payload.appVersion, '0.2.2')
})

console.log('\n== 2. 非法备份拒绝 ==')
for (const [label, bad, needle] of [
  ['非对象', null, 'JSON 对象'],
  ['数组', [], 'JSON 对象'],
  ['format 不匹配', { format: 'other', version: 1, data: {} }, 'format'],
  ['版本号为 0', { format: 'imrocket-backup', version: 0, data: {} }, '版本无效'],
  ['未来版本', { format: 'imrocket-backup', version: 99, data: {} }, '更新版本'],
  ['缺 data', { format: 'imrocket-backup', version: 1 }, 'data'],
  ['缺设置', { format: 'imrocket-backup', version: 1, data: { subscriptions: [] } }, '设置数据'],
  ['缺订阅数组', { format: 'imrocket-backup', version: 1, data: { settings: {} } }, '订阅数据'],
  ['订阅条目缺 id', { format: 'imrocket-backup', version: 1, data: { settings: {}, subscriptions: [{ name: 'x' }] } }, '缺少 id'],
  ['订阅条目缺名称', { format: 'imrocket-backup', version: 1, data: { settings: {}, subscriptions: [{ id: 'a' }] } }, '缺少名称'],
  ['订阅内容类型错误', { format: 'imrocket-backup', version: 1, data: { settings: {}, subscriptions: [{ id: 'a', name: 'x', content: 123 }] } }, '订阅内容'],
  ['配置文件结构错误', { format: 'imrocket-backup', version: 1, data: { settings: {}, subscriptions: [], profiles: { profiles: 'x' } } }, '配置文件'],
  ['配置条目缺字段', { format: 'imrocket-backup', version: 1, data: { settings: {}, subscriptions: [], profiles: { profiles: [{ id: 'a' }] } } }, '配置文件条目']
]) {
  test(label + '被拒绝', () => {
    const r = m.validateBackupPayload(bad)
    ok(!r.ok, '应拒绝')
    ok(String(r.error).includes(needle), '错误信息应包含 "' + needle + '"，实际: ' + r.error)
  })
}
test('超大订阅列表被拒绝', () => {
  const subs = Array.from({ length: 1001 }, (_, i) => ({ id: 's' + i, name: 'n' }))
  const r = m.validateBackupPayload({ format: 'imrocket-backup', version: 1, data: { settings: {}, subscriptions: subs } })
  ok(!r.ok && r.error.includes('数量异常'))
})

console.log('\n== 3. 恢复前安全归一化 ==')
test('关闭 TUN / MITM / sysProxyOn，保留路由模式与普通设置', () => {
  const raw = sample().data.settings
  const s = m.sanitizeRestoredSettings(raw)
  eq(s.sysProxyOn, false)
  eq(s.sysProxyMode, 'auto')
  eq(s.tun.enable, false)
  eq(s.tun.stack, 'system', '用户原有 TUN 栈偏好可保留')
  eq(s.mitm.enable, false)
  eq(s.mixedPort, 7897)
  eq(s.customRules.length, 2)
  eq(raw.tun.enable, true, '不应修改传入对象')
})
test('删除可疑更新源与旧版主题字段', () => {
  const s = m.sanitizeRestoredSettings(sample().data.settings)
  ok(!('updateFeedUrl' in s), 'updateFeedUrl 应移除')
  ok(!('themeTokens' in s), 'themeTokens 应移除')
})
test('恢复备份时清洗规则集：丢弃缓存摘要元数据并过滤非法名称/地址', () => {
  const s = m.sanitizeRestoredSettings({
    ruleProviders: [
      { id: 'ok', name: 'ads', url: 'https://example.com/ads.yaml', behavior: 'domain', interval: 3600, target: 'REJECT', enabled: true, sha256: 'a'.repeat(64), etag: '"v1"', bytes: 123, entries: 9, updatedAt: '2026-12-21T00:00:00.000Z', lastAttemptAt: '2026-12-21T00:00:00.000Z', lastError: 'x', failCount: 2 },
      { id: 'bad', name: '../evil', url: 'https://example.com/e.yaml', behavior: 'classical', interval: 86400, target: 'PROXY', enabled: true },
      { id: 'badurl', name: 'ok2', url: 'file:///etc/passwd' },
      { id: 'badbeh', name: 'ok3', url: 'http://example.com/a.yaml', behavior: 'evil', interval: -5, target: 'HACK', enabled: false, sha256: 'z' }
    ]
  })
  eq(s.ruleProviders.length, 2)
  eq(s.ruleProviders[0].name, 'ads'); eq(s.ruleProviders[0].behavior, 'domain'); eq(s.ruleProviders[0].interval, 3600)
  for (const k of ['sha256', 'etag', 'lastModified', 'bytes', 'entries', 'updatedAt', 'lastAttemptAt', 'lastError', 'failCount']) ok(!(k in s.ruleProviders[0]), '恢复后不应保留 ' + k)
  eq(s.ruleProviders[1].name, 'ok3'); eq(s.ruleProviders[1].behavior, 'classical'); eq(s.ruleProviders[1].interval, 86400); eq(s.ruleProviders[1].target, 'PROXY'); eq(s.ruleProviders[1].enabled, false)
  ok(!('sha256' in s.ruleProviders[1]), '非法规则集元数据也应清洗')
})
test('非法路由模式回落 auto，非法 TUN 栈回落 mixed', () => {
  const s = m.sanitizeRestoredSettings({ sysProxyMode: 'hack', tun: { enable: true, stack: 'evil' }, mitm: 'broken' })
  eq(s.sysProxyMode, 'auto')
  eq(s.tun.stack, 'mixed')
  eq(s.sysProxyOn, false)
  ok(s.mitm && typeof s.mitm === 'object', '损坏的 mitm 对象应恢复为对象')
})

console.log('\n== 4. 口令加密备份 ==')
test('加密信封结构：format 不变 + encrypted=true + scrypt/AES-256-GCM 安全参数', () => {
  const env = m.encryptBackupPayload(sample(), 'secret123')
  eq(env.format, 'imrocket-backup')
  eq(env.encrypted, true)
  eq(env.kdf.name, 'scrypt'); eq(env.kdf.N, 32768); eq(env.kdf.r, 8); eq(env.kdf.p, 1)
  eq(env.cipher.name, 'aes-256-gcm')
  eq(Buffer.from(env.kdf.salt, 'base64').length, 16)
  eq(Buffer.from(env.cipher.iv, 'base64').length, 12)
  eq(Buffer.from(env.cipher.tag, 'base64').length, 16)
  ok(m.isEncryptedBackup(env), '应识别为加密信封')
  ok(!m.isEncryptedBackup(sample()), '明文备份不应识别为加密信封')
  const text = JSON.stringify(env)
  ok(!text.includes('sub.example') && !text.includes('机场') && !text.includes('customRules'), '密文不得泄露任何明文内容')
})
test('正确口令解密还原原始 payload，随机 salt/iv 每次不同', () => {
  const a = m.encryptBackupPayload(sample(), 'secret123')
  const b = m.encryptBackupPayload(sample(), 'secret123')
  ok(a.kdf.salt !== b.kdf.salt && a.cipher.iv !== b.cipher.iv && a.ciphertext !== b.ciphertext, 'salt/iv/密文应随机化')
  const r = m.decryptBackupEnvelope(a, 'secret123')
  ok(r.ok, r.error)
  eq(r.payload.data.settings.mixedPort, 7897)
  eq(r.payload.data.subscriptions[0].name, '机场')
  eq(r.payload.data.customRules, undefined)
  ok(r.payload.data.settings.customRules.length === 2, '还原内容应完整')
})
test('口令长度不足或全空格被拒绝', () => {
  for (const pw of ['', '12345', '      ']) {
    let threw = false
    try { m.encryptBackupPayload(sample(), pw) } catch { threw = true }
    ok(threw, '口令 ' + JSON.stringify(pw) + ' 应被拒绝')
  }
})
test('错误口令统一报错 wrongPassword，不泄露细节', () => {
  const env = m.encryptBackupPayload(sample(), 'secret123')
  const r = m.decryptBackupEnvelope(env, 'wrong-pass')
  ok(!r.ok, '错误口令不应解密成功')
  eq(r.wrongPassword, true)
  ok(r.error.includes('口令错误或文件已损坏'), '错误提示应统一: ' + r.error)
  const empty = m.decryptBackupEnvelope(env, '')
  ok(!empty.ok && /请输入备份口令/.test(empty.error), '空口令应提示输入口令')
})
test('篡改密文/GCM 标签/信封头部元数据均被拒绝', () => {
  const env = m.encryptBackupPayload(sample(), 'secret123')
  const t = JSON.parse(JSON.stringify(env))
  const ct = Buffer.from(t.ciphertext, 'base64'); ct[0] ^= 1; t.ciphertext = ct.toString('base64')
  let r = m.decryptBackupEnvelope(t, 'secret123'); ok(!r.ok && r.wrongPassword, '密文篡改应被 GCM 拒绝')
  const t2 = JSON.parse(JSON.stringify(env))
  const tag = Buffer.from(t2.cipher.tag, 'base64'); tag[0] ^= 1; t2.cipher.tag = tag.toString('base64')
  r = m.decryptBackupEnvelope(t2, 'secret123'); ok(!r.ok && r.wrongPassword, '认证标签篡改应被拒绝')
  const t3 = JSON.parse(JSON.stringify(env)); t3.appVersion = '9.9.9'
  r = m.decryptBackupEnvelope(t3, 'secret123'); ok(!r.ok && r.wrongPassword, '头部元数据受 AAD 保护，篡改应被拒绝')
  const t4 = JSON.parse(JSON.stringify(env)); t4.kdf.N = 1024
  r = m.decryptBackupEnvelope(t4, 'secret123'); ok(!r.ok && /安全范围/.test(r.error), '危险 KDF 参数应被拒绝')
  const t5 = JSON.parse(JSON.stringify(env)); t5.kdf.N = 100000
  r = m.decryptBackupEnvelope(t5, 'secret123'); ok(!r.ok && /安全范围/.test(r.error), '非 2 的幂 N 应被拒绝')
})
test('validateBackupPayload 拒绝把加密信封当明文导入', () => {
  const env = m.encryptBackupPayload(sample(), 'secret123')
  const r = m.validateBackupPayload(env)
  ok(!r.ok && /口令/.test(r.error), '加密信封应提示需要口令: ' + r.error)
})

console.log('\n== 5. 主进程 / 界面接线 ==')
const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
const pre = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8')
const env = fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8')
const view = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')
test('IPC 导出/导入 handler 与 preload、env 声明一致', () => {
  ok(idx.includes("ipcMain.handle('backup:export'"), '缺 backup:export')
  ok(idx.includes("ipcMain.handle('backup:import'"), '缺 backup:import')
  ok(pre.includes("ipcRenderer.invoke('backup:export'"), 'preload 缺 backupExport')
  ok(pre.includes("ipcRenderer.invoke('backup:import'"), 'preload 缺 backupImport')
  ok(env.includes('backupExport:'), 'env.d.ts 缺 backupExport')
  ok(env.includes('backupImport:'), 'env.d.ts 缺 backupImport')
})
test('导出写 0600 权限，导入先校验、再确认、恢复前留存快照', () => {
  const exp = idx.slice(idx.indexOf("ipcMain.handle('backup:export'"), idx.indexOf("ipcMain.handle('backup:import'"))
  const imp = idx.slice(idx.indexOf("ipcMain.handle('backup:import'"), idx.indexOf("ipcMain.handle('backup:import'") + 7000)
  ok(/mode: 0o600/.test(exp) && /chmodSync\(out, 0o600\)/.test(exp), '导出未限制文件权限')
  ok(/BACKUP_MAX_BYTES/.test(imp), '导入未检查大小上限')
  ok(/needsConfirm: true/.test(imp), '导入缺少摘要确认步骤')
  ok(/backup-before-restore/.test(imp), '恢复前未留存快照')
  ok(/restoreSystemProxy\(\{ keepSnapshot: true \}\)/.test(imp), '恢复前未先还原旧系统代理')
  ok(/sanitizeRestoredSettings/.test(imp), '恢复设置未归一化')
  ok(/stopMitm\(\)/.test(imp), '恢复时未关闭旧 MITM')
  ok(/saveSettings\(normalized\)/.test(imp), '恢复设置未做默认值迁移/归一化')
})
test('IPC 加密导出/口令解锁接线完整', () => {
  const exp = idx.slice(idx.indexOf("ipcMain.handle('backup:export'"), idx.indexOf("ipcMain.handle('backup:import'"))
  const imp = idx.slice(idx.indexOf("ipcMain.handle('backup:import'"), idx.indexOf("ipcMain.handle('backup:import'") + 8000)
  ok(exp.includes('encryptBackupPayload(payload, password)'), '导出未按口令加密')
  ok(exp.includes('encrypted: !!password'), '导出未返回 encrypted 标记')
  ok(exp.includes('BACKUP_MIN_PASSWORD'), '导出未校验口令长度')
  ok(exp.includes('iMrocket加密备份-'), '加密导出默认文件名未区分')
  ok(imp.includes('isEncryptedBackup(raw)'), '导入未识别加密信封')
  ok(imp.includes('needsPassword: true'), '导入加密文件未先要求口令')
  ok(imp.includes('decryptBackupEnvelope(raw, password)'), '导入未调用解密')
  ok(imp.includes('wrongPassword'), '导入未透传口令错误标记')
  ok(/backupImport:.*password\?: string\)/s.test(env) || (env.includes('backupImport:') && env.includes('password?: string')), 'env.d.ts 缺 password 参数')
  ok(pre.includes('backup:import') && pre.includes('backup:export'), 'preload 缺备份 IPC 接线')
})
test('设置页提供备份两个入口 + 可选口令导出/导入解锁弹层', () => {
  ok(view.includes('备份与迁移'), '缺分组标题')
  ok(view.includes('导出完整备份') && view.includes('导入备份恢复'), '缺两个入口')
  ok(view.includes('@click="openBackupExport"'), '导出未走口令弹层')
  ok(view.includes('@click="pickBackupImport"'), '导入未接入口')
  ok(view.includes('@confirm="doImportBackup"'), '导入确认未接处理函数')
  ok(view.includes('backupExportPassword') && view.includes('window.api.backupExport(password ? { password } : undefined)'), '导出未接可选口令')
  ok(view.includes('r?.needsPassword') && view.includes('submitBackupPassword') && view.includes('window.api.backupImport({ path: file, password })'), '导入未接加密解锁流程')
  ok(view.includes("toast(r.encrypted ? '加密备份已恢复' : '备份已恢复')"), '未按加密/明文区分恢复提示')
  ok(view.includes('loadSubs()'), '恢复后未刷新订阅状态')
  ok(view.includes('applyLanguage('), '恢复后未同步备份里的语言')
})

fs.rmSync(tmp, { recursive: true, force: true })
console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }