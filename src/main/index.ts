import { app, BrowserWindow, ipcMain, shell, dialog, screen, powerMonitor, clipboard, nativeTheme } from 'electron'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import yaml from 'js-yaml'
import fs from 'node:fs'
import net from 'node:net'
import { writeWithBackup, writeJsonAtomic } from './atomic-file'
import {startCore, stopCore, startCoreElevated, stopCoreElevated, apiGet, apiRequest, coreState, coreBin, coreHome, configPath, validateConfigText, reloadConfig, ensureGeoData, setCoreExitHook, setCoreCrashHook, setCoreBeforeSpawnHook, setCoreReadyHook, setTunLive, isElevatedRunning, getControllerPort, setControllerPort, setMixedPort, getControllerSecret, setKernel, getKernel, isPersistentHelperActive, markElevatedCoreLost } from './core'
import { helperPing, helperSetKillSwitch, helperStatus as readHelperStatus, buildHelperUninstallCommand } from './persistent-helper'
import { normalizeKernel } from './kernel'
import { loadSettings, saveSettings, replaceSettings, updateSettings, DEFAULTS } from './store'
import { loadSubs, replaceSubs, updateSubs, rebuildAll, rebuildAllSingbox, singboxRulesToMihomoLines, fetchUrl, parseUserInfo, parseSubscriptionText, proxyMeta, checkSubContent, toNodeUri, applySubFilter, markSubscriptionSuccess, markSubscriptionFailure, isSubscriptionAutoDue, type Subscription, type FetchResult } from './subscription'
import { normalizeMuxSettings, normalizeSubHeaders, resolveSubRequest, sanitizeUserAgent } from './request-options'
import { applyProxyAll, restoreServices, snapshotServices, saveSnapshot, loadSnapshot, clearSnapshot, normalizeBaselineSnapshot, detectForeignProxy, detectForeignProxyInServices, assertProxySafe, isOwnProxyState, activeServiceName, type SvcState, type StaleLocalProxy } from './sysproxy'
import { ADMIN_PROMPTS, runAdminCommand } from './admin-auth'
import { startHealthGuard, stopHealthGuard, getGuardStats } from './health-guard'
import { runAutoHeal, type AutoHealResult } from './agent-workflow'
import { startRemoteLink, makeQrSvg, type RemoteLinkHandle, type RemoteLinkInfo } from './remote-link'
import type { ControlDeps } from './control-server'
import { createBackupPayload, validateBackupPayload, sanitizeRestoredSettings, pruneRestoreSnapshots, BACKUP_MAX_BYTES, BACKUP_MIN_PASSWORD, isEncryptedBackup, encryptBackupPayload, decryptBackupEnvelope } from './backup'
import { webdavTest, webdavPutBackup, webdavGetBackup, normalizeWebdavConfig } from './webdav'
import { planResumeRecovery } from './resume-guard'
import { updateRuleProviderFile, ruleSetPath, ruleProviderNeedsRefresh, isValidRuleProviderName } from './rule-provider'
import { normalizeDnsPatch } from './dns-advanced'
import { formatRuleFile, parseRuleFile } from './rules-io'
import { getActivityStore } from './activity'
import { fetchUpdateInfo, isNewer, downloadUpdate, loadUpdateCache, saveUpdateCache, cleanupUpdaterTemp, DEFAULT_UPDATE_FEED } from './updater'
import { installAppFromDmg, rollbackApp, readAppTeamId } from './installer'
import { launchWindowsZipUpdate, installLinuxAppImageUpdate } from './platform-updater'
import { installAppMenu } from './app-menu'
import { buildDiagnosticInfo } from './diagnostics'
import { fetchLatestCoreRelease, downloadCoreAsset, installCoreBinary, rollbackCoreBinary, detectPlatform, coreRepoFor, type CoreKernel } from './core-updater'
import { apiRequestRaw } from './core'
import { startStreams, stopStreams, trafficState, resetFlowTracking } from './streams'
import { setDnsLogConfig, getDnsLogState, clearDnsLogs, queryDnsManual } from './dnslog'
import {createTray, refreshTrayMenu, bindTrayActions, setTrayProxies, setTrayState, getTrayTitle, refreshTrayTitle , hasTray } from './tray'
import { setAutoStart, getAutoStartState } from './autostart'
import { parseSchemeUrl, isSchemeUrl, buildCallbackUrl, type SchemeAction } from './url-scheme'
import { parseHosts, toMihomoHosts } from './hosts'
import { setScripts, setModuleCAFromP12, clearModuleCA, caState } from './mitm'
import { runScriptAsync, SCRIPT_TYPES, SCRIPT_ENGINES, nextCronDelay, runEventScriptAsync, makePersistentStore, setScriptProxyPort, setScriptControllerAuth, setScriptControlSocket } from './script'
import { parseModule, mergeModules, moduleRules, effectiveMitmHostnames, moduleRewriteLines, moduleScriptEntries, entryModuleInfo, moduleCAConfig, moduleHosts } from './module'
import { parseModuleRewrites } from './rewrite'
import { splitRulesForMihomo, resolveMitmRules } from './ruletypes'
import { startMitm, stopMitm, mitmState, ensureCA, clearRecords, setHostnames, setRewriteConfig, setMitmRules, getMitmRules } from './mitm'
import { buildHar, buildCurlCommand, replayRecord } from './mitm-inspector'
import { runSpeedtest, loadSpeedHistory, appendSpeedHistory, speedHistoryPath } from './speedtest'
import { sampleProcessNet } from './netmon'
import { notify } from './notify'
import { assertTunSafe, readTunOccupancy, statusGuardMessage, probeExitIp, peekExitIp } from './tun-guard'
import { detectProxy } from './detect'
import os from 'node:os'
import { evaluateRules } from './rule-test'
import { loadProfileStore, saveProfileStore, createProfile, renameProfile, duplicateProfile, deleteProfile, setProfileInclude, mergeProfileConfs, resolveProfileChain, applyConfToSettings, profileConfCounts } from './profiles'
import { syncSubGroupRefs, syncSettingsNodeRefs } from './node-refs'
import { matchNetScene, withSceneMode, effectiveRouteMode, sceneApplyPlan, readNetworkContext, emptyNetContext, makeNetScene, type NetContext, type NetScene } from './net-scenes'
import { createRouteMonitor, type RouteMonitor } from './net-events'
import { SOAK_INTERVAL_MS, SOAK_MAX_SAMPLES, SOAK_RETENTION_MS, appendSoakSample, sanitizeSoakState, summarizeSoak, collectProcessSample, shouldSample, emptySoakState, type SoakState } from './soak'
import { migrateLegacyUserData } from './userdata'
import { installCrashHandlers, setCrashNotifier, reportRendererError, readCrashLogTail } from './crash'
import { applySessionPolicy, hardenWebContents } from './security'
// v0.7.0：断网保护 / 泄漏演练 / 全局快捷键与菜单栏速率
import { createKillSwitch, decideCrashPolicy, normalizeKillSwitch, type KillSwitch, type KillSwitchStatus } from './kill-switch'
import { runLeakDrill, buildLeakReportMarkdown, readLeakReports, appendLeakReport, clearLeakReports } from './leak-drill'
import { applyShortcuts, normalizeShortcutSettings, findShortcutConflicts, SHORTCUT_LABELS, type ShortcutSettings, type ShortcutAction, type ApplyShortcutsResult } from './shortcuts'
import { normalizeTraySpeed } from './tray-format'
import { conciseTunError } from '../shared/tun-error'
import { initTimeline, getTimeline } from './timeline'
import { SnapshotStore } from './snapshots'
import { startControlServer, controlSocketPath } from './control-server'
import { buildAgentInfo, pingControlSocket } from './agent-bridge'
import { auditRules, summarizeRuleAudit, suggestPruning, attributeRules, applyRuleAuditActions } from './rule-audit'
import { getFlowLedger, configureFlowLedger, flowRuntime, normalizeFlowConfig, aggregateRecords, toCsv, toJson } from './flow-ledger'
import { getAuditLog, recordAudit } from './audit-log'
import { settingsPatchNeedsNativeApply, settingsPatchNeedsNativeReload } from './settings-sync'
import { traceStartup } from './startup-trace'
import { startMenubar, stopMenubar, syncMenubar } from './menubar'
import { addSubscriptionCore, refreshSubscriptionCore, updateSubscriptionsCore, fetchSubUrlSmart, fetchFreeSourceText, updateSubscriptionMetaCore } from './sub-ops'
import { fetchFreePool, buildFreeSubContent, filterByDelay, probeDelaysStrict, FREE_NODE_SOURCES, FREE_POOL_SUB_ID, FREE_POOL_SUB_NAME, resolveFreeSources, normalizeFreeSources, isAllowedFreeSourceUrl } from './free-nodes'
import { callNativeAction, nativeControlRequest } from './studio-bridge'
import { DEFAULT_DELAY_TEST_URL, DEFAULT_SUB_USER_AGENT, DEFAULT_MIXED_PORT, DEFAULT_MITM_PORT } from './defaults'
import { analyzeNodeTls } from './node-edit'

/** v1.5 Studio 按需模式：由原生壳拉起，仅作为高级工具箱运行；内核与网络由原生壳独立掌管 */
const isStudio = process.argv.includes('--studio') || process.env.IMROCKET_STUDIO === '1'
if (isStudio) {
  process.env.IMROCKET_STUDIO = '1'
  try {
    const targetUd = process.env.IMROCKET_USER_DATA || path.join(app.getPath('appData'), 'iMrocket')
    app.setPath('userData', targetUd)
    app.commandLine.appendSwitch('user-data-dir', targetUd)
  } catch { /* ignore */ }
  // 嵌套 Studio 不复制也不软链 bin/geo（跨包软链过不了 codesign --strict），直接复用外层 Resources
  const envRes = String(process.env.IMROCKET_RESOURCES_DIR || '').trim()
  const outerRes = path.resolve(process.resourcesPath || '', '..', '..', '..', '..', 'Resources')
  const targetRes = envRes || (fs.existsSync(path.join(outerRes, 'bin')) ? outerRes : '')
  if (targetRes) {
    try { Object.defineProperty(process, 'resourcesPath', { value: targetRes, configurable: true }) } catch { /* ignore */ }
  }
}

// Electron 桌面端支持 IMROCKET_USER_DATA 指定隔离数据目录（便携运行 / 自动化验收 / 多环境调试）
if (!isStudio && String(process.env.IMROCKET_USER_DATA || '').trim()) {
  try { app.setPath('userData', String(process.env.IMROCKET_USER_DATA).trim()) } catch { /* ignore */ }
}

let win: BrowserWindow | null = null
let snapshotStore: SnapshotStore | null = null
/** 最近一次写盘后配置里实际可用的节点数：0 时绝不自动接管系统代理或开启 TUN，避免把整机流量导向空代理 */
let lastProxyCount = 0
traceStartup('main-module-loaded')
// 内核退出时按设置自动清理日志（手册 §数据 > 日志 > 自动删除）
setCoreExitHook(() => { try { if (loadSettings().autoClearLogs) coreState.logs.length = 0 } catch { /* ignore */ } })

/* ───────────── v0.7.0 断网保护（kill switch）───────────── */
let killSwitchInstance: KillSwitch | null = null
/** 按当前混合端口懒创建；端口变化时重建（旧实例先解除） */
function getKillSwitch(): KillSwitch {
  const port = proxyPort()
  if (!killSwitchInstance || killSwitchInstance.status().port !== port) {
    if (killSwitchInstance) { try { void killSwitchInstance.disarm() } catch { /* ignore */ } }
    killSwitchInstance = createKillSwitch({
      port, host: '127.0.0.1', retryMs: 1500,
      log: (msg) => { try { coreState.logs.push(msg) } catch { /* ignore */ } }
    })
  }
  return killSwitchInstance
}
let tunKillSwitchActive = false
let helperMonitorTimer: ReturnType<typeof setInterval> | null = null
let helperCoreWasUp = false
let tunCrashRestarting = false

function killSwitchStatusPayload(): KillSwitchStatus & { enabled: boolean; tunBlocked: boolean } {
  let enabled = false
  try { enabled = normalizeKillSwitch(loadSettings().killSwitch).enable } catch { /* ignore */ }
  let st: KillSwitchStatus = { wantEngage: false, listening: false, port: proxyPort(), since: 0, blockedCount: 0, lastError: '' }
  try { st = getKillSwitch().status() } catch { /* ignore */ }
  return { enabled, ...st, tunBlocked: tunKillSwitchActive }
}
function emitKillSwitchStatus(): void {
  try { if (win && !win.isDestroyed()) win.webContents.send('evt:kill-switch', killSwitchStatusPayload()) } catch { /* ignore */ }
}
/** 当前是否处于断网保护状态：开关开启 + 系统代理开 + 非 TUN */
function killSwitchBlocking(): boolean {
  try {
    const s = loadSettings()
    return decideCrashPolicy({ killSwitchEnabled: normalizeKillSwitch(s.killSwitch).enable, sysProxyOn: !!s.sysProxyOn, tunEnabled: !!s.tun?.enable }) === 'block'
  } catch { return false }
}
/** 用户手动「立即恢复网络」/ 设置里关闭断网保护：解除阻断并还原系统代理 */
async function recoverFromKillSwitch(reason: string): Promise<{ ok: boolean; message: string }> {
  try {
    let tunRecovered = false
    if (tunKillSwitchActive) {
      const r = await helperSetKillSwitch(false)
      if (!r.ok) throw new Error(r.error || '解除 TUN 断网保护失败')
      tunKillSwitchActive = false
      tunRecovered = true
      coreState.logs.push('[kill-switch] ' + reason + '：已解除 TUN pf 断网保护')
    }
    await getKillSwitch().disarm()
    emitKillSwitchStatus()
    const cur = loadSettings()
    let proxyRestored = false
    if (cur.sysProxyOn || loadSnapshot()) {
      await restoreSystemProxy()
      const s2 = loadSettings()
      if (s2.sysProxyOn) { s2.sysProxyOn = false; saveSettings(s2) }
      if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', false)
      proxyRestored = true
    }
    if (!tunRecovered || proxyRestored) coreState.logs.push('[kill-switch] ' + reason + '：已解除断网保护并还原系统代理')
    return { ok: true, message: tunRecovered && !proxyRestored ? '已解除 TUN 断网保护' : '已解除断网保护并还原系统代理' }
  } catch (e: any) {
    return { ok: false, message: String((e && e.message) || e) }
  }
}

/** 停止 TUN 持久化助手的内核存活监控 */
function stopTunHelperMonitor(): void {
  if (helperMonitorTimer) { clearInterval(helperMonitorTimer); helperMonitorTimer = null }
  helperCoreWasUp = false
}

/** 通过持久化助手设置/解除 pf 级 TUN 断网保护（仅 TUN 内核由助手托管时可用） */
async function setTunHelperKillSwitch(enable: boolean, opts?: { log?: boolean }): Promise<boolean> {
  if (!isPersistentHelperActive()) {
    if (!enable) tunKillSwitchActive = false
    return false
  }
  const r = await helperSetKillSwitch(enable)
  if (r.ok) {
    tunKillSwitchActive = enable && !!r.ksActive
    if (opts?.log !== false) coreState.logs.push(enable ? '[kill-switch] TUN pf 级断网保护已启用' : '[kill-switch] TUN pf 级断网保护已解除')
    emitKillSwitchStatus()
    return true
  }
  coreState.logs.push('[kill-switch] TUN 断网保护' + (enable ? '启用' : '解除') + '失败：' + (r.error || '未知错误'))
  emitKillSwitchStatus()
  return false
}

/** 按当前设置对齐 TUN 断网保护状态（TUN 开启 + 断网保护开启 + 助手托管 → pf 规则生效） */
async function syncTunKillSwitchFromSettings(): Promise<void> {
  if (!isPersistentHelperActive()) { tunKillSwitchActive = false; return }
  const s = loadSettings()
  const want = !!s.tun?.enable && normalizeKillSwitch(s.killSwitch).enable
  if (want) await setTunHelperKillSwitch(true, { log: false })
  else if (tunKillSwitchActive) await setTunHelperKillSwitch(false)
}

/** 持久化助手托管 TUN 内核时每秒查一次存活；内核退出立即进入断网保护并自动免密重启 */
function startTunHelperMonitor(): void {
  stopTunHelperMonitor()
  if (!isPersistentHelperActive()) return
  helperCoreWasUp = true
  helperMonitorTimer = setInterval(async () => {
    if (tunCrashRestarting || quitting) return
    if (coreBusy > 0 || tunToggleBusy) return
    if (!coreState.running) return
    const r = await readHelperStatus({ timeoutMs: 900 })
    if (!r.ok) return
    tunKillSwitchActive = !!r.ksActive
    if (!r.coreRunning && helperCoreWasUp) {
      helperCoreWasUp = false
      stopTunHelperMonitor()
      void handleTunHelperCoreLost()
    }
  }, 1000)
  helperMonitorTimer.unref?.()
}

/** 持久化助手报告 TUN 内核意外退出：保持/启用 pf 断网保护，并免密自动重启内核 */
async function handleTunHelperCoreLost(): Promise<void> {
  if (tunCrashRestarting || quitting) return
  tunCrashRestarting = true
  try {
    markElevatedCoreLost()
    coreState.logs.push('[guard] 持久化助手报告 TUN 内核意外退出')
    const s0 = loadSettings()
    const ks = normalizeKillSwitch(s0.killSwitch).enable
    if (isPersistentHelperActive()) {
      const r = await helperSetKillSwitch(ks)
      if (r.ok) {
        tunKillSwitchActive = ks && !!r.ksActive
        if (ks) coreState.logs.push('[kill-switch] TUN 内核退出：pf 断网保护保持生效，等待内核自动重启')
      } else if (ks) {
        coreState.logs.push('[kill-switch] TUN 断网保护状态确认失败：' + (r.error || '未知错误'))
      }
      emitKillSwitchStatus()
    }
    await new Promise((r) => setTimeout(r, 1500))
    if (quitting) return
    try {
      await withCoreBusy(async () => {
        await startCoreBySettings()
        setDnsLogConfig(!!loadSettings().dnsLog, [...(loadSettings().dns?.nameserver || []), ...(loadSettings().dns?.fallback || [])])
        startStreams()
        await syncTunKillSwitchFromSettings()
        coreState.logs.push('[guard] TUN 内核已自动重启' + (ks ? '，断网保护继续生效' : ''))
        emitKillSwitchStatus()
        if (win && !win.isDestroyed()) win.webContents.send('evt:core-running', true)
      })
    } catch (e: any) {
      coreState.logs.push('[guard] TUN 内核自动重启失败：' + String((e && e.message) || e))
      if (ks) coreState.logs.push('[kill-switch] 内核不可用，pf 断网保护保持生效；可点「立即恢复网络」或手动重连')
    }
  } finally {
    tunCrashRestarting = false
  }
}
// 内核启动前让出端口（阻断服务器占着混合端口时）；就绪后解除阻断意图
setCoreBeforeSpawnHook(() => getKillSwitch().releaseForCoreStart())
setCoreReadyHook(async () => { await getKillSwitch().onCoreStarted(); if (isPersistentHelperActive()) { startTunHelperMonitor(); await syncTunKillSwitchFromSettings() } emitKillSwitchStatus() })

/* ───────────── v0.7.0 可配置全局快捷键 ───────────── */
let shortcutsState: ApplyShortcutsResult = { enabled: false, registered: [] }
let shortcutsErrors: string[] = []

function shortcutActions(): Record<ShortcutAction, () => void> {
  return {
    showWindow: () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus() } },
    toggleConnection: () => {
      const task = coreState.running ? stopKernel() : startKernel()
      task.catch((e: any) => { coreState.lastError = String((e && e.message) || e) })
    },
    toggleSysProxy: () => {
      const on = !loadSettings().sysProxyOn
      void (async () => {
        try {
          if (on) {
            await switchToSystemProxyMode()
          } else {
            await restoreSystemProxy()
            const cur = loadSettings(); cur.sysProxyOn = false; cur.sysProxyMode = 'keep'; saveSettings(cur)
            refreshTrayMenu(() => win); void syncTrayState()
            if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', false)
          }
        } catch (e: any) {
          coreState.logs.push('[shortcut] 切换系统代理失败：' + String((e && e.message) || e))
        }
      })()
    },
    toggleMode: () => {
      const s = loadSettings()
      const nextMode = s.mode === 'global' ? 'rule' : 'global'
      void applyRouteMode(nextMode).catch((e: any) => { coreState.logs.push('[shortcut] 切换模式失败：' + String((e && e.message) || e)) })
    },
    runLeakDrill: () => {
      if (win) {
        if (win.isMinimized()) win.restore()
        win.show(); win.focus()
        win.webContents.send('evt:leak-drill')
      }
    }
  }
}

function shortcutsStatusPayload(): { settings: ShortcutSettings; registered: ApplyShortcutsResult['registered']; errors: string[]; conflicts: ReturnType<typeof findShortcutConflicts>; labels: Record<string, string> } {
  const settings = normalizeShortcutSettings(loadSettings().shortcuts).settings
  return { settings, registered: shortcutsState.registered, errors: shortcutsErrors, conflicts: findShortcutConflicts(settings), labels: SHORTCUT_LABELS }
}

/** 重新注册：固定快捷键（⌘⇧C 连接/断开、⌘⇧L 日志）+ 用户配置快捷键（默认关闭） */
function refreshGlobalShortcuts(): void {
  // v1.5：全局快捷键由原生壳 Carbon 热键统一持有，Studio 不重复注册避免互相抢占
  if (isStudio) return
  try {
    const { globalShortcut } = require('electron')
      try {
      globalShortcut.register('CommandOrControl+Shift+C', () => {
        const task = coreState.running ? stopKernel() : startKernel()
        task.catch((e: any) => { coreState.lastError = String((e && e.message) || e) })
      })
      globalShortcut.register('CommandOrControl+Shift+L', () => {
        if (win) { win.show(); win.webContents.send('evt:navigate', 'logs') }
      })
    } catch { /* 固定快捷键失败不影响用户快捷键 */ }
    const norm = normalizeShortcutSettings(loadSettings().shortcuts)
    shortcutsErrors = norm.errors
    shortcutsState = applyShortcuts({
      settings: norm.settings,
      actions: shortcutActions(),
      register: (accel, cb) => globalShortcut.register(accel, cb),
      unregisterAll: () => { /* 上面已统一 unregisterAll，避免清掉随后注册的固定快捷键 */ },
      log: (msg) => { try { coreState.logs.push('[shortcut] ' + msg) } catch { /* ignore */ } }
    })
  } catch (e: any) {
    coreState.logs.push('[shortcut] 注册失败：' + String((e && e.message) || e))
  }
}

/* ───────────── v0.7.0 泄漏演练存档 ───────────── */
function leakReportsFile(): string { return path.join(app.getPath('userData'), 'leak-reports.json') }

/**
 * 不变量 I3：内核崩溃后系统代理必恢复。
 * 崩溃瞬间先关闭系统代理（避免流量打进已经死掉的内核端口），
 * 内核自动重启成功后按用户原设置重新打开；若重启始终失败，代理保持关闭（不能指向死端口）。
 * v0.7.0：开启断网保护（且为系统代理模式）时改为 fail-closed——不还原系统代理，
 * 由本机阻断服务器占住混合端口，任何走系统代理的连接被立即断开，不回落直连。
 */
async function handleCoreCrash(): Promise<void> {
  let wasOn = false
  let policy: 'block' | 'restore-proxy' | 'none' = 'none'
  try {
    const st = loadSettings()
    wasOn = !!st.sysProxyOn
    policy = decideCrashPolicy({ killSwitchEnabled: normalizeKillSwitch(st.killSwitch).enable, sysProxyOn: wasOn, tunEnabled: !!st.tun?.enable })
  } catch { /* 设置读不到就不动代理 */ }
  if (!wasOn) return
  if (policy === 'block') {
    const r = await getKillSwitch().engage()
    coreState.logs.push(r.ok
      ? '[kill-switch] 内核崩溃：断网保护已生效，系统代理保持指向本机端口，流量不会回落直连'
      : '[kill-switch] 内核崩溃：阻断端口未就绪（' + (r.error || '未知原因') + '），系统代理保持指向本机端口，连接不会被放行到直连')
    emitKillSwitchStatus()
    // 内核在 core.ts 里 2 秒后自动重连；启动前 beforeSpawn hook 会释放阻断端口，就绪后 ready hook 解除断网保护
    let recovered = false
    for (let i = 0; i < 40; i++) {
      await new Promise((r2) => setTimeout(r2, 1000))
      if (quitting) { try { await getKillSwitch().disarm() } catch { /* ignore */ } return }
      if (!coreState.running) continue
      recovered = true
      try { await getKillSwitch().onCoreStarted() } catch { /* ignore */ }
      coreState.logs.push('[kill-switch] 内核已恢复，断网保护解除；系统代理始终指向本机端口，无需重新接管')
      emitKillSwitchStatus()
      break
    }
    if (!recovered) {
      // 40 秒仍未恢复：保持 fail-closed（不回落直连），由用户决定继续等待或点「立即恢复网络」
      try { await getKillSwitch().reengageIfNeeded() } catch { /* ignore */ }
      emitKillSwitchStatus()
      coreState.logs.push('[kill-switch] 内核未在 40 秒内恢复：继续保持断网保护，不回落直连')
    }
    return
  }
  try {
    // 快照只保留原始基线；崩溃瞬间先把系统代理还原，避免流量打进死端口
    if (!loadSnapshot()) saveSnapshot(await baselineSnapshot(await snapshotServices()))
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
let ruleProviderTimer: any = null
let ruleProviderKick: any = null
let ruleProviderBusy = false
const ruleProviderRunNames = new Set<string>()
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

async function emitEventScripts(event: string, payload: Record<string, any> = {}): Promise<any[]> {
  const out: any[] = []
  const scripts = (loadSettings().scripts || []).filter((s: any) => s.enabled && s.type === 'event')
  for (const sc of scripts) {
    if (sc.pattern) {
      let hit = false
      try { hit = new RegExp(sc.pattern).test(event) } catch { hit = event.includes(sc.pattern) }
      if (!hit) continue
    }
    try {
      const r = await runEventScriptAsync(sc, event, payload, { store: scriptStore(), onNotify: (t, sub) => notify(t, sub, !!loadSettings().notify) })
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
        void (async () => {
          try {
            const r = await runScriptAsync(sc.code, { $environment: { system: 'macOS', language: 'zh-CN' } }, { store: scriptStore(), onNotify: (t, sub) => notify(t, sub, !!loadSettings().notify) })
            console.log('[cron] ' + sc.name + ' ok=' + r.ok + (r.error ? ' err=' + r.error : ''))
          } catch (e) { console.error('[cron]', e) }
        })()
        if (cronTimers.get(sc.id) === timer) arm()
      }, d)
      cronTimers.set(sc.id, timer)
    }
    arm()
  }
  cronState = state
}

/** 窗口底色跟随系统外观：深色模式用深底，避免启动/缩放时闪白（HIG：Respect system appearance） */
function windowBgColor(): string {
  try { return nativeTheme.shouldUseDarkColors ? '#1C1C1E' : '#F7F7F8' } catch { return '#F7F7F8' }
}
let themeBgHooked = false


/** Studio 启动流程：连接原生壳已在运行的 mihomo/sing-box 控制器，复用其节点/配置/流，不另起内核与托盘 */
function triggerStudioLeakDrill(): void {
  const fire = (): void => {
    setTimeout(() => {
      if (win && !win.isDestroyed()) {
        if (win.isMinimized()) win.restore()
        win.show(); win.focus()
        win.webContents.send('evt:leak-drill')
      }
    }, 1500)
  }
  if (win && !win.isDestroyed()) {
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', fire)
    else fire()
  }
}

/** Studio 不自己跑 writeConfig，必须从共享 settings.json + controller.secret 同步控制器/混合端口、内核类型与脚本鉴权，避免连到默认 9090 或漏带 Bearer 头 */
function syncStudioCorePortsFromSettings(): void {
  try {
    const s = loadSettings()
    const cp = Number(s.controllerPort) || 9090
    const mp = Number(s.mixedPort) || DEFAULT_MIXED_PORT
    setControllerPort(cp)
    setMixedPort(mp)
    setKernel(s.kernel)
    setScriptProxyPort(mp)
    setScriptControllerAuth(cp, String(getControllerSecret() || ''))
  } catch { /* ignore */ }
}

async function bootStudio(): Promise<void> {
  traceStartup('studio-boot-begin')
  syncStudioCorePortsFromSettings()
  let attached = false
  try {
    const v = await apiGet('/version')
    if (v && v.version) {
      attached = true
      coreState.running = true
      coreState.version = String(v.version || '')
    }
  } catch { attached = false }
  // 从原生壳读取精确 PID（sing-box SIGHUP 热重载与界面显示需要）
  try {
    const st = await nativeControlRequest('/status', 'GET', null, 6000)
    if (st.json) {
      if (Number(st.json.corePid) > 0) coreState.pid = Number(st.json.corePid)
      if (!attached && st.json.coreRunning) { attached = true; coreState.running = true; coreState.version = String(st.json.coreVersion || '') }
    }
  } catch { /* 原生壳稍晚启动时由后台轮询补齐 */ }
  if (attached) {
    try { setScripts(buildEffectiveScripts(loadSettings())); syncCronScheduler() } catch { /* ignore */ }
    try { setRewriteConfig(buildEffectiveRewrites(loadSettings())) } catch { /* ignore */ }
    try { startStreams() } catch { /* ignore */ }
    setDnsLogConfig(!!loadSettings().dnsLog, [...(loadSettings().dns?.nameserver || []), ...(loadSettings().dns?.fallback || [])])
    try {
      const ms = loadSettings().mitm
      if (ms?.enable) { applyEffectiveMitmHostnames(); await startMitm(app.getPath('userData'), loadSettings().mixedPort) }
    } catch { /* ignore */ }
  }
  // 外部内核状态同步：每 4s 探一次控制器（仅 Studio 打开期间运行），保证原生壳侧断开/连接后 UI 状态一致
  const syncTimer = setInterval(async () => {
    syncStudioCorePortsFromSettings()
    try {
      const v = await apiGet('/version')
      const was = coreState.running
      if (v && v.version) { coreState.running = true; coreState.version = String(v.version || '') }
      if (!was && coreState.running && win && !win.isDestroyed()) win.webContents.send('evt:core-running', true)
    } catch {
      if (coreState.running) { coreState.running = false; if (win && !win.isDestroyed()) win.webContents.send('evt:core-running', false) }
    }
    try {
      const st = await nativeControlRequest('/status', 'GET', null, 4000)
      if (st.json && Number(st.json.corePid) > 0) coreState.pid = Number(st.json.corePid)
    } catch { /* ignore */ }
  }, 4000)
  ;(syncTimer as any).unref?.()
  try { applyRemoteLinkService() } catch { /* ignore */ }
  const bootUrl = (process.argv || []).find(a => isSchemeUrl(a))
  if (bootUrl) setTimeout(() => handleSchemeUrl(bootUrl), 600)
  if ((process.argv || []).includes('--leak-drill')) triggerStudioLeakDrill()
  traceStartup('studio-boot-ready')
}

function createWindow(): void {
  traceStartup('createWindow-enter')
  if (!themeBgHooked) {
    themeBgHooked = true
    try { nativeTheme.on('updated', () => { if (win && !win.isDestroyed()) { try { win.setBackgroundColor(windowBgColor()) } catch { /* ignore */ } } }) } catch { /* ignore */ }
  }
  // 取屏幕可用区（拿不到就退回 iPhone 18 逻辑尺寸，渲染层会再等比缩放）
  let workArea = { width: 1440, height: 900 }
  try { workArea = screen.getPrimaryDisplay().workAreaSize } catch { /* 用默认值 */ }
  // 高级工具箱：始终使用桌面玻璃侧栏布局，不再作为第二套手机式控制台出现
  let startWide = isStudio
  if (!isStudio) {
    if (process.platform !== 'darwin') {
      // Windows / Linux 桌面端默认直接进入宽屏桌面布局，不再套 iPhone 窄窗机身
      startWide = true
    } else {
      try { startWide = !!(loadSettings() as any).wideLayout } catch { /* 读不到设置按窄窗启动 */ }
    }
  }
  const wideWidth = Math.min(1220, Math.max(980, workArea.width - 60))
  const wideHeight = Math.min(840, Math.max(600, workArea.height - 70))
  // 从原生宽屏主窗口切入时沿用同一位置与尺寸，观感上是同一个窗口切换到了高级工具；窄窗主窗口则展开为居中桌面面板
  let studioFrame: { x: number; y: number; width: number; height: number } | null = null
  if (isStudio) {
    const raw = String(process.env.IMROCKET_STUDIO_FRAME || '').split(',').map((n) => Number(n))
    if (raw.length === 4 && raw.every((n) => Number.isFinite(n)) && raw[2] >= 960 && raw[3] >= 600) {
      studioFrame = { x: Math.round(raw[0]), y: Math.round(raw[1]), width: Math.round(raw[2]), height: Math.round(raw[3]) }
    }
  }
  const desktopIconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png'
  const desktopIconPath = path.join(process.resourcesPath || '', desktopIconFile)
  win = new BrowserWindow({
    // 标准模式：iPhone 18 逻辑尺寸 402×874 + 机身边框 11×2 = 424×896；
    // 宽屏桌面模式：液态玻璃侧栏 + 主内容区，默认 1220×840，可自由缩放/最大化
    ...(studioFrame ? { x: studioFrame.x, y: studioFrame.y } : {}),
    width: studioFrame ? studioFrame.width : (startWide ? wideWidth : Math.min(424, Math.max(360, workArea.width - 80))),
    height: studioFrame ? studioFrame.height : (startWide ? wideHeight : Math.min(896, Math.max(560, workArea.height - 40))),
    minWidth: startWide ? 960 : 360,
    minHeight: startWide ? 600 : 520,
    resizable: true,
    maximizable: startWide,
    title: isStudio ? 'iMrocket · 高级工具' : 'iMrocket',
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 8 } }
      : { frame: true, autoHideMenuBar: true, ...(fs.existsSync(desktopIconPath) ? { icon: desktopIconPath } : {}) }),
    transparent: false,
    show: false,
    backgroundColor: windowBgColor(),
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
    // 窗口先隐藏创建，必须允许隐藏期渲染才能触发 ready-to-show；首帧完成后再显示，避免白屏闪现
    paintWhenInitiallyHidden: true,
    // 减少 GPU 内存占用
    useContentSize: true
  })
  traceStartup('browserwindow-built')
  win.webContents.once('dom-ready', () => traceStartup('renderer-dom-ready'))
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) win.loadURL(devUrl + (isStudio ? (devUrl.includes('?') ? '&' : '?') + 'toolbox=1' : ''))
  else win.loadFile(path.join(__dirname, '../renderer/index.html'), isStudio ? { query: { toolbox: '1' } } : undefined)
  // 未显式指定位置时居中显示：高级工具箱与 Windows/Linux 主窗口首次启动都居中，避免弹在最左上角
  if ((isStudio || process.platform !== 'darwin') && !studioFrame) { try { win.center() } catch { /* ignore */ } }
  // 隐藏创建 → 首帧绘制完成后显示，避免白屏/默认底色闪现；兜底 2 秒后必显示，防止异常时窗口永不出现
  let revealed = false
  const revealWindow = (): void => {
    if (revealed || !win || win.isDestroyed()) return
    revealed = true
    try { win.show() } catch { /* ignore */ }
    traceStartup('window-shown')
  }
  win.once('ready-to-show', () => { traceStartup('ready-to-show'); revealWindow() })
  win.webContents.once('did-finish-load', () => traceStartup('did-finish-load'))
  const revealFallback = setTimeout(revealWindow, 2000)
  revealFallback.unref?.()
  win.on('closed', () => { if (win) win = null })
  win.on('close', (e) => {
    // 关闭窗口（点红叉）只收起窗口到后台，不退出进程：保证内核更新下载、脚本/重写等后台任务永不中断。
    // 需要真正退出时走 ⌘Q / 托盘退出 / 原生壳 QUIT 指令（quitting=true）。
    if (!quitting) {
      e.preventDefault()
      try { win?.hide() } catch { /* ignore */ }
      app.quit()
    }
  })
}

function applyWindowLayout(on: boolean): boolean {
  if (!win || win.isDestroyed()) return false
  if (isStudio) on = true // 高级工具箱始终是桌面侧栏形态
  if (process.platform !== 'darwin') on = true // Windows / Linux 始终保持桌面宽屏布局
  let maxW = 1440, maxH = 900
  try { const wa = screen.getPrimaryDisplay().workAreaSize; maxW = wa.width; maxH = wa.height } catch { /* 用默认值 */ }
  try {
    if (on) {
      win.setMaximizable(true)
      win.setMinimumSize(960, 600)
      const width = Math.min(1220, Math.max(980, maxW - 60))
      const height = Math.min(840, Math.max(600, maxH - 70))
      win.setSize(width, height, true)
    } else {
      win.setMaximizable(false)
      win.setMinimumSize(360, 520)
      win.setSize(424, Math.min(896, Math.max(560, maxH - 40)), true)
    }
    win.center()
  } catch { return false }
  return true
}

// ---- 场景（手册 §376 / §346）：按当前网络连接类型自动切换路由模式 / 节点或分组 / 配置文件 ----
let netCtx: NetContext = emptyNetContext()
let netSceneSig = ''
let routeMonitor: RouteMonitor | null = null
let netSceneFallbackTimer: ReturnType<typeof setInterval> | null = null
let netSceneLastTrigger = ''
let netSceneTriggerCount = 0
const NET_SCENE_FALLBACK_MS = 60_000

function detectNetContextNow(): NetContext {
  // 场景探测当前只实现了 macOS route/ipconfig 解析；其他平台返回空上下文，不把异常探测当成断网场景
  if (process.platform !== 'darwin') return emptyNetContext()
  return readNetworkContext((cmd, args) => execFileSync(cmd === 'route' ? '/sbin/route' : cmd === 'ifconfig' ? '/sbin/ifconfig' : cmd === 'ipconfig' ? '/usr/sbin/ipconfig' : cmd, args, { encoding: 'utf-8', timeout: 3000 }) as unknown as string)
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

/**
 * v0.9.0：把路由模式推给内核。
 * mihomo 支持 PATCH /configs {mode} 热切；sing-box 的 clash_api 对该 PATCH 是空操作（实测返回 204 但 mode 不变），
 * 因此 sing-box 下走「重写 config.json（withSceneMode 会按当前网络/模式生成 route.final 与规则）+ 热载」。
 */
async function applyModeToCore(mode: string): Promise<void> {
  if (getKernel() === 'singbox') {
    writeConfig()
    if (coreState.running) await reloadConfig()
    return
  }
  await apiRequest('PATCH', '/configs', { mode })
}

/** 把命中场景应用到内核：PATCH mode +（可选）把 PROXY 组切到指定节点/分组 */
async function applyNetScene(scene: NetScene | null): Promise<void> {
  const s = loadSettings()
  if (s.mode !== 'scene') return
  if (scene && scene.profileId) await applyProfileForScene(scene.profileId)
  const plan = sceneApplyPlan(scene)
  try { await applyModeToCore(plan.mode) } catch { /* 内核没启动：下次启动会读配置里已解析的 mode */ }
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
  if (!apply || s.mode !== 'scene') {
    // 非场景模式不保留旧签名：下次切回场景模式时必重新应用命中场景
    if (s.mode !== 'scene') netSceneSig = ''
    return { ctx: netCtx, scene, effectiveMode }
  }
  const sig = [scene ? scene.id : '', effectiveMode, (scene && scene.targetType) || '', (scene && scene.targetName) || '', (scene && scene.profileId) || ''].join('|')
  if (sig !== netSceneSig) {
    netSceneSig = sig
    await applyNetScene(scene)
  }
  return { ctx: netCtx, scene, effectiveMode }
}

/** 只有「场景模式 + 至少一个场景」才需要监听网络路径变化，普通模式不常驻任何监听进程 */
function netSceneWatcherDesired(): boolean {
  if (quitting) return false
  try {
    const s = loadSettings()
    return s.mode === 'scene' && Array.isArray(s.netScenes) && s.netScenes.length > 0
  } catch { return false }
}

/** 事件驱动的场景监测状态（给 ScenesView / 诊断包展示，纯只读） */
function getNetSceneWatchState(): Record<string, unknown> {
  const desired = netSceneWatcherDesired()
  return {
    active: desired,
    eventSource: 'route-monitor',
    route: routeMonitor ? routeMonitor.getStats() : null,
    fallbackSec: Math.round(NET_SCENE_FALLBACK_MS / 1000),
    lastTrigger: netSceneLastTrigger,
    triggerCount: netSceneTriggerCount
  }
}

/**
 * 场景监测（v0.4.2 事件驱动）：
 *  - 主事件源：`route -n monitor` 路由套接字流，切 Wi-Fi / 插拔网线 / 换蜂窝时内核会立即输出 RTM_IFINFO /
 *    RTM_NEWADDR / RTM_DELADDR / RTM_ADD / RTM_DELETE / RTM_CHANGE，经去抖合并后立即重新识别场景；
 *  - 兜底：每 60 秒低频复核一次（防止极端情况下事件丢失）；子进程异常退出由 RouteMonitor 指数退避自愈；
 *  - 非场景模式 / 无场景：彻底停止监听子进程与定时器，零常驻开销。
 */
function ensureNetSceneWatcher(): void {
  if (isStudio) return // 场景监听由原生壳托管
  if (!netSceneWatcherDesired()) {
    if (routeMonitor) { try { routeMonitor.stop() } catch { /* ignore */ } routeMonitor = null }
    if (netSceneFallbackTimer) { clearInterval(netSceneFallbackTimer); netSceneFallbackTimer = null }
    return
  }
  if (!routeMonitor) {
    routeMonitor = createRouteMonitor({
      onTrigger: (reason) => {
        netSceneLastTrigger = reason
        netSceneTriggerCount++
        try { coreState.logs.push('[scene] 网络路径变化（' + reason + '），重新识别场景') } catch { /* ignore */ }
        if (netSceneWatcherDesired()) void refreshNetScene(true).catch(() => { /* 刷新失败不影响下一次事件 */ })
      },
      log: (m) => { try { coreState.logs.push('[scene] ' + m) } catch { /* ignore */ } }
    })
  }
  routeMonitor.start()
  if (!netSceneFallbackTimer) {
    netSceneFallbackTimer = setInterval(() => {
      if (!netSceneWatcherDesired()) { ensureNetSceneWatcher(); return }
      void refreshNetScene(true).catch(() => { /* 兜底复核失败忽略 */ })
    }, NET_SCENE_FALLBACK_MS)
    ;(netSceneFallbackTimer as any).unref?.()
  }
}

function startNetSceneWatcher(): void { ensureNetSceneWatcher() }
function stopNetSceneWatcher(): void {
  if (routeMonitor) { try { routeMonitor.stop() } catch { /* ignore */ } routeMonitor = null }
  if (netSceneFallbackTimer) { clearInterval(netSceneFallbackTimer); netSceneFallbackTimer = null }
}

// ---- 长稳监测（v0.4.2）：每分钟采样内存/句柄/事件循环延迟/内核状态，72 小时环形落盘 ----
let soakState: SoakState = emptySoakState()
let soakTimer: ReturnType<typeof setInterval> | null = null
let soakLoopDelay: ReturnType<typeof monitorEventLoopDelay> | null = null
let soakDirty = 0
function soakFile(): string { return path.join(app.getPath('userData'), 'soak-stats.json') }
function soakCrashBytes(): number {
  let total = 0
  for (const name of ['crash.log', 'crash.log.1']) {
    try { total += fs.statSync(path.join(app.getPath('userData'), 'logs', name)).size } catch { /* 文件不存在 */ }
  }
  return total
}
function loadSoakStateFromDisk(): SoakState {
  try { return sanitizeSoakState(JSON.parse(fs.readFileSync(soakFile(), 'utf-8'))) } catch { return emptySoakState() }
}
function saveSoakState(force = false): void {
  if (!force && soakDirty < 10) return
  try { writeJsonAtomic(soakFile(), soakState) } catch { /* 磁盘满/只读不影响运行 */ }
  soakDirty = 0
}
function takeSoakSample(force = false): void {
  const now = Date.now()
  const last = soakState.samples.length ? soakState.samples[soakState.samples.length - 1].t : 0
  if (!force && !shouldSample(last, now, SOAK_INTERVAL_MS)) return
  let lag = 0
  try {
    if (soakLoopDelay) { lag = soakLoopDelay.percentile(95) / 1e6; soakLoopDelay.reset() }
  } catch { lag = 0 }
  const sample = collectProcessSample({ core: !!coreState.running, crashBytes: soakCrashBytes(), now })
  sample.lagMs = Math.round(Math.max(0, lag) * 100) / 100
  const next = appendSoakSample(soakState, sample)
  if (next.samples.length !== soakState.samples.length || next.samples[next.samples.length - 1].t !== sample.t) { /* 新样本 */ }
  soakState = next
  soakDirty++
  saveSoakState(false)
}
function startSoakMonitor(): void {
  soakState = loadSoakStateFromDisk()
  try {
    soakLoopDelay = monitorEventLoopDelay({ resolution: 20 })
    soakLoopDelay.enable()
  } catch { soakLoopDelay = null }
  takeSoakSample(true)
  saveSoakState(true)
  if (soakTimer) clearInterval(soakTimer)
  soakTimer = setInterval(() => takeSoakSample(false), 10_000) // 每 10s 检查是否满 60s，避免系统睡眠导致定时器漂移漏采
  ;(soakTimer as any).unref?.()
}
function stopSoakMonitor(): void {
  if (soakTimer) { clearInterval(soakTimer); soakTimer = null }
  try { if (soakLoopDelay) soakLoopDelay.disable() } catch { /* ignore */ }
  soakLoopDelay = null
  saveSoakState(true)
}
function getSoakStats(): Record<string, unknown> {
  return {
    ...summarizeSoak(soakState),
    enabled: !!soakTimer,
    intervalSec: Math.round(SOAK_INTERVAL_MS / 1000),
    retentionHours: Math.round(SOAK_RETENTION_MS / 3600000),
    maxSamples: SOAK_MAX_SAMPLES,
    file: soakFile(),
    recent: soakState.samples.slice(-60)
  }
}

/** v0.9.0：按 settings.kernel 同步主进程当前内核（非法值由 normalizeKernel 归一化为 mihomo） */
function syncKernelFromSettings(): void {
  try { setKernel(loadSettings().kernel) } catch { setKernel('mihomo') }
}
/** sing-box 配置生成报告（未映射节点/规则/说明），供日志/设置页展示，不假装支持 */
let lastSingboxReport: any = null

function writeConfig(): number {
  // mode='scene' 时按当前网络命中场景解析成 rule/global/direct（mihomo 只认这三种）
  const settings = withSceneMode(loadSettings(), netCtx)
  // v0.9.0：内核选择写入 core 模块，决定二进制/配置路径/校验方式（mihomo config.yaml / sing-box config.json）
  setKernel(settings.kernel)
  const kernel = getKernel()
  // 仅注入到本次内存副本用于生成配置，不写回 settings.json
  ;(settings as any).controllerSecret = getControllerSecret()
  setControllerPort(Number(settings.controllerPort) || 9090)
  setMixedPort(Number(settings.mixedPort) || 7897)
  setScriptProxyPort(Number(settings.mixedPort) || 7897)
  setScriptControllerAuth(Number(settings.controllerPort) || 9090, String(getControllerSecret() || ''))
  const subs = loadSubs()
  let config = ''
  let proxyCount = 0
  if (kernel === 'singbox') {
    const built = rebuildAllSingbox(subs, settings)
    config = built.config
    proxyCount = built.proxyCount
    const rep = built.report
    lastSingboxReport = rep
    coreState.logs.push('[singbox] 已生成 config.json：' + rep.proxyCount + ' 个节点出站 / ' + rep.ruleCount + ' 条分流规则 / 兜底 ' + rep.final + '（模式 ' + rep.mode + '）')
    if (rep.unsupportedProxies.length) coreState.logs.push('[singbox] 跳过 ' + rep.unsupportedProxies.length + ' 个未映射节点：' + rep.unsupportedProxies.slice(0, 6).map((x: any) => x.name + '（' + x.reason + '）').join('；') + (rep.unsupportedProxies.length > 6 ? ' 等' : ''))
    if (rep.unsupportedRules.length) coreState.logs.push('[singbox] 跳过 ' + rep.unsupportedRules.length + ' 条未映射规则：' + rep.unsupportedRules.slice(0, 6).map((x: any) => x.rule + '（' + x.reason + '）').join('；') + (rep.unsupportedRules.length > 6 ? ' 等' : ''))
    for (const n of rep.notes) coreState.logs.push('[singbox] ' + n)
    if (coreState.logs.length > 500) coreState.logs.splice(0, coreState.logs.length - 500)
  } else {
    lastSingboxReport = null
    const built = rebuildAll(subs, settings)
    config = built.config
    proxyCount = built.proxyCount
  }
  lastProxyCount = proxyCount
  fs.mkdirSync(path.dirname(configPath()), { recursive: true })
  // 原子写 + 备份：配置写坏一半 = 内核起不来 = 系统代理指着死端口 = 整机断网。
  // 内容完全一致时跳过写盘（省掉每次启动的 fsync + 备份 + 回读，也减少磁盘磨损）
  let oldConfig = ''
  try { oldConfig = fs.readFileSync(configPath(), 'utf-8') } catch { /* 首次启动没有旧配置 */ }
  if (oldConfig !== config) writeWithBackup(configPath(), config)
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
  try { fs.mkdirSync(path.dirname(scriptCachePath()), { recursive: true }); fs.writeFileSync(scriptCachePath(), JSON.stringify(cache), { encoding: 'utf-8', mode: 0o600 }); try { fs.chmodSync(scriptCachePath(), 0o600) } catch { /* ignore */ } } catch { /* ignore */ }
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
      enabled: true,
      moduleMeta: entryModuleInfo(e),
      arguments: e.arguments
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
  try {
    config = getKernel() === 'singbox' ? rebuildAllSingbox(loadSubs(), next).config : rebuildAll(loadSubs(), next).config
  } catch (e: any) { return '配置构建失败：' + String(e && e.message || e) }
  return validateConfigText(config)
}

async function applyConfigHot(): Promise<number> {
  const p = configPath()
  let old = ''
  try { old = fs.readFileSync(p, 'utf-8') } catch { /* 首次无旧配置 */ }
  const count = writeConfig()
  if (isStudio) {
    // Studio 改配置：内核由原生壳持有，只热重载或让原生壳拉起，绝不本地 spawn / stopCore
    if (coreState.running) {
      try { await reloadConfig() } catch (e: any) { throw new Error('配置热重载失败：' + String((e && e.message) || e)) }
    } else {
      await callNativeAction('/on', null, 90000)
      coreState.running = true
      try { startStreams() } catch { /* ignore */ }
    }
    return count
  }
  // 内核没跑：只能启动（TUN 开启前先过安全护栏，被外部接管则回退普通模式）
  if (!coreState.running) {
    await startCoreBySettings()
    setDnsLogConfig(!!loadSettings().dnsLog, [...(loadSettings().dns?.nameserver || []), ...(loadSettings().dns?.fallback || [])])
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
  // 删空最后一个订阅/节点后自动关闭 TUN，再按自动模式释放系统代理
  if (count <= 0 && loadSettings().tun?.enable) {
    try { await setTunSetting(false, undefined, { skipAutoProxy: true }) } catch (e: any) {
      coreState.logs.push('[tun] 节点清空后关闭 TUN 失败：' + String((e && e.message) || e))
    }
  }
  // 新增首个订阅后自动接管系统代理；节点删空时自动释放（保持系统设置不被空配置占用）
  if (!loadSettings().tun?.enable) await ensureAutoSystemProxy()
  await restorePinnedSelection()
  refreshTrayMenu(() => win)
  return count
}
/** 同步托盘状态：内核在跑且有节点 → 托盘 LOGO 变红；否则恢复原色。连接/断开后立即调用，另有 8s 轮询兜底。 */
async function syncTrayState(): Promise<void> {
  // 未创建托盘（Studio / 原生壳托管 / 已关闭托盘）时直接返回，不做任何控制器 HTTP 请求
  if (!hasTray()) return
  const tunOn = !!loadSettings().tun?.enable
  if (!coreState.running) {
    setTrayProxies(null)
    setTrayState({ running: false, hasNode: false, up: 0, down: 0, tun: tunOn, pinned: false })
    return
  }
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
      tun: tunOn,
      pinned: !!pinnedNodeName()
    })
  } catch {
    setTrayProxies(null)
    setTrayState({
      running: coreState.running,
      hasNode: false,
      up: 0,
      down: 0,
      tun: tunOn,
      pinned: !!pinnedNodeName()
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


/** 当前手动锁定的节点名（空串=未锁定，允许智能选优/自动切换） */
function pinnedNodeName(): string {
  const raw = (loadSettings() as any).pinnedNode
  return typeof raw === 'string' ? raw.trim() : ''
}

/** 递归解析策略组最终叶子节点，跳过内置策略与组名 */
function resolveProxyLeaf(dict: Record<string, any>, name: string): string {
  let cur = name
  const seen = new Set<string>()
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    const obj = dict[cur]
    if (!obj || !Array.isArray(obj.all)) return cur
    if (!obj.now) return cur
    cur = String(obj.now)
  }
  return cur
}

const PROXY_SPECIAL_NAMES = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'GLOBAL'])

/** 收集一组策略成员里的所有真实叶子节点 */
function collectProxyLeaves(dict: Record<string, any>, names: string[], seen: Set<string>, out: string[]): void {
  for (const n of names) {
    if (!n || PROXY_SPECIAL_NAMES.has(n)) continue
    const obj = dict[n]
    if (!obj) continue
    if (Array.isArray(obj.all)) {
      if (seen.has(n)) continue
      seen.add(n)
      collectProxyLeaves(dict, obj.all.map(String), seen, out)
    } else if (!out.includes(n)) {
      out.push(n)
    }
  }
}

/** 把主组重新切回已锁定节点；启动、热重载、订阅重建后都调用 */
async function restorePinnedSelection(): Promise<boolean> {
  const pin = pinnedNodeName()
  if (!pin || !coreState.running) return false
  try {
    const r = await apiGet('/proxies')
    const dict = (r && r.proxies) || {}
    const g = dict['PROXY']
    if (!g || g.type !== 'Selector' || !Array.isArray(g.all) || !g.all.includes(pin)) return false
    if (String(g.now || '') === pin) return true
    await apiRequest('PUT', '/proxies/PROXY', { name: pin })
    await syncProxiesAfterSwitch(false)
    return true
  } catch { return false }
}

/** 设置变更后按需重建配置（内核未运行只落盘，绝不因为切换锁定状态意外拉起内核） */
async function applyConfigIfRunning(): Promise<void> {
  if (coreState.running) await applyConfigHot()
  else writeConfig()
  await restorePinnedSelection()
}

/** 按当前 pinnedNode 同步内核配置与选中项；解锁后按智能选优策略恢复自动 */
async function syncPinnedNodeState(pinRaw: string): Promise<void> {
  const pin = String(pinRaw || '').trim()
  if (pin) {
  let proxies: any = null
  try { proxies = await apiGet('/proxies') } catch { proxies = null }
  let g = proxies && proxies.proxies ? proxies.proxies['PROXY'] : null
  if (!g || g.type !== 'Selector' || !Array.isArray(g.all) || !g.all.includes(pin)) {
    if (coreState.running) {
      try { await applyConfigHot() } catch { /* 配置热重载失败时保留磁盘设置，下次启动生效 */ }
    } else {
      writeConfig()
    }
    try {
      const r = await apiGet('/proxies')
      g = r && r.proxies ? r.proxies['PROXY'] : null
    } catch { /* ignore */ }
  }
  if (g && g.type === 'Selector' && Array.isArray(g.all) && g.all.includes(pin)) {
    try {
      if (String(g.now || '') !== pin) await apiRequest('PUT', '/proxies/PROXY', { name: pin })
    } catch { /* PUT 失败时保留设置，下次重建会恢复 */ }
  }
  await syncProxiesAfterSwitch(true, 'pin', 'PROXY', pin)
    return
  }
  await applyConfigIfRunning()
  const st: any = loadSettings()
  if (coreState.running) {
    // 热载/重启会从 cache.db 恢复旧选中节点（可能是刚解锁的死节点）：先切回 AUTO 安全兜底，再实测选优
    try {
      const all: any = await apiGet('/proxies')
      const g = all && all.proxies ? all.proxies['PROXY'] : null
      if (g && g.type === 'Selector' && Array.isArray(g.all) && g.all.includes('AUTO') && String(g.now || '') !== 'AUTO') {
        await apiRequest('PUT', '/proxies/PROXY', { name: 'AUTO' })
        await syncProxiesAfterSwitch(false)
      }
    } catch { /* AUTO 预设失败不阻断后续选优 */ }
  }
  if (coreState.running && (st.smartPickGroup || st.smartPickCross)) {
    try { await smartPickNow(true) } catch { /* 选优失败不阻断解锁，保留 AUTO 兜底 */ }
  }
  await syncProxiesAfterSwitch(true, 'unpin', 'PROXY', '')
}

/** 把某个真实节点设为锁定节点 */
async function lockNodeForUser(name: string): Promise<boolean> {
  const pin = String(name || '').trim()
  if (!pin) return false
  updateSettings((cur: any) => ({ ...cur, pinnedNode: pin }))
  await syncPinnedNodeState(pin)
  return true
}

/** 解除锁定：恢复智能选优策略 */
async function unlockNodeForUser(): Promise<void> {
  if (!pinnedNodeName()) return
  updateSettings((cur: any) => ({ ...cur, pinnedNode: '' }))
  await syncPinnedNodeState('')
}

/** 统一处理主组手动选择：选到真实节点即锁定；选到 AUTO/分组则解除锁定，交给自动策略 */
async function handleProxySelection(group: string, name: string): Promise<any> {
  const g = String(group || 'PROXY')
  const target = String(name || '').trim()
  if (g === 'PROXY' && target) {
    let isLeaf = false
    try {
      const all = await apiGet('/proxies')
      const p = all && all.proxies ? all.proxies[target] : null
      isLeaf = !!p && !Array.isArray(p.all) && !PROXY_SPECIAL_NAMES.has(target)
    } catch { /* ignore */ }
    if (isLeaf) {
      updateSettings((cur: any) => ({ ...cur, pinnedNode: target }))
      await syncPinnedNodeState(target)
      return { ok: true, pinnedNode: target }
    }
    if (pinnedNodeName()) {
      updateSettings((cur: any) => ({ ...cur, pinnedNode: '' }))
    }
  }
  const r = await apiRequest('PUT', '/proxies/' + encodeURIComponent(g), { name: target })
  await syncProxiesAfterSwitch(false)
  return r
}

let smartPickPendingName = ''
let smartPickPendingAt = 0
let lastAutoSmartPickAt = 0

/** 在 Electron 桌面端补上智能选优执行：组内 / 跨组 / 同时开启按 Mac 原生策略执行 */
async function smartPickNow(manual = false): Promise<{ ok: boolean; name?: string; delay?: number; message?: string }> {
  if (!coreState.running) return { ok: false, message: '内核未运行' }
  if (!manual && pinnedNodeName()) return { ok: false, message: '节点已锁定' }
  const st: any = loadSettings()
  const groupMode = !!st.smartPickGroup || manual
  const crossMode = !!st.smartPickCross || manual
  if (!groupMode && !crossMode) return { ok: false, message: '未开启智能选优' }
  let all: any
  try { all = await apiGet('/proxies') } catch (e: any) { return { ok: false, message: String(e && e.message || e) } }
  const dict = (all && all.proxies) || {}
  const proxy = dict['PROXY']
  if (!proxy || !Array.isArray(proxy.all)) return { ok: false, message: '没有可选策略组' }
  if (proxy.type !== 'Selector' && !manual) return { ok: false, message: '自动组由内核自行选优' }
  const curLeaf = resolveProxyLeaf(dict, String(proxy.now || ''))
  const groupLeaves: Array<[string, string[]]> = []
  for (const n of proxy.all.map(String)) {
    const obj = dict[n]
    if (!obj || !Array.isArray(obj.all)) continue
    const leaves: string[] = []
    collectProxyLeaves(dict, obj.all.map(String), new Set([n]), leaves)
    if (leaves.length) groupLeaves.push([n, leaves])
  }
  const allLeaves: string[] = []
  collectProxyLeaves(dict, proxy.all.map(String), new Set(), allLeaves)
  let candidates: string[]
  if (crossMode && !groupMode) candidates = allLeaves
  else if (groupMode && !crossMode) {
    const hit = groupLeaves.find(([gn, leaves]) => gn === String(proxy.now || '') || leaves.includes(curLeaf))
    candidates = hit ? hit[1] : allLeaves
  } else {
    candidates = allLeaves
  }
  candidates = Array.from(new Set(candidates.filter((n) => n && n !== curLeaf)))
  if (!candidates.length) return { ok: false, message: '没有可测速候选节点' }
  const limit = manual ? 32 : 12
  if (candidates.length > limit) {
    const ordered = curLeaf ? [curLeaf, ...candidates.filter((n) => n !== curLeaf)] : candidates
    candidates = ordered.slice(1, limit + 1)
  }
  const u = st.delayTestUrl || DEFAULT_DELAY_TEST_URL
  const tmo = Math.max(1, Number(st.delayTestTimeout) || 5) * 1000
  const measure = async (name: string): Promise<number> => {
    try {
      const d = await apiGet('/proxies/' + encodeURIComponent(name) + '/delay?timeout=' + tmo + '&url=' + encodeURIComponent(u), Math.max(8000, tmo + 3000))
      return d && typeof d.delay === 'number' && d.delay > 0 ? d.delay : -1
    } catch { return -1 }
  }
  const delays = new Map<string, number>()
  for (let i = 0; i < candidates.length; i += 6) {
    const batch = candidates.slice(i, i + 6)
    const vals = await Promise.all(batch.map((n) => measure(n)))
    batch.forEach((n, idx) => { if (vals[idx] > 0) delays.set(n, vals[idx]) })
  }
  if (!delays.size) return { ok: false, message: '没有可用节点' }
  let bestName = ''
  let bestDelay = Infinity
  for (const [n, d] of delays) if (d < bestDelay) { bestName = n; bestDelay = d }
  if (!bestName) return { ok: false, message: '没有可用节点' }
  if (!manual) {
    const curDelay = delays.get(curLeaf) ?? (curLeaf ? await measure(curLeaf) : -1)
    if (curDelay > 0 && !(bestDelay <= curDelay * 0.78)) {
      smartPickPendingName = ''
      smartPickPendingAt = 0
      return { ok: true, name: curLeaf || bestName, delay: curDelay }
    }
    const now = Date.now()
    if (smartPickPendingName !== bestName || now - smartPickPendingAt > 15 * 60 * 1000) {
      smartPickPendingName = bestName
      smartPickPendingAt = now
      return { ok: true, name: curLeaf || bestName, delay: curDelay > 0 ? curDelay : bestDelay }
    }
    smartPickPendingName = ''
    smartPickPendingAt = 0
  }
  if (proxy.type === 'Selector') {
    await apiRequest('PUT', '/proxies/PROXY', { name: bestName })
    await syncProxiesAfterSwitch(false)
  }
  // 组内 + 跨组同时开启：各一级分组也切到组内最快
  if (groupMode && crossMode && !manual) {
    for (const [gn, leaves] of groupLeaves) {
      const obj = dict[gn]
      if (!obj || obj.type !== 'Selector') continue
      let subBest = ''
      let subDelay = Infinity
      for (const n of leaves) {
        const d = delays.get(n)
        if (typeof d === 'number' && d < subDelay) { subBest = n; subDelay = d }
      }
      if (subBest && String(obj.now || '') !== subBest) {
        try { await apiRequest('PUT', '/proxies/' + encodeURIComponent(gn), { name: subBest }) } catch { /* ignore */ }
      }
    }
  }
  return { ok: true, name: bestName, delay: bestDelay }
}

/** 后台智能选优巡检：节点锁定或未开启时完全跳过，避免改到用户固定 IP */
function startSmartPickTimer(): void {
  let timer: NodeJS.Timeout | null = null
  const tick = async () => {
    try {
      if (!coreState.running || pinnedNodeName()) return
      const st: any = loadSettings()
      if (!(st.smartPickGroup || st.smartPickCross)) return
      const now = Date.now()
      if (!smartPickPendingName && now - lastAutoSmartPickAt < 10 * 60 * 1000) return
      if (now - lastAutoSmartPickAt < 60 * 1000) return
      lastAutoSmartPickAt = now
      const r = await smartPickNow(false)
      if (r.ok && r.name) coreState.logs.push('[smart-pick] 当前节点：' + r.name + (r.delay ? '（' + r.delay + ' ms）' : ''))
    } catch { /* 后台选优失败不打断主流程 */ }
  }
  timer = setInterval(() => { void tick() }, 60 * 1000)
  timer.unref?.()
  smartPickTimer = timer
  setTimeout(() => { void tick() }, 2500).unref?.()
}
let smartPickTimer: NodeJS.Timeout | null = null
function stopSmartPickTimer(): void {
  if (smartPickTimer) { try { clearInterval(smartPickTimer) } catch { /* ignore */ } smartPickTimer = null }
}

async function rebuildAndRestart(): Promise<number> {
  if (isStudio) {
    const count = writeConfig()
    applyEffectiveMitmHostnames()
    const r = await nativeControlRequest('/apply-settings', 'POST', { restart: '1' }, 220000)
    if (r.status !== 200 || !r.json?.ok) throw new Error(String(r.json?.message || r.json?.error || '原生壳应用配置失败'))
    try { startStreams() } catch { /* ignore */ }
    return count
  }
  return withCoreBusy(async () => {
  const count = writeConfig()
  applyEffectiveMitmHostnames()
  const settings = loadSettings()
  const tunOn = !!settings.tun?.enable
  if (tunOn) {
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
  setDnsLogConfig(!!loadSettings().dnsLog, [...(loadSettings().dns?.nameserver || []), ...(loadSettings().dns?.fallback || [])])
  startStreams()
  // 重启后按当前模式恢复自动接管（例如关闭 TUN 后自动回到系统代理，不用用户再点一次）
  if (!loadSettings().tun?.enable) await ensureAutoSystemProxy()
  else if (!tunOn) await ensureAutoSystemProxy()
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
  // 若启用了 HTTP 层增强（重写/脚本/降级规则/MITM），且增强代理入口已在运行，则系统代理指向增强端口（上游为 mihomo mixed 口），否则直连 mihomo mixed 口
  if (s.enhancedProxyActive && (s.mitm?.port || DEFAULT_MITM_PORT) > 0) return s.mitm.port || DEFAULT_MITM_PORT
  return s.mixedPort || DEFAULT_MIXED_PORT
}

/** 判断当前设置是否需要 HTTP 增强层（重写/脚本/UA 降级规则）生效：这是消除「伪功能」的核心 */ export function hasHttpEnhancements(s: any): { needed: boolean; reasons: string[]; domains: string[] } {
  const reasons: string[] = []
  const domains: string[] = []
  const rw = normalizeRewrites(s?.rewrites)
  const rwCount = (rw.urlRewrites?.length || 0) + (rw.headerRewrites?.length || 0) + (rw.bodyRewrites?.length || 0) + (rw.mapLocals?.length || 0)
  const rwPatterns = [...(rw.urlRewrites || []), ...(rw.headerRewrites || []), ...(rw.bodyRewrites || []), ...(rw.mapLocals || [])].map((x: any) => String(x?.pattern || ''))
  if (rwCount > 0) reasons.push('重写规则 ' + rwCount + ' 条')
  const sc = (Array.isArray(s?.scripts) ? s.scripts : []).filter((x: any) => x && x.enabled !== false && ['http-request', 'http-response', 'rule'].includes(x.type))
  if (sc.length > 0) reasons.push('脚本 ' + sc.length + ' 个')
  const mods = (Array.isArray(s?.modules) ? s.modules : []).filter((m: any) => m && m.enabled !== false)
  try {
    const modRw = moduleRewriteLines(mods)
    const modSc = moduleScriptEntries(mods)
    if (modRw && modRw.url.length + modRw.header.length + modRw.body.length + modRw.local.length > 0) reasons.push('模块重写')
    if (Array.isArray(modSc) && modSc.length) reasons.push('模块脚本 ' + modSc.length + ' 个')
  } catch { /* ignore */ }
  const mr = getMitmRules()
  if (mr.length > 0) reasons.push('规则匹配 ' + mr.length + ' 条')
  // 从重写 pattern 中提取明确的域名/通配域名加入解密白名单（其它域名仍走纯 TCP 透传，不影响证书）
  for (const line of rwPatterns) {
    for (const str of [String(line || '')]) {
      const m = /([a-zA-Z0-9*-]+\.)+[a-zA-Z]{2,}/.exec(str)
      if (m) domains.push(m[0].startsWith('*.') ? m[0] : m[0].replace(/^([a-z0-9-]+\.)+/, '*.'))
    }
  }
  for (const m of mr) {
    const p = String(m.pattern || '').trim()
    if (/^([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$/.test(p) || /^\*\.[a-zA-Z0-9.-]+$/.test(p)) domains.push(p)
  }
  return { needed: reasons.length > 0, reasons, domains: Array.from(new Set(domains)) }
}

/** 自动同步增强层：有重写/脚本/UA规则时自动启动 7898 并串联进系统代理，无则退出增强通道直连 7897（杜绝设了规则不生效） */
export async function ensureEnhancementsSync(s: any): Promise<{ active: boolean; reasons: string[]; port: number; changed: boolean }> {
  const h = hasHttpEnhancements(s)
  const mitmOn = !!s.mitm?.enable || h.needed
  if (mitmOn) {
    s.mitm = { ...(s.mitm || {}), enable: true, port: s.mitm?.port || DEFAULT_MITM_PORT }
    const merged = Array.from(new Set([...(s.mitm.hostnames || []), ...effectiveMitmHostnames(s.modules || [], []), ...h.domains]))
    s.mitm.hostnames = merged
    setHostnames(merged)
    s.enhancedProxyActive = true
    saveSettings(s)
    applyEffectiveMitmHostnames()
    setRewriteConfig(buildEffectiveRewrites(s))
    setScripts(buildEffectiveScripts(s) as any)
    syncMitmRules(s)
    try { await startMitm(app.getPath('userData'), s.mixedPort || DEFAULT_MIXED_PORT) } catch (e: any) {
      s.enhancedProxyActive = false; saveSettings(s)
      throw new Error('增强规则服务启动失败：' + String(e?.message || e))
    }
    if (s.sysProxyOn) { try { await safeApplyProxy(proxyPort()) } catch { /* ignore */ } }
    return { active: true, reasons: h.reasons, port: proxyPort(), changed: true }
  } else {
    s.enhancedProxyActive = false
    saveSettings(s)
    if (mitmState.enabled) stopMitm()
    if (s.sysProxyOn) { try { await safeApplyProxy(proxyPort()) } catch { /* ignore */ } }
    return { active: false, reasons: [], port: proxyPort(), changed: true }
  }
}

/** 更新/内核下载网络选项：内核运行时优先走本机代理，失败回退直连；本机/局域网地址不绕代理 */
function updateNetOptions(url: string): { proxyUrl?: string; directFallback: boolean } {
  try {
    const host = new URL(url).hostname.toLowerCase()
    const local = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || host.endsWith('.local')
    if (coreState.running && !local) return { proxyUrl: 'http://127.0.0.1:' + proxyPort(), directFallback: true }
  } catch { /* 非法 URL 交给更新分支报错 */ }
  return { directFallback: true }
}

function updateCachePath(): string {
  return path.join(app.getPath('userData'), 'update-cache.json')
}

/** 当前应用自身的签名 Team ID；ad-hoc 开发/未签名包为空，正式签名后自动用于校验新包 */
function currentAppTeamId(): string {
  if (!app.isPackaged) return ''
  try {
    const bundle = path.resolve(path.dirname(app.getPath('exe')), '../..')
    return readAppTeamId(bundle)
  } catch { return '' }
}

let autoProxyInFlight: Promise<boolean> | null = null
let autoProxyWarned = ''

/** 生成归一化基线：本应用端口残留 + 指向本机但无程序监听的死代理残留都清成关闭空白 */
async function baselineSnapshot(snap: SvcState[], stalePrefetched?: StaleLocalProxy[]): Promise<SvcState[]> {
  let stale = stalePrefetched
  if (!stale) {
    try { stale = (await detectForeignProxyInServices(snap, proxyPort())).stale } catch { stale = [] }
  }
  return normalizeBaselineSnapshot(snap, proxyPort(), stale)
}

/** 把当前系统代理状态记为原始基线；残留的本应用条目/死代理会归一化为「关闭+空白」 */
async function captureBaselineSnapshot(prefetched?: SvcState[], stale?: StaleLocalProxy[]): Promise<void> {
  if (loadSnapshot()) return
  const snap = prefetched || (await snapshotServices())
  saveSnapshot(await baselineSnapshot(snap, stale))
}

/** 还原本应用改过的系统代理：不覆盖其他程序当前启用的代理，同时清掉本应用遗留字段 */
async function restoreSystemProxy(opts?: { keepSnapshot?: boolean }): Promise<void> {
  await restoreServices(undefined, { ourPort: proxyPort(), keepSnapshot: !!opts?.keepSnapshot })
}

/** 手动或自动开启系统代理：先过护栏、拍基线，再应用到全部网络服务；失败回滚不留半套代理 */
async function enableSystemProxyNow(opts?: { skipTunCheck?: boolean; allowForeign?: boolean }): Promise<string[]> {
  if (process.env.IMROCKET_E2E === '1') throw new Error('验收环境已隔离，不修改真实系统代理')
  const s = loadSettings()
  if (s.tun?.enable) throw new Error('TUN 模式已接管系统全部流量，无需再开启系统代理；请先关闭 TUN 模式')
  const port = proxyPort()
  // 安全护栏：别的代理软件（v2rayN 等）已在用系统代理或 TUN 时硬拒绝接管；内核必须已就绪
  if (!opts?.skipTunCheck) {
    const occ = await readTunOccupancy()
    if (occ.probeFailed) {
      throw new Error('无法确认系统网络是否被其他代理软件接管（探测失败），为安全起见已拒绝修改系统代理，请稍后重试')
    }
    if (occ.routes.length > 0 || occ.dnsHijacked) {
      throw new Error('检测到其他 TUN/VPN 正在接管系统网络，已拒绝修改系统代理（避免叠加冲突）')
    }
  }
  // 一次读取同时用于「外来代理护栏」和「基线快照」，避免开启系统代理前重复扫描三遍网络服务
  const currentSnap = await snapshotServices()
  const scan = await detectForeignProxyInServices(currentSnap, port)
  const manualTakeover = !!(opts?.allowForeign && coreState.running)
  // 用户明确点击「开启系统代理 / 接管」时的显式切换：保留对方代理基线，退出/关闭时原样还原
  if (manualTakeover && scan.foreign) coreState.logs.push('[sysproxy] 用户手动接管系统代理，原代理 ' + scan.foreign.server + ':' + scan.foreign.port + ' 已记入基线，退出时自动恢复')
  if (scan.stale.length) {
    const desc = Array.from(new Set(scan.stale.map((x) => x.service + ' ' + x.proto + ' ' + x.server + ':' + x.port))).join('、')
    coreState.logs.push('[sysproxy] 发现失效的本机代理残留（无程序监听），将在接管时一并清理：' + desc)
  }
  // 自动路径硬拒绝外来代理；只有用户明确点击接管（manualTakeover）才放行，且内核必须已运行
  assertProxySafe({ coreRunning: coreState.running, foreign: manualTakeover ? null : scan.foreign })
  await captureBaselineSnapshot(currentSnap, scan.stale)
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

/** 等待本应用刚关闭的 TUN 路由/DNS 接管完全撤掉（热关闭是异步的，马上设系统代理会误判成外部接管） */
async function waitForTunRoutesCleared(maxMs = 2500): Promise<boolean> {
  const t0 = Date.now()
  while (Date.now() - t0 < maxMs) {
    const occ = await readTunOccupancy()
    if (!occ.probeFailed && !occ.routes.length && !occ.dnsHijacked) return true
    await new Promise((r) => setTimeout(r, 120))
  }
  return false
}

/** 系统代理开关统一入口：若当前处于 TUN 模式，先热关闭 TUN 再无缝合上系统代理（一键切换，不报错、不弹授权） */
async function switchToSystemProxyMode(opts?: { allowForeign?: boolean }): Promise<{ done: string[]; switchedFromTun: boolean }> {
  const s = loadSettings()
  let switchedFromTun = false
  if (s.tun?.enable) {
    await setTunSetting(false, undefined, { skipAutoProxy: true })
    switchedFromTun = true
    if (!(await waitForTunRoutesCleared(2500))) {
      throw new Error('虚拟网卡模式已关闭，但系统路由尚未恢复，请稍后重试')
    }
  }
  const done = await enableSystemProxyNow({ skipTunCheck: switchedFromTun, allowForeign: !!opts?.allowForeign })
  return { done, switchedFromTun }
}

/** 只读检查当前系统代理与网络接管情况：供界面显示「被其他代理占用 / 已接管」而非报错 */
async function inspectSystemProxyState(): Promise<any> {
  const s = loadSettings()
  const port = proxyPort()
  let scan: any = { foreign: null, stale: [] }
  let ownActive = false
  let foreignTun = false
  // 系统代理扫描与 TUN 占用检测互不依赖，并行执行降低首页/设置页状态等待时间
  const [snapRes, occRes] = await Promise.allSettled([snapshotServices(), readTunOccupancy()])
  if (snapRes.status === 'fulfilled') {
    try {
      const snap = snapRes.value
      scan = await detectForeignProxyInServices(snap, port)
      for (const svc of snap) {
        for (const k of ['http', 'https', 'socks'] as const) {
          const p: any = (svc as any)[k]
          if (p && p.enabled && isOwnProxyState(p, port)) ownActive = true
        }
      }
    } catch { /* 查询失败不打断界面 */ }
  }
  if (occRes.status === 'fulfilled') {
    const occ = occRes.value
    foreignTun = !occ.probeFailed && !!(occ.routes.length || occ.dnsHijacked)
  }
  return {
    port,
    running: !!coreState.running,
    tunEnable: !!s.tun?.enable,
    mode: s.sysProxyMode || 'auto',
    sysProxyOn: !!s.sysProxyOn,
    ownActive,
    foreign: scan.foreign ? { service: scan.foreign.service, proto: scan.foreign.proto, server: scan.foreign.server, port: scan.foreign.port } : null,
    foreignTun,
    stale: scan.stale.length
  }
}

/** 用户明确点击「接管系统代理」时调用：可临时接管其他代理占用的系统代理，基线保留对方配置，退出/关闭自动还原 */
async function takeoverSystemProxyByUser(): Promise<{ ok: boolean; service?: string; message?: string; conflict?: boolean }> {
  try {
    if (!coreState.running) await startKernel()
    let switchedFromTun = false
    try {
      const r = await switchToSystemProxyMode()
      switchedFromTun = r.switchedFromTun
    } catch (e: any) {
      const msg = String((e && e.message) || e)
      if (!msg.includes('已拒绝接管系统代理') || loadSettings().tun?.enable) throw e
      const r = await switchToSystemProxyMode({ allowForeign: true })
      switchedFromTun = r.switchedFromTun
    }
    const s = loadSettings()
    try {
      notify('系统代理已开启', '流量将走 127.0.0.1:' + proxyPort() + (switchedFromTun ? '（已从虚拟网卡模式切回）' : '，退出时自动还原原有设置'), !!s.notify)
    } catch { /* 通知失败不影响切换 */ }
    return { ok: true, service: switchedFromTun ? '已切换为系统代理' : '已接管系统代理' }
  } catch (e: any) {
    const msg = String((e && e.message) || e)
    return { ok: false, message: msg, conflict: msg.includes('已拒绝接管系统代理') || msg.includes('TUN/VPN') }
  }
}

/** 设置 TUN 开关（设置页 IPC / 托盘 / 切系统代理共用）：互斥处理系统代理、热切换、失败回滚 */
async function setTunSetting(enable: boolean, stack?: string, opts?: { skipAutoProxy?: boolean }): Promise<any> {
  if (isStudio) {
    const st: { stack?: 'system' | 'gvisor' | 'mixed' | 'mips' } = (stack === 'system' || stack === 'gvisor' || stack === 'mixed' || stack === 'mips') ? { stack } : {}
    const params: Record<string, string> = { enable: enable ? '1' : '0' }
    if (st.stack) params.stack = st.stack
    // 单一写者原则：settings.json 的 tun/sysProxyOn 由原生壳统一写入并在失败时自动回滚，
    // Studio 若在原生确认前就写入开启态，失败时会在磁盘留下脏配置导致下次重启误开 TUN。
    const r = await nativeControlRequest('/tun', 'POST', params, 220000)
    if (r.status !== 200 || !r.json?.ok) throw new Error(String(r.json?.message || r.json?.error || '原生壳 TUN 切换失败'))
    const committed = loadSettings().tun || { enable, ...st }
    if (win && !win.isDestroyed()) {
      win.webContents.send('evt:tun', committed)
      win.webContents.send('evt:sysproxy', loadSettings().sysProxyOn)
    }
    return committed
  }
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
        try { getTimeline().recordAlert('TUN 安全检查未通过', String((e && e.message) || e), 'warn') } catch { /* ignore */ }
        throw new Error(String((e && e.message) || e))
      }
      if (lastProxyCount <= 0) {
        const msg = '还没有可用节点，请先添加订阅或节点再开启 TUN 模式。'
        coreState.lastError = msg
        throw new Error(msg)
      }
    }
    const st = (stack === 'system' || stack === 'gvisor' || stack === 'mixed' || stack === 'mips' ? stack : undefined) as 'system' | 'gvisor' | 'mixed' | 'mips' | undefined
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
        // TUN 热切后同步 pf 级断网保护：开启且断保开 → 生效；热关闭 → 解除
        if (isPersistentHelperActive()) {
          if (enable) await setTunHelperKillSwitch(normalizeKillSwitch(s.killSwitch).enable, { log: false })
          else await setTunHelperKillSwitch(false)
        }
        // 热关闭 TUN 后按自动模式切回系统代理，保持上网不断档（从系统代理开关切过来时由调用方统一接管）
        if (!enable && !opts?.skipAutoProxy) await ensureAutoSystemProxy()
        refreshTrayMenu(() => win)
        void syncTrayState()
        if (win && !win.isDestroyed()) win.webContents.send('evt:tun', s.tun)
        try { getTimeline().record('system', enable ? 'TUN 已开启' : 'TUN 已关闭', 'stack=' + String(s.tun.stack || 'mixed'), 'info', { enable: !!enable, hot: true }) } catch { /* ignore */ }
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
        if (!loadSettings().tun?.enable && !opts?.skipAutoProxy) await ensureAutoSystemProxy()
      } catch { /* ignore */ }
      refreshTrayMenu(() => win)
      void syncTrayState()
      if (win && !win.isDestroyed()) win.webContents.send('evt:tun', s.tun)
      const short = conciseTunError((e && e.message) || e)
      coreState.lastError = short
      try { getTimeline().recordAlert(enable ? 'TUN 开启失败' : 'TUN 关闭失败', short, 'error') } catch { /* ignore */ }
      throw new Error(short)
    }
    await syncTunKillSwitchFromSettings()
    try { getTimeline().record('system', enable ? 'TUN 已开启' : 'TUN 已关闭', 'stack=' + String(s.tun.stack || 'mixed'), 'info', { enable: !!enable }) } catch { /* ignore */ }
    return s.tun
  })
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
  if (isStudio) return false // 系统代理由原生壳独占管理
  if (autoProxyInFlight) return autoProxyInFlight
  autoProxyInFlight = doEnsureAutoSystemProxy().finally(() => { autoProxyInFlight = null })
  return autoProxyInFlight
}

async function doEnsureAutoSystemProxy(): Promise<boolean> {
  // 自动化验收隔离：E2E 实例永远不碰真实系统代理（此前曾因 E2E 残留过 127.0.0.1:17901）
  if (process.env.IMROCKET_E2E === '1') return false
  const s = loadSettings()
  const port = proxyPort()
  if (s.tun?.enable) return false
  if ((s.sysProxyMode || 'auto') !== 'auto') return false
  if (!coreState.running) return false
  // 没有可用节点时不接管系统代理；若此前已接管（例如删掉最后一个订阅），立即还原系统设置
  if (lastProxyCount <= 0) {
    if (s.sysProxyOn) {
      try {
        await restoreSystemProxy()
        const cur = loadSettings(); cur.sysProxyOn = false; saveSettings(cur)
        if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', false)
        coreState.logs.push('[sysproxy] 没有可用节点，已释放系统代理')
      } catch (e: any) {
        coreState.logs.push('[sysproxy] 没有可用节点，释放系统代理失败：' + String((e && e.message) || e))
      }
    }
    return false
  }
  if (s.sysProxyOn) {
    // 兼容旧状态：已标记开启但缺快照时补拍一份归一化基线，退出时仍能精确还原
    if (!loadSnapshot()) {
      try { saveSnapshot(await baselineSnapshot(await snapshotServices())) } catch { /* ignore */ }
    }
    return true
  }
  try {
    // 等自己的 TUN 关闭/遗留路由收尾（最多约 1.2s）；若是其他 VPN/TUN 接管则拒绝接管
    for (let i = 0; i < 8; i++) {
      const occ = await readTunOccupancy()
      if (occ.probeFailed) {
        if (i === 7) throw new Error('无法确认系统网络是否被其他代理软件接管（探测失败），未自动修改系统代理')
      } else {
        if (!occ.routes.length && !occ.dnsHijacked) break
        if (i === 7) throw new Error('检测到其他 TUN/VPN 正在接管系统网络，未自动修改系统代理（避免叠加冲突）')
      }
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
      // 被其他代理/TUN 占用属于可预期的共存状态：界面会用温和横幅提示并给出接管按钮，不再弹系统通知
      if (!msg.includes('已拒绝接管系统代理') && !msg.includes('TUN/VPN')) {
        try { notify('未自动配置系统代理', msg, !!loadSettings().notify) } catch { /* ignore */ }
      }
    }
    return false
  }
}

let resumeInFlight = false

/**
 * 睡眠唤醒后的自愈：
 * - 用户主动断开（健康守护已停）时不擅自重新连接；
 * - 内核进程半死（控制器无响应）时重启并恢复自动代理；
 * - Wi-Fi/有线切换导致新网络服务没写代理时，补写系统代理；检测到其他代理/TUN 占用时不抢。
 */
async function reconcileAfterResume(): Promise<void> {
  if (resumeInFlight || quitting || coreBusy > 0 || tunToggleBusy) return
  resumeInFlight = true
  try {
    // 给网卡和 DNS 一点恢复时间，避免刚唤醒时把正常网络误判成故障
    await new Promise((r) => setTimeout(r, 1800))
    if (quitting) return
    void refreshNetScene(true).catch(() => { /* 场景刷新失败不影响自愈 */ })
    const s = loadSettings()
    if (s.tun?.enable) {
      coreState.logs.push('[resume] 唤醒：TUN 模式交由健康守护继续检查')
      return
    }
    let coreReachable = false
    if (coreState.running) {
      try { const v = await apiGet('/version', 3500); coreReachable = !!v } catch { /* 控制器无响应 */ }
    }
    let insp: any = null
    try { insp = await inspectSystemProxyState() } catch { /* 查询失败按未知处理 */ }
    const plan = planResumeRecovery({
      tunEnabled: false,
      guardRunning: !!getGuardStats().running,
      coreRunning: !!coreState.running,
      coreReachable,
      sysProxyMode: s.sysProxyMode || 'auto',
      sysProxyOn: !!s.sysProxyOn,
      nodeCount: lastProxyCount,
      ownProxyActive: !!insp?.ownActive,
      foreignProxy: !!(insp?.foreign || insp?.foreignTun)
    })
    coreState.logs.push('[resume] 唤醒检查：core=' + plan.core + ' proxy=' + plan.proxy + ' (' + plan.reason + ')')
    if (plan.core === 'start' || plan.core === 'restart') {
      try {
        if (plan.core === 'restart') await stopKernel()
        await startKernel()
        coreState.logs.push('[resume] 唤醒后内核已重新就绪')
      } catch (e: any) {
        coreState.logs.push('[resume] 唤醒后重启内核失败：' + String((e && e.message) || e))
      }
      return
    }
    if (plan.proxy === 'reapply') {
      try {
        assertCoreReady()
        await captureBaselineSnapshot()
        const done = await applyProxyAll(proxyPort())
        if (!done.length) throw new Error('未找到可用的网络服务')
        const cur = loadSettings()
        if (!cur.sysProxyOn) { cur.sysProxyOn = true; cur.sysProxyMode = 'auto'; saveSettings(cur) }
        if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', true)
        refreshTrayMenu(() => win)
        coreState.logs.push('[resume] 唤醒后已补写系统代理 127.0.0.1:' + proxyPort())
      } catch (e: any) {
        coreState.logs.push('[resume] 唤醒后补写系统代理失败：' + String((e && e.message) || e))
      }
    } else if (plan.proxy === 'ensure-auto') {
      await ensureAutoSystemProxy()
    } else if (plan.proxy === 'skip-foreign') {
      coreState.logs.push('[resume] 检测到其他代理/TUN 已接管，保持现状')
    }
    void syncTrayState()
  } catch (e: any) {
    coreState.logs.push('[resume] 唤醒自愈异常：' + String((e && e.message) || e))
  } finally {
    resumeInFlight = false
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
      if (getKernel() === 'singbox') {
        const doc = JSON.parse(text || '{}') as any
        for (const p of (doc && doc.outbounds) || []) {
          if (p && p.tag && p.server) map.set(String(p.tag), String(p.server))
        }
        for (const ep of (doc && doc.endpoints) || []) {
          const peer = ep && Array.isArray(ep.peers) && ep.peers[0]
          if (ep && ep.tag && peer && peer.address) map.set(String(ep.tag), String(peer.address))
        }
      } else {
        const doc = yaml.load(text) as any
        for (const p of (doc && doc.proxies) || []) {
          if (p && p.name && p.server) map.set(String(p.name), String(p.server))
        }
      }
    } catch { /* 配置读不到就退化为无 ICMP 能力 */ }
    proxyServerCache = { at: now, map }
  }
  return proxyServerCache.map.get(name) || ''
}

/**
 * ICMP 延迟：用系统 ping 直连测服务器（不经过代理，测的是真实链路 RTT）。
 * 部分服务器屏蔽 ICMP，此时返回 null，由界面显示超时。
 */
function icmpDelay(name: string, timeoutMs = 3000): Promise<{ delay: number } | null> {
  const host = proxyServerOf(name)
  if (!host) return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const winPing = process.platform === 'win32'
      const pingBin = winPing ? 'ping' : (process.platform === 'darwin' ? '/sbin/ping' : 'ping')
      const pingArgs = winPing
        ? ['-n', '1', '-w', String(Math.max(500, Math.round(Number(timeoutMs) || 3000))), host]
        : ['-c', '1', '-W', String(Math.max(1, Math.ceil(timeoutMs / 1000))), host]
      execFile(pingBin, pingArgs, { timeout: timeoutMs + 800, windowsHide: true }, (_err, stdout) => {
        const m = String(stdout || '').match(/time[=<]([\d.]+)\s*ms/i)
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
  // 节点清空后不再用 TUN 接管空配置
  if (s.tun?.enable && lastProxyCount <= 0) {
    s.tun = { ...s.tun, enable: false }
    saveSettings(s)
    coreState.logs.push('[tun] 没有可用节点，已关闭 TUN 模式')
    try { writeConfig() } catch { /* ignore */ }
  }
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

function applyDnsLogConfig(): void {
  const s = loadSettings()
  setDnsLogConfig(!!s.dnsLog, [...(s.dns?.nameserver || []), ...(s.dns?.fallback || [])])
}
/** Studio 模式下内核启停全部转发原生壳，本地绝不 spawn 也不停外部内核 */
/** Studio 退出只清理自己的工作台资源：不还原系统代理、不停内核、不写 sysProxyOn=false，网络无缝保留 */
async function cleanupStudioBeforeQuit(): Promise<void> {
  // 硬性退出兜底：清理阶段任何异步句柄（如远程连接 socket close 挂起）都不得让 Studio 进程残留超过 3 秒
  const hardTimer = setTimeout(() => { try { app.exit(0) } catch { process.exit(0) } }, 3000)
  hardTimer.unref?.()
  stopStreams()
  try { stopHealthGuard() } catch { /* ignore */ }
  stopSmartPickTimer()
  try { stopNetSceneWatcher() } catch { /* ignore */ }
  try { stopSoakMonitor() } catch { /* ignore */ }
  stopRuleProviderTimer()
  try { await Promise.race([stopRemoteLinkService(), new Promise(r => setTimeout(r, 1500))]) } catch { /* ignore */ }
  try { stopMitm() } catch { /* ignore */ }
  app.exit(0)
}
async function startStudioCoreViaNative(): Promise<void> {
  await callNativeAction('/on', null, 90000)
  coreState.running = true
  coreState.lastError = ''
  try { startStreams() } catch { /* ignore */ }
  if (win && !win.isDestroyed()) win.webContents.send('evt:core-running', true)
}
async function stopStudioCoreViaNative(): Promise<void> {
  await callNativeAction('/off', null, 60000)
  coreState.running = false
  stopStreams()
  if (win && !win.isDestroyed()) win.webContents.send('evt:core-running', false)
}

async function startKernel(): Promise<void> {
  return withCoreBusy(async () => {
  if (isStudio) { await startStudioCoreViaNative(); return }
  traceStartup('start-kernel-begin')
  await startCoreBySettings()
  await restorePinnedSelection()
  startSmartPickTimer()
  traceStartup('start-core-by-settings-done')
  applyDnsLogConfig()
  // 网络自愈看门狗：先于流量流启动，任何一条 WebSocket 流初始化异常都不能导致看门狗漏启
  startAppHealthGuard()
  try { startStreams() } catch (e: any) {
    coreState.logs.push('[streams] 流量流启动失败：' + String((e && e.message) || e))
  }
  traceStartup('streams-guard-done')
  // 启动即可用：自动模式下内核就绪即接管系统代理（有其他代理占用时不抢）
  await ensureAutoSystemProxy()
  traceStartup('ensure-auto-proxy-done')
  refreshTrayMenu(() => win)
  void syncTrayState()
  if (win && !win.isDestroyed()) win.webContents.send('evt:core-running', true)
  })
}

async function stopKernel(): Promise<void> {
  return withCoreBusy(async () => {
  if (isStudio) { await stopStudioCoreViaNative(); return }
  // 用户主动断开时必须停掉看门狗，否则 30 秒后它会把内核重新拉起来
  stopHealthGuard()
  stopTunHelperMonitor()
  // v1.0：主动断开 TUN 前先解除 pf 断网保护（助手 STOP 也会兜底解除）
  if (isPersistentHelperActive()) { try { await setTunHelperKillSwitch(false) } catch { /* ignore */ } }
  // v0.7.0：用户主动断开 = 解除断网保护（阻断服务器让出端口并清零计数）
  try {
    const ks = getKillSwitch().status()
    if (ks.wantEngage || ks.listening) { await getKillSwitch().disarm(); emitKillSwitchStatus() }
  } catch { /* ignore */ }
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
  if (isStudio) {
    try {
      if (on) await startStudioCoreViaNative()
      else await stopStudioCoreViaNative()
      return true
    } catch (e: any) {
      coreState.lastError = String((e && e.message) || e)
      return false
    } finally {
      if (win && !win.isDestroyed()) win.webContents.send('evt:core-running', coreState.running)
    }
  }
  try {
    if (on) {
      const s = loadSettings()
      if (!coreState.running) {
        await startCoreBySettings()
        await restorePinnedSelection()
        startSmartPickTimer()
        setDnsLogConfig(!!s.dnsLog, [...(s.dns?.nameserver || []), ...(s.dns?.fallback || [])])
        try { startStreams() } catch (e: any) {
          coreState.logs.push('[streams] 流量流启动失败：' + String((e && e.message) || e))
        }
      }
      // URL scheme / 远程伴侣重新开启时确保看门狗与内核一起恢复（之前 stop 后没有重新启动）
      startAppHealthGuard()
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
      // 真实 bug：URL scheme / 远程断开走这里而不是 stopKernel，之前没停看门狗，30 秒后会被自动重新拉起
      stopHealthGuard()
      stopTunHelperMonitor()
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

/**
 * 下载订阅/配置：auto 模式下优先走本机内核代理，失败自动回退直连；
 * 内核未运行时直接直连，避免把「还没连接」变成报错。
 */
async function fetchSubUrl(url: string, userAgent: string, via: 'auto' | 'proxy' | 'direct' = 'auto', headers?: Record<string, string>): Promise<FetchResult> {
  return fetchSubUrlSmart(url, userAgent, via, headers, coreState.running, proxyPort())
}

function safeSubName(s: any): string {
  const n = String((s && s.name) || '')
  if (/^https?:\/\//i.test(n)) { try { return new URL(n).hostname || '订阅' } catch { /* 保留原值 */ } }
  return n || '订阅'
}

/** 订阅入库（IPC sub:add 与 URL Scheme add/* 共用）：单一入口自动识别订阅 URL / 节点链接 / 配置内容 */
async function addSubscriptionPayload(payload: { name?: string; url?: string; content?: string }): Promise<AddSubResult> {
  const r = await addSubscriptionCore(payload, loadSettings(), { coreRunning: coreState.running })
  const count = await applyConfigHot()
  return { ok: true, proxyCount: count, kind: r.kind, name: r.name, updated: r.updated }
}

/** 更新全部远程订阅（IPC sub:updateAll、托盘与 URL Scheme update-subs 共用）；单条失败不吞原因 */
async function updateAllSubscriptions(via: 'auto' | 'proxy' | 'direct' = 'auto'): Promise<{ ok: number; fail: number; failures: SubUpdateFailure[] }> {
  const r = await updateSubscriptionsCore(loadSettings(), { via, coreRunning: coreState.running })
  if (r.updated > 0) await applyConfigHot()
  if (r.changed > 0 && win && !win.isDestroyed()) win.webContents.send('evt:subs-updated')
  return { ok: r.ok, fail: r.fail, failures: r.failures }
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
  if (isStudio) {
    const m = mode === 'global' || mode === 'direct' || mode === 'scene' ? mode : 'rule'
    const r = await nativeControlRequest('/mode', 'POST', { value: m }, 210000)
    const ok = r.status === 200 && r.json?.ok === true
    if (ok) { try { const s = loadSettings(); s.mode = m; saveSettings(s) } catch { /* ignore */ } }
    return { ok, message: ok ? String(r.json?.message || '') : String(r.json?.message || r.text || '原生壳模式切换失败') }
  }
  const s = loadSettings()
  // 只接受内核支持的模式 + scene（场景：按当前网络自动切换），避免脏值写进配置
  const m = mode === 'global' || mode === 'direct' || mode === 'scene' ? mode : 'rule'
  s.mode = m
  saveSettings(s)
  const label = ({ rule: '配置', global: '代理', direct: '直连', scene: '场景' } as any)[m] || m
  try { getTimeline().recordMode(m, '模式：' + label) } catch { /* ignore */ }
  ensureNetSceneWatcher()
  if (m === 'scene') {
    const r = await refreshNetScene(true)
    // 场景会自己同步 mode；兜底再同步一次（内核未启动时忽略）
    let note = ''
    try { await applyModeToCore(r.effectiveMode) } catch { note = '（内核未运行，下次启动生效）' }
    refreshTrayMenu(() => win)
    try { notify('代理模式已切换', '场景：' + (r.scene ? r.scene.name : '默认（配置）'), !!s.notify) } catch { /* 通知失败不影响切换 */ }
    return { ok: true, message: '已切换出站模式：' + label + note }
  }
  netSceneSig = ''
  let note = ''
  try { await applyModeToCore(m) } catch (e: any) {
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
        setDnsLogConfig(!!loadSettings().dnsLog, [...(loadSettings().dns?.nameserver || []), ...(loadSettings().dns?.fallback || [])])
        startStreams()
      } catch (e: any) {
        coreState.logs.push('[guard] 内核重启异常：' + String((e && e.message) || e))
        throw e
      }
    },
    currentSelection: async () => {
      // 只拉 PROXY 组（29KB），不再每 30 秒拉全量 /proxies（节点多时 ~487KB）
      const g = await apiGet('/proxies/PROXY')
      if (!g || !g.now) return null
      const isAuto = (t: any) => t === 'URLTest' || t === 'Fallback' || t === 'LoadBalance'
      if (isAuto(g.type)) return { group: 'PROXY', now: String(g.now), auto: true }
      const cur = String(g.now)
      // 普通模式 PROXY 默认指向 AUTO 组：跟踪 AUTO 组里实际选中的节点（只再拉这一个组）
      let sub: any = null
      try { sub = await apiGet('/proxies/' + encodeURIComponent(cur)) } catch { /* 指向真实节点时忽略 */ }
      if (sub && Array.isArray(sub.all) && isAuto(sub.type) && sub.now) {
        return { group: cur, now: String(sub.now), auto: true }
      }
      return { group: 'PROXY', now: cur, auto: false }
    },
    probeNode: async (name: string) => {
      const st = loadSettings()
      const u = st.delayTestUrl || DEFAULT_DELAY_TEST_URL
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
      const u = st.delayTestUrl || DEFAULT_DELAY_TEST_URL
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
    // v1.4 修复：TUN 模式下 sysProxyOn 恒为 false，之前全节点死亡时看门狗以为“没接管”而不还原网络
    isProxyOn: () => !!loadSettings().sysProxyOn || !!loadSettings().tun?.enable,
    killSwitchBlocksRestore: () => killSwitchBlocking(),
    isNodePinned: () => !!pinnedNodeName(),
    restoreProxy: async () => {
      // v0.7.0 断网保护：不还原系统代理，改为重新占住混合端口保持 fail-closed
      if (killSwitchBlocking()) {
        const r = await getKillSwitch().reengageIfNeeded()
        emitKillSwitchStatus()
        if (!r.ok) coreState.logs.push('[kill-switch] 阻断端口重新占位失败：' + (r.error || '未知原因'))
        return
      }
      // v1.4 修复：TUN 模式下必须真正拆掉 TUN（停 root 内核 + 关闭配置），否则系统路由仍指向死链路
      const snap = loadSettings()
      if (snap.tun?.enable || isElevatedRunning()) {
        try { await stopCoreElevated({ allowPrompt: false, waitMs: 2500 }) } catch { /* ignore */ }
        try { await stopCore() } catch { /* ignore */ }
        try { stopStreams() } catch { /* ignore */ }
        const next = loadSettings()
        next.tun = { ...next.tun, enable: false }
        if (next.sysProxyOn) next.sysProxyOn = false
        saveSettings(next)
        try { writeConfig() } catch { /* ignore */ }
        try { await restoreServices() } catch { /* ignore */ }
        refreshTrayMenu(() => win)
        void syncTrayState()
        if (win && !win.isDestroyed()) {
          win.webContents.send('evt:tun', next.tun)
          win.webContents.send('evt:sysproxy', false)
          win.webContents.send('evt:core-running', false)
        }
        return
      }
      await restoreServices()
    },
    sysProxyState: async () => {
      const st = loadSettings()
      if (!st.sysProxyOn || st.tun?.enable) return null
      try {
        const snap = await snapshotServices()
        const scan = await detectForeignProxyInServices(snap, proxyPort())
        if (scan.foreign) return null
        // 只盯默认路由对应的活动服务：Wi-Fi 被关代理但休眠的 Ethernet 还留着本机代理时，不能误判为已接管
        const active = await activeServiceName()
        const rows = active ? snap.filter((svc) => svc.service === active) : snap
        if (!rows.length) return null
        return rows.some((svc) => ['http', 'https', 'socks'].some((k) => {
          const p: any = (svc as any)[k]
          return !!(p && p.enabled && isOwnProxyState(p, proxyPort()))
        }))
      } catch { return null }
    },
    applyProxy: async () => {
      await safeApplyProxy(proxyPort())
      const cur = loadSettings()
      if (!cur.sysProxyOn) { cur.sysProxyOn = true; saveSettings(cur) }
      if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', true)
      refreshTrayMenu(() => win)
      void syncTrayState()
    },
    fallbackGroup: 'AUTO',
    intervalMs: 30000,
    failureThreshold: 2,
    log: (msg: string) => { coreState.logs.push(msg) }
  })
}


/* ───────────── v1.4 控制通道 / MCP / iPhone 伴侣共用的状态与动作 ───────────── */

/** 从 mihomo /proxies 解析 PROXY 组的实际出口节点（穿透 AUTO 等自动组） */
export function resolveProxySelection(proxies: any): { groupNow: string; node: string; nodePath: string[] } {
  const g = proxies && proxies.PROXY
  const groupNow = g && g.now ? String(g.now) : ''
  let cur = groupNow
  const nodePath: string[] = groupNow ? ['PROXY', groupNow] : []
  for (let i = 0; i < 4 && cur && proxies[cur] && proxies[cur].now; i++) {
    const next = String(proxies[cur].now)
    if (!next || next === cur) break
    cur = next
    nodePath.push(cur)
  }
  return { groupNow, node: cur, nodePath }
}

/** 控制通道统一状态：node 返回实际出口节点，tunActive 返回是否真正接管，出口 IP 后台探测 */
export async function buildControlStatus(): Promise<Record<string, any>> {
  const s = loadSettings()
  let groupNow = ''
  let node = ''
  let nodePath: string[] = []
  try {
    const r = await apiGet('/proxies')
    const sel = resolveProxySelection(r && r.proxies)
    groupNow = sel.groupNow; node = sel.node; nodePath = sel.nodePath
  } catch { /* 内核未运行 */ }
  const ps = await inspectSystemProxyState().catch(() => null)
  let tunActive = false
  if (coreState.running && s.tun?.enable && isElevatedRunning()) {
    if (process.platform === 'win32') {
      // Windows TUN 启动时已校验真实虚拟网卡出现；非 macOS 的 netstat/scutil 探测为空，这里按提权内核状态判定
      tunActive = true
    } else {
      try {
        const occ = await readTunOccupancy()
        tunActive = !occ.probeFailed && (occ.routes.length > 0 || occ.dnsHijacked)
      } catch { /* ignore */ }
    }
  }
  const port = coreState.running ? proxyPort() : undefined
  let exit = peekExitIp(port)
  if (coreState.running && !exit.fresh && !exit.probing) {
    void probeExitIp(port).catch(() => '')
    exit = peekExitIp(port)
  }
  return {
    app: 'iMrocket', version: app.getVersion(), pid: process.pid,
    coreRunning: !!coreState.running, corePid: coreState.pid || 0, coreVersion: coreState.version || '',
    mode: s.mode || 'rule', node, groupNow, nodePath, kernel: s.kernel || 'mihomo',
    sysProxyOn: !!s.sysProxyOn, sysProxyActive: !!(ps && ps.ownActive),
    tunEnabled: !!s.tun?.enable, tunActive,
    exitIp: exit.ip || '', exitProbing: !exit.fresh,
    timestamp: Date.now()
  }
}

async function controlConnect(): Promise<{ ok: boolean; message?: string }> {
  try {
    if (!coreState.running) await startKernel()
    const s = loadSettings()
    if (s.tun?.enable) await setTunSetting(true)
    else {
      await switchToSystemProxyMode()
      const cur = loadSettings(); cur.sysProxyOn = true; saveSettings(cur)
    }
    refreshTrayMenu(() => win)
    try { getTimeline().record('core', 'CLI 开启连接') } catch { /* ignore */ }
    return { ok: true, message: '已开启连接' }
  } catch (e: any) { return { ok: false, message: String((e && e.message) || e) } }
}

async function controlDisconnect(): Promise<{ ok: boolean; message?: string }> {
  try {
    await stopKernel()
    try { getTimeline().record('core', 'CLI 断开连接') } catch { /* ignore */ }
    return { ok: true, message: '已断开连接' }
  } catch (e: any) { return { ok: false, message: String((e && e.message) || e) } }
}

async function controlSelectNode(name: string): Promise<{ ok: boolean; message?: string }> {
  try {
    if (!coreState.running) return { ok: false, message: '内核未运行，请先开启连接' }
    // mihomo PUT /proxies 对不存在的成员会返回 4xx JSON 而不是抛错；先校验，避免 AI/CLI 收到“已切换”的假成功
    const g = await apiGet('/proxies/PROXY')
    const all: string[] = Array.isArray(g && g.all) ? g.all.map((x: any) => String(x)) : []
    if (!all.includes(name)) return { ok: false, message: '找不到节点或分组：' + name }
    await apiRequest('PUT', '/proxies/PROXY', { name })
    await syncProxiesAfterSwitch(true, 'cli', 'PROXY', name)
    try { getTimeline().record('system', 'CLI 切换节点：' + name, '', 'info', { node: name }) } catch { /* ignore */ }
    return { ok: true, message: '已切换节点：' + name }
  } catch (e: any) { return { ok: false, message: String((e && e.message) || e) } }
}

async function controlTestDelay(name: string): Promise<Record<string, any>> {
  const node = String(name || '').trim()
  if (!node) return { ok: false, message: '缺少节点名称' }
  if (!coreState.running) return { ok: false, name: node, message: '内核未运行，请先开启连接' }
  const st = loadSettings()
  const u = st.delayTestUrl || DEFAULT_DELAY_TEST_URL
  const tmo = Math.max(1, Number(st.delayTestTimeout) || 5) * 1000
  try {
    const d = await apiGet('/proxies/' + encodeURIComponent(node) + '/delay?timeout=' + tmo + '&url=' + encodeURIComponent(u), Math.max(8000, tmo + 3000))
    const delay = d && typeof d.delay === 'number' ? d.delay : 0
    if (!delay) return { ok: false, name: node, delay: 0, timeout: true, message: '节点延迟测试超时' }
    return { ok: true, name: node, delay, timeout: false }
  } catch (e: any) {
    return { ok: false, name: node, delay: 0, timeout: true, message: String((e && e.message) || e) }
  }
}

/** 全组测速（只读），供节点体检与自动选优共用 */
async function measureProxyGroup(): Promise<{ ok: boolean; res?: Record<string, number>; message?: string }> {
  if (!coreState.running) return { ok: false, message: '内核未运行，请先开启连接' }
  const st = loadSettings()
  const u = st.delayTestUrl || DEFAULT_DELAY_TEST_URL
  const tmo = Math.max(1, Number(st.delayTestTimeout) || 5) * 1000
  try {
    const res = await apiGet('/group/' + encodeURIComponent('PROXY') + '/delay?timeout=' + tmo + '&url=' + encodeURIComponent(u), Math.max(45000, tmo * 4))
    if (!res || typeof res !== 'object' || (res as any).message) {
      return { ok: false, message: /timeout|deadline exceeded/i.test(String((res as any)?.message || '')) ? '没有可用节点（全部超时）' : '测速失败' }
    }
    return { ok: true, res: res as Record<string, number> }
  } catch (e: any) {
    return { ok: false, message: String((e && e.message) || e) }
  }
}

async function controlPickFastest(): Promise<{ ok: boolean; name?: string; delay?: number; tested?: number; failed?: number; message?: string }> {
  if (!coreState.running) return { ok: false, message: '内核未运行，请先开启连接' }
  const m = await measureProxyGroup()
  if (!m.ok || !m.res) return { ok: false, message: m.message || '测速失败' }
  const res = m.res
  let best = '', bestDelay = Infinity
  let tested = 0, failed = 0
  for (const [name, d] of Object.entries(res)) {
    tested++
    if (typeof d === 'number' && d > 0 && d < bestDelay) { best = name; bestDelay = d }
    else failed++
  }
  if (!best) return { ok: false, message: '没有可用节点', tested, failed }
  try {
    await apiRequest('PUT', '/proxies/' + encodeURIComponent('PROXY'), { name: best })
    await syncProxiesAfterSwitch(true, 'cli', 'PROXY', best)
    try { getTimeline().record('system', 'AI 选择最低延迟节点：' + best, bestDelay + 'ms', 'info', { node: best, delay: bestDelay }) } catch { /* ignore */ }
    return { ok: true, name: best, delay: bestDelay, tested, failed, message: '已切换到最低延迟节点：' + best }
  } catch (e: any) { return { ok: false, message: String((e && e.message) || e) } }
}

/** 节点健康巡检：只测速不切换；只返回最快的 N 个，避免把 2898 个节点全部塞给 AI */
async function controlNodeHealth(limit = 10): Promise<Record<string, any>> {
  if (!coreState.running) return { ok: false, message: '内核未运行，请先开启连接' }
  const m = await measureProxyGroup()
  if (!m.ok || !m.res) return { ok: false, message: m.message || '测速失败' }
  const entries = Object.entries(m.res).filter(([, d]) => typeof d === 'number' && d > 0) as Array<[string, number]>
  entries.sort((a, b) => a[1] - b[1])
  let current = '', groupNow = ''
  try {
    const r = await apiGet('/proxies')
    const sel = resolveProxySelection(r && r.proxies)
    current = sel.node; groupNow = sel.groupNow
  } catch { /* ignore */ }
  const curRaw = groupNow && typeof m.res[groupNow] === 'number' ? m.res[groupNow] : (current && typeof m.res[current] === 'number' ? m.res[current] : 0)
  const tested = Object.keys(m.res).length
  return {
    ok: true, tested, alive: entries.length, dead: Math.max(0, tested - entries.length),
    current, currentDelay: curRaw > 0 ? curRaw : 0,
    fastest: entries[0] ? { name: entries[0][0], delay: entries[0][1] } : null,
    top: entries.slice(0, Math.max(1, Math.min(50, limit))).map(([name, delay]) => ({ name, delay })),
    measuredAt: Date.now()
  }
}

/** 一键自愈工作流：调用前确保 coreBusy 不影响；动作全部复用上面的控制函数 */
async function controlAutoHeal(): Promise<AutoHealResult> {
  return runAutoHeal({
    getStatus: async () => buildControlStatus(),
    connect: controlConnect,
    disconnect: controlDisconnect,
    pickFastest: controlPickFastest,
    testDelay: controlTestDelay
  })
}

/** 控制面依赖集合：本机 Unix Socket（CLI/MCP）与局域网 HTTPS（iPhone 伴侣）共用同一套动作 */

/* ───────────── 流量账本 / 规则流量归因 / 审计日志 ───────────── */

/** 节点名 → 来源订阅（按订阅顺序模拟 autoRename 去重命名；30 秒缓存） */
let flowSubLookupCache: { at: number; map: Map<string, { id: string; name: string }> } | null = null
function flowNodeSubLookup(nodeName: string): { id: string; name: string } | null {
  const now = Date.now()
  if (!flowSubLookupCache || now - flowSubLookupCache.at > 30000) {
    const map = new Map<string, { id: string; name: string }>()
    try {
      const autoRename = loadSettings().autoRename !== false
      const seen = new Map<string, number>()
      for (const sub of loadSubs()) {
        if (!sub.content) continue
        let proxies: any[] = []
        try { proxies = applySubFilter(parseSubscriptionText(sub.content).proxies, sub.filter) } catch { proxies = [] }
        for (const p of proxies) {
          if (!p || !p.name) continue
          let name = String(p.name)
          const n = seen.get(name)
          if (n !== undefined) {
            seen.set(name, n + 1)
            if (autoRename) name = name + '-' + (n + 1)
          } else seen.set(name, 0)
          if (!map.has(name)) map.set(name, { id: sub.id, name: sub.name })
        }
      }
    } catch { /* 订阅解析失败不影响账本写入 */ }
    flowSubLookupCache = { at: now, map }
  }
  return flowSubLookupCache.map.get(nodeName) || null
}

function syncFlowLedgerFromSettings(s?: any): void {
  const st = s || loadSettings()
  const prevEnabled = flowRuntime.config.enabled
  configureFlowLedger({ config: st.flowLedger, subLookup: flowNodeSubLookup })
  if (prevEnabled && !flowRuntime.config.enabled) {
    try { resetFlowTracking() } catch { /* ignore */ }
  }
}

function flowFiltersFromParams(p: Record<string, any> = {}): any {
  const q: any = {}
  const since = p.since !== undefined ? Number(p.since) : NaN
  const until = p.until !== undefined ? Number(p.until) : NaN
  if (Number.isFinite(since) && since > 0) q.since = since
  if (Number.isFinite(until) && until > 0) q.until = until
  for (const k of ['host', 'rule', 'sub', 'node', 'process', 'ruleType']) {
    if (p[k] !== undefined && String(p[k]).trim()) q[k] = String(p[k]).trim()
  }
  if (p.limit !== undefined && Number.isFinite(Number(p.limit))) q.limit = Number(p.limit)
  if (p.offset !== undefined && Number.isFinite(Number(p.offset))) q.offset = Number(p.offset)
  return q
}

const FLOW_GROUPS = new Set(['domain', 'rule', 'sub', 'node', 'process'])

function flowStatusPayload(): any {
  let st: any = { records: 0, days: 0, up: 0, down: 0, bytes: 0, oldest: 0, newest: 0 }
  let dir = ''
  try {
    const led = getFlowLedger()
    st = led.stats()
    dir = led.dir
  } catch { /* ignore */ }
  return { ok: true, enabled: !!flowRuntime.config.enabled, retentionDays: flowRuntime.config.retentionDays, dir, ...st }
}

function flowTrendPayload(params: any = {}): any {
  try {
    const q = flowFiltersFromParams(params)
    const recs = getFlowLedger().exportRecords({ ...q, since: q.since, until: q.until })
    const buckets = new Map<string, { day: string; up: number; down: number; connections: number }>()
    for (const r of recs) {
      const t = Number(r.endAt || r.startAt || 0)
      if (!t) continue
      const d = new Date(t)
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      let b = buckets.get(key)
      if (!b) { b = { day: key, up: 0, down: 0, connections: 0 }; buckets.set(key, b) }
      b.up += Number(r.up) || 0
      b.down += Number(r.down) || 0
      b.connections += 1
    }
    // 补全连续日期（最多 30 天），让趋势图不会因为某天没连接而断档
    const now = new Date()
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    let start: Date
    if (q.since) start = new Date(q.since)
    else if (buckets.size) {
      const first = Array.from(buckets.keys()).sort()[0]
      start = new Date(first + 'T00:00:00')
    } else start = new Date(end.getTime() - 6 * 86400000)
    start = new Date(start.getFullYear(), start.getMonth(), start.getDate())
    if (end.getTime() - start.getTime() > 29 * 86400000) start = new Date(end.getTime() - 29 * 86400000)
    const days: Array<{ day: string; label: string; up: number; down: number; connections: number }> = []
    for (let t = start.getTime(); t <= end.getTime(); t += 86400000) {
      const d = new Date(t)
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      const b = buckets.get(key)
      days.push({ day: key, label: `${d.getMonth() + 1}/${d.getDate()}`, up: b?.up || 0, down: b?.down || 0, connections: b?.connections || 0 })
    }
    const peak = days.reduce((m, x) => Math.max(m, x.up + x.down), 0)
    return { ok: true, days, peak }
  } catch (e: any) { return { ok: false, days: [], peak: 0, message: String((e && e.message) || e) } }
}

function flowQueryPayload(params: any = {}): any {
  const q = flowFiltersFromParams(params)
  const by = String(params.groupBy || params.by || '').toLowerCase()
  const led = getFlowLedger()
  const res = led.query(q)
  const out: any = { ok: true, total: res.total, matched: res.matched, summary: res.summary, records: res.records }
  if (FLOW_GROUPS.has(by)) {
    out.groupBy = by
    out.rows = aggregateRecords(led.exportRecords(q), by as any)
  }
  return out
}

/** 运行时规则（保留内核 extra.hitCount / hitAt / missCount 与 size） */
async function runtimeRulesWithExtra(): Promise<any[]> {
  const rr = await apiGet('/rules')
  return Array.isArray(rr && rr.rules) ? rr.rules.map((x: any) => ({
    type: String(x && x.type || ''),
    payload: String(x && x.payload || ''),
    proxy: String(x && x.proxy || '').replace(/^route\(/, '').replace(/\)$/, ''),
    ...(typeof x?.size === 'number' ? { size: x.size } : {}),
    ...(x && x.extra && typeof x.extra === 'object' ? { extra: x.extra } : {})
  })) : []
}

async function ruleAttributionPayload(params: any = {}): Promise<any> {
  const rules = await runtimeRulesWithExtra()
  const q = flowFiltersFromParams(params)
  const days = Number(params.days)
  if (q.since === undefined && Number.isFinite(days) && days > 0) q.since = Date.now() - days * 86400000
  const flows = getFlowLedger().exportRecords(q)
  const attribution = attributeRules(rules, flows)
  return { ok: true, ruleCount: rules.length, attribution, flowSuggestions: attribution.flowSuggestions, summary: attribution.summary }
}

/** 规则体检一键清理：只删「自定义规则」里与目标匹配的行，写前存快照，写后留审计 */
async function applyRuleAuditCleanup(rawIndexes: any[]): Promise<any> {
  const indexes = (Array.isArray(rawIndexes) ? rawIndexes : []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0)
  if (!indexes.length) return { ok: false, message: '没有选中要清理的规则' }
  if (!coreState.running) return { ok: false, message: '内核未运行，无法读取当前规则列表' }
  const rules = await runtimeRulesWithExtra()
  const targets = indexes.map((i) => rules[i]).filter(Boolean).map((r: any) => ({ type: r.type, payload: r.payload, proxy: r.proxy }))
  if (!targets.length) return { ok: false, message: '规则下标已过期，请重新体检' }
  const st: any = loadSettings()
  const before: string[] = Array.isArray(st.customRules) ? st.customRules : []
  const applied = applyRuleAuditActions(before, targets)
  if (!applied.removed.length) {
    return { ok: false, message: '这些规则不在「自定义规则」里（来自内置/场景/规则集/订阅），无法直接删除；请到对应来源修改', removed: [] }
  }
  let snapshot: any = null
  try { snapshot = snapshotStoreOf().capture('规则体检清理前', 'rule-audit-apply') } catch { snapshot = null }
  if (!snapshot) return { ok: false, message: '创建配置快照失败，已取消清理' }
  const next = { ...st, customRules: applied.rules }
  const err = prevalidateSettings(next)
  if (err) return { ok: false, message: '规则校验失败：' + err, snapshotId: snapshot.id }
  saveSettings(next)
  await applyConfigHot()
  try { await ensureEnhancementsSync(loadSettings()) } catch { /* 增强层失败保留内核原生规则生效 */ }
  const entry = recordAudit({
    action: 'rule-audit-apply',
    detail: `规则体检清理自定义规则 ${applied.removed.length} 条`,
    removed: applied.removed,
    indexes,
    targets,
    snapshotId: snapshot.id,
    remaining: applied.rules.length
  })
  try { getTimeline().record('system', '规则体检已应用清理', `删除 ${applied.removed.length} 条自定义规则（快照 ${String(snapshot.id).slice(0, 8)}）`, 'warn', { snapshot: snapshot.id }) } catch { /* ignore */ }
  return { ok: true, removed: applied.removed, removedCount: applied.removed.length, remaining: applied.rules.length, snapshotId: snapshot.id, auditId: entry?.id || '' }
}

function buildControlDeps(): ControlDeps {
  return {
    getStatus: buildControlStatus,
    on: controlConnect,
    off: controlDisconnect,
    setMode: async (mode: string) => {
      const r = await applyRouteMode(mode)
      if (r.ok && win && !win.isDestroyed()) win.webContents.send('evt:mode', mode)
      return r
    },
    getNodes: async () => {
      try {
        const r = await apiGet('/proxies')
        const g = (r && r.proxies && r.proxies['PROXY']) || {}
        const all = Array.isArray(g.all) ? g.all.map((x: any) => String(x)) : []
        const sel = resolveProxySelection(r && r.proxies)
        return { nodes: all, current: sel.groupNow || (g.now ? String(g.now) : ''), currentNode: sel.node, group: 'PROXY' }
      } catch (e: any) {
        return { nodes: [], current: '', currentNode: '', group: 'PROXY', message: String((e && e.message) || e) }
      }
    },
    show: async () => {
      try {
        if (win && !win.isDestroyed()) {
          if (win.isMinimized()) win.restore()
          win.show()
          win.focus()
          return { ok: true, message: '已唤起主窗口' }
        }
        return { ok: false, message: '主窗口尚未创建' }
      } catch (e: any) { return { ok: false, message: String((e && e.message) || e) } }
    },
    selectNode: controlSelectNode,
    testDelay: controlTestDelay,
    pickFastest: controlPickFastest,
    nodeHealth: (limit?: number) => controlNodeHealth(limit && limit > 0 ? limit : 10),
    autoHeal: controlAutoHeal,
    getGuard: () => getGuardStats() as any,
    flowQuery: async (params: Record<string, string>) => {
      try { return flowQueryPayload(params) } catch (e: any) { return { ok: false, message: String((e && e.message) || e) } }
    },
    ruleAttribution: async (params: Record<string, string>) => {
      try { return await ruleAttributionPayload(params) } catch (e: any) { return { ok: false, message: String((e && e.message) || e) } }
    },
    ruleApply: async (params: Record<string, string>) => {
      try {
        let indexes: any = params.indexes
        if (typeof indexes === 'string') { try { indexes = JSON.parse(indexes) } catch { indexes = [] } }
        return await applyRuleAuditCleanup(Array.isArray(indexes) ? indexes : [])
      } catch (e: any) { return { ok: false, message: String((e && e.message) || e) } }
    },
    auditLog: async (params: Record<string, string>) => {
      const limit = Number(params.limit) || 50
      const entries = getAuditLog(limit)
      return { entries, count: entries.length }
    }
  }
}

/* ───────────── v1.4 iMrocket Link：iPhone 伴侣的局域网 HTTPS 控制服务 ───────────── */

let remoteLinkHandle: RemoteLinkHandle | null = null
let remoteLinkLastInfo: RemoteLinkInfo | null = null

function emptyRemoteInfo(port = 47821, message?: string): RemoteLinkInfo {
  return { ok: true, running: false, port, token: '', fingerprint: '', urls: [], pairUrl: '', qrSvg: '', message }
}

async function stopRemoteLinkService(): Promise<void> {
  const h = remoteLinkHandle
  remoteLinkHandle = null
  if (h) {
    try { await h.close() } catch { /* ignore */ }
  }
}

/** Studio 模式下 iMrocket Link 由外层原生壳提供 HTTPS 监听；Studio 只通过控制 Socket 查询与触发重载 */
async function fetchNativeRemoteLinkInfo(): Promise<RemoteLinkInfo> {
  try {
    const r = await nativeControlRequest('/remotelink', 'GET', null, 20000)
    if (r.json && typeof r.json === 'object') {
      const info = r.json as unknown as RemoteLinkInfo
      const out: RemoteLinkInfo = {
        ok: info.ok !== false,
        running: !!info.running,
        port: Number(info.port) || 47821,
        token: String(info.token || ''),
        fingerprint: String(info.fingerprint || ''),
        urls: Array.isArray(info.urls) ? info.urls : [],
        pairUrl: String(info.pairUrl || ''),
        qrSvg: info.pairUrl ? makeQrSvg(String(info.pairUrl)) : ''
      }
      if (info.message) out.message = String(info.message)
      remoteLinkLastInfo = out
      return out
    }
    return emptyRemoteInfo(loadSettings().remoteLink?.port || 47821, r.text || '原生壳未响应')
  } catch (e: any) {
    return emptyRemoteInfo(loadSettings().remoteLink?.port || 47821, String((e && e.message) || e))
  }
}

async function applyRemoteLinkService(): Promise<RemoteLinkInfo> {
  if (isStudio) return await fetchNativeRemoteLinkInfo()
  const s = loadSettings()
  const cfg = s.remoteLink || { enabled: false, port: 47821, token: '' }
  if (!cfg.enabled) {
    await stopRemoteLinkService()
    remoteLinkLastInfo = null
    return emptyRemoteInfo(cfg.port)
  }
  let token = cfg.token
  if (!token) {
    token = crypto.randomBytes(24).toString('base64url')
    s.remoteLink = { ...cfg, token }
    saveSettings(s)
  }
  if (remoteLinkHandle && remoteLinkHandle.info.ok && remoteLinkHandle.info.port === cfg.port && remoteLinkHandle.info.token === token) {
    return remoteLinkHandle.info
  }
  await stopRemoteLinkService()
  const handle = await startRemoteLink(buildControlDeps(), { dataDir: app.getPath('userData'), port: cfg.port, token })
  remoteLinkHandle = handle
  remoteLinkLastInfo = handle.info
  if (!handle.info.ok) {
    coreState.logs.push('[remote-link] 启动失败：' + String(handle.info.message || '未知错误'))
  }
  return handle.info
}

function getRemoteLinkInfo(): RemoteLinkInfo {
  if (remoteLinkHandle && remoteLinkHandle.info.ok) return remoteLinkHandle.info
  if (remoteLinkLastInfo && !remoteLinkLastInfo.ok) return remoteLinkLastInfo
  const s = loadSettings()
  return emptyRemoteInfo(s.remoteLink?.port || 47821)
}

async function runRuleProviderUpdate(name: string): Promise<any> {
  const nm = String(name || '').trim()
  const initial = (loadSettings().ruleProviders || []).find((x: any) => x.name === nm)
  if (!initial) return { ok: false, status: 'failed', name: nm, reason: '规则集不存在', keptOld: false, hasOld: false, lastAttemptAt: new Date().toISOString() }
  if (ruleProviderRunNames.has(nm)) return { ok: false, status: 'failed', name: nm, reason: '规则集正在更新，请稍候', keptOld: false, hasOld: false, lastAttemptAt: new Date().toISOString() }
  ruleProviderRunNames.add(nm)
  try {
    const userData = app.getPath('userData')
    const res = await updateRuleProviderFile({
      userData, name: initial.name, url: initial.url, behavior: initial.behavior,
      etag: initial.etag, lastModified: initial.lastModified,
      sha256: initial.sha256, bytes: initial.bytes, entries: initial.entries, updatedAt: initial.updatedAt
    })
    const s = loadSettings()
    const cur = (s.ruleProviders || []).find((x: any) => x.name === nm)
    if (!cur) {
      try { fs.unlinkSync(ruleSetPath(userData, nm)) } catch { /* 已被删除，清理竞态缓存 */ }
      return { ...res, ok: false, status: 'failed', reason: '规则集已删除', keptOld: false }
    }
    cur.lastAttemptAt = res.lastAttemptAt
    cur.lastHttpStatus = res.httpStatus
    if (res.ok) {
      cur.lastError = ''
      cur.failCount = 0
      if (res.status === 'updated') {
        cur.etag = res.etag
        cur.lastModified = res.lastModified
        cur.sha256 = res.sha256
        cur.bytes = res.bytes
        cur.entries = res.entries
        cur.updatedAt = res.updatedAt
      } else {
        // 304：保留旧摘要与更新时间，只补全服务端下发的校验头
        if (res.etag) cur.etag = res.etag
        if (res.lastModified) cur.lastModified = res.lastModified
        if (!cur.bytes && res.bytes) cur.bytes = res.bytes
      }
    } else {
      // 失败绝不动旧缓存与旧 sha256/updatedAt，只记录失败状态供界面与退避使用
      cur.lastError = res.reason || '更新失败'
      cur.failCount = Math.min(100, (Number(cur.failCount) || 0) + 1)
    }
    saveSettings(s)
    let reloaded = false
    let reloadError = ''
    if (res.ok && res.status === 'updated') {
      if (coreState.running) {
        try { await applyConfigHot(); reloaded = true } catch (e: any) { reloadError = String((e && e.message) || e) }
      } else {
        // 内核未运行：只重写 config.yaml，不主动拉起内核；下次连接时按 file 类型引用新缓存
        try { writeConfig() } catch { /* ignore */ }
      }
    }
    return { ...res, ...(reloaded ? { reloaded: true } : {}), ...(reloadError ? { reloadError } : {}) }
  } finally {
    ruleProviderRunNames.delete(nm)
  }
}

async function ruleProviderPass(): Promise<void> {
  if (ruleProviderBusy) return
  let userData = ''
  try { userData = app.getPath('userData') } catch { return }
  const list = loadSettings().ruleProviders || []
  if (!list.length) return
  const now = Date.now()
  const due = list.filter((p: any) => ruleProviderNeedsRefresh(p, userData, now))
  if (!due.length) return
  ruleProviderBusy = true
  try {
    for (const p of due) {
      if (ruleProviderRunNames.has(p.name)) continue
      const r = await runRuleProviderUpdate(p.name)
      if (r && !r.ok) {
        coreState.logs.push('[ruleset] 自动更新失败：' + p.name + ' · ' + String(r.reason || '未知错误') + (r.keptOld ? '（已保留旧缓存）' : ''))
      }
    }
  } catch (e: any) {
    coreState.logs.push('[ruleset] 自动更新异常：' + String((e && e.message) || e))
  } finally {
    ruleProviderBusy = false
  }
}

function scheduleRuleProviderPass(delayMs = 8000): void {
  if (ruleProviderKick) { clearTimeout(ruleProviderKick); ruleProviderKick = null }
  ruleProviderKick = setTimeout(() => { ruleProviderKick = null; void ruleProviderPass() }, Math.max(0, delayMs))
  try { ruleProviderKick.unref?.() } catch { /* ignore */ }
}

function startRuleProviderTimer(): void {
  if (ruleProviderTimer) { clearInterval(ruleProviderTimer); ruleProviderTimer = null }
  scheduleRuleProviderPass(8000)
  // v0.8.0：到期判断以「分钟/小时」计，5 分钟轮询一次足够（原 60s 每次都要同步读盘解析 settings.json）
  // 规则集增删/手动更新后由对应 IPC 立即处理，不依赖这个轮询
  ruleProviderTimer = setInterval(() => { void ruleProviderPass() }, 5 * 60 * 1000)
  try { ruleProviderTimer.unref?.() } catch { /* ignore */ }
}

function stopRuleProviderTimer(): void {
  if (ruleProviderTimer) { clearInterval(ruleProviderTimer); ruleProviderTimer = null }
  if (ruleProviderKick) { clearTimeout(ruleProviderKick); ruleProviderKick = null }
}

function snapshotStoreOf(): SnapshotStore {
  if (!snapshotStore) snapshotStore = new SnapshotStore(app.getPath('userData'))
  return snapshotStore
}

function registerIpc(): void {
  // light=true：后台轮询只关心 running/pid，不每次跨 IPC 搬 200 条日志（完整状态仍由 loadCore() 获取）
  ipcMain.handle('core:status', (_e, light?: boolean) => ({
    ...coreState,
    logs: light ? [] : coreState.logs.slice(-200),
    kernel: getKernel(),
    bin: light ? '' : coreBin(),
    binExists: light ? true : fs.existsSync(coreBin()),
    configPath: light ? '' : configPath(),
    ...(light ? {} : { singboxAvailable: fs.existsSync(coreBin('singbox')), singboxReport: getKernel() === 'singbox' ? lastSingboxReport : null })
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
    try { getTimeline().record('core', '内核已启动 / 连接已开启', 'mihomo ' + String(coreState.version || '')) } catch { /* ignore */ }
    return true
  })
  ipcMain.handle('core:stop', async () => {
    await stopKernel()
    try { getTimeline().record('core', '内核已停止 / 连接已断开') } catch { /* ignore */ }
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
    const out = path.join(app.getPath('desktop'), 'imrocket-mitm-ca.pem')
    fs.copyFileSync(ca.caPath, out)
    return { ok: true, path: out }
  })

  // ---- v1.2.0 MITM Inspector 2.0：HAR 导出 / cURL / 重放 ----
  ipcMain.handle('mitm:exportHar', async (_e, targetPath?: string) => {
    if (!mitmState.records.length) return { ok: false, message: '还没有解密记录可导出' }
    let out = typeof targetPath === 'string' ? targetPath.trim() : ''
    if (!out) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const saveOpts = {
        title: '导出 HAR 抓包',
        defaultPath: path.join(app.getPath('desktop'), 'imrocket-capture-' + stamp + '.har'),
        filters: [{ name: 'HTTP Archive (HAR)', extensions: ['har'] }, { name: 'JSON', extensions: ['json'] }]
      }
      const r = win ? await dialog.showSaveDialog(win, saveOpts) : await dialog.showSaveDialog(saveOpts)
      if (r.canceled || !r.filePath) return { canceled: true }
      out = r.filePath
    }
    const har = buildHar(mitmState.records, app.getVersion())
    fs.mkdirSync(path.dirname(out), { recursive: true })
    writeJsonAtomic(out, har)
    return { ok: true, path: out, count: mitmState.records.length }
  })

  ipcMain.handle('mitm:copyCurl', (_e, id: number) => {
    const rec = mitmState.records.find((r) => r.id === Number(id))
    if (!rec) return { ok: false, message: '记录不存在或已被清空' }
    const command = buildCurlCommand(rec)
    clipboard.writeText(command)
    return { ok: true, command }
  })

  ipcMain.handle('mitm:replay', async (_e, id: number, opts?: { direct?: boolean; timeoutMs?: number }) => {
    const rec = mitmState.records.find((r) => r.id === Number(id))
    if (!rec) return { ok: false, status: 0, ms: 0, headers: {}, body: '', bytes: 0, error: '记录不存在或已被清空' }
    const s = loadSettings()
    const proxyPort = opts && opts.direct ? 0 : s.mixedPort
    return await replayRecord(rec, { proxyPort, timeoutMs: opts && opts.timeoutMs })
  })

  // ---- v1.2.0 专业测速中心 ----
  let speedRunning = false
  ipcMain.handle('speed:run', async (_e, opts?: { via?: 'proxy' | 'direct'; downBytes?: number; upBytes?: number; streams?: number; latencySamples?: number }) => {
    if (speedRunning) throw new Error('测速正在进行中，请等待当前测速完成')
    speedRunning = true
    try {
      const s = loadSettings()
      const via = opts && opts.via === 'direct' ? 'direct' : 'proxy'
      const result = await runSpeedtest({
        proxyPort: via === 'proxy' ? s.mixedPort : 0,
        baseUrl: process.env.IMROCKET_SPEEDTEST_BASE || undefined,
        downBytes: opts && opts.downBytes,
        upBytes: opts && opts.upBytes,
        streams: opts && opts.streams,
        latencySamples: opts && opts.latencySamples,
        onPhase: (p) => { try { if (win && !win.isDestroyed()) win.webContents.send('evt:speed', p) } catch { /* ignore */ } }
      })
      appendSpeedHistory(app.getPath('userData'), result)
      return result
    } finally { speedRunning = false }
  })
  ipcMain.handle('speed:history', () => loadSpeedHistory(app.getPath('userData')))
  ipcMain.handle('speed:clearHistory', () => {
    try { fs.rmSync(speedHistoryPath(app.getPath('userData')), { force: true }) } catch { /* ignore */ }
    return { ok: true }
  })

  // ---- v1.2.0 进程级实时网络监视 ----
  ipcMain.handle('netmon:sample', () => sampleProcessNet(1))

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
    const eff = await ensureEnhancementsSync(s)
    return { ok: true, effective: eff.active, port: eff.port, reasons: eff.reasons }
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
    const eff = await ensureEnhancementsSync(s)
    syncCronScheduler()
    return { ok: true, count: s.scripts.length, effective: eff.active, port: eff.port }
  })

  ipcMain.handle('scripts:types', () => ({ types: SCRIPT_TYPES, engines: SCRIPT_ENGINES }))
  ipcMain.handle('scripts:cronStatus', () => cronState)
  ipcMain.handle('scripts:emitEvent', async (_e, event: string, payload?: any) => {
    const results = await emitEventScripts(String(event || 'test'), payload || {})
    return { ok: true, results }
  })

  ipcMain.handle('scripts:test', async (_e, code: string, context?: any) => {
    try { return await runScriptAsync(String(code || ''), context || {}, { proxyPort: coreState.running ? proxyPort() : 0 }) }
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

  ipcMain.handle('notify:test', () => { notify('iMrocket通知测试', '通知开关工作正常', true); return true })
  // ── v0.7.0 泄漏演练（隐私体检）──
  ipcMain.handle('leakDrill:run', async (_e, webrtc: any) => {
    let probe: any
    if (webrtc && typeof webrtc === 'object' && typeof webrtc.ok === 'boolean') {
      const arr = (v: any): string[] => Array.isArray(v) ? v.filter((x: any) => typeof x === 'string' && x.length > 0 && x.length <= 64).slice(0, 20) : []
      probe = { ok: !!webrtc.ok, srflx: arr(webrtc.srflx), host: arr(webrtc.host), ms: Math.max(0, Number(webrtc.ms) || 0), error: typeof webrtc.error === 'string' ? webrtc.error.slice(0, 200) : undefined }
    }
    const report = await runLeakDrill({
      settings: loadSettings(),
      coreRunning: !!coreState.running,
      mixedPort: proxyPort(),
      deps: probe ? { probeWebRtc: async () => probe } : undefined
    })
    try { appendLeakReport(leakReportsFile(), report) } catch { /* 存档失败不影响本次结果 */ }
    return report
  })
  ipcMain.handle('leakDrill:history', () => readLeakReports(leakReportsFile()))
  ipcMain.handle('leakDrill:clear', () => { try { clearLeakReports(leakReportsFile()) } catch { /* ignore */ } return true })
  ipcMain.handle('leakDrill:markdown', (_e, id: string) => {
    const rep = readLeakReports(leakReportsFile()).find((r) => r.id === String(id || ''))
    return rep ? buildLeakReportMarkdown(rep) : ''
  })
  // 主进程写系统剪贴板：窗口未聚焦时 navigator.clipboard 会抛「Document is not focused」，用主进程兜底保证复制可用
  ipcMain.handle('leakDrill:copyMarkdown', (_e, id: string) => {
    const rep = readLeakReports(leakReportsFile()).find((r) => r.id === String(id || ''))
    if (!rep) return false
    try { clipboard.writeText(buildLeakReportMarkdown(rep)); return true } catch { return false }
  })
  // ── v0.7.0 断网保护 ──
  ipcMain.handle('killSwitch:status', () => killSwitchStatusPayload())
  // ── v0.9.7 持久化助手状态与卸载清理 ──
  ipcMain.handle('helper:status', async () => {
    const p = await helperPing({ timeoutMs: 800 })
    let st: any = null
    if (p.ok) { try { st = await readHelperStatus({ timeoutMs: 800 }) } catch { /* ignore */ } }
    return {
      installed: !!p.ok,
      active: !!p.ok && !!isPersistentHelperActive(),
      ksActive: !!(st && st.ok && st.ksActive),
      coreRunning: !!(st && st.ok && st.coreRunning)
    }
  })
  ipcMain.handle('helper:uninstall', async () => {
    try {
      if (loadSettings().tun?.enable) return { ok: false, error: '请先关闭 TUN 模式再卸载持久化助手' }
      const wasRunning = coreState.running
      if (isPersistentHelperActive()) {
        await withCoreBusy(async () => {
          stopTunHelperMonitor()
          await setTunHelperKillSwitch(false, { log: false })
          await stopCoreElevated({ allowPrompt: false, waitMs: 2500 })
        })
        // 卸载助手会带走 root 内核：若原本在连接，切回普通内核继续服务，避免卸载动作把用户网络掐断
        if (wasRunning) {
          try { await setCoreRunning(true) } catch { /* 恢复连接失败不影响卸载 */ }
        }
      }
      await runAdminCommand(buildHelperUninstallCommand(), ADMIN_PROMPTS.helperUninstall)
      tunKillSwitchActive = false
      emitKillSwitchStatus()
      coreState.logs.push('[helper] 已卸载持久化特权助手并清理 pf 规则')
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: String((e && e.message) || e) }
    }
  })
  ipcMain.handle('killSwitch:recover', async () => {
    const st = getKillSwitch().status()
    if (!st.wantEngage && !st.listening && !tunKillSwitchActive) return { ok: true, message: '当前未处于断网保护状态' }
    return recoverFromKillSwitch('用户点击「立即恢复网络」')
  })
  // ── v0.7.0 快捷键 / 原生状态 ──
  ipcMain.handle('shortcuts:status', () => ({
    ...shortcutsStatusPayload(),
    trayTitle: getTrayTitle(),
    traySpeed: normalizeTraySpeed(loadSettings().traySpeed)
  }))
  ipcMain.handle('settings:get', () => loadSettings())
  ipcMain.handle('settings:set', async (_e, rawPatch: any) => {
    const patch = rawPatch && typeof rawPatch === 'object' ? rawPatch : {}
    let prevSnapshot: any = null
    // 读最新设置 → 校验 → 写回 都在跨进程锁内完成，避免和原生壳 / 常驻 worker 的写入互相覆盖
    const next = updateSettings((cur) => {
      prevSnapshot = JSON.parse(JSON.stringify(cur))
      const next = { ...cur, ...patch }
      // v0.9.0：内核选择只接受 mihomo / singbox，其余值归一化为默认 mihomo 并落盘
      if (patch.kernel !== undefined) next.kernel = normalizeKernel(patch.kernel)
      if (patch.mixedPort !== undefined) {
        const v = Number(patch.mixedPort)
        if (!Number.isInteger(v) || v < 1024 || v > 65535) throw new Error('混合端口需为 1024–65535 的整数')
        next.mixedPort = v
      }
      if (patch.controllerPort !== undefined) {
        const v = Number(patch.controllerPort)
        if (!Number.isInteger(v) || v < 1024 || v > 65535) throw new Error('控制器端口需为 1024–65535 的整数')
        next.controllerPort = v
      }
      if ((patch.mixedPort !== undefined || patch.controllerPort !== undefined) && next.controllerPort === next.mixedPort) throw new Error('控制器端口不能与混合端口相同')
      if (patch.mode !== undefined && !['rule', 'global', 'direct', 'scene'].includes(String(patch.mode))) throw new Error('路由模式无效')
      if (patch.dns) next.dns = { ...cur.dns, ...patch.dns }
      if (patch.tun) next.tun = { ...cur.tun, ...patch.tun }
      if (patch.frontProxy) next.frontProxy = { ...cur.frontProxy, ...patch.frontProxy }
      if (patch.subUserAgent !== undefined) {
        const rawUa = String(patch.subUserAgent ?? '').trim()
        const ua = sanitizeUserAgent(rawUa)
        if (rawUa && !ua) throw new Error('订阅 User-Agent 包含非法控制字符')
        next.subUserAgent = ua
      }
      if (patch.subHeaders !== undefined) {
        const hr = normalizeSubHeaders(patch.subHeaders)
        if (!hr.ok) throw new Error('订阅请求头无效：' + hr.errors[0])
        next.subHeaders = hr.headers
      }
      if (patch.mux !== undefined) next.mux = normalizeMuxSettings({ ...(cur.mux || {}), ...(patch.mux || {}) })
      if (patch.killSwitch !== undefined) {
        const kpatch = typeof patch.killSwitch === 'boolean' ? { enable: patch.killSwitch } : (patch.killSwitch && typeof patch.killSwitch === 'object' ? patch.killSwitch : {})
        next.killSwitch = normalizeKillSwitch({ ...(cur.killSwitch || {}), ...kpatch })
      }
      if (patch.shortcuts !== undefined) {
        const un = normalizeShortcutSettings({ ...((cur.shortcuts as any) || {}), ...(patch.shortcuts && typeof patch.shortcuts === 'object' ? patch.shortcuts : {}) })
        if (un.errors.length) throw new Error(un.errors[0])
        next.shortcuts = un.settings
      }
      if (patch.flowLedger !== undefined) next.flowLedger = normalizeFlowConfig({ ...(cur.flowLedger || {}), ...(patch.flowLedger && typeof patch.flowLedger === 'object' ? patch.flowLedger : {}) })
      if (patch.traySpeed !== undefined) next.traySpeed = normalizeTraySpeed(patch.traySpeed)
      if (patch.menubarEnabled !== undefined) next.menubarEnabled = !!patch.menubarEnabled
      if (patch.pinnedNode !== undefined) next.pinnedNode = typeof patch.pinnedNode === 'string' ? patch.pinnedNode.trim() : ''
      // 明确开启智能选优时解除手动固定，恢复自动选优
      if (patch.smartPickGroup === true || patch.smartPickCross === true) next.pinnedNode = ''
      return next
    })
    if (patch.flowLedger !== undefined) syncFlowLedgerFromSettings(next)
    if (patch.kernel !== undefined) setKernel(next.kernel)
    if (patch.shortcuts !== undefined && !isStudio) refreshGlobalShortcuts()
    if (patch.traySpeed !== undefined || patch.lang !== undefined) refreshTrayTitle()
    if (patch.menubarEnabled !== undefined && !isStudio) syncMenubar(!!next.menubarEnabled)
    if (patch.killSwitch !== undefined && !isStudio) {
      emitKillSwitchStatus()
      const kst = getKillSwitch().status()
      if (!next.killSwitch?.enable && (kst.wantEngage || kst.listening || tunKillSwitchActive)) void recoverFromKillSwitch('用户关闭断网保护')
      else if (loadSettings().tun?.enable && isPersistentHelperActive()) void setTunHelperKillSwitch(!!next.killSwitch?.enable, { log: false })
    }
    if (patch.dns || patch.dnsLog !== undefined) setDnsLogConfig(!!next.dnsLog, [...(next.dns?.nameserver || []), ...(next.dns?.fallback || [])])
    if (patch.mitm) applyEffectiveMitmHostnames()
    if (patch.autoUpdateMin !== undefined) startAutoUpdateTimer()
    if (patch.lang !== undefined) { installAppMenu(() => win, next.lang === 'en' ? 'en' : 'zh'); refreshTrayMenu(() => win) }
    if (patch.mode !== undefined || patch.netScenes !== undefined) ensureNetSceneWatcher()
    if (isStudio && settingsPatchNeedsNativeApply(patch)) {
      // 纯显示设置只让原生壳刷新界面；只有影响配置/运行时的字段才触发 config rebuild + 热重载
      let nativePath = '/apply-settings'
      let nativeBody: Record<string, string> = { restart: '0', reload: settingsPatchNeedsNativeReload(patch) ? '1' : '0' }
      if (patch.kernel !== undefined) { nativePath = '/kernel'; nativeBody = { value: next.kernel === 'singbox' ? 'sing-box' : 'mihomo' } }
      const r = await nativeControlRequest(nativePath, 'POST', nativeBody, 220000)
      if (r.status !== 200 || !r.json?.ok) {
        // 原生壳应用失败：把 settings.json 回滚到修改前，避免 UI 报错但磁盘留下了未生效配置
        if (prevSnapshot) {
          try { replaceSettings(prevSnapshot) } catch (e) { console.error('[settings:set] 回滚设置失败:', e) }
          if (patch.kernel !== undefined) { try { setKernel(prevSnapshot.kernel) } catch { /* ignore */ } }
        }
        throw new Error(String(r.json?.message || r.json?.error || (patch.kernel !== undefined ? '原生壳切换内核失败' : '原生壳应用设置失败')))
      }
    }
    if (!isStudio && patch.pinnedNode !== undefined) {
      try { await syncPinnedNodeState(String(next.pinnedNode || '')) } catch { /* 锁定状态已落盘，内核同步失败不回滚设置 */ }
    }
    if (!isStudio && (patch.smartPickGroup !== undefined || patch.smartPickCross !== undefined)) {
      try {
        await applyConfigIfRunning()
        if ((next.smartPickGroup || next.smartPickCross) && !pinnedNodeName()) await smartPickNow(true)
      } catch { /* 智能选优应用失败不阻断设置保存 */ }
    }
    return next
  })
  ipcMain.handle('kernel:select', async (_e, kind: string) => {
    const k = String(kind || '').toLowerCase().includes('sing') ? 'singbox' : 'mihomo'
    const r = await nativeControlRequest('/kernel', 'POST', { value: k === 'singbox' ? 'sing-box' : 'mihomo' }, 220000)
    if (r.status !== 200 || !r.json?.ok) throw new Error(String(r.json?.message || '切换内核失败'))
    updateSettings((cur) => ({ ...cur, kernel: k }))
    return { ok: true, kernel: k, message: r.json?.message || '' }
  })
  ipcMain.handle('settings:reset', async () => {
    saveSettings(JSON.parse(JSON.stringify(DEFAULTS)))
    if (!isStudio) {
      try { syncMenubar(false) } catch { /* ignore */ }
      refreshGlobalShortcuts()
      if (getKillSwitch().status().wantEngage || getKillSwitch().status().listening) void recoverFromKillSwitch('恢复默认设置')
    }
    refreshTrayTitle()
    ensureNetSceneWatcher()
    await rebuildAndRestart()
    return true
  })
  ipcMain.handle('settings:apply', async () => {
    await rebuildAndRestart()
    return true
  })

  // 用户自带 WebDAV 加密备份（不需自有服务器 / Apple 账号）；配置保存在 userData/webdav.json（0600）
  const webdavCfgPath = () => path.join(app.getPath('userData'), 'webdav.json')
  const loadWebdavCfg = () => {
    try { return JSON.parse(fs.readFileSync(webdavCfgPath(), 'utf8')) } catch { return { url: '', user: '', pass: '' } }
  }
  const saveWebdavCfg = (cfg: any) => {
    try {
      const f = webdavCfgPath()
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, JSON.stringify({ url: cfg.url, user: cfg.user, pass: cfg.pass }), { encoding: 'utf8', mode: 0o600 })
      try { fs.chmodSync(f, 0o600) } catch { /* 某些卷不支持 chmod */ }
    } catch { /* 配置保存失败不影响本次已成功的上传/下载 */ }
  }
  ipcMain.handle('webdav:config:get', () => {
    const c = loadWebdavCfg()
    return { url: String(c.url || ''), user: String(c.user || ''), pass: String(c.pass || '') }
  })
  ipcMain.handle('webdav:config:set', (_e, raw?: any) => {
    const n = normalizeWebdavConfig(raw)
    if (!n.ok) return { ok: false, reason: n.reason }
    saveWebdavCfg(n.config)
    return { ok: true }
  })
  ipcMain.handle('backup:webdav-test', async (_e, raw?: any) => webdavTest(raw))
  ipcMain.handle('backup:webdav-upload', async (_e, req?: { url?: string; user?: string; pass?: string; password?: string }) => {
    try {
      const n = normalizeWebdavConfig(req)
      if (!n.ok) return n
      const password = typeof req?.password === 'string' ? req.password : ''
      if (password.length < BACKUP_MIN_PASSWORD || !password.trim()) {
        return { ok: false, reason: `WebDAV 备份必须设置至少 ${BACKUP_MIN_PASSWORD} 位的加密口令（不能全为空格），明文字段不会上传到远端` }
      }
      const profilesFile = path.join(app.getPath('userData'), 'profiles.json')
      const profiles = loadProfileStore(profilesFile, fs)
      const payload = createBackupPayload({ appVersion: app.getVersion(), settings: loadSettings() as any, subscriptions: loadSubs(), profiles })
      const envelope = encryptBackupPayload(payload, password)
      const text = JSON.stringify(envelope, null, 2) + '\n'
      const up = await webdavPutBackup(n.config, text)
      if (!up.ok) return up
      saveWebdavCfg(n.config)
      return { ok: true, bytes: up.data?.bytes || Buffer.byteLength(text), remote: up.data?.url, encrypted: true }
    } catch (e: any) {
      return { ok: false, reason: String((e && e.message) || e || 'WebDAV 上传失败') }
    }
  })
  ipcMain.handle('backup:webdav-download', async (_e, req?: { url?: string; user?: string; pass?: string }) => {
    try {
      const n = normalizeWebdavConfig(req)
      if (!n.ok) return n
      const got = await webdavGetBackup(n.config, BACKUP_MAX_BYTES)
      if (!got.ok || !got.data) return got
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const out = path.join(app.getPath('userData'), `webdav-restore-${stamp}.json`)
      fs.writeFileSync(out, got.data.text, { encoding: 'utf8', mode: 0o600 })
      try { fs.chmodSync(out, 0o600) } catch { /* ignore */ }
      saveWebdavCfg(n.config)
      return { ok: true, path: out, bytes: got.data.bytes, remote: got.data.url }
    } catch (e: any) {
      return { ok: false, reason: String((e && e.message) || e || 'WebDAV 下载失败') }
    }
  })

  // 完整数据备份：设置 + 订阅（含节点凭据）+ 配置文件；导出前由界面二次确认，文件权限 0600
  ipcMain.handle('backup:export', async (_e, target?: string | { path?: string; password?: string }) => {
    try {
      const req = typeof target === 'string' ? { path: target } : (target && typeof target === 'object' ? target : {})
      let out = String(req.path || '').trim()
      const password = typeof req.password === 'string' ? req.password : ''
      if (password && (password.length < BACKUP_MIN_PASSWORD || !password.trim())) {
        return { ok: false, reason: `备份口令至少 ${BACKUP_MIN_PASSWORD} 位，且不能全为空格` }
      }
      if (!out) {
        const d = new Date()
        const pad = (n: number): string => String(n).padStart(2, '0')
        const stamp = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes())
        const opts = {
          title: '导出完整备份',
          defaultPath: path.join(app.getPath('documents'), (password ? 'iMrocket加密备份-' : 'iMrocket备份-') + stamp + '.json'),
          filters: [{ name: 'iMrocket备份', extensions: ['json'] }]
        }
        const r = win && !win.isDestroyed() ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
        if (r.canceled || !r.filePath) return { ok: false, canceled: true }
        out = r.filePath
      }
      out = path.resolve(out)
      if (!/\.json$/i.test(out)) out += '.json'
      const profilesFile = path.join(app.getPath('userData'), 'profiles.json')
      const profiles = loadProfileStore(profilesFile, fs)
      const payload = createBackupPayload({
        appVersion: app.getVersion(),
        settings: loadSettings() as any,
        subscriptions: loadSubs(),
        profiles
      })
      const fileObj: any = password ? encryptBackupPayload(payload, password) : payload
      const text = JSON.stringify(fileObj, null, 2) + '\n'
      fs.mkdirSync(path.dirname(out), { recursive: true })
      fs.writeFileSync(out, text, { encoding: 'utf-8', mode: 0o600 })
      try { fs.chmodSync(out, 0o600) } catch { /* 某些卷不支持 chmod，不影响导出 */ }
      return {
        ok: true,
        path: out,
        encrypted: !!password,
        bytes: Buffer.byteLength(text),
        subscriptions: payload.data.subscriptions.length,
        profiles: payload.data.profiles?.profiles.length || 0
      }
    } catch (e: any) {
      return { ok: false, reason: String((e && e.message) || e || '导出失败') }
    }
  })

  // 完整数据恢复：第一次调用只选文件并返回摘要（needsConfirm），确认后再真正落盘
  ipcMain.handle('backup:import', async (_e, req?: { path?: string; confirm?: boolean; password?: string }) => {
    try {
      let file = String(req?.path || '').trim()
      if (!file) {
        const opts = {
          title: '选择iMrocket备份文件',
          properties: ['openFile' as const],
          filters: [{ name: 'iMrocket备份', extensions: ['json'] }]
        }
        const r = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
        if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true }
        file = r.filePaths[0]
      }
      file = path.resolve(file)
      let stat: fs.Stats
      try { stat = fs.statSync(file) } catch { return { ok: false, reason: '找不到备份文件' } }
      if (!stat.isFile()) return { ok: false, reason: '请选择备份文件（.json）' }
      if (stat.size > BACKUP_MAX_BYTES) return { ok: false, reason: '备份文件过大（上限 32 MB）' }
      let raw: unknown
      try { raw = JSON.parse(fs.readFileSync(file, 'utf-8')) } catch { return { ok: false, reason: '备份文件不是有效的 JSON' } }
      const encrypted = isEncryptedBackup(raw)
      let checked
      if (encrypted) {
        const password = typeof req?.password === 'string' ? req.password : ''
        if (!password) return { ok: false, needsPassword: true, encrypted: true, path: file, bytes: stat.size }
        const dec = decryptBackupEnvelope(raw, password)
        if (!dec.ok) {
          return { ok: false, reason: dec.error, wrongPassword: !!dec.wrongPassword, encrypted: true, path: file, needsPassword: true }
        }
        checked = validateBackupPayload(dec.payload)
      } else {
        checked = validateBackupPayload(raw)
      }
      if (!checked.ok) return { ok: false, reason: checked.error, encrypted }
      if (!req?.confirm) {
        return { ok: false, needsConfirm: true, encrypted, path: file, bytes: stat.size, summary: checked.summary }
      }
      // 落盘前：先把当前系统代理还回去，避免恢复成 keep/clear 模式后旧代理还指着本应用端口
      const before = loadSettings()
      if (before.sysProxyOn || loadSnapshot()) {
        try { await restoreSystemProxy({ keepSnapshot: true }) } catch (e: any) {
          return { ok: false, reason: '无法先还原当前系统代理，已取消恢复：' + String((e && e.message) || e) }
        }
        clearSnapshot()
      }
      // 当前数据另存一份，误操作可找回
      const userData = app.getPath('userData')
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const snapRoot = path.join(userData, 'backup-before-restore')
      const snapDir = path.join(snapRoot, stamp)
      fs.mkdirSync(snapDir, { recursive: true })
      for (const name of ['settings.json', 'subscriptions.json', 'profiles.json']) {
        const src = path.join(userData, name)
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(snapDir, name))
      }
      try { pruneRestoreSnapshots(snapRoot, 3) } catch { /* 清理旧快照失败不影响恢复 */ }
      if (mitmState.enabled) { try { await stopMitm() } catch { /* 恢复流程继续 */ } }
      saveSettings(sanitizeRestoredSettings(checked.payload.data.settings) as any)
      const normalized = loadSettings()
      saveSettings(normalized)
      replaceSubs(checked.payload.data.subscriptions as Subscription[])
      const profilesFile = path.join(userData, 'profiles.json')
      if (checked.payload.data.profiles) {
        saveProfileStore(profilesFile, fs, checked.payload.data.profiles as any)
      } else {
        try { fs.unlinkSync(profilesFile) } catch { /* 原本就没有配置文件 */ }
      }
      setDnsLogConfig(!!normalized.dnsLog, [...(normalized.dns?.nameserver || []), ...(normalized.dns?.fallback || [])])
      applyEffectiveMitmHostnames()
      installAppMenu(() => win, normalized.lang === 'en' ? 'en' : 'zh')
      if (normalized.wideLayout !== undefined) applyWindowLayout(!!normalized.wideLayout)
      startAutoUpdateTimer()
      scheduleRuleProviderPass(1500)
      await rebuildAndRestart()
      refreshTrayMenu(() => win)
      void syncTrayState()
      if (win && !win.isDestroyed()) {
        win.webContents.send('evt:subs-updated')
        win.webContents.send('evt:sysproxy', !!normalized.sysProxyOn)
        win.webContents.send('evt:tun', normalized.tun)
      }
      return { ok: true, path: file, restored: true, encrypted, summary: checked.summary, snapshotDir: snapDir }
    } catch (e: any) {
      return { ok: false, reason: String((e && e.message) || e || '恢复失败') }
    }
  })

  // v0.8.0：订阅正文（单个可达成百上千 KB）只留在主进程；渲染层只需要元数据
  ipcMain.handle('sub:list', () => loadSubs().map((s) => {
    let name = s.name || ''
    // 旧数据里 name 可能直接存的是订阅 URL：展示时用域名，原值不改
    if (/^https?:\/\//i.test(name)) { try { name = new URL(name).hostname || name } catch { /* 保留原值 */ } }
    const content = (s as any).content
    const { content: _omit, ...meta } = s as any
    const contentBytes = typeof content === 'string' ? Buffer.byteLength(content) : 0
    return { ...meta, name, hasContent: contentBytes > 0, contentBytes }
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
    try {
      await refreshSubscriptionCore(id, loadSettings(), { coreRunning: coreState.running })
      const count = await applyConfigHot()
      if (win && !win.isDestroyed()) win.webContents.send('evt:subs-updated')
      return { ok: true, proxyCount: count }
    } catch (e) {
      // 失败状态已由 refreshSubscriptionCore 调 markSubscriptionFailure 落盘（保留旧节点内容），这里广播通知订阅页刷新上次失败原因
      if (win && !win.isDestroyed()) win.webContents.send('evt:subs-updated')
      throw e
    }
  })
  ipcMain.handle('sub:updateAll', async (_e, via?: 'auto' | 'proxy' | 'direct') => updateAllSubscriptions(via === 'proxy' || via === 'direct' ? via : 'auto'))

  // ---- v1.7.1 免费节点池：聚合公开免费订阅源 → 去重校验 → 测活过滤 → 内置「免费节点池」订阅 ----
  ipcMain.handle('free:status', () => {
    const subs = loadSubs()
    const st: any = loadSettings()
    const maxDelayMs = Number(st?.freePool?.maxDelayMs) || 0
    const s: any = subs.find((x) => x.id === FREE_POOL_SUB_ID)
    if (!s) return { exists: false, count: 0, nodeCount: 0, updatedAt: '', pool: null, maxDelayMs }
    return { exists: true, count: s.nodeCount || 0, nodeCount: s.nodeCount || 0, updatedAt: s.updatedAt || '', pool: s.pool || null, maxDelayMs }
  })

  ipcMain.handle('free:sources', () => {
    const st: any = loadSettings()
    const configured = !!(st.freePool && Array.isArray(st.freePool.sources))
    const sources = resolveFreeSources(st)
    const pool = (loadSubs().find((x) => x.id === FREE_POOL_SUB_ID) as any)?.pool
    const lastByUrl: Record<string, any> = {}
    for (const r of (pool && Array.isArray(pool.sources) ? pool.sources : [])) lastByUrl[r.url] = r
    return {
      configured,
      custom: configured,
      sources: sources.map((s) => ({ ...s, last: lastByUrl[s.url] || null })),
      defaults: FREE_NODE_SOURCES.map((s) => ({ id: s.id, name: s.name, url: s.url })),
      maxDelayMs: Number(st?.freePool?.maxDelayMs) || 0
    }
  })
  ipcMain.handle('free:saveSources', (_e, payload: { sources?: any[]; maxDelayMs?: number }) => {
    // sources 未传 = 只改 maxDelayMs，不动源列表（否则会误把源清空）；传了才归一化保存
    const hasSources = !!payload && Array.isArray(payload.sources)
    let next: any[] = []
    updateSettings((st: any) => {
      next = hasSources ? normalizeFreeSources(payload!.sources) : resolveFreeSources(st)
      st.freePool = { ...(st.freePool || {}), ...(hasSources ? { sources: next } : {}), ...(payload && payload.maxDelayMs !== undefined ? { maxDelayMs: Number(payload.maxDelayMs) || 0 } : {}) }
      return st
    })
    return { ok: true, sources: next }
  })
  ipcMain.handle('free:resetSources', () => {
    const st = updateSettings((cur: any) => {
      const next = { ...cur, freePool: { ...(cur.freePool || {}) } }
      if (next.freePool) delete next.freePool.sources
      return next
    })
    return { ok: true, sources: resolveFreeSources(st) }
  })
  ipcMain.handle('free:testSource', async (_e, urlOrSource: any) => {
    const st = loadSettings()
    const url = typeof urlOrSource === 'string' ? urlOrSource : String(urlOrSource && urlOrSource.url || '')
    if (!isAllowedFreeSourceUrl(url)) return { ok: false, count: 0, error: '链接不合法（需 http(s) 公网地址）' }
    const started = Date.now()
    try {
      const text = await fetchFreeSourceText(url, st, coreState.running, 20000)
      const parsed = parseSubscriptionText(text)
      const count = Array.isArray(parsed.proxies) ? parsed.proxies.length : 0
      return { ok: count > 0, count, ms: Date.now() - started, error: count ? undefined : '解析后没有节点' }
    } catch (e: any) {
      return { ok: false, count: 0, ms: Date.now() - started, error: String((e && e.message) || e) }
    }
  })
  ipcMain.handle('free:refresh', async (_e, opts?: { maxDelayMs?: number; probe?: boolean }) => {
    const st = loadSettings()
    // 用户可配置的源（设置 freePool.sources），未配置时用内置默认源
    const sources = resolveFreeSources(st)
    const r = await fetchFreePool((url, timeoutMs) => fetchFreeSourceText(url, st, coreState.running, timeoutMs), sources, 20000)
    if (!r.proxies.length) {
      return { ok: false, error: sources.length ? '所有免费源都未取到可用节点（可能被墙或源已失效）' : '没有启用的免费源，请先在「管理免费源」里启用或添加', rawCount: r.rawCount, duplicateCount: r.duplicateCount, invalidCount: r.invalidCount, excludedCount: r.excludedCount, sources: r.sources, count: 0 }
    }
    const savePool = async (proxies: any[], probed: number): Promise<void> => {
      const now = new Date().toISOString()
      const content = buildFreeSubContent(proxies)
      const poolMeta = {
        rawCount: r.rawCount, duplicateCount: r.duplicateCount, invalidCount: r.invalidCount,
        excludedCount: r.excludedCount, sources: r.sources, probed, updatedAt: now,
        maxDelayMs: Number(opts?.maxDelayMs) || 0
      }
      updateSubs((subs) => {
        let s: any = subs.find((x) => x.id === FREE_POOL_SUB_ID)
        if (!s) { s = { id: FREE_POOL_SUB_ID, name: FREE_POOL_SUB_NAME, nodeCount: 0 } as any; subs.push(s) }
        s.name = FREE_POOL_SUB_NAME
        s.content = content
        s.nodeCount = proxies.length
        s.updatedAt = now
        s.lastError = ''
        s.pool = poolMeta
      })
      await applyConfigHot()
      if (win && !win.isDestroyed()) win.webContents.send('evt:subs-updated')
    }
    await savePool(r.proxies, 0)
    let finalProxies = r.proxies
    let probed = 0
    const maxDelayMs = Number(opts?.maxDelayMs) || 0
    if (opts?.probe !== false && coreState.running && finalProxies.length) {
      const st2: any = loadSettings()
      const { delays, aliveCount } = await probeDelaysStrict(finalProxies.map((p) => String(p.name || '')), {
        controllerPort: getControllerPort(), secret: getControllerSecret(), testUrl: st2.delayTestUrl || DEFAULT_DELAY_TEST_URL, timeoutMs: Math.min(5000, Number(st2.delayTestTimeout || 5) * 1000)
      })
      probed = Object.keys(delays).length
      // 真实测活：配置了延迟阈值就按阈值筛；没配阈值也剔除全部测不通的死节点（不再只测不筛）
      const alive = maxDelayMs > 0
        ? filterByDelay(finalProxies, delays, maxDelayMs)
        : finalProxies.filter((p) => Number(delays[String(p.name || '')]) > 0)
      if (alive.length) { finalProxies = alive; await savePool(finalProxies, probed) }
      const note = alive.length ? '' : (maxDelayMs > 0 ? '无节点达到延迟阈值 ' + maxDelayMs + 'ms，已保留全部节点未过滤' : '测活未通过任何节点，已保留全部节点未过滤')
      return { ok: true, rawCount: r.rawCount, duplicateCount: r.duplicateCount, invalidCount: r.invalidCount, excludedCount: r.excludedCount, count: finalProxies.length, probed, aliveCount, filteredByDelay: alive.length > 0, note, sources: r.sources }
    }
    return { ok: true, rawCount: r.rawCount, duplicateCount: r.duplicateCount, invalidCount: r.invalidCount, excludedCount: r.excludedCount, count: finalProxies.length, probed, sources: r.sources }
  })

  ipcMain.handle('sub:remove', async (_e, id: string) => {
    updateSubs((subs) => {
      const idx = subs.findIndex((s) => s.id === id)
      if (idx >= 0) subs.splice(idx, 1)
    })
    const count = await applyConfigHot()
    return { ok: true, proxyCount: count }
  })
  // 订阅拖拽排序：按前端给出的 id 顺序重排，未列出的订阅保持原相对顺序追加在后
  ipcMain.handle('sub:reorder', (_e, ids: string[]) => {
    if (!Array.isArray(ids)) return { ok: false }
    updateSubs((subs) => {
      const byId = new Map(subs.map((s) => [s.id, s]))
      const next: Subscription[] = []
      for (const id of ids) {
        const s = byId.get(String(id))
        if (s) { next.push(s); byId.delete(String(id)) }
      }
      for (const s of subs) if (byId.has(s.id)) next.push(s)
      subs.splice(0, subs.length, ...next)
    })
    return { ok: true }
  })

  // 编辑订阅：改备注名 / 改订阅链接 / 订阅级 UA 与请求头（不重新下载，点更新时才拉取）
  ipcMain.handle('sub:updateMeta', async (_e, payload: { id: string; name?: string; url?: string; userAgent?: string; headers?: Record<string, string> }) => {
    return updateSubscriptionMetaCore(payload)
  })

  // 订阅节点筛选（Shadowrocket 首页 > 订阅 ⓘ > 过滤）
  ipcMain.handle('sub:setFilter', async (_e, payload: { id: string; filter?: string }) => {
    const filter = String(payload?.filter ?? '').trim()
    const count = updateSubs((subs) => {
      const s = subs.find((x) => x.id === payload?.id)
      if (!s) throw new Error('订阅不存在')
      // 先用当前订阅内容试跑一次，语法/脚本错误直接拦截，不落库
      let nextCount = 0
      if (s.content) {
        const parsed = parseSubscriptionText(s.content)
        nextCount = applySubFilter(parsed.proxies, filter).length
      }
      s.filter = filter || undefined
      s.nodeCount = nextCount
      return nextCount
    })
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
    const r = await handleProxySelection(group, name)
    try { getTimeline().record('system', '切换节点：' + name, '策略组 ' + group, 'info', { group, node: name }) } catch { /* ignore */ }
    return r
  })
  ipcMain.handle('node:pin', async (_e, name?: string) => {
    const target = String(name || pinnedNodeName() || '').trim()
    if (!target) throw new Error('当前没有可锁定的节点')
    await lockNodeForUser(target)
    return loadSettings()
  })
  ipcMain.handle('node:unpin', async () => {
    await unlockNodeForUser()
    return loadSettings()
  })
  ipcMain.handle('proxy:delay', async (_e, name: string, method?: string) => {
    const st = loadSettings()
    const u = st.delayTestUrl || DEFAULT_DELAY_TEST_URL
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
    await handleProxySelection(group, name)
    return true
  })
  // 组测速并返回结果
  ipcMain.handle('groups:test', async (_e, group: string) => {
    const st = loadSettings()
    const u = st.delayTestUrl || DEFAULT_DELAY_TEST_URL
    const tmo = Math.max(1, Number(st.delayTestTimeout) || 5) * 1000
    try {
      return await apiGet('/group/' + encodeURIComponent(group) + '/delay?timeout=' + tmo + '&url=' + encodeURIComponent(u), Math.max(60000, tmo * 4))
    } catch (e: any) { return { message: String(e.message || e) } }
  })
  // 立即对所有自动组做一次测速选优
  // 对所有自动组真正执行一次测速选优（并发受限，避免打满资源）
  ipcMain.handle('groups:autoBestAll', async () => {
    if (pinnedNodeName()) return [{ ok: false, pinned: true, message: '节点已锁定，请先解除锁定' }]
    const st = loadSettings()
    // 开启组内/跨组合并智能选优时，交给原生引擎按合并池策略选出全局最快
    if ((st as any).smartPickGroup || (st as any).smartPickCross) {
      try {
        const r = await nativeControlRequest('/best', 'POST', {}, 240000) as any
        if (r && r.ok && r.name) {
          await syncProxiesAfterSwitch(false)
          return [{ name: r.name, now: r.name, delay: Number(r.delay) || 0, type: 'smart', ok: true }]
        }
      } catch { /* 原生引擎不可用时由下面的桌面端选优执行 */ }
      if (!isStudio) {
        try {
          const sp = await smartPickNow(true)
          if (sp.ok && sp.name) return [{ name: sp.name, now: sp.name, delay: Number(sp.delay) || 0, type: 'smart', ok: true }]
        } catch { /* 继续回退到自动组测速 */ }
      }
    }
    const u = st.delayTestUrl || DEFAULT_DELAY_TEST_URL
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
    const sc = [...(s.scenes || []), ...(s.netScenes || [])].find(x => x.id === id)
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
    return { ok: true, ctx: r.ctx, activeSceneId: r.scene ? r.scene.id : '', activeSceneName: r.scene ? r.scene.name : '', effectiveMode: r.effectiveMode, mode: s.mode, watch: getNetSceneWatchState() }
  })
  ipcMain.handle('netscenes:refresh', async () => {
    netSceneSig = ''
    const r = await refreshNetScene(true)
    ensureNetSceneWatcher()
    return { ok: true, ctx: r.ctx, activeSceneId: r.scene ? r.scene.id : '', activeSceneName: r.scene ? r.scene.name : '', effectiveMode: r.effectiveMode, watch: getNetSceneWatchState() }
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
    ensureNetSceneWatcher()
    if (s.mode === 'scene') void refreshNetScene(true).catch(() => { /* 新场景立即尝试生效 */ })
    return { ok: true, scene: r.scene, scenes: next, watch: getNetSceneWatchState() }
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
    let switchedFromTun = false
    let tookOverForeign = false
    if (on) {
      // 统一入口：TUN 模式自动热切关闭、内核就绪、外代理护栏、失效残留归一化、失败回滚都在里面
      // 用户明确点「系统代理」开关时，允许把其他代理占用的系统代理临时接管过来（原配置记入基线，退出时还原）
      try {
        const r = await switchToSystemProxyMode()
        done = r.done
        switchedFromTun = r.switchedFromTun
      } catch (e: any) {
        const msg = String((e && e.message) || e)
        if (!msg.includes('已拒绝接管系统代理') || loadSettings().tun?.enable) throw e
        const r = await switchToSystemProxyMode({ allowForeign: true })
        done = r.done
        switchedFromTun = r.switchedFromTun
        tookOverForeign = true
      }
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
    try {
      notify(
        on ? (switchedFromTun ? '已切换为系统代理' : '系统代理已开启') : '系统代理已关闭',
        on ? '流量将走 127.0.0.1:' + port + (tookOverForeign ? '（已临时接管其他代理占用，退出/关闭后自动还原原设置）' : '') : '已还原原有设置',
        !!s.notify
      )
    } catch { /* 通知失败不影响切换 */ }
    return { ok: true, service: on ? (done.join('、') || '全部网络服务') : 'all-enabled-services', switchedFromTun, tookOverForeign }
  })
  ipcMain.handle('sysproxy:get', () => loadSettings().sysProxyOn)
  ipcMain.handle('sysproxy:inspect', () => inspectSystemProxyState())
  ipcMain.handle('sysproxy:takeover', () => takeoverSystemProxyByUser())
  // 检测代理（手册 §检测代理）
  ipcMain.handle('proxy:detect', async () => detectProxy(loadSettings(), !!coreState.running))
  // 代理共享地址（手册 §代理共享：允许局域网连接后其它设备可用的本机地址）
  ipcMain.handle('net:lan', () => {
    const port = Number(loadSettings().mixedPort || DEFAULT_MIXED_PORT)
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
    try {
      const r = await apiGet('/rules')
      // sing-box 的 /rules 在无规则时返回 {rules:null}，且 proxy 形如 route(direct)，这里统一成 mihomo 风格结构
      const list = Array.isArray(r && r.rules) ? r.rules : []
      return { rules: list.map((x: any) => ({
        type: String(x && x.type || ''),
        payload: String(x && x.payload || ''),
        proxy: String(x && x.proxy || '').replace(/^route\(/, '').replace(/\)$/, ''),
        ...(x && x.extra ? { extra: x.extra } : {})
      })) }
    } catch { return { rules: [] } }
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
  ipcMain.handle('rules:getCustom', () => { const c = loadSettings().customRules; return Array.isArray(c) ? c : [] })
  ipcMain.handle('rules:setCustom', async (_e, rules: string[]) => {
    const s = loadSettings()
    const next = { ...s, customRules: Array.isArray(rules) ? rules : [] }
    // 保存前用 mihomo -t 解析输出文本预校验：非法规则明确报错，不让内核崩溃
    const err = prevalidateSettings(next)
    if (err) throw new Error('规则校验失败：' + err)
    saveSettings(next)
    await applyConfigHot()
    try { await ensureEnhancementsSync(loadSettings()) } catch { /* 增强层失败保留内核原生规则生效 */ }
    return true
  })

  ipcMain.handle('dns:get', () => loadSettings().dns)
  ipcMain.handle('dns:set', async (_e, dns: any) => {
    const norm = normalizeDnsPatch(dns)
    if (!norm.ok) throw new Error(norm.error)
    const s = loadSettings()
    const nextDns = { ...s.dns, ...norm.value }
    // 真实 mihomo -t 预校验：非法域名策略/fake-ip 过滤等直接拒绝，不写坏设置也不热重载
    const bad = prevalidateSettings({ ...s, dns: nextDns })
    if (bad) throw new Error('DNS 配置校验失败：' + bad)
    s.dns = nextDns
    saveSettings(s)
    await applyConfigHot()
    return s.dns
  })

  ipcMain.handle('tun:set', async (_e, enable: boolean, stack?: string) => setTunSetting(enable, stack))

  // 网络接管状态：谁在接管系统网络 + 当前出口 IP（只读探测，不改任何系统设置）
  ipcMain.handle('tun:status', async () => {
    try {
      const s = loadSettings()
      const [occ, foreign] = await Promise.all([
        readTunOccupancy(),
        detectForeignProxy(proxyPort()).catch(() => null)
      ])
      const probeFailed = !!occ.probeFailed
      const occupied = !probeFailed && (occ.routes.length > 0 || occ.dnsHijacked)
      const ownTun = coreState.running && isElevatedRunning() && !!s.tun?.enable
      const foreignTun = occupied && !ownTun
      let summary = ''
      if (probeFailed) {
        summary = '无法确认网络接管状态（' + (occ.probeError || '探测失败') + '），为安全起见暂不会开启 TUN'
      } else if (foreignTun) {
        const bits: string[] = []
        if (occ.iface) bits.push(occ.iface + (occ.gateway ? '，网关 ' + occ.gateway : ''))
        if (occ.dnsHijacked) bits.push('DNS 被接管' + (occ.dnsServers.length ? '（' + occ.dnsServers.slice(0, 2).join('、') + '）' : ''))
        summary = '系统网络已被接管：其他代理软件正在接管系统网络' + (bits.length ? '（' + bits.join('；') + '）' : '')
      } else if (ownTun) {
        summary = '当前由iMrocket TUN 接管系统网络' + (occ.iface ? '（' + occ.iface + (occ.gateway ? '，网关 ' + occ.gateway : '') + '）' : '')
      } else {
        summary = '未检测到其他代理接管系统网络'
      }
      if (foreign) {
        summary += (summary ? '；' : '') + '系统代理被 ' + foreign.service + ' 的 ' + foreign.proto + ' 占用（' + foreign.server + ':' + foreign.port + '）'
      }
      // 出口 IP 放后台探测：tun:status 立即返回接管状态，不因外网探测卡住设置页
      const exitState = peekExitIp(coreState.running ? proxyPort() : undefined)
      if (exitState.ip) { try { getTimeline().recordExitIp(exitState.ip) } catch { /* ignore */ } }
      if (!exitState.fresh && !exitState.probing) void probeExitIp(coreState.running ? proxyPort() : undefined).then((ip) => { if (ip) { try { getTimeline().recordExitIp(ip) } catch { /* ignore */ } } }).catch(() => {})
      return {
        occupied, ownTun, foreignTun, probeFailed, probeError: occ.probeError || '', interfaceName: occ.iface, gateway: occ.gateway,
        dnsServers: occ.dnsServers, dnsHijacked: occ.dnsHijacked, foreignProxy: foreign,
        exitIp: exitState.ip, exitProbing: !exitState.fresh, summary, tunEnabled: !!s.tun?.enable, running: coreState.running,
        guardMessage: statusGuardMessage(occ, ownTun)
      }
    } catch (e: any) {
      let tunEnabled = false
      try { tunEnabled = !!loadSettings().tun?.enable } catch { /* ignore */ }
      return { occupied: false, ownTun: false, foreignTun: false, exitIp: '', summary: '状态检测失败：' + String((e && e.message) || e), tunEnabled, running: coreState.running }
    }
  })

  // 测试规则（手册 §测试规则）：读取当前实际生成的配置（mihomo config.yaml / sing-box config.json）中规则，本地匹配
  ipcMain.handle('rules:test', (_e, input: any) => {
    try {
      const raw = fs.readFileSync(configPath(), 'utf-8')
      let rules: string[] = []
      if (getKernel() === 'singbox') {
        rules = singboxRulesToMihomoLines(JSON.parse(raw || '{}'))
      } else {
        const doc: any = yaml.load(raw) || {}
        rules = Array.isArray(doc.rules) ? doc.rules.map((r: any) => String(r)) : []
      }
      const res = evaluateRules(rules, {
        host: String(input?.host || '').trim(),
        port: Number(input?.port) || undefined,
        url: String(input?.url || '').trim() || undefined,
        userAgent: String(input?.userAgent || '').trim() || undefined,
        process: String(input?.process || '').trim() || undefined
      })
      return { ok: true, ...res, total: rules.length, kernel: getKernel() }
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
      for (const r of (Array.isArray(j.rules) ? j.rules : [])) {
        if (r.type === 'RuleSet' && r.payload) hits[r.payload] = r.extra || {}
      }
    } catch (e) { /* 内核未运行则无统计 */ }
    return { list, hits }
  })

  ipcMain.handle('ruleProviders:add', async (_e, p: any) => {
    const name = String(p?.name || '').trim()
    const url = String(p?.url || '').trim()
    if (!isValidRuleProviderName(name)) throw new Error('名称只能包含字母数字下划线连字符')
    if (!/^https?:\/\//.test(url)) throw new Error('规则集地址必须是 http/https 链接')
    const behavior = (['domain', 'ipcidr', 'classical'].includes(p?.behavior) ? p.behavior : 'classical')
    if ((loadSettings().ruleProviders || []).some((x: any) => x.name === name)) throw new Error('同名规则集已存在')
    // 先下载并做格式校验，校验通过才保存并生效；失败不落任何设置
    const fetched = await updateRuleProviderFile({ userData: app.getPath('userData'), name, url, behavior })
    if (!fetched.ok) throw new Error('规则集拉取校验失败：' + String(fetched.reason || '未知错误'))
    // 下载期间用户可能改了设置/订阅：重新读取最新设置再写入，避免用下载前快照覆盖新改动
    const s = loadSettings()
    const list = s.ruleProviders || []
    if (list.some((x: any) => x.name === name)) throw new Error('同名规则集已存在')
    list.push({
      id: name + '-' + Date.now(),
      name,
      url,
      behavior,
      interval: Number(p?.interval) > 0 ? Number(p.interval) : 86400,
      target: (['PROXY', 'DIRECT', 'REJECT'].includes(p?.target) ? p.target : 'PROXY'),
      enabled: true,
      etag: fetched.etag,
      lastModified: fetched.lastModified,
      sha256: fetched.sha256,
      bytes: fetched.bytes,
      entries: fetched.entries,
      updatedAt: fetched.updatedAt,
      lastAttemptAt: fetched.lastAttemptAt,
      lastHttpStatus: fetched.httpStatus,
      lastError: '',
      failCount: 0
    })
    s.ruleProviders = list
    saveSettings(s)
    await applyConfigHot()
    return { ok: true, name, bytes: fetched.bytes, entries: fetched.entries, sha256: fetched.sha256 }
  })

  ipcMain.handle('ruleProviders:remove', async (_e, name: string) => {
    const nm = String(name || '').trim()
    const s = loadSettings()
    s.ruleProviders = (s.ruleProviders || []).filter((x: any) => x.name !== nm)
    saveSettings(s)
    await applyConfigHot()
    // 热重载成功后再清理缓存文件：避免重载失败回滚到引用旧缓存的配置时文件已丢失
    try { fs.unlinkSync(ruleSetPath(app.getPath('userData'), nm)) } catch { /* 无缓存文件 */ }
    return { ok: true }
  })

  ipcMain.handle('ruleProviders:update', async (_e, name: string) => {
    // v0.4.0：自行下载（ETag/大小/格式/SHA-256 校验）→ 原子替换缓存 → 失败保留旧缓存；成功才热重载
    const res = await runRuleProviderUpdate(name)
    return res
  })

  // 预览规则集（手册 §预览规则集）：优先读应用校验落盘的规则集缓存，没有缓存再按 URL 拉一次
  ipcMain.handle('ruleProviders:preview', async (_e, name: string) => {
    const nm = String(name || '').trim()
    const p = (loadSettings().ruleProviders || []).find((x: any) => x.name === nm)
    if (!p) throw new Error('规则集不存在')
    let text = ''
    let source = 'cache'
    const cacheFile = ruleSetPath(app.getPath('userData'), nm)
    try { if (fs.existsSync(cacheFile)) text = fs.readFileSync(cacheFile, 'utf-8') } catch { /* 无缓存走网络 */ }
    if (!text.trim()) {
      source = 'network'
      const res = await fetch(p.url, { headers: { 'User-Agent': DEFAULT_SUB_USER_AGENT }, signal: AbortSignal.timeout(10000) })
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

  // ---- 内核（mihomo / sing-box）独立升级 ----
  const coreReleaseContext = () => {
    const kernel: CoreKernel = getKernel() === 'singbox' ? 'singbox' : 'mihomo'
    const repo = coreRepoFor(kernel)
    return { kernel, repo, apiUrl: 'https://api.github.com/repos/' + repo + '/releases/latest' }
  }
  ipcMain.handle('core:checkUpdate', async () => {
    try {
      const { kernel, repo, apiUrl } = coreReleaseContext()
      const info = await fetchLatestCoreRelease(repo, undefined, 20000, updateNetOptions(apiUrl), kernel)
      const current = coreState.version || ''
      return { ok: true, current, platform: detectPlatform(), info, hasUpdate: isNewer(info.version, current) }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e) }
    }
  })
  ipcMain.handle('core:updateStatus', async () => {
    try {
      const r = await nativeControlRequest('/kernel-update-status', 'GET', {}, 5000)
      if (r.status === 200 && r.json?.ok) return r.json.status
    } catch { /* fallback */ }
    return { phase: 'idle', percent: 0 }
  })

  ipcMain.handle('core:update', async () => {
    // 委托常驻原生壳执行内核更新：下载进度与状态保存在原生壳内存中，Studio 切窗口/关窗口均不中断
    if (isStudio) {
      try {
        const r = await nativeControlRequest('/kernel-update', 'POST', {}, 15000)
        if (r.status === 200 && r.json?.ok) return { ok: true, started: true, version: '' }
        return { ok: false, reason: r.json?.message || r.json?.error || '原生壳内核更新启动失败' }
      } catch (e: any) {
        return { ok: false, reason: '无法连接原生壳执行内核更新：' + String(e?.message || e) }
      }
    }
    const { kernel, repo, apiUrl } = coreReleaseContext()
    // 内核更新统一装到用户目录并写指针，避免改 .app / AppImage 只读包体，也无需管理员授权
    const target = managedCoreTarget(kernel)
    const pointer = managedCorePointer(kernel)
    const wasTun = !!loadSettings().tun?.enable
    let stopped = false
    const startAfterUpdate = async (): Promise<void> => {
      if (wasTun) await startCoreElevated({ skipGuard: true })
      else await startCore()
    }
    try {
      const info = await fetchLatestCoreRelease(repo, undefined, 20000, updateNetOptions(apiUrl), kernel)
      const current = coreState.version || ''
      if (current && !isNewer(info.version, current)) return { ok: false, reason: '内核已是最新版本 ' + current }
      const dir = path.join(app.getPath('temp'), 'imrocket-core')
      const dl = await downloadCoreAsset(info, dir, 600000, updateNetOptions(info.url), kernel)
      if (!dl.ok || !dl.file) return { ok: false, reason: dl.reason || '内核下载失败' }
      // Windows 上运行中的内核 exe 被占用，必须先停内核再替换
      try { await stopCoreElevated({ allowPrompt: false, waitMs: 1500 }) } catch { /* ignore */ }
      try { await stopCore() } catch { /* ignore */ }
      stopped = true
      const install = installCoreBinary(target, dl.file)
      if (!install.ok) {
        try { await startAfterUpdate() } catch { /* ignore */ }
        return { ok: false, reason: install.reason || '内核替换失败' }
      }
      writeManagedCorePointer(pointer, target)
      try {
        await startAfterUpdate()
      } catch (e: any) {
        // 启动失败立刻回滚：坏内核比旧内核更糟
        if (install.backupPath) {
          const rolled = rollbackCoreBinary(target, install.backupPath)
          if (!rolled) coreState.logs.push('[core] 新内核启动失败且回滚失败')
        }
        try { await startAfterUpdate() } catch { /* ignore */ }
        return { ok: false, reason: '新内核启动失败，已回滚到旧内核：' + String(e?.message || e) }
      }
      return { ok: true, version: info.version, backupPath: install.backupPath || '' }
    } catch (e: any) {
      if (stopped) { try { await startAfterUpdate() } catch { /* ignore */ } }
      return { ok: false, reason: String(e?.message || e) }
    }
  })
  ipcMain.handle('core:rollback', async () => {
    const kernel: CoreKernel = getKernel() === 'singbox' ? 'singbox' : 'mihomo'
    const target = managedCoreTarget(kernel)
    try {
      const dir = path.dirname(target)
      const cands = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.startsWith(path.basename(target) + '.bak-')).sort().reverse() : []
      if (!cands.length) return { ok: false, reason: '没有可回滚的内核备份' }
      const backup = path.join(dir, cands[0])
      const wasTun = !!loadSettings().tun?.enable
      try { await stopCoreElevated({ allowPrompt: false, waitMs: 1500 }) } catch { /* ignore */ }
      try { await stopCore() } catch { /* ignore */ }
      const okRoll = rollbackCoreBinary(target, backup)
      if (!okRoll) {
        if (wasTun) { try { await startCoreElevated({ skipGuard: true }) } catch { /* ignore */ } } else { try { await startCore() } catch { /* ignore */ } }
        return { ok: false, reason: '回滚失败' }
      }
      writeManagedCorePointer(managedCorePointer(kernel), target)
      if (wasTun) await startCoreElevated({ skipGuard: true })
      else await startCore()
      return { ok: true }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e) }
    }
  })

  function managedCoreTarget(kernel: CoreKernel): string {
    return path.join(coreHome(), (kernel === 'singbox' ? 'sing-box' : 'mihomo') + '-custom' + (process.platform === 'win32' ? '.exe' : ''))
  }
  function managedCorePointer(kernel: CoreKernel): string {
    return path.join(coreHome(), 'kernel-bin-' + (kernel === 'singbox' ? 'singbox' : 'mihomo') + '.path')
  }
  function writeManagedCorePointer(pointer: string, target: string): void {
    fs.mkdirSync(path.dirname(pointer), { recursive: true })
    const tmp = pointer + '.tmp'
    fs.writeFileSync(tmp, target, { encoding: 'utf-8', mode: 0o600 })
    fs.renameSync(tmp, pointer)
  }

  ipcMain.handle('app:version', () => ({ version: app.getVersion(), electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome, arch: process.arch }))

  // 宽屏桌面布局：窗口在 424（手机机身）与 1220×840（桌面工作台）之间切换，宽屏可缩放/最大化
  ipcMain.handle('window:setWide', (_e, on: boolean) => applyWindowLayout(!!on))
  // 高级工具箱「返回主控制台」：隐藏工具箱窗口并唤醒原生主窗口；Studio 主进程留后台继续执行下载/增强规则，绝不退出中断任务
  ipcMain.handle('window:close', () => {
    try { void callNativeAction('/show', null, 5000) } catch { /* ignore */ }
    try { if (win && !win.isDestroyed()) win.close() } catch { /* ignore */ }
    return true
  })

  // 高级功能真实生效状态查询（只读实时检测，绝不编造运行状态）
  ipcMain.handle('feature:status', async (_e, kind: string) => {
    const s = loadSettings()
    const h = hasHttpEnhancements(s)
    const needsMitm = kind === 'rewrite' || kind === 'scripts' || kind === 'modules' || (kind === 'rules' && h.needed)
    const sysOn = !!s.sysProxyOn
    const tunOn = !!s.tun?.enable
    if (!needsMitm) {
      // Hosts / 内核原生分流规则 / 场景由 mihomo 内核直接执行
      return { active: true, mode: 'kernel', running: sysOn || tunOn || coreState.running, text: sysOn || tunOn ? '内核直接执行中（原生分流/解析）' : '已写入配置，开启连接后立即生效', direct: true }
    }
    const mitmPort = s.mitm?.port || DEFAULT_MITM_PORT
    const listening = mitmState.enabled
    const active = listening && !!s.enhancedProxyActive && (sysOn || tunOn)
    return {
      active,
      mode: 'enhanced',
      listening,
      sysOn,
      tunOn,
      reasons: h.reasons,
      text: active ? `增强规则通道生效中（端口 ${mitmPort} → 内核分流）` : (!listening ? '规则已保存但增强服务未运行（开启连接并开启系统代理后自动启动）' : '增强服务已就绪，开启「系统代理」接管后即刻生效')
    }
  })

  // 诊断包：脱敏后的设置 + 运行态 + 最近日志 + 崩溃栈，打包 zip 方便发给维护者
  ipcMain.handle('diag:export', async () => {
    try {
      const dir = path.join(app.getPath('userData'), 'diagnostics')
      fs.mkdirSync(dir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const folder = path.join(dir, 'imrocket-diag-' + stamp)
      fs.mkdirSync(folder, { recursive: true })
      const st = loadSettings() as any
      const crash = (() => { try { return readCrashLogTail(300) } catch { return null } })()
      const info = buildDiagnosticInfo({
        soak: summarizeSoak(soakState),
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
        'iMrocket 诊断包',
        '导出时间：' + info.exportedAt,
        '',
        '包含：应用与内核版本、脱敏后的设置（密码/令牌等字段以 *** 替代）、订阅摘要（不含节点内容与链接参数）、最近内核日志、崩溃日志。',
        '提交问题时附上此压缩包，可帮助快速定位。'
      ].join('\n') + '\n')
      const zipPath = folder + '.zip'
      await new Promise<void>((resolve, reject) => {
        execFile('/usr/bin/ditto', ['-c', '-k', '--keepParent', folder, zipPath], { encoding: 'utf-8' }, (err) => err ? reject(err) : resolve())
      })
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
  // 长稳监测摘要（设置页 / 诊断用，纯只读）
  ipcMain.handle('soak:stats', () => getSoakStats())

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
    const current = app.getVersion()
    try {
      const info = await fetchUpdateInfo(feedUrl, 15000, updateNetOptions(feedUrl))
      saveUpdateCache(updateCachePath(), feedUrl, info)
      return { ok: true, current, info, hasUpdate: isNewer(info.version, current), feed: feedUrl }
    } catch (e: any) {
      // 实时检查失败（GitHub 限流/断网）时回退到近期成功的缓存结果，避免界面只剩一条报错
      const cached = loadUpdateCache(updateCachePath(), feedUrl)
      if (cached) return { ok: true, current, info: cached, hasUpdate: isNewer(cached.version, current), feed: feedUrl, fromCache: true, warning: String(e?.message || e) }
      return { ok: false, reason: String(e?.message || e) }
    }
  })
  ipcMain.handle('updater:download', async (_e, opts?: { feedUrl?: string }) => {
    const feedUrl = String(opts?.feedUrl || loadSettings().updateFeedUrl || '').trim() || DEFAULT_UPDATE_FEED
    try {
      let info
      try {
        info = await fetchUpdateInfo(feedUrl, 15000, updateNetOptions(feedUrl))
      } catch (fetchErr) {
        const cached = loadUpdateCache(updateCachePath(), feedUrl)
        if (!cached) throw fetchErr
        info = cached
      }
      const current = app.getVersion()
      if (!isNewer(info.version, current)) return { ok: false, reason: '已是最新版本 ' + current }
      saveUpdateCache(updateCachePath(), feedUrl, info)
      const dir = path.join(app.getPath('temp'), 'xiaohuojian-update')
      const r = await downloadUpdate(info, dir, 600000, updateNetOptions(info.url))
      return { ...r, version: info.version, notes: info.notes || '' }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e) }
    }
  })
  const rollbackAppPath = (): string => path.join(app.getPath('userData'), 'rollback', 'previous.app')
  const rollbackMetaPath = (): string => path.join(app.getPath('userData'), 'rollback', 'meta.json')
  ipcMain.handle('updater:rollbackInfo', () => {
    if (process.platform !== 'darwin') return { available: false, path: '', version: '', savedAt: '' }
    const p = rollbackAppPath()
    let meta: any = null
    try { meta = JSON.parse(fs.readFileSync(rollbackMetaPath(), 'utf-8')) } catch { /* 无元数据 */ }
    return { available: fs.existsSync(p), path: p, version: meta?.version || '', savedAt: meta?.savedAt || '' }
  })
  ipcMain.handle('updater:rollback', async () => {
    if (process.platform !== 'darwin') return { ok: false, reason: '当前平台不支持应用内回滚，请从 Releases 下载对应版本安装包' }
    const p = rollbackAppPath()
    if (!fs.existsSync(p)) return { ok: false, reason: '没有可回滚的上一版本备份' }
    try {
      const r = rollbackApp(p, '/Applications', 'iMrocket.app')
      if (!r.ok) return { ok: false, reason: r.reason || '回滚失败' }
      relaunchTarget = r.targetPath || '/Applications/iMrocket.app'
      setTimeout(() => { try { app.quit() } catch { app.exit(0) } }, 350)
      return { ok: true, target: relaunchTarget }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e) }
    }
  })
  ipcMain.handle('updater:install', async (_e, opts?: { file?: string }) => {
    const file = String(opts?.file || '').trim()
    if (!file || !fs.existsSync(file)) return { ok: false, reason: '更新包不存在，请先下载' }
    const cleanupDownload = (): void => {
      try {
        const updDir = path.resolve(app.getPath('temp'), 'xiaohuojian-update')
        const resolved = path.resolve(file)
        if (resolved.startsWith(updDir + path.sep)) fs.rmSync(resolved, { force: true })
      } catch { /* ignore */ }
    }
    try {
      if (process.platform === 'win32') {
        const appDir = path.dirname(app.getPath('exe'))
        const scriptPath = path.join(app.getPath('temp'), 'imrocket-update-' + Date.now() + '.ps1')
        const r = launchWindowsZipUpdate({ zipPath: file, appDir, execPath: app.getPath('exe'), scriptPath })
        if (!r.ok) return { ok: false, reason: r.reason || '安装失败' }
        setTimeout(() => { try { app.quit() } catch { app.exit(0) } }, 400)
        return { ok: true, targetPath: app.getPath('exe'), relaunch: true }
      }
      if (process.platform === 'linux') {
        const r = installLinuxAppImageUpdate(file, String(process.env.APPIMAGE || '').trim())
        if (!r.ok) return { ok: false, reason: r.reason || '安装失败' }
        cleanupDownload()
        // 新 AppImage 由 platform-updater 延时拉起；主进程退出会清理内核与系统代理
        setTimeout(() => { try { app.quit() } catch { app.exit(0) } }, 400)
        return { ok: true, targetPath: r.targetPath, relaunch: true }
      }
      // macOS：安装前把当前版本备份到 userData/rollback，更新异常时可一键回滚
      const rp = rollbackAppPath()
      try {
        fs.mkdirSync(path.dirname(rp), { recursive: true })
        fs.writeFileSync(rollbackMetaPath(), JSON.stringify({ version: app.getVersion(), savedAt: new Date().toISOString() }, null, 2))
      } catch { /* 备份元数据失败不阻断安装 */ }
      const r = installAppFromDmg(file, '/Applications', 'iMrocket.app', { rollbackPath: rp, expectedTeamId: currentAppTeamId() })
      if (!r.ok) return { ok: false, reason: r.reason || '安装失败' }
      cleanupDownload()
      // 安装完成后退出旧进程并重新拉起 /Applications 里的新版本（只刷新渲染页不会加载新二进制）
      relaunchTarget = r.targetPath || '/Applications/iMrocket.app'
      setTimeout(() => { try { app.quit() } catch { app.exit(0) } }, 350)
      return { ok: true, targetPath: r.targetPath, relaunch: true }
    } catch (e: any) {
      return { ok: false, reason: String(e?.message || e) }
    }
  })

  ipcMain.handle('logs:get', () => coreState.logs.slice(-500))
  ipcMain.handle('logs:clear', () => { coreState.logs.length = 0; return true })
  ipcMain.handle('dnslog:get', () => getDnsLogState())
  ipcMain.handle('dnslog:query', async (_e, domain: string) => queryDnsManual(domain))
  ipcMain.handle('dnslog:clear', () => { clearDnsLogs(); return true })

  ipcMain.handle('autostart:get', () => getAutoStartState())
  ipcMain.handle('autostart:set', (_e, on: boolean) => {
    const st = setAutoStart(!!on)
    const s = loadSettings(); s.autoStart = st.enabled; saveSettings(s)
    return st
  })
  ipcMain.handle('autostart:openSettings', async () => {
    try { await shell.openExternal('x-apple.systempreferences:com.apple.LoginItems-Settings.extension') } catch { /* 忽略打开失败 */ }
    return true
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
      defaultPath: 'iMrocket-节点-' + stamp + '.txt',
      filters: [{ name: '节点分享链接', extensions: ['txt'] }]
    })
    if (r.canceled || !r.filePath) return { ok: true, canceled: true, count: 0, path: '' }
    fs.writeFileSync(r.filePath, lines.join('\n') + '\n', 'utf-8')
    return { ok: true, count: lines.length, path: r.filePath }
  })
  ipcMain.handle('nodes:deleteAll', async () => {
    updateSubs((subs) => {
      for (const s of subs) { s.content = ''; s.nodeCount = 0 }
    })
    updateSettings((cur) => {
      if (Array.isArray(cur.folders) && cur.folders.length) cur.folders = []
      return cur
    })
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
  // 复制配置：在同协议同参数基础上生成一份新节点（命名加“副本”）
  ipcMain.handle('nodes:duplicate', async (_e, name: string) => {
    const pre = loadSubs()
    const meta = proxyMeta(pre)
    const src = meta[name]
    if (!src) return { ok: false, message: '节点不存在：' + name }
    let newName = (src.name || name) + ' 副本'
    let i = 2
    while (meta[newName]) newName = (src.name || name) + ' 副本 ' + i++
    const copy = { ...src, name: newName }
    if (!toNodeUri(copy)) return { ok: false, message: '该协议不支持复制配置' }
    const result = updateSubs((subs) => {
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
      return { ok: true, name: newName, proxyCount: proxies.length }
    })
    await applyConfigHot()
    return result
  })
  // 读取节点完整配置（供编辑弹层回填协议凭据 / TLS 等字段，不暴露给列表）
  ipcMain.handle('nodes:detail', async (_e, name: string) => {
    const hit = findNodeTarget(loadSubs(), String(name || ''))
    if (!hit) return { ok: false, message: '节点不存在' }
    const p = hit.proxy || {}
    const tlsMeta = analyzeNodeTls(p)
    return { ok: true, proxy: JSON.parse(JSON.stringify(p)), ...tlsMeta }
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
    const result = updateSubs((subs) => {
      const hit = findNodeTarget(subs, oldName)
      if (!hit) return { ok: false, message: '节点不存在：' + oldName }
      if (newName !== oldName && proxyMeta(subs)[newName]) return { ok: false, message: '节点名称已存在：' + newName }
      const proxies = hit.parsed.proxies.map((p: any, i: number) => i === hit.index ? { ...p, ...cleanPatch } : p)
      dumpSubProxies(hit.sub, hit.parsed, proxies)
      hit.sub.updatedAt = new Date().toISOString()
      if (newName !== oldName) {
        // 不变量 I5：改名要同步订阅内 proxy-groups 引用
        syncSubGroupRefs(hit.parsed, { from: oldName, to: newName }, new Set<string>())
        dumpSubProxies(hit.sub, hit.parsed, proxies)
      }
      return { ok: true, name: newName, oldName }
    })
    if (!result.ok) return result
    if (newName !== oldName) {
      // 跨文件引用更新走 settings 的事务入口，避免用旧快照覆盖原生壳刚写入的字段
      updateSettings((fresh) => {
        syncSettingsNodeRefs(fresh, { from: oldName, to: newName }, new Set<string>())
        return fresh
      })
    }
    await applyConfigHot()
    return result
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
    const removed = updateSubs((subs) => {
      const seen = new Map<string, number>()
      let nRemoved = 0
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
          if (del.has(eff)) { changed = true; nRemoved++ } else kept.push(p)
        }
        if (changed) {
          // 订阅内 proxy-groups 的悬空引用也要清（I5）
          syncSubGroupRefs(parsed, null, del)
          dumpSubProxies(s, parsed, kept); s.updatedAt = new Date().toISOString()
        }
      }
      return nRemoved
    })
    if (removed) {
      // 不变量 I5：删除节点要清理所有引用，不许留悬空引用（红队 P1-1 实测反例）
      updateSettings((st) => {
        syncSettingsNodeRefs(st, null, del)
        st.folders = (st.folders || []).filter((f: any) => (f.names || []).length > 0)
        return st
      })
      await applyConfigHot()
    }
    return { ok: true, removed, proxyCount: rebuildAll(loadSubs(), loadSettings()).proxyCount }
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
      filters: [{ name: '配置文件', extensions: ['json', 'yaml', 'yml', 'txt'] }],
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
    const name = '导入配置 ' + new Date().toLocaleString('zh-CN', { hour12: false })
    const id = 'sub-' + Date.now()
    // 节点入库（走同一个订阅存储路径，保证 SSOT）；规则更新走 settings 事务入口
    updateSubs((subs) => {
      subs.unshift({
        id,
        name,
        url: '',
        content,
        nodeCount: parsed.proxies.length,
        updatedAt: new Date().toISOString()
      })
    })
    if (parsed.rules.length) {
      updateSettings((st) => {
        st.customRules = [...(st.customRules || []), ...parsed.rules]
        return st
      })
    }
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
      return { ok: true, profile: p, conf, counts: profileConfCounts(conf), chain: resolveProfileChain(st, id).map((x: any) => x.name) }
    } catch (e: any) { return { ok: false, message: String(e.message || e) } }
  })
  ipcMain.handle('profiles:apply', async (_e, id: string) => {
    try {
      try { snapshotStoreOf().capture('应用配置前自动快照', 'before-profile-apply') } catch { /* 快照失败不阻断 */ }
      const st = readProfiles(); const conf = mergeProfileConfs(st, id)
      const next = applyConfToSettings(loadSettings(), conf)
      saveSettings(next)
      st.activeId = id; writeProfiles(st)
      const proxyCount = await rebuildAndRestart()
      return { ok: !!coreState.running, proxyCount, running: !!coreState.running, rules: conf.rules.length, hosts: conf.hosts.length, counts: profileConfCounts(conf), lastError: coreState.lastError || '' }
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

  // ---- 网络洞察：统一时间线 / 配置快照 / 规则体检 ----
  ipcMain.handle('rules:audit', async () => {
    try {
      if (!coreState.running) return { ok: false, message: '内核未运行，请先开启连接后再做规则体检', total: 0, hitCount: 0, unhitCount: 0, hitRate: 0, coverage: { totalConnections: 0, unmatchedRuleCount: 0, rate: 0 }, unhit: [], shadowed: [], conflicts: [], suggestions: [], flowSuggestions: [], attribution: { entries: [], flowSuggestions: [], recommendations: [], summary: { records: 0, matched: 0, unmatched: 0, bytes: 0, firstAt: 0, lastAt: 0 } }, byStrategy: {}, byType: {}, generatedAt: new Date().toISOString() }
      const [rules, cr] = await Promise.all([
        runtimeRulesWithExtra(),
        apiGet('/connections').catch(() => ({ connections: [] }))
      ])
      const connections = Array.isArray(cr && cr.connections) ? cr.connections : []
      const res = auditRules(rules, connections)
      // 规则体检 2.0：把流量账本样本归因到每条规则（0 命中 / 顺序可疑 / 可合并）
      let attribution: any = { entries: [], flowSuggestions: [], recommendations: [], summary: { records: 0, matched: 0, unmatched: 0, bytes: 0, firstAt: 0, lastAt: 0 } }
      try { attribution = attributeRules(rules, getFlowLedger().exportRecords({})) } catch { /* 账本不可读不阻断原有体检 */ }
      return {
        ok: true, ...res,
        suggestions: suggestPruning(res),
        summary: summarizeRuleAudit(res),
        sampleConnections: connections.length,
        attribution,
        flowSuggestions: attribution.flowSuggestions,
        recommendations: attribution.recommendations || [],
        flowSummary: attribution.summary
      }
    } catch (e: any) { return { ok: false, message: '规则体检失败：' + String((e && e.message) || e), total: 0, unhit: [], shadowed: [], conflicts: [], suggestions: [], flowSuggestions: [] } }
  })
  ipcMain.handle('rules:auditApply', async (_e, payload?: any) => {
    try { return await applyRuleAuditCleanup(Array.isArray(payload?.indexes) ? payload.indexes : []) } catch (e: any) { return { ok: false, message: '应用清理失败：' + String((e && e.message) || e) } }
  })
  // 流量账本：查询 / 聚合 / 导出 / 状态 / 清空 + 写操作审计日志
  ipcMain.handle('flow:query', (_e, q?: any) => {
    try { return flowQueryPayload(q || {}) } catch (e: any) { return { ok: false, message: String((e && e.message) || e), total: 0, matched: 0, records: [], summary: { connections: 0, up: 0, down: 0, bytes: 0, firstAt: 0, lastAt: 0 } } }
  })
  ipcMain.handle('flow:aggregate', (_e, payload?: any) => {
    try {
      const p = payload || {}
      const by = String(p.by || p.groupBy || 'domain').toLowerCase()
      if (!FLOW_GROUPS.has(by)) return { ok: false, message: '不支持的聚合维度：' + by, rows: [] }
      const recs = getFlowLedger().exportRecords(flowFiltersFromParams(p))
      const rows = aggregateRecords(recs, by as any)
      const bytes = recs.reduce((n, r) => n + r.up + r.down, 0)
      return { ok: true, by, rows, total: { connections: recs.length, bytes } }
    } catch (e: any) { return { ok: false, message: String((e && e.message) || e), rows: [] } }
  })
  ipcMain.handle('flow:trend', (_e, payload?: any) => {
    try { return flowTrendPayload(payload || {}) } catch (e: any) { return { ok: false, days: [], peak: 0, message: String((e && e.message) || e) } }
  })
  ipcMain.handle('flow:export', async (_e, payload?: any) => {
    try {
      const p = payload || {}
      const fmt: 'csv' | 'json' = p.format === 'json' ? 'json' : 'csv'
      const recs = getFlowLedger().exportRecords(flowFiltersFromParams(p))
      const content = fmt === 'csv' ? toCsv(recs) : toJson(recs)
      let target = typeof p.targetPath === 'string' && p.targetPath.trim() ? p.targetPath.trim() : ''
      if (!target) {
        const { dialog } = require('electron')
        const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
        const r = await dialog.showSaveDialog({
          title: '导出流量账本',
          defaultPath: 'iMrocket-flow-' + stamp + '.' + fmt,
          filters: fmt === 'csv'
            ? [{ name: 'CSV 表格（Excel / Numbers）', extensions: ['csv'] }]
            : [{ name: 'JSON 数据', extensions: ['json'] }]
        })
        if (r.canceled || !r.filePath) return { ok: false, canceled: true }
        target = r.filePath
      }
      fs.writeFileSync(target, content, 'utf-8')
      return { ok: true, path: target, count: recs.length, bytes: Buffer.byteLength(content), format: fmt }
    } catch (e: any) { return { ok: false, message: String((e && e.message) || e) } }
  })
  ipcMain.handle('flow:status', () => {
    try { return flowStatusPayload() } catch (e: any) { return { ok: false, message: String((e && e.message) || e) } }
  })
  ipcMain.handle('flow:clear', () => {
    try { getFlowLedger().clear(); return { ok: true } } catch (e: any) { return { ok: false, message: String((e && e.message) || e) } }
  })
  ipcMain.handle('audit:log', (_e, payload?: any) => {
    try { const entries = getAuditLog(Number(payload?.limit) || 50); return { ok: true, entries, count: entries.length } } catch (e: any) { return { ok: false, entries: [], message: String((e && e.message) || e) } }
  })
  ipcMain.handle('timeline:get', (_e, query?: any) => {
    try {
      const r = getTimeline().query(query || {})
      return { ok: true, ...r }
    } catch (e: any) { return { ok: false, events: [], total: 0, summary: null, message: String((e && e.message) || e) } }
  })
  ipcMain.handle('timeline:clear', () => {
    try { getTimeline().clear(); getTimeline().record('core', '时间线已清空'); return { ok: true } } catch (e: any) { return { ok: false, message: String((e && e.message) || e) } }
  })
  ipcMain.handle('snapshots:list', () => {
    try { return { ok: true, snapshots: snapshotStoreOf().list() } } catch (e: any) { return { ok: false, snapshots: [], message: String((e && e.message) || e) } }
  })
  ipcMain.handle('snapshots:capture', (_e, payload?: { label?: string; reason?: string }) => {
    try {
      const meta = snapshotStoreOf().capture(payload?.label || '', payload?.reason || 'manual')
      try { getTimeline().record('system', '已创建配置快照', meta.label + ' · ' + meta.files.length + ' 个文件', 'info', { snapshot: meta.id }) } catch { /* ignore */ }
      return { ok: true, snapshot: meta, snapshots: snapshotStoreOf().list() }
    } catch (e: any) { return { ok: false, message: String((e && e.message) || e) } }
  })
  ipcMain.handle('snapshots:diff', (_e, payload: { from: string; to?: string }) => {
    try {
      if (!payload?.from) return { ok: false, message: '缺少快照 id' }
      const diff = snapshotStoreOf().diff(payload.from, payload.to || 'current')
      return { ok: true, diff }
    } catch (e: any) { return { ok: false, message: String((e && e.message) || e) } }
  })
  ipcMain.handle('snapshots:rollback', async (_e, id: string) => {
    try {
      const r = snapshotStoreOf().rollback(id)
      if (!r.ok) return r
      // 重新载入已还原的 settings / kernel，并热重载内核配置
      try { syncKernelFromSettings() } catch { /* ignore */ }
      let restarted = false
      if (coreState.running) {
        try { await rebuildAndRestart(); restarted = true } catch { /* 回滚文件已成功，重启失败仅记录 */ }
      }
      try { getTimeline().record('system', '已回滚配置快照', r.restored.join('、'), 'warn', { snapshot: id, restarted }) } catch { /* ignore */ }
      recordAudit({ action: 'snapshot-rollback', detail: '回滚配置快照', snapshotId: id, restored: r.restored, restarted })
      return { ...r, restarted }
    } catch (e: any) { return { ok: false, restored: [], backupId: '', message: String((e && e.message) || e) } }
  })
  ipcMain.handle('snapshots:delete', (_e, id: string) => {
    try { return { ok: snapshotStoreOf().remove(id), snapshots: snapshotStoreOf().list() } } catch (e: any) { return { ok: false, message: String((e && e.message) || e) } }
  })
  // v1.3 AI 智能体（本地 MCP）接入入口：返回配置/能力清单，复制配置与探测控制通道
  ipcMain.handle('agent:info', () => {
    try {
      return buildAgentInfo({
        version: app.getVersion(),
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
        socketPath: controlSocketPath(app.getPath('userData')),
        guard: getGuardStats()
      })
    } catch (e: any) {
      return { ok: false, message: String((e && e.message) || e) }
    }
  })
  ipcMain.handle('agent:copy', (_e, kind: string, text?: string) => {
    try {
      const info = buildAgentInfo({
        version: app.getVersion(),
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
        socketPath: controlSocketPath(app.getPath('userData')),
        guard: getGuardStats()
      })
      let value = ''
      if (kind === 'config') value = info.configJson
      else if (kind === 'cli') value = info.cliCommand
      else if (kind === 'prompt') value = String(text || '').trim().slice(0, 4000)
      if (!value) return { ok: false, message: '没有可复制的内容' }
      clipboard.writeText(value)
      return { ok: true, kind, bytes: Buffer.byteLength(value) }
    } catch (e: any) {
      return { ok: false, message: String((e && e.message) || e) }
    }
  })
  ipcMain.handle('agent:test', async () => {
    try { return await pingControlSocket(controlSocketPath(app.getPath('userData'))) }
    catch (e: any) { return { ok: false, latencyMs: 0, error: String((e && e.message) || e) } }
  })
  // v1.4 iMrocket Link：iPhone 伴侣配对信息（局域网 HTTPS + 令牌 + 证书指纹）
  ipcMain.handle('remote:info', async () => {
    if (isStudio) return await fetchNativeRemoteLinkInfo()
    try { return getRemoteLinkInfo() } catch (e: any) { return emptyRemoteInfo(47821, String((e && e.message) || e)) }
  })
  ipcMain.handle('remote:set', async (_e, patch?: { enabled?: boolean; port?: number }) => {
    try {
      const s = loadSettings()
      const cur = s.remoteLink || { enabled: false, port: 47821, token: '' }
      const next = { ...cur }
      if (typeof patch?.enabled === 'boolean') next.enabled = patch.enabled
      if (patch?.port !== undefined) {
        const p = Number(patch.port)
        if (!Number.isInteger(p) || p < 1024 || p > 65535) return { ...getRemoteLinkInfo(), ok: false, message: '端口范围应为 1024–65535' }
        next.port = p
      }
      s.remoteLink = next
      saveSettings(s)
      return isStudio ? await fetchNativeRemoteLinkInfo() : await applyRemoteLinkService()
    } catch (e: any) { return { ...getRemoteLinkInfo(), ok: false, message: String((e && e.message) || e) } }
  })
  ipcMain.handle('remote:rotate', async () => {
    try {
      const s = loadSettings()
      const cur = s.remoteLink || { enabled: false, port: 47821, token: '' }
      s.remoteLink = { ...cur, token: crypto.randomBytes(24).toString('base64url') }
      saveSettings(s)
      return isStudio ? await fetchNativeRemoteLinkInfo() : await applyRemoteLinkService()
    } catch (e: any) { return { ...getRemoteLinkInfo(), ok: false, message: String((e && e.message) || e) } }
  })
  ipcMain.handle('remote:copy', (_e, text?: string) => {
    const value = String(text || '').trim().slice(0, 4000)
    if (!value) return { ok: false, message: '没有可复制的内容' }
    clipboard.writeText(value)
    return { ok: true, bytes: Buffer.byteLength(value) }
  })
}


// ---- URL Scheme：shadowrocket:// 与 sub://（手册《URL-Schemes》全量动作）----
// 单例锁：第二次唤起（scheme 打开）把链接交给已在跑的实例处理
let studioIpcServer: net.Server | null = null
const studioSockPath = path.join(app.getPath('userData'), 'studio.sock')
// 全机原子单实例锁目录：mkdirSync 是内核原子操作，保证一台 Mac 上不会有两个进程同时成为 Studio 主实例
const studioLockOwner = typeof process.getuid === 'function'
  ? String(process.getuid())
  : String(process.env.USERNAME || process.env.USER || 'win').replace(/[^A-Za-z0-9_.-]/g, '_')
const globalStudioLockDir = process.env.IMROCKET_ALLOW_TEST_LOCK === '1'
  ? path.join(app.getPath('userData'), '.studio-lock.d')
  : path.join(os.tmpdir(), 'imrocket-global-studio-' + studioLockOwner + '.lock.d')
function pidIsStudioMain(pid: number): boolean {
  if (!(pid > 1)) return false
  try {
    process.kill(pid, 0)
    const out = String(execFileSync('/bin/ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8', timeout: 3000 }))
    return out.includes('iMrocket') && !out.includes('--type=') && !out.includes('ps -p')
  } catch { return false }
}
function acquireGlobalStudioLock(): boolean {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.mkdirSync(globalStudioLockDir)
      fs.writeFileSync(path.join(globalStudioLockDir, 'pid'), String(process.pid), 'utf8')
      const cleanupLock = () => { try { fs.unlinkSync(path.join(globalStudioLockDir, 'pid')); fs.rmdirSync(globalStudioLockDir) } catch {} }
      process.on('exit', cleanupLock)
      return true
    } catch {
      let ownerPid = 0
      try { ownerPid = Number(fs.readFileSync(path.join(globalStudioLockDir, 'pid'), 'utf8').trim()) || 0 } catch {}
      if (ownerPid && pidIsStudioMain(ownerPid)) {
        const sock = path.join(app.getPath('userData'), 'studio.sock')
        try {
          const c = net.createConnection({ path: sock })
          c.setTimeout(800, () => c.destroy())
          c.on('connect', () => { try { c.end('SHOW\n') } catch {} })
          c.on('error', () => {})
        } catch {}
        setTimeout(() => process.exit(0), 300).unref?.()
        return false
      }
      try { fs.rmSync(globalStudioLockDir, { recursive: true, force: true }) } catch {}
    }
  }
  return false
}
const globalStudioGotLock = isStudio ? acquireGlobalStudioLock() : true
const gotLock = globalStudioGotLock && app.requestSingleInstanceLock()
// 监听本地 studio.sock（必须在确认拿到单实例锁之后）：原生壳唤醒已有工具箱无需再起 Electron，第二实例绝不 unlink 主实例 socket
if (isStudio && gotLock) {
  try {
    if (fs.existsSync(studioSockPath)) fs.unlinkSync(studioSockPath)
    studioIpcServer = net.createServer((conn: net.Socket) => {
      conn.once('data', (d: Buffer) => {
        const cmd = String(d).trim()
        if (cmd === 'SHOW') {
          if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus() }
          conn.end('OK\n')
        } else if (cmd === 'QUIT') {
          conn.end('BYE\n')
          // 不提前置 quitting=true（否则会触发 before-quit 防重入 e.preventDefault() 取消退出）；交给正常 app.quit 清理流程并加 3s 硬退出兜底
          setTimeout(() => {
            setTimeout(() => { try { app.exit(0) } catch { process.exit(0) } }, 3000).unref?.()
            try { app.quit() } catch { app.exit(0) }
          }, 50)
        } else { conn.end('ERR\n') }
      })
      conn.on('error', () => {})
    })
    studioIpcServer.listen(studioSockPath, () => { try { fs.chmodSync(studioSockPath, 0o600) } catch {} })
  } catch { /* 监听失败由 Electron 自带单实例锁兜底 */ }
}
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

/** 外部 URL Scheme 安装模块/配置前必须确认：防止网页或本地其它应用静默注入脚本/替换配置 */
async function confirmSchemeInstall(kind: 'module' | 'config', url: string): Promise<boolean> {
  let host = ''
  try { host = new URL(url).hostname || url } catch { host = url }
  schemeShowWindow()
  const isModule = kind === 'module'
  const opts: Electron.MessageBoxOptions = {
    type: 'warning',
    title: isModule ? '确认安装远程模块' : '确认安装远程配置',
    message: isModule ? `从「${host}」安装并启用模块？` : `从「${host}」下载并启用配置？`,
    detail: isModule
      ? '模块可能包含规则改写、HTTPS 解密（MITM）以及在应用内运行的脚本。只有你信任该来源时才继续。'
      : '启用配置会替换当前分流规则、Hosts 与相关设置，并重启内核。只有你信任该来源时才继续。',
    buttons: ['取消', isModule ? '确认安装' : '确认启用'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  }
  const r = win && !win.isDestroyed() ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
  return r.response === 1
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
      if (!(await confirmSchemeInstall('config', action.url))) return { ok: false, code: 'canceled', message: '已取消安装配置' }
      const r = await installConfigFromUrl(action.url)
      return r.ok ? { ok: true, message: r.message } : { ok: false, code: 'config-failed', message: r.message || '配置安装失败' }
    }
    case 'module-install': {
      if (!(await confirmSchemeInstall('module', action.url))) return { ok: false, code: 'canceled', message: '已取消安装模块' }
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
  const canceled = result.code === 'canceled'
  if (!result.ok && !canceled) schemeShowWindow()
  if (win && !win.isDestroyed()) {
    win.webContents.send('evt:scheme-result', { kind: action.kind, ok: !!result.ok, canceled, message: result.message || '' })
  }
  const cb = buildCallbackUrl(action, { ok: result.ok, code: result.code, message: result.message, canceled })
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
  if (isStudio && (argv || []).includes('--leak-drill')) triggerStudioLeakDrill()
  const url = (argv || []).find(a => isSchemeUrl(a))
  if (url) handleSchemeUrl(url)
  if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus() }
})

app.on('open-url', (e, url) => { e.preventDefault(); handleSchemeUrl(url) })

if (!isStudio) {
  try { app.setAsDefaultProtocolClient('shadowrocket') } catch { /* dev 环境可能不支持 */ }
  try { app.setAsDefaultProtocolClient('sub') } catch { /* dev 环境可能不支持 */ }
  try { app.setAsDefaultProtocolClient('imrocket') } catch { /* dev 环境可能不支持 */ }
}

// 所有 WebContents（含未来新增窗口）统一套用安全边界：禁止跳转、开窗、webview
app.on('web-contents-created', (_e, contents) => hardenWebContents(contents))

app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
// 把 Chromium 网络服务合并进 Browser 主进程（NetworkServiceInProcess2）：
// 应用的上网请求都走 Node/mihomo，网络服务只处理本地 file 资源，合并后少一个约 60MB 的常驻 Utility 进程。
app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2')
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=512 --max-semi-space-size=2')

app.whenReady().then(async () => {
  traceStartup('whenReady')
  // Windows 任务栏/通知/快捷方式按固定 AppUserModelID 归组，避免使用 Electron 默认身份导致图标与分组不一致
  if (process.platform === 'win32') {
    try { app.setAppUserModelId('com.imengichao.imrocket') } catch { /* ignore */ }
  }
  // 打包冒烟自检：必须在真实主进程完成模块初始化、单实例锁与 app.whenReady 后再校验资源并退出，
  // 这样平台兼容性异常（如 Windows 缺失 process.getuid）会在打包门禁阶段暴露，而不是只在启动时弹错。
  if (process.argv.includes('--smoke-test')) {
    try {
      const res = process.resourcesPath || ''
      const ext = process.platform === 'win32' ? '.exe' : ''
      const must = [
        path.join(res, 'bin', 'mihomo-x64' + ext),
        path.join(res, 'bin', 'sing-box-x64' + ext),
        path.join(res, 'bin', 'imrocket-worker.cjs'),
        path.join(res, 'bin', 'imrocket-worker-preload.cjs'),
        path.join(res, 'geo', 'country.mmdb'),
        path.join(res, 'geo', 'geosite.dat'),
        path.join(res, 'geo', 'singbox', 'geosite-cn.srs'),
        path.join(res, 'licenses', 'THIRD-PARTY-NOTICES.md'),
        path.join(res, 'icon.png'),
        ...(process.platform === 'win32' ? [path.join(res, 'icon.ico')] : [])
      ]
      const checks: Record<string, boolean> = {}
      for (const f of must) checks[path.basename(f)] = fs.existsSync(f) && fs.statSync(f).size > 100
      // 非 macOS 启动自动系统代理依赖占用探测可正常返回；在打包产物里实测，防止平台分支再次被 macOS 命令卡死
      if (process.platform !== 'darwin') {
        try {
          const occ = await readTunOccupancy()
          checks['autoProxyProbe'] = occ.probeFailed !== true && Array.isArray(occ.routes)
        } catch { checks['autoProxyProbe'] = false }
      }
      const ok = Object.values(checks).every(Boolean)
      const line = 'IMROCKET_SMOKE_TEST ' + JSON.stringify({ ok, platform: process.platform, arch: process.arch, version: app.getVersion(), executable: process.execPath, checks })
      console.log(line)
      try {
        const report = String(process.env.IMROCKET_SMOKE_REPORT || '').trim()
        if (report) {
          fs.mkdirSync(path.dirname(report), { recursive: true })
          fs.writeFileSync(report, line, 'utf8')
        }
      } catch { /* ignore */ }
      app.exit(ok ? 0 : 1)
    } catch (e: any) {
      const line = 'IMROCKET_SMOKE_TEST ' + JSON.stringify({ ok: false, error: String((e && e.message) || e) })
      console.error(line)
      try {
        const report = String(process.env.IMROCKET_SMOKE_REPORT || '').trim()
        if (report) fs.writeFileSync(report, line, 'utf8')
      } catch { /* ignore */ }
      app.exit(1)
    }
    return
  }
  // 第二实例已在 before-quit 走清理退出流程，不跑完整 whenReady 初始化（避免重复建窗/定时器与资源抖动）
  if (!gotLock) return
  // 先装兜底：后续任何初始化异常都要落盘，而不是静默退出
  installCrashHandlers()
  traceStartup('crash-handlers')
  // 品牌更名后 Electron 默认 userData 目录会变，首次启动先把旧目录数据迁入，且必须在读取 settings 之前
  try {
    const migrated = process.env.IMROCKET_USER_DATA ? '' : migrateLegacyUserData({ userData: app.getPath('userData'), appData: app.getPath('appData'), appName: app.getName() })
    if (migrated) console.log('[userdata] 已从旧目录迁入用户数据:', migrated)
  } catch (e) { console.error('[userdata] 迁移检查失败:', e) }
  traceStartup('userdata-migrated')
  // v0.9.0：启动先把 settings.kernel 同步到 core 模块（决定二进制/配置路径/校验方式），再进入任何读写配置流程
  syncKernelFromSettings()
  try { syncFlowLedgerFromSettings() } catch (e) { console.error('[flow-ledger] 初始化失败:', e) }
  traceStartup('kernel-synced')
  setCrashNotifier((title, body) => { try { notify(title, body, !!loadSettings().notify) } catch { /* ignore */ } })
  registerIpc()
  traceStartup('ipc-registered')
  // v0.9.4：网络时间线 / 配置快照 / 本机 CLI 控制通道（Unix Socket，仅当前用户可读写）
  try { initTimeline(path.join(app.getPath('userData'), 'timeline.json')); getTimeline().record('core', '应用已启动', 'v' + app.getVersion()) } catch { /* ignore */ }
  snapshotStore = new SnapshotStore(app.getPath('userData'))
  try {
    const _ctlSock = controlSocketPath(app.getPath('userData'))
    setScriptControlSocket(_ctlSock)
    if (!isStudio) startControlServer(_ctlSock, buildControlDeps())
  } catch (e) { console.error('[control] 启动失败:', e) }
  // v1.1 原生菜单栏伴侣：按设置随主应用启动（Studio 由外层原生壳负责菜单栏，不重复启动）
  try { if (!isStudio && loadSettings().menubarEnabled) startMenubar() } catch { /* ignore */ }
  // v1.4 iPhone 伴侣局域网 HTTPS 服务（默认关闭，设置里开启后自动恢复）
  try { void applyRemoteLinkService().catch((e: any) => coreState.logs.push('[remote-link] 启动异常：' + String((e && e.message) || e))) } catch { /* ignore */ }
  traceStartup('timeline-snapshot-control-ready')
  // 先把窗口建出来并开始加载渲染层；配置重建与 20MB geo 数据库部署放到窗口创建之后，
  // 避免首次启动同步复制阻塞窗口与首个 IPC（冷启动关键路径压缩）
  createWindow()
  traceStartup('window-created')
  // 窗口已开始加载渲染层：会话权限策略、Dock 图标、菜单与临时目录清理放到窗口创建之后，
  // 这些同步调用不再占用首窗关键路径（渲染进程独立加载，主进程并行完成即可）。
  applySessionPolicy()
  traceStartup('session-policy')
  installAppMenu(() => win, loadSettings().lang || 'zh')
  // Dock 图标：统一使用iMrocket Logo（开发与安装态都显式设置，避免 Electron 默认图标或系统缓存）
  if (process.platform === 'darwin' && app.dock) {
    try {
      // Dock 只需 256px：1024px 原图解码约 100ms，会拖慢首窗；逐级回退兼容开发/安装态
      const candidates = [path.join(process.resourcesPath || '', 'icon-dock.png'), path.join(app.getAppPath(), 'build/icon-dock.png'), path.join(process.resourcesPath || '', 'icon.png'), path.join(app.getAppPath(), 'build/icon.png'), path.join(app.getAppPath(), '../icon.png')]
      const iconPath = candidates.find((p) => p && fs.existsSync(p))
      if (iconPath) app.dock.setIcon(iconPath)
      app.setAboutPanelOptions({ applicationName: 'iMrocket', applicationVersion: app.getVersion(), copyright: 'Copyright © 2026 梦哥 (iMENGiCHAO)', version: app.getVersion(), authors: ['梦哥 (iMENGiCHAO)'], website: 'https://github.com/iMENGiCHAO' })
    } catch { /* 图标失败不影响启动 */ }
  }
  // 启动先清掉上次残留的更新/内核下载临时目录（安装包可达数百 MB）
  try { cleanupUpdaterTemp(app.getPath('temp')) } catch { /* ignore */ }
  traceStartup('dock-and-temp-cleaned')
  if (isStudio) {
    await bootStudio()
    return
  }
  // 首次启动的配置重建与约 20MB geo 数据库部署推迟到渲染层真正画出首屏后（app:ui-ready），
  // 避免与渲染层初始 IPC/解析/首屏绘制争抢主线程与磁盘；startKernel 前仍会等待其完成。
  const geoReady = new Promise<void>((resolve) => {
    let started = false
    let uiFallback: ReturnType<typeof setTimeout> | null = null
    const kick = (): void => {
      if (started) return
      started = true
      if (uiFallback) { clearTimeout(uiFallback); uiFallback = null }
      // 用户在首屏前就退出：不再写配置/复制 geo，直接放行 Promise，由后续 quitting 守卫结束启动序列
      if (quitting) { resolve(); return }
      traceStartup('ensure-config-begin')
      try { ensureConfig() } catch { /* 配置重建失败时内核启动会给出错误 */ }
      traceStartup('ensure-config-done')
      void ensureGeoData().finally(() => { traceStartup('geo-data-done'); resolve() })
    }
    const onUiReady = (): void => { traceStartup('ui-ready'); setTimeout(kick, 0) }
    ipcMain.once('app:ui-ready', onUiReady)
    // 兜底：极少数情况下渲染层未能发出信号（无显示器/异常启动），3.5 秒后继续启动流程
    uiFallback = setTimeout(kick, 3500)
    uiFallback.unref?.()
    // 如果窗口还没建好或已销毁，直接开始
    if (!win || win.isDestroyed()) kick()
  })
  // 启动对账：上次异常退出遗留的系统代理先还原（不覆盖其他代理），再按当前设置启动内核
  try { await reconcileStaleProxyOnStartup() } catch { /* 对账失败不阻塞启动 */ }
  traceStartup('reconcile-done')
  await geoReady
  if (quitting) return
  traceStartup('geo-ready')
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
  traceStartup('kernel-start-returned')
  // 恢复脚本（含模块 [Script]）
  try { setScripts(buildEffectiveScripts(loadSettings())); syncCronScheduler(); void emitEventScripts('core-ready', { port: DEFAULT_MIXED_PORT }).catch(() => {}) } catch { /* ignore */ }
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
  try {
    createTray(() => win)
    refreshTrayMenu(() => win)
    void syncTrayState()
  } catch (e: any) {
    // Linux 部分桌面环境未提供 StatusNotifier/AppIndicator，缺失托盘不应阻止主窗口与代理功能启动
    console.warn('[tray] 当前桌面环境托盘不可用，已跳过：', String((e && e.message) || e))
  }
  // 合盖休眠唤醒后核对内核与系统代理（Wi-Fi/有线切换、网络服务重建时补写代理）
  powerMonitor.on('resume', () => { ensureNetSceneWatcher(); void reconcileAfterResume(); scheduleRuleProviderPass(3000) })
  startAutoUpdateTimer()
  startRuleProviderTimer()
  // 场景（手册 §376）：首屏绘制完成后再探测网络并启动长稳采样，避免 execFileSync 阻塞首帧后的首次交互
  setTimeout(() => {
    void refreshNetScene(true).catch(() => {})
    startNetSceneWatcher()
    try { startSoakMonitor() } catch { /* 长稳监测失败不影响主功能 */ }
  }, 250)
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
        const r = await switchToSystemProxyMode()
        try { notify(r.switchedFromTun ? '已切换为系统代理' : '系统代理已开启', '流量将走 127.0.0.1:' + proxyPort(), !!s.notify) } catch { /* ignore */ }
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
      if (want && lastProxyCount <= 0) throw new Error('还没有可用节点，请先添加订阅或节点再开启 TUN 模式。')
      // TUN 与系统代理互斥：开启 TUN 前先还原系统代理
      if (want && s.sysProxyOn) { await restoreSystemProxy(); s.sysProxyOn = false; saveSettings(s); if (win) win.webContents.send('evt:sysproxy', false) }
      if (coreState.running && isElevatedRunning()) {
        const live = await setTunLive(want, s.tun?.stack)
        if (live) { s.tun = { ...s.tun, enable: want }; saveSettings(s); writeConfig(); if (!want) await ensureAutoSystemProxy(); refreshTrayMenu(() => win); if (win) win.webContents.send('evt:tun', s.tun); void syncTrayState(); return }
      }
      s.tun = { ...s.tun, enable: want }; saveSettings(s); await rebuildAndRestart(); if (win) win.webContents.send('evt:tun', s.tun)
      })
    } catch (e: any) {
      const rawMsg = String((e && e.message) || e)
      if (rawMsg.includes('正在切换')) return
      const msg = conciseTunError(rawMsg)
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
    // 全局快捷键：固定 ⌘⇧C 切换连接 / ⌘⇧L 打开日志 + 用户在设置里配置的可选快捷键（默认关闭）
  refreshGlobalShortcuts()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  app.quit()
})

app.on('before-quit', async (e) => {
  // 清理期间再次收到退出请求也要拦住，避免第二次退出跳过清理
  if (quitting) { e.preventDefault(); return }
  quitting = true
  e.preventDefault()
  if (isStudio) { await cleanupStudioBeforeQuit(); return }
  try {
    // v0.7.0：退出前解除断网保护（避免阻断服务器/端口残留）并注销全局快捷键
    try { if (killSwitchInstance) await killSwitchInstance.disarm() } catch { /* ignore */ }
    try { const { globalShortcut } = require('electron'); globalShortcut.unregisterAll() } catch { /* ignore */ }
    stopNetSceneWatcher()
    stopSoakMonitor()
    stopHealthGuard()
    try { await stopRemoteLinkService() } catch { /* ignore */ }
    stopRuleProviderTimer()
    if (loadSettings().sysProxyOn || loadSnapshot()) {
      await restoreSystemProxy()
      const cur = loadSettings()
      if (cur.sysProxyOn) { cur.sysProxyOn = false; saveSettings(cur) }
      if (win && !win.isDestroyed()) win.webContents.send('evt:sysproxy', false)
    }
  } catch { /* 尽力还原；快照留盘，下次启动对账继续还原 */ }
  stopStreams()
  try { stopMenubar() } catch { /* ignore */ }
  try { stopMitm() } catch { /* ignore */ }
  // 退出流程绝不弹管理员授权框：优先写 core.stop 让 root 包装器免授权收尾；
  // 即使包装器未及时退出，主进程退出后包装器也会凭 APP PID 消失自动 TERM/KILL 内核并撤销 TUN。
  try { await stopCoreElevated({ allowPrompt: false, waitMs: 3000 }) } catch { /* ignore */ }
  try { await stopCore() } catch { /* ignore */ }
  const next = relaunchTarget
  relaunchTarget = ''
  if (next) {
    try {
      if (process.platform === 'darwin') {
        const child = spawn('/usr/bin/open', ['-a', next], { detached: true, stdio: 'ignore' })
        child.unref()
      } else {
        const child = spawn(next, [], { detached: true, stdio: 'ignore', cwd: path.dirname(next) })
        child.unref()
      }
    } catch { /* ignore */ }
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
    const now = Date.now()
    const subs = loadSubs()
    const st = loadSettings()
    type Outcome =
      | { kind: 'ok'; id: string; fresh: string; usage?: Subscription['usage']; proxies: any[] }
      | { kind: 'fail'; id: string; error: string }
    const outcomes: Outcome[] = []
    for (const s of subs) {
      if (!s.url || !isSubscriptionAutoDue(s, now, mins)) continue
      try {
        const req = resolveSubRequest(s, st)
        const fetched = await fetchSubUrl(s.url, req.userAgent, 'auto', req.headers)
        const fresh = fetched.text
        const bad = checkSubContent(fresh)
        if (bad) throw new Error(bad)
        const parsed = parseSubscriptionText(fresh)
        const freshUsage = parseUserInfo(fetched.headers['subscription-userinfo']) || undefined
        outcomes.push({ kind: 'ok', id: s.id, fresh, usage: freshUsage, proxies: parsed.proxies })
      } catch (e: any) {
        // 记录失败并指数退避，避免错误链接/服务端故障每分钟重试消耗网络和电量
        outcomes.push({ kind: 'fail', id: s.id, error: String((e && e.message) || e || '未知错误') })
        coreState.logs.push('[sub] 自动更新失败：' + safeSubName(s) + ' · ' + String((e && e.message) || e))
      }
    }
    if (outcomes.length) {
      let updated = 0
      updateSubs((current) => {
        for (const o of outcomes) {
          const s = current.find((x) => x.id === o.id)
          if (!s) continue
          if (o.kind === 'fail') {
            markSubscriptionFailure(s, o.error, now)
            continue
          }
          if (o.usage) s.usage = o.usage
          s.content = o.fresh
          s.nodeCount = (() => { try { return applySubFilter(o.proxies, s.filter).length } catch { return o.proxies.length } })()
          markSubscriptionSuccess(s, now)
          updated++
        }
      })
      if (updated > 0) await applyConfigHot()
      if (win && !win.isDestroyed()) win.webContents.send('evt:subs-updated')
    }
  } catch { /* ignore */ } finally { autoUpdateBusy = false }
}

function startAutoUpdateTimer(): void {
  if (isStudio) return // 订阅定时更新由原生壳预检查后唤醒 worker
  if (autoUpdateTimer) { clearInterval(autoUpdateTimer); autoUpdateTimer = null }
  if (autoUpdateKick) { clearTimeout(autoUpdateKick); autoUpdateKick = null }
  const mins = loadSettings().autoUpdateMin || 0
  if (!mins || mins < 5) return
  // 启动 20 秒后检查一次到期订阅，之后每分钟判断是否有订阅到期；
  // 这样即使每天重启应用，也不会永远等不到自动更新。
  autoUpdateKick = setTimeout(() => { void autoUpdatePass() }, 20000)
  autoUpdateTimer = setInterval(() => { void autoUpdatePass() }, 60 * 1000)
}
