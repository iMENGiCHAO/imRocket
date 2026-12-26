/** Shadowrocket 模块（Module）解析引擎 */
import { parseScriptSpec, type ScriptDef, type ModuleScriptInfo } from './script'

export interface ModuleDef {
  id: string
  name: string
  desc: string
  url?: string          // 远程模块地址（空=本地）
  content: string       // 模块原文
  enabled: boolean
  order: number
  args?: Record<string, string> // #!arguments 用户填写值（覆盖默认值）
}

export interface ParsedModule {
  name: string
  desc: string
  mitmHostnames: string[]
  mitmAppend: boolean   // [MITM] hostname 行带 %APPEND%（追加而非覆盖）
  mitmEnable: boolean
  mitmCaP12: string     // 证书模块：ca-p12（PKCS12 base64）
  mitmCaPassphrase: string // 证书模块：ca-passphrase
  rules: string[]
  urlRewrites: string[]
  headerRewrites: string[]
  bodyRewrites: string[]
  mapLocals: string[]
  scripts: string[]
  hosts: string[]
  arguments: Record<string, string>
}

/** 解析 #!name= / #!desc= 等元数据 */
export function parseModuleMeta(content: string): { name: string; desc: string; args: string; argsDesc: string } {
  let name = '', desc = '', args = '', argsDesc = ''
  for (const line of String(content || '').split('\n')) {
    const t = line.trim()
    if (t.startsWith('#!name=')) name = t.slice(7).trim()
    else if (t.startsWith('#!desc=')) desc = t.slice(7).trim()
    else if (t.startsWith('#!arguments=')) args = t.slice(12).trim()
    else if (t.startsWith('#!arguments-desc=')) argsDesc = t.slice(17).trim()
  }
  return { name, desc, args, argsDesc }
}

/** 解析 #!arguments=key:默认值, key2:默认值 → 对象（值为空也保留） */
export function parseModuleArguments(spec: string): Record<string, string> {
  const out: Record<string, string> = {}
  const s = String(spec || '').trim()
  if (!s) return out
  const re = /(?:^|,)\s*([^:,=]+?)\s*:\s*([^,]*)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    const k = m[1].trim()
    if (k) out[k] = m[2].trim()
  }
  return out
}

/**
 * 参数替换：{{{key}}} → 对应值；未提供的参数保持占位符，包含未解析占位符的行视为未启用并被丢弃。
 * args 为覆盖值（与模块默认值合并后传入）。
 */
export function applyModuleArguments(content: string, args: Record<string, string> = {}): string {
  const out: string[] = []
  for (const raw of String(content || '').split('\n')) {
    if (!raw.includes('{{{')) { out.push(raw); continue }
    let line = raw
    for (const [k, v] of Object.entries(args || {})) {
      const re = new RegExp('\\{\\{\\{\\s*' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\}\\}\\}', 'g')
      line = line.replace(re, () => String(v ?? ''))
    }
    if (/\{\{\{[^}]*\}\}\}/.test(line)) continue // 未填写 → 该行视为未启用
    out.push(line)
  }
  return out.join('\n')
}

/** 按 [SECTION] 分段 */
export function splitSections(content: string): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  let cur = ''
  for (const line of String(content || '').split('\n')) {
    const t = line.trim()
    const m = /^\[([^\]]+)\]\s*$/.exec(t)
    if (m) { cur = m[1].trim().toLowerCase(); out[cur] = out[cur] || []; continue }
    if (!cur || !t || t.startsWith('#') || t.startsWith('//')) continue
    out[cur].push(t)
  }
  return out
}

/** 解析完整模块：支持 %APPEND% 语义、#!arguments 参数替换、证书模块 ca-p12/ca-passphrase */
export function parseModule(content: string, overrideArgs?: Record<string, string>): ParsedModule {
  const meta = parseModuleMeta(content)
  const defaults = parseModuleArguments(meta.args)
  const userArgs = overrideArgs || {}
  const args: Record<string, string> = { ...defaults }
  for (const [k, v] of Object.entries(userArgs)) if (v !== undefined && v !== null) args[k] = String(v)
  const effective = applyModuleArguments(content, args)
  const secs = splitSections(effective)
  const mitm = secs['mitm'] || []
  let mitmEnable = false
  let mitmAppend = false
  let mitmCaP12 = ''
  let mitmCaPassphrase = ''
  const mitmHostnames: string[] = []
  for (const l of mitm) {
    const i = l.indexOf('=')
    if (i < 0) continue
    const k = l.slice(0, i).trim().toLowerCase()
    const v = l.slice(i + 1).trim()
    if (k === 'enable') mitmEnable = /true/i.test(v)
    if (k === 'ca-p12') mitmCaP12 = v
    if (k === 'ca-passphrase') mitmCaPassphrase = v
    if (k === 'hostname') {
      // %APPEND% 语义：带它=追加到配置的主机名列表，不带=覆盖
      if (/%APPEND%/i.test(v)) mitmAppend = true
      const list = v.replace(/%APPEND%/ig, '').split(',').map(s => s.trim()).filter(Boolean)
      mitmHostnames.push(...list)
    }
  }
  const parseList = (k: string) => (secs[k] || []).filter(l => l.trim())
  const scripts = (secs['script'] || []).filter(l => l.includes('script-path='))
  return {
    name: meta.name || '未命名模块',
    desc: meta.desc || '',
    mitmHostnames,
    mitmAppend,
    mitmEnable,
    mitmCaP12,
    mitmCaPassphrase,
    rules: parseList('rule'),
    urlRewrites: parseList('url rewrite'),
    headerRewrites: parseList('header rewrite'),
    bodyRewrites: parseList('body rewrite'),
    mapLocals: parseList('map local'),
    scripts,
    hosts: parseList('host'),
    arguments: args
  }
}

function parsedOf(m: ModuleDef): ParsedModule { return parseModule(m.content, m.args) }

/** 多模块合并：按 order 排序，%APPEND% 追加到 hostnames 而非覆盖 */
export function mergeModules(mods: ModuleDef[], baseHostnames: string[] = []): { hostnames: string[]; mitmEnable: boolean } {
  const enabled = (mods || []).filter(m => m.enabled).sort((a, b) => (a.order || 0) - (b.order || 0))
  let hostnames: string[] = (baseHostnames || []).map(s => String(s).trim()).filter(Boolean)
  let mitmEnable = false
  for (const m of enabled) {
    const p = parsedOf(m)
    if (p.mitmEnable) mitmEnable = true
    if (!p.mitmHostnames.length) continue
    if (p.mitmAppend) hostnames.push(...p.mitmHostnames)
    else hostnames = [...p.mitmHostnames]
  }
  return { hostnames: Array.from(new Set(hostnames)), mitmEnable }
}

/** 最终生效的 MITM 主机名白名单 = 配置主机名 + 各启用模块（按 %APPEND%/覆盖语义合并） */
export function effectiveMitmHostnames(mods: ModuleDef[], baseHostnames: string[] = []): string[] {
  return mergeModules(mods, baseHostnames).hostnames
}

/** 模块里所有规则（供合并进 customRules） */
export function moduleRules(mods: ModuleDef[]): string[] {
  const out: string[] = []
  for (const m of (mods || []).filter(x => x.enabled)) {
    out.push(...parsedOf(m).rules)
  }
  return out
}

/** 模块里所有 URL/头部/正文重写与本地映射的原始行 */
export function moduleRewriteLines(mods: ModuleDef[]): { url: string[]; header: string[]; body: string[]; local: string[] } {
  const out = { url: [] as string[], header: [] as string[], body: [] as string[], local: [] as string[] }
  for (const m of (mods || []).filter(x => x.enabled)) {
    const p = parsedOf(m)
    out.url.push(...p.urlRewrites); out.header.push(...p.headerRewrites); out.body.push(...p.bodyRewrites); out.local.push(...p.mapLocals)
  }
  return out
}

/** 模块里所有 [Host] 行（供并入 mihomo hosts 配置） */
export function moduleHosts(mods: ModuleDef[]): string[] {
  const out: string[] = []
  for (const m of (mods || []).filter(x => x.enabled)) {
    out.push(...parsedOf(m).hosts)
  }
  return out
}

export interface ModuleScriptEntry {
  moduleId: string
  moduleName: string
  moduleDesc: string
  moduleArguments: Record<string, string>
  index: number
  spec: Partial<ScriptDef>
  scriptPath: string
  /** script 行内 argument/arguments 解析出的覆盖值 */
  arguments: Record<string, string>
}

/** 模块里所有 [Script] 条目（按模块顺序，只含启用模块） */
export function moduleScriptEntries(mods: ModuleDef[]): ModuleScriptEntry[] {
  const out: ModuleScriptEntry[] = []
  for (const m of (mods || []).filter(x => x.enabled)) {
    const p = parsedOf(m)
    p.scripts.forEach((line, i) => {
      const spec = parseScriptSpec(line)
      if (!spec) return
      out.push({
        moduleId: m.id,
        moduleName: p.name,
        moduleDesc: p.desc,
        moduleArguments: p.arguments,
        index: i,
        spec,
        scriptPath: String(spec.scriptPath || ''),
        arguments: spec.arguments || {}
      })
    })
  }
  return out
}

/** 模块脚本条目 → 脚本沙箱 $module 所需的信息（模块名/描述/参数/脚本路径） */
export function entryModuleInfo(entry: ModuleScriptEntry): ModuleScriptInfo {
  return {
    name: entry.moduleName,
    desc: entry.moduleDesc,
    arguments: { ...entry.moduleArguments },
    scriptPath: entry.scriptPath
  }
}

/** 模块证书（最后一个启用且含 ca-p12 的模块生效） */
export function moduleCAConfig(mods: ModuleDef[]): { caP12: string; caPassphrase: string } | null {
  let found: { caP12: string; caPassphrase: string } | null = null
  for (const m of (mods || []).filter(x => x.enabled).sort((a, b) => (a.order || 0) - (b.order || 0))) {
    const p = parsedOf(m)
    if (p.mitmCaP12) found = { caP12: p.mitmCaP12, caPassphrase: p.mitmCaPassphrase }
  }
  return found
}
