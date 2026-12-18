import { app, Menu, Tray, nativeImage, BrowserWindow } from 'electron'
import { trayIconPng, type TrayStatus } from './tray-icon'
import { loadSettings } from './store'

let tray: Tray | null = null

/** 菜单栏实时状态：连接状态 + 上下行速率 */
let trayState: { running: boolean; hasNode: boolean; up: number; down: number; tun: boolean } = { running: false, hasNode: false, up: 0, down: 0, tun: false }
let trafficMenuItem: Electron.MenuItem | null = null
let statusMenuItem: Electron.MenuItem | null = null

function fmtRate(v: number): string {
  if (!v || v <= 0) return '0 B/s'
  if (v < 1024) return v + ' B/s'
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB/s'
  return (v / 1024 / 1024).toFixed(1) + ' MB/s'
}

/** 更新菜单栏状态（由主进程在状态变化时调用） */
export function setTrayState(st: Partial<typeof trayState>): void {
  trayState = { ...trayState, ...st }
  applyTrayImage()
  refreshTrayMenu(getWinRef)
}

/** 每秒流量推送时只原地更新托盘菜单里的速率与状态两项（不重建菜单，打开菜单时数字也实时跳动，与主界面联动） */
export function updateTrayTraffic(up: number, down: number): void {
  if (trafficMenuItem && trayState.up === up && trayState.down === down) return
  trayState.up = Math.max(0, Number(up) || 0)
  trayState.down = Math.max(0, Number(down) || 0)
  if (trafficMenuItem) trafficMenuItem.label = '↑ ' + fmtRate(trayState.up) + '   ↓ ' + fmtRate(trayState.down)
  if (statusMenuItem) statusMenuItem.label = trayState.running && trayState.hasNode ? '状态：已连接' : (trayState.running ? '状态：内核运行（无节点）' : '状态：未连接')
  applyTrayImage()
}

/** 菜单栏点击动作绑定 */
let getWinRef: () => BrowserWindow | null = () => null

function trayIcon(status: TrayStatus): Electron.NativeImage {
  // 32px 位图 + scaleFactor 2 → 16pt Retina 清晰
  return nativeImage.createFromBuffer(trayIconPng(status, 32), { scaleFactor: 2 })
}
function currentTrayStatus(): TrayStatus {
  // 通了 = 内核在跑 且 有可用节点（大爷口径：有节点有网络）→ 整个 LOGO 变红；否则保持原色
  return trayState.running && trayState.hasNode ? 'connected' : 'disconnected'
}
function applyTrayImage(): void {
  if (!tray) return
  const st = currentTrayStatus()
  tray.setImage(trayIcon(st))
  tray.setToolTip(
    st === 'connected' ? '梦火箭 · 已连接'
      : trayState.tun ? '梦火箭 · TUN 模式（未连接）'
        : '梦火箭 · 未连接'
  )
}

export function createTray(getWin: () => BrowserWindow | null): Tray {
  getWinRef = getWin
  if (tray) return tray
  tray = new Tray(trayIcon('disconnected'))
  applyTrayImage()
  refreshTrayMenu(getWin)
  // 左键点击也弹出快捷菜单（macOS 标准行为），窗口显示放进菜单项
  tray.on('click', () => { try { tray?.popUpContextMenu() } catch { /* ignore */ } })
  return tray
}

// 托盘节点快速切换：缓存最近一次 proxies 快照
let proxySnapshot: { name: string; now: string; type: string; members: string[] } | null = null

export function setTrayProxies(p: { name: string; now: string; type: string; members: string[] } | null): void {
  proxySnapshot = p
}

export function refreshTrayMenu(getWin: () => BrowserWindow | null): void {
  if (!tray) return
  const s = loadSettings()
  const nodeMenu = proxySnapshot ? buildNodeMenu(proxySnapshot) : { label: '节点（内核未运行）', enabled: false }
  const menu = Menu.buildFromTemplate([
    /* ── 快捷操作区（最常用置顶）── */
    {
      label: trayState.running ? '断开连接' : '连接',
      click: () => { if (connToggle) connToggle() }
    },
    nodeMenu,
    {
      label: '一键添加节点',
      click: () => { if (addNodeOpen) addNodeOpen() }
    },
    {
      label: '更新订阅',
      submenu: [
        { label: '更新全部订阅', click: () => { if (subUpdater) subUpdater('auto') } },
        { label: '通过代理更新订阅', click: () => { if (subUpdater) subUpdater('proxy') } },
        { label: '不通过代理更新订阅', click: () => { if (subUpdater) subUpdater('direct') } }
      ]
    },
    {
      label: '全局路由',
      submenu: [
        { label: '配置', type: 'radio', checked: s.mode === 'rule', click: () => setMode('rule') },
        { label: '代理', type: 'radio', checked: s.mode === 'global', click: () => setMode('global') },
        { label: '直连', type: 'radio', checked: s.mode === 'direct', click: () => setMode('direct') },
        { label: '场景', type: 'radio', checked: s.mode === 'scene', click: () => setMode('scene') }
      ]
    },
    {
      label: '系统代理',
      submenu: [
        { label: '自动配置系统代理', type: 'radio', checked: s.sysProxyOn, click: () => setSys('auto') },
        { label: '清除系统代理', type: 'radio', checked: !s.sysProxyOn && (s.sysProxyMode || 'keep') === 'clear', click: () => setSys('clear') },
        { label: '不改变系统代理', type: 'radio', checked: !s.sysProxyOn && (s.sysProxyMode || 'keep') !== 'clear', click: () => setSys('keep') }
      ]
    },
    {
      label: 'TUN 模式',
      type: 'checkbox',
      checked: trayState.tun,
      click: () => { if (tunToggle) tunToggle() }
    },
    { type: 'separator' },
    /* ── 状态区 ── */
    { label: '↑ ' + fmtRate(trayState.up) + '   ↓ ' + fmtRate(trayState.down), enabled: false },
    { label: trayState.running && trayState.hasNode ? '状态：已连接' : (trayState.running ? '状态：内核运行（无节点）' : '状态：未连接'), enabled: false },
    { type: 'separator' },
    /* ── 窗口区 ── */
    { label: '显示主窗口', click: () => { const w = getWin(); if (w) { w.show(); w.focus() } } },
    { type: 'separator' },
    { label: '退出梦火箭', click: () => app.quit() }
  ])
  trafficMenuItem = menu.items.find((i) => String(i.label || '').startsWith('↑ ')) || null
  statusMenuItem = menu.items.find((i) => String(i.label || '').startsWith('状态：')) || null
  tray.setContextMenu(menu)
}

let modeSetter: ((m: string) => void) | null = null
let sysToggle: ((action?: 'auto' | 'clear' | 'keep') => void) | null = null
let subUpdater: ((via: 'auto' | 'proxy' | 'direct') => void) | null = null
let nodeSelecter: ((name: string) => void) | null = null
let connToggle: (() => void) | null = null
let tunToggle: (() => void) | null = null
let addNodeOpen: (() => void) | null = null

export function bindTrayActions(onMode: (m: string) => void, onSys: (action?: 'auto' | 'clear' | 'keep') => void, onNode?: (name: string) => void, onConn?: () => void, onTun?: () => void, onAddNode?: () => void, onSubUpdate?: (via: 'auto' | 'proxy' | 'direct') => void): void {
  connToggle = onConn || null
  tunToggle = onTun || null
  addNodeOpen = onAddNode || null
  subUpdater = onSubUpdate || null
  modeSetter = onMode
  sysToggle = onSys
  nodeSelecter = onNode || null
}

/** 节点子菜单：显示 PROXY 组当前选择与成员，点击即切换 */
function buildNodeMenu(p: { name: string; now: string; type: string; members: string[] }): Electron.MenuItemConstructorOptions {
  const items: Electron.MenuItemConstructorOptions[] = [
    { label: '当前节点: ' + (p.now || '无'), enabled: false }
  ]
  // 成员过多时只展示前 50 条，避免菜单卡顿
  const members = p.members.slice(0, 50)
  for (const m of members) {
    items.push({
      label: (m === p.now ? '● ' : '○ ') + m,
      type: 'radio',
      checked: m === p.now,
      click: () => { if (nodeSelecter) nodeSelecter(m) }
    })
  }
  if (p.members.length > members.length) {
    items.push({ label: '…还有 ' + (p.members.length - members.length) + ' 个（请在主窗口选择）', enabled: false })
  }
  return { label: '节点', submenu: items }
}

function setMode(m: string): void {
  if (modeSetter) modeSetter(m)
}

function setSys(action?: 'auto' | 'clear' | 'keep'): void {
  if (sysToggle) sysToggle(action)
}
