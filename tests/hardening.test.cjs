/* v0.2 发布硬化门禁：架构 / 安全 / 崩溃兜底 / 许可 / 品牌
 * 运行: node tests/hardening.test.cjs
 * 这些断言锁定 v0.2 的发布阻断项，任何回退都必须让门禁变红。
 */
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const base = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(base, p), 'utf-8')

let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) } catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }

const pkg = JSON.parse(read('package.json'))
const builder = read('electron-builder.yml')
const indexTs = read('src/main/index.ts')
const coreTs = read('src/main/core.ts')
const securityTs = read('src/main/security.ts')
const crashTs = read('src/main/crash.ts')
const html = read('src/renderer/index.html')
const preload = read('src/preload/index.ts')
const rendererMain = read('src/renderer/src/main.ts')

console.log('\n== A. 版本与打包配置 ==')
test('版本号 2.0.x、自定义非商用许可、engines 声明 node>=20', () => {
  ok(pkg.version === '2.0.11', 'version=' + pkg.version)
  ok(pkg.license === 'SEE LICENSE IN LICENSE', 'license=' + pkg.license)
  const licText = fs.readFileSync(path.join(base, 'LICENSE'), 'utf-8')
  ok(/商业/.test(licText) && /书面授权|授权/.test(licText), 'LICENSE 缺少商业使用需授权条款')
  ok(/>=20/.test(String(pkg.engines && pkg.engines.node)), 'engines.node')
})
test('Electron 主版本 >= 40（脱离 EOL 分支）', () => {
  const v = String(pkg.devDependencies.electron || '')
  const major = Number((v.match(/(\d+)/) || [])[1])
  ok(major >= 40, 'electron=' + v)
})
test('builder：appId 品牌化 + universal 双架构 + hardenedRuntime + entitlements', () => {
  ok(/appId:\s*com\.imengichao\.imrocket/.test(builder), 'appId')
  ok(/--universal/.test(String(pkg.scripts && pkg.scripts['dist:universal'])), 'universal 构建脚本缺失')
  ok(fs.existsSync(path.join(base, 'electron-builder.x64.yml')) && fs.existsSync(path.join(base, 'electron-builder.arm64.yml')), '分架构构建配置缺失')
  ok(/hardenedRuntime:\s*true/.test(builder), 'hardenedRuntime')
  ok(/entitlements\.mac\.plist/.test(builder), 'entitlements 未接入')
  ok(fs.existsSync(path.join(base, 'build/entitlements.mac.plist')), 'entitlements 文件缺失')
  ok(/afterPack:\s*scripts\/after-pack\.cjs/.test(builder), 'afterPack 未接入')
  ok(/afterSign:\s*scripts\/after-sign\.cjs/.test(builder), 'afterSign 未接入')
})
test('builder：GPL 文本与第三方声明随包分发', () => {
  ok(/resources\/licenses/.test(builder), 'licenses 目录未打包')
  ok(/THIRD-PARTY-NOTICES\.md/.test(builder), '第三方声明未打包')
  ok(fs.existsSync(path.join(base, 'resources/licenses/GPL-3.0.txt')), 'GPL 文本未被 licenses 目录带上')
})

console.log('\n== B. 双架构内核 ==')
test('x64 与 arm64 内核均存在、可执行、架构正确', () => {
  for (const [arch, expect] of [['x64', 'x86_64'], ['arm64', 'arm64']]) {
    const p = path.join(base, 'resources/bin/mihomo-' + arch)
    ok(fs.existsSync(p), arch + ' 内核缺失')
    const st = fs.statSync(p)
    ok(st.size > 30 * 1024 * 1024, arch + ' 内核体积异常: ' + st.size)
    ok((st.mode & 0o111) !== 0, arch + ' 内核不可执行')
    if (process.platform === 'darwin') {
      const r = spawnSync('file', ['-b', p], { encoding: 'utf-8' })
      ok(String(r.stdout).includes(expect), arch + ' 架构不符: ' + String(r.stdout).trim())
    }
  }
})
test('内核按 process.arch 选择二进制，并保留旧名回退（v0.9.0 起内核名映射在 kernel.ts）', () => {
  const kernelTs = read('src/main/kernel.ts')
  ok(/'mihomo-' \+ a|base \+ '-' \+ a/.test(kernelTs), 'kernel.ts 未按架构拼接内核名')
  ok(/'arm64'/.test(kernelTs) && /'x64'/.test(kernelTs), '架构映射缺失')
  ok(/kernelBinaryNames\(kernel, process\.arch\)/.test(coreTs), 'core.ts 未按 process.arch 调用 kernelBinaryNames')
  ok(/existsSync/.test(coreTs), '未做存在性判断')
})
test('打包后自检会校验 mihomo + sing-box 双内核双架构与 geo 数据', () => {
  const s = read('scripts/after-pack.cjs')
  ok(/mihomo-x64/.test(s) && /mihomo-arm64/.test(s), 'after-pack 未检查 mihomo 双架构')
  ok(/sing-box-x64/.test(s) && /sing-box-arm64/.test(s), 'after-pack 未检查 sing-box 双架构')
  ok(/country\.mmdb/.test(s) && /geosite\.dat/.test(s) && /ASN\.mmdb/.test(s), 'after-pack 未检查 geo')
})
test('签名脚本：无证书时 ad-hoc 兜底，有凭据时公证', () => {
  const s = read('scripts/after-sign.cjs')
  ok(/codesign[\s\S]*--sign[\s\S]*-/.test(s), '缺少 ad-hoc 兜底')
  ok(/notarize/i.test(s), '缺少公证流程')
  ok(/stapler/.test(s), '公证后未装订')
})

console.log('\n== C. 渲染层安全边界 ==')
test('CSP：默认仅 self、禁 object/base/form/frame 注入', () => {
  ok(/Content-Security-Policy/.test(html), '缺少 CSP')
  ok(/default-src 'self'/.test(html), 'default-src 未收紧')
  ok(/object-src 'none'/.test(html) && /base-uri 'none'/.test(html) && /frame-ancestors 'none'/.test(html), '高危指令缺失')
  ok(/script-src 'self'/.test(html), 'script-src 未收紧')
})
test('webPreferences：sandbox 开、webview 关、contextIsolation 开', () => {
  ok(/sandbox:\s*true/.test(indexTs), 'sandbox 未开')
  ok(/webviewTag:\s*false/.test(indexTs), 'webviewTag 未关')
  ok(/contextIsolation:\s*true/.test(indexTs), 'contextIsolation 未开')
  ok(/nodeIntegration:\s*false/.test(indexTs), 'nodeIntegration 未关')
})
test('导航/开窗/webview/权限/下载 全部有拦截', () => {
  ok(/setWindowOpenHandler/.test(securityTs) && /deny/.test(securityTs), '开窗未拦截')
  ok(/will-navigate/.test(securityTs) && /preventDefault/.test(securityTs), '导航未拦截')
  ok(/will-attach-webview/.test(securityTs), 'webview 未拦截')
  ok(/setPermissionRequestHandler/.test(securityTs) && /setPermissionCheckHandler/.test(securityTs), '权限未拦截')
  ok(/will-download/.test(securityTs), '下载未拦截')
  ok(/web-contents-created/.test(indexTs), '未统一挂钩 web-contents-created')
})
test('外链只走系统浏览器，且限制协议', () => {
  ok(/openExternalSafely/.test(indexTs) || /shell\.openExternal/.test(securityTs), '外链通道缺失')
  ok(/https?:|mailto:/.test(securityTs), '未限制外链协议')
})

console.log('\n== D. 崩溃兜底 ==')
test('crash.ts：落盘、轮转、三类异常全兜住', () => {
  ok(/crash\.log/.test(crashTs), '未写崩溃日志')
  ok(/maxBytes|2 \* 1024 \* 1024/.test(crashTs), '未做日志轮转')
  ok(/uncaughtException/.test(crashTs), '未兜 uncaughtException')
  ok(/unhandledRejection/.test(crashTs), '未兜 unhandledRejection')
  ok(/render-process-gone/.test(crashTs), '未兜渲染进程崩溃')
  ok(/child-process-gone/.test(crashTs), '未兜子进程崩溃')
})
test('渲染层：Vue / window / unhandledrejection 都回传主进程', () => {
  ok(/app\.config\.errorHandler/.test(rendererMain), 'Vue errorHandler 缺失')
  ok(/addEventListener\('error'/.test(rendererMain), 'window error 缺失')
  ok(/addEventListener\('unhandledrejection'/.test(rendererMain), 'unhandledrejection 缺失')
  ok(/reportError/.test(rendererMain), '未回传主进程')
})
test('主进程注册 diag:reportError / diag:crashLog，且启动即装钩子', () => {
  ok(/diag:reportError/.test(indexTs) && /diag:crashLog/.test(indexTs), '诊断 IPC 缺失')
  ok(/installCrashHandlers\(\)/.test(indexTs), '未安装崩溃钩子')
  ok(/setCrashNotifier/.test(indexTs), '未接通知通道')
})
test('崩溃日志可在设置页查看', () => {
  const s = read('src/renderer/src/views/SettingsView.vue')
  ok(/crashLog/.test(s), '设置页未接崩溃日志')
})

console.log('\n== E. 开源合规 ==')
test('GPL-3.0 全文随包，体积完整', () => {
  const p = path.join(base, 'resources/licenses/GPL-3.0.txt')
  ok(fs.existsSync(p), 'GPL 文本缺失')
  const s = fs.readFileSync(p, 'utf-8')
  ok(s.length > 30000, 'GPL 文本疑似截断: ' + s.length)
  ok(/GNU GENERAL PUBLIC LICENSE/.test(s) && /Version 3/.test(s), 'GPL 文本内容不对')
})
test('第三方声明覆盖内核/地理数据/关键依赖与源码地址', () => {
  const s = read('THIRD-PARTY-NOTICES.md')
  for (const k of ['mihomo', 'GPL-3.0', 'GeoLite2', 'Electron', 'Vue', 'https://github.com/MetaCubeX/mihomo']) ok(s.includes(k), '声明缺少 ' + k)
})
test('应用内许可页 + 设置页入口 + 打包资源三者联通', () => {
  ok(/licenses:get/.test(indexTs), 'IPC 缺失')
  ok(/LicensesView\.vue/.test(read('src/renderer/src/App.vue')), '许可页未挂载')
  ok(/go\('licenses'\)/.test(read('src/renderer/src/views/SettingsView.vue')), '设置页无入口')
})

console.log('\n== F. 品牌与协议 ==')
test('URL scheme 同时支持 shadowrocket / imrocket', () => {
  ok(/imrocket/.test(read('src/main/url-scheme.ts')), '解析层未支持 imrocket')
  ok(/setAsDefaultProtocolClient\('imrocket'\)/.test(indexTs), '未注册 imrocket')
  ok(/shadowrocket/.test(builder) && /imrocket/.test(builder) && /- sub\b/.test(builder), 'builder 未声明全部 URL scheme')
})
test('更新包强制 SHA-256，缺校验值直接拒绝', () => {
  const s = read('src/main/updater.ts')
  ok(/缺少 SHA-256/.test(s), '未强制 sha256')
  ok(/info\.size/.test(s), '未校验体积')
})

console.log('\n==============================')
console.log(`PASS=${pass} FAIL=${fail}`)
if (fail) {
  console.log('\n失败明细:')
  for (const f of failures) console.log(' - ' + f)
  process.exit(1)
}