/**
 * 本机 CLI 控制通道：只在 userData 目录下监听 Unix Socket（不开放 TCP 端口），
 * 供 `imrocket status|on|off|mode <x>|node <name>|delay <name>|best` 给 Raycast / Alfred / Shortcuts / 本地 MCP 调用。
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

export interface ControlDeps {
  getStatus: () => Promise<Record<string, any>> | Record<string, any>
  on: () => Promise<{ ok: boolean; message?: string }> | { ok: boolean; message?: string }
  off: () => Promise<{ ok: boolean; message?: string }> | { ok: boolean; message?: string }
  setMode: (mode: string) => Promise<{ ok: boolean; message?: string }> | { ok: boolean; message?: string }
  selectNode: (name: string) => Promise<{ ok: boolean; message?: string }> | { ok: boolean; message?: string }
  /** 可选：列出当前策略组节点（供原生菜单栏 / MCP 选择节点） */
  getNodes?: () => Promise<Record<string, any>> | Record<string, any>
  /** 可选：唤起主窗口 */
  show?: () => Promise<{ ok: boolean; message?: string }> | { ok: boolean; message?: string }
  /** 可选：实测指定节点延迟（毫秒），给 AI 智能体判断当前节点质量 */
  testDelay?: (name: string) => Promise<Record<string, any>> | Record<string, any>
  /** 可选：实测 PROXY 组全部节点延迟并自动切到最低延迟节点 */
  pickFastest?: () => Promise<Record<string, any>> | Record<string, any>
  /** 可选：只测速不切换，返回节点健康巡检报告 */
  nodeHealth?: (limit?: number) => Promise<Record<string, any>> | Record<string, any>
  /** 可选：一键自愈（诊断 → 修复 → 回读） */
  autoHeal?: () => Promise<Record<string, any>> | Record<string, any>
  /** 可选：自愈守护统计 */
  getGuard?: () => Promise<Record<string, any>> | Record<string, any>
  /** 可选：流量账本查询 / 规则流量归因 / 规则清理应用 / 审计日志 */
  flowQuery?: (params: Record<string, string>) => Promise<Record<string, any>> | Record<string, any>
  ruleAttribution?: (params: Record<string, string>) => Promise<Record<string, any>> | Record<string, any>
  ruleApply?: (params: Record<string, string>) => Promise<Record<string, any>> | Record<string, any>
  auditLog?: (params: Record<string, string>) => Promise<Record<string, any>> | Record<string, any>
  /** 可选：读取/修改智能选优策略、导入订阅或节点来源（MCP 与 CLI 共用） */
  getPolicy?: () => Promise<Record<string, any>> | Record<string, any>
  setPolicy?: (params: Record<string, string>) => Promise<Record<string, any>> | Record<string, any>
  importSource?: (params: Record<string, string>) => Promise<Record<string, any>> | Record<string, any>
}

export interface ControlRequest {
  action: 'status' | 'on' | 'off' | 'mode' | 'node' | 'nodes' | 'show' | 'delay' | 'best' | 'health' | 'autoheal' | 'guard' | 'ping' | 'flow' | 'rule-attribution' | 'rule-apply' | 'audit-log' | 'policy' | 'import' | 'unknown'
  arg: string
  method: string
  /** 原始查询参数 / JSON 请求体扁平化参数（新增，旧 action 可忽略） */
  params: Record<string, string>
}

export const CONTROL_MODES = ['rule', 'global', 'direct', 'scene'] as const

function flattenParams(u: URL, bodyText: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of u.searchParams.entries()) out[k] = v
  const raw = String(bodyText || '').trim()
  if (raw) {
    if (raw.startsWith('{') || raw.startsWith('[')) {
      try {
        const o = JSON.parse(raw)
        if (o && typeof o === 'object' && !Array.isArray(o)) {
          for (const [k, v] of Object.entries(o)) {
            if (v === undefined || v === null) continue
            out[k] = typeof v === 'string' ? v : JSON.stringify(v)
          }
        }
      } catch { /* 非 JSON 体按表单处理 */ }
    } else {
      for (const [k, v] of new URLSearchParams(raw).entries()) if (k) out[k] = v
    }
  }
  return out
}

/** 解析 HTTP 路径：兼容 /mode/rule 与 /mode?value=rule、/node?name=xxx */
export function parseControlRequest(method: string, rawUrl: string, bodyText = ''): ControlRequest {
  const m = String(method || 'GET').toUpperCase()
  let u: URL
  try { u = new URL(String(rawUrl || '/'), 'http://localhost') } catch { return { action: 'unknown', arg: '', method: m, params: {} } }
  const parts = u.pathname.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p) } catch { return p } })
  const head = (parts[0] || '').toLowerCase()
  const form = new URLSearchParams(String(bodyText || ''))
  const q = u.searchParams.get('value') || u.searchParams.get('name') || u.searchParams.get('mode') || form.get('value') || form.get('name') || form.get('mode') || ''
  const params = flattenParams(u, bodyText)
  if (head === 'status' && m === 'GET') return { action: 'status', arg: '', method: m, params }
  if (head === 'ping' && m === 'GET') return { action: 'ping', arg: '', method: m, params }
  if (head === 'nodes' && m === 'GET') return { action: 'nodes', arg: '', method: m, params }
  if (head === 'show' && (m === 'POST' || m === 'GET')) return { action: 'show', arg: '', method: m, params }
  if ((head === 'on' || head === 'off') && (m === 'POST' || m === 'GET')) return { action: head as 'on' | 'off', arg: '', method: m, params }
  if (head === 'mode' && (m === 'POST' || m === 'GET')) return { action: 'mode', arg: String(parts[1] || q || '').trim().toLowerCase(), method: m, params }
  if (head === 'node' && (m === 'POST' || m === 'GET')) return { action: 'node', arg: String(parts[1] || q || '').trim(), method: m, params }
  if (head === 'delay' && (m === 'POST' || m === 'GET')) return { action: 'delay', arg: String(parts[1] || q || u.searchParams.get('node') || '').trim(), method: m, params }
  if (head === 'best' && (m === 'POST' || m === 'GET')) return { action: 'best', arg: '', method: m, params }
  if (head === 'health' && (m === 'POST' || m === 'GET')) return { action: 'health', arg: String(u.searchParams.get('limit') || form.get('limit') || '').trim(), method: m, params }
  if (head === 'autoheal' && (m === 'POST' || m === 'GET')) return { action: 'autoheal', arg: '', method: m, params }
  if (head === 'guard' && (m === 'GET')) return { action: 'guard', arg: '', method: m, params }
  if (head === 'policy' && (m === 'GET' || m === 'POST')) return { action: 'policy', arg: '', method: m, params }
  if (head === 'import' && (m === 'POST' || m === 'GET')) return { action: 'import', arg: '', method: m, params }
  // 流量账本 / 规则归因 / 规则清理 / 审计日志
  if (head === 'flow' && (parts[1] || 'query').toLowerCase() === 'query' && m === 'GET') return { action: 'flow', arg: '', method: m, params }
  if (head === 'rules' && (parts[1] || '').toLowerCase() === 'attribution' && m === 'GET') return { action: 'rule-attribution', arg: '', method: m, params }
  if (head === 'rules' && (parts[1] || '').toLowerCase() === 'apply' && m === 'POST') return { action: 'rule-apply', arg: '', method: m, params }
  if (head === 'audit' && ['', 'log'].includes((parts[1] || '').toLowerCase()) && m === 'GET') return { action: 'audit-log', arg: '', method: m, params }
  return { action: 'unknown', arg: '', method: m, params }
}

export function controlSocketPath(userDataDir: string, env: NodeJS.ProcessEnv = process.env): string {
  return String(env.IMROCKET_SOCKET || '').trim() || path.join(userDataDir, 'imrocket-control.sock')
}

export async function handleControlRequest(req: ControlRequest, deps: ControlDeps): Promise<{ status: number; body: Record<string, any> }> {
  try {
    if (req.action === 'ping') return { status: 200, body: { ok: true, service: 'imrocket', pid: process.pid } }
    if (req.action === 'status') {
      const status = await deps.getStatus()
      return { status: 200, body: { ok: true, ...status } }
    }
    if (req.action === 'on') {
      const r = await deps.on()
      return { status: r.ok ? 200 : 500, body: { ...r, ok: !!r.ok } }
    }
    if (req.action === 'off') {
      const r = await deps.off()
      return { status: r.ok ? 200 : 500, body: { ...r, ok: !!r.ok } }
    }
    if (req.action === 'mode') {
      if (!CONTROL_MODES.includes(req.arg as any)) {
        return { status: 400, body: { ok: false, message: '用法：imrocket mode <rule|global|direct|scene>' } }
      }
      const r = await deps.setMode(req.arg)
      return { status: r.ok ? 200 : 500, body: { ...r, ok: !!r.ok } }
    }
    if (req.action === 'nodes') {
      if (!deps.getNodes) return { status: 501, body: { ok: false, message: '当前版本不支持节点列表' } }
      const out = await deps.getNodes()
      return { status: 200, body: { ok: true, ...out } }
    }
    if (req.action === 'show') {
      if (!deps.show) return { status: 501, body: { ok: false, message: '当前版本不支持唤起窗口' } }
      const r = await deps.show()
      return { status: r.ok ? 200 : 500, body: { ...r, ok: !!r.ok } }
    }
    if (req.action === 'node') {
      if (!req.arg) return { status: 400, body: { ok: false, message: '用法：imrocket node <节点名>' } }
      const r = await deps.selectNode(req.arg)
      return { status: r.ok ? 200 : 500, body: { ...r, ok: !!r.ok } }
    }
    if (req.action === 'delay') {
      if (!deps.testDelay) return { status: 501, body: { ok: false, message: '当前版本不支持节点延迟测试' } }
      if (!req.arg) return { status: 400, body: { ok: false, message: '用法：imrocket delay <节点名>' } }
      const r = await deps.testDelay(req.arg)
      return { status: r.ok === false ? 500 : 200, body: { ok: r.ok !== false, ...r } }
    }
    if (req.action === 'best') {
      if (!deps.pickFastest) return { status: 501, body: { ok: false, message: '当前版本不支持自动选优' } }
      const r = await deps.pickFastest()
      return { status: r.ok === false ? 500 : 200, body: { ok: r.ok !== false, ...r } }
    }
    if (req.action === 'health') {
      if (!deps.nodeHealth) return { status: 501, body: { ok: false, message: '当前版本不支持节点健康巡检' } }
      const limitNum = Number(req.arg)
      const limit = Number.isFinite(limitNum) && limitNum > 0 ? Math.max(1, Math.min(200, Math.floor(limitNum))) : 10
      const r = await deps.nodeHealth(limit)
      return { status: r.ok === false ? 500 : 200, body: { ok: r.ok !== false, ...r } }
    }
    if (req.action === 'autoheal') {
      if (!deps.autoHeal) return { status: 501, body: { ok: false, message: '当前版本不支持一键自愈' } }
      const r = await deps.autoHeal()
      // 自愈工具本身执行成功即 HTTP 200；是否修好由 repaired / finalStatus 表达，方便 AI 区分“调用失败”和“修不好”
      return { status: 200, body: { ok: true, ...r } }
    }
    if (req.action === 'guard') {
      if (!deps.getGuard) return { status: 501, body: { ok: false, message: '当前版本不支持守护统计' } }
      const r = await deps.getGuard()
      return { status: 200, body: { ok: true, ...r } }
    }
    if (req.action === 'flow') {
      if (!deps.flowQuery) return { status: 501, body: { ok: false, message: '当前版本不支持流量账本查询' } }
      const r = await deps.flowQuery(req.params || {})
      return { status: r.ok === false ? 400 : 200, body: { ok: r.ok !== false, ...r } }
    }
    if (req.action === 'rule-attribution') {
      if (!deps.ruleAttribution) return { status: 501, body: { ok: false, message: '当前版本不支持规则流量归因' } }
      const r = await deps.ruleAttribution(req.params || {})
      return { status: r.ok === false ? 400 : 200, body: { ok: r.ok !== false, ...r } }
    }
    if (req.action === 'rule-apply') {
      if (!deps.ruleApply) return { status: 501, body: { ok: false, message: '当前版本不支持规则清理应用' } }
      const r = await deps.ruleApply(req.params || {})
      return { status: r.ok === false ? 500 : 200, body: { ok: r.ok !== false, ...r } }
    }
    if (req.action === 'audit-log') {
      if (!deps.auditLog) return { status: 501, body: { ok: false, message: '当前版本不支持审计日志' } }
      const r = await deps.auditLog(req.params || {})
      return { status: 200, body: { ok: true, ...r } }
    }
    if (req.action === 'policy') {
      if (req.method === 'GET' && !Object.keys(req.params || {}).some((k) => k === 'smartPickGroup' || k === 'smartPickCross')) {
        if (!deps.getPolicy) return { status: 501, body: { ok: false, message: '当前版本不支持策略读取' } }
        const r = await deps.getPolicy()
        return { status: 200, body: { ok: true, ...r } }
      }
      if (!deps.setPolicy) return { status: 501, body: { ok: false, message: '当前版本不支持策略配置' } }
      const r = await deps.setPolicy(req.params || {})
      return { status: r.ok === false ? 400 : 200, body: { ok: r.ok !== false, ...r } }
    }
    if (req.action === 'import') {
      if (!deps.importSource) return { status: 501, body: { ok: false, message: '当前版本不支持来源导入' } }
      const content = String(req.params.content || req.params.url || '').trim()
      if (!content) return { status: 400, body: { ok: false, message: '缺少 content（订阅地址 / 单节点分享链接 / Base64 内容）' } }
      const r = await deps.importSource(req.params || {})
      return { status: r.ok === false ? 500 : 200, body: { ...r, ok: r.ok !== false } }
    }
    return { status: 404, body: { ok: false, message: '未知命令' } }
  } catch (e: any) {
    return { status: 500, body: { ok: false, message: String((e && e.message) || e) } }
  }
}

export function startControlServer(sockPath: string, deps: ControlDeps): http.Server {
  try { if (fs.existsSync(sockPath)) fs.unlinkSync(sockPath) } catch { /* ignore */ }
  fs.mkdirSync(path.dirname(sockPath), { recursive: true, mode: 0o700 })
  // 目录本身收紧到 0700：即使 Socket 创建瞬间 umask 宽松，同机其他用户也无法进入目录连接
  try { fs.chmodSync(path.dirname(sockPath), 0o700) } catch { /* ignore */ }
  const MAX_BODY = 64 * 1024
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    let size = 0
    let aborted = false
    req.on('data', (c) => {
      if (aborted) return
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(String(c))
      size += buf.length
      if (size > MAX_BODY) {
        aborted = true
        res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, message: '请求体过大' }))
        req.resume()
        return
      }
      chunks.push(buf)
    })
    req.on('end', async () => {
      if (aborted) return
      const bodyText = Buffer.concat(chunks).toString('utf-8')
      const reqInfo = parseControlRequest(req.method || 'GET', req.url || '/', bodyText)
      const out = await handleControlRequest(reqInfo, deps)
      const body = JSON.stringify(out.body)
      res.writeHead(out.status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) })
      res.end(body)
    })
  })
  server.on('error', (e) => { console.error('[control] Unix Socket 监听失败：', (e && e.message) || e) })
  server.listen(sockPath, () => {
    try { fs.chmodSync(sockPath, 0o600) } catch { /* ignore */ }
  })
  return server
}
