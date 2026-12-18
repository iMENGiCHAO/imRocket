import { app } from 'electron'
import fs from 'node:fs'
import { writeWithBackup } from './atomic-file'
import { migrateSettings } from './settings-migrate'
import type { NetScene } from './net-scenes'
import path from 'node:path'

export interface DnsSettings {
  enable: boolean
  enhancedMode: 'fake-ip' | 'redir-host'
  nameserver: string[]
  fallback: string[]
  fakeIpRange: string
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
  stack: 'mixed' | 'system' | 'gvisor'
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
}

export interface Settings {
  /** 软件更新源（一份 JSON，见 updater.ts）；留空则不检查更新 */
  updateFeedUrl?: string
  /** 更新通道：stable=正式版，beta=预览版 */
  updateChannel?: 'stable' | 'beta'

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
  useSysProxy: boolean
  delayTestUrl: string
  /** 手册 §365 URL 测试设置：测试周期（秒） */
  delayTestInterval: number
  /** 手册 §365 URL 测试设置：公差（ms） */
  delayTestTolerance: number
  /** 手册 §365 URL 测试设置：超时（秒） */
  delayTestTimeout: number
  /** 手册 §913 测试并选择最快服务器（全局开关） */
  pickFastest: boolean
  sortMode: 'default' | 'delay' | 'name'
  sortByPing: boolean
  folders: { id: string; name: string; names: string[]; source?: string }[]
  subUserAgent: string
  closeToTray: boolean
  autoClearLogs: boolean
  /** 简单模式：PROXY 组改成 url-test 自动选低延迟节点（手册 §简单模式） */
  simpleMode: boolean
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
}

export const DEFAULTS: Settings = {
  wideLayout: false,
  lang: 'zh',
  mode: 'rule',
  netScenes: [],
  sysProxyOn: false,
  sysProxyMode: 'auto',
  mixedPort: 7897,
  controllerPort: 9090,
  allowLan: false,
  autoStart: false,
  autoUpdateMin: 360,
  logLevel: 'info',
  dns: {
    enable: true,
    enhancedMode: 'fake-ip',
    nameserver: ['223.5.5.5', '119.29.29.29'],
    fallback: ['8.8.8.8', '1.1.1.1'],
    fakeIpRange: '198.18.0.1/16'
  },
  tun: { enable: false, stack: 'mixed' },
  customRules: [],
  bypass: ['127.0.0.1', 'localhost', '*.local'],
  useSysProxy: false,
  delayTestUrl: 'https://www.gstatic.com/generate_204',
  delayTestInterval: 300,
  delayTestTolerance: 50,
  delayTestTimeout: 5,
  pickFastest: false,
  sortMode: 'default',
  sortByPing: false,
  folders: [],
  subUserAgent: 'clash-verge/1.6.6',
  closeToTray: false,
  overwriteExisting: false,
  autoRename: true,
  delayMethod: 'CONNECT',
  autoClearLogs: false,
  simpleMode: true,
  hiddenGroups: [],
  disableStun: false,
  frontProxy: { enable: false, type: 'socks5', server: '', port: 1080, username: '', password: '' },
  proxyChains: {},
  dnsLog: false,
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
  mitm: { enable: false, port: 7898, hostnames: [] },
  rewrites: { urlRewrites: [], headerRewrites: [], bodyRewrites: [], mapLocals: [] },
  hosts: [],
  scripts: [],
  modules: []
}

const file = (): string => path.join(app.getPath('userData'), 'settings.json')

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf-8'))
    // 应用升级后旧配置自动迁移到当前 schema（只加字段/改语义/删废弃项，不丢用户数据）
    const mig = migrateSettings(raw)
    if (mig.changed) {
      try { saveSettings({ ...DEFAULTS, ...mig.settings } as unknown as Settings) } catch { /* 迁移落盘失败不阻断启动 */ }
    }
    const dns = { ...DEFAULTS.dns, ...(mig.settings.dns || {}) }
    const tun = { ...DEFAULTS.tun, ...(mig.settings.tun || {}) }
    const mitm = { ...DEFAULTS.mitm, ...(mig.settings.mitm || {}) }
    const frontProxy = { ...DEFAULTS.frontProxy, ...(mig.settings.frontProxy || {}) }
    const merged: Settings = { ...DEFAULTS, ...mig.settings, dns, tun, mitm, frontProxy }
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
    if (!Array.isArray(merged.scripts)) merged.scripts = []
    if (!Array.isArray(merged.modules)) merged.modules = []
    if (!Array.isArray(merged.folders)) merged.folders = []
    if (!Array.isArray(merged.netScenes)) merged.netScenes = []
    if (merged.mode !== 'rule' && merged.mode !== 'global' && merged.mode !== 'direct' && merged.mode !== 'scene') merged.mode = 'rule'
    // 主题固定跟随系统（用户要求：不弄配色，浅深跟随系统）；自定义配色已废弃
    if (typeof merged.currentScene !== 'string' || !merged.scenes.some(x => x.id === merged.currentScene)) merged.currentScene = DEFAULTS.currentScene
    return merged
  } catch {
    return JSON.parse(JSON.stringify(DEFAULTS))
  }
}

export function saveSettings(s: Settings): void {
  fs.mkdirSync(path.dirname(file()), { recursive: true })
  // 原子写 + 备份：写到一半崩溃也不会留下半截 JSON（配置损坏会导致内核起不来 → 断网）
  writeWithBackup(file(), JSON.stringify(s, null, 2) + '\n')
}
