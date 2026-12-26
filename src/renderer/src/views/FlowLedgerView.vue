<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { toast, fmtBytes } from '../state'
import Icon from '../components/Icon.vue'
import NavBar from '../components/NavBar.vue'
import ConfirmSheet from '../components/ConfirmSheet.vue'

/**
 * 流量账本：把每条已结束连接按天落盘，
 * 可按 域名 / 规则 / 订阅 / 节点 / 进程 聚合看占比（柱形图）、下钻连接明细、导出 CSV/JSON。
 */
type GroupBy = 'domain' | 'rule' | 'sub' | 'node' | 'process'
type RangeId = 'today' | '7d' | '30d' | 'all'

const BYS: Array<{ id: GroupBy; label: string; hint: string }> = [
  { id: 'domain', label: '域名', hint: '按访问域名聚合' },
  { id: 'rule', label: '规则', hint: '按命中的分流规则（类型 + 条件）聚合' },
  { id: 'sub', label: '订阅', hint: '按节点来源订阅聚合' },
  { id: 'node', label: '节点', hint: '按出口节点 / 策略聚合' },
  { id: 'process', label: '进程', hint: '按发起连接的本机进程聚合' }
]
const RANGES: Array<{ id: RangeId; label: string }> = [
  { id: 'today', label: '今天' },
  { id: '7d', label: '7 天' },
  { id: '30d', label: '30 天' },
  { id: 'all', label: '全部' }
]
const RETENTIONS = [7, 30, 90]

const status = ref<any>({ enabled: true, retentionDays: 30, records: 0, days: 0, up: 0, down: 0, bytes: 0 })
const by = ref<GroupBy>('domain')
const range = ref<RangeId>('30d')
const activeKey = ref('')
const filterText = ref('')
const rows = ref<any[]>([])
const records = ref<any[]>([])
const summary = ref<any>({ connections: 0, up: 0, down: 0, bytes: 0 })
const matched = ref(0)
const loading = ref(false)
const exporting = ref('')
const clearTarget = ref(false)

function sinceOf(): number | undefined {
  if (range.value === 'today') {
    const d = new Date()
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  }
  if (range.value === '7d') return Date.now() - 7 * 86400000
  if (range.value === '30d') return Date.now() - 30 * 86400000
  return undefined
}

function drillQuery(): any {
  const q: any = { limit: 150 }
  const since = sinceOf()
  if (since) q.since = since
  const key = activeKey.value
  if (key && !key.startsWith('(')) {
    if (by.value === 'domain') q.host = key
    else if (by.value === 'rule') q.rule = key
    else if (by.value === 'sub') q.sub = key
    else if (by.value === 'node') q.node = key
    else if (by.value === 'process') q.process = key
  }
  const text = filterText.value.trim()
  if (text) q.host = text
  return q
}

async function loadAll() {
  loading.value = true
  try {
    const st: any = await window.api.flowStatus()
    if (st && st.ok !== false) status.value = st
    const agg: any = await window.api.flowAggregate({ by: by.value, since: sinceOf() })
    rows.value = agg && Array.isArray(agg.rows) ? agg.rows : []
    const q = drillQuery()
    const res: any = await window.api.flowQuery(q)
    if (res && res.ok !== false) {
      records.value = Array.isArray(res.records) ? res.records : []
      summary.value = res.summary || summary.value
      matched.value = Number(res.matched) || 0
    }
  } catch (e: any) {
    toast('加载流量账本失败：' + String((e && e.message) || e), true)
  } finally {
    loading.value = false
  }
}

function pickBy(id: GroupBy) {
  if (by.value === id) return
  by.value = id
  activeKey.value = ''
  filterText.value = ''
  void loadAll()
}
function pickRange(id: RangeId) {
  if (range.value === id) return
  range.value = id
  activeKey.value = ''
  void loadAll()
}
function pickRow(r: any) {
  const key = String(r.key || '')
  if (key.startsWith('(')) { toast('该分组是未识别项，无法下钻'); return }
  activeKey.value = activeKey.value === key ? '' : key
  void loadAll()
}

const topRows = computed(() => rows.value.slice(0, 12))
const maxTotal = computed(() => Math.max(1, ...topRows.value.map((r) => Number(r.total) || 0)))
function barWidth(r: any): string {
  return Math.max(2, Math.min(100, Math.round(((Number(r.total) || 0) / maxTotal.value) * 100))) + '%'
}
const groupHint = computed(() => (BYS.find((b) => b.id === by.value) || BYS[0]).hint)
// 进程四级归因：进程 → 连接 → 规则 → 节点 → 流量（按当前下钻进程的明细实时汇总）
const procAttribution = computed(() => {
  const recs = records.value
  if (by.value !== 'process' || !activeKey.value || !recs.length) return null
  const rules: Record<string, number> = {}
  const nodes: Record<string, number> = {}
  let total = 0
  for (const r of recs) {
    const b = (Number(r.up) || 0) + (Number(r.down) || 0)
    total += b
    const rk = `${r.rule || '未知规则'}${r.rulePayload ? ' ' + r.rulePayload : ''}`
    rules[rk] = (rules[rk] || 0) + b
    const nk = r.nodeName || '直连/未知节点'
    nodes[nk] = (nodes[nk] || 0) + b
  }
  const top = (m: Record<string, number>) => Object.entries(m).sort((a, b) => b[1] - a[1])[0]?.[0] || '—'
  const topRule = top(rules)
  const topNode = top(nodes)
  return { total: fmtBytes(total), meta: `${fmtBytes(total)} · ${Number(summary.value.connections) || recs.length} 连接`, rule: topRule, node: topNode, chain: `进程 → 连接 → ${topRule} → ${topNode}` }
})
const activeLabel = computed(() => (activeKey.value ? `已下钻：${activeKey.value}` : '点击上方分组可下钻连接明细'))

function fmtTime(ts: number): string {
  if (!ts) return '—'
  const d = new Date(ts)
  if (isNaN(d.getTime())) return '—'
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

async function toggleEnabled() {
  try {
    const next = !status.value.enabled
    await window.api.setSettings({ flowLedger: { enabled: next } })
    status.value = { ...status.value, enabled: next }
    toast(next ? '流量账本已开启，新结束的连接会开始记账' : '流量账本已关闭，不再记录新连接')
  } catch (e: any) {
    toast('设置失败：' + String((e && e.message) || e), true)
  }
}
async function setRetention(days: number) {
  try {
    await window.api.setSettings({ flowLedger: { retentionDays: days } })
    status.value = { ...status.value, retentionDays: days }
    toast('账本保留天数已改为 ' + days + ' 天')
    void loadAll()
  } catch (e: any) {
    toast('设置失败：' + String((e && e.message) || e), true)
  }
}

async function exportFlow(format: 'csv' | 'json') {
  if (exporting.value) return
  exporting.value = format
  try {
    const r: any = await window.api.flowExport({ format, since: sinceOf() })
    if (r && r.canceled) return
    if (!r || r.ok === false) { toast((r && r.message) || '导出失败', true); return }
    const kb = Math.max(1, Math.round((Number(r.bytes) || 0) / 1024))
    toast(`已导出 ${r.count} 条记录（${kb} KB）`)
  } catch (e: any) {
    toast('导出失败：' + String((e && e.message) || e), true)
  } finally {
    exporting.value = ''
  }
}
async function confirmClear() {
  clearTarget.value = false
  try {
    const r: any = await window.api.flowClear()
    if (r && r.ok === false) { toast(r.message || '清空失败', true); return }
    activeKey.value = ''
    toast('流量账本已清空')
    await loadAll()
  } catch (e: any) {
    toast('清空失败：' + String((e && e.message) || e), true)
  }
}

onMounted(() => { void loadAll() })
</script>

<template>
  <NavBar title="流量账本" />

  <div class="section">
    <div class="group audit-summary fl-summary">
      <div class="as-stat"><div class="v">{{ status.records || 0 }}</div><div class="l">记录数</div></div>
      <div class="as-stat"><div class="v">{{ fmtBytes(Number(status.bytes) || 0) }}</div><div class="l">累计流量</div></div>
      <div class="as-stat"><div class="v">{{ status.days || 0 }}</div><div class="l">账本天数</div></div>
      <div class="as-stat"><div class="v">↑{{ fmtBytes(Number(status.up) || 0) }}</div><div class="l">上行</div></div>
      <div class="as-stat"><div class="v">↓{{ fmtBytes(Number(status.down) || 0) }}</div><div class="l">下行</div></div>
    </div>
    <div class="fl-note">连接结束时按最终上下行记账，默认滚动保留 30 天；重启应用后账本仍在</div>
  </div>

  <div class="section">
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="activity" :size="18" /></div>
        <div class="row-main"><div class="row-title">启用流量账本</div>
          <div class="row-sub">关闭后不再记录新结束的连接，已有账本保留</div></div>
        <button class="ios-switch" :class="{ on: !!status.enabled }" @click="toggleEnabled" aria-label="启用流量账本"></button>
      </div>
      <div class="row">
        <div class="icon blue"><Icon name="clock" :size="18" /></div>
        <div class="row-main"><div class="row-title">保留天数</div>
          <div class="row-sub">超过天数的按天分片会自动清理</div></div>
        <div class="fl-ret">
          <button v-for="d in RETENTIONS" :key="d" class="chip" :class="{ active: Number(status.retentionDays) === d }"
            @click="setRetention(d)" :aria-label="'保留 ' + d + ' 天'">{{ d }} 天</button>
        </div>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="tl-chips">
      <button v-for="b in BYS" :key="b.id" class="chip" :class="{ active: by === b.id }" @click="pickBy(b.id)" :aria-label="'按' + b.label + '聚合'">{{ b.label }}</button>
    </div>
    <div class="tl-chips fl-range">
      <button v-for="r in RANGES" :key="r.id" class="chip" :class="{ active: range === r.id }" @click="pickRange(r.id)" :aria-label="r.label">{{ r.label }}</button>
      <button class="chip fl-refresh" @click="loadAll" aria-label="刷新账本"><Icon name="refresh" :size="14" />刷新</button>
    </div>
    <div class="fl-note">{{ groupHint }} · 共 {{ rows.length }} 个分组；{{ activeLabel }}</div>
  </div>

  <div class="section">
    <div class="section-header">分流占比（柱形图）</div>
    <div class="group fl-bars">
      <div v-if="loading && !topRows.length" class="empty">加载中…</div>
      <div v-else-if="!topRows.length" class="empty">这个时间段还没有账本记录，产生连接并断开后会出现</div>
      <div v-for="r in topRows" :key="r.key" class="bar-item" :class="{ active: activeKey === r.key }" role="button" tabindex="0" v-kb @click="pickRow(r)" :aria-label="'下钻 ' + r.key">
        <div class="bar-head">
          <span class="bar-key" data-no-i18n>{{ r.key }}</span>
          <span class="bar-val" data-no-i18n>{{ fmtBytes(Number(r.total) || 0) }} · {{ r.share }}%</span>
        </div>
        <div class="bar-track"><i class="bar-fill" :style="{ width: barWidth(r) }"></i></div>
        <div class="bar-meta">{{ r.connections }} 条连接 · 最近 {{ fmtTime(r.lastAt) }}</div>
      </div>
    </div>
  </div>

  <div class="section" v-if="procAttribution">
    <div class="section-header">进程归因</div>
    <div class="group fl-attr">
      <div class="fl-attr-row"><span class="fl-attr-k">进程</span><span class="fl-attr-v" data-no-i18n>{{ activeKey }}</span></div>
      <div class="fl-attr-row"><span class="fl-attr-k">流量</span><span class="fl-attr-v" data-no-i18n>{{ procAttribution.meta }}</span></div>
      <div class="fl-attr-row"><span class="fl-attr-k">主要规则</span><span class="fl-attr-v" data-no-i18n>{{ procAttribution.rule }}</span></div>
      <div class="fl-attr-row"><span class="fl-attr-k">主要节点</span><span class="fl-attr-v" data-no-i18n>{{ procAttribution.node }}</span></div>
      <div class="fl-attr-row"><span class="fl-attr-k">归因链</span><span class="fl-attr-v" data-no-i18n>{{ procAttribution.chain }}</span></div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">连接明细（{{ matched }} 条）</div>
    <div class="search-wrap">
      <span class="search-icon"><Icon name="search" :size="16" /></span>
      <input class="search-input" v-model="filterText" placeholder="按域名 / IP 筛选" aria-label="筛选域名或 IP" @keydown.enter="loadAll" />
      <button class="tl-tool-btn" @click="loadAll" aria-label="刷新明细"><Icon name="refresh" :size="15" /></button>
    </div>
    <div class="group fl-actions">
      <button class="btn btn-sm" :disabled="exporting === 'csv'" @click="exportFlow('csv')" aria-label="导出 CSV">
        <Icon name="doc-text" :size="14" />{{ exporting === 'csv' ? '导出中…' : '导出 CSV' }}
      </button>
      <button class="btn btn-sm" :disabled="exporting === 'json'" @click="exportFlow('json')" aria-label="导出 JSON">
        <Icon name="doc-text" :size="14" />{{ exporting === 'json' ? '导出中…' : '导出 JSON' }}
      </button>
      <button class="btn btn-sm danger" @click="clearTarget = true" aria-label="清空账本">
        <Icon name="trash" :size="14" />清空
      </button>
    </div>
    <div class="fl-range-sum">当前筛选：{{ matched }} 条 · ↓ {{ fmtBytes(Number(summary.down) || 0) }} / ↑ {{ fmtBytes(Number(summary.up) || 0) }}</div>
    <div class="group">
      <div v-if="!records.length" class="empty">暂无连接明细</div>
      <div v-for="rec in records" :key="rec.id" class="fl-rec">
        <div class="fl-rec-head">
          <span class="fl-host" data-no-i18n>{{ rec.host || rec.ip || '(无主机名)' }}</span>
          <span class="fl-bytes" data-no-i18n>↓{{ fmtBytes(rec.down) }} ↑{{ fmtBytes(rec.up) }}</span>
        </div>
        <div class="fl-rec-meta">
          <span data-no-i18n>{{ rec.nodeName || '(未知节点)' }}</span>
          <span v-if="rec.subName" data-no-i18n>· {{ rec.subName }}</span>
          <span data-no-i18n>· {{ rec.rule }}{{ rec.rulePayload ? ' ' + rec.rulePayload : '' }}</span>
          <span v-if="rec.process" data-no-i18n>· {{ rec.process }}</span>
          <span data-no-i18n>· {{ fmtTime(rec.endAt) }}</span>
        </div>
      </div>
    </div>
  </div>

  <ConfirmSheet :open="clearTarget" title="清空流量账本"
    message="将删除全部已记录的历史连接账本（不影响当前连接），此操作不可撤销。"
    confirm-text="清空" @cancel="clearTarget = false" @confirm="confirmClear" />
</template>

<style scoped>
.fl-summary { flex-wrap: wrap; }
.fl-note { font-size: 11.5px; color: var(--tertiary); padding: 8px 4px 0; line-height: 1.5; }
.fl-ret { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
.fl-range { margin-top: 8px; }
.fl-refresh { margin-left: auto; display: inline-flex; align-items: center; gap: 4px; }
.fl-bars { padding: 8px 14px; }
.bar-item { padding: 9px 0; cursor: pointer; }
.bar-item + .bar-item { border-top: 0.5px solid var(--lg-line-outer); }
.bar-item.active .bar-key { color: var(--blue); }
.bar-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
.bar-key { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.bar-val { font-size: 11.5px; color: var(--secondary); font-variant-numeric: tabular-nums; flex-shrink: 0; }
.bar-track { height: 7px; border-radius: 4px; background: rgba(60, 60, 67, .10); overflow: hidden; margin-top: 5px; }
.bar-fill { display: block; height: 100%; border-radius: 4px; background: linear-gradient(90deg, var(--blue), #5ac8fa); }
.bar-meta { font-size: 11px; color: var(--tertiary); margin-top: 4px; }
.fl-actions { display: flex; gap: 8px; margin: 8px 0; }
.fl-actions .btn { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 4px; }
.fl-actions .btn.danger { color: var(--red, #ff3b30); }
.fl-attr { padding: 6px 14px; }
.fl-attr-row { display: flex; gap: 10px; padding: 6px 0; font-size: 12px; }
.fl-attr-k { color: var(--tertiary); flex: 0 0 64px; }
.fl-attr-v { color: var(--primary, #1d1d1f); font-weight: 500; word-break: break-word; }
.fl-range-sum { font-size: 11.5px; color: var(--secondary); padding: 2px 4px 8px; }
.fl-rec { padding: 10px 14px; }
.fl-rec + .fl-rec { border-top: 0.5px solid var(--lg-line-outer); }
.fl-rec-head { display: flex; justify-content: space-between; gap: 10px; align-items: baseline; }
.fl-host { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.fl-bytes { font-size: 11.5px; color: var(--secondary); font-variant-numeric: tabular-nums; flex-shrink: 0; }
.fl-rec-meta { font-size: 11.5px; color: var(--tertiary); margin-top: 4px; line-height: 1.5; word-break: break-word; }
@media (prefers-color-scheme: dark) {
  .bar-track { background: rgba(255, 255, 255, .10); }
}
</style>