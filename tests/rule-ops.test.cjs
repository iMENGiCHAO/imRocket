/* 手册 §替换策略 + §预览规则集 + 规则策略可选分组/节点
 * 运行: node tests/rule-ops.test.cjs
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-ruleops-'))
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
const sub = require(path.join(dir, 'subscription.js'))

console.log('\n== A. token 拆分与单条规则替换 ==')
test('AND 规则括号内逗号不拆（顶层逗号拆分）', () => {
  eq(sub.splitRuleTokens('AND,((DOMAIN,a.com),(DST-PORT,443)),PROXY'), ['AND', '((DOMAIN,a.com),(DST-PORT,443))', 'PROXY'])
})
test('DOMAIN-SUFFIX 规则末位策略替换', () => {
  eq(sub.replaceRulePolicy('DOMAIN-SUFFIX,google.com,PROXY', 'PROXY', '香港节点'), 'DOMAIN-SUFFIX,google.com,香港节点')
})
test('MATCH 规则替换（索引 1）', () => {
  eq(sub.replaceRulePolicy('MATCH,PROXY', 'PROXY', 'DIRECT'), 'MATCH,DIRECT')
})
test('IP-CIDR 带 no-resolve 保留后缀', () => {
  eq(sub.replaceRulePolicy('IP-CIDR,1.1.1.1/32,PROXY,no-resolve', 'PROXY', 'AUTO'), 'IP-CIDR,1.1.1.1/32,AUTO,no-resolve')
})
test('AND 逻辑规则只改末位策略', () => {
  eq(sub.replaceRulePolicy('AND,((DOMAIN,a.com),(DST-PORT,443)),PROXY', 'PROXY', 'JP组'), 'AND,((DOMAIN,a.com),(DST-PORT,443)),JP组')
})
test('payload 里出现同名策略文本不受影响', () => {
  eq(sub.replaceRulePolicy('DOMAIN-KEYWORD,PROXY,PROXY', 'PROXY', 'DIRECT'), 'DOMAIN-KEYWORD,PROXY,DIRECT')
})
test('策略不匹配保持原样', () => {
  eq(sub.replaceRulePolicy('DOMAIN,a.com,DIRECT', 'PROXY', 'JP组'), 'DOMAIN,a.com,DIRECT')
})
test('from===to / 空值 / 非法行原样返回', () => {
  eq(sub.replaceRulePolicy('DOMAIN,a.com,PROXY', 'PROXY', 'PROXY'), 'DOMAIN,a.com,PROXY')
  eq(sub.replaceRulePolicy('DOMAIN,a.com,PROXY', '', 'DIRECT'), 'DOMAIN,a.com,PROXY')
  eq(sub.replaceRulePolicy('', 'PROXY', 'DIRECT'), '')
  eq(sub.replaceRulePolicy('GEOIP,CN', 'CN', 'DIRECT'), 'GEOIP,CN')
})
test('策略名大小写敏感（内置策略须大写）', () => {
  eq(sub.replaceRulePolicy('DOMAIN,a.com,PROXY', 'proxy', 'DIRECT'), 'DOMAIN,a.com,PROXY')
})

console.log('\n== B. 批量替换 applyPolicyReplacements ==')
test('按顺序应用多条替换（链式）', () => {
  eq(sub.applyPolicyReplacements(['DOMAIN,a.com,PROXY', 'MATCH,PROXY'], [{ from: 'PROXY', to: 'AUTO' }, { from: 'AUTO', to: 'JP组' }]), ['DOMAIN,a.com,JP组', 'MATCH,JP组'])
})
test('目标策略不在 validPolicies 中则跳过（防内核启动失败）', () => {
  eq(sub.applyPolicyReplacements(['DOMAIN,a.com,PROXY'], [{ from: 'PROXY', to: '不存在的组' }], ['PROXY', 'DIRECT']), ['DOMAIN,a.com,PROXY'])
})
test('目标策略存在时替换', () => {
  eq(sub.applyPolicyReplacements(['DOMAIN,a.com,PROXY'], [{ from: 'PROXY', to: 'JP组' }], new Set(['PROXY', 'JP组'])), ['DOMAIN,a.com,JP组'])
})
test('空替换表 / 非法输入返回原数组内容', () => {
  eq(sub.applyPolicyReplacements(['MATCH,PROXY'], [], ['PROXY']), ['MATCH,PROXY'])
  eq(sub.applyPolicyReplacements(['MATCH,PROXY'], null, ['PROXY']), ['MATCH,PROXY'])
})

console.log('\n== C. buildConfig 集成 ==')
const nodes = [
  { name: '香港 01', type: 'ss', server: 'a.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' },
  { name: '日本 01', type: 'ss', server: 'b.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' }
]
const BASE = { mode: 'rule', mixedPort: 7897, autoRename: false, dns: {}, groups: [{ id: 'g1', name: 'JP组', type: 'select' }], customRules: ['DOMAIN,a.com,PROXY'], scenes: [{ id: 'daily', name: '日常', mode: 'rule', rules: [] }], currentScene: 'daily' }
function rulesOf(settings) {
  const cfg = yaml.load(sub.buildConfig(JSON.parse(JSON.stringify(nodes)), ['DOMAIN-SUFFIX,google.com,PROXY'], settings))
  return cfg.rules
}
test('自定义规则与订阅规则的 PROXY 都被替换为已存在策略组', () => {
  const rules = rulesOf({ ...BASE, policyReplacements: [{ from: 'PROXY', to: 'JP组' }] })
  ok(rules.includes('DOMAIN,a.com,JP组'), '自定义规则未替换: ' + rules.join(' | '))
  ok(rules.includes('DOMAIN-SUFFIX,google.com,JP组'), '订阅规则未替换: ' + rules.join(' | '))
  ok(rules.includes('MATCH,JP组'), 'MATCH 未替换: ' + rules.join(' | '))
})
test('替换到不存在的策略时跳过，配置仍保持原策略', () => {
  const rules = rulesOf({ ...BASE, policyReplacements: [{ from: 'PROXY', to: '幽灵组' }] })
  ok(rules.includes('DOMAIN,a.com,PROXY') && rules.includes('MATCH,PROXY'), rules.join(' | '))
  ok(!rules.join('\n').includes('幽灵组'))
})
test('规则集 RULE-SET 的命中策略同样被替换', () => {
  const s = { ...BASE, ruleProviders: [{ id: 'r1', name: 'ads', url: 'https://example.com/ads.yaml', behavior: 'classical', interval: 86400, target: 'PROXY', enabled: true }], policyReplacements: [{ from: 'PROXY', to: 'JP组' }] }
  const rules = rulesOf(s)
  ok(rules.includes('RULE-SET,ads,JP组'), rules.join(' | '))
})
test('无节点时替换到不存在的策略组会跳过，MATCH,DIRECT 保持不变', () => {
  const cfg = yaml.load(sub.buildConfig([], [], { ...BASE, customRules: ['DOMAIN,x.com,DIRECT'], policyReplacements: [{ from: 'PROXY', to: 'JP组' }, { from: 'DIRECT', to: 'JP组' }] }))
  ok(cfg.rules.includes('DOMAIN,x.com,DIRECT'), cfg.rules.join(' | '))
  ok(cfg.rules.includes('MATCH,DIRECT'), '不存在的策略组不应改写规则: ' + cfg.rules.join(' | '))
  ok(!cfg.rules.join('\n').includes('JP组'))
})
test('无节点时替换到存在的内置策略（DIRECT→REJECT）会生效', () => {
  const cfg = yaml.load(sub.buildConfig([], [], { ...BASE, customRules: ['DOMAIN,x.com,DIRECT'], policyReplacements: [{ from: 'DIRECT', to: 'REJECT' }] }))
  ok(cfg.rules.includes('DOMAIN,x.com,REJECT'), cfg.rules.join(' | '))
})
test('未配置替换策略时行为不变', () => {
  const rules = rulesOf({ ...BASE })
  ok(rules.includes('DOMAIN,a.com,PROXY') && rules.includes('MATCH,PROXY'), rules.join(' | '))
})

console.log('\n== D. 静态接线门禁 ==')
test('store.ts 有 policyReplacements 字段/默认值/归一化', () => {
  const st = fs.readFileSync(path.join(base, 'src/main/store.ts'), 'utf-8')
  ok(st.includes('policyReplacements: { id?: string; from: string; to: string }[]'), '缺接口字段')
  ok(st.includes('policyReplacements: [],'), '缺默认值')
  ok(st.includes('Array.isArray(merged.policyReplacements)'), '缺归一化')
})
test('index.ts 有 ruleProviders:preview（缓存优先 + 在线拉取 + 截断 300 条）', () => {
  const m = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(m.includes("ipcMain.handle('ruleProviders:preview'"), '缺 IPC')
  ok(m.includes('ruleSetPath(app.getPath(\'userData\'), nm)') || m.includes("'ruleset', nm + '.yaml'"), '未读规则集缓存')
  ok(m.includes('AbortSignal.timeout(10000)'), '缺网络超时')
  ok(m.includes('entries: entries.slice(0, 300)'), '缺条数上限')
})
test('preload/env.d.ts 有 previewRuleProvider 且 RulesView 调用', () => {
  ok(fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8').includes('previewRuleProvider'))
  ok(fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8').includes('previewRuleProvider'))
  const v = fs.readFileSync(path.join(base, 'src/renderer/src/views/RulesView.vue'), 'utf-8')
  ok(v.includes('window.api.previewRuleProvider'), 'RulesView 未调用')
  ok(v.includes('替换策略') && v.includes('replacements') && v.includes('policyReplacements'), 'RulesView 缺替换策略 UI')
  ok(v.includes('extraTargets'), 'RulesView 缺动态策略候选')
  ok(v.includes('Icon name="swap"'), '缺 swap 图标引用')
  ok(fs.readFileSync(path.join(base, 'src/renderer/src/components/Icon.vue'), 'utf-8').includes("name === 'swap'"), 'Icon.vue 缺 swap')
})
test('深色分段控件与弹层按钮样式护栏（active 不用白底 token / 关闭按钮居中）', () => {
  const css = fs.readFileSync(path.join(base, 'src/renderer/src/style.css'), 'utf-8')
  ok(css.includes('--seg-active-bg: #ffffff;'), '缺浅色分段选中 token')
  ok(css.includes('--seg-active-bg: #3A3A3C;'), '缺深色分段选中 token')
  ok(/\.segmented button\.active\s*\{\s*background:\s*var\(--seg-active-bg\)/.test(css), 'active 未改用 --seg-active-bg')
  ok(/\.sr-sheet-btn\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*justify-content:\s*center;/.test(css), '弹层按钮未居中')
})
test('规则列表 size 仅在大于 0 时显示条数（防 mihomo -1 脏数据）', () => {
  const v = fs.readFileSync(path.join(base, 'src/renderer/src/views/RulesView.vue'), 'utf-8')
  ok(v.includes("r.size > 0 ? '· ' + r.size + ' 条' : ''"), '缺 size > 0 判断')
  ok(!/r\.size \? /.test(v), '仍存在 r.size 真值判断')
})
test('全局路由命名对齐：Home 显示「配置」，与 RouteView 模式名一致（手册/首页规格）', () => {
  const home = fs.readFileSync(path.join(base, 'src/renderer/src/views/HomeView.vue'), 'utf-8')
  ok(home.includes("rule: '配置'") && home.includes("|| '配置'"), 'HomeView 全局路由默认/rule 名称应为「配置」')
  ok(!home.includes("rule: '规则'"), 'HomeView 仍有「规则」旧命名')
})
test('run-all.sh 纳入 rule-ops 套件', () => {
  const sh = fs.readFileSync(path.join(base, 'tests/run-all.sh'), 'utf-8')
  const line = sh.split('\n').find((l) => l.startsWith('SUITES=')) || ''
  ok(/[\s"]rule-ops[\s"]/.test(line), 'SUITES 未包含 rule-ops: ' + line.slice(0, 200))
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
