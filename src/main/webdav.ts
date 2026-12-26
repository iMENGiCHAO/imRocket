/**
 * 用户自带 WebDAV 的加密备份上传/下载（不依赖任何自有服务器或 Apple 账号）。
 * 只使用标准 HTTP：MKCOL / PUT / GET / PROPFIND，Basic Auth；超时 20 秒。
 */
export const WEBDAV_BACKUP_FILE = 'imrocket-backup-latest.json'
export const WEBDAV_TIMEOUT_MS = 20000

export interface WebdavConfig {
  url: string
  user: string
  pass: string
}

export interface WebdavResult<T = unknown> {
  ok: boolean
  status?: number
  reason?: string
  data?: T
}

/** 规范化并校验 WebDAV 配置；只允许 http/https，去掉末尾斜杠与首尾空白 */
export function normalizeWebdavConfig(raw: any): { ok: true; config: WebdavConfig } | { ok: false; reason: string } {
  const urlRaw = String(raw?.url ?? '').trim()
  if (!urlRaw) return { ok: false, reason: '请填写 WebDAV 服务器地址' }
  let u: URL
  try { u = new URL(urlRaw) } catch { return { ok: false, reason: 'WebDAV 服务器地址格式无效' } }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'WebDAV 地址只支持 http:// 或 https://' }
  if (!u.hostname) return { ok: false, reason: 'WebDAV 地址缺少主机名' }
  if (u.username || u.password) return { ok: false, reason: '不要在地址里内嵌账号密码，请分别填写用户名和密码' }
  const clean = u.toString().replace(/[?#].*$/, '').replace(/\/+$/, '')
  return { ok: true, config: { url: clean, user: String(raw?.user ?? '').trim(), pass: String(raw?.pass ?? '') } }
}

function authHeaders(cfg: WebdavConfig): Record<string, string> {
  if (!cfg.user && !cfg.pass) return {}
  return { Authorization: 'Basic ' + Buffer.from(cfg.user + ':' + cfg.pass, 'utf8').toString('base64') }
}

function friendlyError(status: number, action: string): string {
  if (status === 401) return `WebDAV ${action}失败：认证被拒绝（401），请检查用户名或应用专用密码`
  if (status === 403) return `WebDAV ${action}失败：没有权限（403）`
  if (status === 404) return `WebDAV ${action}失败：远端路径不存在（404）`
  if (status === 405) return `WebDAV ${action}失败：服务器不允许该操作（405）`
  if (status === 507) return `WebDAV ${action}失败：远端空间不足（507）`
  return `WebDAV ${action}失败：服务器返回 HTTP ${status}`
}

async function davFetch(cfg: WebdavConfig, target: string, init: RequestInit): Promise<Response> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), WEBDAV_TIMEOUT_MS)
  try {
    return await fetch(target, {
      ...init,
      headers: { ...authHeaders(cfg), ...(init.headers as Record<string, string> || {}) },
      signal: ctrl.signal,
      redirect: 'manual'
    })
  } finally {
    clearTimeout(timer)
  }
}

function errText(e: any): string {
  const name = String(e?.name || '')
  if (name === 'AbortError' || name === 'TimeoutError') return `连接超时（${Math.round(WEBDAV_TIMEOUT_MS / 1000)} 秒），请检查服务器地址与网络`
  const msg = String(e?.message || e || '网络错误')
  if (/certificate|self-signed|SSL|TLS/i.test(msg)) return 'TLS 证书校验失败：请使用受信任证书的 https 地址（不支持跳过证书校验）'
  return '无法连接 WebDAV 服务器：' + msg
}

async function ensureCollection(cfg: WebdavConfig): Promise<{ ok: boolean; status?: number; reason?: string }> {
  try {
    const r = await davFetch(cfg, cfg.url + '/', { method: 'MKCOL' })
    // 201 创建成功；405 已存在；301/302 部分服务端会重定向到带斜杠路径；200 部分服务端直接返回
    if (r.status === 201 || r.status === 405 || r.status === 200 || r.status === 301 || r.status === 302 || r.status === 204) return { ok: true, status: r.status }
    if (r.status === 401 || r.status === 403) return { ok: false, status: r.status, reason: friendlyError(r.status, '建目录') }
    return { ok: false, status: r.status, reason: friendlyError(r.status, '建目录') }
  } catch (e: any) {
    return { ok: false, reason: errText(e) }
  }
}

/** 测试 WebDAV 可达性与认证；目录不存在时尝试创建 */
export async function webdavTest(raw: any): Promise<WebdavResult> {
  const n = normalizeWebdavConfig(raw)
  if (!n.ok) return { ok: false, reason: n.reason }
  const cfg = n.config
  try {
    const r = await davFetch(cfg, cfg.url + '/', { method: 'PROPFIND', headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' }, body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>' })
    if (r.status === 207 || r.status === 200 || r.status === 204) return { ok: true, status: r.status }
    if (r.status === 404) {
      const mk = await ensureCollection(cfg)
      if (mk.ok) return { ok: true, status: mk.status, reason: '远端目录已自动创建' }
      return { ok: false, status: mk.status, reason: mk.reason }
    }
    if (r.status === 401 || r.status === 403) return { ok: false, status: r.status, reason: friendlyError(r.status, '连接') }
    if (r.status === 405) {
      // 少数简化 WebDAV 不支持 PROPFIND，退回 PUT 探测不可取（会写文件）；尝试 OPTIONS 只判断可达
      const opt = await davFetch(cfg, cfg.url + '/', { method: 'OPTIONS' })
      if (opt.ok || opt.status === 204) return { ok: true, status: opt.status }
      return { ok: false, status: opt.status, reason: friendlyError(opt.status, '连接') }
    }
    return { ok: false, status: r.status, reason: friendlyError(r.status, '连接') }
  } catch (e: any) {
    return { ok: false, reason: errText(e) }
  }
}

/** 上传备份文本（调用方负责加密）；必要时自动创建远端目录后重试一次 */
export async function webdavPutBackup(raw: any, text: string, filename = WEBDAV_BACKUP_FILE): Promise<WebdavResult<{ url: string; bytes: number }>> {
  const n = normalizeWebdavConfig(raw)
  if (!n.ok) return { ok: false, reason: n.reason }
  if (typeof text !== 'string' || !text) return { ok: false, reason: '备份内容为空，已取消上传' }
  const cfg = n.config
  const target = cfg.url + '/' + encodeURIComponent(filename)
  const put = async (): Promise<Response> => davFetch(cfg, target, { method: 'PUT', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: text })
  try {
    let r = await put()
    if (r.status === 404 || r.status === 409) {
      const mk = await ensureCollection(cfg)
      if (!mk.ok) return { ok: false, status: mk.status, reason: mk.reason }
      r = await put()
    }
    if (r.ok || r.status === 201 || r.status === 204) return { ok: true, status: r.status, data: { url: target, bytes: Buffer.byteLength(text) } }
    return { ok: false, status: r.status, reason: friendlyError(r.status, '上传') }
  } catch (e: any) {
    return { ok: false, reason: errText(e) }
  }
}

/** 下载备份文本；超过上限直接拒绝，避免占满内存或磁盘 */
export async function webdavGetBackup(raw: any, maxBytes: number, filename = WEBDAV_BACKUP_FILE): Promise<WebdavResult<{ text: string; bytes: number; url: string }>> {
  const n = normalizeWebdavConfig(raw)
  if (!n.ok) return { ok: false, reason: n.reason }
  const cfg = n.config
  const target = cfg.url + '/' + encodeURIComponent(filename)
  try {
    const r = await davFetch(cfg, target, { method: 'GET' })
    if (!r.ok) return { ok: false, status: r.status, reason: friendlyError(r.status, '下载') }
    const len = Number(r.headers.get('content-length') || 0)
    if (len > maxBytes) return { ok: false, status: r.status, reason: `远端备份过大（超过 ${Math.round(maxBytes / 1024 / 1024)} MB 上限）` }
    const buf = Buffer.from(await r.arrayBuffer())
    if (buf.length > maxBytes) return { ok: false, status: r.status, reason: `远端备份过大（超过 ${Math.round(maxBytes / 1024 / 1024)} MB 上限）` }
    return { ok: true, status: r.status, data: { text: buf.toString('utf8'), bytes: buf.length, url: target } }
  } catch (e: any) {
    return { ok: false, reason: errText(e) }
  }
}
