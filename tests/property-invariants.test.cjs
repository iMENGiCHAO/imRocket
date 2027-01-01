'use strict'
/*
 * 属性测试：把历史修复过的高风险 bug 类别与核心隐含不变量固化成随机化性质检查。
 * 覆盖：系统代理退出还原防断网、节点短名单、订阅删减悬空引用、mihomo/sing-box 配置引用完整性、
 * 分享链接往返、解析器健壮性。每个性质使用固定种子的伪随机序列，失败时输出最小反例上下文。
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const esbuild = require('esbuild')
const vm = require('node:vm')
const yaml = require('js-yaml')

const ROOT = path.resolve(__dirname, '..')
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-property-'))
fs.writeFileSync(path.join(TMP, 'settings.json'), JSON.stringify({ mode: 'rule', mixedPort: 7897, controllerPort: 9090, kernel: 'mihomo' }))
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }) } catch { /* ignore */ } })

function loadTs(rel) {
  const out = esbuild.buildSync({
    entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron']
  }).outputFiles[0].text
  const mod = { exports: {} }
  vm.runInThisContext('(function(exports,module,require){' + out + '\n})')(mod.exports, mod, (id) => id === 'electron'
    ? { app: { isPackaged: false, getPath: () => TMP, getAppPath: () => ROOT, getName: () => 'iMrocket' } }
    : require(id))
  return mod.exports
}

const sub = loadTs('src/main/subscription.ts')
const spx = loadTs('src/main/sysproxy.ts')
const shortlist = loadTs('src/main/node-shortlist.ts')
const ruletypes = loadTs('src/main/ruletypes.ts')
const noderefs = loadTs('src/main/node-refs.ts')

let pass = 0, fail = 0
const failures = []
function property(name, cases, fn) {
  try {
    for (let i = 0; i < cases; i++) fn(i)
    pass++
    console.log('  PASS ' + name + ' (' + cases + ' cases)')
  } catch (e) {
    fail++
    const msg = name + ': ' + (e && e.message ? e.message : String(e))
    failures.push(msg)
    console.log('  FAIL ' + msg)
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed') }
function eq(a, b, msg) { if (a !== b) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' !== ' + JSON.stringify(b)) }

// 固定种子 LCG：可复现，不依赖外部 fast-check
function makeRng(seed) {
  let s = seed >>> 0
  const next = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296 }
  return {
    next,
    int: (n) => Math.floor(next() * n),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    bool: () => next() < 0.5
  }
}

const LOOPBACK_HOSTS = [
  '127.0.0.1', '127.0.0.2', '127.1', '127.000.000.001', '127.255.255.254', 'localhost', 'LOCALHOST', 'api.localhost',
  '::1', '[::1]', '0:0:0:0:0:0:0:1', '0000:0000:0000:0000:0000:0000:0000:0001', '0::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::7f00:1', ' 127.0.0.1 '
]
const REMOTE_HOSTS = ['8.8.8.8', '10.0.0.1', '192.168.1.2', '128.0.0.1', '127.0.0.1.example.com', 'localhost.example.com', '::2', '2001:db8::1', '::ffff:8.8.8.8', 'proxy.corp.local', '']

console.log('\n== 1. 系统代理退出还原防断网 ==')
property('回环地址分类覆盖 IPv4 127/8、localhost 子域与 IPv6 各种展开/映射写法', 200, (i) => {
  const rng = makeRng(1000 + i)
  if (i < LOOPBACK_HOSTS.length) {
    assert(spx.isLoopbackProxyHost(LOOPBACK_HOSTS[i]), '应识别为回环: ' + LOOPBACK_HOSTS[i])
  } else {
    const h = '127.' + rng.int(256) + '.' + rng.int(256) + '.' + rng.int(256)
    assert(spx.isLoopbackProxyHost(h), '应识别为回环: ' + h)
  }
  const r = REMOTE_HOSTS[i % REMOTE_HOSTS.length]
  assert(!spx.isLoopbackProxyHost(r), '不应误判为回环: ' + JSON.stringify(r))
})
property('normalizeBaselineSnapshot：回环一律清空、远端按原样保留、结果幂等', 160, (i) => {
  const rng = makeRng(2000 + i)
  const loop = rng.pick(LOOPBACK_HOSTS)
  const remote = REMOTE_HOSTS[rng.int(REMOTE_HOSTS.length - 1)]
  const mk = (server) => ({ enabled: rng.bool(), server, port: 1 + rng.int(65535) })
  const a = mk(rng.bool() ? loop : remote)
  const b = mk(rng.bool() ? loop : remote)
  const c = mk(rng.bool() ? loop : remote)
  const orig = { service: 'Wi-Fi', http: a, https: b, socks: c, mode: rng.bool() ? 'manual' : undefined }
  const snap = JSON.parse(JSON.stringify(orig))
  const norm = spx.normalizeBaselineSnapshot([orig], 7897)[0]
  for (const k of ['http', 'https', 'socks']) {
    if (spx.isLoopbackProxyHost(orig[k].server)) {
      assert(!norm[k].enabled && norm[k].server === '' && norm[k].port === 0, k + ' 回环未清空: ' + JSON.stringify(norm[k]) + ' from ' + JSON.stringify(orig[k]))
    } else {
      assert(JSON.stringify(norm[k]) === JSON.stringify(snap[k]), k + ' 远端被改动: ' + JSON.stringify(norm[k]) + ' !== ' + JSON.stringify(snap[k]))
    }
  }
  if (orig.mode === 'manual' && !norm.http.enabled && !norm.https.enabled && !norm.socks.enabled) eq(norm.mode, 'none', '全部关闭时手动模式应归一为 none')
  const norm2 = spx.normalizeBaselineSnapshot(JSON.parse(JSON.stringify([norm])), 7897)[0]
  eq(JSON.stringify(norm2), JSON.stringify(norm), 'normalizeBaselineSnapshot 应幂等')
})
property('isOwnProxyState 与 isLoopbackProxyHost 对回环判定一致', 120, (i) => {
  const rng = makeRng(3000 + i)
  const host = rng.bool() ? rng.pick(LOOPBACK_HOSTS) : rng.pick(REMOTE_HOSTS)
  const port = rng.bool() ? 7897 : 1 + rng.int(65534)
  const st = { enabled: true, server: host, port }
  const expect = spx.isLoopbackProxyHost(host) && port === 7897
  eq(spx.isOwnProxyState(st, 7897), expect, 'isOwnProxyState 判定不一致 host=' + host + ' port=' + port)
})
property('Windows ProxyServer 编解码往返：非空 host/port 保持', 120, (i) => {
  const rng = makeRng(4000 + i)
  const host = rng.pick(['127.0.0.1', '10.0.0.5', 'proxy.corp.local', '::1', '2001:db8::1', 'localhost'])
  const st = {
    service: 'Win',
    http: { enabled: rng.bool(), server: host, port: 1 + rng.int(65535) },
    https: { enabled: rng.bool(), server: '', port: 0 },
    socks: { enabled: rng.bool(), server: host, port: 1 + rng.int(65535) }
  }
  const map = spx.parseWindowsProxyServer(spx.buildWindowsProxyServer(st))
  eq(map.http.host, host, 'http host 往返')
  eq(map.http.port, st.http.port, 'http port 往返')
  eq(map.socks.host, host, 'socks host 往返')
  eq(map.socks.port, st.socks.port, 'socks port 往返')
})

console.log('\n== 2. 智能选优短名单 ==')
property('shortlistPickCandidates：长度上限、去重、元素来源、确定性、健康节点优先', 80, (i) => {
  const rng = makeRng(5000 + i)
  const n = 1 + rng.int(80)
  const names = Array.from({ length: n }, (_, k) => 'node-' + rng.int(Math.max(1, Math.floor(n * 0.7))) + (rng.next() < 0.1 ? ' 1.5MB/s' : ''))
  const limit = 1 + rng.int(30)
  const quality = {}
  for (const nm of names) if (rng.next() < 0.2) quality[nm] = { samples: 1 + rng.int(3), ewmaSuccess: 0.5 + rng.next() * 0.5, ewmaDelayMs: 50 + rng.int(3000) }
  const a = shortlist.shortlistPickCandidates(names, limit, quality)
  const b = shortlist.shortlistPickCandidates(names, limit, quality)
  eq(JSON.stringify(a), JSON.stringify(b), '同一输入应确定性输出')
  assert(a.length <= limit, '长度应 <= limit=' + limit + '，实际 ' + a.length)
  eq(new Set(a).size, a.length, '输出不得重复: ' + JSON.stringify(a))
  const inputs = new Set(names)
  for (const x of a) assert(inputs.has(x), '输出元素必须来自输入: ' + x)
  const uniqueNames = Array.from(inputs)
  const small = shortlist.shortlistPickCandidates(uniqueNames, uniqueNames.length, {})
  eq(JSON.stringify(small), JSON.stringify(uniqueNames), '全唯一且不超上限时应保持原顺序返回副本')
  // 健康节点优先：若存在合格健康节点，延迟最低者必须入围
  const healthy = uniqueNames.filter((nm) => quality[nm] && quality[nm].samples > 0 && quality[nm].ewmaSuccess >= 0.6 && quality[nm].ewmaDelayMs > 0 && quality[nm].ewmaDelayMs < 4000)
  if (healthy.length) {
    healthy.sort((x, y) => quality[x].ewmaDelayMs - quality[y].ewmaDelayMs)
    assert(a.includes(healthy[0]), '最低延迟健康节点未入围: ' + healthy[0] + ' chosen=' + JSON.stringify(a))
  }
})
property('embeddedSpeedKB：任意字符串不抛异常且非负', 120, (i) => {
  const rng = makeRng(5500 + i)
  const s = String.fromCharCode(...Array.from({ length: rng.int(30) }, () => 32 + rng.int(95))) + rng.pick(['', ' 12.5MB/s', ' 700KB/s', ' 1MB', ' /s'])
  const kb = shortlist.embeddedSpeedKB(s)
  assert(Number.isFinite(kb) && kb >= 0, '速度标注解析异常 ' + JSON.stringify(s) + ' -> ' + kb)
})

console.log('\n== 3. 节点引用不悬空 ==')
const BUILTIN_POLICIES = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'PROXY', 'AUTO', 'GLOBAL'])
property('pruneDanglingSettingsNodeRefs：清理后无悬空引用且幂等', 120, (i) => {
  const rng = makeRng(6000 + i)
  const valid = new Set(['A', 'B', 'C'])
  const pool = ['A', 'B', 'C', 'X', 'Y', 'DIRECT', 'G1', 'G2', '']
  const st = {
    pinnedNode: rng.pick(pool),
    folders: [{ names: [rng.pick(pool), rng.pick(pool)] }],
    groups: [{ name: 'G1', members: [rng.pick(pool), rng.pick(pool)] }, { name: 'G2', members: [] }],
    proxyChains: { [rng.pick(pool) || 'X']: rng.pick(pool) || 'Y' }
  }
  noderefs.pruneDanglingSettingsNodeRefs(st, valid)
  if (st.pinnedNode) assert(valid.has(st.pinnedNode), 'pinnedNode 残留悬空: ' + st.pinnedNode)
  for (const f of st.folders) for (const nm of f.names) assert(valid.has(nm), 'folders 残留悬空: ' + nm)
  const groupNames = new Set(st.groups.map((g) => g.name))
  for (const g of st.groups) for (const m of g.members) assert(valid.has(m) || groupNames.has(m) || BUILTIN_POLICIES.has(m), 'groups.members 残留悬空: ' + m)
  for (const [k, v] of Object.entries(st.proxyChains || {})) assert(valid.has(k) && valid.has(v), 'proxyChains 残留悬空: ' + k + ' -> ' + v)
  const changedAgain = noderefs.pruneDanglingSettingsNodeRefs(st, valid)
  eq(changedAgain, false, '第二次清理不应再有改动')
})

console.log('\n== 4. 配置生成引用完整（mihomo / sing-box） ==')
function randomNodes(rng, count, kinds) {
  const out = []
  for (let i = 0; i < count; i++) {
    const type = rng.pick(kinds)
    const base = { name: 'N' + i, type, server: '192.0.2.' + (1 + rng.int(200)), port: 20000 + rng.int(1000) }
    if (type === 'ss') { base.cipher = 'aes-128-gcm'; base.password = 'p' }
    else if (type === 'trojan') base.password = 'p'
    else if (type === 'hysteria2') base.password = 'p'
    else if (type === 'ssr') { base.cipher = 'aes-128-cfb'; base.password = 'p'; base.protocol = 'origin' }
    else if (type === 'tailscale') { base['auth-key'] = 'tskey-test' }
    out.push(base)
  }
  return out
}
function checkChain(name, targetFn, names) {
  if (!targetFn) return
  assert(names.has(targetFn), name + ' 指向不存在的目标: ' + targetFn)
  assert(targetFn !== name, name + ' 自引用')
}
function checkAcyclic(edges) {
  const state = new Map()
  for (const start of edges.keys()) {
    if (state.get(start) === 2) continue
    const path = []
    let cur = start
    while (cur !== undefined && edges.has(cur) && !state.get(cur)) {
      state.set(cur, 1); path.push(cur); cur = edges.get(cur)
    }
    assert(!(cur !== undefined && state.get(cur) === 1), '代理链成环: ' + path.join(' -> ') + ' -> ' + cur)
    for (const n of path) state.set(n, 2)
  }
}
property('buildConfig：不修改输入、无悬空/成环 dialer-proxy、策略组成员存在、固定节点保持 select、规则目标合法', 60, (i) => {
  const rng = makeRng(7000 + i)
  const nodes = randomNodes(rng, 1 + rng.int(9), ['ss', 'trojan', 'MASQUE_X', 'AmneziaWG-X'])
  const names = nodes.map((n) => n.name)
  const settings = {
    mode: 'rule', mixedPort: 7897, controllerPort: 9090, autoRename: true,
    simpleMode: rng.bool(), smartPickGroup: rng.bool(), smartPickCross: rng.bool(),
    pinnedNode: rng.pick([...names, 'ghost', '']),
    groups: Array.from({ length: rng.int(3) }, (_, k) => ({
      name: 'G' + k, type: rng.bool() ? 'select' : 'url-test',
      members: Array.from({ length: rng.int(4) }, () => rng.bool() ? rng.pick(names) : 'missing-' + rng.int(3))
    })),
    customRules: [], scenes: [], dns: {},
    proxyChains: {
      [rng.pick(names)]: rng.bool() ? rng.pick([...names, 'ghost', 'MASQUE_X']) : rng.pick(names),
      ...(rng.bool() ? { [rng.pick(names)]: rng.pick(names) } : {})
    },
    ...(rng.next() < 0.2 ? { frontProxy: { enable: true, type: 'http', server: '10.0.0.2', port: 8080 } } : {})
  }
  const importedGroups = rng.next() < 0.5 ? [{ name: 'Imported', type: 'select', proxies: [rng.pick(names), 'ghost', 'Imported2'] }, { name: 'Imported2', type: 'select', proxies: ['ghost-only'] }] : []
  const before = JSON.stringify(nodes)
  const cfg1 = sub.buildConfig(nodes, [], settings, importedGroups)
  const cfg2 = sub.buildConfig(nodes, [], settings, importedGroups)
  eq(JSON.stringify(nodes), before, 'buildConfig 不得修改调用方节点对象')
  eq(cfg1, cfg2, '重复 buildConfig 应输出稳定')
  const doc = yaml.load(cfg1)
  const proxyNames = new Set(doc.proxies.map((p) => String(p.name)))
  eq(proxyNames.size, doc.proxies.length, 'proxy 名称不得重复')
  const chainEdges = new Map()
  for (const p of doc.proxies) {
    if (p['dialer-proxy']) {
      const via = String(p['dialer-proxy'])
      checkChain(String(p.name), via, proxyNames)
      chainEdges.set(String(p.name), via)
    }
  }
  checkAcyclic(chainEdges)
  const groupNames = new Set(doc['proxy-groups'].map((g) => String(g.name)))
  eq(groupNames.size, doc['proxy-groups'].length, '策略组名称不得重复')
  for (const g of doc['proxy-groups']) {
    assert(Array.isArray(g.proxies) && g.proxies.length > 0, '策略组为空: ' + g.name)
    for (const m of g.proxies) assert(proxyNames.has(m) || groupNames.has(m) || BUILTIN_POLICIES.has(m), '策略组悬空成员: ' + g.name + ' -> ' + m)
  }
  const allPolicies = new Set([...proxyNames, ...groupNames, ...BUILTIN_POLICIES])
  for (const r of doc.rules || []) {
    const parts = String(r).split(',').map((x) => x.trim())
    const target = parts[parts.length - 1]
    assert(target === 'no-resolve' || allPolicies.has(target) || /^\d+$/.test(target), '规则目标悬空: ' + r)
  }
  const pin = settings.pinnedNode
  // buildConfig 会剔除未知协议/实验性节点；指向被剔除节点的旧固定名在内核配置里已失效
  const manualPin = !!pin && proxyNames.has(pin)
  const pg = doc['proxy-groups'].find((g) => g.name === 'PROXY')
  if (manualPin) {
    eq(pg.type, 'select', '有效固定节点时 PROXY 必须为 select')
    assert(pg.proxies.includes(pin), '有效固定节点必须在 PROXY 可选列表中')
  }
  if (settings.smartPickGroup || settings.smartPickCross) eq(pg.type, 'select', '智能选优开启时 PROXY 必须为 select')
  if (settings.simpleMode && !settings.smartPickGroup && !settings.smartPickCross && !manualPin) eq(pg.type, 'url-test', '简单模式且未固定/未智能选优时 PROXY 应为 url-test')
})
property('buildSingboxConfig：JSON 合法、tag 唯一、detour 存在且无环、不支持节点有原因且不进出站', 50, (i) => {
  const rng = makeRng(8000 + i)
  const nodes = randomNodes(rng, 1 + rng.int(9), ['ss', 'trojan', 'hysteria2', 'ssr', 'tailscale'])
  const names = nodes.map((n) => n.name)
  const settings = {
    mode: 'rule', mixedPort: 7897, controllerPort: 9090, autoRename: true,
    groups: [], customRules: [], scenes: [], dns: {},
    proxyChains: { [rng.pick(names)]: rng.pick([...names, 'ghost']) },
    ...(rng.next() < 0.2 ? { frontProxy: { enable: true, type: 'http', server: '10.0.0.2', port: 8080 } } : {})
  }
  const r1 = sub.buildSingboxConfig(nodes, [], settings, [], { userData: TMP, geoDirs: [] })
  const r2 = sub.buildSingboxConfig(nodes, [], settings, [], { userData: TMP, geoDirs: [] })
  eq(r1.config, r2.config, '重复 buildSingboxConfig 应输出稳定')
  const doc = JSON.parse(r1.config)
  const tags = doc.outbounds.map((o) => String(o.tag))
  eq(new Set(tags).size, tags.length, 'outbound tag 不得重复')
  const tagSet = new Set(tags)
  const edges = new Map()
  for (const o of doc.outbounds) {
    if (!o.detour) continue
    assert(o.detour !== o.tag, 'detour 自引用: ' + o.tag)
    assert(tagSet.has(o.detour), 'detour 指向不存在的 tag: ' + o.tag + ' -> ' + o.detour)
    edges.set(String(o.tag), String(o.detour))
  }
  checkAcyclic(edges)
  const unsupported = new Set(r1.report.unsupportedProxies.map((x) => x.name))
  for (const u of r1.report.unsupportedProxies) assert(!!u.reason, '不支持节点必须给出原因: ' + u.name)
  for (const nm of unsupported) assert(!tagSet.has(nm), '不支持节点不应出现在出站: ' + nm)
  eq(r1.report.proxyCount, nodes.length - unsupported.size, 'proxyCount 应等于可用节点数')
})

console.log('\n== 5. 分享链接、解析器与规则健壮性 ==')
property('toNodeUri / parseNodeUri：Shadowsocks 名称/服务器/端口往返保持', 80, (i) => {
  const rng = makeRng(9000 + i)
  const parts = ['香港', '🇭🇰', 'US', 'Node #1', 'a/b?c&d=e', '100%', 'emoji😀', 'v2ray']
  const p = {
    name: Array.from({ length: 1 + rng.int(3) }, () => rng.pick(parts)).join(' ').trim() || 'n',
    type: 'ss', server: rng.pick(['example.com', 'sub.example.com', '192.0.2.10', '127.0.0.1', '2001:db8::1']),
    port: 1 + rng.int(65535), cipher: 'aes-128-gcm', password: 'p'
  }
  const uri = sub.toNodeUri(p)
  assert(uri.startsWith('ss://'), '应生成 ss:// URI')
  const q = sub.parseNodeUri(uri)
  assert(q && q.type === 'ss', '往返解析失败: ' + uri)
  eq(String(q.server), String(p.server), 'server 往返')
  eq(Number(q.port), p.port, 'port 往返')
  eq(String(q.name), p.name, 'name 往返')
})
property('parseNodeUri / parseExtraUri / b64DecodeLoose / wildcardToRegExp 对任意字符串不抛异常', 200, (i) => {
  const rng = makeRng(9500 + i)
  const chars = "abcXYZ019:/?#[]@!$&'()*+,;=-._~% \\\n\t\"{}<>|`^"
  const s = rng.pick(['ss://', 'vmess://', 'vless://', 'trojan://', 'hysteria2://', 'tuic://', 'wireguard://', 'tailscale://', '']) +
    Array.from({ length: rng.int(60) }, () => chars[rng.int(chars.length)]).join('')
  try {
    sub.parseNodeUri(s)
    spx.isLoopbackProxyHost(s)
    ruletypes.wildcardToRegExp(s)
    spx.parseGsettingsValue(s)
  } catch (e) { throw new Error('解析器抛异常 input=' + JSON.stringify(s) + ' err=' + e.message) }
})
property('normalizeRuleLine 幂等，splitRulesForMihomo 输出数组不抛异常', 150, (i) => {
  const rng = makeRng(9600 + i)
  const types = ['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'IP-CIDR', 'IP-CIDR6', 'GEOIP', 'RULE-SET', 'AND', 'OR', 'NOT', 'MATCH', 'FINAL', 'USER-AGENT', 'URL-REGEX', 'PROCESS-NAME', 'DST-PORT', 'PROTOCOL', 'MITM', 'SURGE']
  const line = [rng.pick(types), rng.pick(['example.com', '*.foo.com', '1.2.3.4/24', 'cn', '(DOMAIN,a.com)', 'google', 'a,b', '']), rng.pick(['DIRECT', 'REJECT', 'PROXY', 'AUTO', 'G1', 'no-resolve', ''])]
    .filter(() => rng.next() < 0.85).join(',')
  const once = ruletypes.normalizeRuleLine(line)
  const twice = ruletypes.normalizeRuleLine(once)
  eq(twice, once, 'normalizeRuleLine 不幂等 input=' + JSON.stringify(line))
  const split = ruletypes.splitRulesForMihomo([line])
  assert(Array.isArray(split.native) && Array.isArray(split.mitm), 'split 输出结构异常')
})
property('applySubFilter：正则筛选结果是原集合子集且名称都匹配', 80, (i) => {
  const rng = makeRng(9700 + i)
  const proxies = Array.from({ length: 1 + rng.int(15) }, (_, k) => ({ name: 'Node-' + k + rng.pick(['HK', 'JP', 'US', '']), type: 'ss', server: '192.0.2.' + k, port: 8388, cipher: 'aes-128-gcm', password: 'p' }))
  const before = JSON.stringify(proxies)
  const re = new RegExp(rng.pick(['HK', 'JP', 'Node-[0-9]', 'US$']))
  const out = sub.applySubFilter(proxies, re.source)
  const origin = new Set(proxies.map((p) => p.name))
  for (const p of out) { assert(origin.has(p.name), '筛选结果出现原集合外节点'); assert(re.test(p.name), '筛选结果不匹配正则: ' + p.name) }
  eq(JSON.stringify(proxies), before, 'applySubFilter 不得修改输入')
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
process.exit(0)
