<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import Icon from '../components/Icon.vue'
import NavBar from '../components/NavBar.vue'
import { currentLang } from '../i18n'
import { toast } from '../state'

const info = ref<any>(null)
const busy = ref(false)
const testing = ref(false)
const testResult = ref<any>(null)
const client = ref('claude')
const remote = ref<any>(null)
const remoteBusy = ref(false)
const remotePort = ref<number>(47821)

const isEn = computed(() => currentLang.value === 'en')
function pick(v: any): string {
  if (!v) return ''
  if (typeof v === 'string') return v
  return isEn.value ? (v.en || v.zh || '') : (v.zh || v.en || '')
}

const tools = computed<any[]>(() => (info.value && info.value.tools) || [])
const resources = computed<any[]>(() => (info.value && info.value.resources) || [])
const prompts = computed<any[]>(() => (info.value && info.value.prompts) || [])
const clients = computed<any[]>(() => (info.value && info.value.clients) || [])
const activeClient = computed<any>(() => clients.value.find((c: any) => c.id === client.value) || { id: 'generic', name: 'MCP', configPathHint: '', note: null })
const configJson = computed(() => (info.value && info.value.configJson) || '')
const cliCommand = computed(() => (info.value && info.value.cliCommand) || '')
const reachable = computed(() => testResult.value ? !!testResult.value.ok : !!(info.value && info.value.socketExists))
const guard = computed<any>(() => (info.value && info.value.guard) || null)
const guardChecked = computed(() => {
  const t = guard.value && Number(guard.value.lastCheckAt)
  if (!t) return '尚未巡检'
  try { return new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) } catch { return '—' }
})
const guardActionLabel = computed(() => {
  const a = String((guard.value && guard.value.lastAction) || 'idle')
  if (a === 'idle' || a === 'stopped') return '静默待命'
  if (a.startsWith('restart-core')) return '已重启内核'
  if (a.startsWith('auto-pick-') || a.startsWith('switch-to-')) return '已自动切换节点'
  if (a.startsWith('restore-proxy')) return '已还原网络，避免断网'
  if (a.startsWith('hold-kill-switch')) return '断网保护保持阻断'
  if (a.startsWith('node-probe-failed')) return '节点探测失败，观察中'
  if (a === 'busy-skip') return '切换中，跳过巡检'
  return a
})
const testLabel = computed(() => {
  if (testing.value) return '控制通道探测中…'
  if (!testResult.value) return '尚未检测'
  return testResult.value.ok ? '控制通道正常' : '控制通道未连接'
})

async function load() {
  if (busy.value) return
  busy.value = true
  try {
    info.value = await window.api.agentInfo()
  } catch {
    toast('读取智能体配置失败', true)
  } finally {
    busy.value = false
  }
}

async function loadRemote() {
  try {
    const r = await window.api.remoteLinkInfo()
    remote.value = r
    if (r && r.port) remotePort.value = r.port
  } catch { /* ignore */ }
}

async function toggleRemote() {
  if (remoteBusy.value) return
  remoteBusy.value = true
  try {
    const want = !(remote.value && remote.value.running)
    const r = await window.api.remoteLinkSet({ enabled: want })
    remote.value = r
    if (r && r.port) remotePort.value = r.port
    if (r && r.ok === false) toast(r.message || 'iPhone 伴侣启动失败', true)
    else toast(want ? 'iPhone 伴侣已开启' : 'iPhone 伴侣已关闭')
  } catch {
    toast('操作失败', true)
  } finally { remoteBusy.value = false }
}

async function applyRemotePort() {
  if (remoteBusy.value) return
  const port = Number(remotePort.value)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) { toast('端口范围应为 1024–65535', true); return }
  remoteBusy.value = true
  try {
    const r = await window.api.remoteLinkSet({ port })
    remote.value = r
    if (r && r.ok === false) toast(r.message || '端口设置失败', true)
    else toast('端口已更新')
  } catch { toast('端口设置失败', true) } finally { remoteBusy.value = false }
}

async function rotateRemoteToken() {
  if (remoteBusy.value) return
  remoteBusy.value = true
  try {
    const r = await window.api.remoteLinkRotate()
    remote.value = r
    if (r && r.ok === false) toast(r.message || '重置失败', true)
    else toast('配对令牌已重置，请在 iPhone 上重新扫码')
  } catch { toast('重置失败', true) } finally { remoteBusy.value = false }
}

async function copyPairUrl() {
  const url = String((remote.value && remote.value.pairUrl) || '')
  if (!url) return
  try {
    const r = await window.api.remoteLinkCopy(url)
    if (r && r.ok) toast('配对链接已复制')
  } catch { toast('复制失败', true) }
}

function shortFp(fp: string): string {
  const s = String(fp || '')
  return s.length > 26 ? s.slice(0, 14) + '…' + s.slice(-8) : s
}

async function runTest() {
  if (testing.value) return
  testing.value = true
  try {
    testResult.value = await window.api.agentTest()
    if (testResult.value && testResult.value.ok) toast('控制通道正常')
    else toast('控制通道未连接', true)
  } catch {
    testResult.value = { ok: false, latencyMs: 0, error: 'probe-failed' }
    toast('控制通道未连接', true)
  } finally {
    testing.value = false
  }
}

async function copy(kind: string, text?: string) {
  try {
    const r = await window.api.agentCopy(kind, text)
    if (r && r.ok) {
      if (kind === 'config') toast('MCP 配置已复制')
      else if (kind === 'cli') toast('启动命令已复制')
      else toast('提示词已复制')
    } else {
      toast('复制失败', true)
    }
  } catch {
    toast('复制失败', true)
  }
}

function copyPrompt(p: any) { void copy('prompt', pick(p && p.text)) }
function refresh() { testResult.value = null; void load(); void loadRemote(); void runTest() }
function openConfigDir() { void window.api.openConfig() }

onMounted(() => { void load(); void loadRemote(); void runTest() })
</script>

<template>
  <NavBar title="AI 智能体">
    <template #right>
      <span class="av-refresh" :class="{ spin: busy || testing }" @click="refresh" role="button" tabindex="0" v-kb aria-label="刷新智能体配置">
        <Icon name="refresh" :size="18" />
      </span>
    </template>
  </NavBar>

  <div class="section">
    <div class="av-hero">
      <div class="av-hero-top">
        <div class="av-orb"><Icon name="rocket" :size="26" /></div>
        <div class="av-hero-copy">
          <div class="av-hero-title">iMrocket MCP 入口</div>
          <div class="av-hero-sub" title="本地 stdio · Unix Socket 0600 · 零 TCP 端口">本地 stdio · Unix Socket 0600 · 零 TCP 端口</div>
        </div>
        <span class="av-pill" :class="{ ok: reachable, bad: !reachable }"><i aria-hidden="true"></i>{{ reachable ? '已运行' : '未运行' }}</span>
      </div>
      <div class="av-stats">
        <div class="av-stat"><b>{{ tools.length }}</b><span>工具</span></div>
        <div class="av-stat"><b>{{ resources.length }}</b><span>资源</span></div>
        <div class="av-stat"><b>{{ prompts.length }}</b><span>提示词</span></div>
        <div class="av-stat"><b>{{ testResult && testResult.ok ? testResult.latencyMs + 'ms' : (reachable ? '就绪' : '—') }}</b><span>控制通道</span></div>
      </div>
      <div class="av-hero-actions">
        <button type="button" class="av-btn primary" @click="copy('config')" aria-label="复制 MCP 配置"><Icon name="doc" :size="16" />复制 MCP 配置</button>
        <button type="button" class="av-btn" :disabled="testing" @click="runTest" :aria-label="testing ? '检测中…' : '测试通道'"><Icon name="bolt" :size="16" />{{ testing ? '检测中…' : '测试通道' }}</button>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">能解决什么问题</div>
    <div class="av-use-list">
      <div class="av-use-card">
        <div class="av-use-icon"><Icon name="shield" :size="18" /></div>
        <div class="av-use-main">
          <div class="av-use-title">连不上 / 网页打不开</div>
          <div class="av-use-desc">先诊断内核、系统代理、TUN 与节点状态，指出阻塞原因，并按建议直接修复。</div>
        </div>
      </div>
      <div class="av-use-card">
        <div class="av-use-icon"><Icon name="bolt" :size="18" /></div>
        <div class="av-use-main">
          <div class="av-use-title">不知道选哪个节点</div>
          <div class="av-use-desc">实测全部节点延迟，自动切到最低延迟节点，并返回节点名与毫秒数。</div>
        </div>
      </div>
      <div class="av-use-card">
        <div class="av-use-icon"><Icon name="swap" :size="18" /></div>
        <div class="av-use-main">
          <div class="av-use-title">一句话查状态 / 换地区</div>
          <div class="av-use-desc">读取当前连接、节点与出口 IP，或按地区切换节点，不用翻设置页。</div>
        </div>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-header av-section-head"><span>自愈守护</span><span class="av-count" :class="{ on: guard && guard.running }" data-no-i18n>{{ guard && guard.running ? 'ON' : 'OFF' }}</span></div>
    <div class="group av-guard-card">
      <div class="av-guard-grid">
        <div class="av-guard-stat"><b data-no-i18n>{{ guard ? guard.ticks : 0 }}</b><span>巡检次数</span></div>
        <div class="av-guard-stat"><b data-no-i18n>{{ guard ? guard.nodeSwitches : 0 }}</b><span>自动切节点</span></div>
        <div class="av-guard-stat"><b data-no-i18n>{{ guard ? guard.coreRestarts : 0 }}</b><span>拉回内核</span></div>
        <div class="av-guard-stat"><b data-no-i18n>{{ guard ? guard.proxyRestores : 0 }}</b><span>还原网络</span></div>
      </div>
      <div class="av-guard-foot">
        <span class="av-guard-dot" :class="{ live: guard && guard.running }" aria-hidden="true"></span>
        <span>{{ guardActionLabel }}</span>
        <span class="av-footer-dot">·</span>
        <span>最近巡检</span><span data-no-i18n>{{ guardChecked }}</span>
      </div>
      <div class="av-guard-note">后台每 30 秒检查内核与当前节点：内核崩溃自动拉起、节点连续超时自动切最快节点、全部不可用时还原网络或退出 TUN，避免整机断网。</div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">接入 MCP 客户端</div>
    <div class="av-segment" role="tablist" aria-label="MCP 客户端类型">
      <button v-for="c in clients" :key="c.id" type="button" role="tab" :aria-selected="client === c.id" class="av-seg" :class="{ on: client === c.id }" @click="client = c.id" :aria-label="c.name">{{ c.name }}</button>
    </div>
    <div class="group av-config-card">
      <div class="av-config-head">
        <div class="av-config-meta">
          <div class="av-config-title">{{ activeClient.name }}</div>
          <div class="av-config-path" data-no-i18n :title="activeClient.configPathHint">{{ activeClient.configPathHint }}</div>
        </div>
        <button type="button" class="av-mini-btn" @click="copy('config')" aria-label="复制 JSON">复制 JSON</button>
      </div>
      <pre class="av-code" data-no-i18n>{{ configJson }}</pre>
      <div class="av-cli">
        <div class="av-cli-label">启动命令</div>
        <div class="av-cli-row">
          <code class="av-cli-code" data-no-i18n>{{ cliCommand }}</code>
          <button type="button" class="av-mini-btn" @click="copy('cli')" aria-label="复制命令">复制命令</button>
        </div>
      </div>
      <div class="av-config-note">{{ pick(activeClient.note) }}</div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">快捷指令</div>
    <div class="group">
      <div v-for="p in prompts" :key="p.id" class="row clickable av-prompt-row" role="button" tabindex="0" v-kb @click="copyPrompt(p)" @keydown.enter="copyPrompt(p)" :aria-label="pick(p.title)">
        <div class="icon blue"><Icon :name="p.icon || 'bolt'" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">{{ pick(p.title) }}</div>
          <div class="row-sub av-clamp">{{ pick(p.text) }}</div>
        </div>
        <span class="av-copy-hint">复制</span>
      </div>
    </div>
    <div class="section-footer">点击复制提示词，贴进已接入 iMrocket MCP 的 AI 客户端，即可让智能体查询状态、切换节点或做网络诊断。</div>
  </div>

  <div class="section">
    <div class="section-header av-section-head"><span>能力清单</span><span class="av-count">{{ tools.length }}</span></div>
    <div class="group">
      <div v-for="t in tools" :key="t.name" class="row av-tool-row">
        <div class="icon" :class="t.category === 'control' ? 'av-icon-control' : 'blue'"><Icon :name="t.icon || 'cube'" :size="18" /></div>
        <div class="row-main">
          <div class="row-title av-tool-title"><span>{{ pick(t.title) }}</span><span class="av-tool-name" data-no-i18n>{{ t.name }}</span></div>
          <div class="row-sub">{{ pick(t.description) }}</div>
        </div>
        <span class="av-tag" :class="t.category">{{ t.category === 'control' ? '控制' : '只读' }}</span>
      </div>
    </div>
    <div class="group av-res-group">
      <div class="av-res-title">MCP 资源与提示词</div>
      <div class="av-chips">
        <span v-for="r in resources" :key="r.uri" class="av-chip" :title="r.uri"><Icon name="link" :size="13" />{{ pick(r.name) }}</span>
        <span v-for="p in prompts" :key="p.id" class="av-chip"><Icon name="bolt" :size="13" />{{ pick(p.title) }}</span>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-header av-section-head"><span>iPhone 伴侣</span><span class="av-count" :class="{ on: remote && remote.running }" data-no-i18n>{{ remote && remote.running ? 'ON' : 'OFF' }}</span></div>
    <div class="group av-link-card">
      <div class="av-link-head">
        <div class="icon blue"><Icon name="wifi" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">iMrocket Link</div>
          <div class="row-sub">同一 Wi-Fi 下用 iPhone 查看状态、开关连接、换节点、做节点体检与一键自愈。</div>
        </div>
        <button type="button" class="av-switch" :class="{ on: remote && remote.running }" :disabled="remoteBusy" role="switch" :aria-checked="!!(remote && remote.running)" aria-label="开启或关闭 iPhone 伴侣" @click="toggleRemote"><span></span></button>
      </div>
      <div v-if="remote && remote.running" class="av-link-pair">
        <!-- eslint-disable-next-line vue/no-v-html -- SVG 由本地 qrcode-generator 生成，仅含静态 path 矩形，无外部输入 -->
        <div class="av-qr" aria-label="iPhone 配对二维码" v-html="remote.qrSvg"></div>
        <div class="av-link-meta">
          <div class="av-link-label">配对地址</div>
          <div class="av-link-url" data-no-i18n :title="(remote.urls && remote.urls[0]) || ''">{{ (remote.urls && remote.urls[0]) || '' }}</div>
          <div class="av-link-label">证书指纹</div>
          <div class="av-link-fp" data-no-i18n :title="remote.fingerprint">{{ shortFp(remote.fingerprint) }}</div>
          <div class="av-link-actions">
            <button type="button" class="av-mini-btn" @click="copyPairUrl" aria-label="复制配对链接">复制配对链接</button>
            <button type="button" class="av-mini-btn" :disabled="remoteBusy" @click="rotateRemoteToken" aria-label="重置配对令牌">重置令牌</button>
          </div>
        </div>
      </div>
      <div v-if="remote && remote.running && remote.message" class="av-link-warn">{{ remote.message }}</div>
      <div class="av-link-port">
        <span>HTTPS 端口</span>
        <input v-model.number="remotePort" type="number" min="1024" max="65535" inputmode="numeric" aria-label="HTTPS 端口" data-no-i18n />
        <button type="button" class="av-mini-btn" :disabled="remoteBusy" @click="applyRemotePort" aria-label="应用端口">应用</button>
      </div>
      <div class="av-guard-note">仅监听私有网段的局域网 IPv4，自签名证书 + 证书指纹固定 + 32 字节配对令牌；原生 iOS 端使用 iMrocket Link（需 Xcode / GitHub Actions 构建）。</div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">安全边界</div>
    <div class="group">
      <div class="row">
        <div class="icon green"><Icon name="shield" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">仅本机 Unix Socket</div>
          <div class="row-sub">MCP 控制通道只监听权限为 0600 的 imrocket-control.sock，不开放 TCP；只有手动开启 iPhone 伴侣后才会开放需要令牌与指纹校验的局域网 HTTPS。</div>
        </div>
      </div>
      <div class="row">
        <div class="icon blue"><Icon name="list" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">固定工具白名单</div>
          <div class="row-sub">智能体只能调用上表列出的固定工具，无法执行任意 Shell 命令，也读不到订阅链接与节点密码。</div>
        </div>
      </div>
      <div class="row clickable" role="button" tabindex="0" v-kb @click="openConfigDir" @keydown.enter="openConfigDir" aria-label="打开配置目录">
        <div class="icon blue"><Icon name="folder" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">打开配置目录</div>
          <div class="row-sub">Socket 与配置文件位于本机用户数据目录。</div>
        </div>
        <span class="chev"><Icon name="chevron-right" :size="16" /></span>
      </div>
    </div>
    <div class="section-footer av-footer">
      <span>{{ testLabel }}</span>
      <span class="av-footer-dot">·</span>
      <span>版本</span><span data-no-i18n>v{{ (info && info.version) || '—' }}</span>
      <span class="av-footer-dot">·</span>
      <span>{{ info && info.launcherExists ? '启动器已就位' : '启动器缺失' }}</span>
    </div>
  </div>
</template>

<style scoped>
.av-use-list { display: flex; flex-direction: column; gap: 8px; }
.av-use-card {
  display: flex; align-items: flex-start; gap: 11px;
  padding: 12px 14px; border-radius: 16px;
  background: var(--card);
  border: 0.5px solid var(--card-border);
}
.av-use-icon {
  width: 30px; height: 30px; border-radius: 9px; flex: none;
  display: flex; align-items: center; justify-content: center;
  color: #fff; background: var(--blue);
}
.av-use-card:nth-child(1) .av-use-icon { background: var(--green); }
.av-use-card:nth-child(2) .av-use-icon { background: var(--blue); }
.av-use-main { flex: 1; min-width: 0; }
.av-use-title { font-size: 14.5px; font-weight: 650; letter-spacing: -0.01em; color: var(--label); }
.av-use-desc { margin-top: 2px; font-size: 12.5px; line-height: 1.42; color: var(--secondary); }
.av-refresh {
  display: flex; align-items: center; justify-content: center;
  width: 44px; height: 44px; border-radius: 22px;
  color: var(--on-blue); cursor: pointer;
  transition: background .18s ease, transform .18s ease;
}
.av-refresh:hover { background: color-mix(in srgb, var(--on-blue) 16%, transparent); }
.av-refresh:active { transform: scale(.9); }
.av-refresh.spin svg { animation: av-spin .9s linear infinite; }
@keyframes av-spin { to { transform: rotate(360deg); } }

.av-hero {
  position: relative;
  padding: 18px 18px 16px;
  border-radius: 22px;
  border: 0.5px solid var(--lg-line-outer);
  background:
    radial-gradient(120% 150% at 0% 0%, color-mix(in srgb, var(--blue) 16%, transparent) 0%, transparent 52%),
    radial-gradient(110% 140% at 100% 0%, color-mix(in srgb, var(--blue) 14%, transparent) 0%, transparent 55%),
    var(--lg-surface-strong);
  -webkit-backdrop-filter: var(--lg-blur-strong);
  backdrop-filter: var(--lg-blur-strong);
  box-shadow: var(--lg-shadow-md), inset 0 0.5px 0 var(--lg-line);
  overflow: hidden;
}
.av-hero::after {
  content: ''; position: absolute; inset: 0; pointer-events: none;
  background: linear-gradient(180deg, var(--lg-sheen-top), transparent 34%, transparent 70%, var(--lg-sheen-bottom));
  opacity: .55;
}
.av-hero-top { position: relative; z-index: 1; display: flex; align-items: center; gap: 12px; }
.av-orb {
  width: 46px; height: 46px; border-radius: 15px; flex: none;
  display: flex; align-items: center; justify-content: center;
  color: #fff;
  background: linear-gradient(145deg, color-mix(in srgb, var(--blue) 85%, #fff 15%), var(--blue));
  box-shadow: 0 8px 20px color-mix(in srgb, var(--blue) 32%, transparent), inset 0 1px 0 rgba(255,255,255,.42);
}
.av-hero-copy { flex: 1; min-width: 0; }
.av-hero-title { font-size: 16px; font-weight: 700; letter-spacing: -0.02em; color: var(--label); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.av-hero-sub { margin-top: 3px; font-size: 12px; color: var(--secondary); letter-spacing: .01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.av-pill {
  display: inline-flex; align-items: center; gap: 5px; flex: none;
  height: 26px; padding: 0 10px; border-radius: 13px;
  font-size: 12px; font-weight: 600; white-space: nowrap;
  color: var(--secondary);
  background: color-mix(in srgb, var(--label) 7%, transparent);
  border: 0.5px solid color-mix(in srgb, var(--label) 12%, transparent);
}
.av-pill i { width: 6px; height: 6px; border-radius: 50%; background: var(--secondary); }
.av-pill.ok { color: var(--green); background: var(--green-tint); border-color: color-mix(in srgb, var(--green) 24%, transparent); }
.av-pill.ok i { background: var(--green); box-shadow: 0 0 0 3px color-mix(in srgb, var(--green) 18%, transparent); }
.av-pill.bad { color: var(--mid-text); background: var(--orange-tint); border-color: color-mix(in srgb, var(--orange) 26%, transparent); }
.av-pill.bad i { background: var(--orange); }
.av-stats {
  position: relative; z-index: 1;
  display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px; margin-top: 16px;
}
.av-stat {
  display: flex; flex-direction: column; align-items: flex-start; gap: 2px;
  padding: 9px 10px; border-radius: 13px;
  background: color-mix(in srgb, var(--card) 62%, transparent);
  border: 0.5px solid color-mix(in srgb, var(--label) 8%, transparent);
}
.av-stat b { font-size: 16px; font-weight: 700; letter-spacing: -0.02em; color: var(--label); font-variant-numeric: tabular-nums; }
.av-stat span { font-size: 11px; color: var(--secondary); }
.av-hero-actions { position: relative; z-index: 1; display: flex; gap: 10px; margin-top: 14px; }
.av-btn {
  flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  height: 38px; padding: 0 14px; border-radius: 13px;
  border: 0.5px solid color-mix(in srgb, var(--label) 12%, transparent);
  background: color-mix(in srgb, var(--card) 78%, transparent);
  color: var(--label); font-size: 14px; font-weight: 600; cursor: pointer;
  transition: transform .18s cubic-bezier(.28,0,.22,1), background .18s ease, opacity .18s ease;
}
.av-btn:hover { background: var(--lg-surface-hover); }
.av-btn:active { transform: scale(.97); }
.av-btn.primary { color: #fff; border-color: transparent; background: var(--blue); box-shadow: 0 8px 18px color-mix(in srgb, var(--blue) 30%, transparent); }
.av-btn.primary:hover { background: color-mix(in srgb, var(--blue) 88%, #fff 12%); }
.av-btn:disabled { opacity: .6; cursor: default; }
.av-btn:focus-visible, .av-seg:focus-visible, .av-mini-btn:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }

.av-segment {
  display: flex; gap: 3px; padding: 3px; margin-bottom: 10px;
  border-radius: 13px; background: color-mix(in srgb, var(--label) 7%, transparent);
}
.av-seg {
  position: relative; flex: 1; height: 36px; border: 0; border-radius: 10px;
  background: transparent; color: var(--secondary);
  font-size: 13px; font-weight: 600; cursor: pointer;
  transition: background .2s ease, color .2s ease, box-shadow .2s ease;
}
.av-seg::after { content: ''; position: absolute; inset: -4px 0; }
.av-seg.on {
  color: var(--label); background: var(--card);
  box-shadow: 0 1px 4px rgba(0,0,0,.12), 0 0 0 0.5px color-mix(in srgb, var(--label) 8%, transparent);
}
.av-config-card { padding: 14px; }
.av-config-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.av-config-meta { min-width: 0; }
.av-config-title { font-size: 15px; font-weight: 650; color: var(--label); }
.av-config-path { margin-top: 2px; font-size: 12px; color: var(--secondary); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.av-mini-btn {
  position: relative;
  flex: none; height: 30px; padding: 0 12px; border-radius: 15px;
  border: 0.5px solid color-mix(in srgb, var(--blue) 24%, transparent);
  background: color-mix(in srgb, var(--blue) 12%, transparent);
  color: var(--blue); font-size: 12px; font-weight: 650; cursor: pointer;
  transition: background .18s ease, transform .18s ease;
}
.av-mini-btn::after { content: ''; position: absolute; inset: -7px -6px; border-radius: 18px; }
.av-mini-btn:hover { background: color-mix(in srgb, var(--blue) 20%, transparent); }
.av-mini-btn:active { transform: scale(.95); }
.av-code {
  margin: 12px 0 0; padding: 12px 13px; border-radius: 13px;
  background: color-mix(in srgb, var(--label) 5%, transparent);
  border: 0.5px solid color-mix(in srgb, var(--label) 8%, transparent);
  color: var(--label); font-size: 12px; line-height: 1.5;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow-x: auto; white-space: pre; user-select: text; -webkit-user-select: text;
}
.av-cli { margin-top: 12px; padding-top: 12px; border-top: 0.5px solid var(--sep); }
.av-cli-label { font-size: 12px; color: var(--secondary); margin-bottom: 6px; }
.av-cli-row { display: flex; align-items: center; gap: 8px; }
.av-cli-code {
  flex: 1; min-width: 0; padding: 8px 10px; border-radius: 10px;
  background: color-mix(in srgb, var(--label) 5%, transparent);
  color: var(--label); font-size: 11.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  user-select: text; -webkit-user-select: text;
}
.av-config-note { margin-top: 10px; font-size: 12.5px; line-height: 1.45; color: var(--secondary); }

.av-clamp {
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
  overflow: hidden;
}
.av-copy-hint { flex: none; font-size: 12px; font-weight: 600; color: var(--blue); }
.av-section-head { display: flex; align-items: center; gap: 6px; }
.av-count {
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 20px; height: 18px; padding: 0 6px; border-radius: 9px;
  background: color-mix(in srgb, var(--label) 9%, transparent);
  color: var(--secondary); font-size: 11px; font-weight: 650; font-variant-numeric: tabular-nums;
}
.av-icon-control { background: var(--blue) !important; }
.av-tool-title { display: flex; align-items: center; gap: 7px; min-width: 0; }
.av-tool-name {
  font-size: 11px; font-weight: 500; color: var(--tertiary);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.av-tag {
  flex: none; padding: 2px 7px; border-radius: 7px;
  font-size: 11px; font-weight: 600; color: var(--blue);
  background: color-mix(in srgb, var(--blue) 11%, transparent);
}
.av-tag.control { color: var(--blue); background: color-mix(in srgb, var(--blue) 13%, transparent); }
.av-res-group { margin-top: 10px; padding: 13px 14px; }
.av-res-title { font-size: 12px; font-weight: 600; color: var(--secondary); margin-bottom: 9px; }
.av-chips { display: flex; flex-wrap: wrap; gap: 7px; }
.av-chip {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 5px 10px; border-radius: 10px;
  background: color-mix(in srgb, var(--label) 6%, transparent);
  border: 0.5px solid color-mix(in srgb, var(--label) 9%, transparent);
  font-size: 12px; color: var(--label);
}
.av-count.on { color: var(--green); background: var(--green-tint); }
.av-guard-card { padding: 13px 14px; }
.av-guard-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.av-guard-stat { display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; border-radius: 12px; background: color-mix(in srgb, var(--label) 5%, transparent); }
.av-guard-stat b { font-size: 16px; font-weight: 700; letter-spacing: -0.02em; color: var(--label); font-variant-numeric: tabular-nums; }
.av-guard-stat span { font-size: 11px; color: var(--secondary); white-space: nowrap; }
.av-guard-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin-top: 10px; font-size: 12px; color: var(--secondary); }
.av-guard-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--tertiary); }
.av-guard-dot.live { background: var(--green); box-shadow: 0 0 0 3px color-mix(in srgb, var(--green) 16%, transparent); }
.av-guard-note { margin-top: 8px; font-size: 12px; line-height: 1.45; color: var(--secondary); }
.av-link-card { padding: 13px 14px; }
.av-link-head { display: flex; align-items: flex-start; gap: 11px; }
.av-switch { position: relative; flex: none; width: 50px; height: 30px; margin-top: 2px; border: 0; border-radius: 15px; background: color-mix(in srgb, var(--label) 16%, transparent); cursor: pointer; transition: background .2s ease; }
.av-switch span { position: absolute; top: 2px; left: 2px; width: 26px; height: 26px; border-radius: 50%; background: #fff; box-shadow: 0 2px 6px rgba(0,0,0,.18); transition: transform .22s cubic-bezier(.28,0,.22,1); }
.av-switch.on { background: var(--green); }
.av-switch.on span { transform: translateX(20px); }
.av-switch::after { content: ''; position: absolute; inset: -7px -4px; }
.av-switch:disabled { opacity: .55; cursor: default; }
.av-switch:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.av-link-pair { display: flex; align-items: flex-start; gap: 14px; margin-top: 13px; padding-top: 13px; border-top: 0.5px solid var(--sep); }
.av-qr { flex: none; width: 132px; height: 132px; padding: 4px; border-radius: 14px; background: #fff; display: flex; align-items: center; justify-content: center; overflow: hidden; }
.av-qr :deep(svg) { width: 124px; height: 124px; display: block; }
.av-link-meta { flex: 1; min-width: 0; }
.av-link-label { font-size: 11px; color: var(--secondary); margin-top: 6px; }
.av-link-label:first-child { margin-top: 0; }
.av-link-url { margin-top: 2px; font-size: 13px; font-weight: 600; color: var(--label); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.av-link-fp { margin-top: 2px; font-size: 11.5px; color: var(--label); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.av-link-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.av-link-warn { margin-top: 10px; padding: 9px 11px; border-radius: 11px; background: var(--orange-tint); color: var(--mid-text); font-size: 12px; line-height: 1.4; }
.av-link-port { display: flex; align-items: center; gap: 8px; margin-top: 12px; font-size: 12.5px; color: var(--secondary); }
.av-link-port input { width: 88px; height: 32px; padding: 0 9px; border-radius: 9px; border: 0.5px solid color-mix(in srgb, var(--label) 16%, transparent); background: color-mix(in srgb, var(--card) 70%, transparent); color: var(--label); font-size: 13px; font-variant-numeric: tabular-nums; }
.av-footer { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
.av-footer-dot { opacity: .5; }
@media (prefers-reduced-motion: reduce) {
  .av-refresh, .av-btn, .av-seg, .av-mini-btn { transition: none !important; }
  .av-refresh.spin svg { animation: none; }
}
</style>