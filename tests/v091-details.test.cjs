#!/usr/bin/env node
/* v0.9.1 细节门禁：TUN 失败提示一句话、登录项真实状态、设置页信息架构与入口一致性 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
let pass = 0, fail = 0
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function eq(a, b, m) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }
async function test(n, fn) { try { await fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; console.log('  FAIL ' + n + ' -> ' + e.message) } }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-v091-'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })
async function bundle(entry, out, stubElectron) {
  const opts = { entryPoints: [path.join(base, entry)], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, out) }
  if (stubElectron) opts.plugins = [{ name: 'e', setup(b) { b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'e' })); b.onLoad({ filter: /.*/, namespace: 'e' }, () => ({ contents: 'module.exports = {}' })) } }]
  await esbuild.build(opts)
  return require(path.join(tmp, out))
}
;(async () => {
  const tunErr = await bundle('src/shared/tun-error.ts', 'tun-error.cjs')
  const autostart = await bundle('src/main/autostart.ts', 'autostart.cjs', true)
  const coreSrc = fs.readFileSync(path.join(base, 'src/main/core.ts'), 'utf-8')
  const idxSrc = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const preloadSrc = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8')
  const settingsSrc = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')
  const stateSrc = fs.readFileSync(path.join(base, 'src/renderer/src/state.ts'), 'utf-8')

  console.log('\n== A. TUN 错误提示：一句可行动中文，不泄露原始日志 ==')
  const longLog = 'time="2026-12-22T11:43:00" level=error msg="Start TUN listening error: configure tun interface: Connect: operation not permitted"\n' + 'x'.repeat(600)
  await test('operation not permitted → 权限/系统不允许创建虚拟网卡', () => {
    const m = tunErr.conciseTunError('TUN 启动失败：' + longLog)
    ok(m === '系统不允许创建虚拟网卡，请检查「系统设置 → 隐私与安全性」后重试', '映射不符: ' + m)
    ok(!m.includes('level=error') && !m.includes('\n') && m.length <= 40, '不得拼接原始日志或超长: ' + m)
  })
  await test('取消管理员授权 / 超时 / 配置校验 / TUN 未真正启用 / sing-box / 无节点', () => {
    ok(/已取消管理员授权/.test(tunErr.conciseTunError('User canceled. (-128)')), '取消映射')
    ok(/启动超时/.test(tunErr.conciseTunError('TUN 内核启动超时（可能 TUN 配置未生效）')), '超时映射')
    ok(/配置校验失败/.test(tunErr.conciseTunError('配置校验失败: yaml: line 3')), '配置校验映射')
    ok(/TUN 未真正启用/.test(tunErr.conciseTunError('mihomo 已启动但 TUN 未真正启用（tun.enable=false）')), '未真正启用映射')
    ok(/sing-box 内核第一版暂不支持 TUN/.test(tunErr.conciseTunError('sing-box 内核第一版暂不支持 TUN 模式')), 'sing-box 映射')
    ok(/还没有可用节点/.test(tunErr.conciseTunError('还没有可用节点')), '无节点映射')
  })
  await test('未知错误/空错误/系统已被接管都给短句且 <= 45 字', () => {
    const samples = ['', 'something weird ' + 'y'.repeat(500), '系统网络已被接管：检测到其他代理软件（utun4）', '无法确认系统网络是否被其他代理软件接管（route 失败）']
    for (const s of samples) {
      const m = tunErr.conciseTunError(s)
      ok(m.length > 0 && m.length <= 45 && !m.includes('\n'), '提示不是一句短中文: ' + m)
    }
    ok(/检测到其他 VPN 或代理/.test(tunErr.conciseTunError(samples[2])), '接管提示不明确')
    ok(/无法确认系统网络状态/.test(tunErr.conciseTunError(samples[3])), '探测失败提示不明确')
  })
  await test('核心与渲染层均使用 conciseTunError，toast 不再拼接「TUN 切换失败：」', () => {
    ok(coreSrc.includes('conciseTunError(verifyErr') && coreSrc.includes('conciseTunError(baseMsg'), 'core.ts 未精简')
    ok(!coreSrc.includes("coreState.lastError = 'TUN 启动失败：' + verifyErr"), 'core.ts 仍拼接长日志')
    ok(idxSrc.includes("throw new Error(short)") && !idxSrc.includes("throw new Error('TUN 启动失败：' + (e.message || e))"), 'index.ts 仍在抛长错误')
    ok(stateSrc.includes('toast(conciseTunError(e?.message || e), true)') && !stateSrc.includes("toast('TUN 切换失败：'"), '渲染层仍在拼接前缀')
  })
  await test('原始日志归档进 coreState.logs，不丢诊断信息', () => {
    ok(coreSrc.includes('function archiveElevatedLog') && coreSrc.includes("pushLog('[tun-log] '"), '未归档原始日志')
    const i = coreSrc.indexOf('if (verifyErr)')
    const body = coreSrc.slice(i, i + 500)
    ok(body.includes('archiveElevatedLog') && body.includes('readElevatedLogTail'), '校验失败未归档日志尾部')
  })

  console.log('\n== B. 开机自启：真实状态、不假装成功 ==')
  await test('normalizeMacLoginState 覆盖 enabled/requires-approval/not-found/not-registered', () => {
    const a = autostart.normalizeMacLoginState({ status: 'enabled', openAtLogin: true })
    ok(a.enabled === true && a.status === 'enabled' && /登录 Mac 后会自动启动/.test(a.message), 'enabled 状态不符')
    const b = autostart.normalizeMacLoginState({ status: 'requires-approval', openAtLogin: false })
    ok(b.enabled === false && b.status === 'requires-approval' && /系统设置 → 通用 → 登录项与扩展/.test(b.message), '待批准必须 enabled=false 并给路径')
    const c = autostart.normalizeMacLoginState({ status: 'not-found', openAtLogin: false })
    ok(c.enabled === false && c.status === 'not-found' && /手动添加/.test(c.message), 'not-found 状态不符')
    const d = autostart.normalizeMacLoginState({ status: 'not-registered', openAtLogin: false })
    ok(d.enabled === false && d.status === 'not-registered' && /未开启/.test(d.message), 'not-registered 状态不符')
  })
  await test('打包版通过 Electron set/getLoginItemSettings 注册并回读 status', () => {
    ok(/app\.setLoginItemSettings\(\{ openAtLogin: on \}\)/.test(fs.readFileSync(path.join(base, 'src/main/autostart.ts'), 'utf-8')), '未调用 setLoginItemSettings')
    ok(/app\.getLoginItemSettings\(\)/.test(fs.readFileSync(path.join(base, 'src/main/autostart.ts'), 'utf-8')), '未回读 getLoginItemSettings')
    ok(idxSrc.includes("ipcMain.handle('autostart:get', () => getAutoStartState())"), 'autostart:get 未返回状态对象')
    ok(idxSrc.includes("s.autoStart = st.enabled"), 'settings.autoStart 应记录真实生效状态而非待批准')
    ok(idxSrc.includes("ipcMain.handle('autostart:openSettings'") && preloadSrc.includes('openLoginItemsSettings'), '缺少打开系统设置登录项入口')
  })

  console.log('\n== C. 设置页信息架构：常用项默认可见 ==')
  await test('登录时自动启动 / 菜单栏速率 / 状态通知 / 自动更新订阅 不再藏在折叠「高级设置」里', () => {
    const adv = settingsSrc.slice(settingsSrc.indexOf('<details class="section settings-fold-card">'))
    for (const title of ['登录时自动启动', '菜单栏实时速率', '状态通知', '自动更新订阅']) {
      ok(settingsSrc.includes(title), '缺少 ' + title)
      const n = settingsSrc.split('class="row-title">' + title + '<').length - 1
      ok(n === 1, title + ' 应只出现一次（从高级区搬走不重复），实际 ' + n)
      ok(!adv.includes('class="row-title">' + title + '<'), title + ' 仍在折叠的高级设置里')
    }
    const posMain = settingsSrc.indexOf('class="row-title">登录时自动启动<')
    const posFold = settingsSrc.indexOf('<details class="section settings-fold-card">')
    ok(posMain > 0 && posMain < posFold, '登录时自动启动必须在默认展开区域')
    ok(/登录 Mac 后自动启动iMrocket并恢复代理，不弹出窗口/.test(settingsSrc), '缺少简洁说明')
    ok(settingsSrc.includes('autoStartState.message') && settingsSrc.includes('openLoginItemsSettings'), '缺少真实状态/待批准入口')
  })
  await test('关于/配置文件/开源许可 随内核动态显示，不写死 mihomo', () => {
    ok(settingsSrc.includes("kernelIsSingbox ? 'config.json' : 'config.yaml'"), '配置文件文案未随内核切换')
    ok(settingsSrc.includes("kernelIsSingbox ? 'sing-box' : 'mihomo'"), '关于内核名未随内核切换')
    ok(settingsSrc.includes('mihomo / sing-box（GPL-3.0）'), '开源许可未提 sing-box')
  })
  await test('TUN 探测失败文案简洁且 status 使用新文案', () => {
    ok(idxSrc.includes('为安全起见暂不会开启 TUN') && !idxSrc.includes('无法确认网络接管状态：'), 'tun:status 探测失败文案未精简')
  })
  await test('自家 TUN 运行时 guardMessage 必须为空，不能把 utun4 当外部接管', async () => {
    const tg = await bundle('src/main/tun-guard.ts', 'tun-guard.cjs')
    const occ = { routes: tg.parseTunRoutes('utun4 198.18.0.0/30 198.18.0.1 UGSc en0\n'), dnsServers: ['198.18.0.2'], dnsHijacked: true, iface: 'utun4', gateway: '198.18.0.1' }
    ok(tg.statusGuardMessage(occ, true) === '', '自家 TUN 运行时应返回空 guardMessage')
    ok(/系统网络已被接管/.test(tg.statusGuardMessage(occ, false)), '外部占用时仍应返回拒绝原因')
    ok(tg.statusGuardMessage({ routes: [], dnsServers: [], dnsHijacked: false, iface: '', gateway: '' }, false) === '', '无占用时为空白')
    ok(idxSrc.includes('guardMessage: statusGuardMessage(occ, ownTun)'), 'tun:status 必须用 ownTun 判断 guardMessage')
  })

  console.log(`\n== 结果: PASS=${pass} FAIL=${fail} ==`)
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
