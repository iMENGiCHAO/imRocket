/* Windows TUN 回归测试：平台放行、wintun.dll 随包、UAC 提权包装脚本生成与停止监听
 * 运行: node tests/win-tun.test.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-wintun-'))

let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) } catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function eq(a, b, m) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }

const coreSrc = fs.readFileSync(path.join(base, 'src/main/core.ts'), 'utf-8')
const tunGuardSrc = fs.readFileSync(path.join(base, 'src/main/tun-guard.ts'), 'utf-8')
const electronStub = path.join(tmp, 'electron-stub.js')
fs.writeFileSync(electronStub, "module.exports={app:{getPath:()=>process.env.IMROCKET_TEST_USERDATA||'/tmp',isPackaged:false}}")
const core = require((() => {
  const out = path.join(tmp, 'core.cjs')
  esbuild.buildSync({
    entryPoints: [path.join(base, 'src/main/core.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: out,
    alias: { electron: electronStub }
  })
  return out
})())

console.log('\n== Windows TUN ==')
test('Windows TUN 不再被平台护栏硬拒绝，Linux 仍明确提示使用系统代理', () => {
  ok(tunGuardSrc.includes("process.platform !== 'darwin' && process.platform !== 'win32'"), 'assertTunSafe 未放行 Windows')
  ok(tunGuardSrc.includes('TUN 模式当前支持 macOS / Windows；Linux 请使用系统代理模式。'), '平台拒绝文案未同步')
  ok(coreSrc.includes("process.platform !== 'darwin' && process.platform !== 'win32'"), 'core.ts 平台守卫未放行 Windows')
  ok(coreSrc.includes('launchWindowsElevatedCore(bin, coreHome(), configPath(), deferredRoot)'), 'Windows 提权启动分支未接入 doStartCoreElevated')
  ok(coreSrc.includes('stopCoreElevatedWindows(opts)'), 'Windows 停止分支未接入 stopCoreElevated')
})

test('Windows 提权包装脚本：管理员校验 + 编码命令 + 内核参数 + 停止监听 + 主进程退出清理', () => {
  const home = "C:\\Users\\O'Neil\\AppData\\Roaming\\iMrocket"
  const script = core.buildWindowsElevatedWrapperScript({
    bin: 'C:\\Program Files\\iMrocket\\resources\\bin\\mihomo-x64.exe',
    home, config: home + '\\config.yaml', appPid: 4321,
    stopFile: home + '\\core.stop', pidFile: home + '\\core-elevated.pid', wrapperPidFile: home + '\\core-elevated-wrapper.pid', exitFile: home + '\\core-elevated.exit',
    logFile: home + '\\core-elevated.log', errLog: home + '\\core-elevated.err.log', outLog: home + '\\core-elevated.out.log',
    kernel: 'mihomo', killPids: [88, 99]
  })
  ok(script.includes('WindowsBuiltInRole]::Administrator'), '缺少管理员身份校验')
  ok(script.includes("$coreHome = 'C:\\Users\\O''Neil\\AppData\\Roaming\\iMrocket'"), '路径单引号未正确转义')
  ok(script.includes('$argLine = \'-d "C:\\Users\\O\'\'Neil\\AppData\\Roaming\\iMrocket" -f "C:\\Users\\O\'\'Neil\\AppData\\Roaming\\iMrocket\\config.yaml"\''), 'mihomo 参数拼接错误: ' + script.split('\r\n').find((l) => l.includes('$argLine')))
  ok(script.includes('Start-Process -FilePath $bin -ArgumentList $argLine'), '未以 Start-Process 启动内核')
  ok(script.includes('-RedirectStandardError $errLog') && script.includes('-PassThru -WindowStyle Hidden'), '未隐藏启动或未重定向日志')
  ok(script.includes('$killIds = @(88,99)'), '旧内核 PID 未传给提权包装器清理')
  ok(script.includes('if (Test-Path -LiteralPath $stop) { break }'), '未监听 core.stop 停止信号')
  ok(script.includes('Get-Process -Id $appPid'), '未监听主程序退出')
  ok(script.includes('Stop-Process -Id $p.Id -Force'), '收尾未强制结束内核')
  ok(script.includes('Set-Content -LiteralPath $pidfile -Value $p.Id'), '未写出内核 PID 文件')
  ok(!/\$home\s*=/.test(script), '不得覆盖 PowerShell 自动变量 $HOME')
})

test('Windows sing-box 包装脚本参数正确', () => {
  const home = 'C:\\Users\\Alice\\AppData\\Roaming\\iMrocket'
  const script = core.buildWindowsElevatedWrapperScript({
    bin: 'C:\\Program Files\\iMrocket\\resources\\bin\\sing-box-x64.exe',
    home, config: home + '\\config.json', appPid: 7,
    stopFile: home + '\\core.stop', pidFile: home + '\\core-elevated.pid', wrapperPidFile: home + '\\core-elevated-wrapper.pid', exitFile: home + '\\core-elevated.exit',
    logFile: home + '\\core-elevated.log', errLog: home + '\\core-elevated.err.log', outLog: home + '\\core-elevated.out.log',
    kernel: 'singbox'
  })
  ok(script.includes('-D "' + home + '" -c "' + home + '\\config.json" run'), 'sing-box 参数拼接错误')
})

test('UAC 提权使用 EncodedCommand，不落地可被篡改的提权脚本', () => {
  ok(coreSrc.includes("Buffer.from(script, 'utf16le').toString('base64')"), '未用 UTF-16LE Base64 编码脚本')
  ok(coreSrc.includes("-EncodedCommand','${b64}'"), '未通过 EncodedCommand 传入管理员 PowerShell')
  ok(coreSrc.includes("Start-Process -FilePath 'powershell.exe'") && coreSrc.includes('-Verb RunAs'), '缺少 UAC RunAs 启动')
  ok(coreSrc.includes('已取消管理员授权（Windows UAC 确认框）'), '缺少取消 UAC 的中文提示')
})

test('Windows TUN 依赖 wintun.dll：仓库带 amd64 DLL、打包脚本复制并自检', () => {
  const dll = path.join(base, 'resources/bin/wintun-x64.dll')
  ok(fs.existsSync(dll), '缺少 resources/bin/wintun-x64.dll')
  const buf = fs.readFileSync(dll)
  ok(buf.length > 100 * 1024, 'wintun.dll 体积异常')
  ok(buf[0] === 0x4d && buf[1] === 0x5a, 'wintun.dll 不是 PE 文件')
  const prep = fs.readFileSync(path.join(base, 'scripts/prepare-platform-bins.cjs'), 'utf-8')
  ok(prep.includes("path.join(outDir, 'wintun.dll')"), 'Windows 打包未复制 wintun.dll')
  const pack = fs.readFileSync(path.join(base, 'scripts/after-pack-platform.cjs'), 'utf-8')
  ok(pack.includes("const wintun = path.join(binDir, 'wintun.dll')"), '打包自检未校验 wintun.dll')
  ok(fs.existsSync(path.join(base, 'resources/licenses/wintun-LICENSE.txt')), '缺少 wintun 许可原文')
})

test('Windows TUN 校验真实虚拟网卡，不只看 /configs 字段', () => {
  ok(coreSrc.includes('listWindowsTunIfaces()'), '缺少 Windows TUN 网卡探测')
  ok(coreSrc.includes('尚未创建 Windows TUN 虚拟网卡'), '缺少 Windows 虚拟网卡校验失败提示')
  ok(coreSrc.includes('Get-NetAdapter'), '缺少 PowerShell Get-NetAdapter 探测')
  ok(coreSrc.includes('198\\.(18|19)\\.|172\\.19\\.'), '缺少 fake-ip/TUN 地址段识别')
})

console.log(`\nPASS=${pass} FAIL=${fail}`)
if (fail) { console.error(failures.join('\n')); process.exit(1) }
