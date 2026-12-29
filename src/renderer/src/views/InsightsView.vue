<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { toast, loadSettings, fmtBytes } from '../state'
import Icon from '../components/Icon.vue'
import NavBar from '../components/NavBar.vue'
import ConfirmSheet from '../components/ConfirmSheet.vue'
import IosSelect from '../components/IosSelect.vue'

type Tab = 'audit' | 'timeline' | 'snapshots'
const tab = ref<Tab>('audit')

// ── 规则体检 ──
const audit = ref<any>(null)
const auditLoading = ref(false)
const auditError = ref('')

async function loadAudit() {
  auditLoading.value = true
  auditError.value = ''
  try {
    const r: any = await window.api.rulesAudit()
    if (r && r.ok === false) {
      auditError.value = r.message || '体检失败'
      audit.value = null
      return
    }
    audit.value = r || null
  } catch (e: any) {
    audit.value = null
    auditError.value = '体检失败：' + String((e && e.message) || e || '')
  } finally {
    auditLoading.value = false
  }
}

const auditSummary = computed(() => {
  const a = audit.value || {}
  const total = Number(a.total) || 0
  const hit = Number(a.hitCount) || 0
  const unhit = Number(a.unhitCount) || 0
  const rate = total > 0 ? Math.round((hit / total) * 100) : 0
  return { total, hit, unhit, rate }
})

function reasonOf(entry: any): string {
  return entry?.reason || entry?.note || ''
}

const CONFIDENCE_TEXT: Record<string, string> = { high: '高', medium: '中', low: '低' }
function confidenceText(c: string): string {
  return CONFIDENCE_TEXT[c] || c || ''
}

const ACTION_TEXT: Record<string, string> = { delete: '删除', merge: '合并', observe: '观察', order: '顺序可疑' }
function actionText(a: string): string {
  return ACTION_TEXT[a] || a || ''
}

// ── 规则体检 2.0：流量账本归因 + 一键清理/回滚 ──
const flowSuggestions = computed<any[]>(() => (audit.value && Array.isArray(audit.value.flowSuggestions) ? audit.value.flowSuggestions : []))
const flowAttrSummary = computed<any>(() => audit.value?.flowSummary || audit.value?.attribution?.summary || { records: 0, matched: 0, unmatched: 0, bytes: 0 })
const orderSuggestions = computed(() => flowSuggestions.value.filter((s: any) => s.action === 'order'))
const mergeSuggestions = computed(() => flowSuggestions.value.filter((s: any) => s.action === 'merge'))
const deleteSuggestions = computed(() => flowSuggestions.value.filter((s: any) => s.action === 'delete'))
const flowRecommendations = computed<any[]>(() => {
  if (!audit.value) return []
  if (Array.isArray(audit.value.recommendations)) return audit.value.recommendations
  return Array.isArray(audit.value.attribution?.recommendations) ? audit.value.attribution.recommendations : []
})
const applyTarget = ref<any>(null)
const applyBusy = ref(false)
const lastApply = ref<any>(null)
const rollbackBusy = ref(false)

function askApplyDeletes() {
  if (!deleteSuggestions.value.length || applyBusy.value) return
  applyTarget.value = { indexes: deleteSuggestions.value.map((s: any) => s.index) }
}
async function confirmApplyCleanup() {
  const t = applyTarget.value
  applyTarget.value = null
  if (!t || applyBusy.value) return
  applyBusy.value = true
  try {
    const r: any = await window.api.rulesAuditApply({ indexes: t.indexes })
    if (!r || r.ok === false) { toast((r && r.message) || '应用失败', true); return }
    lastApply.value = r
    toast(`已清理 ${r.removedCount} 条自定义规则，可一键回滚`)
    await loadAudit()
    void loadSnaps()
    void loadAuditTrail()
  } catch (e: any) {
    toast('应用失败：' + String((e && e.message) || e), true)
  } finally {
    applyBusy.value = false
  }
}
async function rollbackLastApply() {
  const id = lastApply.value && lastApply.value.snapshotId
  if (!id || rollbackBusy.value) return
  rollbackBusy.value = true
  try {
    const r: any = await window.api.snapshotRollback(id)
    if (r && r.ok === false) { toast(r.message || '回滚失败', true); return }
    toast('已回滚到清理前快照')
    lastApply.value = null
    await loadAudit()
    void loadSnaps()
    void loadAuditTrail()
  } catch (e: any) {
    toast('回滚失败：' + String((e && e.message) || e), true)
  } finally {
    rollbackBusy.value = false
  }
}
function flowSugMeta(s: any): string {
  const bits: string[] = []
  bits.push(`账本命中 ${Number(s.hits) || 0} 条 / ${fmtBytes(Number(s.bytes) || 0)}`)
  if (s.kernelHits !== null && s.kernelHits !== undefined) bits.push(`内核 hitCount=${s.kernelHits}`)
  if (s.confidence) bits.push(`置信度 ${confidenceText(s.confidence)}`)
  return bits.join(' · ')
}

// ── 写操作审计日志（规则清理 / 快照回滚等） ──
const auditTrail = ref<any[]>([])
const AUDIT_ACTION_TEXT: Record<string, string> = {
  'rule-audit-apply': '规则体检清理',
  'rule-audit-cleanup': '规则体检清理',
  'snapshot-rollback': '快照回滚'
}
function auditActionText(a: string): string {
  return AUDIT_ACTION_TEXT[a] || a || ''
}
async function loadAuditTrail() {
  try {
    const r: any = await window.api.auditLog({ limit: 8 })
    auditTrail.value = r && Array.isArray(r.entries) ? r.entries : []
  } catch {
    auditTrail.value = []
  }
}

// ── 网络时间线 ──
const TL_TYPES = [
  { id: 'all', label: '全部' },
  { id: 'connection', label: '连接' },
  { id: 'alert', label: '告警' },
  { id: 'log', label: '日志' },
  { id: 'mode', label: '模式' },
  { id: 'exit-ip', label: '出口 IP' },
  { id: 'system', label: '系统' },
  { id: 'core', label: '内核' }
]
const tlEvents = ref<any[]>([])
const tlSummary = ref<any>({})
const tlLoading = ref(false)
const tlType = ref('all')
const tlQ = ref('')

async function loadTimeline() {
  if (tlLoading.value) return
  tlLoading.value = true
  try {
    const r: any = await window.api.timelineGet({ type: tlType.value, q: tlQ.value.trim(), limit: 200 })
    if (r && r.ok !== false) {
      tlEvents.value = Array.isArray(r.events) ? r.events : []
      tlSummary.value = r.summary || {}
    } else {
      toast((r && r.message) || '时间线加载失败', true)
    }
  } catch (e: any) {
    toast('时间线加载失败：' + String((e && e.message) || e || ''), true)
  } finally {
    tlLoading.value = false
  }
}

async function clearTimeline() {
  try {
    await window.api.timelineClear()
    tlEvents.value = []
    tlSummary.value = {}
    toast('时间线已清空')
  } catch (e: any) {
    toast('清空失败：' + String((e && e.message) || e || ''), true)
  }
}

function fmtTime(ts: any): string {
  if (!ts) return '—'
  const d = new Date(ts)
  if (isNaN(d.getTime())) return '—'
  const p = (n: number) => String(n).padStart(2, '0')
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
}

// ── 配置快照 ──
const snaps = ref<any[]>([])
const snapLabel = ref('')
const snapBusy = ref(false)
const diff = ref<any>(null)
const diffFrom = ref('')
const diffTo = ref('current')
const rollbackTarget = ref<any>(null)
const deleteTarget = ref<any>(null)

async function loadSnaps() {
  try {
    const r: any = await window.api.snapshotsList()
    snaps.value = Array.isArray(r?.snapshots) ? r.snapshots : []
  } catch (e: any) {
    toast('快照列表加载失败：' + String((e && e.message) || e || ''), true)
  }
}

async function capture() {
  if (snapBusy.value) return
  snapBusy.value = true
  try {
    const r: any = await window.api.snapshotCapture({ label: snapLabel.value.trim() })
    if (r && r.ok === false) {
      toast(r.message || '创建失败', true)
      return
    }
    snaps.value = Array.isArray(r?.snapshots) ? r.snapshots : snaps.value
    snapLabel.value = ''
    toast('快照已创建')
  } catch (e: any) {
    toast('创建失败：' + String((e && e.message) || e || ''), true)
  } finally {
    snapBusy.value = false
  }
}

async function diffWithCurrent(snap: any) {
  try {
    const r: any = await window.api.snapshotDiff({ from: snap.id, to: 'current' })
    if (r && r.ok === false) {
      toast(r.message || '对比失败', true)
      return
    }
    diff.value = r?.diff || null
  } catch (e: any) {
    toast('对比失败：' + String((e && e.message) || e || ''), true)
  }
}

async function diffTwo() {
  if (!diffFrom.value) {
    toast('请选择要对比的快照', true)
    return
  }
  try {
    const r: any = await window.api.snapshotDiff({ from: diffFrom.value, to: diffTo.value || 'current' })
    if (r && r.ok === false) {
      toast(r.message || '对比失败', true)
      return
    }
    diff.value = r?.diff || null
  } catch (e: any) {
    toast('对比失败：' + String((e && e.message) || e || ''), true)
  }
}

function snapName(s: any): string {
  return s?.label || s?.id || ''
}

async function confirmRollback() {
  const t = rollbackTarget.value
  rollbackTarget.value = null
  if (!t) return
  try {
    const r: any = await window.api.snapshotRollback(t.id)
    if (r && r.ok === false) {
      toast(r.message || '回滚失败', true)
      return
    }
    await loadSettings().catch(() => {})
    await loadSnaps()
    diff.value = null
    toast(r?.message || '快照已回滚')
  } catch (e: any) {
    toast('回滚失败：' + String((e && e.message) || e || ''), true)
  }
}

async function confirmDelete() {
  const t = deleteTarget.value
  deleteTarget.value = null
  if (!t) return
  try {
    const r: any = await window.api.snapshotDelete(t.id)
    if (r && r.ok === false) {
      toast(r.message || '删除失败', true)
      return
    }
    snaps.value = Array.isArray(r?.snapshots) ? r.snapshots : snaps.value.filter((s: any) => s.id !== t.id)
    toast('快照已删除')
  } catch (e: any) {
    toast('删除失败：' + String((e && e.message) || e || ''), true)
  }
}

const loaded: Record<Tab, boolean> = { audit: false, timeline: false, snapshots: false }
function switchTab(t: Tab) {
  tab.value = t
  if (t === 'audit' && !loaded.audit) { loaded.audit = true; void loadAudit() }
  else if (t === 'timeline' && !loaded.timeline) { loaded.timeline = true; void loadTimeline() }
  else if (t === 'snapshots' && !loaded.snapshots) { loaded.snapshots = true; void loadSnaps() }
}

onMounted(() => { loaded.audit = true; void loadAudit(); void loadAuditTrail() })
</script>

<template>
  <NavBar title="网络洞察" />

  <div class="section">
    <div class="segmented">
      <button :class="{ active: tab === 'audit' }" @click="switchTab('audit')" aria-label="规则体检">规则体检</button>
      <button :class="{ active: tab === 'timeline' }" @click="switchTab('timeline')" aria-label="网络时间线">网络时间线</button>
      <button :class="{ active: tab === 'snapshots' }" @click="switchTab('snapshots')" aria-label="配置快照">配置快照</button>
    </div>
  </div>

  <!-- 规则体检 -->
  <div v-if="tab === 'audit'">
    <div class="section">
      <div class="group audit-summary">
        <div class="as-stat"><div class="v">{{ auditSummary.total }}</div><div class="l">规则数</div></div>
        <div class="as-stat"><div class="v">{{ auditSummary.hit }}</div><div class="l">命中</div></div>
        <div class="as-stat"><div class="v">{{ auditSummary.rate }}%</div><div class="l">命中率</div></div>
        <div class="as-stat"><div class="v">{{ auditSummary.unhit }}</div><div class="l">未命中</div></div>
        <div class="audit-actions">
          <button class="btn btn-sm primary" :disabled="auditLoading" @click="loadAudit" aria-label="重新体检">
            <Icon name="refresh" :size="14" />{{ auditLoading ? '体检中…' : '重新体检' }}
          </button>
        </div>
      </div>
      <div class="audit-note">基于当前连接样本，不代表历史从未命中</div>
    </div>

    <div v-if="auditError" class="section">
      <div class="empty" data-no-i18n>{{ auditError }}</div>
    </div>
    <div v-else-if="!audit" class="section">
      <div class="empty">暂无规则数据，启动内核并产生连接后再体检</div>
    </div>

    <template v-else>
      <!-- 规则体检 2.0：流量账本归因（真实命中次数 / 流量 / 0 命中可删 / 顺序可疑 / 可合并） -->
      <div class="section">
        <div class="section-header">流量归因（规则体检 2.0）</div>
        <div class="group fa-card">
          <div class="fa-sum">
            <span>账本样本 <b>{{ flowAttrSummary.records }}</b> 条</span>
            <span>已归因 <b>{{ flowAttrSummary.matched }}</b></span>
            <span>未归因 <b>{{ flowAttrSummary.unmatched }}</b></span>
            <span>流量 <b>{{ fmtBytes(Number(flowAttrSummary.bytes) || 0) }}</b></span>
          </div>
          <div v-if="!flowAttrSummary.records" class="fa-note">暂无账本样本：先产生连接并断开（流量账本自动记账），再回来体检即可看到每条规则的真实命中与流量</div>
          <div v-else-if="!flowSuggestions.length" class="fa-note">账本里暂未发现 0 命中 / 顺序可疑 / 可合并的规则</div>
          <div v-if="deleteSuggestions.length || lastApply" class="fa-actions">
            <button v-if="deleteSuggestions.length" class="btn btn-sm primary" :disabled="applyBusy" @click="askApplyDeletes" aria-label="应用删除建议">
              <Icon name="trash" :size="14" />{{ applyBusy ? '清理中…' : `应用删除建议（${deleteSuggestions.length} 条）` }}
            </button>
            <button v-if="lastApply" class="btn btn-sm" :disabled="rollbackBusy" @click="rollbackLastApply" aria-label="回滚本次清理">
              <Icon name="clock" :size="14" />{{ rollbackBusy ? '回滚中…' : '回滚本次清理' }}
            </button>
          </div>
          <div v-if="lastApply" class="fa-note">已清理 {{ lastApply.removedCount }} 条自定义规则（快照 {{ String(lastApply.snapshotId || '').slice(0, 12) }}）；仅删除「自定义规则」里的匹配项，内置/场景/规则集不受影响</div>
        </div>
      </div>

      <div v-if="flowRecommendations.length" class="section">
        <div class="section-header">规则推荐（流量账本驱动 · {{ flowRecommendations.length }}）</div>
        <div class="group">
          <div v-for="r in flowRecommendations" :key="'rec-' + r.id" class="audit-row">
            <div class="audit-row-head">
              <span class="audit-action order" data-no-i18n>建议新增</span>
              <span class="audit-type" data-no-i18n>{{ r.type }}</span>
              <span class="audit-payload" data-no-i18n>{{ r.payload }}</span>
              <span class="audit-proxy" data-no-i18n>{{ r.proxy }}</span>
            </div>
            <div class="audit-meta">
              <span class="audit-label">依据</span>
              <span data-no-i18n>{{ r.reason }}</span>
            </div>
          </div>
        </div>
      </div>

      <div v-if="orderSuggestions.length" class="section">
        <div class="section-header">顺序可疑（{{ orderSuggestions.length }}）</div>
        <div class="group">
          <div v-for="s in orderSuggestions" :key="'fo' + s.index" class="audit-row">
            <div class="audit-row-head">
              <span class="audit-action order" data-no-i18n>{{ actionText(s.action) }}</span>
              <span class="audit-type" data-no-i18n>#{{ s.index }} {{ s.type }}</span>
              <span class="audit-payload" data-no-i18n>{{ s.payload }}</span>
              <span class="audit-proxy" data-no-i18n>{{ s.proxy }}</span>
            </div>
            <div class="audit-meta">
              <span class="audit-label">依据</span>
              <span data-no-i18n>{{ flowSugMeta(s) }}</span>
            </div>
            <div class="audit-meta">
              <span class="audit-label">原因</span>
              <span data-no-i18n>{{ s.reason }}</span>
            </div>
          </div>
        </div>
      </div>

      <div v-if="mergeSuggestions.length" class="section">
        <div class="section-header">可合并（{{ mergeSuggestions.length }}）</div>
        <div class="group">
          <div v-for="s in mergeSuggestions" :key="'fm' + s.index" class="audit-row">
            <div class="audit-row-head">
              <span class="audit-action merge" data-no-i18n>{{ actionText(s.action) }}</span>
              <span class="audit-type" data-no-i18n>#{{ s.index }} {{ s.type }}</span>
              <span class="audit-payload" data-no-i18n>{{ s.payload }}</span>
              <span class="audit-proxy" data-no-i18n>{{ s.proxy }}</span>
            </div>
            <div class="audit-meta">
              <span class="audit-label">依据</span>
              <span data-no-i18n>{{ flowSugMeta(s) }}</span>
            </div>
            <div class="audit-meta">
              <span class="audit-label">原因</span>
              <span data-no-i18n>{{ s.reason }}</span>
            </div>
          </div>
        </div>
      </div>

      <div v-if="deleteSuggestions.length" class="section">
        <div class="section-header">可删 · 0 命中（{{ deleteSuggestions.length }}）</div>
        <div class="group">
          <div v-for="s in deleteSuggestions" :key="'fd' + s.index" class="audit-row">
            <div class="audit-row-head">
              <span class="audit-action delete" data-no-i18n>{{ actionText(s.action) }}</span>
              <span class="audit-type" data-no-i18n>#{{ s.index }} {{ s.type }}</span>
              <span class="audit-payload" data-no-i18n>{{ s.payload }}</span>
              <span class="audit-proxy" data-no-i18n>{{ s.proxy }}</span>
            </div>
            <div class="audit-meta">
              <span class="audit-label">依据</span>
              <span data-no-i18n>{{ flowSugMeta(s) }}</span>
            </div>
            <div class="audit-meta">
              <span class="audit-label">原因</span>
              <span data-no-i18n>{{ s.reason }}</span>
            </div>
          </div>
        </div>
      </div>

      <div class="section">
        <div class="section-header">未命中规则</div>
        <div class="group">
          <div v-if="!audit.unhit || !audit.unhit.length" class="empty">暂无未命中规则</div>
          <div v-for="e in audit.unhit" :key="'u' + e.index" class="audit-row">
            <div class="audit-row-head">
              <span class="audit-type" data-no-i18n>{{ e.type }}</span>
              <span class="audit-payload" data-no-i18n>{{ e.payload }}</span>
              <span class="audit-proxy" data-no-i18n>{{ e.proxy }}</span>
            </div>
            <div class="audit-meta">
              <span class="audit-label">置信度</span>
              <span data-no-i18n>{{ confidenceText(e.confidence) }}</span>
              <span v-if="reasonOf(e)" class="audit-label">原因</span>
              <span v-if="reasonOf(e)" data-no-i18n>{{ reasonOf(e) }}</span>
            </div>
          </div>
        </div>
      </div>

      <div class="section">
        <div class="section-header">被遮挡规则</div>
        <div class="group">
          <div v-if="!audit.shadowed || !audit.shadowed.length" class="empty">暂无被遮挡规则</div>
          <div v-for="e in audit.shadowed" :key="'s' + e.index" class="audit-row">
            <div class="audit-row-head">
              <span class="audit-type" data-no-i18n>{{ e.type || e.rule }}</span>
              <span class="audit-payload" data-no-i18n>{{ e.payload }}</span>
              <span class="audit-proxy" data-no-i18n>{{ e.proxy }}</span>
            </div>
            <div class="audit-meta">
              <span class="audit-label">被上方规则</span>
              <span data-no-i18n>#{{ e.shadowedBy }}</span>
              <span v-if="reasonOf(e)" class="audit-label">原因</span>
              <span v-if="reasonOf(e)" data-no-i18n>{{ reasonOf(e) }}</span>
            </div>
          </div>
        </div>
      </div>

      <div class="section">
        <div class="section-header">规则冲突</div>
        <div class="group">
          <div v-if="!audit.conflicts || !audit.conflicts.length" class="empty">暂无规则冲突</div>
          <div v-for="(c, i) in audit.conflicts" :key="'c' + i" class="audit-row">
            <div class="audit-row-head">
              <span class="audit-payload" data-no-i18n>{{ c.payload }}</span>
              <span class="audit-proxy" data-no-i18n>{{ (c.proxies || []).join(' / ') }}</span>
            </div>
            <div class="audit-meta">
              <span class="audit-label">序号</span>
              <span data-no-i18n>{{ (c.indexes || []).join(', ') }}</span>
              <span v-if="reasonOf(c)" class="audit-label">原因</span>
              <span v-if="reasonOf(c)" data-no-i18n>{{ reasonOf(c) }}</span>
            </div>
          </div>
        </div>
      </div>

      <div class="section">
        <div class="section-header">精简建议</div>
        <div class="group">
          <div v-if="!audit.suggestions || !audit.suggestions.length" class="empty">暂无精简建议</div>
          <div v-for="(g, i) in audit.suggestions" :key="'g' + i" class="audit-row">
            <div class="audit-row-head">
              <span class="audit-action" :class="g.action" data-no-i18n>{{ actionText(g.action) }}</span>
              <span class="audit-type" data-no-i18n>{{ g.type }}</span>
              <span class="audit-payload" data-no-i18n>{{ g.payload }}</span>
              <span class="audit-proxy" data-no-i18n>{{ g.proxy }}</span>
            </div>
            <div v-if="reasonOf(g)" class="audit-meta">
              <span class="audit-label">原因</span>
              <span data-no-i18n>{{ reasonOf(g) }}</span>
            </div>
          </div>
        </div>
      </div>

      <div class="section">
        <div class="section-header">写操作审计</div>
        <div class="group">
          <div v-if="!auditTrail.length" class="empty">暂无写操作记录</div>
          <div v-for="e in auditTrail" :key="'al' + e.id" class="audit-row">
            <div class="audit-row-head">
              <span class="tl-time" data-no-i18n>{{ fmtTime(e.ts) }}</span>
              <span class="audit-payload" data-no-i18n>{{ auditActionText(e.action) }}</span>
            </div>
            <div v-if="e.detail" class="audit-meta">
              <span data-no-i18n>{{ e.detail }}</span>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>

  <!-- 网络时间线 -->
  <div v-if="tab === 'timeline'">
    <div class="section">
      <div class="tl-chips">
        <button v-for="t in TL_TYPES" :key="t.id" class="chip" :class="{ active: tlType === t.id }"
          @click="tlType = t.id; loadTimeline()" :aria-label="t.label">{{ t.label }}</button>
      </div>
    </div>

    <div class="search-wrap">
      <span class="search-icon"><Icon name="search" :size="16" /></span>
      <input class="search-input" v-model="tlQ" placeholder="搜索事件标题或详情" aria-label="搜索事件" @keydown.enter="loadTimeline" />
      <button class="tl-tool-btn" @click="loadTimeline" aria-label="刷新"><Icon name="refresh" :size="15" /></button>
      <button class="tl-tool-btn" @click="clearTimeline" aria-label="清空"><Icon name="trash" :size="15" /></button>
    </div>

    <div class="section">
      <div class="group tl-summary">
        <div class="as-stat"><div class="v">{{ tlSummary.total ?? tlEvents.length }}</div><div class="l">事件总数</div></div>
        <div class="as-stat"><div class="v">{{ tlSummary.alerts || 0 }}</div><div class="l">告警</div></div>
        <div class="as-stat"><div class="v sm" data-no-i18n>{{ tlSummary.lastExitIp || '—' }}</div><div class="l">最近出口 IP</div></div>
        <div class="as-stat"><div class="v sm" data-no-i18n>{{ tlSummary.lastMode || '—' }}</div><div class="l">当前模式</div></div>
      </div>
    </div>

    <div class="section">
      <div class="group">
        <div v-if="!tlEvents.length" class="empty">暂无事件</div>
        <div v-for="ev in tlEvents" :key="ev.id" class="tl-row">
          <div class="tl-row-head">
            <span class="tl-time" data-no-i18n>{{ fmtTime(ev.ts) }}</span>
            <span class="tl-badge" :class="ev.level" data-no-i18n>{{ ev.type }}</span>
            <span class="tl-title" data-no-i18n>{{ ev.title }}</span>
          </div>
          <div v-if="ev.detail" class="row-sub tl-detail" data-no-i18n>{{ ev.detail }}</div>
        </div>
      </div>
    </div>
  </div>

  <!-- 配置快照 -->
  <div v-if="tab === 'snapshots'">
    <div class="section">
      <div class="group snap-capture">
        <input class="field" v-model="snapLabel" placeholder="快照标签（可选）" aria-label="快照标签" />
        <button class="btn btn-sm primary" :disabled="snapBusy" @click="capture" aria-label="创建快照">
          {{ snapBusy ? '创建中…' : '创建快照' }}
        </button>
      </div>
    </div>

    <div class="section">
      <div class="group snap-compare">
        <div class="row-sub">快照间对比</div>
        <IosSelect v-model="diffFrom" label="从快照">
          <option value="">选择快照</option>
          <option v-for="s in snaps" :key="s.id" :value="s.id">{{ s.label || s.id }}</option>
        </IosSelect>
        <IosSelect v-model="diffTo" label="到快照">
          <option value="current">当前配置</option>
          <option v-for="s in snaps" :key="s.id" :value="s.id">{{ s.label || s.id }}</option>
        </IosSelect>
        <button class="btn btn-sm" @click="diffTwo" aria-label="对比">对比</button>
      </div>
    </div>

    <div class="section">
      <div class="group">
        <div v-if="!snaps.length" class="empty">暂无配置快照，点击上方按钮创建</div>
        <div v-for="s in snaps" :key="s.id" class="snap-row">
          <div class="snap-main">
            <div class="snap-label" data-no-i18n>{{ snapName(s) }}</div>
            <div class="row-sub snap-meta">
              <span data-no-i18n>{{ fmtTime(s.createdAt) }}</span>
              <span class="sep">·</span>
              <span data-no-i18n>{{ (s.files || []).length }} 个文件</span>
              <span class="sep">·</span>
              <span data-no-i18n>{{ fmtBytes(s.totalBytes || 0) }}</span>
            </div>
            <div v-if="s.reason" class="row-sub" data-no-i18n>来源：{{ s.reason }}</div>
          </div>
          <div class="snap-actions">
            <button class="snap-btn" @click="diffWithCurrent(s)" aria-label="与当前对比"><Icon name="swap" :size="15" /></button>
            <button class="snap-btn" @click="rollbackTarget = s" aria-label="回滚"><Icon name="clock" :size="15" /></button>
            <button class="snap-btn danger" @click="deleteTarget = s" aria-label="删除"><Icon name="trash" :size="15" /></button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="diff" class="section">
      <div class="group">
        <div class="diff-head">
          <span class="row-title">变更文件</span>
          <span class="diff-stats">新增 {{ diff.added || 0 }} · 删除 {{ diff.removed || 0 }}</span>
        </div>
        <div v-if="!diff.files || !diff.files.length" class="empty">两个配置一致，无变更</div>
        <div v-for="f in diff.files" :key="f.name" class="diff-file">
          <div class="diff-file-name" data-no-i18n>{{ f.name }}</div>
          <div class="diff-code">
            <div v-for="(ln, i) in f.lines" :key="i" class="diff-line" :class="ln.type" data-no-i18n>
              <span class="diff-sign">{{ ln.type === 'add' ? '+' : ln.type === 'del' ? '-' : ' ' }}</span>
              <span class="diff-text">{{ ln.text }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>

  <ConfirmSheet :open="!!rollbackTarget" title="回滚快照"
    :message="'将恢复到快照「' + snapName(rollbackTarget) + '」，当前改动会先自动备份。'"
    confirm-text="回滚" @cancel="rollbackTarget = null" @confirm="confirmRollback" />
  <ConfirmSheet :open="!!deleteTarget" title="删除快照"
    :message="'将删除快照「' + snapName(deleteTarget) + '」，此操作不可撤销。'"
    confirm-text="删除" @cancel="deleteTarget = null" @confirm="confirmDelete" />
  <ConfirmSheet :open="!!applyTarget" title="应用删除建议"
    :message="'将从「自定义规则」中删除 ' + (applyTarget ? applyTarget.indexes.length : 0) + ' 条 0 命中规则；删除前会自动创建配置快照，可一键回滚。'"
    confirm-text="清理" @cancel="applyTarget = null" @confirm="confirmApplyCleanup" />
</template>

<style scoped>
.audit-summary { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 14px 14px; }
.as-stat { flex: 1; min-width: 56px; text-align: center; }
.as-stat .v { font-size: 17px; font-weight: 600; font-variant-numeric: tabular-nums; }
.as-stat .v.sm { font-size: 13px; }
.as-stat .l { font-size: 11px; color: var(--secondary); margin-top: 2px; }
.audit-actions { flex: none; }
.audit-actions .btn { display: inline-flex; align-items: center; gap: 5px; }
.audit-note { margin: 8px 14px 0; font-size: 11.5px; color: var(--tertiary); line-height: 1.45; }

.audit-row { padding: 11px 14px; border-bottom: 0.5px solid var(--lg-line-outer); }
.audit-row:last-child { border-bottom: none; }
.audit-row-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
.audit-type { font-size: 11px; font-weight: 700; color: var(--blue); background: color-mix(in srgb, var(--blue) 12%, transparent); padding: 1px 6px; border-radius: 5px; }
.audit-payload { font-size: 13.5px; font-weight: 600; overflow-wrap: anywhere; }
.audit-proxy { font-size: 12px; color: var(--secondary); }
.audit-action { font-size: 11px; font-weight: 700; padding: 1px 7px; border-radius: 5px; }
.audit-action.delete { color: var(--red); background: var(--red-tint); }
.audit-action.merge { color: var(--blue); background: color-mix(in srgb, var(--blue) 12%, transparent); }
.audit-action.observe { color: var(--secondary); background: var(--lg-surface-soft); }
.audit-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 6px; margin-top: 4px; font-size: 12px; color: var(--secondary); }
.audit-label { color: var(--tertiary); }

.search-wrap { display: flex; align-items: center; gap: 6px; }
.search-wrap .search-input { flex: 1; }
.tl-chips { display: flex; flex-wrap: wrap; gap: 7px; }
.chip {
  border: 0.5px solid var(--card-edge); background: var(--card); color: var(--secondary);
  border-radius: 999px; padding: 5px 12px; font-size: 12.5px; font-weight: 500; cursor: pointer; font-family: inherit;
}
.chip.active { background: var(--accent); color: var(--on-accent); border-color: transparent; }
.tl-tool-btn {
  flex: none; border: none; background: transparent; color: var(--secondary);
  width: 32px; height: 32px; border-radius: 9px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
}
.tl-tool-btn:active { opacity: 0.55; }
.tl-summary { display: flex; flex-wrap: wrap; gap: 8px 16px; padding: 12px 14px; }
.tl-row { padding: 10px 14px; border-bottom: 0.5px solid var(--lg-line-outer); }
.tl-row:last-child { border-bottom: none; }
.tl-row-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
.tl-time { font-size: 12px; color: var(--tertiary); font-variant-numeric: tabular-nums; }
.tl-badge {
  font-size: 10.5px; font-weight: 700; letter-spacing: 0.02em; padding: 1px 6px; border-radius: 5px;
  color: var(--blue); background: color-mix(in srgb, var(--blue) 12%, transparent);
}
.tl-badge.warn { color: var(--orange); background: color-mix(in srgb, var(--orange) 16%, transparent); }
.tl-badge.error { color: var(--red); background: var(--red-tint); }
.tl-title { font-size: 13.5px; font-weight: 600; overflow-wrap: anywhere; }
.tl-detail { margin-top: 3px; overflow-wrap: anywhere; }

.snap-capture { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 12px 14px; }
.snap-capture .field { flex: 1; min-width: 140px; }
.snap-compare { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 12px 14px; }
.snap-compare .row-sub { flex: 1 1 100%; }
.snap-compare .ios-select { flex: 1; min-width: 130px; }
.snap-row { display: flex; align-items: flex-start; gap: 10px; padding: 11px 14px; border-bottom: 0.5px solid var(--lg-line-outer); }
.snap-row:last-child { border-bottom: none; }
.snap-main { flex: 1; min-width: 0; }
.snap-label { font-size: 14px; font-weight: 600; overflow-wrap: anywhere; }
.snap-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 6px; margin-top: 3px; }
.snap-meta .sep { color: var(--tertiary); }
.snap-actions { flex: none; display: flex; gap: 6px; }
.snap-btn {
  width: 30px; height: 30px; border: none; border-radius: 9px; background: var(--lg-surface-soft);
  color: var(--blue); display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
}
.snap-btn.danger { color: var(--red); }
.snap-btn:active { opacity: 0.55; }

.diff-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 11px 14px 4px; }
.diff-stats { font-size: 12px; color: var(--secondary); font-variant-numeric: tabular-nums; }
.diff-file { padding: 8px 14px 4px; }
.diff-file-name { font-size: 12.5px; font-weight: 600; margin-bottom: 6px; overflow-wrap: anywhere; }
.diff-code {
  background: var(--lg-surface-soft); border-radius: 10px; padding: 8px 10px;
  overflow-x: auto; font-family: monospace; font-size: 12px; line-height: 1.55;
}
.diff-line { display: flex; gap: 8px; white-space: pre; }
.diff-line .diff-sign { flex: none; width: 12px; text-align: center; }
.diff-line.add .diff-text { color: var(--green); }
.diff-line.del .diff-text { color: var(--red); }
.diff-line.same .diff-text { color: var(--secondary); }

.fa-card { padding: 12px 14px; }
.fa-sum { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 12px; color: var(--secondary); }
.fa-sum b { color: var(--primary, inherit); font-variant-numeric: tabular-nums; }
.fa-note { font-size: 11.5px; color: var(--tertiary); margin-top: 8px; line-height: 1.5; }
.fa-actions { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.fa-actions .btn { display: inline-flex; align-items: center; gap: 4px; }
.audit-action.order { color: var(--orange, #ff9500); }
</style>
