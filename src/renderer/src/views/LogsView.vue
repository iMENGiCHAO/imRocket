<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, computed, watch } from 'vue'
import { S, toast } from '../state'
import Icon from '../components/Icon.vue'
import NavBar from '../components/NavBar.vue'

const filter = ref('')
const level = ref('all')
const tab = ref<'kernel' | 'dns'>('kernel')
const dnsEntries = ref<any[]>([])
const dnsQueryInput = ref('')
const dnsBusy = ref(false)
const dnsEnabled = computed(() => !!(S.settings as any)?.dnsLog)

let dnsPoll: any = null
let dnsLoading = false

async function loadDns() {
  if (dnsLoading) return
  dnsLoading = true
  try {
    const r: any = await window.api.getDnsLogs()
    const arr = Array.isArray(r) ? r : (Array.isArray(r?.entries) ? r.entries : [])
    dnsEntries.value = arr.slice().reverse()
  } catch { /* 内核未运行 */ } finally {
    dnsLoading = false
  }
}

function startDnsPoll() {
  stopDnsPoll()
  dnsPoll = setInterval(() => {
    if (tab.value === 'dns' && !document.hidden) void loadDns()
  }, 2000)
}

function stopDnsPoll() {
  if (dnsPoll) { clearInterval(dnsPoll); dnsPoll = null }
}

async function clearDns() {
  try { await window.api.clearDnsLogs(); dnsEntries.value = []; toast('DNS 日志已清空') } catch (e: any) { toast('清空失败', true) }
}

async function enableDnsLog() {
  try {
    S.settings = await window.api.setSettings({ dnsLog: true })
    toast('已开启 DNS 查询记录')
    await loadDns()
  } catch { toast('开启失败') }
}

async function runDnsQuery() {
  const q = dnsQueryInput.value.trim()
  if (!q || dnsBusy.value) return
  dnsBusy.value = true
  try {
    const e = await window.api.queryDns(q)
    dnsQueryInput.value = ''
    await loadDns()
    if (e?.error) toast('查询结果：' + e.error)
  } catch (err: any) {
    const msg = String(err?.message || err || '查询失败').replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^Error:\s*/, '')
    toast(msg)
  } finally {
    dnsBusy.value = false
  }
}

onMounted(async () => {
  try { const arr = await window.api.getLogs(); S.logs = arr.map((x: any) => typeof x === 'string' ? { payload: x } : x) } catch {}
  if ((S as any).logsTab === 'dns') { tab.value = 'dns'; (S as any).logsTab = '' }
  await loadDns()
  if (tab.value === 'dns') startDnsPoll()
})

watch(tab, async (t) => {
  if (t === 'dns') { await loadDns(); startDnsPoll() }
  else stopDnsPoll()
})

onBeforeUnmount(stopDnsPoll)

const filtered = computed(() => {
  return S.logs.filter((l: any) => {
    const p = l.payload || l || ''
    if (level.value !== 'all' && l.type !== level.value) return false
    if (filter.value && !String(p).toLowerCase().includes(filter.value.toLowerCase())) return false
    return true
  })
})

const filterDns = computed(() => {
  const q = filter.value.trim().toLowerCase()
  if (!q) return dnsEntries.value
  return dnsEntries.value.filter((e: any) => [e.domain, e.result, e.server, e.error || '', e.type || ''].some((v) => String(v).toLowerCase().includes(q)))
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
  <NavBar title="日志" right-text="清空" @right="tab === 'dns' ? clearDns() : clear()" />

  <div class="section">
    <div class="segmented">
      <button :class="{ active: tab === 'kernel' }" @click="tab = 'kernel'" aria-label="运行日志">运行日志</button>
      <button :class="{ active: tab === 'dns' }" @click="tab = 'dns'" aria-label="DNS 查询">DNS 查询</button>
    </div>
  </div>
  <div class="search-wrap">
    <span class="search-icon"><Icon name="search" :size="16" /></span>
    <input class="search-input" v-model="filter" :placeholder="tab === 'dns' ? '搜索域名、IP 或服务器' : '搜索日志'" aria-label="搜索日志" />
  </div>

  <div class="section" v-if="tab === 'kernel'">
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

  <template v-else>
    <div class="section dns-tools-section">
      <div v-if="!dnsEnabled" class="dns-off-note" role="status">
        <div class="dns-off-ico"><Icon name="info" :size="18" /></div>
        <div class="dns-off-main">
          <div class="dns-off-title">DNS 查询记录已关闭</div>
          <div class="dns-off-sub">开启后访问网站与手动查询都会写入本地记录，最多保留 500 条。</div>
        </div>
        <button class="dns-off-btn" @click="enableDnsLog" aria-label="开启 DNS 查询记录">开启记录</button>
      </div>
      <div class="dns-query-bar">
        <span class="dns-query-ico"><Icon name="search" :size="16" /></span>
        <input class="dns-query-input" v-model="dnsQueryInput" @keydown.enter.prevent="runDnsQuery"
          placeholder="输入域名查询，如 example.com" aria-label="查询域名" />
        <button class="dns-query-btn" :disabled="dnsBusy || !dnsQueryInput.trim()" @click="runDnsQuery" aria-label="执行 DNS 查询">{{ dnsBusy ? '查询中…' : '查询' }}</button>
      </div>
    </div>

    <div class="section">
      <div class="section-header">DNS 查询（{{ filterDns.length }}）</div>
      <div class="group">
        <div v-if="!filterDns.length" class="empty">{{ dnsEnabled ? (filter ? '没有匹配的 DNS 查询记录' : '暂无 DNS 查询记录。访问网站或在上方输入域名查询。') : '开启「记录 DNS 查询」后，访问网站或手动查询即可看到解析结果。' }}</div>
        <div v-for="(e, i) in filterDns.slice(0, 300)" :key="String(e.ts) + '-' + i" class="row dns-row">
          <div class="row-main">
            <div class="row-title dns-domain">{{ e.domain }}</div>
            <div class="row-sub dns-meta">
              <span v-if="e.error" class="dns-err">{{ e.error }}</span>
              <span v-else class="dns-result">{{ e.result }}</span>
              <span v-if="e.type" class="dns-type">{{ e.type }}</span>
              <span class="dns-sep">·</span>
              <span>{{ e.server }}</span>
              <span class="dns-sep">·</span>
              <span>{{ e.ms }}ms</span>
              <span class="dns-sep">·</span>
              <span>{{ new Date(e.ts).toLocaleTimeString() }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </template>
</template>

<style scoped>
.dns-tools-section { display: flex; flex-direction: column; gap: 10px; }
.dns-off-note {
  display: flex; align-items: center; gap: 10px;
  padding: 11px 12px; border-radius: 14px;
  background: color-mix(in srgb, var(--orange) 10%, var(--card));
  border: 0.5px solid color-mix(in srgb, var(--orange) 32%, transparent);
}
.dns-off-ico {
  flex: none; width: 30px; height: 30px; border-radius: 9px;
  display: flex; align-items: center; justify-content: center;
  color: var(--mid-text); background: color-mix(in srgb, var(--orange) 18%, transparent);
}
.dns-off-main { flex: 1; min-width: 0; }
.dns-off-title { font-size: 13.5px; font-weight: 600; color: var(--label); }
.dns-off-sub { font-size: 11.5px; line-height: 1.45; color: var(--secondary); margin-top: 2px; }
.dns-off-btn {
  flex: none; border: none; border-radius: 9px; padding: 8px 12px;
  font-size: 12.5px; font-weight: 600; color: #fff; background: var(--blue);
  cursor: pointer; font-family: inherit; white-space: nowrap;
}
.dns-query-bar {
  display: flex; align-items: center; gap: 8px;
  padding: 6px 6px 6px 12px; border-radius: 13px;
  background: var(--card); border: 0.5px solid var(--card-edge);
  box-shadow: var(--card-shadow);
}
.dns-query-ico { display: inline-flex; color: var(--tertiary); flex: none; }
.dns-query-input {
  flex: 1; min-width: 0; border: none; outline: none; background: transparent;
  font-size: 14px; color: var(--label); font-family: inherit; padding: 6px 0;
}
.dns-query-input::placeholder { color: var(--tertiary); }
.dns-query-btn {
  flex: none; border: none; border-radius: 9px; padding: 8px 14px;
  font-size: 13px; font-weight: 600; color: #fff; background: var(--blue);
  cursor: pointer; font-family: inherit; min-width: 64px;
}
.dns-query-btn:disabled { opacity: 0.45; cursor: default; }
.dns-row { align-items: flex-start; }
.dns-domain { font-size: 14.5px !important; font-weight: 600 !important; word-break: break-all; }
.dns-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 5px; margin-top: 3px; font-variant-numeric: tabular-nums; }
.dns-result { color: var(--label); font-weight: 500; }
.dns-err { color: var(--mid-text); font-weight: 600; }
.dns-type {
  display: inline-flex; align-items: center; padding: 1px 5px; border-radius: 5px;
  font-size: 10px; font-weight: 700; letter-spacing: 0.02em;
  color: var(--blue); background: color-mix(in srgb, var(--blue) 12%, transparent);
}
.dns-sep { color: var(--tertiary); }
</style>
