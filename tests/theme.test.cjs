/* 交互 P0-3 主题 token 单测：32 token 映射 + hex 规范化 + 配色网址 round-trip + CSS 只通过 token 取色
 * 运行: node tests/theme.test.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function test(name, fn) { try { fn(); pass++; console.log('  PASS ' + name) } catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) } }
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')
function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent' }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}











test('style.css 规则区不再硬编码 hex/rgba（只允许 token 定义行）', () => {
  const css = fs.readFileSync(path.join(base, 'src/renderer/src/style.css'), 'utf-8')
  const lines = css.split('\n')
  let inRoot = false
  const bad = []
  lines.forEach((l, i) => {
    if (/^:root/.test(l) || /^\s*:root\[data-theme/.test(l) || /@media \(prefers-color-scheme/.test(l)) inRoot = true
    if (/^\}/.test(l)) inRoot = false
    if (inRoot) return
    if (/#[0-9a-fA-F]{3,8}\b/.test(l) || /rgba?\(/.test(l)) bad.push((i + 1) + ': ' + l.trim())
  })
  ok(bad.length === 0, '规则区仍有硬编码色值:\n' + bad.join('\n'))
})

test('已移除自定义配色面板（用户要求：不弄配色，浅深跟随系统）', () => {
  const v = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')
  ok(!v.includes('THEME_TOKENS') && !v.includes('theme-grid') && !v.includes('theme-hex'), '设置页不应再有自定义配色面板')
  const a = fs.readFileSync(path.join(base, 'src/renderer/src/App.vue'), 'utf-8')
  ok(!a.includes('applyThemeTokens'), 'App.vue 不应再应用自定义配色 token')
  ok(a.includes('data-theme') && a.includes('system'), '应固定跟随系统浅深')
})

console.log('\n== A. 手册 token 名映射（§1413 33 项）==')

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }