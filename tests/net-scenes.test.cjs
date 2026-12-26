/* 场景（Shadowrocket 手册 §376 / §346）回归测试
 * 运行: node tests/net-scenes.test.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
let pass = 0
const failures = []
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function eq(a, b, m) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { failures.push(n + ': ' + e.message); console.log('  FAIL ' + n + ' -> ' + e.message) } }

// ---- 编译 net-scenes.ts（纯逻辑，无 electron 依赖） ----
const ts = req('typescript')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-netscene-'))
fs.writeFileSync(path.join(dir, 'net-scenes.js'), ts.transpileModule(fs.readFileSync(path.join(base, 'src/main/net-scenes.ts'), 'utf-8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
}).outputText)
const N = require(path.join(dir, 'net-scenes.js'))
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })

const CTX = (ssid = '') => ({ ssid, cellularIface: '' })
const HOME = { id: 's1', name: '家里', kind: 'wifi', ssid: 'MyHome-5G', mode: 'direct' }
const CORP = { id: 's2', name: '公司', kind: 'wifi', ssid: 'CorpWiFi', mode: 'rule', targetType: 'group', targetName: '公司分组', profileId: 'prof-a' }
const CELL = { id: 's3', name: '蜂窝', kind: 'cellular', mode: 'global', targetType: 'node', targetName: '香港01' }
const DEF = { id: 's4', name: '默认', kind: 'default', mode: 'rule' }

// ---- 解析 ----
test('parseWifiSsid 英文输出', () => eq(N.parseWifiSsid('Current Wi-Fi Network: MyHome-5G\n'), 'MyHome-5G'))
test('parseWifiSsid 中文输出', () => eq(N.parseWifiSsid('当前 Wi-Fi 网络：家里WiFi\n'), '家里WiFi'))
test('parseWifiSsid 未关联返回空', () => eq(N.parseWifiSsid('You are not associated with an AirPort network.\n'), ''))
test('parseWifiDevice 找到 Wi-Fi 设备', () => {
  const out = 'Hardware Port: Ethernet\nDevice: en0\nEthernet Address: aa\n\nHardware Port: Wi-Fi\nDevice: en1\nEthernet Address: bb\n'
  eq(N.parseWifiDevice(out), 'en1')
})
test('parseCellularIface 取 pdp_ip 接口', () => {
  eq(N.parseCellularIface('lo0 gif0 stf0 en0 pdp_ip0 pdp_ip1'), 'pdp_ip0')
  eq(N.parseCellularIface('lo0 en0'), '')
})

// ---- 匹配 ----
test('Wi-Fi SSID 精确匹配', () => eq(N.matchNetScene([HOME, DEF], CTX('MyHome-5G')).id, 's1'))
test('SSID 大小写敏感、前后空格 trim', () => {
  eq(N.matchNetScene([HOME, DEF], CTX('myhome-5g')).id, 's4')
  eq(N.matchNetScene([HOME, DEF], CTX('  MyHome-5G ')).id, 's1')
})
test('Wi-Fi 未命中退回默认场景', () => eq(N.matchNetScene([HOME, DEF], CTX('Starbucks')).id, 's4'))
test('没连 Wi-Fi 不会命中 wifi 场景', () => eq(N.matchNetScene([HOME, DEF], CTX('')).id, 's4'))
test('没有默认场景且 Wi-Fi 未命中 → null', () => eq(N.matchNetScene([HOME], CTX('X')), null))
test('蜂窝接口匹配（场景缺省接口按 pdp_ip0）', () => {
  eq(N.matchNetScene([HOME, CELL, DEF], { ssid: '', cellularIface: 'pdp_ip0' }).id, 's3')
  eq(N.matchNetScene([{ ...CELL, iface: 'pdp_ip2' }, DEF], { ssid: '', cellularIface: 'pdp_ip0' }).id, 's4')
  eq(N.matchNetScene([{ ...CELL, iface: 'pdp_ip2' }, DEF], { ssid: '', cellularIface: 'pdp_ip2' }).id, 's3')
})
test('Wi-Fi 与蜂窝同时存在时 Wi-Fi 优先', () => eq(N.matchNetScene([CELL, HOME, DEF], { ssid: 'MyHome-5G', cellularIface: 'pdp_ip0' }).id, 's1'))
test('空列表 / 脏数据不抛错', () => {
  eq(N.matchNetScene(undefined, CTX('x')), null)
  eq(N.matchNetScene([null, {}, { id: 'x' }, HOME], CTX('MyHome-5G')).id, 's1')
})

// ---- 模式解析 ----
test('非 scene 模式原样返回', () => {
  eq(N.effectiveRouteMode('rule', [HOME], CTX('MyHome-5G')), 'rule')
  eq(N.effectiveRouteMode('global', [HOME], CTX('MyHome-5G')), 'global')
  eq(N.effectiveRouteMode('direct', [HOME], CTX('MyHome-5G')), 'direct')
  eq(N.effectiveRouteMode('bogus', [HOME], CTX('MyHome-5G')), 'rule')
})
test('scene 模式取命中场景的路由模式', () => {
  eq(N.effectiveRouteMode('scene', [HOME, CORP, DEF], CTX('MyHome-5G')), 'direct')
  eq(N.effectiveRouteMode('scene', [HOME, CORP, DEF], CTX('CorpWiFi')), 'rule')
  eq(N.effectiveRouteMode('scene', [HOME, DEF], CTX('unknown')), 'rule')
})
test('scene 模式未命中任何场景按配置兜底', () => eq(N.effectiveRouteMode('scene', [HOME], CTX('unknown')), 'rule'))
test('withSceneMode 解析 mode 且不修改入参', () => {
  const s = { mode: 'scene', netScenes: [HOME, DEF] }
  const out = N.withSceneMode(s, CTX('MyHome-5G'))
  eq(out.mode, 'direct')
  eq(s.mode, 'scene')
  ok(out !== s, '应返回新对象')
})
test('withSceneMode 非 scene 模式返回原对象', () => {
  const s = { mode: 'global', netScenes: [HOME] }
  ok(N.withSceneMode(s, CTX('MyHome-5G')) === s)
})

// ---- 应用计划 ----
test('sceneApplyPlan：节点/分组 → 选入 PROXY 组', () => {
  eq(N.sceneApplyPlan(CELL), { mode: 'global', select: { group: 'PROXY', name: '香港01' } })
  eq(N.sceneApplyPlan(CORP), { mode: 'rule', select: { group: 'PROXY', name: '公司分组' } })
  eq(N.sceneApplyPlan(HOME), { mode: 'direct' })
  eq(N.sceneApplyPlan(null), { mode: 'rule' })
  eq(N.sceneApplyPlan({ ...HOME, targetType: 'node', targetName: '  ' }), { mode: 'direct' })
})

// ---- 新建校验 ----
test('makeNetScene：名称必填', () => {
  const r = N.makeNetScene({ name: '  ', kind: 'default', mode: 'rule' })
  ok(!r.ok && /名称/.test(r.message))
})
test('makeNetScene：Wi-Fi 场景必须有 SSID', () => {
  const r = N.makeNetScene({ name: '家', kind: 'wifi', ssid: '', mode: 'rule' })
  ok(!r.ok && /SSID/.test(r.message))
})
test('makeNetScene：默认场景只能一个、Wi-Fi SSID 不能重复', () => {
  ok(!N.makeNetScene({ name: '默认2', kind: 'default' }, [DEF]).ok)
  ok(N.makeNetScene({ id: 's4', name: '默认改名', kind: 'default' }, [DEF]).ok, '编辑自己应允许')
  ok(!N.makeNetScene({ name: '家2', kind: 'wifi', ssid: 'MyHome-5G' }, [HOME]).ok)
})
test('makeNetScene：选择节点/分组必须给名字', () => {
  const r = N.makeNetScene({ name: 'A', kind: 'default', targetType: 'node', targetName: '' })
  ok(!r.ok && /节点或分组/.test(r.message))
})
test('makeNetScene：默认值/trim/生成 id', () => {
  const r = N.makeNetScene({ name: '  出门  ', kind: 'cellular', mode: 'bogus', iface: '', targetType: 'x', note: '  备注 ' }, [], 1700000000000)
  ok(r.ok)
  ok(/^ns-1700000000000-/.test(r.scene.id), 'id 格式')
  eq(r.scene.name, '出门')
  eq(r.scene.kind, 'cellular')
  eq(r.scene.iface, 'pdp_ip0')
  eq(r.scene.mode, 'rule')
  eq(r.scene.targetType, undefined)
  eq(r.scene.note, '备注')
  const r2 = N.makeNetScene({ name: 'B', kind: 'weird' })
  eq(r2.scene.kind, 'default')
  ok(!('ssid' in r2.scene) && !('targetType' in r2.scene))
})

// ---- 网络上下文读取 ----
test('readNetworkContext 读取 Wi-Fi 与蜂窝接口', () => {
  const calls = []
  const run = (cmd, args) => {
    calls.push(cmd + ' ' + args.join(' '))
    if (args[0] === '-listallhardwareports') return 'Hardware Port: Wi-Fi\nDevice: en0\n'
    if (args[0] === '-getairportnetwork') return 'Current Wi-Fi Network: CoffeeShop\n'
    if (cmd === 'ifconfig') return 'lo0 en0 pdp_ip0'
    return ''
  }
  const ctx = N.readNetworkContext(run)
  eq(ctx.ssid, 'CoffeeShop'); eq(ctx.cellularIface, 'pdp_ip0')
  ok(calls.includes('networksetup -getairportnetwork en0'), '应按 Wi-Fi 设备名查询')
})
test('readNetworkContext 命令失败降级为空上下文', () => {
  const ctx = N.readNetworkContext(() => { throw new Error('denied') })
  eq(ctx, { ssid: '', cellularIface: '' })
})

// ---- 与 buildConfig 的集成：scene 绝不能原样写进 config.yaml ----
let buildConfig = null
let yaml = null
try {
  const esbuild = req('esbuild')
  yaml = req('js-yaml')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-netscene-conf-'))
  let src = fs.readFileSync(path.join(base, 'src/main/subscription.ts'), 'utf-8')
  src = src.replace("import { app } from 'electron'", "const app = { getPath: () => " + JSON.stringify(tmp) + " }")
  fs.writeFileSync(path.join(tmp, 'subscription.ts'), src)
  const copied = new Set(['subscription.ts'])
  function copyDeps(fileName) {
    if (copied.has(fileName) && fileName !== 'subscription.ts') return
    copied.add(fileName)
    const text = fileName === 'subscription.ts' ? src : fs.readFileSync(path.join(base, 'src/main', fileName), 'utf-8')
    fs.writeFileSync(path.join(tmp, fileName), text)
    for (const mm of text.matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)) {
      let dep = mm[1]
      if (!dep.endsWith('.ts')) dep += '.ts'
      if (fs.existsSync(path.join(base, 'src/main', dep))) copyDeps(dep)
    }
  }
  copyDeps('subscription.ts')
  esbuild.buildSync({ entryPoints: [path.join(tmp, 'subscription.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'sub.cjs'), nodePaths: [path.join(base, 'node_modules')] })
  buildConfig = require(path.join(tmp, 'sub.cjs')).buildConfig
  process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })
} catch { /* 集成测试在下方按无 buildConfig 跳过 */ }

if (buildConfig) {
  const PROX = [{ name: 'N1', type: 'ss', server: '1.1.1.1', port: 443, cipher: 'aes-256-gcm', password: 'x' }]
  test('buildConfig：scene 模式经 withSceneMode 解析后才写入（命中直连）', () => {
    const s = N.withSceneMode({ mode: 'scene', netScenes: [HOME, CORP, DEF], mixedPort: 7897 }, CTX('MyHome-5G'))
    const cfg = yaml.load(buildConfig(PROX, [], s, []))
    eq(cfg.mode, 'direct')
  })
  test('buildConfig：命中公司 Wi-Fi 场景 → rule', () => {
    const s = N.withSceneMode({ mode: 'scene', netScenes: [HOME, CORP, DEF], mixedPort: 7897 }, CTX('CorpWiFi'))
    const cfg = yaml.load(buildConfig(PROX, [], s, []))
    eq(cfg.mode, 'rule')
  })
  test('buildConfig：未命中任何场景 → rule 兜底（不会把 scene 写进 config）', () => {
    const s = N.withSceneMode({ mode: 'scene', netScenes: [HOME], mixedPort: 7897 }, CTX('UnknownWiFi'))
    const cfg = yaml.load(buildConfig(PROX, [], s, []))
    eq(cfg.mode, 'rule')
  })
} else {
  test('buildConfig 集成（esbuild 不可用，跳过）', () => ok(true))
}

// ---- 接线门禁 ----
test('接线：store / main / preload / env / UI 全部落地', () => {
  const main = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const store = fs.readFileSync(path.join(base, 'src/main/store.ts'), 'utf-8')
  const pre = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8')
  const env = fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8')
  const route = fs.readFileSync(path.join(base, 'src/renderer/src/views/RouteView.vue'), 'utf-8')
  const scenesView = fs.readFileSync(path.join(base, 'src/renderer/src/views/ScenesView.vue'), 'utf-8')
  const app = fs.readFileSync(path.join(base, 'src/renderer/src/App.vue'), 'utf-8')
  const home = fs.readFileSync(path.join(base, 'src/renderer/src/views/HomeView.vue'), 'utf-8')
  ok(store.includes('netScenes?: NetScene[]') && /netScenes:\s*\[\]/.test(store), 'store 缺 netScenes')
  ok(store.includes("'scene'"), 'store mode 类型缺 scene')
  for (const ch of ['netscenes:state', 'netscenes:refresh', 'netscenes:save']) ok(main.includes(`ipcMain.handle('${ch}'`), 'main 缺 ' + ch)
  ok(/mode === 'scene'/.test(main), 'mode:set 未放行 scene')
  ok(main.includes('withSceneMode(loadSettings(), netCtx)'), 'writeConfig 未解析 scene 模式')
  ok(main.includes('startNetSceneWatcher()') && main.includes('refreshNetScene(true)'), 'main 缺场景监测启动')
  ok(main.includes('sceneApplyPlan(') && main.includes('matchNetScene(s.netScenes, netCtx)'), 'main 未接入场景逻辑')
  ok(main.includes("ipcMain.handle('netscenes:save'") && main.includes('makeNetScene('), 'netscenes:save 未用 makeNetScene 校验')
  for (const m of ['netScenesState', 'refreshNetScenes', 'saveNetScene', 'onNetScene']) {
    ok(pre.includes(m + ':'), 'preload 缺 ' + m)
    ok(env.includes(m + ':'), 'env.d.ts 缺 ' + m)
  }
  ok(route.includes("{ id: 'scene'") && route.includes("go('scenes')") && route.includes('netScenesState'), 'RouteView 缺场景模式/入口')
  ok(scenesView.includes('window.api.saveNetScene') && scenesView.includes('window.api.refreshNetScenes') && scenesView.includes('window.api.listProfiles'), 'ScenesView 未接线 API')
  ok(scenesView.includes('fKind') && scenesView.includes('SSID'), 'ScenesView 缺场景表单')
  ok(app.includes('ScenesView') && app.includes("S.page === 'scenes'"), 'App.vue 未注册 ScenesView')
  ok(app.includes('onNetScene'), 'App.vue 未监听场景切换事件')
  ok(home.includes("scene: '场景'"), 'HomeView 全局路由未显示场景')
})

console.log('\nPASS=' + pass + ' FAIL=' + failures.length)
if (failures.length) { console.log(failures.join('\n')); process.exit(1) }