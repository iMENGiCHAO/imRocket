#!/usr/bin/env node
/* iMrocket 本地 MCP（Model Context Protocol）控制接口
 * stdio JSON-RPC 2.0：initialize / tools / resources / prompts / ping（MCP 2025-03-26）
 * 通过本机 Unix Socket（默认 ~/Library/Application Support/iMrocket/imrocket-control.sock）控制主应用，不开放 TCP。
 * 用法：ELECTRON_RUN_AS_NODE=1 /Applications/iMrocket.app/Contents/MacOS/iMrocket .../imrocket-mcp.cjs
 *     或直接 ./imrocket-mcp（随包脚本会自动定位 Electron / node）
 */
'use strict'

const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')
const { spawn } = require('node:child_process')

const VERSION = '2.0.1'
const PROTOCOL_VERSION = '2025-03-26'
const SUPPORTED_PROTOCOLS = ['2025-03-26', '2024-11-05']
const SOCKET = process.env.IMROCKET_SOCKET || path.join(os.homedir(), 'Library', 'Application Support', 'iMrocket', 'imrocket-control.sock')

function socketRequest(method, apiPath, form, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const body = form && Object.keys(form).length
      ? new URLSearchParams(form).toString()
      : ''
    const headers = { Host: 'localhost', Connection: 'close' }
    if (body) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded'
      headers['Content-Length'] = Buffer.byteLength(body)
    }
    const req = http.request({ socketPath: SOCKET, method, path: apiPath, headers }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(Buffer.from(c)))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = text ? JSON.parse(text) : null } catch { json = null }
        resolve({ status: Number(res.statusCode) || 0, json, text })
      })
    })
    req.on('error', (e) => resolve({ status: 0, json: null, text: String((e && e.message) || e) }))
    // 全组测速 / 自愈 / TUN 启动可能远超 8 秒；每个调用按自身耗时传入超时，避免“主应用已完成但 MCP 先超时”
    req.setTimeout(Math.max(1000, Number(timeoutMs) || 8000), () => { try { req.destroy(new Error('timeout')) } catch { /* ignore */ } })
    if (body) req.write(body)
    req.end()
  })
}

/* ── 流量账本 / 规则流量归因 / 审计日志（只读） ──
 * 直接读本机 userData 下的 flow-ledger/*.jsonl 与 audit-log.jsonl，并经 127.0.0.1 控制器只读 /rules：
 * 打包态控制 Socket 由原生常驻壳持有，没有代理这些新路由时 MCP 依然可用。 */
function imrocketUserDataDir() {
  return process.env.IMROCKET_USER_DATA || path.join(os.homedir(), 'Library', 'Application Support', 'iMrocket')
}
function flowTimeArg(v) {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v
  const s = String(v).trim().toLowerCase()
  if (/^\d+$/.test(s)) return Number(s)
  const m = /^(\d+)\s*([mhd])$/.exec(s)
  if (m) return Date.now() - Number(m[1]) * (m[2] === 'm' ? 60000 : m[2] === 'h' ? 3600000 : 86400000)
  if (s === 'today') { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }
  const t = Date.parse(s)
  return Number.isFinite(t) && t > 0 ? t : undefined
}
function readFlowLedger() {
  const dir = path.join(imrocketUserDataDir(), 'flow-ledger')
  let names = []
  try { names = fs.readdirSync(dir).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort() } catch { return [] }
  const out = []
  const seen = new Set()
  for (const name of names) {
    let text = ''
    try { text = fs.readFileSync(path.join(dir, name), 'utf8') } catch { continue }
    for (const line of text.split('\n')) {
      const t = line.trim()
      if (!t) continue
      try {
        const o = JSON.parse(t)
        if (!o || typeof o !== 'object' || !o.id || seen.has(o.id)) continue
        seen.add(o.id)
        out.push({
          id: String(o.id), host: String(o.host || ''), ip: String(o.ip || ''), port: Math.max(0, Number(o.port) || 0),
          network: String(o.network || ''), startAt: Number(o.startAt) || 0, endAt: Number(o.endAt) || 0,
          durationMs: Number(o.durationMs) || 0, up: Math.max(0, Number(o.up) || 0), down: Math.max(0, Number(o.down) || 0),
          rule: String(o.rule || ''), rulePayload: String(o.rulePayload || ''), chains: Array.isArray(o.chains) ? o.chains.map(String) : [],
          subId: String(o.subId || ''), subName: String(o.subName || ''), nodeName: String(o.nodeName || ''),
          process: String(o.process || ''), outbound: String(o.outbound || '')
        })
      } catch { /* 坏行跳过 */ }
    }
  }
  return out
}
function flowIncludes(hay, needle) { return !needle || String(hay || '').toLowerCase().includes(String(needle).toLowerCase()) }
function filterFlowRecords(records, q) {
  const out = []
  for (const r of records) {
    if (q.since !== undefined && r.endAt < q.since) continue
    if (q.until !== undefined && r.endAt > q.until) continue
    if (!flowIncludes(r.host, q.host) && !flowIncludes(r.ip, q.host)) continue
    if (!flowIncludes(r.rule, q.rule) && !flowIncludes(r.rule + ' ' + r.rulePayload, q.rule)) continue
    if (q.sub && !flowIncludes(r.subName, q.sub) && !flowIncludes(r.subId, q.sub)) continue
    if (!flowIncludes(r.nodeName, q.node)) continue
    if (!flowIncludes(r.process, q.process)) continue
    out.push(r)
  }
  return out.sort((a, b) => b.endAt - a.endAt || b.startAt - a.startAt)
}
function summarizeFlow(records) {
  const s = { connections: records.length, up: 0, down: 0, bytes: 0, firstAt: 0, lastAt: 0 }
  for (const r of records) {
    s.up += r.up; s.down += r.down; s.bytes += r.up + r.down
    if (r.startAt && (!s.firstAt || r.startAt < s.firstAt)) s.firstAt = r.startAt
    if (r.endAt > s.lastAt) s.lastAt = r.endAt
  }
  return s
}
const FLOW_GROUP_FIELDS = {
  domain: (r) => (r.host || '(未知域名)').toLowerCase(),
  rule: (r) => (r.rule || '(未知规则)') + (r.rulePayload ? ' ' + r.rulePayload : ''),
  sub: (r) => r.subName || r.subId || '(未归属订阅)',
  node: (r) => r.nodeName || '(未知节点)',
  process: (r) => r.process || '(未知进程)'
}
function aggregateFlow(records, by) {
  const fn = FLOW_GROUP_FIELDS[by]
  const map = new Map()
  let grand = 0
  for (const r of records) {
    const key = fn(r)
    const total = r.up + r.down
    grand += total
    let row = map.get(key)
    if (!row) { row = { key, connections: 0, up: 0, down: 0, total: 0, share: 0, lastAt: 0 }; map.set(key, row) }
    row.connections++; row.up += r.up; row.down += r.down; row.total += total
    if (r.endAt > row.lastAt) row.lastAt = r.endAt
  }
  const rows = Array.from(map.values())
  for (const row of rows) row.share = grand > 0 ? Math.round((row.total / grand) * 1000) / 10 : 0
  rows.sort((a, b) => b.total - a.total || b.connections - a.connections || a.key.localeCompare(b.key))
  return rows
}
const RULE_TYPE_ALIASES = { DOMAINSUFFIX: 'DOMAIN-SUFFIX', DOMAINKEYWORD: 'DOMAIN-KEYWORD', DOMAINWILDCARD: 'DOMAIN-WILDCARD', DOMAINREGEX: 'DOMAIN-REGEX', IPCIDR: 'IP-CIDR', IPCIDR6: 'IP-CIDR6', IPASN: 'IP-ASN', DSTPORT: 'DST-PORT', SRCPORT: 'SRC-PORT', PROCESSNAME: 'PROCESS-NAME', PROCESSPATH: 'PROCESS-PATH', RULESET: 'RULE-SET', INTYPE: 'IN-TYPE', SUBRULE: 'SUB-RULE' }
function normRuleType(t) { const raw = String(t || '').trim().toUpperCase().replace(/[_\s]+/g, '-'); return RULE_TYPE_ALIASES[raw] || raw }
function normRulePayload(p) { return String(p || '').trim().toLowerCase().replace(/\.$/, '') }
function ruleClass(t) {
  const x = normRuleType(t)
  if (x === 'MATCH' || x === 'FINAL') return 'final'
  if (['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-WILDCARD', 'DOMAIN-REGEX'].includes(x)) return 'domain'
  if (['IP-CIDR', 'IP-CIDR6', 'IP-ASN'].includes(x)) return 'ip'
  if (['DST-PORT', 'SRC-PORT'].includes(x)) return 'port'
  if (['PROCESS-NAME', 'PROCESS-PATH'].includes(x)) return 'process'
  if (['GEOIP', 'GEOSITE'].includes(x)) return 'geo'
  if (['RULE-SET', 'RULE-SET-PROVIDER'].includes(x)) return 'rule-set'
  if (['AND', 'OR', 'NOT', 'IN-TYPE'].includes(x)) return 'logical'
  return 'other'
}
function isProtectedRule(r) { const c = ruleClass(r.type); return c === 'geo' || c === 'rule-set' || c === 'logical' || c === 'final' }
function hostMatchesRule(rule, host, port) {
  const t = normRuleType(rule.type); const p = normRulePayload(rule.payload)
  const h = String(host || '').trim().toLowerCase().replace(/\.$/, '')
  if (t === 'DOMAIN') return !!h && h === p
  if (t === 'DOMAIN-SUFFIX') return !!h && (h === p || h.endsWith('.' + p))
  if (t === 'DOMAIN-KEYWORD') return !!h && p !== '' && h.includes(p)
  if (t === 'DST-PORT') { const m = String(rule.payload || '').match(/^(\d+)(?:-(\d+))?$/); if (!m || !port) return false; const lo = Number(m[1]); const hi = m[2] ? Number(m[2]) : lo; return port >= lo && port <= hi }
  return false
}
function attributeRulesLocal(rules, flows) {
  const entries = rules.map((rule, index) => ({
    index, type: normRuleType(rule.type), payload: String(rule.payload || ''), proxy: String(rule.proxy || ''),
    hits: 0, up: 0, down: 0, bytes: 0, share: 0, lastHitAt: 0,
    kernelHits: rule && rule.extra && rule.extra.hitCount !== undefined && Number.isFinite(Number(rule.extra.hitCount)) ? Number(rule.extra.hitCount) : null,
    kernelMissCount: rule && rule.extra && rule.extra.missCount !== undefined && Number.isFinite(Number(rule.extra.missCount)) ? Number(rule.extra.missCount) : null,
    protected: isProtectedRule(rule)
  }))
  const keyMap = new Map()
  rules.forEach((r, i) => {
    const t = normRuleType(r.type)
    const k = t + '::' + ((t === 'MATCH' || t === 'FINAL') ? '' : normRulePayload(r.payload))
    if (!keyMap.has(k)) keyMap.set(k, i)
  })
  let matched = 0, totalBytes = 0, firstAt = 0, lastAt = 0
  const hitsByRule = rules.map(() => [])
  for (const f of flows) {
    const bytes = f.up + f.down
    totalBytes += bytes
    if (f.startAt && (!firstAt || f.startAt < firstAt)) firstAt = f.startAt
    if (f.endAt > lastAt) lastAt = f.endAt
    const t = normRuleType(f.rule || '')
    if (!t) continue
    const k = t + '::' + ((t === 'MATCH' || t === 'FINAL') ? '' : normRulePayload(f.rulePayload || ''))
    const idx = keyMap.get(k)
    if (idx === undefined) continue
    matched++
    const e = entries[idx]
    e.hits++; e.up += f.up; e.down += f.down; e.bytes += bytes
    if (f.endAt > e.lastHitAt) e.lastHitAt = f.endAt
    hitsByRule[idx].push({ host: f.host || '', port: f.port || 0 })
  }
  for (const e of entries) e.share = totalBytes > 0 ? Math.round((e.bytes / totalBytes) * 1000) / 10 : 0
  const flowSuggestions = []
  const summary = { records: flows.length, matched, unmatched: flows.length - matched, bytes: totalBytes, firstAt, lastAt }
  if (flows.length > 0) {
    const zeroOf = (e) => e.hits === 0 && (e.kernelHits === null || e.kernelHits === 0)
    const orderSuspect = new Map()
    for (let j = 0; j < rules.length; j++) {
      const ej = entries[j]
      if (ej.protected || !zeroOf(ej)) continue
      for (let i = 0; i < j; i++) {
        if (entries[i].hits === 0) continue
        if (String(rules[i].proxy || '').trim() === String(rules[j].proxy || '').trim()) continue
        const taken = []
        for (const h of hitsByRule[i]) {
          if (hostMatchesRule(rules[j], h.host, h.port)) {
            const label = h.host || ('端口 ' + h.port)
            if (!taken.includes(label)) taken.push(label)
          }
        }
        if (taken.length) { orderSuspect.set(j, { earlier: i, hosts: taken }); break }
      }
    }
    for (const [j, info] of orderSuspect) {
      const e = entries[j]; const earlier = entries[info.earlier]
      const sample = info.hosts.slice(0, 3).join('、') + (info.hosts.length > 3 ? ' 等' : '')
      flowSuggestions.push({ index: j, action: 'order', type: e.type, payload: e.payload, proxy: e.proxy, hits: 0, bytes: 0, kernelHits: e.kernelHits, confidence: 'high', reason: `顺序可疑：前序第 ${earlier.index} 条（${earlier.type} ${earlier.payload} → ${earlier.proxy}）已接管了本应命中本规则的流量（${sample}），策略为 ${e.proxy}；建议把本规则前移到第 ${earlier.index} 条之前，或确认后删除` })
    }
    const mergeTargets = new Set()
    for (let i = 0; i < rules.length - 1; i++) {
      if (normRuleType(rules[i].type) !== 'DOMAIN-SUFFIX' || normRuleType(rules[i + 1].type) !== 'DOMAIN-SUFFIX') continue
      if (String(rules[i].proxy || '').trim() !== String(rules[i + 1].proxy || '').trim()) continue
      if (!zeroOf(entries[i]) || !zeroOf(entries[i + 1])) continue
      mergeTargets.add(i + 1)
      const e = entries[i + 1]
      flowSuggestions.push({ index: i + 1, action: 'merge', type: e.type, payload: e.payload, proxy: e.proxy, hits: 0, bytes: 0, kernelHits: e.kernelHits, confidence: 'medium', reason: `与相邻规则（${entries[i].type} ${entries[i].payload}）同策略且账本窗口均 0 命中，可合并到同一后缀列表后清理` })
    }
    for (const e of entries) {
      if (e.protected || !zeroOf(e)) continue
      if (orderSuspect.has(e.index) || mergeTargets.has(e.index)) continue
      const parts = ['账本窗口 0 命中']
      if (e.kernelHits !== null) parts.push(`内核 hitCount=${e.kernelHits}`)
      if (e.kernelMissCount !== null) parts.push(`missCount=${e.kernelMissCount}`)
      parts.push(`样本 ${flows.length} 条`)
      flowSuggestions.push({ index: e.index, action: 'delete', type: e.type, payload: e.payload, proxy: e.proxy, hits: 0, bytes: 0, kernelHits: e.kernelHits, confidence: e.kernelHits === 0 && (e.kernelMissCount === null || e.kernelMissCount > 0) ? 'high' : 'medium', reason: parts.join('；') + '；建议清理（可在自定义规则中删除，并支持快照一键回滚）' })
    }
  }
  return { entries, flowSuggestions, summary }
}
function controllerRequest(method, apiPath, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let port = 9090
    let secret = ''
    try { const st = JSON.parse(fs.readFileSync(path.join(imrocketUserDataDir(), 'settings.json'), 'utf8')); if (Number(st.controllerPort) > 0) port = Number(st.controllerPort) } catch { /* ignore */ }
    try { secret = fs.readFileSync(path.join(imrocketUserDataDir(), 'controller.secret'), 'utf8').trim() } catch { /* ignore */ }
    const headers = { Host: '127.0.0.1:' + port, Connection: 'close' }
    if (secret) headers.Authorization = 'Bearer ' + secret
    const req = http.request({ host: '127.0.0.1', port, method, path: apiPath, headers }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(Buffer.from(c)))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = text ? JSON.parse(text) : null } catch { json = null }
        resolve({ status: Number(res.statusCode) || 0, json, text })
      })
    })
    req.on('error', (e) => resolve({ status: 0, json: null, text: String((e && e.message) || e) }))
    req.setTimeout(timeoutMs, () => { try { req.destroy(new Error('timeout')) } catch { /* ignore */ } })
    req.end()
  })
}
function readAuditLog(limit) {
  let text = ''
  try { text = fs.readFileSync(path.join(imrocketUserDataDir(), 'audit-log.jsonl'), 'utf8') } catch { return [] }
  const list = []
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t) continue
    try { const o = JSON.parse(t); if (o && typeof o === 'object' && typeof o.action === 'string') list.push(o) } catch { /* 坏行跳过 */ }
  }
  list.sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0))
  const n = Number(limit)
  return list.slice(0, Number.isFinite(n) && n > 0 ? Math.min(500, Math.floor(n)) : 20)
}


/* ── 免费节点源：智能体采集支持（列表 / 测试 / 导入 / 触发采集）──
 * 规则：只接受公网 http(s) 源地址（禁止内嵌账号密码、localhost、内网/元数据地址），去重、最多 40 条。
 * 采集由智能体完成“找源 + 初筛 + 提交”，应用只负责校验、保存与后续抓取/测活，规则与 UI 手动添加完全一致。 */
const DEFAULT_FREE_SOURCES = [
  { id: 'freefq', name: 'freefq/free', url: 'https://raw.githubusercontent.com/freefq/free/master/v2' },
  { id: 'pawdroid', name: 'Pawdroid/Free-servers', url: 'https://raw.githubusercontent.com/Pawdroid/Free-servers/main/sub' },
  { id: 'ripaojiedian', name: 'ripaojiedian/freenode', url: 'https://raw.githubusercontent.com/ripaojiedian/freenode/main/sub' },
  { id: 'ermaozi', name: 'ermaozi/get_subscribe', url: 'https://raw.githubusercontent.com/ermaozi/get_subscribe/main/subscribe/v2ray.txt' }
]
function isAllowedFreeSourceUrl(url) {
  let u
  try { u = new URL(String(url || '').trim()) } catch { return false }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  const host = u.hostname.toLowerCase()
  if (process.env.IMROCKET_ALLOW_LOCAL_FREE_SOURCES === '1' && (host === '127.0.0.1' || host === 'localhost' || host === '::1')) return true
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const p = host.split('.').map(Number)
    if (p[0] === 10 || p[0] === 127 || (p[0] === 192 && p[1] === 168) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || p[0] === 169 || p[0] === 0) return false
  }
  if (host === '::1' || host === '[::1]' || host.endsWith('.internal')) return false
  return true
}
function freeSourceId(url) {
  let h = 0
  for (let i = 0; i < url.length; i++) h = (h * 31 + url.charCodeAt(i)) >>> 0
  return 'src-' + h.toString(36)
}
function normalizeFreeSources(raw) {
  const list = Array.isArray(raw) ? raw : []
  const seen = new Set()
  const out = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const url = String(item.url || '').trim()
    if (!isAllowedFreeSourceUrl(url) || seen.has(url)) continue
    seen.add(url)
    const name = String(item.name || '').trim() || url
    const id = String(item.id || '').trim() || freeSourceId(url)
    out.push({ id, name, url, enabled: item.enabled !== false })
    if (out.length >= 40) break
  }
  return out
}
function freeSourcesState() {
  const settings = readJsonFile(path.join(imrocketUserDataDir(), 'settings.json'), {}) || {}
  const configured = !!(settings.freePool && Array.isArray(settings.freePool.sources))
  const sources = configured ? normalizeFreeSources(settings.freePool.sources) : DEFAULT_FREE_SOURCES.map((x) => ({ ...x, enabled: true }))
  const subs = readJsonFile(path.join(imrocketUserDataDir(), 'subscriptions.json'), []) || []
  const poolSub = Array.isArray(subs) ? subs.find((x) => x && x.id === 'free-pool') : null
  const pool = poolSub && poolSub.pool && typeof poolSub.pool === 'object' ? poolSub.pool : {}
  const lastByUrl = {}
  for (const r of (Array.isArray(pool.sources) ? pool.sources : [])) if (r && r.url) lastByUrl[String(r.url)] = r
  return {
    ok: true,
    configured,
    custom: configured,
    maxDelayMs: Number(settings.freePool && settings.freePool.maxDelayMs) || 0,
    maxSources: 40,
    limits: { allowedProtocols: ['http', 'https'], forbidCredentials: true, forbidPrivateHosts: true, maxSources: 40 },
    defaults: DEFAULT_FREE_SOURCES.map((x) => ({ ...x })),
    sources: sources.map((x) => {
      const lr = lastByUrl[x.url] || null
      return { ...x, last: lr ? { ok: !!lr.ok, count: Number(lr.count) || 0, ms: Number(lr.ms) || 0, error: lr.error ? String(lr.error) : undefined } : null }
    }),
    pool: { updatedAt: pool.updatedAt || '', rawCount: Number(pool.rawCount) || 0, duplicateCount: Number(pool.duplicateCount) || 0, invalidCount: Number(pool.invalidCount) || 0, probed: Number(pool.probed) || 0 },
    subscription: poolSub ? { id: 'free-pool', name: poolSub.name || '免费节点池', nodeCount: Number(poolSub.nodeCount) || 0, updatedAt: poolSub.updatedAt || '' } : null
  }
}
function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}
function writeJsonAtomic(file, obj) {
  let mode = 0o600
  try { mode = fs.statSync(file).mode & 0o777 } catch { /* 新文件用 600 保护设置中的凭据 */ }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.mcp-' + process.pid + '-' + Date.now() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode })
  fs.renameSync(tmp, file)
}
function workerRuntime() {
  const script = path.join(__dirname, 'imrocket-worker.cjs')
  if (!fs.existsSync(script)) return null
  let cmd = process.env.IMROCKET_MCP_WORKER_CMD || ''
  if (!cmd) {
    const helper = path.resolve(__dirname, '..', '..', 'Helpers', 'iMrocketStudio.app', 'Contents', 'MacOS', 'iMrocket')
    if (fs.existsSync(helper)) cmd = helper
    else if (process.versions.electron) cmd = process.execPath
    else return null
  }
  return { cmd, script, preload: path.join(__dirname, 'imrocket-worker-preload.cjs') }
}
function runWorker(args, timeoutMs) {
  return new Promise((resolve) => {
    const rt = workerRuntime()
    if (!rt) { resolve({ ok: false, workerMissing: true, error: '未找到随包 worker：请在已安装的 iMrocket 应用环境中使用此工具' }); return }
    const full = []
    if (fs.existsSync(rt.preload)) full.push('-r', rt.preload)
    full.push(rt.script, ...args)
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', IMROCKET_USER_DATA: imrocketUserDataDir(), IMROCKET_RESOURCES_DIR: path.resolve(__dirname, '..'), IMROCKET_WORKER: '1' }
    let cp
    try { cp = spawn(rt.cmd, full, { env, stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) { resolve({ ok: false, error: String((e && e.message) || e) }); return }
    let out = '', err = '', done = false
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); resolve(r) }
    const timer = setTimeout(() => { try { cp.kill('SIGKILL') } catch { /* ignore */ } finish({ ok: false, error: 'worker 执行超时（' + Math.round(timeoutMs / 1000) + 's）' }) }, timeoutMs)
    cp.stdout.on('data', (d) => { out += Buffer.from(d).toString('utf8') })
    cp.stderr.on('data', (d) => { err += Buffer.from(d).toString('utf8') })
    cp.on('error', (e) => finish({ ok: false, error: String((e && e.message) || e) }))
    cp.on('close', (code) => {
      let obj = null
      for (const line of out.split(/\r?\n/)) {
        if (!line.startsWith('__WORKER_JSON__')) continue
        try { obj = JSON.parse(line.slice('__WORKER_JSON__'.length)) } catch { /* ignore */ }
      }
      if (obj) finish(obj)
      else finish({ ok: false, error: 'worker 未返回有效结果' + (err ? '：' + err.slice(-200) : ''), code })
    })
  })
}
function basicFetchText(url, timeoutMs, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 3) { reject(new Error('重定向次数过多')); return }
    let u
    try { u = new URL(url) } catch { reject(new Error('链接不合法')); return }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') { reject(new Error('仅支持 http/https')); return }
    const lib = u.protocol === 'https:' ? require('node:https') : require('node:http')
    const req = lib.get(u, { timeout: timeoutMs, headers: { 'User-Agent': 'iMrocket-Agent/2.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        let next
        try { next = new URL(res.headers.location, u).toString() } catch { reject(new Error('重定向地址不合法')); return }
        if (!isAllowedFreeSourceUrl(next)) { reject(new Error('重定向到不允许的地址')); return }
        basicFetchText(next, timeoutMs, redirects + 1).then(resolve, reject)
        return
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return }
      const chunks = []; let size = 0
      res.on('data', (c) => { size += c.length; if (size > 5 * 1024 * 1024) { req.destroy(new Error('响应超过 5MB')); return } chunks.push(Buffer.from(c)) })
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    })
    req.on('timeout', () => { try { req.destroy(new Error('请求超时')) } catch { /* ignore */ } })
    req.on('error', reject)
  })
}
function basicCountProxies(text) {
  const raw = String(text || '')
  const schemes = /^(vmess|vless|trojan|ss|ssr|hysteria2?|hy2|tuic|anytls|socks5?):\/\//i
  let count = raw.split(/\r?\n/).filter((l) => schemes.test(l.trim())).length
  if (!count) {
    try {
      const decoded = Buffer.from(raw.replace(/\s+/g, ''), 'base64').toString('utf8')
      count = decoded.split(/\r?\n/).filter((l) => schemes.test(l.trim())).length
    } catch { /* ignore */ }
  }
  if (!count) {
    try {
      const j = JSON.parse(raw)
      if (j && Array.isArray(j.proxies)) count = j.proxies.length
    } catch { /* ignore */ }
  }
  if (!count) count = raw.split(/\r?\n/).filter((l) => /^\s*-\s*\{?\s*(name|type)\s*:/i.test(l)).length
  return count
}

const TOOLS = [
  {
    name: 'imrocket_status',
    description: '读取 iMrocket 当前状态：是否已连接、内核（mihomo / sing-box）、路由模式、当前节点、系统代理 / TUN、出口 IP 与版本。',
    annotations: { title: '读取 iMrocket 状态', readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'imrocket_connect',
    description: '开启 iMrocket 连接（按当前设置启动内核并接管系统代理或 TUN）。',
    annotations: { title: '启动 iMrocket 连接', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'imrocket_disconnect',
    description: '断开 iMrocket 连接并停止内核、还原系统代理。高风险：须先得到用户明确同意，再带 confirm=true 调用。',
    annotations: { title: '断开 iMrocket 连接', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: { confirm: { type: 'boolean', description: '用户已明确同意断开连接后传 true；未传或 false 时工具拒绝执行' } },
      additionalProperties: false
    }
  },
  {
    name: 'imrocket_set_mode',
    description: '切换路由模式：rule（规则分流）、global（全局代理）、direct（直连）。高风险：须先得到用户明确同意，再带 confirm=true 调用。',
    annotations: { title: '切换路由模式', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['rule', 'global', 'direct'], description: '目标路由模式' },
        confirm: { type: 'boolean', description: '用户已明确同意切换路由模式后传 true；未传或 false 时工具拒绝执行' }
      },
      required: ['mode'],
      additionalProperties: false
    }
  },
  {
    name: 'imrocket_list_nodes',
    description: '列出当前策略组（PROXY）的节点名称与当前选中节点。',
    annotations: { title: '列出策略组节点', readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'imrocket_select_node',
    description: '按节点名称切换当前节点（需内核已运行）。',
    annotations: { title: '切换当前节点', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: '节点名称，需与 imrocket_list_nodes 返回一致' } },
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'imrocket_show_window',
    description: '唤起 iMrocket 主窗口。',
    annotations: { title: '唤起主窗口', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'imrocket_diagnose',
    description: '诊断 iMrocket 当前网络健康度：组合状态与节点，返回评分、问题列表和可执行建议（只读）。',
    annotations: { title: '网络健康诊断', readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'imrocket_test_delay',
    description: '实测指定节点或当前节点的真实延迟（毫秒）。不传 name 时测试当前已选节点。',
    annotations: { title: '实测节点延迟', readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: '节点名称；省略时测试当前节点' } },
      additionalProperties: false
    }
  },
  {
    name: 'imrocket_pick_fastest',
    description: '实测 PROXY 策略组全部节点延迟并自动切换到延迟最低的节点，返回节点名与延迟。',
    annotations: { title: '测速并切最快节点', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'imrocket_node_health',
    description: '只读巡检 PROXY 全部节点：返回可用/超时数量、当前节点延迟、最快节点候选（默认前 10，不自动切换）。',
    annotations: { title: '全组节点巡检', readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 50, description: '最快节点候选数量，默认 10' } },
      additionalProperties: false
    }
  },
  {
    name: 'imrocket_autoheal',
    description: '一键自愈：自动判断内核/系统代理/TUN/节点问题并执行修复（启动连接、切最快节点；全部节点不可用时还原直连），返回每一步动作、最终状态和剩余问题。',
    annotations: { title: '一键自愈', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'imrocket_flow_query',
    description: '只读查询 iMrocket 流量账本（每条已结束连接的历史记录）：可按时间段 / 域名 / 规则 / 节点 / 进程筛选，并可按 domain、rule、sub、node、process 聚合看上下行流量与占比。',
    annotations: { title: '查询流量账本', readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'string', description: '起始时间：毫秒时间戳、ISO 时间、today 或相对时间如 24h / 7d；默认 24h' },
        until: { type: 'string', description: '结束时间（可选，格式同 since）' },
        groupBy: { type: 'string', enum: ['domain', 'rule', 'sub', 'node', 'process'], description: '聚合维度（可选）；不传则只返回连接明细' },
        host: { type: 'string', description: '按域名 / IP 子串筛选（可选）' },
        rule: { type: 'string', description: '按规则类型或条件子串筛选（可选）' },
        node: { type: 'string', description: '按节点名子串筛选（可选）' },
        process: { type: 'string', description: '按进程名子串筛选（可选）' },
        sub: { type: 'string', description: '按订阅名或 id 子串筛选（可选）' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: '返回明细条数上限，默认 50' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'imrocket_rule_attribution',
    description: '只读：把流量账本归因到当前每条分流规则（命中次数、流量、最近命中、内核 hitCount），并给出 0 命中可删、顺序可疑、可合并建议。',
    annotations: { title: '规则命中归因', readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 365, description: '回看最近多少天的账本，默认 7' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: '明细条数上限' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'imrocket_audit_log',
    description: '只读：查看规则清理、快照回滚等写操作留下的本地审计日志（含快照 id，可据此回滚）。',
    annotations: { title: '查看审计日志', readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 500, description: '返回条数，默认 20' } },
      additionalProperties: false
    }
  }  ,
  {
    name: 'imrocket_free_sources',
    description: '只读：列出免费节点池的全部采集源（内置/自定义）、启用状态、延迟阈值、上次每源采集结果与免费池订阅概况。',
    annotations: { title: '查看免费节点源', readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'imrocket_free_source_test',
    description: '测试一个候选免费节点源地址：真实抓取并解析，返回可解析节点数、耗时与错误；不修改任何设置。用于智能体搜索到新源后先验证再提交。',
    annotations: { title: '测试免费节点源', readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: '候选源的 http(s) 地址（不能内嵌账号密码，不能是内网/本机地址）' } },
      required: ['url'],
      additionalProperties: false
    }
  },
  {
    name: 'imrocket_free_sources_import',
    description: '把智能体搜集并初筛通过的免费节点源合并到免费节点池采集源列表：自动校验公网地址、按 URL 去重、最多 40 条；不会删除原有源，不修改节点与当前连接。提交后还需采集（imrocket_free_pool_collect 或界面自动采集）才会更新节点。',
    annotations: { title: '导入免费节点源', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        sources: {
          type: 'array', minItems: 1, maxItems: 20,
          description: '候选源数组，每项为 { url, name? }；url 必填，name 为展示名（建议“项目/作者 + 更新频率”）',
          items: {
            type: 'object',
            properties: { url: { type: 'string' }, name: { type: 'string' } },
            required: ['url'],
            additionalProperties: false
          }
        },
        dryRun: { type: 'boolean', description: '为 true 时只校验并返回将新增/跳过的条目，不写入设置' }
      },
      required: ['sources'],
      additionalProperties: false
    }
  },
  {
    name: 'imrocket_free_pool_collect',
    description: '触发免费节点池采集：抓取当前已启用的免费源 → 去重校验 → 内核运行时测活过滤 → 更新「免费节点池」订阅并热重载。耗时可达数分钟，是智能体全自动采集的最后一步。',
    annotations: { title: '采集免费节点池', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties: { maxDelayMs: { type: 'integer', minimum: 0, maximum: 60000, description: '可选：仅保留延迟不超过该毫秒数的节点；0 表示只剔除超时节点' } },
      additionalProperties: false
    }
  }
]

const RESOURCES = [
  {
    uri: 'imrocket://status',
    name: 'iMrocket 状态快照',
    description: '当前连接状态、内核、分流模式、节点、系统代理 / TUN 与出口 IP 的 JSON 快照。',
    mimeType: 'application/json'
  },
  {
    uri: 'imrocket://nodes',
    name: 'iMrocket 节点列表',
    description: 'PROXY 策略组节点名称与当前选择，可直接作为上下文资源。',
    mimeType: 'application/json'
  }
]

const PROMPTS = [
  {
    name: 'fix-connection',
    description: '排查连不上或打不开网页：先诊断阻塞项，再按建议修复并回读确认。',
    text: '我的代理连不上或网页打不开。先调用 imrocket_autoheal 一键修复，再用 imrocket_diagnose 查看是否还有剩余问题；用三句话告诉我你做了什么、现在是否恢复。'
  },
  {
    name: 'pick-fastest',
    description: '实测全部节点延迟并切到最低延迟节点，返回节点名和毫秒数。',
    text: '调用 imrocket_pick_fastest 实测全部节点并切到延迟最低的节点，然后用 imrocket_status 确认当前节点，告诉我节点名和延迟。'
  },
  {
    name: 'status-brief',
    description: '用三句话汇报当前连接状态、节点、出口 IP 与待处理问题。',
    text: '调用 imrocket_status，用三句话告诉我当前是否已连接、走哪个节点和出口 IP、有没有需要处理的问题。'
  },
  {
    name: 'node-health',
    description: '只读巡检哪些节点还能用，返回可用与超时数量、当前节点延迟和最快节点候选。',
    text: '调用 imrocket_node_health 巡检全部节点，告诉我可用与超时的数量、当前节点延迟，以及最快的三个节点。不要自动切换节点。'
  },
  {
    name: 'collect-free-sources',
    description: '智能体全网搜集公开免费节点源：先看现有源，再搜索候选源，逐个测试通过后导入并触发采集。',
    text: '请帮我全网搜集新的公开免费节点订阅源：先调用 imrocket_free_sources 看已有源；再搜索近 30 天仍在更新的公开免费节点源（GitHub 仓库 / 公开订阅链接 / 技术社区整理页），只选 http(s) 公网地址、不带账号密码、不是本机或内网地址；每个候选先用 imrocket_free_source_test 实测，只把可解析出至少 10 个节点的源通过 imrocket_free_sources_import 导入并去重；最后调用 imrocket_free_pool_collect 采集并告诉我新增了哪些源、各解析多少节点、最终池内节点数。不要提交来源不明或需要登录、付费的链接。'
  }
]

function buildDiagnosis(status, nodes, guard) {
  const st = status && typeof status === 'object' ? status : {}
  const nd = nodes && typeof nodes === 'object' ? nodes : {}
  const gd = guard && typeof guard === 'object' && guard.ok !== false ? guard : null
  const issues = []
  const suggestions = []
  let score = 100
  const add = (severity, code, message, suggestion, penalty) => {
    issues.push({ severity, code, message })
    if (suggestion) suggestions.push(suggestion)
    score -= penalty
  }
  // v1.4：tunActive 是实际生效状态；旧版本只返回 tunEnabled 时按兼容口径处理
  const tunActive = st.tunActive === true || (st.tunActive === undefined && st.tunEnabled === true)
  const tunConfigured = st.tunEnabled === true
  if (!st.coreRunning) {
    add('error', 'CORE_STOPPED', '代理内核未运行', '调用 imrocket_connect 按当前设置启动内核，或直接调用 imrocket_autoheal 一键修复', 50)
  }
  if (st.mode === 'direct' && st.coreRunning) {
    add('warn', 'MODE_DIRECT', '当前为直连模式，流量不经过代理', '如需代理，调用 imrocket_set_mode 切到 rule', 30)
  }
  if (st.coreRunning && st.mode !== 'direct' && tunConfigured && !tunActive) {
    add('warn', 'TUN_INACTIVE', 'TUN 已配置但当前未实际接管系统网络', '调用 imrocket_connect 重新接管网络，或检查 TUN 授权状态', 20)
  }
  if (st.coreRunning && st.mode !== 'direct' && !st.sysProxyOn && !tunActive && !tunConfigured) {
    add('warn', 'NO_TRAFFIC_CAPTURE', '内核已运行，但系统代理与 TUN 都未开启，流量不会被接管', '调用 imrocket_connect 重新接管网络，或检查 TUN 设置', 25)
  }
  if (st.coreRunning && st.sysProxyOn && !tunActive && st.sysProxyActive === false) {
    add('warn', 'SYSPROXY_INACTIVE', '已开启系统代理，但系统代理当前未生效', '调用 imrocket_connect 重新接管系统代理；若被其他 VPN 占用，先断开冲突 VPN', 15)
  }
  const node = String(st.node || nd.currentNode || nd.current || '').trim()
  if (st.coreRunning && st.mode === 'rule' && !node) {
    add('info', 'NO_NODE', '规则模式下尚未解析到当前节点', '调用 imrocket_list_nodes 查看可用节点，或检查订阅是否已导入', 10)
  }
  const nodeCount = Array.isArray(nd.nodes) ? nd.nodes.length : 0
  if (st.coreRunning && st.mode !== 'direct' && nodeCount === 0) {
    add('info', 'NO_NODES', '策略组中没有可用节点', '在 iMrocket 主窗口导入订阅或添加节点', 10)
  }
  if (st.coreRunning && st.mode !== 'direct' && !String(st.exitIp || '').trim() && st.exitProbing !== true) {
    add('info', 'NO_EXIT_IP', '尚未探测到出口 IP', '连接后等待出口 IP 探测完成，或在主窗口做一次体检', 5)
  }
  if (issues.length && !suggestions.some((x) => x.includes('imrocket_autoheal'))) {
    suggestions.push('也可以直接调用 imrocket_autoheal 一键修复，再回读 imrocket_status 验证')
  }
  score = Math.max(0, Math.min(100, score))
  const errors = issues.filter((x) => x.severity === 'error').length
  const warnings = issues.filter((x) => x.severity === 'warn').length
  const out = {
    ok: true,
    healthy: errors === 0 && warnings === 0,
    score,
    summary: errors ? '存在阻塞问题' : warnings ? '可以连接，但有待处理项' : '运行正常',
    kernel: st.kernel || '',
    mode: st.mode || '',
    node,
    nodePath: Array.isArray(st.nodePath) ? st.nodePath : undefined,
    nodeCount,
    coreRunning: !!st.coreRunning,
    sysProxyOn: !!st.sysProxyOn,
    sysProxyActive: !!st.sysProxyActive,
    tunEnabled: tunConfigured,
    tunActive,
    exitIp: st.exitIp || '',
    issues,
    suggestions
  }
  if (gd) {
    out.guard = {
      running: !!gd.running,
      ticks: Number(gd.ticks) || 0,
      coreRestarts: Number(gd.coreRestarts) || 0,
      nodeSwitches: Number(gd.nodeSwitches) || 0,
      proxyRestores: Number(gd.proxyRestores) || 0,
      lastAction: String(gd.lastAction || 'idle'),
      lastCheckAt: Number(gd.lastCheckAt) || 0
    }
  }
  return out
}
function confirmationRequired(action, impact) {
  return {
    ok: false,
    requiresConfirmation: true,
    action,
    impact,
    hint: '先向用户说明影响并得到明确同意，再带 confirm: true 重新调用；不要绕过确认。'
  }
}

function okResult(obj, isError) {
  return {
    content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }],
    isError: !!isError
  }
}

async function callTool(name, args) {
  const a = args && typeof args === 'object' ? args : {}
  const notRunning = (r) => r.status === 0
    ? { ok: false, error: 'iMrocket 未运行或无法连接控制通道', socket: SOCKET, detail: r.text || '' }
    : null
  if (name === 'imrocket_status') {
    let r = await socketRequest('GET', '/status')
    const down = notRunning(r)
    if (down) return down
    // 主应用在后台探测出口 IP；AI 首次查询时稍等一次刷新，避免总是拿到空 exitIp
    if (r.json && r.json.coreRunning && !r.json.exitIp && r.json.exitProbing) {
      await new Promise((resolve) => setTimeout(resolve, 1600))
      const r2 = await socketRequest('GET', '/status')
      if (r2 && r2.json && r2.json.ok !== false) r = r2
    }
    return r.json || { ok: false, error: '无效响应', raw: r.text }
  }
  if (name === 'imrocket_connect') {
    // TUN 启动/系统代理接管可能等待授权，给 30 秒
    const r = await socketRequest('POST', '/on', null, 30000)
    return notRunning(r) || r.json || { ok: false, error: '无效响应', raw: r.text }
  }
  if (name === 'imrocket_disconnect') {
    if (a.confirm !== true) return confirmationRequired('imrocket_disconnect', '断开连接会停止内核并还原系统代理，当前网络会切换回直连')
    const r = await socketRequest('POST', '/off', null, 20000)
    return notRunning(r) || r.json || { ok: false, error: '无效响应', raw: r.text }
  }
  if (name === 'imrocket_set_mode') {
    const mode = String(a.mode || '').trim().toLowerCase()
    if (!['rule', 'global', 'direct'].includes(mode)) return { ok: false, error: 'mode 必须是 rule | global | direct' }
    if (a.confirm !== true) return confirmationRequired('imrocket_set_mode', `切换路由模式为 ${mode} 会改变所有流量的走向`)
    const r = await socketRequest('POST', '/mode', { value: mode }, 30000)
    return notRunning(r) || r.json || { ok: false, error: '无效响应', raw: r.text }
  }
  if (name === 'imrocket_list_nodes') {
    const r = await socketRequest('GET', '/nodes')
    return notRunning(r) || r.json || { ok: false, error: '无效响应', raw: r.text }
  }
  if (name === 'imrocket_select_node') {
    const n = String(a.name || '').trim()
    if (!n) return { ok: false, error: '缺少节点名称 name' }
    const r = await socketRequest('POST', '/node', { name: n })
    return notRunning(r) || r.json || { ok: false, error: '无效响应', raw: r.text }
  }
  if (name === 'imrocket_show_window') {
    const r = await socketRequest('POST', '/show')
    return notRunning(r) || r.json || { ok: false, error: '无效响应', raw: r.text }
  }
  if (name === 'imrocket_diagnose') {
    const [sr, nr, gr] = await Promise.all([socketRequest('GET', '/status'), socketRequest('GET', '/nodes'), socketRequest('GET', '/guard')])
    const down = notRunning(sr)
    if (down) return down
    if (!sr.json || sr.json.ok === false) return sr.json || { ok: false, error: '无效响应', raw: sr.text }
    const nodes = nr && nr.json && nr.json.ok !== false ? nr.json : { nodes: [], current: sr.json.node || '' }
    const guard = gr && gr.status === 200 && gr.json && gr.json.ok !== false ? gr.json : null
    return buildDiagnosis(sr.json, nodes, guard)
  }
  if (name === 'imrocket_test_delay') {
    let node = String(a.name || '').trim()
    if (!node) {
      const sr = await socketRequest('GET', '/status')
      const down = notRunning(sr)
      if (down) return down
      node = String((sr.json && sr.json.node) || '').trim()
      if (!node) return { ok: false, error: '当前没有已选节点，请传入 name 指定要测试的节点' }
    }
    const r = await socketRequest('GET', '/delay?name=' + encodeURIComponent(node), null, 15000)
    return notRunning(r) || r.json || { ok: false, error: '无效响应', raw: r.text }
  }
  if (name === 'imrocket_pick_fastest') {
    // 2898 个节点全组测速可能超过 8 秒：独立 65 秒超时
    const r = await socketRequest('GET', '/best', null, 65000)
    return notRunning(r) || r.json || { ok: false, error: '无效响应', raw: r.text }
  }
  if (name === 'imrocket_node_health') {
    const limit = Math.max(1, Math.min(50, Number(a.limit) || 10))
    const r = await socketRequest('GET', '/health?limit=' + encodeURIComponent(String(limit)), null, 65000)
    const down = notRunning(r)
    if (down) return down
    const out = r.json || { ok: false, error: '无效响应', raw: r.text }
    if (out && Array.isArray(out.top)) out.top = out.top.slice(0, limit)
    return out
  }
  if (name === 'imrocket_autoheal') {
    const r = await socketRequest('POST', '/autoheal', null, 120000)
    const down = notRunning(r)
    if (down) return down
    if (!r.json || r.json.ok === false) return r.json || { ok: false, error: '无效响应', raw: r.text }
    // HTTP 200 只表示自愈流程执行完毕；再回读一次最终状态生成诊断，保证返回给 AI 的是可验证结果
    let [sr, nr, gr] = await Promise.all([socketRequest('GET', '/status'), socketRequest('GET', '/nodes'), socketRequest('GET', '/guard')])
    if (sr && sr.json && sr.json.coreRunning && !sr.json.exitIp && sr.json.exitProbing) {
      await new Promise((resolve) => setTimeout(resolve, 1600))
      sr = await socketRequest('GET', '/status')
    }
    const finalNodes = nr && nr.json && nr.json.ok !== false ? nr.json : { nodes: [], current: '' }
    const guard = gr && gr.status === 200 && gr.json && gr.json.ok !== false ? gr.json : null
    const diag = sr && sr.json && sr.json.ok !== false ? buildDiagnosis(sr.json, finalNodes, guard) : null
    return { ...r.json, finalStatus: sr && sr.json ? sr.json : null, finalDiagnosis: diag }
  }
  if (name === 'imrocket_flow_query') {
    const all = readFlowLedger()
    const q = {
      since: flowTimeArg(a.since !== undefined ? a.since : '24h'),
      until: flowTimeArg(a.until),
      host: a.host ? String(a.host).trim() : '',
      rule: a.rule ? String(a.rule).trim() : '',
      node: a.node ? String(a.node).trim() : '',
      process: a.process ? String(a.process).trim() : '',
      sub: a.sub ? String(a.sub).trim() : ''
    }
    const filtered = filterFlowRecords(all, q)
    const limit = Math.max(1, Math.min(500, Number(a.limit) || 50))
    const out = { ok: true, total: all.length, matched: filtered.length, summary: summarizeFlow(filtered), records: filtered.slice(0, limit) }
    const by = String(a.groupBy || '').toLowerCase()
    if (FLOW_GROUP_FIELDS[by]) { out.groupBy = by; out.rows = aggregateFlow(filtered, by) }
    if (!all.length) out.note = '流量账本为空：在 iMrocket 高级工具里保持连接产生流量后，已结束的连接会自动记账'
    return out
  }
  if (name === 'imrocket_rule_attribution') {
    const days = Math.max(1, Math.min(365, Number(a.days) || 7))
    const since = flowTimeArg(a.since) || (Date.now() - days * 86400000)
    const rr = await controllerRequest('GET', '/rules')
    if (rr.status === 0) return { ok: false, error: '无法连接内核控制面（' + (rr.text || '未运行') + '）：请先开启 iMrocket 连接' }
    if (rr.status !== 200 || !rr.json || !Array.isArray(rr.json.rules)) return { ok: false, error: '读取规则失败 HTTP ' + rr.status, detail: rr.text }
    const rules = rr.json.rules.map((x) => ({
      type: String((x && x.type) || ''), payload: String((x && x.payload) || ''), proxy: String((x && x.proxy) || '').replace(/^route\(/, '').replace(/\)$/, ''),
      ...(x && x.extra && typeof x.extra === 'object' ? { extra: x.extra } : {})
    }))
    const flows = filterFlowRecords(readFlowLedger(), { since })
    const attribution = attributeRulesLocal(rules, flows)
    const limit = Math.max(1, Math.min(500, Number(a.limit) || 100))
    return {
      ok: true, days, ruleCount: rules.length,
      attribution: { entries: attribution.entries.slice(0, limit), flowSuggestions: attribution.flowSuggestions, summary: attribution.summary },
      flowSuggestions: attribution.flowSuggestions, summary: attribution.summary,
      note: '只读建议：在 iMrocket「网络洞察 → 规则体检」可一键清理（自动存快照可回滚），清理只影响自定义规则'
    }
  }
  if (name === 'imrocket_audit_log') {
    const limit = Math.max(1, Math.min(500, Number(a.limit) || 20))
    const entries = readAuditLog(limit)
    return { ok: true, count: entries.length, entries }
  }
  if (name === 'imrocket_free_sources') {
    return freeSourcesState()
  }
  if (name === 'imrocket_free_source_test') {
    const url = String(a.url || '').trim()
    if (!isAllowedFreeSourceUrl(url)) return { ok: false, error: '链接不合法：仅支持公网 http(s) 地址，且不能内嵌账号密码、不能指向本机/内网/元数据地址', url }
    const started = Date.now()
    const w = await runWorker(['free-test-source', '--url', url], 50000)
    if (!w.workerMissing) {
      const count = Number(w.count) || 0
      const ok = w.ok !== false && count > 0
      return { ok, url, count, ms: Number(w.ms) || (Date.now() - started), via: 'worker', error: ok ? undefined : String(w.error || '解析后没有节点') }
    }
    try {
      const text = await basicFetchText(url, 15000)
      const count = basicCountProxies(text)
      return { ok: count > 0, url, count, ms: Date.now() - started, via: 'basic', error: count ? undefined : '解析后没有节点', note: '基础计数模式（未找到随包 worker，节点格式兼容性可能低于应用内采集）' }
    } catch (e) {
      return { ok: false, url, count: 0, ms: Date.now() - started, via: 'basic', error: String((e && e.message) || e) }
    }
  }
  if (name === 'imrocket_free_sources_import') {
    const rawList = Array.isArray(a.sources) ? a.sources : []
    if (!rawList.length) return { ok: false, error: 'sources 不能为空：至少提供一个 { url, name? } 候选源' }
    if (rawList.length > 40) return { ok: false, error: '一次最多提交 40 个候选源' }
    const file = path.join(imrocketUserDataDir(), 'settings.json')
    const settings = readJsonFile(file, null)
    if (!settings || typeof settings !== 'object') return { ok: false, error: '未找到有效的 settings.json：请先启动一次 iMrocket 应用' }
    const configured = !!(settings.freePool && Array.isArray(settings.freePool.sources))
    const existing = configured ? normalizeFreeSources(settings.freePool.sources) : DEFAULT_FREE_SOURCES.map((x) => ({ ...x, enabled: true }))
    const existingUrls = new Set(existing.map((x) => x.url))
    const added = []
    const skipped = []
    const invalid = []
    for (const item of rawList) {
      const obj = typeof item === 'string' ? { url: item } : (item && typeof item === 'object' ? item : null)
      const url = obj ? String(obj.url || '').trim() : ''
      if (!obj || !isAllowedFreeSourceUrl(url)) { invalid.push({ url, reason: '仅支持公网 http(s) 地址，且不能内嵌账号密码或指向本机/内网/元数据地址' }); continue }
      if (existingUrls.has(url)) { skipped.push({ url, reason: '已存在' }); continue }
      if (existing.length + added.length >= 40) { skipped.push({ url, reason: '已达到 40 条上限' }); continue }
      const name = String(obj.name || '').trim() || url
      const entry = { id: freeSourceId(url), name, url, enabled: obj.enabled !== false }
      existingUrls.add(url)
      added.push(entry)
    }
    const merged = existing.concat(added)
    const dryRun = a.dryRun === true
    if (!dryRun && added.length) {
      settings.freePool = { ...(settings.freePool || {}), sources: merged }
      writeJsonAtomic(file, settings)
    }
    return {
      ok: true, dryRun, added: dryRun ? added : added.map((x) => ({ id: x.id, name: x.name, url: x.url, enabled: x.enabled })),
      skipped, invalid, total: merged.length, maxSources: 40,
      note: added.length
        ? (dryRun ? '仅试运行校验，未写入设置' : '已写入采集源；调用 imrocket_free_pool_collect 或在 iMrocket 免费节点池点击自动采集后生效')
        : '没有新增源（均已存在、无效或达到上限）'
    }
  }
  if (name === 'imrocket_free_pool_collect') {
    const settings = readJsonFile(path.join(imrocketUserDataDir(), 'settings.json'), {}) || {}
    const maxDelayMs = a.maxDelayMs !== undefined
      ? Math.max(0, Math.min(60000, Math.floor(Number(a.maxDelayMs) || 0)))
      : Math.max(0, Number(settings.freePool && settings.freePool.maxDelayMs) || 0)
    let coreRunning = false
    let appRunning = false
    const st = await socketRequest('GET', '/status', null, 5000)
    if (st.status !== 0 && st.json && st.json.ok !== false) { appRunning = true; coreRunning = st.json.coreRunning === true }
    const t0 = Date.now()
    const r = await runWorker(['free-pool', '--max-delay', String(maxDelayMs), '--core-running', coreRunning ? '1' : '0'], 310000)
    if (r.workerMissing) return r
    let rebuild = null
    if (r.ok !== false && appRunning) {
      const rb = await socketRequest('POST', '/rebuild', null, 120000)
      rebuild = { ok: rb.status === 200 && !!(rb.json && rb.json.ok !== false), status: rb.status }
    }
    const srcs = Array.isArray(r.sources) ? r.sources.map((x) => ({ name: String(x.name || x.id || ''), ok: !!x.ok, count: Number(x.count) || 0, ms: Number(x.ms) || 0, error: x.error ? String(x.error) : undefined })) : []
    return {
      ok: r.ok !== false,
      count: Number(r.count) || 0, aliveCount: Number(r.aliveCount) || 0, probed: Number(r.probed) || 0,
      rawCount: Number(r.rawCount) || 0, duplicateCount: Number(r.duplicateCount) || 0, invalidCount: Number(r.invalidCount) || 0,
      filteredByDelay: !!r.filteredByDelay, maxDelayMs, sourceOk: srcs.filter((x) => x.ok).length, sources: srcs,
      note: String(r.note || ''), elapsedMs: Date.now() - t0, coreRunning, appRunning, rebuild,
      error: r.ok === false ? String(r.error || '免费节点采集失败') : undefined
    }
  }
  return { __unknownTool: true, error: '未知工具：' + name }
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return
  const { id, method, params } = msg
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && id !== undefined && id !== null
  // 通知（无 id）不需要响应
  if (!hasId) return
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: SUPPORTED_PROTOCOLS.includes(params && params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false, subscribe: false },
          prompts: { listChanged: false }
        },
        serverInfo: { name: 'imrocket', version: VERSION }
      }
    })
    return
  }
  if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} })
    return
  }
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
    return
  }
  if (method === 'resources/list') {
    send({ jsonrpc: '2.0', id, result: { resources: RESOURCES } })
    return
  }
  if (method === 'resources/read') {
    const uri = String((params && params.uri) || '').trim()
    const meta = RESOURCES.find((r) => r.uri === uri)
    if (!meta) {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: '未知资源：' + uri } })
      return
    }
    const r = await socketRequest('GET', uri === 'imrocket://nodes' ? '/nodes' : '/status')
    if (r.status === 0) {
      send({ jsonrpc: '2.0', id, error: { code: -32000, message: 'iMrocket 未运行或无法连接控制通道' } })
      return
    }
    const payload = r.json || { ok: false, error: '无效响应', raw: r.text }
    send({
      jsonrpc: '2.0', id,
      result: { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(payload, null, 2) }] }
    })
    return
  }
  if (method === 'prompts/list') {
    send({ jsonrpc: '2.0', id, result: { prompts: PROMPTS.map((p) => ({ name: p.name, description: p.description, arguments: [] })) } })
    return
  }
  if (method === 'prompts/get') {
    const pname = String((params && params.name) || '').trim()
    const def = PROMPTS.find((p) => p.name === pname)
    if (!def) {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: '未知提示词：' + pname } })
      return
    }
    send({
      jsonrpc: '2.0', id,
      result: {
        description: def.description,
        messages: [{ role: 'user', content: { type: 'text', text: def.text } }]
      }
    })
    return
  }
  if (method === 'tools/call') {
    const tname = params && params.name
    const targs = params && params.arguments
    try {
      const out = await callTool(String(tname || ''), targs)
      if (out && out.__unknownTool) {
        send({ jsonrpc: '2.0', id, error: { code: -32602, message: out.error } })
        return
      }
      const isError = out && (out.ok === false || out.error)
      send({ jsonrpc: '2.0', id, result: okResult(out, isError) })
    } catch (e) {
      send({ jsonrpc: '2.0', id, result: okResult({ ok: false, error: String((e && e.message) || e) }, true) })
    }
    return
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + String(method) } })
}

if (process.argv.includes('--version')) {
  process.stdout.write(VERSION + '\n')
  process.exit(0)
}

if (process.argv.includes('--print-config')) {
  const launcher = path.join(__dirname, 'imrocket-mcp')
  process.stdout.write(JSON.stringify({
    mcpServers: {
      imrocket: {
        command: launcher,
        args: [],
        env: process.env.IMROCKET_SOCKET ? { IMROCKET_SOCKET: process.env.IMROCKET_SOCKET } : {}
      }
    }
  }, null, 2) + '\n')
  process.exit(0)
}

let inFlight = 0
let stdinEnded = false
let exitScheduled = false

function maybeExitAfterDrain() {
  if (!stdinEnded || inFlight > 0 || exitScheduled) return
  exitScheduled = true
  // 等待 stdout 缓冲写尽后再退出，确保半关闭管道客户端收到全部响应
  setTimeout(() => process.exit(0), 30)
}

function trackMessage(msg) {
  inFlight++
  Promise.resolve()
    .then(() => handleMessage(msg))
    .catch((e) => {
      if (msg && typeof msg === 'object' && msg.id !== undefined) {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String((e && e.message) || e) } })
      }
    })
    .finally(() => {
      inFlight--
      maybeExitAfterDrain()
    })
}

function dispatchRaw(raw) {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return
  try {
    const msg = JSON.parse(trimmed)
    if (Array.isArray(msg)) { for (const m of msg) trackMessage(m) }
    else trackMessage(msg)
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
  }
}

function pump() {
  for (;;) {
    // 尾部空白/空行
    buffer = buffer.replace(/^[\r\n]+/, '')
    if (!buffer) return
    if (/^Content-Length:/i.test(buffer)) {
      const m = buffer.match(/^Content-Length:\s*(\d+)\s*\r?\n/i)
      if (!m) return
      const headerEndCrlf = buffer.indexOf('\r\n\r\n')
      const headerEndLf = buffer.indexOf('\n\n')
      let end = -1
      let sepLen = 0
      if (headerEndCrlf >= 0 && (end < 0 || headerEndCrlf < end)) { end = headerEndCrlf; sepLen = 4 }
      if (headerEndLf >= 0 && (end < 0 || headerEndLf < end)) { end = headerEndLf; sepLen = 2 }
      if (end < 0) return
      const need = Number(m[1])
      const start = end + sepLen
      if (buffer.length < start + need) return
      const body = buffer.slice(start, start + need)
      buffer = buffer.slice(start + need)
      dispatchRaw(body)
      continue
    }
    const idx = buffer.indexOf('\n')
    if (idx < 0) return
    const line = buffer.slice(0, idx).replace(/\r$/, '')
    buffer = buffer.slice(idx + 1)
    dispatchRaw(line)
  }
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => { buffer += chunk; pump() })
process.stdin.on('end', () => {
  stdinEnded = true
  // 处理 EOF 前最后一条无换行残留的 JSON 请求
  if (buffer.trim()) { const rest = buffer; buffer = ''; dispatchRaw(rest) }
  // 不在途请求全部完成前退出（半关闭 stdin 的批量客户端依赖全部响应返回）
  maybeExitAfterDrain()
})
// 兜底超时：与最长工具 socket 超时（120s autoheal）对齐，仅当底层句柄异常悬挂时才触发
setTimeout(() => { if (inFlight === 0) process.exit(0) }, 330000).unref()