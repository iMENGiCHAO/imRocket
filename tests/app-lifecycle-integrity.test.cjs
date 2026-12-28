/* 应用互联生命周期与零伪功能防回归测试 */
const fs = require('node:fs'), path = require('node:path')
const ROOT = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(c, m) { if (c) pass++; else { fail++; console.error('FAIL ' + m) } }
const eng = fs.readFileSync(path.join(ROOT, 'native/shell/Engine.swift'), 'utf8')
const idx = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8')
const appVue = fs.readFileSync(path.join(ROOT, 'src/renderer/src/App.vue'), 'utf8')

// 1. 生命周期完全互联：状态栏/原生壳退出 -> 通知所有 Studio 退出
const quitBlock = eng.slice(eng.indexOf('func shutdownForQuit'), eng.indexOf('func shutdownForQuit') + 2400)
ok(quitBlock.includes('QUIT') && quitBlock.includes('studio.sock') && quitBlock.includes('pkill'), '原生壳退出必须同时终止运行中的 Studio 工具箱（绝不留下孤立窗口）')
ok(idx.includes("cmd === 'QUIT'") && idx.includes('app.quit()') && idx.includes('app.exit(0)'), 'Studio studio.sock 收到 QUIT 时走标准 app.quit 清理流程并带硬退出兜底（不提前置 quitting 防重入）')

// 2. 关窗口只隐藏不退后台 + 返回主控制台唤醒原生窗口
ok(idx.includes("if (!quitting) {\n      e.preventDefault()") && idx.includes("app.on('window-all-closed'"), 'Studio 关闭窗口干净退出不留驻留进程，而内核更新由原生壳后台托管故不中断')
const wcBlock = idx.slice(idx.indexOf("ipcMain.handle('window:close'"), idx.indexOf("ipcMain.handle('window:close'") + 450)
ok(wcBlock.includes('win.close()') && wcBlock.includes('/show') && !wcBlock.includes('app.quit()'), '「返回主控制台」关闭工具箱并唤醒原生主窗口（内核更新由原生壳继续执行）')

// 3. 工具箱唤醒不 spawn 新 Electron 进程
ok(eng.includes('sendSimpleCommand(socketPath: studioSock, line: "SHOW"'), '已有工具箱时直接通过 socket 发 SHOW 唤醒而不新起进程')
ok(eng.includes('if studioLaunching { return }'), 'Studio 正在启动时连点按钮直接忽略防并发拉起')

// 4. 高级功能页全部带真实生效状态条且入口可点击执行
const views = ['RewriteView.vue', 'ScriptsView.vue', 'HostsView.vue', 'ModulesView.vue', 'RulesView.vue']
ok(views.every(v => fs.readFileSync(path.join(ROOT, 'src/renderer/src/views', v), 'utf8').includes('<FeatureStatusBanner')), '重写/脚本/Hosts/模块/分流规则五页全部挂载实时生效状态条')
ok(idx.includes("ipcMain.handle('feature:status'") && !idx.includes('正在检测生效状态…'), 'feature:status 接口在 main 注册返回真实后端探测状态')

// 5. 侧边栏去重与收敛：不含节点管理/订阅管理重复项
const tbStart = appVue.indexOf('const toolboxGroups =')
const tbEnd = appVue.indexOf('const toolboxIds', tbStart)
const tbText = appVue.slice(tbStart, tbEnd)
ok(!tbText.includes("id: 'nodes'") && !tbText.includes("id: 'subs'") && !tbText.includes("id: 'config'"), '工具箱侧边栏已剔除与主窗口重复的节点/订阅/配置入口')
const groupCount = (tbText.match(/cap: /g) || []).length
ok(groupCount === 3 && tbText.includes("cap: '重写与增强'"), '工具箱侧边栏收敛为 3 个清晰分组')

// 6. 用户要求：启动即自动运行代理并接管系统代理（接管前快照、退出/关闭还原）；快照/隔离模式不改系统代理
const bootBlock = eng.slice(eng.indexOf('func bootstrap()'), eng.indexOf('func bootstrap()') + 3200)
ok(bootBlock.includes('wantConnected = true') && bootBlock.includes('sysProxyOn = !localOnlyBoot') && bootBlock.includes('let localOnlyBoot ='),
  '启动默认自动连接并接管系统代理；快照/隔离模式通过 localOnlyBoot 跳过系统代理')
ok(bootBlock.includes('tunEnabled = false'), 'TUN 不随启动自动开启，避免双重接管')
const connBlock = eng.slice(eng.indexOf('private func connectInternal()'), eng.indexOf('private func connectInternal()') + 1800)
ok(!connBlock.includes('sysProxyOn = true') && !connBlock.includes('updateSettings(["sysProxyOn": true])') && connBlock.includes('applyPostCoreConnectedState'),
  'connectInternal 不强制改 sysProxyOn，由启动策略/用户开关决定后统一落地')
const postBlock = eng.slice(eng.indexOf('private func applyPostCoreConnectedState'), eng.indexOf('private func applyPostCoreConnectedState') + 2400)
ok(postBlock.includes('let userWantsSysProxy = sysProxyOn') && postBlock.includes('if userWantsSysProxy {') && postBlock.includes('sysProxyTouched=false'),
  '内核就绪后按 sysProxyOn 写入系统代理；未开启时只读展示，不改系统设置')
const guardBlock = eng.slice(eng.indexOf('private func guardTick()'), eng.indexOf('private func guardTick()') + 1400)
ok(guardBlock.includes('let sysOn = sysProxyOn') && guardBlock.includes('let tunOn = tunEnabled') && !guardBlock.includes('s["sysProxyOn"]'),
  '30 秒守卫只按会话内开关决定是否重接管，不再按历史设置回写系统代理')
ok(eng.includes('restoreSysProxy()') && eng.includes('needsSystemProxyRestore()') && eng.includes('sysproxy-snapshot.json'),
  '断开/退出时按接管前快照还原系统代理，不影响后续应用联网')
const sup = fs.readFileSync(path.join(ROOT, 'native/shell/Support.swift'), 'utf8')
const recBlock = sup.slice(sup.indexOf('func reconcileStaleOnLaunch'), sup.indexOf('func reconcileStaleOnLaunch') + 1600)
ok(recBlock.includes('没有本应用留下的快照') && !recBlock.slice(recBlock.indexOf('if snapArray.isEmpty'), recBlock.indexOf('let services = snapArray')).includes('restoreLocked'),
  '启动对账在无本应用快照时绝不改动用户手工系统代理')
const appUi = fs.readFileSync(path.join(ROOT, 'native/shell/AppUI.swift'), 'utf8')
ok(appUi.includes('已连接 · 本地代理') && appUi.includes('未修改系统代理') && appUi.includes('关闭时只用本地端口'),
  '首页与设置页明确展示本地代理模式且不修改系统代理')
ok(eng.includes('self.assignIfChanged(\\.uiConnected, cr)'), '连接状态以本地内核运行状态为准（本地代理模式也算已连接）')
const discBlock = eng.slice(eng.indexOf('func disconnectInternal'), eng.indexOf('func disconnectInternal') + 2600)
ok(discBlock.includes('let needRestore = needsSystemProxyRestore()') && discBlock.includes('system proxy untouched, skip restore'),
  '本地代理模式从未改过系统设置时断开/退出跳过 networksetup 还原，避免退出卡 10 秒以上')
const needBlock = eng.slice(eng.indexOf('private func needsSystemProxyRestore'), eng.indexOf('private func needsSystemProxyRestore') + 700)
ok(needBlock.includes('sysproxy-snapshot.json') && needBlock.includes('let on = sysProxyOn') && needBlock.includes('return proxyActiveAny()'),
  'needsSystemProxyRestore 仅在显式开过系统代理/存在快照/系统确实指向本应用端口时才判定需要还原')

console.log('PASS=' + pass + ' FAIL=' + fail)
process.exit(fail ? 1 : 0)