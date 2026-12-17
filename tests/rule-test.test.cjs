/* 测试规则（手册 §测试规则）纯逻辑 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; console.log('  FAIL ' + n + ' -> ' + e.message) } }
function eq(a, b, m) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }
const req = createRequire(path.join(base, 'package.json'))
const tsNode = req('typescript')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-ruletest-'))
fs.writeFileSync(path.join(dir, 'rule-test.js'), tsNode.transpileModule(fs.readFileSync(path.join(base, 'src/main/rule-test.ts'), 'utf-8'), { compilerOptions: { module: tsNode.ModuleKind.CommonJS, target: tsNode.ScriptTarget.ES2020 } }).outputText)
const RT = require(path.join(dir, 'rule-test.js'))
const rules = ['DOMAIN,exact.com,DIRECT', 'DOMAIN-SUFFIX,example.com,PROXY', 'DOMAIN-KEYWORD,ads,REJECT', 'DOMAIN-WILDCARD,*.cdn.test,DIRECT', 'DOMAIN-REGEX,^api-\\d+\\.svc\\.test$,PROXY', 'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve', 'DST-PORT,8443,PROXY', 'PROCESS-NAME,Telegram,PROXY', 'URL-REGEX,^https?://secret\\.test/,PROXY', 'USER-AGENT,Shadowrocket*,PROXY', 'GEOIP,CN,DIRECT', 'MATCH,PROXY']

test('DOMAIN 精确匹配且按顺序短路', () => eq(RT.evaluateRules(rules, { host: 'exact.com' }).policy, 'DIRECT'))
test('DOMAIN-SUFFIX 子域名与根域命中', () => { eq(RT.evaluateRules(rules, { host: 'a.example.com' }).policy, 'PROXY'); eq(RT.evaluateRules(rules, { host: 'example.com' }).type, 'DOMAIN-SUFFIX') })
test('DOMAIN-KEYWORD 命中', () => eq(RT.evaluateRules(rules, { host: 'ads.example.net' }).policy, 'REJECT'))
test('DOMAIN-WILDCARD 命中', () => eq(RT.evaluateRules(rules, { host: 'img.cdn.test' }).payload, '*.cdn.test'))
test('DOMAIN-REGEX 命中', () => eq(RT.evaluateRules(rules, { host: 'api-12.svc.test' }).policy, 'PROXY'))
test('IP-CIDR 命中与不命中', () => { eq(RT.evaluateRules(rules, { host: '10.2.3.4' }).policy, 'DIRECT'); eq(RT.evaluateRules(rules, { host: '192.168.1.1' }).type, 'MATCH') })
test('DST-PORT / PROCESS-NAME / URL-REGEX / USER-AGENT', () => {
  eq(RT.evaluateRules(rules, { host: 'nope.xyz', port: 8443 }).policy, 'PROXY')
  eq(RT.evaluateRules(rules, { host: 'nope.xyz', process: 'telegram' }).policy, 'PROXY')
  eq(RT.evaluateRules(rules, { host: 'nope.xyz', url: 'https://secret.test/x' }).policy, 'PROXY')
  eq(RT.evaluateRules(rules, { host: 'nope.xyz', userAgent: 'Shadowrocket/2.0' }).policy, 'PROXY')
})
test('GEOIP 跳过并统计，MATCH 兜底', () => {
  const r = RT.evaluateRules(rules, { host: 'unmatched.invalid' })
  eq(r.type, 'MATCH'); eq(r.policy, 'PROXY'); eq(r.skipped, 1)
})
test('无 MATCH 时返回未命中', () => eq(RT.evaluateRules(['DOMAIN,a.com,DIRECT'], { host: 'b.com' }).matched, false))
console.log(`PASS=${pass} FAIL=${fail}`)
if (fail) process.exit(1)
