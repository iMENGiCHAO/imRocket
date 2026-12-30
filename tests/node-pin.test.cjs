// 节点锁定（固定出口 IP）与智能选优互斥：静态接线 + 托盘文案验证
const fs = require('fs')
const path = require('path')
const root = path.join(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8')
let pass = 0, fail = 0
function ok(name, cond) { if (cond) { pass++; console.log('  PASS ' + name) } else { fail++; console.log('  FAIL ' + name) } }

const idx = read('src/main/index.ts')
const hg = read('src/main/health-guard.ts')
const pre = read('src/preload/index.ts')
const state = read('src/renderer/src/state.ts')
const home = read('src/renderer/src/views/HomeView.vue')
const nodes = read('src/renderer/src/views/NodesView.vue')
const groups = read('src/renderer/src/views/GroupsView.vue')
const app = read('src/renderer/src/App.vue')
const appui = read('native/shell/AppUI.swift')
const engine = read('native/shell/Engine.swift')
let trayFmt = null
try {
  const ts = require('typescript')
  const src = read('src/main/tray-format.ts')
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const m = { exports: {} }
  new Function('exports', 'module', js)(m.exports, m)
  trayFmt = m.exports
} catch { /* typescript 不可用时跳过文案断言 */ }

const checks = [
  ['健康守护识别锁定并保持系统代理', /isNodePinned/.test(hg) && /pinned-hold/.test(hg)],
  ['主进程 IPC node:pin / node:unpin', /ipcMain\.handle\('node:pin'/.test(idx) && /ipcMain\.handle\('node:unpin'/.test(idx)],
  ['主组选真实节点即写入 pinnedNode', /async function handleProxySelection/.test(idx) && /pinnedNode: target/.test(idx)],
  ['选择 AUTO/策略组时解除锁定', /if \(pinnedNodeName\(\)\) \{\s*updateSettings\(\(cur: any\) => \(\{ \.\.\.cur, pinnedNode: '' \}\)\)/.test(idx)],
  ['启动/热重载后恢复锁定节点', /restorePinnedSelection\(\)/.test(idx) && idx.split('restorePinnedSelection()').length >= 4],
  ['后台智能选优遇到锁定直接跳过', /if \(!coreState\.running \|\| pinnedNodeName\(\)\) return/.test(idx)],
  ['立即智能选优在锁定时拒绝覆盖', /节点已锁定，请先解除锁定/.test(idx)],
  ['预加载暴露 pinNode / unpinNode', /pinNode:/.test(pre) && /unpinNode:/.test(pre)],
  ['前端选择节点不再弹成功 toast', !/toast\('已切换节点/.test(state) && !/toast\('已连接节点：/.test(home)],
  ['首页状态卡显示已锁定并可解除', /sr-pin-badge/.test(home) && /handleUnpin/.test(home)],
  ['首页节点行显示已锁定徽标', /node-pin-tag/.test(home)],
  ['节点页显示锁定徽标与解除入口', /node-pin-tag/.test(nodes) && /node-pin-btn/.test(nodes)],
  ['策略组页展示锁定节点并禁用立即选优', /smart-pick-pin/.test(groups) && /!!pinName/.test(groups)],
  ['侧栏显示当前节点锁定徽标', /ws-pin-badge/.test(app)],
  ['Mac 原生 UI 读取 uiPinnedNode 且可解除', /uiPinnedNode/.test(appui) && /unpinCurrentNode/.test(engine)],
  ['Mac 原生选择节点不再弹成功提示', !/已切换到 .*（已固定）/.test(appui)],
  ['Mac 菜单栏提示带锁定状态', /已锁定：\\\(pin\)/.test(appui)],
]
checks.forEach(([n, c]) => ok(n, c))
if (trayFmt) {
  const lockedZh = trayFmt.formatTrayTooltip({ connected: true, tun: false, lang: 'zh', pinned: true })
  const lockedEn = trayFmt.formatTrayTooltip({ connected: true, tun: false, lang: 'en', pinned: true })
  ok('托盘提示中文显示节点已锁定', lockedZh.includes('节点已锁定'))
  ok('托盘提示英文显示 Node pinned', lockedEn.includes('Node pinned'))
}
console.log('\n====================')
console.log('PASS=' + pass + ' FAIL=' + fail)
process.exit(fail ? 1 : 0)
