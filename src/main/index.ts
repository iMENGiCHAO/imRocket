import { app, BrowserWindow, ipcMain, shell, dialog, screen } from 'electron'
import path from 'node:path'
import { execFile, execFileSync, spawn } from 'node:child_process'
import yaml from 'js-yaml'
import fs from 'node:fs'
import { writeWithBackup } from './atomic-file'
import {startCore, stopCore, startCoreElevated, stopCoreElevated, apiGet, apiRequest, coreState, coreBin, configPath, validateConfigText, reloadConfig, ensureGeoData, setCoreExitHook, setCoreCrashHook, setTunLive, isElevatedRunning, setControllerPort, setMixedPort } from './core'
import { loadSettings, saveSettings, DEFAULTS } from './store'
import { loadSubs, saveSubContent, rebuildAll, fetchUrl, fetchUrlWithMeta, parseUserInfo, parseSubscriptionText, proxyMeta, checkSubContent, toNodeUri, applySubFilter, detectImportInput, type Subscription, type FetchResult } from './subscription'
import { applyProxyAll, restoreServices, snapshotServices, saveSnapshot, loadSnapshot, clearSnapshot, normalizeBaselineSnapshot, detectForeignProxy, detectForeignProxyIn, assertProxySafe } from './sysproxy'
import { startHealthGuard, stopHealthGuard } from './health-guard'
import { formatRuleFile, parseRuleFile } from './rules-io'
import { getActivityStore } from './activity'
import { fetchUpdateInfo, isNewer, downloadUpdate, DEFAULT_UPDATE_FEED } from './updater'
import { installAppFromDmg, rollbackApp, shellQuote } from './installer'
import { installAppMenu } from './app-menu'
import { buildDiagnosticInfo } from './diagnostics'
import { fetchLatestCoreRelease, downloadCoreAsset, installCoreBinary, rollbackCoreBinary, detectPlatform } from './core-updater'
import { apiRequestRaw } from './core'
import { startStreams, stopStreams, trafficState } from './streams'
import { setDnsLogConfig, getDnsLogState, clearDnsLogs } from './dnslog'
import {createTray, refreshTrayMenu, bindTrayActions, setTrayProxies, setTrayState } from './tray'
import { setAutoStart, getAutoStart } from './autostart'
import { parseSchemeUrl, isSchemeUrl, buildCallbackUrl, type SchemeAction } from './url-scheme'
import { parseHosts, toMihomoHosts } from './hosts'
import { setScripts, setModuleCAFromP12, clearModuleCA, caState } from './mitm'
import { runScript, SCRIPT_TYPES, SCRIPT_ENGINES, nextCronDelay, runEventScript, makePersistentStore } from './script'
import { parseModule, mergeModules, moduleRules, effectiveMitmHostnames, moduleRewriteLines, moduleScriptEntries, moduleCAConfig, moduleHosts } from './module'
import { parseModuleRewrites } from './rewrite'
import { splitRulesForMihomo, resolveMitmRules } from './ruletypes'
import { startMitm, stopMitm, mitmState, ensureCA, clearRecords, setHostnames, setRewriteConfig, setMitmRules, getMitmRules } from './mitm'
import { notify } from './notify'
import { assertTunSafe, readTunOccupancy, tunOccupancyMessage, probeExitIp } from './tun-guard'
import { detectProxy } from './detect'
import os from 'node:os'
import { evaluateRules } from './rule-test'
import { loadProfileStore, saveProfileStore, createProfile, renameProfile, duplicateProfile, deleteProfile, setProfileInclude, mergeProfileConfs, resolveProfileChain, applyConfToSettings } from './profiles'
import { syncSubGroupRefs, syncSettingsNodeRefs } from './node-refs'
import { matchNetScene, withSceneMode, effectiveRouteMode, sceneApplyPlan, readNetworkContext, emptyNetContext, makeNetScene, type NetContext, type NetScene } from './net-scenes'
import { migrateLegacyUserData } from './userdata'
import { installCrashHandlers, setCrashNotifier, reportRendererError, readCrashLogTail } from './crash'
import { applySessionPolicy, hardenWebContents } from './security'

let win: BrowserWindow | null = null
// 内核退出时按设置自动清理日志（手册 §数据 > 日志 > 自动删除）
setCoreExitHook(() => { try { if (loadSettings().autoClearLogs) coreState.logs.length = 0 } catch { /* ignore */ } })

/**
 * 不变量 I3：内核崩溃后系统代理必恢复。
 * 崩溃瞬间先关闭系统代理（避免流量打进已经死掉的内核端口），
 * 内核自动重启成功后按用户原设置重新打开；若重启始终失败，代理保持关闭（不能指向死端口）。
 */
async function handleCoreCrash(): Promise<void> {
  let wasOn = false
  try { wasOn = !!loadSettings().sysProxyOn } catch { /* 设置读不到就不动代理 */ }
  if (!wasOn) return
  try {
    // 快照只保留原始基线；崩溃瞬间先把系统代理还原，避免流量打进死端口
    if (!loadSnapshot()) saveSnapshot(normalizeBaselineSnapshot(await snapshotServices(), proxyPort()))
    await restoreSystemProxy({ keepSnapshot: true })
    coreState.logs.push('[sysproxy] 内核崩溃，已还原系统代理原始设置，待重启后恢复')
  } catch (e: any) {
    coreState.logs.push('[sysproxy] 内核崩溃后关闭系统代理失败：' + String(e && e.message || e))
    return
  }
  // 内核在 core.ts 里 2 秒后自动重连；这里等它真的起来再把代理开回去
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 1000))
    if (quitting) return
    if (!coreState.running) continue
    try {
      // 等待期间用户可能切到 v2rayN 等其他代理：不抢，保持系统代理指向对方
      const foreign = await detectForeignProxy(proxyPort())
      if (foreign) {
        coreState.logs.push('[sysproxy] 内核重启后发现其他代理已接管（' + foreign.server + ':' + foreign.port + '），不再恢复系统代理')
        const cur = loadSettings(); cur.sysProxyOn = false; saveSettings(cur); clearSnapshot()
        if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', false)
        return
      }
      assertCoreReady(); await applyProxyAll(proxyPort())
      coreState.logs.push('[sysproxy] 内核已重启，系统代理已恢复')
    } catch (e: any) {
      coreState.logs.push('[sysproxy] 内核重启后恢复系统代理失败：' + String(e && e.message || e))
    }
    return
  }
  coreState.logs.push('[sysproxy] 内核未在 40 秒内恢复，系统代理保持关闭')
  try {
    const cur = loadSettings()
    if (cur.sysProxyOn) {
      cur.sysProxyOn = false; saveSettings(cur); clearSnapshot()
      if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', false)
    }
  } catch { /* ignore */ }
}
setCoreCrashHook(() => { void handleCoreCrash() })
let quitting = false
let relaunchTarget = ''
let autoUpdateTimer: any = null
let autoUpdateKick: any = null
let autoUpdateBusy = false
// 核心生命周期占用计数：等待管理员授权/重启内核期间，看门狗与其他自动拉起不得介入，避免重复弹窗
let coreBusy = 0
let tunToggleBusy = false
async function withCoreBusy<T>(fn: () => Promise<T>): Promise<T> {
  coreBusy++
  try { return await fn() } finally { coreBusy = Math.max(0, coreBusy - 1) }
}
async function withTunLock<T>(fn: () => Promise<T>): Promise<T> {
  if (tunToggleBusy) throw new Error('TUN 模式正在切换中，请稍候')
  tunToggleBusy = true
  try { return await fn() } finally { tunToggleBusy = false }
}

// ---- 脚本扩展运行时：cron 定时调度 + event 事件触发 ----
const cronTimers = new Map<string, NodeJS.Timeout>()
let cronState: any[] = []
function scriptStore() { return makePersistentStore(path.join(app.getPath('userData'), 'script-store.json')) }

function emitEventScripts(event: string, payload: Record<string, any> = {}): any[] {
  const out: any[] = []
  const scripts = (loadSettings().scripts || []).filter((s: any) => s.enabled && s.type === 'event')
  for (const sc of scripts) {
    if (sc.pattern) {
      let hit = false
      try { hit = new RegExp(sc.pattern).test(event) } catch { hit = event.includes(sc.pattern) }
      if (!hit) continue
    }
    try {
      const r = runEventScript(sc, event, payload, { store: scriptStore(), onNotify: (t, sub) => notify(t, sub, !!loadSettings().notify) })
      out.push({ id: sc.id, name: sc.name, ok: r.ok, output: r.output, error: r.error })
      console.log('[event] ' + sc.name + ' ' + event + ' ok=' + r.ok + (r.error ? ' err=' + r.error : ''))
    } catch (e: any) { out.push({ id: sc.id, name: sc.name, ok: false, error: String(e && e.message || e) }) }
  }
  return out
}

function syncCronScheduler(): void {
  for (const t of cronTimers.values()) clearTimeout(t)
  cronTimers.clear()
  const state: any[] = []
  for (const sc of (loadSettings().scripts || [])) {
    if (!sc.enabled || sc.type !== 'cron') continue
    const expr = String(sc.cron || '*/5 * * * *').trim()
    const delay = nextCronDelay(expr, new Date())
    if (delay < 0) { state.push({ id: sc.id, name: sc.name, cron: expr, error: 'cron 表达式无效' }); continue }
    state.push({ id: sc.id, name: sc.name, cron: expr, nextAt: new Date(Date.now() + delay).toISOString() })
    const arm = () => {
      const d = nextCronDelay(expr, new Date())
      if (d < 0) return
      const timer = setTimeout(() => {
        try {
          const r = runScript(sc.code, { $environment: { system: 'macOS', language: 'zh-CN' } }, { store: scriptStore(), onNotify: (t, sub) => notify(t, sub, !!loadSettings().notify) })
          console.log('[cron] ' + sc.name + ' ok=' + r.ok + (r.error ? ' err=' + r.error : ''))
        } catch (e) { console.error('[cron]', e) }
        if (cronTimers.get(sc.id) === timer) arm()
      }, d)
      cronTimers.set(sc.id, timer)
    }
    arm()
  }
  cronState = state
}

function createWindow(): void {
  // 取屏幕可用区（拿不到就退回 iPhone 18 逻辑尺寸，渲染层会再等比缩放）
  let workArea = { width: 1440, height: 900 }
  try { workArea = screen.getPrimaryDisplay().workAreaSize } catch { /* 用默认值 */ }
  let startWide = false
  try { startWide = !!(loadSettings() as any).wideLayout } catch { /* 读不到设置按窄窗启动 */ }
  win = new BrowserWindow({
    // iPhone 18 逻辑尺寸 402×874 + 机身边框 11×2 = 424×896；
    // 开启宽屏布局时放宽到 960，屏幕装不下时按可用高度收敛，机身在窗口内等比缩放（见 App.vue 的 --fit）
    width: startWide ? Math.min(960, Math.max(480, workArea.width - 40)) : Math.min(424, Math.max(360, workArea.width - 80)),
    height: Math.min(896, Math.max(560, workArea.height - 40)),
    minWidth: 360,
    minHeight: 520,
    resizable: true,
    maximizable: false,
    title: '梦火箭',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 8 },
    transparent: false,
    backgroundColor: '#F7F7F8',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
      // 后台时降频渲染，省 CPU
      backgroundThrottling: true,
      // 不需要离屏渲染
      offscreen: false
    },
    // 隐藏时立刻释放图层内存
    paintWhenInitiallyHidden: false,
    // 减少 GPU 内存占用
    useContentSize: true
  })
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) win.loadURL(devUrl)
  else win.loadFile(path.join(__dirname, '../renderer/index.html'))
  win.on('closed', () => { win = null })
  win.on('close', (e) => {
    // 关闭主窗口即退出应用：内核、TUN、系统代理一并清理，不在后台偷偷常驻
    if (!quitting) {
      e.preventDefault()
      // 先收起窗口给出「已关闭」的即时反馈，随后由 before-quit 还原网络并退出进程
      try { win?.hide() } catch { /* ignore */ }
      app.quit()
    }
  })
}

// ---- 场景（手册 §376 / §346）：按当前网络连接类型自动切换路由模式 / 节点或分组 / 配置文件 ----
let netCtx: NetContext = emptyNetContext()
let netSceneSig = ''
let netSceneTimer: any = null

function detectNetContextNow(): NetContext {
  return readNetworkContext((cmd, args) => execFileSync(cmd, args, { encoding: 'utf-8', timeout: 3000 }) as unknown as string)
}

/** 场景指定了配置文件时切换到该配置（与「配置 > 使用配置」同一路径：写设置 + 重建 + 重启内核） */
async function applyProfileForScene(id: string): Promise<boolean> {
  try {
    const file = path.join(app.getPath('userData'), 'profiles.json')
    const st = loadProfileStore(file, fs)
    if (!st.profiles.some((p: any) => p.id === id)) return false
    const conf = mergeProfileConfs(st, id)
    const next = applyConfToSettings(loadSettings(), conf)
    saveSettings(next)
    st.activeId = id
    saveProfileStore(file, fs, st)
    await rebuildAndRestart()
    return true
  } catch (e: any) {
    coreState.logs.push('[scene] 切换配置文件失败：' + String(e && e.message || e))
    return false
  }
}

/** 把命中场景应用到内核：PATCH mode +（可选）把 PROXY 组切到指定节点/分组 */
async function applyNetScene(scene: NetScene | null): Promise<void> {
  const s = loadSettings()
  if (s.mode !== 'scene') return
  if (scene && scene.profileId) await applyProfileForScene(scene.profileId)
  const plan = sceneApplyPlan(scene)
  try { await apiRequest('PATCH', '/configs', { mode: plan.mode }) } catch { /* 内核没启动：下次启动会读 config.yaml 里已解析的 mode */ }
  if (plan.select) {
    try {
      await apiRequest('PUT', '/proxies/' + encodeURIComponent(plan.select.group), { name: plan.select.name })
      void syncProxiesAfterSwitch(true, 'scene', plan.select.group, plan.select.name)
    } catch { /* 节点/分组不存在时保持原选择 */ }
  }
  refreshTrayMenu(() => win)
  if (win && !win.isDestroyed()) {
    win.webContents.send('evt:net-scene', { sceneId: scene ? scene.id : '', name: scene ? scene.name : '', mode: plan.mode })
  }
}

/** 重新识别当前网络并（scene 模式下）按需应用命中场景；网络/场景都没变时不重复下发 */
async function refreshNetScene(apply: boolean): Promise<{ ctx: NetContext; scene: NetScene | null; effectiveMode: string }> {
  const s = loadSettings()
  netCtx = detectNetContextNow()
  const scene = matchNetScene(s.netScenes, netCtx)
  const effectiveMode = effectiveRouteMode(s.mode, s.netScenes, netCtx)
  if (!apply || s.mode !== 'scene') { netSceneSig = ''; return { ctx: netCtx, scene, effectiveMode } }
  const sig = [scene ? scene.id : '', effectiveMode, (scene && scene.targetType) || '', (scene && scene.targetName) || '', (scene && scene.profileId) || ''].join('|')
  if (sig !== netSceneSig) {
    netSceneSig = sig
    await applyNetScene(scene)
  }
  return { ctx: netCtx, scene, effectiveMode }
}

/** 场景监测：每 10 秒识别一次当前网络（Wi-Fi 切换 / 断开），命中变化时自动应用 */
function startNetSceneWatcher(): void {
  if (netSceneTimer) clearInterval(netSceneTimer)
  netSceneTimer = setInterval(() => { void refreshNetScene(true).catch(() => {}) }, 10000)
}

function writeConfig(): number {
  // mode='scene' 时按当前网络命中场景解析成 rule/global/direct（mihomo 只认这三种）
  const settings = withSceneMode(loadSettings(), netCtx)
  setControllerPort(Number(settings.controllerPort) || 9090)
  setMixedPort(Number(settings.mixedPort) || 7897)
  const subs = loadSubs()
  const { config, proxyCount } = rebuildAll(subs, settings)
  fs.mkdirSync(path.dirname(configPath()), { recursive: true })
  // 原子写 + 备份：config.yaml 写坏一半 = 内核起不来 = 系统代理指着死端口 = 整机断网
  writeWithBackup(configPath(), config)
  // 同步 MITM 等效规则（USER-AGENT / URL-REGEX / REJECT-IMG 等，mihomo 不支持的类型）
  syncMitmRules(settings)
  // 模块 6 段落接线：[URL/Header/Body Rewrite]、[Map Local]、[Script]、[Host]、证书模块
  setRewriteConfig(buildEffectiveRewrites(settings))
  setScripts(buildEffectiveScripts(settings) as any)
  syncModuleCA(settings)
  return proxyCount
}

/** 重写配置归一化：settings.rewrites 被写成数组或残缺对象时也返回完整 4 类结构（否则重写页读 .length 崩溃白屏） */
function normalizeRewrites(rw: any): { urlRewrites: any[]; headerRewrites: any[]; bodyRewrites: any[]; mapLocals: any[] } {
  return {
    urlRewrites: Array.isArray(rw?.urlRewrites) ? rw.urlRewrites : [],
    headerRewrites: Array.isArray(rw?.headerRewrites) ? rw.headerRewrites : [],
    bodyRewrites: Array.isArray(rw?.bodyRewrites) ? rw.bodyRewrites : [],
    mapLocals: Array.isArray(rw?.mapLocals) ? rw.mapLocals : []
  }
}

/** 生效重写配置 = 启用模块的 4 类重写（高优先）+ 用户自建重写 */
function buildEffectiveRewrites(settings: any): any {
  const base = normalizeRewrites(settings.rewrites)
  const mod = parseModuleRewrites(moduleRewriteLines(Array.isArray(settings.modules) ? settings.modules : []))
  return {
    urlRewrites: [...mod.urlRewrites, ...((base && base.urlRewrites) || [])],
    headerRewrites: [...mod.headerRewrites, ...((base && base.headerRewrites) || [])],
    bodyRewrites: [...mod.bodyRewrites, ...((base && base.bodyRewrites) || [])],
    mapLocals: [...mod.mapLocals, ...((base && base.mapLocals) || [])]
  }
}

/** 模块脚本缓存（远程 script-path 下载内容；本地路径直接读文件） */
function scriptCachePath(): string { return path.join(app.getPath('userData'), 'module-script-cache.json') }
function loadScriptCache(): Record<string, string> {
  try { return JSON.parse(fs.readFileSync(scriptCachePath(), 'utf-8')) || {} } catch { return {} }
}
function saveScriptCache(cache: Record<string, string>): void {
  try { fs.mkdirSync(path.dirname(scriptCachePath()), { recursive: true }); fs.writeFileSync(scriptCachePath(), JSON.stringify(cache)) } catch { /* ignore */ }
}
function resolveModuleScriptCode(scriptPath: string, cache: Record<string, string>): string {
  const sp = String(scriptPath || '').trim()
  if (!sp) return ''
  if (/^https?:\/\//i.test(sp)) return cache[sp] || ''
  if (cache[sp]) return cache[sp]
  const local = sp.replace(/^file:\/\//i, '')
  try {
    if (local && fs.existsSync(local) && fs.statSync(local).isFile()) return fs.readFileSync(local, 'utf-8')
  } catch { /* ignore */ }
  try {
    const p2 = path.join(app.getPath('userData'), 'module-scripts', path.basename(local))
    if (fs.existsSync(p2)) return fs.readFileSync(p2, 'utf-8')
  } catch { /* ignore */ }
  return ''
}

/** 生效脚本 = 用户脚本 + 启用模块 [Script]（代码取本地文件或缓存） */
function buildEffectiveScripts(settings: any): any[] {
  const base = Array.isArray(settings.scripts) ? settings.scripts : []
  const cache = loadScriptCache()
  const mods = Array.isArray(settings.modules) ? settings.modules : []
  const out: any[] = []
  for (const e of moduleScriptEntries(mods)) {
    const code = resolveModuleScriptCode(e.scriptPath, cache)
    if (!code) continue
    out.push({
      id: 'mod-' + e.moduleId + '-' + e.index,
      name: e.spec.name || 'module-script.js',
      type: e.spec.type || 'http-request',
      engine: e.spec.engine || 'auto',
      pattern: e.spec.pattern || '',
      code,
      enabled: true
    })
  }
  return [...base, ...out]
}

/** 下载/读取模块引用的远程脚本并写入缓存 */
async function materializeModuleScripts(mods: any[]): Promise<void> {
  const cache = loadScriptCache()
  let changed = false
  for (const e of moduleScriptEntries(Array.isArray(mods) ? mods : [])) {
    const sp = e.scriptPath
    if (!/^https?:\/\//i.test(sp)) continue
    try {
      const text = await fetchUrl(sp)
      if (text) { cache[sp] = text; changed = true }
    } catch (err) { console.error('[module] 脚本下载失败 ' + sp + ': ' + err) }
  }
  if (changed) saveScriptCache(cache)
}

/** 同步模块证书（ca-p12/ca-passphrase）：启用则替换 MITM 根 CA，否则回退自签 CA */
function syncModuleCA(settings: any): void {
  const conf = moduleCAConfig(Array.isArray(settings.modules) ? settings.modules : [])
  if (!conf) { clearModuleCA(); return }
  try { setModuleCAFromP12(app.getPath('userData'), conf.caP12, conf.caPassphrase) }
  catch (e) { console.error('[module] 证书模块加载失败，回退自签 CA：', e); clearModuleCA() }
}

/** 用户自定义规则 + 模块规则里的非原生规则 → 喂给 MITM 层执行 */
function syncMitmRules(settings: any): number {
  const modRules = moduleRules(Array.isArray(settings.modules) ? settings.modules : [])
  const userRules = Array.isArray(settings.customRules) ? settings.customRules.filter(Boolean) : []
  const { mitm } = resolveMitmRules(modRules, userRules)
  setMitmRules(mitm)
  return mitm.length
}

/**
 * 保存前预校验（§1 硬纪律：解析 mihomo -t 输出文本，而不是只看退出码）：
 *   1. 规则结构 / 类型校验：非法规则明确报错，不落库
 *   2. 用候选设置构建完整配置，跑 mihomo -t，文本里没有 "test is successful" 即失败
 * 返回 null 表示通过，否则返回错误文本
 */
function prevalidateSettings(next: any): string | null {
  const modRules = moduleRules(Array.isArray(next.modules) ? next.modules : [])
  const userRules = Array.isArray(next.customRules) ? next.customRules.filter(Boolean) : []
  const split = splitRulesForMihomo([...modRules, ...userRules])
  if (split.invalid.length) {
    const first = split.invalid[0]
    return `规则「${first.line}」无效：${first.reason}`
  }
  let config = ''
  try { config = rebuildAll(loadSubs(), next).config } catch (e: any) { return '配置构建失败：' + String(e && e.message || e) }
  return validateConfigText(config)
}

async function applyConfigHot(): Promise<number> {
  const p = configPath()
  let old = ''
  try { old = fs.readFileSync(p, 'utf-8') } catch { /* 首次无旧配置 */ }
  const count = writeConfig()
  // 内核没跑：只能启动（TUN 开启前先过安全护栏，被外部接管则回退普通模式）
  if (!coreState.running) {
    await startCoreBySettings()
    setDnsLogConfig(!!loadSettings().dnsLog, loadSettings().dns?.nameserver || [])
    startStreams()
    refreshTrayMenu(() => win)
    return count
  }
  // 内核在跑：热重载配置，进程不重启 → 不需要管理员授权，不影响现有连接
  try {
    await reloadConfig()
  } catch (e: any) {
    // 回滚：写回旧配置并重新热载，保证内核仍可用
    try {
      fs.writeFileSync(p, old)
      await reloadConfig()
    } catch { /* 回滚尽力而为 */ }
    throw new Error('配置热重载失败，已回滚到上一版本：' + (e.message || e))
  }
  refreshTrayMenu(() => win)
  return count
}
/** 同步托盘状态：内核在跑且有节点 → 托盘 LOGO 变红；否则恢复原色。连接/断开后立即调用，另有 8s 轮询兜底。 */
async function syncTrayState(): Promise<void> {
  try {
    const r = await apiGet('/proxies/PROXY')
    if (r && r.all) {
      setTrayProxies({ name: 'PROXY', now: r.now || '', type: r.type || '', members: r.all || [] })
    } else {
      setTrayProxies(null)
    }
    setTrayState({
      running: coreState.running,
      hasNode: !!(r && r.all && r.all.length),
      up: trafficState.up || 0,
      down: trafficState.down || 0,
      tun: !!loadSettings().tun?.enable
    })
  } catch {
    setTrayProxies(null)
    setTrayState({
      running: coreState.running,
      hasNode: false,
      up: 0,
      down: 0,
      tun: !!loadSettings().tun?.enable
    })
  }
}

/** 节点/策略组切换后：刷新托盘快照与菜单，必要时通知渲染层重新拉取代理列表（打通状态栏与主窗口） */
async function syncProxiesAfterSwitch(broadcast: boolean, reason = '', group = '', name = ''): Promise<void> {
  try { await syncTrayState() } catch { /* 托盘同步失败不影响本次切换结果 */ }
  refreshTrayMenu(() => win)
  if (broadcast && win && !win.isDestroyed()) {
    win.webContents.send('evt:proxies-changed', { reason, group, name })
  }
}

async function rebuildAndRestart(): Promise<number> {
  return withCoreBusy(async () => {
  const count = writeConfig()
  applyEffectiveMitmHostnames()
  const settings = loadSettings()
  if (settings.tun?.enable) {
    const wasElevated = isElevatedRunning()
    // TUN 与系统代理互斥：TUN 接管系统全部流量，旧系统代理必须先还原，避免双接管冲突报错
    if (settings.sysProxyOn) {
      try { await restoreSystemProxy() } catch (e: any) {
        const msg = '无法还原原有系统代理，已取消应用配置：' + String((e && e.message) || e)
        coreState.lastError = msg
        throw new Error(msg)
      }
      settings.sysProxyOn = false
      saveSettings(settings)
      if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', false)
    }
    await stopCoreElevated({ allowPrompt: false, waitMs: 2500 })
    await stopCore()
    // 内部重启既有 TUN（例如切换栈）：这是自己的 TUN，不再当作外部接管拦截
    await startCoreElevated({ skipGuard: wasElevated })
  } else {
    await stopCoreElevated({ allowPrompt: false, waitMs: 2500 })
    await stopCore()
    await startCore()
  }
  setDnsLogConfig(!!loadSettings().dnsLog, loadSettings().dns?.nameserver || [])
  startStreams()
  // 重启后按当前模式恢复自动接管（例如关闭 TUN 后自动回到系统代理，不用用户再点一次）
  if (!loadSettings().tun?.enable) await ensureAutoSystemProxy()
  refreshTrayMenu(() => win)
  void syncTrayState()
  return count
  })
}

/**
 * 系统代理端口：**固定走 mixed 口**。
 * 旧实现 MITM 开启时返回 MITM 端口(7898)，会让所有 HTTPS 走解密层；
 * 未安装/不信任 CA 时浏览器直接报证书错误（实测踩坑）。MITM 只对白名单主机生效，不该占系统代理。
 */
function proxyPort(): number {
  const s = loadSettings()
  return s.mixedPort || 7897
}

let autoProxyInFlight: Promise<boolean> | null = null
let autoProxyWarned = ''

/** 把当前系统代理状态记为原始基线；残留的本应用条目会归一化为「关闭+空白」，不把自己的代理当成用户原设置 */
async function captureBaselineSnapshot(prefetched?: Awaited<ReturnType<typeof snapshotServices>>): Promise<void> {
  if (loadSnapshot()) return
  const snap = prefetched || (await snapshotServices())
  saveSnapshot(normalizeBaselineSnapshot(snap, proxyPort()))
}

/** 还原本应用改过的系统代理：不覆盖其他程序当前启用的代理，同时清掉本应用遗留字段 */
async function restoreSystemProxy(opts?: { keepSnapshot?: boolean }): Promise<void> {
  await restoreServices(undefined, { ourPort: proxyPort(), keepSnapshot: !!opts?.keepSnapshot })
}

/** 手动或自动开启系统代理：先过护栏、拍基线，再应用到全部网络服务；失败回滚不留半套代理 */
async function enableSystemProxyNow(opts?: { skipTunCheck?: boolean }): Promise<string[]> {
  const s = loadSettings()
  if (s.tun?.enable) throw new Error('TUN 模式已接管系统全部流量，无需再开启系统代理；请先关闭 TUN 模式')
  const port = proxyPort()
  // 安全护栏：别的代理软件（v2rayN 等）已在用系统代理或 TUN 时硬拒绝接管；内核必须已就绪
  if (!opts?.skipTunCheck) {
    const occ = await readTunOccupancy()
    if (occ.routes.length > 0 || occ.dnsHijacked) {
      throw new Error('检测到其他 TUN/VPN 正在接管系统网络，已拒绝修改系统代理（避免叠加冲突）')
    }
  }
  // 一次读取同时用于「外来代理护栏」和「基线快照」，避免开启系统代理前重复扫描三遍网络服务
  const currentSnap = await snapshotServices()
  const foreign = detectForeignProxyIn(currentSnap, port)
  assertProxySafe({ coreRunning: coreState.running, foreign })
  await captureBaselineSnapshot(currentSnap)
  let done: string[] = []
  try {
    done = await applyProxyAll(port)
    if (!done.length) throw new Error('未找到可用的网络服务，无法配置系统代理')
  } catch (e) {
    try { await restoreSystemProxy() } catch { /* 回滚失败保留快照，下次启动对账 */ }
    throw e
  }
  const cur = loadSettings()
  cur.sysProxyOn = true
  cur.sysProxyMode = 'auto'
  saveSettings(cur)
  refreshTrayMenu(() => win)
  void syncTrayState()
  if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', true)
  return done
}

/** 启动对账：上次异常退出遗留的系统代理/快照先恢复，避免启动瞬间指向死端口或覆盖其他代理 */
async function reconcileStaleProxyOnStartup(): Promise<void> {
  const s = loadSettings()
  const needRestore = !!s.sysProxyOn || !!loadSnapshot()
  // 正常启动没有遗留时不做全量扫描，内核立即启动；只有上次留下开启标记/快照才需要先对账
  if (!needRestore) return
  try {
    await restoreSystemProxy()
    if (s.sysProxyOn) {
      const cur = loadSettings(); cur.sysProxyOn = false; saveSettings(cur)
      coreState.logs.push('[sysproxy] 启动对账：已还原上次异常退出遗留的系统代理')
      if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', false)
    }
  } catch (e: any) {
    coreState.logs.push('[sysproxy] 启动对账还原系统代理失败：' + String((e && e.message) || e))
  }
  if (needRestore) refreshTrayMenu(() => win)
}

/** 自动模式：内核就绪后自动接管系统代理，让应用启动即可用；其他代理占用时不抢、不乱改 */
async function ensureAutoSystemProxy(): Promise<boolean> {
  if (autoProxyInFlight) return autoProxyInFlight
  autoProxyInFlight = doEnsureAutoSystemProxy().finally(() => { autoProxyInFlight = null })
  return autoProxyInFlight
}

async function doEnsureAutoSystemProxy(): Promise<boolean> {
  const s = loadSettings()
  const port = proxyPort()
  if (s.tun?.enable) return false
  if ((s.sysProxyMode || 'auto') !== 'auto') return false
  if (!coreState.running) return false
  if (s.sysProxyOn) {
    // 兼容旧状态：已标记开启但缺快照时补拍一份归一化基线，退出时仍能精确还原
    if (!loadSnapshot()) {
      try { saveSnapshot(normalizeBaselineSnapshot(await snapshotServices(), port)) } catch { /* ignore */ }
    }
    return true
  }
  try {
    // 等自己的 TUN 关闭/遗留路由收尾（最多约 1.2s）；若是其他 VPN/TUN 接管则拒绝接管
    for (let i = 0; i < 8; i++) {
      const occ = await readTunOccupancy()
      if (!occ.routes.length && !occ.dnsHijacked) break
      if (i === 7) throw new Error('检测到其他 TUN/VPN 正在接管系统网络，未自动修改系统代理（避免叠加冲突）')
      await new Promise((r) => setTimeout(r, 150))
    }
    await enableSystemProxyNow({ skipTunCheck: true })
    autoProxyWarned = ''
    coreState.logs.push('[sysproxy] 已自动配置系统代理 127.0.0.1:' + port)
    return true
  } catch (e: any) {
    const msg = String((e && e.message) || e)
    coreState.logs.push('[sysproxy] 自动配置系统代理未执行：' + msg)
    if (autoProxyWarned !== msg) {
      autoProxyWarned = msg
      try { notify('未自动配置系统代理', msg, !!loadSettings().notify) } catch { /* ignore */ }
    }
    return false
  }
}

/** 把「配置里的 MITM 主机名 + 启用模块的 hostname（%APPEND%/覆盖）」合并后喂给 MITM 白名单 */
function applyEffectiveMitmHostnames(): string[] {
  const s = loadSettings()
  const eff = effectiveMitmHostnames(s.modules || [], s.mitm?.hostnames || [])
  setHostnames(eff)
  return eff
}

function ensureConfig(): void {
  // 启动时总是从当前订阅+设置重建配置，避免残留旧节点/旧设置
  writeConfig()
}


/** 从当前配置里取节点对应的服务器地址（ICMP 测速需要真实 host） */
let proxyServerCache: { at: number; map: Map<string, string> } | null = null
function proxyServerOf(name: string): string {
  const now = Date.now()
  if (!proxyServerCache || now - proxyServerCache.at > 5000) {
    const map = new Map<string, string>()
    try {
      const text = fs.readFileSync(configPath(), 'utf-8')
      const doc = yaml.load(text) as any
      for (const p of (doc && doc.proxies) || []) {
        if (p && p.name && p.server) map.set(String(p.name), String(p.server))
      }
    } catch { /* 配置读不到就退化为无 ICMP 能力 */ }
    proxyServerCache = { at: now, map }
  }
  return proxyServerCache.map.get(name) || ''
}

/**
 * ICMP 延迟：用系统 ping 直连测服务器（不经过代理，测的是真实链路 RTT）。
 * 墙外服务器常常屏蔽 ICMP，此时返回 null，由界面显示超时——与原版行为一致。
 */
function icmpDelay(name: string, timeoutMs = 3000): Promise<{ delay: number } | null> {
  const host = proxyServerOf(name)
  if (!host) return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      execFile('/sbin/ping', ['-c', '1', '-W', String(Math.max(1, Math.ceil(timeoutMs / 1000))), host],
        { timeout: timeoutMs + 800, windowsHide: true },
        (_err, stdout) => {
          const m = String(stdout || '').match(/time=([\d.]+)\s*ms/)
          if (m) resolve({ delay: Math.round(parseFloat(m[1])) })
          else resolve(null)
        })
    } catch { resolve(null) }
  })
}
/**
 * 统一的「连接 / 断开」事实源：
 * 菜单栏开关、渲染层开关、快捷键、崩溃恢复全部走这里，避免三处逻辑分叉。
 * 连接 = 内核在跑 + 系统代理指向本机端口；断开 = 还原系统代理 + 停内核。
 */
/**
 * 统一的「安全设代理」入口：先过护栏再真正改系统。
 * 任何绕过这里直接调 applyProxyAll 的路径都是隐患。
 */
async function safeApplyProxy(port: number): Promise<void> {
  const foreign = await detectForeignProxy(port)
  assertProxySafe({ coreRunning: coreState.running, foreign })
  await applyProxyAll(port)
}

/** 只要求内核就绪（用于代理指向自己已设端口的切换场景，如 MITM 端口切换） */
function assertCoreReady(): void {
  if (!coreState.running) {
    throw new Error('内核尚未就绪，已拒绝修改系统代理（否则浏览器会断网）')
  }
}
/** 按设置启动内核：开启 TUN 前先过安全护栏；系统网络已被其他代理接管时拒绝 TUN 并回退普通模式，绝不叠加 TUN */
async function startCoreBySettings(): Promise<void> {
  return withCoreBusy(async () => {
  const s = loadSettings()
  if (s.tun?.enable) {
    // 老版本可能留下 tun.enable 与 sysProxyOn 同时为 true：启动 TUN 前先还原系统代理
    if (s.sysProxyOn) {
      try { await restoreServices() } catch (e: any) {
        // 还原失败时不丢失 sysProxyOn 跟踪，也不叠加 TUN；回退普通模式，系统代理仍指向本机混合端口
        const msg = '无法还原原有系统代理，已取消开启 TUN：' + String((e && e.message) || e)
        s.tun = { ...s.tun, enable: false }
        saveSettings(s)
        coreState.lastError = msg
        try { writeConfig() } catch { /* 回退普通模式优先 */ }
        try { notify('已拒绝开启 TUN', msg, true) } catch { /* 通知失败不影响回退 */ }
        await startCore()
        return
      }
      s.sysProxyOn = false
      saveSettings(s)
      if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', false)
    }
    try {
      await assertTunSafe()
    } catch (e: any) {
      const msg = String((e && e.message) || e)
      s.tun = { ...s.tun, enable: false }
      saveSettings(s)
      coreState.lastError = msg
      try { writeConfig() } catch { /* 回退普通模式优先 */ }
      try { notify('已拒绝开启 TUN', msg, true) } catch { /* 通知失败不影响回退 */ }
      await startCore()
      return
    }
    await startCoreElevated()
  } else {
    await startCore()
  }
  })
}

async function startKernel(): Promise<void> {
  return withCoreBusy(async () => {
  await startCoreBySettings()
  setDnsLogConfig(!!loadSettings().dnsLog, loadSettings().dns?.nameserver || [])
  startStreams()
  // 网络自愈看门狗：内核崩了自动拉起、节点挂了自动切最快活节点、全挂了还原代理保命
  startAppHealthGuard()
  // 启动即可用：自动模式下内核就绪即接管系统代理（有其他代理占用时不抢）
  await ensureAutoSystemProxy()
  refreshTrayMenu(() => win)
  void syncTrayState()
  if (win && !win.isDestroyed()) win.webContents.send('evt:core-running', true)
  })
}

async function stopKernel(): Promise<void> {
  return withCoreBusy(async () => {
  // 用户主动断开时必须停掉看门狗，否则 30 秒后它会把内核重新拉起来
  stopHealthGuard()
  // 断开时系统代理必须先还原，否则代理仍指向死端口导致整机断网
  try {
    const cur = loadSettings()
    if (cur.sysProxyOn || loadSnapshot()) {
      await restoreSystemProxy()
      const s = loadSettings()
      if (s.sysProxyOn) { s.sysProxyOn = false; saveSettings(s) }
      if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', false)
    }
  } catch { /* 还原失败也要把内核停掉，快照保留供下次重试 */ }
  // TUN 模式主程序以 root 运行内核：必须先走 stopCoreElevated（写 core.stop 免授权收尾），再 stopCore
  try { await stopCoreElevated({ allowPrompt: false, waitMs: 2500 }) } catch { /* ignore */ }
  await stopCore()
  try { stopMitm() } catch { /* ignore */ }
  stopStreams()
  refreshTrayMenu(() => win)
  void syncTrayState()
  if (win && !win.isDestroyed()) win.webContents.send('evt:core-running', false)
  })
}

async function setCoreRunning(on: boolean): Promise<boolean> {
  try {
    if (on) {
      const s = loadSettings()
      if (!coreState.running) {
        await startCoreBySettings()
        setDnsLogConfig(!!s.dnsLog, s.dns?.nameserver || [])
        startStreams()
      }
      // TUN 模式已接管系统全部流量，不能再同时启用系统代理（会互相抢路由/报错）
      if (s.tun?.enable) {
        if (s.sysProxyOn) {
          await restoreSystemProxy()
          const cur = loadSettings(); cur.sysProxyOn = false; saveSettings(cur)
          if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', false)
        }
      } else {
        // 自动模式：安全护栏通过后接管系统代理；用户选了「不改变/清除」则保持不动
        await ensureAutoSystemProxy()
      }
    } else {
      if (loadSettings().sysProxyOn || loadSnapshot()) {
        await restoreSystemProxy()
        const s = loadSettings(); s.sysProxyOn = false; saveSettings(s)
        if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', false)
      }
      try { stopMitm() } catch { /* ignore */ }
      await stopCoreElevated({ allowPrompt: false, waitMs: 2500 })
      await stopCore()
      stopStreams()
    }
    return true
  } catch (e: any) {
    coreState.lastError = String((e && e.message) || e)
    return false
  } finally {
    refreshTrayMenu(() => win)
    void syncTrayState()
    if (win && !win.isDestroyed()) win.webContents.send('evt:core-running', coreState.running)
  }
}
// ---- URL Scheme / IPC 共用动作实现 ----

interface AddSubResult { ok: boolean; proxyCount: number; kind: 'subscription' | 'content'; name: string; updated: boolean }
interface SubUpdateFailure { id: string; name: string; error: string }

function safeSubName(s: any): string {
  const n = String((s && s.name) || '')
  if (/^https?:\/\//i.test(n)) { try { return new URL(n).hostname || '订阅' } catch { /* 保留原值 */ } }
  return n || '订阅'
}

/** 订阅入库（IPC sub:add 与 URL Scheme add/* 共用）：单一入口自动识别订阅 URL / 节点链接 / 配置内容 */
async function addSubscriptionPayload(payload: { name?: string; url?: string; content?: string }): Promise<AddSubResult> {
  const rawUrl = String(payload.url || '').trim()
  let rawContent = String(payload.content || '').trim()
  let sourceUrl = rawUrl
  let fetchNeeded = false
  if (rawUrl) {
    // 兼容旧调用：传 url 无内容 → 下载订阅；url 与 content 相同时同样按订阅下载
    if (!rawContent) fetchNeeded = true
    else if (rawContent === rawUrl) { rawContent = ''; fetchNeeded = true }
  } else if (rawContent) {
    const det = detectImportInput(rawContent)
    if (det.kind === 'url') {
      sourceUrl = det.value
      rawContent = ''
      fetchNeeded = true
    }
  } else {
    throw new Error('请粘贴订阅链接、节点链接或配置内容')
  }
  let content = rawContent
  let usage: Subscription['usage']
  if (fetchNeeded) {
    if (!/^https?:\/\//i.test(sourceUrl)) throw new Error('订阅链接必须以 http:// 或 https:// 开头')
    const fetched = await fetchUrlWithMeta(sourceUrl, loadSettings().subUserAgent)
    content = fetched.text
    usage = parseUserInfo(fetched.headers['subscription-userinfo']) || undefined
  }
  const bad = checkSubContent(content)
  if (bad) throw new Error(bad)
  let parsed: any
  try { parsed = parseSubscriptionText(content) } catch (e: any) {
    throw new Error('无法解析导入内容：' + (e.message || e))
  }
  if (!parsed.proxies.length) throw new Error('解析后没有可用节点，请检查链接或内容')
  const nodeCount = parsed.proxies.length
  const subs = loadSubs()
  const st = loadSettings()
  const existing = sourceUrl ? subs.find((s) => String(s.url || '').trim() === sourceUrl) : undefined
  const filteredCount = (s: any): number => { try { return applySubFilter(parsed.proxies, s.filter).length } catch { return nodeCount } }
  let finalName = ''
  if (existing && !st.overwriteExisting) {
    // 保留原内容：只更新节点数，不覆盖订阅内容
    existing.nodeCount = filteredCount(existing)
    finalName = safeSubName(existing)
  } else if (existing) {
    existing.content = content
    existing.nodeCount = filteredCount(existing)
    existing.updatedAt = new Date().toISOString()
    if (usage) existing.usage = usage
    if (payload.name && payload.name.trim()) existing.name = payload.name.trim()
    else if (/^https?:\/\//i.test(existing.name || '')) existing.name = safeSubName(existing)
    finalName = existing.name
  } else {
    // 订阅默认用域名作标题（与 Shadowrocket 一致），而不是整条 URL；本地节点用「本地节点」
    let fallbackName = '本地节点'
    if (sourceUrl) { try { fallbackName = new URL(sourceUrl).hostname || '远程订阅' } catch { fallbackName = '远程订阅' } }
    finalName = String(payload.name || '').trim() || fallbackName
    subs.push({
      id: 'sub-' + Date.now(),
      name: finalName,
      url: sourceUrl || undefined,
      content,
      nodeCount: filteredCount({ filter: '' }),
      updatedAt: new Date().toISOString(),
      ...(usage ? { usage } : {})
    })
  }
  saveSubContent(subs)
  const count = await applyConfigHot()
  return { ok: true, proxyCount: count, kind: sourceUrl && fetchNeeded ? 'subscription' : 'content', name: finalName, updated: !!existing }
}

/** 更新全部远程订阅（IPC sub:updateAll、托盘与 URL Scheme update-subs 共用）；单条失败不吞原因 */
async function updateAllSubscriptions(via: 'auto' | 'proxy' | 'direct' = 'auto'): Promise<{ ok: number; fail: number; failures: SubUpdateFailure[] }> {
  const subs = loadSubs()
  let ok = 0, fail = 0, changed = 0
  const failures: SubUpdateFailure[] = []
  const proxyUrl = 'http://127.0.0.1:' + proxyPort()
  const fetchByMode = async (url: string, ua: string): Promise<FetchResult> => {
    if (via === 'direct') return fetchUrlWithMeta(url, ua)
    if (via === 'proxy') {
      if (!coreState.running) throw new Error('内核未运行，请先连接后再通过代理更新订阅')
      return fetchUrlWithMeta(url, ua, { proxyUrl })
    }
    if (!coreState.running) return fetchUrlWithMeta(url, ua)
    try {
      return await fetchUrlWithMeta(url, ua, { proxyUrl })
    } catch (proxyErr: any) {
      try {
        return await fetchUrlWithMeta(url, ua)
      } catch (directErr: any) {
        throw new Error('代理更新失败（' + String((proxyErr && proxyErr.message) || proxyErr) + '）；直连也失败（' + String((directErr && directErr.message) || directErr) + '）')
      }
    }
  }
  const ua = loadSettings().subUserAgent
  for (const s of subs) {
    if (!s.url) continue
    try {
      const fetched = await fetchByMode(s.url, ua)
      const fresh = fetched.text
      const bad = checkSubContent(fresh)
      if (bad) throw new Error(bad)
      const parsed = parseSubscriptionText(fresh)
      const freshUsage = parseUserInfo(fetched.headers['subscription-userinfo'])
      if (freshUsage) s.usage = freshUsage
      s.content = fresh
      s.nodeCount = (() => { try { return applySubFilter(parsed.proxies, s.filter).length } catch { return parsed.proxies.length } })()
      s.updatedAt = new Date().toISOString()
      ok++
      changed++
    } catch (e: any) {
      fail++
      failures.push({ id: s.id, name: safeSubName(s), error: String((e && e.message) || e || '未知错误') })
    }
  }
  if (changed > 0) {
    saveSubContent(subs)
    await applyConfigHot()
  }
  return { ok, fail, failures }
}

/** 从远程地址安装模块并启用（URL Scheme install?module={url}） */
async function installModuleFromUrl(url: string): Promise<{ ok: boolean; message?: string }> {
  try {
    const content = await fetchUrl(url)
    const p = parseModule(content)
    const cur = loadSettings()
    const mods: any[] = Array.isArray(cur.modules) ? [...cur.modules] : []
    const existing = mods.find((m: any) => m && m.url === url)
    let name = p.name && p.name !== '未命名模块' ? p.name : '远程模块'
    if (existing) {
      existing.content = content
      existing.desc = p.desc || existing.desc || ''
      existing.enabled = true
      name = existing.name || name
    } else {
      mods.push({ id: 'md' + Date.now(), name, desc: p.desc || '', url, content, enabled: true, order: mods.length, args: {} })
    }
    // 与 IPC modules:set 同一套落盘流程：预校验 → 脚本预下载 → 保存 → 刷新生效白名单 → 热重载
    const s = { ...cur, modules: mods }
    const err = prevalidateSettings(s)
    if (err) throw new Error('模块规则校验失败：' + err)
    try { await materializeModuleScripts(s.modules) } catch (e) { console.error('[module] 脚本预下载失败:', e) }
    saveSettings(s)
    applyEffectiveMitmHostnames()
    await applyConfigHot()
    return { ok: true, message: '已安装模块：' + name }
  } catch (e: any) {
    return { ok: false, message: '模块安装失败：' + String((e && e.message) || e) }
  }
}

/** 从远程地址安装配置文件并启用（URL Scheme config/add/{url}） */
async function installConfigFromUrl(url: string): Promise<{ ok: boolean; message?: string }> {
  try {
    const file = path.join(app.getPath('userData'), 'profiles.json')
    const st = loadProfileStore(file, fs)
    const content = await fetchUrl(url, loadSettings().subUserAgent)
    const existing = st.profiles.find((p: any) => p.url === url)
    let p: any
    if (existing) {
      existing.content = content
      existing.updatedAt = new Date().toISOString()
      p = existing
    } else {
      p = createProfile(st.profiles, { content, url })
      st.profiles.push(p)
    }
    st.activeId = p.id
    saveProfileStore(file, fs, st)
    const conf = mergeProfileConfs(st, p.id)
    saveSettings(applyConfToSettings(loadSettings(), conf))
    await rebuildAndRestart()
    return { ok: true, message: '已安装并启用配置：' + p.name }
  } catch (e: any) {
    return { ok: false, message: '配置安装失败：' + String((e && e.message) || e) }
  }
}

/** 切换全局路由模式（IPC mode:set 与 URL Scheme route/{proxy|config|direct|scene} 共用） */
async function applyRouteMode(mode: string): Promise<{ ok: boolean; message: string }> {
  const s = loadSettings()
  // 只接受内核支持的模式 + scene（场景：按当前网络自动切换），避免脏值写进配置
  const m = mode === 'global' || mode === 'direct' || mode === 'scene' ? mode : 'rule'
  s.mode = m
  saveSettings(s)
  const label = ({ rule: '配置', global: '代理', direct: '直连', scene: '场景' } as any)[m] || m
  if (m === 'scene') {
    const r = await refreshNetScene(true)
    // 场景会自己 PATCH mode；兜底再同步一次（内核未启动时忽略）
    let note = ''
    try { await apiRequest('PATCH', '/configs', { mode: r.effectiveMode }) } catch { note = '（内核未运行，下次启动生效）' }
    refreshTrayMenu(() => win)
    try { notify('代理模式已切换', '场景：' + (r.scene ? r.scene.name : '默认（配置）'), !!s.notify) } catch { /* 通知失败不影响切换 */ }
    return { ok: true, message: '已切换出站模式：' + label + note }
  }
  netSceneSig = ''
  let note = ''
  try { await apiRequest('PATCH', '/configs', { mode: m }) } catch (e: any) {
    if (!coreState.running) note = '（内核未运行，下次启动生效）'
    else return { ok: false, message: '模式切换失败：' + String((e && e.message) || e) }
  }
  refreshTrayMenu(() => win)
  try { notify('代理模式已切换', label, !!s.notify) } catch { /* 通知失败不影响切换 */ }
  return { ok: true, message: '已切换出站模式：' + label + note }
}

/** 启动网络自愈看门狗（内核崩溃重启 / 慢或死节点自动切最快 / 全挂还原系统代理） */
function startAppHealthGuard(): void {
  startHealthGuard({
    isCoreRunning: () => coreState.running,
    isBusy: () => coreBusy > 0 || tunToggleBusy,
    restartCore: async () => {
      try {
        await startCoreBySettings()
        setDnsLogConfig(!!loadSettings().dnsLog, loadSettings().dns?.nameserver || [])
        startStreams()
      } catch (e: any) {
        coreState.logs.push('[guard] 内核重启异常：' + String((e && e.message) || e))
        throw e
      }
    },
    currentSelection: async () => {
      const r = await apiGet('/proxies')
      const g = r && r.proxies && r.proxies['PROXY']
      if (!g || !g.now) return null
      const isAuto = (t: any) => t === 'URLTest' || t === 'Fallback' || t === 'LoadBalance'
      if (isAuto(g.type)) return { group: 'PROXY', now: String(g.now), auto: true }
      const cur = String(g.now)
      const sub = r.proxies[cur]
      // 普通模式 PROXY 默认指向 AUTO 组：跟踪 AUTO 组里实际选中的节点
      if (sub && Array.isArray(sub.all) && isAuto(sub.type) && sub.now) {
        return { group: cur, now: String(sub.now), auto: true }
      }
      return { group: 'PROXY', now: cur, auto: false }
    },
    probeNode: async (name: string) => {
      const st = loadSettings()
      const u = st.delayTestUrl || 'https://www.gstatic.com/generate_204'
      const tmo = Math.max(1, Number(st.delayTestTimeout) || 5) * 1000
      try {
        const d = await apiGet('/proxies/' + encodeURIComponent(name) + '/delay?timeout=' + tmo + '&url=' + encodeURIComponent(u), Math.max(8000, tmo * 2))
        return d && typeof d.delay === 'number' ? d.delay : null
      } catch { return null }
    },
    selectMember: async (group: string, member: string) => {
      await apiRequest('PUT', '/proxies/' + encodeURIComponent(group), { name: member })
    },
    pickFastest: async (group: string) => {
      const st = loadSettings()
      const u = st.delayTestUrl || 'https://www.gstatic.com/generate_204'
      const tmo = Math.max(1, Number(st.delayTestTimeout) || 5) * 1000
      try {
        const res = await apiGet('/group/' + encodeURIComponent(group) + '/delay?timeout=' + tmo + '&url=' + encodeURIComponent(u), 120000)
        let best = '', bestDelay = Infinity
        for (const [name, d] of Object.entries(res || {})) {
          if (typeof d === 'number' && d > 0 && d < bestDelay) { best = name; bestDelay = d }
        }
        return best || null
      } catch { return null }
    },
    isProxyOn: () => !!loadSettings().sysProxyOn,
    restoreProxy: async () => { await restoreServices() },
    applyProxy: async () => { await safeApplyProxy(proxyPort()) },
    fallbackGroup: 'AUTO',
    intervalMs: 30000,
    failureThreshold: 2,
    log: (msg: string) => { coreState.logs.push(msg) }
  })
}

function registerIpc(): void {
  ipcMain.handle('core:status', () => ({
    ...coreState,
    logs: coreState.logs.slice(-200),
    bin: coreBin(),
    binExists: fs.existsSync(coreBin()),
    configPath: configPath()
  }))
  ipcMain.handle('core:restart', async () => {
    await rebuildAndRestart()
    return true
  })
  // 连接/断开：断开=停内核(流量直连)，连接=启内核
  // 与 v2rayN 一致：连接开关只启动/停止内核与本地代理端口，不改 macOS 系统代理；
  // 需要全局代理的用户由自己在「设置 > 系统代理」手动开关。
  ipcMain.handle('core:start', async () => {
    await startKernel()
    return true
  })
  ipcMain.handle('core:stop', async () => {
    await stopKernel()
    return true
  })

  // ---- HTTPS 解密（MITM） ----
  ipcMain.handle('mitm:status', () => {
    const s = loadSettings()
    const ca = ensureCA(app.getPath('userData'))
    return { enabled: !!s.mitm?.enable, running: mitmState.enabled, port: s.mitm?.port || 7898, hostnames: s.mitm?.hostnames || [], effectiveHostnames: effectiveMitmHostnames(s.modules || [], s.mitm?.hostnames || []), caPath: ca.caPath, caSource: caState.source, recordCount: mitmState.records.length, mitmRules: getMitmRules().map((r) => ({ kind: r.kind, matchType: r.matchType, pattern: r.pattern, policy: r.policy, source: r.source })) }
  })

  ipcMain.handle('mitm:start', async () => {
    const s = loadSettings()
    s.mitm = { ...(s.mitm || { enable: false, port: 7898, hostnames: [] }), enable: true }
    saveSettings(s)
    applyEffectiveMitmHostnames()
    try {
      await startMitm(app.getPath('userData'), s.mixedPort)
    } catch (e: any) {
      // 启动失败：回滚开关，避免 UI 显示「已开启」但实际没跑
      s.mitm.enable = false
      saveSettings(s)
      throw e
    }
    // 系统代理指向 MITM 端口
    if (s.sysProxyOn) { assertCoreReady(); await applyProxyAll(proxyPort()) }
    return { ok: true, port: s.mitm.port }
  })

  ipcMain.handle('mitm:stop', async () => {
    const s = loadSettings()
    if (s.mitm) s.mitm.enable = false
    saveSettings(s)
    stopMitm()
    if (s.sysProxyOn) { assertCoreReady(); await applyProxyAll(proxyPort()) }
    return { ok: true }
  })

  ipcMain.handle('mitm:setHostnames', async (_e, list: string[]) => {
    const s = loadSettings()
    s.mitm = { ...(s.mitm || { enable: false, port: 7898, hostnames: [] }), hostnames: Array.isArray(list) ? list : [] }
    saveSettings(s)
    applyEffectiveMitmHostnames()
    return { ok: true, count: s.mitm.hostnames.length }
  })

  ipcMain.handle('mitm:records', () => mitmState.records.map((r) => ({
    id: r.id, ts: r.ts, method: r.method, url: r.url, host: r.host, status: r.status,
    reqBytes: r.reqBytes, respBytes: r.respBytes, ms: r.ms,
    reqBody: r.reqBody.slice(0, 4000), respBody: r.respBody.slice(0, 4000),
    reqHeaders: r.reqHeaders, respHeaders: r.respHeaders
  })))

  ipcMain.handle('mitm:clear', () => { clearRecords(); return { ok: true } })

  ipcMain.handle('mitm:exportCA', async () => {
    const ca = ensureCA(app.getPath('userData'))
    const out = path.join(app.getPath('desktop'), 'xiaohuojian-mitm-ca.pem')
    fs.copyFileSync(ca.caPath, out)
    return { ok: true, path: out }
  })

  ipcMain.handle('mitm:installCA', async () => {
    const ca = ensureCA(app.getPath('userData'))
    // 把 CA 加进登录钥匙串并设为信任根（macOS 会弹一次系统授权）
    try {
      const { execFile } = require('node:child_process')
      await new Promise<void>((resolve, reject) => {
        execFile('/usr/bin/security', ['add-trusted-cert', '-d', '-r', 'trustRoot', '-k', process.env.HOME + '/Library/Keychains/login.keychain-db', ca.caPath], (err: any) => err ? reject(err) : resolve())
      })
      return { ok: true }
    } catch (e: any) { return { ok: false, message: String(e && e.message || e) } }
  })

  // ---- URL/头部/正文重写 + 本地映射 ----
  ipcMain.handle('rewrite:get', () => normalizeRewrites(loadSettings().rewrites))

  ipcMain.handle('rewrite:set', async (_e, cfg: any) => {
    const s = loadSettings()
    s.rewrites = normalizeRewrites(cfg)
    saveSettings(s)
    setRewriteConfig(buildEffectiveRewrites(s))
    return { ok: true }
  })

  // ---- Hosts 自定义解析 ----
  ipcMain.handle('hosts:get', () => {
    const s = loadSettings()
    const lines = Array.isArray(s.hosts) ? s.hosts : []
    return { lines, parsed: parseHosts(lines) }
  })

  ipcMain.handle('hosts:set', async (_e, lines: string[]) => {
    const s = loadSettings()
    s.hosts = Array.isArray(lines) ? lines.map(x => String(x)).filter(x => x.trim()) : []
    saveSettings(s)
    await applyConfigHot()
    const { hosts, skipped } = toMihomoHosts(parseHosts(s.hosts))
    return { ok: true, count: Object.keys(hosts).length, skipped }
  })

  // ---- 脚本引擎（Shadowrocket [Script]）----
  ipcMain.handle('scripts:list', () => loadSettings().scripts || [])

  ipcMain.handle('scripts:set', async (_e, list: any[]) => {
    const s = loadSettings()
    s.scripts = Array.isArray(list) ? list : []
    saveSettings(s)
    setScripts(buildEffectiveScripts(s) as any)
    syncCronScheduler()
    return { ok: true, count: s.scripts.length }
  })

  ipcMain.handle('scripts:types', () => ({ types: SCRIPT_TYPES, engines: SCRIPT_ENGINES }))
  ipcMain.handle('scripts:cronStatus', () => cronState)
  ipcMain.handle('scripts:emitEvent', async (_e, event: string, payload?: any) => {
    const results = emitEventScripts(String(event || 'test'), payload || {})
    return { ok: true, results }
  })

  ipcMain.handle('scripts:test', async (_e, code: string, context?: any) => {
    try { return runScript(String(code || ''), context || {}) }
    catch (e: any) { return { ok: false, error: String(e && e.message || e) } }
  })

  // ---- 模块 Module ----
  ipcMain.handle('modules:list', () => loadSettings().modules || [])

  ipcMain.handle('modules:set', async (_e, list: any[]) => {
    const cur = loadSettings()
    const s = { ...cur, modules: Array.isArray(list) ? list : [] }
    // 模块里的规则同样可能含 mihomo 不支持的类型（USER-AGENT 等）或非法规则，保存前预校验
    const err = prevalidateSettings(s)
    if (err) throw new Error('模块规则校验失败：' + err)
    // 先把模块引用的远程脚本下载到缓存，再落库并刷新 MITM 重写/脚本/证书
    try { await materializeModuleScripts(s.modules) } catch (e) { console.error('[module] 脚本预下载失败:', e) }
    saveSettings(s)
    // 模块的 [MITM] hostname 需并入 MITM 白名单（%APPEND% 追加 / 不带则覆盖）
    applyEffectiveMitmHostnames()
    await applyConfigHot()
    return { ok: true, count: s.modules.length }
  })

  ipcMain.handle('modules:parse', (_e, content: string, args?: Record<string, string>) => parseModule(String(content || ''), args || {}))

  ipcMain.handle('modules:download', async (_e, url: string) => {
    const u = String(url || '').trim()
    if (!/^https?:\/\//i.test(u)) return { ok: false, error: '请输入 http(s) 模块地址' }
    try {
      const content = await fetchUrl(u)
      const p = parseModule(content)
      return { ok: true, content, name: p.name, desc: p.desc }
    } catch (e: any) { return { ok: false, error: String(e && e.message || e) } }
  })

  ipcMain.handle('modules:merged', () => {
    const st = loadSettings()
    const ms = st.modules || []
    const lines = moduleRewriteLines(ms)
    const rw = parseModuleRewrites(lines)
    return {
      ...mergeModules(ms, st.mitm?.hostnames || []),
      rules: moduleRules(ms),
      mitmEnable: mergeModules(ms, st.mitm?.hostnames || []).mitmEnable,
      mitmEnabled: !!st.mitm?.enable,
      counts: {
        urlRewrites: rw.urlRewrites.length,
        headerRewrites: rw.headerRewrites.length,
        bodyRewrites: rw.bodyRewrites.length,
        mapLocals: rw.mapLocals.length,
        scripts: moduleScriptEntries(ms).length,
        hosts: moduleHosts(ms).length,
        caModule: !!moduleCAConfig(ms)
      }
    }
  })

  ipcMain.handle('notify:test', () => { notify('梦火箭通知测试', '通知开关工作正常', true); return true })
  ipcMain.handle('settings:get', () => loadSettings())
  ipcMain.handle('settings:set', async (_e, patch: any) => {
    const cur = loadSettings()
    const next = { ...cur, ...patch }
    if (patch.dns) next.dns = { ...cur.dns, ...patch.dns }
    if (patch.tun) next.tun = { ...cur.tun, ...patch.tun }
    if (patch.frontProxy) next.frontProxy = { ...cur.frontProxy, ...patch.frontProxy }
    saveSettings(next)
    if (patch.dns || patch.dnsLog !== undefined) setDnsLogConfig(!!next.dnsLog, next.dns?.nameserver || [])
    if (patch.mitm) applyEffectiveMitmHostnames()
    if (patch.autoUpdateMin !== undefined) startAutoUpdateTimer()
    return next
  })
  ipcMain.handle('settings:reset', async () => {
    saveSettings(JSON.parse(JSON.stringify(DEFAULTS)))
    await rebuildAndRestart()
    return true
  })
  ipcMain.handle('settings:apply', async () => {
    await rebuildAndRestart()
    return true
  })

  ipcMain.handle('sub:list', () => loadSubs().map((s) => {
    let name = s.name || ''
    // 旧数据里 name 可能直接存的是订阅 URL：展示时用域名（与小火箭一致），原值不改
    if (/^https?:\/\//i.test(name)) { try { name = new URL(name).hostname || name } catch { /* 保留原值 */ } }
    return { ...s, name }
  }))
  ipcMain.handle('sub:nodes', () => {
    const out: Record<string, any[]> = {}
    const seen = new Map<string, number>()
    for (const s of loadSubs()) {
      try {
        const parsed = parseSubscriptionText(s.content || '')
        const autoRename = loadSettings().autoRename !== false
        const filtered = (() => { try { return applySubFilter(parsed.proxies, s.filter) } catch { return parsed.proxies } })()
        out[s.id] = filtered.map((p: any) => {
          let name = p.name || ''
          const n = seen.get(name)
          if (n !== undefined) {
            seen.set(name, n + 1)
            if (autoRename) name = name + '-' + (n + 1)
          } else seen.set(name, 0)
          return {
            name, type: p.type || '', network: p.network || 'tcp',
            udp: p.udp !== false, server: p.server || '', port: p.port || 0,
            flow: p.flow || '', security: p['reality-opts'] ? 'REALITY' : (p.tls ? 'TLS' : ''), sni: p.servername || p.sni || ''
          }
        })
      } catch { out[s.id] = [] }
    }
    return out
  })
  ipcMain.handle('sub:add', async (_e, payload: { name?: string; url?: string; content?: string }) => addSubscriptionPayload(payload))
  ipcMain.handle('sub:refresh', async (_e, id: string) => {
    const subs = loadSubs()
    const s = subs.find((x) => x.id === id)
    if (!s) throw new Error('订阅不存在')
    if (s.url) {
      const fetched = await fetchUrlWithMeta(s.url, loadSettings().subUserAgent)
      const fresh = fetched.text
      const bad = checkSubContent(fresh)
      if (bad) throw new Error(bad)
      try {
        const parsed = parseSubscriptionText(fresh)
        const freshUsage = parseUserInfo(fetched.headers['subscription-userinfo'])
        if (freshUsage) s.usage = freshUsage
        s.content = fresh
        s.nodeCount = (() => { try { return applySubFilter(parsed.proxies, s.filter).length } catch { return parsed.proxies.length } })()
        s.updatedAt = new Date().toISOString()
      } catch (e: any) {
        throw new Error('无法解析订阅内容：' + (e.message || e))
      }
    } else {
      const parsed = parseSubscriptionText(s.content || '')
      s.nodeCount = parsed.proxies.length
      s.updatedAt = new Date().toISOString()
    }
    saveSubContent(subs)
    const count = await applyConfigHot()
    return { ok: true, proxyCount: count }
  })
  ipcMain.handle('sub:updateAll', async (_e, via?: 'auto' | 'proxy' | 'direct') => updateAllSubscriptions(via === 'proxy' || via === 'direct' ? via : 'auto'))
  ipcMain.handle('sub:remove', async (_e, id: string) => {
    saveSubContent(loadSubs().filter((s) => s.id !== id))
    const count = await applyConfigHot()
    return { ok: true, proxyCount: count }
  })
  // 订阅拖拽排序：按前端给出的 id 顺序重排，未列出的订阅保持原相对顺序追加在后
  ipcMain.handle('sub:reorder', (_e, ids: string[]) => {
    const subs = loadSubs()
    if (!Array.isArray(ids)) return { ok: false }
    const byId = new Map(subs.map((s) => [s.id, s]))
    const next: Subscription[] = []
    for (const id of ids) {
      const s = byId.get(String(id))
      if (s) { next.push(s); byId.delete(String(id)) }
    }
    for (const s of subs) if (byId.has(s.id)) next.push(s)
    saveSubContent(next)
    return { ok: true }
  })

  // 编辑订阅：改备注名 / 改订阅链接（不重新下载，点更新时才拉取）
  ipcMain.handle('sub:updateMeta', async (_e, payload: { id: string; name?: string; url?: string }) => {
    const subs = loadSubs()
    const s = subs.find((x) => x.id === payload?.id)
    if (!s) throw new Error('订阅不存在')
    const name = String(payload.name ?? s.name ?? '').trim()
    if (!name) throw new Error('订阅名称不能为空')
    s.name = name
    if (payload.url !== undefined) s.url = String(payload.url || '').trim()
    saveSubContent(subs)
    return { ok: true, sub: s }
  })

  // 订阅节点筛选（Shadowrocket 首页 > 订阅 ⓘ > 过滤）
  ipcMain.handle('sub:setFilter', async (_e, payload: { id: string; filter?: string }) => {
    const subs = loadSubs()
    const s = subs.find((x) => x.id === payload?.id)
    if (!s) throw new Error('订阅不存在')
    const filter = String(payload?.filter ?? '').trim()
    // 先用当前订阅内容试跑一次，语法/脚本错误直接拦截，不落库
    let count = 0
    if (s.content) {
      const parsed = parseSubscriptionText(s.content)
      count = applySubFilter(parsed.proxies, filter).length
    }
    s.filter = filter || undefined
    s.nodeCount = count
    saveSubContent(subs)
    const proxyCount = await applyConfigHot()
    return { ok: true, nodeCount: count, proxyCount }
  })

  ipcMain.handle('proxy:list', async () => {
    const r = await apiGet('/proxies')
    try {
      const meta = proxyMeta(loadSubs())
      for (const [name, p] of Object.entries(r.proxies || {}) as any) {
        if (meta[name]) { p.server = meta[name].server; p.port = meta[name].port; p.type = p.type || meta[name].type }
      }
    } catch { /* ignore */ }
    return r
  })
  ipcMain.handle('proxy:select', async (_e, group: string, name: string) => {
    const r = await apiRequest('PUT', '/proxies/' + encodeURIComponent(group), { name })
    await syncProxiesAfterSwitch(false)
    return r
  })
  ipcMain.handle('proxy:delay', async (_e, name: string, method?: string) => {
    const st = loadSettings()
    const u = st.delayTestUrl || 'https://www.gstatic.com/generate_204'
    // method 省略时用全局设置；传入时为「仅本次生效」的临时方法（长按切换）
    const m = String(method || st.delayMethod || 'CONNECT').toUpperCase()
    if (m === 'ICMP') return (await icmpDelay(name)) || { delay: 0, timeout: true }
    // mihomo: expected=<连接数> 置 0 时为 TCP 探测；否则为 HTTP CONNECT 探测
    const tmo = Math.max(1, Number(st.delayTestTimeout) || 5) * 1000
    const q = m === 'TCP'
      ? 'timeout=' + tmo + '&expected=0'
      : 'timeout=' + tmo + '&url=' + encodeURIComponent(u)
    return apiGet('/proxies/' + encodeURIComponent(name) + '/delay?' + q, Math.max(8000, tmo + 3000))
  })
  ipcMain.handle('proxy:providers', () => apiGet('/providers/proxies'))

  ipcMain.handle('groups:getCustom', () => loadSettings().groups || [])
  ipcMain.handle('groups:add', async (_e, g: any) => {
    const s = loadSettings()
    const id = g.id || ('grp-' + Date.now())
    const next = (s.groups || []).filter((x) => x.id !== id)
    next.push({ ...g, id })
    s.groups = next
    saveSettings(s)
    await applyConfigHot()
    return s.groups
  })
  ipcMain.handle('groups:remove', async (_e, id: string) => {
    const s = loadSettings()
    s.groups = (s.groups || []).filter((x) => x.id !== id)
    saveSettings(s)
    await applyConfigHot()
    return s.groups
  })
  ipcMain.handle('groups:select', async (_e, group: string, name: string) => {
    await apiRequest('PUT', '/proxies/' + encodeURIComponent(group), { name })
    await syncProxiesAfterSwitch(false)
    return true
  })
  // 组测速并返回结果
  ipcMain.handle('groups:test', async (_e, group: string) => {
    const st = loadSettings()
    const u = st.delayTestUrl || 'https://www.gstatic.com/generate_204'
    const tmo = Math.max(1, Number(st.delayTestTimeout) || 5) * 1000
    try {
      return await apiGet('/group/' + encodeURIComponent(group) + '/delay?timeout=' + tmo + '&url=' + encodeURIComponent(u), Math.max(60000, tmo * 4))
    } catch (e: any) { return { message: String(e.message || e) } }
  })
  // 自动选择组内延迟最低的节点
  ipcMain.handle('groups:autoBest', async (_e, group: string) => {
    const st = loadSettings()
    const u = st.delayTestUrl || 'https://www.gstatic.com/generate_204'
    const tmo = Math.max(1, Number(st.delayTestTimeout) || 5) * 1000
    try {
      const res = await apiGet('/group/' + encodeURIComponent(group) + '/delay?timeout=' + tmo + '&url=' + encodeURIComponent(u), Math.max(60000, tmo * 4))
      if (!res || typeof res !== 'object' || res.message) {
        const msg = String(res?.message || '')
        return { ok: false, message: /timeout|deadline exceeded/i.test(msg) ? '没有可用节点（全部超时）' : '测速失败' }
      }
      let best = '', bestDelay = Infinity
      for (const [name, d] of Object.entries(res)) {
        if (typeof d === 'number' && d < bestDelay) { best = name; bestDelay = d }
      }
      if (!best) return { ok: false, message: '没有可用节点' }
      await apiRequest('PUT', '/proxies/' + encodeURIComponent(group), { name: best })
      await syncProxiesAfterSwitch(false)
      return { ok: true, name: best, delay: bestDelay }
    } catch (e: any) { return { ok: false, message: String(e.message || e) } }
  })
  // 立即对所有自动组做一次测速选优
  // 对所有自动组真正执行一次测速选优（并发受限，避免打满资源）
  ipcMain.handle('groups:autoBestAll', async () => {
    const st = loadSettings()
    const u = st.delayTestUrl || 'https://www.gstatic.com/generate_204'
    const tmo = Math.max(1, Number(st.delayTestTimeout) || 5) * 1000
    try {
      const all = await apiGet('/proxies')
      const autoGroups = Object.entries(all.proxies || {}).filter(([, g]: any) =>
        g.type === 'URLTest' || g.type === 'Fallback' || g.type === 'LoadBalance')
      const out: any[] = []
      // 每组串行，避免并发压垮内核
      for (const [name, g] of autoGroups as any[]) {
        try {
          const res = await apiGet('/group/' + encodeURIComponent(name) + '/delay?timeout=' + tmo + '&url=' + encodeURIComponent(u), Math.max(60000, tmo * 4))
          let best = '', bestDelay = Infinity
          for (const [n, d] of Object.entries(res || {})) {
            if (typeof d === 'number' && d < bestDelay) { best = n; bestDelay = d }
          }
          if (best) {
            await apiRequest('PUT', '/proxies/' + encodeURIComponent(name), { name: best })
            out.push({ name, now: best, delay: bestDelay, type: g.type, ok: true })
          } else {
            out.push({ name, now: g.now, type: g.type, ok: false })
          }
        } catch {
          out.push({ name, now: g.now, type: g.type, ok: false })
        }
      }
      await syncProxiesAfterSwitch(false)
      return out
    } catch (e: any) { return [] }
  })

  ipcMain.handle('scene:apply', async (_e, id: string) => {
    const s = loadSettings()
    const sc = (s.scenes || []).find(x => x.id === id)
    if (!sc) throw new Error('场景不存在：' + id)
    s.currentScene = id
    s.mode = sc.mode
    saveSettings(s)
    // 走热重载：不重启内核，不弹管理员授权
    await applyConfigHot()
    return { ok: true, scene: sc, mode: s.mode }
  })
  ipcMain.handle('mode:set', async (_e, mode: string) => {
    const r = await applyRouteMode(mode)
    if (!r.ok) throw new Error(r.message)
    return true
  })

  // ---- 场景（手册 §376）：当前网络状态 + 命中场景 ----
  ipcMain.handle('netscenes:state', async () => {
    const r = await refreshNetScene(false)
    const s = loadSettings()
    return { ok: true, ctx: r.ctx, activeSceneId: r.scene ? r.scene.id : '', activeSceneName: r.scene ? r.scene.name : '', effectiveMode: r.effectiveMode, mode: s.mode }
  })
  ipcMain.handle('netscenes:refresh', async () => {
    netSceneSig = ''
    const r = await refreshNetScene(true)
    return { ok: true, ctx: r.ctx, activeSceneId: r.scene ? r.scene.id : '', activeSceneName: r.scene ? r.scene.name : '', effectiveMode: r.effectiveMode }
  })
  ipcMain.handle('netscenes:save', (_e, input: any) => {
    const s = loadSettings()
    const existing = Array.isArray(s.netScenes) ? s.netScenes : []
    const r = makeNetScene(input || {}, existing)
    if (!r.ok) return r
    const next = existing.some((x: any) => x.id === r.scene.id)
      ? existing.map((x: any) => (x.id === r.scene.id ? r.scene : x))
      : [...existing, r.scene]
    s.netScenes = next
    saveSettings(s)
    return { ok: true, scene: r.scene, scenes: next }
  })

  // URL Scheme：渲染层完成节点/订阅导入或连通性测试后的回执（配对 schemeRunInRenderer）
  ipcMain.handle('scheme:done', (_e, payload: any) => {
    const finish = schemePending.get(Number(payload && payload.reqId))
    if (finish) finish({ ok: !!(payload && payload.ok), message: payload && payload.message ? String(payload.message) : '' })
    return { ok: true }
  })

  ipcMain.handle('sysproxy:set', async (_e, on: boolean) => {
    const port = proxyPort()
    let done: string[] = []
    if (on) {
      // 统一入口：TUN 互斥、内核就绪、外代理护栏、归一化基线快照、失败回滚都在里面
      done = await enableSystemProxyNow()
    } else {
      await restoreSystemProxy()
      const cur = loadSettings()
      cur.sysProxyOn = false
      cur.sysProxyMode = 'keep'
      saveSettings(cur)
      refreshTrayMenu(() => win)
      void syncTrayState()
      if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', false)
    }
    const s = loadSettings()
    try { notify('系统代理' + (on ? '已开启' : '已关闭'), on ? '流量将走 127.0.0.1:' + port : '已还原原有设置', !!s.notify) } catch { /* 通知失败不影响切换 */ }
    return { ok: true, service: on ? (done.join('、') || '全部网络服务') : 'all-enabled-services' }
  })
  ipcMain.handle('sysproxy:get', () => loadSettings().sysProxyOn)
  // 检测代理（手册 §检测代理）
  ipcMain.handle('proxy:detect', async () => detectProxy(loadSettings(), !!coreState.running))
  // 代理共享地址（手册 §代理共享：允许局域网连接后其它设备可用的本机地址）
  ipcMain.handle('net:lan', () => {
    const port = Number(loadSettings().mixedPort || 7897)
    const addrs: string[] = []
    const ifs = os.networkInterfaces()
    for (const k of Object.keys(ifs)) {
      for (const a of (ifs[k] || [])) {
        if (a && a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) addrs.push(a.address)
      }
    }
    return { port, allowLan: !!loadSettings().allowLan, addresses: Array.from(new Set(addrs)).map((ip) => ({ ip, http: 'http://' + ip + ':' + port, socks5: 'socks5://' + ip + ':' + port })) }
  })


  ipcMain.handle('connections:snapshot', () => apiGet('/connections'))
  ipcMain.handle('connections:close', (_e, id: string) => apiRequest('DELETE', '/connections/' + encodeURIComponent(id)))
  ipcMain.handle('connections:closeAll', () => apiRequest('DELETE', '/connections'))

  ipcMain.handle('rules:list', async () => {
    try { return await apiGet('/rules') } catch { return { rules: [] } }
  })
  ipcMain.handle('rules:export', async (_e, format?: 'list' | 'yaml', targetPath?: string) => {
    const { dialog } = require('electron')
    const fmt: 'list' | 'yaml' = format === 'yaml' ? 'yaml' : 'list'
    let target = targetPath
    if (!target) {
      const r = await dialog.showSaveDialog({
        title: '导出分流规则',
        defaultPath: 'rules.' + (fmt === 'yaml' ? 'yaml' : 'list'),
        filters: fmt === 'yaml'
          ? [{ name: 'YAML 规则', extensions: ['yaml'] }]
          : [{ name: '规则列表', extensions: ['list'] }, { name: 'YAML 规则', extensions: ['yaml'] }]
      })
      if (r.canceled || !r.filePath) return { ok: false, canceled: true }
      target = r.filePath
    }
    if (!target) return { ok: false, canceled: true }
    const rules = loadSettings().customRules || []
    try {
      fs.writeFileSync(target, formatRuleFile(rules, fmt), 'utf-8')
    } catch (e: any) {
      return { ok: false, message: String(e.message || e) }
    }
    return { ok: true, path: target, count: rules.length, format: fmt }
  })

  ipcMain.handle('rules:import', async (_e, targetPath?: string) => {
    const { dialog } = require('electron')
    let p = targetPath
    if (!p) {
      const r = await dialog.showOpenDialog({
        title: '导入分流规则',
        filters: [{ name: '规则文件', extensions: ['list', 'txt', 'yaml', 'yml'] }],
        properties: ['openFile']
      })
      if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true }
      p = r.filePaths[0]
    }
    if (!p) return { ok: false, canceled: true }
    try {
      const parsed = parseRuleFile(fs.readFileSync(p, 'utf-8'))
      if (!parsed.rules.length) {
        return { ok: false, path: p, message: '文件里没有可用规则', rules: [], skipped: parsed.skipped, format: parsed.format }
      }
      // 合并去重后落库，并热重载生效（不重启内核、不弹管理员授权）
      const st = loadSettings()
      const before = (st.customRules || []).length
      const merged = Array.from(new Set([...(st.customRules || []), ...parsed.rules]))
      const next = { ...st, customRules: merged }
      const err = prevalidateSettings(next)
      if (err) return { ok: false, path: p, message: '规则校验失败：' + err, rules: parsed.rules, skipped: parsed.skipped, format: parsed.format }
      saveSettings(next)
      await applyConfigHot()
      return {
        ok: true, path: p, rules: parsed.rules, skipped: parsed.skipped, format: parsed.format,
        added: merged.length - before, total: merged.length
      }
    } catch (e: any) {
      return { ok: false, message: String(e.message || e) }
    }
  })
  ipcMain.handle('rules:getCustom', () => loadSettings().customRules)
  ipcMain.handle('rules:setCustom', async (_e, rules: string[]) => {
    const s = loadSettings()
    const next = { ...s, customRules: Array.isArray(rules) ? rules : [] }
    // 保存前用 mihomo -t 解析输出文本预校验：非法规则明确报错，不让内核崩溃
    const err = prevalidateSettings(next)
    if (err) throw new Error('规则校验失败：' + err)
    saveSettings(next)
    await applyConfigHot()
    return true
  })

  ipcMain.handle('dns:get', () => loadSettings().dns)
  ipcMain.handle('dns:set', async (_e, dns: any) => {
    const s = loadSettings()
    s.dns = { ...s.dns, ...dns }
    saveSettings(s)
    await applyConfigHot()
    return s.dns
  })

  ipcMain.handle('tun:set', async (_e, enable: boolean, stack?: string) => {
    return withTunLock(async () => {
    const s = loadSettings()
    const prev = { ...s.tun }
    const rollbackTun = (): void => { s.tun = prev }
    // P0 安全红线：开启 TUN 前先确认系统网络没有被其他代理/TUN 接管（关闭 TUN 不拦）
    if (enable && !s.tun?.enable) {
      try {
        await assertTunSafe()
      } catch (e: any) {
        coreState.lastError = String((e && e.message) || e)
        throw new Error(String((e && e.message) || e))
      }
    }
    const st = (stack === 'system' || stack === 'gvisor' || stack === 'mixed' ? stack : undefined) as 'system' | 'gvisor' | 'mixed' | undefined
    const next = { ...s.tun, enable, ...(st ? { stack: st } : {}) }
    // TUN 与系统代理互斥：开启 TUN 时先还原系统代理，避免两套接管叠加报错
    if (enable && s.sysProxyOn) {
      try {
        await restoreSystemProxy()
      } catch (e: any) {
        coreState.lastError = String((e && e.message) || e)
        throw new Error('无法还原原有系统代理，已取消开启 TUN：' + String((e && e.message) || e))
      }
      s.sysProxyOn = false
      saveSettings(s)
      if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', false)
    }
    // 已经以 root 运行的内核：直接热改配置，零重启、零授权弹窗、不断网
    if (coreState.running && isElevatedRunning()) {
      const live = await setTunLive(enable, st)
      if (live) {
        s.tun = next
        saveSettings(s)
        writeConfig()
        // 热关闭 TUN 后按自动模式切回系统代理，保持上网不断档
        if (!enable) await ensureAutoSystemProxy()
        refreshTrayMenu(() => win)
        if (win && !win.isDestroyed()) win.webContents.send('evt:tun', s.tun)
        return s.tun
      }
    }
    s.tun = next
    saveSettings(s)
    try {
      await rebuildAndRestart()
    } catch (e: any) {
      // 授权被取消或 TUN 起不来 → 回滚标志并恢复原内核（清理不再弹管理员授权框）
      rollbackTun()
      saveSettings(s)
      writeConfig()
      try {
        await stopCoreElevated({ allowPrompt: false, waitMs: 2000 })
        await stopCore()
        if (prev.enable) await startCoreElevated({ skipGuard: true })
        else { await startCore(); startStreams() }
        if (!loadSettings().tun?.enable) await ensureAutoSystemProxy()
      } catch { /* ignore */ }
      refreshTrayMenu(() => win)
      if (win && !win.isDestroyed()) win.webContents.send('evt:tun', s.tun)
      throw new Error('TUN 启动失败：' + (e.message || e))
    }
    return s.tun
    })
  })

  // 网络接管状态：谁在接管系统网络 + 当前出口 IP（只读探测，不改任何系统设置）
  ipcMain.handle('tun:status', async () => {
    try {
      const s = loadSettings()
      const [occ, foreign] = await Promise.all([
        readTunOccupancy(),
        detectForeignProxy(proxyPort()).catch(() => null)
      ])
      const occupied = occ.routes.length > 0 || occ.dnsHijacked
      const ownTun = coreState.running && isElevatedRunning() && !!s.tun?.enable
      const foreignTun = occupied && !ownTun
      let summary = ''
      if (foreignTun) {
        const bits: string[] = []
        if (occ.iface) bits.push(occ.iface + (occ.gateway ? '，网关 ' + occ.gateway : ''))
        if (occ.dnsHijacked) bits.push('DNS 被接管' + (occ.dnsServers.length ? '（' + occ.dnsServers.slice(0, 2).join('、') + '）' : ''))
        summary = '系统网络已被接管：其他代理软件正在接管系统网络' + (bits.length ? '（' + bits.join('；') + '）' : '')
      } else if (ownTun) {
        summary = '当前由梦火箭 TUN 接管系统网络' + (occ.iface ? '（' + occ.iface + (occ.gateway ? '，网关 ' + occ.gateway : '') + '）' : '')
      } else {
        summary = '未检测到其他代理接管系统网络'
      }
      if (foreign) {
        summary += (summary ? '；' : '') + '系统代理被 ' + foreign.service + ' 的 ' + foreign.proto + ' 占用（' + foreign.server + ':' + foreign.port + '）'
      }
      const exitIp = await probeExitIp(coreState.running ? proxyPort() : undefined)
      return {
        occupied, ownTun, foreignTun, interfaceName: occ.iface, gateway: occ.gateway,
        dnsServers: occ.dnsServers, dnsHijacked: occ.dnsHijacked, foreignProxy: foreign,
        exitIp, summary, tunEnabled: !!s.tun?.enable, running: coreState.running,
        guardMessage: tunOccupancyMessage(occ) || ''
      }
    } catch (e: any) {
      let tunEnabled = false
      try { tunEnabled = !!loadSettings().tun?.enable } catch { /* ignore */ }
      return { occupied: false, ownTun: false, foreignTun: false, exitIp: '', summary: '状态检测失败：' + String((e && e.message) || e), tunEnabled, running: coreState.running }
    }
  })

  // 测试规则（手册 §测试规则）：读取当前实际生成的 config.yaml 中 rules，本地匹配
  ipcMain.handle('rules:test', (_e, input: any) => {
    try {
      const doc: any = yaml.load(fs.readFileSync(configPath(), 'utf-8')) || {}
      const rules = Array.isArray(doc.rules) ? doc.rules.map((r: any) => String(r)) : []
      const res = evaluateRules(rules, {
        host: String(input?.host || '').trim(),
        port: Number(input?.port) || undefined,
        url: String(input?.url || '').trim() || undefined,
        userAgent: String(input?.userAgent || '').trim() || undefined,
        process: String(input?.process || '').trim() || undefined
      })
      return { ok: true, ...res, total: rules.length }
    } catch (e: any) { return { ok: false, message: String(e && e.message || e) } }
  })

  ipcMain.handle('ruleProviders:list', async () => {
    const s = loadSettings()
    const list = (s.ruleProviders || []).map(r => ({ ...r }))
    // 附上内核侧的命中统计（只读，不影响配置）
    const hits: Record<string, any> = {}
    try {
      const res = await apiRequestRaw('GET', '/rules', '', 'application/json')
      const j = JSON.parse(res)
      for (const r of (j.rules || [])) {
        if (r.type === 'RuleSet' && r.payload) hits[r.payload] = r.extra || {}
      }
    } catch (e) { /* 内核未运行则无统计 */ }
    return { list, hits }
  })

  ipcMain.handle('ruleProviders:add', async (_e, p: any) => {
    const name = String(p?.name || '').trim()
    const url = String(p?.url || '').trim()
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(name)) throw new Error('名称只能包含字母数字下划线连字符')
    if (!/^https?:\/\//.test(url)) throw new Error('规则集地址必须是 http/https 链接')
    const s = loadSettings()
    const list = s.ruleProviders || []
    if (list.some(x => x.name === name)) throw new Error('同名规则集已存在')
    list.push({
      id: name + '-' + Date.now(),
      name,
      url,
      behavior: (['domain', 'ipcidr', 'classical'].includes(p?.behavior) ? p.behavior : 'classical'),
      interval: Number(p?.interval) > 0 ? Number(p.interval) : 86400,
      target: (['PROXY', 'DIRECT', 'REJECT'].includes(p?.target) ? p.target : 'PROXY'),
      enabled: true
    })
    s.ruleProviders = list
    saveSettings(s)
    await applyConfigHot()
    return { ok: true, name }
  })

  ipcMain.handle('ruleProviders:remove', async (_e, name: string) => {
    const s = loadSettings()
    s.ruleProviders = (s.ruleProviders || []).filter(x => x.name !== name)
    saveSettings(s)
    await applyConfigHot()
    return { ok: true }
  })

  ipcMain.handle('ruleProviders:update', async (_e, name: string) => {
    // 触发内核强制更新该规则集（mihomo providers API）
    const raw = await apiRequestRaw('PUT', '/providers/rules/' + encodeURIComponent(name), '', 'application/json')
    return { ok: true, raw }
  })

  // 预览规则集（手册 §预览规则集）：优先读内核落盘的规则集缓存，没有缓存再按 URL 拉一次
  ipcMain.handle('ruleProviders:preview', async (_e, name: string) => {
    const nm = String(name || '').trim()
    const p = (loadSettings().ruleProviders || []).find((x: any) => x.name === nm)
    if (!p) throw new Error('规则集不存在')
    let text = ''
    let source = 'cache'
    const cacheFile = path.join(path.dirname(configPath()), 'ruleset', nm + '.yaml')
    try { if (fs.existsSync(cacheFile)) text = fs.readFileSync(cacheFile, 'utf-8') } catch { /* 无缓存走网络 */ }
    if (!text.trim()) {
      source = 'network'
      const res = await fetch(p.url, { headers: { 'User-Agent': 'clash-verge/1.6.6' }, signal: AbortSignal.timeout(10000) })
      if (!res.ok) throw new Error('下载失败 HTTP ' + res.status)
      text = await res.text()
    }
    let entries: string[] = []
    try {
      const doc: any = yaml.load(text)
      if (Array.isArray(doc)) entries = doc
      else if (doc && Array.isArray(doc.payload)) entries = doc.payload
      else if (typeof doc === 'string') entries = doc.split(/\r?\n/)
    } catch {
      entries = String(text || '').split(/\r?\n/)
    }
    entries = entries.map((x: any) => (typeof x === 'string' ? x.trim() : JSON.stringify(x))).filter((x: string) => x && !x.startsWith('#'))
    const total = entries.length
    return { ok: true, name: nm, behavior: p.behavior || 'classical', source, total, entries: entries.slice(0, 300) }
  })
  ipcMain.handle('activity:get', async () => {
    const list = getActivityStore().readAll()
    return {
      visits: list.filter(r => r.t === 'visit').slice(0, 200),
      traffic: list.filter(r => r.t === 'traffic').slice(0, 120)
    }
  })
  ipcMain.handle('activity:clear', () => {
    try {
      getActivityStore().clear()
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) }
    }
  })

  // ---- 内核（mihomo）独立升级 ----
  ipcMain.handle('core:checkUpdate', async () => {
    try {
      const info = await fetchLatestCoreRelease()
      const current = coreState.version || ''
      return { ok: true, current, platform: detectPlatform(), info, hasUpdate: isNewer(info.version, current) }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e) }
    }
  })
  ipcMain.handle('core:update', async () => {
    const target = coreBin()
    try {
      const info = await fetchLatestCoreRelease()
      const current = coreState.version || ''
      if (!isNewer(info.version, current)) return { ok: false, reason: '内核已是最新版本 ' + current }
      const dir = path.join(app.getPath('temp'), 'xiaohuojian-core')
      const dl = await downloadCoreAsset(info, dir)
      if (!dl.ok || !dl.file) return { ok: false, reason: dl.reason || '内核下载失败' }
      // 打包态内核在 .app 内，需要提权写；开发态直接写
      let install: { ok: boolean; backupPath?: string; reason?: string }
      if (app.isPackaged) {
        install = installCoreBinaryElevated(dl.file, target)
      } else {
        install = installCoreBinary(target, dl.file)
      }
      if (!install.ok) return { ok: false, reason: install.reason || '内核替换失败' }
      try { await stopCore() } catch { /* ignore */ }
      try { await startCore() } catch (e: any) {
        // 启动失败立刻回滚：坏内核比旧内核更糟
        if (install.backupPath) rollbackCoreBinary(target, install.backupPath)
        try { await startCore() } catch { /* ignore */ }
        return { ok: false, reason: '新内核启动失败，已回滚到旧内核：' + String(e?.message || e) }
      }
      return { ok: true, version: info.version, backupPath: install.backupPath || '' }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e) }
    }
  })
  ipcMain.handle('core:rollback', async () => {
    const target = coreBin()
    try {
      const dir = path.dirname(target)
      const cands = fs.readdirSync(dir).filter(f => f.startsWith(path.basename(target) + '.bak-')).sort().reverse()
      if (!cands.length) return { ok: false, reason: '没有可回滚的内核备份' }
      const backup = path.join(dir, cands[0])
      const okRoll = app.isPackaged ? rollbackCoreBinaryElevated(backup, target) : rollbackCoreBinary(target, backup)
      if (!okRoll) return { ok: false, reason: '回滚失败' }
      try { await stopCore() } catch { /* ignore */ }
      await startCore()
      return { ok: true }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e) }
    }
  })

  /** 提权替换内核（打包态内核在 .app 内，普通用户写不了） */
  function installCoreBinaryElevated(newFile: string, target: string): { ok: boolean; backupPath?: string; reason?: string } {
    const backupPath = target + '.bak-' + Date.now()
    const script = [
      'set -e',
      'if [ -e ' + shellQuote(target) + ' ]; then mv ' + shellQuote(target) + ' ' + shellQuote(backupPath) + '; fi',
      'ditto ' + shellQuote(newFile) + ' ' + shellQuote(target) + ' || { if [ -e ' + shellQuote(backupPath) + ' ]; then mv ' + shellQuote(backupPath) + ' ' + shellQuote(target) + '; fi; exit 1; }',
      'chmod 755 ' + shellQuote(target),
      // arm64 上没有签名的可执行文件会被系统拒绝执行，替换后补 ad-hoc 签名
      '/usr/bin/codesign --force --sign - ' + shellQuote(target) + ' >/dev/null 2>&1 || true'
    ].join('; ')
    try {
      execFileSync('/usr/bin/osascript', ['-e', 'do shell script ' + JSON.stringify(script) + ' with administrator privileges'], { encoding: 'utf-8' })
      return { ok: true, backupPath }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e) }
    }
  }

  /** 提权回滚内核 */
  function rollbackCoreBinaryElevated(backup: string, target: string): boolean {
    const script = 'ditto ' + shellQuote(backup) + ' ' + shellQuote(target) + ' && chmod 755 ' + shellQuote(target) + ' && /usr/bin/codesign --force --sign - ' + shellQuote(target) + ' >/dev/null 2>&1 || true'
    try {
      execFileSync('/usr/bin/osascript', ['-e', 'do shell script ' + JSON.stringify(script) + ' with administrator privileges'], { encoding: 'utf-8' })
      return true
    } catch { return false }
  }

  ipcMain.handle('app:version', () => ({ version: app.getVersion(), electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome, arch: process.arch }))

  // 宽屏布局：窗口宽度在 424（手机机身）与 960（宽屏）之间切换
  ipcMain.handle('window:setWide', (_e, on: boolean) => {
    if (!win || win.isDestroyed()) return false
    let maxW = 1440
    try { maxW = screen.getPrimaryDisplay().workAreaSize.width } catch { /* 用默认值 */ }
    const width = on ? Math.min(960, Math.max(480, maxW - 40)) : 424
    try {
      win.setSize(width, win.getBounds().height, true)
      win.center()
    } catch { return false }
    return true
  })

  // 诊断包：脱敏后的设置 + 运行态 + 最近日志 + 崩溃栈，打包 zip 方便发给维护者
  ipcMain.handle('diag:export', () => {
    try {
      const dir = path.join(app.getPath('userData'), 'diagnostics')
      fs.mkdirSync(dir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const folder = path.join(dir, 'imrocket-diag-' + stamp)
      fs.mkdirSync(folder, { recursive: true })
      const st = loadSettings() as any
      const crash = (() => { try { return readCrashLogTail(300) } catch { return null } })()
      const info = buildDiagnosticInfo({
        version: app.getVersion(),
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        arch: process.arch,
        platform: process.platform,
        packaged: app.isPackaged,
        core: { running: !!coreState.running, pid: coreState.pid || 0, version: coreState.version || '', exitCode: coreState.lastExit ?? null },
        settings: st,
        subs: loadSubs(),
        logs: (coreState.logs || []).slice(-200),
        crash: (crash && crash.lines) || []
      })
      fs.writeFileSync(path.join(folder, 'diagnostic.json'), JSON.stringify(info, null, 2) + '\n')
      fs.writeFileSync(path.join(folder, 'README.txt'), [
        '梦火箭（imRocket）诊断包',
        '导出时间：' + info.exportedAt,
        '',
        '包含：应用与内核版本、脱敏后的设置（密码/令牌等字段以 *** 替代）、订阅摘要（不含节点内容与链接参数）、最近内核日志、崩溃日志。',
        '提交问题时附上此压缩包，可帮助快速定位。'
      ].join('\n') + '\n')
      const zipPath = folder + '.zip'
      execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', folder, zipPath], { encoding: 'utf-8' })
      try { fs.rmSync(folder, { recursive: true, force: true }) } catch { /* 保留文件夹也不影响 */ }
      const bytes = fs.statSync(zipPath).size
      return { ok: true, path: zipPath, bytes }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e) }
    }
  })

  // ---- 诊断（崩溃日志 / 渲染层错误）----
  ipcMain.handle('diag:reportError', (_e, payload?: { message?: string; stack?: string; source?: string }) => {
    reportRendererError(payload || {})
    return { ok: true }
  })
  ipcMain.handle('diag:crashLog', () => readCrashLogTail(200))

  // ---- 开源许可（随包分发的 GPL 文本与第三方声明）----
  ipcMain.handle('licenses:get', () => {
    const read = (p: string, max = 300_000): string => {
      try { return fs.readFileSync(p, 'utf-8').slice(0, max) } catch { return '' }
    }
    const licDir = app.isPackaged
      ? path.join(process.resourcesPath, 'licenses')
      : path.join(app.getAppPath(), 'resources', 'licenses')
    const noticesPath = app.isPackaged
      ? path.join(licDir, 'THIRD-PARTY-NOTICES.md')
      : path.join(app.getAppPath(), 'THIRD-PARTY-NOTICES.md')
    return {
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      arch: process.arch,
      mihomo: coreState.version,
      gpl: read(path.join(licDir, 'GPL-3.0.txt')),
      notices: read(noticesPath)
    }
  })

  // ---- 软件更新（检查 / 下载 / 安装）----
  ipcMain.handle('updater:check', async (_e, opts?: { feedUrl?: string }) => {
    const feedUrl = String(opts?.feedUrl || loadSettings().updateFeedUrl || '').trim() || DEFAULT_UPDATE_FEED
    try {
      const info = await fetchUpdateInfo(feedUrl)
      const current = app.getVersion()
      return { ok: true, current, info, hasUpdate: isNewer(info.version, current), feed: feedUrl }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e) }
    }
  })
  ipcMain.handle('updater:download', async (_e, opts?: { feedUrl?: string }) => {
    const feedUrl = String(opts?.feedUrl || loadSettings().updateFeedUrl || '').trim() || DEFAULT_UPDATE_FEED
    try {
      const info = await fetchUpdateInfo(feedUrl)
      const current = app.getVersion()
      if (!isNewer(info.version, current)) return { ok: false, reason: '已是最新版本 ' + current }
      const dir = path.join(app.getPath('temp'), 'xiaohuojian-update')
      const r = await downloadUpdate(info, dir)
      return { ...r, version: info.version, notes: info.notes || '' }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e) }
    }
  })
  const rollbackAppPath = (): string => path.join(app.getPath('userData'), 'rollback', 'previous.app')
  const rollbackMetaPath = (): string => path.join(app.getPath('userData'), 'rollback', 'meta.json')
  ipcMain.handle('updater:rollbackInfo', () => {
    const p = rollbackAppPath()
    let meta: any = null
    try { meta = JSON.parse(fs.readFileSync(rollbackMetaPath(), 'utf-8')) } catch { /* 无元数据 */ }
    return { available: fs.existsSync(p), path: p, version: meta?.version || '', savedAt: meta?.savedAt || '' }
  })
  ipcMain.handle('updater:rollback', async () => {
    const p = rollbackAppPath()
    if (!fs.existsSync(p)) return { ok: false, reason: '没有可回滚的上一版本备份' }
    try {
      const r = rollbackApp(p, '/Applications', '梦火箭.app')
      if (!r.ok) return { ok: false, reason: r.reason || '回滚失败' }
      relaunchTarget = r.targetPath || '/Applications/梦火箭.app'
      setTimeout(() => { try { app.quit() } catch { app.exit(0) } }, 350)
      return { ok: true, target: relaunchTarget }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e) }
    }
  })
  ipcMain.handle('updater:install', async (_e, opts?: { file?: string }) => {
    const file = String(opts?.file || '').trim()
    if (!file || !fs.existsSync(file)) return { ok: false, reason: '更新包不存在，请先下载' }
    try {
      // 安装前把当前版本备份到 userData/rollback，更新异常时可一键回滚
      const rp = rollbackAppPath()
      try {
        fs.mkdirSync(path.dirname(rp), { recursive: true })
        fs.writeFileSync(rollbackMetaPath(), JSON.stringify({ version: app.getVersion(), savedAt: new Date().toISOString() }, null, 2))
      } catch { /* 备份元数据失败不阻断安装 */ }
      const r = installAppFromDmg(file, '/Applications', '梦火箭.app', { rollbackPath: rp })
      if (!r.ok) return { ok: false, reason: r.reason || '安装失败' }
      // 安装完成后退出旧进程并重新拉起 /Applications 里的新版本（只刷新渲染页不会加载新二进制）
      relaunchTarget = r.targetPath || '/Applications/梦火箭.app'
      setTimeout(() => { try { app.quit() } catch { app.exit(0) } }, 350)
      return { ok: true, targetPath: r.targetPath, relaunch: true }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e) }
    }
  })

  ipcMain.handle('logs:get', () => coreState.logs.slice(-500))
  ipcMain.handle('logs:clear', () => { coreState.logs.length = 0; return true })
  ipcMain.handle('dnslog:get', () => getDnsLogState())
  ipcMain.handle('dnslog:clear', () => { clearDnsLogs(); return true })

  ipcMain.handle('autostart:get', () => getAutoStart())
  ipcMain.handle('autostart:set', (_e, on: boolean) => {
    const result = setAutoStart(on)
    const s = loadSettings(); s.autoStart = result; saveSettings(s)
    return result
  })

  ipcMain.handle('traffic:get', () => ({ ...trafficState }))
  // 单节点分享链接
  ipcMain.handle('nodes:share', async (_e, name: string) => {
    const subs = loadSubs()
    const meta = proxyMeta(subs)
    const p = meta[name]
    if (!p) return { ok: false, message: '节点不存在' }
    const uri = toNodeUri(p)
    if (!uri) return { ok: false, message: '该协议暂不支持生成分享链接' }
    return { ok: true, uri, name }
  })

  // 全部节点分享链接（一行一个）
  const allNodeUriLines = (): string[] => {
    const meta = proxyMeta(loadSubs())
    const lines: string[] = []
    for (const p of Object.values(meta)) {
      const uri = toNodeUri(p)
      if (uri) lines.push(uri)
    }
    return lines
  }
  ipcMain.handle('nodes:shareAll', async () => {
    const lines = allNodeUriLines()
    return { ok: true, text: lines.join('\n'), count: lines.length }
  })

  ipcMain.handle('nodes:export', async () => {
    const lines = allNodeUriLines()
    if (!lines.length) return { ok: false, count: 0, message: '没有可导出的节点' }
    const stamp = new Date().toISOString().slice(0, 10)
    const r = await dialog.showSaveDialog(win!, {
      defaultPath: '梦火箭-节点-' + stamp + '.txt',
      filters: [{ name: '节点分享链接', extensions: ['txt'] }]
    })
    if (r.canceled || !r.filePath) return { ok: true, canceled: true, count: 0, path: '' }
    fs.writeFileSync(r.filePath, lines.join('\n') + '\n', 'utf-8')
    return { ok: true, count: lines.length, path: r.filePath }
  })
  ipcMain.handle('nodes:deleteAll', async () => {
    const subs = loadSubs()
    for (const s of subs) { s.content = ''; s.nodeCount = 0 }
    saveSubContent(subs)
    const st = loadSettings()
    if (Array.isArray(st.folders) && st.folders.length) { st.folders = []; saveSettings(st) }
    const count = await applyConfigHot()
    return { ok: true, proxyCount: count }
  })

  // 在订阅列表里定位节点（复刻 proxyMeta 的重名编号规则，保证与列表展示的名字一致）
  const findNodeTarget = (subs: any[], name: string) => {
    const seen = new Map<string, number>()
    for (const s of subs) {
      if (!s.content) continue
      let parsed: any
      try { parsed = parseSubscriptionText(s.content) } catch { continue }
      for (let i = 0; i < parsed.proxies.length; i++) {
        const p = parsed.proxies[i]
        let eff = p.name || ''
        const n = seen.get(eff)
        if (n !== undefined) { seen.set(eff, n + 1); eff = eff + '-' + (n + 1) } else seen.set(eff, 0)
        if (eff === name) return { sub: s, parsed, index: i, proxy: p }
      }
    }
    return null
  }
  const dumpSubProxies = (sub: any, parsed: any, proxies: any[]) => {
    sub.content = yaml.dump({ proxies, 'proxy-groups': parsed.groups || [], rules: parsed.rules || [] }, { lineWidth: -1 })
    sub.nodeCount = proxies.length
  }
  const applyNodeMutation = async (subs: any[]) => {
    saveSubContent(subs)
    const count = await applyConfigHot()
    return { ok: true, proxyCount: count }
  }
  // 复制配置：在同协议同参数基础上生成一份新节点（命名加“副本”）
  ipcMain.handle('nodes:duplicate', async (_e, name: string) => {
    const subs = loadSubs()
    const meta = proxyMeta(subs)
    const src = meta[name]
    if (!src) return { ok: false, message: '节点不存在：' + name }
    let newName = (src.name || name) + ' 副本'
    let i = 2
    while (meta[newName]) newName = (src.name || name) + ' 副本 ' + i++
    const copy = { ...src, name: newName }
    if (!toNodeUri(copy)) return { ok: false, message: '该协议不支持复制配置' }
    let local = subs.find((s) => s.id === 'sub-local-nodes')
    if (!local) {
      local = { id: 'sub-local-nodes', name: '本地节点', url: '', content: '', nodeCount: 0, updatedAt: new Date().toISOString() }
      subs.push(local)
    }
    let parsed: any = { proxies: [], rules: [], groups: [] }
    if (local.content) { try { parsed = parseSubscriptionText(local.content) } catch { /* 空/损坏按空处理 */ } }
    const proxies = [...parsed.proxies, copy]
    dumpSubProxies(local, parsed, proxies)
    local.updatedAt = new Date().toISOString()
    await applyNodeMutation(subs)
    return { ok: true, name: newName, proxyCount: proxies.length }
  })
  // 读取节点完整配置（供编辑弹层回填协议凭据 / TLS 等字段，不暴露给列表）
  ipcMain.handle('nodes:detail', async (_e, name: string) => {
    const hit = findNodeTarget(loadSubs(), String(name || ''))
    if (!hit) return { ok: false, message: '节点不存在' }
    const p = hit.proxy || {}
    return { ok: true, proxy: JSON.parse(JSON.stringify(p)) }
  })
  // 编辑节点：名称 / 服务器 / 端口 / 协议凭据 / TLS 等，写回所属订阅并热重载
  ipcMain.handle('nodes:update', async (_e, payload: { name: string; patch: Record<string, any> }) => {
    const oldName = String(payload?.name || '')
    const patch = payload?.patch || {}
    const subs = loadSubs()
    const hit = findNodeTarget(subs, oldName)
    if (!hit) return { ok: false, message: '节点不存在：' + oldName }
    const newName = String(patch.name ?? oldName).trim() || oldName
    const newServer = String(patch.server ?? hit.proxy.server ?? '').trim()
    const newPort = Number(patch.port ?? hit.proxy.port)
    if (!newServer) return { ok: false, message: '服务器地址不能为空' }
    if (!Number.isInteger(newPort) || newPort < 1 || newPort > 65535) return { ok: false, message: '端口必须在 1-65535 之间' }
    if (newName !== oldName && proxyMeta(subs)[newName]) return { ok: false, message: '节点名称已存在：' + newName }
    const cleanPatch: Record<string, any> = { name: newName, server: newServer, port: newPort }
    for (const k of ['uuid', 'password', 'username', 'cipher', 'flow', 'sni', 'servername', 'network']) {
      if (typeof patch[k] === 'string') cleanPatch[k] = patch[k].trim()
    }
    if (patch.alterId !== undefined) {
      const a = Number(patch.alterId)
      if (!Number.isInteger(a) || a < 0 || a > 65535) return { ok: false, message: 'alterId 必须是 0-65535 的整数' }
      cleanPatch.alterId = a
    }
    for (const k of ['tls', 'skip-cert-verify', 'udp']) {
      if (typeof patch[k] === 'boolean') cleanPatch[k] = patch[k]
    }
    if (typeof patch.uuid === 'string' && patch.uuid.trim() === '') return { ok: false, message: 'UUID 不能为空' }
    const proxies = hit.parsed.proxies.map((p: any, i: number) => i === hit.index ? { ...p, ...cleanPatch } : p)
    dumpSubProxies(hit.sub, hit.parsed, proxies)
    hit.sub.updatedAt = new Date().toISOString()
    if (newName !== oldName) {
      // 不变量 I5：改名要同步所有引用（folders / 自定义组成员 / 代理链 / 订阅内 proxy-groups）
      const st = loadSettings()
      syncSettingsNodeRefs(st, { from: oldName, to: newName }, new Set<string>())
      saveSettings(st)
      syncSubGroupRefs(hit.parsed, { from: oldName, to: newName }, new Set<string>())
      dumpSubProxies(hit.sub, hit.parsed, proxies)
    }
    await applyNodeMutation(subs)
    return { ok: true, name: newName, oldName }
  })
  // 节点级代理通过/代理链（手册 §代理通过/代理链）：via='' 表示取消
  ipcMain.handle('nodes:setChain', async (_e, payload: { name: string; via?: string }) => {
    const name = String(payload?.name || '').trim()
    const via = String(payload?.via || '').trim()
    if (!name) return { ok: false, message: '节点名为空' }
    const subs = loadSubs()
    const meta = proxyMeta(subs)
    if (!meta[name]) return { ok: false, message: '节点不存在：' + name }
    if (via && via === name) return { ok: false, message: '代理通过不能选择节点自身' }
    if (via && !meta[via]) return { ok: false, message: '中转节点不存在：' + via }
    const st = loadSettings()
    const chains = { ...(st.proxyChains || {}) }
    if (via) chains[name] = via
    else delete chains[name]
    st.proxyChains = chains
    saveSettings(st)
    const count = await applyConfigHot()
    return { ok: true, name, via: via || '', proxyCount: count }
  })

  // 批量删除节点（单删 / 只删超时 / 删除选中都走这里）
  ipcMain.handle('nodes:removeMany', async (_e, payload: unknown) => {
    // I10：畸形输入必须结构化报错，不许抛裸 TypeError（红队 P2-1）
    if (!Array.isArray(payload)) return { ok: false, message: '节点名列表必须是数组' }
    const del = new Set(payload.map((x) => String(x ?? '')).filter((s) => s.length > 0))
    if (!del.size) {
      // P1-3：空数组必须返回真实节点数，不许硬编码 0
      let total = 0
      try { total = Object.keys(proxyMeta(loadSubs())).length } catch { total = 0 }
      return { ok: true, removed: 0, proxyCount: total }
    }
    const subs = loadSubs()
    const seen = new Map<string, number>()
    let removed = 0
    for (const s of subs) {
      if (!s.content) continue
      let parsed: any
      try { parsed = parseSubscriptionText(s.content) } catch { continue }
      const kept: any[] = []
      let changed = false
      for (const p of parsed.proxies) {
        let eff = p.name || ''
        const n = seen.get(eff)
        if (n !== undefined) { seen.set(eff, n + 1); eff = eff + '-' + (n + 1) } else seen.set(eff, 0)
        if (del.has(eff)) { changed = true; removed++ } else kept.push(p)
      }
      if (changed) {
        // 订阅内 proxy-groups 的悬空引用也要清（I5）
        syncSubGroupRefs(parsed, null, del)
        dumpSubProxies(s, parsed, kept); s.updatedAt = new Date().toISOString()
      }
    }
    if (removed) {
      // 不变量 I5：删除节点要清理所有引用，不许留悬空引用（红队 P1-1 实测反例）
      const st = loadSettings()
      syncSettingsNodeRefs(st, null, del)
      st.folders = (st.folders || []).filter((f: any) => (f.names || []).length > 0)
      saveSettings(st)
      await applyNodeMutation(subs)
    }
    return { ok: true, removed, proxyCount: rebuildAll(subs, loadSettings()).proxyCount }
  })
  ipcMain.handle('stats:get', () => ({ ...trafficState }))
  // 导入完整 Clash 配置：节点 + 规则 + 策略组 + DNS 一次到位
  // 选择本地配置文件（.yaml/.yml）
  // 扫码导入：选择二维码图片并返回 dataURL（可选 filePath 供自动化测试直读）
  ipcMain.handle('qr:pickImage', async (_e, filePath?: string) => {
    const { dialog } = require('electron')
    let p = typeof filePath === 'string' ? filePath : ''
    if (!p) {
      const r = await dialog.showOpenDialog({
        title: '选择二维码图片',
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] }],
        properties: ['openFile']
      })
      if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true }
      p = r.filePaths[0]
    }
    try {
      const st = fs.statSync(p)
      if (st.size > 12 * 1024 * 1024) return { ok: false, message: '图片超过 12MB' }
      const ext = path.extname(p).toLowerCase().replace('.', '')
      const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : ext === 'bmp' ? 'image/bmp' : ext === 'gif' ? 'image/gif' : 'image/png'
      const b64 = fs.readFileSync(p).toString('base64')
      return { ok: true, name: path.basename(p), dataUrl: 'data:' + mime + ';base64,' + b64 }
    } catch (e: any) { return { ok: false, message: String(e && e.message || e) } }
  })

  ipcMain.handle('config:pickFile', async () => {
    const { dialog } = require('electron')
    const r = await dialog.showOpenDialog({
      title: '选择配置文件',
      filters: [{ name: '配置文件', extensions: ['yaml', 'yml', 'txt'] }],
      properties: ['openFile']
    })
    if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true }
    const p = r.filePaths[0]
    try {
      const content = fs.readFileSync(p, 'utf-8')
      return { ok: true, path: p, content }
    } catch (e: any) {
      return { ok: false, message: String(e.message || e) }
    }
  })

  ipcMain.handle('config:import', async (_e, content: string) => {
    let parsed: any
    try { parsed = parseSubscriptionText(content) } catch (e: any) {
      throw new Error('无法解析配置：' + (e.message || e))
    }
    if (!parsed.proxies.length) throw new Error('配置里没有可用节点')
    const subs = loadSubs()
    const st = loadSettings()
    const name = '导入配置 ' + new Date().toLocaleString('zh-CN', { hour12: false })
    const id = 'sub-' + Date.now()
    // 节点入库（走同一个订阅存储路径，保证 SSOT）
    subs.unshift({
      id,
      name,
      url: '',
      content,
      nodeCount: parsed.proxies.length,
      updatedAt: new Date().toISOString()
    })
    // 规则与策略组入库
    if (parsed.rules.length) st.customRules = [...(st.customRules || []), ...parsed.rules]
    if (parsed.groups.length) st.groups = [...(st.groups || []), ...parsed.groups]
    saveSettings(st)
    saveSubContent(subs)
    await applyConfigHot()
    return { ok: true, name, proxies: parsed.proxies.length, rules: parsed.rules.length, groups: parsed.groups.length }
  })

  ipcMain.handle('config:path', () => configPath())
  ipcMain.handle('config:open', () => { shell.showItemInFolder(configPath()); return true })
  // 编译并应用当前配置（生成 config.yaml → 校验 → 重启内核）
  ipcMain.handle('config:compile', async () => {
    const proxyCount = await rebuildAndRestart()
    return { ok: !!coreState.running, proxyCount, running: !!coreState.running, lastError: coreState.lastError || '' }
  })
  // 预览当前生成的 config.yaml（只读，不重启内核）
  ipcMain.handle('config:preview', () => {
    try {
      const p = configPath()
      const content = fs.readFileSync(p, 'utf-8')
      return { ok: true, path: p, content, lines: content.split('\n').length }
    } catch (e: any) { return { ok: false, message: String(e && e.message || e) } }
  })

  // ---- 配置文件 Profiles（手册 §配置文件 ~ §扩展配置）----
  const profilesFile = () => path.join(app.getPath('userData'), 'profiles.json')
  const readProfiles = () => loadProfileStore(profilesFile(), fs)
  const writeProfiles = (st: any) => { saveProfileStore(profilesFile(), fs, st); return st }
  ipcMain.handle('profiles:list', () => {
    const st = readProfiles()
    return { ok: true, activeId: st.activeId, profiles: st.profiles.map((p: any) => {
      let chain: string[] = []; let includeNames: string[] = []; let error = ''
      try { const ps = resolveProfileChain(st, p.id); chain = ps.map((x: any) => x.id); includeNames = ps.slice(0, -1).map((x: any) => x.name) } catch (e: any) { error = String(e.message || e) }
      return { ...p, chain, includeNames, error }
    }) }
  })
  ipcMain.handle('profiles:create', async (_e, input: any) => {
    try {
      const st = readProfiles()
      let content = String(input?.content || '')
      const url = String(input?.url || '').trim()
      if (url) content = await fetchUrl(url, loadSettings().subUserAgent)
      const p = createProfile(st.profiles, { name: input?.name, content, url: url || undefined })
      st.profiles.push(p); writeProfiles(st)
      return { ok: true, profile: p }
    } catch (e: any) { return { ok: false, message: String(e.message || e) } }
  })
  ipcMain.handle('profiles:save', (_e, payload: any) => {
    try {
      const st = readProfiles()
      const p = st.profiles.find((x: any) => x.id === payload?.id)
      if (!p) return { ok: false, message: '配置文件不存在' }
      p.content = String(payload?.content ?? ''); p.updatedAt = new Date().toISOString()
      writeProfiles(st); return { ok: true }
    } catch (e: any) { return { ok: false, message: String(e.message || e) } }
  })
  ipcMain.handle('profiles:rename', (_e, payload: any) => {
    try { const st = readProfiles(); st.profiles = renameProfile(st.profiles, payload?.id, payload?.name); writeProfiles(st); return { ok: true } }
    catch (e: any) { return { ok: false, message: String(e.message || e) } }
  })
  ipcMain.handle('profiles:duplicate', (_e, id: string) => {
    try { const st = readProfiles(); const r = duplicateProfile(st, id); writeProfiles(r.store); return { ok: true, profile: r.profile } }
    catch (e: any) { return { ok: false, message: String(e.message || e) } }
  })
  ipcMain.handle('profiles:delete', (_e, id: string) => {
    try { writeProfiles(deleteProfile(readProfiles(), id)); return { ok: true } }
    catch (e: any) { return { ok: false, message: String(e.message || e) } }
  })
  ipcMain.handle('profiles:setInclude', (_e, payload: any) => {
    try { writeProfiles(setProfileInclude(readProfiles(), payload?.id, payload?.include || undefined)); return { ok: true } }
    catch (e: any) { return { ok: false, message: String(e.message || e) } }
  })
  ipcMain.handle('profiles:preview', (_e, id: string) => {
    try {
      const st = readProfiles(); const p = st.profiles.find((x: any) => x.id === id)
      if (!p) return { ok: false, message: '配置文件不存在' }
      const conf = mergeProfileConfs(st, id)
      return { ok: true, profile: p, conf, chain: resolveProfileChain(st, id).map((x: any) => x.name) }
    } catch (e: any) { return { ok: false, message: String(e.message || e) } }
  })
  ipcMain.handle('profiles:apply', async (_e, id: string) => {
    try {
      const st = readProfiles(); const conf = mergeProfileConfs(st, id)
      const next = applyConfToSettings(loadSettings(), conf)
      saveSettings(next)
      st.activeId = id; writeProfiles(st)
      const proxyCount = await rebuildAndRestart()
      return { ok: !!coreState.running, proxyCount, running: !!coreState.running, rules: conf.rules.length, hosts: conf.hosts.length, lastError: coreState.lastError || '' }
    } catch (e: any) { return { ok: false, message: String(e.message || e) } }
  })
  ipcMain.handle('profiles:update', async (_e, id: string) => {
    try {
      const st = readProfiles(); const p = st.profiles.find((x: any) => x.id === id)
      if (!p) return { ok: false, message: '配置文件不存在' }
      if (!p.url) return { ok: false, message: '该配置不是远程配置' }
      p.content = await fetchUrl(p.url, loadSettings().subUserAgent); p.updatedAt = new Date().toISOString(); writeProfiles(st)
      return { ok: true, profile: p }
    } catch (e: any) { return { ok: false, message: String(e.message || e) } }
  })
  ipcMain.handle('profiles:export', async (_e, id: string) => {
    try {
      const st = readProfiles(); const p = st.profiles.find((x: any) => x.id === id)
      if (!p) return { ok: false, message: '配置文件不存在' }
      const r = await dialog.showSaveDialog(win!, { defaultPath: p.name + '.conf', filters: [{ name: '代理配置', extensions: ['conf', 'txt'] }] })
      if (r.canceled || !r.filePath) return { ok: false, canceled: true }
      fs.writeFileSync(r.filePath, p.content); return { ok: true, path: r.filePath }
    } catch (e: any) { return { ok: false, message: String(e.message || e) } }
  })
  ipcMain.handle('profiles:import', async () => {
    try {
      const r = await dialog.showOpenDialog(win!, { filters: [{ name: '配置文件', extensions: ['conf', 'txt', 'yaml', 'yml'] }], properties: ['openFile'] })
      if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true }
      const p0 = r.filePaths[0]; const content = fs.readFileSync(p0, 'utf-8')
      const st = readProfiles(); const p = createProfile(st.profiles, { name: path.basename(p0).replace(/\.[^.]+$/, ''), content })
      st.profiles.push(p); writeProfiles(st); return { ok: true, profile: p }
    } catch (e: any) { return { ok: false, message: String(e.message || e) } }
  })
}


// ---- URL Scheme：shadowrocket:// 与 sub://（手册《URL-Schemes》全量动作）----
// 单例锁：第二次唤起（scheme 打开）把链接交给已在跑的实例处理
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
}

/** 把主窗口亮出来（scheme 唤起 / 失败提示用） */
function schemeShowWindow(): void {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  try { win.setBackgroundColor('#F7F7F8') } catch { /* ignore */ }
  win.show()
  win.focus()
}

let schemeSeq = 0
const schemePending = new Map<number, (r: { ok: boolean; message?: string }) => void>()

/** 需要渲染层执行的动作（节点/订阅导入、连通性测试）：派发 evt:scheme-url 并等 scheme:done 回执 */
function schemeRunInRenderer(payload: { kind: 'node' | 'sub' | 'connectivity-test'; value?: string }): Promise<{ ok: boolean; message?: string }> {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed() || !win.webContents) { resolve({ ok: false, message: '主窗口不可用' }); return }
    const reqId = ++schemeSeq
    let settled = false
    const finish = (r: { ok?: boolean; message?: string }): void => {
      if (settled) return
      settled = true
      schemePending.delete(reqId)
      clearTimeout(timer)
      resolve({ ok: !!r.ok, message: r.message })
    }
    const timer = setTimeout(() => finish({ ok: false, message: '操作超时' }), 180000)
    schemePending.set(reqId, finish)
    win.webContents.send('evt:scheme-url', { ...payload, reqId })
  })
}

/** 执行手册里的 URL Scheme 动作（穷尽 switch；新增动作时编译器会强制补齐） */
async function executeSchemeAction(action: SchemeAction): Promise<{ ok: boolean; message?: string; code?: string }> {
  switch (action.kind) {
    case 'connect': {
      const ok = await setCoreRunning(true)
      return ok ? { ok: true, message: '已连接' } : { ok: false, code: 'connect-failed', message: coreState.lastError || '连接失败' }
    }
    case 'disconnect': {
      const ok = await setCoreRunning(false)
      return ok ? { ok: true, message: '已断开' } : { ok: false, code: 'disconnect-failed', message: coreState.lastError || '断开失败' }
    }
    case 'toggle': {
      const want = !coreState.running
      const ok = await setCoreRunning(want)
      return ok ? { ok: true, message: want ? '已连接' : '已断开' } : { ok: false, code: 'toggle-failed', message: coreState.lastError || '切换连接状态失败' }
    }
    case 'route': {
      const mode = action.route === 'proxy' ? 'global' : action.route === 'config' ? 'rule' : action.route
      return await applyRouteMode(mode)
    }
    case 'select': {
      if (!coreState.running) return { ok: false, code: 'core-stopped', message: '内核未运行，无法切换节点' }
      try {
        // mihomo 的 PUT /proxies 对不存在的节点名只回 4xx JSON，apiRequest 不抛错 —— 先查组内列表再切
        const g = await apiGet('/proxies/PROXY')
        const all: string[] = Array.isArray(g && g.all) ? g.all : []
        if (!all.includes(action.name)) return { ok: false, code: 'no-node', message: '找不到节点或分组：' + action.name }
        await apiRequest('PUT', '/proxies/PROXY', { name: action.name })
        await syncProxiesAfterSwitch(true, 'scheme', 'PROXY', action.name)
        return { ok: true, message: '已切换到节点：' + action.name }
      } catch (e: any) {
        return { ok: false, code: 'select-failed', message: '切换节点失败：' + String((e && e.message) || e) }
      }
    }
    case 'update-subs': {
      const r = await updateAllSubscriptions()
      if (!r.ok && !r.fail) return { ok: false, code: 'no-subs', message: '没有可更新的远程订阅' }
      if (r.fail) {
        const first = Array.isArray(r.failures) && r.failures.length ? r.failures[0] : null
        const why = first ? '（' + first.name + '：' + first.error + '）' : ''
        return { ok: false, code: 'partial', message: '订阅更新完成：成功 ' + r.ok + ' 个，失败 ' + r.fail + ' 个' + why }
      }
      return { ok: true, message: '订阅已更新：' + r.ok + ' 个' }
    }
    case 'config-add': {
      const r = await installConfigFromUrl(action.url)
      return r.ok ? { ok: true, message: r.message } : { ok: false, code: 'config-failed', message: r.message || '配置安装失败' }
    }
    case 'module-install': {
      const r = await installModuleFromUrl(action.url)
      return r.ok ? { ok: true, message: r.message } : { ok: false, code: 'module-failed', message: r.message || '模块安装失败' }
    }
    case 'color':
      return { ok: false, code: 'unsupported', message: '配色固定跟随系统外观，未使用自定义配色' }
    case 'node':
    case 'sub':
      return await schemeRunInRenderer({ kind: action.kind, value: action.value })
    case 'connectivity-test':
      return await schemeRunInRenderer({ kind: 'connectivity-test' })
    default: {
      const neverAction: never = action
      return { ok: false, code: 'unknown', message: '无法识别的链接动作：' + String((neverAction as any)?.kind || '') }
    }
  }
}

/** 收尾：失败亮窗 + 界面提示；X-callback-url 回跳；autoclose 仅成功时收起窗口（失败保留窗口显示原因） */
async function finishScheme(action: SchemeAction, result: { ok: boolean; message?: string; code?: string }): Promise<void> {
  if (!result.ok) schemeShowWindow()
  if (win && !win.isDestroyed()) {
    win.webContents.send('evt:scheme-result', { kind: action.kind, ok: !!result.ok, message: result.message || '' })
  }
  const cb = buildCallbackUrl(action, { ok: result.ok, code: result.code, message: result.message })
  if (cb) {
    try { await shell.openExternal(cb) } catch { /* 回调地址打不开不影响动作结果 */ }
  }
  if (result.ok && action.autoclose) {
    if (win && !win.isDestroyed()) win.hide()
  }
}

function handleSchemeUrl(raw: string): void {
  const action = parseSchemeUrl(raw)
  if (!action) return
  // 需要界面参与的动作先亮窗；其余动作后台执行，只有失败时才亮窗提示原因
  if (action.kind === 'node' || action.kind === 'sub' || action.kind === 'connectivity-test') schemeShowWindow()
  void executeSchemeAction(action)
    .then((r) => finishScheme(action, r))
    .catch((e: any) => finishScheme(action, { ok: false, code: 'exception', message: String((e && e.message) || e) }))
}

app.on('second-instance', (_e, argv) => {
  const url = (argv || []).find(a => isSchemeUrl(a))
  if (url) handleSchemeUrl(url)
  if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus() }
})

app.on('open-url', (e, url) => { e.preventDefault(); handleSchemeUrl(url) })

try { app.setAsDefaultProtocolClient('shadowrocket') } catch { /* dev 环境可能不支持 */ }
try { app.setAsDefaultProtocolClient('sub') } catch { /* dev 环境可能不支持 */ }
try { app.setAsDefaultProtocolClient('imrocket') } catch { /* dev 环境可能不支持 */ }

// 所有 WebContents（含未来新增窗口）统一套用安全边界：禁止跳转、开窗、webview
app.on('web-contents-created', (_e, contents) => hardenWebContents(contents))

app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=512')

app.whenReady().then(async () => {
  // 先装兜底：后续任何初始化异常都要落盘，而不是静默退出
  installCrashHandlers()
  setCrashNotifier((title, body) => { try { notify(title, body, !!loadSettings().notify) } catch { /* ignore */ } })
  applySessionPolicy()
  // 品牌更名后 Electron 默认 userData 目录会变，首次启动先把旧目录数据迁入，避免升级丢节点/设置
  try {
    const migrated = migrateLegacyUserData({ userData: app.getPath('userData'), appData: app.getPath('appData'), appName: app.getName() })
    if (migrated) console.log('[userdata] 已从旧目录迁入用户数据:', migrated)
  } catch (e) { console.error('[userdata] 迁移检查失败:', e) }
  // Dock 图标：统一使用梦火箭 Logo（开发与安装态都显式设置，避免 Electron 默认图标或系统缓存）
  if (process.platform === 'darwin' && app.dock) {
    try {
      const candidates = [path.join(process.resourcesPath || '', 'icon.png'), path.join(app.getAppPath(), 'build/icon.png'), path.join(app.getAppPath(), '../icon.png')]
      const iconPath = candidates.find((p) => p && fs.existsSync(p))
      if (iconPath) app.dock.setIcon(iconPath)
      app.setAboutPanelOptions({ applicationName: '梦火箭', applicationVersion: app.getVersion(), copyright: 'Copyright © 2026', version: app.getVersion() })
    } catch { /* 图标失败不影响启动 */ }
  }
  ensureGeoData()
  ensureConfig()
  registerIpc()
  createWindow()
  installAppMenu(() => win)
  // 启动对账：上次异常退出遗留的系统代理先还原（不覆盖其他代理），再按当前设置启动内核
  try { await reconcileStaleProxyOnStartup() } catch { /* 对账失败不阻塞启动 */ }
  try {
    await startKernel()
  } catch (e: any) {
    console.error('[main] core start failed:', e)
    // TUN 启动失败（常见：用户取消管理员授权）时回退普通内核 + 自动系统代理，保证启动即可用
    try {
      const s = loadSettings()
      if (s.tun?.enable) {
        s.tun = { ...s.tun, enable: false }
        saveSettings(s)
        writeConfig()
        coreState.lastError = String((e && e.message) || e)
        await startKernel()
      }
    } catch (e2) {
      console.error('[main] fallback core start failed:', e2)
    }
  }
  // 恢复脚本（含模块 [Script]）
  try { setScripts(buildEffectiveScripts(loadSettings())); syncCronScheduler(); emitEventScripts('core-ready', { port: 7897 }) } catch { /* ignore */ }
  // 恢复重写配置（含模块 4 类重写）
  try { setRewriteConfig(buildEffectiveRewrites(loadSettings())) } catch { /* ignore */ }
  // 恢复 MITM（上次退出时是启用状态）
  try {
    const ms = loadSettings().mitm
    if (ms?.enable) { applyEffectiveMitmHostnames(); await startMitm(app.getPath('userData'), loadSettings().mixedPort) }
  } catch (e) {
    console.error('[mitm] 启动失败:', e)
    try { const s = loadSettings(); if (s.mitm?.enable) { s.mitm.enable = false; saveSettings(s) } } catch { /* ignore */ }
  }
  createTray(() => win)
  refreshTrayMenu(() => win)
  void syncTrayState()
  startAutoUpdateTimer()
  // 场景（手册 §376）：启动时先识别当前网络并按需应用命中场景，之后每 10 秒监测网络切换
  void refreshNetScene(true).catch(() => {})
  startNetSceneWatcher()
  // 冷启动时 scheme 链接可能在 argv 里（open-url 在 ready 前已触发时）
  const bootUrl = (process.argv || []).find(a => isSchemeUrl(a))
  if (bootUrl) setTimeout(() => handleSchemeUrl(bootUrl), 1500)
  bindTrayActions(async (m) => {
    // 复用全局路由切换：支持 配置/代理/直连/场景（场景走 net-scenes 解析，兜底 PATCH 生效模式）
    await applyRouteMode(m)
    if (win) win.webContents.send('evt:mode', m)
  }, async (action: 'auto' | 'clear' | 'keep' = 'auto') => {
    const s = loadSettings()
    try {
      if (action === 'auto') {
        await enableSystemProxyNow()
        try { notify('系统代理已开启', '流量将走 127.0.0.1:' + proxyPort(), !!s.notify) } catch { /* ignore */ }
      } else {
        if (s.sysProxyOn || loadSnapshot()) await restoreSystemProxy()
        const cur = loadSettings()
        cur.sysProxyOn = false
        cur.sysProxyMode = action
        saveSettings(cur)
        try {
          notify(action === 'clear' ? '系统代理已清除' : '不改变系统代理', action === 'clear' ? '已还原原有代理设置' : '以后启动不再自动修改系统代理', !!s.notify)
        } catch { /* ignore */ }
      }
    } catch (e: any) {
      try { notify(action === 'auto' ? '无法开启系统代理' : '系统代理操作失败', String((e && e.message) || e), true) } catch { /* ignore */ }
    }
    await syncTrayState()
    refreshTrayMenu(() => win)
    if (win) win.webContents.send('evt:sysproxy', loadSettings().sysProxyOn)
  }, async (nodeName: string) => {

    // 托盘直接切换节点（写回内核 PROXY 组）
    try {
      await apiRequest('PUT', '/proxies/PROXY', { name: nodeName })
      // 立刻刷新托盘快照（勾选/当前节点）并通知主窗口重新拉取代理列表，首页实时联动
      await syncProxiesAfterSwitch(true, 'tray', 'PROXY', nodeName)
    } catch (e: any) {
      console.error('[tray] node switch failed:', e)
    }
  }, async () => {
    // 菜单栏「连接 / 断开」：与主界面连接开关一致，只启停内核，不改系统代理
    try {
      if (coreState.running) await stopKernel()
      else await startKernel()
    } catch (e: any) {
      coreState.lastError = String((e && e.message) || e)
      void syncTrayState()
      refreshTrayMenu(() => win)
    }
  }, async () => {
    // 菜单栏「TUN 模式」
    if (tunToggleBusy) return
    const s = loadSettings()
    const want = !s.tun?.enable
    try {
      await withTunLock(async () => {
      if (want) await assertTunSafe()
      // TUN 与系统代理互斥：开启 TUN 前先还原系统代理
      if (want && s.sysProxyOn) { await restoreSystemProxy(); s.sysProxyOn = false; saveSettings(s); if (win) win.webContents.send('evt:sysproxy', false) }
      if (coreState.running && isElevatedRunning()) {
        const live = await setTunLive(want, s.tun?.stack)
        if (live) { s.tun = { ...s.tun, enable: want }; saveSettings(s); writeConfig(); if (!want) await ensureAutoSystemProxy(); refreshTrayMenu(() => win); if (win) win.webContents.send('evt:tun', s.tun); void syncTrayState(); return }
      }
      s.tun = { ...s.tun, enable: want }; saveSettings(s); await rebuildAndRestart(); if (win) win.webContents.send('evt:tun', s.tun)
      })
    } catch (e: any) {
      const msg = String((e && e.message) || e)
      if (msg.includes('正在切换')) return
      if (want) { try { notify('已拒绝开启 TUN', msg, true) } catch { /* ignore */ } }
      coreState.lastError = msg
      s.tun = { ...s.tun, enable: !want }; saveSettings(s); writeConfig(); refreshTrayMenu(() => win)
      if (win) win.webContents.send('evt:tun', s.tun)
      try { if (!coreState.running) await startCoreBySettings(); startStreams(); if (!loadSettings().tun?.enable) await ensureAutoSystemProxy() } catch { /* ignore */ }
    }
  }, () => {
    // 状态栏「一键添加节点」：拉起主窗口并直达订阅页导入框
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show(); win.focus()
    win.webContents.send('evt:navigate', 'subs')
    win.webContents.send('evt:add-node')
  }, (via: 'auto' | 'proxy' | 'direct') => {
    // 状态栏更新订阅：自动 / 强制代理 / 强制直连
    void (async () => {
      if (via === 'proxy' && !coreState.running) {
        try { notify('无法通过代理更新订阅', '内核未运行，请先连接后再试', !!loadSettings().notify) } catch { /* ignore */ }
        return
      }
      try { notify('开始更新订阅', via === 'proxy' ? '通过代理更新全部订阅' : via === 'direct' ? '不通过代理更新全部订阅' : '更新全部订阅', !!loadSettings().notify) } catch { /* ignore */ }
      try {
        const r = await updateAllSubscriptions(via)
        const body = r.fail === 0
          ? '已更新 ' + r.ok + ' 个订阅'
          : '成功 ' + r.ok + ' 个，失败 ' + r.fail + ' 个' + (r.failures[0] ? '：' + r.failures[0].name + ' — ' + r.failures[0].error : '')
        try { notify(r.fail ? '订阅更新完成（部分失败）' : '订阅更新完成', body, !!loadSettings().notify) } catch { /* ignore */ }
        if (win) win.webContents.send('evt:subs-updated', { source: 'tray', ok: r.ok, fail: r.fail })
      } catch (e: any) {
        try { notify('订阅更新失败', String((e && e.message) || e), true) } catch { /* ignore */ }
      }
      refreshTrayMenu(() => win)
    })()
  })
  // 托盘节点快照：定时抓 PROXY 组，供右键菜单选节点
  setInterval(() => { void syncTrayState() }, 8000)
    // 全局快捷键：⌘⇧C 切换连接，⌘⇧L 打开日志，⌘⇧D 打开数据页
  try {
    const { globalShortcut } = require('electron')
    globalShortcut.register('CommandOrControl+Shift+C', () => {
      const task = coreState.running ? stopKernel() : startKernel()
      task.catch((e: any) => { coreState.lastError = String((e && e.message) || e) })
    })
    globalShortcut.register('CommandOrControl+Shift+L', () => {
      if (win) { win.show(); win.webContents.send('evt:navigate', 'logs') }
    })
  } catch (e) { console.error('[shortcut] register failed:', e) }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  // 关闭主窗口即退出应用（包括 macOS）；内核/系统代理/TUN 由 before-quit 统一清理
  app.quit()
})

app.on('before-quit', async (e) => {
  // 清理期间再次收到退出请求也要拦住，避免第二次退出跳过清理
  if (quitting) { e.preventDefault(); return }
  quitting = true
  e.preventDefault()
  try {
    stopHealthGuard()
    if (loadSettings().sysProxyOn || loadSnapshot()) {
      await restoreSystemProxy()
      const cur = loadSettings()
      if (cur.sysProxyOn) { cur.sysProxyOn = false; saveSettings(cur) }
      if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', false)
    }
  } catch { /* 尽力还原；快照留盘，下次启动对账继续还原 */ }
  stopStreams()
  try { stopMitm() } catch { /* ignore */ }
  // 退出流程绝不弹管理员授权框：优先写 core.stop 让 root 包装器免授权收尾；
  // 即使包装器未及时退出，主进程退出后包装器也会凭 APP PID 消失自动 TERM/KILL 内核并撤销 TUN。
  try { await stopCoreElevated({ allowPrompt: false, waitMs: 3000 }) } catch { /* ignore */ }
  try { await stopCore() } catch { /* ignore */ }
  const next = relaunchTarget
  relaunchTarget = ''
  if (next) {
    try { const child = spawn('/usr/bin/open', ['-a', next], { detached: true, stdio: 'ignore' }); child.unref() } catch { /* ignore */ }
  }
  app.exit(0)
})

// 系统注销/关机或被 SIGTERM/SIGINT/SIGHUP 结束时也走统一退出流程（清理内核/TUN/系统代理/DNS）
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  try {
    process.on(sig, () => {
      if (quitting) { app.exit(0); return }
      try { app.quit() } catch { app.exit(0) }
    })
  } catch { /* ignore */ }
}


/** 订阅自动更新一轮：只拉取已到期的订阅（按各自 updatedAt 计算），更新后热重载配置 */
async function autoUpdatePass(): Promise<void> {
  if (autoUpdateBusy) return
  const mins = loadSettings().autoUpdateMin || 0
  if (!mins || mins < 5) return
  autoUpdateBusy = true
  try {
    const dueMs = mins * 60 * 1000
    const now = Date.now()
    const subs = loadSubs()
    let changed = false
    for (const s of subs) {
      if (!s.url) continue
      const last = s.updatedAt ? Date.parse(s.updatedAt) : 0
      if (Number.isFinite(last) && last > 0 && now - last < dueMs) continue
      try {
        s.content = await fetchUrl(s.url, loadSettings().subUserAgent)
        const parsed = parseSubscriptionText(s.content)
        s.nodeCount = (() => { try { return applySubFilter(parsed.proxies, s.filter).length } catch { return parsed.proxies.length } })()
        s.updatedAt = new Date().toISOString()
        changed = true
      } catch { /* 单条订阅失败不影响其它订阅 */ }
    }
    if (changed) {
      saveSubContent(subs)
      await applyConfigHot()
      if (win) win.webContents.send('evt:subs-updated')
    }
  } catch { /* ignore */ } finally { autoUpdateBusy = false }
}

function startAutoUpdateTimer(): void {
  if (autoUpdateTimer) { clearInterval(autoUpdateTimer); autoUpdateTimer = null }
  if (autoUpdateKick) { clearTimeout(autoUpdateKick); autoUpdateKick = null }
  const mins = loadSettings().autoUpdateMin || 0
  if (!mins || mins < 5) return
  // 启动 20 秒后检查一次到期订阅，之后每分钟判断是否有订阅到期；
  // 这样即使每天重启应用，也不会永远等不到自动更新。
  autoUpdateKick = setTimeout(() => { void autoUpdatePass() }, 20000)
  autoUpdateTimer = setInterval(() => { void autoUpdatePass() }, 60 * 1000)
}

