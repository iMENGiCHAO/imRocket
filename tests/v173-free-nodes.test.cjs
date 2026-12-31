/**
 * 免费节点池已下线：门禁验证旧模块 / IPC / UI / MCP 工具 / worker 命令全部移除，
 * 旧数据在启动迁移里清理；手动单节点分享链接仍走「添加订阅 / 节点」直接导入。
 */
const fs = require('node:fs')
const path = require('node:path')
const base = path.resolve(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(base, rel), 'utf8')
let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('  PASS ' + m) } else { fail++; console.log('  FAIL ' + m) } }

async function main() {
  ok(!fs.existsSync(path.join(base, 'src/main/free-nodes.ts')), '免费节点池主进程模块已删除')
  const idx = read('src/main/index.ts')
  ok(!idx.includes("ipcMain.handle('free:") && !idx.includes("from './free-nodes'"), '主进程不再注册免费池 IPC 或引用免费池模块')
  const pre = read('src/preload/index.ts')
  const env = read('src/renderer/src/env.d.ts')
  ok(!pre.includes('freePoolStatus') && !pre.includes('freeSources') && !env.includes('freePoolStatus'), 'preload/env 不再暴露免费池接口')
  const subsVue = read('src/renderer/src/views/SubsView.vue')
  ok(!subsVue.includes('免费节点池') && !subsVue.includes('freePoolRefresh') && !subsVue.includes('freeSourcesOpen'), 'Studio 订阅页不再有免费节点池卡片与源管理')
  const worker = read('src/worker/index.ts')
  ok(!worker.includes("cmd === 'free-pool'") && !worker.includes("cmd === 'free-sources'") && !worker.includes("free-nodes"), 'worker 不再支持免费池命令')
  const ui = read('native/shell/AppUI.swift')
  ok(!ui.includes('免费节点池') && !ui.includes('refreshFreePool') && !ui.includes('freeSourcesView') && !ui.includes('loadFreeSources'), '原生订阅页不再有免费节点池卡片与源管理')
  const eng = read('native/shell/Engine.swift')
  ok(!eng.includes('refreshFreePool') && !eng.includes('loadFreeSources') && eng.includes('purgeLegacyFreePoolData()'), '原生 Engine 移除免费池方法并在启动时清理旧数据')
  ok(eng.includes('if migratedFreePool {') && eng.includes('runWorkerWrite(["rebuild"], timeout: 90)'), '旧免费池清理后立即重建配置，不沿用含旧池节点的 config.yaml')
  ok(eng.includes('["import-sub", "--content", url') && ui.includes('"vless://", "vmess://", "trojan://"'), '原生「添加订阅」支持直接粘贴单节点分享链接导入')
  const mcp = read('resources/bin/imrocket-mcp.cjs')
  ok(!mcp.includes('imrocket_free_') && !mcp.includes("'collect-free-sources'"), 'MCP 脚本不再暴露免费源工具与提示词')
  const sub = read('src/main/subscription.ts')
  ok(sub.includes("x.id === 'free-pool'") && !sub.includes("x.name === '免费节点池'") && sub.includes('migrateLegacySubscriptions') && sub.includes('withFileLock(subsLockFile()'), 'JS 侧迁移按 id 清理旧 free-pool 内置订阅且不误删同名订阅，落盘走文件锁')
  const refs = read('src/main/node-refs.ts')
  ok(refs.includes('pruneDanglingSettingsNodeRefs') && worker.includes('sanitizeDanglingSettingsRefs') && worker.includes('migrateLegacySubscriptions'), '重建前清理悬空节点引用并迁移旧订阅')
  ok(eng.includes('id != "free-pool"') && !eng.includes('name != "免费节点池"') && eng.includes('config.yaml.bak'), '原生迁移仅按 id 识别旧订阅并清理旧配置及备份')
  ok(eng.includes('cleared stale pinnedNode'), '原生启动同步到内核代理表后解除失效的固定节点锁定')
  const mig = read('src/main/settings-migrate.ts')
  ok(mig.includes("delete src.freePool"), '设置迁移会删除旧 freePool 配置')
  const store = read('src/main/store.ts')
  ok(!store.includes('freePool?:'), 'Settings 类型移除 freePool 字段')
  const pkg = JSON.parse(read('package.json'))
  ok(!pkg.scripts['e2e:free-pool'], 'package.json 移除免费池 e2e 脚本')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error(e); process.exit(1) })
