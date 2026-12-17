/* 分流规则导入导出往返测试 */
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')

let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}

const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')
function loadBundle(entry) {
  const out = esbuild.buildSync({
    entryPoints: [path.join(base, entry)],
    bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
    external: ['electron']
  }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const io = loadBundle('src/main/rules-io.ts')
const { parseRuleFile, formatRuleFile, isValidRule, RULE_TYPES } = io

console.log('\n== A. 规则合法性 ==')
test('合法规则通过', () => {
  ok(isValidRule('DOMAIN-SUFFIX,example.com,PROXY'))
  ok(isValidRule('GEOIP,CN,DIRECT'))
  ok(isValidRule('MATCH,PROXY'))
  ok(isValidRule('IP-CIDR,1.1.1.1/32,REJECT'))
})
test('非法规则被拒', () => {
  ok(!isValidRule(''))
  ok(!isValidRule('随便写的东西'))
  ok(!isValidRule('BOGUS-TYPE,x'))
  ok(!isValidRule('DOMAIN-SUFFIX'))
})

console.log('\n== B. list 格式解析 ==')
test('逐行解析并去注释空行', () => {
  const r = parseRuleFile(['# 注释', '', 'DOMAIN,a.com,PROXY', '  GEOIP,CN,DIRECT  ', '; 也注释'].join('\n'))
  ok(r.rules.length === 2, '规则数=' + r.rules.length)
  ok(r.rules[0] === 'DOMAIN,a.com,PROXY')
  ok(r.rules[1] === 'GEOIP,CN,DIRECT')
  ok(r.format === 'list')
})
test('重复规则去重', () => {
  const r = parseRuleFile('DOMAIN,a.com,PROXY\nDOMAIN,a.com,PROXY')
  ok(r.rules.length === 1, '规则数=' + r.rules.length)
})
test('非法行计入 skipped', () => {
  const r = parseRuleFile('DOMAIN,a.com,PROXY\n乱写\nGEOIP,CN,DIRECT')
  ok(r.rules.length === 2, '规则数=' + r.rules.length)
  ok(r.skipped === 1, 'skipped=' + r.skipped)
})
test('BOM 去除', () => {
  const r = parseRuleFile('\uFEFFDOMAIN,a.com,PROXY')
  ok(r.rules.length === 1 && r.rules[0].startsWith('DOMAIN'), JSON.stringify(r.rules))
})

console.log('\n== C. YAML 格式解析 ==')
test('解析 Clash YAML rules 数组', () => {
  const r = parseRuleFile('rules:\n  - DOMAIN,a.com,PROXY\n  - GEOIP,CN,DIRECT\n')
  ok(r.rules.length === 2, '规则数=' + r.rules.length)
  ok(r.format === 'yaml')
})
test('YAML 非法行同样被跳过', () => {
  const r = parseRuleFile('rules:\n  - DOMAIN,a.com,PROXY\n  - garbage\n')
  ok(r.rules.length === 1, '规则数=' + r.rules.length)
  ok(r.skipped === 1)
})

console.log('\n== D. 往返可逆 ==')
const ORIG = ['DOMAIN-SUFFIX,example.com,PROXY', 'GEOIP,CN,DIRECT', 'IP-CIDR,1.1.1.1/32,REJECT', 'MATCH,PROXY']
for (const fmt of ['list', 'yaml']) {
  test('往返 ' + fmt, () => {
    const text = formatRuleFile(ORIG, fmt)
    const back = parseRuleFile(text)
    ok(back.rules.length === ORIG.length, '回读数=' + back.rules.length)
    ok(JSON.stringify(back.rules) === JSON.stringify(ORIG), '内容不一致:\n' + JSON.stringify(back.rules))
  })
}
test('导出内容带表头注释', () => {
  const text = formatRuleFile(ORIG, 'list')
  ok(text.startsWith('#'), '缺注释头')
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
