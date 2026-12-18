/**
 * URL Scheme 解析 + X-callback-url 构造（纯函数，无 electron 依赖，便于单测）
 *
 * 严格对齐小火箭手册《URL-Schemes》章节（README.md 1799–1866 行），手册列出的全部动作：
 *   connect | open                启动 VPN 隧道
 *   disconnect | close            停止 VPN 隧道
 *   toggle                        切换 VPN 开关状态
 *   connectivity-test             连通性测试
 *   select?s={节点名称}            使用特定节点
 *   add/{url}                     添加 订阅/节点（含 add/sub://<base64>、add?url=、裸 base64）
 *   update-subs                   更新 订阅
 *   config/add/{url}              安装/使用 配置
 *   install?module={url}          安装/使用 模块（兼容旧写法 install?url= 作为订阅）
 *   route/{proxy|config|direct|scene}  切换全局路由
 *   color?{配色设置}               安装/使用 配色
 * 通用查询参数：
 *   autoclose=true                动作触发后自动关闭（隐藏）窗口
 *   x-success / x-error / x-cancel  X-callback-url 回调地址
 * 另支持 `sub://` 前缀（大小写不敏感），与 shadowrocket:// 等价解析订阅。
 * 手册该章节未定义的 script / rewrite / mitm / dns / log / activity 等动作不在此实现。
 */

export type SchemeRoute = 'proxy' | 'config' | 'direct' | 'scene'

export interface SchemeCallback {
  success?: string
  error?: string
  cancel?: string
}

interface SchemeExtras {
  autoclose?: boolean
  callback?: SchemeCallback
}

export type SchemeAction =
  | ({ kind: 'connect' } & SchemeExtras)
  | ({ kind: 'disconnect' } & SchemeExtras)
  | ({ kind: 'toggle' } & SchemeExtras)
  | ({ kind: 'connectivity-test' } & SchemeExtras)
  | ({ kind: 'select'; name: string } & SchemeExtras)
  | ({ kind: 'node'; value: string } & SchemeExtras)
  | ({ kind: 'sub'; value: string } & SchemeExtras)
  | ({ kind: 'update-subs' } & SchemeExtras)
  | ({ kind: 'config-add'; url: string } & SchemeExtras)
  | ({ kind: 'module-install'; url: string } & SchemeExtras)
  | ({ kind: 'route'; route: SchemeRoute } & SchemeExtras)
  | ({ kind: 'color'; value: string } & SchemeExtras)

export type SchemeActionKind = SchemeAction['kind']

export interface SchemeResultInfo {
  ok: boolean
  code?: string
  message?: string
  canceled?: boolean
}

const SCHEME_PREFIX_RE = /^(?:shadowrocket|imrocket|sub):\/\//i
const BLOCKED_CALLBACK_PROTOCOLS = ['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:', 'chrome:', 'devtools:']

function b64decode(s: string): string {
  try {
    const norm = s.replace(/-/g, '+').replace(/_/g, '/')
    const pad = norm + '='.repeat((4 - (norm.length % 4)) % 4)
    return Buffer.from(pad, 'base64').toString('utf-8')
  } catch {
    return ''
  }
}

function decodeLoose(v: string): string {
  try {
    return decodeURIComponent(v)
  } catch {
    return v
  }
}

/** 是否为本应用接管的 URL Scheme（shadowrocket:// 或 sub://，大小写不敏感） */
export function isSchemeUrl(raw: string): boolean {
  return typeof raw === 'string' && SCHEME_PREFIX_RE.test(raw.trim())
}

/**
 * X-callback-url 回调地址校验（防开放重定向 / 危险 scheme）：
 * - 拒绝控制字符与空白（防参数拆串 / header 注入）
 * - 拒绝 javascript: / data: / file: / vbscript: / blob: / about: / chrome: / devtools:
 * - http(s) 回调不得夹带用户名密码（防 https://good.com@evil.com 这类伪装跳转）
 * - 其余自定义 App scheme（如 shortcuts://、myapp://）要求 host 或 path 非空
 */
export function isSafeCallbackUrl(raw: string): boolean {
  if (typeof raw !== 'string') return false
  const s = raw.trim()
  if (!s || s.length > 2048) return false
  if (/[\u0000-\u001f\u007f\s]/.test(s)) return false
  let u: URL
  try {
    u = new URL(s)
  } catch {
    return false
  }
  const proto = u.protocol.toLowerCase()
  if (proto === 'http:' || proto === 'https:') {
    if (u.username || u.password) return false
    return !!u.hostname
  }
  if (BLOCKED_CALLBACK_PROTOCOLS.includes(proto)) return false
  if (!/^[a-z][a-z0-9+.-]*:$/.test(proto)) return false
  return !!u.hostname || (u.pathname !== '' && u.pathname !== '/')
}

function extractExtras(params: URLSearchParams): SchemeExtras {
  const out: SchemeExtras = {}
  const ac = (params.get('autoclose') || '').toLowerCase()
  if (ac === 'true' || ac === '1' || ac === 'yes') out.autoclose = true
  const cb: SchemeCallback = {}
  const pick = (key: string): string => {
    const v = params.get(key)
    return v && isSafeCallbackUrl(v) ? v.trim() : ''
  }
  const s = pick('x-success')
  const e = pick('x-error')
  const c = pick('x-cancel')
  if (s) cb.success = s
  if (e) cb.error = e
  if (c) cb.cancel = c
  if (cb.success || cb.error || cb.cancel) out.callback = cb
  return out
}

function attachExtras<T extends SchemeAction>(action: T, extras: SchemeExtras): T {
  if (extras.autoclose) (action as any).autoclose = true
  if (extras.callback) (action as any).callback = { ...extras.callback }
  return action
}

/** 解析 shadowrocket:// 或 sub:// 链接；无法识别返回 null */
export function parseSchemeUrl(raw: string): SchemeAction | null {
  if (!raw || typeof raw !== 'string') return null
  const s = raw.trim()

  // sub://<base64>：小火箭订阅格式（也允许 sub://https://... 与 sub://<裸 base64 的 URL>）
  const subM = /^sub:\/\/(.*)$/i.exec(s)
  if (subM) {
    const body = decodeLoose(subM[1].replace(/^\/+/, ''))
    if (/^https?:\/\//i.test(body)) return { kind: 'sub', value: body }
    const d = b64decode(body)
    if (/^https?:\/\//i.test(d)) return { kind: 'sub', value: d }
    return null
  }

  const m = /^(?:shadowrocket|imrocket):\/\/(.*)$/i.exec(s)
  if (!m) return null
  const rest = m[1].replace(/^\/+/, '')

  // ---- 路径里嵌完整链接的动作：链接自带的 ? / # 属于链接本身，不能先按查询参数切开 ----

  // add/{url}：节点链接 / 订阅链接 / add/sub://<base64> / 裸 base64 订阅
  const addM = /^add\/(.+)$/i.exec(rest)
  if (addM) {
    const body = addM[1].trim()
    const subEnc = /^sub:\/\/(.+)$/i.exec(body)
    if (subEnc) {
      const decoded = b64decode(decodeLoose(subEnc[1]))
      return /^https?:\/\//i.test(decoded) ? { kind: 'sub', value: decoded } : null
    }
    if (/^https?:\/\//i.test(body)) return { kind: 'sub', value: body }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(body)) return { kind: 'node', value: body }
    const d = b64decode(decodeLoose(body))
    if (/^https?:\/\//i.test(d)) return { kind: 'sub', value: d }
    return null
  }

  // config/add/{url}
  const cfgM = /^config\/add\/(.+)$/i.exec(rest)
  if (cfgM) {
    const url = cfgM[1].trim()
    if (!/^https?:\/\//i.test(url)) return null
    return { kind: 'config-add', url }
  }

  // ---- 其余动作：path [?query] ----
  const qi = rest.indexOf('?')
  const path = (qi >= 0 ? rest.slice(0, qi) : rest).toLowerCase()
  const rawQuery = qi >= 0 ? rest.slice(qi + 1) : ''
  const params = new URLSearchParams(rawQuery)
  const extras = extractExtras(params)

  if (path === 'add' || path === 'install') {
    // install?module={url}（手册）：安装模块
    if (path === 'install') {
      const mod = (params.get('module') || '').trim()
      if (mod) return /^https?:\/\//i.test(mod) ? attachExtras({ kind: 'module-install', url: mod }, extras) : null
    }
    const url = (params.get('url') || params.get('link') || '').trim()
    if (!url) return null
    if (/^https?:\/\//i.test(url)) return attachExtras({ kind: 'sub', value: url }, extras)
    if (url.includes('://')) return attachExtras({ kind: 'node', value: url }, extras)
    const d = b64decode(decodeLoose(url))
    if (/^https?:\/\//i.test(d)) return attachExtras({ kind: 'sub', value: d }, extras)
    return null
  }

  if (path === 'select') {
    const name = (params.get('s') || params.get('name') || '').trim()
    if (!name) return null
    return attachExtras({ kind: 'select', name }, extras)
  }

  const routeM = /^route\/(proxy|config|direct|scene)$/.exec(path)
  if (routeM) return attachExtras({ kind: 'route', route: routeM[1] as SchemeRoute }, extras)

  if (path === 'connect' || path === 'open') return attachExtras({ kind: 'connect' }, extras)
  if (path === 'disconnect' || path === 'close') return attachExtras({ kind: 'disconnect' }, extras)
  if (path === 'toggle') return attachExtras({ kind: 'toggle' }, extras)
  if (path === 'connectivity-test') return attachExtras({ kind: 'connectivity-test' }, extras)
  if (path === 'update-subs') return attachExtras({ kind: 'update-subs' }, extras)

  if (path === 'color') {
    if (!rawQuery) return null
    let v = decodeLoose(rawQuery)
    if (/^color=/i.test(v)) v = decodeLoose(v.slice(6))
    if (!v) return null
    return attachExtras({ kind: 'color', value: v }, extras)
  }

  return null
}

/**
 * 按动作结果生成 X-callback-url 回调地址：
 *   成功 → x-success 模板；失败 → x-error 模板；取消 → x-cancel 模板（缺省对应模板则不回跳）
 * 回跳时追加 result=success|error|canceled（失败另带 errorCode / errorMessage）。
 * 模板不合法返回 null（绝不把未校验地址交出去）。
 */
export function buildCallbackUrl(action: SchemeAction, info: SchemeResultInfo): string | null {
  const cb = action.callback
  if (!cb) return null
  const tpl = info.canceled ? cb.cancel : info.ok ? cb.success : cb.error
  if (!tpl || !isSafeCallbackUrl(tpl)) return null
  try {
    const u = new URL(tpl)
    u.searchParams.set('result', info.canceled ? 'canceled' : info.ok ? 'success' : 'error')
    if (!info.ok && !info.canceled) {
      if (info.code) u.searchParams.set('errorCode', info.code)
      u.searchParams.set('errorMessage', info.message || 'failed')
    }
    return u.toString()
  } catch {
    return null
  }
}