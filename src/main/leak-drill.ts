/**
 * v0.7.0 隐私泄漏演练引擎（主进程）
 *
 * 设计目标：
 *  - 把「系统接管 / 代理出口 / DNS 泄漏 / DNS 加密策略 / IPv6 泄漏 / WebRTC 泄漏」
 *    拆成 6 个固定顺序的单项检查，汇总成一份可落盘、可导出 Markdown 的报告；
 *  - 单项检查内部全部 try/catch 兜底，任何一项失败都不允许抛出，避免演练把主进程带崩；
 *  - 探测函数全部可依赖注入（deps），离线单测用 fake + 本机假服务器即可验证，不访问外网。
 *
 * 注意：本模块不 import electron；落盘路径由调用方传入。
 */
import fs from 'node:fs'
import path from 'node:path'
import dns from 'node:dns'
import { execFile } from 'node:child_process'
import {
  fetchTraceDirect,
  fetchTraceViaProxy,
  parseScutilProxy,
  auditDnsPolicy,
  evaluateIpv6Leak,
  type TraceInfo
} from './detect'
import { DEFAULT_MIXED_PORT } from './defaults'

/** 单项检查状态：通过 / 提醒 / 风险 / 跳过 */
export type LeakStatus = 'pass' | 'warn' | 'fail' | 'skip'

/** 单项检查结果 */
export interface LeakCheck {
  id: string
  title: string
  status: LeakStatus
  /** 一句话中文结论，直接展示在列表里 */
  summary: string
  /** 补充说明（策略明细、失败原因等） */
  detail?: string
  /** 证据键值对：IP、地区、原始错误等 */
  evidence: Record<string, any>
  /** 单项耗时（毫秒） */
  ms: number
}

/** 报告快照环境信息 */
export interface LeakEnv {
  coreRunning: boolean
  sysProxyOn: boolean
  sysProxyPort: string | number
  tunEnabled: boolean
  mixedPort: number
  directIp: string
  proxyIp: string
  proxyLoc: string
}

/** 汇总报告 */
export interface LeakReport {
  id: string
  ts: number
  grade: 'ok' | 'warn' | 'fail'
  score: number
  summary: string
  checks: LeakCheck[]
  env: LeakEnv
}

/** 系统 DNS 出口探测结果 */
export interface DnsEgress {
  ok: boolean
  ip: string
  raw: string
  ms: number
  error?: string
}

/** WebRTC 探测结果（主进程侧由渲染层探测后回传，或注入 fake） */
export interface WebRtcProbe {
  ok: boolean
  srflx: string[]
  host: string[]
  ms: number
  error?: string
}

/** 可注入的依赖集合：单测逐项替换；生产环境全部走默认实现 */
export interface LeakDrillDeps {
  /** 注入 DNS TXT 解析（默认 dns.promises.resolveTxt） */
  resolveTxt: (host: string) => Promise<string[][]>
  /** 注入系统代理状态读取（默认 execFile scutil --proxy） */
  getSystemProxyState: () => Promise<{ on: boolean; port: string | number }>
  /** 注入直连出口探测（默认 fetchTraceDirect） */
  fetchDirect: (url: string, timeoutMs: number) => Promise<TraceInfo>
  /** 注入经本机代理出口探测（默认 fetchTraceViaProxy） */
  fetchProxy: (port: number, url: string, timeoutMs: number) => Promise<TraceInfo>
  /** 注入 DNS 出口探测（默认 probeSystemDnsEgress） */
  probeDns: () => Promise<DnsEgress>
  /** 注入 WebRTC 探测结果（渲染层探测后回传；未提供则该项 skip） */
  probeWebRtc: () => Promise<WebRtcProbe>
}

/** 默认 trace 地址与超时 */
const TRACE_URL = 'https://www.cloudflare.com/cdn-cgi/trace'
const DIRECT_TIMEOUT = 3500
const PROXY_TIMEOUT = 4000
const DNS_TIMEOUT = 4000

/* ------------------------------------------------------------------ */
/* IP 解析与比对                                                       */
/* ------------------------------------------------------------------ */

/** 提取字符串中的第一个合法 IPv4（兼容末尾带 /24 这类前缀长度） */
function extractIpv4(token: string): string {
  const re = /(?:\d{1,3}\.){3}\d{1,3}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(token))) {
    const parts = m[0].split('.')
    if (parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) return m[0]
  }
  return ''
}

/**
 * 解析 dns.promises.resolveTxt('o-o.myaddr.l.google.com') 的结果。
 * 记录形态：
 *  - 普通记录：`"1.2.3.4"`（也可能是多段字符串拼接：`"1.2.3." "4"`）
 *  - EDNS0 客户端子网行：`"edns0-client-subnet 171.83.39.0/24"`
 * 优先取 edns0-client-subnet 行里的 IPv4，否则取第一条合法 IP；都没有返回 ''。
 */
export function parseWhoamiTxt(records: string[][] | string[]): string {
  if (!Array.isArray(records)) return ''
  const lines: string[] = []
  for (const rec of records) {
    // resolveTxt 的元素既可能是数组（多段拼接，每段各带引号），也可能直接是字符串
    if (Array.isArray(rec)) {
      lines.push(rec.map((s) => String(s).trim().replace(/"/g, '')).join(''))
    } else {
      lines.push(String(rec).replace(/"/g, ''))
    }
  }
  const cleaned = lines.map((r) => r.trim())
  // 1) 优先 EDNS0 行里的 IPv4
  for (const line of cleaned) {
    const m = line.match(/edns0-client-subnet\s+([^\s]+)/i)
    if (m) {
      const ipv4 = extractIpv4(m[1])
      if (ipv4) return ipv4
    }
  }
  // 2) 否则取第一条合法 IP
  for (const line of cleaned) {
    const ipv4 = extractIpv4(line)
    if (ipv4) return ipv4
  }
  return ''
}

/** 规范化 IPv4-mapped IPv6（去掉 ::ffff: 前缀）、转小写、去首尾空白 */
function normalizeIp(ip: string): string {
  return String(ip || '').trim().toLowerCase().replace(/^::ffff:/, '')
}

/**
 * 判断两个出口 IP 是否视为同一出口：
 *  - 规范化后完全相等 → true；
 *  - 同为 IPv4 且 /24 网段相同 → true；
 *  - 其余情况 false。
 */
export function sameExitIp(a: string, b: string): boolean {
  const x = normalizeIp(a)
  const y = normalizeIp(b)
  if (!x || !y) return false
  if (x === y) return true
  const px = x.split('.')
  const py = y.split('.')
  if (px.length === 4 && py.length === 4) {
    return px.slice(0, 3).join('.') === py.slice(0, 3).join('.')
  }
  return false
}

/* ------------------------------------------------------------------ */
/* DNS 出口探测                                                        */
/* ------------------------------------------------------------------ */

/** 默认系统代理状态读取：macOS scutil --proxy */
function defaultSystemProxyState(): Promise<{ on: boolean; port: string | number }> {
  return new Promise((resolve) => {
    execFile('scutil', ['--proxy'], { timeout: 2000 }, (err, stdout) => {
      if (err) { resolve({ on: false, port: '' }); return }
      resolve(parseScutilProxy(String(stdout || '')))
    })
  })
}

/**
 * 探测系统 DNS 出口：查询 Google whoami TXT，解析出本机看到的出口 IP。
 * 异常不抛，统一返回 ok:false + error。
 */
export function probeSystemDnsEgress(deps?: {
  resolveTxt?: (host: string) => Promise<string[][]>
}): Promise<DnsEgress> {
  const started = Date.now()
  const resolver = deps?.resolveTxt ?? ((host: string) => dns.promises.resolveTxt(host) as Promise<string[][]>)
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => finish({ ok: false, ip: '', raw: '', ms: Date.now() - started, error: 'timeout' }), DNS_TIMEOUT)
    function finish(r: DnsEgress): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(r)
    }
    resolver('o-o.myaddr.l.google.com')
      .then((records) => {
        const raw = JSON.stringify(records)
        const ip = parseWhoamiTxt(records)
        if (ip) finish({ ok: true, ip, raw, ms: Date.now() - started })
        else finish({ ok: false, ip, raw, ms: Date.now() - started, error: '未解析到出口 IP' })
      })
      .catch((e: any) => {
        finish({ ok: false, ip: '', raw: '', ms: Date.now() - started, error: String(e && (e.code || e.message) || e) })
      })
  })
}

/* ------------------------------------------------------------------ */
/* 报告汇总                                                            */
/* ------------------------------------------------------------------ */

/** 报告 id：稳定可追溯（时间戳 + 随机串） */
function makeReportId(ts: number): string {
  return 'lr-' + ts + '-' + Math.random().toString(36).slice(2, 8)
}

/**
 * 由单项检查列表汇总报告：
 *  - 任一 fail → grade 'fail'；否则任一 warn → grade 'warn'；否则 'ok'（skip 不计 warn）；
 *  - score = max(0, 100 - fail 数 * 20 - warn 数 * 8)。
 */
export function buildLeakReport(checks: LeakCheck[], env?: Partial<LeakEnv>, now?: number): LeakReport {
  const ts = now ?? Date.now()
  const failCount = checks.filter((c) => c.status === 'fail').length
  const warnCount = checks.filter((c) => c.status === 'warn').length
  const passCount = checks.filter((c) => c.status === 'pass').length
  const skipCount = checks.filter((c) => c.status === 'skip').length
  const grade: LeakReport['grade'] = failCount > 0 ? 'fail' : (warnCount > 0 ? 'warn' : 'ok')
  const score = Math.max(0, 100 - failCount * 20 - warnCount * 8)

  let summary: string
  if (grade === 'fail') {
    const fails = checks.filter((c) => c.status === 'fail').map((c) => c.summary)
    summary = `发现 ${failCount} 项风险：` + fails.join('；')
  } else if (grade === 'warn') {
    const warns = checks.filter((c) => c.status === 'warn').map((c) => c.summary)
    summary = `发现 ${warnCount} 项提醒：` + warns.join('；')
  } else {
    summary = `泄漏演练通过：${passCount} 项通过${skipCount ? `、${skipCount} 项跳过` : ''}`
  }

  const fullEnv: LeakEnv = {
    coreRunning: !!env?.coreRunning,
    sysProxyOn: !!env?.sysProxyOn,
    sysProxyPort: env?.sysProxyPort ?? '',
    tunEnabled: !!env?.tunEnabled,
    mixedPort: Number(env?.mixedPort || 0),
    directIp: env?.directIp ?? '',
    proxyIp: env?.proxyIp ?? '',
    proxyLoc: env?.proxyLoc ?? ''
  }

  return { id: makeReportId(ts), ts, grade, score, summary, checks, env: fullEnv }
}

/** 状态 → 中文展示名 */
function statusLabel(status: LeakStatus): string {
  switch (status) {
    case 'pass': return '通过'
    case 'warn': return '提醒'
    case 'fail': return '风险'
    case 'skip': return '跳过'
  }
}

/** 证据值格式化：数组/对象展开为文本，整体包进 code */
function formatEvidenceValue(v: any): string {
  if (v === null || v === undefined) return ''
  if (Array.isArray(v)) return v.join(', ')
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

/** 证据键值对 → Markdown 表格单元格文本（code 写法，换行用 <br>） */
function evidenceToMarkdown(evidence: Record<string, any>): string {
  const entries = Object.entries(evidence || {}).filter(([, v]) => v !== '' && v !== undefined)
  if (!entries.length) return '—'
  return entries.map(([k, v]) => `\`${k}=${formatEvidenceValue(v)}\``).join('<br>')
}

/**
 * 生成中文 Markdown 报告：标题、时间、grade/score、逐项表格（检查项/状态/说明/证据）。
 */
/** 总评等级（ok/warn/fail）→ 中文标签 */
function gradeLabel(grade: LeakReport['grade']): string {
  switch (grade) {
    case 'ok': return '通过'
    case 'warn': return '有提醒'
    case 'fail': return '发现风险'
  }
}

export function buildLeakReportMarkdown(report: LeakReport): string {
  const time = new Date(report.ts).toLocaleString('zh-CN', { hour12: false })
  const lines: string[] = []
  lines.push('# 隐私泄漏演练报告')
  lines.push('')
  lines.push(`- 报告编号：\`${report.id}\``)
  lines.push(`- 演练时间：${time}`)
  lines.push(`- 结论：**${gradeLabel(report.grade)}**（评分 ${report.score}）`)
  lines.push(`- 摘要：${report.summary}`)
  lines.push('')
  lines.push('| 检查项 | 状态 | 说明 | 证据 |')
  lines.push('| --- | --- | --- | --- |')
  for (const c of report.checks) {
    const summary = (c.detail ? c.summary + '（' + c.detail + '）' : c.summary).replace(/\|/g, '\\|')
    lines.push(`| ${c.title} | ${statusLabel(c.status)} | ${summary} | ${evidenceToMarkdown(c.evidence)} |`)
  }
  lines.push('')
  return lines.join('\n')
}

/* ------------------------------------------------------------------ */
/* 单项检查（全部 try/catch 兜底，绝不抛出）                           */
/* ------------------------------------------------------------------ */

interface DrillContext {
  settings: any
  coreRunning: boolean
  mixedPort: number
  deps: Partial<LeakDrillDeps>
  direct: TraceInfo
  proxy: TraceInfo
  sysProxy: { on: boolean; port: string | number }
}

/** 检查 1：系统接管（TUN 全量 / 系统代理指向本机端口） */
async function checkPolicy(ctx: DrillContext): Promise<LeakCheck> {
  const t0 = Date.now()
  const { settings, sysProxy } = ctx
  const tunEnabled = !!(settings?.tun?.enable)
  const evidence: Record<string, any> = {
    sysProxyOn: sysProxy.on,
    sysProxyPort: sysProxy.port,
    tun: tunEnabled,
    mixedPort: ctx.mixedPort
  }
  let status: LeakCheck['status']
  let summary: string
  let detail: string | undefined
  if (tunEnabled) {
    status = 'pass'
    summary = 'TUN 模式接管全部流量'
  } else if (sysProxy.on && String(sysProxy.port) === String(ctx.mixedPort)) {
    status = 'pass'
    summary = '系统代理已指向本机端口'
  } else if (sysProxy.on) {
    status = 'fail'
    summary = '系统代理指向端口 ' + sysProxy.port + '，与混合端口 ' + ctx.mixedPort + ' 不一致'
  } else {
    status = 'warn'
    summary = '未接管系统流量（仅手动代理/直连）'
    detail = '系统代理未开启，TUN 也未启用，浏览器等应用可能直连造成泄漏'
  }
  return { id: 'policy', title: '系统接管', status, summary, detail, evidence, ms: Date.now() - t0 }
}

/** 检查 2：代理出口与直连出口一致性 */
async function checkExitConsistency(ctx: DrillContext): Promise<LeakCheck> {
  const t0 = Date.now()
  const { direct, proxy, coreRunning } = ctx
  const evidence: Record<string, any> = {
    directIp: direct.ip,
    proxyIp: proxy.ip,
    proxyLoc: proxy.loc,
    coreRunning
  }
  let status: LeakCheck['status']
  let summary: string
  let detail: string | undefined
  if (direct.ok && proxy.ok) {
    if (sameExitIp(direct.ip, proxy.ip)) {
      status = 'fail'
      summary = '代理出口与直连相同，代理未生效'
      detail = '直连与代理出口 IP 同为 ' + proxy.ip + '，流量可能未经过代理链路'
    } else {
      status = 'pass'
      summary = '代理出口已切换到不同 IP'
      detail = '直连 ' + direct.ip + ' → 代理 ' + proxy.ip + (proxy.loc ? '（' + proxy.loc + '）' : '')
    }
  } else {
    status = 'warn'
    summary = coreRunning ? '代理出口探测失败，无法核对一致性' : '内核未运行，未探测代理出口'
    detail = proxy.error || direct.error
    evidence.error = proxy.error || direct.error || (coreRunning ? '出口探测失败' : '内核未运行')
  }
  return { id: 'exit-consistency', title: '出口一致性', status, summary, detail, evidence, ms: Date.now() - t0 }
}

/** 检查 3：系统 DNS 出口与代理出口一致性 */
async function checkDnsLeak(ctx: DrillContext): Promise<LeakCheck> {
  const t0 = Date.now()
  const resolver = ctx.deps.probeDns ? await ctx.deps.probeDns() : await probeSystemDnsEgress({ resolveTxt: ctx.deps.resolveTxt })
  const proxyIp = ctx.proxy.ok ? ctx.proxy.ip : ''
  const evidence: Record<string, any> = { dnsIp: resolver.ip, proxyIp }
  let status: LeakCheck['status']
  let summary: string
  let detail: string | undefined
  if (!proxyIp) {
    status = 'skip'
    summary = '无代理出口，跳过 DNS 出口一致性判定'
    detail = resolver.error
  } else if (!resolver.ok) {
    status = 'skip'
    summary = '系统 DNS 出口探测失败'
    detail = resolver.error
    evidence.error = resolver.error
  } else if (sameExitIp(resolver.ip, proxyIp)) {
    status = 'pass'
    summary = '系统 DNS 出口与代理出口一致'
    detail = 'DNS 解析出口 ' + resolver.ip + ' 与代理出口 ' + proxyIp + ' 相同'
  } else {
    status = 'warn'
    summary = `系统 DNS 解析出口 (${resolver.ip}) 与代理出口 (${proxyIp}) 不一致，域名可能未经过代理`
    evidence.error = 'dns-exit-mismatch'
  }
  return { id: 'dns-leak', title: 'DNS 出口泄漏', status, summary, detail, evidence, ms: Date.now() - t0 }
}

/** 检查 4：DNS 加密策略（DoH/DoT/DoQ 覆盖） */
async function checkDnsPolicy(ctx: DrillContext): Promise<LeakCheck> {
  const t0 = Date.now()
  const audit = auditDnsPolicy(ctx.settings?.dns)
  const evidence: Record<string, any> = { mode: audit.mode, servers: audit.servers, encryptedCount: audit.encryptedCount, plainCount: audit.plainCount }
  let status: LeakCheck['status']
  let summary: string
  if (audit.mode === 'encrypted') {
    status = 'pass'
    summary = 'DNS 上游全部加密（DoH/DoT/DoQ）'
  } else if (audit.mode === 'off') {
    status = 'fail'
    summary = 'DNS 模块已关闭，域名可能由系统或代理解析'
  } else {
    status = 'warn'
    summary = audit.mode === 'partial' ? '部分 DNS 上游仍为明文' : 'DNS 上游为明文'
  }
  return { id: 'dns-policy', title: 'DNS 加密策略', status, summary, detail: audit.detail, evidence, ms: Date.now() - t0 }
}

/** 检查 5：IPv6 泄漏风险 */
async function checkIpv6Leak(ctx: DrillContext): Promise<LeakCheck> {
  const t0 = Date.now()
  const audit = evaluateIpv6Leak(ctx.settings, ctx.direct, ctx.proxy)
  const evidence: Record<string, any> = {
    ipv6Enabled: audit.enabled,
    tunEnabled: audit.tunEnabled,
    directVersion: audit.directVersion,
    proxyVersion: audit.proxyVersion
  }
  let status: LeakCheck['status']
  let summary: string
  if (audit.risk) {
    status = 'warn'
    summary = '存在 IPv6 绕过代理的泄漏风险'
  } else if (!ctx.direct.ok) {
    status = 'skip'
    summary = '直连出口探测失败，暂无法判断 IPv6 风险'
  } else {
    status = 'pass'
    summary = audit.enabled ? '已允许 IPv6 解析与转发' : 'IPv6 已关闭，直连出口为 IPv4'
  }
  return { id: 'ipv6-leak', title: 'IPv6 泄漏', status, summary, detail: audit.detail, evidence, ms: Date.now() - t0 }
}

/** 检查 6：WebRTC STUN 是否暴露未经代理的公网 IP */
async function checkWebRtc(ctx: DrillContext): Promise<LeakCheck> {
  const t0 = Date.now()
  const evidence: Record<string, any> = {}
  let status: LeakCheck['status']
  let summary: string
  let detail: string | undefined

  if (!ctx.deps.probeWebRtc) {
    return { id: 'webrtc', title: 'WebRTC 泄漏', status: 'skip', summary: '未执行 WebRTC 探测', detail, evidence, ms: Date.now() - t0 }
  }
  let probe: WebRtcProbe
  try {
    probe = await ctx.deps.probeWebRtc()
  } catch (e: any) {
    probe = { ok: false, srflx: [], host: [], ms: Date.now() - t0, error: String(e && e.message || e) }
  }
  evidence.srflx = probe.srflx
  evidence.host = probe.host
  if (!probe.ok) {
    status = 'skip'
    summary = 'WebRTC 探测失败'
    detail = probe.error
    evidence.error = probe.error
    return { id: 'webrtc', title: 'WebRTC 泄漏', status, summary, detail, evidence, ms: Date.now() - t0 }
  }
  const proxyIp = ctx.proxy.ok ? ctx.proxy.ip : ''
  const exposed = proxyIp
    ? probe.srflx.filter((ip) => !sameExitIp(ip, proxyIp))
    : probe.srflx.slice()
  if (exposed.length > 0) {
    status = 'warn'
    summary = 'WebRTC STUN 暴露公网 IP ' + exposed.join('、') + '（未经代理）'
    detail = proxyIp ? '代理出口 ' + proxyIp + '，但 STUN 收集到不同的公网候选地址' : '无代理出口，STUN 候选地址视为暴露'
  } else {
    status = 'pass'
    summary = probe.srflx.length ? 'WebRTC 公网候选与代理出口一致' : '未收集到 WebRTC 公网候选地址'
  }
  return { id: 'webrtc', title: 'WebRTC 泄漏', status, summary, detail, evidence, ms: Date.now() - t0 }
}

/** 兜底单项：检查内部抛错时降级为 warn/skip，保证报告不中断 */
function fallbackCheck(id: string, title: string, err: any, t0: number): LeakCheck {
  const msg = String(err && (err.message || err) || '未知错误')
  return {
    id,
    title,
    status: 'warn',
    summary: '「' + title + '」检查异常：' + msg,
    detail: '单项检查已兜底，不影响其余演练项',
    evidence: { error: msg },
    ms: Date.now() - t0
  }
}

/**
 * 执行完整泄漏演练，6 个检查按固定顺序：
 *  1. policy 系统接管
 *  2. exit-consistency 出口一致性
 *  3. dns-leak DNS 出口泄漏
 *  4. dns-policy DNS 加密策略
 *  5. ipv6-leak IPv6 泄漏
 *  6. webrtc WebRTC 泄漏
 *
 * @param settings   当前设置（tun / dns / ipv6 / mixedPort 等）
 * @param coreRunning 内核是否在运行
 * @param mixedPort  混合端口（缺省取 settings.mixedPort 或 7897）
 * @param deps       可注入依赖（离线单测用 fake 替换全部探测）
 */
export async function runLeakDrill(opts: {
  settings: any
  coreRunning: boolean
  mixedPort?: number
  deps?: Partial<LeakDrillDeps>
}): Promise<LeakReport> {
  const settings = opts.settings ?? {}
  const coreRunning = !!opts.coreRunning
  const mixedPort = Number(opts.mixedPort ?? settings?.mixedPort ?? DEFAULT_MIXED_PORT)
  const deps = opts.deps ?? {}

  let sysProxy: { on: boolean; port: string | number } = { on: false, port: '' }
  try {
    sysProxy = deps.getSystemProxyState ? await deps.getSystemProxyState() : await defaultSystemProxyState()
  } catch {
    sysProxy = { on: false, port: '' }
  }

  let direct: TraceInfo = { ok: false, ip: '', loc: '', colo: '', ipVersion: 0, ms: 0, error: '未探测' }
  let proxy: TraceInfo = { ok: false, ip: '', loc: '', colo: '', ipVersion: 0, ms: 0, error: '内核未运行' }
  try {
    const fetchDirectFn = deps.fetchDirect ?? fetchTraceDirect
    direct = await fetchDirectFn(TRACE_URL, DIRECT_TIMEOUT)
    if (coreRunning) {
      const fetchProxyFn = deps.fetchProxy ?? fetchTraceViaProxy
      proxy = await fetchProxyFn(mixedPort, TRACE_URL, PROXY_TIMEOUT)
    }
  } catch (e: any) {
    direct = { ok: false, ip: '', loc: '', colo: '', ipVersion: 0, ms: 0, error: String(e && e.message || e) }
  }

  const ctx: DrillContext = { settings, coreRunning, mixedPort, deps, direct, proxy, sysProxy }
  const checkDefs: Array<{ id: string; title: string; run: (c: DrillContext) => Promise<LeakCheck> }> = [
    { id: 'policy', title: '系统接管', run: checkPolicy },
    { id: 'exit-consistency', title: '出口一致性', run: checkExitConsistency },
    { id: 'dns-leak', title: 'DNS 出口泄漏', run: checkDnsLeak },
    { id: 'dns-policy', title: 'DNS 加密策略', run: checkDnsPolicy },
    { id: 'ipv6-leak', title: 'IPv6 泄漏', run: checkIpv6Leak },
    { id: 'webrtc', title: 'WebRTC 泄漏', run: checkWebRtc }
  ]

  const checks: LeakCheck[] = []
  for (const def of checkDefs) {
    const t0 = Date.now()
    try {
      checks.push(await def.run(ctx))
    } catch (e: any) {
      checks.push(fallbackCheck(def.id, def.title, e, t0))
    }
  }

  const env: LeakEnv = {
    coreRunning,
    sysProxyOn: sysProxy.on,
    sysProxyPort: sysProxy.port,
    tunEnabled: !!(settings?.tun?.enable),
    mixedPort,
    directIp: direct.ip,
    proxyIp: proxy.ip,
    proxyLoc: proxy.loc
  }
  return buildLeakReport(checks, env)
}

/* ------------------------------------------------------------------ */
/* 报告存档（JSON 数组，原子写，损坏自愈）                              */
/* ------------------------------------------------------------------ */

/** 校验单条报告是否结构合法 */
function isValidReport(item: any): item is LeakReport {
  return !!item &&
    typeof item === 'object' &&
    typeof item.id === 'string' &&
    typeof item.ts === 'number' &&
    typeof item.grade === 'string' &&
    Array.isArray(item.checks)
}

/** 读取历史报告；文件不存在 / 损坏 / 条目非法时返回 []，不抛异常 */
export function readLeakReports(file: string): LeakReport[] {
  let raw: string
  try {
    if (!fs.existsSync(file)) return []
    raw = fs.readFileSync(file, 'utf-8')
  } catch {
    return []
  }
  let parsed: any
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return parsed.filter(isValidReport)
}

/**
 * 追加一条报告，保留最新 max 条（最新在末尾）。
 * 写入：mkdir -p → 临时文件 + fsync → rename 原子替换，mode 0600；
 * 任何写盘失败都不抛，返回当前内存列表。
 */
export function appendLeakReport(file: string, report: LeakReport, max = 20): LeakReport[] {
  const list = readLeakReports(file)
  list.push(report)
  const trimmed = list.slice(-Math.max(1, max))
  try {
    const dir = path.dirname(file)
    fs.mkdirSync(dir, { recursive: true })
    const tmp = path.join(dir, '.' + path.basename(file) + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8))
    let fd: number | null = null
    try {
      fd = fs.openSync(tmp, 'wx', 0o600)
      fs.writeFileSync(fd, JSON.stringify(trimmed, null, 2) + '\n', 'utf-8')
      try { fs.fsyncSync(fd) } catch { /* 某些文件系统不支持 fsync，忽略 */ }
      fs.closeSync(fd)
      fd = null
      try { fs.chmodSync(tmp, 0o600) } catch { /* 某些卷不支持 chmod */ }
      fs.renameSync(tmp, file)
      try { fs.chmodSync(file, 0o600) } catch { /* 某些卷不支持 chmod */ }
    } catch (e) {
      if (fd !== null) { try { fs.closeSync(fd) } catch { /* ignore */ } }
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch { /* ignore */ }
      throw e
    }
  } catch {
    // 写盘失败不抛：返回内存中的当前列表，下次启动再自愈
  }
  return trimmed
}

/** 清空历史报告；删除文件，失败忽略 */
export function clearLeakReports(file: string): void {
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file)
  } catch {
    /* 忽略删除失败 */
  }
}
