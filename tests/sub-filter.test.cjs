/* 订阅节点筛选（Shadowrocket 首页 > 订阅 ⓘ > 过滤）：正则 + $server 批量整理脚本 */
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }
function test(name, fn) { try { fn(); pass++; console.log('  PASS ' + name) } catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) } }
const req = createRequire(path.join(base, 'package.json'))
// 直接把 subscription.ts 转写为可 require 的临时 JS（剥离 electron/app 依赖）
const ts = fs.readFileSync(path.join(base, 'src/main/subscription.ts'), 'utf-8')
const os = require('node:os')
function loadModule() {
  const tsNode = req('typescript')
  let js = tsNode.transpileModule(ts, { compilerOptions: { module: tsNode.ModuleKind.CommonJS, target: tsNode.ScriptTarget.ES2020, esModuleInterop: true } }).outputText
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-subfilter-'))
  // copy relative deps & stub electron
  const deps = ['defaults', 'hosts', 'module', 'ruletypes', 'share-protocols', 'script', 'atomic-file', 'dns-advanced', 'request-options', 'rule-provider', 'tls-fingerprint']
  for (const d of deps) {
    let src = fs.readFileSync(path.join(base, 'src/main/' + d + '.ts'), 'utf-8')
    for (const m of ['hosts', 'module', 'ruletypes', 'share-protocols', 'script']) {
      if (m !== d) src = src.replace(new RegExp("from '\\./" + m + "'", 'g'), "from './" + m + "'")
    }
    src = src.replace(/from 'electron'/g, "from './electron-stub'")
    const out = tsNode.transpileModule(src, { compilerOptions: { module: tsNode.ModuleKind.CommonJS, target: tsNode.ScriptTarget.ES2020, esModuleInterop: true } }).outputText
    fs.writeFileSync(path.join(dir, d + '.js'), out)
  }
  try { fs.symlinkSync(path.join(base, 'node_modules'), path.join(dir, 'node_modules'), 'dir') } catch {}
  fs.writeFileSync(path.join(dir, 'electron-stub.js'), "module.exports={app:{getPath:()=>require('os').tmpdir()}}\n")
  fs.writeFileSync(path.join(dir, 'subscription.js'), js)
  const mod = require(path.join(dir, 'subscription.js'))
  return { mod, dir }
}
const { mod: submod, dir } = loadModule()
const nodes = [
  { name: '🇭🇰 香港 01', type: 'ss', server: 'hk1.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' },
  { name: '🇯🇵 日本 01', type: 'ss', server: 'jp1.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' },
  { name: '🇺🇸 美国 01', type: 'ss', server: 'us1.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' },
  { name: '🇸🇬 新加坡 01', type: 'ss', server: 'sg1.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' }
]
test('普通文本正则：保留 A 或 B', () => {
  eq(submod.applySubFilter(nodes, '香港|日本').map(n => n.name), ['🇭🇰 香港 01', '🇯🇵 日本 01'])
})
test('/pattern/flags 排除写法（手册示例）', () => {
  eq(submod.applySubFilter(nodes, '/^((?!(香港|美国)).)*$/').map(n => n.name), ['🇯🇵 日本 01', '🇸🇬 新加坡 01'])
})
test('同时包含 A 和 B 的零宽断言写法（手册示例）', () => {
  eq(submod.applySubFilter(nodes, '/(?=.*(香港))^(?=.*(01))^.*$/').map(n => n.name), ['🇭🇰 香港 01'])
})
test('空筛选原样返回', () => {
  eq(submod.applySubFilter(nodes, '').length, 4)
})
test('非法正则抛出中文错误', () => {
  let err = ''
  try { submod.applySubFilter(nodes, '/[bad/') } catch (e) { err = String(e.message || e) }
  ok(err.includes('筛选正则无效'), err)
})
test('$server 批量脚本：改名 + 加前缀', () => {
  const out = submod.applySubFilter(nodes, "$server.title='abc-' + $server.title")
  eq(out.map(n => n.name), ['abc-🇭🇰 香港 01', 'abc-🇯🇵 日本 01', 'abc-🇺🇸 美国 01', 'abc-🇸🇬 新加坡 01'])
  ok(out[0].server === 'hk1.example.com', 'server 不应被改')
})
test('$server 批量脚本：关键词替换', () => {
  const out = submod.applySubFilter(nodes, "$server.title=$server.title.replace(/香港/g,'HK')")
  eq(out[0].name, '🇭🇰 HK 01')
})
test('$server 批量脚本：reserved / mux / chain 映射到 mihomo 字段', () => {
  const out = submod.applySubFilter(nodes, "$server.reserved='1,40-60'; $server.mux=1; $server.chain='中转订阅/🇭🇰 香港 01'")
  eq(out[0].reserved, '1,40-60')
  eq(out[0].smux, { enable: true })
  eq(out[0]['dialer-proxy'], '🇭🇰 香港 01')
  ok(out[0].mux === undefined && out[0].chain === undefined, '不应残留 mux/chain 原始字段')
})
test('$server 批量脚本：return false 过滤节点', () => {
  eq(submod.applySubFilter(nodes, "if (!/香港|日本/.test($server.title)) return false").map(n => n.name), ['🇭🇰 香港 01', '🇯🇵 日本 01'])
})
test('$server 批量脚本：按 host 判断补标题（手册示例）', () => {
  const out = submod.applySubFilter(nodes, "if (/example\\.com$/.test($server.host)) { $server.title = 'X ' + $server.title }")
  eq(out[3].name, 'X 🇸🇬 新加坡 01')
})
test('rebuildAll 生成的 config.yaml 只包含过滤后的节点', () => {
  const yaml = req('js-yaml')
  const content = yaml.dump({ proxies: nodes })
  const subs = [{ id: 's1', name: 't', content, nodeCount: 4, filter: '香港|日本' }]
  const r = submod.rebuildAll(subs, { mode: 'rule', mixedPort: 7897, autoRename: true, dns: {}, groups: [], customRules: [], scenes: [], currentScene: 'daily' })
  ok(r.config.includes('香港 01') && r.config.includes('日本 01') && !r.config.includes('美国 01') && !r.config.includes('新加坡 01'), 'config 未按筛选过滤')
  eq(r.proxyCount, 2)
})
test('proxyMeta 应用过滤与 $server 改名', () => {
  const yaml = req('js-yaml')
  const content = yaml.dump({ proxies: nodes })
  const meta = submod.proxyMeta([{ id: 's1', name: 't', content, filter: "$server.title='P-' + $server.title" }])
  ok(meta['P-🇭🇰 香港 01'] && !meta['🇭🇰 香港 01'], 'proxyMeta 名称未按脚本修改: ' + Object.keys(meta).join(','))
})
test('IPC / preload / env / SubsView 接线', () => {
  const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(idx.includes("ipcMain.handle('sub:setFilter'") && idx.includes('applySubFilter(parsed.proxies, s.filter)'), 'main 未接 sub:setFilter 或 rebuild 未过滤')
  ok(fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8').includes("invoke('sub:setFilter'"), 'preload 未暴露 setSubFilter')
  ok(fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8').includes('setSubFilter'), 'env.d.ts 缺类型')
  const v = fs.readFileSync(path.join(base, 'src/renderer/src/views/SubsView.vue'), 'utf-8')
  ok(v.includes('aria-label="过滤订阅节点"') && v.includes('aria-label="订阅筛选规则"') && v.includes('window.api.setSubFilter'), 'SubsView 过滤入口/弹窗/保存未接线')
})
try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log(failures.join('\n')); process.exit(1) }
