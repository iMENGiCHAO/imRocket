<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { fmtBytes, fmtSpeed } from '../state'
import Icon from '../components/Icon.vue'
import NavBar from '../components/NavBar.vue'

const snap = ref<any>(null)
const busy = ref(false)
const sortBy = ref<'rate' | 'down' | 'up'>('rate')
let timer: any = null
let alive = true
let inflight = false

async function tick() {
  if (inflight || !alive) return
  inflight = true
  busy.value = true
  try {
    const r = await window.api.netmonSample()
    if (alive) snap.value = r
  } catch (e: any) {
    if (alive) snap.value = { ok: false, error: String((e && e.message) || e), processes: [], totalDownRate: 0, totalUpRate: 0, available: true }
  } finally {
    inflight = false
    if (alive) busy.value = false
  }
}

const rows = computed(() => {
  const list = [...((snap.value && snap.value.processes) || [])]
  const key = sortBy.value === 'down' ? (r: any) => r.downRate : sortBy.value === 'up' ? (r: any) => r.upRate : (r: any) => r.downRate + r.upRate
  list.sort((a: any, b: any) => key(b) - key(a))
  return list.slice(0, 40)
})
const maxRate = computed(() => Math.max(1, ...rows.value.map((r: any) => r.downRate + r.upRate)))
function barWidth(r: any): string {
  return Math.max(2, Math.min(100, ((r.downRate + r.upRate) / maxRate.value) * 100)).toFixed(1) + '%'
}

onMounted(() => {
  void tick()
  timer = setInterval(() => { if (!document.hidden) void tick() }, 2200)
})
onBeforeUnmount(() => {
  alive = false
  if (timer) clearInterval(timer)
})
</script>

<template>
  <NavBar title="进程流量">
    <template #right><span class="nm-refresh" @click="tick" role="button" tabindex="0" v-kb :aria-label="'刷新进程流量'"><Icon name="refresh" :size="18" /></span></template>
  </NavBar>

  <div class="section">
    <div class="section-header">实时总览</div>
    <div class="group">
      <div class="nm-overview">
        <div class="nm-metric"><div class="v down">↓ {{ fmtSpeed(snap?.totalDownRate || 0) }}</div><div class="l">总下行</div></div>
        <div class="nm-metric"><div class="v up">↑ {{ fmtSpeed(snap?.totalUpRate || 0) }}</div><div class="l">总上行</div></div>
        <div class="nm-metric"><div class="v">{{ (snap?.processes || []).length }}</div><div class="l">活跃进程</div></div>
        <div class="nm-metric"><div class="v">{{ busy ? '采样中' : '实时' }}</div><div class="l">1 秒采样</div></div>
      </div>
    </div>
    <div class="section-footer">数据来自 macOS 自带 nettop 两帧累计字节差值（Wi‑Fi + 有线），只读采样，不需要管理员权限。</div>
  </div>

  <div class="section">
    <div class="section-header">进程排行 ({{ rows.length }})</div>
    <div class="nm-sort">
      <button class="nm-chip" :class="{ on: sortBy === 'rate' }" @click="sortBy = 'rate'" aria-label="按总速率排序">总速率</button>
      <button class="nm-chip" :class="{ on: sortBy === 'down' }" @click="sortBy = 'down'" aria-label="按下行排序">下行</button>
      <button class="nm-chip" :class="{ on: sortBy === 'up' }" @click="sortBy = 'up'" aria-label="按上行排序">上行</button>
    </div>
    <div class="group">
      <div v-if="!snap" class="empty">正在采样…</div>
      <div v-else-if="!snap.ok" class="empty">{{ snap.error || 'nettop 暂不可用' }}</div>
      <div v-else-if="!rows.length" class="empty">当前采样窗口内没有活跃网络进程</div>
      <div v-for="r in rows" :key="r.name" class="row nm-row">
        <div class="nm-main">
          <div class="row-title nm-name" data-no-i18n>{{ r.name }}</div>
          <div class="row-sub nm-pids" data-no-i18n>PID {{ r.pids.join(', ') }} · 1 秒 ↓ {{ fmtBytes(r.totalDown) }} ↑ {{ fmtBytes(r.totalUp) }}</div>
          <div class="nm-bar"><i :style="{ width: barWidth(r) }"></i></div>
        </div>
        <div class="nm-rates">
          <div class="nm-down">↓ {{ fmtSpeed(r.downRate) }}</div>
          <div class="nm-up">↑ {{ fmtSpeed(r.upRate) }}</div>
        </div>
      </div>
    </div>
    <div class="section-footer">新启动的进程在第一个采样周期没有基线，从下一个周期开始计入速率。</div>
  </div>
</template>

<style scoped>
.nm-refresh { display: inline-flex; align-items: center; padding: 6px; cursor: pointer; }
.nm-overview { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0; padding: 13px 6px; }
.nm-metric { text-align: center; padding: 0 4px; }
.nm-metric + .nm-metric { border-left: 0.5px solid var(--lg-line-outer); }
.nm-metric .v { font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
.nm-metric .v.down { color: var(--blue); }
.nm-metric .v.up { color: var(--orange); }
.nm-metric .l { font-size: 11px; color: var(--tertiary); margin-top: 3px; }
.nm-sort { display: flex; gap: 8px; padding: 0 2px 8px; }
.nm-chip {
  border: 0.5px solid var(--lg-line-outer); background: var(--lg-surface); color: var(--secondary);
  font-size: 12px; font-weight: 600; padding: 5px 12px; border-radius: 999px; cursor: pointer;
}
.nm-chip.on { background: var(--blue); color: #fff; border-color: transparent; }
.nm-row { align-items: center; gap: 10px; }
.nm-main { flex: 1; min-width: 0; }
.nm-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.nm-pids { font-size: 10.5px; margin-top: 2px; font-variant-numeric: tabular-nums; }
.nm-bar { height: 3px; border-radius: 2px; background: rgba(60,60,67,.10); margin-top: 5px; overflow: hidden; }
.nm-bar i { display: block; height: 100%; background: linear-gradient(90deg, var(--blue), var(--orange)); border-radius: 2px; }
.nm-rates { text-align: right; flex-shrink: 0; font-variant-numeric: tabular-nums; font-size: 11.5px; line-height: 1.55; }
.nm-rates .nm-down { color: var(--blue); font-weight: 600; }
.nm-rates .nm-up { color: var(--orange); font-weight: 600; }
@media (max-width: 440px) { .nm-overview { grid-template-columns: repeat(2, 1fr); row-gap: 10px; } .nm-metric:nth-child(3) { border-left: none; } }
</style>