/**
 * 节点引用同步：改名 / 删除节点后，所有引用它的地方必须一起更新。
 *
 * 不变量 I5：节点改名或删除后，不得留下悬空引用。
 * 覆盖四处：
 *   1) settings.folders[].names      —— 订阅分组里的节点清单
 *   2) settings.groups[].members     —— 用户自建代理组的成员
 *   3) settings.proxyChains          —— 节点级代理通过 / 代理链（key 与 value 都会指向节点名）
 *   4) 订阅内 proxy-groups[].proxies  —— 订阅自带策略组引用的节点名
 *
 * 依据：docs/REVIEW-redteam-a.md P1-1 实测反例
 *   （改名 RT-SS2022 → RT-SS2022-RENAMED 后，groups.members 与 BASE-GROUP.proxies 仍指向旧名；
 *    删除 RT-HY2 后仍引用已删节点）
 */

export interface NodeRename { from: string; to: string }

/** 同步订阅内 proxy-groups[].proxies 的节点引用 */
export function syncSubGroupRefs(
  parsed: any,
  rename: NodeRename | null,
  deleted: Set<string>
): void {
  const groups = parsed?.groups || []
  for (const g of groups) {
    if (!g || !Array.isArray(g.proxies)) continue
    const next: string[] = []
    for (const p of g.proxies) {
      const nm = String(p)
      if (rename && nm === rename.from) { next.push(rename.to); continue }
      if (deleted.has(nm)) continue
      next.push(nm)
    }
    // 组内引用全被删光时兜 DIRECT，避免生成空 proxies 的无效配置（mihomo 配置校验会失败）
    g.proxies = next.length ? next : ['DIRECT']
  }
}

/** 同步 settings 里的 folders / 自定义组成员 / 代理链三处节点引用 */
export function syncSettingsNodeRefs(
  st: any,
  rename: NodeRename | null,
  deleted: Set<string>
): void {
  const mapName = (n: any): string | null => {
    const s = String(n)
    if (rename && s === rename.from) return rename.to
    if (deleted.has(s)) return null
    return s
  }
  if (Array.isArray(st.folders)) {
    for (const f of st.folders) f.names = (f.names || []).map((x: any) => mapName(x)).filter((n: any) => n !== null)
  }
  if (Array.isArray(st.groups)) {
    for (const g of st.groups) {
      if (!Array.isArray(g.members)) continue
      const wasExplicit = g.members.length > 0
      const next = g.members.map((x: any) => mapName(x)).filter((n: any) => n !== null)
      // members 为空 = 自动全部节点；原本是显式列表且被删光时兜 DIRECT，避免语义突变导致配置无效
      g.members = next.length ? next : (wasExplicit ? ['DIRECT'] : [])
    }
  }
  const chains = st.proxyChains || {}
  const nextChains: Record<string, string> = {}
  for (const [k, v] of Object.entries(chains)) {
    const nk = mapName(k); if (nk === null) continue
    const nv = mapName(v); if (nv === null) continue
    nextChains[nk] = nv
  }
  st.proxyChains = nextChains
}

/** 清掉 settings 中指向已不存在节点的悬空引用（pinnedNode / folders / groups.members / proxyChains）。
 *  validNodeNames 应为当前配置里真实存在的节点名集合；返回是否发生改动。
 *  用于旧节点池迁移、订阅删减节点后的启动清理，避免僵死锁定与悬空 dialer-proxy 导致内核起不来。 */
export function pruneDanglingSettingsNodeRefs(st: any, validNodeNames: Set<string>): boolean {
  if (!st || typeof st !== 'object') return false
  const snapshot = () => JSON.stringify([st.pinnedNode || '', st.folders || [], (st.groups || []).map((g: any) => g && g.members), st.proxyChains || {}])
  const before = snapshot()
  if (typeof st.pinnedNode === 'string' && st.pinnedNode.trim() && !validNodeNames.has(st.pinnedNode.trim())) {
    st.pinnedNode = ''
  }
  const groupNames = new Set<string>()
  if (Array.isArray(st.groups)) {
    for (const g of st.groups) { if (g && typeof g.name === 'string' && g.name) groupNames.add(g.name) }
  }
  const memberAllowed = new Set<string>(validNodeNames)
  for (const n of groupNames) memberAllowed.add(n)
  for (const n of ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'PROXY', 'AUTO', 'GLOBAL']) memberAllowed.add(n)
  const deleted = new Set<string>()
  if (Array.isArray(st.folders)) {
    for (const f of st.folders) {
      for (const n of (f && Array.isArray(f.names) ? f.names : [])) {
        if (!validNodeNames.has(String(n))) deleted.add(String(n))
      }
    }
  }
  if (Array.isArray(st.groups)) {
    for (const g of st.groups) {
      for (const m of (g && Array.isArray(g.members) ? g.members : [])) {
        if (!memberAllowed.has(String(m))) deleted.add(String(m))
      }
    }
  }
  const chains = st.proxyChains && typeof st.proxyChains === 'object' ? st.proxyChains : {}
  for (const [k, v] of Object.entries(chains)) {
    if (!validNodeNames.has(String(k))) deleted.add(String(k))
    if (!validNodeNames.has(String(v))) deleted.add(String(v))
  }
  if (deleted.size) syncSettingsNodeRefs(st, null, deleted)
  return snapshot() !== before
}
