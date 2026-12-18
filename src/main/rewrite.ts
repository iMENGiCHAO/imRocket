/** URL 重写 / 头部重写 / 正文重写 / 本地映射 引擎（纯函数；仅 Map Local file 会读本地文件） */
import fs from 'node:fs'

export interface UrlRewrite { id: string; type: '302' | '307' | 'REJECT' | 'HEADER'; pattern: string; replacement: string }
export interface HeaderRewrite { id: string; direction: 'http-request' | 'http-response'; action: 'header-del' | 'header-add' | 'header-replace' | 'header-replace-regex'; name: string; value: string; pattern: string; replace?: string }
export interface BodyRewrite { id: string; direction: 'http-request' | 'http-response'; pattern: string; search: string; replace: string; isRegex: boolean }
export interface MapLocal { id: string; pattern: string; type: 'text' | 'base64' | 'tiny-gif' | 'file'; data: string; contentType?: string }

export interface RewriteConfig {
  urlRewrites: UrlRewrite[]
  headerRewrites: HeaderRewrite[]
  bodyRewrites: BodyRewrite[]
  mapLocals: MapLocal[]
}

export function emptyRewrite(): RewriteConfig { return { urlRewrites: [], headerRewrites: [], bodyRewrites: [], mapLocals: [] } }

/** 判断 URL 是否命中 pattern（支持正则） */
export function matchesUrl(pattern: string, url: string): boolean {
  if (!pattern) return false
  try { return new RegExp(pattern).test(url) } catch { return url.includes(pattern) }
}

/** URL 重写：返回 302/307 目标或 REJECT 标记，或 null 表示不改 */
export function applyUrlRewrite(rules: UrlRewrite[], url: string): { kind: 'redirect' | 'reject'; value: string } | null {
  for (const r of rules) {
    if (!matchesUrl(r.pattern, url)) continue
    if (r.type === 'REJECT') return { kind: 'reject', value: '' }
    if (r.type === '302' || r.type === '307') return { kind: 'redirect', value: r.replacement || '' }
  }
  return null
}

/** 头部重写：对 headers 对象原地应用 */
export function applyHeaderRewrite(rules: HeaderRewrite[], direction: 'http-request' | 'http-response', headers: Record<string, any>, url: string): Record<string, any> {
  const out: Record<string, any> = { ...headers }
  for (const r of rules) {
    if (r.direction !== direction) continue
    if (r.pattern && !matchesUrl(r.pattern, url)) continue
    const name = (r.name || '').toLowerCase()
    if (!name) continue
    if (r.action === 'header-del') { delete out[name] }
    else if (r.action === 'header-add') { out[name] = r.value }
    else if (r.action === 'header-replace') { if (out[name] !== undefined) out[name] = r.value }
    else if (r.action === 'header-replace-regex') {
      if (out[name] !== undefined) {
        try { out[name] = String(out[name]).replace(new RegExp(r.value, 'g'), r.replace ?? '') } catch { /* invalid regex */ }
      }
    }
  }
  return out
}

/** 正文重写：对 body 文本应用 */
export function applyBodyRewrite(rules: BodyRewrite[], direction: 'http-request' | 'http-response', body: string, url: string): string {
  let out = body
  for (const r of rules) {
    if (r.direction !== direction) continue
    if (r.pattern && !matchesUrl(r.pattern, url)) continue
    if (!r.search) continue
    if (r.isRegex) { try { out = out.replace(new RegExp(r.search, 'g'), r.replace || '') } catch { /* invalid regex */ } }
    else out = out.split(r.search).join(r.replace || '')
  }
  return out
}

export const TINY_GIF = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/** 本地映射：返回命中的响应内容 */
export function applyMapLocal(rules: MapLocal[], url: string): { body: Buffer; contentType: string } | null {
  for (const r of rules) {
    if (!matchesUrl(r.pattern, url)) continue
    if (r.type === 'tiny-gif') return { body: Buffer.from(TINY_GIF, 'base64'), contentType: 'image/gif' }
    if (r.type === 'base64') return { body: Buffer.from(r.data || '', 'base64'), contentType: r.contentType || 'application/octet-stream' }
    if (r.type === 'text') return { body: Buffer.from(r.data || '', 'utf-8'), contentType: r.contentType || 'text/plain; charset=utf-8' }
    if (r.type === 'file') {
      try {
        const p = String(r.data || '').replace(/^file:\/\//i, '')
        if (!p) return null
        const buf = fs.readFileSync(p)
        return { body: buf, contentType: r.contentType || contentTypeForFile(p) }
      } catch { return null }
    }
  }
  return null
}

/** 解析 Shadowrocket 配置里的 [URL Rewrite] 文本段 */
export function parseUrlRewriteLines(lines: string[]): UrlRewrite[] {
  const out: UrlRewrite[] = []
  let i = 0
  for (const line of lines) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const parts = t.split(',').map(s => s.trim())
    if (parts.length < 2) continue
    const [pattern, target] = parts
    const type = (parts[2] || '').toUpperCase()
    if (type === 'REJECT' || target.toUpperCase() === 'REJECT') out.push({ id: 'ur' + (++i), type: 'REJECT', pattern, replacement: '' })
    else if (type === '302' || type === '307') out.push({ id: 'ur' + (++i), type: type as '302' | '307', pattern, replacement: target })
    else out.push({ id: 'ur' + (++i), type: '302', pattern, replacement: target })
  }
  return out
}

// ---------------- 模块（Surge 文本格式）解析 ----------------

/** 按空白切分，支持双引号包裹的值（保留空格），去掉外层引号 */
export function tokenizeQuoted(line: string): string[] {
  const s = String(line || '').trim()
  const out: string[] = []
  let cur = ''
  let quote = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (quote) {
      if (ch === quote) { quote = '' } else cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = '' }
    } else cur += ch
  }
  if (cur) out.push(cur)
  return out
}

/** 按文件扩展名推断 Content-Type（Map Local file 用） */
export function contentTypeForFile(file: string): string {
  const ext = (String(file || '').split('?')[0].match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || ''
  const map: Record<string, string> = {
    json: 'application/json; charset=utf-8', html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
    js: 'application/javascript; charset=utf-8', css: 'text/css; charset=utf-8', txt: 'text/plain; charset=utf-8',
    xml: 'application/xml; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    gif: 'image/gif', webp: 'image/webp', mp4: 'video/mp4', mp3: 'audio/mpeg'
  }
  return map[ext] || 'application/octet-stream'
}

/**
 * 解析模块 [URL Rewrite] 单行。支持：
 *   pattern 302 https://new/      （空格分隔，类型在中间）
 *   pattern https://new/ 307      （类型在末尾）
 *   pattern REJECT
 *   pattern 302 https://new/,302  （兼容逗号格式）
 */
export function parseSurgeUrlRewriteLine(line: string, id: string): UrlRewrite | null {
  const t = String(line || '').trim()
  if (!t || t.startsWith('#') || t.startsWith('//')) return null
  // 逗号格式：pattern,target,type
  if (!/\s/.test(t) && t.includes(',')) {
    const r = parseUrlRewriteLines([t])[0]
    return r ? { ...r, id } : null
  }
  const toks = tokenizeQuoted(t)
  if (toks.length < 2) return null
  const pattern = toks[0]
  const isType = (x: string) => /^(302|307|REJECT|reject)$/i.test(x)
  let type: UrlRewrite['type'] = '302'
  let replacement = ''
  if (isType(toks[1])) {
    type = toks[1].toUpperCase() === 'REJECT' ? 'REJECT' : (toks[1] === '307' ? '307' : '302')
    replacement = toks[2] || ''
  } else if (toks.length >= 3 && isType(toks[2])) {
    replacement = toks[1]
    type = toks[2].toUpperCase() === 'REJECT' ? 'REJECT' : (toks[2] === '307' ? '307' : '302')
  } else if (/^REJECT$/i.test(toks[1])) {
    type = 'REJECT'
  } else {
    replacement = toks[1]
    type = toks[2] === '307' ? '307' : '302'
  }
  if (type !== 'REJECT' && !replacement) return null
  return { id, type, pattern, replacement: type === 'REJECT' ? '' : replacement }
}

/**
 * 解析模块 [Header Rewrite] 单行。支持：
 *   pattern [http-request|http-response] header-add Name value
 *   pattern header-del Name
 *   pattern header-replace Name value
 *   pattern header-replace-regex Name regex replacement
 *   pattern header-add Name: value
 * 未指定方向时同时作用于请求头与响应头（返回两条）。
 */
export function parseSurgeHeaderRewriteLine(line: string, id: string): HeaderRewrite[] {
  const t = String(line || '').trim()
  if (!t || t.startsWith('#') || t.startsWith('//')) return []
  const toks = tokenizeQuoted(t)
  if (toks.length < 3) return []
  const pattern = toks[0]
  let direction: 'http-request' | 'http-response' | null = null
  let rest = toks.slice(1)
  const dirMap: Record<string, 'http-request' | 'http-response'> = { 'http-request': 'http-request', 'request': 'http-request', 'http-response': 'http-response', 'response': 'http-response' }
  if (rest.length && dirMap[rest[0].toLowerCase()]) { direction = dirMap[rest[0].toLowerCase()]; rest = rest.slice(1) }
  if (rest.length < 2) return []
  const actionMap: Record<string, HeaderRewrite['action']> = {
    'header-add': 'header-add', 'add': 'header-add',
    'header-del': 'header-del', 'del': 'header-del', 'delete': 'header-del',
    'header-replace': 'header-replace', 'replace': 'header-replace',
    'header-replace-regex': 'header-replace-regex', 'replace-regex': 'header-replace-regex'
  }
  const action = actionMap[rest[0].toLowerCase()]
  if (!action) return []
  const fields = rest.slice(1)
  if (!fields.length) return []
  let name = fields[0]
  let value = ''
  let replace = ''
  const ci = name.indexOf(':')
  if (ci > 0) {
    value = name.slice(ci + 1).trim()
    name = name.slice(0, ci).trim()
    replace = fields[1] || ''
  } else if (action === 'header-replace-regex') {
    value = fields[1] || ''
    replace = fields[2] || ''
  } else {
    value = fields.slice(1).join(' ')
  }
  const mk = (dir: 'http-request' | 'http-response'): HeaderRewrite => ({
    id: direction ? id : id + '-' + (dir === 'http-request' ? 'req' : 'resp'),
    direction: dir, action, name, value, pattern, ...(action === 'header-replace-regex' ? { replace } : {})
  })
  return direction ? [mk(direction)] : [mk('http-request'), mk('http-response')]
}

/**
 * 解析模块 [Body Rewrite] 单行。支持：
 *   pattern "搜索" "替换"
 *   [http-request|http-response] pattern "搜索" "替换"
 *   pattern regex "/\\d+/" "N" / pattern regex "\\d+" "N"
 * 未指定方向时同时作用于请求体与响应体（返回两条）。
 */
export function parseSurgeBodyRewriteLine(line: string, id: string): BodyRewrite[] {
  const t = String(line || '').trim()
  if (!t || t.startsWith('#') || t.startsWith('//')) return []
  const toks = tokenizeQuoted(t)
  if (toks.length < 3) return []
  let direction: 'http-request' | 'http-response' | null = null
  let rest = toks.slice()
  const dirMap: Record<string, 'http-request' | 'http-response'> = { 'http-request': 'http-request', 'request': 'http-request', 'http-response': 'http-response', 'response': 'http-response' }
  if (dirMap[rest[0].toLowerCase()]) { direction = dirMap[rest[0].toLowerCase()]; rest = rest.slice(1) }
  if (rest.length < 3) return []
  const pattern = rest[0]
  let search = rest[1]
  let replace = rest[2]
  let isRegex = false
  if (/^regex$/i.test(search) && rest[3] !== undefined) { search = rest[2]; replace = rest[3]; isRegex = true }
  else if (/^\/.*\/[gimsuy]*$/.test(search)) { const m = search.match(/^\/(.*)\/[gimsuy]*$/); isRegex = true; search = m ? m[1] : search }
  else if (/^regex:/i.test(search)) { isRegex = true; search = search.slice(6) }
  const mk = (dir: 'http-request' | 'http-response'): BodyRewrite => ({
    id: direction ? id : id + '-' + (dir === 'http-request' ? 'req' : 'resp'),
    direction: dir, pattern, search, replace, isRegex
  })
  return direction ? [mk(direction)] : [mk('http-request'), mk('http-response')]
}

/**
 * 解析模块 [Map Local] 单行。支持：
 *   pattern /path/to/local.json               （本地文件）
 *   pattern tiny-gif | base64 xxx | text "文本"
 *   pattern data-type=text data="文本"
 *   pattern data-type=base64 data=SGVsbG8=
 *   pattern /url-or-path  （type 自动按扩展名）
 */
export function parseSurgeMapLocalLine(line: string, id: string): MapLocal | null {
  const t = String(line || '').trim()
  if (!t || t.startsWith('#') || t.startsWith('//')) return null
  const toks = tokenizeQuoted(t)
  if (toks.length < 2) return null
  const pattern = toks[0]
  const rest = toks.slice(1)
  let type: MapLocal['type'] = 'text'
  let data = ''
  let contentType: string | undefined
  let gotType = false
  const free: string[] = []
  for (const tk of rest) {
    const m = /^([a-zA-Z0-9_-]+)=(.*)$/s.exec(tk)
    if (m && /^(data-type|type|data|content-type)$/i.test(m[1])) {
      const k = m[1].toLowerCase()
      if (k === 'data-type' || k === 'type') {
        const v = m[2].toLowerCase()
        if (v === 'tiny-gif' || v === 'base64' || v === 'file' || v === 'text') { type = v as MapLocal['type']; gotType = true }
      } else if (k === 'data') data = m[2]
      else if (k === 'content-type') contentType = m[2]
      continue
    }
    free.push(tk)
  }
  if (!data && free.length) {
    const first = free.join(' ')
    if (!gotType) {
      const low = first.toLowerCase()
      if (low === 'tiny-gif') { type = 'tiny-gif'; gotType = true }
      else if (low.startsWith('base64 ')) { type = 'base64'; data = first.slice(7).trim(); gotType = true }
      else if (low.startsWith('text ')) { type = 'text'; data = first.slice(5).trim(); gotType = true }
      else if (first.startsWith('/') || /^file:\/\//i.test(first)) { type = 'file'; data = first.replace(/^file:\/\//i, ''); gotType = true; contentType = contentTypeForFile(data) }
      else { type = 'text'; data = first }
    } else {
      data = first
    }
  }
  if (type === 'file' && !contentType && data) contentType = contentTypeForFile(data)
  if (!gotType && !data) return null
  return { id, pattern, type, data, ...(contentType ? { contentType } : {}) }
}

/** 合并模块四类重写文本行（供 settings.rewrites 叠加使用） */
export function parseModuleRewrites(lines: { url?: string[]; header?: string[]; body?: string[]; local?: string[] }): RewriteConfig {
  const out = emptyRewrite()
  ;(lines.url || []).forEach((l, i) => { const r = parseSurgeUrlRewriteLine(l, 'murl' + i); if (r) out.urlRewrites.push(r) })
  ;(lines.header || []).forEach((l, i) => { out.headerRewrites.push(...parseSurgeHeaderRewriteLine(l, 'mhdr' + i)) })
  ;(lines.body || []).forEach((l, i) => { out.bodyRewrites.push(...parseSurgeBodyRewriteLine(l, 'mbody' + i)) })
  ;(lines.local || []).forEach((l, i) => { const r = parseSurgeMapLocalLine(l, 'mloc' + i); if (r) out.mapLocals.push(r) })
  return out
}
