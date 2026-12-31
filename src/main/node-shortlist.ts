/** 大节点池测速前的候选短名单（Electron 主进程与单测共用，纯函数无副作用）。 */

/** 从节点名里提取自带的速度标注（如 10.3MB/s、690KB/s），没有标注返回 0 */
export function embeddedSpeedKB(name: string): number {
  const m = String(name || '').match(/([0-9]+(?:\.[0-9]+)?)(KB|MB)\/s/)
  if (!m) return 0
  const v = Number(m[1]) || 0
  return m[2] === 'MB' ? v * 1024 : v
}

/**
 * 节点数超过测速上限时先挑短名单：
 * 1) 近期实测健康的节点优先（质量分数据）；2) 名称自带速度标注的节点优先补入；
 * 3) 剩余名额等距抽样覆盖整个节点池，避免只测列表开头同一批节点。
 */
export function shortlistPickCandidates(names: string[], limit: number, quality: Record<string, any> = {}): string[] {
  const cap = Math.max(1, Math.floor(Number(limit) || 0))
  if (names.length <= cap) return names.slice()
  const healthy: Array<[string, number]> = []
  const seen = new Set<string>()
  for (const n of names) {
    const q = quality[n]
    if (q && (Number(q.samples) || 0) > 0 && (Number(q.ewmaSuccess) || 0) >= 0.6 && (Number(q.ewmaDelayMs) || 0) > 0 && (Number(q.ewmaDelayMs) || 9999) < 4000) {
      healthy.push([n, Number(q.ewmaDelayMs) + 200])
    }
  }
  healthy.sort((a, b) => a[1] - b[1])
  const chosen: string[] = []
  const healthyCap = Math.max(1, Math.min(cap - 4, Math.floor(cap / 2)))
  for (const [n] of healthy) {
    if (chosen.length >= healthyCap) break
    if (!seen.has(n)) { seen.add(n); chosen.push(n) }
  }
  const fastMarked = names.filter((n) => !seen.has(n) && embeddedSpeedKB(n) > 0)
    .sort((a, b) => embeddedSpeedKB(b) - embeddedSpeedKB(a))
  for (const n of fastMarked) {
    if (chosen.length >= Math.min(cap, healthyCap + 8)) break
    if (!seen.has(n)) { seen.add(n); chosen.push(n) }
  }
  if (chosen.length < cap) {
    const pool = names.filter((n) => !seen.has(n))
    const need = cap - chosen.length
    if (pool.length <= need) {
      for (const n of pool) { if (chosen.length < cap) { seen.add(n); chosen.push(n) } }
    } else {
      const step = pool.length / need
      for (let i = 0; i < need; i++) {
        const n = pool[Math.min(pool.length - 1, Math.floor(i * step))]
        if (!seen.has(n)) { seen.add(n); chosen.push(n) }
      }
      for (const n of pool) {
        if (chosen.length >= cap) break
        if (!seen.has(n)) { seen.add(n); chosen.push(n) }
      }
    }
  }
  return chosen.slice(0, cap)
}
