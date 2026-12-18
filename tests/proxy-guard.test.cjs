/* 系统代理安全护栏门禁：绝不能抢用户已有代理 / 绝不在内核未就绪时设代理 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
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

console.log('\n== A. 护栏函数存在且行为正确 ==')
const sp = loadBundle('src/main/sysproxy.ts')
test('assertProxySafe 导出', () => {
  ok(typeof sp.assertProxySafe === 'function', '缺 assertProxySafe')
})
test('内核未运行 → 拒绝（抛错，消息说明）', () => {
  let threw = false, msg = ''
  try { sp.assertProxySafe({ coreRunning: false, foreign: null }) }
  catch (e) { threw = true; msg = String(e.message || e) }
  ok(threw, '内核未运行却放行了设代理')
  ok(msg.includes('内核'), '错误消息未说明是内核问题: ' + msg)
})
test('有外来代理 → 拒绝（抛错，消息含端口与服务名）', () => {
  let threw = false, msg = ''
  try { sp.assertProxySafe({ coreRunning: true, foreign: { service: 'Wi-Fi', proto: 'https', server: '127.0.0.1', port: 10808 } }) }
  catch (e) { threw = true; msg = String(e.message || e) }
  ok(threw, '有外来代理却放行了设代理')
  ok(msg.includes('10808'), '错误消息未含冲突端口: ' + msg)
  ok(msg.includes('Wi-Fi'), '错误消息未含冲突服务: ' + msg)
})
test('内核在跑且无冲突 → 放行', () => {
  sp.assertProxySafe({ coreRunning: true, foreign: null })
  pass++; console.log('  PASS 内核在跑且无冲突 → 放行')
})

console.log('\n== B. 所有设代理入口都过护栏 ==')
test('index.ts sysproxy:set 调用 assertProxySafe', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const i = c.indexOf("ipcMain.handle('sysproxy:set'")
  ok(i >= 0, '缺 sysproxy:set')
  const body = c.slice(i, i + 2600)
  ok(/assertProxySafe/.test(body), 'sysproxy:set 未调用 assertProxySafe')
  ok(body.indexOf('assertProxySafe') < body.indexOf('applyProxyAll'), '护栏在 applyProxyAll 之后才调用')
})
test('sysproxy:set 冲突时不再静默继续（不得只记日志）', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const i = c.indexOf("ipcMain.handle('sysproxy:set'")
  const body = c.slice(i, i + 2600)
  const det = body.indexOf('detectForeignProxy')
  const asrt = body.indexOf('assertProxySafe')
  ok(det >= 0 && asrt >= 0, '缺 detectForeignProxy 或 assertProxySafe')
  ok(det < asrt, '应先检测外来代理再过护栏')
})
test('setCoreRunning 开代理前确认内核已就绪', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const i = c.indexOf('async function setCoreRunning')
  ok(i >= 0, '缺 setCoreRunning')
  const body = c.slice(i, i + 2200)
  ok(/assertProxySafe/.test(body), 'setCoreRunning 未过护栏')
})
test('每一个 applyProxyAll 调用点都在护栏之后（无后门）', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const lines = c.split('\n')
  const guards = ['assertProxySafe', 'assertCoreReady', 'safeApplyProxy']
  const bad = []
  lines.forEach((l, i) => {
    if (!/await applyProxyAll\(/.test(l)) return
    const win = lines.slice(Math.max(0, i - 8), i + 1).join('\n')
    if (!guards.some(g => win.includes(g))) bad.push('第 ' + (i + 1) + ' 行')
  })
  ok(bad.length === 0, '未过护栏的 applyProxyAll 调用点: ' + bad.join(', '))
})
test('菜单栏系统代理切换段落确实存在且已拆开', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(c.indexOf('if (s.sysProxyOn) { await restoreServices() } else') < 0, '菜单栏入口仍未拆分')
  ok(/if \(s\.sysProxyOn\) \{\s*\n\s*await restoreServices\(\)/.test(c), '未找到拆开后的菜单栏分支')
})
test('托盘系统代理切换过护栏', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const i = c.indexOf('bindTrayActions(async')
  ok(i >= 0, '缺托盘动作绑定入口')
  const body = c.slice(i, i + 2600)
  ok(/detectForeignProxy/.test(body), '托盘系统代理切换未检测外来代理')
  ok(/assertProxySafe/.test(body), '托盘系统代理切换未过护栏')
  ok(body.indexOf('detectForeignProxy') < body.indexOf('assertProxySafe'), '托盘切换护栏顺序不对')
})
test('快捷键与托盘连接只启停内核，不改系统代理', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const i = c.indexOf("globalShortcut.register('CommandOrControl+Shift+C'")
  ok(i >= 0, '缺全局连接快捷键')
  const body = c.slice(i, i + 360)
  ok(/startKernel\(\)/.test(body) && /stopKernel\(\)/.test(body), '快捷键未切换内核')
  ok(!/applyProxyAll|restoreServices|sysProxyOn/.test(body), '快捷键不应直接改系统代理')
})
test('IPC 暴露的 applyProxy 也过护栏（不能绕过后门）', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const i = c.indexOf('applyProxy: async')
  ok(i >= 0, '缺 applyProxy IPC')
  const body = c.slice(i, i + 200)
  ok(/safeApplyProxy/.test(body), 'applyProxy IPC 绕过了护栏')
})
test('safeApplyProxy 内部含护栏调用', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const i = c.indexOf('async function safeApplyProxy')
  ok(i >= 0, '缺 safeApplyProxy')
  const body = c.slice(i, i + 400)
  ok(/assertProxySafe/.test(body), 'safeApplyProxy 未过护栏')
})

console.log('\n== C. 测试自身不碰真实系统设置 ==')
test('本门禁不含 networksetup 真实调用', () => {
  const c = fs.readFileSync(path.join(base, 'tests/proxy-guard.test.cjs'), 'utf-8')
  ok(!/execSync\(|spawnSync\(|exec\(/.test(c), '门禁不应执行真实系统命令')
})
test('sysproxy 既有测试使用 stub（不碰真实设置）', () => {
  const c = fs.readFileSync(path.join(base, 'tests/sysproxy-state.test.cjs'), 'utf-8')
  ok(c.includes('networksetup-stub'), 'sysproxy 测试未使用 stub')
})

console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
process.exit(0)