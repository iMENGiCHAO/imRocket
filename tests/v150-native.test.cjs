'use strict'
/**
 * v1.5.0 原生常驻壳 + 按需 Studio + 一次性 worker 架构门禁
 * 1) 原生源码、控制路由契约（/show、GET/POST 兼容、scene、URL Scheme）、单实例锁、Carbon 热键
 * 2) 嵌套打包结构、MCP/CLI 兼容、CSS 拟物清理
 * 3) 真实功能：esbuild 打包 config-build.ts / core.ts 在隔离 userData 里调用 writeConfigValidated（真 mihomo -t）与 ensurePersistentHelperForCurrentSettings
 * 4) macOS 下编译并运行 Swift 原生层单元测试（SysProxy 快照/还原/防覆盖 + 真 curl Unix Socket + 热键解析）
 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0
const failures = []
function ok(cond, msg) { if (cond) pass++; else { fail++; failures.push(msg); console.log('  FAIL ' + msg) } }
async function test(name, fn) {
  try { await fn(); console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + (e && e.message || e)); console.log('  FAIL ' + name + ' -> ' + (e && e.message || e)) }
}
function assert(c, m) { if (!c) throw new Error(m || 'assert failed') }

async function main() {
  console.log('== v1.5.0 原生架构门禁 ==')
  await test('原生壳源码与构建脚本：7 文件双架构无 WMO 编译并 lipo', () => {
    for (const f of ['Support.swift', 'ControlServer.swift', 'Engine.swift', 'HotkeyManager.swift', 'AppUI.swift', 'RemoteLink.swift', 'main.swift']) {
      ok(fs.existsSync(path.join(ROOT, 'native/shell', f)), '缺少 native/shell/' + f)
    }
    const sh = read('scripts/build-native-shell.sh')
    ok(sh.includes('HotkeyManager.swift') && sh.includes('RemoteLink.swift') && sh.includes('arm64') && sh.includes('x86_64') && sh.includes('lipo -create') && !sh.split('\n').filter(l => !l.trim().startsWith('#')).join('\n').includes('whole-module-optimization'), 'build-native-shell.sh 配置不正确')
    const idxSrc = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8')
    ok(idxSrc.includes("nativeControlRequest('/apply-settings'") && idxSrc.includes("nativeControlRequest('/tun'"), 'Studio 设置与 TUN 未委托原生壳')
    ok(idxSrc.includes("if (isStudio) return // 订阅定时更新由原生壳预检查后唤醒 worker") && idxSrc.includes('if (isStudio) return\n  try {\n    const { globalShortcut }'), 'Studio 仍在跑重复定时器或全局热键')
    ok(read('native/shell/Engine.swift').includes('case "apply-settings":') && read('native/shell/Engine.swift').includes('case "tun":') && read('native/shell/Support.swift').includes('SCDynamicStoreCreate'), '原生壳缺少 apply-settings / tun 路由或 SCDynamicStore 零子进程代理检查')
    const bin = path.join(ROOT, 'build/native-shell/iMrocketNative')
    if (fs.existsSync(bin)) {
      const info = execFileSync('/usr/bin/lipo', ['-info', bin], { encoding: 'utf8' })
      assert(info.includes('x86_64') && info.includes('arm64'), '原生二进制非 universal: ' + info)
    }
  })

  await test('原生控制契约：/show、GET/POST 双兼容、scene、URL Scheme route/select、单实例提前加锁', () => {
    const uiSwift = read('native/shell/AppUI.swift')
    ok(uiSwift.includes('.safeAreaInset(edge: .bottom, spacing: 0)') && uiSwift.includes('.padding(.leading, 20)') && uiSwift.includes('.frame(maxWidth: .infinity, alignment: .leading)') && uiSwift.includes('Image(systemName: "house.fill")'), '原生底栏用 safeAreaInset 占位，收起态为靠左 20pt 主页胶囊（不居中）')
    ok(uiSwift.includes('offset > lastScrollY + 4') && uiSwift.includes('offset < lastScrollY - 4') && uiSwift.includes('offset < 28') && uiSwift.includes('ScrollOffsetSpy'), '原生底栏滚动收缩/展开迟滞阈值与 AppKit boundsDidChange 监听缺失')
    const eng = read('native/shell/Engine.swift')
        ok(eng.includes('head == "show"') && eng.includes('self?.onShowMainWindow?()'), '原生 dispatchControl 快路径含 /show（MCP/CLI 需要）')
    ok(eng.includes('let writeAction = (method == "POST" || method == "GET")'), '原生控制路由未兼容 GET/POST')
    ok(eng.includes('["rule", "global", "direct", "scene"].contains(val)'), 'mode 未包含 scene 校验')
    ok(eng.includes('.now() + (isCriticalControl ? 240 : 200))') || eng.includes('.now() + 200'), '控制串行队列等待超时已放宽（关键指令 240s / 普通 200s）')
    ok(eng.includes('host == "route"') && eng.includes('host == "select"'), 'URL Scheme 未原生支持 route / select?s=')
    ok(eng.includes('func acquireInstanceLock()') && eng.includes('notifyExistingInstanceShow'), '原生单实例提前加锁逻辑缺失')
    const appui = read('native/shell/AppUI.swift')
    ok(appui.indexOf('engine.acquireInstanceLock()') < appui.indexOf('showMainWindow()'), 'acquireInstanceLock 必须早于窗口显示')
    ok(appui.includes('Button(appUpdateBusy ? "检查中…" : "检查更新") { engine.startAppUpdateCheck() }') && appui.includes('Button("下载并安装 v\\(appUpdateLatest)") { _ = engine.startAppUpdateInstall() }') && appui.includes('engine.appUpdateStatus'), '设置页应用更新须绑定真实检查/下载安装回调与状态')
  })

  await test('原生全局快捷键：Carbon RegisterEventHotKey 且设置页可开关', () => {
    const hk = read('native/shell/HotkeyManager.swift')
    ok(hk.includes('RegisterEventHotKey') && hk.includes('InstallEventHandler') && hk.includes('UnregisterEventHotKey'), 'HotkeyManager 缺 Carbon 注册逻辑')
    ok(hk.includes('static func parseAccelerator'), 'HotkeyManager 缺纯函数加速键解析')
    const appui = read('native/shell/AppUI.swift')
    ok(appui.includes('启用全局快捷键') && appui.includes('HotkeyManager.shared'), '原生设置页未接入全局快捷键开关')
  })

  await test('Studio 按需与托盘零空耗接线', () => {
    const idx = read('src/main/index.ts')
    ok(idx.includes('function startStudioCoreViaNative') && idx.includes('function stopStudioCoreViaNative'), 'Studio 内核启停未转发原生壳')
    ok(idx.includes('function cleanupStudioBeforeQuit()') && idx.includes('stopRemoteLinkService()'), 'Studio 退出清理函数缺失')
    ok(idx.includes('if (!hasTray()) return'), '无托盘时托盘状态同步未短路')
    ok(!read('src/main/studio-bridge.ts').includes('unlinkSync'), 'Studio bridge 不应 unlink 原生控制 socket')
  })

  await test('嵌套打包脚本与 MCP/CLI 路径兼容', () => {
    const pk = read('scripts/package-native-app.cjs')
    ok(pk.includes('Helpers') && pk.includes('iMrocketStudio.app') && pk.includes('iMrocketNative'), 'package-native-app.cjs 嵌套结构缺失')
    ok(!pk.includes("['bin', 'geo']") && pk.includes('resourcesPath'), 'Studio 不允许 bin/geo 跨包软链（应由 resourcesPath 指向外层）')
    ok(pk.includes("pbSet('CFBundleExecutable', 'iMrocket')") && pk.includes('com.imengichao.imrocket.studio') && pk.includes('Delete :CFBundleURLTypes'), 'Studio Info.plist 配置缺失')
    ok(pk.includes('lipo') && pk.includes('codesign') && pk.includes('--verify'), '打包脚本缺 lipo 或签名校验')
    const mcpWrap = read('resources/bin/imrocket-mcp')
    ok(mcpWrap.includes('Helpers/iMrocketStudio.app/Contents/MacOS/iMrocket'), 'imrocket-mcp 启动器未适配嵌套 Studio Electron')
    const mcp = read('resources/bin/imrocket-mcp.cjs')
    ok(mcp.includes(`const VERSION = '${JSON.parse(read('package.json')).version}'`) && mcp.includes("socketRequest('POST', '/mode', { value: mode }, 30000)"), 'MCP 版本或 /mode 超时配置不正确')
  })

  await test('CSS 拟物覆盖层清理与深色 --tab-glass 修复', () => {
    const css = read('src/renderer/src/style.css')
    ok(!css.includes('--neu-accent') && !css.includes('--neu-surface'), 'style.css 仍含拟物 token')
    const darkRootIdx = css.indexOf(':root[data-theme="dark"]')
    ok(darkRootIdx > 0 && css.slice(darkRootIdx, darkRootIdx + 1200).includes('--tab-glass'), '深色主题未单独覆盖 --tab-glass')
  })

  await test('真实配置生成与内核预校验：writeConfigValidated + ensurePersistentHelperForCurrentSettings（隔离目录）', async () => {
    const esbuild = require('esbuild')
    const tmp = fs.mkdtempSync('/tmp/imcfg-v150-')
    try {
      const udir = path.join(tmp, 'userData')
      fs.mkdirSync(udir, { recursive: true })
      for (const f of fs.readdirSync(path.join(ROOT, 'resources/geo'))) {
        fs.symlinkSync(path.join(ROOT, 'resources/geo', f), path.join(udir, f))
      }
      const settings = { kernel: 'mihomo', mode: 'rule', mixedPort: 17897, controllerPort: 19091, sysProxyOn: false, tun: { enable: false }, dns: { enable: false }, rules: ['MATCH,PROXY'] }
      fs.writeFileSync(path.join(udir, 'settings.json'), JSON.stringify(settings))
      const stub = path.join(tmp, 'electron-stub.js')
      fs.writeFileSync(stub, `module.exports = {
        app: { isPackaged: false, getPath: (k) => k === 'temp' ? ${JSON.stringify(tmp)} : ${JSON.stringify(udir)}, getAppPath: () => ${JSON.stringify(ROOT)}, on(){}, getName(){return 'iMrocket'}, setPath(){}, getVersion(){return '1.5.0'} },
        Notification: Object.assign(class { on(){return this} show(){} close(){} }, { isSupported: () => false }),
        shell: { openExternal: async () => {}, openPath: async () => '' },
        ipcMain: { on(){}, handle(){}, removeHandler(){} },
        BrowserWindow: class { static getAllWindows(){ return [] } },
        powerMonitor: { on(){} },
        dialog: { showMessageBoxSync: () => 0 }
      }`)
      const opts = (entry, out) => ({ entryPoints: [path.join(ROOT, entry)], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, out), alias: { electron: stub }, logLevel: 'silent' })
      esbuild.buildSync(opts('src/main/config-build.ts', 'cfg.cjs'))
      esbuild.buildSync(opts('src/main/core.ts', 'core.cjs'))
      const cfg = require(path.join(tmp, 'cfg.cjs'))
      const core = require(path.join(tmp, 'core.cjs'))
      const subs = [{ id: 's1', name: 'demo', content: 'ss://YWVzLTEyOC1nY206cGFzc3dvcmRAZXhhbXBsZS5jb206ODM4OA==#TestNode', enabled: true }]
      const r1 = cfg.writeConfigValidated(settings, subs)
      assert(r1.proxyCount === 1 && r1.changed && fs.existsSync(r1.path), 'writeConfigValidated 首次写入失败')
      const r2 = cfg.writeConfigValidated(settings, subs)
      assert(r2.changed === false, '相同配置二次写应 changed=false（幂等）')
      const helperRes = await core.ensurePersistentHelperForCurrentSettings()
      assert(helperRes === false, 'TUN 关闭时 ensurePersistentHelperForCurrentSettings 应返回 false 不安装提权助手')
      ok(true, 'writeConfigValidated 真 mihomo -t 校验通过且幂等，TUN 关闭不触发提权助手')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  await test('原生 RemoteLink 常驻与 iOS HealthReport/AutoHealResult 契约对齐 + Studio 委托', () => {
    const rl = read('native/shell/RemoteLink.swift')
    ok(rl.includes('NWListener') && rl.includes('sec_protocol_options_set_min_tls_protocol_version') && rl.includes('pathOnly.hasPrefix("/api/")'), 'RemoteLink.swift 缺少 NWListener TLS / /api 前缀校验')
    ok(rl.includes('constantTimeEquals') && rl.includes('isAllowedPrivateIP'), 'RemoteLink.swift 缺少常量时间比较或私网校验')
    const eng = read('native/shell/Engine.swift')
    ok((eng.includes('case "remotelink":') || eng.includes('head == "remotelink"')) && eng.includes('RemoteLinkManager.shared.handler') && eng.includes('rlControlQueue'), 'Engine 未接入 RemoteLink 生命周期与控制路由（含独立控制队列）')
    for (const k of ['"tested"', '"alive"', '"dead"', '"top"']) ok(eng.includes(k), 'testHealth 缺少 iOS HealthReport 字段 ' + k)
    for (const k of ['"repaired"', '"steps"', '"action"', '"remaining"']) ok(eng.includes(k), 'autoHeal 缺少 iOS AutoHealResult 字段 ' + k)
    const idx = read('src/main/index.ts')
    ok(idx.includes('async function fetchNativeRemoteLinkInfo(') && idx.includes('if (isStudio) return await fetchNativeRemoteLinkInfo()'), 'Studio remote:* IPC 未委托原生壳')
    ok(read('src/main/remote-link.ts').includes('export async function makeQrSvg') || read('src/main/remote-link.ts').includes('export function makeQrSvg'), 'makeQrSvg 未导出供 Studio 复用')
  })

  if (process.platform === 'darwin') {
    await test('Swift 原生核心单测（SysProxy 快照/还原/外部防覆盖/无快照清理 + Unix Socket 真 curl + 热键解析）', () => {
      let clangPath = '/usr/bin/clang'
      let swiftcPath = '/usr/bin/swiftc'
      if (!fs.existsSync(swiftcPath)) swiftcPath = execFileSync('/usr/bin/xcrun', ['-f', 'swiftc'], { encoding: 'utf8' }).trim()
      const tmp = fs.mkdtempSync('/tmp/imt-cjs-')
      try {
        fs.copyFileSync(path.join(ROOT, 'tests/native-shell-tests.swift'), path.join(tmp, 'main.swift'))
        execFileSync(swiftcPath, [
          '-Onone', '-swift-version', '5',
          path.join(ROOT, 'native/shell/Support.swift'),
          path.join(ROOT, 'native/shell/AppUpdater.swift'),
          path.join(ROOT, 'native/shell/ControlServer.swift'),
          path.join(ROOT, 'native/shell/HotkeyManager.swift'),
          path.join(ROOT, 'native/shell/RemoteLink.swift'),
          path.join(tmp, 'main.swift'),
          '-o', path.join(tmp, 'runtests')
        ], { stdio: 'pipe', timeout: 300000 })
        let out = ''
        try {
          out = execFileSync(path.join(tmp, 'runtests'), [path.join(ROOT, 'tests/fixtures/fake-networksetup.c')], { encoding: 'utf8', timeout: 600000 })
        } catch (err) {
          const detail = String((err && err.stdout) || '') + String((err && err.stderr) || '')
          throw new Error('Swift 单测进程退出非零: ' + detail.slice(-2500))
        }
        const mainSwiftSrc = fs.readFileSync(path.join(ROOT, 'native/shell/main.swift'), 'utf8')
  const ctrlSwiftSrc = fs.readFileSync(path.join(ROOT, 'native/shell/ControlServer.swift'), 'utf8')
  ok(mainSwiftSrc.includes('signal(SIGPIPE, SIG_IGN)'), '原生 main.swift 全局忽略 SIGPIPE')
  ok(ctrlSwiftSrc.includes('SO_NOSIGPIPE') && ctrlSwiftSrc.includes('MSG_NOSIGNAL'), 'UnixControlServer 设置 SO_NOSIGPIPE 并使用 MSG_NOSIGNAL')
  const engSwiftSrc = fs.readFileSync(path.join(ROOT, 'native/shell/Engine.swift'), 'utf8')
  const supSwiftSrc = fs.readFileSync(path.join(ROOT, 'native/shell/Support.swift'), 'utf8')
  ok(engSwiftSrc.includes('private let healthQueue') && engSwiftSrc.includes('maxQueueWait') && engSwiftSrc.includes('stopDeadline'), 'Engine 测速独立队列 + 过期请求丢弃 + 测速截止时间存在')
  const appUpdSrc = fs.readFileSync(path.join(ROOT, 'native/shell/AppUpdater.swift'), 'utf8')
  const uiSwiftSrc = fs.readFileSync(path.join(ROOT, 'native/shell/AppUI.swift'), 'utf8')
  ok(appUpdSrc.includes('api.github.com/repos/iMENGiCHAO/imRocket/releases/latest') && appUpdSrc.includes('sha256:') && appUpdSrc.includes('codesign'), 'AppUpdater 直连项目 GitHub Releases 并要求 SHA-256 摘要与 codesign 校验')
  ok(appUpdSrc.includes('hdiutil') && appUpdSrc.includes('backupPath') && appUpdSrc.includes('目标目录可写性预检'), 'AppUpdater 安装前可写预检 + 旧版本备份 + hdiutil 挂载')
  ok(engSwiftSrc.includes('case "app-update":') && engSwiftSrc.includes('func startAppUpdateCheck()') && engSwiftSrc.includes('func startAppUpdateInstall()') && engSwiftSrc.includes('relaunchAfterAppUpdate'), 'Engine 接入应用自更新（路由 app-update + 检查/安装/重启）')
  ok(engSwiftSrc.includes('head == "app-update-status"') && !engSwiftSrc.includes('已打开下载页'), 'Engine 提供 app-update-status 且不再跳转下载页')
  ok(uiSwiftSrc.includes('group("应用更新")') && uiSwiftSrc.includes('下载并安装 v') && uiSwiftSrc.includes('engine.startAppUpdateCheck()'), '设置页提供应用更新：检查 / 下载并安装 / 进度')
  const controllerBlock = supSwiftSrc.slice(supSwiftSrc.indexOf('enum ControllerHTTP'), supSwiftSrc.indexOf('// MARK: - 持久化特权助手'))
  ok(!controllerBlock.includes('session.invalidateAndCancel()'), 'ControllerHTTP 超时不再销毁共享 URLSession（避免并发 dataTask 抛 NSException）')
  ok(controllerBlock.includes('task.cancel()') && controllerBlock.includes('makeTask(') && controllerBlock.includes('defer { sLock.unlock() }'), 'ControllerHTTP 仅取消本次任务，会话获取与 task 创建同锁完成')
  ok(supSwiftSrc.includes('cfg.connectionProxyDictionary = [:]'), 'ControllerHTTP 回环直连显式清空代理字典（不继承系统代理）')
  const rlSwiftSrc = fs.readFileSync(path.join(ROOT, 'native/shell/RemoteLink.swift'), 'utf8')
  ok(!rlSwiftSrc.includes('SecPKCS12Import') && rlSwiftSrc.includes('SecKeyCreateWithData') && (rlSwiftSrc.includes('SecIdentityCreate') && rlSwiftSrc.includes('SecIdentityCreateCFn')) && rlSwiftSrc.includes('kSecAttrIsPermanent: false'), 'RemoteLink 使用非持久内存 SecKey + SecIdentityCreate，不经钥匙串 ACL（杜绝 SecurityAgent 弹窗死锁）')
  ok(rlSwiftSrc.includes('allowLocalEndpointReuse = true') && rlSwiftSrc.includes('lastServerStartAt'), 'RemoteLink 端口重用与幂等启动冷却存在')
  ok(engSwiftSrc.includes('private var lastCoreRestartAt') && engSwiftSrc.includes('private let rlControlQueue'), '守护内核重启冷却与 RemoteLink 独立控制队列存在')
  ok(out.includes('SWIFT_NATIVE_TESTS_SUMMARY') && /SWIFT_NATIVE_TESTS_SUMMARY pass=\d+ fail=0/.test(out), 'Swift 单测存在失败: ' + out.slice(-800))
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
      }
      ok(!fs.existsSync(tmp), '测试临时目录未清理')
    })
  }

  await test('MCP stdio 半关闭 stdin（EOF）后仍等待在途慢工具响应再退出（批量管道不丢响应）', async () => {
    const net = require('node:net')
    const { spawn } = require('node:child_process')
    const sockPath = '/tmp/mcp-eof-' + process.pid + '-' + Date.now() + '.sock'
    const server = net.createServer((sock) => {
      let buf = ''
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        if (!buf.includes('\r\n') && !buf.includes('\n')) return
        let payload
        if (buf.includes('/health')) {
          payload = { ok: true, alive: 3, dead: 0, total: 3, top: [{ name: 'mock-fast', delay: 88 }] }
        } else if (buf.includes('/delay')) {
          payload = { ok: true, name: 'MockNode', delay: 77 }
        } else {
          payload = { ok: true, node: 'MockNode' }
        }
        setTimeout(() => {
          const body = Buffer.from(JSON.stringify(payload))
          sock.end('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ' + body.length + '\r\nConnection: close\r\n\r\n' + body.toString('utf8'))
        }, 420)
      })
    })
    await new Promise((res, rej) => { server.once('error', rej); server.listen(sockPath, res) })
    try {
      const reqs = [
        JSON.stringify({ jsonrpc: '2.0', id: 101, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'eof-test', version: '1' } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 102, method: 'tools/call', params: { name: 'imrocket_node_health', arguments: { limit: 3 } } }),
        // 故意不写末尾换行，测试 EOF 尾部残留缓冲处理
        JSON.stringify({ jsonrpc: '2.0', id: 103, method: 'tools/call', params: { name: 'imrocket_test_delay', arguments: { name: 'MockNode' } } })
      ]
      const outText = await new Promise((res, rej) => {
        const child = spawn(process.execPath, [path.join(ROOT, 'resources/bin/imrocket-mcp.cjs')], {
          env: Object.assign({}, process.env, { IMROCKET_SOCKET: sockPath }), stdio: ['pipe', 'pipe', 'pipe']
        })
        let stdout = '', stderr = ''
        const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} ; rej(new Error('MCP EOF drain timed out; stderr=' + stderr.slice(-300))) }, 12000)
        child.stdout.on('data', (d) => { stdout += d.toString('utf8') })
        child.stderr.on('data', (d) => { stderr += d.toString('utf8') })
        child.on('close', (code) => { clearTimeout(timer); if (code === 0) { res(stdout) } else { rej(new Error('MCP exit ' + code + ': ' + stderr.slice(-400))) } })
        child.stdin.end(reqs.join('\n'))
      })
      const lines = outText.split('\n').filter(l => l.trim().startsWith('{')).map(l => JSON.parse(l))
      const byId = new Map(lines.map(x => [x.id, x]))
      assert(byId.has(101) && byId.has(102) && byId.has(103), '应收到 id 101/102/103 全部响应，实际 ids=' + [...byId.keys()].join(','))
      const hText = (byId.get(102).result && byId.get(102).result.content && byId.get(102).result.content[0].text) || ''
      const dText = (byId.get(103).result && byId.get(103).result.content && byId.get(103).result.content[0].text) || ''
      ok(!byId.get(102).result.isError && hText.includes('"alive": 3') || hText.includes('"alive":3'), 'EOF 后 imrocket_node_health 返回完整慢响应')
      ok(hText.includes('mock-fast'), 'EOF 后 health 文本包含测速结果')
      ok(!byId.get(103).result.isError && dText.includes('77'), 'EOF 后无末尾换行的 imrocket_test_delay 也完整返回')
    } finally {
      await new Promise(r => server.close(r))
      try { fs.unlinkSync(sockPath) } catch {}
    }
  })

  console.log('\n==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
}
main().catch((e) => { console.log('FATAL ' + (e && e.stack)); process.exit(1) })
