/* TUN 授权体验门禁：中文错误原因 + 弹密码前提示 + 失败回滚 */
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')
let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}

console.log('\n== A. 管理员授权错误 → 中文原因 ==')
const core = loadBundle('src/main/core.ts')
test('describeAdminAuthError 导出且可调用', () => {
  ok(typeof core.describeAdminAuthError === 'function', '缺 describeAdminAuthError')
})
test('用户取消 → 「已取消授权」', () => {
  const m = core.describeAdminAuthError('User canceled. (-128)')
  ok(m.includes('取消'), '未识别用户取消: ' + m)
  ok(!/User canceled/.test(m), '仍透出英文原文: ' + m)
})
test('权限不足 → 给出系统设置指引', () => {
  const m = core.describeAdminAuthError('not allowed to do a shell script')
  ok(m.includes('隐私与安全性') || m.includes('系统设置'), '未给指引: ' + m)
})
test('超时 → 明确说超时', () => {
  const m = core.describeAdminAuthError('User timeout')
  ok(m.includes('超时'), '未识别超时: ' + m)
})
test('未知错误保留原始信息（不吞原因）', () => {
  const m = core.describeAdminAuthError('launchctl: command not found')
  ok(m.includes('launchctl'), '丢失原始信息: ' + m)
})

console.log('\n== B. 开启 TUN 前有授权提示 ==')
test('state.ts toggleTun 开启前提示需要输入 Mac 密码', () => {
  const s = fs.readFileSync(path.join(base, 'src/renderer/src/state.ts'), 'utf-8')
  const i = s.indexOf('export async function toggleTun')
  ok(i >= 0, '缺 toggleTun')
  const body = s.slice(i, i + 900)
  ok(/next/.test(body) && /toast/.test(body), 'toggleTun 未用 toast')
  ok(/密码/.test(body), '开启前未提示密码')
})
test('渲染层提示在 await setTun 之前发出', () => {
  const s = fs.readFileSync(path.join(base, 'src/renderer/src/state.ts'), 'utf-8')
  const i = s.indexOf('export async function toggleTun')
  const body = s.slice(i, i + 900)
  const ti = body.indexOf('toast(')
  const ai = body.indexOf('window.api.setTun')
  ok(ti >= 0 && ai >= 0, '缺 toast 或 setTun')
  ok(ti < ai, '提示晚于 setTun 调用')
})

console.log('\n== C. 失败原因真实透出 ==')
test('core.ts osaRun 失败时用 describeAdminAuthError 包装', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/core.ts'), 'utf-8')
  ok(/osaRun/.test(c), '缺 osaRun')
  ok(/describeAdminAuthError/.test(c), 'osaRun 未使用 describeAdminAuthError')
})
test('index.ts tun:set 失败抛出真实原因', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const i = c.indexOf("ipcMain.handle('tun:set'")
  ok(i >= 0, '缺 tun:set')
  const body = c.slice(i, i + 2200)
  ok(/throw new Error/.test(body), '失败未抛出错误')
  ok(/e\.message/.test(body), '未透出原始原因')
  ok(/s\.tun = prev/.test(body), '失败未回滚 tun 状态')
})

console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
process.exit(0)