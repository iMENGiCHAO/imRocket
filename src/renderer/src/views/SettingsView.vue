
<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, onActivated } from 'vue'
import { S, toast, toggleSysProxy, toggleTun, go, switchTab, toggleSortByPing, loadSettings, loadCore, loadProxies } from '../state'
import Icon from '../components/Icon.vue'
import ConfirmSheet from '../components/ConfirmSheet.vue'
import IosSelect from '../components/IosSelect.vue'
import logoUrl from '../assets/logo.png'
import { applyLanguage, t } from '../i18n'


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

const autoStart = ref(false)
const resetConfirm = ref(false)
// TUN 开关旁的网络接管状态（谁在接管 + 出口 IP）；只读探测，定时刷新
const tunStatus = ref<any>(null)
let tunTimer: ReturnType<typeof setInterval> | null = null
async function loadTunStatus() {
  try { tunStatus.value = await window.api.tunStatus() } catch { /* 保留下次刷新 */ }
}
async function onToggleTun() {
  await toggleTun()
  await loadTunStatus()
}
async function onToggleSysProxy() {
  if (S.settings?.tun?.enable) { toast('TUN 模式已接管系统全部流量，请先关闭 TUN 模式'); return }
  await toggleSysProxy()
}

// ---- 软件更新 ----
const appVersion = ref('')
const feedUrl = ref('')
const updateState = ref<{ status: 'idle' | 'checking' | 'found' | 'latest' | 'downloading' | 'error'; text: string; file?: string; version?: string }>({ status: 'idle', text: '' })

// ---- 关于 / 诊断 ----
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
  applyLanguage(lang)
  toast(lang === 'en' ? 'Language: English' : '界面语言：简体中文')
}
async function exportDiag() {
  try {
    const r: any = await window.api.diagExport()
    if (r?.ok) toast('诊断包已导出：' + r.path)
    else toast('导出失败：' + (r?.reason || '未知错误'), true)
  } catch (e: any) { toast('导出失败：' + (e.message || e), true) }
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
    if (!r.hasUpdate) { updateState.value = { status: 'latest', text: '已是最新版本 ' + r.current }; toast('已是最新版本'); return }
    updateState.value = { status: 'found', text: '发现新版本 ' + r.info.version, version: r.info.version }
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

async function updateCore() {
  coreState.value = { status: 'updating', text: '正在下载并替换内核…' }
  try {
    const r: any = await window.api.updateCore()
    if (!r?.ok) { coreState.value = { status: 'error', text: r?.reason || '升级失败' }; toast(r?.reason || '升级失败', true); return }
    coreVersion.value = r.version || ''
    coreState.value = { status: 'latest', text: '已升级到 ' + r.version }
    toast('内核已升级到 ' + r.version)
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

/** 智能选速：PROXY 变 url-test 自动选延迟最低节点（与「全局路由 > 简单模式」同一设置） */
async function toggleSmartPick() {
  const next = !(S.settings as any)?.simpleMode
  await patch({ simpleMode: next })
  try {
    await window.api.applySettings()
    toast(next ? '已开启智能选速：自动切换到延迟最低的节点' : '已关闭智能选速：恢复手动选择节点')
  } catch (e: any) { toast('应用失败：' + (e.message || e), true) }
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
function onMenuCheckUpdate() { void checkUpdate() }
onMounted(async () => {
  window.addEventListener('xhj-check-update', onMenuCheckUpdate)
  void loadRollbackInfo()
  try { autoStart.value = await window.api.getAutoStart() } catch { autoStart.value = false }
  void loadTunStatus()
  tunTimer = setInterval(() => { void loadTunStatus() }, 15000)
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
onActivated(() => { void loadTunStatus() })
onUnmounted(() => { if (tunTimer) { clearInterval(tunTimer); tunTimer = null }; window.removeEventListener('xhj-check-update', onMenuCheckUpdate) })

async function toggleAutoStart() {
  const next = !autoStart.value
  autoStart.value = await window.api.setAutoStart(next)
  toast(autoStart.value ? '已开启开机自启' : '已关闭开机自启')
}

async function patch(p: any) {
  try { S.settings = await window.api.setSettings(p) } catch { toast('保存失败', true) }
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

</script>

<template>
  <div class="navbar">
    <div class="nav-left"></div>
    <div class="nav-title">设置</div>
    <div class="nav-right"></div>
  </div>

  <!-- 软件更新 -->
  <div class="section">
    <div class="section-header">软件更新</div>
    <div class="group">
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">当前版本</div>
          <div class="row-sub">梦火箭 {{ appVersion || '—' }}</div></div>
        <span v-if="updateState.text" class="row-value">{{ updateState.text }}</span>
      </div>
      <div class="row">
        <div class="icon blue"><Icon name="cloud" :size="18" /></div>
        <div class="row-main"><div class="row-title">更新源</div>
          <div class="row-sub">默认使用 GitHub Releases（iMENGiCHAO/imRocket），留空即可</div></div>
      </div>
      <div class="row no-icon settings-feed-row">
        <input class="field-box" style="width:100%" v-model="feedUrl" placeholder="https://api.github.com/repos/iMENGiCHAO/imRocket/releases/latest" aria-label="更新源地址" @blur="saveFeedUrl" />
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
          <div class="row-sub">mihomo {{ coreVersion || S.core?.version || '—' }} · 独立升级</div></div>
        <button class="btn btn-sm" :disabled="coreState.status === 'checking' || coreState.status === 'updating'" @click="checkCoreUpdate" aria-label="检查内核更新">检查</button>
      </div>
      <div v-if="coreState.status === 'found'" class="row no-icon">
        <div class="row-main"><div class="row-title">发现新内核 {{ coreState.version }}</div>
          <div class="row-sub">替换失败会自动回滚到旧内核</div></div>
        <button class="btn btn-sm primary" @click="updateCore" aria-label="升级内核">升级</button>
      </div>
      <div v-if="coreState.status !== 'idle'" class="row no-icon">
        <div class="row-main"><div class="row-sub">{{ coreState.text }}</div></div>
        <button class="btn btn-sm" @click="rollbackCore" aria-label="回滚内核">回滚</button>
      </div>
      <div v-if="updateState.status === 'found'" class="row no-icon">
        <div class="row-main"><div class="row-title">发现新版本 {{ updateState.version }}</div>
          <div class="row-sub">下载完成后会提示输入 Mac 密码完成安装</div></div>
        <button class="btn btn-sm primary" @click="downloadAndInstall" aria-label="下载并安装">下载安装</button>
      </div>
      <div v-if="rollbackInfo.available" class="row">
        <div class="icon gray"><Icon name="refresh" :size="18" /></div>
        <div class="row-main"><div class="row-title">回滚到上一版本</div>
          <div class="row-sub">上一版本 {{ rollbackInfo.version || '—' }} · 安装更新前已自动备份</div></div>
        <button class="btn btn-sm" @click="rollbackConfirm = true" aria-label="回滚到上一版本">回滚</button>
      </div>
    </div>
  </div>

  <!-- 关于 / 诊断 -->
  <div class="section">
    <div class="section-header">关于</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openLicenses" aria-label="开源许可">
        <div class="icon blue"><Icon name="shield" :size="18" /></div>
        <div class="row-main"><div class="row-title">开源许可</div>
          <div class="row-sub">mihomo（GPL-3.0）与第三方组件声明</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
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

  <!-- 高级 -->
  <div class="section">
    <div class="section-header">高级</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="setDelayMethod(delayMethod === 'CONNECT' ? 'TCP' : 'CONNECT')" aria-label="延迟测试方法">
        <div class="icon blue"><Icon name="gauge" :size="18" /></div>
        <div class="row-main"><div class="row-title">延迟测试方法</div></div>
        <span class="row-value">{{ delayMethod }}<Icon name="chevron-right" :size="12" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openUrlTest" aria-label="URL 测试设置">
        <div class="icon blue"><Icon name="clock" :size="18" /></div>
        <div class="row-main"><div class="row-title">URL 测试设置</div>
          <div class="row-sub">间隔 {{ S.settings?.delayTestInterval || 300 }}s · 公差 {{ S.settings?.delayTestTolerance ?? 50 }}ms · 超时 {{ S.settings?.delayTestTimeout || 5 }}s</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">内核状态</div>
          <div class="row-sub">{{ S.core?.running ? '运行中 · PID ' + S.core?.pid : '未运行' }}</div></div>
        <span class="pill" :class="S.core?.running ? 'fast' : 'slow'">{{ S.core?.running ? '正常' : '停止' }}</span>
      </div>
    </div>
  </div>

  <!-- 代理 -->
  <div class="section">
    <div class="section-header">代理</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="bolt" :size="18" /></div>
        <div class="row-main"><div class="row-title">智能选速</div>
          <div class="row-sub">自动测速并切到延迟最低的可用节点，慢节点自动让位</div></div>
        <button class="ios-switch" :class="{ on: !!S.settings?.simpleMode }" @click="toggleSmartPick" aria-label="智能选速开关"></button>
      </div>
      <div class="row">
        <div class="icon blue"><Icon name="wifi" :size="18" /></div>
        <div class="row-main"><div class="row-title">系统代理</div>
          <div class="row-sub">127.0.0.1:{{ S.settings?.mixedPort }} · 自动模式随应用启动接管、退出还原<template v-if="S.settings?.tun?.enable"> · TUN 模式接管全局，自动停用系统代理</template></div></div>
        <button class="ios-switch" :class="{ on: S.settings?.sysProxyOn && !S.settings?.tun?.enable }" :style="S.settings?.tun?.enable ? 'opacity:.45' : ''" @click="onToggleSysProxy" aria-label="系统代理开关"></button>
      </div>
      <div class="row">
        <div class="icon blue"><Icon name="shield" :size="18" /></div>
        <div class="row-main"><div class="row-title">TUN 模式</div>
          <div class="row-sub">接管所有流量，需管理员授权</div>
          <div class="row-sub" :style="tunStatus?.foreignTun ? 'color:var(--red)' : ''" aria-label="网络接管状态">{{ tunStatus ? tunStatus.summary : '正在检测网络接管状态…' }}</div>
          <div class="row-sub" v-if="S.tunBusy" aria-label="TUN 切换中">正在切换 TUN，请在系统弹出的管理员授权窗口中输入密码…</div>
          <div class="row-sub" v-if="tunStatus" aria-label="当前出口 IP">{{ tunStatus.exitIp ? '出口 IP：' + tunStatus.exitIp : '出口 IP：暂不可用' }}</div>
        </div>
        <button class="ios-switch" :class="{ on: S.settings?.tun?.enable, busy: S.tunBusy }" :disabled="S.tunBusy" :aria-busy="S.tunBusy ? 'true' : 'false'" @click="onToggleTun" aria-label="TUN 模式开关"></button>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">允许局域网连接</div></div>
        <button class="ios-switch" :class="{ on: S.settings?.allowLan }" @click="patch({ allowLan: !S.settings.allowLan }).then(apply)" aria-label="允许局域网连接"></button>
      </div>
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
    </div>
  </div>

  <!-- 检测代理 -->
  <div class="section">
    <div class="section-header">检测代理</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="runDetect" aria-label="检测代理">
        <div class="icon blue"><Icon name="shield" :size="18" /></div>
        <div class="row-main"><div class="row-title">检测代理状态</div><div class="row-sub">内核 / 控制器 / 混合端口 / HTTP 代理 / DNS / 系统代理</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <!-- 代理共享 -->
  <div class="section">
    <div class="section-header">代理共享</div>
    <div class="group">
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
  </div>

  <!-- 隧道 -->
  <div class="section">
    <div class="section-header">隧道</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="bolt" :size="18" /></div>
        <div class="row-main"><div class="row-title">开机自启</div></div>
        <button class="ios-switch" :class="{ on: autoStart }" @click="toggleAutoStart" aria-label="开机自启"></button>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openConfigDir()" aria-label="配置文件">
        <div class="icon blue"><Icon name="doc" :size="18" /></div>
        <div class="row-main"><div class="row-title">配置文件</div>
          <div class="row-sub">config.yaml</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <!-- 订阅 -->
  <div class="section">
    <div class="section-header">订阅</div>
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
      <div class="row">
        <div class="icon blue"><Icon name="link" :size="18" /></div>
        <div class="row-main"><div class="row-title">根据 Ping 排序</div>
          <div class="row-sub">开启后节点按延迟从低到高排列，超时排最后，重启后保持</div></div>
        <button class="ios-switch" :class="{ on: !!S.settings?.sortByPing }" @click="toggleSortByPing" aria-label="根据 Ping 排序"></button>
      </div>
    </div>
  </div>

  <!-- 更新 -->
  <div class="section">
    <div class="section-header">更新</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openConfigDir()" aria-label="配置">
        <div class="icon blue"><Icon name="doc-text" :size="18" /></div>
        <div class="row-main"><div class="row-title">配置</div>
          <div class="row-sub">打开本地 config.yaml</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <!-- 通知 -->
  <div class="section">
    <div class="section-header">通知</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="bell" :size="18" /></div>
        <div class="row-main"><div class="row-title">状态通知</div>
          <div class="row-sub">模式切换、系统代理开关、内核异常退出时提醒</div></div>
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

  <!-- 其它 -->
  <div class="section">
    <div class="section-header">其它</div>
    <div class="group">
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
    </div>
  </div>

  <!-- 外观与语言 -->
  <div class="section">
    <div class="section-header">外观与语言</div>
    <div class="group">
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">界面语言</div>
          <div class="row-sub">English UI covers navigation, search &amp; settings first</div></div>
        <IosSelect :model-value="(S.settings as any)?.lang || 'zh'" label="界面语言" inline @update:model-value="setLanguage">
          <option value="zh">简体中文</option>
          <option value="en">English</option>
        </IosSelect>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">宽屏布局</div>
          <div class="row-sub">窗口放宽到 960，适合大屏整理节点与规则</div></div>
        <button class="ios-switch" :class="{ on: !!(S.settings as any)?.wideLayout }" @click="toggleWideLayout" aria-label="宽屏布局开关"></button>
      </div>
    </div>
  </div>

  <!-- 重置 -->
  <div class="section">
    <div class="section-header">重置</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="resetConfirm = true" aria-label="重置">
        <div class="icon blue"><Icon name="refresh" :size="18" /></div>
        <div class="row-main"><div class="row-title">重置</div>
          <div class="row-sub">恢复默认设置并重启内核</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <!-- 关于 -->
  <div class="section">
    <div class="section-header">关于</div>
    <div class="group">
      <div class="row no-icon">
        <img :src="logoUrl" alt="梦火箭 Logo" class="sr-logo-img" />
        <div class="row-main"><div class="row-title">梦火箭</div>
          <div class="row-sub">mihomo {{ S.core?.version || '' }} · macOS 桌面代理客户端</div></div>
        <span class="pill" :class="S.core?.running ? 'fast' : 'slow'">{{ S.core?.running ? '运行中' : '已停止' }}</span>
      </div>
    </div>
  </div>

  <div class="section" style="padding-bottom:30px">
    <button class="btn primary" style="width:100%" @click="apply" aria-label="保存并应用设置">保存并应用设置</button>
  </div>
  <div v-if="detectOpen" class="sr-sheet-mask" @click="detectOpen = false">
    <div class="sr-sheet" @click.stop>
      <div class="sr-sheet-title">检测代理</div>
      <div v-if="detectBusy" class="section-footer" style="margin:14px 0">正在检测…</div>
      <template v-else-if="detectRes">
        <div class="group" style="margin-top:10px">
          <div class="row no-icon"><div class="row-main"><div class="row-title">总体结果</div><div class="row-sub">{{ detectRes.summary }}</div></div></div>
          <div class="row no-icon"><div class="row-main"><div class="row-title">内核</div><div class="row-sub">{{ detectRes.coreRunning ? '运行中' : '未运行' }}</div></div></div>
          <div class="row no-icon"><div class="row-main"><div class="row-title">控制器 127.0.0.1:9090</div><div class="row-sub">{{ detectRes.controller?.ok ? '可达' : '不可达' }} · {{ detectRes.controller?.ms }}ms</div></div></div>
          <div class="row no-icon"><div class="row-main"><div class="row-title">混合端口 {{ detectRes.mixedPort?.port }}</div><div class="row-sub">{{ detectRes.mixedPort?.ok ? '可达' : '不可达' }} · {{ detectRes.mixedPort?.ms }}ms</div></div></div>
          <div class="row no-icon"><div class="row-main"><div class="row-title">代理请求</div><div class="row-sub">{{ detectRes.proxy?.ok ? ('HTTP ' + detectRes.proxy.status) : ('失败：' + (detectRes.proxy?.error || '')) }} · {{ detectRes.proxy?.ms }}ms</div></div></div>
          <div class="row no-icon"><div class="row-main"><div class="row-title">DNS 解析 {{ detectRes.dns?.host }}</div><div class="row-sub">{{ detectRes.dns?.ok ? detectRes.dns.ip : ('失败：' + (detectRes.dns?.error || '')) }} · {{ detectRes.dns?.ms }}ms</div></div></div>
          <div class="row no-icon"><div class="row-main"><div class="row-title">系统代理</div><div class="row-sub">{{ detectRes.systemProxy?.on ? ('开启，端口 ' + detectRes.systemProxy.port) : '未开启' }}</div></div></div>
        </div>
      </template>
      <div class="sr-sheet-btns">
        <button class="sr-sheet-btn primary" @click="detectOpen = false" aria-label="关闭检测代理">关闭</button>
      </div>
    </div>
  </div>



  <!-- URL 测试设置（手册 §365） -->
  <div v-if="urlTestOpen" class="sr-sheet-mask" @click="urlTestOpen = false">
    <div class="sr-sheet" @click.stop>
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
    </div>
  </div>
  <div v-if="crashOpen" class="sr-sheet-mask" @click="crashOpen = false">
    <div class="sr-sheet" @click.stop>
      <div class="sr-sheet-title">崩溃日志</div>
      <div class="row-sub crash-path">{{ crashPath || '暂无日志文件' }}</div>
      <pre class="crash-log">{{ crashLines.length ? crashLines.join('\n') : '暂无崩溃记录' }}</pre>
      <div class="sr-sheet-btns">
        <button class="sr-sheet-btn primary" @click="crashOpen = false" aria-label="关闭崩溃日志">关闭</button>
      </div>
    </div>
  </div>
  <ConfirmSheet :open="resetConfirm" title="重置所有设置"
    message="将恢复默认设置并重启内核，订阅与节点不会被删除。"
    confirm-text="重置" @cancel="resetConfirm = false" @confirm="resetConfirm = false; resetAll()" />
  <ConfirmSheet :open="rollbackConfirm" title="回滚到上一版本"
    message="将用安装更新前自动备份的应用替换当前版本并重启，设置与订阅不会丢失。"
    confirm-text="回滚" @cancel="rollbackConfirm = false" @confirm="doRollback" />
</template>

<style scoped>
.settings-feed-row { padding: 2px 16px 12px; min-height: 0; }
.settings-feed-row .field-box {
  font-size: 11px;
  letter-spacing: -0.25px;
  padding: 9px 10px;
  min-height: 36px;
  border-radius: 10px !important;
  text-overflow: ellipsis;
}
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
