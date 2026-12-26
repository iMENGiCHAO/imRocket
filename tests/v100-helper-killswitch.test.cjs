/* v1.0 持久化特权助手 + TUN pf 级断网保护（无 Developer ID 方案）门禁
 * 覆盖：配置/plist/安装命令、pf 规则语法、原生 helperd 真实协议（START/STATUS/KILLSWITCH/STOP/崩溃检测）
 * 运行: node tests/v100-helper-killswitch.test.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, execFileSync } = require('node:child_process')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')

let pass = 0, fail = 0
const failures = []
let queue = Promise.resolve()
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function test(name, fn) {
  queue = queue.then(async () => {
    try { await fn(); pass++; console.log('  PASS ' + name) }
    catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
  })
}
function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const read = (p) => fs.readFileSync(path.join(base, p), 'utf-8')
const PH = loadBundle('src/main/persistent-helper.ts')
const PF_ANCHOR_NAME_SAFE = PH.PF_ANCHOR_NAME
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-v100-'))
const cleanups = []
process.on('exit', () => {
  for (const fn of cleanups.reverse()) { try { fn() } catch { /* ignore */ } }
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
})

console.log('\n== A. 持久化助手安装材料 ==')
test('随包 helperd 为 x86_64+arm64 通用二进制且进入打包校验/分架构清单', () => {
  const bin = path.join(base, 'resources/bin/imrocket-helperd')
  ok(fs.existsSync(bin), '缺少 resources/bin/imrocket-helperd')
  fs.accessSync(bin, fs.constants.X_OK)
  const info = execFileSync('/usr/bin/file', ['-b', bin], { encoding: 'utf-8' })
  ok(/universal/i.test(info) && /x86_64/.test(info) && /arm64/.test(info), 'helperd 不是双架构通用二进制: ' + info.trim())
  const after = read('scripts/after-pack.cjs')
  ok(after.includes("'imrocket-helperd': ['x86_64', 'arm64']"), 'afterPack 未校验 helperd')
  const prep = read('scripts/prepare-arch-bins.cjs')
  ok(prep.includes("'imrocket-helperd'"), 'prepare-arch-bins 未纳入 helperd')
})

test('root helper.conf 固定路径/uid/pf 配置，拒绝换行注入', () => {
  const cfg = PH.buildHelperConfig({ uid: 501, home: '/Users/a/Library/Application Support/iMrocket', bin: '/Applications/iMrocket.app/Contents/Resources/bin/mihomo-x64' })
  ok(cfg.includes('uid=501') && cfg.includes('pf_enabled=1') && cfg.includes('pf_anchor_name=' + PH.PF_ANCHOR_NAME) && cfg.includes('statefile=' + PH.HELPER_STATE_PATH), '配置缺字段')
  ok(cfg.includes('home=/Users/a/Library/Application Support/iMrocket'), 'home 未写入')
  let threw = false
  try { PH.buildHelperConfig({ uid: 501, home: '/tmp/a\nbin=/evil', bin: '/bin/sh' }) } catch { threw = true }
  ok(threw, '包含换行的路径必须被拒绝')
})

test('LaunchDaemon plist 合法、不依赖 SMAppService/Developer ID', () => {
  const plist = PH.buildHelperPlist()
  ok(plist.includes(PH.HELPER_LABEL) && plist.includes(PH.HELPER_INSTALL_PATH) && plist.includes(PH.HELPER_CONFIG_PATH), 'plist 缺关键字段')
  ok(/<key>RunAtLoad<\/key>\s*<true\/>/.test(plist) && /<key>KeepAlive<\/key>/.test(plist), 'plist 未配置自启动/保活')
  ok(!/SMAppService|Developer ID/.test(plist), 'plist 不应依赖 Developer ID/SMAppService')
  const f = path.join(tmp, 'helper.plist'); fs.writeFileSync(f, plist)
  execFileSync('/usr/bin/plutil', ['-lint', f], { stdio: 'pipe' })
})

test('安装命令只做固定拷贝/落盘/bootstrap，不含用户输入命令', () => {
  const cmd = PH.buildHelperInstallCommand({ uid: 501, home: '/tmp/home', bin: '/tmp/mihomo-x64' }, '/tmp/imrocket-helperd')
  ok(cmd.includes('id -u') && cmd.includes('LaunchDaemons/' + PH.HELPER_LABEL + '.plist'), '缺 root 校验/plist 写入')
  ok(cmd.includes('/bin/launchctl bootstrap system') && cmd.includes('PrivilegedHelperTools'), '缺 launchctl bootstrap/安装目录')
  ok(cmd.includes('pf_enabled=1') && cmd.includes('printf %s'), '缺 root 配置写入')
  ok(cmd.includes('/bin/rm -f ') && cmd.includes(PH.HELPER_STATE_PATH), '安装时未清理旧状态文件')
  ok(!/sudo|osascript|curl|wget/.test(cmd), '安装命令不应含 sudo/osascript/网络下载')
})

test('卸载命令清理 LaunchDaemon/配置/状态/socket/anchor 与 pf.conf 引用并重载', () => {
  const cmd = PH.buildHelperUninstallCommand()
  ok(cmd.includes('id -u') && cmd.includes('/bin/launchctl bootout system/' + PH.HELPER_LABEL), '缺 root 校验/launchctl bootout')
  ok(cmd.includes(PH.HELPER_PLIST_PATH) && cmd.includes(PH.HELPER_INSTALL_PATH) && cmd.includes(PH.HELPER_CONFIG_PATH) && cmd.includes(PH.HELPER_STATE_PATH) && cmd.includes(PH.HELPER_SOCKET_PATH), '未清理全部安装文件')
  ok(cmd.includes(PH.PF_ANCHOR_FILE) && cmd.includes(PF_ANCHOR_NAME_SAFE) && cmd.includes('/usr/bin/grep -v -F') && cmd.includes('/sbin/pfctl -f /etc/pf.conf'), '未清理 pf anchor 与 pf.conf 引用')
  ok(!/pfctl -d|sudo|osascript|curl|wget/.test(cmd), '卸载命令不应关闭系统 pf 或下载/交互')
  const tmpPf = path.join(tmp, 'pf-uninstall-test.conf')
  fs.writeFileSync(tmpPf, '# system\nblock drop in\n# iMrocket kill switch anchor (managed by com.imengichao.imrocket.helper)\n' + PH.pfAnchorReference() + '\n')
  // 复用同一过滤逻辑验证只删除本应用两行、保留系统规则
  const filtered = execFileSync('/usr/bin/grep', ['-v', '-F', '-e', '# iMrocket kill switch anchor', '-e', PH.pfAnchorReference(), tmpPf], { encoding: 'utf8' })
  ok(filtered.includes('block drop in') && !filtered.includes(PH.PF_ANCHOR_NAME), 'pf.conf 过滤会误删系统规则或残留 anchor')
})

console.log('\n== B. TUN 断网保护 pf 规则 ==')
test('pf 规则与原生 helperd 源码一致，且通过 pfctl 语法干跑', () => {
  const rules = PH.pfKillSwitchRules(true)
  ok(rules.startsWith('pass in quick all\n'), '缺入站放行（否则 anchor 默认策略会拦 TUN 回包/回环）')
  ok(rules.includes('pass out quick on lo0 all'), '缺回环放行')
  ok(/pass out quick on \{ utun0 utun1 .* utun15 \} all/.test(rules), '缺 utun 放行')
  ok(rules.includes('pass out quick all user root'), '缺 root 代理上游放行（user 放在 all 之后，macOS pf 语法）')
  ok(rules.includes('pass out quick proto udp from any port 68 to any port 67'), '缺 DHCP 放行')
  ok(rules.includes('block drop out quick all'), '缺默认阻断')
  const src = read('native/helperd.c')
  ok(src.includes('block drop out quick all') && src.includes('pass out quick all user root') && src.includes('pass in quick all'), 'C 助手与 TS 规则文本不一致')
  ok(src.includes('"-F", "all"') && src.includes('"-F", "states"'), '关闭断网保护未清空 pf 规则与状态表')
  ok(src.includes('anchor \\"%s\\"') || src.includes('anchor "%s"'), 'C 助手未注入 pf.conf anchor 引用')
  ok(!/system\(|popen\(|execve?\([^)]*sh/i.test(src), 'helperd 不应执行任意 shell 命令')
  const pf = path.join(tmp, 'pf-killswitch.conf'); fs.writeFileSync(pf, rules)
  execFileSync('/sbin/pfctl', ['-n', '-f', pf], { stdio: 'pipe' })
})

console.log('\n== C. 原生 helperd 真实协议（非 root、pf 测试模式） ==')
let daemon = null
let sock = ''
let home = ''
let fakeCore = ''
test('helperd 真实进程：PING/START/STATUS/KILLSWITCH/STOP 全链路', async () => {
  if (process.platform !== 'darwin') return
  daemon = path.join(tmp, 'helperd')
  fs.copyFileSync(path.join(base, 'resources/bin/imrocket-helperd'), daemon)
  fs.chmodSync(daemon, 0o755)
  home = path.join(tmp, 'home'); fs.mkdirSync(home, { recursive: true })
  fakeCore = path.join(tmp, 'fakecore')
  const fakeSrc = path.join(tmp, 'fakecore.c')
  fs.writeFileSync(fakeSrc, '#include <signal.h>\n#include <unistd.h>\nstatic volatile sig_atomic_t stop=0;\nstatic void h(int s){(void)s;stop=1;}\nint main(void){signal(SIGTERM,h);signal(SIGINT,h);while(!stop) usleep(100000);return 0;}\n')
  execFileSync('/usr/bin/clang', ['-O2', '-o', fakeCore, fakeSrc], { stdio: 'pipe' })
  fs.chmodSync(fakeCore, 0o755)
  sock = path.join(tmp, 'helper.sock')
  const conf = path.join(tmp, 'helper.conf')
  fs.writeFileSync(conf, [
    'uid=' + process.getuid(),
    'home=' + home,
    'bin=' + fakeCore,
    'config=' + path.join(home, 'config.yaml'),
    'pidfile=' + path.join(home, 'core-elevated.pid'),
    'stopfile=' + path.join(home, 'core.stop'),
    'log=' + path.join(home, 'core-elevated.log'),
    'socket=' + sock,
    'pf_enabled=0',
    ''
  ].join('\n'))
  daemon = spawn(daemon, ['--config', conf, '--test'], { stdio: 'ignore' })
  cleanups.push(() => { try { daemon.kill('SIGKILL') } catch { /* ignore */ } })
  const deadline = Date.now() + 3000
  let ping = null
  while (Date.now() < deadline) {
    ping = await PH.helperPing({ socketPath: sock, timeoutMs: 400 })
    if (ping.ok) break
    await new Promise((r) => setTimeout(r, 80))
  }
  ok(ping && ping.ok, 'helperd 未在 3 秒内就绪')
  ok(ping.protocol === PH.HELPER_PROTOCOL && ping.bin === fakeCore && ping.home === home, 'PING 返回字段不匹配')
  const st = fs.statSync(sock)
  ok((st.mode & 0o777) === 0o600, 'socket 权限应为 0600: ' + (st.mode & 0o777).toString(8))

  const start = await PH.helperStart(process.pid, { socketPath: sock })
  ok(start.ok && start.corePid > 1, 'START 失败: ' + JSON.stringify(start))
  const pidFile = path.join(home, 'core-elevated.pid')
  ok(fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, 'utf8').trim()) === start.corePid, '未写出 core-elevated.pid')
  await new Promise((r) => setTimeout(r, 250))
  const st1 = await PH.helperStatus({ socketPath: sock })
  ok(st1.ok && st1.coreRunning === true && st1.corePid === start.corePid, 'STATUS 未报告内核运行: ' + JSON.stringify(st1))

  const ks1 = await PH.helperSetKillSwitch(true, { socketPath: sock })
  ok(ks1.ok && ks1.ksEnabled === true && ks1.ksActive === true, 'KILLSWITCH 1 失败: ' + JSON.stringify(ks1))
  const ks0 = await PH.helperSetKillSwitch(false, { socketPath: sock })
  ok(ks0.ok && ks0.ksActive === false, 'KILLSWITCH 0 失败: ' + JSON.stringify(ks0))

  const stop = await PH.helperStop({ socketPath: sock })
  ok(stop.ok, 'STOP 失败: ' + JSON.stringify(stop))
  await new Promise((r) => setTimeout(r, 250))
  const st2 = await PH.helperStatus({ socketPath: sock })
  ok(st2.ok && st2.coreRunning === false && st2.ksActive === false, 'STOP 后状态未清空: ' + JSON.stringify(st2))
  let alive = true
  try { process.kill(start.corePid, 0) } catch { alive = false }
  ok(!alive, 'STOP 后内核进程仍存活')
})

test('helperd 崩溃检测：内核被强杀后 coreRunning=false，已启用的断网保护保持', async () => {
  if (process.platform !== 'darwin') return
  ok(daemon && sock, '前置 helperd 未启动')
  const start = await PH.helperStart(process.pid, { socketPath: sock })
  ok(start.ok && start.corePid > 1, 'START 失败')
  const ks = await PH.helperSetKillSwitch(true, { socketPath: sock })
  ok(ks.ok && ks.ksActive, 'KILLSWITCH 1 失败')
  try { process.kill(start.corePid, 'SIGKILL') } catch { /* ignore */ }
  let st = null
  const deadline = Date.now() + 2500
  while (Date.now() < deadline) {
    st = await PH.helperStatus({ socketPath: sock })
    if (st.ok && st.coreRunning === false) break
    await new Promise((r) => setTimeout(r, 150))
  }
  ok(st && st.ok && st.coreRunning === false, '内核退出后 STATUS 未更新')
  ok(st.ksEnabled === true && st.ksActive === true, '内核崩溃后断网保护应保持: ' + JSON.stringify(st))
  const stop = await PH.helperStop({ socketPath: sock })
  ok(stop.ok, '崩溃后 STOP 失败')
  const st2 = await PH.helperStatus({ socketPath: sock })
  ok(st2.ok && st2.coreRunning === false && st2.ksActive === false, 'STOP 后应解除断网保护')
})

test('helperd 被强杀后重启：按持久状态接管内核并恢复断网保护，stopfile 主动停止则解除 pf', async () => {
  if (process.platform !== 'darwin') return
  ok(daemon && sock, '前置 helperd 未启动')
  const start = await PH.helperStart(process.pid, { socketPath: sock })
  ok(start.ok && start.corePid > 1, 'START 失败')
  const ks = await PH.helperSetKillSwitch(true, { socketPath: sock })
  ok(ks.ok && ks.ksActive, 'KILLSWITCH 1 失败')
  const stateFile = path.join(tmp, 'helper.state')
  ok(fs.existsSync(stateFile) && (fs.statSync(stateFile).mode & 0o777) === 0o600, '状态文件未落盘为 0600')
  try { daemon.kill('SIGKILL') } catch { /* ignore */ }
  await new Promise((r) => setTimeout(r, 200))
  const helperBin = path.join(tmp, 'helperd')
  const conf = path.join(tmp, 'helper.conf')
  daemon = spawn(helperBin, ['--config', conf, '--test'], { stdio: 'ignore' })
  cleanups.push(() => { try { daemon.kill('SIGKILL') } catch { /* ignore */ } })
  let ping = null
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    ping = await PH.helperPing({ socketPath: sock, timeoutMs: 400 })
    if (ping.ok) break
    await new Promise((r) => setTimeout(r, 80))
  }
  ok(ping && ping.ok, '重启后的 helperd 未就绪')
  let st = null
  for (let i = 0; i < 15; i++) {
    st = await PH.helperStatus({ socketPath: sock })
    if (st.ok && st.coreRunning && st.ksActive) break
    await new Promise((r) => setTimeout(r, 100))
  }
  ok(st && st.ok && st.coreRunning && st.corePid === start.corePid, '重启后未接管内核: ' + JSON.stringify(st))
  ok(st.ksEnabled === true && st.ksActive === true && st.appPid === process.pid, '重启后未恢复断网保护/appPid: ' + JSON.stringify(st))
  // stopfile 主动停止：内核与 pf 必须一起解除，不能留下没有 TUN 的断网锁死
  fs.writeFileSync(path.join(home, 'core.stop'), String(Date.now()))
  let stopSt = null
  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 100))
    stopSt = await PH.helperStatus({ socketPath: sock })
    if (stopSt.ok && !stopSt.coreRunning && !stopSt.ksActive) break
  }
  ok(stopSt && stopSt.ok && stopSt.coreRunning === false && stopSt.ksActive === false, 'stopfile 后未解除内核/断网保护: ' + JSON.stringify(stopSt))
})

console.log('\n== D. 主进程接入与界面状态 ==')
test('core.ts 优先走持久化助手，失败/未打包回退旧 wrapper，停止走 helperStop', () => {
  const c = read('src/main/core.ts')
  ok(c.includes('ensurePersistentHelper') && c.includes('helperStart(process.pid)') && c.includes('helperStop()'), 'core.ts 未接入 helper')
  ok(c.includes('helperMatches(bin, home)') && c.includes('buildHelperInstallCommand'), 'core.ts 未检查配置匹配/安装')
  ok(c.includes('ADMIN_PROMPTS.helper'), '首次安装未复用中文授权提示')
  ok(c.includes('helperExpected()') && c.includes('app.isPackaged'), '未做开发态/打包态开关保护')
  ok(c.includes('export function isPersistentHelperActive') && c.includes('markElevatedCoreLost'), '未导出助手状态/崩溃标记')
  ok(c.includes('helperBackend') && c.includes('回退旧 wrapper'), '缺少回退路径说明')
})

test('index.ts 接入 TUN 断网保护、内核崩溃自动重启与恢复网络', () => {
  const c = read('src/main/index.ts')
  ok(c.includes('setTunHelperKillSwitch') && c.includes('syncTunKillSwitchFromSettings'), '未同步 TUN 断网保护')
  ok(c.includes('startTunHelperMonitor') && c.includes('handleTunHelperCoreLost'), '未监控 TUN 内核崩溃/自动重启')
  ok(c.includes('tunBlocked: tunKillSwitchActive'), 'killSwitch 状态未暴露 tunBlocked')
  ok(c.includes('markElevatedCoreLost()') && c.includes('helperSetKillSwitch(ks)'), '崩溃时未同步 pf 断网保护状态')
  ok(c.includes("ipcMain.handle('killSwitch:recover'") && /!st\.wantEngage && !st\.listening && !tunKillSwitchActive/.test(c), '恢复网络未覆盖 TUN 阻断')
  ok(c.includes('setTunHelperKillSwitch(false)') && c.includes('helperSetKillSwitch(false)'), '主动断开时未解除 TUN 断网保护')
})

test('设置页展示 TUN 断网保护状态并提供「立即恢复网络」，i18n 有对应翻译', () => {
  const vue = read('src/renderer/src/views/SettingsView.vue')
  ok(vue.includes('ksStatus?.tunBlocked') && vue.includes('TUN 出站已阻断'), '设置页未展示 TUN 阻断状态')
  ok(vue.includes('立即恢复网络') && vue.includes('断网保护'), '缺少恢复按钮/标题')
  ok(vue.includes('helperUninstall') && vue.includes('持久化特权助手') && vue.includes('helperConfirm'), '设置页缺少持久化助手状态与卸载入口')
  const dict = read('src/renderer/src/i18n-dict.ts')
  ok(dict.includes('断网保护已生效 · TUN 出站已阻断') && dict.includes('TUN 模式由持久化助手启用的 pf 规则阻断非 TUN 出站'), 'i18n 缺 TUN 断网保护文案')
  ok(dict.includes('持久化特权助手') && dict.includes('卸载持久化助手'), 'i18n 缺助手卸载文案')
  const idx = read('src/main/index.ts')
  ok(idx.includes("ipcMain.handle('helper:status'") && idx.includes("ipcMain.handle('helper:uninstall'") && idx.includes('buildHelperUninstallCommand'), '主进程缺少助手状态/卸载 IPC')
})

test('管理员授权提示新增 helper 文案仍为纯中文（仅品牌名 iMrocket）', () => {
  const admin = loadBundle('src/main/admin-auth.ts')
  for (const key of ['helper', 'helperUninstall']) {
    const p = admin.ADMIN_PROMPTS[key]
    ok(typeof p === 'string' && p.length >= 20, 'helper 提示缺失: ' + key)
    ok(p.includes('管理员权限') && p.includes('密码') && p.includes('iMrocket'), '提示未说明权限/密码/品牌: ' + key)
    ok(!/[A-Za-z0-9]/.test(p.replace(/iMrocket/g, '')), '提示含品牌名外英文/数字: ' + key + ' ' + p)
  }
})

console.log('\n== E. 安全边界 ==')
test('helperd 校验对端 uid、socket 0600、不接受任意命令', () => {
  const src = read('native/helperd.c')
  ok(src.includes('getpeereid') && src.includes('peer_uid != g_cfg.uid'), '未校验 socket 对端 uid')
  ok(src.includes('chmod(g_cfg.socket_path, 0600)'), 'socket 未限制 0600')
  ok(src.includes('START') && src.includes('KILLSWITCH') && src.includes('STOP') && src.includes('PING'), '缺固定命令')
  ok(src.includes('execv(g_cfg.bin, argv)') && src.includes('char *argv[] = { g_cfg.bin, "-d", g_cfg.home, "-f", g_cfg.config, NULL }'), '内核启动参数应为固定配置路径')
  ok(src.includes('ensure_pf_anchor_reference') && src.includes('.imrocket.bak'), 'pf.conf 修改缺少备份/锚点引用')
  ok(src.includes('write_state') && src.includes('read_state') && src.includes('pid_matches_core'), '缺少助手重启状态恢复/精确内核校验')
  ok(src.includes('pf_enabled') && src.includes('geteuid() != 0'), '非 root/测试模式未做保护')
})

queue.then(() => {
  for (const fn of cleanups.reverse()) { try { fn() } catch { /* ignore */ } }
  console.log(`\nPASS=${pass} FAIL=${fail}`)
  process.exit(fail ? 1 : 0)
})