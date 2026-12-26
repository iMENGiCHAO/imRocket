/**
 * v0.6.1 DNS 查询全链路单测：
 * 真实 mihomo 控制器协议（/dns/query + Bearer）→ 内核 DNS → DoH JSON 兜底 → 旧 UDP/系统兜底。
 * 用本地 HTTP 假内核与假 DoH 服务器，不访问外网、不改系统设置。
 */
const path = require('node:path')
const http = require('node:http')

const ROOT = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(cond, msg) {
  if (cond) { pass++; console.log('  PASS ' + msg) }
  else { fail++; console.log('  FAIL ' + msg) }
}
function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}
function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(obj))
}

async function main() {
  const dnslog = await import('file://' + path.join(ROOT, 'src/main/dnslog.ts'))
  const {
    setDnsLogConfig, setDnsLogCore, getDnsLogState, clearDnsLogs,
    queryDnsManual, dnsLogHost, normalizeDnsDomain, isDnsLoggableHost, dohJsonUrl
  } = dnslog

  console.log('== A. 纯逻辑：域名归一 / DoH URL ==')
  ok(normalizeDnsDomain('https://www.wikipedia.org/wiki/Main_Page') === 'www.wikipedia.org', 'URL 归一为纯域名')
  ok(normalizeDnsDomain(' Example.COM. ') === 'example.com', '小写 + 去末尾点')
  ok(isDnsLoggableHost('www.example.com') === true && isDnsLoggableHost('127.0.0.1') === false && isDnsLoggableHost('localhost') === false, '域名/本地地址过滤')
  ok(dohJsonUrl('https://dns.alidns.com/dns-query', 'example.com', 'A') === 'https://dns.alidns.com/resolve?name=example.com&type=A', 'AliDNS JSON API 自动映射 /resolve')
  ok(dohJsonUrl('https://doh.pub/dns-query', 'example.com', 'AAAA') === 'https://doh.pub/dns-query?name=example.com&type=AAAA', 'doh.pub 保留 /dns-query')
  ok(dohJsonUrl('https://dns.google/dns-query', 'example.com', 'A') === 'https://dns.google/resolve?name=example.com&type=A', 'Google DNS JSON API 映射 /resolve')
  ok(dohJsonUrl('223.5.5.5', 'example.com', 'A') === null, '非 URL 不当作 DoH')

  const coreCalls = []
  const ctrl = await listen((req, res) => {
    coreCalls.push({ url: req.url || '', auth: req.headers.authorization || '' })
    if (req.headers.authorization !== 'Bearer test-secret') { json(res, 401, { message: 'Unauthorized' }); return }
    const u = new URL(req.url, 'http://127.0.0.1')
    const name = u.searchParams.get('name') || ''
    const type = u.searchParams.get('type') || 'A'
    if (name === 'fail.example' || name === 'doh-nx.example' || name === 'v6doh.example') { json(res, 500, { message: 'all DNS requests failed' }); return }
    if (name === 'nx.example') { json(res, 200, { Status: 3, Answer: [] }); return }
    if (name === 'v6.example') {
      json(res, 200, { Status: 0, Answer: type === 'AAAA' ? [{ name: 'v6.example.', type: 28, TTL: 60, data: '2001:db8::1' }] : [] })
      return
    }
    if (name === 'core.example' && type === 'A') {
      json(res, 200, { Status: 0, Answer: [{ name: 'core.example.', type: 1, TTL: 60, data: '203.0.113.10' }, { name: 'core.example.', type: 1, TTL: 60, data: '203.0.113.11' }] })
      return
    }
    json(res, 200, { Status: 0, Answer: [] })
  })

  const dohCalls = []
  const doh = await listen((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    dohCalls.push({ name: u.searchParams.get('name') || '', type: u.searchParams.get('type') || '', accept: req.headers.accept || '' })
    if (u.pathname !== '/dns-query') { res.writeHead(404); res.end('not found'); return }
    const name = u.searchParams.get('name') || ''
    const isNx = name.startsWith('doh-nx.')
    if (isNx) { json(res, 200, { Status: 3, Answer: [] }); return }
    if (name === 'v6doh.example') {
      json(res, 200, { Status: 0, Answer: u.searchParams.get('type') === 'AAAA' ? [{ name, type: 28, TTL: 60, data: '2001:db8::6' }] : [] })
      return
    }
    json(res, 200, { Status: 0, Answer: [{ name, type: 1, TTL: 60, data: '198.51.100.7' }] })
  })

  try {
    console.log('\n== B. 内核 DNS 主路径（真实控制器协议，Bearer 鉴权）==')
    clearDnsLogs()
    setDnsLogConfig(true, ['http://127.0.0.1:' + doh.port + '/dns-query'])
    setDnsLogCore(ctrl.port, 'test-secret')

    const e1 = await queryDnsManual('core.example')
    ok(e1.domain === 'core.example' && e1.result === '203.0.113.10, 203.0.113.11', 'A 记录来自内核并格式化多条结果：' + e1.result)
    ok(e1.server === 'mihomo DNS' && e1.type === 'A' && e1.ms >= 0, '来源标识 mihomo DNS / A / 耗时')
    ok(coreCalls.length === 1 && /\/dns\/query\?name=core\.example&type=A/.test(coreCalls[0].url), '请求真实 /dns/query 路径')
    ok(coreCalls[0].auth === 'Bearer test-secret', '控制器 Bearer 密钥已透传')
    ok(dohCalls.length === 0, '内核成功时不走 DoH 兜底')

    const before = coreCalls.length
    const e2 = await queryDnsManual('v6.example')
    ok(e2.type === 'AAAA' && e2.result === '2001:db8::1' && e2.server === 'mihomo DNS', 'A 为空时追查 AAAA')
    ok(coreCalls.length - before === 2 && /type=AAAA/.test(coreCalls[coreCalls.length - 1].url), '先 A 后 AAAA 两次控制器请求')

    const e3 = await queryDnsManual('nx.example')
    ok(e3.error === 'NXDOMAIN' && e3.server === 'mihomo DNS' && e3.result === '', '内核 NXDOMAIN 原样呈现，不误报系统解析')

    console.log('\n== C. 内核不可用兜底：直连配置的 DoH ==')
    const t0 = Date.now()
    const e4 = await queryDnsManual('fail.example')
    const elapsed = Date.now() - t0
    ok(e4.result === '198.51.100.7' && e4.server === '127.0.0.1:' + doh.port + ' (DoH)', '内核 500 后走 DoH JSON 并返回 A：' + e4.result + ' / ' + e4.server + ' / ' + elapsed + 'ms')
    ok(elapsed < 1500, '兜底快速返回（' + elapsed + 'ms < 1500ms）')
    ok(dohCalls.some((c) => c.name === 'fail.example' && c.type === 'A' && /dns-json/.test(c.accept)), 'DoH 请求带 name/type 与 dns-json Accept')

    const e5 = await queryDnsManual('doh-nx.example')
    ok(e5.error === 'NXDOMAIN' && /\(DoH\)$/.test(e5.server), 'DoH 返回 NXDOMAIN 正常记录')

    const e6 = await queryDnsManual('v6doh.example')
    ok(e6.type === 'AAAA' && e6.result === '2001:db8::6', 'DoH 路径 A 为空时也追查 AAAA')

    console.log('\n== D. 日志队列 / 去重 / 开关 ==')
    const st = getDnsLogState()
    ok(st.enabled === true && Array.isArray(st.entries) && st.entries.length === 6, '日志状态 {enabled, entries}，累计 6 条：' + st.entries.length)
    ok(st.entries[0].domain === 'core.example' && st.entries[st.entries.length - 1].domain === 'v6doh.example', '条目按时间追加')
    const nBefore = getDnsLogState().entries.length
    await queryDnsManual('core.example')
    ok(getDnsLogState().entries.length === nBefore + 1, '手动查询不套 60 秒去重')
    let bad = ''
    try { await queryDnsManual('not a domain') } catch (e) { bad = String((e && e.message) || e) }
    ok(/域名格式不正确/.test(bad), '非法域名抛出中文错误：' + bad)
    setDnsLogConfig(false)
    ok((await dnsLogHost('core.example')) === null, '关闭 DNS 记录后 dnsLogHost 直接跳过')
    clearDnsLogs()
    ok(getDnsLogState().entries.length === 0, 'clearDnsLogs 清空列表')

    console.log('\n== E. 全栈接线 ==')
    const fs = require('node:fs')
    const main = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf-8')
    const preload = fs.readFileSync(path.join(ROOT, 'src/preload/index.ts'), 'utf-8')
    const streams = fs.readFileSync(path.join(ROOT, 'src/main/streams.ts'), 'utf-8')
    const logsView = fs.readFileSync(path.join(ROOT, 'src/renderer/src/views/LogsView.vue'), 'utf-8')
    ok(main.includes("ipcMain.handle('dnslog:query'") && main.includes('queryDnsManual(domain)'), '主进程注册 dnslog:query IPC')
    ok(main.includes('...(loadSettings().dns?.fallback || [])'), '主进程把 nameserver + fallback 都传给 DNS 日志模块')
    ok(preload.includes("ipcRenderer.invoke('dnslog:get')") && preload.includes('Array.isArray(r && r.entries)'), 'preload 把 {entries} 归一为数组')
    ok(streams.includes('setDnsLogCore(getControllerPort(), getControllerSecret())') && streams.includes('setDnsLogCore(0, \'\')'), 'startStreams/stopStreams 注入与清理内核地址')
    ok(/setInterval\([\s\S]*?tab\.value === 'dns'[\s\S]*?2000\)/.test(logsView), 'DNS 标签每 2 秒轮询且仅 DNS 标签运行')
    ok(logsView.includes('window.api.queryDns') && logsView.includes('setSettings({ dnsLog: true })'), 'LogsView 提供手动查询与一键开启记录')
  } finally {
    setDnsLogCore(0, '')
    ctrl.server.close()
    doh.server.close()
  }

  console.log('\nPASS=' + pass + ' FAIL=' + fail)
  process.exit(fail > 0 ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })