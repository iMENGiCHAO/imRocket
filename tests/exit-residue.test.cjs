/* 退出残留 + 提权内核免授权收尾门禁：
 * 1) 真跑包装器脚本（非 root、假内核、不碰 TUN/路由/DNS/系统代理）：core.stop 信号与主程序 PID 消失都必须收掉内核；
 * 2) 源码不变量：退出/断开路径清内核+系统代理、不弹授权框、TUN 与系统代理互斥、托盘实时速率、排序持久化、站点分流入口。
 * 运行: node tests/exit-residue.test.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')
let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
const queue = []
function test(name, fn) { queue.push([name, fn]) }
async function runTests() {
  for (const [name, fn] of queue.splice(0)) {
    try { await fn(); pass++; console.log('  PASS ' + name) }
    catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
  }
}
function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function alive(pid) { try { process.kill(pid, 0); return true } catch { return false } }
async function waitFor(fn, timeout = 5000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) { if (fn()) return true; await sleep(50) }
  return false
}
function readPid(file) {
  try { const n = Number(fs.readFileSync(file, 'utf-8').trim()); return Number.isFinite(n) && n > 0 ? n : 0 } catch { return 0 }
}

const core = loadBundle('src/main/core.ts')

async function main() {
  console.log('\n== A. 包装器真实行为（假内核，不涉及 root/TUN）==')
  ok(typeof core.elevatedWrapperScript === 'function', '缺 elevatedWrapperScript')
  ok(typeof core.buildElevatedLaunchCommand === 'function', '缺 buildElevatedLaunchCommand')
  const wrapper = core.elevatedWrapperScript()

  test('core.stop 信号文件可免管理员授权终止内核并清理信号文件', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-wrap-stop-'))
    const pidFile = path.join(tmp, 'fake.pid')
    const stopFile = path.join(tmp, 'home', 'core.stop')
    fs.mkdirSync(path.join(tmp, 'home'), { recursive: true })
    const fakeBin = path.join(tmp, 'fake-mihomo.sh')
    fs.writeFileSync(fakeBin, '#!/bin/sh\necho $$ > "$FAKE_PID_FILE"\ntrap "exit 0" TERM\nwhile true; do sleep 0.1; done\n', { mode: 0o755 })
    const child = spawn('/bin/sh', ['-c', wrapper, 'xhj', fakeBin, path.join(tmp, 'home'), path.join(tmp, 'config.yaml'), String(process.pid), stopFile], { env: { ...process.env, FAKE_PID_FILE: pidFile }, stdio: 'ignore' })
    try {
      ok(await waitFor(() => readPid(pidFile) > 0, 20000), '假内核未启动')
      const fakePid = readPid(pidFile)
      ok(alive(fakePid), '假内核应存活')
      fs.writeFileSync(stopFile, String(Date.now()))
      ok(await waitFor(() => !alive(fakePid), 15000), '写 core.stop 后内核仍在运行（会残留）')
      ok(await waitFor(() => child.exitCode !== null, 10000), '包装器未退出')
      ok(!fs.existsSync(stopFile), '包装器退出后应清理 core.stop')
    } finally {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      const p = readPid(pidFile); if (p) try { process.kill(p, 'SIGKILL') } catch { /* ignore */ }
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  test('主程序 PID 消失（崩溃/被强杀/正常退出）时内核自动退出，零残留', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-wrap-app-'))
    const pidFile = path.join(tmp, 'fake.pid')
    const stopFile = path.join(tmp, 'home', 'core.stop')
    fs.mkdirSync(path.join(tmp, 'home'), { recursive: true })
    const fakeBin = path.join(tmp, 'fake-mihomo.sh')
    fs.writeFileSync(fakeBin, '#!/bin/sh\necho $$ > "$FAKE_PID_FILE"\ntrap "exit 0" TERM\nwhile true; do sleep 0.1; done\n', { mode: 0o755 })
    const fakeApp = spawn('/bin/sleep', ['10'], { stdio: 'ignore' })
    const child = spawn('/bin/sh', ['-c', wrapper, 'xhj', fakeBin, path.join(tmp, 'home'), path.join(tmp, 'config.yaml'), String(fakeApp.pid), stopFile], { env: { ...process.env, FAKE_PID_FILE: pidFile }, stdio: 'ignore' })
    try {
      ok(await waitFor(() => readPid(pidFile) > 0, 20000), '假内核未启动')
      const fakePid = readPid(pidFile)
      fakeApp.kill('SIGKILL')
      ok(await waitFor(() => !alive(fakePid), 15000), '主程序消失后内核仍存活（后台残留）')
      ok(await waitFor(() => child.exitCode !== null, 10000), '包装器未退出')
    } finally {
      try { fakeApp.kill('SIGKILL') } catch { /* ignore */ }
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      const p = readPid(pidFile); if (p) try { process.kill(p, 'SIGKILL') } catch { /* ignore */ }
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  test('launchd 作业退出时自撤标签，不会被 launchd 重新拉起抢占端口', async () => {
    if (process.platform !== 'darwin') return
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-wrap-job-'))
    const home = path.join(tmp, 'home')
    fs.mkdirSync(home, { recursive: true })
    const fakeBin = path.join(tmp, 'fake-mihomo.sh')
    const fakePidFile = path.join(tmp, 'fake.pid')
    fs.writeFileSync(fakeBin, '#!/bin/sh\necho $$ > ' + JSON.stringify(fakePidFile) + '\ntrap "exit 0" TERM\nwhile true; do sleep 0.1; done\n', { mode: 0o755 })
    const stopFile = path.join(home, 'core.stop')
    const pidFile = path.join(home, 'core-elevated.pid')
    const label = 'com.xiaohuojian.wraptest.' + process.pid + '.' + Date.now()
    const sub = spawnSync('/bin/launchctl', ['submit', '-l', label, '--', '/bin/sh', '-c', wrapper, 'xhj', fakeBin, home, path.join(home, 'config.yaml'), String(process.pid), stopFile, label], { encoding: 'utf-8' })
    try {
      ok(sub.status === 0, 'launchctl submit 失败: ' + (sub.stderr || ''))
      ok(await waitFor(() => readPid(pidFile) > 0 || readPid(fakePidFile) > 0, 20000), '提权包装器未写出内核 PID')
      const fakePid = readPid(pidFile) || readPid(fakePidFile)
      ok(alive(fakePid), '包装器内核未启动')
      fs.writeFileSync(stopFile, String(Date.now()))
      ok(await waitFor(() => !alive(fakePid), 15000), '写 core.stop 后内核未退出')
      ok(await waitFor(() => !fs.existsSync(stopFile) && !fs.existsSync(pidFile), 10000), '包装器退出后未清理信号/PID 文件（可能卡在僵尸等待）')
      const jobGone = await waitFor(() => spawnSync('/bin/launchctl', ['print', 'gui/' + process.getuid() + '/' + label], { encoding: 'utf-8' }).status !== 0, 10000)
      ok(jobGone, '包装器退出后 launchd 作业仍存在（会被反复拉起占端口）')
      await sleep(1200)
      ok(!fs.existsSync(pidFile) && (readPid(fakePidFile) === 0 || !alive(readPid(fakePidFile))), 'launchd 作业退出后被重新拉起（端口/实例残留根因）')
    } finally {
      spawnSync('/bin/launchctl', ['remove', label], { stdio: 'ignore' })
      const p = readPid(pidFile) || readPid(fakePidFile); if (p) try { process.kill(p, 'SIGKILL') } catch { /* ignore */ }
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  test('单次管理员授权命令合并「清理旧 root 内核 + 移除旧 job + 提交包装器」', () => {
    const cmd = core.buildElevatedLaunchCommand({ bin: '/A/mihomo', home: '/h', config: '/h/config.yaml', appPid: 123, stopFile: '/h/core.stop', killPids: [456, 789] })
    ok((cmd.match(/launchctl submit/g) || []).length === 1, '只应提交一次 launchctl job')
    ok(cmd.includes('launchctl remove com.xiaohuojian.core'), '应清理旧 launchd 标签')
    ok(cmd.includes('kill -TERM 456 789') && cmd.includes('kill -KILL 456 789'), '应合并清理遗留 root 内核 PID')
    ok(cmd.includes('/bin/sh -c') && cmd.includes('/A/mihomo') && cmd.includes('123') && cmd.includes('/h/core.stop'), '应经包装器启动并传入 APP PID 与 stop 文件')
    ok(cmd.indexOf('kill -TERM') < cmd.indexOf('launchctl submit'), '清理必须在提交新 job 之前')
  })

  console.log('\n== B. 源码不变量 ==')
  const rd = (rel) => fs.readFileSync(path.join(base, rel), 'utf-8')
  const coreSrc = rd('src/main/core.ts')
  const indexSrc = rd('src/main/index.ts')

  test('startCoreElevated 先校验配置 + 失败回滚不弹授权框', () => {
    const i = coreSrc.indexOf('export async function startCoreElevated')
    const body = coreSrc.slice(i, i + 5200)
    ok(body.includes('validateConfig()'), '提权启动前必须校验配置')
    ok(body.includes('stopCoreElevated({ allowPrompt: false'), '失败收尾不得再弹授权框')
    ok(body.includes('preflightCorePorts({ deferRootKill: true })'), '遗留 root 清理需合并进同一次授权')
  })
  test('stopCoreElevated 先写 core.stop 等进程退出，再撤 launchctl；回退授权仅在允许时', () => {
    const i = coreSrc.indexOf('export async function stopCoreElevated')
    const body = coreSrc.slice(i, coreSrc.indexOf('export function isElevatedRunning'))
    const stopW = body.indexOf('writeFileSync(stopFlagPath')
    const wait = body.indexOf('waitPidsGone')
    const launchctl = body.indexOf("execFileSync('/bin/launchctl'")
    ok(stopW >= 0 && wait >= 0 && launchctl >= 0, '缺少停止关键步骤')
    ok(stopW < wait && wait < launchctl, '必须先写 stop 文件等待退出，再 launchctl remove')
    ok(body.includes('allowPrompt !== false'), '需支持 allowPrompt:false')
    ok(body.includes('if (!isElevatedRunning() && !elevatedStarted && !elevatedJobSubmitted) return'), '普通内核模式应直接返回，交给 stopCore 清理；已提交的提权作业必须能收尾')
    const early = body.slice(body.indexOf('if (!isElevatedRunning() && !elevatedStarted) return'), body.indexOf('const pid'))
    ok(!early.includes('child = null'), '普通内核模式不得清空 child 句柄导致 stopCore 漏杀')
  })
  test('findCorePid 精确匹配 mihomo 参数，排除 -t 校验与包装器 shell', () => {
    const i = coreSrc.indexOf('function findCorePid')
    const body = coreSrc.slice(i, i + 1200)
    ok(body.includes("cmd.startsWith(bin + ' ')"), '应匹配 mihomo 二进制开头')
    ok(body.includes("-t"), '应排除 mihomo -t 校验进程')
    ok(body.includes("' -d '") && body.includes("' -f '"), '应校验 -d/-f 参数')
  })
  test('stopKernel 同时清理提权内核 + 还原系统代理；before-quit 不弹授权', () => {
    const i = indexSrc.indexOf('async function stopKernel')
    const body = indexSrc.slice(i, i + 1800)
    ok(body.includes('stopCoreElevated({ allowPrompt: false'), '断开未清理提权内核')
    ok(body.includes('stopCore()'), '断开未清理普通内核')
    ok(/restore(SystemProxy|Services)\(/.test(body), '断开未还原系统代理')
    const q = indexSrc.slice(indexSrc.indexOf("app.on('before-quit'"))
    ok(q.includes('stopCoreElevated({ allowPrompt: false'), '退出路径不得弹授权框')
    ok(q.includes('stopCore()') && /restore(SystemProxy|Services)\(/.test(q), '退出需清内核与系统代理')
  })
  test('TUN 与系统代理互斥（tun:set/sysproxy:set/托盘/启动）', () => {
    const ti = indexSrc.indexOf("ipcMain.handle('tun:set'")
    ok(ti >= 0, '缺 tun:set')
    const tunBody = indexSrc.slice(ti, ti + 3000)
    ok(/restore(SystemProxy|Services)\(/.test(tunBody) && tunBody.includes('s.sysProxyOn = false'), '开启 TUN 未自动关闭系统代理')
    const si = indexSrc.indexOf("ipcMain.handle('sysproxy:set'")
    const sysBody = indexSrc.slice(si, si + 900)
    const helperBody = indexSrc.slice(indexSrc.indexOf('async function enableSystemProxyNow'), indexSrc.indexOf('async function enableSystemProxyNow') + 1300)
    ok(sysBody.includes('enableSystemProxyNow(') && helperBody.includes('s.tun?.enable') && helperBody.includes('throw new Error'), 'TUN 开启时未拒绝系统代理')
    ok(indexSrc.includes('async function startCoreBySettings'), '缺启动入口')
    const sc = indexSrc.slice(indexSrc.indexOf('async function startCoreBySettings'), indexSrc.indexOf('async function startKernel'))
    ok(sc.includes('restoreServices()') && sc.includes('s.sysProxyOn = false'), '启动 TUN 前未清理遗留系统代理')
  })
  test('状态栏速率每秒实时联动 + TUN 事件同步主界面 + 托盘状态同步', () => {
    const streams = rd('src/main/streams.ts')
    ok(streams.includes("from './tray'") && streams.includes('updateTrayTraffic(trafficState.up, trafficState.down)'), '流量推送未驱动托盘')
    const tray = rd('src/main/tray.ts')
    ok(tray.includes('trafficMenuItem.label =') && tray.includes('updateTrayTraffic'), '托盘未原地更新速率菜单项')
    ok(rd('src/preload/index.ts').includes("onTun:") && rd('src/renderer/src/env.d.ts').includes('onTun:') && rd('src/renderer/src/App.vue').includes('onTun('), '缺少 evt:tun 到渲染层的桥接')
  })
  test('测速后排序持久化并覆盖首页/节点页/策略组/订阅页', () => {
    const st = rd('src/renderer/src/state.ts')
    const t = st.slice(st.indexOf('export async function testAll'), st.indexOf('export interface GroupTestResult'))
    ok(t.includes("await setSortMode('delay')"), 'testAll 未持久化延迟排序')
    const g = st.slice(st.indexOf('export async function runGroupTest'), st.indexOf('export function groupAvailable'))
    ok(g.includes("await setSortMode('delay')"), 'runGroupTest 未自动切换延迟排序')
    ok(rd('src/renderer/src/views/HomeView.vue').includes('class="home-sort"'), '首页缺少显式排序入口')
    ok(rd('src/renderer/src/views/NodesView.vue').includes('delayFilter'), '节点页缺少快速筛选')
    const gv = rd('src/renderer/src/views/GroupsView.vue')
    ok(gv.includes('sortedMembers') && gv.includes('sortedMembers(g)'), '策略组成员未排序')
    ok(rd('src/renderer/src/views/SubsView.vue').includes("setSortMode('delay')"), '订阅测速未排序')
  })
  test('站点分流快速添加入口 + 规则页可改策略/搜索', () => {
    const rv = rd('src/renderer/src/views/RulesView.vue')
    ok(rv.includes('快速添加站点分流') && rv.includes('parseSiteRules') && rv.includes('SITE_PRESETS'), '规则页缺站点快速添加')
    ok(rv.includes('changeRuleTarget') && rv.includes('搜索自定义规则'), '规则页缺改策略/搜索')
    ok(rd('src/renderer/src/views/ConfigView.vue').includes('站点分流（快速添加）'), '配置页缺站点分流入口')
    ok(fs.existsSync(path.join(base, 'src/renderer/src/site-rules.ts')), '缺少 site-rules 模块')
  })
  test('更新源默认指向用户 GitHub 仓库并支持 Release 资产解析', () => {
    const up = rd('src/main/updater.ts')
    ok(up.includes("iMENGiCHAO/imRocket/releases/latest"), '默认更新源不是用户仓库')
    ok(up.includes('parseGitHubRelease') && up.includes('browser_download_url'), '缺少 GitHub Release 解析')
    const is = indexSrc.slice(indexSrc.indexOf("ipcMain.handle('updater:check'"), indexSrc.indexOf("ipcMain.handle('updater:install'"))
    ok(is.includes('DEFAULT_UPDATE_FEED'), '更新 IPC 未回退默认源')
    const sv = rd('src/renderer/src/views/SettingsView.vue')
    ok(sv.includes('iMENGiCHAO/imRocket'), '设置页未说明默认更新源')
    ok(sv.includes('默认使用 GitHub Releases（iMENGiCHAO/imRocket），留空即可'), '设置页更新源说明仍是旧的“填入 JSON 地址”文案')
    ok(sv.includes('placeholder="https://api.github.com/repos/iMENGiCHAO/imRocket/releases/latest"'), '更新源输入框占位符未指向默认 GitHub 源')
    ok(!sv.includes('example.com/update.json'), '更新源仍展示旧示例占位符')
  })
  test('节点页 watch 不得引用尚未声明的 provider（防 TDZ 白屏）', () => {
    const nv = rd('src/renderer/src/views/NodesView.vue')
    const decl = nv.indexOf('const provider = ref')
    const watch = nv.indexOf('watch([q, provider, delayFilter]')
    ok(decl > 0 && watch > decl, 'provider 声明必须早于 watch')
  })
  test('系统代理还原失败不静默叠加 TUN 或丢失 sysProxyOn 跟踪', () => {
    const rb = indexSrc.slice(indexSrc.indexOf('async function rebuildAndRestart'), indexSrc.indexOf('async function startCoreBySettings'))
    ok(rb.includes('无法还原原有系统代理，已取消应用配置') && rb.includes('throw new Error(msg)'), 'rebuildAndRestart 仍在吞掉还原系统代理失败')
    const sc = indexSrc.slice(indexSrc.indexOf('async function startCoreBySettings'), indexSrc.indexOf('async function startKernel'))
    ok(sc.includes('无法还原原有系统代理，已取消开启 TUN') && sc.includes("s.tun = { ...s.tun, enable: false }"), 'startCoreBySettings 还原失败未回退普通模式')
  })

  await runTests()
  console.log('\nPASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
}

main().catch((e) => { console.error(e); process.exit(1) })
