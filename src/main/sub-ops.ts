/**
 * 订阅新增/刷新/批量更新纯业务逻辑：Electron Studio 与一次性 worker 共用。
 * 所有网络失败都保留旧订阅正文，只记录失败原因，绝不用坏内容覆盖可用配置。
 */
import {
  loadSubs, updateSubs, fetchUrlWithMeta, parseUserInfo, parseSubscriptionText,
  checkSubContent, applySubFilter, detectImportInput, markSubscriptionSuccess,
  markSubscriptionFailure, isSubscriptionAutoDue, type Subscription, type FetchResult
} from './subscription'
import crypto from 'node:crypto'
import { resolveSubRequest, normalizeSubHeaders, sanitizeUserAgent } from './request-options'
import { DEFAULT_MIXED_PORT, DEFAULT_SUB_USER_AGENT } from './defaults'

export interface AddSubResult {
  ok: boolean
  id: string
  nodeCount: number
  kind: 'subscription' | 'content'
  name: string
  updated: boolean
}

/** 写盘前回调：供调用方在“配置预校验失败”时只补偿本次改动的订阅记录，不整文件覆盖别人的并发修改 */
export interface SubCommitHooks {
  beforeCommit?: (id: string, previous: Subscription | null) => void
  onSnapshots?: (snapshots: Record<string, Subscription | null>) => void
}

const cloneSub = (s: Subscription): Subscription => JSON.parse(JSON.stringify(s)) as Subscription

export interface SubUpdateFailure { id: string; name: string; error: string }

/** 规范化订阅内容哈希（解析后稳定序列化，忽略换行/注释/BOM 差异）；
 *  节点、策略组、分流规则任一发生真实变化都应视为内容更新，而不是只看节点数组。 */
export function subscriptionContentHash(rawText: string): string {
  let canonical = String(rawText || '')
  try {
    const parsed = parseSubscriptionText(rawText)
    if (parsed && Array.isArray(parsed.proxies)) {
      canonical = JSON.stringify({
        proxies: parsed.proxies,
        groups: Array.isArray(parsed.groups) ? parsed.groups : [],
        rules: Array.isArray(parsed.rules) ? parsed.rules : []
      })
    }
  } catch { /* 解析失败按原始文本哈希 */ }
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 32)
}

export function safeSubName(s: any): string {
  const n = String((s && s.name) || '')
  if (/^https?:\/\//i.test(n)) { try { return new URL(n).hostname || '订阅' } catch { /* 保留原值 */ } }
  return n || '订阅'
}

/** 订阅下载：auto 优先走本机代理（内核在跑时），失败回退直连；proxy 强制代理；direct 强制直连 */
export async function fetchSubUrlSmart(
  url: string, userAgent: string, via: 'auto' | 'proxy' | 'direct' = 'auto',
  headers?: Record<string, string>, coreRunning = false, mixedPort = DEFAULT_MIXED_PORT
): Promise<FetchResult> {
  const proxyUrl = 'http://127.0.0.1:' + (mixedPort || DEFAULT_MIXED_PORT)
  const opts = headers && Object.keys(headers).length ? { headers } : undefined
  const viaProxy = (extra: Record<string, any> = {}) => fetchUrlWithMeta(url, userAgent, { proxyUrl, ...(opts || {}), ...extra })
  const direct = () => fetchUrlWithMeta(url, userAgent, opts)
  if (via === 'direct') return direct()
  if (via === 'proxy') {
    if (!coreRunning) throw new Error('内核未运行，请先连接后再通过代理更新订阅')
    return viaProxy()
  }
  if (!coreRunning) return direct()
  try {
    return await viaProxy()
  } catch (proxyErr: any) {
    try {
      return await direct()
    } catch (directErr: any) {
      throw new Error('代理更新失败（' + String((proxyErr && proxyErr.message) || proxyErr) + '）；直连也失败（' + String((directErr && directErr.message) || directErr) + '）')
    }
  }
}


const SUB_UA_FALLBACKS = [DEFAULT_SUB_USER_AGENT, 'clash.meta/1.20.3', 'Shadowrocket/2.2.45', 'v2rayN/7.10.5']

/** 只在“疑似 UA 被拒/返回 HTML/格式不对”时切换 UA 重试；超时、DNS、5xx 不重复请求，避免拖慢失败反馈 */
function shouldFallbackUa(err: any): boolean {
  const msg = String((err && err.message) || err || '')
  return /HTTP (400|403|406|415|451)|HTML 页面|无法识别|无法解析|解析后没有可用节点|返回内容为空|不是节点配置/.test(msg)
}

/** 订阅下载 + 体检 + 解析：默认 UA 失败且像 UA 问题时，自动用常见订阅客户端 UA 回退一次 */
export async function fetchSubContentSmart(
  url: string, req: { userAgent: string; headers: Record<string, string> },
  via: 'auto' | 'proxy' | 'direct', coreRunning: boolean, mixedPort: number
): Promise<{ fetched: FetchResult; parsed: { proxies: any[]; rules: string[]; groups: any[] } }> {
  const firstUa = req.userAgent || DEFAULT_SUB_USER_AGENT
  const uas = Array.from(new Set([firstUa, ...SUB_UA_FALLBACKS.filter((x) => x !== firstUa)]))
  let lastErr: any = null
  for (let i = 0; i < uas.length; i++) {
    try {
      const fetched = await fetchSubUrlSmart(url, uas[i], via, req.headers, coreRunning, mixedPort)
      const bad = checkSubContent(fetched.text)
      if (bad) throw new Error(bad)
      let parsed: any
      try { parsed = parseSubscriptionText(fetched.text) } catch (e: any) {
        throw new Error('无法解析订阅内容：' + (e.message || e))
      }
      if (!parsed.proxies.length) throw new Error('解析后没有可用节点，请检查链接或内容')
      return { fetched, parsed }
    } catch (e: any) {
      lastErr = e
      if (i >= uas.length - 1 || !shouldFallbackUa(e)) throw e
    }
  }
  throw lastErr
}

/** 编辑订阅元信息：改备注名 / 订阅链接 / 订阅级 UA 与请求头（不重新下载，点更新时才拉取）
 *  订阅链接变更时清掉旧的失败退避与错误信息；free-pool 等本地订阅允许清空链接但保留节点内容。 */
export function updateSubscriptionMetaCore(payload: {
  id?: string; name?: string; url?: string; userAgent?: string; headers?: Record<string, string>
}): { ok: boolean; sub: Subscription } {
  return updateSubs((subs) => {
    const s = subs.find((x) => x.id === String(payload?.id || ''))
    if (!s) throw new Error('订阅不存在')
    const name = String(payload.name ?? s.name ?? '').trim()
    if (!name) throw new Error('订阅名称不能为空')
    // 先完成全部校验和局部副本修改，任一字段非法都不落盘（updateSubs 内抛错自动放弃本次写入）
    const next: Subscription = cloneSub(s)
    if (payload.url !== undefined) {
      const nextUrl = String(payload.url ?? '').trim()
      if (nextUrl && !/^https?:\/\//i.test(nextUrl)) throw new Error('订阅链接必须以 http:// 或 https:// 开头')
      if (nextUrl && /\s/.test(nextUrl)) throw new Error('订阅链接中不能包含空格或换行')
      if (nextUrl) {
        let parsedUrl: URL | null = null
        try { parsedUrl = new URL(nextUrl) } catch { parsedUrl = null }
        if (!parsedUrl || !parsedUrl.host) throw new Error('订阅链接格式不正确，请检查后重试')
      }
      if (nextUrl !== String(s.url || '')) {
        next.url = nextUrl
        delete next.lastError
        delete next.lastAttemptAt
        next.failCount = 0
      }
    }
    if (payload.userAgent !== undefined) {
      const rawUa = String(payload.userAgent ?? '').trim()
      const ua = sanitizeUserAgent(rawUa)
      if (rawUa && !ua) throw new Error('订阅 User-Agent 包含非法控制字符')
      if (ua) next.userAgent = ua; else delete next.userAgent
    }
    if (payload.headers !== undefined) {
      const hr = normalizeSubHeaders(payload.headers)
      if (!hr.ok) throw new Error('订阅请求头无效：' + hr.errors[0])
      if (Object.keys(hr.headers).length) next.headers = hr.headers; else delete next.headers
    }
    next.name = name
    const idx = subs.findIndex((x) => x.id === s.id)
    subs.splice(idx, 1, next)
    return { ok: true, sub: next }
  })
}

/** 免费节点源抓取：代理优先（内核在跑时走本机 mixed 端口，直连 raw.githubusercontent 常被墙/超时），失败回退直连。
 *  与订阅下载的 fetchSubUrlSmart 同语义，但带超时参数（免费源多、需并发）。 */
export async function fetchFreeSourceText(
  url: string,
  settings: any,
  coreRunning: boolean,
  timeoutMs = 20000
): Promise<string> {
  const ua = String(settings?.subUserAgent || DEFAULT_SUB_USER_AGENT)
  const mixedPort = Number(settings?.mixedPort) || DEFAULT_MIXED_PORT
  const proxyUrl = 'http://127.0.0.1:' + mixedPort
  const tryDirect = async () => (await fetchUrlWithMeta(url, ua, { timeoutMs })).text
  if (coreRunning) {
    try {
      return (await fetchUrlWithMeta(url, ua, { proxyUrl, timeoutMs })).text
    } catch (proxyErr: any) {
      try { return await tryDirect() } catch (directErr: any) {
        throw new Error('代理抓取失败（' + String((proxyErr && proxyErr.message) || proxyErr) + '）；直连也失败（' + String((directErr && directErr.message) || directErr) + '）')
      }
    }
  }
  return tryDirect()
}

function filteredCount(parsedProxies: any[], sub: any): number {
  try { return applySubFilter(parsedProxies, sub.filter).length } catch { return parsedProxies.length }
}

/** 订阅入库（落盘 subscriptions.json，但不写 config.yaml，由调用方统一事务式重建） */
export async function addSubscriptionCore(
  payload: { name?: string; url?: string; content?: string },
  settings: any,
  opts: { coreRunning?: boolean } & SubCommitHooks = {}
): Promise<AddSubResult> {
  const mixedPort = Number(settings.mixedPort) || DEFAULT_MIXED_PORT
  const rawUrl = String(payload.url || '').trim()
  let rawContent = String(payload.content || '').trim()
  let sourceUrl = rawUrl
  let fetchNeeded = false
  if (rawUrl) {
    if (!rawContent) fetchNeeded = true
    else if (rawContent === rawUrl) { rawContent = ''; fetchNeeded = true }
  } else if (rawContent) {
    const det = detectImportInput(rawContent)
    if (det.kind === 'url') { sourceUrl = det.value; rawContent = ''; fetchNeeded = true }
  } else {
    throw new Error('请粘贴订阅链接、节点链接或配置内容')
  }
  let content = rawContent
  let usage: Subscription['usage']
  let parsed: any = null
  if (fetchNeeded) {
    if (!/^https?:\/\//i.test(sourceUrl)) throw new Error('订阅链接必须以 http:// 或 https:// 开头')
    const req = resolveSubRequest(null, settings)
    const got = await fetchSubContentSmart(sourceUrl, req, 'auto', !!opts.coreRunning, mixedPort)
    content = got.fetched.text
    usage = parseUserInfo(got.fetched.headers['subscription-userinfo']) || undefined
    parsed = got.parsed
  }
  const bad = checkSubContent(content)
  if (bad) throw new Error(bad)
  try { parsed = parsed || parseSubscriptionText(content) } catch (e: any) {
    throw new Error('无法解析导入内容：' + (e.message || e))
  }
  if (!parsed.proxies.length) throw new Error('解析后没有可用节点，请检查链接或内容')
  const parsedProxies = parsed.proxies
  const parsedNodeCount = parsedProxies.length
  // 网络下载与解析都在锁外完成；这里只合并目标订阅，保留其他进程期间对别的订阅的修改
  return updateSubs((subs) => {
    const existing = sourceUrl ? subs.find((s) => String(s.url || '').trim() === sourceUrl) : undefined
    const countWith = (s: any): number => filteredCount(parsedProxies, s)
    let finalName = ''
    let changed = false
    let targetId = ''
    let nodeCount = parsedNodeCount
    if (existing) {
      targetId = existing.id
      opts.beforeCommit?.(targetId, cloneSub(existing))
      if (!settings.overwriteExisting) {
        const oldProxies = (() => { try { return parseSubscriptionText(existing.content || '').proxies } catch { return parsedProxies } })()
        existing.nodeCount = filteredCount(oldProxies, existing)
        if (usage) existing.usage = usage
        markSubscriptionSuccess(existing)
        finalName = safeSubName(existing)
        nodeCount = existing.nodeCount
      } else {
        existing.content = content
        ;(existing as any).contentHash = subscriptionContentHash(content)
        existing.nodeCount = countWith(existing)
        markSubscriptionSuccess(existing)
        if (usage) existing.usage = usage
        if (payload.name && payload.name.trim()) existing.name = payload.name.trim()
        else if (/^https?:\/\//i.test(existing.name || '')) existing.name = safeSubName(existing)
        finalName = existing.name
        changed = true
        nodeCount = existing.nodeCount
      }
    } else {
      let fallbackName = '本地节点'
      if (sourceUrl) { try { fallbackName = new URL(sourceUrl).hostname || '远程订阅' } catch { fallbackName = '远程订阅' } }
      finalName = String(payload.name || '').trim() || fallbackName
      let id = 'sub-' + Date.now()
      while (subs.some((s) => s.id === id)) id += 'x'
      targetId = id
      opts.beforeCommit?.(targetId, null)
      const created: Subscription = {
        id, name: finalName, url: sourceUrl || undefined,
        content, nodeCount: filteredCount(parsedProxies, { filter: '' }),
        ...(({ contentHash: subscriptionContentHash(content) }) as any),
        ...(usage ? { usage } : {})
      }
      markSubscriptionSuccess(created)
      subs.push(created)
      changed = true
      nodeCount = created.nodeCount
    }
    return { ok: true, id: targetId, nodeCount, kind: sourceUrl && fetchNeeded ? 'subscription' : 'content', name: finalName, updated: existing ? changed : true }
  })
}

/** 刷新单条订阅：成功或失败状态都会落盘，旧 content 在失败时保持不变；真实区分「内容有变化」与「仅检查无变化」 */
export async function refreshSubscriptionCore(
  id: string,
  settings: any,
  opts: { coreRunning?: boolean } & SubCommitHooks = {}
): Promise<{ nodeCount: number; prevNodeCount: number; nodeDelta: number; name: string; changed: boolean; lastCheckedAt: string }> {
  const initial = loadSubs().find((x) => x.id === id)
  if (!initial) throw new Error('订阅不存在')
  const prevNodeCount = Number(initial.nodeCount) || 0

  const markFailure = (err: any): void => {
    try {
      updateSubs((subs) => {
        const cur = subs.find((x) => x.id === id)
        if (!cur) return
        markSubscriptionFailure(cur, err)
        ;(cur as any).lastCheckedAt = new Date().toISOString()
      })
    } catch { /* 失败状态落盘失败不覆盖原始下载/解析错误 */ }
  }

  if (initial.url) {
    let fresh = ''
    let freshUsage: Subscription['usage']
    let freshProxies: any[] = []
    let newHash = ''
    try {
      const req = resolveSubRequest(initial, settings)
      const got = await fetchSubContentSmart(initial.url, req, 'auto', !!opts.coreRunning, Number(settings.mixedPort) || DEFAULT_MIXED_PORT)
      fresh = got.fetched.text
      const bad = checkSubContent(fresh)
      if (bad) throw new Error(bad)
      freshUsage = parseUserInfo(got.fetched.headers['subscription-userinfo']) || undefined
      newHash = subscriptionContentHash(fresh)
      freshProxies = got.parsed.proxies
    } catch (e: any) {
      markFailure(e)
      throw e
    }
    const committed = updateSubs((subs) => {
      const s = subs.find((x) => x.id === id)
      if (!s) return null
      opts.beforeCommit?.(s.id, cloneSub(s))
      const oldHash = (s as any).contentHash || (s.content ? subscriptionContentHash(s.content) : '')
      const isChanged = newHash !== oldHash
      if (freshUsage) s.usage = freshUsage
      if (isChanged || !s.content) s.content = fresh
      ;(s as any).contentHash = newHash
      s.nodeCount = filteredCount(freshProxies, s)
      markSubscriptionSuccess(s)
      const nowIso = new Date().toISOString()
      ;(s as any).lastCheckedAt = nowIso
      return { nodeCount: s.nodeCount, name: s.name, changed: isChanged, lastCheckedAt: nowIso }
    })
    if (!committed) throw new Error('订阅已在刷新期间被删除')
    return {
      nodeCount: committed.nodeCount, prevNodeCount,
      nodeDelta: committed.nodeCount - prevNodeCount,
      name: committed.name, changed: committed.changed, lastCheckedAt: committed.lastCheckedAt
    }
  }

  let parsed: any
  try {
    parsed = parseSubscriptionText(initial.content || '')
  } catch (e: any) {
    markFailure(e)
    throw new Error('无法解析订阅内容：' + (e.message || e))
  }
  const committed = updateSubs((subs) => {
    const s = subs.find((x) => x.id === id)
    if (!s) return null
    opts.beforeCommit?.(s.id, cloneSub(s))
    s.nodeCount = filteredCount(parsed.proxies, s)
    markSubscriptionSuccess(s)
    const nowIso = new Date().toISOString()
    ;(s as any).lastCheckedAt = nowIso
    return { nodeCount: s.nodeCount, name: s.name, lastCheckedAt: nowIso }
  })
  if (!committed) throw new Error('订阅已在刷新期间被删除')
  return {
    nodeCount: committed.nodeCount, prevNodeCount,
    nodeDelta: committed.nodeCount - prevNodeCount,
    name: committed.name, changed: false, lastCheckedAt: committed.lastCheckedAt
  }
}

/** 批量更新远程订阅：支持指定 ids、仅到期项（onlyDue）以及 auto/proxy/direct 通道 */
export async function updateSubscriptionsCore(
  settings: any,
  opts: { ids?: string[]; via?: 'auto' | 'proxy' | 'direct'; onlyDue?: boolean; coreRunning?: boolean; now?: number } & SubCommitHooks = {}
): Promise<{ ok: number; fail: number; updated: number; changed: number; contentChangedCount: number; unchangedCount: number; skippedLocalCount: number; totalNodes: number; nodeDeltaTotal: number; failures: SubUpdateFailure[] }> {
  const via = opts.via === 'proxy' || opts.via === 'direct' ? opts.via : 'auto'
  const subs = loadSubs()
  const idSet = opts.ids && opts.ids.length ? new Set(opts.ids) : null
  let ok = 0, fail = 0, skippedLocalCount = 0, totalNodes = 0
  const failures: SubUpdateFailure[] = []
  type Outcome =
    | { kind: 'ok'; id: string; fresh: string; newHash: string; usage?: Subscription['usage']; proxies: any[]; prevCount: number }
    | { kind: 'fail'; id: string; error: string }
  const outcomes: Outcome[] = []

  for (const s of subs) {
    if (idSet && !idSet.has(s.id)) continue
    if (!s.url) { skippedLocalCount++; totalNodes += Number(s.nodeCount) || 0; continue }
    if (opts.onlyDue && !isSubscriptionAutoDue(s, opts.now || Date.now(), Number(settings.autoUpdateMin) || 0)) continue
    try {
      const req = resolveSubRequest(s, settings)
      const got = await fetchSubContentSmart(s.url, req, via, !!opts.coreRunning, Number(settings.mixedPort) || DEFAULT_MIXED_PORT)
      const fresh = got.fetched.text
      const bad = checkSubContent(fresh)
      if (bad) throw new Error(bad)
      const freshUsage = parseUserInfo(got.fetched.headers['subscription-userinfo']) || undefined
      outcomes.push({
        kind: 'ok', id: s.id, fresh, newHash: subscriptionContentHash(fresh),
        usage: freshUsage, proxies: got.parsed.proxies, prevCount: Number(s.nodeCount) || 0
      })
      ok++
    } catch (e: any) {
      outcomes.push({ kind: 'fail', id: s.id, error: String((e && e.message) || e || '未知错误') })
      fail++
      failures.push({ id: s.id, name: safeSubName(s), error: String((e && e.message) || e || '未知错误') })
    }
  }

  let contentChangedCount = 0
  let unchangedCount = 0
  let nodeDeltaTotal = 0
  let applied = 0
  if (outcomes.length) {
    updateSubs((current) => {
      const snapshots: Record<string, Subscription | null> = {}
      for (const o of outcomes) {
        const cur = current.find((x) => x.id === o.id)
        if (cur) snapshots[o.id] = cloneSub(cur)
      }
      opts.onSnapshots && opts.onSnapshots(snapshots)
      for (const o of outcomes) {
        const s = current.find((x) => x.id === o.id)
        if (!s) continue
        ;(s as any).lastCheckedAt = new Date().toISOString()
        if (o.kind === 'fail') {
          markSubscriptionFailure(s, o.error)
          applied++
          continue
        }
        const oldHash = (s as any).contentHash || (s.content ? subscriptionContentHash(s.content) : '')
        const isContentChanged = o.newHash !== oldHash
        if (o.usage) s.usage = o.usage
        if (isContentChanged || !s.content) s.content = o.fresh
        ;(s as any).contentHash = o.newHash
        s.nodeCount = filteredCount(o.proxies, s)
        markSubscriptionSuccess(s)
        if (isContentChanged) contentChangedCount++; else unchangedCount++
        totalNodes += s.nodeCount
        nodeDeltaTotal += (s.nodeCount - o.prevCount)
        applied++
      }
    })
  }
  return { ok, fail, updated: ok, changed: applied, contentChangedCount, unchangedCount, skippedLocalCount, totalNodes, nodeDeltaTotal, failures }
}
