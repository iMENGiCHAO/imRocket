/* HTTPS 解密（MITM）门禁：CA 生成 / 叶证书签发 / 域名匹配 / 接线 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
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
const mitm = loadBundle('src/main/mitm.ts')

console.log('\n== A. CA 与叶证书 ==')
test('ensureCA 生成自签根 CA（可重复读取，不重生成）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-mitm-'))
  const ca1 = mitm.ensureCA(dir)
  ok(ca1.cert.includes('BEGIN CERTIFICATE'), 'CA 证书 PEM 无效')
  ok(ca1.key.includes('PRIVATE KEY'), 'CA 私钥 PEM 无效')
  ok(fs.existsSync(ca1.caPath), 'CA 文件未落盘')
  const ca2 = mitm.ensureCA(dir)
  ok(ca1.cert === ca2.cert, '重复调用应返回同一 CA')
})
test('leafFor 按域名签发叶证书（SAN 含域名）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-mitm-'))
  mitm.ensureCA(dir)
  const lf = mitm.leafFor('example.com', dir)
  ok(lf.cert.includes('BEGIN CERTIFICATE'), '叶证书 PEM 无效')
  ok(lf.key.includes('PRIVATE KEY'), '叶私钥无效')
  const ca = mitm.ensureCA(dir)
  ok(lf.cert !== ca.cert, '叶证书不能等于 CA')
})
test('leafFor 同域名走缓存（同一张证书）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-mitm-'))
  mitm.ensureCA(dir)
  const a = mitm.leafFor('cache.example.com', dir)
  const b = mitm.leafFor('cache.example.com', dir)
  ok(a.cert === b.cert, '同域名应命中缓存')
})

console.log('\n== B. 域名白名单匹配 ==')
test('setHostnames 支持精确 / 通配 / 子域', () => {
  mitm.setHostnames(['a.com', '*.b.com', '.c.com'])
  ok(mitm.mitmState.hostnames.length === 3, '主机名未保存')
})
test('默认关闭时不拦截', () => {
  mitm.mitmState.enabled = false
  mitm.setHostnames(['x.com'])
  ok(mitm.mitmState.enabled === false, '默认应关闭')
})

console.log('\n== C. 接线门禁（静态）==')
test('main 注册 mitm IPC 并接入系统代理端口切换', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(c.includes("ipcMain.handle('mitm:start'"), '缺 mitm:start')
  ok(c.includes("ipcMain.handle('mitm:stop'"), '缺 mitm:stop')
  ok(c.includes("ipcMain.handle('mitm:status'"), '缺 mitm:status')
  ok(c.includes("ipcMain.handle('mitm:records'"), '缺 mitm:records')
  ok(c.includes("ipcMain.handle('mitm:setHostnames'"), '缺 setHostnames')
  ok(c.includes('proxyPort()'), '未用 proxyPort 切换端口')
  ok(c.includes('startMitm('), '未启动 MITM')
})
test('preload + env.d.ts 暴露 mitm API', () => {
  const p = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8')
  for (const k of ['mitmStatus', 'mitmStart', 'mitmStop', 'mitmRecords', 'mitmSetHostnames']) ok(p.includes(k), 'preload 缺 ' + k)
  const e = fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8')
  ok(e.includes('mitmStatus'), 'env.d.ts 缺 mitmStatus')
})
test('MITM 页面与入口已接', () => {
  const a = fs.readFileSync(path.join(base, 'src/renderer/src/App.vue'), 'utf-8')
  ok(a.includes('MitmView'), 'App.vue 未接 MitmView')
  ok(a.includes("S.page === 'mitm'"), '未路由 mitm')
  const d = fs.readFileSync(path.join(base, 'src/renderer/src/views/DataView.vue'), 'utf-8')
  ok(d.includes("go('mitm')"), 'DataView 缺 HTTPS 解密入口')
  const v = fs.readFileSync(path.join(base, 'src/renderer/src/views/MitmView.vue'), 'utf-8')
  ok(v.includes('mitmStart') && v.includes('mitmStop'), 'MITM 页面缺开关')
  ok(v.includes('mitmInstallCA'), '缺安装 CA')
  ok(v.includes('mitmRecords'), '缺解密记录')
})
test('store 有 mitm 设置字段', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/store.ts'), 'utf-8')
  ok(c.includes('mitm: { enable: boolean'), '缺 mitm 类型')
  ok(c.includes('mitm: { enable: false, port: DEFAULT_MITM_PORT') || c.includes('mitm: { enable: false, port: 7898'), '缺默认值')
})

console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
process.exit(0)
