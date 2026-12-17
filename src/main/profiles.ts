/**
 * 配置文件（Profile）—— 对齐 Shadowrocket 配置页面（手册 §配置文件 ~ §扩展配置）
 * 纯逻辑模块：不依赖 electron，便于单测直接 transpile。
 */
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
}

export function emptyStore(): ProfileStore {
  return { activeId: 'default', profiles: [] }
}

export function parseShadowrocketConf(text: string): ParsedConf {
  const out: ParsedConf = { general: {}, rules: [], hosts: [], mitmHostnames: [] }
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
    }
  }
  return out
}

export function splitList(v: string | undefined): string[] {
  return String(v || '').split(',').map((x) => x.trim()).filter(Boolean)
}

export function mergeConfs(confs: ParsedConf[]): ParsedConf {
  // confs 顺序：低优先级在前，当前配置在最后（覆盖前面）
  const out: ParsedConf = { general: {}, rules: [], hosts: [], mitmHostnames: [] }
  const hostMap = new Map<string, string>()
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
  if (conf.mitmHostnames.length) {
    const cur = Array.isArray(s.mitm?.hostnames) ? s.mitm.hostnames : []
    s.mitm = { ...(s.mitm || {}), hostnames: [...new Set([...cur, ...conf.mitmHostnames])] }
  }
  return s
}

export function loadProfileStore(file: string, fs: any): ProfileStore {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'))
    if (!raw || !Array.isArray(raw.profiles)) return emptyStore()
    return { activeId: typeof raw.activeId === 'string' ? raw.activeId : 'default', profiles: raw.profiles }
  } catch { return emptyStore() }
}

export function saveProfileStore(file: string, fs: any, store: ProfileStore): void {
  fs.mkdirSync(require('node:path').dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(store, null, 2))
}
