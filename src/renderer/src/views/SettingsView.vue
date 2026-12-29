
<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, onBeforeUnmount, onActivated } from 'vue'
import { S, toast, toggleSysProxy, toggleTun, go, switchTab, toggleSortByPing, loadSettings, loadCore, loadProxies, loadSubs, openLeakDrill, refreshLeakLatest } from '../state'
import Icon from '../components/Icon.vue'
import NavBar from '../components/NavBar.vue'
import AppSheet from '../components/AppSheet.vue'
import ConfirmSheet from '../components/ConfirmSheet.vue'
import IosSelect from '../components/IosSelect.vue'
import logoUrl from '../assets/logo.png'
import authorAvatarUrl from '../assets/author-avatar.jpg'
import { applyLanguage, t } from '../i18n'
import { headersToText, parseHeaderText } from '../header-utils'


// ---- 模板事件处理（不能在模板里直接写 window.api：Vue 模板会解析成 _ctx.window 导致 undefined.api） ----
function openConfigDir() { window.api.openConfig() }
async function testNotify() { try { await window.api.notifyTest(); toast('已发送测试通知') } catch (e: any) { toast('通知失败：' + (e.message || e), true) } }
async function resetAll() {
  try {
    await window.api.resetSettings()
    // 重置后主进程已把设置写回默认值并重启内核，渲染层必须重新拉取，否则界面还显示旧开关
    await Promise.all([loadSettings(), loadCore(), loadProxies()])
    switchTab('settings')
    toast('已恢复默认设置')
  } catch (e: any) { toast('重置失败：' + (e.message || e), true) }
}

const autoStartState = ref<{ enabled: boolean; status: string; message: string }>({ enabled: false, status: 'not-registered', message: '未开启：登录 Mac 后不会自动启动' })
const autoStart = computed(() => autoStartState.value.enabled)
const autoStartNeedsApproval = computed(() => autoStartState.value.status === 'requires-approval' || autoStartState.value.status === 'not-found')
const autoStartBusy = ref(false)
const resetConfirm = ref(false)
// TUN 开关旁的网络接管状态（谁在接管 + 出口 IP）；只读探测，定时刷新
const tunStatus = ref<any>(null)
let tunTimer: ReturnType<typeof setInterval> | null = null
let tunProbeTimer: ReturnType<typeof setTimeout> | null = null
async function loadTunStatus() {
  try {
    const r = await window.api.tunStatus()
    tunStatus.value = r
    // 主进程立即返回接管状态、后台探测出口 IP；探测进行中时补一次刷新，不阻塞设置页首屏
    if (r?.exitProbing && !tunProbeTimer) {
      tunProbeTimer = setTimeout(() => { tunProbeTimer = null; void loadTunStatus() }, 1600)
    }
  } catch { /* 保留下次刷新 */ }
}
watch(() => S.settings?.tun?.enable, () => { void loadTunStatus(); void refreshHelperStatus() })
async function onToggleTun() {
  await toggleTun()
}
async function setTunStackChoice(v: string) {
  if (S.tunBusy) return
  const next = v === 'mips' || v === 'system' || v === 'gvisor' ? v : 'mixed'
  const cur = { ...(S.settings?.tun || { enable: false, stack: 'mixed' }), stack: next }
  if (S.settings?.tun?.enable) {
    S.tunBusy = true
    try {
      const r = await window.api.setTun(true, next)
      S.settings.tun = r
      await loadCore()
      toast('TUN 网络栈已切换：' + next, { kind: 'success' })
    } catch (e: any) {
      toast('切换 TUN 网络栈失败：' + (e?.message || e), true)
      try { await Promise.all([loadSettings(), loadCore()]) } catch { /* 忽略刷新失败 */ }
    } finally { S.tunBusy = false }
  } else {
    await patch({ tun: cur })
    toast('TUN 网络栈已设为：' + next)
  }
}
async function onToggleSysProxy() {
  await toggleSysProxy()
  await loadTunStatus()
}

// ---- 软件更新 ----
const appVersion = ref('')
const feedUrl = ref('')
const updateState = ref<{ status: 'idle' | 'checking' | 'found' | 'latest' | 'downloading' | 'error'; text: string; file?: string; version?: string }>({ status: 'idle', text: '' })

// ---- 关于 / 诊断 ----
const soak = ref<any>(null)
async function loadSoak() { try { soak.value = await window.api.soakStats() } catch { /* 保留上次数据 */ } }
const crashOpen = ref(false)
const crashPath = ref('')
const crashLines = ref<string[]>([])
async function openCrashLog() {
  try {
    const r = await window.api.crashLog(200)
    crashPath.value = r.path || ''
    crashLines.value = r.lines || []
  } catch (e: any) {
    crashPath.value = ''
    crashLines.value = ['读取失败：' + (e?.message || e)]
  }
  crashOpen.value = true
}
function openLicenses() { go('licenses') }

// ---- 外观 / 语言 / 诊断包 / 更新回滚 ----
async function toggleWideLayout() {
  const next = !(S.settings as any)?.wideLayout
  await patch({ wideLayout: next })
  try { await window.api.setWideWindow(next) } catch { /* 窗口调整失败不影响设置 */ }
  toast(next ? t('已开启宽屏布局') : t('标准手机宽度'))
}
async function setLanguage(v: string) {
  const lang = v === 'en' ? 'en' : 'zh'
  await patch({ lang })
  void applyLanguage(lang)
  toast(lang === 'en' ? 'Language: English' : '界面语言：简体中文')
}
async function exportDiag() {
  toast('正在导出诊断包…')
  try {
    const r: any = await window.api.diagExport()
    if (r?.ok) toast('诊断包已导出：' + r.path)
    else toast('导出失败：' + (r?.reason || '未知错误'), true)
  } catch (e: any) { toast('导出失败：' + (e.message || e), true) }
}
// ---- 完整备份 / 恢复（可选口令加密；兼容旧版明文备份）----
const backupExportOpen = ref(false)
const backupExportPassword = ref('')
const backupExportBusy = ref(false)
const backupRestoreOpen = ref(false)
const backupPasswordOpen = ref(false)
const backupPassword = ref('')
const backupPasswordError = ref('')
const backupPasswordBusy = ref(false)
const pendingBackupPath = ref('')
const pendingBackupPassword = ref('')
function openBackupExport() {
  backupExportPassword.value = ''
  backupExportOpen.value = true
}
async function doExportBackup() {
  const password = backupExportPassword.value
  if (password && (password.length < 6 || !password.trim())) {
    toast('备份口令至少 6 位，且不能全为空格', true)
    return
  }
  backupExportOpen.value = false
  backupExportBusy.value = true
  try {
    const r: any = await window.api.backupExport(password ? { password } : undefined)
    backupExportPassword.value = ''
    if (r?.canceled) return
    if (r?.ok) toast((r.encrypted ? '加密备份已导出：' : '备份已导出：') + r.path)
    else toast('导出失败：' + (r?.reason || '未知错误'), true)
  } catch (e: any) { toast('导出失败：' + (e.message || e), true) }
  finally { backupExportBusy.value = false }
}
function handleBackupImportResult(r: any) {
  if (r?.canceled) return
  if (r?.needsPassword) {
    pendingBackupPath.value = r.path
    backupPassword.value = ''
    backupPasswordError.value = ''
    backupPasswordOpen.value = true
    return
  }
  if (!r?.needsConfirm) { toast('恢复失败：' + (r?.reason || '未知错误'), true); return }
  pendingBackupPath.value = r.path
  pendingBackupPassword.value = ''
  backupRestoreOpen.value = true
}
async function pickBackupImport() {
  try {
    handleBackupImportResult(await window.api.backupImport())
  } catch (e: any) { toast('恢复失败：' + (e.message || e), true) }
}

// ---- WebDAV 加密备份（用户自带服务器；强制加密口令）----
const webdavOpen = ref(false)
const webdavUrl = ref('')
const webdavUser = ref('')
const webdavPass = ref('')
const webdavBackupPassword = ref('')
const webdavBusy = ref('')
const webdavMsg = ref('')
const webdavErr = ref('')
function webdavCfg() { return { url: webdavUrl.value.trim(), user: webdavUser.value.trim(), pass: webdavPass.value } }
async function openWebdav() {
  webdavMsg.value = ''
  webdavErr.value = ''
  try {
    const c: any = await window.api.webdavConfig()
    webdavUrl.value = c?.url || ''
    webdavUser.value = c?.user || ''
    webdavPass.value = c?.pass || ''
  } catch { /* 读取失败时保留空表单 */ }
  webdavBackupPassword.value = ''
  webdavOpen.value = true
}
async function doWebdavTest() {
  webdavMsg.value = ''
  webdavErr.value = ''
  webdavBusy.value = 'test'
  try {
    const r: any = await window.api.webdavTest(webdavCfg())
    if (!r?.ok) { webdavErr.value = r?.reason || 'WebDAV 连接测试失败'; return }
    await window.api.webdavSetConfig(webdavCfg())
    webdavMsg.value = r?.reason ? '连接成功：' + r.reason : '连接成功，认证通过'
  } catch (e: any) { webdavErr.value = '测试失败：' + (e.message || e) }
  finally { webdavBusy.value = '' }
}
async function doWebdavUpload() {
  webdavMsg.value = ''
  webdavErr.value = ''
  const pwd = webdavBackupPassword.value
  if (pwd.length < 6 || !pwd.trim()) { webdavErr.value = '备份口令至少 6 位，且不能全为空格'; return }
  webdavBusy.value = 'upload'
  try {
    const r: any = await window.api.webdavUpload({ ...webdavCfg(), password: pwd })
    if (!r?.ok) { webdavErr.value = r?.reason || '上传失败'; return }
    webdavMsg.value = '加密备份已上传：' + (r.remote || '远端备份')
  } catch (e: any) { webdavErr.value = '上传失败：' + (e.message || e) }
  finally { webdavBusy.value = '' }
}
async function doWebdavDownload() {
  webdavMsg.value = ''
  webdavErr.value = ''
  webdavBusy.value = 'download'
  try {
    const r: any = await window.api.webdavDownload(webdavCfg())
    if (!r?.ok) { webdavErr.value = r?.reason || '下载失败'; return }
    webdavOpen.value = false
    const check: any = await window.api.backupImport({ path: r.path })
    handleBackupImportResult(check)
  } catch (e: any) { webdavErr.value = '下载失败：' + (e.message || e) }
  finally { webdavBusy.value = '' }
}
function cancelBackupPassword() {
  backupPasswordOpen.value = false
  backupPassword.value = ''
  backupPasswordError.value = ''
  pendingBackupPath.value = ''
}
async function submitBackupPassword() {
  const file = pendingBackupPath.value
  const password = backupPassword.value
  if (!file) return
  if (!password) { backupPasswordError.value = '请输入备份口令'; return }
  backupPasswordBusy.value = true
  backupPasswordError.value = ''
  try {
    const r: any = await window.api.backupImport({ path: file, password })
    if (r?.needsConfirm) {
      pendingBackupPassword.value = password
      backupPasswordOpen.value = false
      backupPassword.value = ''
      backupRestoreOpen.value = true
      return
    }
    if (r?.needsPassword || r?.wrongPassword) {
      backupPasswordError.value = r?.reason || '备份口令错误或文件已损坏'
      backupPassword.value = ''
      return
    }
    backupPasswordError.value = r?.reason || '恢复失败：未知错误'
  } catch (e: any) { backupPasswordError.value = '解锁失败：' + (e.message || e) }
  finally { backupPasswordBusy.value = false }
}
async function doImportBackup() {
  backupRestoreOpen.value = false
  const file = pendingBackupPath.value
  const password = pendingBackupPassword.value
  pendingBackupPath.value = ''
  pendingBackupPassword.value = ''
  if (!file) return
  try {
    const r: any = await window.api.backupImport(password ? { path: file, confirm: true, password } : { path: file, confirm: true })
    if (r?.needsPassword) {
      pendingBackupPath.value = file
      backupPassword.value = ''
      backupPasswordError.value = ''
      backupPasswordOpen.value = true
      return
    }
    if (!r?.ok) { toast('恢复失败：' + (r?.reason || '未知错误'), true); return }
    await Promise.all([loadSettings(), loadCore(), loadProxies(), loadSubs()])
    void applyLanguage(S.settings?.lang === 'en' ? 'en' : 'zh')
    await loadTunStatus()
    toast(r.encrypted ? '加密备份已恢复' : '备份已恢复')
  } catch (e: any) { toast('恢复失败：' + (e.message || e), true) }
}
const rollbackInfo = ref<any>({ available: false, version: '' })
const rollbackConfirm = ref(false)
async function loadRollbackInfo() {
  try { rollbackInfo.value = await window.api.rollbackInfo() } catch { /* 查询失败按无备份处理 */ }
}
async function doRollback() {
  rollbackConfirm.value = false
  try {
    const r: any = await window.api.rollbackUpdate()
    if (r?.ok) toast('正在回滚到上一版本并重启…')
    else toast('回滚失败：' + (r?.reason || '未知错误'), true)
  } catch (e: any) { toast('回滚失败：' + (e.message || e), true) }
}

async function saveFeedUrl() {
  const url = feedUrl.value.trim()
  if ((S.settings as any)?.updateFeedUrl === url) return
  await patch({ updateFeedUrl: url })
  toast(url ? '更新源已保存' : '已恢复默认更新源（GitHub: iMENGiCHAO/imRocket）')
}

async function checkUpdate() {
  updateState.value = { status: 'checking', text: '正在检查…' }
  try {
    const r: any = await window.api.checkUpdate(feedUrl.value.trim() || undefined)
    if (!r?.ok) { updateState.value = { status: 'error', text: r?.reason || '检查失败' }; return }
    if (!r.hasUpdate) { updateState.value = { status: 'latest', text: '已是最新版本 ' + r.current + (r.fromCache ? '（缓存）' : '') }; toast('已是最新版本'); return }
    updateState.value = { status: 'found', text: '发现新版本 ' + r.info.version + (r.fromCache ? '（缓存）' : ''), version: r.info.version }
    toast('发现新版本 ' + r.info.version)
  } catch (e: any) {
    updateState.value = { status: 'error', text: String(e?.message || e) }
  }
}

const coreVersion = ref('')
const coreState = ref<{ status: 'idle' | 'checking' | 'found' | 'latest' | 'updating' | 'error'; text: string; version?: string }>({ status: 'idle', text: '' })

async function checkCoreUpdate() {
  coreState.value = { status: 'checking', text: '正在检查…' }
  try {
    const r: any = await window.api.checkCoreUpdate()
    if (!r?.ok) { coreState.value = { status: 'error', text: r?.reason || '检查失败' }; return }
    coreVersion.value = r.current || ''
    if (!r.hasUpdate) { coreState.value = { status: 'latest', text: '内核已是最新 ' + r.current }; toast('内核已是最新版本'); return }
    coreState.value = { status: 'found', text: '新内核 ' + r.info.version, version: r.info.version }
    toast('发现新内核 ' + r.info.version)
  } catch (e: any) {
    coreState.value = { status: 'error', text: String(e?.message || e) }
  }
}

async function rollbackCore() {
  try {
    const r: any = await window.api.rollbackCore()
    if (!r?.ok) { toast(r?.reason || '回滚失败', true); return }
    coreState.value = { status: 'idle', text: '已回滚到上一个内核' }
    toast('已回滚到上一个内核')
  } catch (e: any) { toast(String(e?.message || e), true) }
}

const coreUpdatePercent = ref<number | null>(null)
let corePollTimer: any = null
function applyKernelStatus(st: any) {
  if (!st || typeof st !== 'object') return
  const ph = String(st.phase || 'idle')
  const pct = Math.max(0, Math.min(100, Number(st.percent || 0)))
  const ver = String(st.version || '')
  if (ph === 'idle') return
  if (ph === 'done') { coreUpdatePercent.value = null; coreVersion.value = ver || coreVersion.value; coreState.value = { status: 'latest', text: st.message || ('内核已升级至 ' + ver) } }
  else if (ph === 'error') { coreUpdatePercent.value = null; coreState.value = { status: 'error', text: st.reason || '内核升级失败' } }
  else {
    coreUpdatePercent.value = (ph === 'downloading' || ph === 'verifying') ? pct : null
    const label = ph === 'checking' ? '正在检查最新内核版本…' : ph === 'downloading' ? `正在下载内核 ${pct}%` : ph === 'verifying' ? '正在校验内核完整性…' : ph === 'installing' ? '正在安装内核…' : '正在重启并验证新内核…'
    coreState.value = { status: 'updating', text: label }
  }
}
function stopCorePolling() {
  if (corePollTimer) { clearInterval(corePollTimer); corePollTimer = null }
}
function startCorePolling() {
  if (corePollTimer) return
  corePollTimer = setInterval(async () => {
    try {
      const st = await window.api.coreUpdateStatus()
      if (st && (st.phase === 'idle' || st.phase === 'done' || st.phase === 'error')) { applyKernelStatus(st); stopCorePolling(); return }
      applyKernelStatus(st)
    } catch {}
  }, 800)
}
const circularProgressText = computed(() => coreUpdatePercent.value === null ? '' : coreState.value.text || ('正在下载内核 ' + coreUpdatePercent.value + '%'))
onMounted(() => {
  window.api.coreUpdateStatus().then((st: any) => { if (st && st.phase !== 'idle' && st.phase !== 'done' && st.phase !== 'error') { applyKernelStatus(st); startCorePolling() } }).catch(() => {})
})
onUnmounted(() => { if (corePollTimer) { clearInterval(corePollTimer); corePollTimer = null } })

async function updateCore() {
  coreState.value = { status: 'updating', text: '正在启动内核更新…' }
  try {
    const r: any = await window.api.updateCore()
    if (!r?.ok) { coreState.value = { status: 'error', text: r?.reason || '升级失败' }; toast(r?.reason || '升级失败', true); return }
    startCorePolling()
    const st = await window.api.coreUpdateStatus(); applyKernelStatus(st)
  } catch (e: any) {
    coreState.value = { status: 'error', text: String(e?.message || e) }
  }
}

async function downloadAndInstall() {
  updateState.value = { status: 'downloading', text: '正在下载更新包…' }
  try {
    const r: any = await window.api.downloadUpdate(feedUrl.value.trim() || undefined)
    if (!r?.ok) { updateState.value = { status: 'error', text: r?.reason || '下载失败' }; toast(r?.reason || '下载失败', true); return }
    updateState.value = { status: 'downloading', text: '下载完成，正在安装（需要输入 Mac 密码）…', file: r.file, version: r.version }
    const ins: any = await window.api.installUpdate(r.file)
    if (!ins?.ok) { updateState.value = { status: 'error', text: ins?.reason || '安装失败' }; toast(ins?.reason || '安装失败', true); return }
    toast('更新已安装，正在重新启动')
    updateState.value = { status: 'downloading', text: '更新已安装，正在重新启动…', version: r.version }
  } catch (e: any) {
    updateState.value = { status: 'error', text: String(e?.message || e) }
  }
}
const autoSubOn = computed(() => Number((S.settings as any)?.autoUpdateMin) >= 5)
const autoSubMin = computed(() => String(autoSubOn.value ? Number((S.settings as any)?.autoUpdateMin) : 360))
async function toggleAutoSub() {
  const next = autoSubOn.value ? 0 : 360
  await patch({ autoUpdateMin: next })
  toast(next ? '已开启订阅自动更新：每 6 小时' : '已关闭订阅自动更新')
}
async function setAutoUpdateMin(v: string) {
  const n = Math.max(5, Math.round(Number(v) || 60))
  await patch({ autoUpdateMin: n })
}

const delayMethod = ref<'CONNECT' | 'TCP'>('CONNECT')
// 手册 §365 URL 测试设置：测试地址 / 间隔 / 公差 / 超时（用于首页与分组延迟测试）
const urlTestOpen = ref(false)
const urlTestForm = ref({ url: '', interval: 300, tolerance: 50, timeout: 5, method: 'CONNECT' as 'CONNECT' | 'TCP' })
function openUrlTest() {
  const st: any = S.settings || {}
  urlTestForm.value = {
    url: st.delayTestUrl || 'https://www.gstatic.com/generate_204',
    interval: Number(st.delayTestInterval) > 0 ? Number(st.delayTestInterval) : 300,
    tolerance: Number.isFinite(Number(st.delayTestTolerance)) ? Number(st.delayTestTolerance) : 50,
    timeout: Number(st.delayTestTimeout) > 0 ? Number(st.delayTestTimeout) : 5,
    method: (st.delayMethod || 'CONNECT') as 'CONNECT' | 'TCP'
  }
  urlTestOpen.value = true
}
async function saveUrlTest() {
  const f = urlTestForm.value
  const url = String(f.url || '').trim()
  if (!url) { toast('测试地址不能为空', true); return }
  const interval = Math.max(30, Math.round(Number(f.interval) || 300))
  const tolerance = Math.max(0, Math.round(Number(f.tolerance) || 0))
  const timeout = Math.max(1, Math.round(Number(f.timeout) || 5))
  try {
    await patch({ delayTestUrl: url, delayTestInterval: interval, delayTestTolerance: tolerance, delayTestTimeout: timeout, delayMethod: f.method })
  } catch { return }
  delayMethod.value = f.method
  try { await window.api.applySettings() } catch { /* 内核未运行则下次启动生效 */ }
  urlTestOpen.value = false
  toast('URL 测试设置已保存')
}
// ---- 订阅请求头（全局，可被单个订阅覆盖） ----
const subHeadersOpen = ref(false)
const subHeadersText = ref('')
const subHeadersCount = computed(() => Object.keys((S.settings as any)?.subHeaders || {}).length)
const subHeadersSummary = computed(() => subHeadersCount.value ? '已设置 ' + subHeadersCount.value + ' 项附加请求头' : '可选，跟随订阅下载发送自定义请求头')
function openSubHeaders() {
  subHeadersText.value = headersToText((S.settings as any)?.subHeaders)
  subHeadersOpen.value = true
}
async function saveSubHeaders() {
  try {
    const headers = parseHeaderText(subHeadersText.value)
    await patch({ subHeaders: headers })
    subHeadersOpen.value = false
    toast(Object.keys(headers).length ? '订阅请求头已保存' : '已清除订阅请求头')
  } catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}

// ---- 多路复用 Mux（全局；节点自带 smux 参数优先） ----
const muxOpen = ref(false)
const muxForm = ref({ enable: false, protocol: 'smux', maxConnections: 8, minStreams: 8, padding: false, statistic: false })
const muxSummary = computed(() => {
  const m: any = (S.settings as any)?.mux
  if (!m || !m.enable) return '关闭'
  return (m.protocol || 'smux') + ' · 最大连接 ' + (m.maxConnections || 8) + ' · 最小流 ' + (m.minStreams || 8)
})
function openMux() {
  const m: any = (S.settings as any)?.mux || {}
  muxForm.value = {
    enable: !!m.enable,
    protocol: ['smux', 'yamux', 'h2mux'].includes(m.protocol) ? m.protocol : 'smux',
    maxConnections: Number(m.maxConnections) || 8,
    minStreams: Number(m.minStreams) || 8,
    padding: !!m.padding,
    statistic: !!m.statistic
  }
  muxOpen.value = true
}
async function saveMux() {
  const f = muxForm.value
  const mux = {
    enable: !!f.enable,
    protocol: ['smux', 'yamux', 'h2mux'].includes(f.protocol) ? f.protocol : 'smux',
    maxConnections: Math.max(1, Math.min(128, Math.round(Number(f.maxConnections) || 8))),
    minStreams: Math.max(1, Math.min(64, Math.round(Number(f.minStreams) || 8))),
    padding: !!f.padding,
    statistic: !!f.statistic
  }
  try {
    await patch({ mux })
  } catch { return }
  try { await window.api.applySettings() } catch { /* 内核未运行则下次启动生效 */ }
  muxOpen.value = false
  toast(mux.enable ? '已开启多路复用并应用' : '已关闭多路复用并应用')
}

function onMenuCheckUpdate() { void checkUpdate() }
function onMenuCheckCoreUpdate() { void checkCoreUpdate() }
onMounted(async () => {
  window.addEventListener('xhj-check-update', onMenuCheckUpdate)
  window.addEventListener('xhj-check-core-update', onMenuCheckCoreUpdate)
  void loadRollbackInfo()
  void loadSoak()
  try {
    const st: any = await window.api.getAutoStart()
    autoStartState.value = st && typeof st === 'object'
      ? { enabled: !!st.enabled, status: String(st.status || 'not-registered'), message: String(st.message || '') }
      : { enabled: !!st, status: st ? 'enabled' : 'not-registered', message: st ? '已开启' : '未开启' }
  } catch { autoStartState.value = { enabled: false, status: 'error', message: '读取登录项状态失败' } }
  void loadTunStatus()
  tunTimer = setInterval(() => { if (!document.hidden) void loadTunStatus() }, 30000)
  void refreshKs()
  void refreshHelperStatus()
  offKs = window.api.onKillSwitch((s: any) => { ksStatus.value = s })
  void refreshLeakLatest()
  try {
    const s: any = await window.api.getSettings()
    delayMethod.value = s.delayMethod || 'CONNECT'
    feedUrl.value = s.updateFeedUrl || ''
    try { const v: any = await window.api.appVersion(); appVersion.value = v?.version || '' } catch {}
    const realProxy = await window.api.getSysProxy()
    if (typeof realProxy === 'boolean') S.settings.sysProxyOn = realProxy
    lanInfo.value = await window.api.lanAddresses()
  } catch {}
  if ((window as any).__xhjAutoCheckUpdate) { delete (window as any).__xhjAutoCheckUpdate; setTimeout(() => { void checkUpdate() }, 150) }
})
onActivated(() => { void loadTunStatus(); void loadSoak() })
onUnmounted(() => {
  if (tunTimer) { clearInterval(tunTimer); tunTimer = null }
  if (tunProbeTimer) { clearTimeout(tunProbeTimer); tunProbeTimer = null }
  window.removeEventListener('xhj-check-update', onMenuCheckUpdate)
  window.removeEventListener('xhj-check-core-update', onMenuCheckCoreUpdate)
})
onBeforeUnmount(() => {
  if (offKs) { offKs(); offKs = null }
})

async function toggleAutoStart() {
  if (autoStartBusy.value) return
  const next = !autoStartState.value.enabled
  autoStartBusy.value = true
  try {
    const st: any = await window.api.setAutoStart(next)
    autoStartState.value = st && typeof st === 'object'
      ? { enabled: !!st.enabled, status: String(st.status || 'not-registered'), message: String(st.message || '') }
      : { enabled: !!st, status: st ? 'enabled' : 'not-registered', message: st ? '已开启' : '未开启' }
    const status = autoStartState.value.status
    if (status === 'requires-approval') {
      toast('需在系统设置中允许登录项', { kind: 'info', actionLabel: '打开设置', action: () => { void openLoginItemsSettings() }, duration: 5200 })
    } else if (status === 'not-found') {
      toast('请在系统设置中添加登录项', { kind: 'info', actionLabel: '打开设置', action: () => { void openLoginItemsSettings() }, duration: 5200 })
    } else if (autoStartState.value.enabled) {
      toast('已开启登录时自动启动', { kind: 'success' })
    } else if (!next) {
      toast('已关闭登录时自动启动', { kind: 'info' })
    } else {
      toast('登录项暂未生效，请重试', { kind: 'error' })
    }
  } catch (e: any) {
    toast('设置登录项失败，请稍后重试', { kind: 'error' })
  } finally {
    autoStartBusy.value = false
  }
  try { await loadSettings() } catch { /* 忽略 */ }
}
async function openLoginItemsSettings() {
  try { await window.api.openLoginItemsSettings() } catch { toast('无法打开系统设置，请手动前往「系统设置 → 通用 → 登录项与扩展」', true) }
}

// ---- v0.9.0 代理内核（mihomo / sing-box）----
const kernel = computed<'mihomo' | 'singbox'>(() => (S.settings?.kernel === 'singbox' ? 'singbox' : 'mihomo'))
const kernelIsSingbox = computed(() => kernel.value === 'singbox')
const kernelBusy = ref(false)
const singboxSkipText = computed(() => {
  const r = S.core?.singboxReport
  if (!r) return ''
  const rules = Array.isArray(r.unsupportedRules) ? r.unsupportedRules.length : 0
  const nodes = Array.isArray(r.unsupportedProxies) ? r.unsupportedProxies.length : 0
  return (rules || nodes) ? '已跳过 ' + rules + ' 条未映射规则、' + nodes + ' 个未映射节点（详见内核日志）' : ''
})
// ---- v1.2.0 全局 TLS / Reality 指纹 ----
const tlsFingerprint = computed(() => String((S.settings as any)?.tlsFingerprint || ''))
const tlsFingerprintBusy = ref(false)
async function setTlsFingerprint(v: string | number) {
  const fp = String(v || '')
  if (fp === tlsFingerprint.value || tlsFingerprintBusy.value) return
  tlsFingerprintBusy.value = true
  try {
    await patch({ tlsFingerprint: fp })
    try { await window.api.applySettings() } catch { /* 内核未运行则下次启动生效 */ }
    toast(fp ? '已应用全局 TLS 指纹：' + fp : '已恢复跟随节点 TLS 指纹')
  } catch (e: any) {
    toast('保存失败：' + (e?.message || e), true)
  } finally { tlsFingerprintBusy.value = false }
}

async function setKernelChoice(v: string | number) {
  const next = v === 'singbox' ? 'singbox' : 'mihomo'
  if (next === kernel.value || kernelBusy.value) return
  kernelBusy.value = true
  try {
    await window.api.selectKernel(next)
    await Promise.all([loadSettings(), loadCore(), loadProxies()])
    toast(next === 'singbox' ? '已切换到 sing-box 内核并重启内核' : '已切换到 mihomo 内核并重启内核')
  } catch (e: any) {
    toast('切换内核失败：' + (e?.message || e), true)
    try { await Promise.all([loadSettings(), loadCore()]) } catch { /* 忽略刷新失败 */ }
  } finally { kernelBusy.value = false }
}

async function patch(p: any) {
  try { S.settings = await window.api.setSettings(p) } catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}

async function apply() {
  try { await window.api.applySettings(); toast('设置已保存并应用') } catch (e: any) { toast('应用失败：' + (e.message || e), true) }
}

function setDelayMethod(m: 'CONNECT' | 'TCP') {
  delayMethod.value = m
  patch({ delayMethod: m })
  toast('延迟测试方法：' + m)
}

async function toggleFrontProxy() {
  const cur = (S.settings as any)?.frontProxy || { enable: false, type: 'socks5', server: '', port: 1080, username: '', password: '' }
  if (!cur.enable && (!cur.server || !Number(cur.port))) { toast('请先填写前置代理服务器和端口', true); return }
  await patch({ frontProxy: { ...cur, enable: !cur.enable } })
  if (cur.enable || (cur.server && Number(cur.port))) await apply()
}

function setFrontProxyType(v: string) {
  patch({ frontProxy: { ...S.settings.frontProxy, type: v } }).then(apply)
}
function setLogLevel(v: string) {
  patch({ logLevel: v })
}

const detectOpen = ref(false)
const detectBusy = ref(false)
const detectRes = ref<any>(null)
const lanInfo = ref<any>(null)
async function runDetect() {
  detectOpen.value = true
  detectBusy.value = true
  try { detectRes.value = await window.api.detectProxy() } catch (e: any) { detectRes.value = { summary: '检测失败：' + (e.message || e), error: true } }
  detectBusy.value = false
}
async function toggleLan() {
  await patch({ allowLan: !S.settings.allowLan })
  await apply()
  try { lanInfo.value = await window.api.lanAddresses() } catch {}
}
async function copyLan(url: string) {
  try { await navigator.clipboard.writeText(url); toast('已复制代理共享地址：' + url) } catch { toast('复制失败，请手动复制：' + url, true) }
}

// ---- 隐私与安全：断网保护 / 泄漏演练 / 全局快捷键 / 菜单栏速率 ----
const ksStatus = ref<any>(null)
const helperInstalled = ref(false)
const helperBusy = ref(false)
const helperConfirm = ref(false)
let offKs: (() => void) | null = null
async function refreshHelperStatus() {
  try { const r = await window.api.helperStatus(); helperInstalled.value = !!r?.installed } catch { /* 保留上次状态 */ }
}
async function uninstallHelper() {
  helperConfirm.value = false
  helperBusy.value = true
  try {
    const r = await window.api.helperUninstall()
    if (!r?.ok) { toast(r?.error || '卸载持久化助手失败', true); return }
    toast('已卸载持久化助手并清理规则')
    await refreshHelperStatus()
    await refreshKs()
  } catch (e: any) { toast('卸载失败：' + (e?.message || e), true) }
  finally { helperBusy.value = false }
}
async function refreshKs() {
  try { ksStatus.value = await window.api.killSwitchStatus() } catch { /* 保留上次状态 */ }
}
async function toggleKillSwitch() {
  await patch({ killSwitch: { enable: !S.settings?.killSwitch?.enable } })
  await refreshKs()
}
async function recoverNetwork() {
  try { await window.api.killSwitchRecover(); toast('已恢复网络') }
  catch (e: any) { toast('恢复失败：' + (e.message || e), true) }
  await refreshKs()
}

const shortcutOpen = ref(false)
const scStatus = ref<any>(null)
const scError = ref('')
const scForm = ref({ enable: false, showWindow: '', toggleConnection: '', toggleSysProxy: '', toggleMode: '', runLeakDrill: '' })
const failedRegistered = computed(() => (scStatus.value?.registered || []).filter((r: any) => !r.ok))
function openShortcuts() {
  const st: any = S.settings?.shortcuts || {}
  scForm.value = {
    enable: !!st.enable,
    showWindow: st.showWindow || '',
    toggleConnection: st.toggleConnection || '',
    toggleSysProxy: st.toggleSysProxy || '',
    toggleMode: st.toggleMode || '',
    runLeakDrill: st.runLeakDrill || ''
  }
  scError.value = ''
  shortcutOpen.value = true
  void refreshShortcuts()
}
async function refreshShortcuts() {
  try { scStatus.value = await window.api.shortcutStatus() } catch { scStatus.value = null }
}
async function saveShortcuts() {
  scError.value = ''
  try {
    await window.api.setSettings({ shortcuts: { ...scForm.value } })
    S.settings = await window.api.getSettings()
    await refreshShortcuts()
    toast('快捷键已保存')
  } catch (e: any) {
    scError.value = String(e?.message || e)
    toast(scError.value, true)
  }
}
async function toggleTraySpeed() {
  await patch({ traySpeed: !(S.settings?.traySpeed !== false) })
}
async function toggleMenubar() {
  const next = !(S.settings as any)?.menubarEnabled
  await patch({ menubarEnabled: next })
  toast(next ? '原生菜单栏已开启' : '原生菜单栏已关闭')
}

</script>

<template>
  <NavBar :back="false" title="设置" />

  <!-- 连接：常用开关 -->
  <div class="section">
    <div class="section-header">连接</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="wifi" :size="18" /></div>
        <div class="row-main"><div class="row-title">系统代理</div>
          <div class="row-sub">127.0.0.1:{{ S.settings?.mixedPort }} · 自动模式随应用启动接管、退出还原<template v-if="S.settings?.tun?.enable"> · 点击即从虚拟网卡模式切回系统代理</template></div></div>
        <button class="ios-switch" :class="{ on: S.settings?.sysProxyOn && !S.settings?.tun?.enable }" @click="onToggleSysProxy" aria-label="系统代理开关"></button>
      </div>
      <div class="row">
        <div class="icon blue"><Icon name="shield" :size="18" /></div>
        <div class="row-main"><div class="row-title">TUN 模式</div>
          <div class="row-sub">{{ kernelIsSingbox ? '接管所有流量，需管理员授权（sing-box TUN：auto_route + mixed 栈）' : '接管所有流量，需管理员授权' }}</div>
          <div class="row-sub tun-busy-line" v-if="S.tunBusy" aria-label="TUN 切换中"><span class="mini-spinner" aria-hidden="true"></span>等待管理员授权…</div>
          <template v-else>
            <div class="row-sub" :style="tunStatus?.foreignTun ? 'color:var(--mid-text)' : ''" aria-label="网络接管状态">{{ tunStatus ? tunStatus.summary : '正在检测网络接管状态…' }}</div>
            <div class="row-sub ip-line" v-if="tunStatus" aria-label="当前出口 IP">{{ tunStatus.exitIp ? '出口 IP：' + tunStatus.exitIp : (tunStatus.exitProbing ? '出口 IP：检测中…' : '出口 IP：暂不可用') }}</div>
          </template>
        </div>
        <button class="ios-switch" :class="{ on: S.settings?.tun?.enable, busy: S.tunBusy }" :disabled="S.tunBusy" :aria-busy="S.tunBusy ? 'true' : 'false'" @click="onToggleTun" aria-label="TUN 模式开关"></button>
      </div>
      <div class="row no-icon" v-if="!kernelIsSingbox">
        <div class="row-main">
          <div class="row-title">TUN 网络栈</div>
          <div class="row-sub">混合（mixed）性能均衡；MIPS 为 mihomo 1.19.32+ 第二用户态网络栈；gVisor / 系统栈用于兼容旧场景。切换会热载内核，TUN 开启时立即生效</div>
        </div>
        <IosSelect :model-value="S.settings?.tun?.stack || 'mixed'" label="TUN 网络栈" inline :disabled="S.tunBusy" @update:model-value="setTunStackChoice">
          <option value="mixed">混合</option>
          <option value="mips">MIPS</option>
          <option value="gvisor">gVisor</option>
          <option value="system">系统</option>
        </IosSelect>
      </div>
      <div class="row no-icon">
        <div class="row-main">
          <div class="row-title">代理内核</div>
          <div class="row-sub">mihomo 与 sing-box 均支持完整 TUN / DNS（fake-ip / DoH）/ 规则集 / GEOIP / GEOSITE / 逻辑规则，切换会重启内核</div>
          <div class="row-sub" v-if="kernelIsSingbox && singboxSkipText" aria-label="sing-box 跳过项">{{ singboxSkipText }}</div>
        </div>
        <IosSelect :model-value="kernel" label="代理内核" inline :disabled="kernelBusy" @update:model-value="setKernelChoice">
          <option value="mihomo">mihomo</option>
          <option value="singbox">sing-box</option>
        </IosSelect>
      </div>
      <div class="row no-icon">
        <div class="row-main">
          <div class="row-title">全局 TLS 指纹</div>
          <div class="row-sub">节点未单独指定 client-fingerprint 时统一套用（mihomo 节点级 / sing-box utls）</div>
        </div>
        <IosSelect :model-value="tlsFingerprint" label="全局 TLS 指纹" inline :disabled="tlsFingerprintBusy" @update:model-value="setTlsFingerprint">
          <option value="">跟随节点</option>
          <option value="chrome">Chrome</option>
          <option value="firefox">Firefox</option>
          <option value="safari">Safari</option>
          <option value="ios">iOS</option>
          <option value="android">Android</option>
          <option value="edge">Edge</option>
          <option value="360">360</option>
          <option value="qq">QQ</option>
          <option value="randomized">Randomized</option>
        </IosSelect>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="runDetect" aria-label="检测代理">
        <div class="icon blue"><Icon name="shield" :size="18" /></div>
        <div class="row-main"><div class="row-title">检测代理状态</div><div class="row-sub">内核 / 端口 / 代理 / DNS / 出口 IP / IPv6 / 加密 DNS / 系统代理</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <!-- 启动与系统：常用系统行为直接可见，不埋在折叠区里 -->
  <div class="section">
    <div class="section-header">启动与系统</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="bolt" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">登录时自动启动</div>
          <div class="row-sub">登录 Mac 后自动启动iMrocket并恢复代理，不弹出窗口</div>
          <div class="autostart-state" :class="autoStartState.status">
            <span class="autostart-dot" aria-hidden="true"></span>
            <span class="autostart-status-text" aria-label="登录项状态" :title="autoStartState.message">{{ autoStartState.message }}</span>
            <button v-if="autoStartNeedsApproval" class="autostart-open" type="button" @click="openLoginItemsSettings" aria-label="打开登录项设置">系统设置</button>
          </div>
        </div>
        <button class="ios-switch" :class="{ on: autoStart, busy: autoStartBusy }" :disabled="autoStartBusy" :aria-busy="autoStartBusy ? 'true' : 'false'" @click="toggleAutoStart" aria-label="登录时自动启动开关"></button>
      </div>
      <div class="row">
        <div class="icon blue"><Icon name="bolt" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">菜单栏实时速率</div>
          <div class="row-sub">在菜单栏图标旁实时显示 ↑ 上行 ↓ 下行速率</div>
        </div>
        <button class="ios-switch" :class="{ on: S.settings?.traySpeed !== false }" @click="toggleTraySpeed" aria-label="菜单栏速率开关"></button>
      </div>
      <div class="row">
        <div class="icon blue"><Icon name="bolt" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">原生菜单栏伴侣</div>
          <div class="row-sub">AppKit + SwiftUI 原生菜单栏控制台：开关连接、切换模式与节点，经本机 Unix Socket 控制通道通信</div>
        </div>
        <button class="ios-switch" :class="{ on: !!(S.settings as any)?.menubarEnabled }" @click="toggleMenubar" aria-label="原生菜单栏伴侣开关"></button>
      </div>
      <div class="row">
        <div class="icon blue"><Icon name="bell" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">状态通知</div>
          <div class="row-sub">模式切换、系统代理开关、内核异常退出时提醒</div>
        </div>
        <button class="ios-switch" :class="{ on: S.settings?.notify !== false }" @click="patch({ notify: S.settings?.notify === false })" aria-label="状态通知"></button>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="testNotify" aria-label="发送测试通知">
        <div class="icon blue"><Icon name="bell" :size="18" /></div>
        <div class="row-main"><div class="row-title">发送测试通知</div>
          <div class="row-sub">验证系统通知权限</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <!-- AI 与自动化：本地 MCP 智能体入口 -->
  <div class="section">
    <div class="section-header">AI 与自动化</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('agent')" aria-label="AI 智能体与本地 MCP">
        <div class="icon blue"><Icon name="rocket" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">AI 智能体与本地 MCP</div>
          <div class="row-sub">接入 Claude Desktop / Cursor / 任意 MCP 客户端：查询状态、切换模式与节点、网络诊断</div>
        </div>
        <span class="row-value">已就绪</span>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <!-- 隐私与安全 -->
  <div class="section">
    <div class="section-header">隐私与安全</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="shield" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">断网保护</div>
          <div class="row-sub">内核异常退出时阻断直连回落：系统代理模式立即断开本机代理端口，TUN 模式由持久化助手启用的 pf 规则阻断非 TUN 出站</div>
        </div>
        <button class="ios-switch" :class="{ on: !!S.settings?.killSwitch?.enable }" @click="toggleKillSwitch" aria-label="断网保护开关"></button>
      </div>
      <div class="row" aria-label="持久化特权助手">
        <div class="icon blue"><Icon name="shield" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">持久化特权助手</div>
          <div class="row-sub">{{ helperInstalled ? '已安装：TUN 启停免管理员密码，断网保护由 pf 规则执行' : '未安装：首次开启 TUN 时安装，之后免管理员密码' }}</div>
        </div>
        <span class="row-value">{{ helperInstalled ? '已安装' : '未安装' }}</span>
        <button v-if="helperInstalled" class="btn btn-sm danger" :disabled="helperBusy" @click="helperConfirm = true" aria-label="卸载持久化助手">{{ helperBusy ? '处理中…' : '卸载' }}</button>
      </div>
      <div v-if="ksStatus?.listening || ksStatus?.tunBlocked" class="ks-warn" aria-label="断网保护已生效">
        <div class="row-main">
          <div v-if="ksStatus?.tunBlocked" class="row-title">断网保护已生效 · TUN 出站已阻断</div>
          <div v-else class="row-title">断网保护已生效 · 已阻断 {{ ksStatus.blockedCount || 0 }} 次连接</div>
          <div v-if="ksStatus.lastError" class="row-sub">{{ ksStatus.lastError }}</div>
        </div>
        <button class="btn btn-sm" @click="recoverNetwork" aria-label="立即恢复网络">立即恢复网络</button>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openLeakDrill(true)" aria-label="泄漏演练">
        <div class="icon blue"><Icon name="shield" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">泄漏演练</div>
          <div class="row-sub">检查出口一致性、DNS 泄漏、WebRTC、IPv6 泄漏与加密 DNS</div>
        </div>
        <span class="row-value">{{ S.leakLatest ? '最近 ' + S.leakLatest.score + ' 分' : '未演练' }}</span>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openShortcuts" aria-label="全局快捷键">
        <div class="icon blue"><Icon name="bolt" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">全局快捷键</div>
          <div class="row-sub">显示主窗口 / 连接断开 / 系统代理 / 规则全局 / 泄漏演练</div>
        </div>
        <span class="row-value">{{ S.settings?.shortcuts?.enable ? '已开启' : '关闭' }}</span>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <!-- 软件更新 -->
  <div class="section">
    <div class="section-header">软件更新</div>
    <div class="group">
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">当前版本</div>
          <div class="row-sub">iMrocket {{ appVersion || '—' }}</div></div>
        <span v-if="updateState.text" class="row-value">{{ updateState.text }}</span>
      </div>
      <div class="row">
        <div class="icon blue"><Icon name="refresh" :size="18" /></div>
        <div class="row-main"><div class="row-title">检查更新</div>
          <div class="row-sub">从更新源获取最新版本信息</div></div>
        <button class="btn btn-sm" :disabled="updateState.status === 'checking' || updateState.status === 'downloading'" @click="checkUpdate" aria-label="检查更新">检查</button>
      </div>
      <div class="row">
        <div class="icon blue"><Icon name="cube" :size="18" /></div>
        <div class="row-main"><div class="row-title">内核版本</div>
          <div class="row-sub">{{ kernelIsSingbox ? 'sing-box' : 'mihomo' }} {{ coreVersion || S.core?.version || '—' }} · 独立在线升级 / 回滚</div></div>
        <button class="btn btn-sm" :disabled="coreState.status === 'checking' || coreState.status === 'updating'" @click="checkCoreUpdate" aria-label="检查内核更新">检查</button>
        <button class="btn btn-sm primary" :disabled="coreState.status === 'updating'" @click="updateCore" aria-label="手动更新内核">{{ coreState.status === 'updating' ? '更新中…' : '更新内核' }}</button>
      </div>
      <div v-if="coreState.status !== 'idle'" class="row no-icon">
        <div class="row-main"><div class="row-sub">{{ coreState.text }}</div></div>
        <button class="btn btn-sm" @click="rollbackCore" aria-label="回滚内核">回滚</button>
      </div>
      <div v-if="coreUpdatePercent !== null" class="row no-icon" style="display:block">
        <div style="height:6px;border-radius:3px;background:var(--sep,rgba(0,0,0,0.08));overflow:hidden"><div :style="{ width: coreUpdatePercent + '%', height: '100%', background: 'var(--blue,#0A84FF)', transition: 'width .2s ease' }"></div></div>
        <div class="row-sub" style="margin-top:4px">{{ circularProgressText }}</div>
      </div>
      <div v-if="updateState.status === 'found'" class="row no-icon">
        <div class="row-main"><div class="row-title">发现新版本 {{ updateState.version }}</div>
          <div class="row-sub">下载完成后会提示输入 Mac 密码完成安装</div></div>
        <button class="btn btn-sm primary" @click="downloadAndInstall" aria-label="下载并安装">下载安装</button>
      </div>
    </div>
    <details class="settings-fold">
      <summary class="settings-fold-summary">更新源与回滚</summary>
      <div class="group">
        <div class="row">
          <div class="icon blue"><Icon name="cloud" :size="18" /></div>
          <div class="row-main"><div class="row-title">更新源</div>
            <div class="row-sub">默认使用 GitHub Releases（iMENGiCHAO/imRocket），留空即可</div></div>
        </div>
        <div class="row no-icon settings-feed-row">
          <input class="field-box" style="width:100%" v-model="feedUrl" placeholder="https://api.github.com/repos/iMENGiCHAO/imRocket/releases/latest" aria-label="更新源地址" @blur="saveFeedUrl" />
        </div>
        <div v-if="rollbackInfo.available" class="row">
          <div class="icon gray"><Icon name="refresh" :size="18" /></div>
          <div class="row-main"><div class="row-title">回滚到上一版本</div>
            <div class="row-sub">上一版本 {{ rollbackInfo.version || '—' }} · 安装更新前已自动备份</div></div>
          <button class="btn btn-sm" @click="rollbackConfirm = true" aria-label="回滚到上一版本">回滚</button>
        </div>
      </div>
    </details>
  </div>

  <!-- 订阅与节点：高频操作提到主区域 -->
  <div class="section">
    <div class="section-header">订阅与节点</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="refresh" :size="18" /></div>
        <div class="row-main"><div class="row-title">自动更新订阅</div>
          <div class="row-sub">按间隔自动拉取订阅并热重载节点（默认每 6 小时）</div></div>
        <button class="ios-switch" :class="{ on: autoSubOn }" @click="toggleAutoSub" aria-label="订阅自动更新开关"></button>
      </div>
      <div v-if="autoSubOn" class="row no-icon">
        <div class="row-main"><div class="row-title">更新频率</div></div>
        <IosSelect :model-value="autoSubMin" label="订阅自动更新频率" inline @update:model-value="setAutoUpdateMin">
          <option value="30">每 30 分钟</option>
          <option value="60">每 1 小时</option>
          <option value="360">每 6 小时</option>
          <option value="720">每 12 小时</option>
          <option value="1440">每天</option>
        </IosSelect>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('subs')" aria-label="订阅">
        <div class="icon blue"><Icon name="link" :size="18" /></div>
        <div class="row-main"><div class="row-title">订阅</div>
          <div class="row-sub">{{ S.subs.length }} 个订阅</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="setDelayMethod(delayMethod === 'CONNECT' ? 'TCP' : 'CONNECT')" aria-label="延迟测试方法">
        <div class="icon blue"><Icon name="gauge" :size="18" /></div>
        <div class="row-main"><div class="row-title">延迟测试方法</div>
          <div class="row-sub">当前 {{ delayMethod }} · 点击切换 CONNECT / TCP</div></div>
        <span class="row-value">{{ delayMethod }}<Icon name="chevron-right" :size="12" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openUrlTest" aria-label="URL 测试设置">
        <div class="icon blue"><Icon name="clock" :size="18" /></div>
        <div class="row-main"><div class="row-title">URL 测试设置</div>
          <div class="row-sub">间隔 {{ S.settings?.delayTestInterval || 300 }}s · 公差 {{ S.settings?.delayTestTolerance ?? 50 }}ms · 超时 {{ S.settings?.delayTestTimeout || 5 }}s</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div class="row">
        <div class="icon blue"><Icon name="link" :size="18" /></div>
        <div class="row-main"><div class="row-title">根据 Ping 排序</div>
          <div class="row-sub">开启后节点按延迟从低到高排列，超时排最后，重启后保持</div></div>
        <button class="ios-switch" :class="{ on: !!S.settings?.sortByPing }" @click="toggleSortByPing" aria-label="根据 Ping 排序"></button>
      </div>
    </div>
  </div>

  <!-- 外观与语言 -->
  <div class="section">
    <div class="section-header">外观与语言</div>
    <div class="group">
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">界面语言</div></div>
        <IosSelect :model-value="(S.settings as any)?.lang || 'zh'" label="界面语言" inline @update:model-value="setLanguage">
          <option value="zh">简体中文</option>
          <option value="en">English</option>
        </IosSelect>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">宽屏布局</div>
          <div class="row-sub">桌面侧边导航、双栏首页与实时数据面板，适合大屏整理节点与规则</div></div>
        <button class="ios-switch" :class="{ on: !!(S.settings as any)?.wideLayout }" @click="toggleWideLayout" aria-label="宽屏布局开关"></button>
      </div>
    </div>
  </div>

  <!-- 高级设置：默认折叠，常用操作不绕迷宫 -->
  <details class="section settings-fold-card">
    <summary class="settings-fold-summary">高级设置</summary>

    <div class="settings-sub">代理</div>
    <div class="group">
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">混合端口</div></div>
        <input type="number" class="sr-inline-input w76" :value="S.settings?.mixedPort"
          aria-label="混合端口"
          @change="patch({ mixedPort: Number(($event.target as HTMLInputElement).value) }).then(apply)" />
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">控制器端口</div>
          <div class="row-sub">多实例或端口冲突时可改，默认 9090</div></div>
        <input type="number" class="sr-inline-input w76" :value="S.settings?.controllerPort || 9090" min="1024" max="65535"
          aria-label="控制器端口"
          @change="patch({ controllerPort: Number(($event.target as HTMLInputElement).value) }).then(apply)" />
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">TCP 并发</div></div>
        <button class="ios-switch" :class="{ on: S.settings?.tcpConcurrent !== false }" @click="patch({ tcpConcurrent: S.settings.tcpConcurrent === false }).then(apply)" aria-label="TCP 并发"></button>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">禁用 STUN</div>
          <div class="row-sub">拦截 WebRTC STUN 端口（UDP 3478/5349/19302/19303）</div></div>
        <button class="ios-switch" :class="{ on: !!S.settings?.disableStun }" @click="patch({ disableStun: !S.settings?.disableStun }).then(apply)" aria-label="禁用 STUN"></button>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">前置代理</div>
          <div class="row-sub">所有节点流量先经 HTTP/SOCKS5 前置代理转发</div></div>
        <button class="ios-switch" :class="{ on: !!S.settings?.frontProxy?.enable }" @click="toggleFrontProxy" aria-label="前置代理开关"></button>
      </div>
      <template v-if="S.settings?.frontProxy?.enable">
        <div class="row no-icon">
          <div class="row-main"><div class="row-title">类型</div></div>
          <IosSelect :model-value="S.settings.frontProxy.type" label="前置代理类型" inline @update:model-value="setFrontProxyType">
            <option value="socks5">SOCKS5</option><option value="http">HTTP</option>
          </IosSelect>
        </div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">服务器</div></div>
          <input class="sr-inline-input w150" :value="S.settings.frontProxy.server" @change="patch({ frontProxy: { ...S.settings.frontProxy, server: ($event.target as HTMLInputElement).value } }).then(apply)" placeholder="127.0.0.1" aria-label="前置代理服务器" /></div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">端口</div></div>
          <input class="sr-inline-input w80" type="number" :value="S.settings.frontProxy.port" @change="patch({ frontProxy: { ...S.settings.frontProxy, port: Number(($event.target as HTMLInputElement).value) } }).then(apply)" aria-label="前置代理端口" /></div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">用户名</div></div>
          <input class="sr-inline-input w150" :value="S.settings.frontProxy.username || ''" @change="patch({ frontProxy: { ...S.settings.frontProxy, username: ($event.target as HTMLInputElement).value } }).then(apply)" aria-label="前置代理用户名" /></div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">密码</div></div>
          <input class="sr-inline-input w150" type="password" :value="S.settings.frontProxy.password || ''" @change="patch({ frontProxy: { ...S.settings.frontProxy, password: ($event.target as HTMLInputElement).value } }).then(apply)" aria-label="前置代理密码" /></div>
      </template>

      <div class="row no-icon">
        <div class="row-main"><div class="row-title">允许其它设备共享本机代理</div>
          <div class="row-sub">开启后监听 {{ lanInfo?.port || S.settings?.mixedPort }} 端口的局域网地址</div></div>
        <button class="ios-switch" :class="{ on: !!S.settings?.allowLan }" @click="toggleLan" aria-label="代理共享开关"></button>
      </div>
      <template v-if="S.settings?.allowLan && lanInfo?.addresses?.length">
        <div v-for="a in lanInfo.addresses" :key="a.ip" class="row no-icon">
          <div class="row-main"><div class="row-title">{{ a.http }}</div><div class="row-sub">{{ a.socks5 }} · 同 Wi-Fi 设备可设置此 HTTP/SOCKS5 代理</div></div>
          <button class="btn btn-sm" @click="copyLan(a.http)" aria-label="复制代理共享地址">复制</button>
        </div>
      </template>
      <div v-else class="row no-icon">
        <div class="row-main"><div class="row-sub">{{ S.settings?.allowLan ? '未发现局域网 IPv4 地址' : '开启后可查看并复制 HTTP/SOCKS5 共享地址' }}</div></div>
      </div>
    </div>

    <div class="settings-sub">其它</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openConfigDir()" aria-label="配置文件">
        <div class="icon blue"><Icon name="doc" :size="18" /></div>
        <div class="row-main"><div class="row-title">配置文件</div>
          <div class="row-sub">打开本地 {{ kernelIsSingbox ? 'config.json' : 'config.yaml' }}</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">日志级别</div></div>
        <IosSelect :model-value="S.settings?.logLevel" label="日志级别" inline @update:model-value="setLogLevel">
          <option value="debug">debug</option><option value="info">info</option>
          <option value="warning">warning</option><option value="error">error</option>
        </IosSelect>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">订阅 User-Agent</div></div>
        <input class="sr-inline-input w150 small" :value="S.settings?.subUserAgent" aria-label="订阅 User-Agent"
          @change="patch({ subUserAgent: ($event.target as HTMLInputElement).value })" />
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openSubHeaders" aria-label="订阅请求头">
        <div class="icon blue"><Icon name="link" :size="18" /></div>
        <div class="row-main"><div class="row-title">订阅请求头</div>
          <div class="row-sub">{{ subHeadersSummary }}</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openMux" aria-label="多路复用">
        <div class="icon blue"><Icon name="bolt" :size="18" /></div>
        <div class="row-main"><div class="row-title">多路复用 (Mux)</div>
          <div class="row-sub">{{ muxSummary }}</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">内核状态</div>
          <div class="row-sub">{{ S.core?.running ? '运行中 · PID ' + S.core?.pid : '未运行' }}</div></div>
        <span class="pill" :class="S.core?.running ? 'fast' : 'slow'">{{ S.core?.running ? '正常' : '停止' }}</span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="resetConfirm = true" aria-label="重置">
        <div class="icon blue"><Icon name="refresh" :size="18" /></div>
        <div class="row-main"><div class="row-title">重置</div>
          <div class="row-sub">恢复默认设置并重启内核</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </details>

  <!-- 备份与迁移 -->
  <div class="section">
    <div class="section-header">备份与迁移</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openBackupExport" aria-label="导出完整备份">
        <div class="icon blue"><Icon name="cloud" :size="18" /></div>
        <div class="row-main"><div class="row-title">导出完整备份</div>
          <div class="row-sub">设置、订阅与配置文件；支持设置口令加密，含节点凭据请妥善保管</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="pickBackupImport" aria-label="导入备份恢复">
        <div class="icon green"><Icon name="folder" :size="18" /></div>
        <div class="row-main"><div class="row-title">导入备份恢复</div>
          <div class="row-sub">替换当前设置、订阅与配置文件，支持明文或加密备份，恢复前自动留存快照</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openWebdav" aria-label="WebDAV 加密备份">
        <div class="icon blue"><Icon name="cloud" :size="18" /></div>
        <div class="row-main"><div class="row-title">WebDAV 加密备份</div>
          <div class="row-sub">连接你自己的 WebDAV（坚果云、NAS 等），先加密再上传；不经过任何第三方中转或自有云端</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <!-- 关于 -->
  <div class="section">
    <div class="section-header">关于</div>
    <div class="group">
      <div class="row about-logo-row">
        <img :src="logoUrl" alt="iMrocket Logo" class="sr-logo-img" />
        <div class="row-main"><div class="row-title">iMrocket</div>
          <div class="row-sub">{{ kernelIsSingbox ? 'sing-box' : 'mihomo' }} {{ S.core?.version || '' }} · macOS 桌面代理客户端</div></div>
        <span class="pill" :class="S.core?.running ? 'fast' : 'slow'">{{ S.core?.running ? '运行中' : '已停止' }}</span>
      </div>
      <div class="row author-row" aria-label="作者信息">
        <img class="author-avatar" :src="authorAvatarUrl" alt="" aria-hidden="true" draggable="false" />
        <div class="row-main author-main">
          <div class="author-name">梦哥 <span class="author-role">作者 · 独立开发与维护</span></div>
          <div class="author-links">
            <a class="author-link" href="https://github.com/iMENGiCHAO" target="_blank" rel="noopener noreferrer" aria-label="作者 GitHub：iMENGiCHAO">GitHub @iMENGiCHAO</a>
            <a class="author-link" href="mailto:zchaom@gmail.com" aria-label="给作者发邮件：zchaom@gmail.com">zchaom@gmail.com</a>
          </div>
        </div>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openLicenses" aria-label="开源许可">
        <div class="icon blue"><Icon name="shield" :size="18" /></div>
        <div class="row-main"><div class="row-title">开源许可</div>
          <div class="row-sub">mihomo / sing-box（GPL-3.0）与第三方组件声明</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div class="row" aria-label="长稳监测">
        <div class="icon gray"><Icon name="info" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">长稳监测</div>
          <div class="row-sub" v-if="soak && soak.samples">已运行 {{ soak.windowHours }} 小时 · 采样 {{ soak.samples }} 次 · 内存 {{ soak.rssLast }} MB（均值 {{ soak.rssAvg }} MB）· 句柄 {{ soak.handlesLast }} · 崩溃 {{ soak.crashEvents }} 次</div>
          <div class="row-sub" v-else>启动后每分钟记录内存、句柄与事件循环延迟，保留 72 小时</div>
        </div>
        <span class="pill" :class="soak && soak.samples ? (soak.leakSuspect ? 'slow' : 'fast') : ''">{{ soak && soak.samples ? (soak.leakSuspect ? '需关注' : '稳定') : '采样中' }}</span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openCrashLog" aria-label="崩溃日志">
        <div class="icon gray"><Icon name="info" :size="18" /></div>
        <div class="row-main"><div class="row-title">崩溃日志</div>
          <div class="row-sub">仅保存在本机，不上传</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="exportDiag" aria-label="导出诊断包">
        <div class="icon gray"><Icon name="doc" :size="18" /></div>
        <div class="row-main"><div class="row-title">导出诊断包</div>
          <div class="row-sub">脱敏设置、运行态与最近日志，打包 zip 便于反馈问题</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <div class="section" style="padding-bottom:30px">
    <button class="btn primary" style="width:100%" @click="apply" aria-label="保存并应用设置">保存并应用设置</button>
  </div>
  <AppSheet v-if="detectOpen" @close="detectOpen = false">
    <div class="sr-sheet-title">检测代理</div>
    <div v-if="detectBusy" class="section-footer" style="margin:14px 0">正在检测…</div>
    <template v-else-if="detectRes">
      <div class="group" style="margin-top:10px">
        <div class="row no-icon"><div class="row-main"><div class="row-title">总体结果</div><div class="row-sub">{{ detectRes.summary }}</div></div></div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">内核</div><div class="row-sub">{{ detectRes.coreRunning ? '运行中' : '未运行' }}</div></div></div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">控制器 127.0.0.1:{{ S.settings?.controllerPort || 9090 }}</div><div class="row-sub">{{ detectRes.controller?.ok ? '可达' : '不可达' }} · {{ detectRes.controller?.ms }}ms</div></div></div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">混合端口 {{ detectRes.mixedPort?.port }}</div><div class="row-sub">{{ detectRes.mixedPort?.ok ? '可达' : '不可达' }} · {{ detectRes.mixedPort?.ms }}ms</div></div></div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">代理请求</div><div class="row-sub">{{ detectRes.proxy?.ok ? ('HTTP ' + detectRes.proxy.status) : ('失败：' + (detectRes.proxy?.error || '')) }} · {{ detectRes.proxy?.ms }}ms</div></div></div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">DNS 解析 {{ detectRes.dns?.host }}</div><div class="row-sub">{{ detectRes.dns?.ok ? detectRes.dns.ip : ('失败：' + (detectRes.dns?.error || '')) }} · {{ detectRes.dns?.ms }}ms</div></div></div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">系统代理</div><div class="row-sub">{{ detectRes.systemProxy?.on ? ('开启，端口 ' + detectRes.systemProxy.port) : '未开启' }}</div></div></div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">代理出口</div>
          <div class="row-sub" v-if="detectRes.exit?.proxy?.ok">{{ detectRes.exit.proxy.ip }} · {{ detectRes.exit.proxy.loc }} · IPv{{ detectRes.exit.proxy.ipVersion }}</div>
          <div class="row-sub" v-else>不可用</div>
        </div></div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">直连出口</div>
          <div class="row-sub" v-if="detectRes.exit?.direct?.ok">{{ detectRes.exit.direct.ip }} · {{ detectRes.exit.direct.loc }} · IPv{{ detectRes.exit.direct.ipVersion }}</div>
          <div class="row-sub" v-else>不可用</div>
        </div></div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">出口检测</div>
          <div class="row-sub" v-if="detectRes.exit?.changed">出口已切换，代理生效</div>
          <div class="row-sub" v-else-if="detectRes.exit?.sameIp">代理出口与直连相同，代理可能未生效</div>
          <div class="row-sub" v-else-if="detectRes.exit?.proxy?.ok">已通过代理获取出口，直连探测失败</div>
          <div class="row-sub" v-else>未检测到代理出口</div>
        </div></div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">IPv6 防泄漏</div><div class="row-sub">{{ detectRes.ipv6?.detail }}</div></div></div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">加密 DNS</div><div class="row-sub">{{ detectRes.dnsPolicy?.detail }}</div></div></div>
        <div class="row no-icon"><div class="row-main"><div class="row-title">优化建议</div>
          <template v-if="detectRes.warnings && detectRes.warnings.length">
            <div class="row-sub" v-for="(w, i) in detectRes.warnings" :key="i">{{ w }}</div>
          </template>
          <div class="row-sub" v-else>未发现问题</div>
        </div></div>
      </div>
    </template>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn primary" @click="detectOpen = false" aria-label="关闭检测代理">关闭</button>
    </div>
  </AppSheet>

  <!-- 全局快捷键 -->
  <AppSheet v-if="shortcutOpen" @close="shortcutOpen = false">
    <div class="sr-sheet-title">全局快捷键</div>
    <div class="group" style="margin-top:10px">
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">启用全局快捷键</div></div>
        <button class="ios-switch" :class="{ on: scForm.enable }" @click="scForm.enable = !scForm.enable" aria-label="启用全局快捷键"></button>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">显示主窗口</div></div>
        <input class="field field-box sc-acc" v-model="scForm.showWindow" placeholder="Option+Command+R" aria-label="显示主窗口快捷键" />
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">连接或断开</div></div>
        <input class="field field-box sc-acc" v-model="scForm.toggleConnection" placeholder="Option+Command+R" aria-label="连接或断开快捷键" />
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">开关系统代理</div></div>
        <input class="field field-box sc-acc" v-model="scForm.toggleSysProxy" placeholder="Option+Command+R" aria-label="开关系统代理快捷键" />
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">切换规则与全局</div></div>
        <input class="field field-box sc-acc" v-model="scForm.toggleMode" placeholder="Option+Command+R" aria-label="切换规则与全局快捷键" />
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">立即泄漏演练</div></div>
        <input class="field field-box sc-acc" v-model="scForm.runLeakDrill" placeholder="Option+Command+R" aria-label="立即泄漏演练快捷键" />
      </div>
    </div>
    <div class="section-footer sheet-foot">格式示例：Option+Command+R（可留空表示不绑定）</div>
    <div v-if="scError" class="sc-error" role="alert" aria-label="快捷键错误">{{ scError }}</div>
    <div v-for="r in failedRegistered" :key="r.action" class="sc-error" role="alert">注册失败（可能被占用）：{{ r.accelerator }}</div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="shortcutOpen = false" aria-label="取消">取消</button>
      <button class="sr-sheet-btn primary" @click="saveShortcuts" aria-label="保存快捷键">保存</button>
    </div>
  </AppSheet>

  <!-- URL 测试设置（手册 §365） -->
  <AppSheet v-if="subHeadersOpen" @close="subHeadersOpen = false">
    <div class="sr-sheet-title">订阅请求头</div>
    <div class="row-sub" style="margin-top:8px">全局附加请求头，每行一条 Name: Value；单个订阅可在编辑里覆盖。</div>
    <textarea class="field" rows="5" style="margin-top:8px" v-model="subHeadersText" placeholder="X-Device-Id: abc123" aria-label="订阅请求头"></textarea>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="subHeadersOpen = false" aria-label="取消">取消</button>
      <button class="sr-sheet-btn primary" @click="saveSubHeaders" aria-label="保存订阅请求头">保存</button>
    </div>
  </AppSheet>
  <AppSheet v-if="muxOpen" @close="muxOpen = false">
    <div class="sr-sheet-title">多路复用 (Mux)</div>
    <div class="group" style="margin-top:10px">
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">启用 Mux</div><div class="row-sub">多条连接复用，降低握手延迟（支持 SS/VMess/VLESS/Trojan/SOCKS/HTTP）</div></div>
        <button class="ios-switch" :class="{ on: muxForm.enable }" @click="muxForm.enable = !muxForm.enable" aria-label="启用多路复用"></button>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">Mux 协议</div></div>
        <IosSelect :model-value="muxForm.protocol" label="多路复用协议" inline @update:model-value="muxForm.protocol = $event">
          <option value="smux">smux</option><option value="yamux">yamux</option><option value="h2mux">h2mux</option>
        </IosSelect>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">最大连接数</div><div class="row-sub">1 - 128，单节点同时保持的底层连接上限</div></div>
        <input class="field" style="width:74px;text-align:right" type="number" min="1" max="128" v-model.number="muxForm.maxConnections" aria-label="最大连接数" />
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">最小流数</div><div class="row-sub">1 - 64，复用阈值，超过后开新连接</div></div>
        <input class="field" style="width:74px;text-align:right" type="number" min="1" max="64" v-model.number="muxForm.minStreams" aria-label="最小流数" />
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">填充</div><div class="row-sub">混淆包长，略微增加开销</div></div>
        <button class="ios-switch" :class="{ on: muxForm.padding }" @click="muxForm.padding = !muxForm.padding" aria-label="Mux 填充"></button>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">统计流量</div><div class="row-sub">记录 Mux 连接速率到日志</div></div>
        <button class="ios-switch" :class="{ on: muxForm.statistic }" @click="muxForm.statistic = !muxForm.statistic" aria-label="Mux 流量统计"></button>
      </div>
    </div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="muxOpen = false" aria-label="取消">取消</button>
      <button class="sr-sheet-btn primary" @click="saveMux" aria-label="保存多路复用设置">保存</button>
    </div>
  </AppSheet>
  <AppSheet v-if="urlTestOpen" @close="urlTestOpen = false">
    <div class="sr-sheet-title">URL 测试设置</div>
    <div class="group" style="margin-top:10px">
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">测试方法</div></div>
        <div class="segmented" style="width:150px">
          <button :class="{ active: urlTestForm.method === 'CONNECT' }" @click="urlTestForm.method = 'CONNECT'" aria-label="CONNECT">CONNECT</button>
          <button :class="{ active: urlTestForm.method === 'TCP' }" @click="urlTestForm.method = 'TCP'" aria-label="TCP">TCP</button>
        </div>
      </div>
      <div class="row no-icon"><div class="row-main"><div class="row-title">测试地址</div></div></div>
      <div class="row no-icon"><div class="row-main"><input class="field" v-model="urlTestForm.url" placeholder="https://www.gstatic.com/generate_204" aria-label="测试地址" /></div></div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">测试间隔</div><div class="row-sub">秒，自动测试组重新测速的周期</div></div>
        <input class="field" style="width:74px;text-align:right" type="number" min="30" v-model.number="urlTestForm.interval" aria-label="测试间隔" />
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">公差</div><div class="row-sub">ms，新节点比旧节点快超过公差才切换</div></div>
        <input class="field" style="width:74px;text-align:right" type="number" min="0" v-model.number="urlTestForm.tolerance" aria-label="公差" />
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">超时</div><div class="row-sub">秒，超过则放弃本次测试</div></div>
        <input class="field" style="width:74px;text-align:right" type="number" min="1" v-model.number="urlTestForm.timeout" aria-label="超时" />
      </div>
    </div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="urlTestOpen = false" aria-label="取消">取消</button>
      <button class="sr-sheet-btn primary" @click="saveUrlTest" aria-label="保存 URL 测试设置">保存</button>
    </div>
  </AppSheet>
  <AppSheet v-if="crashOpen" @close="crashOpen = false">
    <div class="sr-sheet-title">崩溃日志</div>
    <div class="row-sub crash-path">{{ crashPath || '暂无日志文件' }}</div>
    <pre class="crash-log">{{ crashLines.length ? crashLines.join('\n') : '暂无崩溃记录' }}</pre>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn primary" @click="crashOpen = false" aria-label="关闭崩溃日志">关闭</button>
    </div>
  </AppSheet>
  <ConfirmSheet :open="helperConfirm" title="卸载持久化助手"
    message="将移除后台助手、pf 断网保护规则与相关系统文件；下次开启 TUN 时需要重新输入一次管理员密码安装。"
    confirm-text="卸载助手" @cancel="helperConfirm = false" @confirm="uninstallHelper" />
  <ConfirmSheet :open="resetConfirm" title="重置所有设置"
    message="将恢复默认设置并重启内核，订阅与节点不会被删除。"
    confirm-text="重置" @cancel="resetConfirm = false" @confirm="resetConfirm = false; resetAll()" />
  <ConfirmSheet :open="rollbackConfirm" title="回滚到上一版本"
    message="将用安装更新前自动备份的应用替换当前版本并重启，设置与订阅不会丢失。"
    confirm-text="回滚" @cancel="rollbackConfirm = false" @confirm="doRollback" />
  <AppSheet v-if="webdavOpen" @close="webdavOpen = false">
    <div class="sr-sheet-title">WebDAV 加密备份</div>
    <div class="section-footer" style="text-align:center;margin:6px 4px 10px">备份会先在本机加密再上传；远端只保存密文，口令不会上传也不可找回。</div>
    <div class="group" style="margin-bottom:10px">
      <label class="edit-field"><span>服务器地址</span><input class="field" v-model="webdavUrl" placeholder="https://dav.example.com/imrocket" aria-label="WebDAV 服务器地址" autocomplete="off" spellcheck="false" /></label>
      <label class="edit-field"><span>用户名</span><input class="field" v-model="webdavUser" placeholder="用户名 / 应用账号" aria-label="WebDAV 用户名" autocomplete="off" spellcheck="false" /></label>
      <label class="edit-field"><span>密码</span><input class="field" type="password" v-model="webdavPass" placeholder="应用专用密码" aria-label="WebDAV 密码" autocomplete="new-password" /></label>
      <label class="edit-field"><span>备份口令（至少 6 位）</span><input class="field" type="password" v-model="webdavBackupPassword" placeholder="用于加密/解密远端备份，仅本机使用" aria-label="WebDAV 备份口令" autocomplete="new-password" /></label>
    </div>
    <div v-if="webdavMsg" class="section-footer" style="color:var(--green,#34c759);margin:0 4px 8px;text-align:center">{{ webdavMsg }}</div>
    <div v-if="webdavErr" class="section-footer" style="color:var(--red,#ff3b30);margin:0 4px 8px;text-align:center" role="alert">{{ webdavErr }}</div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" :disabled="!!webdavBusy" @click="doWebdavTest" aria-label="测试连接">{{ webdavBusy === 'test' ? '测试中…' : '测试连接' }}</button>
      <button class="sr-sheet-btn" :disabled="!!webdavBusy" @click="doWebdavUpload" aria-label="上传加密备份">{{ webdavBusy === 'upload' ? '上传中…' : '上传加密备份' }}</button>
      <button class="sr-sheet-btn primary" :disabled="!!webdavBusy" @click="doWebdavDownload" aria-label="从 WebDAV 恢复">{{ webdavBusy === 'download' ? '下载中…' : '从 WebDAV 恢复' }}</button>
    </div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" @click="webdavOpen = false" aria-label="关闭 WebDAV 设置">关闭</button>
    </div>
  </AppSheet>
  <AppSheet v-if="backupExportOpen" @close="backupExportOpen = false">
    <div class="sr-sheet-title">导出完整备份</div>
    <div class="section-footer" style="text-align:center;margin:8px 4px 4px">备份文件包含订阅链接与节点凭据，请只保存在可信位置，不要发给他人。</div>
    <div class="field-box" style="margin-top:10px">
      <div class="row-sub" style="margin-bottom:6px">备份口令（可选）</div>
      <input class="field" type="password" v-model="backupExportPassword" placeholder="留空导出明文备份；设置后加密导出" aria-label="备份口令（可选）" autocomplete="new-password" />
      <div class="section-footer" style="text-align:left;margin-top:6px">设置口令后使用 scrypt + AES-256-GCM 加密，恢复时必须输入同一口令；忘记口令无法找回。</div>
    </div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" :disabled="backupExportBusy" @click="backupExportOpen = false" aria-label="取消导出备份">取消</button>
      <button class="sr-sheet-btn primary" :disabled="backupExportBusy" @click="doExportBackup" aria-label="选择保存位置">选择保存位置</button>
    </div>
  </AppSheet>
  <AppSheet v-if="backupPasswordOpen" @close="cancelBackupPassword">
    <div class="sr-sheet-title">解锁加密备份</div>
    <div class="section-footer" style="text-align:center;margin:8px 4px 4px">该备份已加密，请输入导出时设置的备份口令。</div>
    <div class="field-box" style="margin-top:10px">
      <input class="field" type="password" v-model="backupPassword" @input="backupPasswordError = ''" @keyup.enter="submitBackupPassword" placeholder="输入备份口令" aria-label="输入备份口令" autocomplete="off" />
      <div v-if="backupPasswordError" class="section-footer" style="text-align:left;margin-top:6px" role="alert">{{ backupPasswordError }}</div>
    </div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn" :disabled="backupPasswordBusy" @click="cancelBackupPassword" aria-label="取消解锁">取消</button>
      <button class="sr-sheet-btn primary" :disabled="backupPasswordBusy" @click="submitBackupPassword" aria-label="解锁并继续">{{ backupPasswordBusy ? '解锁中…' : '解锁并继续' }}</button>
    </div>
  </AppSheet>
  <ConfirmSheet :open="backupRestoreOpen" title="导入备份恢复"
    message="将用所选备份替换当前设置、订阅与配置文件；恢复前会自动留存快照，恢复后 TUN 与 HTTPS 解密保持关闭。"
    confirm-text="覆盖并恢复" @cancel="backupRestoreOpen = false; pendingBackupPath = ''" @confirm="doImportBackup" />
</template>

<style scoped>
.ip-line { word-break: break-all; font-variant-numeric: tabular-nums; line-height: 1.4; }
.settings-fold { margin-top: 10px; }
.settings-fold-card { margin-top: 18px; }
.settings-fold-summary {
  list-style: none;
  cursor: pointer;
  user-select: none;
  display: flex;
  align-items: center;
  min-height: 44px;
  padding: 10px 16px;
  font-size: 15px;
  font-weight: 400;
  color: var(--label);
  background: var(--card);
  border: 0.5px solid var(--card-border);
  border-radius: var(--card-radius);
}
details[open] > .settings-fold-summary { margin-bottom: 8px; }
.settings-fold-summary::-webkit-details-marker { display: none; }
.settings-fold-summary::after {
  content: '›';
  margin-left: auto;
  font-size: 17px;
  line-height: 1;
  transition: transform 0.15s ease;
}
details[open] > .settings-fold-summary::after { transform: rotate(90deg); }
.settings-sub {
  margin: 14px 4px 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--secondary);
}
.settings-feed-row { padding: 2px 16px 12px; min-height: 0; }
.settings-feed-row .field-box {
  font-size: 11px;
  letter-spacing: -0.25px;
  padding: 9px 10px;
  min-height: 36px;
  border-radius: 10px !important;
  text-overflow: ellipsis;
}
.ks-warn {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 16px;
  background: var(--orange-tint);
}
.sc-error { padding: 6px 16px 0; font-size: 12px; color: var(--red); line-height: 1.45; }
/* v0.8.0 UI 走查修正：弹层内的说明文字沿用弹层 18px 内边距，不再贴边（原 .section-footer 在窄屏只留 4px） */
.sheet-foot { padding: 8px 18px 0; }
/* v0.7.0 UI 走查修正：全局 .field 是 width:100%，在 flex 行里会把左侧动作名压成 0 宽；固定输入宽度让 5 行标签可见 */
.sc-acc { width: 196px; flex: none; font-size: 14px; font-variant-numeric: tabular-nums; }
.crash-path { padding: 0 18px; word-break: break-all; font-size: 11px; }
.crash-log {
  max-height: 260px;
  overflow: auto;
  margin: 10px 18px 0;
  padding: 10px;
  border-radius: 10px;
  background: var(--fill);
  color: var(--secondary);
  font-size: 11px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
