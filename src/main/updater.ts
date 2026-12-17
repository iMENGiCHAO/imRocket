/**
 * 应用自动更新（application updater）
 *
 * 为什么不用 electron-updater：
 * 本项目要求「不引入新依赖、离线可构建」，而自动更新的真正难点不在库，而在
 * 「版本比较正确 / 下载包完整 / 替换失败能回滚 / 不降级 / 不装错包」这四件事。
 * 用 Node 内置能力实现这四件事，代码量小、可审计、零供应链风险。
 *
 * 更新源是「自己的一份 JSON」，与发布平台解耦：
 *   { "version": "0.2.0", "url": "https://.../小火箭-0.2.0.dmg", "sha256": "...", "notes": "..." }
 * 放到 GitHub Releases / 对象存储 / 自建静态站都行 —— 填进设置即可生效。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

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

/** 解析更新源 JSON。字段缺失或类型不对一律返回 null（失败即不更新，不猜） */
export function parseFeed(raw: unknown): UpdateInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const version = typeof o.version === 'string' ? o.version.trim() : ''
  const url = typeof o.url === 'string' ? o.url.trim() : ''
  if (!version || !url) return null
  if (!/^https?:\/\//i.test(url)) return null
  const info: UpdateInfo = { version, url }
  if (typeof o.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(o.sha256.trim())) info.sha256 = o.sha256.trim().toLowerCase()
  if (typeof o.notes === 'string') info.notes = o.notes
  if (typeof o.size === 'number' && Number.isFinite(o.size)) info.size = o.size
  if (typeof o.publishedAt === 'string') info.publishedAt = o.publishedAt
  return info
}

/** 拉取更新源（GET，15 秒超时） */
export async function fetchUpdateInfo(feedUrl: string, timeoutMs = 15000): Promise<UpdateInfo> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(feedUrl, { signal: ac.signal, redirect: 'follow' })
    if (!res.ok) throw new Error('更新源返回 HTTP ' + res.status)
    const text = await res.text()
    let json: unknown
    try { json = JSON.parse(text) } catch { throw new Error('更新源不是合法 JSON') }
    const info = parseFeed(json)
    if (!info) throw new Error('更新源缺少 version/url 或 url 非法')
    return info
  } finally { clearTimeout(timer) }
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
}

/** 下载更新包到 destDir：先写 .part，校验通过再原子改名；任何失败都清掉半截文件 */
export async function downloadUpdate(info: UpdateInfo, destDir: string, timeoutMs = 600000): Promise<DownloadResult> {
  fs.mkdirSync(destDir, { recursive: true })
  const name = path.basename(new URL(info.url).pathname) || 'update.bin'
  const finalPath = path.join(destDir, name)
  const partPath = finalPath + '.part'
  try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath) } catch { /* ignore */ }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(info.url, { signal: ac.signal, redirect: 'follow' })
    if (!res.ok) throw new Error('下载失败 HTTP ' + res.status)
    if (!res.body) throw new Error('下载响应没有内容')
    await pipeline(Readable.fromWeb(res.body as any), fs.createWriteStream(partPath))
    const bytes = fs.statSync(partPath).size
    if (bytes <= 0) throw new Error('下载内容为空')
    const chk = verifyChecksum(partPath, info.sha256)
    if (!chk.ok) {
      try { fs.unlinkSync(partPath) } catch { /* ignore */ }
      return { ok: false, reason: chk.reason || '校验失败', sha256: chk.actual }
    }
    fs.renameSync(partPath, finalPath)
    return { ok: true, file: finalPath, bytes, sha256: chk.actual }
  } catch (e: any) {
    try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath) } catch { /* ignore */ }
    return { ok: false, reason: String(e?.message || e) }
  } finally { clearTimeout(timer) }
}
