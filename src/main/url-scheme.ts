/**
 * shadowrocket:// URL Scheme 解析（纯函数，无 electron 依赖，便于单测）
 *
 * 支持：
 *   shadowrocket://add/<节点链接>          例 shadowrocket://add/ss://...
 *   shadowrocket://add/sub://<base64>      小火箭订阅链接格式
 *   shadowrocket://add?url=<encodeURIComponent(订阅地址)>
 *   shadowrocket://install?url=<订阅地址>
 */

export interface SchemeAction {
  kind: 'node' | 'sub'
  value: string
}

function b64decode(s: string): string {
  try {
    const norm = s.replace(/-/g, '+').replace(/_/g, '/')
    const pad = norm + '='.repeat((4 - (norm.length % 4)) % 4)
    return Buffer.from(pad, 'base64').toString('utf-8')
  } catch {
    return ''
  }
}

export function parseSchemeUrl(raw: string): SchemeAction | null {
  if (!raw || typeof raw !== 'string') return null
  const m = /^shadowrocket:\/\/(.*)$/i.exec(raw.trim())
  if (!m) return null
  let rest = m[1]
  // 去掉可能的前导 /
  rest = rest.replace(/^\/+/, '')

  // add/sub://<base64> → 订阅地址
  const subEnc = /^add\/sub:\/\/(.+)$/i.exec(rest)
  if (subEnc) {
    const decoded = b64decode(decodeURIComponent(subEnc[1]))
    if (/^https?:\/\//i.test(decoded)) return { kind: 'sub', value: decoded }
    return null
  }

  // add/<节点链接>（含 :// 的完整节点 URI）
  const node = /^add\/(.+)$/i.exec(rest)
  if (node && node[1].includes('://')) return { kind: 'node', value: node[1] }

  // add?url=... / install?url=...
  const q = /^(?:add|install)\?(.*)$/i.exec(rest)
  if (q) {
    const params = new URLSearchParams(q[1])
    const url = params.get('url') || params.get('link') || ''
    if (/^https?:\/\//i.test(url)) return { kind: 'sub', value: url }
    if (url.includes('://')) return { kind: 'node', value: url }
    return null
  }

  // 裸 base64 订阅地址：shadowrocket://add/<base64>
  const bare = /^add\/([A-Za-z0-9+/=_-]+)$/.exec(rest)
  if (bare) {
    const decoded = b64decode(bare[1])
    if (/^https?:\/\//i.test(decoded)) return { kind: 'sub', value: decoded }
  }
  return null
}
