/* TUN 授权体验门禁：中文错误原因 + 弹密码前提示 + 失败回滚 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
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
test('state.ts toggleTun 开启前给出等待授权提示（短句，不撑大 Toast）', () => {
  const s = fs.readFileSync(path.join(base, 'src/renderer/src/state.ts'), 'utf-8')
  const i = s.indexOf('export async function toggleTun')
  ok(i >= 0, '缺 toggleTun')
  const body = s.slice(i, i + 900)
  ok(/next/.test(body) && /toast/.test(body), 'toggleTun 未用 toast')
  ok(body.includes('等待管理员授权'), '开启前未提示等待管理员授权')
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
test('core.ts adminRun 失败时用 describeAdminAuthError 包装', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/core.ts'), 'utf-8')
  ok(/async function adminRun/.test(c), '缺 adminRun')
  const i = c.indexOf('async function adminRun')
  const seg = c.slice(i, i + 400)
  ok(seg.includes('runAdminCommand') && seg.includes('describeAdminAuthError'), 'adminRun 未调用授权助手并翻译错误')
  ok(seg.includes('[auth]') && seg.includes('pushLog'), 'adminRun 未记录 [auth] 日志')
})
test('index.ts setTunSetting 失败抛出真实原因并回滚', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const i = c.indexOf('async function setTunSetting')
  ok(i >= 0, '缺 setTunSetting')
  const body = c.slice(i, i + 2400)
  ok(/throw new Error/.test(body), '失败未抛出错误')
  ok(/e\.message/.test(body), '未透出原始原因')
  ok(/s\.tun = prev/.test(body), '失败未回滚 tun 状态')
})

console.log('\n== A2. 管理员授权弹窗中文说明 ==')
const admin = loadBundle('src/main/admin-auth.ts')
test('所有管理员授权提示为中文说明（除品牌名 iMrocket 外不含英文字母/数字）', () => {
  ok(admin.ADMIN_PROMPTS && typeof admin.ADMIN_PROMPTS === 'object', '缺 ADMIN_PROMPTS')
  for (const key of ['tun', 'cleanup', 'install']) {
    const p = admin.ADMIN_PROMPTS[key]
    ok(typeof p === 'string' && p.length >= 20, key + ' 提示过短')
    ok(!/[A-Za-z0-9]/.test(p.replace(/iMrocket/g, '')), key + ' 提示含品牌名之外的英文/数字: ' + p)
    ok(p.includes('管理员权限') && p.includes('密码') && p.includes('iMrocket'), key + ' 提示未说清原因与密码用途: ' + p)
  }
})
test('原生授权助手：中文提示参数校验（仅允许品牌名 iMrocket）+ universal 可执行文件', () => {
  const args = admin.adminAuthArgs('echo 测试', admin.ADMIN_PROMPTS.tun)
  ok(Array.isArray(args) && args.length === 2, 'adminAuthArgs 应返回 [提示, 命令]')
  ok(args[0] === admin.ADMIN_PROMPTS.tun && args[1] === 'echo 测试', '参数顺序应为 [提示, 命令]')
  let threw = false
  try { admin.adminAuthArgs('echo 1', 'Run as root with password') } catch { threw = true }
  ok(threw, '含英文字母的提示必须被拒绝')
  const helper = admin.resolveAdminHelper(path.join(base, 'resources/bin', admin.ADMIN_HELPER_NAME))
  ok(admin.ADMIN_HELPER_NAME === 'iMrocket授权', '授权助手进程名应为 iMrocket授权')
  ok(helper.endsWith('iMrocket授权') && fs.existsSync(helper), '缺少原生授权助手二进制')
  fs.accessSync(helper, fs.constants.X_OK)
  const info = execFileSync('/usr/bin/file', ['-b', helper], { encoding: 'utf-8' })
  ok(info.includes('universal') && info.includes('x86_64') && info.includes('arm64'), '授权助手必须是 x86_64 + arm64 通用二进制: ' + info.trim())
  const src = fs.readFileSync(path.join(base, 'native/admin-auth.c'), 'utf-8')
  ok(src.includes('AuthorizationCopyRights') && src.includes('AuthorizationExecuteWithPrivileges'), '原生助手未走系统授权 API')
  ok(!/system\(|popen\(|sudo/.test(src), '原生助手不得调用外部 shell 提权绕过系统授权窗口')
})
test('帮助器取消/拒绝/超时错误映射为中文', () => {
  ok(admin.describeAdminAuthError('User canceled. (-128)').includes('取消'), '取消原因未映射')
  ok(admin.describeAdminAuthError('Authorization failed (-60005)').includes('未授予管理员权限'), '拒绝原因未映射')
  ok(admin.describeAdminAuthError('User timeout').includes('超时'), '超时原因未映射')
})
test('所有提权调用统一走中文授权助手（不再调用 osascript）', () => {
  for (const f of ['src/main/core.ts', 'src/main/index.ts', 'src/main/installer.ts']) {
    const c = fs.readFileSync(path.join(base, f), 'utf-8')
    ok(!c.includes("'/usr/bin/osascript'"), f + ' 仍在调用 osascript')
    ok(!c.includes('adminShellScript'), f + ' 仍残留旧 AppleScript 拼接')
    ok(!/do shell script[\s\S]{0,80}with administrator privileges/.test(c), f + ' 仍有 AppleScript 提权')
    ok(!/execFileSync\([^)]*with administrator/.test(c), f + ' 仍有未封装的提权调用')
  }
  const core = fs.readFileSync(path.join(base, 'src/main/core.ts'), 'utf-8')
  const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const inst = fs.readFileSync(path.join(base, 'src/main/installer.ts'), 'utf-8')
  ok(core.includes('ADMIN_PROMPTS.tun') && core.includes('ADMIN_PROMPTS.cleanup'), 'core.ts 未区分开启/清理中文提示')
  ok(core.includes('runAdminCommand('), 'core.ts 未走统一授权入口')
  ok(inst.includes('runAdminCommandSync(') && inst.includes('ADMIN_PROMPTS.install'), '安装器安装/替换内核未走同步授权入口')
  ok(idx.includes('installCoreBinary(target, dl.file)') && idx.includes('writeManagedCorePointer') && !idx.includes('runAdminCommandSync('), 'index.ts 内核更新应安装到用户目录且不触发管理员提权')
  ok(!idx.includes('ADMIN_PROMPTS.install'), 'index.ts 内核更新不应再走旧提权提示')
})

console.log('\n== D. 启动期端口恢复与 TUN 就绪校验 ==')
test('遗留内核识别支持 mihomo-x64 / mihomo-arm64 架构后缀', () => {
  ok(core.isMihomoCoreCommand('/Applications/x/Resources/bin/mihomo-x64 -d /tmp/u'), '未识别 mihomo-x64')
  ok(core.isMihomoCoreCommand('/Volumes/Time Machine/iMrocket/resources/bin/mihomo-arm64 -d /tmp/u'), '未识别 mihomo-arm64')
  ok(core.isMihomoCoreCommand('mihomo -d /tmp/u'), '未识别无后缀 mihomo')
  ok(!core.isMihomoCoreCommand('/usr/bin/curl -o /tmp/mihomo-x64'), '误把普通进程当内核')
})
test('跨用户 TIME_WAIT 重试窗口不少于 15 秒，且重试前等待自身半死进程退出', () => {
  ok(core.BIND_RETRY_WINDOW_MS >= 15000, '重试窗口过短: ' + core.BIND_RETRY_WINDOW_MS)
  const c = fs.readFileSync(path.join(base, 'src/main/core.ts'), 'utf-8')
  ok(/while \(proc\.exitCode === null/.test(c), '未等待 proc 自身退出')
  ok(/return await doStartCore\(false\)/.test(c), '重试路径缺失')
  ok(/BIND_RETRY_WINDOW_MS/.test(c), '未使用重试窗口常量')
})
test('TUN 首次启动后轮询 /configs，避免 /version 早于 utun 就绪导致误判', () => {
  ok(core.TUN_READY_VERIFY_MS >= 6000, 'TUN 就绪等待过短: ' + core.TUN_READY_VERIFY_MS)
  const c = fs.readFileSync(path.join(base, 'src/main/core.ts'), 'utf-8')
  ok(/verifyDeadline = Date\.now\(\) \+ TUN_READY_VERIFY_MS/.test(c), '缺 /configs 轮询截止时间')
  ok(/while \(true\)/.test(c) && /apiGet\('\/configs'/.test(c), '缺 /configs 轮询重试')
})

console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
process.exit(0)