/* 检测代理 + 代理共享（手册 §检测代理 / §代理共享） */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function eq(a, b, m) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; failures.push(n + ': ' + e.message); console.log('  FAIL ' + n + ' -> ' + e.message) } }
const req = createRequire(path.join(base, 'package.json'))
const tsNode = req('typescript')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-detect-'))
fs.writeFileSync(path.join(dir, 'defaults.js'), tsNode.transpileModule(fs.readFileSync(path.join(base, 'src/main/defaults.ts'), 'utf-8'), { compilerOptions: { module: tsNode.ModuleKind.CommonJS, target: tsNode.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)
fs.writeFileSync(path.join(dir, 'detect.js'), tsNode.transpileModule(fs.readFileSync(path.join(base, 'src/main/detect.ts'), 'utf-8'), { compilerOptions: { module: tsNode.ModuleKind.CommonJS, target: tsNode.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)
const detect = require(path.join(dir, 'detect.js'))
test('解析 scutil --proxy：HTTP 开启 + 端口', () => {
  eq(detect.parseScutilProxy('<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 10808\n  HTTPSEnable : 1\n  HTTPSPort : 10808\n}'), { on: true, port: '10808' })
})
test('解析 scutil --proxy：仅 HTTPS 开启', () => {
  eq(detect.parseScutilProxy('HTTPEnable : 0\nHTTPSEnable : 1\nHTTPSPort : 7890'), { on: true, port: '7890' })
})
test('解析 scutil --proxy：仅 SOCKS 开启', () => {
  eq(detect.parseScutilProxy('HTTPEnable : 0\nHTTPSEnable : 0\nSOCKSEnable : 1\nSOCKSPort : 1080'), { on: true, port: '1080' })
})
test('解析 scutil --proxy：全部关闭', () => {
  eq(detect.parseScutilProxy('HTTPEnable : 0\nHTTPSEnable : 0\nSOCKSEnable : 0'), { on: false, port: '' })
})
test('接线：proxy:detect / net:lan + preload/env + SettingsView 检测/共享 UI', () => {
  const main = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(main.includes("ipcMain.handle('proxy:detect'") && main.includes("ipcMain.handle('net:lan'"), 'main 缺 detect/lan IPC')
  ok(main.includes('detectProxy(loadSettings()') && main.includes('os.networkInterfaces()'), 'main 未调用 detectProxy/os.networkInterfaces')
  const pre = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8')
  ok(pre.includes("detectProxy: () => ipcRenderer.invoke('proxy:detect')") && pre.includes("lanAddresses: () => ipcRenderer.invoke('net:lan')"), 'preload 缺 detect/lan')
  const env = fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8')
  ok(env.includes('detectProxy') && env.includes('lanAddresses'), 'env 缺类型')
  const sv = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')
  ok(sv.includes('aria-label="检测代理"') && sv.includes('aria-label="关闭检测代理"') && sv.includes('aria-label="代理共享开关"') && sv.includes('window.api.detectProxy') && sv.includes('window.api.lanAddresses'), 'SettingsView 缺检测/共享接线')
})
try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log(failures.join('\n')); process.exit(1) }
