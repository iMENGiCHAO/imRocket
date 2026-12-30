/**
 * 托盘标题 / 提示文案 / 速率格式化纯函数（v0.7.0）。
 *
 * 不依赖 electron，便于离线单测与复用；tray.ts 接线时只负责把结果
 * 喂给 tray.setTitle(...) / tray.setToolTip(...)。
 */

const K = 1024
const M = 1024 * 1024
const G = 1024 * 1024 * 1024

/**
 * 速率短格式：NaN / 非正数 → 0 B/s；B/s 取整，KB/MB/GB 保留 1 位小数。
 */
export function formatRateShort(v: number): string {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) return '0 B/s'
  if (n < K) return Math.floor(n) + ' B/s'
  if (n < M) return (n / K).toFixed(1) + ' KB/s'
  if (n < G) return (n / M).toFixed(1) + ' MB/s'
  return (n / G).toFixed(1) + ' GB/s'
}

/**
 * 托盘标题（macOS 菜单栏图标旁的小字）：
 * 开关关闭、或内核未运行 / 无节点时留空；否则 '↑上行 ↓下行'。
 */
export function formatTrayTitle(up: number, down: number, opts: { running: boolean; hasNode: boolean; enabled?: boolean }): string {
  if (opts.enabled === false) return ''
  if (!opts.running || !opts.hasNode) return ''
  return '↑' + formatRateShort(up) + ' ↓' + formatRateShort(down)
}

/**
 * 托盘提示文案：连接状态 + TUN 标注；已连接且带速率时追加一行上下行。
 * lang 缺省按中文。
 */
export function formatTrayTooltip(state: {
  connected: boolean
  tun: boolean
  lang?: 'zh' | 'en'
  up?: number
  down?: number
  pinned?: boolean
}): string {
  const zh = state.lang !== 'en'
  let base: string
  if (state.connected) {
    const pin = state.pinned ? (zh ? ' · 节点已锁定' : ' · Node pinned') : ''
    base = (zh ? 'iMrocket · 已连接' : 'iMrocket · Connected') + pin
  } else if (state.tun) {
    base = zh ? 'iMrocket · TUN 模式（未连接）' : 'iMrocket · TUN mode (disconnected)'
  } else {
    base = zh ? 'iMrocket · 未连接' : 'iMrocket · Disconnected'
  }

  const hasSpeed = state.connected && (typeof state.up === 'number' || typeof state.down === 'number')
  if (hasSpeed) {
    const up = typeof state.up === 'number' ? state.up : 0
    const down = typeof state.down === 'number' ? state.down : 0
    base += '\n↑ ' + formatRateShort(up) + ' ↓ ' + formatRateShort(down)
  }
  return base
}

/**
 * 托盘速率开关归一化：缺省 true；仅显式 false / 0 / '0' / 'false' 视为关闭。
 */
export function normalizeTraySpeed(input: any): boolean {
  if (input === false || input === 0 || input === '0' || input === 'false') return false
  return true
}
