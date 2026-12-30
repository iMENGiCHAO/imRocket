/* 规则类型补齐（§7.2 ruletypes）：类型分析 / MITM 等效降级 / 拒绝响应合成 / mihomo -t 文本校验 / 接线门禁
 * 运行: node tests/ruletypes.test.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { createRequire } = require('node:module')
const { spawnSync } = require('node:child_process')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')

let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function read(rel) { return fs.readFileSync(path.join(base, rel), 'utf-8') }

function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const rt = loadBundle('src/main/ruletypes.ts')

console.log('\n== A. 规则行解析（含逻辑规则括号内逗号） ==')
test('普通三段式解析', () => {
  eq(rt.parseRuleLine('DOMAIN-SUFFIX,example.com,PROXY'), { type: 'DOMAIN-SUFFIX', payload: 'example.com', target: 'PROXY' })
})
test('MATCH 两段式解析 + FINAL 归一', () => {
  eq(rt.parseRuleLine('MATCH,PROXY'), { type: 'MATCH', payload: '', target: 'PROXY' })
  eq(rt.parseRuleLine('FINAL,DIRECT').type, 'MATCH')
})
test('AND/OR/NOT 子规则里的逗号不被切碎', () => {
  const p = rt.parseRuleLine('AND,((DOMAIN,a.com),(DST-PORT,443)),REJECT')
  eq(p, { type: 'AND', payload: '((DOMAIN,a.com),(DST-PORT,443))', target: 'REJECT' })
  const p2 = rt.parseRuleLine('OR,((DOMAIN,a.com),(DOMAIN,b.com)),PROXY')
  eq(p2.payload, '((DOMAIN,a.com),(DOMAIN,b.com))')
  const p3 = rt.parseRuleLine('NOT,((DOMAIN,a.com)),DIRECT')
  eq(p3.payload, '((DOMAIN,a.com))')
})
test('缺段/注释/空行无法解析', () => {
  eq(rt.parseRuleLine('DOMAIN,a.com'), null)
  eq(rt.parseRuleLine('# DOMAIN,a.com,PROXY'), null)
  eq(rt.parseRuleLine(''), null)
})

console.log('\n== B. 类型分析：原生 / MITM 降级 / 非法 ==')
test('新增原生类型全部判为 native', () => {
  for (const l of [
    'DOMAIN-WILDCARD,*.example.com,PROXY', 'DOMAIN-REGEX,^(.+\\.)?example\\.(com|net)$,REJECT',
    'GEOSITE,cn,DIRECT', 'DST-PORT,443,PROXY', 'SRC-PORT,12345,DIRECT', 'PROCESS-NAME,curl,DIRECT',
    'IN-TYPE,HTTP,PROXY', 'IP-ASN,56040,DIRECT', 'IP-CIDR,10.0.0.0/8,DIRECT', 'IP-CIDR6,fc00::/7,DIRECT',
    'AND,((DOMAIN,a.com),(DST-PORT,443)),REJECT', 'OR,((DOMAIN,a.com),(DOMAIN,b.com)),PROXY',
    'NOT,((DOMAIN,a.com)),DIRECT', 'MATCH,DIRECT'
  ]) {
    const a = rt.analyzeRule(l)
    eq(a.kind, 'native', l + ' 应为 native，实际 ' + a.kind + ' ' + (a.reason || ''))
  }
})
test('USER-AGENT + REJECT → MITM user-agent 降级', () => {
  const a = rt.analyzeRule('USER-AGENT,MicroMessenger*,REJECT')
  eq(a.kind, 'mitm')
  eq(a.mitmRule.kind, 'user-agent')
  eq(a.mitmRule.pattern, 'MicroMessenger*')
  eq(a.mitmRule.policy, 'REJECT')
})
test('URL-REGEX + REJECT → MITM url-regex 降级', () => {
  const a = rt.analyzeRule('URL-REGEX,^https?://.+/item.+,REJECT')
  eq(a.kind, 'mitm')
  eq(a.mitmRule.kind, 'url-regex')
  eq(a.mitmRule.pattern, '^https?://.+/item.+')
})
test('USER-AGENT / URL-REGEX 的非 REJECT 目标明确报错', () => {
  const a = rt.analyzeRule('USER-AGENT,foo,DIRECT')
  eq(a.kind, 'invalid')
  ok(/REJECT/.test(a.reason), '应提示仅支持 REJECT：' + a.reason)
  eq(rt.analyzeRule('URL-REGEX,^https,PROXY').kind, 'invalid')
})
test('REJECT-IMG/VIDEO/TINYGIF/DICT/ARRAY/200/NO-DROP → MITM reject-type 降级', () => {
  for (const pol of ['REJECT-IMG', 'REJECT-VIDEO', 'REJECT-TINYGIF', 'REJECT-DICT', 'REJECT-ARRAY', 'REJECT-200', 'REJECT-NO-DROP']) {
    const a = rt.analyzeRule('DOMAIN-SUFFIX,img.example.com,' + pol)
    eq(a.kind, 'mitm', pol)
    eq(a.mitmRule.kind, 'reject-type')
    eq(a.mitmRule.policy, pol)
    eq(a.mitmRule.matchType, 'DOMAIN-SUFFIX')
  }
})
test('MITM 拒绝策略只接受域名类匹配，非域名类型报错', () => {
  const a = rt.analyzeRule('DST-PORT,443,REJECT-IMG')
  eq(a.kind, 'invalid')
  ok(/MITM/.test(a.reason), a.reason)
})
test('未知类型 / PROTOCOL 单用 / 非法正则为 invalid 且带原因', () => {
  const a1 = rt.analyzeRule('FOO-BAR,x,REJECT')
  eq(a1.kind, 'invalid'); ok(/不支持规则类型/.test(a1.reason), a1.reason)
  eq(rt.analyzeRule('PROTOCOL,UDP,REJECT').kind, 'invalid')
  eq(rt.normalizeRuleLine('AND,((PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP'), 'AND,((NETWORK,UDP),(DST-PORT,443)),REJECT')
  eq(rt.analyzeRule('AND,((PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP').kind, 'native')
  const a3 = rt.analyzeRule('DOMAIN-REGEX,[unclosed,REJECT')
  eq(a3.kind, 'invalid'); ok(/正则非法/.test(a3.reason), a3.reason)
})

console.log('\n== C. splitRulesForMihomo 拆分 ==')
const mixed = [
  'DOMAIN,keep-native.com,REJECT',
  'USER-AGENT,TestUA*,REJECT',
  'URL-REGEX,^https?://bad\\.com/,REJECT',
  'DOMAIN-SUFFIX,img.example.com,REJECT-IMG',
  'FOO-BAR,x,REJECT',
  'DOMAIN,keep-native.com,REJECT'
]
test('native 只留 mihomo 支持的类型，且去重', () => {
  const r = rt.splitRulesForMihomo(mixed)
  eq(r.native, ['DOMAIN,keep-native.com,REJECT'])
  ok(!r.native.some(l => /USER-AGENT|URL-REGEX|REJECT-IMG/.test(l)), 'native 里不应出现 mihomo 不支持的类型')
})
test('mitm 收集到 3 条等效规则，id 唯一', () => {
  const r = rt.splitRulesForMihomo(mixed)
  eq(r.mitm.length, 3)
  eq(new Set(r.mitm.map(x => x.id)).size, 3)
  eq(r.mitm.map(x => x.kind), ['user-agent', 'url-regex', 'reject-type'])
})
test('invalid 收集到 1 条并带原因', () => {
  const r = rt.splitRulesForMihomo(mixed)
  eq(r.invalid.length, 1)
  eq(r.invalid[0].line, 'FOO-BAR,x,REJECT')
  ok(r.invalid[0].reason.includes('FOO-BAR'))
})
test('collectMitmRules 只返回 MITM 规则', () => {
  const ms = rt.collectMitmRules(['DOMAIN,a.com,REJECT', 'USER-AGENT,foo*,REJECT'])
  eq(ms.length, 1); eq(ms[0].kind, 'user-agent')
})

console.log('\n== D. MITM 匹配与执行 ==')
test('USER-AGENT 通配符匹配（大小写不敏感、整串锚定）', () => {
  const rules = rt.collectMitmRules(['USER-AGENT,MicroMessenger*,REJECT'])
  ok(rt.evaluateMitmRequestRules(rules, { url: 'https://a.com/', headers: { 'User-Agent': 'MicroMessenger Client 8.0' } }), '应命中')
  eq(rt.evaluateMitmRequestRules(rules, { url: 'https://a.com/', headers: { 'User-Agent': 'curl/8.4.0' } }), null)
  eq(rt.evaluateMitmRequestRules(rules, { url: 'https://a.com/', headers: {} }), null)
})
test('URL-REGEX 命中完整 URL，不跨规则误伤', () => {
  const rules = rt.collectMitmRules(['URL-REGEX,^https?://.+/item.+,REJECT'])
  ok(rt.evaluateMitmRequestRules(rules, { url: 'https://shop.example.com/item/abc/123' }))
  eq(rt.evaluateMitmRequestRules(rules, { url: 'https://shop.example.com/cart' }), null)
})
test('请求阶段拒绝策略按 DOMAIN-SUFFIX 命中（DICT/ARRAY/200/NO-DROP）', () => {
  const rules = rt.collectMitmRules(['DOMAIN-SUFFIX,api.example.com,REJECT-DICT', 'DOMAIN,empty.example.com,REJECT-200'])
  const hit = rt.evaluateMitmRequestRules(rules, { url: 'https://sub.api.example.com/v1', host: 'sub.api.example.com' })
  ok(hit && hit.policy === 'REJECT-DICT')
  const hit2 = rt.evaluateMitmRequestRules(rules, { url: 'https://empty.example.com/', host: 'empty.example.com' })
  ok(hit2 && hit2.policy === 'REJECT-200')
  eq(rt.evaluateMitmRequestRules(rules, { url: 'https://other.example.com/', host: 'other.example.com' }), null)
})
test('响应阶段按 Content-Type 判 REJECT-IMG / REJECT-VIDEO', () => {
  const rules = rt.collectMitmRules(['DOMAIN-SUFFIX,cdn.example.com,REJECT-IMG', 'DOMAIN-SUFFIX,cdn.example.com,REJECT-VIDEO'])
  const h1 = rt.evaluateMitmResponseRules(rules, { url: 'https://cdn.example.com/a.png', host: 'cdn.example.com', contentType: 'image/png' })
  ok(h1 && h1.policy === 'REJECT-IMG')
  const h2 = rt.evaluateMitmResponseRules(rules, { url: 'https://cdn.example.com/a.mp4', host: 'cdn.example.com', contentType: 'video/mp4; charset=binary' })
  ok(h2 && h2.policy === 'REJECT-VIDEO')
  eq(rt.evaluateMitmResponseRules(rules, { url: 'https://cdn.example.com/a.js', host: 'cdn.example.com', contentType: 'application/javascript' }), null)
  eq(rt.evaluateMitmResponseRules(rules, { url: 'https://other.com/a.png', host: 'other.com', contentType: 'image/png' }), null)
})
test('域名匹配器语义：DOMAIN / SUFFIX / KEYWORD / WILDCARD / REGEX', () => {
  ok(rt.matchDomainRule('DOMAIN', 'a.com', 'A.COM'))
  ok(!rt.matchDomainRule('DOMAIN', 'a.com', 'www.a.com'))
  ok(rt.matchDomainRule('DOMAIN-SUFFIX', 'a.com', 'x.a.com'))
  ok(!rt.matchDomainRule('DOMAIN-SUFFIX', 'a.com', 'xa.com'))
  ok(rt.matchDomainRule('DOMAIN-KEYWORD', 'goog', 'www.google.com'))
  ok(rt.matchDomainRule('DOMAIN-WILDCARD', '*.a.com', 'x.y.a.com'))
  ok(!rt.matchDomainRule('DOMAIN-WILDCARD', '*.a.com', 'a.com'))
  ok(rt.matchDomainRule('DOMAIN-REGEX', '^(.+\\.)?example\\.(com|net)$', 'a.example.net'))
})

console.log('\n== E. 拒绝响应合成（对齐 Shadowrocket 语义） ==')
test('REJECT-IMG / REJECT-TINYGIF → 200 + 1px GIF', () => {
  for (const p of ['REJECT-IMG', 'REJECT-TINYGIF']) {
    const r = rt.rejectResponseFor(p)
    eq(r.status, 200); eq(r.headers['content-type'], 'image/gif')
    ok(r.body.slice(0, 3).toString() === 'GIF', 'GIF 头')
    ok(r.body.length > 30 && r.body.length < 100, '应为 1 像素 GIF')
  }
})
test('REJECT-VIDEO → 200 + video/mp4 容器', () => {
  const r = rt.rejectResponseFor('REJECT-VIDEO')
  eq(r.status, 200); eq(r.headers['content-type'], 'video/mp4')
  ok(r.body.includes(Buffer.from('ftypmp42')), '应含 ftyp box')
})
test('REJECT-DICT → {}，REJECT-ARRAY → []，REJECT-200 → 空 200', () => {
  eq(rt.rejectResponseFor('REJECT-DICT').body.toString(), '{}')
  eq(rt.rejectResponseFor('REJECT-ARRAY').body.toString(), '[]')
  const r200 = rt.rejectResponseFor('REJECT-200')
  eq(r200.status, 200); eq(r200.body.length, 0)
})
test('REJECT-NO-DROP / REJECT → 403', () => {
  eq(rt.rejectResponseFor('REJECT-NO-DROP').status, 403)
  eq(rt.rejectResponseFor('REJECT').status, 403)
})

console.log('\n== F. mihomo -t 输出文本解析（§1 硬纪律：不能只看退出码） ==')
function parseTestOutput() {
  // core.ts 里 parseConfigTestOutput 不依赖 electron，抽出来单测
  const src = read('src/main/core.ts')
  const m = src.match(/export function parseConfigTestOutput[\s\S]*?\n\}\n/)
  if (!m) throw new Error('core.ts 缺少 parseConfigTestOutput')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-pto-'))
  fs.writeFileSync(path.join(tmp, 'core.ts'), "import fs from 'node:fs'\nimport path from 'node:path'\n" + m[0])
  try {
    esbuild.buildSync({ entryPoints: [path.join(tmp, 'core.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'core.cjs'), nodePaths: [path.join(base, 'node_modules')] })
    return require(path.join(tmp, 'core.cjs')).parseConfigTestOutput
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ } }
}
const parseOut = parseTestOutput()
test('输出含 "test is successful" → 通过', () => {
  eq(parseOut('level=info msg="Start initial configuration in progress"\nconfiguration file /a.yaml test is successful\n', 0), null)
})
test('exit 0 但输出 "test failed" → 仍判失败并提取 msg', () => {
  const out = 'time="x" level=error msg="rules[0] [USER-AGENT,foo,REJECT] error: unsupported rule type: USER-AGENT"\nconfiguration file /a.yaml test failed\n'
  const err = parseOut(out, 0)
  ok(err && /unsupported rule type: USER-AGENT/.test(err), '应提取 error msg：' + err)
})
test('exit 1 + test failed → 返回错误文本', () => {
  const err = parseOut('level=error msg="proxy not found: NO_SUCH"\nconfiguration file /a.yaml test failed', 1)
  ok(/proxy not found/.test(err), err)
})
test('无明确错误行时回退到输出尾部 + exit 码', () => {
  const err = parseOut('something weird happened', 1)
  ok(/something weird happened/.test(err) && /exit=1/.test(err), err)
})

console.log('\n== G. subscription.buildConfig：不支持的类型不进 config.yaml ==')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-rt-'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ } })
const subCopied = new Set()
function copySubDeps(fileName) {
  if (subCopied.has(fileName)) return
  subCopied.add(fileName)
  let text = read('src/main/' + fileName)
  if (fileName === 'subscription.ts') text = text.replace("import { app } from 'electron'", "const app = { getPath: () => " + JSON.stringify(tmp) + " }")
  fs.writeFileSync(path.join(tmp, fileName), text)
  for (const mm of text.matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)) {
    let dep = mm[1]
    if (!dep.endsWith('.ts')) dep += '.ts'
    if (fs.existsSync(path.join(base, 'src/main', dep))) copySubDeps(dep)
  }
}
copySubDeps('subscription.ts')
const subPath = path.join(tmp, 'subscription.ts')
esbuild.buildSync({ entryPoints: [subPath], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'sub.cjs'), nodePaths: [path.join(base, 'node_modules')] })
const sub = require(path.join(tmp, 'sub.cjs'))
const yaml = req('js-yaml')

const cfgSettings = {
  mixedPort: 7897, controllerPort: 9090, customRules: mixed, modules: [], groups: [], scenes: [], currentScene: 'default',
  dns: { enable: false }, tun: { enable: false }, ruleProviders: []
}
test('buildConfig 产出的 rules 中不含 USER-AGENT / URL-REGEX / REJECT-IMG / 非法类型', () => {
  const cfgText = sub.buildConfig([{ name: 'N1', type: 'ss', server: '1.1.1.1', port: 443, cipher: 'aes-128-gcm', password: 'x' }], [], cfgSettings, [])
  const doc = yaml.load(cfgText)
  const rules = doc.rules || []
  ok(rules.includes('DOMAIN,keep-native.com,REJECT'), '原生规则应保留：' + JSON.stringify(rules))
  for (const r of rules) {
    ok(!/^USER-AGENT|^URL-REGEX|REJECT-IMG|FOO-BAR/.test(r), '不应写入内核：' + r)
  }
})
test('buildConfig 无节点分支同样过滤掉不支持的类型', () => {
  const cfgText = sub.buildConfig([], [], cfgSettings, [])
  const rules = yaml.load(cfgText).rules || []
  ok(rules.includes('DOMAIN,keep-native.com,REJECT'))
  ok(!rules.some(r => /USER-AGENT|URL-REGEX|REJECT-IMG|FOO-BAR/.test(r)), JSON.stringify(rules))
})
test('模块规则里的 USER-AGENT 同样被过滤，原生模块规则保留', () => {
  const mods = [{ id: 'm1', name: 'm', desc: '', content: '[Rule]\nDOMAIN,mod-native.com,REJECT\nUSER-AGENT,ModUA*,REJECT', enabled: true, order: 0 }]
  const cfgText = sub.buildConfig([{ name: 'N1', type: 'ss', server: '1.1.1.1', port: 443, cipher: 'aes-128-gcm', password: 'x' }], [], { ...cfgSettings, customRules: [], modules: mods }, [])
  const rules = yaml.load(cfgText).rules || []
  ok(rules.includes('DOMAIN,mod-native.com,REJECT'))
  ok(!rules.some(r => /USER-AGENT/.test(r)), JSON.stringify(rules))
})

console.log('\n== H. 真机 mihomo -t 门禁（真二进制） ==')
function runMihomoTest(yamlText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-mt-'))
  for (const g of ['country.mmdb', 'geosite.dat', 'ASN.mmdb']) {
    fs.copyFileSync(path.join(base, 'resources/geo', g), path.join(dir, g))
  }
  const f = path.join(dir, 'config.yaml')
  fs.writeFileSync(f, yamlText)
  const coreBin = path.join(base, 'resources/bin/mihomo-' + process.arch)
  const r = spawnSync(fs.existsSync(coreBin) ? coreBin : path.join(base, 'resources/bin/mihomo'), ['-t', '-d', dir, '-f', f], { timeout: 60000, encoding: 'utf-8' })
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  return { status: r.status, out: String(r.stdout || '') + '\n' + String(r.stderr || '') }
}
const nativeCfg = sub.buildConfig([{ name: 'N1', type: 'ss', server: '1.1.1.1', port: 443, cipher: 'aes-128-gcm', password: 'x' }], [], {
  ...cfgSettings, customRules: [
    'DOMAIN-WILDCARD,*.example.com,REJECT', 'DOMAIN-REGEX,^(.+\\.)?example\\.(com|net)$,REJECT',
    'DST-PORT,443,PROXY', 'SRC-PORT,12345,DIRECT', 'PROCESS-NAME,curl,DIRECT', 'IN-TYPE,HTTP,PROXY',
    'AND,((DOMAIN,a.com),(DST-PORT,443)),REJECT', 'OR,((DOMAIN,a.com),(DOMAIN,b.com)),PROXY',
    'NOT,((DOMAIN,a.com)),DIRECT', 'IP-CIDR,10.0.0.0/8,DIRECT', 'DOMAIN-SUFFIX,img.example.com,REJECT-IMG',
    'USER-AGENT,MicroMessenger*,REJECT', 'URL-REGEX,^https?://.+/item.+,REJECT', 'FOO-BAR,x,REJECT', 'MATCH,DIRECT'
  ]
}, [])
test('原生类型（含 AND/OR/NOT/端口/进程/入站类型）真机 mihomo -t 通过（输出含 test is successful）', () => {
  const r = runMihomoTest(nativeCfg)
  ok(/test is successful/.test(r.out), 'mihomo -t 未通过：' + r.out.slice(-400))
  eq(parseOut(r.out, r.status), null, '输出文本解析应判成功')
})
test('IP-ASN 规则 + 内置 ASN.mmdb → 真机 mihomo -t 通过', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-asn-'))
  fs.copyFileSync(path.join(base, 'resources/geo/ASN.mmdb'), path.join(dir, 'ASN.mmdb'))
  const f = path.join(dir, 'config.yaml')
  fs.writeFileSync(f, 'mixed-port: 7899\nproxies: []\nrules:\n  - IP-ASN,56040,DIRECT\n  - MATCH,DIRECT\n')
  const coreBin = path.join(base, 'resources/bin/mihomo-' + process.arch)
  const r = spawnSync(fs.existsSync(coreBin) ? coreBin : path.join(base, 'resources/bin/mihomo'), ['-t', '-d', dir, '-f', f], { timeout: 60000, encoding: 'utf-8' })
  const out = String(r.stdout || '') + '\n' + String(r.stderr || '')
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  ok(/test is successful/.test(out), 'IP-ASN 未通过：' + out.slice(-400))
})
test('同一配置里若把 USER-AGENT 直接写入内核 → mihomo -t 失败且输出解析能抓出原因', () => {
  const bad = nativeCfg.replace('rules:\n', 'rules:\n  - USER-AGENT,MicroMessenger*,REJECT\n')
  const r = runMihomoTest(bad)
  const err = parseOut(r.out, r.status)
  ok(err && /unsupported rule type: USER-AGENT/.test(err), '应解析出 unsupported rule type：' + err)
})

console.log('\n== H2. 扩展参数 / PROTOCOL / pre-matching ==')
test('normalizeRuleLine：FINAL→MATCH、extended-matching 不写入内核、no-resolve 保留', () => {
  eq(rt.normalizeRuleLine('FINAL,DIRECT'), 'MATCH,DIRECT')
  eq(rt.normalizeRuleLine('DOMAIN-SUFFIX,a.com,PROXY,extended-matching'), 'DOMAIN-SUFFIX,a.com,PROXY')
  eq(rt.normalizeRuleLine('IP-CIDR,10.0.0.0/8,DIRECT,no-resolve'), 'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve')
  eq(rt.normalizeRuleLine('IP-CIDR,10.0.0.0/8,DIRECT,pre-matching,no-resolve'), 'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve')
})
test('逻辑规则 PROTOCOL 子规则转成 mihomo NETWORK', () => {
  eq(rt.normalizeRuleLine('AND,((PROTOCOL,UDP),(DST-PORT,443)),REJECT'), 'AND,((NETWORK,UDP),(DST-PORT,443)),REJECT')
  eq(rt.analyzeRule('AND,((PROTOCOL,UDP),(DST-PORT,443)),REJECT').kind, 'native')
  eq(rt.analyzeRule('AND,((PROTOCOL,ICMP),(DST-PORT,443)),REJECT').kind, 'invalid')
  eq(rt.analyzeRule('AND,((PROTOCOL,UDP),(PROTOCOL,ICMP)),REJECT').kind, 'invalid')
  eq(rt.analyzeRule('PROTOCOL,UDP,REJECT').kind, 'invalid')
  eq(rt.normalizeRuleLine('AND,((PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP'), 'AND,((NETWORK,UDP),(DST-PORT,443)),REJECT')
  eq(rt.analyzeRule('AND,((PROTOCOL,UDP),(DST-PORT,443)),REJECT-NO-DROP').kind, 'native')
})
test('pre-matching 规则自动前置，MITM 规则同样前置', () => {
  const r = rt.splitRulesForMihomo([
    'DOMAIN-SUFFIX,normal.com,PROXY',
    'DOMAIN,ad.com,REJECT,pre-matching',
    'USER-AGENT,AdApp*,REJECT',
    'USER-AGENT,Banner*,REJECT,pre-matching',
    'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
    'MATCH,PROXY'
  ])
  eq(r.native[0], 'DOMAIN,ad.com,REJECT')
  eq(r.native[r.native.length - 1], 'MATCH,PROXY')
  const r2 = rt.splitRulesForMihomo(['DOMAIN,keep.com,PROXY,pre-matching', 'DOMAIN,first.com,PROXY'])
  eq(r2.native[0], 'DOMAIN,keep.com,PROXY')
  eq(r2.native[1], 'DOMAIN,first.com,PROXY')
  eq(r.mitm[0].pattern, 'Banner*')
  eq(r.mitm[1].pattern, 'AdApp*')
  eq(r.mitm[0].preMatching, true)
})
test('带扩展参数的 native 规则写入真内核配置仍可通过 mihomo -t', () => {
  const cfg = nativeCfg.replace('rules:\n', 'rules:\n  - DOMAIN-SUFFIX,flag.example.com,PROXY\n  - IP-CIDR,10.0.0.0/8,DIRECT,no-resolve\n  - AND,((NETWORK,UDP),(DST-PORT,443)),REJECT\n')
  const r = runMihomoTest(cfg)
  ok(/test is successful/.test(r.out), 'mihomo -t 未通过：' + r.out.slice(-400))
})

console.log('\n== I. 接线门禁（纯文本断言，防回退） ==')
test('subscription.ts 通过 splitRulesForMihomo 过滤用户规则与订阅规则', () => {
  const c = read('src/main/subscription.ts')
  ok(c.includes("from './ruletypes'"))
  ok(c.includes('splitRulesForMihomo(allUserRules).native'), '用户规则未过滤')
  ok(c.includes('splitRulesForMihomo(subRules || []).native'), '订阅规则未过滤')
})
test('core.ts validateConfig 走 parseConfigTestOutput（解析文本而非只看退出码）', () => {
  const c = read('src/main/core.ts')
  ok(c.includes('parseConfigTestOutput'))
  ok(/test is successful/i.test(c) && /test failed/i.test(c))
  ok(c.includes('validateConfigText'))
  ok(c.includes('spawnSync'))
})
test('index.ts：保存前预校验 + 同步 MITM 规则 + 状态暴露', () => {
  const c = read('src/main/index.ts')
  ok(c.includes('prevalidateSettings'))
  ok(c.includes('syncMitmRules(settings)'), 'writeConfig 未同步 MITM 规则')
  ok(c.includes("rules:setCustom") && /prevalidateSettings\(next\)/.test(c))
  ok(c.includes('mitmRules: getMitmRules()'))
})
test('mitm.ts 接入请求阶段 + 响应阶段规则判定', () => {
  const c = read('src/main/mitm.ts')
  ok(c.includes('evaluateMitmRequestRules(ruleCfg'))
  ok(c.includes('evaluateMitmResponseRules(ruleCfg'))
  ok(c.includes('setMitmRules'))
})
test('RulesView：规则类型下拉含 11 种待补类型，且有 MITM 提示', () => {
  const c = read('src/renderer/src/views/RulesView.vue')
  for (const t of ['DOMAIN-WILDCARD', 'DOMAIN-REGEX', 'GEOSITE', 'DST-PORT', 'SRC-PORT', 'AND', 'OR', 'NOT', 'PROCESS-NAME', 'IN-TYPE', 'IP-ASN', 'USER-AGENT', 'URL-REGEX']) {
    ok(c.includes("v: '" + t + "'") || c.includes(t), 'RulesView 缺类型 ' + t)
  }
  ok(c.includes('MITM'), '缺 MITM 提示')
  ok(c.includes('aria-label="规则类型"') || c.includes('label="规则类型"'), '缺规则类型下拉')
  ok(c.includes('IP-ASN') && c.includes('ASN.mmdb'), 'IP-ASN 缺数据库提示')
})
test('preload / env.d.ts 已有 setCustomRules 通道（无需新增 API）', () => {
  ok(read('src/preload/index.ts').includes('setCustomRules'))
})

console.log('\n== 行为级接线断言（P2-3） ==')
test('resolveMitmRules：模块规则+用户规则合并后 MITM 规则生成并可用 evaluateMitmRequestRules 命中', () => {
  const r = rt.resolveMitmRules(['USER-AGENT,ModUA*,REJECT'], ['DOMAIN,modtest.com,REJECT', 'URL-REGEX,^https?://block\\.example\\.com/,REJECT'])
  eq(r.native, ['DOMAIN,modtest.com,REJECT'])
  eq(r.mitm.length, 2)
  eq(r.invalid.length, 0)
  const hit = rt.evaluateMitmRequestRules(r.mitm, { url: 'http://x.com/get', host: 'x.com', headers: { 'user-agent': 'ModUA-1' } })
  ok(hit && hit.policy === 'REJECT', '模块 UA 规则应命中')
  const hit2 = rt.evaluateMitmRequestRules(r.mitm, { url: 'https://block.example.com/x', host: 'block.example.com', headers: {} })
  ok(hit2 && hit2.policy === 'REJECT', '用户 URL-REGEX 规则应命中')
})
test('index.ts syncMitmRules 通过 resolveMitmRules 合成并 setMitmRules；prevalidateSettings 覆盖模块规则', () => {
  const idx = read('src/main/index.ts')
  ok(/function syncMitmRules[\s\S]{0,400}resolveMitmRules\(modRules, userRules\)[\s\S]{0,120}setMitmRules\(mitm\)/.test(idx), 'syncMitmRules 未走 resolveMitmRules/setMitmRules')
  const pv = idx.slice(idx.indexOf('function prevalidateSettings'), idx.indexOf('async function applyConfigHot'))
  ok(pv.includes('moduleRules(') && pv.includes('splitRulesForMihomo('), 'prevalidateSettings 未同时校验模块规则')
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }