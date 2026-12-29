/* 手册 §913 代理分组参数（policy-regex-filter / 订阅开关 / 测试并选择最快 / 根据 Ping 排序）
 * + §365 URL 测试设置（url / interval / tolerance / timeout）回归测试
 * 运行: node tests/group-params.test.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function eq(a, b, m) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; failures.push(n + ': ' + e.message); console.log('  FAIL ' + n + ' -> ' + e.message) } }
const req = createRequire(path.join(base, 'package.json'))
const tsNode = req('typescript')
const yaml = req('js-yaml')

function mkTemp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-gparams-'))
  try { fs.symlinkSync(path.join(base, 'node_modules'), path.join(dir, 'node_modules'), 'dir') } catch {}
  fs.writeFileSync(path.join(dir, 'electron-stub.js'), "module.exports={app:{getPath:()=>require('os').tmpdir()}}\n")
  for (const d of ['defaults', 'hosts', 'module', 'ruletypes', 'share-protocols', 'script', 'atomic-file', 'dns-advanced', 'request-options', 'rule-provider', 'tls-fingerprint']) {
    const src = fs.readFileSync(path.join(base, 'src/main/' + d + '.ts'), 'utf-8').replace(/from 'electron'/g, "from './electron-stub'")
    fs.writeFileSync(path.join(dir, d + '.js'), tsNode.transpileModule(src, { compilerOptions: { module: tsNode.ModuleKind.CommonJS, target: tsNode.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)
  }
  const sub = fs.readFileSync(path.join(base, 'src/main/subscription.ts'), 'utf-8')
  fs.writeFileSync(path.join(dir, 'subscription.js'), tsNode.transpileModule(sub, { compilerOptions: { module: tsNode.ModuleKind.CommonJS, target: tsNode.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)
  return dir
}
const dir = mkTemp()
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })
const submod = require(path.join(dir, 'subscription.js'))

const hkNodes = [
  { name: '香港 01 IPLC', type: 'ss', server: 'a.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' },
  { name: '香港 02 BGP', type: 'ss', server: 'b.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' }
]
const jpNodes = [
  { name: '日本 01 东京', type: 'ss', server: 'c.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' },
  { name: '日本 02 大阪', type: 'ss', server: 'd.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' }
]
const SUBS = [
  { id: 'sub-hk', name: 'HK', content: yaml.dump({ proxies: hkNodes }), nodeCount: 2 },
  { id: 'sub-jp', name: 'JP', content: yaml.dump({ proxies: jpNodes }), nodeCount: 2 }
]
function build(extra) {
  const settings = { mode: 'rule', mixedPort: 7897, autoRename: true, dns: {}, groups: [], customRules: [], scenes: [], currentScene: 'daily', ...extra }
  return submod.rebuildAll(SUBS, settings).config
}
function groupOf(cfgText, name) {
  return ((yaml.load(cfgText) || {})['proxy-groups'] || []).find((g) => g.name === name)
}

console.log('\n== A. 分组「订阅」开关（subId）==')
test('subId 限定策略范围到所选订阅节点', () => {
  const cfg = build({ groups: [{ id: 'g1', name: 'JP组', type: 'select', subId: 'sub-jp' }] })
  const g = groupOf(cfg, 'JP组')
  eq(g.proxies, ['日本 01 东京', '日本 02 大阪'])
})
test('不设 subId 时包含全部节点', () => {
  const cfg = build({ groups: [{ id: 'g1', name: '全部', type: 'select' }] })
  eq(groupOf(cfg, '全部').proxies.length, 4)
})
test('subId 指向不存在的订阅时退回全部节点', () => {
  const cfg = build({ groups: [{ id: 'g1', name: 'X组', type: 'select', subId: 'nope' }] })
  eq(groupOf(cfg, 'X组').proxies.length, 4)
})

console.log('\n== B. policy-regex-filter（regex）==')
test('regex 只保留匹配的节点', () => {
  const cfg = build({ groups: [{ id: 'g1', name: 'HK组', type: 'url-test', regex: '香港|HK' }] })
  eq(groupOf(cfg, 'HK组').proxies, ['香港 01 IPLC', '香港 02 BGP'])
})
test('subId + regex 组合筛范围', () => {
  const cfg = build({ groups: [{ id: 'g1', name: 'HK低速', type: 'select', subId: 'sub-hk', regex: 'BGP' }] })
  eq(groupOf(cfg, 'HK低速').proxies, ['香港 02 BGP'])
})
test('非法正则不抛错，退回范围全量', () => {
  const cfg = build({ groups: [{ id: 'g1', name: '坏正则', type: 'select', regex: '([' }] })
  eq(groupOf(cfg, '坏正则').proxies.length, 4)
})
test('regex 无匹配时退回范围全量（避免空组导致内核报错）', () => {
  const cfg = build({ groups: [{ id: 'g1', name: '空匹配', type: 'select', regex: 'ZZZZ_NO_MATCH' }] })
  eq(groupOf(cfg, '空匹配').proxies.length, 4)
})

console.log('\n== C. 来源标记 __subId 不泄漏进 config ==')
test('proxies 中不含 __subId 字段', () => {
  const cfg = yaml.load(build({}))
  ok(cfg.proxies.length === 4)
  for (const p of cfg.proxies) ok(!('__subId' in p), '泄漏 __subId: ' + JSON.stringify(p))
})

console.log('\n== D. URL 测试设置（§365）==')
test('自定义 url-test 组继承 interval/tolerance/url', () => {
  const cfg = build({
    delayTestUrl: 'https://cp.cloudflare.com/generate_204',
    delayTestInterval: 600,
    delayTestTolerance: 100,
    groups: [{ id: 'g1', name: '自动组', type: 'url-test', regex: '香港' }]
  })
  const g = groupOf(cfg, '自动组')
  eq(g.interval, 600); eq(g.tolerance, 100); eq(g.url, 'https://cp.cloudflare.com/generate_204'); eq(g.type, 'url-test')
})
test('AUTO 组继承 interval/tolerance', () => {
  const cfg = build({ delayTestInterval: 120, delayTestTolerance: 25 })
  const g = groupOf(cfg, 'AUTO')
  eq(g.interval, 120); eq(g.tolerance, 25)
})
test('显式 group.interval/tolerance 优先于全局', () => {
  const cfg = build({ delayTestInterval: 600, delayTestTolerance: 100, groups: [{ id: 'g1', name: '特例', type: 'url-test', interval: 99, tolerance: 7 }] })
  const g = groupOf(cfg, '特例')
  eq(g.interval, 99); eq(g.tolerance, 7)
})
test('simpleMode 的 PROXY 组继承全局 URL 测试 interval/tolerance', () => {
  const cfg = build({ simpleMode: true, delayTestInterval: 120, delayTestTolerance: 25 })
  const g = groupOf(cfg, 'PROXY')
  eq(g.type, 'url-test'); eq(g.interval, 120); eq(g.tolerance, 25)
})
test('开启组内/跨组智能选优时强制 PROXY=select，避免 simpleMode 的 url-test 无视分组边界', () => {
  const g1 = groupOf(build({ simpleMode: true, smartPickGroup: true }), 'PROXY')
  eq(g1.type, 'select')
  ok(Array.isArray(g1.proxies) && g1.proxies.includes('AUTO'))
  const g2 = groupOf(build({ simpleMode: true, smartPickCross: true }), 'PROXY')
  eq(g2.type, 'select')
  const g3 = groupOf(build({ simpleMode: false, smartPickGroup: true }), 'PROXY')
  eq(g3.type, 'select')
})
test('固定节点（pinnedNode）时即使 simpleMode=true 也强制 PROXY=select，便于锁定手选节点', () => {
  const g1 = groupOf(build({ simpleMode: true, pinnedNode: '香港 01 IPLC' }), 'PROXY')
  eq(g1.type, 'select')
  ok(g1.proxies.includes('香港 01 IPLC'))
  // 固定节点不在节点池时不强行切 select，避免把 simpleMode 永久改掉
  const g2 = groupOf(build({ simpleMode: true, pinnedNode: '已删除节点' }), 'PROXY')
  eq(g2.type, 'url-test')
})
test('未配置 delayTest* 时退回默认 300/50', () => {
  const cfg = build({ groups: [{ id: 'g1', name: '默认组', type: 'url-test' }] })
  const g = groupOf(cfg, '默认组')
  eq(g.interval, 300); eq(g.tolerance, 50)
})
test('external-controller 跟随 settings.controllerPort，越界回退 9090', () => {
  const c1 = yaml.load(build({ controllerPort: 19097 }))
  eq(c1['external-controller'], '127.0.0.1:19097')
  const c2 = yaml.load(build({ controllerPort: 80 }))
  eq(c2['external-controller'], '127.0.0.1:9090')
})

console.log('\n== E. 静态接线门禁 ==')
test('store.ts 有 delayTestInterval/Tolerance/Timeout/pickFastest 字段与默认值', () => {
  const st = fs.readFileSync(path.join(base, 'src/main/store.ts'), 'utf-8')
  for (const k of ['delayTestInterval: number', 'delayTestTolerance: number', 'delayTestTimeout: number', 'pickFastest: boolean']) ok(st.includes(k), 'store.ts 缺 ' + k)
  ok(/delayTestInterval: 300/.test(st) && /delayTestTolerance: 50/.test(st) && /delayTestTimeout: 5/.test(st) && /pickFastest: false/.test(st), 'store.ts 默认值缺失')
  ok(/regex\?: string/.test(st) && /subId\?: string/.test(st), 'ProxyGroup 缺 regex/subId')
})
test('SettingsView 有「URL 测试设置」面板并写回 4 项参数', () => {
  const v = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')
  ok(v.includes('URL 测试设置'), '缺标题')
  for (const k of ['delayTestUrl', 'delayTestInterval', 'delayTestTolerance', 'delayTestTimeout']) ok(v.includes(k), 'SettingsView 缺 ' + k)
  ok(v.includes('saveUrlTest'), '缺保存函数')
})
test('GroupsView 有策略正则/订阅范围/测试并选择最快/根据 Ping 排序', () => {
  const v = fs.readFileSync(path.join(base, 'src/renderer/src/views/GroupsView.vue'), 'utf-8')
  for (const k of ['policy-regex-filter', 'newRegex', 'newSubId', 'pickFastest', 'togglePickFastest', 'toggleSortByPing']) ok(v.includes(k), 'GroupsView 缺 ' + k)
  ok(v.includes('已选最快'), 'testGroup 缺 pickFastest 自动选择逻辑')
})
test('index.ts 延迟测试使用 delayTestTimeout，不再写死 5000', () => {
  const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(!idx.includes('timeout=5000'), '仍有写死 timeout=5000')
  ok((idx.match(/delayTestTimeout/g) || []).length >= 4, 'delayTestTimeout 使用处不足')
})
test('run-all.sh 纳入 group-params 套件', () => {
  const sh = fs.readFileSync(path.join(base, 'tests/run-all.sh'), 'utf-8')
  const line = sh.split('\n').find((l) => l.startsWith('SUITES=')) || ''
  ok(/[\s"]group-params[\s"]/.test(line), 'SUITES 未包含 group-params')
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
