// v1.1 原生 SwiftUI/AppKit 菜单栏伴侣 + 集成静态门禁
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
let passed = 0, failed = 0
function ok(name, cond, detail) {
  if (cond) { passed++; console.log('PASS ' + name) }
  else { failed++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8') }

const swift = read('native/menubar.swift')
ok('Swift 源码使用 AppKit + SwiftUI', swift.includes('import AppKit') && swift.includes('import SwiftUI'))
ok('使用 NSStatusItem + NSPopover 原生菜单栏组件', swift.includes('NSStatusItem') && swift.includes('NSPopover'))
ok('通过 Unix Socket HTTP 访问控制通道', swift.includes('AF_UNIX') && swift.includes('sockaddr_un') && swift.includes('connect(fd'))
ok('调用 /status /nodes /ping 与控制动作', ['"/status"', '"/nodes"', '"/ping"', '"/on"', '"/off"', '"/mode"', '"/node"', '"/show"'].every((s) => swift.includes(s)))
ok('菜单栏图标使用与主应用统一的火箭图标资源', swift.includes('tray-normal.png') && !swift.includes('paperplane') && swift.includes('rocketTrayIcon'))
ok('提供路由模式与节点切换绑定', swift.includes('store.setMode') && swift.includes('store.selectNode'))
ok('打开主窗口回退到 com.imengichao.imrocket', swift.includes('com.imengichao.imrocket'))
ok('界面书面用名为 iMrocket', swift.includes('Text("iMrocket")') && !swift.includes('梦火箭'))

const mb = path.join(ROOT, 'resources/bin/imrocket-menubar')
ok('随包菜单栏二进制存在', fs.existsSync(mb))
if (fs.existsSync(mb)) {
  const info = execFileSync('/usr/bin/file', ['-b', mb], { encoding: 'utf8' })
  ok('菜单栏二进制为 x86_64 + arm64 通用二进制', info.includes('x86_64') && info.includes('arm64'), info.trim())
  ok('菜单栏二进制具备可执行权限', (fs.statSync(mb).mode & 0o111) !== 0)
}

const prep = read('scripts/prepare-arch-bins.cjs')
const after = read('scripts/after-pack.cjs')
ok('prepare-arch-bins 纳入菜单栏与 MCP 脚本', prep.includes("'imrocket-menubar'") && prep.includes("'imrocket-mcp'") && prep.includes("'imrocket-mcp.cjs'"))
ok('afterPack 校验菜单栏通用二进制与 MCP 脚本', after.includes("'imrocket-menubar': ['x86_64', 'arm64']") && after.includes("'imrocket-mcp.cjs'"))
ok('afterPack 校验 GeoLite2-Country 与 sing-box 规则集', after.includes('GeoLite2-Country.mmdb') && after.includes('singbox/geosite-cn.srs'))

const mbt = read('src/main/menubar.ts')
ok('主进程菜单栏管理器按设置启停', mbt.includes('spawn(bin') && mbt.includes('stopMenubar') && mbt.includes('syncMenubar'))
const idx = read('src/main/index.ts')
ok('index.ts 接入菜单栏启动/设置/退出清理', idx.includes('startMenubar()') && idx.includes('syncMenubar(!!next.menubarEnabled)') && idx.includes('stopMenubar()'))
const store = read('src/main/store.ts')
ok('设置默认关闭 menubarEnabled', /menubarEnabled\??: boolean/.test(store) && /menubarEnabled:\s*false/.test(store))
const sv = read('src/renderer/src/views/SettingsView.vue')
ok('设置页提供原生菜单栏开关', sv.includes('原生菜单栏伴侣') && sv.includes('toggleMenubar'))

ok('GeoLite2-Country.mmdb 已入库', fs.existsSync(path.join(ROOT, 'resources/geo/GeoLite2-Country.mmdb')) && fs.statSync(path.join(ROOT, 'resources/geo/GeoLite2-Country.mmdb')).size > 1024 * 1024)
ok('sing-box 规则集目录存在 geosite-cn.srs / geoip-cn.srs', fs.existsSync(path.join(ROOT, 'resources/geo/singbox/geosite-cn.srs')) && fs.existsSync(path.join(ROOT, 'resources/geo/singbox/geoip-cn.srs')))

console.log(`\nPASS=${passed} FAIL=${failed}`)
process.exit(failed === 0 ? 0 : 1)
