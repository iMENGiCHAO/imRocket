/* v0.7.0 Profiles 补段：[URL Rewrite] / [Header Rewrite] / [Body Rewrite] / [Map Local] / [Script]
 * 解析 / 合并 / 应用 / 往返渲染 / 计数。
 * 运行: node tests/v070-profiles-conf.test.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-v070-prof-'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })

esbuild.buildSync({
  entryPoints: [path.join(base, 'src/main/profiles.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: path.join(tmp, 'profiles.cjs'),
  nodePaths: [path.join(base, 'node_modules')]
})
const P = require(path.join(tmp, 'profiles.cjs'))

let pass = 0, fail = 0
const failures = []
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function eq(a, b, m) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; failures.push(n + ': ' + e.message); console.log('  FAIL ' + n + ' -> ' + e.message) } }

const CONF_TEXT = `# 顶层注释
[General]
ipv6 = false
skip-proxy = 127.0.0.1, *.local
dns-server = 223.5.5.5
fallback-dns-server = 1.1.1.1

[Rule]
DOMAIN-SUFFIX,example.com,PROXY
MATCH,DIRECT

[Host]
example.com = 127.0.0.1

[URL Rewrite]
^https?://a\\.com/ 302 https://b.com/
https://c.com REJECT
^d\\.com/,https://e.com/,307

[Header Rewrite]
^https?://a\\.com/ http-request header-add X-A hello
^https?://a\\.com/ http-response header-del Cookie

[Body Rewrite]
http-response ^https?://a\\.com/ "old" "new"

[Map Local]
^https?://a\\.com/ text "hello world"
^gif\\.com/ tiny-gif

[Script]
type=http-request,script-path=/x/a.js,pattern=^https?://a\\.com/,engine=jsc
some random garbage line

[MITM]
hostname = %APPEND% a.com, b.com
`

console.log('\n== A. 解析：大小写段名 / 注释空行 / 各段行格式 ==')
test('五段原始行被解析进 ParsedConf（含大小写段名、注释、空行）', () => {
  const c = P.parseShadowrocketConf(CONF_TEXT)
  eq(c.urlRewrites, [
    '^https?://a\\.com/ 302 https://b.com/',
    'https://c.com REJECT',
    '^d\\.com/,https://e.com/,307'
  ])
  eq(c.headerRewrites, [
    '^https?://a\\.com/ http-request header-add X-A hello',
    '^https?://a\\.com/ http-response header-del Cookie'
  ])
  eq(c.bodyRewrites, ['http-response ^https?://a\\.com/ "old" "new"'])
  eq(c.mapLocals, [
    '^https?://a\\.com/ text "hello world"',
    '^gif\\.com/ tiny-gif'
  ])
  eq(c.scripts, [
    'type=http-request,script-path=/x/a.js,pattern=^https?://a\\.com/,engine=jsc',
    'some random garbage line'
  ])
  // 旧段行为不变
  eq(c.general['ipv6'], 'false')
  eq(c.rules, ['DOMAIN-SUFFIX,example.com,PROXY', 'MATCH,DIRECT'])
  eq(c.hosts, ['example.com = 127.0.0.1'])
  eq(c.mitmHostnames, ['a.com', 'b.com'])
})

test('段名大小写 / 多余空格 / # 与 // 注释均兼容', () => {
  const c = P.parseShadowrocketConf(`[url rewrite]
# 井号注释
// 斜杠注释
line-a 302 https://x.com/

[HEADER REWRITE]
  ^h/ http-request header-add K V

[body rewrite]
http-response ^b/ "o" "n"

[map local]
^m/ text "t"

[Script]
type=rule,script-path=/r/r.js
`)
  eq(c.urlRewrites, ['line-a 302 https://x.com/'])
  eq(c.headerRewrites, ['^h/ http-request header-add K V'])
  eq(c.bodyRewrites, ['http-response ^b/ "o" "n"'])
  eq(c.mapLocals, ['^m/ text "t"'])
  eq(c.scripts, ['type=rule,script-path=/r/r.js'])
})

console.log('\n== B. mergeConfs：拼接 + 精确去重 + 顺序 ==')
test('新数组按 confs 顺序拼接，重复精确字符串只保留首次出现', () => {
  const c1 = P.parseShadowrocketConf('[URL Rewrite]\nline-a 302 x\nline-b 302 y\n[Script]\ntype=rule,script-path=/a.js')
  const c2 = P.parseShadowrocketConf('[URL Rewrite]\nline-a 302 x\nline-c 302 z\n[Script]\ntype=rule,script-path=/a.js')
  const m = P.mergeConfs([c1, c2])
  eq(m.urlRewrites, ['line-a 302 x', 'line-b 302 y', 'line-c 302 z'])
  eq(m.scripts, ['type=rule,script-path=/a.js'])
  // 旧逻辑回归：规则 hosts mitm 不变
  eq(m.rules, [])
  eq(m.hosts, [])
  eq(m.mitmHostnames, [])
})

console.log('\n== C. applyConfToSettings：四类重写 + 脚本写入 / 字段 / 去重 / 幂等 ==')
test('重写与脚本按结构化结果写入 settings.rewrites / settings.scripts', () => {
  const c = P.parseShadowrocketConf(CONF_TEXT)
  const n = P.applyConfToSettings({}, c)
  eq(n.rewrites.urlRewrites.length, 3)
  const r302 = n.rewrites.urlRewrites[0]
  eq(r302.id, 'prof-url-1')
  eq(r302.type, '302')
  eq(r302.pattern, '^https?://a\\.com/')
  eq(r302.replacement, 'https://b.com/')
  const rReject = n.rewrites.urlRewrites[1]
  eq(rReject.type, 'REJECT')
  eq(rReject.replacement, '')
  const r307 = n.rewrites.urlRewrites[2]
  eq(r307.type, '307')
  eq(r307.replacement, 'https://e.com/')

  eq(n.rewrites.headerRewrites.length, 2)
  const hAdd = n.rewrites.headerRewrites[0]
  eq(hAdd.id, 'prof-hdr-1')
  eq(hAdd.direction, 'http-request')
  eq(hAdd.action, 'header-add')
  eq(hAdd.name, 'X-A')
  eq(hAdd.value, 'hello')
  const hDel = n.rewrites.headerRewrites[1]
  eq(hDel.direction, 'http-response')
  eq(hDel.action, 'header-del')
  eq(hDel.name, 'Cookie')

  eq(n.rewrites.bodyRewrites.length, 1)
  const b = n.rewrites.bodyRewrites[0]
  eq(b.id, 'prof-body-1')
  eq(b.direction, 'http-response')
  eq(b.search, 'old')
  eq(b.replace, 'new')
  eq(b.isRegex, false)

  eq(n.rewrites.mapLocals.length, 2)
  const mText = n.rewrites.mapLocals[0]
  eq(mText.id, 'prof-loc-1')
  eq(mText.type, 'text')
  eq(mText.data, 'hello world')
  const mGif = n.rewrites.mapLocals[1]
  eq(mGif.type, 'tiny-gif')

  eq(n.scripts.length, 1) // 垃圾行被 parseScriptSpec 过滤
  const sc = n.scripts[0]
  eq(sc.id, 'prof-script-1')
  eq(sc.name, 'a.js')
  eq(sc.type, 'http-request')
  eq(sc.engine, 'jsc')
  eq(sc.scriptPath, '/x/a.js')
  eq(sc.pattern, '^https?://a\\.com/')
  eq(sc.code, '')
  eq(sc.enabled, true)
})

test('同一配置连续应用两次，四类重写与脚本数组长度不变（幂等不膨胀）', () => {
  const c = P.parseShadowrocketConf(CONF_TEXT)
  const n1 = P.applyConfToSettings({}, c)
  const n2 = P.applyConfToSettings(n1, c)
  eq(n2.rewrites.urlRewrites.length, n1.rewrites.urlRewrites.length)
  eq(n2.rewrites.headerRewrites.length, n1.rewrites.headerRewrites.length)
  eq(n2.rewrites.bodyRewrites.length, n1.rewrites.bodyRewrites.length)
  eq(n2.rewrites.mapLocals.length, n1.rewrites.mapLocals.length)
  eq(n2.scripts.length, n1.scripts.length)
})

test('配置内重复行只生成一条；已有同键条目不重复追加', () => {
  const dup = P.parseShadowrocketConf('[URL Rewrite]\n^a/ 302 https://b.com/\n^a/ 302 https://b.com/\n[Script]\ntype=rule,script-path=/x.js\ntype=rule,script-path=/x.js')
  const n1 = P.applyConfToSettings({}, dup)
  eq(n1.rewrites.urlRewrites.length, 1)
  eq(n1.scripts.length, 1)
  // 预置一条同键条目，再次应用不得重复
  const pre = {
    rewrites: { urlRewrites: [{ pattern: '^a/', type: '302', replacement: 'https://b.com/' }], headerRewrites: [], bodyRewrites: [], mapLocals: [] },
    scripts: [{ type: 'rule', scriptPath: '/x.js', pattern: '' }]
  }
  const n2 = P.applyConfToSettings(pre, dup)
  eq(n2.rewrites.urlRewrites.length, 1)
  eq(n2.scripts.length, 1)
})

console.log('\n== D. 旧行为不回归：规则 / Hosts / ipv6 / bypass / dns / mitm ==')
test('general 规则、Hosts、ipv6、bypass、dns、mitm 应用口径不变', () => {
  const s = { customRules: ['old'], hosts: [], bypass: [], ipv6: true, dns: { enable: false, nameserver: ['8.8.8.8'], fallback: [] }, mitm: { hostnames: ['keep.com'] } }
  const c = P.parseShadowrocketConf('[General]\nipv6 = false\nskip-proxy = 127.0.0.1,*.local\ndns-server = 223.5.5.5,https://dns.alidns.com/dns-query\nfallback-dns-server = 1.1.1.1\n[Rule]\nDOMAIN-SUFFIX,example.com,PROXY\n[Hosts]\nexample.com = 127.0.0.1\n[MITM]\nhostname = a.com')
  const n = P.applyConfToSettings(s, c)
  eq(n.customRules, ['DOMAIN-SUFFIX,example.com,PROXY'])
  eq(n.hosts, ['example.com = 127.0.0.1'])
  eq(n.ipv6, false)
  eq(n.bypass, ['127.0.0.1', '*.local'])
  eq(n.dns.nameserver, ['223.5.5.5', 'https://dns.alidns.com/dns-query'])
  eq(n.dns.fallback, ['1.1.1.1'])
  const c2 = P.parseShadowrocketConf('[General]\nproxy-dns-server = 223.5.5.5,119.29.29.29\ntun-included-routes = 10.0.0.0/8, 192.168.0.0/16, bad')
  const n2 = P.applyConfToSettings({}, c2)
  eq(n2.dns.proxyServerNameserver, ['223.5.5.5', '119.29.29.29'])
  eq(n2.tun.inet4RouteAddress, ['10.0.0.0/8', '192.168.0.0/16'])
  eq(n.mitm.hostnames, ['keep.com', 'a.com'])
  eq(s.customRules, ['old'], '原 settings 不应被原地修改')
})

console.log('\n== E. renderProfileConf 往返 + profileConfCounts ==')
test('renderProfileConf 输出可再解析，归一口径下与原 ParsedConf 深度相等', () => {
  const c = P.parseShadowrocketConf(CONF_TEXT)
  const text = P.renderProfileConf(c)
  ok(text.includes('%APPEND%'), 'MITM 主机名保留 %APPEND% 前缀')
  const back = P.parseShadowrocketConf(text)
  eq(back.general, c.general)
  eq(back.rules, c.rules)
  eq(back.hosts, c.hosts)
  eq(back.urlRewrites, c.urlRewrites)
  eq(back.headerRewrites, c.headerRewrites)
  eq(back.bodyRewrites, c.bodyRewrites)
  eq(back.mapLocals, c.mapLocals)
  eq(back.scripts, c.scripts)
  eq(back.mitmHostnames, c.mitmHostnames)
})

test('空配置渲染为空字符串；计数与各段长度一致', () => {
  eq(P.renderProfileConf(P.parseShadowrocketConf('')), '')
  const c = P.parseShadowrocketConf(CONF_TEXT)
  eq(P.profileConfCounts(c), {
    rules: 2,
    hosts: 1,
    urlRewrites: 3,
    headerRewrites: 2,
    bodyRewrites: 1,
    mapLocals: 2,
    scripts: 2,
    mitmHostnames: 2
  })
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
process.exit(0)
