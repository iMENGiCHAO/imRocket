import { app, Menu, Tray, nativeImage, nativeTheme, BrowserWindow } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { trayIconPng, type TrayStatus, type TrayTheme } from './tray-icon'
import { loadSettings } from './store'
import { formatTrayTitle, formatTrayTooltip, normalizeTraySpeed } from './tray-format'

let tray: Tray | null = null
let trayTitle = ''
let lastAppliedTitle = ''
let traySpeedEnabled = true
let lastImageKey = ''
let lastTooltip = ''
let menuDirty = false
const trayIconCache: Record<string, Electron.NativeImage> = {}

/** 菜单栏实时状态：连接状态 + 上下行速率 */
let trayState: { running: boolean; hasNode: boolean; up: number; down: number; tun: boolean; pinned: boolean } = { running: false, hasNode: false, up: 0, down: 0, tun: false, pinned: false }
let trafficMenuItem: Electron.MenuItem | null = null
let statusMenuItem: Electron.MenuItem | null = null
let trayEnglish = false
const tr = (zh: string, en: string): string => (trayEnglish ? en : zh)

function fmtRate(v: number): string {
  if (!v || v <= 0) return '0 B/s'
  if (v < 1024) return v + ' B/s'
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB/s'
  return (v / 1024 / 1024).toFixed(1) + ' MB/s'
}

/** 更新菜单栏状态（由主进程在状态变化时调用）。只有结构性字段变化或节点快照变化时才重建菜单，
 *  每 8s 的兜底轮询在状态没变时只做零成本比较，不再反复 Menu.buildFromTemplate / 读盘。 */
export function setTrayState(st: Partial<typeof trayState>): void {
  const prev = trayState
  trayState = { ...trayState, ...st }
  const structural = prev.running !== trayState.running || prev.hasNode !== trayState.hasNode || prev.tun !== trayState.tun || prev.pinned !== trayState.pinned
  const visual = structural || prev.up !== trayState.up || prev.down !== trayState.down
  if (visual) {
    applyTrayImage()
    applyTrayTitle()
  }
  if (structural) menuDirty = true
  if (menuDirty) {
    menuDirty = false
    refreshTrayMenu(getWinRef)
  }
}

/** 当前菜单栏标题文本（v0.7.0 菜单栏实时速率；供 E2E 与状态查询） */
export function hasTray(): boolean { return !!tray }
export function getTrayTitle(): string { return trayTitle }

/** 设置变更（速率开关/语言）后刷新托盘图标、tooltip 与速率标题 */
export function refreshTrayTitle(): void {
  if (!tray) return
  try { traySpeedEnabled = normalizeTraySpeed(loadSettings().traySpeed) } catch { /* 读取失败保持上次值 */ }
  applyTrayImage()
  applyTrayTitle()
}

/** 菜单栏图标旁实时速率标题：仅连接中且开关开启时显示，其余清空 */
function applyTrayTitle(): void {
  if (!tray) return
  trayTitle = formatTrayTitle(trayState.up, trayState.down, { running: trayState.running, hasNode: trayState.hasNode, enabled: traySpeedEnabled })
  if (trayTitle === lastAppliedTitle) return
  lastAppliedTitle = trayTitle
  try { tray.setTitle(trayTitle) } catch { /* 非 macOS 或托盘不可用时不显示标题 */ }
}

/** 每秒流量推送时只原地更新托盘菜单里的速率与状态两项（不重建菜单，打开菜单时数字也实时跳动，与主界面联动） */
export function updateTrayTraffic(up: number, down: number): void {
  if (trafficMenuItem && trayState.up === up && trayState.down === down) return
  trayState.up = Math.max(0, Number(up) || 0)
  trayState.down = Math.max(0, Number(down) || 0)
  if (trafficMenuItem) trafficMenuItem.label = '↑ ' + fmtRate(trayState.up) + '   ↓ ' + fmtRate(trayState.down)
  if (statusMenuItem) statusMenuItem.label = trayState.running && trayState.hasNode ? tr('状态：已连接', 'Status: Connected') + (trayState.pinned ? tr(' · 节点已锁定', ' · Node pinned') : '') : (trayState.running ? tr('状态：内核运行（无节点）', 'Status: Core running (no nodes)') : tr('状态：未连接', 'Status: Disconnected'))
  applyTrayImage()
  applyTrayTitle()
}

/** 菜单栏点击动作绑定 */
let getWinRef: () => BrowserWindow | null = () => null

function currentTrayTheme(): TrayTheme {
  try { return nativeTheme.shouldUseDarkColors ? 'dark' : 'light' } catch { return 'light' }
}

function desktopAppTrayIcon(): Electron.NativeImage | null {
  try {
    const iconPath = path.join(process.resourcesPath || '', 'icon.png')
    if (!fs.existsSync(iconPath)) return null
    const img = nativeImage.createFromPath(iconPath)
    if (img.isEmpty()) return null
    return img.resize({ width: 32, height: 32, quality: 'best' })
  } catch { return null }
}

function trayIcon(status: TrayStatus): Electron.NativeImage {
  // Windows / Linux 托盘使用与窗口、安装包一致的彩色应用图标；macOS 菜单栏继续用模板剪影
  if (process.platform !== 'darwin') {
    const appIcon = desktopAppTrayIcon()
    if (appIcon) return appIcon
  }
  // 32px 位图 + scaleFactor 2 → 16pt Retina 清晰；两种状态按主题各缓存一份（每秒刷新速率时不再重画 PNG）
  // 已连接：箭体剪影跟随菜单栏明暗（浅色黑 / 深色白），仅下方小火焰保持红色原色
  const theme: TrayTheme = status === 'connected' ? currentTrayTheme() : 'light'
  const key = status + ':' + theme
  if (!trayIconCache[key]) {
    const img = nativeImage.createFromBuffer(trayIconPng(status, 32, theme), { scaleFactor: 2 })
    // 未连接为模板剪影，跟随 macOS 菜单栏明暗自动反色；已连接保留火焰红色原色
    if (process.platform === 'darwin' && status === 'disconnected') img.setTemplateImage(true)
    trayIconCache[key] = img
  }
  return trayIconCache[key] as Electron.NativeImage
}
function currentTrayStatus(): TrayStatus {
  // 通了 = 内核在跑 且 有可用节点 → 剪影火箭 + 红色小火焰；否则模板剪影火箭
  return trayState.running && trayState.hasNode ? 'connected' : 'disconnected'
}
function applyTrayImage(): void {
  if (!tray) return
  const st = currentTrayStatus()
  const key = st + ':' + (st === 'connected' ? currentTrayTheme() : 'light')
  // 只有状态或菜单栏明暗真正变化时才调 tray.setImage（每秒流量更新只改标题/提示，不重设图标）
  if (lastImageKey !== key) {
    lastImageKey = key
    tray.setImage(trayIcon(st))
  }
  const tip = formatTrayTooltip({
    connected: st === 'connected',
    tun: trayState.tun,
    lang: trayEnglish ? 'en' : 'zh',
    up: trayState.up,
    down: trayState.down,
    pinned: trayState.pinned
  })
  if (tip !== lastTooltip) {
    lastTooltip = tip
    tray.setToolTip(tip)
  }
}

export function createTray(getWin: () => BrowserWindow | null): Tray {
  getWinRef = getWin
  if (tray) return tray
  const s = loadSettings()
  trayEnglish = s.lang === 'en'
  traySpeedEnabled = normalizeTraySpeed(s.traySpeed)
  tray = new Tray(trayIcon('disconnected'))
  applyTrayImage()
  applyTrayTitle()
  refreshTrayMenu(getWin)
  // 左键点击也弹出快捷菜单（macOS 标准行为），窗口显示放进菜单项
  tray.on('click', () => { try { tray?.popUpContextMenu() } catch { /* ignore */ } })
  // 菜单栏明暗切换时同步已连接图标的箭体颜色（黑/白剪影），红色火焰不变
  try { nativeTheme.on('updated', () => { applyTrayImage() }) } catch { /* ignore */ }
  return tray
}

// 托盘节点快速切换：缓存最近一次 proxies 快照
let proxySnapshot: { name: string; now: string; type: string; members: string[] } | null = null

function sameProxies(a: typeof proxySnapshot, b: typeof proxySnapshot): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.name !== b.name || a.now !== b.now || a.type !== b.type || a.members.length !== b.members.length) return false
  for (let i = 0; i < a.members.length; i++) if (a.members[i] !== b.members[i]) return false
  return true
}

export function setTrayProxies(p: { name: string; now: string; type: string; members: string[] } | null): void {
  if (sameProxies(proxySnapshot, p)) return
  proxySnapshot = p
  menuDirty = true
}

export function refreshTrayMenu(getWin: () => BrowserWindow | null): void {
  if (!tray) return
  const s = loadSettings()
  trayEnglish = s.lang === 'en'
  traySpeedEnabled = normalizeTraySpeed(s.traySpeed)
  lastAppliedTitle = ''
  menuDirty = false
  const nodeMenu = proxySnapshot ? buildNodeMenu(proxySnapshot) : { label: tr('节点（内核未运行）', 'Nodes (core not running)'), enabled: false }
  const menu = Menu.buildFromTemplate([
    /* ── 快捷操作区（最常用置顶）── */
    {
      label: trayState.running ? tr('断开连接', 'Disconnect') : tr('连接', 'Connect'),
      click: () => { if (connToggle) connToggle() }
    },
    nodeMenu,
    {
      label: tr('一键添加节点', 'Add Node…'),
      click: () => { if (addNodeOpen) addNodeOpen() }
    },
    {
      label: tr('更新订阅', 'Update Subscriptions'),
      submenu: [
        { label: tr('更新全部订阅', 'Update All Subscriptions'), click: () => { if (subUpdater) subUpdater('auto') } },
        { label: tr('通过代理更新订阅', 'Update via Proxy'), click: () => { if (subUpdater) subUpdater('proxy') } },
        { label: tr('不通过代理更新订阅', 'Update Directly'), click: () => { if (subUpdater) subUpdater('direct') } }
      ]
    },
    {
      label: tr('全局路由', 'Routing Mode'),
      submenu: [
        { label: tr('配置', 'Rule'), type: 'radio', checked: s.mode === 'rule', click: () => setMode('rule') },
        { label: tr('代理', 'Global'), type: 'radio', checked: s.mode === 'global', click: () => setMode('global') },
        { label: tr('直连', 'Direct'), type: 'radio', checked: s.mode === 'direct', click: () => setMode('direct') },
        { label: tr('场景', 'Scene'), type: 'radio', checked: s.mode === 'scene', click: () => setMode('scene') }
      ]
    },
    {
      label: tr('系统代理', 'System Proxy'),
      submenu: [
        { label: tr('自动配置系统代理', 'Auto Configure System Proxy'), type: 'radio', checked: s.sysProxyOn, click: () => setSys('auto') },
        { label: tr('清除系统代理', 'Clear System Proxy'), type: 'radio', checked: !s.sysProxyOn && (s.sysProxyMode || 'keep') === 'clear', click: () => setSys('clear') },
        { label: tr('不改变系统代理', 'Do Not Change System Proxy'), type: 'radio', checked: !s.sysProxyOn && (s.sysProxyMode || 'keep') !== 'clear', click: () => setSys('keep') }
      ]
    },
    {
      label: tr('TUN 模式', 'TUN Mode'),
      type: 'checkbox',
      checked: trayState.tun,
      click: () => { if (tunToggle) tunToggle() }
    },
    { type: 'separator' },
    /* ── 状态区 ── */
    { label: '↑ ' + fmtRate(trayState.up) + '   ↓ ' + fmtRate(trayState.down), enabled: false },
    { label: trayState.running && trayState.hasNode ? tr('状态：已连接', 'Status: Connected') + (trayState.pinned ? tr(' · 节点已锁定', ' · Node pinned') : '') : (trayState.running ? tr('状态：内核运行（无节点）', 'Status: Core running (no nodes)') : tr('状态：未连接', 'Status: Disconnected')), enabled: false },
    { type: 'separator' },
    /* ── 窗口区 ── */
    { label: tr('显示主窗口', 'Show Main Window'), click: () => { const w = getWin(); if (w) { w.show(); w.focus() } } },
    { type: 'separator' },
    { label: tr('退出iMrocket', 'Quit iMrocket'), click: () => app.quit() }
  ])
  trafficMenuItem = menu.items.find((i) => String(i.label || '').startsWith('↑ ')) || null
  statusMenuItem = menu.items.find((i) => String(i.label || '').startsWith('状态：') || String(i.label || '').startsWith('Status:')) || null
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
    { label: tr('当前节点: ', 'Current node: ') + (p.now || tr('无', 'None')), enabled: false }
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
    items.push({ label: tr('…还有 ' + (p.members.length - members.length) + ' 个（请在主窗口选择）', '…and ' + (p.members.length - members.length) + ' more (choose in main window)'), enabled: false })
  }
  return { label: tr('节点', 'Nodes'), submenu: items }
}

function setMode(m: string): void {
  if (modeSetter) modeSetter(m)
}

function setSys(action?: 'auto' | 'clear' | 'keep'): void {
  if (sysToggle) sysToggle(action)
}
