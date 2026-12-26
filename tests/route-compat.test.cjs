/* 兼容模式（旧版分流）与温和策略（延迟公差切换）回归测试
 * 运行: node tests/route-compat.test.cjs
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-compat-'))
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
const yamlMod = require('js-yaml')
const nodes = [
  { name: '香港 01', type: 'ss', server: 'a.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' },
  { name: '日本 01', type: 'ss', server: 'b.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' }
]
const SUBS = [{ id: 'sub1', name: 'S', content: yamlMod.dump({ proxies: nodes }), nodeCount: 2 }]
function cfg(extra) {
  const settings = { mode: 'rule', mixedPort: 7897, autoRename: true, dns: {}, groups: [], customRules: [], scenes: [], currentScene: 'daily', ...extra }
  return yamlMod.load(submod.rebuildAll(SUBS, settings).config)
}
function groupOf(c, name) { return (c['proxy-groups'] || []).find((g) => g.name === name) }

test('store 定义 routeCompat/gentlePolicy 且默认 true（升级不改变旧行为）', () => {
  const st = fs.readFileSync(path.join(base, 'src/main/store.ts'), 'utf-8')
  ok(st.includes('routeCompat: boolean') && st.includes('gentlePolicy: boolean'), '缺设置字段')
  ok(/routeCompat:\s*true/.test(st) && /gentlePolicy:\s*true/.test(st), '默认值缺失')
})

test('兼容模式开启：未命中规则按旧版习惯 MATCH,PROXY，并归一 FINAL 规则', () => {
  const c = cfg({ routeCompat: true, customRules: ['FINAL,DIRECT'] })
  eq(c.rules[c.rules.length - 1], 'MATCH,DIRECT')
  ok(c.rules.includes('MATCH,DIRECT') && !c.rules.some((r) => /^FINAL,/.test(r)), 'FINAL 未归一: ' + c.rules.join(' | '))
  const c2 = cfg({ routeCompat: true, customRules: ['DOMAIN,a.com,DIRECT'] })
  eq(c2.rules[c2.rules.length - 1], 'MATCH,PROXY')
})

test('兼容模式关闭：未命中规则走直连，且不再归一 FINAL', () => {
  const c = cfg({ routeCompat: false, customRules: ['DOMAIN,a.com,DIRECT'] })
  eq(c.rules[c.rules.length - 1], 'MATCH,DIRECT')
  const c2 = cfg({ routeCompat: false, customRules: ['FINAL,DIRECT'] })
  ok(!c2.rules.some((r) => /^FINAL,/.test(r)), 'FINAL 不应写入内核配置')
  eq(c2.rules[c2.rules.length - 1], 'MATCH,DIRECT')
})

test('温和策略开启：url-test 组继承全局/自定义公差', () => {
  const c = cfg({ gentlePolicy: true, simpleMode: true, delayTestTolerance: 25, groups: [{ id: 'g1', name: '自动组', type: 'url-test', tolerance: 7 }] })
  eq(groupOf(c, 'PROXY').tolerance, 25)
  eq(groupOf(c, '自动组').tolerance, 7)
})

test('温和策略关闭：所有 url-test 组 tolerance 归零（每次切最低延迟）', () => {
  const c = cfg({ gentlePolicy: false, simpleMode: true, delayTestTolerance: 80, groups: [{ id: 'g1', name: '自动组', type: 'url-test', tolerance: 200 }] })
  eq(groupOf(c, 'PROXY').tolerance, 0)
  eq(groupOf(c, '自动组').tolerance, 0)
})

test('路由页暴露兼容模式/温和策略开关并持久化', () => {
  const rv = fs.readFileSync(path.join(base, 'src/renderer/src/views/RouteView.vue'), 'utf-8')
  ok(rv.includes('兼容模式') && rv.includes('温和策略'), '缺少开关文案')
  ok(rv.includes('routeCompat: routeCompat.value') && rv.includes('gentlePolicy: gentlePolicy.value'), '开关未写入设置')
})

console.log(`\n==============================\nPASS=${pass} FAIL=${fail}`)
if (fail) { console.log('\n失败明细:'); for (const f of failures) console.log(' - ' + f); process.exit(1) }
