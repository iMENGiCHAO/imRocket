// 智能体免费节点源采集工具测试：列表 / 候选实测 / 校验导入 / 去重 / 提示词
'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { spawn } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const MCP = path.join(ROOT, 'resources', 'bin', 'imrocket-mcp.cjs')
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-free-agent-'))
let pass = 0, fail = 0
function ok(name, cond, detail) { if (cond) { pass++; console.log('PASS ' + name) } else { fail++; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')) } }
function callTool(mcp, name, args, id) { return mcp.call({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args || {} } }) }
function parseResult(resp) {
  const t = resp && resp.result && resp.result.content && resp.result.content[0] && resp.result.content[0].text
  try { return { json: JSON.parse(t), isError: !!(resp.result && resp.result.isError) } } catch { return { json: null, isError: true, text: t } }
}

async function main() {
  fs.writeFileSync(path.join(TMP, 'settings.json'), JSON.stringify({ mixedPort: 7897, lang: 'zh', freePool: { maxDelayMs: 800 } }, null, 2), { mode: 0o600 })
  fs.writeFileSync(path.join(TMP, 'subscriptions.json'), JSON.stringify([
    { id: 'free-pool', name: '免费节点池', nodeCount: 12, updatedAt: '2026-12-29T01:00:00Z', pool: { maxDelayMs: 800, probed: 20, sources: [{ url: 'https://raw.githubusercontent.com/freefq/free/master/v2', ok: true, count: 12, ms: 321 }] } }
  ]))
  const server = http.createServer((req, res) => {
    if (req.url === '/nodes.txt') {
      const lines = Array.from({ length: 12 }, (_, i) => 'vless://uuid-' + i + '@example.com:443#node-' + i).join('\n')
      res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(lines); return
    }
    res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html><body>no nodes</body></html>')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  const mcp = spawn(process.execPath, [MCP], {
    cwd: ROOT,
    env: { ...process.env, IMROCKET_USER_DATA: TMP, IMROCKET_SOCKET: path.join(TMP, 'no.sock'), IMROCKET_ALLOW_LOCAL_FREE_SOURCES: '1' },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let buf = ''
  const waiters = new Map()
  mcp.stdout.setEncoding('utf8')
  mcp.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
      if (!line) continue
      let msg; try { msg = JSON.parse(line) } catch { continue }
      if (msg.id !== undefined && waiters.has(msg.id)) { const w = waiters.get(msg.id); waiters.delete(msg.id); w(msg) }
    }
  })
  let seq = 1
  const call = (msg) => new Promise((resolve, reject) => {
    const id = msg.id !== undefined ? msg.id : seq++
    waiters.set(id, resolve)
    mcp.stdin.write(JSON.stringify({ ...msg, id }) + '\n')
    setTimeout(() => { if (waiters.has(id)) { waiters.delete(id); reject(new Error('MCP 响应超时')) } }, 30000)
  })
  const api = { call }
  try {
    await call({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-03-26', clientInfo: { name: 't', version: '1' } } })

    const ls = parseResult(await callTool(api, 'imrocket_free_sources', {}, 1))
    ok('列表读取默认 4 个内置源与上次采集结果', ls.json && ls.json.ok && ls.json.sources.length === 4 && ls.json.defaults.length === 4 && ls.json.configured === false && ls.json.sources[0].last.count === 12 && ls.json.maxDelayMs === 800, JSON.stringify(ls.json))

    const bad1 = parseResult(await callTool(api, 'imrocket_free_source_test', { url: 'file:///etc/passwd' }, 2))
    ok('拒绝非 http(s) 协议', bad1.isError && /不合法/.test(bad1.json.error || ''), JSON.stringify(bad1.json))
    const bad2 = parseResult(await callTool(api, 'imrocket_free_source_test', { url: 'http://user:pass@example.com/sub' }, 3))
    ok('拒绝内嵌账号密码', bad2.isError && /不合法/.test(bad2.json.error || ''))
    const bad3 = parseResult(await callTool(api, 'imrocket_free_source_test', { url: 'http://192.168.1.8/sub' }, 4))
    ok('拒绝内网地址', bad3.isError && /不合法/.test(bad3.json.error || ''))
    const goodUrl = 'http://127.0.0.1:' + port + '/nodes.txt'
    const good = parseResult(await callTool(api, 'imrocket_free_source_test', { url: goodUrl }, 5))
    ok('实测候选源解析出 12 个节点', good.json && good.json.ok === true && good.json.count === 12 && good.json.ms >= 0 && good.isError === false, JSON.stringify(good.json))
    const html = parseResult(await callTool(api, 'imrocket_free_source_test', { url: 'http://127.0.0.1:' + port + '/html' }, 6))
    ok('HTML 页面解析 0 节点返回错误', html.isError && html.json.ok === false && html.json.count === 0, JSON.stringify(html.json))

    const setFile = path.join(TMP, 'settings.json')
    const before = fs.readFileSync(setFile, 'utf8')
    const dry = parseResult(await callTool(api, 'imrocket_free_sources_import', {
      sources: [
        { url: goodUrl, name: '本地测试源' },
        { url: 'https://raw.githubusercontent.com/freefq/free/master/v2', name: '重复默认源' },
        { url: 'http://10.0.0.1/sub', name: '内网源' }
      ],
      dryRun: true
    }, 7))
    ok('dryRun 预检：新增 1 / 跳过 1 / 无效 1 且不写盘', dry.json && dry.json.ok && dry.json.dryRun && dry.json.added.length === 1 && dry.json.skipped.length === 1 && dry.json.invalid.length === 1 && fs.readFileSync(setFile, 'utf8') === before, JSON.stringify(dry.json))

    const imp = parseResult(await callTool(api, 'imrocket_free_sources_import', { sources: [{ url: goodUrl, name: '本地测试源' }] }, 8))
    const saved = JSON.parse(fs.readFileSync(setFile, 'utf8'))
    ok('正式导入追加到 settings.freePool.sources 并保留旧设置', imp.json && imp.json.ok && imp.json.added.length === 1 && imp.json.total === 5 && Array.isArray(saved.freePool.sources) && saved.freePool.sources.length === 5 && saved.mixedPort === 7897 && saved.freePool.maxDelayMs === 800, JSON.stringify(imp.json))
    const added = saved.freePool.sources.find((x) => x.url === goodUrl)
    ok('新源带稳定 id、名称与启用状态', !!added && /^src-/.test(added.id) && added.name === '本地测试源' && added.enabled === true)
    ok('导入保留 settings.json 600 权限', (fs.statSync(setFile).mode & 0o777) === 0o600)

    const again = parseResult(await callTool(api, 'imrocket_free_sources_import', { sources: [{ url: goodUrl, name: '本地测试源' }] }, 9))
    ok('重复导入不新增（幂等）', again.json && again.json.ok && again.json.added.length === 0 && again.json.skipped.length === 1 && again.json.total === 5, JSON.stringify(again.json))

    const ls2 = parseResult(await callTool(api, 'imrocket_free_sources', {}, 10))
    ok('导入后列表变为自定义 5 个源', ls2.json && ls2.json.configured === true && ls2.json.sources.length === 5 && ls2.json.sources.some((x) => x.url === goodUrl && x.name === '本地测试源'))

    const pr = await call({ jsonrpc: '2.0', id: 11, method: 'prompts/get', params: { name: 'collect-free-sources' } })
    const ptxt = pr.result && pr.result.messages && pr.result.messages[0] && pr.result.messages[0].content && pr.result.messages[0].content.text || ''
    ok('内置采集提示词串联 4 个工具', ['imrocket_free_sources', 'imrocket_free_source_test', 'imrocket_free_sources_import', 'imrocket_free_pool_collect'].every((n) => ptxt.includes(n)), ptxt)
  } finally {
    try { mcp.kill() } catch { /* ignore */ }
    server.close()
    try { fs.rmSync(TMP, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  console.log('\nPASS=' + pass + ' FAIL=' + fail)
  if (fail) process.exit(1)
}
main().catch((e) => { console.error(e); process.exit(1) })
