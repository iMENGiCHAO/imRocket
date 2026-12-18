/**
 * 内核（mihomo）独立升级
 *
 * 为什么内核要与 App 版本解耦：
 * App 一年发几个版本，mihomo 几周就发一次。让用户等 App 更新才能拿到新内核，是把两件事绑死。
 * 所以内核走自己的通道：GitHub 官方 release → 挑当前平台资产 → 校验 → 原子替换 → 重启内核。
 * 升级失败必须能一键回滚到旧内核（升级失败比不升级更糟：整机断网）。
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'

export const CORE_REPO = 'MetaCubeX/mihomo'

export interface CoreUpdateInfo {
  version: string
  assetName: string
  url: string
  sha256?: string
  size?: number
  publishedAt?: string
  notes?: string
}

/** 当前平台标识（对齐 mihomo release 资产命名） */
export function detectPlatform(platform = process.platform, arch = process.arch): string {
  const os = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'darwin' : platform
  const a = arch === 'x64' ? 'amd64' : arch === 'arm64' ? 'arm64' : arch
  return os + '-' + a
}

/** 从 GitHub release JSON 里挑出当前平台的 mihomo 资产 */
export function parseGhRelease(raw: unknown, platform = detectPlatform()): CoreUpdateInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, any>
  const tag = typeof o.tag_name === 'string' ? o.tag_name : ''
  if (!tag) return null
  const assets: any[] = Array.isArray(o.assets) ? o.assets : []
  const hit = assets.find((a: any) =>
    a && typeof a.name === 'string' &&
    a.name.includes(platform) &&
    (a.name.endsWith('.gz') || a.name.endsWith('.zip'))
  )
  if (!hit) return null
  if (typeof hit.browser_download_url !== 'string' || !/^https:\/\//i.test(hit.browser_download_url)) return null
  const info: CoreUpdateInfo = {
    version: tag.replace(/^v/i, ''),
    assetName: String(hit.name),
    url: String(hit.browser_download_url)
  }
  // GitHub 新版 API 会在 asset 上给 digest（形如 sha256:xxxx）
  if (typeof hit.digest === 'string' && /^sha256:[0-9a-f]{64}$/i.test(hit.digest.trim())) {
    info.sha256 = hit.digest.trim().slice(7).toLowerCase()
  }
  if (typeof hit.size === 'number') info.size = hit.size
  if (typeof o.published_at === 'string') info.publishedAt = o.published_at
  if (typeof o.body === 'string') info.notes = o.body.slice(0, 2000)
  return info
}

/** 拉取 GitHub 最新 release 并解析出当前平台资产 */
export async function fetchLatestCoreRelease(repo = CORE_REPO, platform = detectPlatform(), timeoutMs = 20000): Promise<CoreUpdateInfo> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch('https://api.github.com/repos/' + repo + '/releases/latest', {
      signal: ac.signal,
      headers: { 'User-Agent': 'xiaohuojian-desktop', 'Accept': 'application/vnd.github+json' }
    })
    if (!res.ok) throw new Error('GitHub 返回 HTTP ' + res.status)
    const json: unknown = await res.json()
    const info = parseGhRelease(json, platform)
    if (!info) throw new Error('该 release 没有适配 ' + platform + ' 的资产')
    return info
  } finally { clearTimeout(timer) }
}

/** 从已安装内核的 -v 输出里抽版本号 */
export function parseCoreVersion(text: string): string {
  const m = String(text || '').match(/v?(\d+\.\d+\.\d+[\w.+-]*)/)
  return m ? m[1] : ''
}

export interface CoreDownloadResult {
  ok: boolean
  file?: string
  sha256?: string
  bytes?: number
  reason?: string
}

/** 下载并解压内核资产（.gz → 原始二进制），校验 SHA-256 */
export async function downloadCoreAsset(info: CoreUpdateInfo, destDir: string, timeoutMs = 600000): Promise<CoreDownloadResult> {
  fs.mkdirSync(destDir, { recursive: true })
  const outPath = path.join(destDir, 'mihomo-new')
  const gzPath = path.join(destDir, 'mihomo-new.gz')
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(info.url, { signal: ac.signal, redirect: 'follow' })
    if (!res.ok) throw new Error('下载失败 HTTP ' + res.status)
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length) throw new Error('下载内容为空')
    const raw = info.assetName.endsWith('.gz') ? zlib.gunzipSync(buf) : buf
    const sha = crypto.createHash('sha256').update(raw).digest('hex')
    if (info.sha256 && sha !== info.sha256.toLowerCase()) {
      return { ok: false, sha256: sha, reason: 'SHA-256 不匹配（期望 ' + info.sha256.slice(0, 12) + '…，实际 ' + sha.slice(0, 12) + '…）' }
    }
    fs.writeFileSync(outPath, raw)
    fs.chmodSync(outPath, 0o755)
    return { ok: true, file: outPath, sha256: sha, bytes: raw.length }
  } catch (e: any) {
    return { ok: false, reason: String(e?.message || e) }
  } finally {
    clearTimeout(timer)
    try { if (fs.existsSync(gzPath)) fs.unlinkSync(gzPath) } catch { /* ignore */ }
  }
}

export interface InstallCoreResult {
  ok: boolean
  backupPath?: string
  reason?: string
}

/**
 * arm64 macOS 要求可执行文件至少带 ad-hoc 签名，否则内核会被系统直接杀掉。
 * 下载来的官方二进制通常未签名，替换后补一次 ad-hoc 签名；失败不阻塞（x64 不受影响）。
 */
function adhocSign(file: string): void {
  if (process.platform !== 'darwin') return
  try {
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', file], { stdio: 'ignore', timeout: 20000 })
  } catch { /* 签名失败交给启动阶段报错，避免误判替换失败 */ }
}

/**
 * 原子替换内核二进制：旧文件改名备份 → 新文件就位 → 失败回滚。
 * 同目录 rename 是 POSIX 原子操作，不会出现「半个内核」。
 */
export function installCoreBinary(targetPath: string, newBinaryPath: string): InstallCoreResult {
  if (!fs.existsSync(newBinaryPath)) return { ok: false, reason: '新内核文件不存在' }
  const backupPath = targetPath + '.bak-' + Date.now()
  let moved = false
  try {
    if (fs.existsSync(targetPath)) { fs.renameSync(targetPath, backupPath); moved = true }
    fs.copyFileSync(newBinaryPath, targetPath)
    fs.chmodSync(targetPath, 0o755)
    adhocSign(targetPath)
    return { ok: true, backupPath }
  } catch (e: any) {
    try { if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath) } catch { /* ignore */ }
    if (moved) { try { fs.renameSync(backupPath, targetPath) } catch { /* ignore */ } }
    return { ok: false, reason: String(e?.message || e) }
  }
}

/** 回滚到备份内核 */
export function rollbackCoreBinary(targetPath: string, backupPath: string): boolean {
  try {
    if (!fs.existsSync(backupPath)) return false
    if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath)
    fs.renameSync(backupPath, targetPath)
    fs.chmodSync(targetPath, 0o755)
    return true
  } catch {
    return false
  }
}
