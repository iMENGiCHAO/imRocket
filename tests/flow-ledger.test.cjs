/* iMrocket 门禁：流量账本 Flow Ledger + 规则体检 2.0 流量归因 + MCP 2.0
 * 运行: node tests/flow-ledger.test.cjs
 */
'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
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
const read = (rel) => fs.readFileSync(path.join(base, rel), 'utf-8')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-flow-'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })

const FL = loadBundle('src/main/flow-ledger.ts')
const RA = loadBundle('src/main/rule-audit.ts')
const CS = loadBundle('src/main/control-server.ts')
const AL = loadBundle('src/main/audit-log.ts')

function sampleConn(over = {}) {
  return {
    id: 'c1',
    metadata: { network: 'tcp', host: 'api.example.com', destinationIP: '93.184.216.34', destinationPort: '443', process: 'Safari' },
    upload: 100,
    download: 900,
    start: '2026-12-26T10:00:00.000Z',
    chains: ['节点 A', 'PROXY'],
    rule: 'DomainSuffix',
    rulePayload: 'example.com',
    ...over
  }
}

function mkRecord(o = {}) {
  return {
    id: 'r-' + Math.random().toString(36).slice(2),
    host: 'a.com', ip: '1.2.3.4', port: 443, network: 'tcp',
    startAt: 1000, endAt: 2000, durationMs: 1000, up: 10, down: 90,
    rule: 'DomainSuffix', rulePayload: 'a.com', chains: ['节点 A', 'PROXY'],
    subId: 'sub-a', subName: '机场 A', nodeName: '节点 A', process: 'Safari', outbound: 'PROXY',
    ...o
  }
}

;(async () => {
  console.log('\n== A. FlowTracker：按连接 id 跟踪，消失即结算 ==')
  await test('新连接只登记不结算；同一 id 反复出现只保留最终字节数', () => {
    const t = new FL.FlowTracker()
    eq(t.ingest([sampleConn()], 1000), [])
    eq(t.size(), 1)
    eq(t.ingest([sampleConn({ upload: 120, download: 1800 })], 1500), [])
    eq(t.size(), 1)
    const closed = t.ingest([], 2000)
    eq(closed.length, 1)
    eq(closed[0].conn.upload, 120)
    eq(closed[0].conn.download, 1800)
    eq(closed[0].endAt, 2000)
    eq(t.size(), 0)
  })
  await test('只关闭消失的连接，仍活跃的留在表里；flush 结算全部', () => {
    const t = new FL.FlowTracker()
    t.ingest([sampleConn({ id: 'a' }), sampleConn({ id: 'b' })], 100)
    const closed = t.ingest([sampleConn({ id: 'b', download: 5000 })], 200)
    eq(closed.map((c) => c.conn.id), ['a'])
    eq(closed[0].endAt, 200)
    eq(t.size(), 1)
    const rest = t.flush(300)
    eq(rest.map((c) => c.conn.id), ['b'])
    eq(rest[0].endAt, 300)
    eq(t.size(), 0)
  })
  await test('缺 id 的连接按 host/port/start 合成 key，不崩不重复', () => {
    const t = new FL.FlowTracker()
    const noId = sampleConn({ id: undefined })
    eq(t.ingest([noId], 100), [])
    eq(t.ingest([noId], 150), [])
    eq(t.size(), 1)
    const closed = t.flush(200)
    eq(closed.length, 1)
    ok(typeof closed[0].conn.id === 'string' && closed[0].conn.id.length > 0, '应回填合成 id')
  })

  console.log('\n== B. buildFlowRecord：字段映射 ==')
  await test('连接字段完整映射（host/ip/port/network/rule/chains/process/时长/订阅归属）', () => {
    const rec = FL.buildFlowRecord(sampleConn(), {
      endAt: Date.parse('2026-12-26T10:00:05.000Z'),
      firstSeenAt: 1,
      subLookup: (name) => (name === '节点 A' ? { id: 'sub-1', name: '机场 A' } : null)
    })
    eq(rec.id, 'c1')
    eq(rec.host, 'api.example.com')
    eq(rec.ip, '93.184.216.34')
    eq(rec.port, 443)
    eq(rec.network, 'tcp')
    eq(rec.up, 100)
    eq(rec.down, 900)
    eq(rec.rule, 'DomainSuffix')
    eq(rec.rulePayload, 'example.com')
    eq(rec.chains, ['节点 A', 'PROXY'])
    eq(rec.nodeName, '节点 A')
    eq(rec.outbound, 'PROXY')
    eq(rec.subId, 'sub-1')
    eq(rec.subName, '机场 A')
    eq(rec.process, 'Safari')
    eq(rec.startAt, Date.parse('2026-12-26T10:00:00.000Z'))
    eq(rec.endAt, Date.parse('2026-12-26T10:00:05.000Z'))
    eq(rec.durationMs, 5000)
  })
  await test('缺 start 用 firstSeenAt；直连无订阅归属；processPath 兜底 process', () => {
    const c = sampleConn({ start: undefined, chains: ['DIRECT'], metadata: { host: '', destinationIP: '1.1.1.1', destinationPort: 53, network: 'udp', processPath: '/usr/bin/curl' } })
    const rec = FL.buildFlowRecord(c, { endAt: 9000, firstSeenAt: 4000, subLookup: () => null })
    eq(rec.startAt, 4000)
    eq(rec.durationMs, 5000)
    eq(rec.nodeName, 'DIRECT')
    eq(rec.outbound, 'DIRECT')
    eq(rec.subId, '')
    eq(rec.host, '1.1.1.1')
    eq(rec.process, '/usr/bin/curl')
  })
  await test('normalizeFlowConfig 收敛非法值', () => {
    eq(FL.normalizeFlowConfig(undefined), { enabled: true, retentionDays: 30 })
    eq(FL.normalizeFlowConfig({ enabled: false, retentionDays: 7 }), { enabled: false, retentionDays: 7 })
    eq(FL.normalizeFlowConfig({ enabled: 'x', retentionDays: 9999 }).retentionDays, 365)
    eq(FL.normalizeFlowConfig({ retentionDays: 0 }).retentionDays, 30)
  })

  console.log('\n== C. FlowLedger：按天分片 JSONL 持久化 / 去重 / 保留窗口 / 重启可读 ==')
  await test('写入按 endAt 本地日期分片，重启后仍在，重复 id 幂等', () => {
    const dir = path.join(tmp, 'ledger1')
    const now = Date.now()
    const l = new FL.FlowLedger(dir, { retentionDays: 30 })
    const r1 = mkRecord({ id: 'd1', endAt: now, startAt: now - 1000 })
    const r2 = mkRecord({ id: 'd2', endAt: now - 86400000, startAt: now - 86400000 - 500 })
    ok(l.record(r1) === true, '首次写入成功')
    ok(l.record(r1) === false, '重复 id 应跳过')
    ok(l.record(r2) === true, '第二天写入成功')
    const day1 = FL.localDayKey(now)
    const day2 = FL.localDayKey(now - 86400000)
    ok(fs.existsSync(path.join(dir, day1 + '.jsonl')), '今天分片文件存在')
    ok(fs.existsSync(path.join(dir, day2 + '.jsonl')), '昨天分片文件存在')
    const line = fs.readFileSync(path.join(dir, day1 + '.jsonl'), 'utf-8').trim()
    eq(JSON.parse(line).id, 'd1')

    const reloaded = new FL.FlowLedger(dir, { retentionDays: 30 })
    const q = reloaded.query({ limit: 10 })
    eq(q.total, 2)
    eq(q.matched, 2)
    eq(q.records.map((x) => x.id), ['d1', 'd2'])
    eq(q.summary.connections, 2)
    eq(q.summary.up, 20)
    eq(q.summary.down, 180)
  })
  await test('坏行跳过不崩；保留窗口 prune 删除过期分片但保留窗口内', () => {
    const dir = path.join(tmp, 'ledger2')
    const now = Date.now()
    const l = new FL.FlowLedger(dir, { retentionDays: 30 })
    l.record(mkRecord({ id: 'keep', endAt: now, startAt: now - 10 }))
    const oldDay = FL.localDayKey(now - 40 * 86400000)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, oldDay + '.jsonl'), JSON.stringify(mkRecord({ id: 'old', endAt: now - 40 * 86400000, startAt: now - 40 * 86400000 })) + '\nnot-json\n', 'utf-8')
    const l2 = new FL.FlowLedger(dir, { retentionDays: 30 })
    const removed = l2.prune(now)
    eq(removed, 1)
    ok(!fs.existsSync(path.join(dir, oldDay + '.jsonl')), '过期分片应被删除')
    eq(l2.query({ limit: 10 }).total, 1)
    eq(l2.stats(now).records, 1)
  })
  await test('stats / clear', () => {
    const dir = path.join(tmp, 'ledger3')
    const now = Date.now()
    const l = new FL.FlowLedger(dir, { retentionDays: 30 })
    l.record(mkRecord({ id: 's1', endAt: now, up: 1000, down: 2000 }))
    l.record(mkRecord({ id: 's2', endAt: now - 3600000, up: 500, down: 500 }))
    const st = l.stats(now)
    eq(st.records, 2)
    ok(st.days >= 1 && st.days <= 2, 'days')
    ok(st.bytes > 0, 'bytes > 0')
    eq(st.up, 1500)
    eq(st.down, 2500)
    l.clear()
    eq(l.query({ limit: 10 }).total, 0)
    eq(l.stats(now).records, 0)
  })

  console.log('\n== D. 聚合（域名 / 规则 / 订阅 / 节点 / 进程）与筛选 ==')
  const aggRecs = [
    mkRecord({ id: 'a1', host: 'a.com', up: 10, down: 90, endAt: 1000 }),
    mkRecord({ id: 'a2', host: 'A.com', up: 20, down: 80, endAt: 2000 }),
    mkRecord({ id: 'b1', host: 'b.com', up: 5, down: 25, rule: 'RuleSet', rulePayload: 'ads', nodeName: 'DIRECT', subId: '', subName: '', process: 'curl', outbound: 'DIRECT', endAt: 3000 }),
    mkRecord({ id: 'c1', host: 'c.com', up: 0, down: 30, rule: 'GeoSite', rulePayload: 'cn', nodeName: '节点 B', subId: 'sub-b', subName: '机场 B', process: '', endAt: 4000 })
  ]
  await test('aggregateRecords 五种维度：排序、占比合计约 100、分组正确', () => {
    const dom = FL.aggregateRecords(aggRecs, 'domain')
    eq(dom.map((r) => r.key), ['a.com', 'b.com', 'c.com'])
    eq(dom[0].total, 200)
    eq(dom[0].connections, 2)
    eq(dom[0].share, 76.9)
    eq(dom.reduce((n, r) => n + r.total, 0), 260)
    const byRule = FL.aggregateRecords(aggRecs, 'rule')
    eq(byRule[0].key, 'DomainSuffix a.com')
    ok(byRule.some((r) => r.key === 'GeoSite cn'))
    ok(byRule.some((r) => r.key === 'RuleSet ads'))
    const bySub = FL.aggregateRecords(aggRecs, 'sub')
    eq(bySub[0].key, '机场 A')
    ok(bySub.length === 3 && bySub.some((r) => r.key === '机场 B') && bySub.some((r) => r.key === '(未归属订阅)'), 'sub 分组')
    const byNode = FL.aggregateRecords(aggRecs, 'node')
    eq(byNode[0].key, '节点 A')
    ok(byNode.length === 3 && byNode.some((r) => r.key === '节点 B') && byNode.some((r) => r.key === 'DIRECT'), 'node 分组')
    const byProc = FL.aggregateRecords(aggRecs, 'process')
    eq(byProc[0].key, 'Safari')
    eq(byProc[0].total, 200)
    ok(byProc.some((r) => r.key === '(未知进程)'))
  })
  await test('query 支持 since/until/host/node/process/limit/offset 与 summary', () => {
    const q1 = FL.queryRecords(aggRecs, { host: 'A.C', limit: 10 })
    eq(q1.matched, 2)
    eq(q1.total, 4)
    eq(q1.summary.connections, 2)
    eq(q1.summary.down, 170)
    const q2 = FL.queryRecords(aggRecs, { node: '节点 B' })
    eq(q2.matched, 1)
    const q3 = FL.queryRecords(aggRecs, { process: 'curl' })
    eq(q3.matched, 1)
    const q4 = FL.queryRecords(aggRecs, { since: 2000, until: 3000 })
    eq(q4.records.map((r) => r.id), ['b1', 'a2'])
    const q5 = FL.queryRecords(aggRecs, { limit: 2, offset: 1 })
    eq(q5.records.map((r) => r.id), ['b1', 'a2'])
  })

  console.log('\n== E. 导出 CSV / JSON ==')
  await test('CSV：BOM + 表头齐全 + 逗号/引号/换行正确转义', () => {
    const rows = [
      mkRecord({ id: 'x1', host: 'a.com', chains: ['节点 A', 'PROXY'], endAt: 1700000000000 }),
      mkRecord({ id: 'x2', host: 'weird,host"x', rulePayload: 'a,b', process: 'line\nbreak', endAt: 1700000001000 })
    ]
    const csv = FL.toCsv(rows)
    ok(csv.charCodeAt(0) === 0xFEFF, '应以 UTF-8 BOM 开头（Excel 中文可读）')
    const lines = csv.slice(1).split(/\r?\n/)
    eq(lines[0], 'id,host,ip,port,network,startAt,endAt,durationMs,up,down,rule,rulePayload,chains,subId,subName,nodeName,process,outbound')
    ok(lines[1].startsWith('x1,a.com,'), '第一行数据正确')
    ok(lines[1].includes('节点 A → PROXY'), 'chains 连接可读')
    ok(lines[1].includes(new Date(1700000000000).toISOString()), 'startAt 输出 ISO 时间')
    ok(csv.includes('"weird,host""x"'), '逗号+引号转义')
    ok(csv.includes('"a,b"'), '逗号字段加引号')
    ok(csv.includes('"line\nbreak"'), '换行字段加引号')
    eq(FL.toCsv(rows, { bom: false }) === csv.slice(1), true)
  })
  await test('JSON 导出可解析，字段完整', () => {
    const rows = [mkRecord({ id: 'j1' }), mkRecord({ id: 'j2' })]
    const parsed = JSON.parse(FL.toJson(rows))
    eq(parsed.count, 2)
    eq(parsed.records.length, 2)
    eq(parsed.records[0].id, 'j1')
    ok(typeof parsed.exportedAt === 'number')
  })

  console.log('\n== F. 规则体检 2.0：类型归一 + 流量归因 + 建议 ==')
  await test('normalizeRuleType 兼容 mihomo 驼峰类型名', () => {
    eq(RA.normalizeRuleType('DomainSuffix'), 'DOMAIN-SUFFIX')
    eq(RA.normalizeRuleType('IPCIDR'), 'IP-CIDR')
    eq(RA.normalizeRuleType('GeoSite'), 'GEOSITE')
    eq(RA.normalizeRuleType('DST-PORT'), 'DST-PORT')
    eq(RA.normalizeRuleType('Match'), 'MATCH')
    eq(RA.normalizeRuleType('RuleSet'), 'RULE-SET')
  })
  await test('类归属识别驼峰（DomainSuffix 应归入 domain 而非 other）', () => {
    eq(RA.classifyRuleType('DomainSuffix'), 'domain')
    eq(RA.classifyRuleType('IPCIDR'), 'ip')
    eq(RA.classifyRuleType('Match'), 'final')
  })
  const raRules = [
    { type: 'DomainSuffix', payload: 'example.com', proxy: 'PROXY', extra: { hitCount: 10, hitAt: '2026-12-26T10:00:00.000Z', missCount: 99 } },
    { type: 'DOMAIN', payload: 'api.example.com', proxy: 'DIRECT', extra: { hitCount: 0, hitAt: '1970-01-01T08:00:00+08:00', missCount: 20 } },
    { type: 'DOMAIN-SUFFIX', payload: 'dead.example', proxy: 'DIRECT', extra: { hitCount: 0, hitAt: '1970-01-01T08:00:00+08:00', missCount: 10 } },
    { type: 'DST-PORT', payload: '8080', proxy: 'DIRECT' },
    { type: 'GEOIP', payload: 'CN', proxy: 'DIRECT' },
    { type: 'MATCH', payload: '', proxy: 'PROXY' },
    { type: 'DOMAIN-SUFFIX', payload: 'm1.example', proxy: 'PROXY', extra: { hitCount: 0, missCount: 5 } },
    { type: 'DOMAIN-SUFFIX', payload: 'm2.example', proxy: 'PROXY', extra: { hitCount: 0, missCount: 5 } }
  ]
  const raFlows = [
    { rule: 'DomainSuffix', rulePayload: 'example.com', host: 'api.example.com', up: 100, down: 900, endAt: 1000 },
    { rule: 'DomainSuffix', rulePayload: 'example.com', host: 'www.example.com', up: 50, down: 450, endAt: 2000 },
    { rule: 'DST-PORT', rulePayload: '8080', host: 'x.test', up: 10, down: 90, endAt: 3000 },
    { rule: 'GeoSite', rulePayload: 'cn', host: 'c.cn', up: 1, down: 9, endAt: 4000 }
  ]
  await test('attributeRules 每条规则给出命中次数/上下行/最近命中/内核 hitCount', () => {
    const res = RA.attributeRules(raRules, raFlows)
    eq(res.entries.length, 8)
    const e0 = res.entries[0]
    eq(e0.type, 'DOMAIN-SUFFIX', '类型应归一输出')
    eq(e0.hits, 2)
    eq(e0.up, 150)
    eq(e0.down, 1350)
    eq(e0.bytes, 1500)
    eq(e0.lastHitAt, 2000)
    eq(e0.kernelHits, 10)
    ok(e0.share > 90 && e0.share < 100, 'share 应为占比')
    eq(res.entries[1].hits, 0)
    eq(res.entries[3].hits, 1)
    eq(res.summary.records, 4)
    eq(res.summary.matched, 3)
    eq(res.summary.unmatched, 1)
    eq(res.summary.bytes, 1610)
  })
  await test('流量建议：0 命中可删 / 顺序可疑 / 可合并 / 受保护规则只读', () => {
    const res = RA.attributeRules(raRules, raFlows)
    const sug = res.flowSuggestions
    const del = sug.find((s) => s.index === 2)
    ok(del && del.action === 'delete', 'dead.example 应给出可删建议')
    ok(/0 命中/.test(del.reason), '原因写明 0 命中: ' + del.reason)
    eq(del.kernelHits, 0)
    eq(del.bytes, 0)
    const order = sug.find((s) => s.index === 1 && s.action === 'order')
    ok(order, 'api.example.com 应给出顺序可疑建议')
    ok(/前序/.test(order.reason), '顺序可疑原因: ' + order.reason)
    ok(/api\.example\.com/.test(order.reason), '应带上被接管的域名')
    ok(!sug.some((s) => s.index === 1 && s.action === 'delete'), '顺序可疑的不应同时给删除')
    ok(sug.some((s) => s.index === 7 && s.action === 'merge'), '相邻同策略 0 命中应给可合并')
    ok(!sug.some((s) => s.index === 4), 'GEOIP 受保护不参与')
    ok(!sug.some((s) => s.index === 5), 'MATCH 兜底不参与')
  })
  await test('无流量样本时保守：不把规则标成高危删除', () => {
    const res = RA.attributeRules(raRules.slice(0, 3), [])
    eq(res.entries.length, 3)
    ok(res.flowSuggestions.every((s) => s.action !== 'delete' || s.confidence === 'low'), '无样本时删除建议只能低置信')
  })
  await test('applyRuleAuditActions：仅从自定义规则里删除匹配项，保护 MATCH/FINAL', () => {
    const custom = ['DOMAIN-SUFFIX,dead.example,DIRECT', 'DOMAIN,keep.example,PROXY', 'MATCH,PROXY', 'dst-port,8080,direct']
    const r1 = RA.applyRuleAuditActions(custom, [{ type: 'DomainSuffix', payload: 'dead.example', proxy: 'DIRECT' }])
    eq(r1.removed, ['DOMAIN-SUFFIX,dead.example,DIRECT'])
    eq(r1.rules, ['DOMAIN,keep.example,PROXY', 'MATCH,PROXY', 'dst-port,8080,direct'])
    const r2 = RA.applyRuleAuditActions(custom, [{ type: 'DST-PORT', payload: '8080', proxy: 'DIRECT' }])
    eq(r2.removed, ['dst-port,8080,direct'])
    const r3 = RA.applyRuleAuditActions(custom, [{ type: 'MATCH', payload: '', proxy: 'PROXY' }])
    eq(r3.removed, [])
    eq(r3.rules, custom)
    const r4 = RA.applyRuleAuditActions(custom, [{ type: 'DOMAIN-SUFFIX', payload: 'not-exist.example', proxy: 'DIRECT' }])
    eq(r4.removed, [])
    eq(r4.rules, custom)
  })

  console.log('\n== G. 审计日志（写操作留痕）==')
  await test('appendAudit / readAudit 追加 JSONL、倒序读取、坏行跳过', () => {
    const dir = path.join(tmp, 'audit')
    AL.appendAudit(dir, { ts: 1000, action: 'rule-audit-apply', detail: '删除 1 条规则', removed: ['DOMAIN-SUFFIX,dead.example,DIRECT'], snapshotId: 'snap-1' })
    AL.appendAudit(dir, { ts: 2000, action: 'rule-audit-rollback', detail: '回滚快照', snapshotId: 'snap-1' })
    fs.appendFileSync(path.join(dir, 'audit-log.jsonl'), 'broken-line\n')
    const list = AL.readAudit(dir, 10)
    eq(list.length, 2)
    eq(list[0].ts, 2000)
    eq(list[1].action, 'rule-audit-apply')
    eq(list[1].removed, ['DOMAIN-SUFFIX,dead.example,DIRECT'])
    eq(AL.readAudit(dir, 1).length, 1)
    ok(typeof list[0].id === 'string' && list[0].id.length > 0, '审计条目应有 id')
  })

  console.log('\n== H. 控制通道 / MCP / IPC / UI 接线 ==')
  await test('parseControlRequest 识别 /flow/query、/rules/attribution、/rules/apply', () => {
    const f = CS.parseControlRequest('GET', '/flow/query?since=1000&groupBy=process&host=a.com&limit=5')
    eq(f.action, 'flow')
    eq(f.params.groupBy, 'process')
    eq(f.params.host, 'a.com')
    eq(f.params.limit, '5')
    eq(CS.parseControlRequest('GET', '/rules/attribution?days=7').action, 'rule-attribution')
    eq(CS.parseControlRequest('GET', '/audit/log?limit=5').action, 'audit-log')
    const ap = CS.parseControlRequest('POST', '/rules/apply', JSON.stringify({ indexes: [2] }))
    eq(ap.action, 'rule-apply')
    eq(ap.params.indexes, '[2]')
  })
  await test('handleControlRequest 新路由调用 deps 并兜底 501', async () => {
    const deps = {
      getStatus: () => ({}), on: () => ({ ok: true }), off: () => ({ ok: true }), setMode: () => ({ ok: true }), selectNode: () => ({ ok: true }),
      flowQuery: (q) => ({ ok: true, echo: q }),
      ruleAttribution: (q) => ({ ok: true, echo: q }),
      ruleApply: (p) => ({ ok: true, echo: p }),
      auditLog: (q) => ({ ok: true, echo: q })
    }
    const r1 = await CS.handleControlRequest(CS.parseControlRequest('GET', '/flow/query?groupBy=node&since=1'), deps)
    eq(r1.status, 200)
    eq(r1.body.echo.groupBy, 'node')
    const r2 = await CS.handleControlRequest(CS.parseControlRequest('POST', '/rules/apply', JSON.stringify({ indexes: [1] })), deps)
    eq(r2.status, 200)
    eq(r2.body.echo.indexes, '[1]')
    eq((await CS.handleControlRequest(CS.parseControlRequest('GET', '/flow/query'), { getStatus: () => ({}), on: () => ({}), off: () => ({}), setMode: () => ({}), selectNode: () => ({}) })).status, 501)
    eq((await CS.handleControlRequest(CS.parseControlRequest('POST', '/rules/apply', '{}'), { getStatus: () => ({}), on: () => ({}), off: () => ({}), setMode: () => ({}), selectNode: () => ({}) })).status, 501)
  })
  await test('源码接线：streams / index IPC / preload / env / App / DataView / agent-bridge / MCP 脚本', () => {
    const streams = read('src/main/streams.ts')
    ok(streams.includes('FlowTracker') && streams.includes('flowTracker.ingest(') && streams.includes('flowTracker.flush('), 'streams.ts 未接入 FlowTracker')
    ok(streams.includes('buildFlowRecord(') && streams.includes('getFlowLedger()'), 'streams.ts 未写入账本')
    const idx = read('src/main/index.ts')
    for (const ch of ['flow:query', 'flow:aggregate', 'flow:export', 'flow:status', 'flow:clear', 'rules:auditApply']) ok(idx.includes(`'${ch}'`), 'index.ts 缺 IPC ' + ch)
    ok(idx.includes('configureFlowLedger') && idx.includes('normalizeFlowConfig'), 'index.ts 未配置 FlowLedger')
    ok(idx.includes('recordAudit') || idx.includes('appendAudit'), 'index.ts 写操作未记审计日志')
    const pre = read('src/preload/index.ts')
    for (const fn of ['flowQuery', 'flowAggregate', 'flowExport', 'flowStatus', 'flowClear', 'rulesAuditApply', 'auditLog']) ok(pre.includes(fn + ':'), 'preload 缺 ' + fn)
    const env = read('src/renderer/src/env.d.ts')
    for (const fn of ['flowQuery', 'flowAggregate', 'flowExport', 'flowStatus', 'flowClear', 'rulesAuditApply', 'auditLog']) ok(env.includes(fn), 'env.d.ts 缺 ' + fn)
    const app = read('src/renderer/src/App.vue')
    ok(app.includes("import('./views/FlowLedgerView.vue')") && app.includes("S.page === 'flow'"), 'App.vue 未接入 FlowLedgerView')
    ok(app.includes("id: 'flow'"), '导航缺流量账本入口')
    const data = read('src/renderer/src/views/DataView.vue')
    ok(data.includes("go('flow')"), 'DataView 缺流量账本入口')
    const insights = read('src/renderer/src/views/InsightsView.vue')
    ok(insights.includes('rulesAuditApply') && insights.includes('flowSuggestions') && insights.includes('snapshotRollback'), 'InsightsView 未接入规则归因/应用/回滚')
    const bridge = read('src/main/agent-bridge.ts')
    ok(bridge.includes("name: 'imrocket_flow_query'") && bridge.includes("name: 'imrocket_rule_attribution'") && bridge.includes("name: 'imrocket_audit_log'"), 'agent-bridge 工具目录缺新工具')
    const mcp = read('resources/bin/imrocket-mcp.cjs')
    ok(mcp.includes("name: 'imrocket_flow_query'") && mcp.includes("name: 'imrocket_rule_attribution'") && mcp.includes("name: 'imrocket_audit_log'"), 'MCP 脚本缺新工具')
    const store = read('src/main/store.ts')
    ok(store.includes('flowLedger'), 'store.ts 缺 flowLedger 设置')
  })
  await test('flow-ledger 模块保持纯 Node（不 import electron 编译期依赖）', () => {
    const src = read('src/main/flow-ledger.ts')
    ok(!/^import .*from 'electron'/m.test(src), 'flow-ledger 顶层不应 import electron（便于纯逻辑单测）')
    ok(src.includes("require('electron')"), '单例内应惰性 require electron')
  })

  console.log(`\nPASS=${pass} FAIL=${fail}`)
  if (fail) console.log('FAILURES:\n' + failures.map((f) => '  - ' + f).join('\n'))
  process.exit(fail ? 1 : 0)
})()