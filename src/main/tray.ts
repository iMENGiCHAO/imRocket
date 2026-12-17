import { app, Menu, Tray, nativeImage, BrowserWindow } from 'electron'
import { loadSettings, saveSettings } from './store'

let tray: Tray | null = null

/** 菜单栏实时状态：连接状态 + 上下行速率 */
let trayState: { running: boolean; up: number; down: number; tun: boolean } = { running: false, up: 0, down: 0, tun: false }

/** 更新菜单栏状态（由主进程在流量/状态变化时调用） */
export function setTrayState(st: Partial<typeof trayState>): void {
  trayState = { ...trayState, ...st }
  refreshTrayMenu(getWinRef)
}

/** 菜单栏点击动作绑定 */
let getWinRef: () => BrowserWindow | null = () => null

function makeIcon(): Electron.NativeImage {
  // 16x16 黑色圆角方块作为模板图标（macOS 会自适应深浅色）
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAP0lEQVR4nO3NMQ6AIAyF4b9H6J1cHNzY3JzdmdzYHBzdmdzZ3NzcHBzdmdzZ3JzcHNzdmdzZ3JzcHNzdmdzZ3JzcHPwB1H0bFkzC0l0AAAAASUVORK5CYII=',
    'base64'
  )
  return nativeImage.createFromBuffer(png)
}

export function createTray(getWin: () => BrowserWindow | null): Tray {
  getWinRef = getWin
  if (tray) return tray
  tray = new Tray(makeIcon())
  tray.setToolTip('小火箭 Desktop')
  refreshTrayMenu(getWin)
  tray.on('click', () => {
    const w = getWin()
    if (w) { w.show(); w.focus() }
  })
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
  const win = getWin()
  const nodeMenu = proxySnapshot ? buildNodeMenu(proxySnapshot) : { label: '节点（内核未运行）', enabled: false }
  const fmtRate = (v: number): string => {
    if (!v || v <= 0) return '0 B/s'
    if (v < 1024) return v + ' B/s'
    if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB/s'
    return (v / 1024 / 1024).toFixed(1) + ' MB/s'
  }
  const menu = Menu.buildFromTemplate([
    {
      label: trayState.running ? '断开连接' : '连接',
      click: () => { if (connToggle) connToggle() }
    },
    {
      label: 'TUN 模式',
      type: 'checkbox',
      checked: trayState.tun,
      click: () => { if (tunToggle) tunToggle() }
    },
    { label: '↑ ' + fmtRate(trayState.up) + '   ↓ ' + fmtRate(trayState.down), enabled: false },
    { type: 'separator' },
    { label: '显示主窗口', click: () => { const w = getWin(); if (w) { w.show(); w.focus() } } },
    { type: 'separator' },
    nodeMenu,
    { type: 'separator' },
    {
      label: '出站模式',
      submenu: [
        { label: '规则', type: 'radio', checked: s.mode === 'rule', click: () => setMode('rule') },
        { label: '全局', type: 'radio', checked: s.mode === 'global', click: () => setMode('global') },
        { label: '直连', type: 'radio', checked: s.mode === 'direct', click: () => setMode('direct') }
      ]
    },
    {
      label: '系统代理',
      type: 'checkbox',
      checked: s.sysProxyOn,
      click: () => toggleSysProxy()
    },
    { type: 'separator' },
    { label: '退出小火箭', click: () => app.quit() }
  ])
  tray.setContextMenu(menu)
}

let modeSetter: ((m: string) => void) | null = null
let sysToggle: (() => void) | null = null
let nodeSelecter: ((name: string) => void) | null = null
let connToggle: (() => void) | null = null
let tunToggle: (() => void) | null = null

export function bindTrayActions(onMode: (m: string) => void, onSys: () => void, onNode?: (name: string) => void, onConn?: () => void, onTun?: () => void): void {
  connToggle = onConn || null
  tunToggle = onTun || null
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

function toggleSysProxy(): void {
  if (sysToggle) sysToggle()
}
