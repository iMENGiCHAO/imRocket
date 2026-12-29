/**
 * 应用自动更新（application updater）
 *
 * 为什么不用 electron-updater：
 * 本项目要求「不引入新依赖、离线可构建」，而自动更新的真正难点不在库，而在
 * 「版本比较正确 / 下载包完整 / 替换失败能回滚 / 不降级 / 不装错包」这四件事。
 * 用 Node 内置能力实现这四件事，代码量小、可审计、零供应链风险。
 *
 * 默认更新源是项目自己的 GitHub Releases（iMENGiCHAO/imRocket 的 latest release），
 * 直接解析 GitHub API 返回的 Release JSON：tag_name + assets 里的 .dmg（含可选 sha256 digest）。
 * 也兼容自定义更新 JSON：
 *   { "version": "1.0.1", "url": "https://.../iMrocket-1.0.1.dmg", "sha256": "...", "notes": "..." }
 * 填进设置即可覆盖默认源。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { proxyFetchBuffer, downloadViaProxy } from './proxy-http.ts'

export const DEFAULT_UPDATE_FEED = 'https://api.github.com/repos/iMENGiCHAO/imRocket/releases/latest'

export interface UpdateNetOptions {
  /** 内核运行时传入本机 mixed 端口，优先走代理检查/下载，不修改系统网络 */
  proxyUrl?: string
  /** 代理失败时是否回退直连（默认 true；校验失败同样允许直连重试一次） */
  directFallback?: boolean
}

export interface UpdateInfo {
  version: string
  url: string
  sha256?: string
  notes?: string
  size?: number
  publishedAt?: string
}

interface ParsedVersion {
  nums: number[]
  pre: string
}

/** 拆版本号：0.2.0-beta.1 → { nums:[0,2,0], pre:'beta.1' } */
function parseVersion(v: string): ParsedVersion {
  const raw = String(v || '').trim().replace(/^v/i, '')
  if (!raw) return { nums: [], pre: '' }
  const nums: number[] = []
  for (const seg of raw.split('-')[0].split('.')) {
    const n = Number(seg)
    nums.push(Number.isFinite(n) ? n : 0)
  }
  return { nums, pre: raw.split('-').slice(1).join('-') }
}

/**
 * 比较版本：a>b → 1，a<b → -1，相等 → 0。
 * 遵循 semver：数字段先比；数字段相同时，**预发布版小于正式版**（0.2.0-beta.1 < 0.2.0），
 * 两边都是预发布则按预发布标识符逐段比较（数字段按数值比，纯数字段小于含字母段）。
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  const n = Math.max(pa.nums.length, pb.nums.length)
  for (let i = 0; i < n; i++) {
    const x = pa.nums[i] ?? 0
    const y = pb.nums[i] ?? 0
    if (x !== y) return x > y ? 1 : -1
  }
  if (pa.pre === pb.pre) return 0
  if (!pa.pre) return 1
  if (!pb.pre) return -1
  const sa = pa.pre.split('.').map(s => (/^\d+$/.test(s) ? Number(s) : s))
  const sb = pb.pre.split('.').map(s => (/^\d+$/.test(s) ? Number(s) : s))
  const m = Math.max(sa.length, sb.length)
  for (let i = 0; i < m; i++) {
    const x = sa[i]
    const y = sb[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (typeof x === 'number' && typeof y === 'number') {
      if (x !== y) return x > y ? 1 : -1
      continue
    }
    const sx = String(x)
    const sy = String(y)
    if (sx !== sy) return sx > sy ? 1 : -1
  }
  return 0
}

/** 远端是否比本地新。本地版本为空（开发态）时视为有新版本 */
export function isNewer(remote: string, local: string): boolean {
  if (!String(remote || '').trim()) return false
  if (!String(local || '').trim()) return true
  return compareVersions(remote, local) > 0
}

type ReleaseArch = 'x64' | 'arm64' | 'universal' | 'unknown'

function normalizeTargetArch(arch: string): 'x64' | 'arm64' {
  return /^(?:arm64|aarch64)$/i.test(String(arch || '').trim()) ? 'arm64' : 'x64'
}

/** 从资产文件名识别目标架构；带 universal 字样的包两种架构通用 */
function classifyAssetArch(name: string): ReleaseArch {
  if (/universal|通用/i.test(name)) return 'universal'
  if (/arm64|aarch64|apple[-_ ]?silicon/i.test(name)) return 'arm64'
  if (/(?:^|[^a-z0-9])(?:x64|amd64|x86_64)(?:[^a-z0-9]|$)/i.test(name) || /intel/i.test(name)) return 'x64'
  return 'unknown'
}

/** 按当前进程架构挑选 .dmg：x64 → x64 > universal；arm64 → arm64 > universal；绝不跨架构降级 */
function pickReleaseDmg(dmgs: any[], arch: string): any {
  const target = normalizeTargetArch(arch)
  const labeled = dmgs.map((a) => ({ a, kind: classifyAssetArch(String(a?.name || '')) }))
  const exact = labeled.find((x) => x.kind === target)
  if (exact) return exact.a
  const universal = labeled.find((x) => x.kind === 'universal')
  if (universal) return universal.a
  // 兼容历史单包 Release：所有资产都没写架构时视为通用包；只要存在架构标注却没有匹配项就明确报错
  if (labeled.every((x) => x.kind === 'unknown')) return labeled[0].a
  const names = dmgs.map((x) => String(x?.name || '')).filter(Boolean).join('、')
  throw new Error('当前系统架构（' + target + '）没有可用的安装包：更新源仅提供 ' + names + '，已停止更新以避免安装错误架构的版本')
}

/** 按平台从资产列表里挑选自动更新包：macOS→dmg，Windows→zip（自更新脚本覆盖解压，兼容 NSIS 目录与便携版），Linux→AppImage */
function pickReleaseAssetForPlatform(assets: any[], arch: string, platform: string): any | null {
  if (platform === 'win32') {
    const zips = assets.filter((a) => {
      const name = String(a?.name || '')
      const url = String(a?.browser_download_url || '')
      return /\.zip$/i.test(name) && /win/i.test(name) && /^https?:\/\//i.test(url)
    })
    if (!zips.length) return null
    const target = normalizeTargetArch(arch)
    const labeled = zips.map((a) => ({ a, kind: classifyAssetArch(String(a?.name || '')) }))
    return labeled.find((x) => x.kind === target)?.a || labeled.find((x) => x.kind === 'unknown')?.a || null
  }
  if (platform === 'linux') {
    const imgs = assets.filter((a) => {
      const name = String(a?.name || '')
      const url = String(a?.browser_download_url || '')
      return /\.appimage$/i.test(name) && /^https?:\/\//i.test(url)
    })
    if (!imgs.length) return null
    const target = normalizeTargetArch(arch)
    const labeled = imgs.map((a) => ({ a, kind: classifyAssetArch(String(a?.name || '')) }))
    return labeled.find((x) => x.kind === target)?.a || labeled.find((x) => x.kind === 'unknown')?.a || null
  }
  const dmgs = assets.filter((a) => {
    const name = String(a?.name || '')
    const url = String(a?.browser_download_url || '')
    return /\.dmg$/i.test(name) && /^https?:\/\//i.test(url)
  })
  if (!dmgs.length) return null
  return pickReleaseDmg(dmgs, arch)
}

/** 解析 GitHub Releases API 的 latest release JSON；按当前平台与架构挑选对应资产 */
export function parseGitHubRelease(raw: unknown, arch: string = process.arch, platform: string = process.platform): UpdateInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, any>
  if (typeof o.tag_name !== 'string' || !o.tag_name.trim()) return null
  const version = o.tag_name.trim().replace(/^v/i, '')
  const assets: any[] = Array.isArray(o.assets) ? o.assets : []
  const pick = pickReleaseAssetForPlatform(assets, arch, platform)
  if (!pick) return null
  const url = String(pick.browser_download_url).trim()
  if (!/^https?:\/\//i.test(url)) return null
  const info: UpdateInfo = { version, url }
  const digest = typeof pick.digest === 'string' ? pick.digest.trim() : ''
  const m = digest.match(/^sha256:([0-9a-f]{64})$/i)
  if (m) info.sha256 = m[1].toLowerCase()
  if (typeof o.body === 'string' && o.body.trim()) info.notes = o.body
  if (typeof pick.size === 'number' && Number.isFinite(pick.size)) info.size = pick.size
  if (typeof o.published_at === 'string') info.publishedAt = o.published_at
  return info
}

/** 解析更新源 JSON（自定义 feed 或 GitHub Release）。字段缺失或类型不对一律返回 null（失败即不更新，不猜） */
export function parseFeed(raw: unknown, arch: string = process.arch, platform: string = process.platform): UpdateInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  // GitHub Releases API 响应带 tag_name/assets（没有自定义 version/url）
  if ((!o.version || !o.url) && typeof (o as any).tag_name === 'string') return parseGitHubRelease(raw, arch, platform)
  const version = typeof o.version === 'string' ? o.version.trim() : ''
  if (!version) return null
  // 新版 latest.json：按平台选择资产；有 platforms 但没有当前平台条目时返回 null，避免把别的系统安装包下载下来
  const platforms = o.platforms && typeof o.platforms === 'object' && !Array.isArray(o.platforms)
    ? (o.platforms as Record<string, any>)
    : null
  let url = typeof o.url === 'string' ? o.url.trim() : ''
  let sha256 = typeof o.sha256 === 'string' ? o.sha256.trim() : ''
  let size = typeof o.size === 'number' && Number.isFinite(o.size) ? o.size : undefined
  if (platforms) {
    const p = platforms[platform]
    if (!p || typeof p !== 'object') return null
    const pu = typeof p.url === 'string' ? p.url.trim() : ''
    if (!/^https?:\/\//i.test(pu)) return null
    url = pu
    sha256 = typeof p.sha256 === 'string' ? p.sha256.trim() : ''
    size = typeof p.size === 'number' && Number.isFinite(p.size) ? p.size : undefined
  }
  if (!url || !/^https?:\/\//i.test(url)) return null
  const info: UpdateInfo = { version, url }
  const cleanSha = sha256.replace(/^sha256:/i, '')
  if (/^[0-9a-f]{64}$/i.test(cleanSha)) info.sha256 = cleanSha.toLowerCase()
  if (typeof o.notes === 'string') info.notes = o.notes
  if (typeof size === 'number') info.size = size
  if (typeof o.publishedAt === 'string') info.publishedAt = o.publishedAt
  return info
}

function headerValue(headers: unknown, name: string): string {
  const key = name.toLowerCase()
  if (!headers) return ''
  const h = headers as any
  if (typeof h.get === 'function') return String(h.get(name) || '')
  if (typeof h === 'object') {
    for (const k of Object.keys(h)) {
      if (k.toLowerCase() === key) {
        const v = h[k]
        return Array.isArray(v) ? String(v[0] || '') : String(v || '')
      }
    }
  }
  return ''
}

/** 更新源 HTTP 错误统一出口：GitHub 限流给出中文等待时间，而不是一串英文状态码 */
export function updateHttpError(status: number, headers: unknown, isGhApi: boolean): Error {
  if (isGhApi && (status === 403 || status === 429)) {
    const reset = Number(headerValue(headers, 'x-ratelimit-reset'))
    const resetAtMs = Number.isFinite(reset) && reset > 0 ? reset * 1000 : 0
    if (resetAtMs > Date.now()) {
      const mins = Math.max(1, Math.ceil((resetAtMs - Date.now()) / 60000))
      return new Error('GitHub API 已触发限流，约 ' + mins + ' 分钟后恢复（可稍后重试或填写自定义更新源）')
    }
    return new Error('GitHub API 可能限流（HTTP ' + status + '），请稍后重试或填写自定义更新源')
  }
  const hint = isGhApi && status === 404 ? '（仓库还没有发布 Release）' : ''
  return new Error('更新源返回 HTTP ' + status + hint)
}

function parseUpdateJson(text: string, arch: string = process.arch, platform: string = process.platform): UpdateInfo {
  let json: unknown
  try { json = JSON.parse(text) } catch { throw new Error('更新源不是合法 JSON') }
  const info = parseFeed(json, arch, platform)
  if (!info) throw new Error('当前平台没有可用的更新包（需要 GitHub Release 提供对应平台资产，或自定义更新源提供该平台的下载地址）')
  return info
}

async function fetchUpdateInfoDirect(url: string, isGhApi: boolean, timeoutMs: number): Promise<UpdateInfo> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'iRocket-Updater',
        ...(isGhApi ? { Accept: 'application/vnd.github+json' } : {})
      }
    })
    if (!res.ok) throw updateHttpError(res.status, res.headers, isGhApi)
    return parseUpdateJson(await res.text())
  } finally { clearTimeout(timer) }
}

/** 拉取更新源（GET，15 秒超时）；优先走本机代理，失败回退直连；留空默认走项目 GitHub Releases */
export async function fetchUpdateInfo(feedUrl: string, timeoutMs = 15000, opts: UpdateNetOptions = {}): Promise<UpdateInfo> {
  const url = String(feedUrl || '').trim() || DEFAULT_UPDATE_FEED
  const isGhApi = /api\.github\.com/i.test(url)
  const direct = (): Promise<UpdateInfo> => fetchUpdateInfoDirect(url, isGhApi, timeoutMs)
  if (!opts.proxyUrl) return direct()
  try {
    const r = await proxyFetchBuffer(url, {
      proxyUrl: opts.proxyUrl,
      timeoutMs,
      maxBytes: 4 * 1024 * 1024,
      headers: { 'User-Agent': 'iRocket-Updater', ...(isGhApi ? { Accept: 'application/vnd.github+json' } : {}) }
    })
    if (r.status < 200 || r.status >= 300) throw updateHttpError(r.status, r.headers, isGhApi)
    return parseUpdateJson(r.body.toString('utf8'))
  } catch (proxyErr: any) {
    if (opts.directFallback === false) throw proxyErr
    try {
      return await direct()
    } catch (directErr: any) {
      throw new Error('通过代理检查更新失败（' + String(proxyErr?.message || proxyErr) + '）；直连也失败（' + String(directErr?.message || directErr) + '）')
    }
  }
}

/** 流式计算文件 SHA-256（大文件不占内存） */
export function sha256File(filePath: string): string {
  const h = crypto.createHash('sha256')
  const fd = fs.openSync(filePath, 'r')
  try {
    const buf = Buffer.allocUnsafe(1024 * 256)
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null)
      if (n <= 0) break
      h.update(buf.subarray(0, n))
    }
  } finally { fs.closeSync(fd) }
  return h.digest('hex')
}

/** 校验下载文件。没给期望值时只回报实际值（不阻塞） */
export function verifyChecksum(filePath: string, expected?: string): { ok: boolean; actual: string; reason?: string } {
  if (!fs.existsSync(filePath)) return { ok: false, actual: '', reason: '文件不存在' }
  const actual = sha256File(filePath)
  if (!expected) return { ok: true, actual }
  if (actual.toLowerCase() !== expected.toLowerCase()) {
    return { ok: false, actual, reason: 'SHA-256 不匹配（期望 ' + expected.slice(0, 12) + '…，实际 ' + actual.slice(0, 12) + '…）' }
  }
  return { ok: true, actual }
}

export interface DownloadResult {
  ok: boolean
  file?: string
  bytes?: number
  sha256?: string
  reason?: string
  via?: 'proxy' | 'direct'
}

async function downloadDirectOnce(info: UpdateInfo, partPath: string, timeoutMs: number): Promise<void> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(info.url, { signal: ac.signal, redirect: 'follow', headers: { 'User-Agent': 'iRocket-Updater' } })
    if (!res.ok) throw new Error('下载失败 HTTP ' + res.status)
    if (!res.body) throw new Error('下载响应没有内容')
    await pipeline(Readable.fromWeb(res.body as any), fs.createWriteStream(partPath))
  } finally { clearTimeout(timer) }
}

/** 下载更新包到 destDir：先写 .part，校验通过再原子改名；任何失败都清掉半截文件。
 *  传 proxyUrl 时优先走本机代理，失败（网络或校验）回退直连重试一次。 */
export async function downloadUpdate(info: UpdateInfo, destDir: string, timeoutMs = 600000, opts: UpdateNetOptions = {}): Promise<DownloadResult> {
  // 自动更新属于「以新代码替换旧代码」，没有校验值就拒绝安装：
  // 宁可这次不更新，也不能接受一个无法验证来源的安装包。
  if (!info.sha256) return { ok: false, reason: '更新包缺少 SHA-256 校验值，已拒绝安装（发布 Release 时需提供 digest 或 sha256）' }
  fs.mkdirSync(destDir, { recursive: true })
  const name = path.basename(new URL(info.url).pathname) || 'update.bin'
  const finalPath = path.join(destDir, name)
  const partPath = finalPath + '.part'

  const attempt = async (via: 'proxy' | 'direct'): Promise<DownloadResult> => {
    try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath) } catch { /* ignore */ }
    try {
      if (via === 'proxy') {
        if (!opts.proxyUrl) throw new Error('未配置代理')
        await downloadViaProxy(info.url, partPath, { proxyUrl: opts.proxyUrl, timeoutMs, idleTimeoutMs: Math.min(timeoutMs, 30000), maxBytes: Math.max(Number(info.size) || 0, 0) || undefined })
      } else {
        await downloadDirectOnce(info, partPath, timeoutMs)
      }
      const bytes = fs.statSync(partPath).size
      if (bytes <= 0) throw new Error('下载内容为空')
      if (typeof info.size === 'number' && info.size > 0 && bytes !== info.size) {
        throw new Error('更新包大小与发布信息不一致（可能被截断或篡改）')
      }
      const chk = verifyChecksum(partPath, info.sha256)
      if (!chk.ok) {
        const err: any = new Error(chk.reason || '校验失败')
        err.actual = chk.actual
        throw err
      }
      fs.renameSync(partPath, finalPath)
      return { ok: true, file: finalPath, bytes, sha256: chk.actual, via }
    } catch (e: any) {
      try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath) } catch { /* ignore */ }
      return { ok: false, reason: String(e?.message || e), sha256: e?.actual }
    }
  }

  if (!opts.proxyUrl) return attempt('direct')
  const viaProxy = await attempt('proxy')
  if (viaProxy.ok) return viaProxy
  if (opts.directFallback === false) return viaProxy
  const viaDirect = await attempt('direct')
  if (viaDirect.ok) return viaDirect
  return { ok: false, reason: '代理下载失败（' + String(viaProxy.reason || '未知错误') + '）；直连也失败（' + String(viaDirect.reason || '未知错误') + '）' }
}

/** 启动时清理上次更新/内核升级遗留的临时目录（下载包可达数百 MB），避免越积越多 */
export function cleanupUpdaterTemp(tempRoot: string): string[] {
  const removed: string[] = []
  for (const name of ['xiaohuojian-update', 'xiaohuojian-core']) {
    const p = path.join(tempRoot, name)
    try {
      if (fs.existsSync(p)) {
        fs.rmSync(p, { recursive: true, force: true })
        removed.push(p)
      }
    } catch { /* 清理失败不阻断启动 */ }
  }
  return removed
}

export interface UpdateCacheEntry {
  feed: string
  savedAt: string
  info: UpdateInfo
}

/** 保存最近一次成功检查的更新信息，用于 GitHub 限流/断网时给出缓存结果（0600 原子写） */
export function saveUpdateCache(file: string, feedUrl: string, info: UpdateInfo, nowMs = Date.now()): boolean {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const entry: UpdateCacheEntry = { feed: String(feedUrl || '').trim(), savedAt: new Date(nowMs).toISOString(), info }
    const tmp = file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(entry, null, 2) + '\n', { encoding: 'utf-8', mode: 0o600 })
    try { fs.chmodSync(tmp, 0o600) } catch { /* ignore */ }
    fs.renameSync(tmp, file)
    return true
  } catch { return false }
}

/** 读取同一更新源在有效期内的缓存；过期/损坏/来源不符/字段非法返回 null */
export function loadUpdateCache(file: string, feedUrl: string, maxAgeMs = 7 * 24 * 3600 * 1000, nowMs = Date.now()): UpdateInfo | null {
  try {
    if (!fs.existsSync(file)) return null
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'))
    if (!raw || typeof raw !== 'object') return null
    if (String(raw.feed || '').trim() !== String(feedUrl || '').trim()) return null
    const saved = Date.parse(String(raw.savedAt || ''))
    if (!Number.isFinite(saved)) return null
    const age = nowMs - saved
    if (age < -5 * 60 * 1000 || age > Math.max(0, Number(maxAgeMs) || 0)) return null
    return parseFeed(raw.info)
  } catch { return null }
}
