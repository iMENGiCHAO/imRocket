/* 本轮补齐：简单模式 / 隐藏分组 / 禁用 STUN / 前置代理 / 节点代理通过 / DNS 日志 */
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-parity-'))
  try { fs.symlinkSync(path.join(base, 'node_modules'), path.join(dir, 'node_modules'), 'dir') } catch {}
  fs.writeFileSync(path.join(dir, 'electron-stub.js'), "module.exports={app:{getPath:()=>require('os').tmpdir()}}\n")
  for (const d of ['defaults', 'hosts', 'module', 'ruletypes', 'share-protocols', 'script', 'atomic-file', 'dns-advanced', 'request-options', 'rule-provider', 'tls-fingerprint']) {
    const src = fs.readFileSync(path.join(base, 'src/main/' + d + '.ts'), 'utf-8').replace(/from 'electron'/g, "from './electron-stub'")
    fs.writeFileSync(path.join(dir, d + '.js'), tsNode.transpileModule(src, { compilerOptions: { module: tsNode.ModuleKind.CommonJS, target: tsNode.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)
  }
  const sub = fs.readFileSync(path.join(base, 'src/main/subscription.ts'), 'utf-8')
  fs.writeFileSync(path.join(dir, 'subscription.js'), tsNode.transpileModule(sub, { compilerOptions: { module: tsNode.ModuleKind.CommonJS, target: tsNode.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)
  const dns = fs.readFileSync(path.join(base, 'src/main/dnslog.ts'), 'utf-8')
  fs.writeFileSync(path.join(dir, 'dnslog.js'), tsNode.transpileModule(dns, { compilerOptions: { module: tsNode.ModuleKind.CommonJS, target: tsNode.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)
  return dir
}
const dir = mkTemp()
const submod = require(path.join(dir, 'subscription.js'))
const dnsmod = require(path.join(dir, 'dnslog.js'))
const nodes = [
  { name: 'N-A', type: 'ss', server: 'a.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' },
  { name: 'N-B', type: 'ss', server: 'b.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' }
]
function build(extra) {
  const content = yaml.dump({ proxies: nodes })
  const settings = { mode: 'rule', mixedPort: 7897, autoRename: true, dns: {}, groups: [], customRules: [], scenes: [], currentScene: 'daily', ...extra }
  return submod.rebuildAll([{ id: 's1', name: 't', content, nodeCount: 2 }], settings).config
}
test('简单模式：PROXY 变成 url-test，不再生成 AUTO 组', () => {
  const cfg = yaml.load(build({ simpleMode: true }))
  const pg = cfg['proxy-groups'].find((g) => g.name === 'PROXY')
  eq(pg.type, 'url-test'); eq(pg.proxies, ['N-A', 'N-B']); eq(pg.tolerance, 50); eq(pg.interval, 300)
  ok(!cfg['proxy-groups'].some((g) => g.name === 'AUTO'), '简单模式不应生成 AUTO')
  const cfg2 = yaml.load(build({ simpleMode: false }))
  eq(cfg2['proxy-groups'].find((g) => g.name === 'PROXY').type, 'select')
  ok(cfg2['proxy-groups'].some((g) => g.name === 'AUTO'), '普通模式应有 AUTO')
})
test('禁用 STUN：规则最前面写入 4 条 STUN 端口拦截规则', () => {
  const cfg = yaml.load(build({ disableStun: true }))
  const head = cfg.rules.slice(0, 4)
  eq(head, ['DST-PORT,3478,REJECT', 'DST-PORT,5349,REJECT', 'DST-PORT,19302,REJECT', 'DST-PORT,19303,REJECT'])
  const cfgOff = yaml.load(build({ disableStun: false }))
  ok(!cfgOff.rules.some((r) => r.includes('3478')), '关闭时不应拦截 STUN')
})
test('前置代理：生成 SOCKS5/HTTP 前置节点并让所有节点 dialer-proxy 指向它', () => {
  const cfg = yaml.load(build({ frontProxy: { enable: true, type: 'http', server: '10.0.0.2', port: 8080, username: 'u', password: 'p' } }))
  const fp = cfg.proxies[0]
  eq(fp.name, '⛓ 前置代理'); eq(fp.type, 'http'); eq(fp.server, '10.0.0.2'); eq(fp.port, 8080); eq(fp.username, 'u'); eq(fp.password, 'p')
  eq(cfg.proxies.find((p) => p.name === 'N-A')['dialer-proxy'], '⛓ 前置代理')
  eq(cfg.proxies.find((p) => p.name === 'N-B')['dialer-proxy'], '⛓ 前置代理')
  const off = yaml.load(build({ frontProxy: { enable: false, type: 'socks5', server: '10.0.0.2', port: 1080 } }))
  ok(!off.proxies.some((p) => p.name === '⛓ 前置代理'))
  ok(!off.proxies.find((p) => p.name === 'N-A')['dialer-proxy'])
})
test('节点级代理通过：只给指定节点写 dialer-proxy', () => {
  const cfg = yaml.load(build({ proxyChains: { 'N-A': 'N-B' } }))
  eq(cfg.proxies.find((p) => p.name === 'N-A')['dialer-proxy'], 'N-B')
  ok(!cfg.proxies.find((p) => p.name === 'N-B')['dialer-proxy'])
})
test('DNS 日志：服务器解析 + 域名校验', () => {
  eq(dnsmod.parseDnsServers(['223.5.5.5', 'udp://1.1.1.1:5353', 'https://doh.pub/dns-query', '[2400:3200::1]:53']),
    [{ host: '223.5.5.5', port: 53 }, { host: '1.1.1.1', port: 5353 }, { host: '2400:3200::1', port: 53 }])
  ok(dnsmod.isDnsLoggableHost('www.example.com'))
  ok(!dnsmod.isDnsLoggableHost('1.2.3.4'))
  ok(!dnsmod.isDnsLoggableHost('localhost'))
  ok(!dnsmod.isDnsLoggableHost('foo'))
})
test('接线：main/preload/env/UI 六项功能全部落地', () => {
  const main = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(main.includes("ipcMain.handle('nodes:setChain'") && main.includes("ipcMain.handle('dnslog:get'") && main.includes("ipcMain.handle('dnslog:clear'"), 'main IPC 缺失')
  ok(main.includes("setDnsLogConfig(!!loadSettings().dnsLog") && main.includes("if (patch.frontProxy) next.frontProxy"), 'main 设置接线缺失')
  const pre = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8')
  ok(pre.includes("setNodeChain") && pre.includes("getDnsLogs") && pre.includes("clearDnsLogs"), 'preload 缺失')
  const env = fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8')
  ok(env.includes('setNodeChain') && env.includes('getDnsLogs'), 'env 缺失')
  const settings = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')
  ok(settings.includes('aria-label="禁用 STUN"') && settings.includes('aria-label="前置代理开关"') && settings.includes('aria-label="前置代理服务器"'), 'SettingsView 缺 STUN/前置代理')
  const route = fs.readFileSync(path.join(base, 'src/renderer/src/views/RouteView.vue'), 'utf-8')
  ok(route.includes('aria-label="简单模式开关"') && route.includes('simpleMode'), 'RouteView 缺简单模式')
  const groups = fs.readFileSync(path.join(base, 'src/renderer/src/views/GroupsView.vue'), 'utf-8')
  ok(groups.includes('aria-label="隐藏分组"') && groups.includes('aria-label="显示分组"') && groups.includes('hiddenGroups'), 'GroupsView 缺隐藏/显示分组')
  const nv = fs.readFileSync(path.join(base, 'src/renderer/src/views/NodesView.vue'), 'utf-8')
  ok(nv.includes('aria-label="代理通过"') && (nv.includes('aria-label="代理通过节点"') || nv.includes('label="代理通过节点"')) && nv.includes('setNodeChain'), 'NodesView 缺代理通过')
  const dv = fs.readFileSync(path.join(base, 'src/renderer/src/views/DataView.vue'), 'utf-8')
  ok(dv.includes('dnsLog'), 'DataView 缺 DNS 日志开关')
  const lv = fs.readFileSync(path.join(base, 'src/renderer/src/views/LogsView.vue'), 'utf-8')
  ok(lv.includes('getDnsLogs') && lv.includes("tab === 'dns'"), '日志页缺 DNS 查询分段')
  ok(!fs.existsSync(path.join(base, 'src/renderer/src/views/DnsLogView.vue')), '独立 DNS 日志页应已合并进日志页')
  const app = fs.readFileSync(path.join(base, 'src/renderer/src/App.vue'), 'utf-8')
  ok(!app.includes('DnsLogView') && !app.includes("S.page === 'dnslog'"), 'App 不应再注册独立 DNS 日志页（已合并进日志页）')
  const streams = fs.readFileSync(path.join(base, 'src/main/streams.ts'), 'utf-8')
  ok(streams.includes('dnsLogHost(host)'), 'streams 未接 dnsLogHost')
  // 配置编译/预览
  ok(main.includes("ipcMain.handle('config:compile'") && main.includes("ipcMain.handle('config:preview'"), 'config compile/preview IPC 缺失')
  ok(pre.includes('compileConfig') && pre.includes('previewConfig') && env.includes('previewConfig'), 'preload/env 缺 config compile/preview')
  const cv = fs.readFileSync(path.join(base, 'src/renderer/src/views/ConfigView.vue'), 'utf-8')
  ok(cv.includes('aria-label="预览配置"') && cv.includes('aria-label="编译配置"') && cv.includes('aria-label="配置预览内容"') && cv.includes('window.api.compileConfig') && cv.includes('window.api.previewConfig'), 'ConfigView 缺编译/预览接线')
})
;(async () => {
  // 异步用例单独跑
  const asyncFails = []
  try {
    const calls = []
    const fake = async (host, server, port) => { calls.push(server + ':' + port); if (server === '223.5.5.5') throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' }); return '93.184.216.34' }
    const e = await dnsmod.queryDns('example.com', ['223.5.5.5', '119.29.29.29'], fake)
    eq(e.domain, 'example.com'); eq(e.result, '93.184.216.34'); eq(e.server, '119.29.29.29'); ok(e.ms >= 0)
    eq(calls, ['223.5.5.5:53', '119.29.29.29:53'])
    const e2 = await dnsmod.queryDns('nonexistent.invalid', ['223.5.5.5'], async () => { throw Object.assign(new Error('nxdomain'), { code: 'ENOTFOUND' }) })
    ok(e2.server.includes('system') || !!e2.error, 'fallback/error')
  } catch (e) { asyncFails.push(String(e.message || e)) }
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  console.log('\nPASS=' + pass + ' FAIL=' + (fail + asyncFails.length))
  if (fail || asyncFails.length) { console.log(failures.concat(asyncFails).join('\n')); process.exit(1) }
})()
  const dv = fs.readFileSync(path.join(base, 'src/renderer/src/views/DataView.vue'), 'utf-8')
  ok(dv.includes('dnsLog'), 'DataView 缺 DNS 日志开关')