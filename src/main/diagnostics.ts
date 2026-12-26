/**
 * 诊断包数据组装（纯函数，可单测）。
 * 安全原则：设置中的密码/令牌/密钥类字段一律替换为 ***；订阅链接去掉 query/hash 只保留 origin+pathname，
 * 不含节点内容；日志只保留最近 200 条。
 */
export interface DiagnosticInput {
  version: string
  electron: string
  chrome: string
  node: string
  arch: string
  platform: string
  packaged: boolean
  core: { running: boolean; pid: number; version: string; exitCode: number | null }
  settings: unknown
  subs: Array<{ id?: string; name?: string; url?: string; nodeCount?: number; updatedAt?: string; usage?: unknown }>
  logs: string[]
  crash: string[]
  exportedAt?: string
  /** 长稳监测摘要（v0.4.2，可缺省） */
  soak?: unknown
}

const SECRET_KEY = /pass(word)?|secret|token|uuid|private|psk|auth|key|credential/i

/** 递归脱敏设置对象；命中敏感键名的非空值替换为 *** */
export function redactDiagnosticValue(obj: any, depth = 0): any {
  if (depth > 8) return '[depth]'
  if (Array.isArray(obj)) return obj.map((v) => redactDiagnosticValue(v, depth + 1))
  if (obj && typeof obj === 'object') {
    const out: Record<string, any> = {}
    for (const [k, v] of Object.entries(obj)) {
      if (SECRET_KEY.test(k)) out[k] = v ? '***' : v
      else out[k] = redactDiagnosticValue(v, depth + 1)
    }
    return out
  }
  return obj
}

/** 订阅 URL 脱敏：只保留协议+主机+路径，丢弃 query/fragment/userinfo */
export function safeSubscriptionUrl(raw: string): string {
  try {
    const u = new URL(raw)
    return u.origin + u.pathname
  } catch {
    return ''
  }
}

export function buildDiagnosticInfo(input: DiagnosticInput): Record<string, unknown> {
  return {
    exportedAt: input.exportedAt || new Date().toISOString(),
    app: {
      version: input.version,
      electron: input.electron,
      chrome: input.chrome,
      node: input.node,
      arch: input.arch,
      platform: input.platform,
      packaged: input.packaged
    },
    core: input.core,
    settings: redactDiagnosticValue(input.settings),
    subs: (input.subs || []).map((s) => ({
      id: s.id,
      name: s.name,
      url: s.url ? safeSubscriptionUrl(s.url) : '',
      nodeCount: s.nodeCount,
      updatedAt: s.updatedAt || '',
      usage: s.usage || null
    })),
    logs: (input.logs || []).slice(-200),
    crash: input.crash || [],
    soak: input.soak || null
  }
}