'use strict'
/**
 * v1.7.1 免费节点池门禁：公开源聚合 → 去重校验 → 序列化回读 → 延迟过滤 → 失败源隔离 → UI/IPC 接线
 * 借鉴 Aggregator（wzdnzd/aggregator）的管线，但用 TypeScript 原生实现，不引入 Python 依赖。
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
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
const vm = require('node:vm')
function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const m = { exports: {} }
  const stubbedReq = (id) => id === 'electron' ? { app: { getPath: () => os.tmpdir() } } : require(id)
  vm.runInThisContext('(function(exports,module,require){' + out + '\n})')(m.exports, m, stubbedReq)
  return m.exports
}
const free = loadBundle('src/main/free-nodes.ts')
const read = (rel) => fs.readFileSync(path.join(base, rel), 'utf8')

async function main() {
  console.log('== A. 源与去重 ==')
  await test('内置公开免费源列表（≥3 个 GitHub 公开源，无凭据）', () => {
    ok(Array.isArray(free.FREE_NODE_SOURCES) && free.FREE_NODE_SOURCES.length >= 3)
    for (const s of free.FREE_NODE_SOURCES) {
      ok(/^https:\/\/raw\.githubusercontent\.com\//.test(s.url), '源应是 github raw: ' + s.url)
      ok(s.id && s.name, '源缺少 id/name')
    }
    ok(free.FREE_POOL_SUB_ID === 'free-pool' && free.FREE_POOL_SUB_NAME === '免费节点池')
  })
  await test('proxyDedupeKey 按 协议|地址|端口|凭据|传输 去重', () => {
    const a = { name: 'A', type: 'vmess', server: '1.1.1.1', port: 443, uuid: 'u1', network: 'ws', 'ws-opts': { path: '/x' } }
    const b = { name: 'B', type: 'vmess', server: '1.1.1.1', port: 443, uuid: 'u1', network: 'ws', 'ws-opts': { path: '/x' } }
    eq(free.proxyDedupeKey(a), free.proxyDedupeKey(b))
    const c = { ...b, server: '2.2.2.2' }
    ok(free.proxyDedupeKey(a) !== free.proxyDedupeKey(c), '不同地址应不同 key')
  })
  await test('dedupeAndValidate 去重并剔除无效节点（端口/服务器非法）', () => {
    const proxies = [
      { name: 'A', type: 'vmess', server: '1.1.1.1', port: 443, uuid: 'u1' },
      { name: 'A-dup', type: 'vmess', server: '1.1.1.1', port: 443, uuid: 'u1' },
      { name: 'bad', type: 'vmess', server: '', port: 0, uuid: '' },
      { name: 'B', type: 'trojan', server: '2.2.2.2', port: 8443, password: 'p1' }
    ]
    const r = free.dedupeAndValidate(proxies)
    eq(r.proxies.length, 2)
    eq(r.duplicateCount, 1)
    ok(r.invalidCount >= 1, 'invalidCount=' + r.invalidCount)
  })

  console.log('\n== B. 序列化回读（必须能被现有 parseSubscriptionText 再解析） ==')
  await test('buildFreeSubContent 产出可被 subscription.parseSubscriptionText 回读的正文', () => {
    const subscription = loadBundle('src/main/subscription.ts')
    const proxies = [
      { name: 'A', type: 'vmess', server: '1.1.1.1', port: 443, uuid: 'u1', alterId: 0, cipher: 'auto', network: 'ws', 'ws-opts': { path: '/x' } },
      { name: 'B', type: 'trojan', server: '2.2.2.2', port: 8443, password: 'p1' }
    ]
    const content = free.buildFreeSubContent(proxies)
    const parsed = subscription.parseSubscriptionText(content)
    eq(parsed.proxies.length, 2)
    eq(parsed.proxies[0].name, 'A')
    eq(parsed.proxies[1].type, 'trojan')
  })

  await test('normalizeFreePoolNames 给免费节点加「免费·」前缀并保证重名唯一', () => {
    const out = free.normalizeFreePoolNames([{ name: '香港01', type: 'vmess', server: '1.1.1.1', port: 443, uuid: 'u' }, { name: '香港01', type: 'vmess', server: '2.2.2.2', port: 443, uuid: 'v' }, { name: '免费·日本02', type: 'trojan', server: '3.3.3.3', port: 443, password: 'p' }])
    eq(out[0].name, '免费·香港01')
    ok(out[1].name !== out[0].name, '重名应唯一化: ' + out[1].name)
    eq(out[2].name, '免费·日本02')
  })

  console.log('\n== C. 延迟过滤 ==')
  await test('filterByDelay 仅保留已测且 <= 阈值节点；0 阈值不过滤', () => {
    const proxies = [{ name: 'a' }, { name: 'b' }, { name: 'c' }]
    const delays = { a: 100, b: 800, c: 0 }
    eq(free.filterByDelay(proxies, delays, 300).map((x) => x.name), ['a'])
    eq(free.filterByDelay(proxies, delays, 1000).map((x) => x.name), ['a', 'b'])
    eq(free.filterByDelay(proxies, delays, 0).length, 3)
  })

  console.log('\n== D. 聚合容错（失败源不影响其他源） ==')
  await test('fetchFreePool 部分源失败/超时仍返回其他源节点并报告每源统计', async () => {
    const srcs = [
      { id: 'good', name: 'good', url: 'https://x/good' },
      { id: 'bad', name: 'bad', url: 'https://x/bad' },
      { id: 'empty', name: 'empty', url: 'https://x/empty' }
    ]
    const content = JSON.stringify({ proxies: [{ name: 'n1', type: 'trojan', server: '1.2.3.4', port: 443, password: 'p' }] })
    const fetchText = async (url) => {
      if (url.endsWith('/good')) return content
      if (url.endsWith('/bad')) throw new Error('timeout')
      return ''
    }
    const r = await free.fetchFreePool(fetchText, srcs, 1000)
    ok(r.proxies.length === 1, '应保留成功源节点: ' + r.proxies.length)
    eq(r.sources.find((x) => x.id === 'good').count, 1)
    eq(r.sources.find((x) => x.id === 'bad').ok, false)
    ok(/timeout/.test(r.sources.find((x) => x.id === 'bad').error || ''), '失败源应带 error')
    eq(r.sources.find((x) => x.id === 'empty').ok, false)
  })
  await test('fetchFreePool 默认使用内置源列表', async () => {
    let calls = 0
    const fetchText = async () => { calls++; return '' }
    await free.fetchFreePool(fetchText)
    eq(calls, free.FREE_NODE_SOURCES.length)
  })

  console.log('\n== E. 接线（IPC / preload / UI / 订阅链路） ==')
  await test('main 注册 free:status / free:refresh 并把池写入内置订阅', () => {
    const s = read('src/main/index.ts')
    ok(s.includes("ipcMain.handle('free:status'") && s.includes("ipcMain.handle('free:refresh'"), '缺 free IPC')
    ok(s.includes('fetchFreePool') && s.includes('FREE_POOL_SUB_ID') && s.includes('buildFreeSubContent'), '未使用 free-nodes 模块')
    ok(s.includes('applyConfigHot()'), 'free:refresh 未重载配置')
  })
  await test('preload 与 env.d.ts 暴露 freePoolStatus/freePoolRefresh', () => {
    ok(read('src/preload/index.ts').includes("ipcRenderer.invoke('free:status')") && read('src/preload/index.ts').includes("ipcRenderer.invoke('free:refresh'"))
    ok(read('src/renderer/src/env.d.ts').includes('freePoolStatus') && read('src/renderer/src/env.d.ts').includes('freePoolRefresh'))
  })
  await test('SubsView 增加免费节点池卡片 + 采集按钮 + 延迟过滤', () => {
    const v = read('src/renderer/src/views/SubsView.vue')
    ok(v.includes('免费节点池') && v.includes('refreshFreePool') && v.includes('freePoolRefresh'), '缺免费节点池 UI 或调用')
    ok(v.includes('freeMaxDelay') && v.includes('延迟过滤'), '缺延迟过滤选项')
    ok(v.includes('稳定性与隐私无法保证'), '缺免费节点风险提示')
  })

  await test('免费源可配置：normalizeFreeSources 校验 URL/去重/开关 + resolveFreeSources 优先用户配置', () => {
    const out = free.normalizeFreeSources([
      { name: 'a', url: 'https://example.com/sub' },
      { name: 'dup', url: 'https://example.com/sub' },
      { name: 'bad', url: 'ftp://x/y' },
      { name: 'local', url: 'http://127.0.0.1:8080/x' },
      { name: 'b', url: 'https://example.org/sub', enabled: false }
    ])
    eq(out.length, 2)
    eq(out[0].enabled, true)
    eq(out[1].enabled, false)
    ok(out[0].id && out[0].id.length > 3, '应生成稳定 id')
    eq(free.resolveFreeSources({}).length, free.FREE_NODE_SOURCES.length, '未配置时回落内置默认源')
    eq(free.resolveFreeSources({ freePool: { sources: [] } }).length, 0, '显式空数组=用户删光，不回落默认')
    eq(free.resolveFreeSources({ freePool: { sources: [{ url: 'https://example.com/x' }] } }).length, 1, '应使用用户配置')
  })
  await test('fetchFreePool 只抓启用的源（enabled=false 跳过）', async () => {
    const srcs = [{ id: 'a', name: 'a', url: 'https://a/x', enabled: true }, { id: 'b', name: 'b', url: 'https://b/x', enabled: false }]
    let calls = 0
    await free.fetchFreePool(async () => { calls++; return '' }, srcs)
    eq(calls, 1)
  })
  await test('main/preload/UI 接入 free:sources / free:saveSources / free:testSource / free:resetSources', () => {
    const idx = read('src/main/index.ts')
    for (const h of ['free:sources', 'free:saveSources', 'free:resetSources', 'free:testSource']) ok(idx.includes("ipcMain.handle('" + h + "'"), '缺 IPC ' + h)
    ok(idx.includes('resolveFreeSources(st)'), 'free:refresh 未用可配置源解析')
    const pre = read('src/preload/index.ts')
    for (const fn of ['freeSources', 'freeSaveSources', 'freeResetSources', 'freeTestSource']) ok(pre.includes(fn), 'preload 缺 ' + fn)
    const v = read('src/renderer/src/views/SubsView.vue')
    ok(v.includes('openFreeSources') && v.includes('freeSourcesOpen') && v.includes('resetFreeSources') && v.includes('testFreeSource'), 'UI 缺免费源管理入口')
  })
  await test('默认值 SSOT：延迟测试 URL / 默认 UA 集中定义无重复字面量', () => {
    const d = read('src/main/defaults.ts')
    ok(d.includes("DEFAULT_DELAY_TEST_URL = 'https://www.gstatic.com/generate_204'") && d.includes("DEFAULT_SUB_USER_AGENT = 'clash-verge/1.6.6'"))
    const idx = read('src/main/index.ts')
    ok(!idx.includes("'https://www.gstatic.com/generate_204'"), 'index.ts 仍有硬编码延迟 URL')
    ok(!idx.includes("'clash-verge/1.6.6'"), 'index.ts 仍有硬编码默认 UA')
    ok(read('src/main/subscription.ts').includes('DEFAULT_DELAY_TEST_URL'), 'subscription 未用 SSOT 常量')
  })

  await test('worker 有 free-pool 子命令 + 代理优先抓取 fetchFreeSourceText', () => {
    const w = read('src/worker/index.ts')
    ok(w.includes("cmd === 'free-pool'") && w.includes('fetchFreePool') && w.includes('buildFreeSubContent') && w.includes('ensureGeoData()'), 'worker 缺 free-pool 命令或 geo')
    ok(w.includes('fetchFreeSourceText'), 'worker 未用代理优先抓取')
    ok(w.includes('if (coreRunning) {') && w.includes('已测活并剔除超时节点'), 'free-pool 在阈值 0 时也必须自动测活剔除超时节点')
    ok(read('native/shell/AppUI.swift').includes('仅测活'), '原生延迟过滤默认项应明确为仅测活')
    const so = read('src/main/sub-ops.ts')
    ok(so.includes('export async function fetchFreeSourceText') && so.includes('proxyUrl'), '缺 fetchFreeSourceText 代理优先实现')
    const idx = read('src/main/index.ts')
    ok(idx.includes('fetchFreeSourceText(url, st, coreState.running'), 'free:refresh 未用代理优先')
  })
  await test('原生 SwiftUI 主窗口接入免费节点池（卡片 + Engine.refreshFreePool + worker 命令）', () => {
    const ui = read('native/shell/AppUI.swift')
    ok(ui.includes('免费节点池') && ui.includes('refreshFreePool') && ui.includes('freeMaxDelay'), '原生 SubsTabView 缺免费节点池 UI')
    const eng = read('native/shell/Engine.swift')
    ok(eng.includes('func refreshFreePool') && eng.includes('"free-pool"'), '原生 Engine 缺 refreshFreePool')
  })

  await test('maxDelayMs 持久化闭环：free:status 返回 maxDelayMs / free:saveSources 不因只传 maxDelayMs 清空源 / UI watcher 保存', () => {
    const idx = read('src/main/index.ts')
    ok(idx.includes('const maxDelayMs = Number(st?.freePool?.maxDelayMs) || 0') && idx.includes('pool: s.pool || null, maxDelayMs }'), 'free:status 未返回 maxDelayMs')
    ok(idx.includes('Array.isArray(payload.sources)') && idx.includes('hasSources ? { sources: next } : {}'), 'free:saveSources 未保护 sources（只传 maxDelayMs 会清空源）')
    const v = read('src/renderer/src/views/SubsView.vue')
    ok(v.includes('watch(freeMaxDelay') && v.includes('freeDelayLoaded') && v.includes('st.maxDelayMs'), 'UI 未持久化/回填 maxDelayMs')
  })

  await test('根因防再犯：probeDelaysStrict 只把 HTTP 2xx 且 delay>0 算活（404/504/拒绝不误判为成功）', async () => {
    const names = ['good1', 'dead1', 'notfound', 'err1']
    const httpGet = async (url) => {
      if (url.includes('good1')) return { status: 200, body: JSON.stringify({ delay: 120 }) }
      if (url.includes('dead1')) return { status: 504, body: JSON.stringify({ message: 'Timeout' }) }
      if (url.includes('notfound')) return { status: 404, body: JSON.stringify({ message: 'proxy not found' }) }
      throw new Error('ECONNREFUSED')
    }
    const r = await free.probeDelaysStrict(names, { controllerPort: 12345, secret: 's', testUrl: 'http://x/', timeoutMs: 1000, httpGet })
    eq(r.aliveCount, 1)
    eq(r.delays.good1, 120)
    eq(r.delays.dead1, 0)
    eq(r.delays.notfound, 0)
    eq(r.delays.err1, 0)
    // 反向注入：如果 worker 里没有热重载配置 / 未严格检查 status，这条测试守护的契约就会失效
    const w = read('src/worker/index.ts')
    ok(w.includes('setControllerPort(') && w.includes('/configs?force=true') && w.includes('probeDelaysStrict'), 'worker free-pool 缺端口同步/热重载/严格测活')
  })

  await test('原生免费源管理闭环：worker 命令 + Engine 方法 + 自适应管理弹窗', () => {
    const w = read('src/worker/index.ts')
    for (const cmd of ["cmd === 'free-sources'", "cmd === 'free-save-sources'", "cmd === 'free-reset-sources'", "cmd === 'free-test-source'"]) ok(w.includes(cmd), 'worker 缺 ' + cmd)
    ok(w.includes('isAllowedFreeSourceUrl(url)') && w.includes('源地址重复') && w.includes('raw.length > 40'), 'free-save-sources 缺地址校验/去重/数量上限')
    ok((w.includes('freePool.maxDelayMs') || w.includes('freePool?.maxDelayMs')) && w.includes('maxDelayMs'), 'free-pool 未持久化 maxDelayMs')
    const eng = read('native/shell/Engine.swift')
    for (const fn of ['func loadFreeSources', 'func saveFreeSources', 'func resetFreeSources', 'func testFreeSource']) ok(eng.includes(fn), 'Engine 缺 ' + fn)
    ok(eng.includes('completion: ((Bool, String, Int, String) -> Void)?'), 'refreshFreePool 未回传每源统计')
    const ui = read('native/shell/AppUI.swift')
    for (const marker of ['管理采集源', 'freeSourcesView', '恢复默认源', '测试并保存', '添加采集源', '保存前会自动测试链接']) ok(ui.includes(marker), '原生 UI 缺 ' + marker)
    ok(ui.includes('XModalHost(wideMode: wideMode, maxWidth: 540, maxHeight: 620'), '免费源管理弹窗未走统一自适应 XModalHost')
  })

  await test('免费源添加/编辑/单源测试与公开源规则一致：只允许公网 http(s)，测试不落盘', async () => {
    ok(free.isAllowedFreeSourceUrl('https://raw.githubusercontent.com/a/b/main/x.yaml'))
    ok(!free.isAllowedFreeSourceUrl('file:///etc/passwd'))
    ok(!free.isAllowedFreeSourceUrl('http://127.0.0.1:1234/sub'))
    ok(!free.isAllowedFreeSourceUrl('https://user:pass@example.com/sub'))
    const raw = [
      { id: 'x', name: '自定义', url: 'https://example.com/sub', enabled: true },
      { id: 'dup', name: '重复', url: 'https://example.com/sub', enabled: true }
    ]
    const norm = free.normalizeFreeSources(raw)
    eq(norm.length, 1)
    eq(norm[0].url, 'https://example.com/sub')
    ok(norm[0].id && norm[0].enabled === true)
  })

  await test('实时连接规则编辑闭环：统一校验/替换置顶/回滚 + 原生弹窗入口', () => {
    const sup = read('native/shell/Support.swift')
    ok(sup.includes('enum RouteRuleDraft') && sup.includes('static func build(type:') && sup.includes('static func applying(existing:'), '缺 RouteRuleDraft 纯校验逻辑')
    ok(sup.includes('IP-CIDR6') && sup.includes('PROCESS-NAME') && sup.includes('inet_pton'), '规则校验未覆盖 IPv4/IPv6/进程名')
    const eng = read('native/shell/Engine.swift')
    ok(eng.includes('func saveCustomRule(type: String, value: String, target: String, originalRule: String?'), 'Engine 缺统一 saveCustomRule')
    ok(eng.includes('back["customRules"] = oldRules'), '规则重建失败未按原始数组完整回滚')
    ok(eng.includes('RouteRuleDraft.applying(existing: oldRules'), 'Engine 未使用统一替换置顶逻辑')
    const ui = read('native/shell/AppUI.swift')
    for (const marker of ['添加分流规则', '编辑分流规则', '编辑规则', '流量去向', '代理 PROXY', '直连 DIRECT', '拦截 REJECT', '生效规则预览', '匹配方式', '保存并生效']) ok(ui.includes(marker), '实时连接规则弹窗缺 ' + marker)
    ok(ui.includes('engine.saveCustomRule(type: ruleType, value: ruleValue, target: ruleTarget, originalRule: ruleOriginal)'), 'UI 未调用统一规则保存')
    ok(ui.includes('XModalHost(wideMode: wideMode, maxWidth: 480, maxHeight: 560'), '规则编辑弹窗未走统一自适应 XModalHost')
  })

  console.log('\nPASS=' + pass + ' FAIL=' + fail)
  if (fail) { failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
}
main().catch((e) => { console.error(e); process.exit(1) })
