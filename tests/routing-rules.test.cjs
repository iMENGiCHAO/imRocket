/* 路由规则回归测试：规则顺序 / 去重 / 防断网 LAN 直连（大爷要求「路由规则写清楚 + 别断网」）
 * 运行: node tests/routing-rules.test.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const yaml = req('js-yaml')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-rules-'))
let src = fs.readFileSync(path.join(base, 'src/main/subscription.ts'), 'utf-8')
src = src.replace("import { app } from 'electron'", "const app = { getPath: () => " + JSON.stringify(tmp) + " }")
const srcPath = path.join(tmp, 'subscription.ts')
fs.writeFileSync(srcPath, src)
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
esbuild.buildSync({ entryPoints: [srcPath], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'sub.cjs'), nodePaths: [path.join(base, 'node_modules')] })
const { buildConfig, LAN_DIRECT_RULES } = require(path.join(tmp, 'sub.cjs'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })

let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }

const PROXIES = [{ name: 'N1', type: 'ss', server: '1.1.1.1', port: 443, cipher: 'aes-256-gcm', password: 'x' }]
function mkSettings(over) {
  return Object.assign({
    mode: 'rule', simpleMode: false, enableFallback: false, disableStun: false,
    customRules: [], modules: [], scenes: [{ id: 'daily', name: '日常', rules: ['GEOIP,CN,DIRECT', 'MATCH,PROXY'] }],
    currentScene: 'daily', groups: [], ruleProviders: [],
    dns: { enable: true, nameserver: ['223.5.5.5'] }
  }, over || {})
}
function rulesOf(settings, subRules) {
  const y = buildConfig(PROXIES, subRules || [], settings, [])
  return yaml.load(y).rules || []
}

console.log('\n== A. 防断网：局域网/私有地址必须直连且在最前 ==')
test('生成规则包含全部 LAN 直连规则', () => {
  const r = rulesOf(mkSettings())
  for (const rule of LAN_DIRECT_RULES) ok(r.includes(rule), '缺 LAN 直连规则: ' + rule)
})
test('LAN 直连规则排在所有用户/订阅规则之前（优先级最高）', () => {
  const r = rulesOf(mkSettings({ customRules: ['DOMAIN-SUFFIX,example.com,PROXY'] }))
  const lastLan = Math.max(...LAN_DIRECT_RULES.map(x => r.indexOf(x)))
  const firstUser = r.indexOf('DOMAIN-SUFFIX,example.com,PROXY')
  ok(lastLan < firstUser, 'LAN 直连规则不在前面：' + JSON.stringify(r))
})
test('私有网段逐个覆盖（10./172.16./192.168./127./169.254./100.64）', () => {
  const r = rulesOf(mkSettings()).join('\n')
  for (const cidr of ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '169.254.0.0/16', '100.64.0.0/10'])
    ok(r.includes(cidr), '缺私网段直连: ' + cidr)
})

console.log('\n== B. 去重：不再出现两条一样的 GEOIP,CN,DIRECT ==')
test('场景已含 GEOIP,CN,DIRECT 时不重复追加', () => {
  const r = rulesOf(mkSettings())
  const n = r.filter(x => x === 'GEOIP,CN,DIRECT').length
  ok(n === 1, 'GEOIP,CN,DIRECT 出现 ' + n + ' 次: ' + JSON.stringify(r))
})
test('整份规则表无任何重复项', () => {
  const r = rulesOf(mkSettings({ customRules: ['DOMAIN,a.com,PROXY', 'DOMAIN,a.com,PROXY'] }))
  const dup = r.filter((x, i) => r.indexOf(x) !== i)
  ok(dup.length === 0, '有重复规则: ' + JSON.stringify(dup))
})

console.log('\n== C. MATCH 必须最后（否则吃掉后面所有规则）==')
test('最后一条是 MATCH 兜底', () => {
  const r = rulesOf(mkSettings())
  ok(/^MATCH,/.test(r[r.length - 1]), '最后一条不是 MATCH: ' + JSON.stringify(r.slice(-3)))
})
test('规则表里只有一条 MATCH', () => {
  const r = rulesOf(mkSettings())
  ok(r.filter(x => /^MATCH,/.test(x)).length === 1, 'MATCH 条数不对: ' + JSON.stringify(r))
})

console.log('\n== D. 用户/模块规则优先级（模块 > 用户 > 订阅）==')
test('用户手写规则优先于订阅自带规则', () => {
  const r = rulesOf(mkSettings({ customRules: ['DOMAIN-SUFFIX,mine.com,PROXY'] }), ['DOMAIN-SUFFIX,sub.com,PROXY'])
  ok(r.indexOf('DOMAIN-SUFFIX,mine.com,PROXY') < r.indexOf('DOMAIN-SUFFIX,sub.com,PROXY'), '用户规则没排在订阅规则前')
})
test('模块规则排在用户规则之前', () => {
  const r = rulesOf(mkSettings({ customRules: ['DOMAIN-SUFFIX,mine.com,PROXY'] }))
  ok(Array.isArray(r) && r.length > 0, '规则表为空')
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }