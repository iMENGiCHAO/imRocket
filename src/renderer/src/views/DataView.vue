<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { S, toast, fmtBytes, fmtSpeed, go, trafficHistory, TRAFFIC_HISTORY_POINTS } from '../state'
import Icon from '../components/Icon.vue'

async function shareAll() {
  try {
    const r = await window.api.shareAllNodes()
    if (!r?.ok || !r.count) { toast('没有可分享的节点', true); return }
    await navigator.clipboard.writeText(r.text)
    toast('已复制 ' + r.count + ' 条分享链接')
  } catch (e: any) { toast('复制失败：' + (e.message || e), true) }
}
let offMem: any = null

// ── 流量统计（原版「数据」首屏：实时速率曲线 + 累计流量 + 内存/连接数）──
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
})
onBeforeUnmount(() => { if (offMem) offMem() })
const confirmDelete = ref(false)

async function patch(p: any) {
  try { S.settings = await window.api.setSettings(p) } catch { toast('保存失败', true) }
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
  <div class="navbar">
    <div class="nav-left"></div>
    <div class="nav-title">数据</div>
    <div class="nav-right"></div>
  </div>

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

  <div class="section">
    <div class="section-header">DNS 查询</div>
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="globe" :size="18" /></div>
        <div class="row-main"><div class="row-title">记录 DNS 查询</div>
          <div class="row-sub">解析结果 / 耗时 / 使用的 DNS 服务器</div></div>
        <button class="ios-switch" :class="{ on: !!S.settings?.dnsLog }" @click="patch({ dnsLog: !S.settings.dnsLog })" aria-label="DNS 日志记录开关"></button>
      </div>

    </div>
  </div>

  <div class="section">
    <div class="section-header">高级工具</div>
    <div class="group">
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
