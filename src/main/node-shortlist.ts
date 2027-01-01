/** 大节点池测速前的候选短名单（Electron 主进程与单测共用，纯函数无副作用）。 */

const SPEED_RE = /([0-9]+(?:\.[0-9]+)?)(KB|MB)\/s/

/** 从节点名里提取自带的速度标注（如 10.3MB/s、690KB/s），没有标注返回 0 */
export function embeddedSpeedKB(name: string): number {
  const s = String(name || '')
  // 绝大多数节点名不含速度标注：先做无分配的子串探测，避免为每个节点创建正则匹配对象
  if (s.indexOf('/s') < 0) return 0
  SPEED_RE.lastIndex = 0
  const m = SPEED_RE.exec(s)
  if (!m) return 0
  const v = Number(m[1]) || 0
  return m[2] === 'MB' ? v * 1024 : v
}

/**
 * 节点数超过测速上限时先挑短名单：
 * 1) 近期实测健康的节点优先（质量分数据）；2) 名称自带速度标注的节点优先补入；
 * 3) 剩余名额等距抽样覆盖整个节点池，避免只测列表开头同一批节点。
 *
 * 不变量：输入任意（允许重名）时，输出长度 <= limit、元素互不重复且都来自输入。
 */
export function shortlistPickCandidates(names: string[], limit: number, quality: Record<string, any> = {}): string[] {
  const cap = Math.max(1, Math.floor(Number(limit) || 0))
  // 去重保留首次出现顺序：旧实现在 names.length <= cap 时直接 slice，重名输入会返回重复项；
  // 且后续 healthy / fastMarked / pool 三阶段共用同一份去重序列，避免同一个名字占多个名额。
  const uniq = Array.from(new Set(names))
  if (uniq.length <= cap) return uniq
  const healthy: Array<[string, number]> = []
  const seen = new Set<string>()
  for (const n of uniq) {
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
  const fastMarked: Array<{ n: string; kb: number }> = []
  for (const n of uniq) {
    if (seen.has(n)) continue
    const kb = embeddedSpeedKB(n)
    if (kb > 0) fastMarked.push({ n, kb })
  }
  fastMarked.sort((a, b) => b.kb - a.kb)
  const fastCap = Math.min(cap, healthyCap + 8)
  for (const { n } of fastMarked) {
    if (chosen.length >= fastCap) break
    if (!seen.has(n)) { seen.add(n); chosen.push(n) }
  }
  if (chosen.length < cap) {
    const pool = uniq.filter((n) => !seen.has(n))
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
