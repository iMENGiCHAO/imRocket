import { app } from 'electron'
import fs from 'node:fs'
import { writeWithBackup, writeFileAtomic, backupPathOf, withFileLock } from './atomic-file'
import { migrateSettings } from './settings-migrate'
import type { NetScene } from './net-scenes'
import { DEFAULT_MUX_SETTINGS, normalizeMuxSettings, normalizeSubHeaders, sanitizeUserAgent, type MuxSettings } from './request-options'
import { DEFAULT_KILL_SWITCH, normalizeKillSwitch, type KillSwitchSettings } from './kill-switch'
import { DEFAULT_SHORTCUTS, normalizeShortcutSettings, type ShortcutSettings } from './shortcuts'
import { normalizeTraySpeed } from './tray-format'
import { normalizeFlowConfig, type FlowConfig } from './flow-ledger'
import { normalizeKernel, type KernelKind } from './kernel'
import path from 'node:path'
import { DEFAULT_DELAY_TEST_URL, DEFAULT_SUB_USER_AGENT, DEFAULT_MIXED_PORT, DEFAULT_CONTROLLER_PORT, DEFAULT_MITM_PORT } from './defaults'

export interface DnsSettings {
  enable: boolean
  enhancedMode: 'fake-ip' | 'redir-host'
  nameserver: string[]
  fallback: string[]
  fakeIpRange: string
  ipv6?: boolean
  defaultNameserver?: string[]
  proxyServerNameserver?: string[]
  respectRules?: boolean
  fallbackFilterGeoip?: boolean
  fallbackFilterGeoipCode?: string
  fallbackFilterIpcidr?: string[]
  nameserverPolicy?: Record<string, string[]>
  fakeIpFilter?: string[]
  preset?: string
}

export interface FrontProxySettings {
  enable: boolean
  type: 'socks5' | 'http'
  server: string
  port: number
  username?: string
  password?: string
}

export interface TunSettings {
  enable: boolean
  stack: 'mixed' | 'system' | 'gvisor' | 'mips'
}

export interface ProxyGroup {
  id: string
  name: string
  type: 'select' | 'url-test' | 'fallback' | 'load-balance'
  members: string[]          // 空 = 自动全部节点
  url?: string
  interval?: number
  tolerance?: number
  lazy?: boolean
  /** 手册 §913 代理分组参数 policy-regex-filter：按正则筛选节点名 */
  regex?: string
  /** 手册 §913 代理分组「订阅」开关：节点范围限定到该订阅（空=全部节点） */
  subId?: string
}

export interface Scene {
  id: string
  name: string
  desc: string
  mode: 'rule' | 'global' | 'direct'
  rules: string[]
}

export interface RuleProvider {
  id: string
  name: string        // provider 名（config 里的 key，须为合法标识符）
  url: string         // HTTP 规则集地址
  behavior: 'domain' | 'ipcidr' | 'classical'
  interval: number    // 自动更新间隔（秒）
  target: string       // 命中后走的策略：PROXY / DIRECT / REJECT
  enabled: boolean
  /** 以下为 v0.4.0 起本地缓存校验元数据（由 rule-provider.ts 维护，旧数据缺省为未校验走 http 回退） */
  etag?: string
  lastModified?: string
  sha256?: string
  bytes?: number
  entries?: number
  updatedAt?: string
  lastAttemptAt?: string
  lastError?: string
  failCount?: number
  lastHttpStatus?: number
}

export interface RemoteLinkSettings {
  /** 局域网 HTTPS 远程控制（iPhone 伴侣 iMrocket Link） */
  enabled: boolean
  port: number
  token: string
}

export interface Settings {
  enhancedProxyActive?: boolean
  /** v0.9.0 代理内核：mihomo（默认，完整功能）或 singbox（mixed 入站 + 节点出站 + 规则分流主链路） */
  kernel?: KernelKind
  /** 软件更新源（一份 JSON，见 updater.ts）；留空则不检查更新 */
  updateFeedUrl?: string
  /** 更新通道：stable=正式版，beta=预览版 */
  updateChannel?: 'stable' | 'beta'
  /** v1.2.0 全局 TLS/Reality 客户端指纹（空=跟随节点；配置生成时回填节点 client-fingerprint） */
  tlsFingerprint?: string

  /** 配置 schema 版本：用于应用升级时的配置迁移 */
  schemaVersion?: number
  /** 全局路由模式；scene=场景（按 Wi-Fi / 蜂窝 / 默认 自动切换，手册 §场景 §346） */
  mode: 'rule' | 'global' | 'direct' | 'scene'
  /** 网络场景列表（手册 §376）：当前网络命中哪个场景就自动切到该场景的路由模式/节点/配置文件 */
  netScenes?: NetScene[]
  sysProxyOn: boolean
  /** 系统代理管理模式：auto=自动配置，clear=已清除，keep=不改变系统代理 */
  sysProxyMode?: 'auto' | 'clear' | 'keep'
  mixedPort: number
  controllerPort: number
  allowLan: boolean
  autoStart: boolean
  autoUpdateMin: number
  logLevel: string
  dns: DnsSettings
  tun: TunSettings
  customRules: string[]
  bypass: string[]
  delayTestUrl: string
  /** 手册 §365 URL 测试设置：测试周期（秒） */
  delayTestInterval: number
  /** 手册 §365 URL 测试设置：公差（ms） */
  delayTestTolerance: number
  /** 手册 §365 URL 测试设置：超时（秒） */
  delayTestTimeout: number
  /** 手册 §913 测试并选择最快服务器（全局开关） */
  pickFastest: boolean
  /** 手动锁定的节点名：非空时禁止组内/跨组自动切换，仅解锁后恢复智能选优 */
  pinnedNode?: string
  /** 智能选优策略（组内 / 跨组），桌面端由主进程按锁定状态执行 */
  smartPickGroup?: boolean
  smartPickCross?: boolean
  sortMode: 'default' | 'delay' | 'name'
  sortByPing: boolean
  folders: { id: string; name: string; names: string[]; source?: string }[]
  subUserAgent: string
  /** 免费节点池设置：sources 为空/缺省时使用内置默认源；用户可增删改源与开关 */
  freePool?: {
    sources?: { id: string; name: string; url: string; enabled?: boolean }[]
    maxDelayMs?: number
  }
  /** 订阅下载附加请求头（全局默认，每行 Name: Value；Host/UA/Connection 等由传输层管理） */
  subHeaders?: Record<string, string>
  /** 全局 Mux 多路复用设置（支持 smux 的 TCP 类协议生效） */
  mux?: MuxSettings
  closeToTray: boolean
  autoClearLogs: boolean
  /** 简单模式：PROXY 组改成 url-test 自动选低延迟节点（手册 §简单模式） */
  simpleMode: boolean
  /** 手册 §346 兼容模式：兼容旧版分流（FINAL 规则归一 + 未命中规则按旧版习惯走代理；关闭后未命中直连） */
  routeCompat: boolean
  /** 手册 §1694 温和策略：URL 测试延迟差超过公差才切换节点；关闭后每次直接切最低延迟（tolerance=0） */
  gentlePolicy: boolean
  /** 隐藏的代理分组名（手册 §隐藏代理分组） */
  hiddenGroups: string[]
  /** 禁用 STUN（拦截 WebRTC STUN UDP 端口，手册 §禁用STUN） */
  disableStun: boolean
  /** 前置代理（手册 §前置代理） */
  frontProxy: FrontProxySettings
  /** 节点级代理通过/代理链：节点名 -> 中转节点名（手册 §代理通过/代理链） */
  proxyChains: Record<string, string>
  /** DNS 日志记录开关（手册 §DNS日志） */
  dnsLog: boolean
  /** 流量账本：记录每条已结束连接的上下行/规则/节点/订阅/进程，默认开启，滚动保留 30 天 */
  flowLedger?: FlowConfig
  overwriteExisting: boolean
  autoRename: boolean
  delayMethod: 'CONNECT' | 'TCP'
  tcpConcurrent: boolean
  ipv6: boolean
  groups: ProxyGroup[]
  enableFallback: boolean
  scenes: Scene[]
  currentScene: string
  ruleProviders: RuleProvider[]
  /** 替换策略（手册 §替换策略）：按顺序把规则里的命中策略 from 改成 to；to 不存在于当前配置时跳过 */
  policyReplacements: { id?: string; from: string; to: string }[]
  notify: boolean
  theme: 'system' | 'light' | 'dark'
  /** 外观配色自定义 token（手册 §1413，key 为手册原始名） */
  themeTokens: Record<string, string>
  mitm: { enable: boolean; port: number; hostnames: string[] }
  rewrites: { urlRewrites: any[]; headerRewrites: any[]; bodyRewrites: any[]; mapLocals: any[] }
  hosts: string[]
  scripts: any[]
  modules: any[]
  /** 宽屏布局：窗口放宽到 960，适合大屏整理节点/规则 */
  wideLayout?: boolean
  /** 界面语言：zh=简体中文，en=English */
  lang?: 'zh' | 'en'
  /** v0.7.0 断网保护：内核异常崩溃时保持系统代理指向本机端口并阻断，不回落直连（系统代理模式生效） */
  killSwitch?: KillSwitchSettings
  /** v0.7.0 可配置全局快捷键（默认关闭） */
  shortcuts?: ShortcutSettings
  /** v0.7.0 菜单栏实时速率（默认开启） */
  traySpeed?: boolean
  /** v1.1 原生 SwiftUI/AppKit 菜单栏伴侣（默认关闭，可在设置中开启） */
  menubarEnabled?: boolean
  /** v1.4 iPhone 伴侣（局域网 HTTPS 远程控制） */
  remoteLink?: RemoteLinkSettings
}

export const DEFAULTS: Settings = {
  kernel: 'mihomo',
  tlsFingerprint: '',
  wideLayout: true,
  lang: 'zh',
  menubarEnabled: false,
  remoteLink: { enabled: false, port: 47821, token: '' },
  mode: 'rule',
  netScenes: [],
  sysProxyOn: false,
  sysProxyMode: 'auto',
  mixedPort: DEFAULT_MIXED_PORT,
  controllerPort: DEFAULT_CONTROLLER_PORT,
  allowLan: false,
  autoStart: false,
  autoUpdateMin: 360,
  logLevel: 'info',
  dns: {
    enable: true,
    enhancedMode: 'fake-ip',
    // 默认即加密 DNS：国内 DoH 主解析 + 国外 DoH 备用，避免明文 DNS 泄漏
    nameserver: ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'],
    fallback: ['https://cloudflare-dns.com/dns-query', 'https://dns.google/dns-query'],
    defaultNameserver: ['223.5.5.5', '119.29.29.29'],
    proxyServerNameserver: ['223.5.5.5', '119.29.29.29'],
    respectRules: true,
    fallbackFilterGeoip: true,
    fallbackFilterGeoipCode: 'CN',
    ipv6: false,
    preset: 'encrypted',
    fakeIpRange: '198.18.0.1/16'
  },
  tun: { enable: false, stack: 'mixed' },
  customRules: [],
  bypass: ['127.0.0.1', 'localhost', '*.local'],
  delayTestUrl: DEFAULT_DELAY_TEST_URL,
  delayTestInterval: 300,
  delayTestTolerance: 50,
  delayTestTimeout: 5,
  pickFastest: false,
  sortMode: 'default',
  sortByPing: false,
  folders: [],
  subUserAgent: DEFAULT_SUB_USER_AGENT,
  subHeaders: {},
  mux: { ...DEFAULT_MUX_SETTINGS },
  closeToTray: false,
  overwriteExisting: false,
  autoRename: true,
  delayMethod: 'CONNECT',
  autoClearLogs: false,
  simpleMode: true,
  routeCompat: true,
  gentlePolicy: true,
  hiddenGroups: [],
  disableStun: false,
  frontProxy: { enable: false, type: 'socks5', server: '', port: 1080, username: '', password: '' },
  proxyChains: {},
  dnsLog: true,
  flowLedger: { enabled: true, retentionDays: 30 },
  tcpConcurrent: true,
  ipv6: false,
  groups: [],
  enableFallback: false,
  scenes: [
    {
      id: 'daily',
      name: '日常',
      desc: '国内直连，其余走代理',
      mode: 'rule',
      rules: ['GEOIP,CN,DIRECT', 'MATCH,PROXY']
    },
    {
      id: 'global',
      name: '全网代理',
      desc: '所有流量都走代理',
      mode: 'rule',
      rules: ['MATCH,PROXY']
    },
    {
      id: 'dev',
      name: '开发者',
      desc: '仅开发站点走代理，其余直连',
      mode: 'rule',
      rules: [
        'DOMAIN-SUFFIX,github.com,PROXY',
        'DOMAIN-SUFFIX,githubusercontent.com,PROXY',
        'DOMAIN-SUFFIX,npmjs.com,PROXY',
        'DOMAIN-SUFFIX,registry.npmjs.org,PROXY',
        'DOMAIN-SUFFIX,pypi.org,PROXY',
        'DOMAIN-SUFFIX,crates.io,PROXY',
        'MATCH,DIRECT'
      ]
    }
  ],
  currentScene: 'daily',
  ruleProviders: [],
  policyReplacements: [],
  notify: true,
  theme: 'system',
  themeTokens: {},
  mitm: { enable: false, port: DEFAULT_MITM_PORT, hostnames: [] },
  rewrites: { urlRewrites: [], headerRewrites: [], bodyRewrites: [], mapLocals: [] },
  hosts: [],
  scripts: [],
  modules: [],
  killSwitch: { ...DEFAULT_KILL_SWITCH },
  shortcuts: { ...DEFAULT_SHORTCUTS },
  traySpeed: true
}

const file = (): string => path.join(app.getPath('userData'), 'settings.json')

function loadSettingsCore(insideLock = false): Settings {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf-8'))
    // 应用升级后旧配置自动迁移到当前 schema（只加字段/改语义/删废弃项，不丢用户数据）
    const mig = migrateSettings(raw)
    if (mig.changed) {
      const migrated = { ...DEFAULTS, ...mig.settings } as unknown as Settings
      try {
        if (insideLock) saveSettingsCore(migrated)
        else saveSettings(migrated)
      } catch { /* 迁移落盘失败不阻断启动 */ }
    }
    const dns = { ...DEFAULTS.dns, ...(mig.settings.dns || {}) }
    const tun = { ...DEFAULTS.tun, ...(mig.settings.tun || {}) }
    const mitm = { ...DEFAULTS.mitm, ...(mig.settings.mitm || {}) }
    const frontProxy = { ...DEFAULTS.frontProxy, ...(mig.settings.frontProxy || {}) }
    const merged: Settings = { ...DEFAULTS, ...mig.settings, dns, tun, mitm, frontProxy }
    merged.kernel = normalizeKernel(merged.kernel)
    if (!Array.isArray(merged.hiddenGroups)) merged.hiddenGroups = []
    if (!merged.proxyChains || typeof merged.proxyChains !== 'object') merged.proxyChains = {}
    if (!Array.isArray(merged.customRules)) merged.customRules = []
    if (!Array.isArray(merged.bypass)) merged.bypass = DEFAULTS.bypass
    if (!Array.isArray(merged.scenes) || !merged.scenes.length) merged.scenes = DEFAULTS.scenes
    if (!Array.isArray(merged.ruleProviders)) merged.ruleProviders = []
    const rw: any = merged.rewrites
    merged.rewrites = {
      urlRewrites: Array.isArray(rw?.urlRewrites) ? rw.urlRewrites : [],
      headerRewrites: Array.isArray(rw?.headerRewrites) ? rw.headerRewrites : [],
      bodyRewrites: Array.isArray(rw?.bodyRewrites) ? rw.bodyRewrites : [],
      mapLocals: Array.isArray(rw?.mapLocals) ? rw.mapLocals : []
    }
    if (!Array.isArray(merged.policyReplacements)) merged.policyReplacements = []
    else merged.policyReplacements = merged.policyReplacements
      .filter((r: any) => r && String(r.from || '').trim() && String(r.to || '').trim())
      .map((r: any) => ({ id: String(r.id || ''), from: String(r.from).trim(), to: String(r.to).trim() }))
    if (!Array.isArray(merged.hosts)) merged.hosts = []
    merged.subUserAgent = sanitizeUserAgent(merged.subUserAgent) || DEFAULT_SUB_USER_AGENT
    const subHeaders = normalizeSubHeaders((mig.settings as any).subHeaders)
    merged.subHeaders = subHeaders.ok ? subHeaders.headers : {}
    merged.mux = normalizeMuxSettings((mig.settings as any).mux)
    merged.killSwitch = normalizeKillSwitch((mig.settings as any).killSwitch)
    merged.flowLedger = normalizeFlowConfig((mig.settings as any).flowLedger !== undefined ? (mig.settings as any).flowLedger : DEFAULTS.flowLedger)
    merged.shortcuts = normalizeShortcutSettings((mig.settings as any).shortcuts).settings
    merged.traySpeed = normalizeTraySpeed((mig.settings as any).traySpeed)
    const rl: any = merged.remoteLink || {}
    const rlPort = Number(rl.port)
    merged.remoteLink = {
      enabled: !!rl.enabled,
      port: Number.isInteger(rlPort) && rlPort >= 1024 && rlPort <= 65535 ? rlPort : 47821,
      token: typeof rl.token === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(rl.token) ? rl.token : ''
    }
    if (!Array.isArray(merged.scripts)) merged.scripts = []
    if (!Array.isArray(merged.modules)) merged.modules = []
    if (!Array.isArray(merged.folders)) merged.folders = []
    if (!Array.isArray(merged.netScenes)) merged.netScenes = []
    if (merged.mode !== 'rule' && merged.mode !== 'global' && merged.mode !== 'direct' && merged.mode !== 'scene') merged.mode = 'rule'
    // 主题固定跟随系统（用户要求：不弄配色，浅深跟随系统）；自定义配色已废弃
    if (typeof merged.currentScene !== 'string' || !merged.scenes.some(x => x.id === merged.currentScene)) merged.currentScene = DEFAULTS.currentScene
    return merged
  } catch (e: any) {
    // 主设置损坏/半写：优先从 .bak 自动恢复，不能静默回到默认值把用户配置冲掉
    try {
      const bak = backupPathOf(file())
      if (fs.existsSync(bak)) {
        const raw = JSON.parse(fs.readFileSync(bak, 'utf-8'))
        console.error('[store] settings.json 无法读取，已从备份恢复:', e?.message || e)
        const repaired = JSON.stringify(raw, null, 2) + '\n'
        if (insideLock) writeFileAtomic(file(), repaired)
        else withFileLock(settingsLockFile(), () => writeFileAtomic(file(), repaired))
        return loadSettingsCore(insideLock)
      }
    } catch (be) {
      console.error('[store] 备份恢复失败，使用默认设置:', be)
    }
    return JSON.parse(JSON.stringify(DEFAULTS))
  }
}

function saveSettingsCore(s: Settings): void {
  fs.mkdirSync(path.dirname(file()), { recursive: true })
  // 原子写 + 备份：写到一半崩溃也不会留下半截 JSON（配置损坏会导致内核起不来 → 断网）
  writeWithBackup(file(), JSON.stringify(s, null, 2) + '\n')
}

function settingsLockFile(): string {
  return path.join(app.getPath('userData'), 'settings.lock')
}

const settingsBases = new WeakMap<object, Settings>()

export function loadSettings(): Settings {
  const s = loadSettingsCore(false)
  // 记录加载快照，供 saveSettings 做顶层字段三向合并：旧对象只提交自己改过的字段
  settingsBases.set(s as object, JSON.parse(JSON.stringify(s)) as Settings)
  return s
}

function sameSettingValue(a: any, b: any): boolean {
  if (a === b) return true
  try { return JSON.stringify(a) === JSON.stringify(b) } catch { return false }
}

export function saveSettings(s: Settings): void {
  // 跨进程互斥：原生壳 / 常驻 worker / Studio 同时写 settings.json 时排队。
  // 若 s 来自 loadSettings()，只把相对加载快照发生变化的顶层字段合并进最新磁盘值，
  // 避免异步流程或其它进程在 load→save 之间写入的字段被旧快照整对象覆盖。
  const base = settingsBases.get(s as object)
  withFileLock(settingsLockFile(), () => {
    if (!base) { saveSettingsCore(s); return }
    const latest: any = loadSettingsCore(true)
    const src: any = s
    const before: any = base
    let changed = !fs.existsSync(file())
    for (const k of Object.keys(before)) {
      if (!Object.prototype.hasOwnProperty.call(src, k) && Object.prototype.hasOwnProperty.call(latest, k)) {
        delete latest[k]
        changed = true
      }
    }
    for (const k of Object.keys(src)) {
      if (!Object.prototype.hasOwnProperty.call(before, k) || !sameSettingValue(before[k], src[k])) {
        if (!sameSettingValue(latest[k], src[k])) {
          latest[k] = src[k]
          changed = true
        }
      }
    }
    if (changed) saveSettingsCore(latest)
    settingsBases.set(s as object, JSON.parse(JSON.stringify(latest)) as Settings)
  })
}

/** 整份覆盖（仅用于失败回滚/备份恢复/重置默认值）；普通修改请走 updateSettings 或 saveSettings 合并保存 */
export function replaceSettings(s: Settings): void {
  withFileLock(settingsLockFile(), () => saveSettingsCore(s))
}

/** 在跨进程锁内做「读最新设置 → 修改 → 写回」，禁止调用方在回调里 await 异步任务 */
export function updateSettings(mutator: (cur: Settings) => Settings): Settings {
  return withFileLock(settingsLockFile(), () => {
    const cur = loadSettingsCore(true)
    const next = mutator(cur)
    saveSettingsCore(next)
    if (next && typeof next === 'object') {
      settingsBases.set(next as object, JSON.parse(JSON.stringify(next)) as Settings)
    }
    return next
  })
}

