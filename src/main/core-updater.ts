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
import { proxyFetchBuffer, downloadViaProxy } from './proxy-http.ts'

export const CORE_REPO = 'MetaCubeX/mihomo'
export const SINGBOX_REPO = 'SagerNet/sing-box'
export type CoreKernel = 'mihomo' | 'singbox'

export function coreRepoFor(kernel: CoreKernel = 'mihomo'): string {
  return kernel === 'singbox' ? SINGBOX_REPO : CORE_REPO
}

export interface CoreNetOptions {
  proxyUrl?: string
  directFallback?: boolean
}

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

/** 从 GitHub release JSON 里挑出当前平台的 mihomo / sing-box 资产 */
export function parseGhRelease(raw: unknown, platform = detectPlatform(), kernel: CoreKernel = 'mihomo'): CoreUpdateInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, any>
  const tag = typeof o.tag_name === 'string' ? o.tag_name : ''
  if (!tag) return null
  const assets: any[] = Array.isArray(o.assets) ? o.assets : []
  const isStandardMihomoAsset = (name: string): boolean =>
    // mihomo 发布同时提供 compatible（老 CPU）与 v1/v2/v3 指令集变体；默认应选标准构建，避免把兼容版当常规内核装给现代机器
    !/compatible|go\d+|-v[123]-/i.test(name)
  const win = platform.includes('windows')
  const hit = kernel === 'singbox'
    ? assets.find((a: any) =>
        a && typeof a.name === 'string' &&
        a.name.includes(platform) &&
        (win ? a.name.endsWith('.zip') : a.name.endsWith('.tar.gz')) &&
        !/legacy/i.test(a.name)
      )
    : (() => {
        const candidates = assets.filter((a: any) =>
          a && typeof a.name === 'string' &&
          a.name.includes(platform) &&
          (a.name.endsWith('.gz') || a.name.endsWith('.zip'))
        )
        return candidates.find((a: any) => isStandardMihomoAsset(a.name)) || candidates[0]
      })()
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

/** 拉取 GitHub 最新 release 并解析出当前平台资产；优先走本机代理，失败回退直连 */
export async function fetchLatestCoreRelease(repo = CORE_REPO, platform = detectPlatform(), timeoutMs = 20000, opts: CoreNetOptions = {}, kernel: CoreKernel = (repo === SINGBOX_REPO ? 'singbox' : 'mihomo')): Promise<CoreUpdateInfo> {
  const url = 'https://api.github.com/repos/' + repo + '/releases/latest'
  const headers: Record<string, string> = { 'User-Agent': 'iMrocket-desktop', 'Accept': 'application/vnd.github+json' }
  const parse = (json: unknown): CoreUpdateInfo => {
    const info = parseGhRelease(json, platform, kernel)
    if (!info) throw new Error('该 release 没有适配 ' + platform + ' 的资产')
    return info
  }
  const direct = async (): Promise<CoreUpdateInfo> => {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    try {
      const res = await fetch(url, { signal: ac.signal, headers })
      if (!res.ok) throw new Error('GitHub 返回 HTTP ' + res.status)
      return parse(await res.json())
    } finally { clearTimeout(timer) }
  }
  if (!opts.proxyUrl) return direct()
  try {
    const r = await proxyFetchBuffer(url, { proxyUrl: opts.proxyUrl, timeoutMs, maxBytes: 2 * 1024 * 1024, headers })
    if (r.status < 200 || r.status >= 300) throw new Error('GitHub 返回 HTTP ' + r.status)
    return parse(JSON.parse(r.body.toString('utf8')))
  } catch (proxyErr: any) {
    if (opts.directFallback === false) throw proxyErr
    try {
      return await direct()
    } catch (directErr: any) {
      throw new Error('通过代理检查内核更新失败（' + String(proxyErr?.message || proxyErr) + '）；直连也失败（' + String(directErr?.message || directErr) + '）')
    }
  }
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
  via?: 'proxy' | 'direct'
}

function findFileRecursive(root: string, match: (name: string, full: string) => boolean, depth = 0): string {
  if (depth > 4) return ''
  let entries: fs.Dirent[] = []
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { return '' }
  for (const ent of entries) {
    const full = path.join(root, ent.name)
    if (ent.isFile() && match(ent.name, full)) return full
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue
    const hit = findFileRecursive(path.join(root, ent.name), match, depth + 1)
    if (hit) return hit
  }
  return ''
}

/** 解压内核压缩包到目录：Windows 的 mihomo / sing-box 为 zip，其余平台为 .gz 或 .tar.gz */
function extractCoreArchive(archivePath: string, extractDir: string, ext: 'gz' | 'tar.gz' | 'zip'): void {
  try { fs.rmSync(extractDir, { recursive: true, force: true }) } catch { /* ignore */ }
  fs.mkdirSync(extractDir, { recursive: true })
  if (ext === 'zip') {
    // Windows 10+ 自带 bsdtar 可解 zip；显式用 System32\tar.exe，避免 PATH 中 Git GNU tar 误解析盘符
    const sysTar = process.platform === 'win32'
      ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
      : 'tar'
    execFileSync(fs.existsSync(sysTar) ? sysTar : 'tar.exe', ['-xf', archivePath, '-C', extractDir], { stdio: 'ignore', timeout: 60000 })
    return
  }
  const tarBin = process.platform === 'darwin' ? '/usr/bin/tar' : 'tar'
  execFileSync(tarBin, ['-xzf', archivePath, '-C', extractDir], { stdio: 'ignore', timeout: 60000 })
}

/** 下载并解压内核资产（.gz 直接解压；.zip / .tar.gz 解包后取可执行文件），校验 SHA-256；优先本机代理，失败回退直连 */
export async function downloadCoreAsset(info: CoreUpdateInfo, destDir: string, timeoutMs = 600000, opts: CoreNetOptions = {}, kernel: CoreKernel = (info.assetName.endsWith('.tar.gz') || info.assetName.endsWith('.zip') ? 'singbox' : 'mihomo'), onProgress?: (p: { received: number; total: number }) => void): Promise<CoreDownloadResult> {
  fs.mkdirSync(destDir, { recursive: true })
  const isSingbox = kernel === 'singbox' || info.assetName.endsWith('.tar.gz')
  const archiveExt: 'gz' | 'tar.gz' | 'zip' = info.assetName.endsWith('.zip') ? 'zip' : isSingbox ? 'tar.gz' : 'gz'
  const outPath = path.join(destDir, isSingbox ? 'sing-box-new' : 'mihomo-new')
  const gzPath = path.join(destDir, (isSingbox ? 'sing-box-new' : 'mihomo-new') + (archiveExt === 'zip' ? '.zip' : archiveExt === 'tar.gz' ? '.tar.gz' : '.gz'))

  const attempt = async (via: 'proxy' | 'direct'): Promise<CoreDownloadResult> => {
    try { if (fs.existsSync(gzPath)) fs.unlinkSync(gzPath) } catch { /* ignore */ }
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    try {
      if (via === 'proxy') {
        if (!opts.proxyUrl) throw new Error('未配置代理')
        await downloadViaProxy(info.url, gzPath, { proxyUrl: opts.proxyUrl, timeoutMs, idleTimeoutMs: Math.min(timeoutMs, 30000), onProgress: onProgress ? (r, t) => onProgress({ received: r, total: t }) : undefined })
      } else {
        const res = await fetch(info.url, { signal: ac.signal, redirect: 'follow', headers: { 'User-Agent': 'iMrocket-desktop' } })
        if (!res.ok) throw new Error('下载失败 HTTP ' + res.status)
        const total = Number(res.headers.get('content-length') || 0) || 0
        if (res.body && typeof res.body.getReader === 'function') {
          // 流式分块写盘并实时回报下载进度（支持大文件进度条，杜绝一次性读内存无反馈）
          const reader = res.body.getReader()
          const chunks: Buffer[] = []
          let received = 0
          let lastReport = 0
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (value && value.byteLength) {
              const b = Buffer.from(value)
              chunks.push(b); received += b.length
              const now = Date.now()
              if (onProgress && now - lastReport >= 120) { lastReport = now; onProgress({ received, total }) }
            }
          }
          if (onProgress) onProgress({ received, total })
          if (!received) throw new Error('下载内容为空')
          fs.writeFileSync(gzPath, Buffer.concat(chunks))
        } else {
          const buf = Buffer.from(await res.arrayBuffer())
          if (!buf.length) throw new Error('下载内容为空')
          fs.writeFileSync(gzPath, buf)
          if (onProgress) onProgress({ received: buf.length, total: buf.length })
        }
      }
      const buf = fs.readFileSync(gzPath)
      if (!buf.length) throw new Error('下载内容为空')
      const archiveSha = crypto.createHash('sha256').update(buf).digest('hex')
      if (info.sha256 && archiveSha !== info.sha256.toLowerCase()) {
        return { ok: false, sha256: archiveSha, reason: 'SHA-256 不匹配（期望 ' + info.sha256.slice(0, 12) + '…，实际 ' + archiveSha.slice(0, 12) + '…）', via }
      }
      if (archiveExt !== 'gz') {
        const extractDir = path.join(destDir, (isSingbox ? 'sing-box' : 'mihomo') + '-extract')
        extractCoreArchive(gzPath, extractDir, archiveExt)
        const base = isSingbox ? 'sing-box' : 'mihomo'
        const wanted = new Set([base, base + '.exe'])
        const inner = findFileRecursive(extractDir, (name, full) => wanted.has(name.toLowerCase()) && fs.statSync(full).isFile())
        if (!inner) {
          try { fs.rmSync(extractDir, { recursive: true, force: true }) } catch { /* ignore */ }
          return { ok: false, reason: base + ' 压缩包内未找到可执行文件', via }
        }
        const raw = fs.readFileSync(inner)
        const sha = crypto.createHash('sha256').update(raw).digest('hex')
        fs.writeFileSync(outPath + (process.platform === 'win32' ? '.exe' : ''), raw)
        try { fs.chmodSync(outPath + (process.platform === 'win32' ? '.exe' : ''), 0o755) } catch { /* ignore */ }
        try { fs.rmSync(extractDir, { recursive: true, force: true }) } catch { /* ignore */ }
        return { ok: true, file: outPath + (process.platform === 'win32' ? '.exe' : ''), sha256: sha, bytes: raw.length, via }
      }
      const raw = zlib.gunzipSync(buf)
      const sha = crypto.createHash('sha256').update(raw).digest('hex')
      const finalOut = outPath + (process.platform === 'win32' ? '.exe' : '')
      fs.writeFileSync(finalOut, raw)
      try { fs.chmodSync(finalOut, 0o755) } catch { /* ignore */ }
      return { ok: true, file: finalOut, sha256: sha, bytes: raw.length, via }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e), via }
    } finally {
      clearTimeout(timer)
      try { if (fs.existsSync(gzPath)) fs.unlinkSync(gzPath) } catch { /* ignore */ }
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
