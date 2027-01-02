/**
 * iMrocket 一次性配置/订阅 worker（ELECTRON_RUN_AS_NODE=1 下运行）。
 * 每次调用跑完即退出，不留下 Node/Electron 常驻进程；最后一行以 __WORKER_JSON__ 前缀输出结构化结果。
 */
import fs from 'node:fs'
import path from 'node:path'
import { loadSettings, updateSettings } from '../main/store'
import { loadSubs, updateSubs, proxyMeta, parseSubscriptionText, applySubFilter, migrateLegacySubscriptions, toNodeUri } from '../main/subscription'
import { applyNodePatch, findNodeTarget, getNodeDetail } from '../main/node-edit'
import { syncSettingsNodeRefs, pruneDanglingSettingsNodeRefs } from '../main/node-refs'
import { writeConfigValidated, buildConfigText, extractConfigNodeNames } from '../main/config-build'
import { addSubscriptionCore, refreshSubscriptionCore, updateSubscriptionsCore, updateSubscriptionMetaCore } from '../main/sub-ops'
import { ensureGeoData, ensurePersistentHelperForCurrentSettings } from '../main/core'
import { DEFAULT_MIXED_PORT } from '../main/defaults'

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

/** 重建前清掉指向已不存在节点的 settings 引用（固定节点/分组/代理链），避免旧节点池删除后残留僵死锁定或悬空 dialer-proxy */
function sanitizeDanglingSettingsRefs(): void {
  try {
    const cur = loadSettings()
    const subs = loadSubs()
    const draft = buildConfigText(cur, subs)
    const names = extractConfigNodeNames(draft)
    if (!names) return
    const probe = JSON.parse(JSON.stringify(cur))
    if (!pruneDanglingSettingsNodeRefs(probe, names)) return
    updateSettings((fresh: any) => {
      pruneDanglingSettingsNodeRefs(fresh, names)
      return fresh
    })
    console.error('[worker] cleaned dangling node refs before rebuild')
  } catch (e: any) {
    console.error('[worker] ref sanitize skipped:', String((e && e.message) || e))
  }
}

/** 在内存草稿上清理悬空节点引用并生成配置：预校验通过后再把清理结果合并回 settings。
 *  订阅删减/刷新导致旧节点消失时，避免 proxyChains 等悬空引用让内核预校验失败；失败时磁盘设置保持原样。 */
function buildConfigWithPrunedRefs(): ReturnType<typeof writeConfigValidated> {
  const subs = loadSubs()
  const draft: any = JSON.parse(JSON.stringify(loadSettings()))
  let pruneNames: Set<string> | null = null
  try {
    const names = extractConfigNodeNames(buildConfigText(draft, subs))
    if (names && pruneDanglingSettingsNodeRefs(draft, names)) pruneNames = names
  } catch { /* 配置生成错误交给 writeConfigValidated 统一抛出并回滚订阅 */ }
  const built = writeConfigValidated(draft, subs)
  if (pruneNames) {
    try {
      updateSettings((fresh: any) => {
        pruneDanglingSettingsNodeRefs(fresh, pruneNames as Set<string>)
        return fresh
      })
    } catch (e: any) {
      console.error('[worker] persist pruned refs skipped:', String((e && e.message) || e))
    }
  }
  return built
}

async function runCommand(args: string[]): Promise<any> {
  const cmd = args[0] || ''
  const coreRunning = boolFlag(args, '--core-running')
  const userData = process.env.IMROCKET_USER_DATA || appUserData()
  fs.mkdirSync(userData, { recursive: true })
  try { migrateLegacySubscriptions() } catch (e: any) { console.error('[worker] migrate subs skipped:', String((e && e.message) || e)) }

  if (cmd === 'rebuild') {
    await ensureGeoData()
    sanitizeDanglingSettingsRefs()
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
      const built = buildConfigWithPrunedRefs()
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
      const built = buildConfigWithPrunedRefs()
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
        const built = buildConfigWithPrunedRefs()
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
      // 删除订阅会移除对应节点：先在草稿设置上剪掉悬空的固定节点/分组/代理链引用，
      // 内核预校验通过后再落盘设置，失败回滚订阅时不会误丢用户的固定节点等设置
      const built = buildConfigWithPrunedRefs()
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
    try {
      const map: Record<string, { id: string; name: string }> = {}
      for (const g of groups) for (const n of g.nodes) if (!map[n]) map[n] = { id: g.id, name: g.name }
      fs.writeFileSync(path.join(userData, 'node-sub-map.json'), JSON.stringify({ at: Date.now(), map }), { encoding: 'utf-8', mode: 0o600 })
    } catch { /* 缓存失败不影响节点分组 */ }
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
    const detail: any = getNodeDetail(loadSubs(), argVal(args, '--name'))
    if (detail && detail.ok && detail.proxy) {
      try { detail.uri = toNodeUri(detail.proxy) } catch { detail.uri = '' }
    }
    return detail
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
  if (cmd === 'speedtest') {
    // 原生首页「网络测速」走同一套安全测速引擎（原生 net/tls + 代理 CONNECT），避免在 Swift 里重复一套网络实现
    const { runSpeedtest } = await import('../main/speedtest')
    const via = argVal(args, '--via', 'direct') === 'proxy' ? 'proxy' : 'direct'
    const proxyPort = via === 'proxy' ? Math.max(0, Math.round(Number(argVal(args, '--port', '0')) || 0)) : 0
    if (via === 'proxy' && proxyPort <= 0) return { ok: false, error: '代理测速缺少本地端口' }
    const baseUrl = argVal(args, '--base-url', process.env.IMROCKET_SPEEDTEST_BASE || '') || undefined
    const numOpt = (key: string): number | undefined => {
      const raw = argVal(args, key, '')
      if (raw === '') return undefined
      const n = Number(raw)
      return Number.isFinite(n) && n > 0 ? n : undefined
    }
    const result = await runSpeedtest({
      proxyHost: argVal(args, '--proxy-host', '127.0.0.1') || '127.0.0.1',
      proxyPort,
      baseUrl,
      timeoutMs: numOpt('--timeout-ms'),
      downBytes: numOpt('--down-bytes'),
      upBytes: numOpt('--up-bytes'),
      streams: numOpt('--streams'),
      latencySamples: numOpt('--latency-samples'),
      windowMs: numOpt('--window-ms')
    })
    return { ok: true, result }
  }
  throw new Error('未知 worker 命令：' + cmd + '（支持 rebuild / import-sub / refresh-sub / update-subs / remove-sub / ensure-geo / install-helper / ping / core-check-update / core-update-download / speedtest）')
}

/** 常驻快速 worker（原生壳内置）：按行接收 {"id":n,"args":[...]}，顺序执行并回写 __WORKER_RESULT__。
 *  只承接毫秒级配置/读取类命令，避免每次点击都冷启动 Electron Studio；长任务仍走一次性 worker 隔离。 */
async function serve(): Promise<void> {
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
  rl.on('close', () => { chain.then(() => process.exit(0)) })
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
