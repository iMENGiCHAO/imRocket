<script setup lang="ts">
import { onMounted, ref, computed } from 'vue'
import { S, toast, go, switchTab, back } from '../state'
import Icon from '../components/Icon.vue'

const filter = ref('')
const level = ref('all')
const tab = ref<'kernel' | 'dns'>('kernel')
const dnsEntries = ref<any[]>([])

async function loadDns() {
  try { dnsEntries.value = (await window.api.getDnsLogs()) || [] } catch { /* 内核未运行 */ }
}

async function clearDns() {
  try { await window.api.clearDnsLogs(); dnsEntries.value = []; toast('DNS 日志已清空') } catch (e: any) { toast('清空失败', true) }
}

onMounted(async () => {
  try { const arr = await window.api.getLogs(); S.logs = arr.map((x: any) => typeof x === 'string' ? { payload: x } : x) } catch {}
  await loadDns()
})

const filtered = computed(() => {
  return S.logs.filter((l: any) => {
    const p = l.payload || l || ''
    if (level.value !== 'all' && l.type !== level.value) return false
    if (filter.value && !String(p).toLowerCase().includes(filter.value.toLowerCase())) return false
    return true
  })
})

async function clear() { await window.api.clearLogs(); S.logs = []; toast('日志已清空') }

/** 拆 mihomo 日志行：time="…" level=info msg="…" → 时间戳 / 级别 / 正文分开上色 */
function logParts(payload: any): { time: string; level: string; msg: string } {
  const raw = String(payload || '')
  const m = raw.match(/^time="([^"]+)"\s+level=(\w+)\s+msg=(.*)$/)
  if (!m) return { time: '', level: '', msg: raw }
  let msg = m[3]
  if (msg.length >= 2 && msg.startsWith('"') && msg.endsWith('"')) msg = msg.slice(1, -1)
  return { time: m[1].slice(11, 19), level: m[2], msg }
}
</script>

<template>
  <div class="navbar">
    <div role="button" tabindex="0" v-kb class="nav-left" @click="back()" aria-label="nav-left"><span class="chevron-back"><Icon name="chevron-left" :size="20" /></span>返回</div>
    <div class="nav-title">日志</div>
    <div role="button" tabindex="0" v-kb class="nav-right" @click="tab === 'dns' ? clearDns() : clear()" aria-label="nav-right">清空</div>
  </div>

  <div class="section">
    <div class="segmented">
      <button :class="{ active: tab === 'kernel' }" @click="tab = 'kernel'" aria-label="运行日志">运行日志</button>
      <button :class="{ active: tab === 'dns' }" @click="tab = 'dns'; loadDns()" aria-label="DNS 查询">DNS 查询</button>
    </div>
  </div>
  <div class="search-wrap"><span class="search-icon"><Icon name="search" :size="16" /></span><input class="search-input" v-model="filter" placeholder="搜索日志" /></div>

  <div class="section">
    <div class="segmented">
      <button :class="{ active: level === 'all' }" @click="level = 'all'" aria-label="全部">全部</button>
      <button :class="{ active: level === 'info' }" @click="level = 'info'" aria-label="info">info</button>
      <button :class="{ active: level === 'warning' }" @click="level = 'warning'" aria-label="warning">warning</button>
      <button :class="{ active: level === 'error' }" @click="level = 'error'" aria-label="error">error</button>
    </div>
  </div>

  <div class="section" v-if="tab === 'kernel'">
    <div class="group">
      <div v-if="!filtered.length" class="empty">暂无日志</div>
      <div v-for="(l, i) in filtered.slice(-300)" :key="i" class="log-line" :class="{ warn: l.type === 'warning', err: l.type === 'error' }">
        <template v-if="logParts(l.payload).time">
          <span class="log-time">{{ logParts(l.payload).time }}</span>
          <span class="log-lvl" :class="logParts(l.payload).level">{{ logParts(l.payload).level }}</span>
          <span class="log-msg">{{ logParts(l.payload).msg }}</span>
        </template>
        <template v-else>{{ l.payload }}</template>
      </div>
    </div>
  </div>

  <div class="section" v-else>
    <div class="section-header">DNS 查询（{{ dnsEntries.length }}）</div>
    <div class="group">
      <div v-if="!dnsEntries.length" class="empty">暂无 DNS 查询记录。开启「记录 DNS 查询」后，访问新域名即可看到解析结果。</div>
      <div v-for="(e, i) in dnsEntries.slice(-300)" :key="i" class="row">
        <div class="row-main">
          <div class="row-title" style="word-break:break-all">{{ e.domain }}</div>
          <div class="row-sub">{{ e.error ? ('失败：' + e.error) : e.result }} · {{ e.server }} · {{ e.ms }}ms · {{ new Date(e.ts).toLocaleTimeString() }}</div>
        </div>
      </div>
    </div>
  </div>
</template>
