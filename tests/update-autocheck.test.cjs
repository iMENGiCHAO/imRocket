'use strict'
// v2.0.2 更新巡检与版本发布链路门禁：应用/内核自动检查、全局提示、发布工作流与版本同步脚本
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0
function ok(cond, label) {
  if (cond) { pass++; console.log('  PASS ' + label) } else { fail++; console.log('  FAIL ' + label) }
}

const worker = read('src/worker/index.ts')
ok(worker.includes("if (cmd === 'core-check-update')") && worker.includes('fetchLatestCoreRelease') && !worker.slice(worker.indexOf("if (cmd === 'core-check-update')"), worker.indexOf("if (cmd === 'core-update-download')")).includes('downloadCoreAsset'), 'worker 提供只查版本不下载的 core-check-update')

const engine = read('native/shell/Engine.swift')
ok(engine.includes('private func autoCheckUpdates()') && engine.includes('deadline: .now() + 25, repeating: 6 * 3600') && engine.includes('startAppUpdateCheck(silent: true)') && engine.includes('startKernelUpdateCheck(interactive: false)'), '原生壳启动 25 秒后自动巡检应用与内核，之后每 6 小时一次')
ok(engine.includes('func startKernelUpdateCheck(interactive: Bool = true)') && engine.includes('"phase": "available"') && engine.includes('core-check-update'), '原生壳后台内核检查发布 available 状态')
ok(engine.includes('NSApp.dockTile.badgeLabel = "1"') && engine.includes('NSApp.dockTile.badgeLabel = nil'), '发现应用新版本时设置 Dock 角标，已是最新/开始安装时清除')
ok(engine.includes('if preCheck.ok') && engine.includes('!AppUpdater.isNewerVersion(latest, than: currentBefore)'), '内核更新前先做轻量预检查，已是最新不再下载安装包')

const ui = read('native/shell/AppUI.swift')
ok(ui.includes('private struct UpdateNoticeBar') && ui.includes('UpdateNoticeBar(engine: engine, hidden: tabs.tab == .settings)'), '主窗口有全局更新提示条并在设置页隐藏')
ok(ui.includes('settingsHasUpdate') && ui.includes('更新内核 v\\(kernelUpdateLatest)') && ui.includes('发现新内核版本'), '设置 tab 有更新红点，设置页支持内核新版提示')
ok(ui.includes('Button(appUpdateBusy ? "检查中…" : "检查更新") { engine.startAppUpdateCheck() }'), '手动检查更新入口保留')

const appVue = read('src/renderer/src/App.vue')
ok(appVue.includes('autoCheckUpdates') && appVue.includes('}, 25000)') && appVue.includes('6 * 3600 * 1000'), 'Studio 渲染层启动后自动巡检应用与内核')
ok(appVue.includes("new CustomEvent('xhj-check-core-update')"), 'Studio 自动提示可跳转设置页并触发内核检查')

const dmg = read('.github/workflows/release-dmg.yml')
ok(dmg.includes('release:\n    types: [published]') && dmg.includes('update-release-manifest.py') && dmg.includes("REQUIRE_ASSET: '1'"), 'Release 发布后自动构建 DMG 并生成 latest.json')
ok(fs.existsSync(path.join(ROOT, '.github/scripts/update-release-manifest.py')), '共享 latest.json 生成脚本存在')
const manifest = read('.github/scripts/update-release-manifest.py')
ok(manifest.includes('skip manifest (release-dmg may still be building)') && manifest.includes('["gh", "release", "upload"'), 'manifest 脚本在 DMG 未就绪时跳过并上传 latest.json')

const bump = read('scripts/bump-version.mjs')
ok(bump.includes("fs.writeFileSync(path.join(root, rel), text)") && bump.includes('pending.set') && read('package.json').includes('"version:bump"'), '版本同步脚本先校验全部锚点再统一落盘，并接入 npm scripts')

console.log(`\nPASS=${pass} FAIL=${fail}`)
process.exit(fail ? 1 : 0)