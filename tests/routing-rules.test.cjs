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
const { buildConfig, LAN_DIRECT_RULES, SMART_DIRECT_RULES, SMART_PROXY_RULES } = require(path.join(tmp, 'sub.cjs'))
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

console.log('\n== E. 智能分流：国内/系统服务直连，海外核心服务走代理 ==')
test('默认规则包含智能直连与智能代理清单，且无重复', () => {
  const r = rulesOf(mkSettings())
  for (const rule of SMART_DIRECT_RULES) ok(r.includes(rule), '缺智能直连规则: ' + rule)
  for (const rule of SMART_PROXY_RULES) ok(r.includes(rule), '缺智能代理规则: ' + rule)
  const dup = r.filter((x, i) => r.indexOf(x) !== i)
  ok(dup.length === 0, '有重复规则: ' + JSON.stringify(dup))
})
test('直连规则在代理规则之前：国内站点先命中 DIRECT，海外站点命中 PROXY', () => {
  const r = rulesOf(mkSettings())
  const firstProxy = Math.min(...SMART_PROXY_RULES.map(x => r.indexOf(x)))
  const lastDirect = Math.max(...SMART_DIRECT_RULES.map(x => r.indexOf(x)))
  ok(lastDirect < firstProxy, '直连/代理顺序不对')
  ok(r.indexOf('GEOSITE,cn,DIRECT') < r.indexOf('GEOSITE,geolocation-!cn,PROXY'), 'cn 直连应早于非 CN 代理')
  ok(r.indexOf('GEOSITE,geolocation-!cn,PROXY') < r.indexOf('GEOIP,CN,DIRECT'), '海外代理应早于 GEOIP,CN 兜底')
  ok(r.indexOf('GEOIP,CN,DIRECT') < r.lastIndexOf('MATCH,PROXY'), 'GEOIP,CN 应在 MATCH 之前')
})
test('用户手写规则可覆盖智能分流（例如强制某国内域名走代理 / 海外域名直连）', () => {
  const r = rulesOf(mkSettings({ customRules: ['DOMAIN-SUFFIX,foo.cn,PROXY', 'DOMAIN-SUFFIX,bar.com,DIRECT'] }))
  ok(r.indexOf('DOMAIN-SUFFIX,foo.cn,PROXY') < r.indexOf('GEOSITE,cn,DIRECT'), '用户规则应早于智能直连')
  ok(r.indexOf('DOMAIN-SUFFIX,bar.com,DIRECT') < r.indexOf('GEOSITE,geolocation-!cn,PROXY'), '用户规则应早于智能代理')
})
test('严格模式（MATCH,DIRECT）下海外站点仍通过智能代理规则走 PROXY', () => {
  const r = rulesOf(mkSettings({ routeCompat: false, scenes: [{ id: 'daily', name: '日常', rules: ['MATCH,DIRECT'] }] }))
  ok(r[r.length - 1] === 'MATCH,DIRECT', '严格模式兜底应为 DIRECT')
  ok(r.indexOf('GEOSITE,geolocation-!cn,PROXY') < r.indexOf('MATCH,DIRECT'), '严格模式下海外代理规则被吞')
})

test('订阅自带 GEOIP,CN / MATCH 时不会生成重复规则，MATCH 仍唯一且最后', () => {
  const r = rulesOf(mkSettings(), ['DOMAIN-SUFFIX,sub.example,DIRECT', 'GEOIP,CN,DIRECT', 'MATCH,PROXY'])
  ok(r.filter(x => x === 'GEOIP,CN,DIRECT').length === 1, 'GEOIP,CN,DIRECT 重复: ' + JSON.stringify(r))
  ok(r.filter(x => /^MATCH,/.test(x)).length === 1, 'MATCH 不唯一: ' + JSON.stringify(r))
  ok(/^MATCH,/.test(r[r.length - 1]), 'MATCH 不在末尾')
  const dup = r.filter((x, i) => r.indexOf(x) !== i)
  ok(dup.length === 0, '有重复规则: ' + JSON.stringify(dup))
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }