/* Hosts 自定义解析测试 */
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function test(name, fn) { try { fn(); pass++; console.log('  PASS ' + name) } catch (e) { fail++; console.log('  FAIL ' + name + ' -> ' + e.message) } }
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')
function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const h = loadBundle('src/main/hosts.ts')
test('parseHostLine 解析 IP 形式', () => { const e = h.parseHostLine('example.com = 1.2.3.4'); ok(e && e.domain === 'example.com' && e.ip === '1.2.3.4') })
test('parseHostLine 解析 server: 形式', () => { const e = h.parseHostLine('example.com = server:1.1.1.1'); ok(e && e.server === '1.1.1.1') })
test('parseHostLine 忽略注释与空行', () => { ok(h.parseHostLine('# x') === null); ok(h.parseHostLine('') === null); ok(h.parseHostLine('noequals') === null) })
test('parseHosts 批量解析', () => { ok(h.parseHosts(['a.com = 1.1.1.1', 'b.com = server:2.2.2.2']).length === 2) })
test('toMihomoHosts 转映射并跳过 server 形式', () => { const r = h.toMihomoHosts(h.parseHosts(['a.com = 1.1.1.1', 'b.com = server:2.2.2.2'])); ok(r.hosts['a.com'] === '1.1.1.1'); ok(r.skipped.length === 1) })
test('buildConfig 注入 hosts 到 cfg', () => {
  const sub = fs.readFileSync(path.join(base, 'src/main/subscription.ts'), 'utf-8')
  ok(sub.includes('cfg.hosts = mihomoHosts'), 'buildConfig 未注入 hosts')
  ok(sub.includes('toMihomoHosts'), '未用 toMihomoHosts')
})
test('hosts IPC + preload + env 存在', () => {
  const m = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(m.includes("ipcMain.handle('hosts:get'") && m.includes("ipcMain.handle('hosts:set'"), '缺 hosts IPC')
  ok(fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8').includes('hostsGet'), 'preload 缺 hostsGet')
  ok(fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8').includes('hostsGet'), 'env.d.ts 缺 hostsGet')
})
test('HostsView 已接路由', () => {
  ok(fs.readFileSync(path.join(base, 'src/renderer/src/App.vue'), 'utf-8').includes('HostsView'), 'App.vue 未接 HostsView')
  ok(fs.readFileSync(path.join(base, 'src/renderer/src/views/DataView.vue'), 'utf-8').includes("go('hosts')"), 'DataView 缺 hosts 入口')
})
console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) process.exit(1)
process.exit(0)
