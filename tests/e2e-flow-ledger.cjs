#!/usr/bin/env node
/**
 * iMrocket 流量账本 / 规则体检 2.0 / 审计日志 真机 E2E（Playwright _electron，隔离实例）
 *
 * 安全保证：
 *   - 独立临时 user-data-dir + 动态空闲 mixedPort / controllerPort，不读写真实用户数据、不碰系统代理（sysProxyOn=false）
 *   - 真 mihomo 内核：经 mixedPort 发真实 HTTP 请求，走自定义规则 DOMAIN-SUFFIX → DIRECT → 本机 127.0.0.1 测试服务器
 * 覆盖：
 *   1) 账本对齐：/connections 累计字节 vs 账本记录 <1%；按天 JSONL 落盘；域名/规则/订阅/节点/进程聚合
 *   2) 规则体检 2.0：账本归因 + 0 命中可删 / 顺序可疑 / 可合并建议；应用清理 → settings 变更 + 快照 + 审计；回滚恢复
 *   3) MCP 新工具：imrocket_flow_query / imrocket_rule_attribution / imrocket_audit_log 直读本机数据与控制器
 *   4) 导出 CSV(带 BOM)/JSON；重启后账本仍在；UI 数据页 → 流量账本可打开看到聚合与明细；清空归零
 *
 * 前置：先跑 `npm run build` 生成 out/ 与 resources/bin。
 */
'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const net = require('node:net')
const { spawn } = require('node:child_process')
const { _electron: electron } = require('playwright-core')

const ROOT = path.resolve(__dirname, '..')
const MCP = path.join(ROOT, 'resources', 'bin', 'imrocket-mcp.cjs')
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version

let pass = 0, fail = 0
const failures = []
function ok(cond, msg, detail) {
  if (cond) { pass++; console.log('  ok   ' + msg + (detail ? ' — ' + detail : '')) }
  else { fail++; failures.push(msg); console.log('  FAIL ' + msg + (detail ? ' — ' + detail : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, timeout = 10000, step = 120) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v } catch { /* retry */ }
    await sleep(step)
  }
  return false
}
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)) })
  })
}

/** 直连控制器（不走系统代理）：带 Bearer secret 的 JSON GET */
function ctrlGet(port, secret, apiPath, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: apiPath, method: 'GET', headers: { Authorization: 'Bearer ' + secret, Connection: 'close' } }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(Buffer.from(c)))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch { /* ignore */ }
        resolve({ status: res.statusCode || 0, json, text })
      })
    })
    req.on('error', (e) => resolve({ status: 0, json: null, text: String((e && e.message) || e) }))
    req.setTimeout(timeoutMs, () => { try { req.destroy(new Error('timeout')) } catch { /* ignore */ } })
    req.end()
  })
}

/** 通过 mihomo mixedPort 发真实 HTTP 请求（绝对 URI 形式，走代理语义） */
function requestViaProxy(proxyPort, targetHost, targetPort, method, reqBody) {
  return new Promise((resolve) => {
    const headers = { Host: targetHost + ':' + targetPort, Connection: 'close' }
    if (reqBody) { headers['Content-Length'] = Buffer.byteLength(reqBody); headers['Content-Type'] = 'application/octet-stream' }
    const req = http.request({
      host: '127.0.0.1', port: proxyPort, method,
      path: 'http://' + targetHost + ':' + targetPort + '/big',
      headers
    }, (res) => {
      let n = 0
      res.on('data', (c) => { n += c.length })
      res.on('end', () => resolve({ status: res.statusCode || 0, bytes: n }))
    })
    req.on('error', (e) => resolve({ status: 0, bytes: 0, error: String((e && e.message) || e) }))
    req.setTimeout(15000, () => { try { req.destroy(new Error('timeout')) } catch { /* ignore */ } })
    if (reqBody) req.write(reqBody)
    req.end()
  })
}

/** 最小 MCP stdio 客户端（行分隔 JSON-RPC） */
function spawnMcp(env) {
  const cp = spawn(process.execPath, [MCP], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
  let buf = ''
  const waiters = new Map()
  cp.stdout.setEncoding('utf8')
  cp.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (!line) continue
      let msg = null
      try { msg = JSON.parse(line) } catch { continue }
      if (msg && msg.id !== undefined && waiters.has(msg.id)) { const w = waiters.get(msg.id); waiters.delete(msg.id); w(msg) }
    }
  })
  let seq = 1
  const nextId = () => ++seq
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = nextId()
    const t = setTimeout(() => { waiters.delete(id); reject(new Error('MCP timeout: ' + method)) }, 20000)
    waiters.set(id, (m) => { clearTimeout(t); resolve(m) })
    cp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n')
  })
  const notify = (method, params) => { cp.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params: params || {} }) + '\n') }
  const close = () => { try { cp.kill() } catch { /* ignore */ } }
  return { call, notify, close }
}
function mcpJson(resp) {
  try {
    const content = resp && resp.result && resp.result.content
    if (Array.isArray(content) && content[0] && typeof content[0].text === 'string') return JSON.parse(content[0].text)
  } catch { /* ignore */ }
  return null
}

async function launchApp(userData) {
  const app = await electron.launch({
    args: [ROOT, '--user-data-dir=' + userData, '--disable-gpu'],
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'production', IMROCKET_E2E: '1' },
    timeout: 30000
  })
  const win = await app.firstWindow({ timeout: 45000 })
  await win.waitForLoadState('domcontentloaded')
  return { app, win }
}

;(async () => {
  if (!fs.existsSync(path.join(ROOT, 'out', 'main', 'index.js'))) {
    console.error('先运行 npm run build 生成 out/')
    process.exit(2)
  }
  const mixedPort = await freePort()
  const controllerPort = await freePort()
  const targetPort = await freePort()
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-e2e210-'))
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    mixedPort, controllerPort, sysProxyOn: false, wideLayout: false, lang: 'zh',
    autoUpdateMin: 0, autoStart: false, notify: false, overwriteExisting: false
  }, null, 2))

  // 本机「大文件」测试服务器：收到请求后把响应体写完，但保持连接不结束，等 E2E 确认 /connections 已记满字节后再放行关闭
  const TARGET_BODY = 262144
  const CHUNK = 65536
  let releaseCurrent = null
  const targetSrv = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(Buffer.from(c)))
    req.on('end', () => {
      // chunked（不带 Content-Length）：mihomo 读满字节后仍会等结束块，连接在放行前一直保持活动，/connections 才看得到实时计数
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Transfer-Encoding': 'chunked' })
      let sent = 0
      const timer = setInterval(() => {
        if (sent >= TARGET_BODY) { clearInterval(timer); return }
        try { res.write(Buffer.alloc(CHUNK, 0x61)); sent += CHUNK } catch { clearInterval(timer) }
      }, 250)
      const mine = { reqBytes: Buffer.concat(chunks).length, ended: false }
      releaseCurrent = () => { if (!mine.ended) { mine.ended = true; try { res.end() } catch { /* ignore */ } } }
      // 安全兜底：20s 内没人放行也自动结束
      setTimeout(() => { clearInterval(timer); if (releaseCurrent) { try { releaseCurrent() } catch { /* ignore */ } } }, 20000)
    })
  })
  await new Promise((r) => targetSrv.listen(targetPort, '127.0.0.1', r))

  let appRef = null
  let winRef = null
  try {
    let { app, win } = await launchApp(userData)
    appRef = app; winRef = win

    // ---------- 0. 内核启动 + 默认设置 ----------
    ok(await waitFor(async () => !!(await win.evaluate(() => window.api.coreStatus())).running, 15000), '隔离实例内核启动（端口 ' + mixedPort + '/' + controllerPort + '）')
    const secretFile = path.join(userData, 'controller.secret')
    ok(await waitFor(() => fs.existsSync(secretFile), 5000), 'controller.secret 已生成')
    const secret = fs.readFileSync(secretFile, 'utf-8').trim()
    const settings0 = await win.evaluate(() => window.api.getSettings())
    ok(settings0.flowLedger && settings0.flowLedger.enabled === true && settings0.flowLedger.retentionDays === 30, '默认设置 flowLedger = { enabled: true, retentionDays: 30 }', JSON.stringify(settings0.flowLedger))
    const st0 = await win.evaluate(() => window.api.flowStatus())
    ok(st0 && st0.ok && st0.enabled === true && st0.records === 0 && String(st0.dir).endsWith('flow-ledger'), 'flowStatus 初始为空且目录指向 userData/flow-ledger', JSON.stringify({ dir: st0.dir, records: st0.records }))

    // ---------- 1. 配置 hosts + 自定义规则（含 1 条会命中的 + 顺序可疑 + 可删 + 可合并） ----------
    const RULES = [
      'DOMAIN-SUFFIX,flowtest.example,DIRECT',
      'DOMAIN,flowtest.example,REJECT',
      'DOMAIN-SUFFIX,zero-a.example,DIRECT',
      'DOMAIN-SUFFIX,zero-b.example,DIRECT'
    ]
    const hs = await win.evaluate(() => window.api.hostsSet(['flowtest.example = 127.0.0.1']))
    ok(hs && hs.ok && hs.count === 1, 'hostsSet flowtest.example = 127.0.0.1', JSON.stringify(hs))
    const setR = await win.evaluate((rules) => window.api.setCustomRules(rules), RULES)
    ok(setR && setR.ok !== false, 'setCustomRules 写入 4 条自定义规则', JSON.stringify(setR))
    const rulesLoaded = await waitFor(async () => {
      const r = await ctrlGet(controllerPort, secret, '/rules')
      const list = (r.json && r.json.rules) || []
      const hit = list.findIndex((x) => String(x.type) === 'DomainSuffix' && String(x.payload) === 'flowtest.example')
      return hit >= 0 ? list : false
    }, 12000, 250)
    ok(!!rulesLoaded, '内核 /rules 热载出自定义规则（DomainSuffix flowtest.example）')
    const idxSuffix = rulesLoaded ? rulesLoaded.findIndex((x) => String(x.type) === 'DomainSuffix' && String(x.payload) === 'flowtest.example') : -1
    const idxDomain = rulesLoaded ? rulesLoaded.findIndex((x) => String(x.type) === 'Domain' && String(x.payload) === 'flowtest.example') : -1
    const idxZeroA = rulesLoaded ? rulesLoaded.findIndex((x) => String(x.type) === 'DomainSuffix' && String(x.payload) === 'zero-a.example') : -1
    const idxZeroB = rulesLoaded ? rulesLoaded.findIndex((x) => String(x.type) === 'DomainSuffix' && String(x.payload) === 'zero-b.example') : -1
    ok(idxSuffix >= 0 && idxDomain > idxSuffix && idxZeroA > idxDomain && idxZeroB > idxZeroA, '规则顺序符合预期：' + [idxSuffix, idxDomain, idxZeroA, idxZeroB].join(','))

    // ---------- 2. 经 mixedPort 发真实流量，对账 /connections vs 账本 ----------
    const UP_BODY = Buffer.alloc(32768, 0x62)
    const reqP = requestViaProxy(mixedPort, 'flowtest.example', targetPort, 'POST', UP_BODY)
    // 等控制器 /connections 中出现该连接并字节稳定
    let observed = null
    let stable = 0
    let lastU = -1, lastD = -1
    const deadline = Date.now() + 12000
    while (Date.now() < deadline) {
      const cr = await ctrlGet(controllerPort, secret, '/connections')
      const conns = (cr.json && cr.json.connections) || []
      const c = conns.find((x) => x.metadata && String(x.metadata.host) === 'flowtest.example')
      if (c) {
        const u = Number(c.upload) || 0, d = Number(c.download) || 0
        if (u === lastU && d === lastD && u > 0 && d >= TARGET_BODY) stable++
        else stable = 0
        lastU = u; lastD = d
        observed = { id: String(c.id), upload: u, download: d, rule: String(c.rule || ''), rulePayload: String(c.rulePayload || ''), chains: Array.isArray(c.chains) ? c.chains.slice() : [] }
        // 稳定且 ≥2.4s 后放行，确保 streams 的 2s 采样帧已把最终字节记入内存
        if (stable >= 2 && Date.now() > deadline - 12000 + 2600) break
      }
      await sleep(200)
    }
    ok(!!observed, '/connections 中出现 flowtest.example 真实连接', observed ? JSON.stringify({ id: observed.id.slice(0, 8), upload: observed.upload, download: observed.download, rule: observed.rule, payload: observed.rulePayload, chains: observed.chains }) : '')
    ok(!!observed && observed.rule === 'IPCIDR' && observed.rulePayload === '127.0.0.0/8', '内核命中规则 IPCIDR/127.0.0.0/8（内置私网直连规则先于自定义规则）', observed ? observed.rule + '/' + observed.rulePayload : '')
    try { if (releaseCurrent) releaseCurrent() } catch { /* ignore */ }
    const resp = await reqP
    ok(resp.status === 200 && resp.bytes === TARGET_BODY, '经代理的 HTTP 响应完整返回 ' + TARGET_BODY + ' 字节', 'status=' + resp.status + ' bytes=' + resp.bytes)

    // 等账本落盘
    const rec = await waitFor(async () => {
      const q = await win.evaluate(() => window.api.flowQuery({ since: Date.now() - 10 * 60000, limit: 50 }))
      const list = (q && q.records) || []
      const hit = list.find((r) => r.host === 'flowtest.example')
      return hit || false
    }, 12000, 300)
    ok(!!rec, '连接结束后账本落一条 flowtest.example 记录', rec ? JSON.stringify({ id: String(rec.id).slice(0, 8), rule: rec.rule, payload: rec.rulePayload, up: rec.up, down: rec.down, chains: rec.chains, node: rec.nodeName, sub: rec.subName, proc: rec.process }) : '')
    if (rec && observed) {
      const diffUp = Math.abs(Number(rec.up) - observed.upload)
      const diffDown = Math.abs(Number(rec.down) - observed.download)
      const ratio = Math.max(diffUp / Math.max(1, observed.upload), diffDown / Math.max(1, observed.download))
      ok(ratio < 0.01, '账本 vs /connections 实测字节误差 <1%', `up ${rec.up}/${observed.upload} · down ${rec.down}/${observed.download} · maxDiff=${(ratio * 100).toFixed(3)}%`)
    } else {
      ok(false, '账本 vs /connections 实测字节误差 <1%', '缺 rec 或 observed')
    }
    ok(rec && String(rec.rule) === 'IPCIDR' && String(rec.rulePayload) === '127.0.0.0/8', '账本记录保留内核规则 IPCIDR/127.0.0.0/8', rec ? rec.rule + '/' + rec.rulePayload : '')
    ok(rec && Array.isArray(rec.chains) && rec.chains.includes('DIRECT'), '账本记录节点链含 DIRECT', rec ? JSON.stringify(rec.chains) : '')

    // 按天 JSONL 落盘 + 幂等 id
    const dayKey = (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) })()
    const ledgerFile = path.join(userData, 'flow-ledger', dayKey + '.jsonl')
    ok(fs.existsSync(ledgerFile), '按天分片文件落盘 flow-ledger/' + dayKey + '.jsonl')
    if (fs.existsSync(ledgerFile)) {
      const lines = fs.readFileSync(ledgerFile, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
      ok(lines.length === 1 && lines[0].host === 'flowtest.example' && typeof lines[0].id === 'string', 'JSONL 内容 1 条且字段完整', 'lines=' + lines.length)
    }

    // 聚合维度
    const aggDomain = await win.evaluate(() => window.api.flowAggregate({ by: 'domain' }))
    ok(aggDomain && aggDomain.ok && aggDomain.rows.length === 1 && aggDomain.rows[0].key === 'flowtest.example' && aggDomain.rows[0].share === 100, '聚合 domain：flowtest.example 占比 100%', JSON.stringify(aggDomain && aggDomain.rows && aggDomain.rows[0]))
    const aggRule = await win.evaluate(() => window.api.flowAggregate({ by: 'rule' }))
    ok(aggRule && aggRule.ok && aggRule.rows.length >= 1 && /127\.0\.0\.0\/8/.test(aggRule.rows[0].key), '聚合 rule：首行含命中规则 IPCIDR 127.0.0.0/8', JSON.stringify(aggRule && aggRule.rows && aggRule.rows.map((r) => r.key)))
    for (const by of ['sub', 'node', 'process']) {
      const a = await win.evaluate((b) => window.api.flowAggregate({ by: b }), by)
      ok(a && a.ok && Array.isArray(a.rows) && a.rows.length >= 1 && a.rows[0].connections >= 1, '聚合 ' + by + ' 有分组且连接数 ≥1', JSON.stringify(a && a.rows && a.rows[0]))
    }
    const qGroup = await win.evaluate(() => window.api.flowQuery({ groupBy: 'rule' }))
    ok(qGroup && qGroup.ok && qGroup.groupBy === 'rule' && Array.isArray(qGroup.rows) && qGroup.rows.length >= 1, 'flowQuery(groupBy=rule) 同时返回明细与聚合')

    // ---------- 3. 规则体检 2.0：归因 + 三类建议 ----------
    const audit1 = await win.evaluate(() => window.api.rulesAudit())
    ok(audit1 && audit1.ok && audit1.flowSummary && audit1.flowSummary.records >= 1 && audit1.flowSummary.matched >= 1, '体检返回账本归因摘要', audit1 ? JSON.stringify(audit1.flowSummary) : '')
    const sug = (audit1 && audit1.flowSuggestions) || []
    const findSug = (action, index) => sug.find((s) => s.action === action && s.index === index)
    ok(!!findSug('delete', idxZeroA), '建议：0 命中可删 → zero-a.example', JSON.stringify(findSug('delete', idxZeroA) || {}))
    ok(!!findSug('merge', idxZeroB), '建议：相邻同策略可合并 → zero-b.example', JSON.stringify(findSug('merge', idxZeroB) || {}))
    ok(!!findSug('order', idxDomain), '建议：顺序可疑 → DOMAIN flowtest.example（被前序 DOMAIN-SUFFIX 截走）', JSON.stringify(findSug('order', idxDomain) || {}))
    const idxIpDirect = (rulesLoaded || []).findIndex((x) => String(x.type) === 'IPCIDR' && String(x.payload) === '127.0.0.0/8')
    const attrEntry = ((audit1 && audit1.attribution && audit1.attribution.entries) || []).find((e) => e.index === idxIpDirect)
    ok(!!attrEntry && attrEntry.hits === 1 && attrEntry.bytes > 0 && attrEntry.proxy === 'DIRECT', '归因条目：实际命中的 IPCIDR 127.0.0.0/8 规则命中 1 次且有流量', JSON.stringify(attrEntry))
    const protectOk = ((audit1 && audit1.attribution && audit1.attribution.entries) || []).filter((e) => e.protected).every((e) => !sug.some((s) => s.index === e.index && s.action === 'delete'))
    ok(protectOk, '受保护规则（GEO/GEOSITE/RULE-SET/逻辑/MATCH）不出删除建议')

    // ---------- 4. 应用清理 → 快照 + 热载 + 审计 → 回滚 ----------
    const zeroADel = sug.find((s) => s.action === 'delete' && s.type === 'DOMAIN-SUFFIX' && s.payload === 'zero-a.example')
    const applyRes = await win.evaluate((indexes) => window.api.rulesAuditApply({ indexes }), zeroADel ? [zeroADel.index] : [])
    ok(applyRes && applyRes.ok && applyRes.removedCount === 1 && applyRes.removed[0] === 'DOMAIN-SUFFIX,zero-a.example,DIRECT' && !!applyRes.snapshotId, '应用删除建议：仅移除选中的 zero-a.example 并返回 snapshotId', JSON.stringify(applyRes))
    const stAfterApply = await win.evaluate(() => window.api.getSettings())
    ok(Array.isArray(stAfterApply.customRules) && stAfterApply.customRules.length === 3 && !stAfterApply.customRules.includes('DOMAIN-SUFFIX,zero-a.example,DIRECT') && stAfterApply.customRules.includes('DOMAIN-SUFFIX,zero-b.example,DIRECT'), 'settings.customRules 只剩 3 条（zero-b 保留）', JSON.stringify(stAfterApply.customRules))
    const rulesAfterApply = await waitFor(async () => {
      const r = await ctrlGet(controllerPort, secret, '/rules')
      const list = (r.json && r.json.rules) || []
      return list.some((x) => String(x.payload) === 'zero-a.example') ? false : list
    }, 12000, 250)
    ok(!!rulesAfterApply, '热载后内核 /rules 不再含 zero-a.example')
    const auditAfterApply = await win.evaluate(() => window.api.auditLog({ limit: 5 }))
    const topAudit = auditAfterApply && auditAfterApply.entries && auditAfterApply.entries[0]
    ok(!!topAudit && topAudit.action === 'rule-audit-apply' && topAudit.snapshotId === (applyRes && applyRes.snapshotId) && Array.isArray(topAudit.removed) && topAudit.removed.length === 1, 'audit-log.jsonl 记录 rule-audit-apply（含 snapshotId / removed）', JSON.stringify(topAudit))
    ok(fs.existsSync(path.join(userData, 'audit-log.jsonl')), 'audit-log.jsonl 落盘')
    ok(!!(applyRes && applyRes.snapshotId) && fs.existsSync(path.join(userData, 'config-snapshots', String(applyRes.snapshotId || '_'), 'settings.json')), '清理前快照已落盘 config-snapshots/<id>/settings.json')

    const rb = await win.evaluate((id) => window.api.snapshotRollback(id), (applyRes && applyRes.snapshotId) || '')
    ok(rb && rb.ok !== false, 'snapshotRollback 回滚成功', JSON.stringify({ ok: rb && rb.ok, restored: rb && rb.restored, restarted: rb && rb.restarted }))
    const stAfterRb = await win.evaluate(() => window.api.getSettings())
    ok(Array.isArray(stAfterRb.customRules) && stAfterRb.customRules.length === 4 && stAfterRb.customRules.includes('DOMAIN-SUFFIX,zero-a.example,DIRECT'), '回滚后 settings.customRules 恢复 4 条（zero-a 回来）', JSON.stringify(stAfterRb.customRules))
    await waitFor(async () => !!(await win.evaluate(() => window.api.coreStatus())).running, 12000)
    const rulesAfterRb = await waitFor(async () => {
      const r = await ctrlGet(controllerPort, secret, '/rules')
      const list = (r.json && r.json.rules) || []
      return list.some((x) => String(x.payload) === 'zero-a.example') ? list : false
    }, 12000, 250)
    ok(!!rulesAfterRb, '回滚后内核 /rules 重新出现 zero-a.example')
    const auditAfterRb = await win.evaluate(() => window.api.auditLog({ limit: 5 }))
    const topAudit2 = auditAfterRb && auditAfterRb.entries && auditAfterRb.entries[0]
    ok(!!topAudit2 && topAudit2.action === 'snapshot-rollback' && topAudit2.snapshotId === (applyRes && applyRes.snapshotId), 'audit-log 记录 snapshot-rollback', JSON.stringify(topAudit2 && { action: topAudit2.action, snapshotId: topAudit2.snapshotId }))

    // ---------- 5. 导出 CSV（带 BOM）/ JSON ----------
    const csvPath = path.join(userData, 'export-test.csv')
    const jsonPath = path.join(userData, 'export-test.json')
    const expCsv = await win.evaluate((p) => window.api.flowExport({ format: 'csv', targetPath: p }), csvPath)
    ok(expCsv && expCsv.ok && expCsv.count >= 1 && expCsv.path === csvPath && expCsv.format === 'csv', 'flowExport CSV 返回 ok/count/path', JSON.stringify(expCsv))
    if (fs.existsSync(csvPath)) {
      const raw = fs.readFileSync(csvPath)
      const text = raw.toString('utf8')
      ok(raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf, 'CSV 带 UTF-8 BOM（Excel 打开不乱码）')
      const lines = text.replace(/^\ufeff/, '').trim().split('\n')
      ok(lines.length >= 2 && /host/i.test(lines[0]) && text.includes('flowtest.example'), 'CSV 表头 + 数据行含 flowtest.example', lines[0].slice(0, 80))
    } else ok(false, 'CSV 文件已写入')
    const expJson = await win.evaluate((p) => window.api.flowExport({ format: 'json', targetPath: p }), jsonPath)
    ok(expJson && expJson.ok && expJson.format === 'json' && expJson.count >= 1, 'flowExport JSON 返回 ok/count', JSON.stringify(expJson))
    try {
      const obj = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'))
      ok(obj && typeof obj === 'object' && obj.count === obj.records.length && Array.isArray(obj.records) && obj.records.some((r) => r.host === 'flowtest.example'), 'JSON 导出含 exportedAt/count/records 且含 flowtest.example', JSON.stringify({ count: obj && obj.count, exportedAt: typeof (obj && obj.exportedAt) }))
    } catch (e) { ok(false, 'JSON 导出可解析', String(e)) }

    // ---------- 6. MCP 新工具直读本机账本 / 审计 / 控制器（不依赖控制 Socket 新路由） ----------
    const mcp = spawnMcp({ IMROCKET_USER_DATA: userData, IMROCKET_SOCKET: path.join(userData, 'imrocket-control.sock') })
    try {
      const init = await mcp.call('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'e2e210', version: '1' } })
      ok(init && init.result && init.result.serverInfo && init.result.serverInfo.version === PKG_VERSION, `MCP initialize 版本 ${PKG_VERSION}`)
      mcp.notify('notifications/initialized')
      const list = await mcp.call('tools/list', {})
      const names = ((list.result && list.result.tools) || []).map((t) => t.name)
      ok(names.length === 17 && names.includes('imrocket_flow_query') && names.includes('imrocket_rule_attribution') && names.includes('imrocket_audit_log') && names.includes('imrocket_policy') && names.includes('imrocket_import_source'), 'MCP tools/list 17 个且含账本/审计/策略/导入工具', names.length + ' 个')
      const fq = mcpJson(await mcp.call('tools/call', { name: 'imrocket_flow_query', arguments: { since: '24h', groupBy: 'domain', limit: 10 } }))
      ok(fq && fq.ok && fq.matched >= 1 && fq.summary && fq.summary.bytes > 0 && Array.isArray(fq.rows) && fq.rows[0].key === 'flowtest.example', 'MCP imrocket_flow_query 返回真实账本（域名聚合 flowtest.example）', JSON.stringify(fq && { total: fq.total, matched: fq.matched, bytes: fq.summary && fq.summary.bytes, rows: fq.rows && fq.rows.map((r) => r.key) }))
      const ra = mcpJson(await mcp.call('tools/call', { name: 'imrocket_rule_attribution', arguments: { days: 1 } }))
      ok(ra && ra.ok && ra.ruleCount >= 4 && ra.flowSuggestions && ra.flowSuggestions.some((s) => s.action === 'order') && ra.flowSuggestions.some((s) => s.action === 'merge') && ra.flowSuggestions.some((s) => s.action === 'delete'), 'MCP imrocket_rule_attribution 经真实控制器 /rules 归因出三类建议', JSON.stringify(ra && { ruleCount: ra.ruleCount, actions: (ra.flowSuggestions || []).map((s) => s.action) }))
      const al = mcpJson(await mcp.call('tools/call', { name: 'imrocket_audit_log', arguments: { limit: 5 } }))
      ok(al && al.ok && al.count >= 2 && al.entries[0].action === 'snapshot-rollback' && al.entries.some((e) => e.action === 'rule-audit-apply'), 'MCP imrocket_audit_log 读到真实审计（rule-audit-apply + snapshot-rollback）', JSON.stringify(al && al.entries.map((e) => e.action)))
    } finally { mcp.close() }

    // ---------- 7. UI：数据页 → 流量账本 ----------
    await win.locator('.tab[aria-label="数据"]').click()
    ok(await waitFor(async () => (await win.locator('[aria-label="流量账本"]').count()) >= 1, 8000), '数据页出现「流量账本」入口行')
    await win.locator('[aria-label="流量账本"]').first().click()
    const flowTextOk = await waitFor(async () => {
      const t = await win.locator('.screen').innerText()
      return /流量账本/.test(t) && /flowtest\.example/.test(t) ? t : false
    }, 8000)
    ok(!!flowTextOk, '流量账本页渲染聚合与 flowtest.example 明细', flowTextOk ? String(flowTextOk).replace(/\s+/g, ' ').slice(0, 120) : '')
    const legendText = flowTextOk ? String(flowTextOk) : ''
    ok(/域名|规则|订阅|节点|进程/.test(legendText) && /今天|7 天|30 天|全部/.test(legendText), '流量账本页含聚合维度与时间范围控件')
    ok((await win.locator('[aria-label="导出 CSV"], [aria-label="导出CSV"], [aria-label="导出"]').count()) >= 1, '流量账本页含导出按钮')

    // ---------- 8. 关掉重开：账本仍在（持久化） ----------
    await app.close(); appRef = null; winRef = null
    const relaunch = await launchApp(userData)
    app = relaunch.app; win = relaunch.win; appRef = app; winRef = win
    ok(await waitFor(async () => !!(await win.evaluate(() => window.api.coreStatus())).running, 15000), '重启后隔离实例内核再次启动')
    const q2 = await waitFor(async () => {
      const r = await win.evaluate(() => window.api.flowQuery({ limit: 20 }))
      return r && r.records && r.records.some((x) => x.host === 'flowtest.example') ? r : false
    }, 8000)
    ok(!!q2, '重启后账本记录仍在（flowQuery 仍能查到 flowtest.example）')
    const st2 = await win.evaluate(() => window.api.flowStatus())
    ok(st2 && st2.records >= 1 && st2.bytes > 0, '重启后 flowStatus 统计仍 >0', JSON.stringify({ records: st2.records, bytes: st2.bytes }))

    // 清空账本归零
    const clr = await win.evaluate(() => window.api.flowClear())
    ok(clr && clr.ok, 'flowClear 清空账本')
    const st3 = await win.evaluate(() => window.api.flowStatus())
    ok(st3 && st3.records === 0, '清空后 flowStatus.records = 0', JSON.stringify({ records: st3.records }))

    console.log(`PASS=${pass} FAIL=${fail}`)
    if (fail) {
      console.log('失败项：\n - ' + failures.join('\n - '))
      process.exitCode = 1
    }
  } catch (e) {
    console.error('E2E 异常：', (e && e.stack) || e)
    process.exitCode = 1
  } finally {
    try { if (appRef) await appRef.close() } catch { /* ignore */ }
    try { if (targetSrv && targetSrv.closeAllConnections) targetSrv.closeAllConnections() } catch { /* ignore */ }
    try { targetSrv.close() } catch { /* ignore */ }
    try { fs.rmSync(userData, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})()