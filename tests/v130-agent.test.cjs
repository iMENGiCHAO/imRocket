/* v1.3.0 AI 智能体入口 + 底栏主页按钮靠左门禁 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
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
function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const fn = require('node:vm').runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const agent = loadBundle('src/main/agent-bridge.ts')
const control = loadBundle('src/main/control-server.ts')
const read = (rel) => fs.readFileSync(path.join(base, rel), 'utf-8')
const PKG_VERSION = JSON.parse(read('package.json')).version
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-v130-'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })

function startUnixPing(sock, body, status = 200) {
  try { fs.unlinkSync(sock) } catch {}
  return new Promise((resolve, reject) => {
    const srv = http.createServer((rq, rs) => {
      const b = typeof body === 'string' ? body : JSON.stringify(body)
      rs.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) })
      rs.end(b)
    })
    srv.on('error', reject)
    srv.listen(sock, () => resolve(srv))
  })
}

async function main() {
  console.log('\n== A. Agent 桥接元数据 ==')
  await test('resolveMcpPaths 区分打包态与开发态', () => {
    eq(agent.resolveMcpPaths({ isPackaged: true, resourcesPath: '/App/Contents/Resources', appPath: '/App/Resources/app.asar' }), { launcherPath: '/App/Contents/Resources/bin/imrocket-mcp', scriptPath: '/App/Contents/Resources/bin/imrocket-mcp.cjs' })
    eq(agent.resolveMcpPaths({ isPackaged: false, resourcesPath: '/ignored', appPath: '/repo' }), { launcherPath: '/repo/resources/bin/imrocket-mcp', scriptPath: '/repo/resources/bin/imrocket-mcp.cjs' })
  })

  await test('buildMcpConfig 默认 socket 不写 env，自定义 socket 注入 IMROCKET_SOCKET', () => {
    const def = agent.buildMcpConfig('/App/Contents/Resources/bin/imrocket-mcp', agent.defaultControlSocketPath())
    eq(def.mcpServers.imrocket.env, {})
    ok(def.mcpServers.imrocket.command.endsWith('imrocket-mcp'))
    const cus = agent.buildMcpConfig('/x/imrocket-mcp', '/tmp/custom.sock')
    eq(cus.mcpServers.imrocket.env.IMROCKET_SOCKET, '/tmp/custom.sock')
  })

  await test('buildAgentInfo 输出配置/能力清单/路径检测', () => {
    const info = agent.buildAgentInfo({ version: '1.5.0', isPackaged: false, resourcesPath: '/ignored', appPath: base, socketPath: path.join(tmp, 'none.sock') })
    ok(info.ok && info.app === 'iMrocket' && info.version === '1.5.0')
    eq(info.launcherPath, path.join(base, 'resources/bin/imrocket-mcp'))
    ok(info.launcherExists === true && info.scriptExists === true && info.socketExists === false)
    eq(info.tools.length, 17)
    eq(info.resources.length, 2)
    eq(info.prompts.length, 4)
    eq(info.clients.length, 3)
    const parsed = JSON.parse(info.configJson)
    eq(parsed.mcpServers.imrocket.command, info.launcherPath)
    ok(info.cliCommand.includes('--print-config'))
    ok(info.tools.every((t) => t.name && t.title && t.title.zh && t.title.en && t.description && t.description.zh && t.description.en && (t.category === 'read' || t.category === 'control')))
  })

  await test('主进程工具清单与 MCP 脚本工具清单一致（17 个，含诊断/测速/选优/体检/自愈/流量账本/规则归因/审计/策略/来源导入）', () => {
    const mcpSrc = read('resources/bin/imrocket-mcp.cjs')
    const names = [...mcpSrc.matchAll(/^\s{4}name: '(imrocket_[a-z_]+)'/gm)].map((m) => m[1])
    const catalog = agent.AGENT_TOOL_CATALOG.map((t) => t.name)
    ok(names.length === 17, 'mcp tools=' + names.length)
    eq(catalog.slice().sort(), names.slice().sort())
    ok(names.includes('imrocket_diagnose') && names.includes('imrocket_test_delay') && names.includes('imrocket_pick_fastest') && names.includes('imrocket_node_health') && names.includes('imrocket_autoheal'))
  })

  await test('客户端预设覆盖 Claude Desktop / Cursor / 通用 MCP', () => {
    const ids = agent.AGENT_CLIENTS.map((c) => c.id)
    eq(ids, ['claude', 'cursor', 'generic'])
    ok(agent.AGENT_CLIENTS[0].configPathHint.includes('claude_desktop_config.json'))
    ok(agent.AGENT_CLIENTS[1].configPathHint.includes('.cursor/mcp.json'))
    ok(agent.AGENT_CLIENTS.every((c) => c.note && c.note.zh && c.note.en))
  })

  await test('pingControlSocket 探测正常 / 非 OK / 不存在', async () => {
    const sock = path.join(tmp, 'ok.sock')
    const srv = await startUnixPing(sock, { ok: true, service: 'imrocket' })
    try {
      const r = await agent.pingControlSocket(sock, 1000)
      ok(r.ok === true && r.latencyMs >= 0, JSON.stringify(r))
    } finally { await new Promise((res) => srv.close(res)) }
    const badSock = path.join(tmp, 'bad.sock')
    const srv2 = await startUnixPing(badSock, { ok: false }, 500)
    try {
      const r2 = await agent.pingControlSocket(badSock, 1000)
      ok(r2.ok === false && /响应异常/.test(r2.error || ''), JSON.stringify(r2))
    } finally { await new Promise((res) => srv2.close(res)) }
    const r3 = await agent.pingControlSocket(path.join(tmp, 'no.sock'), 300)
    ok(r3.ok === false && !!r3.error)
  })

  await test('control-server 暴露 delay / best 供智能体实测与自动选优', async () => {
    const p1 = control.parseControlRequest('GET', '/delay?name=' + encodeURIComponent('香港 01'))
    eq(p1.action, 'delay'); eq(p1.arg, '香港 01')
    eq(control.parseControlRequest('POST', '/delay', 'name=' + encodeURIComponent('日本 03')).arg, '日本 03')
    eq(control.parseControlRequest('GET', '/best').action, 'best')
    const deps = {
      getStatus: () => ({}), on: () => ({ ok: true }), off: () => ({ ok: true }), setMode: () => ({ ok: true }), selectNode: () => ({ ok: true }),
      testDelay: (name) => ({ ok: true, name, delay: 55 }),
      pickFastest: () => ({ ok: true, name: '日本 03', delay: 42 })
    }
    const r = await control.handleControlRequest(p1, deps)
    ok(r.status === 200 && r.body.ok === true && r.body.name === '香港 01' && r.body.delay === 55)
    const r2 = await control.handleControlRequest(control.parseControlRequest('GET', '/best'), deps)
    ok(r2.status === 200 && r2.body.name === '日本 03' && r2.body.delay === 42)
    const r3 = await control.handleControlRequest(control.parseControlRequest('GET', '/delay'), deps)
    ok(r3.status === 400 && r3.body.ok === false)
    const r4 = await control.handleControlRequest(p1, { ...deps, testDelay: undefined })
    ok(r4.status === 501 && r4.body.ok === false)
  })

  await test('control-server 暴露 policy / import 供智能体配置策略与导入来源', async () => {
    const pg = control.parseControlRequest('GET', '/policy')
    eq(pg.action, 'policy'); eq(pg.method, 'GET')
    const pp = control.parseControlRequest('POST', '/policy', 'smartPickGroup=1&smartPickCross=0')
    eq(pp.action, 'policy'); eq(pp.params.smartPickGroup, '1')
    const imp = control.parseControlRequest('POST', '/import', 'content=' + encodeURIComponent('ss://demo') + '&name=x')
    eq(imp.action, 'import'); eq(imp.params.content, 'ss://demo')
    const deps = {
      getStatus: () => ({}), on: () => ({ ok: true }), off: () => ({ ok: true }), setMode: () => ({ ok: true }), selectNode: () => ({ ok: true }),
      getPolicy: () => ({ smartPickGroup: false, smartPickCross: false, smartPickMode: 'off', pinnedNode: '', smartPickLocked: false }),
      setPolicy: (p) => ({ smartPickGroup: p.smartPickGroup === '1', smartPickCross: false, smartPickMode: p.smartPickGroup === '1' ? 'group' : 'off', applied: true }),
      importSource: (p) => ({ ok: true, message: '导入成功', content: p.content })
    }
    const r = await control.handleControlRequest(pg, deps)
    ok(r.status === 200 && r.body.ok === true && r.body.smartPickMode === 'off')
    const r2 = await control.handleControlRequest(pp, deps)
    ok(r2.status === 200 && r2.body.smartPickMode === 'group' && r2.body.applied === true)
    const r3 = await control.handleControlRequest(imp, deps)
    ok(r3.status === 200 && r3.body.ok === true && r3.body.content === 'ss://demo')
    const r4 = await control.handleControlRequest(control.parseControlRequest('POST', '/import', ''), deps)
    ok(r4.status === 400 && r4.body.ok === false)
    const r5 = await control.handleControlRequest(pp, { ...deps, setPolicy: undefined })
    ok(r5.status === 501 && r5.body.ok === false)
  })

  console.log('\n== B. 底栏主页按钮靠左 + Apple 交互 ==')
  await test('主页胶囊靠左且使用液态玻璃材质', () => {
    const css = read('src/renderer/src/style.css')
    const m = css.match(/\n\.tabbar-home-fab \{([\s\S]*?)\n\}/)
    ok(!!m, '未找到 .tabbar-home-fab 规则')
    const block = m[1]
    ok(/left:\s*14px;/.test(block), 'left 14px missing')
    ok(!/left:\s*50%/.test(block), 'still centered')
    const tail = css.slice(css.indexOf('.tabbar-home-fab {'))
    ok(!/translateX\(-50%\)/.test(tail), '残留 translateX(-50%)')
    ok(block.includes('--lg-tab-bg') && block.includes('backdrop-filter') && block.includes('flex-direction: row'))
    ok(/prefers-reduced-motion[\s\S]*tabbar-home-fab/.test(tail))
  })

  await test('App 接线：滚动收起、主页悬浮按钮与 agent 路由', () => {
    const app = read('src/renderer/src/App.vue')
    ok(app.includes('tabbarCollapsed') && app.includes('onScreenScroll') && app.includes('expandTabbar'))
    ok(app.includes('class="tabbar-home-fab"') && app.includes('tabbar-home-label'))
    ok(app.includes("defineAsyncComponent(() => import('./views/AgentView.vue'))"))
    ok(app.includes("agent: 'settings'"))
    ok(app.includes(`<AgentView v-else-if="S.page === 'agent'" />`))
  })

  await test('设置页提供 AI 智能体入口并跳到 agent 页', () => {
    const s = read('src/renderer/src/views/SettingsView.vue')
    ok(s.includes('AI 与自动化') && s.includes('AI 智能体与本地 MCP'))
    ok(/@click="go\('agent'\)"/.test(s))
    ok(s.includes('Claude Desktop / Cursor'))
  })

  console.log('\n== C. AgentView 与 IPC 契约 ==')
  await test('AgentView 调用 info/copy/test 三个 API 并保护配置内容', () => {
    const v = read('src/renderer/src/views/AgentView.vue')
    ok(v.includes('window.api.agentInfo()'))
    ok(v.includes("window.api.agentCopy(kind, text)"))
    ok(v.includes('window.api.agentTest()'))
    ok(v.includes('data-no-i18n') && v.includes('av-code'))
    ok(v.includes('复制 MCP 配置') && v.includes('安全边界') && v.includes('能力清单'))
    ok(v.includes('能解决什么问题') && v.includes('连不上 / 网页打不开') && v.includes('不知道选哪个节点'))
  })

  await test('preload / env / main 三处 agent IPC 齐全', () => {
    const pre = read('src/preload/index.ts')
    const env = read('src/renderer/src/env.d.ts')
    const main = read('src/main/index.ts')
    for (const [name, ch] of [['agentInfo', 'agent:info'], ['agentCopy', 'agent:copy'], ['agentTest', 'agent:test']]) {
      ok(pre.includes(`${name}:`) && env.includes(`${name}:`) && main.includes(`ipcMain.handle('${ch}'`), name)
    }
  })

  await test('i18n 词典覆盖 v1.3 新增中文文案', () => {
    const d = read('src/renderer/src/i18n-dict.ts')
    for (const k of ['AI 智能体', 'AI 与自动化', 'iMrocket MCP 智能体入口', '复制 MCP 配置', '控制通道正常', '固定工具白名单']) {
      ok(d.includes(JSON.stringify(k)), 'missing ' + k)
    }
  })

  await test('MCP 脚本暴露 resources / prompts / diagnose 且版本 1.5.0', () => {
    const m = read('resources/bin/imrocket-mcp.cjs')
    ok(m.includes(`const VERSION = '${PKG_VERSION}'`))
    ok(m.includes("method === 'resources/read'") && m.includes("method === 'prompts/get'"))
    ok(m.includes('imrocket://status') && m.includes('imrocket://nodes'))
    ok(m.includes('buildDiagnosis') && m.includes('imrocket_diagnose'))
    ok(m.includes('imrocket_test_delay') && m.includes('imrocket_pick_fastest') && m.includes("'/delay?name='") && m.includes("'/best'"))
    ok(m.includes('--version'))
  })

  console.log(`\nPASS=${pass} FAIL=${fail}`)
  if (fail) { failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
}

main().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1) })