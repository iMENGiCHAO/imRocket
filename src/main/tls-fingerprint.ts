/**
 * 全局 TLS / Reality 客户端指纹（对标 Shadowrocket 的全局强制指纹）：
 * 节点未单独指定 client-fingerprint 时统一回填到节点字段（mihomo 已移除
 * global-client-fingerprint 字段，统一在配置生成阶段写入 client-fingerprint；sing-box 同样回填后映射 utls）。
 */
export const TLS_FINGERPRINTS = ['chrome', 'firefox', 'safari', 'ios', 'android', 'edge', '360', 'qq', 'random', 'randomized'] as const
export type TlsFingerprint = (typeof TLS_FINGERPRINTS)[number]

export function normalizeTlsFingerprint(v: unknown): string {
  const s = String(v ?? '').trim().toLowerCase()
  return (TLS_FINGERPRINTS as readonly string[]).includes(s) ? s : ''
}