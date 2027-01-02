// v1.1 本地 MCP 控制接口测试
// 启动一个模拟控制 Socket（真实 unix domain socket HTTP），以子进程方式运行 resources/bin/imrocket-mcp.cjs，
// 按 MCP stdio 协议发送 initialize / tools/list / tools/call / 未知方法，断言 JSON-RPC 响应与控制请求转发。
'use strict'
const assert = require('node:assert')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const MCP = path.join(ROOT, 'resources', 'bin', 'imrocket-mcp.cjs')
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-mcp-'))
const SOCK = path.join(TMP, 'control.sock')

let passed = 0
let failed = 0
function ok(name, cond, detail) {
  if (cond) { passed++; console.log('PASS ' + name) }
  else { failed++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) }
}

const state = { pid: 0, running: false, mode: 'rule', node: '香港 01', calls: [] }

function startMockServer() {
  return new Promise((resolve, reject) => {
    try { fs.unlinkSync(SOCK) } catch {}
    const server = http.createServer((req, res) => {
      const chunks = []
      req.on('data', (c) => chunks.push(Buffer.from(c)))
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        const form = Object.fromEntries(new URLSearchParams(raw))
        state.calls.push({ method: req.method, url: req.url, form })
        const send = (obj, code = 200) => {
          const body = JSON.stringify(obj)
          res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) })
          res.end(body)
        }
        if (req.url === '/ping' && req.method === 'GET') return send({ ok: true, service: 'imrocket', pid: 123 })
        if (req.url === '/status' && req.method === 'GET') return send({ ok: true, app: 'iMrocket', version: '1.1.0', coreRunning: state.running, mode: state.mode, node: state.node, corePid: state.pid, kernel: 'singbox', tunEnabled: true, sysProxyOn: true, sysProxyActive: false, exitIp: '203.0.113.9' })
        if (req.url === '/nodes' && req.method === 'GET') return send({ ok: true, nodes: ['香港 01', '新加坡 02', '日本 03'], current: state.node, group: 'PROXY' })
        if (req.url === '/on' && req.method === 'POST') { state.running = true; return send({ ok: true, running: true }) }
        if (req.url === '/off' && req.method === 'POST') { state.running = false; return send({ ok: true, running: false }) }
        if (req.url === '/mode' && req.method === 'POST') { state.mode = form.value || ''; return send({ ok: true, mode: state.mode }) }
        if (req.url === '/node' && req.method === 'POST') { state.node = form.name || ''; return send({ ok: true, node: state.node }) }
        if (req.url === '/show' && req.method === 'POST') return send({ ok: true, shown: true })
        if (req.url.startsWith('/delay') && req.method === 'GET') {
          const u = new URL(req.url, 'http://localhost')
          const name = u.searchParams.get('name') || state.node
          if (name === '超时节点') return send({ ok: false, name, delay: 0, timeout: true, message: '节点延迟测试超时' }, 500)
          return send({ ok: true, name, delay: name === '日本 03' ? 42 : 88, timeout: false })
        }
        if (req.url === '/best' && req.method === 'GET') {
          state.node = '日本 03'
          return send({ ok: true, name: '日本 03', delay: 42, tested: 3, failed: 0 })
        }
        if (req.url === '/policy' && req.method === 'GET') {
          return send({ ok: true, smartPickGroup: false, smartPickCross: false, smartPickMode: 'off', pinnedNode: '', smartPickLocked: false })
        }
        if (req.url === '/policy' && req.method === 'POST') {
          const g = form.smartPickGroup === '1' || form.smartPickGroup === 'true'
          const c = form.smartPickCross === '1' || form.smartPickCross === 'true'
          return send({ ok: true, smartPickGroup: g, smartPickCross: c, smartPickMode: g && c ? 'both' : (g ? 'group' : (c ? 'cross' : 'off')), pinnedNode: '', smartPickLocked: false, applied: true })
        }
        if (req.url === '/import' && req.method === 'POST') {
          return send({ ok: true, message: '订阅已导入并同步到节点组', source: 'agent' })
        }
        return send({ ok: false, message: 'not found' }, 404)
      })
    })
    server.on('error', reject)
    server.listen(SOCK, () => resolve(server))
  })
}

function spawnMcp(env) {
  const cp = spawn(process.execPath, [MCP], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let buf = ''
  const listeners = []
  cp.stdout.setEncoding('utf8')
  cp.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (!line) continue
      let msg
      try { msg = JSON.parse(line) } catch (e) { continue }
      const l = listeners.shift()
      if (l) l(msg)
    }
  })
  const next = () => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('MCP response timeout')), 20000)
    listeners.push((m) => { clearTimeout(t); resolve(m) })
  })
  return {
    cp,
    next,
    send(obj) { cp.stdin.write(JSON.stringify(obj) + '\n') },
    async call(obj) { const p = next(); this.send(obj); return p },
    close() { try { cp.stdin.end() } catch {}; try { cp.kill() } catch {} }
  }
}

async function main() {
  const server = await startMockServer()
  const mcp = spawnMcp({ IMROCKET_SOCKET: SOCK })
  try {
    // 1. initialize
    const init = await mcp.call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
    ok('initialize 返回协议版本', init.id === 1 && init.result && init.result.protocolVersion === '2025-03-26')
    ok(`initialize serverInfo 为 imrocket ${PKG_VERSION}`, init.result.serverInfo.name === 'imrocket' && init.result.serverInfo.version === PKG_VERSION)
    ok('initialize 声明 tools 能力', !!(init.result.capabilities && init.result.capabilities.tools))
    ok('initialize 声明 resources/prompts 能力', !!(init.result.capabilities && init.result.capabilities.resources && init.result.capabilities.prompts))

    // 2. notification 不响应 + ping 响应
    mcp.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    const ping = await mcp.call({ jsonrpc: '2.0', id: 2, method: 'ping' })
    ok('ping 返回空对象', ping.id === 2 && ping.result && Object.keys(ping.result).length === 0)

    // 3. tools/list
    const list = await mcp.call({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
    const names = (list.result.tools || []).map((t) => t.name)
    const expected = ['imrocket_status', 'imrocket_connect', 'imrocket_disconnect', 'imrocket_set_mode', 'imrocket_list_nodes', 'imrocket_select_node', 'imrocket_show_window', 'imrocket_diagnose', 'imrocket_test_delay', 'imrocket_pick_fastest', 'imrocket_node_health', 'imrocket_autoheal']
    expected.push('imrocket_flow_query', 'imrocket_rule_attribution', 'imrocket_audit_log', 'imrocket_policy', 'imrocket_import_source')
    ok('tools/list 返回 17 个工具', names.length === 17 && expected.every((n) => names.includes(n)), names.join(','))
    const modeTool = (list.result.tools || []).find((t) => t.name === 'imrocket_set_mode')
    ok('imrocket_set_mode schema 枚举 rule/global/direct', modeTool && modeTool.inputSchema.properties.mode.enum.join(',') === 'rule,global,direct')
    ok('imrocket_select_node 必填 name', (() => { const t = (list.result.tools || []).find((x) => x.name === 'imrocket_select_node'); return t && t.inputSchema.required.includes('name') })())
    ok('工具带 MCP 只读/破坏性标注', (() => {
      const tools = list.result.tools || []
      const ro = tools.find((x) => x.name === 'imrocket_status')
      const dis = tools.find((x) => x.name === 'imrocket_disconnect')
      return tools.every((x) => x.annotations && typeof x.annotations.readOnlyHint === 'boolean') &&
        ro.annotations.readOnlyHint === true && dis.annotations.destructiveHint === true &&
        dis.inputSchema.properties.confirm && dis.inputSchema.properties.confirm.type === 'boolean'
    })())

    // 4. tools/call status
    const st = await mcp.call({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'imrocket_status', arguments: {} } })
    const stText = st.result && st.result.content[0].text
    const stObj = JSON.parse(stText)
    ok('status 工具返回内核运行状态', st.result.isError === false && stObj.coreRunning === false && stObj.mode === 'rule' && stObj.kernel === 'singbox')
    ok('status 经过 GET /status 控制 Socket', state.calls.some((c) => c.method === 'GET' && c.url === '/status'))

    // 5. connect / disconnect
    const con = await mcp.call({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'imrocket_connect', arguments: {} } })
    ok('connect 返回成功', con.result.isError === false && state.running === true)
    const disDenied = await mcp.call({ jsonrpc: '2.0', id: 60, method: 'tools/call', params: { name: 'imrocket_disconnect', arguments: {} } })
    const deniedObj = disDenied.result && disDenied.result.content && JSON.parse(disDenied.result.content[0].text)
    ok('disconnect 未确认被拒绝且不下发 /off', disDenied.result.isError === true && deniedObj && deniedObj.requiresConfirmation === true && state.running === true && !state.calls.some((c) => c.url === '/off'))
    const dis = await mcp.call({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'imrocket_disconnect', arguments: { confirm: true } } })
    ok('disconnect 带 confirm 返回成功', dis.result.isError === false && state.running === false)

    // 6. set_mode
    const smDenied = await mcp.call({ jsonrpc: '2.0', id: 70, method: 'tools/call', params: { name: 'imrocket_set_mode', arguments: { mode: 'global' } } })
    ok('set_mode 未确认被拒绝', smDenied.result.isError === true && JSON.parse(smDenied.result.content[0].text).requiresConfirmation === true && state.mode !== 'global')
    const sm = await mcp.call({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'imrocket_set_mode', arguments: { mode: 'global', confirm: true } } })
    ok('set_mode 带 confirm 转发值 global', sm.result.isError === false && state.mode === 'global' && state.calls.some((c) => c.url === '/mode' && c.form.value === 'global'))

    // 7. 非法 mode 在 MCP 侧拒绝
    const badMode = await mcp.call({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'imrocket_set_mode', arguments: { mode: 'scene' } } })
    ok('非法 mode 返回 isError', badMode.result.isError === true && JSON.parse(badMode.result.content[0].text).error.includes('mode'))

    // 8. list_nodes
    const nodes = await mcp.call({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'imrocket_list_nodes', arguments: {} } })
    const nodesObj = JSON.parse(nodes.result.content[0].text)
    ok('list_nodes 返回节点列表与当前节点', nodes.result.isError === false && nodesObj.nodes.length === 3 && nodesObj.current === '香港 01')

    // 9. select_node
    const sel = await mcp.call({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'imrocket_select_node', arguments: { name: '日本 03' } } })
    ok('select_node 转发节点名', sel.result.isError === false && state.node === '日本 03' && state.calls.some((c) => c.url === '/node' && c.form.name === '日本 03'))

    // 10. show_window
    const show = await mcp.call({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'imrocket_show_window', arguments: {} } })
    ok('show_window 返回成功', show.result.isError === false && state.calls.some((c) => c.url === '/show' && c.method === 'POST'))

    // 11. 未知工具返回 JSON-RPC error
    const unknown = await mcp.call({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'no_such_tool', arguments: {} } })
    ok('未知工具返回 -32602', unknown.error && unknown.error.code === -32602)

    // 12. 未知方法返回 -32601
    const badMethod = await mcp.call({ jsonrpc: '2.0', id: 13, method: 'no/such/method', params: {} })
    ok('未知方法返回 -32601', badMethod.error && badMethod.error.code === -32601)

    // 12b. resources/list + resources/read + 未知资源
    const rl = await mcp.call({ jsonrpc: '2.0', id: 15, method: 'resources/list' })
    const ruris = ((rl.result && rl.result.resources) || []).map((r) => r.uri)
    ok('resources/list 返回状态与节点资源', ruris.includes('imrocket://status') && ruris.includes('imrocket://nodes') && rl.result.resources.length === 2, ruris.join(','))
    const rr = await mcp.call({ jsonrpc: '2.0', id: 16, method: 'resources/read', params: { uri: 'imrocket://status' } })
    const rrJson = JSON.parse(rr.result.contents[0].text)
    ok('resources/read 读取状态快照', rr.result.contents[0].mimeType === 'application/json' && rrJson.ok === true && rrJson.kernel === 'singbox')
    const rn = await mcp.call({ jsonrpc: '2.0', id: 17, method: 'resources/read', params: { uri: 'imrocket://nodes' } })
    ok('resources/read 读取节点快照', JSON.parse(rn.result.contents[0].text).nodes.length === 3)
    const rbad = await mcp.call({ jsonrpc: '2.0', id: 18, method: 'resources/read', params: { uri: 'imrocket://nope' } })
    ok('未知资源返回 -32602', rbad.error && rbad.error.code === -32602)

    // 12c. prompts/list + prompts/get + 未知提示词（全部围绕实际排障场景）
    const pl = await mcp.call({ jsonrpc: '2.0', id: 19, method: 'prompts/list' })
    const pnames = ((pl.result && pl.result.prompts) || []).map((p) => p.name)
    ok('prompts/list 返回 4 个场景提示词', pnames.includes('fix-connection') && pnames.includes('pick-fastest') && pnames.includes('status-brief') && pnames.includes('node-health') && !pnames.includes('collect-free-sources') && pnames.length === 4, pnames.join(','))
    const pg = await mcp.call({ jsonrpc: '2.0', id: 21, method: 'prompts/get', params: { name: 'fix-connection' } })
    ok('prompts/get 返回排障用户消息', pg.result.messages[0].role === 'user' && /imrocket_diagnose/.test(pg.result.messages[0].content.text))
    const pbad = await mcp.call({ jsonrpc: '2.0', id: 22, method: 'prompts/get', params: { name: 'nope' } })
    ok('未知提示词返回 -32602', pbad.error && pbad.error.code === -32602)

    // 12d. diagnose 工具
    const diag = await mcp.call({ jsonrpc: '2.0', id: 23, method: 'tools/call', params: { name: 'imrocket_diagnose', arguments: {} } })
    const diagObj = JSON.parse(diag.result.content[0].text)
    ok('diagnose 返回评分/问题/建议', diag.result.isError === false && typeof diagObj.score === 'number' && Array.isArray(diagObj.issues) && diagObj.issues.some((x) => x.code === 'CORE_STOPPED') && diagObj.suggestions.length > 0)

    // 12e. test_delay（显式节点 + 省略 name 使用当前节点）与 pick_fastest
    const del = await mcp.call({ jsonrpc: '2.0', id: 24, method: 'tools/call', params: { name: 'imrocket_test_delay', arguments: { name: '新加坡 02' } } })
    const delObj = JSON.parse(del.result.content[0].text)
    ok('test_delay 显式节点返回毫秒数', del.result.isError === false && delObj.name === '新加坡 02' && delObj.delay === 88 && state.calls.some((c) => c.url === '/delay?name=' + encodeURIComponent('新加坡 02')))
    const delCur = await mcp.call({ jsonrpc: '2.0', id: 25, method: 'tools/call', params: { name: 'imrocket_test_delay', arguments: {} } })
    const delCurObj = JSON.parse(delCur.result.content[0].text)
    ok('test_delay 省略 name 测当前节点', delCur.result.isError === false && delCurObj.name === state.node)
    const delBad = await mcp.call({ jsonrpc: '2.0', id: 26, method: 'tools/call', params: { name: 'imrocket_test_delay', arguments: { name: '超时节点' } } })
    ok('test_delay 超时返回 isError', delBad.result.isError === true && JSON.parse(delBad.result.content[0].text).timeout === true)
    const best = await mcp.call({ jsonrpc: '2.0', id: 27, method: 'tools/call', params: { name: 'imrocket_pick_fastest', arguments: {} } })
    const bestObj = JSON.parse(best.result.content[0].text)
    ok('pick_fastest 切到最低延迟节点', best.result.isError === false && bestObj.name === '日本 03' && bestObj.delay === 42 && state.node === '日本 03' && state.calls.some((c) => c.url === '/best'))

    // 12f. policy 只读/写需 confirm；import_source 需 confirm 且透传到控制通道
    const pol = await mcp.call({ jsonrpc: '2.0', id: 28, method: 'tools/call', params: { name: 'imrocket_policy', arguments: {} } })
    const polObj = JSON.parse(pol.result.content[0].text)
    ok('policy 无参数只读当前策略', pol.result.isError === false && polObj.ok === true && polObj.smartPickMode === 'off')
    const polDenied = await mcp.call({ jsonrpc: '2.0', id: 29, method: 'tools/call', params: { name: 'imrocket_policy', arguments: { smartPickGroup: true } } })
    const polDeniedObj = JSON.parse(polDenied.result.content[0].text)
    ok('policy 修改缺少 confirm 被拒绝', polDenied.result.isError === true && /confirm/.test(polDeniedObj.error || ''))
    const polSet = await mcp.call({ jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'imrocket_policy', arguments: { smartPickGroup: true, smartPickCross: true, confirm: true } } })
    const polSetObj = JSON.parse(polSet.result.content[0].text)
    ok('policy 带 confirm 写入组内+跨组', polSet.result.isError === false && polSetObj.smartPickMode === 'both' && state.calls.some((c) => c.url === '/policy' && c.method === 'POST' && c.form.smartPickGroup === '1'))
    const impDenied = await mcp.call({ jsonrpc: '2.0', id: 31, method: 'tools/call', params: { name: 'imrocket_import_source', arguments: { content: 'ss://demo' } } })
    ok('import_source 缺少 confirm 被拒绝', impDenied.result.isError === true && JSON.parse(impDenied.result.content[0].text).ok === false)
    const imp = await mcp.call({ jsonrpc: '2.0', id: 32, method: 'tools/call', params: { name: 'imrocket_import_source', arguments: { content: 'ss://demo', name: '公开节点', confirm: true } } })
    const impObj = JSON.parse(imp.result.content[0].text)
    ok('import_source 带 confirm 转发到 /import', imp.result.isError === false && impObj.ok === true && state.calls.some((c) => c.url === '/import' && c.form.content === 'ss://demo'))

    // 13. Content-Length 帧兼容
    const body = JSON.stringify({ jsonrpc: '2.0', id: 14, method: 'ping' })
    const frame = 'Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body
    const p = mcp.next()
    mcp.cp.stdin.write(frame)
    const framed = await p
    ok('兼容 Content-Length 帧并响应 ping', framed.id === 14 && framed.result && Object.keys(framed.result).length === 0)
  } finally {
    mcp.close()
  }

  // 14. 应用未运行时返回结构化错误
  const mcp2 = spawnMcp({ IMROCKET_SOCKET: path.join(TMP, 'not-running.sock') })
  try {
    const r = await mcp2.call({ jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'imrocket_status', arguments: {} } })
    const obj = JSON.parse(r.result.content[0].text)
    ok('主应用未运行时返回 isError 与明确错误', r.result.isError === true && obj.ok === false && /未运行|无法连接/.test(obj.error))
  } finally {
    mcp2.close()
  }

  // 15. --print-config 输出 MCP 客户端配置
  const cfgOut = await new Promise((resolve) => {
    const cp = spawn(process.execPath, [MCP, '--print-config'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    cp.stdout.on('data', (d) => { out += d })
    cp.on('close', () => resolve(out))
  })
  const cfg = JSON.parse(cfgOut)
  ok('--print-config 输出 mcpServers.imrocket', cfg.mcpServers && cfg.mcpServers.imrocket && cfg.mcpServers.imrocket.command.endsWith('imrocket-mcp'))

  // 16. --version 输出 2.0.0
  const verOut = await new Promise((resolve) => {
    const cp = spawn(process.execPath, [MCP, '--version'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    cp.stdout.on('data', (d) => { out += d })
    cp.on('close', () => resolve(out.trim()))
  })
  ok(`--version 输出版本号 ${PKG_VERSION}`, verOut === PKG_VERSION, verOut)

  server.close()
  try { fs.rmSync(TMP, { recursive: true, force: true }) } catch {}
  console.log(`\nPASS=${passed} FAIL=${failed}`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('FATAL', e && e.stack || e)
  try { fs.rmSync(TMP, { recursive: true, force: true }) } catch {}
  process.exit(1)
})