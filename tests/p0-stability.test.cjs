'use strict'
// P0 稳定性行为门禁：lsof 进程归因、空 rule 不误归因、免费池异常协议剔除、DNS 53 直连规则
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }
function test(name, fn) {
  return Promise.resolve().then(fn).then(() => { pass++; console.log('  PASS ' + name) },
    (e) => { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) })
}
function loadBundle(entry, userDataDir) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const m = { exports: {} }
  const dir = userDataDir || os.tmpdir()
  const stubbedReq = (id) => id === 'electron' ? { app: { getPath: () => dir } } : require(id)
  vm.runInThisContext('(function(exports,module,require){' + out + '\n})')(m.exports, m, stubbedReq)
  return m.exports
}
const netmon = loadBundle('src/main/netmon.ts')
const flow = loadBundle('src/main/flow-ledger.ts')
const audit = loadBundle('src/main/rule-audit.ts')
const free = loadBundle('src/main/free-nodes.ts')
const share = loadBundle('src/main/share-protocols.ts')
const read = (rel) => fs.readFileSync(path.join(base, rel), 'utf-8')

async function main() {
  await test('parseLsofProcessPorts 把本地源端口映射到发起进程名', () => {
    const sample = [
      'COMMAND     PID     USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME',
      'Doubao    88063 zhouchao   43u  IPv4 0x48e1d2d8a0ee7264      0t0  TCP 127.0.0.1:52620->127.0.0.1:7897 (ESTABLISHED)',
      'mihomo-x6 90743 zhouchao  171u  IPv4 0xf1d0ba597cbcf1f6      0t0  TCP 127.0.0.1:7897->127.0.0.1:52620 (ESTABLISHED)',
      'curl      12345 zhouchao    5u  IPv4 0x1                     0t0  TCP 127.0.0.1:51816->127.0.0.1:7897 (ESTABLISHED)'
    ].join('\n')
    const m = netmon.parseLsofProcessPorts(sample)
    eq(m.get(52620), 'Doubao', '52620 应归因 Doubao')
    eq(m.get(51816), 'curl', '51816 应归因 curl')
    ok(m.get(7897) === 'mihomo-x6', '7897 保留反查结果')
  })

  await test('FlowTracker.enrichPendingProcess 在表连接也能补上进程，结算记录 process 非空', () => {
    const tr = new flow.FlowTracker()
    const conn = { id: 'c1', start: new Date().toISOString(), upload: 10, download: 20, chains: ['节点A', 'PROXY'], rule: 'MATCH', metadata: { host: 'example.com', network: 'tcp', sourcePort: 52620, process: '' } }
    eq(tr.ingest([conn], Date.now()), [])
    tr.enrichPendingProcess((c) => (c.metadata.sourcePort === 52620 ? 'Doubao' : ''))
    const closed = tr.flush(Date.now() + 1000)
    eq(closed.length, 1)
    const rec = flow.buildFlowRecord(closed[0].conn, { endAt: closed[0].endAt, firstSeenAt: closed[0].firstSeenAt })
    eq(rec.process, 'Doubao', '账本记录应带发起进程')
  })

  await test('规则归因：空 rule 的账本记录进未归因，不再按域名/端口硬猜规则命中', () => {
    const rules = [
      { type: 'DOMAIN-SUFFIX', payload: 'example.com', proxy: 'PROXY' },
      { type: 'DST-PORT', payload: '53', proxy: 'DIRECT' },
      { type: 'MATCH', payload: '', proxy: 'DIRECT' }
    ]
    const flows = [
      { rule: '', rulePayload: '', host: 'example.com', port: 443, up: 5, down: 10 },
      { rule: 'DomainSuffix', rulePayload: 'example.com', host: 'example.com', port: 443, up: 100, down: 200 }
    ]
    const r = audit.attributeRules(rules, flows)
    eq(r.entries[0].hits, 1, '只有带 rule 的记录才计入命中')
    eq(r.summary.matched, 1, 'matched=1')
    eq(r.summary.unmatched, 1, '空 rule 计入 unmatched')
    ok(!r.flowSuggestions.some((s) => s.index === 2 && s.action === 'delete'), '兜底 MATCH 不出删除建议')
  })

  await test('免费池协议白名单：masque/wireguard/openvpn 入库前剔除并计数', () => {
    const proxies = [
      { name: 'vmess-ok', type: 'vmess', server: '1.1.1.1', port: 443, uuid: 'u' },
      { name: 'wg', type: 'wireguard', server: '2.2.2.2', port: 51820, 'private-key': 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', 'public-key': 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=', ip: '10.0.0.2/32' },
      { name: 'masque', type: 'masque', server: '3.3.3.3', port: 443, 'private-key': 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', 'public-key': 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=', ip: '10.0.0.3/32' }
    ]
    const r = free.dedupeAndValidate(proxies)
    eq(r.proxies.length, 1, '只保留 vmess')
    eq(r.proxies[0].name, 'vmess-ok')
    eq(r.excludedCount, 2, '剔除 2 个异常协议')
    ok(free.isFreePoolSupportedType({ type: 'trojan' }) === true)
    ok(free.isFreePoolSupportedType({ type: 'openvpn' }) === false)
  })

  await test('源码接线：DNS 53 显式直连 · 选优滞回 · 守护退避', () => {
    const sub = read('src/main/subscription.ts')
    const eng = read('native/shell/Engine.swift')
    ok(sub.includes("'DST-PORT,53,DIRECT'"), '配置规则含 DST-PORT,53,DIRECT')
    ok(eng.includes('best.quality <= curQuality * 0.78') && eng.includes('smartPickPendingNode == best.name'), '智能选优有 22% 质量分阈值与双次确认')
    ok(eng.includes('let interval: TimeInterval = pendingConfirm ? 60 : 600'), '后台选优冷却 10 分钟')
    ok(eng.includes('let neededFailures = coreProcessAlive ? 3 : 2'), '守护连续失败确认')
  })


  await test('流量账本规则推荐：未归因域名/进程给出候选规则，已命中流量不重复推荐', () => {
    const rules = [
      { type: 'DOMAIN-SUFFIX', payload: 'known.test', proxy: 'PROXY' },
      { type: 'MATCH', payload: '', proxy: 'DIRECT' }
    ]
    const flows = [
      { rule: 'DomainSuffix', rulePayload: 'known.test', host: 'a.known.test', port: 443, up: 1, down: 1 },
      { rule: '', rulePayload: '', host: 'new.example.test', port: 443, up: 500, down: 2000000, chains: ['节点B', 'PROXY'] },
      { rule: '', rulePayload: '', host: '', port: 8443, up: 10, down: 20, process: 'curl', chains: ['节点A', 'PROXY'] }
    ]
    const r = audit.attributeRules(rules, flows)
    ok(Array.isArray(r.recommendations) && r.recommendations.length === 2, '应给出 2 条候选规则')
    const dom = r.recommendations.find((x) => x.type === 'DOMAIN-SUFFIX')
    ok(dom && dom.payload === 'new.example.test' && dom.proxy === '节点B' && dom.confidence === 'high', '域名候选规则与代理投票')
    const proc = r.recommendations.find((x) => x.type === 'PROCESS-NAME')
    ok(proc && proc.payload === 'curl' && proc.proxy === '节点A', '进程候选规则')
  })

  await test('协议长尾：mieru:// 分享链接解析与回写', () => {
    const node = share.parseExtraUri('mieru://user1:p%40ss@1.2.3.4:443?transport=udp&port-range=20000-30000#Mieru%20Node')
    ok(node && node.type === 'mieru' && node.server === '1.2.3.4' && node.username === 'user1' && node.password === 'p@ss', 'mieru 解析')
    ok(node.transport === 'UDP' && node['port-range'] === '20000-30000' && node.port === undefined, 'mieru 端口段')
    const uri = share.toExtraUri(node)
    ok(/^mieru:\/\/user1:p%40ss@1\.2\.3\.4\?transport=UDP/.test(uri) && uri.includes('port-range=20000-30000'), 'mieru 回写: ' + uri)
    ok(share.PROTO_URI_RE.test('mieru://u:p@host:443'), 'PROTO_URI_RE 识别 mieru')
  })

  await test('源码接线：原生壳流量账本采样 + Studio 锁去重 + 原生 TUN kill switch 同步', () => {
    const worker = read('src/worker/index.ts')
    const streams = read('src/main/streams.ts')
    const eng = read('native/shell/Engine.swift')
    const sampler = read('native/shell/FlowSampler.swift')
    ok(!worker.includes('startNativeFlowSampler') && sampler.includes('.sampler.lock') && sampler.includes('flow-ledger'), '账本采样迁入原生壳，不再常驻 worker')
    ok(eng.includes('NativeFlowSampler') && eng.includes('flowSampler?.stop()'), '原生壳启动并退出结算采样器')
    ok(streams.includes('nativeFlowSamplerActive'), 'Studio 仍按锁文件去重')
    ok(eng.includes('syncTunKillSwitch') && eng.includes('KILLSWITCH 1') && eng.includes('KILLSWITCH 0'), '原生壳同步 pf 级 TUN kill switch')
    ok(eng.includes('uiKillswitchActive'), '原生 UI 断网保护徽标更新')
  })

  await test('设置损坏自动从 .bak 恢复；updateSettings 合并写入不丢字段', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imr-store-'))
    const store = loadBundle('src/main/store.ts', dir)
    fs.writeFileSync(path.join(dir, 'settings.json'), '{半截坏文件')
    fs.writeFileSync(path.join(dir, 'settings.json.bak'), JSON.stringify({ schemaVersion: 999, mixedPort: 18897, theme: 'dark' }))
    const recovered = store.loadSettings()
    eq(recovered.mixedPort, 18897, '应从 .bak 恢复 mixedPort')
    eq(recovered.theme, 'dark', '应从 .bak 恢复 theme')
    ok(!fs.readFileSync(path.join(dir, 'settings.json'), 'utf-8').startsWith('{半截'), '损坏的主文件应被修复')
    store.updateSettings((cur) => ({ ...cur, pinnedNode: 'NodeX' }))
    store.updateSettings((cur) => ({ ...cur, theme: 'light' }))
    const after = store.loadSettings()
    eq(after.theme, 'light'); eq(after.pinnedNode, 'NodeX', '两次独立更新不能互相覆盖')
    // 旧快照 saveSettings 合并：只提交自己改动的字段，不覆盖其它进程期间写入的 pinnedNode
    const stale = store.loadSettings()
    store.updateSettings((cur) => ({ ...cur, pinnedNode: 'NativePinned' }))
    stale.theme = 'dark'
    store.saveSettings(stale)
    const merged = store.loadSettings()
    eq(merged.theme, 'dark', '旧快照修改的字段应写入')
    eq(merged.pinnedNode, 'NativePinned', '旧快照保存不能覆盖其它进程写入的字段')
    // 旧快照删除已加载的字段：只删除该字段，保留并发新增字段
    merged.customTemp = 'x'
    store.saveSettings(merged)
    const staleDel = store.loadSettings()
    delete staleDel.customTemp
    store.updateSettings((cur) => ({ ...cur, pinnedNode: 'Another' }))
    store.saveSettings(staleDel)
    const afterDel = store.loadSettings()
    ok(!('customTemp' in afterDel), '旧快照删除字段应生效')
    eq(afterDel.pinnedNode, 'Another', '旧快照删除字段时保留并发写入字段')
    ok(!fs.existsSync(path.join(dir, 'settings.lock')), '设置锁应释放')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await test('设置同步分类：纯显示字段不重建内核，运行时/未知字段必须重载', () => {
    const sync = loadBundle('src/main/settings-sync.ts')
    ok(sync.settingsPatchNeedsNativeReload({ theme: 'dark', wideLayout: false, lang: 'en' }) === false, '纯 UI 字段不应触发内核重载')
    ok(sync.settingsPatchNeedsNativeReload({ mode: 'global' }) === true, 'mode 必须重载')
    ok(sync.settingsPatchNeedsNativeReload({ tun: { enable: true } }) === true, 'tun 必须重载')
    ok(sync.settingsPatchNeedsNativeReload({ unknownFutureKey: 1 }) === true, '未知字段保守重载')
    ok(sync.settingsPatchNeedsNativeApply({}) === false, '空补丁不调用原生壳')
    const idx = read('src/main/index.ts')
    ok(idx.includes("reload: settingsPatchNeedsNativeReload(patch) ? '1' : '0'"), 'Studio settings:set 传递 reload 参数')
    ok(idx.includes('settingsPatchNeedsNativeApply') && idx.includes('replaceSettings(prevSnapshot)'), '设置应用失败有整份回滚')
  })

  await test('源码接线：原生壳设置文件锁 + 纯 UI 快路径 + worker 原子回滚/退出收尾', () => {
    const eng = read('native/shell/Engine.swift')
    const worker = read('src/worker/index.ts')
    ok(eng.includes('acquireSettingsFileLock') && eng.includes('O_CREAT | O_EXCL') && eng.includes('invalidateSettingsCache'), '原生壳共享 settings.lock 并清缓存')
    ok(eng.includes('reload: Bool = true') && eng.includes('if !reload {') && eng.includes('let reload = !(rv == "0"'), '原生壳支持 reload=0 快路径')
    const sampler = read('native/shell/FlowSampler.swift')
    ok(worker.includes('updateSettings((fresh') && worker.includes('restoreSubRecords(') && sampler.includes('func stop()') && eng.includes('flowSampler?.stop()'), 'worker 使用锁内合并/按记录补偿/原生壳退出结算采样')
  })

  console.log(`\nPASS=${pass} FAIL=${fail}${fail ? '\n' + failures.join('\n') : ''}`)
  process.exit(fail ? 1 : 0)
}
main()
