/**
 * 配置文件（Profile）—— 对齐 Shadowrocket 配置页面（手册 §配置文件 ~ §扩展配置）
 * 纯逻辑模块：不依赖 electron，便于单测直接 transpile。
 */
import path from 'node:path'
import { parseCidr } from './rule-audit'
export type ProfileSource = 'local' | 'remote'

export interface Profile {
  id: string
  name: string
  content: string
  url?: string
  source: ProfileSource
  include?: string
  updatedAt?: string
}

export interface ProfileStore {
  activeId: string
  profiles: Profile[]
}

export interface ParsedConf {
  general: Record<string, string>
  rules: string[]
  hosts: string[]
  mitmHostnames: string[]
  /** [URL Rewrite] 原始行（trim 后非空，已跳过注释） */
  urlRewrites: string[]
  /** [Header Rewrite] 原始行 */
  headerRewrites: string[]
  /** [Body Rewrite] 原始行 */
  bodyRewrites: string[]
  /** [Map Local] 原始行 */
  mapLocals: string[]
  /** [Script] 原始行（后续由 parseScriptSpec 过滤无效条目） */
  scripts: string[]
}

export function emptyStore(): ProfileStore {
  return { activeId: 'default', profiles: [] }
}

export function parseShadowrocketConf(text: string): ParsedConf {
  const out: ParsedConf = {
    general: {}, rules: [], hosts: [], mitmHostnames: [],
    urlRewrites: [], headerRewrites: [], bodyRewrites: [], mapLocals: [], scripts: []
  }
  let section = ''
  for (const rawLine of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith(';') || line.startsWith('//')) continue
    const m = line.match(/^\[([^\]]+)\]$/)
    if (m) { section = m[1].trim().toLowerCase(); continue }
    if (section === 'general') {
      const i = line.indexOf('=')
      if (i > 0) {
        const k = line.slice(0, i).trim().toLowerCase()
        const v = line.slice(i + 1).trim()
        if (k) out.general[k] = v
      }
    } else if (section === 'rule') {
      let r = line.replace(/\s+/g, ' ')
      const first = r.split(',')[0].trim().toUpperCase()
      if (first === 'FINAL') r = 'MATCH,' + r.split(',').slice(1).join(',').trim()
      if (r) out.rules.push(r)
    } else if (section === 'host' || section === 'hosts') {
      const i = line.indexOf('=')
      if (i > 0) {
        const host = line.slice(0, i).trim()
        const ip = line.slice(i + 1).trim()
        if (host && ip) out.hosts.push(host + ' = ' + ip)
      }
    } else if (section === 'mitm') {
      const mm = line.match(/^\s*hostname\s*=\s*(.+)$/i)
      if (mm) {
        for (const h of mm[1].replace(/%(APPEND|INSERT)%/gi, '').split(',')) {
          const x = h.trim()
          if (x && x !== '%INSERT%' && x !== '%APPEND%' && !out.mitmHostnames.includes(x)) out.mitmHostnames.push(x)
        }
      }
    } else if (section === 'url rewrite') {
      out.urlRewrites.push(line)
    } else if (section === 'header rewrite') {
      out.headerRewrites.push(line)
    } else if (section === 'body rewrite') {
      out.bodyRewrites.push(line)
    } else if (section === 'map local') {
      out.mapLocals.push(line)
    } else if (section === 'script') {
      out.scripts.push(line)
    }
  }
  return out
}

export function splitList(v: string | undefined): string[] {
  return String(v || '').split(',').map((x) => x.trim()).filter(Boolean)
}

export function mergeConfs(confs: ParsedConf[]): ParsedConf {
  // confs 顺序：低优先级在前，当前配置在最后（覆盖前面）
  const out: ParsedConf = {
    general: {}, rules: [], hosts: [], mitmHostnames: [],
    urlRewrites: [], headerRewrites: [], bodyRewrites: [], mapLocals: [], scripts: []
  }
  const hostMap = new Map<string, string>()
  // 重写/脚本原始行：按配置顺序拼接，同一数组内精确字符串去重，保留首次出现顺序
  const pushUnique = (arr: string[], line: string) => { if (!arr.includes(line)) arr.push(line) }
  for (const c of confs) {
    Object.assign(out.general, c.general)
    const keyOf = (r: string) => r.split(',').slice(0, 2).map((x) => x.trim().toUpperCase()).join(',')
    for (let i = c.rules.length - 1; i >= 0; i--) {
      const r = c.rules[i]
      const k = keyOf(r)
      // 高优先级配置里同匹配条件的规则覆盖低优先级里的旧目标
      out.rules = out.rules.filter((x) => keyOf(x) !== k)
      out.rules.unshift(r)
    }
    for (const h of c.hosts) {
      const i = h.indexOf(' = ')
      if (i > 0) hostMap.set(h.slice(0, i).trim(), h.slice(i + 3).trim())
    }
    for (const m of c.mitmHostnames) if (!out.mitmHostnames.includes(m)) out.mitmHostnames.push(m)
    for (const line of c.urlRewrites || []) pushUnique(out.urlRewrites, line)
    for (const line of c.headerRewrites || []) pushUnique(out.headerRewrites, line)
    for (const line of c.bodyRewrites || []) pushUnique(out.bodyRewrites, line)
    for (const line of c.mapLocals || []) pushUnique(out.mapLocals, line)
    for (const line of c.scripts || []) pushUnique(out.scripts, line)
  }
  out.hosts = [...hostMap.entries()].map(([h, ip]) => h + ' = ' + ip)
  return out
}

/** 解析包含链：返回 [最底层被包含配置, ..., 当前配置]，有环或缺失抛错 */
export function resolveProfileChain(store: ProfileStore, id: string): Profile[] {
  const byId = new Map(store.profiles.map((p) => [p.id, p]))
  if (!byId.has(id)) throw new Error('配置文件不存在：' + id)
  const chain: Profile[] = []
  const seen = new Set<string>()
  let cur: Profile | undefined = byId.get(id)
  while (cur) {
    if (seen.has(cur.id)) throw new Error('包含配置存在循环引用：' + cur.name)
    seen.add(cur.id)
    chain.unshift(cur)
    if (cur.include) {
      cur = byId.get(cur.include)
      if (!cur) throw new Error('包含的配置不存在：' + chain[0].include)
    } else cur = undefined
  }
  return chain
}

export function mergeProfileConfs(store: ProfileStore, id: string): ParsedConf {
  return mergeConfs(resolveProfileChain(store, id).map((p) => parseShadowrocketConf(p.content)))
}

export function uniqueProfileName(profiles: Profile[], base: string): string {
  const names = new Set(profiles.map((p) => p.name))
  if (!names.has(base)) return base
  let i = 2
  while (names.has(base + ' ' + i)) i++
  return base + ' ' + i
}

export function createProfile(profiles: Profile[], input: { name?: string; content?: string; url?: string }, now = new Date()): Profile {
  const base = String(input.name || (input.url ? '远程配置' : '新建配置')).trim() || '新建配置'
  const name = uniqueProfileName(profiles, base)
  return {
    id: 'prof-' + now.getTime() + '-' + Math.random().toString(36).slice(2, 6),
    name,
    content: String(input.content || ''),
    url: input.url ? String(input.url).trim() : undefined,
    source: input.url ? 'remote' : 'local',
    updatedAt: now.toISOString()
  }
}

export function renameProfile(profiles: Profile[], id: string, name: string): Profile[] {
  const n = String(name || '').trim()
  if (!n) throw new Error('配置名称不能为空')
  if (profiles.some((p) => p.id !== id && p.name === n)) throw new Error('配置名称已存在：' + n)
  if (!profiles.some((p) => p.id === id)) throw new Error('配置文件不存在：' + id)
  return profiles.map((p) => p.id === id ? { ...p, name: n, updatedAt: new Date().toISOString() } : p)
}

export function duplicateProfile(store: ProfileStore, id: string, now = new Date()): { profile: Profile; store: ProfileStore } {
  const src = store.profiles.find((p) => p.id === id)
  if (!src) throw new Error('配置文件不存在：' + id)
  const name = uniqueProfileName(store.profiles, src.name + ' 副本')
  const profile: Profile = {
    id: 'prof-' + now.getTime() + '-' + Math.random().toString(36).slice(2, 6),
    name,
    content: src.content,
    source: 'local',
    include: id,
    updatedAt: now.toISOString()
  }
  return { profile, store: { ...store, profiles: [...store.profiles, profile] } }
}

export function deleteProfile(store: ProfileStore, id: string): ProfileStore {
  if (!store.profiles.some((p) => p.id === id)) throw new Error('配置文件不存在：' + id)
  const profiles = store.profiles.map((p) => p.include === id ? { ...p, include: undefined } : p).filter((p) => p.id !== id)
  return { activeId: store.activeId === id ? 'default' : store.activeId, profiles }
}

export function setProfileInclude(store: ProfileStore, id: string, include: string | undefined): ProfileStore {
  const profiles = store.profiles.map((p) => p.id === id ? { ...p, include: include || undefined } : p)
  const next = { ...store, profiles }
  if (include) {
    if (include === id) throw new Error('配置不能包含自身')
    resolveProfileChain(next, id) // 环/缺失校验
  }
  return next
}

/** 归一化 settings.rewrites 为完整四类结构（与主进程 normalizeRewrites 口径一致） */
function normalizeRewriteArrays(s: any): { urlRewrites: any[]; headerRewrites: any[]; bodyRewrites: any[]; mapLocals: any[] } {
  const rw = s && s.rewrites
  return {
    urlRewrites: Array.isArray(rw?.urlRewrites) ? rw.urlRewrites : [],
    headerRewrites: Array.isArray(rw?.headerRewrites) ? rw.headerRewrites : [],
    bodyRewrites: Array.isArray(rw?.bodyRewrites) ? rw.bodyRewrites : [],
    mapLocals: Array.isArray(rw?.mapLocals) ? rw.mapLocals : []
  }
}

/** 四类重写的业务去重键（避免同一配置反复「应用」导致数组膨胀） */
function urlRewriteKey(r: any): string { return [r.pattern, r.type, r.replacement].join('|') }
function headerRewriteKey(r: any): string { return [r.direction, r.action, r.name, r.value, r.pattern, r.replace || ''].join('|') }
function bodyRewriteKey(r: any): string { return [r.direction, r.pattern, r.search, r.replace, r.isRegex].join('|') }
function mapLocalKey(r: any): string { return [r.pattern, r.type, r.data].join('|') }

/** 把配置里的四类重写追加进 settings.rewrites（按业务键去重，不 mutate 输入） */
function applyProfileRewrites(s: any, conf: ParsedConf): void {
  const url = conf.urlRewrites || []
  const header = conf.headerRewrites || []
  const body = conf.bodyRewrites || []
  const local = conf.mapLocals || []
  if (!url.length && !header.length && !body.length && !local.length) return
  // 延迟加载同目录依赖：单文件转译测试不需要连带打包 rewrite/script 模块
  const rw: any = require('./rewrite')
  const parsed = rw.parseModuleRewrites({ url, header, body, local })
  const cur = normalizeRewriteArrays(s)
  let nUrl = 0, nHdr = 0, nBody = 0, nLoc = 0
  for (const r of parsed.urlRewrites) {
    const key = urlRewriteKey(r)
    if (cur.urlRewrites.some((x) => urlRewriteKey(x) === key)) continue
    cur.urlRewrites.push({ ...r, id: 'prof-url-' + (++nUrl) })
  }
  for (const r of parsed.headerRewrites) {
    const key = headerRewriteKey(r)
    if (cur.headerRewrites.some((x) => headerRewriteKey(x) === key)) continue
    cur.headerRewrites.push({ ...r, id: 'prof-hdr-' + (++nHdr) })
  }
  for (const r of parsed.bodyRewrites) {
    const key = bodyRewriteKey(r)
    if (cur.bodyRewrites.some((x) => bodyRewriteKey(x) === key)) continue
    cur.bodyRewrites.push({ ...r, id: 'prof-body-' + (++nBody) })
  }
  for (const r of parsed.mapLocals) {
    const key = mapLocalKey(r)
    if (cur.mapLocals.some((x) => mapLocalKey(x) === key)) continue
    cur.mapLocals.push({ ...r, id: 'prof-loc-' + (++nLoc) })
  }
  s.rewrites = cur
}

/** 配置脚本条目的去重键（type | scriptPath | pattern） */
function scriptKey(x: any): string { return [x.type || '', x.scriptPath || '', x.pattern || ''].join('|') }

/** 把配置 [Script] 条目解析后追加进 settings.scripts（无效行过滤，按业务键去重） */
function applyProfileScripts(s: any, conf: ParsedConf): void {
  const lines = conf.scripts || []
  if (!lines.length) return
  const scriptMod: any = require('./script')
  const parseScriptSpec = scriptMod.parseScriptSpec
  const cur: any[] = Array.isArray(s.scripts) ? s.scripts : []
  let n = 0
  for (const line of lines) {
    const spec = parseScriptSpec(line)
    if (!spec) continue
    const entry = {
      id: 'prof-script-' + (++n),
      name: spec.name || 'profile-script.js',
      type: spec.type || 'http-request',
      engine: spec.engine || 'auto',
      scriptPath: spec.scriptPath || '',
      pattern: spec.pattern || '',
      code: '',
      enabled: true
    }
    const key = scriptKey(entry)
    if (cur.some((x) => scriptKey(x) === key)) continue
    cur.push(entry)
  }
  s.scripts = cur
}

/** 把合并后的 .conf 应用到设置（返回新 settings 对象，不写盘） */
export function applyConfToSettings(settings: any, conf: ParsedConf): any {
  const s = JSON.parse(JSON.stringify(settings))
  const g = conf.general || {}
  s.customRules = [...conf.rules]
  s.hosts = [...conf.hosts]
  if (g['ipv6'] !== undefined) s.ipv6 = /^(true|1|yes)$/i.test(g['ipv6'])
  if (g['skip-proxy'] !== undefined) s.bypass = splitList(g['skip-proxy'])
  if (g['dns-server'] !== undefined) {
    const list = splitList(g['dns-server']).map((x) => x === 'system' ? 'system' : x)
    if (list.length) s.dns = { ...(s.dns || {}), nameserver: list, enable: true }
  }
  if (g['fallback-dns-server'] !== undefined) {
    s.dns = { ...(s.dns || {}), fallback: splitList(g['fallback-dns-server']) }
  }
  if (g['proxy-dns-server'] !== undefined) {
    s.dns = { ...(s.dns || {}), proxyServerNameserver: splitList(g['proxy-dns-server']) }
  }
  if (g['tun-included-routes'] !== undefined) {
    const cidrs = splitList(g['tun-included-routes']).filter((x) => parseCidr(x) !== null)
    if (cidrs.length) s.tun = { ...(s.tun || {}), inet4RouteAddress: cidrs }
  }
  if (conf.mitmHostnames.length) {
    const cur = Array.isArray(s.mitm?.hostnames) ? s.mitm.hostnames : []
    s.mitm = { ...(s.mitm || {}), hostnames: [...new Set([...cur, ...conf.mitmHostnames])] }
  }
  applyProfileRewrites(s, conf)
  applyProfileScripts(s, conf)
  return s
}

/** 把 ParsedConf 反向渲染成 Shadowrocket/Surge .conf 文本（空格/段序稳定，可往返解析） */
export function renderProfileConf(conf: ParsedConf): string {
  const lines: string[] = []
  const g = conf.general || {}
  const gKeys = Object.keys(g)
  if (gKeys.length) {
    lines.push('[General]')
    for (const k of gKeys) lines.push(k + ' = ' + g[k])
  }
  const pushSection = (title: string, arr: string[]) => {
    if (!arr || !arr.length) return
    lines.push('[' + title + ']')
    lines.push(...arr)
  }
  pushSection('Rule', conf.rules)
  pushSection('Host', conf.hosts)
  pushSection('URL Rewrite', conf.urlRewrites || [])
  pushSection('Header Rewrite', conf.headerRewrites || [])
  pushSection('Body Rewrite', conf.bodyRewrites || [])
  pushSection('Map Local', conf.mapLocals || [])
  pushSection('Script', conf.scripts || [])
  if (conf.mitmHostnames && conf.mitmHostnames.length) {
    lines.push('[MITM]')
    lines.push('hostname = %APPEND% ' + conf.mitmHostnames.join(', '))
  }
  return lines.join('\n') + (lines.length ? '\n' : '')
}

/** 各段条目计数（供配置预览 / 安装结果展示） */
export function profileConfCounts(conf: ParsedConf): {
  rules: number; hosts: number; urlRewrites: number; headerRewrites: number; bodyRewrites: number
  mapLocals: number; scripts: number; mitmHostnames: number
} {
  return {
    rules: (conf.rules || []).length,
    hosts: (conf.hosts || []).length,
    urlRewrites: (conf.urlRewrites || []).length,
    headerRewrites: (conf.headerRewrites || []).length,
    bodyRewrites: (conf.bodyRewrites || []).length,
    mapLocals: (conf.mapLocals || []).length,
    scripts: (conf.scripts || []).length,
    mitmHostnames: (conf.mitmHostnames || []).length
  }
}

export function loadProfileStore(file: string, fs: any): ProfileStore {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'))
    if (!raw || !Array.isArray(raw.profiles)) return emptyStore()
    return { activeId: typeof raw.activeId === 'string' ? raw.activeId : 'default', profiles: raw.profiles }
  } catch { return emptyStore() }
}

export function saveProfileStore(file: string, fs: any, store: ProfileStore): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(store, null, 2), { encoding: 'utf-8', mode: 0o600 })
  try { fs.chmodSync(file, 0o600) } catch { /* 某些卷不支持 chmod */ }
}
