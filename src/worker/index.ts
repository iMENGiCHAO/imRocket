/**
 * iMrocket 一次性配置/订阅 worker（ELECTRON_RUN_AS_NODE=1 下运行）。
 * 每次调用跑完即退出，不留下 Node/Electron 常驻进程；最后一行以 __WORKER_JSON__ 前缀输出结构化结果。
 */
import fs from 'node:fs'
import path from 'node:path'
import { loadSettings, updateSettings } from '../main/store'
import { loadSubs, updateSubs, proxyMeta, parseSubscriptionText, applySubFilter } from '../main/subscription'
import { applyNodePatch, findNodeTarget, getNodeDetail } from '../main/node-edit'
import { syncSettingsNodeRefs } from '../main/node-refs'
import { writeConfigValidated } from '../main/config-build'
import { addSubscriptionCore, refreshSubscriptionCore, updateSubscriptionsCore, fetchFreeSourceText, updateSubscriptionMetaCore } from '../main/sub-ops'
import { ensureGeoData, ensurePersistentHelperForCurrentSettings, apiRequestRaw, configPath, getControllerPort, getControllerSecret, setControllerPort, setKernel, setMixedPort } from '../main/core'
import { fetchFreePool, buildFreeSubContent, filterByDelay, resolveFreeSources, normalizeFreeSources, isAllowedFreeSourceUrl, probeDelaysStrict, FREE_NODE_SOURCES, FREE_POOL_SUB_ID, FREE_POOL_SUB_NAME } from '../main/free-nodes'
import { DEFAULT_MIXED_PORT, DEFAULT_DELAY_TEST_URL } from '../main/defaults'
import { startNativeFlowSampler } from './native-flow-sampler'

function argVal(args: string[], key: string, def = ''): string {
  const i = args.indexOf(key)
  return i >= 0 && i + 1 < args.length ? String(args[i + 1]) : def
}
/** 同时支持裸旗标（--core-running）与显式取值（--core-running 0/1），避免 --core-running 0 被误判为 true */
function boolFlag(args: string[], key: string): boolean {
  const i = args.indexOf(key)
  if (i < 0) return false
  const next = i + 1 < args.length ? String(args[i + 1]).toLowerCase() : ''
  if (next === '0' || next === 'false') return false
  return true
}

function appUserData(): string {
  return path.join(require('node:os').homedir(), 'Library', 'Application Support', 'iMrocket')
}

const cloneSub = (s: any): any => JSON.parse(JSON.stringify(s))

/** 配置预校验失败时，只把本次触及的订阅记录按 id 恢复；不整文件回滚，避免覆盖其它进程的并发修改 */
function restoreSubRecords(snapshots: Record<string, any | null>): void {
  const entries = Object.entries(snapshots)
  if (!entries.length) return
  updateSubs((subs) => {
    for (const [id, prev] of entries) {
      const idx = subs.findIndex((s) => s.id === id)
      if (!prev) {
        if (idx >= 0) subs.splice(idx, 1)
      } else if (idx >= 0) {
        subs.splice(idx, 1, prev)
      } else {
        subs.push(prev)
      }
    }
  })
}

async function runCommand(args: string[]): Promise<any> {
  const cmd = args[0] || ''
  const coreRunning = boolFlag(args, '--core-running')
  const userData = process.env.IMROCKET_USER_DATA || appUserData()
  fs.mkdirSync(userData, { recursive: true })

  if (cmd === 'rebuild') {
    await ensureGeoData()
    const r = writeConfigValidated(loadSettings())
    return { ok: true, proxyCount: r.proxyCount, kernel: r.kernel, path: r.path, changed: r.changed }
  }
  if (cmd === 'import-sub') {
    const snapshots: Record<string, any | null> = {}
    let committedId = ''
    const res = await addSubscriptionCore(
      { url: argVal(args, '--url'), name: argVal(args, '--name'), content: argVal(args, '--content') },
      loadSettings(), {
        coreRunning,
        beforeCommit: (id, prev) => { committedId = id; snapshots[id] = prev }
      }
    )
    try {
      await ensureGeoData()
      const built = writeConfigValidated(loadSettings())
      return { ...res, proxyCount: built.proxyCount, configChanged: built.changed, configPath: built.path, ok: res.ok !== false }
    } catch (e) {
      if (committedId) restoreSubRecords({ [committedId]: snapshots[committedId] ?? null })
      throw e
    }
  }
  if (cmd === 'refresh-sub') {
    const id = argVal(args, '--id')
    const snapshots: Record<string, any | null> = {}
    let committed = false
    let one: Awaited<ReturnType<typeof refreshSubscriptionCore>>
    try {
      one = await refreshSubscriptionCore(id, loadSettings(), {
        coreRunning,
        beforeCommit: (_id, prev) => { committed = true; snapshots[id] = prev }
      })
    } catch (e: any) {
      // refreshSubscriptionCore 已把 lastError/failCount/lastAttemptAt 落盘；这里直接返回失败，
      // 不能补偿式回滚失败状态，否则界面永远看不到真实失败原因
      return { ok: false, error: String((e && e.message) || e) }
    }
    try {
      await ensureGeoData()
      const built = writeConfigValidated(loadSettings())
      return { ...one, ok: true, proxyCount: built.proxyCount, configChanged: built.changed, configPath: built.path }
    } catch (e: any) {
      // 新内容能解析但内核预校验失败：只恢复本条订阅，保留旧配置可用且不覆盖并发修改
      if (committed) restoreSubRecords(snapshots)
      throw e
    }
  }
  if (cmd === 'update-subs') {
    const idList = argVal(args, '--id').split(',').map((s) => s.trim()).filter(Boolean)
    const via = (argVal(args, '--via', 'auto') as 'auto' | 'proxy' | 'direct')
    const onlyDue = boolFlag(args, '--due-only')
    const snapshots: Record<string, any | null> = {}
    let captured = false
    const u = await updateSubscriptionsCore(loadSettings(), {
      ids: idList, via, onlyDue, coreRunning,
      onSnapshots: (snaps) => { captured = true; Object.assign(snapshots, snaps) }
    })
    try {
      let configChanged = false
      let proxyCount = -1
      // 内容有实际变化才重新生成配置；全都没变时跳过写入减少内核热载抖动
      if (u.contentChangedCount > 0) {
        await ensureGeoData()
        const built = writeConfigValidated(loadSettings())
        configChanged = built.changed
        proxyCount = built.proxyCount
      }
      const allFailed = u.ok === 0 && u.fail > 0
      return {
        ok: !allFailed, okCount: u.ok, failCount: u.fail,
        updated: u.updated, contentChanged: u.contentChangedCount, unchangedCount: u.unchangedCount,
        skippedLocalCount: u.skippedLocalCount, totalNodes: u.totalNodes, nodeDeltaTotal: u.nodeDeltaTotal,
        changed: u.contentChangedCount > 0, configChanged, proxyCount, failures: u.failures
      }
    } catch (e) {
      // 配置预校验失败时只恢复本次批量更新的订阅快照；失败状态也一并还原，避免留下未生效内容
      if (captured) restoreSubRecords(snapshots)
      throw e
    }
  }
  if (cmd === 'update-sub-meta') {
    const id = argVal(args, '--id')
    const payload: any = { id }
    // 只更新显式传入的字段：缺省 --url/--name 不应把订阅链接或名称清空
    if (args.includes('--name')) payload.name = argVal(args, '--name')
    if (args.includes('--url')) payload.url = argVal(args, '--url')
    if (args.includes('--user-agent')) payload.userAgent = argVal(args, '--user-agent')
    if (args.includes('--headers-json')) {
      try { payload.headers = JSON.parse(argVal(args, '--headers-json', '{}')) } catch { return { ok: false, message: '请求头参数不是合法 JSON' } }
    }
    const res = updateSubscriptionMetaCore(payload)
    if (!res.ok) return res
    // 进程间 stdout 只回传元信息，避免把整份订阅正文（可达数百 KB）塞进 IPC/日志
    const { content: _content, ...meta } = res.sub as any
    return { ...res, sub: meta }
  }
  if (cmd === 'remove-sub') {
    const id = argVal(args, '--id')
    let removed: any = null
    let removedAt = -1
    updateSubs((subs) => {
      const idx = subs.findIndex((s) => s.id === id)
      if (idx < 0) return
      removed = cloneSub(subs[idx])
      removedAt = idx
      subs.splice(idx, 1)
    })
    try {
      const built = writeConfigValidated(loadSettings())
      return { ok: true, proxyCount: built.proxyCount, configChanged: built.changed, configPath: built.path }
    } catch (e) {
      if (removed) {
        updateSubs((subs) => {
          if (!subs.some((s) => s.id === removed.id)) subs.splice(Math.min(removedAt, subs.length), 0, removed)
        })
      }
      throw e
    }
  }

  if (cmd === 'node-groups') {
    const groups: any[] = []
    const seen = new Map<string, number>()
    const autoRename = loadSettings().autoRename !== false
    for (const sub of loadSubs()) {
      if (!sub || !sub.content) continue
      let proxies: any[] = []
      try {
        const parsed = parseSubscriptionText(sub.content)
        try { proxies = applySubFilter(parsed.proxies, sub.filter) } catch { proxies = parsed.proxies }
      } catch { proxies = [] }
      const names: string[] = []
      for (const p of proxies) {
        let name = String((p && p.name) || '')
        if (!name) continue
        const n = seen.get(name)
        if (n !== undefined) {
          seen.set(name, n + 1)
          if (autoRename) name = name + '-' + (n + 1)
        } else seen.set(name, 0)
        names.push(name)
      }
      if (names.length) groups.push({ id: String(sub.id || ('sub-' + groups.length)), name: String(sub.name || ('订阅 ' + (groups.length + 1))), nodes: names })
    }
    return { ok: true, groups }
  }
  if (cmd === 'list-nodes') {
    try {
      const meta = proxyMeta(loadSubs())
      const nodes = Object.keys(meta).map((name) => {
        const m = meta[name]
        return { name, type: String((m && m.type) || '').toLowerCase() }
      })
      return { ok: true, nodes, count: nodes.length }
    } catch (e: any) {
      return { ok: false, message: String((e && e.message) || e) }
    }
  }
  if (cmd === 'node-detail') {
    return getNodeDetail(loadSubs(), argVal(args, '--name'))
  }
  if (cmd === 'node-update') {
    const name = argVal(args, '--name')
    let patch: Record<string, any> = {}
    try { patch = JSON.parse(argVal(args, '--patch', '{}')) } catch { return { ok: false, message: '节点修改参数不是合法 JSON' } }
    // 先在内存副本上校验并做内核配置预校验（耗时不占订阅锁）
    const previewSubs = loadSubs()
    const previewSettings = loadSettings() as any
    const res = applyNodePatch(previewSubs, previewSettings, name, patch)
    if (!res.ok) return res
    const built = writeConfigValidated(previewSettings, previewSubs)
    // 预校验通过后才提交：锁内按最新数据重放同一补丁，避免覆盖其它进程的并发修改
    const snapshot: Record<string, any | null> = {}
    const applied = updateSubs((subs) => {
      const hit = findNodeTarget(subs, name)
      if (!hit) return { ok: false, message: '节点不存在：' + name }
      const idx = subs.findIndex((s) => s.id === hit.sub.id)
      if (idx >= 0) snapshot[hit.sub.id] = cloneSub(subs[idx])
      return applyNodePatch(subs, {}, name, patch)
    })
    if (!applied.ok) return applied
    try {
      if (applied.renamed) {
        // 改名涉及 settings 引用同步：用 updateSettings 在锁内读最新设置再同步，避免覆盖原生壳刚写入的字段
        updateSettings((fresh: any) => {
          syncSettingsNodeRefs(fresh, { from: applied.oldName ?? name, to: applied.name as string }, new Set<string>())
          return fresh
        })
      }
    } catch (e) {
      restoreSubRecords(snapshot)
      throw e
    }
    return { ...applied, proxyCount: built.proxyCount, configChanged: built.changed, configPath: built.path }
  }

  if (cmd === 'free-sources') {
    const st: any = loadSettings()
    const configured = !!(st.freePool && Array.isArray(st.freePool.sources))
    const sources = resolveFreeSources(st)
    const pool: any = (loadSubs().find((x) => x.id === FREE_POOL_SUB_ID) as any)?.pool
    const lastByUrl: Record<string, any> = {}
    for (const r of (pool && Array.isArray(pool.sources) ? pool.sources : [])) lastByUrl[String(r.url || '')] = r
    return {
      ok: true,
      configured,
      custom: configured,
      maxDelayMs: Number(st?.freePool?.maxDelayMs) || 0,
      defaults: FREE_NODE_SOURCES.map((x) => ({ id: x.id, name: x.name, url: x.url })),
      sources: sources.map((x) => ({ ...x, last: lastByUrl[String(x.url || '')] || null }))
    }
  }
  if (cmd === 'free-save-sources') {
    const rawJson = argVal(args, '--json')
    const hasDelay = args.includes('--max-delay')
    const nextDelay = Math.max(0, Number(argVal(args, '--max-delay', '0')) || 0)
    if (rawJson) {
      let raw: any
      try { raw = JSON.parse(rawJson) } catch { return { ok: false, error: '免费源参数不是合法 JSON' } }
      if (!Array.isArray(raw)) return { ok: false, error: '免费源参数格式错误' }
      if (raw.length > 40) return { ok: false, error: '免费源最多 40 个' }
      const seen = new Set<string>()
      for (const item of raw) {
        const url = String((item && item.url) || '').trim()
        if (!isAllowedFreeSourceUrl(url)) return { ok: false, error: '源地址不合法（仅支持公网 http/https，且不能内嵌账号密码）：' + (url || '空链接') }
        if (seen.has(url)) return { ok: false, error: '源地址重复：' + url }
        seen.add(url)
      }
      const next = normalizeFreeSources(raw)
      // 只合并 freePool，不能在写盘时覆盖原生壳刚写入的 pinnedNode / sysProxyOn 等字段
      const saved: any = updateSettings((cur: any) => ({
        ...cur,
        freePool: { ...(cur.freePool || {}), sources: next, ...(hasDelay ? { maxDelayMs: nextDelay } : {}) }
      }))
      return { ok: true, sources: next, maxDelayMs: Number(saved.freePool?.maxDelayMs) || 0 }
    }
    if (hasDelay) {
      updateSettings((cur: any) => ({ ...cur, freePool: { ...(cur.freePool || {}), maxDelayMs: nextDelay } }))
      return { ok: true, maxDelayMs: nextDelay }
    }
    return { ok: false, error: '缺少免费源列表参数' }
  }
  if (cmd === 'free-reset-sources') {
    const st: any = updateSettings((cur: any) => {
      const next = { ...cur, freePool: { ...(cur.freePool || {}) } }
      if (next.freePool) delete next.freePool.sources
      return next
    })
    return { ok: true, sources: resolveFreeSources(st).map((x) => ({ ...x })) }
  }
  if (cmd === 'free-test-source') {
    const url = argVal(args, '--url').trim()
    if (!isAllowedFreeSourceUrl(url)) return { ok: false, count: 0, ms: 0, error: '链接不合法（仅支持公网 http(s) 地址，且不能内嵌账号密码）' }
    const st = loadSettings()
    const started = Date.now()
    try {
      const text = await fetchFreeSourceText(url, st, coreRunning, 20000)
      const parsed = parseSubscriptionText(String(text || ''))
      const count = Array.isArray(parsed.proxies) ? parsed.proxies.length : 0
      return { ok: count > 0, count, ms: Date.now() - started, error: count ? '' : '解析后没有节点' }
    } catch (e: any) {
      return { ok: false, count: 0, ms: Date.now() - started, error: String((e && e.message) || e) }
    }
  }

  if (cmd === 'free-pool') {
    const maxDelayMs = Number(argVal(args, '--max-delay', '0')) || 0
    await ensureGeoData()
    let st: any = loadSettings()
    // 记住用户选择的延迟过滤阈值，下次打开或采集时保持一致（只在设置锁内改 freePool，不覆盖其它字段）
    if ((Number(st.freePool?.maxDelayMs) || 0) !== maxDelayMs) {
      st = updateSettings((cur: any) => ({ ...cur, freePool: { ...(cur.freePool || {}), maxDelayMs } }))
    }
    // 先同步控制器端口与内核种类：否则 apiGet/重载默认打 9090（打到别的实例或连接拒绝）
    setControllerPort(Number(st.controllerPort) || 9090)
    setMixedPort(Number(st.mixedPort) || DEFAULT_MIXED_PORT)
    setKernel(st.kernel)
    const sources = resolveFreeSources(st)
    const r = await (async () => {
      const pool = await fetchFreePool((url, timeoutMs) => fetchFreeSourceText(url, st, coreRunning, timeoutMs), sources, 20000)
      if (!pool.proxies.length) {
        return { ok: false, error: sources.length ? '所有免费源都未取到可用节点（可能被墙或源已失效）' : '没有启用的免费源，请先在设置里启用或添加', rawCount: pool.rawCount, duplicateCount: pool.duplicateCount, invalidCount: pool.invalidCount, excludedCount: pool.excludedCount, sources: pool.sources, count: 0, proxyCount: -1 }
      }
      const savePool = async (proxies: any[], probed: number): Promise<{ proxyCount: number; configChanged: boolean }> => {
        const now = new Date().toISOString()
        const content = buildFreeSubContent(proxies)
        const poolMeta = { rawCount: pool.rawCount, duplicateCount: pool.duplicateCount, invalidCount: pool.invalidCount, excludedCount: pool.excludedCount, sources: pool.sources, probed, updatedAt: now, maxDelayMs }
        let previous: any | null = null
        updateSubs((subs) => {
          let s: any = subs.find((x) => x.id === FREE_POOL_SUB_ID)
          previous = s ? cloneSub(s) : null
          if (!s) { s = { id: FREE_POOL_SUB_ID, name: FREE_POOL_SUB_NAME, nodeCount: 0 }; subs.push(s) }
          s.name = FREE_POOL_SUB_NAME
          s.content = content
          s.nodeCount = proxies.length
          s.updatedAt = now
          s.lastError = ''
          s.pool = poolMeta
        })
        try {
          const built = writeConfigValidated(loadSettings())
          return { proxyCount: built.proxyCount, configChanged: built.changed }
        } catch (e) {
          restoreSubRecords({ [FREE_POOL_SUB_ID]: previous })
          throw e
        }
      }
      let built = await savePool(pool.proxies, 0)
      let finalProxies = pool.proxies
      let probed = 0
      let aliveCount = 0
      let filteredByDelay = false
      let reloadNote = coreRunning ? '' : '内核未运行，未进行测活（仅完成去重与格式校验）'
      if (coreRunning) {
        // 根因修复：worker 只写了磁盘配置，必须让运行中的内核重载，否则内核里没有新节点（/delay 全 404）
        try {
          await apiRequestRaw('PUT', '/configs?force=true', JSON.stringify({ path: configPath() }), 'application/json')
        } catch (e: any) {
          reloadNote = '热重载失败：' + String((e && e.message) || e)
        }
        // 等待新节点出现在 /proxies（最多 8s），确认已加载再测活
        const firstName = String(finalProxies[0].name || '')
        const deadline = Date.now() + 8000
        let loaded = false
        while (Date.now() < deadline) {
          try {
            const pr = await apiRequestRaw('GET', '/proxies/' + encodeURIComponent(firstName), '', 'application/json')
            if (pr && (pr.name || pr.type)) { loaded = true; break }
          } catch { /* 尚未加载，继续等 */ }
          await new Promise((r2) => setTimeout(r2, 200))
        }
        const pnames = finalProxies.map((p) => String(p.name || ''))
        const { delays, aliveCount: ac } = await probeDelaysStrict(pnames, {
          controllerPort: getControllerPort(),
          secret: getControllerSecret(),
          testUrl: st.delayTestUrl || DEFAULT_DELAY_TEST_URL,
          timeoutMs: Math.min(5000, Number(st.delayTestTimeout || 5) * 1000),
          concurrency: 20
        })
        probed = pnames.length
        aliveCount = ac
        // 即使阈值设为 0（不限延迟）也执行测活，只保留真实存活节点，避免死节点混入免费池
        const alive = maxDelayMs > 0
          ? filterByDelay(finalProxies, delays, maxDelayMs)
          : finalProxies.filter((p: any) => (Number(delays[String(p.name || '')]) || 0) > 0)
        if (alive.length > 0) {
          finalProxies = alive
          built = await savePool(finalProxies, probed)
          filteredByDelay = true
          if (maxDelayMs <= 0) reloadNote = '已测活并剔除超时节点'
          try { await apiRequestRaw('PUT', '/configs?force=true', JSON.stringify({ path: configPath() }), 'application/json') } catch { /* 尽力热载 */ }
        } else {
          // 全灭/未加载：明确返回说明，绝不假装测活通过
          finalProxies = pool.proxies
          built = await savePool(finalProxies, probed)
          filteredByDelay = false
          reloadNote = !loaded
            ? '新节点未加载进内核，测活全部失败（已保留全部节点未过滤）'
            : (maxDelayMs > 0
              ? '测活无节点达到延迟阈值 ' + maxDelayMs + 'ms（全部超时），已保留全部节点未过滤'
              : '测活无节点响应（全部超时），已保留全部节点未过滤')
        }
      }
      return { ok: true, rawCount: pool.rawCount, duplicateCount: pool.duplicateCount, invalidCount: pool.invalidCount, excludedCount: pool.excludedCount, count: finalProxies.length, probed, aliveCount, filteredByDelay, note: reloadNote, sources: pool.sources, proxyCount: built.proxyCount, configChanged: built.configChanged }
    })()
    return r
  }

  if (cmd === 'ensure-geo') {
    await ensureGeoData()
    return { ok: true }
  }
  if (cmd === 'install-helper') {
    const installed = await ensurePersistentHelperForCurrentSettings()
    return { ok: installed, installed }
  }
  if (cmd === 'ping') {
    return { ok: true, pid: process.pid, electron: process.versions.electron || '', node: process.versions.node, userData }
  }
  if (cmd === 'core-check-update') {
    // 原生壳后台只查版本、不下载：发现上游新内核后给用户提示，用户确认再走 core-update-download
    const { fetchLatestCoreRelease } = await import('../main/core-updater')
    const st = loadSettings()
    const k: 'mihomo' | 'singbox' = st.kernel === 'singbox' ? 'singbox' : 'mihomo'
    const repo = k === 'singbox' ? 'SagerNet/sing-box' : 'MetaCubeX/mihomo'
    const mp = Number(st.mixedPort) || DEFAULT_MIXED_PORT
    const overrideProxy = String(process.env.IMROCKET_CORE_UPDATE_PROXY || '').trim()
    const netOpts = (url: string) => {
      try {
        const h = new URL(url).hostname.toLowerCase()
        if (h !== 'localhost' && h !== '127.0.0.1' && h !== '::1') {
          if (overrideProxy) return { proxyUrl: overrideProxy, directFallback: true }
          if (coreRunning) return { proxyUrl: 'http://127.0.0.1:' + mp, directFallback: true }
        }
      } catch {}
      return { directFallback: true }
    }
    const info = await fetchLatestCoreRelease(repo, undefined, 20000, netOpts('https://api.github.com/repos/' + repo + '/releases/latest'), k)
    return { ok: true, version: info.version, assetName: info.assetName, size: info.size || 0, kernel: k }
  }
  if (cmd === 'core-update-download') {
    // 原生壳后台内核更新下载器：流式下载并实时输出进度行，下载到用户数据目录（不碰 .app 内签名文件）
    const { fetchLatestCoreRelease, downloadCoreAsset } = await import('../main/core-updater')
    const st = loadSettings()
    const k: 'mihomo' | 'singbox' = st.kernel === 'singbox' ? 'singbox' : 'mihomo'
    const repo = k === 'singbox' ? 'SagerNet/sing-box' : 'MetaCubeX/mihomo'
    const mp = Number(st.mixedPort) || DEFAULT_MIXED_PORT
    // 可选：显式指定下载代理（隔离 E2E / 高级用户自定；默认走当前内核的 mixed 端口）
    const overrideProxy = String(process.env.IMROCKET_CORE_UPDATE_PROXY || '').trim()
    const netOpts = (url: string) => {
      try {
        const h = new URL(url).hostname.toLowerCase()
        if (h !== 'localhost' && h !== '127.0.0.1' && h !== '::1') {
          if (overrideProxy) return { proxyUrl: overrideProxy, directFallback: true }
          if (coreRunning) return { proxyUrl: 'http://127.0.0.1:' + mp, directFallback: true }
        }
      } catch {}
      return { directFallback: true }
    }
    process.stdout.write('__CORE_STAGE__checking\n')
    const info = await fetchLatestCoreRelease(repo, undefined, 20000, netOpts('https://api.github.com/repos/' + repo + '/releases/latest'), k)
    const dlDir = path.join(userData, 'kernels', 'downloads')
    process.stdout.write('__CORE_STAGE__downloading:' + info.version + '\n')
    let lastPct = -1
    const dl = await downloadCoreAsset(info, dlDir, 600000, netOpts(info.url), k, (p) => {
      const pct = p.total > 0 ? Math.floor((p.received / p.total) * 100) : 0
      if (pct !== lastPct || p.received === p.total) {
        lastPct = pct
        process.stdout.write('__CORE_PROGRESS__' + JSON.stringify({ percent: pct, received: p.received, total: p.total }) + '\n')
      }
    })
    if (!dl.ok || !dl.file) return { ok: false, error: dl.reason || '内核下载失败' }
    process.stdout.write('__CORE_STAGE__verified\n')
    return { ok: true, version: info.version, file: dl.file, sha256: dl.sha256, kernel: k }
  }
  throw new Error('未知 worker 命令：' + cmd + '（支持 rebuild / import-sub / refresh-sub / update-subs / remove-sub / ensure-geo / install-helper / ping / core-check-update / core-update-download）')
}

/** 常驻快速 worker（原生壳内置）：按行接收 {"id":n,"args":[...]}，顺序执行并回写 __WORKER_RESULT__。
 *  只承接毫秒级配置/读取类命令，避免每次点击都冷启动 Electron Studio；长任务仍走一次性 worker 隔离。 */
async function serve(): Promise<void> {
  // 原生壳常驻 worker 兼做流量账本采样：不依赖 Studio 打开也能持续落账与补进程归因
  let sampler: ReturnType<typeof startNativeFlowSampler> | null = null
  try { sampler = startNativeFlowSampler(process.env.IMROCKET_USER_DATA || appUserData()) } catch (e) { console.error('[native-flow] 启动失败:', e) }
  const readline = require('node:readline') as typeof import('node:readline')
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  let chain: Promise<void> = Promise.resolve()
  rl.on('line', (line: string) => {
    const text = String(line || '').trim()
    if (!text) return
    chain = chain.then(async () => {
      let id = 0
      try {
        const req = JSON.parse(text)
        id = Number(req && req.id) || 0
        const args = Array.isArray(req && req.args) ? req.args.map(String) : []
        const result = await runCommand(args)
        const ok = !(result && result.ok === false)
        process.stdout.write('__WORKER_RESULT__' + JSON.stringify({ id, ok, result }) + '\n')
      } catch (e: any) {
        process.stdout.write('__WORKER_RESULT__' + JSON.stringify({ id, ok: false, error: String((e && e.message) || e) }) + '\n')
      }
    })
  })
  rl.on('close', () => {
    // 退出前先结算在表连接并清掉采样锁，避免最后一批流量丢失和锁文件残留
    chain.then(() => { try { sampler?.stop() } catch { /* ignore */ } }).then(() => process.exit(0))
  })
}

const argv = process.argv.slice(2)
if (argv[0] === '__serve__') {
  serve().catch((e: any) => {
    process.stderr.write(String((e && e.stack) || e) + '\n')
    process.exit(1)
  })
} else {
  runCommand(argv).then((r) => {
    process.stdout.write('\n__WORKER_JSON__' + JSON.stringify(r) + '\n', () => process.exit(0))
  }).catch((e: any) => {
    process.exitCode = 1
    process.stdout.write('\n__WORKER_JSON__' + JSON.stringify({ ok: false, error: String((e && e.message) || e) }) + '\n', () => process.exit(1))
  })
}
