/**
 * 场景（Shadowrocket 手册 §376 / §346）——
 * 根据当前网络连接类型（Wi-Fi / 蜂窝数据 / 默认）自动切换到预设的全局路由模式
 * （配置 / 代理 / 直连），并选择对应的节点或分组、配置文件。
 *
 * 纯逻辑模块：不依赖 electron，便于单测直接 transpile。
 */

export type NetSceneKind = 'wifi' | 'cellular' | 'default'
export type NetSceneMode = 'rule' | 'global' | 'direct'

export interface NetScene {
  id: string
  name: string
  /** 网络连接类型：wifi=按 Wi-Fi 名称，cellular=按蜂窝接口，default=兜底 */
  kind: NetSceneKind
  /** kind=wifi 时匹配的 Wi-Fi 名称（SSID，精确匹配） */
  ssid?: string
  /** kind=cellular 时匹配的网络接口，留空按 pdp_ip0（手册 §场景） */
  iface?: string
  /** 命中后切换到的全局路由模式 */
  mode: NetSceneMode
  /** 同时选择：node=节点 / group=分组（写入 PROXY 组） */
  targetType?: 'node' | 'group' | ''
  targetName?: string
  /** 同时切换到哪个配置文件（profiles.json 的 id） */
  profileId?: string
  /** 备注 */
  note?: string
}

export interface NetContext {
  /** 当前连接的 Wi-Fi 名称；系统隐私限制返回空时以网关+接口指纹兜底 */
  ssid: string
  /** 当前蜂窝数据接口（如 pdp_ip0）；macOS 桌面通常为 '' */
  cellularIface: string
  /** 默认路由出口物理网卡（如 en1） */
  iface?: string
  /** 默认路由网关 IP（如 192.168.1.1），用于系统隐藏 SSID 时的稳定网络指纹 */
  gateway?: string
  /** 本机内网 IPv4 */
  localIp?: string
  /** 可读的网络标签（SSID 或 网关+接口） */
  networkLabel?: string
}

export const DEFAULT_CELLULAR_IFACE = 'pdp_ip0'

export function emptyNetContext(): NetContext {
  return { ssid: '', cellularIface: '' }
}

function norm(v: unknown): string {
  return String(v ?? '').trim()
}

/** 解析 `networksetup -getairportnetwork <dev>` 输出 → 当前 Wi-Fi 名称（未连接返回 ''） */
export function parseWifiSsid(stdout: string): string {
  const s = String(stdout || '')
  const m = s.match(/Current Wi-?Fi Network:\s*(.+)/i) || s.match(/当前 Wi-?Fi 网络[:：]\s*(.+)/i)
  if (!m) return ''
  const name = m[1].trim()
  // 未加入任何网络时输出 "You are not associated with an AirPort network." 之类
  if (/not associated|未关联|未连接/i.test(name)) return ''
  return name
}

/** 解析 `networksetup -listallhardwareports` → Wi-Fi 设备名（en0 / en1 …） */
export function parseWifiDevice(stdout: string): string {
  const blocks = String(stdout || '').split(/\n\s*\n/)
  for (const b of blocks) {
    if (/Wi-?Fi|AirPort|无线/i.test(b)) {
      const m = b.match(/Device:\s*(\S+)/) || b.match(/设备[:：]\s*(\S+)/)
      if (m) return m[1]
    }
  }
  return 'en0'
}

/** 从 `ifconfig -l` 输出里找蜂窝接口（pdp_ip0 / pdp_ip1 …） */
export function parseCellularIface(stdout: string): string {
  const m = String(stdout || '').match(/\bpdp_ip\d+\b/)
  return m ? m[0] : ''
}

/**
 * 匹配场景（手册 §场景）：
 *   1. 当前连着 Wi-Fi → 找 ssid 精确相等的 Wi-Fi 场景
 *   2. 当前有蜂窝接口 → 找接口相等的蜂窝场景（场景未填接口按 pdp_ip0）
 *   3. 都没命中 → 默认场景
 */
export function matchNetScene(scenes: NetScene[] | undefined, ctx: NetContext): NetScene | null {
  const list = Array.isArray(scenes) ? scenes.filter((s) => s && s.id && s.name) : []
  const ssid = norm(ctx && ctx.ssid)
  if (ssid) {
    const wifi = list.find((s) => s.kind === 'wifi' && norm(s.ssid) === ssid)
    if (wifi) return wifi
  }
  const gw = norm(ctx && ctx.gateway)
  if (gw) {
    const gwMatch = list.find((s) => norm((s as any).gateway) === gw || norm(s.ssid) === '网关:' + gw || norm(s.ssid) === gw)
    if (gwMatch) return gwMatch
  }
  const iface = norm(ctx && ctx.cellularIface)
  if (iface) {
    const cell = list.find((s) => s.kind === 'cellular' && (norm(s.iface) || DEFAULT_CELLULAR_IFACE) === iface)
    if (cell) return cell
  }
  return list.find((s) => s.kind === 'default') || null
}

/** 生效路由模式：mode=scene 时取命中场景的 mode；未命中任何场景按「配置」兜底 */
export function effectiveRouteMode(mode: string, scenes: NetScene[] | undefined, ctx: NetContext): NetSceneMode {
  if (mode !== 'scene') return mode === 'global' || mode === 'direct' ? mode : 'rule'
  const sc = matchNetScene(scenes, ctx)
  return sc && (sc.mode === 'global' || sc.mode === 'direct') ? sc.mode : 'rule'
}

/**
 * 写 config.yaml / 调内核前，把 mode='scene' 解析成 mihomo 支持的 rule/global/direct。
 * 不修改入参；非 scene 模式原样返回。
 */
export function withSceneMode<T extends { mode?: string; netScenes?: NetScene[] }>(settings: T, ctx: NetContext): T {
  if (!settings || settings.mode !== 'scene') return settings
  return { ...settings, mode: effectiveRouteMode('scene', settings.netScenes, ctx) }
}

/** 场景命中后需要对内核执行的动作：切换 mode + 可选把 PROXY 组切到指定节点/分组 */
export function sceneApplyPlan(scene: NetScene | null | undefined): { mode: NetSceneMode; select?: { group: 'PROXY'; name: string } } {
  const mode: NetSceneMode = scene && (scene.mode === 'global' || scene.mode === 'direct') ? scene.mode : 'rule'
  const name = norm(scene && scene.targetName)
  if (scene && (scene.targetType === 'node' || scene.targetType === 'group') && name) {
    return { mode, select: { group: 'PROXY', name } }
  }
  return { mode }
}

/** 校验并生成一个场景（新建：不传 id；编辑：传原 id） */
export function makeNetScene(
  input: Partial<NetScene>,
  existing: NetScene[] = [],
  now = Date.now()
): { ok: true; scene: NetScene } | { ok: false; message: string } {
  const name = norm(input.name)
  if (!name) return { ok: false, message: '请填写场景名称' }
  const kind: NetSceneKind = input.kind === 'wifi' || input.kind === 'cellular' ? input.kind : 'default'
  const ssid = norm(input.ssid)
  if (kind === 'wifi' && !ssid) return { ok: false, message: 'Wi-Fi 场景需要填写 Wi-Fi 名称（SSID）' }
  if (kind === 'default' && existing.some((s) => s.kind === 'default' && s.id !== input.id)) {
    return { ok: false, message: '默认场景只能有一个，请编辑已有条目' }
  }
  if (kind === 'wifi' && ssid && existing.some((s) => s.kind === 'wifi' && norm(s.ssid) === ssid && s.id !== input.id)) {
    return { ok: false, message: '已存在同 SSID 的 Wi-Fi 场景' }
  }
  const mode: NetSceneMode = input.mode === 'global' || input.mode === 'direct' ? input.mode : 'rule'
  const targetType = input.targetType === 'node' || input.targetType === 'group' ? input.targetType : ''
  const targetName = targetType ? norm(input.targetName) : ''
  if (targetType && !targetName) return { ok: false, message: '请选择要使用的节点或分组' }
  const scene: NetScene = {
    id: norm(input.id) || ('ns-' + now + '-' + Math.random().toString(36).slice(2, 6)),
    name,
    kind,
    mode,
    ...(kind === 'wifi' ? { ssid } : {}),
    ...(kind === 'cellular' ? { iface: norm(input.iface) || DEFAULT_CELLULAR_IFACE } : {}),
    ...(targetType ? { targetType, targetName } : {}),
    ...(norm(input.profileId) ? { profileId: norm(input.profileId) } : {}),
    ...(norm(input.note) ? { note: norm(input.note) } : {})
  }
  return { ok: true, scene }
}

/**
 * 读取当前网络上下文（注入命令执行器便于单测）。
 * run(cmd, args) 同步返回 stdout；任何命令失败都按空值降级，不抛错。
 */
export function readNetworkContext(run: (cmd: string, args: string[]) => string): NetContext {
  let ssid = ''
  let dev = 'en0'
  try { dev = parseWifiDevice(run('networksetup', ['-listallhardwareports'])) || 'en0' } catch { /* 默认 en0 */ }
  try { ssid = parseWifiSsid(run('networksetup', ['-getairportnetwork', dev])) } catch { ssid = '' }
  let cellularIface = ''
  try { cellularIface = parseCellularIface(run('ifconfig', ['-l'])) } catch { cellularIface = '' }
  // 默认路由可能被 TUN utun 接管，优先用 `route -n get 223.5.5.5` 拿真实物理出口网卡
  let iface = ''
  let gateway = ''
  try {
    const r1 = run('route', ['-n', 'get', '223.5.5.5'])
    const pIface = (r1.match(/interface:\s*(\S+)/) || [])[1] || ''
    if (pIface && !pIface.startsWith('utun')) iface = pIface
  } catch { /* ignore */ }
  if (!iface) {
    try {
      const rd = run('route', ['-n', 'get', 'default'])
      iface = (rd.match(/interface:\s*(\S+)/) || [])[1] || dev
      gateway = (rd.match(/gateway:\s*([0-9a-fA-F.:]+)/) || [])[1] || ''
    } catch { iface = '' }
  }
  if (!gateway && iface) {
    try {
      const sum = run('ipconfig', ['getsummary', iface])
      gateway = (sum.match(/Router\s*:\s*([0-9.]+)/) || [])[1] || ''
    } catch { /* ignore */ }
  }
  let localIp = ''
  try { localIp = (run('ifconfig', [iface || dev]).match(/inet\s+(\d+\.\d+\.\d+\.\d+)/) || [])[1] || '' } catch { /* ignore */ }
  const networkLabel = ssid || (gateway ? '网关 ' + gateway + '（' + iface + '）' : (iface ? iface + ' 网络' : '未连接'))
  return { ssid, cellularIface, ...(iface ? { iface } : {}), ...(gateway ? { gateway } : {}), ...(localIp ? { localIp } : {}), ...(networkLabel && networkLabel !== '未连接' ? { networkLabel } : {}) }
}
