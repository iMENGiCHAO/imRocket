/* 跨平台适配回归测试：Windows 注册表代理 / Linux gsettings 代理 / 归一化基线 / Windows 内核命令识别
 * 运行: node tests/platform-adapters.test.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-platform-'))
process.env.IMROCKET_TEST_USERDATA = tmp

async function bundle(entry, outName) {
  const out = path.join(tmp, outName)
  await esbuild.build({
    entryPoints: [path.join(base, entry)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: out,
    plugins: [{
      name: 'stub-electron',
      setup(b) {
        b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'module.exports={app:{getPath:()=>process.env.IMROCKET_TEST_USERDATA}}', loader: 'js' }))
      }
    }]
  })
  return require(out)
}

let pass = 0, fail = 0
const failures = []
async function test(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name) } catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function eq(a, b, m) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }

function makeWinExec(initial) {
  const store = new Map(Object.entries(initial))
  const calls = []
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '))
    if (cmd === 'reg') {
      const op = args[0]
      if (op === 'query') {
        const name = args[3]
        if (!store.has(name)) throw new Error('ERROR: The system was unable to find the specified registry key or value.')
        const raw = store.get(name)
        const type = name === 'ProxyEnable' ? 'REG_DWORD' : 'REG_SZ'
        const value = name === 'ProxyEnable' ? (raw === '1' ? '0x1' : '0x0') : raw
        return '\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\r\n    ' + name + '    ' + type + '    ' + value + '\r\n\r\n'
      }
      if (op === 'add') {
        store.set(args[args.indexOf('/v') + 1], args[args.indexOf('/d') + 1])
        return ''
      }
      if (op === 'delete') {
        store.delete(args[args.indexOf('/v') + 1])
        return ''
      }
    }
    if (cmd === 'powershell.exe') return ''
    throw new Error('unexpected command: ' + cmd)
  }
  return { exec, store, calls }
}

function makeLinuxExec(initial) {
  const store = new Map(Object.entries(initial))
  const calls = []
  const exec = async (cmd, args) => {
    if (cmd !== 'gsettings') throw new Error('unexpected command: ' + cmd)
    calls.push(args.join(' '))
    if (args[0] === 'get') {
      if (!store.has(args[2])) throw new Error('gsettings not available')
      return store.get(args[2])
    }
    if (args[0] === 'set') {
      store.set(args[2], args[3])
      return ''
    }
    throw new Error('bad gsettings args')
  }
  return { exec, store, calls }
}

;(async () => {
  const sp = await bundle('src/main/sysproxy.ts', 'sysproxy.cjs')
  const kernel = await bundle('src/main/kernel.ts', 'kernel.cjs')
  await test('Windows 解析 reg query 值 / ProxyServer 两种格式', () => {
    eq(sp.parseRegQueryValue('    ProxyEnable    REG_DWORD    0x1\r\n', 'ProxyEnable'), '0x1')
    eq(sp.parseRegQueryValue('    ProxyServer    REG_SZ    127.0.0.1:7897\r\n', 'ProxyServer'), '127.0.0.1:7897')
    eq(sp.parseRegQueryValue('', 'ProxyServer'), null)
    eq(sp.parseWindowsProxyServer('127.0.0.1:7897').https, { host: '127.0.0.1', port: 7897 })
    const multi = sp.parseWindowsProxyServer('http=127.0.0.1:7897;https=127.0.0.1:7898;socks=127.0.0.1:7899')
    eq(multi.http, { host: '127.0.0.1', port: 7897 })
    eq(multi.https, { host: '127.0.0.1', port: 7898 })
    eq(multi.socks, { host: '127.0.0.1', port: 7899 })
  })

  await test('Windows 快照/开启/还原：保留远端原代理与 ProxyOverride', async () => {
    const fake = makeWinExec({ ProxyEnable: '0', ProxyServer: '10.0.0.8:8080', ProxyOverride: '<local>;*.corp' })
    const snap = await sp.snapshotPlatformProxy('win32', fake.exec)
    eq(snap.service, sp.WIN_PROXY_SERVICE)
    ok(!snap.http.enabled && snap.http.server === '10.0.0.8' && snap.http.port === 8080, 'disabled remote proxy should be preserved')
    eq(snap.proxyOverride, '<local>;*.corp')
    await sp.applyPlatformProxy(snap, 'win32', fake.exec)
    eq(fake.store.get('ProxyEnable'), '0')
    const desired = { ...snap, http: { enabled: true, server: '127.0.0.1', port: 7897 }, https: { enabled: true, server: '127.0.0.1', port: 7897 }, socks: { enabled: true, server: '127.0.0.1', port: 7897 } }
    await sp.applyPlatformProxy(desired, 'win32', fake.exec)
    eq(fake.store.get('ProxyEnable'), '1')
    eq(fake.store.get('ProxyServer'), 'http=127.0.0.1:7897;https=127.0.0.1:7897;socks=127.0.0.1:7897')
    ok(fake.calls.some((c) => c.startsWith('powershell.exe ') && c.includes('-EncodedCommand')), 'WinINet refresh not called')
    const now = await sp.snapshotPlatformProxy('win32', fake.exec)
    ok(now.http.enabled && now.http.port === 7897 && now.https.enabled && now.socks.enabled, 'proxy should read back enabled')
    const baseline = sp.normalizeBaselineSnapshot([snap], 7897)[0]
    await sp.applyPlatformProxy(baseline, 'win32', fake.exec)
    eq(fake.store.get('ProxyEnable'), '0')
    eq(fake.store.get('ProxyServer'), 'http=10.0.0.8:8080;https=10.0.0.8:8080;socks=10.0.0.8:8080')
    eq(fake.store.get('ProxyOverride'), '<local>;*.corp')
  })

  await test('Windows 基线归一化：清掉指向本应用端口的残留，保留远端代理', () => {
    const raw = [{ service: sp.WIN_PROXY_SERVICE, http: { enabled: false, server: '127.0.0.1', port: 7897 }, https: { enabled: false, server: '', port: 0 }, socks: { enabled: false, server: '', port: 0 }, proxyOverride: '<local>' }]
    const out = sp.normalizeBaselineSnapshot(raw, 7897)[0]
    eq(out.http, { enabled: false, server: '', port: 0 })
    eq(out.proxyOverride, '<local>')
  })

  await test('Linux 解析 gsettings 值', () => {
    eq(sp.parseGsettingsValue("'manual'\n"), 'manual')
    eq(sp.parseGsettingsValue('int32 7897\n'), '7897')
    eq(sp.parseGsettingsValue("''\n"), '')
    eq(sp.parseGsettingsValue("'127.0.0.1'\n"), '127.0.0.1')
  })

  await test('Linux 快照/开启/还原：按先地址端口后模式写入', async () => {
    const init = {
      mode: "'none'", 'http.host': "''", 'http.port': '0',
      'https.host': "''", 'https.port': '0', 'socks.host': "''", 'socks.port': '0'
    }
    const fake = makeLinuxExec(init)
    const snap = await sp.snapshotPlatformProxy('linux', fake.exec)
    ok(!snap.http.enabled && snap.mode === 'none', 'initial should be disabled')
    const desired = { ...snap, http: { enabled: true, server: '127.0.0.1', port: 7897 }, https: { enabled: true, server: '127.0.0.1', port: 7897 }, socks: { enabled: true, server: '127.0.0.1', port: 7897 }, mode: 'manual' }
    await sp.applyPlatformProxy(desired, 'linux', fake.exec)
    eq(fake.store.get('mode'), "'manual'")
    eq(fake.store.get('http.host'), "'127.0.0.1'")
    eq(fake.store.get('http.port'), '7897')
    const setModeIdx = fake.calls.findIndex((c) => c.includes(" mode 'manual'"))
    const setHostIdx = fake.calls.findIndex((c) => c.includes(" http.host '127.0.0.1'"))
    ok(setModeIdx > setHostIdx && setHostIdx >= 0, 'mode must be written after host/port')
    const now = await sp.snapshotPlatformProxy('linux', fake.exec)
    ok(now.http.enabled && now.http.port === 7897 && now.mode === 'manual', 'proxy should read back enabled')
    const baseline = sp.normalizeBaselineSnapshot([snap], 7897)[0]
    eq(baseline.mode, 'none')
    await sp.applyPlatformProxy(baseline, 'linux', fake.exec)
    eq(fake.store.get('mode'), "'none'")
    eq(fake.store.get('http.host'), "''")
    eq(fake.store.get('http.port'), '0')
  })

  await test('Linux 基线归一化：auto 模式保留、manual 本机残留退回 none', () => {
    const auto = [{ service: sp.GNOME_PROXY_SERVICE, mode: 'auto', http: { enabled: false, server: '127.0.0.1', port: 7897 }, https: { enabled: false, server: '', port: 0 }, socks: { enabled: false, server: '', port: 0 } }]
    eq(sp.normalizeBaselineSnapshot(auto, 7897)[0].mode, 'auto')
    const manual = [{ service: sp.GNOME_PROXY_SERVICE, mode: 'manual', http: { enabled: true, server: '127.0.0.1', port: 7897 }, https: { enabled: true, server: '127.0.0.1', port: 7897 }, socks: { enabled: true, server: '127.0.0.1', port: 7897 } }]
    const out = sp.normalizeBaselineSnapshot(manual, 7897)[0]
    ok(!out.http.enabled && !out.https.enabled && !out.socks.enabled, 'own proxy should be cleared')
    eq(out.mode, 'none')
  })

  await test('Linux 缺少 gsettings 时返回明确中文错误', async () => {
    const exec = async () => { throw new Error('spawn gsettings ENOENT') }
    let msg = ''
    try { await sp.snapshotPlatformProxy('linux', exec) } catch (e) { msg = e.message }
    ok(msg.includes('GNOME') && msg.includes('gsettings'), 'error should explain missing GNOME proxy interface: ' + msg)
    let msg2 = ''
    try { await sp.applyPlatformProxy({ service: sp.GNOME_PROXY_SERVICE, http: { enabled: true, server: '127.0.0.1', port: 7897 }, https: { enabled: true, server: '127.0.0.1', port: 7897 }, socks: { enabled: true, server: '127.0.0.1', port: 7897 } }, 'linux', exec) } catch (e) { msg2 = e.message }
    ok(msg2.includes('GNOME') && msg2.includes('7897'), 'apply error should mention GNOME and port: ' + msg2)
  })

  await test('Windows 内核命令行识别：路径分隔符、引号路径与 .exe', () => {
    const home = 'C:\\Users\\Alice\\AppData\\Roaming\\iMrocket'
    const cmd = '"C:\\Users\\Alice\\AppData\\Local\\Programs\\iMrocket\\resources\\bin\\mihomo-x64.exe" -d "C:\\Users\\Alice\\AppData\\Roaming\\iMrocket" -f "C:\\Users\\Alice\\AppData\\Roaming\\iMrocket\\config.yaml"'
    ok(kernel.isMihomoCoreCommand(cmd), 'mihomo.exe with quotes should be recognized')
    ok(kernel.isOwnedCoreCommand(cmd, [home]), 'owned core with quoted home should be recognized')
    ok(!kernel.isOwnedCoreCommand(cmd, ['C:\\Users\\Bob\\AppData\\Roaming\\iMrocket']), 'other user home must not match')
    const sb = '"C:\\Apps\\iMrocket\\sing-box-x64.exe" -D "C:\\Users\\Alice\\AppData\\Roaming\\iMrocket" -c "C:\\Users\\Alice\\AppData\\Roaming\\iMrocket\\config.json" run'
    ok(kernel.isOwnedCoreCommand(sb, [home]), 'sing-box.exe should be recognized')
  })

  await test('跨平台接线：菜单 / 自启 / TUN 护栏 / 宽屏布局', () => {
    const menu = fs.readFileSync(path.join(base, 'src/main/app-menu.ts'), 'utf-8')
    ok(menu.includes("label: L('文件', 'File')") && menu.includes('CommandOrControl+Q'), 'non-mac File menu missing')
    const auto = fs.readFileSync(path.join(base, 'src/main/autostart.ts'), 'utf-8')
    ok(auto.includes("'autostart'") && auto.includes('imrocket.desktop') && auto.includes('desktopExecQuote'), 'Linux autostart missing')
    const tun = fs.readFileSync(path.join(base, 'src/main/tun-guard.ts'), 'utf-8')
    ok(tun.includes("process.platform !== 'darwin' && process.platform !== 'win32'") && tun.includes('TUN 模式当前支持 macOS / Windows'), 'TUN platform guard missing')
    const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
    ok(idx.includes("process.platform === 'darwin'") && idx.includes('autoHideMenuBar') && idx.includes("process.platform !== 'darwin'"), 'window platform switch missing')
    ok(idx.includes("winPing ? 'ping'") && idx.includes('time[=<]'), 'cross-platform ping missing')
  })

  await test('跨平台更新解析：latest.json 按平台选择，不把 DMG 当 Windows/Linux 更新包', async () => {
    const updater = await bundle('src/main/updater.ts', 'updater.cjs')
    const manifest = {
      version: '2.0.4',
      notes: 'notes',
      platforms: {
        darwin: { url: 'https://example.com/iMrocket-2.0.4-universal.dmg', sha256: 'a'.repeat(64), size: 100 },
        win32: { url: 'https://example.com/iMrocket-2.0.4-win-x64.zip', sha256: 'b'.repeat(64), size: 200 },
        linux: { url: 'https://example.com/iMrocket-2.0.4-linux-x64.AppImage', sha256: 'c'.repeat(64), size: 300 },
      }
    }
    eq(updater.parseFeed(manifest, 'x64', 'win32').url, manifest.platforms.win32.url)
    eq(updater.parseFeed(manifest, 'x64', 'linux').url, manifest.platforms.linux.url)
    eq(updater.parseFeed(manifest, 'x64', 'darwin').url, manifest.platforms.darwin.url)
    eq(updater.parseFeed(manifest, 'x64', 'freebsd'), null, 'unknown platform must not fall back to DMG')
    // 旧版只有顶层 dmg 的 manifest：macOS 仍能读取
    eq(updater.parseFeed({ version: '2.0.3', url: 'https://example.com/a.dmg', sha256: 'd'.repeat(64) }, 'x64', 'darwin').url, 'https://example.com/a.dmg')
    const gh = {
      tag_name: 'v2.0.4',
      assets: [
        { name: 'iMrocket-2.0.4-universal.dmg', browser_download_url: 'https://example.com/a.dmg', digest: 'sha256:' + '1'.repeat(64), size: 1 },
        { name: 'iMrocket-2.0.4-win-x64-setup.exe', browser_download_url: 'https://example.com/setup.exe', digest: 'sha256:' + '2'.repeat(64), size: 1 },
        { name: 'iMrocket-2.0.4-win-x64.zip', browser_download_url: 'https://example.com/win.zip', digest: 'sha256:' + '3'.repeat(64), size: 3 },
        { name: 'iMrocket-2.0.4-linux-x64.AppImage', browser_download_url: 'https://example.com/linux.AppImage', digest: 'sha256:' + '4'.repeat(64), size: 4 },
      ]
    }
    eq(updater.parseGitHubRelease(gh, 'x64', 'win32').url, 'https://example.com/win.zip')
    eq(updater.parseGitHubRelease(gh, 'x64', 'linux').url, 'https://example.com/linux.AppImage')
    eq(updater.parseGitHubRelease(gh, 'x64', 'darwin').url, 'https://example.com/a.dmg')
    eq(updater.parseGitHubRelease({ tag_name: 'v2.0.4', assets: [gh.assets[0]] }, 'x64', 'win32'), null, 'release without win assets must not offer DMG')
  })

  await test('Windows / Linux 内核更新资产：mihomo zip 与 sing-box zip 可解析', async () => {
    const cu = await bundle('src/main/core-updater.ts', 'core-updater.cjs')
    const gh = {
      tag_name: 'v1.19.36',
      assets: [
        { name: 'mihomo-windows-amd64-v1.19.36.zip', browser_download_url: 'https://example.com/mihomo.zip', digest: 'sha256:' + 'a'.repeat(64), size: 10 },
        { name: 'mihomo-linux-amd64-v1.19.36.gz', browser_download_url: 'https://example.com/mihomo.gz', digest: 'sha256:' + 'b'.repeat(64), size: 10 },
      ]
    }
    eq(cu.parseGhRelease(gh, 'windows-amd64', 'mihomo').assetName, 'mihomo-windows-amd64-v1.19.36.zip')
    eq(cu.parseGhRelease(gh, 'linux-amd64', 'mihomo').assetName, 'mihomo-linux-amd64-v1.19.36.gz')
    const sb = {
      tag_name: 'v1.14.12',
      assets: [
        { name: 'sing-box-1.14.12-windows-amd64.zip', browser_download_url: 'https://example.com/sb.zip', digest: 'sha256:' + 'c'.repeat(64), size: 10 },
        { name: 'sing-box-1.14.12-linux-amd64.tar.gz', browser_download_url: 'https://example.com/sb.tar.gz', digest: 'sha256:' + 'd'.repeat(64), size: 10 },
      ]
    }
    eq(cu.parseGhRelease(sb, 'windows-amd64', 'singbox').assetName, 'sing-box-1.14.12-windows-amd64.zip')
    eq(cu.parseGhRelease(sb, 'linux-amd64', 'singbox').assetName, 'sing-box-1.14.12-linux-amd64.tar.gz')
  })

  await test('跨平台更新安装：Windows zip 校验/脚本、Linux 非 AppImage 明确拒绝', async () => {
    const pu = await bundle('src/main/platform-updater.ts', 'platform-updater.cjs')
    const badZip = path.join(tmp, 'bad.zip')
    fs.writeFileSync(badZip, 'not a zip')
    const r = pu.validateWindowsUpdateFile(badZip)
    ok(!r.ok && r.reason, 'bad zip must be rejected')
    const goodZip = path.join(tmp, 'good.zip')
    const buf = Buffer.alloc(2048, 0)
    buf[0] = 0x50; buf[1] = 0x4b; buf[2] = 0x03; buf[3] = 0x04
    fs.writeFileSync(goodZip, buf)
    ok(pu.validateWindowsUpdateFile(goodZip).ok, 'zip magic should pass')
    const script = pu.buildWindowsUpdateScript()
    ok(script.includes('WaitForExit') && script.includes('Expand-Archive') && script.includes('Start-Process'), 'helper script incomplete')
    const fakeAppImage = path.join(tmp, 'iMrocket.AppImage')
    fs.writeFileSync(fakeAppImage, 'x')
    const lr = pu.installLinuxAppImageUpdate(path.join(tmp, 'missing.AppImage'), fakeAppImage)
    ok(!lr.ok && lr.reason.includes('不存在'), 'missing file should be rejected')
    const lr2 = pu.installLinuxAppImageUpdate(fakeAppImage, '')
    ok(!lr2.ok && lr2.reason.includes('AppImage'), 'non-AppImage runtime should get clear guidance')
  })

  await test('Windows 兼容：process.getuid 防御与真实启动冒烟位置', async () => {
    const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf8')
    ok(!idx.includes('process.getuid!('), 'index.ts 不得直接调用 Windows 不存在的 process.getuid()')
    ok(idx.includes("typeof process.getuid === 'function'") && idx.includes("path.join(os.tmpdir(), 'imrocket-global-studio-'"), 'Studio 全局锁路径必须跨平台安全')
    const readyAt = idx.indexOf('app.whenReady().then')
    const smokeAt = idx.indexOf("process.argv.includes('--smoke-test')")
    ok(readyAt > 0 && smokeAt > readyAt, '打包冒烟必须在真实模块初始化与 whenReady 之后执行，不能提前退出掩盖启动异常')
    const core = fs.readFileSync(path.join(base, 'src/main/core.ts'), 'utf8')
    const bare = core.split('\n').filter((l) => /process\.get(uid|euid)\(\)/.test(l) && !l.includes('typeof process.getu'))
    ok(bare.length === 0, 'core.ts 存在未防御的 process.getuid/geteuid: ' + bare.join(' | '))
  })

  await test('Windows 图标一致性：ICO 多尺寸、安装器/窗口/托盘统一来源', async () => {
    const ico = fs.readFileSync(path.join(base, 'build/icon.ico'))
    ok(ico[0] === 0 && ico[1] === 0 && ico[2] === 1 && ico[3] === 0, 'icon.ico 必须是合法 ICO')
    const count = ico.readUInt16LE(4)
    ok(count >= 6, 'icon.ico 应包含多种尺寸，实际 ' + count)
    const winCfg = fs.readFileSync(path.join(base, 'electron-builder.win.yml'), 'utf8')
    ok(/win:\n\s+icon: build\/icon\.ico/.test(winCfg), 'Windows exe 必须显式使用 icon.ico')
    ok(winCfg.includes('installerIcon: build/icon.ico') && winCfg.includes('uninstallerIcon: build/icon.ico'), 'NSIS 安装/卸载图标必须使用 icon.ico')
    ok(winCfg.includes('to: icon.ico'), '安装包资源必须携带 icon.ico')
    const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf8')
    ok(idx.includes("process.platform === 'win32' ? 'icon.ico' : 'icon.png'"), 'Windows 主窗口必须加载 icon.ico')
    ok(idx.includes("app.setAppUserModelId('com.imengichao.imrocket')"), 'Windows 必须设置固定 AppUserModelID')
    const tray = fs.readFileSync(path.join(base, 'src/main/tray.ts'), 'utf8')
    ok(tray.includes('desktopAppTrayIcon') && tray.includes("process.platform !== 'darwin'"), 'Windows/Linux 托盘必须复用彩色应用图标')
  })

  await test('启动自动接管：Windows/Linux 不受 macOS 专属命令阻断，跨平台命令路径适配', async () => {
    const tgSrc = fs.readFileSync(path.join(base, 'src/main/tun-guard.ts'), 'utf8')
    ok(tgSrc.includes("if (platform !== 'darwin')") && tgSrc.includes('probeFailed: false'), '非 macOS 的 TUN 占用探测必须直接返回可继续状态')
    ok(tgSrc.includes("process.platform === 'win32' ? 'curl.exe' : '/usr/bin/curl'"), '出口 IP 探测必须适配 Windows curl.exe')
    const scSrc = fs.readFileSync(path.join(base, 'src/main/script.ts'), 'utf8')
    ok(scSrc.includes("const curlBin = process.platform === 'win32' ? 'curl.exe' : '/usr/bin/curl'"), '脚本引擎 Worker 内必须适配 Windows curl.exe')
    ok(!scSrc.includes("spawnSync('/usr/bin/curl'"), '脚本引擎不得写死 /usr/bin/curl')
  })

  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  console.log('\nPASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log(failures.join('\n')); process.exit(1) }
})().catch((e) => { console.error(e); process.exit(1) })