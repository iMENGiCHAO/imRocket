/* v0.9.5 规则体检引擎单测：纯逻辑，沿用仓库现有 TypeScript transpileModule 加载方式
 * 运行: node tests/v095-rule-audit.test.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const tsNode = req('typescript')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-v095-audit-'))
fs.writeFileSync(
  path.join(dir, 'rule-audit.js'),
  tsNode.transpileModule(fs.readFileSync(path.join(base, 'src/main/rule-audit.ts'), 'utf-8'), {
    compilerOptions: { module: tsNode.ModuleKind.CommonJS, target: tsNode.ScriptTarget.ES2020 }
  }).outputText
)
const A = require(path.join(dir, 'rule-audit.js'))

let pass = 0, fail = 0
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; console.log('  FAIL ' + n + ' -> ' + e.message) } }
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function eq(a, b, m) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }

const fixtureRules = [
  { type: 'DOMAIN-SUFFIX', payload: 'example.com', proxy: 'ProxyA' },
  { type: 'DOMAIN', payload: 'api.example.com', proxy: 'ProxyB' },
  { type: 'IP-CIDR', payload: '10.0.0.0/8', proxy: 'Direct' },
  { type: 'IP-CIDR', payload: '10.1.2.0/24', proxy: 'Direct' },
  { type: 'DST-PORT', payload: '8000-9000', proxy: 'ProxyC' },
  { type: 'GEOIP', payload: 'CN', proxy: 'Direct' },
  { type: 'RULE-SET', payload: 'ads', proxy: 'Reject' },
  { type: 'AND', payload: '((DOMAIN,x.com))', proxy: 'ProxyD' },
  { type: 'MATCH', payload: '', proxy: 'Direct' }
]
const fixtureConns = [
  { host: 'api.example.com', destinationIP: '10.1.2.3', destinationPort: '8443', rule: 'DOMAIN-SUFFIX', rulePayload: 'example.com' },
  { host: 'other.net', destinationIP: '8.8.8.8', destinationPort: '53' }
]

console.log('\n== A. classifyRuleType 大类归一 ==')
test('常见类型归入 domain/ip/port/process/geo/rule-set/logical/final/other', () => {
  eq(A.classifyRuleType('DOMAIN-SUFFIX'), 'domain')
  eq(A.classifyRuleType('DOMAIN-KEYWORD'), 'domain')
  eq(A.classifyRuleType('IP-CIDR'), 'ip')
  eq(A.classifyRuleType('DST-PORT'), 'port')
  eq(A.classifyRuleType('PROCESS-NAME'), 'process')
  eq(A.classifyRuleType('GEOIP'), 'geo')
  eq(A.classifyRuleType('GEOSITE'), 'geo')
  eq(A.classifyRuleType('RULE-SET'), 'rule-set')
  eq(A.classifyRuleType('AND'), 'logical')
  eq(A.classifyRuleType('MATCH'), 'final')
  eq(A.classifyRuleType('FOO-BAR'), 'other')
})

console.log('\n== B. ruleMatchesConnection 保守匹配 ==')
test('可本地判定的域名/IP/端口规则给出 true/false', () => {
  eq(A.ruleMatchesConnection({ type: 'DOMAIN', payload: 'a.com', proxy: 'X' }, { host: 'a.com' }), true)
  eq(A.ruleMatchesConnection({ type: 'DOMAIN-SUFFIX', payload: 'example.com', proxy: 'X' }, { host: 'api.example.com' }), true)
  eq(A.ruleMatchesConnection({ type: 'DOMAIN-KEYWORD', payload: 'ads', proxy: 'X' }, { host: 'ads.net' }), true)
  eq(A.ruleMatchesConnection({ type: 'IP-CIDR', payload: '10.0.0.0/8', proxy: 'X' }, { destinationIP: '10.1.2.3' }), true)
  eq(A.ruleMatchesConnection({ type: 'DST-PORT', payload: '8000-9000', proxy: 'X' }, { destinationPort: '8443' }), true)
  eq(A.ruleMatchesConnection({ type: 'DOMAIN', payload: 'b.com', proxy: 'X' }, { host: 'a.com' }), false)
})
test('地理/规则集/逻辑规则返回 null 表示未知，不误判', () => {
  eq(A.ruleMatchesConnection({ type: 'GEOIP', payload: 'CN', proxy: 'X' }, { host: 'x.com' }), null)
  eq(A.ruleMatchesConnection({ type: 'RULE-SET', payload: 'ads', proxy: 'X' }, { host: 'x.com' }), null)
  eq(A.ruleMatchesConnection({ type: 'AND', payload: '((DOMAIN,x.com))', proxy: 'X' }, { host: 'x.com' }), null)
})

console.log('\n== C. 空数据不崩，统计归零 ==')
test('空规则 / 空连接返回全零结构', () => {
  const r = A.auditRules([], [])
  eq(r.total, 0); eq(r.hitCount, 0); eq(r.unhitCount, 0)
  eq(r.unhit, []); eq(r.shadowed, []); eq(r.conflicts, []); eq(r.suggestions, [])
  eq(r.hitRate, 0)
  eq(r.coverage.totalConnections, 0); eq(r.coverage.unmatchedRuleCount, 0)
  const r2 = A.auditRules()
  eq(r2.total, 0); eq(r2.coverage.totalConnections, 0)
})
test('支持 {rules, connections} 对象入参，结果与数组入参一致', () => {
  const a = A.auditRules(fixtureRules, fixtureConns)
  const b = A.auditRules({ rules: fixtureRules, connections: fixtureConns })
  eq(a.total, b.total); eq(a.hitCount, b.hitCount); eq(a.unhitCount, b.unhitCount)
  eq(a.shadowed.length, b.shadowed.length); eq(a.conflicts.length, b.conflicts.length)
})

test('兼容嵌套 metadata 结构的连接样本', () => {
  const rules = [{ type: 'DOMAIN-SUFFIX', payload: 'example.com', proxy: 'P' }]
  const conns = [{ metadata: { host: 'api.example.com', destinationIP: '10.1.2.3', destinationPort: '8443' }, rule: 'DOMAIN-SUFFIX', rulePayload: 'example.com' }]
  const r = A.auditRules(rules, conns)
  eq(r.hitCount, 1)
})

console.log('\n== D. 命中/未命中统计与样本局限 ==')
test('命中规则计入 hitCount，未命中规则进 unhit', () => {
  const r = A.auditRules(fixtureRules, fixtureConns)
  eq(r.total, 9)
  eq(r.hitCount, 2)
  eq(r.unhitCount, 7)
  ok(r.hitRate >= 0 && r.hitRate <= 100, '命中率必须是 0-100 数值')
  eq(r.coverage.totalConnections, 2)
  eq(r.coverage.unmatchedRuleCount, 1)
})
test('size>0 的未命中规则降为低置信并注明样本局限', () => {
  const rules = [{ type: 'DOMAIN', payload: 'a.com', proxy: 'P', size: 12 }]
  const r = A.auditRules(rules, [{ host: 'b.com' }])
  eq(r.unhit[0].confidence, 'low')
  ok(/样本/.test(r.unhit[0].note), 'note 必须说明样本局限: ' + r.unhit[0].note)
})
test('size=0 的未命中规则为中置信，建议观察而非删除', () => {
  const rules = [{ type: 'DOMAIN', payload: 'a.com', proxy: 'P', size: 0 }]
  const r = A.auditRules(rules, [{ host: 'b.com' }])
  eq(r.unhit[0].confidence, 'medium')
  const observe = r.suggestions.find((s) => s.index === 0 && s.action === 'observe')
  ok(observe, '未命中 size=0 规则应给观察建议')
  ok(!r.suggestions.some((s) => s.index === 0 && s.action === 'delete'), '不得建议删除未命中 size=0 规则')
})
test('没有连接样本时不误判为绝对无用', () => {
  const rules = [{ type: 'DOMAIN', payload: 'a.com', proxy: 'P' }]
  const r = A.auditRules(rules, [])
  eq(r.unhit[0].confidence, 'low')
  ok(/没有连接样本|样本/.test(r.unhit[0].note), 'note 需说明无样本')
})

console.log('\n== E. 遮挡分析（保守：没把握不报） ==')
test('前序域名后缀覆盖后序域名；前序宽网段覆盖后序窄网段', () => {
  const r = A.auditRules(fixtureRules, fixtureConns)
  const byIndex = Object.fromEntries(r.shadowed.map((s) => [s.index, s]))
  ok(byIndex[1], '后序 DOMAIN api.example.com 应被前序后缀遮挡')
  eq(byIndex[1].shadowedBy, 0)
  ok(byIndex[3], '后序窄网段 10.1.2.0/24 应被前序 10.0.0.0/8 遮挡')
  eq(byIndex[3].shadowedBy, 2)
})
test('前序窄网段不覆盖宽网段；前序 DOMAIN 精确不覆盖后缀', () => {
  const rules = [
    { type: 'IP-CIDR', payload: '192.168.1.0/24', proxy: 'X' },
    { type: 'IP-CIDR', payload: '192.168.0.0/16', proxy: 'X' },
    { type: 'DOMAIN', payload: 'exact.com', proxy: 'Y' },
    { type: 'DOMAIN-SUFFIX', payload: 'exact.com', proxy: 'Y' }
  ]
  const r = A.auditRules(rules, [])
  eq(r.shadowed.length, 0, '窄覆盖宽 / 精确覆盖后缀都不应报遮挡: ' + JSON.stringify(r.shadowed))
})
test('MATCH 之后的规则被报为兜底遮挡', () => {
  const rules = [
    { type: 'DOMAIN', payload: 'a.com', proxy: 'P' },
    { type: 'MATCH', payload: '', proxy: 'Direct' },
    { type: 'DOMAIN', payload: 'b.com', proxy: 'P' }
  ]
  const r = A.auditRules(rules, [])
  ok(r.shadowed.some((s) => s.index === 2), 'MATCH 后规则应被遮挡')
})

console.log('\n== F. 冲突检测 ==')
test('同一 payload 指向不同策略记入冲突', () => {
  const rules = [
    { type: 'DOMAIN', payload: 'a.com', proxy: 'P1' },
    { type: 'DOMAIN', payload: 'a.com', proxy: 'P2' }
  ]
  const r = A.auditRules(rules, [])
  eq(r.conflicts.length, 1)
  eq(r.conflicts[0].proxies.sort(), ['P1', 'P2'].sort())
})
test('前宽后窄后缀策略分叉记入冲突', () => {
  const rules = [
    { type: 'DOMAIN-SUFFIX', payload: 'example.com', proxy: 'ProxyA' },
    { type: 'DOMAIN-SUFFIX', payload: 'api.example.com', proxy: 'ProxyB' }
  ]
  const r = A.auditRules(rules, [])
  ok(r.conflicts.some((c) => c.indexes.includes(0) && c.indexes.includes(1)), '后缀策略分叉应报冲突')
})

console.log('\n== G. 精简建议与受保护规则 ==')
test('严格重复规则建议删除，保留第一条', () => {
  const rules = [
    { type: 'DOMAIN', payload: 'a.com', proxy: 'P1' },
    { type: 'DOMAIN', payload: 'a.com', proxy: 'P1' }
  ]
  const r = A.auditRules(rules, [])
  const del = r.suggestions.filter((s) => s.action === 'delete')
  eq(del.length, 1)
  eq(del[0].index, 1)
})
test('MATCH / GEOIP / RULE-SET / 逻辑规则不进删除或降级建议', () => {
  const r = A.auditRules(fixtureRules, fixtureConns)
  const protectedIdx = [5, 6, 7, 8]
  for (const idx of protectedIdx) {
    ok(!r.suggestions.some((s) => s.index === idx && (s.action === 'delete' || s.action === 'observe')), `受保护规则下标 ${idx} 不应被建议清理`)
  }
  const pruning = A.suggestPruning(r)
  ok(pruning.every((s) => s.action === 'delete' || s.action === 'observe'), 'pruning 只保留 delete/observe')
})
test('suggestPruning 不含 merge 建议', () => {
  const r = A.auditRules(fixtureRules, fixtureConns)
  ok(!A.suggestPruning(r).some((s) => s.action === 'merge'))
})

console.log('\n== H. 键归一化与摘要文案 ==')
test('ruleKey 忽略大小写与尾点', () => {
  eq(A.ruleKey({ type: 'Domain', payload: 'Example.com.', proxy: 'X' }), 'DOMAIN::example.com')
})
test('摘要为一句中文并写明样本局限', () => {
  const r = A.auditRules(fixtureRules, fixtureConns)
  const s = A.summarizeRuleAudit(r)
  ok(/共 9 条规则/.test(s), '摘要含规则总数: ' + s)
  ok(/样本/.test(s) && /未命中不代表规则无用/.test(s), '摘要须写明样本局限: ' + s)
})

console.log('\n== I. 未知类型保守处理，不崩不误报 ==')
test('怪异规则类型不抛错，不进遮挡/冲突', () => {
  const rules = [
    { type: 'FOO-BAR', payload: 'whatever', proxy: 'P' },
    { type: 'NETWORK', payload: 'udp', proxy: 'P' }
  ]
  const r = A.auditRules(rules, [{ host: 'x.com', destinationIP: '1.2.3.4', destinationPort: '443' }])
  eq(r.total, 2)
  eq(r.shadowed.length, 0)
  eq(r.conflicts.length, 0)
})

console.log(`\n== 结果: PASS=${pass} FAIL=${fail} ==`)
process.exit(fail ? 1 : 0)
