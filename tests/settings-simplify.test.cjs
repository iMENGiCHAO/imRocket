/* 设置页精简门禁：单一入口、无重复开关、默认折叠高级项、无死代码 */
const fs = require('node:fs')
const path = require('node:path')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; failures.push(n + ': ' + e.message); console.log('  FAIL ' + n + ' -> ' + e.message) } }
const sv = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')
const count = (re) => (sv.match(re) || []).length

test('系统代理共享只有一个开关入口', () => {
  ok(count(/aria-label="代理共享开关"/g) === 1, '代理共享开关数量应为 1')
  ok(!sv.includes('aria-label="允许局域网连接"'), '重复的「允许局域网连接」开关未清理')
})
test('配置文件入口只保留一个；开源许可只保留一个', () => {
  ok(count(/@click="openConfigDir\(\)"/g) === 1, 'openConfigDir 入口应只有一个')
  ok(count(/aria-label="开源许可"/g) === 1, '开源许可入口应只有一个')
  ok(count(/class="section-header">关于</g) === 1, '「关于」分段应只有一个')
  ok(!sv.includes('<div class="section-header">更新</div>'), '错位的「更新」分段未清理')
})
test('智能选速设置不在设置页重复出现（统一在全局路由）', () => {
  ok(!sv.includes('toggleSmartPick') && !sv.includes('aria-label="智能选速开关"'), '设置页不应再有重复的智能选速开关')
  const route = fs.readFileSync(path.join(base, 'src/renderer/src/views/RouteView.vue'), 'utf-8')
  ok(route.includes('aria-label="简单模式开关"') && route.includes('simpleMode'), '全局路由应保留唯一入口')
})
test('高级设置默认折叠，首屏常用项直接可见', () => {
  ok(sv.includes('<details class="section settings-fold-card">') && !/<details class="section settings-fold-card"[^>]*\bopen\b/.test(sv), '高级设置应为默认折叠 details')
  ok(sv.includes('<summary class="settings-fold-summary">高级设置</summary>'), '缺高级设置折叠标题')
  const main = sv.slice(sv.indexOf('<template>'), sv.indexOf('高级设置'))
  ok(main.includes('系统代理') && main.includes('TUN 模式') && main.includes('软件更新'), '常用项应在高级折叠之前')
})
test('检测代理弹层控制器端口跟随实际设置', () => {
  ok(sv.includes('控制器 127.0.0.1:{{ S.settings?.controllerPort || 9090 }}'), '控制器地址仍硬编码 9090')
})
const i18n = fs.readFileSync(path.join(base, 'src/renderer/src/i18n-dict.ts'), 'utf-8')
test('新增文案已有英文词条', () => {
  for (const k of ['高级设置', '更新源与回滚', '控制器']) ok(i18n.includes(`"${k}":`), '缺英文词条: ' + k)
})
console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log(failures.join('\n')); process.exit(1) }
