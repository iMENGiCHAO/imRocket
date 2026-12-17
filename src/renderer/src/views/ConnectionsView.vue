<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import { S, fmtBytes, toast, back } from '../state'
import Icon from '../components/Icon.vue'

const q = ref('')
const tab = ref<'live' | 'history'>('live')
const visits = ref<any[]>([])

function fmtTime(ts: number): string {
  const d = new Date(Number(ts) || 0)
  const p = (n: number) => String(n).padStart(2, '0')
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
}
const filtered = computed(() => {
  const kw = q.value.trim().toLowerCase()
  if (!kw) return S.conns
  return S.conns.filter((c: any) => {
    const h = (c.metadata?.host || c.metadata?.destinationIP || '') + ' ' + (c.metadata?.process || '')
    return h.toLowerCase().includes(kw)
  })
})

onMounted(async () => {
  // 首次进入时拉一次连接快照，避免空白等待下一次推送
  try {
    const d = await window.api.connections()
    S.conns = d.connections || []
    S.connsTotal = { upload: d.uploadTotal || 0, download: d.downloadTotal || 0 }
  } catch { /* 内核未运行 */ }
  // 历史访问记录（原活动记录页并入此处）
  try { const a = await window.api.getActivity(); visits.value = a?.visits || [] } catch {}
})

async function closeOne(id: string) {
  try { await window.api.closeConnection(id); toast('已断开该连接') } catch (e: any) { toast('断开失败', true) }
}

async function clearHistory() {
  try { await window.api.clearActivity(); visits.value = []; toast('历史记录已清空') } catch (e: any) { toast('清空失败', true) }
}

async function closeAll() {
  try { await window.api.closeAllConnections(); toast('已断开全部连接') } catch { toast('断开失败', true) }
}
</script>

<template>
  <div class="navbar">
    <div role="button" tabindex="0" v-kb class="nav-left" @click="back()" aria-label="nav-left"><span class="chevron-back"><Icon name="chevron-left" :size="20" /></span>返回</div>
    <div class="nav-title">连接</div>
    <div role="button" tabindex="0" v-kb class="nav-right" @click="tab === 'history' ? clearHistory() : closeAll()" aria-label="nav-right">{{ tab === 'history' ? '清空历史' : '全部断开' }}</div>
  </div>

  <div class="large-title">连接</div>

  <div class="section" style="margin-top:8px">
    <div class="group">
      <div class="row">
        <div class="row-main"><div class="row-title">活动连接</div></div>
        <span class="row-value">{{ S.traffic.connections || 0 }}</span>
      </div>
      <div class="row">
        <div class="row-main"><div class="row-title">累计流量</div></div>
        <span class="row-value">↑ {{ fmtBytes(S.connsTotal.upload) }} · ↓ {{ fmtBytes(S.connsTotal.download) }}</span>
      </div>
    </div>
  </div>

  <div class="section" style="margin-top:8px">
    <div class="segmented">
      <button :class="{ active: tab === 'live' }" @click="tab = 'live'" aria-label="实时连接">实时连接</button>
      <button :class="{ active: tab === 'history' }" @click="tab = 'history'" aria-label="历史记录">历史记录</button>
    </div>
  </div>
  <div class="search-wrap">
    <input class="search-input" v-model="q" placeholder="搜索域名 / IP / 进程" />
  </div>

  <div class="section" v-if="tab === 'live'">
    <div class="section-header">实时连接（{{ filtered.length }}）</div>
    <div class="group">
      <div v-if="!filtered.length" class="empty">暂无连接。开一个网页后这里会实时出现。</div>
      <div v-for="c in filtered.slice(0, 300)" :key="c.id" class="conn-item">
        <div style="display:flex;align-items:flex-start;gap:10px">
          <div style="flex:1;min-width:0">
            <div class="conn-host">{{ c.metadata?.host || c.metadata?.destinationIP }}:{{ c.metadata?.destinationPort }}</div>
            <div class="conn-meta">{{ (c.chains || []).join(' ← ') }} · {{ c.rule || '' }} {{ c.rulePayload || '' }}</div>
            <div class="conn-meta" v-if="c.metadata?.process">进程：{{ c.metadata.process }}</div>
            <div class="conn-bytes">↑ {{ fmtBytes(c.upload) }} · ↓ {{ fmtBytes(c.download) }} · {{ c.network || '' }}</div>
          </div>
          <button class="btn btn-sm danger" @click="closeOne(c.id)" aria-label="断开">断开</button>
        </div>
      </div>
    </div>
  </div>

  <div class="section" v-else>
    <div class="section-header">历史记录（{{ visits.length }}）</div>
    <div class="group">
      <div v-if="!visits.length" class="empty">暂无历史记录</div>
      <div v-for="(v, i) in visits" :key="i" class="row">
        <div class="row-main">
          <div class="row-title" style="word-break:break-all">{{ v.host }}</div>
          <div class="row-sub">{{ fmtTime(v.ts) }} · {{ (v.chains || []).join(' → ') }} · {{ fmtBytes(v.bytes) }}</div>
        </div>
      </div>
    </div>
  </div>
</template>
