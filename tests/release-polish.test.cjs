#!/usr/bin/env node
/* 本轮商用打磨（v0.3/v0.4/v0.5）新增能力的回归测试：
 * 订阅流量头解析、诊断包脱敏、i18n 词条与查表、应用菜单/弹窗接线、更新回滚、
 * 宽屏/语言设置默认值、preload↔env 编译期契约文件存在。
 * 运行: node tests/release-polish.test.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-polish-'))

function compile(file, replace) {
  let text = fs.readFileSync(file, 'utf-8')
  if (replace) text = replace(text)
  const out = path.join(tmp, path.basename(file).replace(/\.ts$/, '') + '.cjs')
  esbuild.buildSync({
    stdin: { contents: text, resolveDir: path.dirname(file), sourcefile: path.basename(file), loader: 'ts' },
    bundle: true, platform: 'node', format: 'cjs', outfile: out, external: ['electron']
  })
  return require(out)
}

function read(rel) { return fs.readFileSync(path.join(base, rel), 'utf-8') }

let pass = 0, fail = 0
const failures = []
const testQueue = []
function test(name, fn) { testQueue.push([name, fn]) }
async function runTests() {
  for (const [name, fn] of testQueue) {
    try { await fn(); pass++; console.log('  PASS ' + name) }
    catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
  }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (a !== b) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }

// ---------- 1. subscription-userinfo 解析 ----------
const subMod = compile(path.join(base, 'src/main/subscription.ts'), (s) =>
  s.replace("import { app } from 'electron'", "const app = { getPath: () => " + JSON.stringify(tmp) + " }"))

console.log('\n== 1. subscription-userinfo 解析 ==')
test('标准四字段解析为整数', () => {
  const u = subMod.parseUserInfo('upload=104857600; download=209715200; total=1073741824; expire=1893456000')
  ok(u, '应返回对象')
  eq(u.upload, 104857600); eq(u.download, 209715200); eq(u.total, 1073741824); eq(u.expire, 1893456000)
})
test('大小写/空格/浮点数容错', () => {
  const u = subMod.parseUserInfo(' Upload = 100.9 ; DOWNLOAD=200.2; total=300')
  eq(u.upload, 100); eq(u.download, 200); eq(u.total, 300); eq(u.expire, 0)
})
test('空值/垃圾内容返回 null', () => {
  eq(subMod.parseUserInfo(''), null)
  eq(subMod.parseUserInfo(null), null)
  eq(subMod.parseUserInfo('hello world'), null)
})
test('负数与非法数字被忽略；仅非法字段也返回 null', () => {
  eq(subMod.parseUserInfo('upload=-5; total=abc'), null)
  const u = subMod.parseUserInfo('upload=-5; total=100')
  eq(u.upload, 0); eq(u.total, 100)
})
test('缺省字段补 0（upload 缺失只保留 total）', () => {
  const u = subMod.parseUserInfo('total=1024; expire=1893456000')
  eq(u.upload, 0); eq(u.download, 0); eq(u.total, 1024); eq(u.expire, 1893456000)
})

// ---------- 2. 诊断包纯函数脱敏 ----------
const diag = compile(path.join(base, 'src/main/diagnostics.ts'))

console.log('\n== 2. 诊断包脱敏 ==')
test('敏感键名（password/token/secret/uuid/private/psk/auth/key）替换为 ***', () => {
  const out = diag.redactDiagnosticValue({
    password: 'p@ss', token: 'abc', apiSecret: 's', uuid: 'u-1', privateKey: 'pk',
    psk: 'x', auth: 'Bearer z', credential: 'cred', normal: '保留'
  })
  for (const k of ['password', 'token', 'apiSecret', 'uuid', 'privateKey', 'psk', 'auth', 'credential']) eq(out[k], '***', k)
  eq(out.normal, '保留')
})
test('空值不写成 ***（保留原样）', () => {
  const out = diag.redactDiagnosticValue({ password: '', token: null, auth: '' })
  eq(out.password, ''); eq(out.token, null); eq(out.auth, '')
})
test('嵌套对象与数组递归脱敏；超深截断', () => {
  const out = diag.redactDiagnosticValue({ tun: { enable: false, password: 'x' }, list: [{ secret: 'y', ok: 1 }] })
  eq(out.tun.enable, false); eq(out.tun.password, '***'); eq(out.list[0].secret, '***'); eq(out.list[0].ok, 1)
  let deep = { a: 1 }
  for (let i = 0; i < 12; i++) deep = { next: deep }
  eq(JSON.stringify(diag.redactDiagnosticValue(deep)).includes('[depth]'), true)
})
test('订阅 URL 去掉 query/hash/userinfo 只留 origin+pathname', () => {
  eq(diag.safeSubscriptionUrl('https://user:pass@sub.example.com:8443/api/v1/sub?token=abc&flag=1#frag'), 'https://sub.example.com:8443/api/v1/sub')
  eq(diag.safeSubscriptionUrl('not a url'), '')
})
test('buildDiagnosticInfo 输出结构 + 订阅摘要 + 日志截断', () => {
  const logs = Array.from({ length: 260 }, (_, i) => 'line-' + i)
  const info = diag.buildDiagnosticInfo({
    version: '0.2.0', electron: '45.8.2', chrome: '142', node: '24', arch: 'arm64', platform: 'darwin', packaged: true,
    core: { running: true, pid: 123, version: 'v1.19.35', exitCode: null },
    settings: { mixedPort: 7897, auth: 'abc', tun: { enable: false, password: 'pw' } },
    subs: [{ id: 's1', name: '机场', url: 'https://x.example/sub?flag=zzz', nodeCount: 3, updatedAt: '2026-12-18', content: 'ss://secret', usage: { total: 100 } }],
    logs, crash: ['Error: boom'], exportedAt: '2026-12-18T00:00:00.000Z'
  })
  eq(info.exportedAt, '2026-12-18T00:00:00.000Z')
  eq(info.app.version, '0.2.0'); eq(info.app.arch, 'arm64')
  eq(info.settings.auth, '***'); eq(info.settings.tun.password, '***'); eq(info.settings.mixedPort, 7897)
  eq(info.subs.length, 1); eq(info.subs[0].url, 'https://x.example/sub'); eq(info.subs[0].usage.total, 100)
  ok(!('content' in info.subs[0]), '订阅不应包含节点内容字段')
  eq(info.logs.length, 200); eq(info.logs[0], 'line-60'); eq(info.logs[199], 'line-259')
  eq(info.crash[0], 'Error: boom')
  ok(!JSON.stringify(info).includes('flag=zzz') && !JSON.stringify(info).includes('ss://secret'), '诊断包不含敏感订阅内容')
})

// ---------- 3. i18n 词条层 ----------
const i18n = compile(path.join(base, 'src/renderer/src/i18n.ts'), (s) =>
  s.replace("import { ref } from 'vue'", "const ref = <T>(v: T) => ({ value: v } as { value: T })"))

console.log('\n== 3. i18n 轻量翻译层 ==')
test('中文模式 t() 原样返回；英文模式命中词典', async () => {
  eq(i18n.t('首页'), '首页')
  await i18n.loadEnglishDict()
  i18n.currentLang.value = 'en'
  eq(i18n.t('首页'), 'Home')
  eq(i18n.t('设置'), 'Settings')
  eq(i18n.t('导出诊断包'), 'Export Diagnostics')
  eq(i18n.t('宽屏布局'), 'Wide Layout')
  eq(i18n.t('未收录的临时文案'), '未收录的临时文案')
  i18n.currentLang.value = 'zh'
})
test('词典无重复 key 且覆盖主要界面词条（>90 条）', () => {
  const src = read('src/renderer/src/i18n-dict.ts')
  const body = src.slice(src.indexOf('export const EN_DICT'))
  const keys = [...body.matchAll(/"((?:[^"\\]|\\.)*)"\s*:/g)].map((m) => JSON.parse('"' + m[1] + '"'))
  const seen = new Set(); const dup = []
  for (const k of keys) { if (seen.has(k)) dup.push(k); seen.add(k) }
  eq(dup.length, 0, '重复 key: ' + dup.join(','))
  ok(seen.size > 90, '词条数量=' + seen.size)
})

// ---------- 4. 宽屏 / 语言设置默认值 ----------
console.log('\n== 4. 设置默认值 ==')
test('store DEFAULTS 含 wideLayout 默认值（桌面宽屏）与 lang:zh', () => {
  const src = read('src/main/store.ts')
  ok(/wideLayout:\s*(true|false)/.test(src), '缺 wideLayout 默认值')
  ok(/lang:\s*'zh'/.test(src), "缺 lang 默认值")
})

// ---------- 5. 应用菜单 / 主进程接线 ----------
console.log('\n== 5. 应用菜单与主进程 IPC ==')
const idxSrc = read('src/main/index.ts')
const menuSrc = read('src/main/app-menu.ts')
const preloadSrc = read('src/preload/index.ts')
test('installAppMenu 在 createWindow 后调用，菜单含搜索/设置/更新/许可动作', () => {
  ok(/installAppMenu\s*\(/.test(idxSrc), '主进程未调用 installAppMenu')
  ok(menuSrc.includes("'evt:menu'") && menuSrc.includes('send(getWin,'), '菜单未通过 evt:menu 发送动作')
  for (const a of ['search', 'settings', 'check-update', 'licenses']) ok(menuSrc.includes("'" + a + "'"), '菜单缺动作 ' + a)
  ok(menuSrc.includes('CommandOrControl+F') && menuSrc.includes('CommandOrControl+,'), '缺常用快捷键')
})
test('新增 IPC：sub:reorder / window:setWide / diag:export / updater:rollback*', () => {
  for (const ch of ["'sub:reorder'", "'window:setWide'", "'diag:export'", "'updater:rollbackInfo'", "'updater:rollback'"]) {
    ok(idxSrc.includes('ipcMain.handle(' + ch), '主进程缺 ' + ch)
  }
  for (const fn of ['reorderSubs', 'setWideWindow', 'diagExport', 'rollbackInfo', 'rollbackUpdate', 'onMenu']) {
    ok(preloadSrc.includes(fn + ':'), 'preload 缺 ' + fn)
  }
})
test('diag:export 使用 buildDiagnosticInfo（脱敏逻辑已抽为可单测模块）', () => {
  ok(idxSrc.includes("from './diagnostics'") && idxSrc.includes('buildDiagnosticInfo('), '未接入 diagnostics 模块')
  ok(!idxSrc.includes('const redact = (obj: any'), '旧内联 redact 未移除')
})
test('env.d.ts 含全部新方法声明，且存在编译期双向契约文件', () => {
  const env = read('src/renderer/src/env.d.ts')
  for (const fn of ['reorderSubs:', 'setWideWindow:', 'diagExport:', 'rollbackInfo:', 'rollbackUpdate:', 'onMenu:']) ok(env.includes(fn), 'env.d.ts 缺 ' + fn)
  const contract = read('src/renderer/src/api-contract.ts')
  ok(contract.includes("from '../../preload/index'") && contract.includes('assertPreloadMatchesWindow') && contract.includes('assertWindowMatchesPreload'), 'api-contract.ts 不完整')
})

// ---------- 6. 更新回滚 installFromApp / rollbackApp ----------
const inst = compile(path.join(base, 'src/main/installer.ts'))
console.log('\n== 6. 更新回滚 ==')
test('rollbackApp 对不存在备份返回失败原因（不执行提权）', () => {
  const r = inst.rollbackApp('/nope/previous.app', '/tmp', 'x.app')
  eq(r.ok, false)
  ok(String(r.reason || '').includes('备份') || String(r.reason || '').includes('不存在'))
})
test('installFromApp 对不存在源返回失败，且安装前备份当前版本到 rollbackPath', () => {
  const r = inst.installFromApp('/nope/new.app', '/tmp', 'x.app', { rollbackPath: '/tmp/previous.app' })
  eq(r.ok, false)
  const src = read('src/main/installer.ts')
  ok(src.includes('opts.rollbackPath') && src.includes("' && ditto '") || src.includes('ditto ') && src.includes('.tmp'), '缺安装前备份到 rollbackPath 的逻辑')
  ok(src.includes('export function rollbackApp'), '缺 rollbackApp 导出')
  ok(src.includes('export function installAppFromDmg'), '缺 installAppFromDmg 导出')
})

// ---------- 7. 弹窗管理器 / 全局搜索 / 规则页收口 源码约束 ----------
console.log('\n== 7. 弹窗与搜索接线 ==')
const modalSrc = read('src/renderer/src/modal.ts')
const appSrc = read('src/renderer/src/App.vue')
test('modal.ts：role=dialog/aria-modal、Esc 关闭、焦点陷阱、还原焦点', () => {
  ok(modalSrc.includes("role', 'dialog'") || modalSrc.includes('role="dialog"') || modalSrc.includes("'role', 'dialog'"), '缺 role=dialog')
  ok(modalSrc.includes('aria-modal'), '缺 aria-modal')
  ok(modalSrc.includes('Escape'), '缺 Esc 处理')
  ok(modalSrc.includes('Tab'), '缺 Tab 焦点陷阱')
  ok(modalSrc.includes('focus'), '缺焦点管理')
  ok(appSrc.includes('installUiLifecycle'), 'App.vue 未安装弹窗生命周期管理')
})
test('全局搜索：⌘F/⌘K 唤起且支持 Esc/方向键/Enter', () => {
  ok((modalSrc.includes('metaKey') || modalSrc.includes('ctrlKey')) && modalSrc.includes("key === 'f'"), '缺 ⌘F 快捷键')
  ok(modalSrc.includes("key === 'k'"), '缺 ⌘K 快捷键')
  ok(modalSrc.includes("['home', 'config', 'data', 'settings']"), '缺 ⌘1-4 切 Tab 快捷键')
  const gs = read('src/renderer/src/components/GlobalSearch.vue')
  ok(gs.includes('ArrowDown') && gs.includes('ArrowUp') && gs.includes('Enter'), '缺搜索键盘导航')
  ok(modalSrc.includes('Escape'), '缺全局 Esc 关闭')
  ok(appSrc.includes('GlobalSearch'), 'App.vue 未挂载 GlobalSearch')
})
test('规则页：站点分流收进 sheet（不再首屏常驻表单），自定义规则支持拖拽', () => {
  const rules = read('src/renderer/src/views/RulesView.vue')
  ok(rules.includes('siteSheetOpen') && rules.includes('site-sheet'), '缺站点分流 sheet')
  ok(/:draggable=/.test(rules) && rules.includes('onRuleDragStart') && rules.includes('onRuleDrop'), '缺规则拖拽')
  const subs = read('src/renderer/src/views/SubsView.vue')
  ok(subs.includes('subscription-userinfo') || subs.includes('usageText('), '订阅页缺流量展示')
  ok(subs.includes('reorderSubs') && subs.includes('draggable="true"'), '订阅页缺拖拽持久化')
  ok(/onMounted\(\(\) => \{[\s\S]{0,80}loadSubs\(\)/.test(subs), '订阅页挂载时应刷新订阅列表')
})
test('性能：视图与全局搜索使用 defineAsyncComponent 懒加载', () => {
  const asyncCount = (appSrc.match(/defineAsyncComponent\(/g) || []).length
  ok(asyncCount >= 17, '懒加载视图/组件数量=' + asyncCount)
  ok(/const HomeView = defineAsyncComponent\(\{ loader: \(\) => import\('\.\/views\/HomeView\.vue'\)/.test(appSrc), 'HomeView 应异步加载并带占位')
  ok(!/import HomeView from '\.\/views\/HomeView\.vue'/.test(appSrc), 'HomeView 不应再同步打进首屏主包')
  ok(/const GlobalSearch = defineAsyncComponent\(/.test(appSrc), 'GlobalSearch 应按需加载')
})
test('E2E 冒烟脚本覆盖新功能并接入 npm run e2e', () => {
  const e2e = read('tests/e2e/smoke.cjs')
  for (const kw of ['subscription-userinfo', 'Escape', '宽屏布局开关', '界面语言', '导出诊断包', 'Meta+f', 'Meta+k', 'site-quick-card', 'reorder', 'draggable']) {
    ok(e2e.includes(kw), 'E2E 缺 ' + kw)
  }
  ok(read('package.json').includes('"e2e"'), 'package.json 缺 e2e script')
})

runTests().then(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
  console.log(`\nPASS=${pass} FAIL=${fail}`)
  if (fail) { console.log('失败明细:\n - ' + failures.join('\n - ')); process.exitCode = 1 }
})