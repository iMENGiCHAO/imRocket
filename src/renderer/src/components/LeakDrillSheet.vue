<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { S, toast, refreshLeakLatest } from '../state'
import AppSheet from './AppSheet.vue'
import { probeWebRtcLeak } from '../leak-webrtc'

interface LeakCheck {
  id: string
  title: string
  status: 'pass' | 'warn' | 'fail' | 'skip'
  summary: string
  detail?: string
  evidence?: Record<string, any>
  ms: number
}
interface LeakReport {
  id: string
  ts: number
  grade: 'ok' | 'warn' | 'fail'
  score: number
  summary: string
  checks: LeakCheck[]
  env: any
}

const props = withDefaults(defineProps<{ autoRun?: boolean }>(), { autoRun: false })
const emit = defineEmits<{ (e: 'close'): void }>()

const history = ref<LeakReport[]>([])
const current = ref<LeakReport | null>(null)
const busy = ref(false)
const confirmClear = ref(false)
let clearTimer: ReturnType<typeof setTimeout> | null = null

/** 历史落盘为旧→新顺序，列表倒序展示（最新在最前） */
const historyView = computed(() => [...history.value].reverse())

function gradeLabel(g: string): string {
  return g === 'ok' ? '通过' : g === 'warn' ? '有提醒' : g === 'fail' ? '发现风险' : g
}
function gradeClass(g: string): string {
  return g === 'ok' ? 'fast' : g === 'warn' ? 'mid' : g === 'fail' ? 'slow' : ''
}
function statusLabel(s: string): string {
  return s === 'pass' ? '通过' : s === 'warn' ? '提醒' : s === 'fail' ? '风险' : s === 'skip' ? '未执行' : s
}

function fmtTime(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const sameDay = d.toDateString() === new Date().toDateString()
  if (sameDay) return hh + ':' + mm
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const dy = String(d.getDate()).padStart(2, '0')
  return mo + '-' + dy + ' ' + hh + ':' + mm
}

const envParts = computed(() => {
  const e = current.value?.env
  if (!e) return ''
  const parts: string[] = []
  if (e.directIp) parts.push('直连 ' + e.directIp)
  if (e.proxyIp) parts.push('代理 ' + e.proxyIp)
  if (e.proxyLoc) parts.push(String(e.proxyLoc))
  if (e.mixedPort) parts.push('混合端口 ' + e.mixedPort)
  return parts.join(' · ')
})

function evidenceEntries(ev: Record<string, any> | undefined): Array<[string, string]> {
  if (!ev || typeof ev !== 'object') return []
  return Object.entries(ev).slice(0, 4).map(([k, v]) => [k, formatEvidence(v)])
}
function formatEvidence(v: any): string {
  if (v == null) return '—'
  if (Array.isArray(v)) return v.join(', ')
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

async function loadHistory(): Promise<void> {
  try {
    const list = await window.api.leakDrillHistory()
    history.value = Array.isArray(list) ? (list as LeakReport[]) : []
    if (!current.value && history.value.length) current.value = history.value[history.value.length - 1]
  } catch { /* 保留上次结果 */ }
  void refreshLeakLatest()
}

async function runDrill(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    const wr = await probeWebRtcLeak({ timeoutMs: 4000 }).catch(() => null)
    const report = await window.api.runLeakDrill(wr || undefined)
    if (report) current.value = report as LeakReport
    await loadHistory()
  } catch (e: any) {
    toast('演练失败：' + (e.message || e), true)
  } finally {
    busy.value = false
  }
}

function selectReport(r: LeakReport): void {
  current.value = r
}

async function copyReport(): Promise<void> {
  if (!current.value) return
  try {
    const id = current.value.id
    const md = await window.api.leakDrillMarkdown(id)
    let copied = false
    try { await navigator.clipboard.writeText(md); copied = true } catch { /* 窗口未聚焦时改走主进程剪贴板 */ }
    if (!copied) copied = await window.api.copyLeakDrillMarkdown(id)
    if (!copied) throw new Error('剪贴板写入失败')
    toast('已复制 Markdown 报告')
  } catch (e: any) {
    toast('复制失败：' + (e.message || e), true)
  }
}

function onClear(): void {
  if (!confirmClear.value) {
    confirmClear.value = true
    clearTimer = setTimeout(() => { confirmClear.value = false }, 2500)
    return
  }
  if (clearTimer) { clearTimeout(clearTimer); clearTimer = null }
  confirmClear.value = false
  window.api.clearLeakDrills().then(() => {
    history.value = []
    current.value = null
    S.leakLatest = null
    void refreshLeakLatest()
    toast('已清空演练历史')
  }).catch((e: any) => toast('清空失败：' + (e.message || e), true))
}

onMounted(async () => {
  await loadHistory()
  if (props.autoRun && !current.value) void runDrill()
})
onBeforeUnmount(() => {
  if (clearTimer) clearTimeout(clearTimer)
})
</script>

<template>
  <AppSheet label="泄漏演练" @close="emit('close')">
    <div class="sr-sheet-title">泄漏演练</div>
    <div class="ld-sub">检查出口一致性、DNS 泄漏、WebRTC、IPv6 泄漏与加密 DNS</div>

    <div class="ld-actions">
      <button class="sr-sheet-btn primary" :disabled="busy" @click="runDrill" aria-label="开始泄漏演练">
        {{ busy ? '演练中…' : '开始演练' }}
      </button>
      <button class="sr-sheet-btn" :disabled="!current || busy" @click="copyReport" aria-label="复制演练报告">复制报告</button>
      <button class="sr-sheet-btn danger" :disabled="!history.length" @click="onClear"
        :aria-label="confirmClear ? '再次点击确认清空' : '清空演练历史'">
        {{ confirmClear ? '再次点击确认清空' : '清空历史' }}
      </button>
    </div>

    <div v-if="current" class="ld-card" :data-report-grade="current.grade">
      <div class="ld-card-head">
        <span class="pill" :class="gradeClass(current.grade)">{{ gradeLabel(current.grade) }}</span>
        <span class="ld-score">{{ current.score }} 分</span>
      </div>
      <div class="ld-summary">{{ current.summary }}</div>
      <div v-if="envParts" class="ld-env">{{ envParts }}</div>

      <div class="ld-checks">
        <div v-for="c in current.checks" :key="c.id" class="ld-check" :data-check-id="c.id" :data-status="c.status">
          <span class="ld-dot" :class="c.status" aria-hidden="true"></span>
          <div class="ld-check-main">
            <div class="ld-check-title">{{ c.title }}<span class="ld-ms">{{ c.ms }} ms</span></div>
            <div class="row-sub">{{ c.summary }}</div>
            <div v-if="c.detail" class="row-sub ld-detail">{{ c.detail }}</div>
            <div v-if="evidenceEntries(c.evidence).length" class="ld-evidence">
              <code v-for="[k, v] in evidenceEntries(c.evidence)" :key="k">{{ k }}: {{ v }}</code>
            </div>
          </div>
          <span class="ld-status" :class="c.status">{{ statusLabel(c.status) }}</span>
        </div>
      </div>
    </div>

    <div v-if="!current && !history.length" class="ld-empty">
      还没有演练记录。点击「开始演练」检查当前网络是否泄漏真实出口或 DNS。
    </div>

    <div v-if="history.length" class="ld-history" aria-label="演练历史">
      <div class="ld-h-title">历史记录</div>
      <button v-for="h in historyView" :key="h.id" class="ld-h-item" :class="{ active: current?.id === h.id }"
        @click="selectReport(h)" :aria-label="'演练历史 ' + fmtTime(h.ts)">
        <span class="ld-h-time">{{ fmtTime(h.ts) }}</span>
        <span class="pill" :class="gradeClass(h.grade)">{{ gradeLabel(h.grade) }}</span>
        <span class="ld-h-score">{{ h.score }} 分</span>
      </button>
    </div>
  </AppSheet>
</template>

<style scoped>
.ld-sub {
  font-size: 13px;
  color: var(--secondary);
  text-align: center;
  padding: 0 24px 12px;
  line-height: 1.4;
}
.ld-actions {
  display: flex;
  gap: 10px;
  padding: 0 16px 12px;
}
.ld-card {
  margin: 0 16px 12px;
  background: var(--card);
  border: 0.5px solid var(--card-border);
  border-radius: var(--card-radius);
  padding: 14px;
}
.ld-card-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}
.ld-score {
  font-size: 16px;
  font-weight: 600;
  color: var(--fg);
  font-variant-numeric: tabular-nums;
}
.ld-summary {
  font-size: 14px;
  color: var(--fg-2);
  line-height: 1.45;
}
.ld-env {
  margin-top: 6px;
  font-size: 12px;
  color: var(--secondary);
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.ld-checks {
  margin-top: 10px;
  border-top: 0.5px solid var(--sep);
}
.ld-check {
  display: flex;
  gap: 10px;
  padding: 10px 0;
  border-bottom: 0.5px solid var(--sep);
}
.ld-check:last-child { border-bottom: none; }
.ld-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-top: 6px;
  flex: none;
  background: var(--tertiary);
}
.ld-dot.pass { background: var(--green); }
.ld-dot.warn { background: var(--orange); }
.ld-dot.fail { background: var(--red); }
.ld-dot.skip { background: var(--tertiary); }
.ld-check-main { flex: 1; min-width: 0; }
.ld-check-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--fg);
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.ld-ms {
  font-size: 11px;
  font-weight: 400;
  color: var(--tertiary);
  font-variant-numeric: tabular-nums;
}
.ld-detail { overflow-wrap: anywhere; }
.ld-evidence {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 8px;
  margin-top: 6px;
}
.ld-evidence code {
  font-size: 11px;
  font-family: "SF Mono", Menlo, monospace;
  color: var(--secondary);
  background: var(--fill);
  border-radius: 6px;
  padding: 2px 6px;
  overflow-wrap: anywhere;
}
.ld-status {
  flex: none;
  font-size: 12px;
  font-weight: 600;
  align-self: flex-start;
  margin-top: 2px;
}
.ld-status.pass { color: var(--green); }
.ld-status.warn { color: var(--mid-text); }
.ld-status.fail { color: var(--red); }
.ld-status.skip { color: var(--tertiary); }
.ld-empty {
  margin: 0 16px 12px;
  padding: 18px 16px;
  background: var(--card);
  border: 0.5px solid var(--card-border);
  border-radius: var(--card-radius);
  font-size: 13px;
  color: var(--secondary);
  line-height: 1.5;
  text-align: center;
}
.ld-history {
  margin: 0 16px 16px;
  background: var(--card);
  border: 0.5px solid var(--card-border);
  border-radius: var(--card-radius);
  overflow: hidden;
}
.ld-h-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--secondary);
  padding: 10px 14px 6px;
}
.ld-h-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 14px;
  background: transparent;
  border: none;
  border-top: 0.5px solid var(--sep);
  cursor: pointer;
  text-align: left;
  color: var(--fg);
}
.ld-h-item.active { background: var(--fill); }
.ld-h-time {
  font-size: 13px;
  color: var(--secondary);
  font-variant-numeric: tabular-nums;
  flex: none;
}
.ld-h-score {
  margin-left: auto;
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
</style>
