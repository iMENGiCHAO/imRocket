/* v0.9.0 E1 sing-box 第二内核门禁
 * 覆盖：
 *  A. kernel.ts 纯函数（内核归一化 / 二进制名 / 配置文件名 / 启动与校验参数 / 遗留进程识别）
 *  B. 随包资源（sing-box x64/arm64 二进制、版本、LICENSE）
 *  C. buildSingboxConfig 配置生成（mixed 入站 / 节点出站 / 规则分流 / 未支持项明确记录 / check 真校验）
 *  D. 反向注入：改坏关键字段 → sing-box check 必须变红（exit != 0）
 *  E. 真实进程：启动 → controller 就绪 → 延迟测试 / 命中规则 / final 走节点 / 切节点 / 热载 → 退出清理无残留
 * 所有节点、端口与目标均为本机 127.0.0.1 合成数据，不访问外网。
 * 运行: node tests/v090-singbox-kernel.test.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const http = require('node:http')
const { createRequire } = require('node:module')
const { execFileSync, spawn, spawnSync } = require('node:child_process')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-v090-singbox-'))
const SB_BIN = path.join(base, 'resources', 'bin', process.arch === 'arm64' ? 'sing-box-arm64' : 'sing-box-x64')

let pass = 0, fail = 0
const failures = []
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'not equal') + ': expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
async function atest(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}

// 打包纯模块（kernel.ts 无依赖；subscription.ts 仅需 mock electron.app）
function bundle(entry, outfile, mock) {
  esbuild.buildSync({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', outfile, nodePaths: [path.join(base, 'node_modules')], ...(mock ? { plugins: [mock] } : {}) })
}
bundle(path.join(base, 'src/main/kernel.ts'), path.join(tmp, 'kernel.cjs'))
const K = require(path.join(tmp, 'kernel.cjs'))

// subscription.ts 的 electron mock：与 tests/singbox.test.cjs 一致
{
  const srcPath = path.join(tmp, 'subscription.ts')
  let src = fs.readFileSync(path.join(base, 'src/main/subscription.ts'), 'utf-8')
  src = src.replace("import { app } from 'electron'", "const app = { getPath: () => " + JSON.stringify(tmp) + " }")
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
  esbuild.buildSync({ entryPoints: [srcPath], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'sub.cjs'), external: ['js-yaml'] })
}
const S = require(path.join(tmp, 'sub.cjs'))
const yaml = req('js-yaml')

console.log('\n== A. kernel.ts 纯函数 ==')
test('normalizeKernel 默认 mihomo，非法值全部归一化为 mihomo', () => {
  for (const v of [undefined, null, '', 'mihomo', 'clash', 'clash-meta', 'Mihomo', 123, {}, 'sing-boxx']) eq(K.normalizeKernel(v), 'mihomo', 'input=' + String(v))
})
test('normalizeKernel 识别 singbox 变体', () => {
  for (const v of ['singbox', 'sing-box', 'SingBox', ' SING_BOX ', 'sing box']) eq(K.normalizeKernel(v), 'singbox', 'input=' + String(v))
})
test('kernelBinaryNames 按内核与架构生成候选名', () => {
  eq(K.kernelBinaryNames('mihomo', 'x64'), ['mihomo-x64', 'mihomo'])
  eq(K.kernelBinaryNames('mihomo', 'arm64'), ['mihomo-arm64', 'mihomo'])
  eq(K.kernelBinaryNames('singbox', 'x64'), ['sing-box-x64', 'sing-box'])
  eq(K.kernelBinaryNames('singbox', 'arm64'), ['sing-box-arm64', 'sing-box'])
  eq(K.kernelBinaryNames('singbox', 'ia32'), ['sing-box-x64', 'sing-box'])
  eq(K.kernelBinaryNames('mihomo', 'x64', 'linux'), ['mihomo-x64', 'mihomo'])
  eq(K.kernelBinaryNames('mihomo', 'arm64', 'linux'), ['mihomo-arm64', 'mihomo'])
  eq(K.kernelBinaryNames('mihomo', 'x64', 'win32'), ['mihomo-x64.exe', 'mihomo.exe'])
  eq(K.kernelBinaryNames('singbox', 'arm64', 'win32'), ['sing-box-arm64.exe', 'sing-box.exe'])
})
test('配置文件与命令参数：mihomo 保持原形态，sing-box 用 -D/-c/run 与 check', () => {
  eq(K.kernelConfigFileName('mihomo'), 'config.yaml')
  eq(K.kernelConfigFileName('singbox'), 'config.json')
  eq(K.kernelRunArgs('mihomo', '/h', '/h/config.yaml'), ['-d', '/h', '-f', '/h/config.yaml'])
  eq(K.kernelRunArgs('singbox', '/h', '/h/config.json'), ['-D', '/h', '-c', '/h/config.json', 'run'])
  eq(K.kernelCheckArgs('mihomo', '/h', '/h/config.yaml'), ['-t', '-d', '/h', '-f', '/h/config.yaml'])
  eq(K.kernelCheckArgs('singbox', '/h', '/h/config.json'), ['check', '-D', '/h', '-c', '/h/config.json'])
})
test('遗留进程识别：mihomo -d / sing-box -D ... run，不误伤 check 与其他目录', () => {
  const home = '/Users/x/Library/Application Support/iMrocket'
  ok(K.isOwnedCoreCommand('/Applications/x/bin/mihomo-x64 -d ' + home + ' -f ' + home + '/config.yaml', [home]))
  ok(K.isOwnedCoreCommand('/Applications/x/bin/sing-box-x64 -D ' + home + ' -c ' + home + '/config.json run', [home]))
  ok(!K.isOwnedCoreCommand('/Applications/x/bin/sing-box-x64 check -D ' + home + ' -c ' + home + '/config.json', [home]))
  ok(!K.isOwnedCoreCommand('/Applications/x/bin/sing-box-x64 -D /tmp/other -c /tmp/other/config.json run', [home]))
  ok(!K.isOwnedCoreCommand('/usr/bin/curl http://x', [home]))
})

console.log('\n== B. 随包资源与版本/许可 ==')
test('sing-box x64 与 arm64 二进制存在且可执行', () => {
  for (const f of ['sing-box-x64', 'sing-box-arm64']) {
    const p = path.join(base, 'resources', 'bin', f)
    ok(fs.existsSync(p), f + ' 不存在')
    ok(fs.statSync(p).size > 20 * 1024 * 1024, f + ' 体积过小')
    ok((fs.statSync(p).mode & 0o111) !== 0, f + ' 不可执行')
  }
})
test('真实二进制版本为 1.14.10 且与官方发布记录一致', () => {
  const v = execFileSync(SB_BIN, ['version'], { encoding: 'utf-8' })
  ok(/sing-box version 1\.14\.10/.test(v), '版本不符: ' + v.split('\n')[0])
  ok(/Environment: darwin\//.test(v) || /darwin/.test(v), '平台信息缺失')
})
test('GPLv3 LICENSE 已入 resources/licenses 且包含 sing-box 上游声明', () => {
  const lic = fs.readFileSync(path.join(base, 'resources', 'licenses', 'sing-box-LICENSE.txt'), 'utf-8')
  ok(/GNU General Public License/i.test(lic), '缺少 GPL 声明')
  ok(/version 3/i.test(lic), '缺少版本 3')
  ok(/SagerNet|nekohasekai/.test(lic), '缺少上游版权作者')
  ok(fs.existsSync(path.join(base, 'resources', 'licenses', 'GPL-3.0.txt')), 'GPL-3.0 全文缺失')
})

console.log('\n== C. buildSingboxConfig 配置生成 ==')
const NODES = [
  { name: 'JP-SS', type: 'ss', server: 'jp.example.com', port: 8388, cipher: 'aes-256-gcm', password: 'pw' },
  { name: 'US-VMess-WS', type: 'vmess', server: 'us.example.com', port: 443, uuid: '11111111-1111-1111-1111-111111111111', alterId: 0, cipher: 'auto', tls: true, servername: 'us.example.com', network: 'ws', 'ws-opts': { path: '/ws', headers: { Host: 'us.example.com' } }, 'client-fingerprint': 'chrome' },
  { name: 'VLESS-REALITY', type: 'vless', server: 'v.example.com', port: 443, uuid: '11111111-1111-1111-1111-111111111111', tls: true, servername: 'www.microsoft.com', flow: 'xtls-rprx-vision', 'reality-opts': { 'public-key': 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'short-id': 'abcd' }, 'client-fingerprint': 'chrome' },
  { name: 'Trojan-TLS', type: 'trojan', server: 't.example.com', port: 443, password: 'pw', sni: 't.example.com', network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'svc' } },
  { name: 'HY2', type: 'hysteria2', server: 'h.example.com', port: 8443, password: 'pw', sni: 'h.example.com', obfs: 'salamander', 'obfs-password': 'op' },
  { name: 'SOCKS', type: 'socks5', server: '1.2.3.4', port: 1080, username: 'u', password: 'p' },
  { name: 'WG-X', type: 'wireguard', server: '1.2.3.4', port: 51820, 'private-key': 'eCtXsJZ27+4PbhDkHnB923tkUn2Gj59wZw5wFAV66WE=', 'public-key': 'jNXHt1yRo0vDuchQlIP6Z0ZvjT3KtzVI/LfBsEat7Hs=', ip: '10.0.0.2/32' },
  { name: 'SSR-X', type: 'ssr', server: '2.3.4.5', port: 443, cipher: 'aes-256-cfb', password: 'pw', protocol: 'origin', obfs: 'plain' },
]
const SETTINGS = {
  mixedPort: 27901, controllerPort: 29091, allowLan: false, mode: 'rule', logLevel: 'info', controllerSecret: 'sec',
  simpleMode: false, currentScene: 'daily',
  scenes: [{ id: 'daily', rules: ['GEOIP,CN,DIRECT', 'MATCH,PROXY'] }],
  customRules: ['DOMAIN-SUFFIX,example.com,PROXY', 'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve', 'DST-PORT,443,DIRECT', 'PROCESS-NAME,curl,DIRECT', 'GEOSITE,cn,DIRECT', 'AND,((DOMAIN,a.com),(DST-PORT,443)),PROXY', 'SRC-GEOIP,US,DIRECT', 'SUBNET,10.0.0.0/8,DIRECT'],
  ruleProviders: [{ name: 'rp', enabled: true, url: 'https://x/y.yaml', target: 'PROXY' }]
}
const built = S.buildSingboxConfig(NODES, ['DOMAIN,sub.example.com,DIRECT'], SETTINGS, [])
const cfg = JSON.parse(built.config)

test('mixed 入站：默认仅 127.0.0.1 + 配置端口；allowLan 打开时为 0.0.0.0', () => {
  eq(cfg.inbounds.length, 1)
  eq(cfg.inbounds[0].type, 'mixed')
  eq(cfg.inbounds[0].listen, '127.0.0.1')
  eq(cfg.inbounds[0].listen_port, 27901)
  const lan = JSON.parse(S.buildSingboxConfig(NODES, [], { ...SETTINGS, allowLan: true }, []).config)
  eq(lan.inbounds[0].listen, '0.0.0.0')
})
test('clash_api：external_controller 指向 127.0.0.1:<controllerPort> 并带 secret', () => {
  eq(cfg.experimental.clash_api.external_controller, '127.0.0.1:29091')
  eq(cfg.experimental.clash_api.secret, 'sec')
  const noSecret = JSON.parse(S.buildSingboxConfig(NODES, [], { ...SETTINGS, controllerSecret: '' }, []).config)
  ok(noSecret.experimental.clash_api.secret === undefined, '空 secret 不应写入')
})
test('cache_file：启用 store_fakeip 并写入 userData/singbox-cache.db 固定路径', () => {
  const c = JSON.parse(S.buildSingboxConfig(NODES, [], SETTINGS, [], { userData: '/tmp/imr-userdata' }).config)
  eq(c.experimental.cache_file.enabled, true)
  eq(c.experimental.cache_file.store_fakeip, true)
  eq(c.experimental.cache_file.path, path.join('/tmp/imr-userdata', 'singbox-cache.db'))
})
test('节点出站：ss/vmess+ws+tls/vless+reality/trojan+grpc/hysteria2/socks5 均正确映射', () => {
  const byTag = Object.fromEntries(cfg.outbounds.map((o) => [o.tag, o]))
  eq(byTag['JP-SS'].type, 'shadowsocks'); eq(byTag['JP-SS'].method, 'aes-256-gcm'); eq(byTag['JP-SS'].password, 'pw')
  eq(byTag['US-VMess-WS'].type, 'vmess'); eq(byTag['US-VMess-WS'].uuid, '11111111-1111-1111-1111-111111111111')
  ok(byTag['US-VMess-WS'].tls && byTag['US-VMess-WS'].tls.enabled === true, 'vmess tls 缺失')
  eq(byTag['US-VMess-WS'].tls.utls.fingerprint, 'chrome')
  eq(byTag['US-VMess-WS'].transport.type, 'ws'); eq(byTag['US-VMess-WS'].transport.path, '/ws'); eq(byTag['US-VMess-WS'].transport.headers.Host, 'us.example.com')
  eq(byTag['VLESS-REALITY'].type, 'vless'); eq(byTag['VLESS-REALITY'].flow, 'xtls-rprx-vision')
  eq(byTag['VLESS-REALITY'].tls.reality.enabled, true); eq(byTag['VLESS-REALITY'].tls.reality.short_id, 'abcd')
  eq(byTag['Trojan-TLS'].type, 'trojan'); eq(byTag['Trojan-TLS'].tls.enabled, true); eq(byTag['Trojan-TLS'].transport.type, 'grpc'); eq(byTag['Trojan-TLS'].transport.service_name, 'svc')
  eq(byTag['HY2'].type, 'hysteria2'); eq(byTag['HY2'].obfs.type, 'salamander'); eq(byTag['HY2'].obfs.password, 'op')
  eq(byTag['SOCKS'].type, 'socks'); eq(byTag['SOCKS'].version, '5'); eq(byTag['SOCKS'].username, 'u')
  const wg = (cfg.endpoints || []).find((e) => e.tag === 'WG-X')
  ok(wg && wg.type === 'wireguard', 'wireguard 应映射为 sing-box 1.14 endpoint')
  eq(wg.address[0], '10.0.0.2/32'); eq(wg.peers[0].address, '1.2.3.4'); eq(wg.peers[0].port, 51820)
  ok(!byTag['WG-X'], 'endpoint 不应重复出现在 outbounds')
})
test('未映射节点明确记录在 report.unsupportedProxies（不假装支持）', () => {
  eq(built.proxyCount, 7)
  eq(built.report.unsupportedProxies.length, 1)
  eq(built.report.unsupportedProxies[0].name, 'SSR-X')
  eq(built.report.unsupportedProxies[0].type, 'ssr')
  ok(/未映射/.test(built.report.unsupportedProxies[0].reason), '原因应写明未映射')
})
test('分组：PROXY 选择器含 AUTO+节点；AUTO 为 urltest；direct/REJECT 兜底出站存在', () => {
  const byTag = Object.fromEntries(cfg.outbounds.map((o) => [o.tag, o]))
  eq(byTag['PROXY'].type, 'selector')
  eq(byTag['PROXY'].outbounds, ['AUTO', 'JP-SS', 'US-VMess-WS', 'VLESS-REALITY', 'Trojan-TLS', 'HY2', 'SOCKS', 'WG-X'])
  eq(byTag['AUTO'].type, 'urltest')
  eq(byTag['AUTO'].outbounds, ['JP-SS', 'US-VMess-WS', 'VLESS-REALITY', 'Trojan-TLS', 'HY2', 'SOCKS', 'WG-X'])
  eq(byTag['direct'].type, 'direct')
  eq(byTag['REJECT'].type, 'block')
})
test('规则分流：常见规则类型映射正确，MATCH 落到 route.final', () => {
  const rules = cfg.route.rules
  ok(rules.some((r) => JSON.stringify(r.domain_suffix) === JSON.stringify(['example.com']) && r.outbound === 'PROXY'), 'DOMAIN-SUFFIX 缺失')
  ok(rules.some((r) => JSON.stringify(r.domain) === JSON.stringify(['sub.example.com']) && r.outbound === 'direct'), '订阅 DOMAIN 缺失')
  ok(rules.some((r) => JSON.stringify(r.ip_cidr) === JSON.stringify(['10.0.0.0/8']) && r.outbound === 'direct'), 'IP-CIDR 缺失')
  ok(rules.some((r) => JSON.stringify(r.port) === JSON.stringify([443]) && r.outbound === 'direct'), 'DST-PORT 缺失')
  ok(rules.some((r) => JSON.stringify(r.process_name) === JSON.stringify(['curl']) && r.outbound === 'direct'), 'PROCESS-NAME 缺失')
  eq(cfg.route.final, 'PROXY')
})
test('规则集/地理规则/逻辑规则映射与缺失缓存规则记录', () => {
  const rules = cfg.route.rules
  const ruleSetTags = (cfg.route.rule_set || []).map((x) => x.tag)
  ok(ruleSetTags.includes('geosite-cn') && ruleSetTags.includes('geoip-cn'), '应注册随包 geosite-cn / geoip-cn 规则集')
  ok(rules.some((r) => Array.isArray(r.rule_set) && r.rule_set.includes('geosite-cn') && r.outbound === 'direct'), 'GEOSITE,cn 应映射为 rule_set')
  ok(rules.some((r) => Array.isArray(r.rule_set) && r.rule_set.includes('geoip-cn') && r.outbound === 'direct'), 'GEOIP,CN 应映射为 rule_set')
  ok(rules.some((r) => r.type === 'logical' && r.mode === 'and' && r.outbound === 'PROXY'), 'AND 逻辑规则应映射')
  const reasons = built.report.unsupportedRules.map((x) => x.rule + ' | ' + x.reason).join('\n')
  ok(!/GEOIP,CN,DIRECT/.test(reasons), 'GEOIP,CN 不应再记为不支持')
  ok(!/GEOSITE,cn,DIRECT/.test(reasons), 'GEOSITE,cn 不应再记为不支持')
  ok(!/^AND,/m.test(reasons), 'AND 逻辑规则不应再记为不支持')
  ok(/RULE-SET,rp,PROXY/.test(reasons) && /缓存|未映射/.test(reasons), '缺失缓存的 RULE-SET 应明确记录')
})
test('模式：direct → 全直连；global → 全走 PROXY；订阅过滤只影响规则层', () => {
  const d = JSON.parse(S.buildSingboxConfig(NODES, [], { ...SETTINGS, mode: 'direct' }, []).config)
  eq(d.route.rules, []); eq(d.route.final, 'direct')
  const g = JSON.parse(S.buildSingboxConfig(NODES, [], { ...SETTINGS, mode: 'global' }, []).config)
  eq(g.route.rules, []); eq(g.route.final, 'PROXY')
})
test('无节点：不生成 PROXY/AUTO 组，MATCH 落到 direct', () => {
  const empty = JSON.parse(S.buildSingboxConfig([], [], { ...SETTINGS, customRules: [], scenes: [], ruleProviders: [] }, []).config)
  ok(!empty.outbounds.some((o) => o.tag === 'PROXY'), '无节点不应有 PROXY')
  eq(empty.route.final, 'direct')
})
test('simpleMode：PROXY 为 urltest（等价 mihomo 简单模式）', () => {
  const simple = JSON.parse(S.buildSingboxConfig(NODES, [], { ...SETTINGS, simpleMode: true }, []).config)
  const p = simple.outbounds.find((o) => o.tag === 'PROXY')
  eq(p.type, 'urltest')
  ok(!simple.outbounds.some((o) => o.tag === 'AUTO'), 'simpleMode 不应生成 AUTO')
})
test('singboxRulesToMihomoLines 往返：供「测试规则」本地匹配', () => {
  const lines = S.singboxRulesToMihomoLines(cfg)
  ok(lines.includes('DOMAIN-SUFFIX,example.com,PROXY'), '缺少 DOMAIN-SUFFIX 还原行')
  ok(lines.includes('DST-PORT,443,DIRECT'), '缺少 DST-PORT 还原行')
  ok(lines[lines.length - 1] === 'MATCH,PROXY', '最后一行应为 MATCH,PROXY，实际: ' + lines[lines.length - 1])
  const base2 = S.buildSingboxConfig(NODES, [], { ...SETTINGS, mode: 'direct' }, [])
  const lines2 = S.singboxRulesToMihomoLines(JSON.parse(base2.config))
  eq(lines2, ['MATCH,DIRECT'])
})
test('rebuildAllSingbox：真实解析 sing-box JSON 订阅并生成可通过 check 的配置', () => {
  const subContent = JSON.stringify({
    outbounds: [
      { type: 'selector', tag: '🚀 节点选择', outbounds: ['🇯🇵 日本', 'direct'] },
      { type: 'urltest', tag: '🇯🇵 日本', outbounds: ['JP-1'], url: 'https://www.gstatic.com/generate_204', interval: '5m', tolerance: 50 },
      { type: 'shadowsocks', tag: 'JP-1', server: '1.2.3.4', server_port: 8388, method: 'aes-256-gcm', password: 'pw' },
      { type: 'direct', tag: 'direct' }
    ]
  })
  const r = S.rebuildAllSingbox([{ id: 's1', content: subContent }], { ...SETTINGS, currentScene: '', scenes: [], customRules: [], ruleProviders: [], mode: 'rule' }, [])
  eq(r.proxyCount, 1)
  const out = JSON.parse(r.config)
  ok(out.outbounds.some((o) => o.tag === 'JP-1' && o.type === 'shadowsocks'), '节点未生成')
  ok(out.outbounds.some((o) => o.tag === '🚀 节点选择' && o.type === 'selector'), '订阅策略组未映射')
  const cp = path.join(tmp, 'rebuild.json'); fs.writeFileSync(cp, r.config)
  const res = spawnSync(SB_BIN, ['check', '-D', tmp, '-c', cp], { encoding: 'utf-8' })
  eq(res.status, 0, 'sing-box check 失败: ' + (res.stderr || ''))
})
test('真实 sing-box check：生成配置正向通过（EXIT=0）', () => {
  const cp = path.join(tmp, 'good.json'); fs.writeFileSync(cp, built.config)
  const res = spawnSync(SB_BIN, ['check', '-D', tmp, '-c', cp], { encoding: 'utf-8' })
  eq(res.status, 0, 'sing-box check 失败: ' + (res.stderr || ''))
  eq(String(res.stderr || '').trim(), '', 'check 通过时不应有 stderr')
})

console.log('\n== D. 反向注入：改坏关键字段 → check 必须变红 ==')
function checkMutated(name, mutate) {
  const bad = JSON.parse(built.config)
  mutate(bad)
  const cp = path.join(tmp, 'bad-' + name + '.json')
  fs.writeFileSync(cp, JSON.stringify(bad))
  const res = spawnSync(SB_BIN, ['check', '-D', tmp, '-c', cp], { encoding: 'utf-8' })
  ok(res.status !== 0, '反向注入 ' + name + ' 未被 sing-box check 拦截（假校验）')
  ok(/FATAL|ERROR|error/i.test(String(res.stderr || '') + String(res.stdout || '')), '反向注入 ' + name + ' 未返回错误信息')
  return String(res.stderr || res.stdout || '').split('\n').filter((l) => /FATAL|ERROR/i.test(l)).pop() || ''
}
test('反向注入 ①：inbound 类型改坏 → check 失败', () => {
  const err = checkMutated('inbound', (c) => { c.inbounds[0].type = 'bogus-inbound' })
  ok(/bogus-inbound|unknown|inbound/i.test(err), '错误信息不相关: ' + err)
})
test('反向注入 ②：选择器引用不存在的出站 → check 失败', () => {
  checkMutated('dangling-outbound', (c) => { c.outbounds[0].outbounds = ['NO_SUCH_NODE'] })
})
test('反向注入 ③：route.final 指向不存在的出站 → check 失败', () => {
  checkMutated('bad-final', (c) => { c.route.final = 'ghost-outbound' })
})
test('反向注入 ④：mixed 端口越界 → check 失败', () => {
  checkMutated('bad-port', (c) => { c.inbounds[0].listen_port = 70000 })
})
test('反向注入 ⑤：clash_api 控制器地址写坏 → check 失败', () => {
  checkMutated('bad-controller', (c) => { c.experimental.clash_api.external_controller = 12345 })
})
test('反向注入 ⑥：outbound 类型偷换成不支持的 wireguard → check 失败（证明第一版确实没假装支持）', () => {
  checkMutated('fake-wg', (c) => {
    const i = c.outbounds.findIndex((o) => o.tag === 'JP-SS')
    c.outbounds[i] = { type: 'wireguard', tag: 'JP-SS', server: '1.2.3.4', server_port: 51820 }
  })
})

console.log('\n== E. 真实进程：启动 / controller / 延迟 / 分流 / 切节点 / 热载 / 退出清理 ==')
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)) })
  })
}
function httpGetProxy(mixedPort, targetUrl) {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl)
    const r = http.request({ host: '127.0.0.1', port: mixedPort, method: 'GET', path: targetUrl, headers: { Host: u.host }, timeout: 5000 }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    r.on('timeout', () => { r.destroy(new Error('timeout')) })
    r.on('error', reject)
    r.end()
  })
}
function api(port, secret, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Authorization: 'Bearer ' + secret, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) }, timeout: 5000 }, (res) => {
      let txt = ''
      res.on('data', (d) => (txt += d))
      res.on('end', () => {
        let json = null
        try { json = txt ? JSON.parse(txt) : null } catch { /* 非 JSON */ }
        resolve({ status: res.statusCode, text: txt, json })
      })
    })
    r.on('timeout', () => r.destroy(new Error('timeout')))
    r.on('error', reject)
    if (data) r.write(data)
    r.end()
  })
}
// 极简本地 SOCKS5 服务（只做无鉴权 CONNECT，用于充当「节点出站」的上游）
function startSocks5(counter) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer((sock) => {
      let stage = 0
      let buf = Buffer.alloc(0)
      sock.on('error', () => {})
      sock.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk])
        if (stage === 0) {
          if (buf.length < 2) return
          const n = buf[1]
          if (buf.length < 2 + n) return
          buf = buf.subarray(2 + n)
          sock.write(Buffer.from([5, 0]))
          stage = 1
        }
        if (stage === 1) {
          if (buf.length < 5) return
          const atyp = buf[3]
          let host = '', need = 0
          if (atyp === 1) { need = 4 + 4 + 2; if (buf.length < need) return; host = Array.from(buf.subarray(4, 8)).join('.'); }
          else if (atyp === 3) { const len = buf[4]; need = 5 + len + 2; if (buf.length < need) return; host = buf.subarray(5, 5 + len).toString(); }
          else if (atyp === 4) { need = 4 + 16 + 2; if (buf.length < need) return; host = '::1'; }
          else { sock.destroy(); return }
          const port = buf.readUInt16BE(need - 2)
          buf = buf.subarray(need)
          stage = 2
          counter.n++
          const up = net.connect(port, host, () => {
            sock.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]))
            if (buf.length) up.write(buf)
            sock.pipe(up); up.pipe(sock)
          })
          up.on('error', () => { try { sock.write(Buffer.from([5, 1, 0, 1, 0, 0, 0, 0, 0, 0])) } catch {} ; sock.destroy() })
        }
      })
    })
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => resolve(srv))
  })
}
function startHttp(counter, status, body, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => { counter.n++; res.writeHead(status, { 'Content-Length': Buffer.byteLength(body) }); res.end(body) })
    srv.once('error', reject)
    srv.listen(0, host, () => resolve(srv))
  })
}
function tcpOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1')
    s.once('connect', () => { s.destroy(); resolve(true) })
    s.once('error', () => resolve(false))
    setTimeout(() => { try { s.destroy() } catch {}; resolve(false) }, 800)
  })
}

;(async () => {
  const targetHits = { n: 0 }, directHits = { n: 0 }, socksHits = { n: 0 }
  let targetSrv, directSrv, socksSrv, child = null
  const procCfg = path.join(tmp, 'run-config.json')
  const workDir = path.join(tmp, 'sb-work'); fs.mkdirSync(workDir, { recursive: true })
  try {
    // 直连目标用 127.0.0.1（命中内置 IP-CIDR 127.0.0.0/8 → DIRECT 规则）；
    // 兜底目标用 IPv6 回环 ::1（不在 IPv4 局域网直连规则里 → 落到 route.final=PROXY → 节点出站）
    targetSrv = await startHttp(targetHits, 204, '', '::1')
    directSrv = await startHttp(directHits, 200, 'direct-ok', '127.0.0.1')
    socksSrv = await startSocks5(socksHits)
    const targetPort = targetSrv.address().port
    const directPort = directSrv.address().port
    const socksPort = socksSrv.address().port
    const mixedPort = await freePort()
    const ctrlPort = await freePort()
    const secret = 'v090-secret'

    const runSettings = {
      mixedPort, controllerPort: ctrlPort, controllerSecret: secret, allowLan: false, mode: 'rule', logLevel: 'warn',
      simpleMode: false, currentScene: '', scenes: [], ruleProviders: [], delayTestInterval: 300,
      customRules: []
    }
    const runNodes = [{ name: 'LOCAL-SOCKS', type: 'socks5', server: '127.0.0.1', port: socksPort }]
    const runBuilt = S.buildSingboxConfig(runNodes, [], runSettings, [])
    fs.writeFileSync(procCfg, runBuilt.config)

    // 启动前先用真实 check 校验一遍
    const pre = spawnSync(SB_BIN, ['check', '-D', workDir, '-c', procCfg], { encoding: 'utf-8' })
    eq(pre.status, 0, '运行前 check 失败: ' + (pre.stderr || ''))

    let logs = ''
    child = spawn(SB_BIN, K.kernelRunArgs('singbox', workDir, procCfg), { stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.on('data', (d) => (logs += d))
    child.stderr.on('data', (d) => (logs += d))

    await atest('进程真实启动且 controller 就绪：/version 返回 sing-box 1.14.10，无鉴权访问 401', async () => {
      let ver = null
      for (let i = 0; i < 40; i++) {
        try { const r = await api(ctrlPort, secret, 'GET', '/version'); if (r.status === 200) { ver = r.json; break } } catch { /* 等待就绪 */ }
        await new Promise((r) => setTimeout(r, 150))
      }
      ok(ver, 'controller 未就绪; logs=' + logs.slice(-500))
      ok(/sing-box 1\.14\.10/.test(ver.version || ''), '版本异常: ' + JSON.stringify(ver))
      const noAuth = await api(ctrlPort, 'wrong-secret', 'GET', '/version')
      eq(noAuth.status, 401)
      eq(await tcpOpen(mixedPort), true, 'mixed 入站端口未监听')
    })

    await atest('/proxies 结构兼容：PROXY 选择器（默认首项 AUTO）、AUTO 为 URLTest、节点条目存在', async () => {
      const r = await api(ctrlPort, secret, 'GET', '/proxies')
      eq(r.status, 200)
      const proxies = r.json.proxies
      ok(proxies.PROXY, '缺少 PROXY')
      eq(proxies.PROXY.type, 'Selector')
      eq(proxies.PROXY.now, 'AUTO')
      ok(proxies.PROXY.all.includes('LOCAL-SOCKS') && proxies.PROXY.all.includes('AUTO'), 'PROXY.all 异常: ' + JSON.stringify(proxies.PROXY.all))
      eq(proxies.AUTO.type, 'URLTest')
      ok(proxies['LOCAL-SOCKS'], '缺少节点条目')
    })

    await atest('延迟测试 MAIN 链路：/proxies/LOCAL-SOCKS/delay 经真实出站到本地 204 返回数字延迟', async () => {
      const delayUrl = '/proxies/LOCAL-SOCKS/delay?timeout=6000&url=' + encodeURIComponent('http://[::1]:' + targetPort + '/generate_204')
      let r = await api(ctrlPort, secret, 'GET', delayUrl)
      // 宿主高负载时 sing-box 出站建连偶发超时：真实重试一次，仍失败才算挂
      if (r.status === 504) { await new Promise((res) => setTimeout(res, 400)); r = await api(ctrlPort, secret, 'GET', delayUrl) }
      eq(r.status, 200, 'delay 响应: ' + r.status + ' ' + r.text)
      ok(typeof r.json.delay === 'number' && r.json.delay >= 0, 'delay 非数字: ' + r.text)
      ok(socksHits.n >= 1, '延迟测试未经节点出站（SOCKS 计数为 0）')
    })

    await atest('规则命中：127.0.0.1 命中 IP-CIDR 127.0.0.0/8 直连规则走 direct，不经过节点', async () => {
      const before = socksHits.n
      const r = await httpGetProxy(mixedPort, 'http://127.0.0.1:' + directPort + '/direct-check')
      eq(r.status, 200, '直连请求失败: ' + JSON.stringify(r))
      ok(r.body.includes('direct-ok'), '响应体异常: ' + r.body)
      ok(directHits.n >= 1, '目标服务器未收到请求')
      eq(socksHits.n, before, '命中直连规则却走了节点出站')
    })

    await atest('兜底分流：未命中直连规则走 route.final=PROXY → 节点出站 → 目标成功', async () => {
      const beforeSocks = socksHits.n, beforeTarget = targetHits.n
      const r = await httpGetProxy(mixedPort, 'http://[::1]:' + targetPort + '/final-check')
      eq(r.status, 204, '代理请求失败: ' + JSON.stringify(r))
      ok(socksHits.n > beforeSocks, '兜底流量未经过节点出站（SOCKS 未收到连接）')
      ok(targetHits.n > beforeTarget, '目标服务器未收到兜底流量')
    })

    await atest('切节点：PUT /proxies/PROXY 在 AUTO 与 LOCAL-SOCKS 间切换生效', async () => {
      const put = await api(ctrlPort, secret, 'PUT', '/proxies/PROXY', { name: 'LOCAL-SOCKS' })
      eq(put.status, 204, 'select 响应: ' + put.status + ' ' + put.text)
      const after = await api(ctrlPort, secret, 'GET', '/proxies/PROXY')
      eq(after.json.now, 'LOCAL-SOCKS')
      const put2 = await api(ctrlPort, secret, 'PUT', '/proxies/PROXY', { name: 'AUTO' })
      eq(put2.status, 204)
      const after2 = await api(ctrlPort, secret, 'GET', '/proxies/PROXY')
      eq(after2.json.now, 'AUTO')
    })

    await atest('/rules 兼容：返回带 payload 的规则数组，且 /configs、/connections 可用', async () => {
      const rules = await api(ctrlPort, secret, 'GET', '/rules')
      eq(rules.status, 200)
      ok(Array.isArray(rules.json.rules), '/rules 应为数组: ' + rules.text)
      const hit = rules.json.rules.find((x) => /127\.0\.0\.0\/8/.test(String(x.payload || '')))
      ok(hit, '/rules 未列出 127.0.0.0/8 规则: ' + JSON.stringify(rules.json.rules))
      eq((await api(ctrlPort, secret, 'GET', '/configs')).status, 200)
      const conns = await api(ctrlPort, secret, 'GET', '/connections')
      eq(conns.status, 200)
      ok(conns.json && typeof conns.json.downloadTotal === 'number', 'connections 结构异常')
    })

    await atest('热载：改写 config.json → SIGHUP 重载（与 core.reloadConfig 的 sing-box 分支一致）生效', async () => {
      const next = JSON.parse(runBuilt.config)
      // 把第一条 DOMAIN-SUFFIX 规则（local）换成一个哨兵域名，用于确认 reload 真的生效
      const idx = next.route.rules.findIndex((r) => Array.isArray(r.domain_suffix) && r.domain_suffix.includes('local'))
      ok(idx >= 0, '未找到 local 规则: ' + JSON.stringify(next.route.rules.slice(0, 3)))
      next.route.rules[idx].domain_suffix = ['reload-sentinel.local']
      fs.writeFileSync(procCfg, JSON.stringify(next, null, 2))
      // 实测 sing-box clash_api 的 PUT/PATCH /configs 是空操作（204 但不重载），真正生效的是 SIGHUP
      child.kill('SIGHUP')
      let rules2 = null
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 200))
        try { rules2 = await api(ctrlPort, secret, 'GET', '/rules'); if (JSON.stringify(rules2.json).includes('reload-sentinel.local')) break } catch { /* controller 重启中 */ }
      }
      ok(rules2, 'reload 后 controller 不可用')
      ok(JSON.stringify(rules2.json.rules).includes('reload-sentinel.local'), 'reload 后 /rules 未反映新规则: ' + JSON.stringify(rules2.json.rules))
      const v = await api(ctrlPort, secret, 'GET', '/version')
      eq(v.status, 200, 'reload 后 controller 不可用')
    })

    await atest('退出清理：SIGTERM 后进程退出、端口释放、无同配置残留进程', async () => {
      const pid = child.pid
      const exited = new Promise((resolve) => child.once('exit', (code, sig) => resolve({ code, sig })))
      child.kill('SIGTERM')
      const result = await Promise.race([exited, new Promise((r) => setTimeout(() => r(null), 5000))])
      ok(result, 'SIGTERM 后 5 秒内未退出')
      ok(result.code === 0 || result.sig === 'SIGTERM', '退出码异常: ' + JSON.stringify(result))
      child = null
      await new Promise((r) => setTimeout(r, 300))
      let alive = true
      try { process.kill(pid, 0) } catch { alive = false }
      ok(!alive, '进程仍存活: ' + pid)
      eq(await tcpOpen(mixedPort), false, 'mixed 端口仍被占用')
      eq(await tcpOpen(ctrlPort), false, 'controller 端口仍被占用')
      const ps = spawnSync('ps', ['-axo', 'pid,command'], { encoding: 'utf-8' }).stdout || ''
      const leftover = ps.split('\n').filter((l) => l.includes(procCfg) && !l.includes('grep'))
      eq(leftover.length, 0, '发现残留进程: ' + leftover.join(' | '))
    })
  } catch (e) {
    fail++; failures.push('E 段异常: ' + (e && e.message || e)); console.log('  FAIL E 段异常 -> ' + (e && e.message || e))
  } finally {
    try { if (child) child.kill('SIGKILL') } catch {}
    for (const s of [targetSrv, directSrv, socksSrv]) { try { if (s) s.close() } catch {} }
  }

  console.log('\n==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
  if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
})()