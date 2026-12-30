<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { S, toast, fmtBytes, fmtSpeed, go, trafficHistory, TRAFFIC_HISTORY_POINTS, openLeakDrill, refreshLeakLatest, fmtLeakTime } from '../state'
import Icon from '../components/Icon.vue'
import NavBar from '../components/NavBar.vue'

async function shareAll() {
  try {
    const r = await window.api.shareAllNodes()
    if (!r?.ok || !r.count) { toast('没有可分享的节点', true); return }
    await navigator.clipboard.writeText(r.text)
    toast('已复制 ' + r.count + ' 条分享链接')
  } catch (e: any) { toast('复制失败：' + (e.message || e), true) }
}
let offMem: any = null
let offSpeed: any = null

// ── v1.2.0 专业测速（原生 net/tls，经代理或直连）──
type SpeedPhase = '' | 'trace' | 'latency' | 'download' | 'upload' | 'done' | 'error'
const speedRunning = ref(false)
const speedPhase = ref<SpeedPhase>('')
const speedProgress = ref(0)
const speedResult = ref<any>(null)
const speedError = ref('')
const speedHistory = ref<any[]>([])
const speedPhaseText = computed(() => {
  switch (speedPhase.value) {
    case 'trace': return '检测出口节点'
    case 'latency': return '测量延迟与抖动'
    case 'download': return '下载吞吐测试'
    case 'upload': return '上传吞吐测试'
    case 'done': return '测速完成'
    case 'error': return '测速出错'
    default: return '准备测速'
  }
})
const speedProgressPct = computed(() => Math.round(Math.max(0, Math.min(1, speedProgress.value)) * 100))
const speedDisplay = computed(() => speedRunning.value ? null : (speedResult.value || speedHistory.value[0] || null))
const speedErrorText = computed(() => speedError.value || (speedResult.value && speedResult.value.error) || '')

function fmtSpeedHistoryTime(ts: number): string {
  try {
    const d = new Date(ts)
    const p = (n: number) => String(n).padStart(2, '0')
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
  } catch { return '' }
}
async function loadSpeedHistory() {
  try { speedHistory.value = (await window.api.speedHistory()) || [] } catch { /* 忽略 */ }
}
async function runSpeed(via: 'proxy' | 'direct') {
  if (speedRunning.value) return
  speedRunning.value = true
  speedError.value = ''
  speedResult.value = null
  speedPhase.value = 'latency'
  speedProgress.value = 0
  try {
    const r = await window.api.speedRun({ via })
    speedResult.value = r
    if (r && r.error) toast((r.latencyMs == null ? '测速失败：' : '测速部分完成：') + r.error, true)
    else toast(via === 'proxy' ? '代理测速完成' : '直连测速完成')
    await loadSpeedHistory()
  } catch (e: any) {
    speedError.value = String((e && e.message) || e)
    toast('测速失败：' + speedError.value, true)
  } finally {
    speedRunning.value = false
    speedPhase.value = 'done'
  }
}
async function clearSpeedHistory() {
  try { await window.api.speedClearHistory(); speedHistory.value = []; speedResult.value = null; toast('测速记录已清空') } catch (e: any) { toast('清空失败：' + (e && e.message || e), true) }
}

// ── 流量统计（数据首屏：实时速率曲线 + 累计流量 + 内存/连接数）──
// 曲线历史保存在共享 state（App 每秒采样），切走再回来不会清零重来
const upLine = computed(() => linePoints(padHistory(trafficHistory.up)))
const downLine = computed(() => linePoints(padHistory(trafficHistory.down)))
const upArea = computed(() => areaPoints(padHistory(trafficHistory.up)))
const downArea = computed(() => areaPoints(padHistory(trafficHistory.down)))
const hasLiveFlow = computed(() => {
  const up = padHistory(trafficHistory.up)
  const down = padHistory(trafficHistory.down)
  return Math.max(0, ...up, ...down) > 0
})
function padHistory(arr: number[]): number[] {
  const tail = arr.slice(-TRAFFIC_HISTORY_POINTS)
  return [...new Array(Math.max(0, TRAFFIC_HISTORY_POINTS - tail.length)).fill(0), ...tail]
}
const flowMax = computed(() => {
  const up = padHistory(trafficHistory.up)
  const down = padHistory(trafficHistory.down)
  return Math.max(1024, ...up, ...down)
})
function linePoints(arr: number[]): string {
  const w = 300, h = 104, n = arr.length
  if (n < 2) return ''
  const max = flowMax.value
  const step = w / (n - 1)
  return arr.map((v, i) => (i * step).toFixed(1) + ',' + (h - 4 - (Math.sqrt(v / max) * (h - 14))).toFixed(1)).join(' ')
}
function areaPoints(arr: number[]): string {
  const line = linePoints(arr)
  return line ? `0,100 ${line} 300,100` : ''
}

onMounted(async () => {
  // 统计兜底：拉一次真实值（WebSocket 推送可能还没到）
  try { const s = await window.api.stats(); Object.assign(S.traffic, s) } catch {}
  // 内存实时
  offMem = window.api.onMemory((m: any) => { S.traffic.memory = m.inuse || 0 })
  void refreshLeakLatest()
  void loadSpeedHistory()
  offSpeed = window.api.onSpeed((p: any) => {
    if (!p) return
    if (p.phase === 'trace' || p.phase === 'latency') { speedPhase.value = p.phase; speedProgress.value = 0 }
    else if (p.phase === 'download' || p.phase === 'upload') { speedPhase.value = p.phase; speedProgress.value = Number(p.progress) || 0 }
    else if (p.phase === 'error') { speedPhase.value = 'error'; if (p.error) speedError.value = String(p.error) }
    else if (p.phase === 'done') { speedPhase.value = 'done'; speedProgress.value = 1 }
  })
})
onBeforeUnmount(() => { if (offMem) offMem(); if (offSpeed) offSpeed() })
const confirmDelete = ref(false)

// ── 隐私与安全：泄漏演练入口（最近结果存在共享状态 S.leakLatest，演练/清空后自动同步） ──
const leakSummary = computed(() => {
  if (!S.leakLatest) return '尚未演练'
  const g = S.leakLatest.grade
  const gl = g === 'ok' ? '通过' : g === 'warn' ? '有提醒' : g === 'fail' ? '发现风险' : g
  return '最近 ' + gl + ' · ' + S.leakLatest.score + ' 分 · ' + fmtLeakTime(S.leakLatest.ts)
})

async function patch(p: any) {
  try { S.settings = await window.api.setSettings(p) } catch { toast('保存失败', true) }
}

function openDnsLogs() {
  S.logsTab = 'dns'
  go('logs')
}

async function exportNodes() {
  try {
    const r = await window.api.exportNodes()
    if (r?.ok === false) { toast(r.message || '没有可导出的节点', true); return }
    if (r?.canceled) return
    toast('已导出 ' + r.count + ' 个节点：' + r.path)
  } catch (e: any) { toast('导出失败：' + (e.message || e), true) }
}

async function deleteAll() {
  if (!confirmDelete.value) { confirmDelete.value = true; return }
  try {
    const r = await window.api.deleteAllNodes()
    confirmDelete.value = false
    toast('已删除所有节点，当前 ' + r.proxyCount + ' 个节点')
  } catch (e: any) { toast('删除失败：' + (e.message || e), true) }
}
</script>

<template>
  <NavBar :back="false" title="数据" />

  <!-- 流量统计：实时上下行曲线 + 累计流量 + 内存 / 连接数 -->
  <div class="section">
    <div class="section-header">流量统计</div>
    <div class="group">
      <div class="flow-card">
        <div class="flow-top">
          <div class="flow-live">
            <span class="fl-item up">↑ {{ fmtSpeed(S.traffic.up) }}</span>
            <span class="fl-item down">↓ {{ fmtSpeed(S.traffic.down) }}</span>
          </div>
          <span class="flow-badge"><i></i>实时</span>
        </div>
        <div class="flow-chart-wrap">
          <svg class="flow-chart" viewBox="0 0 300 104" preserveAspectRatio="none" aria-label="实时流量曲线">
            <defs>
              <linearGradient id="flowUpFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="#eab308" stop-opacity="0.22" />
                <stop offset="1" stop-color="#eab308" stop-opacity="0" />
              </linearGradient>
              <linearGradient id="flowDownFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="#007AFF" stop-opacity="0.22" />
                <stop offset="1" stop-color="#007AFF" stop-opacity="0" />
              </linearGradient>
            </defs>
            <line x1="0" y1="26" x2="300" y2="26" class="flow-grid" />
            <line x1="0" y1="52" x2="300" y2="52" class="flow-grid" />
            <line x1="0" y1="78" x2="300" y2="78" class="flow-grid" />
            <polygon :points="upArea" fill="url(#flowUpFill)" />
            <polygon :points="downArea" fill="url(#flowDownFill)" />
            <polyline :points="upLine" fill="none" stroke="var(--orange)" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" />
            <polyline :points="downLine" fill="none" stroke="var(--blue)" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" />
          </svg>
          <div v-if="!hasLiveFlow" class="flow-empty-note">暂无实时流量，开始上网后自动绘制</div>
        </div>
        <div class="flow-legend"><span><i style="background:var(--orange)"></i>上传</span><span><i style="background:var(--blue)"></i>下载</span></div>
        <div class="flow-stats">
          <div class="fs"><div class="v">{{ fmtBytes(S.traffic.upTotal) }}</div><div class="l">累计上传</div></div>
          <div class="fs"><div class="v">{{ fmtBytes(S.traffic.downTotal) }}</div><div class="l">累计下载</div></div>
          <div class="fs"><div class="v">{{ fmtBytes(S.traffic.memory || 0) }}</div><div class="l">内存</div></div>
          <div class="fs"><div class="v">{{ S.traffic.connections || 0 }}</div><div class="l">连接</div></div>
        </div>
      </div>
    </div>
  </div>

  <!-- v1.2.0 专业测速 -->
  <div class="section">
    <div class="section-header">专业测速</div>
    <div class="group">
      <div class="speed-card">
        <div class="speed-grid">
          <div class="sg"><div class="v">{{ speedDisplay && speedDisplay.latencyMs != null ? speedDisplay.latencyMs : '—' }}<small v-if="speedDisplay && speedDisplay.latencyMs != null">ms</small></div><div class="l">延迟</div></div>
          <div class="sg"><div class="v">{{ speedDisplay && speedDisplay.jitterMs != null ? speedDisplay.jitterMs : '—' }}<small v-if="speedDisplay && speedDisplay.jitterMs != null">ms</small></div><div class="l">抖动</div></div>
          <div class="sg"><div class="v">{{ speedDisplay && speedDisplay.downMbps != null ? speedDisplay.downMbps : '—' }}<small v-if="speedDisplay && speedDisplay.downMbps != null">Mbps</small></div><div class="l">下载</div></div>
          <div class="sg"><div class="v">{{ speedDisplay && speedDisplay.upMbps != null ? speedDisplay.upMbps : '—' }}<small v-if="speedDisplay && speedDisplay.upMbps != null">Mbps</small></div><div class="l">上传</div></div>
        </div>
        <div v-if="speedRunning" class="speed-progress" aria-label="测速进度">
          <div class="sp-track"><i :style="{ width: speedProgressPct + '%' }"></i></div>
          <div class="sp-text">{{ speedPhaseText }}<span v-if="speedPhase === 'download' || speedPhase === 'upload'"> {{ speedProgressPct }}%</span></div>
        </div>
        <div v-else-if="speedErrorText" class="speed-error" data-no-i18n>{{ speedErrorText }}</div>
        <div v-else-if="speedDisplay" class="speed-meta">
          <span>{{ speedDisplay.via === 'proxy' ? '经代理' : '直连' }}</span>
          <span v-if="speedDisplay.colo">· {{ speedDisplay.colo }}</span>
          <span v-if="speedDisplay.ip" data-no-i18n>· {{ speedDisplay.ip }}</span>
          <span v-if="speedDisplay.durationMs">· {{ (speedDisplay.durationMs / 1000).toFixed(1) }}s</span>
        </div>
        <div class="speed-actions">
          <button class="btn btn-sm primary" :disabled="speedRunning" @click="runSpeed('proxy')" aria-label="代理测速">代理测速</button>
          <button class="btn btn-sm" :disabled="speedRunning" @click="runSpeed('direct')" aria-label="直连测速">直连测速</button>
        </div>
      </div>
      <template v-if="speedHistory.length">
        <div class="row" style="padding-top:8px">
          <div class="row-main"><div class="row-title" style="font-size:13px">历史记录</div><div class="row-sub">最近 {{ speedHistory.length }} 次，本地保存</div></div>
          <button class="btn btn-sm" @click="clearSpeedHistory" aria-label="清空测速记录">清空</button>
        </div>
        <div v-for="h in speedHistory.slice(0, 3)" :key="h.ts" class="row speed-history-row" data-no-i18n>
          <div class="row-main">
            <div class="row-sub" style="margin-top:0">{{ fmtSpeedHistoryTime(h.ts) }} · {{ h.via === 'proxy' ? '代理' : '直连' }} · {{ h.latencyMs != null ? h.latencyMs + ' ms' : '—' }} · ↓ {{ h.downMbps != null ? h.downMbps + ' Mbps' : '—' }} · ↑ {{ h.upMbps != null ? h.upMbps + ' Mbps' : '—' }}</div>
          </div>
        </div>
      </template>
    </div>
    <div class="section-footer">经代理测速走本机混合端口，直连测速用于对比裸网速度；默认最多约 35 MB 流量（25 MB 下载 + 10 MB 上传），慢速网络按 12 秒窗口自动结算已传输部分。</div>
  </div>

  <!-- 隐私与安全 -->
  <div class="section">
    <div class="section-header">隐私与安全</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="shield" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">泄漏演练</div>
          <div class="row-sub">检查出口一致性、DNS 泄漏、WebRTC、IPv6 泄漏与加密 DNS，生成可导出的体检报告</div>
          <div class="row-sub">{{ leakSummary }}</div>
        </div>
        <button class="btn btn-sm primary" @click="openLeakDrill(true)" aria-label="打开泄漏演练">开始演练</button>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">DNS 查询</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="globe" :size="18" /></div>
        <div class="row-main"><div class="row-title">记录 DNS 查询</div>
          <div class="row-sub">解析结果 / 类型 / 耗时 · 走内核真实 DNS</div></div>
        <button class="ios-switch" :class="{ on: !!S.settings?.dnsLog }" @click="patch({ dnsLog: !S.settings.dnsLog })" aria-label="DNS 日志记录开关"></button>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openDnsLogs" aria-label="查看 DNS 查询记录">
        <div class="icon blue"><Icon name="doc-text" :size="18" /></div>
        <div class="row-main"><div class="row-title">查看 DNS 查询记录</div>
          <div class="row-sub">按域名搜索、手动查询并实时刷新</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>

    </div>
  </div>

  <div class="section">
    <div class="section-header">高级工具</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('netmon')" aria-label="进程流量">
        <div class="icon blue"><Icon name="activity" :size="18" /></div>
        <div class="row-main"><div class="row-title">进程流量</div>
          <div class="row-sub">按应用查看实时上/下行速率（nettop）</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('flow')" aria-label="流量账本">
        <div class="icon blue"><Icon name="clock" :size="18" /></div>
        <div class="row-main"><div class="row-title">流量账本</div>
          <div class="row-sub">按域名 / 规则 / 订阅 / 节点 / 进程看历史流量占比，可导出 CSV</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('insights')" aria-label="网络洞察">
        <div class="icon blue"><Icon name="chart" :size="18" /></div>
        <div class="row-main"><div class="row-title">网络洞察</div>
          <div class="row-sub">规则体检 · 网络时间线 · 配置快照对比与回滚</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('mitm')" aria-label="HTTPS解密">
        <div class="icon blue"><Icon name="shield" :size="18" /></div>
        <div class="row-main"><div class="row-title">HTTPS 解密（MITM）</div>
          <div class="row-sub">证书 · 解密主机名 · 解密记录</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('rewrite')" aria-label="URL重写">
        <div class="icon blue"><Icon name="doc-text" :size="18" /></div>
        <div class="row-main"><div class="row-title">URL / 头部 / 正文重写</div>
          <div class="row-sub">重定向 · 改请求头 · 改响应体 · 本地映射</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('hosts')" aria-label="Hosts自定义解析">
        <div class="icon blue"><Icon name="globe" :size="18" /></div>
        <div class="row-main"><div class="row-title">Hosts 自定义解析</div>
          <div class="row-sub">域名 → IP 映射（热重载）</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('scripts')" aria-label="脚本引擎">
        <div class="icon blue"><Icon name="doc-text" :size="18" /></div>
        <div class="row-main"><div class="row-title">脚本引擎</div>
          <div class="row-sub">JavaScript · http-request / http-response / rule</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('modules')" aria-label="模块">
        <div class="icon blue"><Icon name="cube" :size="18" /></div>
        <div class="row-main"><div class="row-title">模块（Module）</div>
          <div class="row-sub">MITM / 规则 / 重写 / 脚本 打包</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <!-- 日志 -->
  <div class="section">
    <div class="section-header">日志</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="doc-text" :size="18" /></div>
        <div class="row-main"><div class="row-title">自动删除</div>
          <div class="row-sub">内核退出时清空日志</div></div>
        <button class="ios-switch" :class="{ on: S.settings?.autoClearLogs }" @click="patch({ autoClearLogs: !S.settings.autoClearLogs })" aria-label="自动清理日志"></button>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('logs')" aria-label="代理日志">
        <div class="icon blue"><Icon name="doc-text" :size="18" /></div>
        <div class="row-main"><div class="row-title">代理</div>
          <div class="row-sub">内核运行日志（实时）</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('conns')" aria-label="连接">
        <div class="icon blue"><Icon name="link" :size="18" /></div>
        <div class="row-main"><div class="row-title">连接</div>
          <div class="row-sub">当前 {{ S.conns.length }} 条活动连接</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <!-- 服务器节点 -->
  <div class="section">
    <div class="section-header">服务器节点</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="server" :size="18" /></div>
        <div class="row-main"><div class="row-title">覆盖现有</div>
          <div class="row-sub">更新订阅时覆盖同名订阅内容</div></div>
        <button class="ios-switch" :class="{ on: S.settings?.overwriteExisting }" @click="patch({ overwriteExisting: !S.settings.overwriteExisting })" aria-label="覆盖同名订阅"></button>
      </div>
      <div class="row">
        <div class="icon blue"><Icon name="nodes" :size="18" /></div>
        <div class="row-main"><div class="row-title">自动重命名</div>
          <div class="row-sub">重复节点名自动加后缀</div></div>
        <button class="ios-switch" :class="{ on: S.settings?.autoRename }" @click="patch({ autoRename: !S.settings.autoRename })" aria-label="自动重命名节点"></button>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('nodes')" aria-label="全部节点">
        <div class="icon blue"><Icon name="arrow-up-right" :size="18" /></div>
        <div class="row-main"><div class="row-title">全部节点</div>
          <div class="row-sub">查看 · 搜索 · 排序 · 批量测速</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="shareAll" aria-label="分享全部节点">
        <div class="icon blue"><Icon name="link" :size="18" /></div>
        <div class="row-main"><div class="row-title">分享全部节点</div>
          <div class="row-sub">复制全部节点分享链接到剪贴板</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="exportNodes" aria-label="导出节点">
        <div class="icon blue"><Icon name="arrow-up-right" :size="18" /></div>
        <div class="row-main"><div class="row-title">导出节点</div>
          <div class="row-sub">保存为文本文件（一行一个分享链接）</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="deleteAll" aria-label="删除所有节点">
        <div class="icon danger"><Icon name="trash" :size="20" /></div>
        <div class="row-main"><div class="row-title">{{ confirmDelete ? '再点一次确认删除所有节点' : '删除所有节点' }}</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

</template>

<style scoped>
.speed-card { padding: 13px 14px 12px; }
.speed-grid { display: grid; grid-template-columns: repeat(4, 1fr); }
.speed-grid .sg { text-align: center; padding: 0 4px; }
.speed-grid .sg + .sg { border-left: 0.5px solid var(--lg-line-outer); }
.speed-grid .sg .v { font-size: 17px; font-weight: 700; font-variant-numeric: tabular-nums; letter-spacing: -0.2px; }
.speed-grid .sg .v small { font-size: 10px; font-weight: 500; color: var(--tertiary); margin-left: 2px; }
.speed-grid .sg .l { font-size: 11px; color: var(--tertiary); margin-top: 2px; }
.speed-progress { margin-top: 12px; }
.sp-track { height: 5px; border-radius: 3px; background: rgba(60,60,67,.10); overflow: hidden; }
.sp-track i { display: block; height: 100%; background: linear-gradient(90deg, var(--blue), #5ac8fa); border-radius: 3px; transition: width .25s ease; }
.sp-text { font-size: 11.5px; color: var(--secondary); margin-top: 6px; text-align: center; }
.speed-error { font-size: 11.5px; color: var(--red, #ff3b30); margin-top: 9px; text-align: center; word-break: break-word; }
.speed-meta { font-size: 11px; color: var(--tertiary); margin-top: 9px; text-align: center; display: flex; justify-content: center; gap: 4px; flex-wrap: wrap; }
.speed-actions { display: flex; gap: 8px; margin-top: 11px; }
.speed-actions .btn { flex: 1; }
.speed-history-row { padding-top: 4px; padding-bottom: 4px; }
@media (max-width: 440px) { .speed-grid { grid-template-columns: repeat(2, 1fr); row-gap: 10px; } .speed-grid .sg:nth-child(3) { border-left: none; } }
.flow-card { padding: 14px 14px 12px; }
.flow-top { align-items: center; margin-bottom: 10px; }
.flow-live { gap: 8px; }
.flow-live .fl-item {
  font-size: 13px; font-weight: 600; padding: 4px 9px; border-radius: 999px; gap: 4px;
  font-variant-numeric: tabular-nums;
}
.flow-live .fl-item.up { background: var(--orange-tint); color: var(--mid-text); }
.flow-live .fl-item.down { background: rgba(0,122,255,.10); color: var(--blue); }
.flow-badge { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 600; color: var(--secondary); }
.flow-badge i { width: 6px; height: 6px; border-radius: 50%; background: var(--green); box-shadow: 0 0 0 3px var(--green-tint); }
.flow-chart-wrap { position: relative; }
.flow-chart { width: 100%; height: 104px; display: block; }
.flow-grid { stroke: rgba(60,60,67,.09); stroke-width: 0.7; stroke-dasharray: 2 4; }
.flow-empty-note {
  position: absolute; left: 50%; top: 46%; transform: translate(-50%, -50%);
  font-size: 11.5px; color: var(--tertiary); padding: 3px 9px; border-radius: 999px;
  background: var(--lg-surface); white-space: nowrap; pointer-events: none;
}
.flow-legend { align-items: center; margin-top: 3px; }
.flow-stats { margin-top: 8px; padding-top: 11px; }
.flow-stats .fs + .fs { border-left: 0.5px solid var(--lg-line-outer); }
.flow-stats .fs .v { font-size: 14px; font-weight: 600; }
@media (prefers-color-scheme: dark) {
  .flow-live .fl-item.down { background: rgba(10,132,255,.18); }
  .flow-grid { stroke: rgba(255,255,255,.08); }
}
</style>
