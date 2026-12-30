<script setup lang="ts">
import FeatureStatusBanner from '../components/FeatureStatusBanner.vue'
import { ref, computed, onMounted, watch } from 'vue'
import { S, loadRules, toast } from '../state'
import Icon from '../components/Icon.vue'
import NavBar from '../components/NavBar.vue'
import AppSheet from '../components/AppSheet.vue'
import IosSelect from '../components/IosSelect.vue'
import { parseSiteRules, SITE_PRESETS, retargetRule, ruleTargetOf, type SiteTarget } from '../site-rules'

const tab = ref<'custom' | 'all' | 'providers'>('custom')
const newRule = ref('')
const custom = ref<string[]>([])
const busy = ref(false)
const advOpen = ref(false)
const siteSheetOpen = ref(false)
const CUSTOM_PREVIEW_COUNT = 6

// 结构化规则编辑器（支持常见规则类型）
const RULE_TYPES = [
  { v: 'DOMAIN-SUFFIX', label: 'DOMAIN-SUFFIX', hint: '域名后缀，如 example.com 命中自身及子域名', ph: 'example.com' },
  { v: 'DOMAIN', label: 'DOMAIN', hint: '精确匹配单个域名', ph: 'www.example.com' },
  { v: 'DOMAIN-KEYWORD', label: 'DOMAIN-KEYWORD', hint: '域名关键词', ph: 'google' },
  { v: 'DOMAIN-WILDCARD', label: 'DOMAIN-WILDCARD', hint: '域名通配符，支持 * 与 ?', ph: '*.example.com' },
  { v: 'DOMAIN-REGEX', label: 'DOMAIN-REGEX', hint: '域名的正则表达式', ph: '^(.+\\.)?example\\.(com|net)$' },
  { v: 'GEOSITE', label: 'GEOSITE', hint: '按 geosite 分类匹配，如 cn / geolocation-cn / category-ads-all', ph: 'cn' },
  { v: 'GEOIP', label: 'GEOIP', hint: '按国家/地区 IP 库匹配，如 CN', ph: 'CN' },
  { v: 'IP-CIDR', label: 'IP-CIDR', hint: 'IPv4 网段', ph: '192.168.0.0/16' },
  { v: 'IP-CIDR6', label: 'IP-CIDR6', hint: 'IPv6 网段', ph: 'fc00::/7' },
  { v: 'IP-ASN', label: 'IP-ASN', hint: '按 ASN 编号分流（需 ASN.mmdb 数据库，已随应用内置）', ph: '56040' },
  { v: 'DST-PORT', label: 'DST-PORT', hint: '目标端口，支持 80/443/8000-9000', ph: '443' },
  { v: 'SRC-PORT', label: 'SRC-PORT', hint: '来源端口', ph: '12345' },
  { v: 'AND', label: 'AND', hint: '逻辑与，子规则写成 ((DOMAIN,a.com),(DST-PORT,443))', ph: '((DOMAIN,a.com),(DST-PORT,443))' },
  { v: 'OR', label: 'OR', hint: '逻辑或，子规则写成 ((DOMAIN,a.com),(DOMAIN,b.com))', ph: '((DOMAIN,a.com),(DOMAIN,b.com))' },
  { v: 'NOT', label: 'NOT', hint: '逻辑非，子规则写成 ((DOMAIN,a.com))', ph: '((DOMAIN,a.com))' },
  { v: 'PROCESS-NAME', label: 'PROCESS-NAME', hint: '按进程名匹配（桌面端用进程名，如 curl / Google Chrome）', ph: 'curl' },
  { v: 'IN-TYPE', label: 'IN-TYPE', hint: '按入站类型匹配，如 HTTP / SOCKS / TUN', ph: 'HTTP' },
  { v: 'MATCH', label: 'MATCH', hint: '兜底规则，命中剩余全部流量（无需填内容）', ph: '（无需填写内容）' },
  { v: 'USER-AGENT', label: 'USER-AGENT（MITM）', hint: 'mihomo 不支持该类型：保存后自动降级到 MITM 层按 UA 通配拒绝，仅支持 REJECT 类策略', ph: 'MicroMessenger*', mitm: true },
  { v: 'URL-REGEX', label: 'URL-REGEX（MITM）', hint: 'mihomo 不支持该类型：保存后自动降级到 MITM 层按 URL 正则拒绝，仅支持 REJECT 类策略', ph: '^https?://.+/item.+', mitm: true }
]
const RULE_TARGETS = [
  { v: 'PROXY', label: 'PROXY（走代理）' },
  { v: 'DIRECT', label: 'DIRECT（直连）' },
  { v: 'REJECT', label: 'REJECT（拒绝）' },
  { v: 'REJECT-DROP', label: 'REJECT-DROP（静默丢弃）' },
  { v: 'REJECT-IMG', label: 'REJECT-IMG（MITM 丢弃图片）' },
  { v: 'REJECT-VIDEO', label: 'REJECT-VIDEO（MITM 丢弃视频）' },
  { v: 'REJECT-TINYGIF', label: 'REJECT-TINYGIF（MITM 返回 1px GIF）' },
  { v: 'REJECT-DICT', label: 'REJECT-DICT（MITM 返回 {}）' },
  { v: 'REJECT-ARRAY', label: 'REJECT-ARRAY（MITM 返回 []）' },
  { v: 'REJECT-200', label: 'REJECT-200（MITM 返回空 200）' }
]
const ruleType = ref('DOMAIN-SUFFIX')
const rulePayload = ref('')
const ruleTarget = ref('PROXY')
const ruleNoResolve = ref(false)
const ruleExtended = ref(false)
const rulePre = ref(false)
const ruleMeta = computed(() => RULE_TYPES.find(t => t.v === ruleType.value) || RULE_TYPES[0])
const canExtended = computed(() => ['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-WILDCARD', 'DOMAIN-REGEX'].includes(ruleType.value))
const canNoResolve = computed(() => ['GEOIP', 'IP-CIDR', 'IP-CIDR6', 'IP-ASN', 'GEOSITE'].includes(ruleType.value))
const canPre = computed(() => /^REJECT/i.test(ruleTarget.value))
const ruleFlags = computed(() => [
  ...(canNoResolve.value && ruleNoResolve.value ? ['no-resolve'] : []),
  ...(canExtended.value && ruleExtended.value ? ['extended-matching'] : []),
  ...(canPre.value && rulePre.value ? ['pre-matching'] : [])
])
const rulePreview = computed(() => {
  const base = ruleType.value === 'MATCH'
    ? 'MATCH,' + ruleTarget.value
    : ruleType.value + ',' + (rulePayload.value.trim() || ruleMeta.value.ph) + ',' + ruleTarget.value
  return [base, ...ruleFlags.value].join(',')
})

function isMitmRule(r: string): boolean {
  return /^(USER-AGENT|URL-REGEX)\s*,/i.test(r) || /,\s*REJECT-(IMG|VIDEO|TINYGIF|DICT|ARRAY|200|NO-DROP)\s*$/i.test(r)
}
function errText(e: any): string {
  return String(e?.message || e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
}

// 规则集（mihomo rule-providers）
const providers = ref<any[]>([])
const providerHits = ref<Record<string, any>>({})
const rpName = ref('')
const rpUrl = ref('')
const rpBehavior = ref<'classical' | 'domain' | 'ipcidr'>('classical')
const rpInterval = ref(86400)
const rpTarget = ref('PROXY')
const rpBusy = ref(false)
const providerBusy = ref('')

const allRules = computed(() => S.rules || [])

const KNOWN_TYPES = new Set([...RULE_TYPES.map(t => t.v), 'PROCESS-PATH', 'RULE-SET', 'NETWORK'])
const MITM_REJECT_TARGETS = new Set(['REJECT', 'REJECT-DROP', 'REJECT-200', 'REJECT-NO-DROP'])
const MITM_TARGETS = new Set(['REJECT-IMG', 'REJECT-VIDEO', 'REJECT-TINYGIF', 'REJECT-DICT', 'REJECT-ARRAY', 'REJECT-200', 'REJECT-NO-DROP'])
const DOMAIN_MATCHERS = new Set(['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-WILDCARD', 'DOMAIN-REGEX'])

function buildRule(): string | null {
  const type = ruleType.value
  const target = ruleTarget.value
  const payload = rulePayload.value.trim()
  if (type !== 'MATCH' && !payload) { toast('请填写规则内容，例如域名或网段', true); return null }
  if ((type === 'USER-AGENT' || type === 'URL-REGEX') && !MITM_REJECT_TARGETS.has(target)) {
    toast(type + ' 会降级到 MITM 层执行，目前只支持 REJECT / REJECT-DROP / REJECT-200 / REJECT-NO-DROP 策略', true); return null
  }
  if (MITM_TARGETS.has(target) && !DOMAIN_MATCHERS.has(type)) {
    toast(target + ' 走 MITM 层按 Content-Type 丢弃，只能配合域名类匹配（DOMAIN / DOMAIN-SUFFIX / DOMAIN-KEYWORD / DOMAIN-WILDCARD / DOMAIN-REGEX）', true); return null
  }
  const base = type === 'MATCH' ? 'MATCH,' + target : type + ',' + payload + ',' + target
  return [base, ...ruleFlags.value].join(',')
}

async function persist(next: string[], okMsg = '规则已保存并生效'): Promise<boolean> {
  busy.value = true
  try {
    // 主进程保存前会用 mihomo -t 解析输出文本预校验，非法规则会抛错（不会落库、不会让内核崩溃）
    await window.api.setCustomRules(next)
    custom.value = next
    await loadRules()
    toast(okMsg)
    return true
  } catch (e: any) {
    toast('保存失败：' + errText(e), true)
    return false
  } finally { busy.value = false }
}

// ---- 快速添加站点分流（网站/域名 → 走代理 / 直连 / 拒绝）----
const siteText = ref('')
const siteTarget = ref<SiteTarget>('PROXY')
const siteParsed = computed(() => parseSiteRules(siteText.value, siteTarget.value))
const siteNewRules = computed(() => siteParsed.value.rules.filter((r) => !custom.value.includes(r)))
const sitePreview = computed(() => siteParsed.value.rules.slice(0, 3))
const customQuery = ref('')
const customFilter = ref<'all' | 'proxy' | 'direct' | 'reject' | 'other'>('all')
const customExpanded = ref(false)

type RuleBucket = 'proxy' | 'direct' | 'reject' | 'other'
interface DisplayRule { type: string; payload: string; target: string; mitm: boolean }

function parseDisplayRule(r: string): DisplayRule {
  const parts = String(r || '').split(',')
  const type = (parts[0] || '').trim().toUpperCase()
  const rawTarget = parts.length > 1 ? (parts[parts.length - 1] || '').trim() : ''
  const payload = parts.length > 2 ? parts.slice(1, -1).join(',').trim() : ''
  return { type, payload, target: ruleTargetOf(r) || rawTarget, mitm: isMitmRule(r) }
}

function targetBucket(t: string): RuleBucket {
  const v = String(t || '').trim().toUpperCase()
  if (v === 'DIRECT') return 'direct'
  if (v === 'REJECT' || v.startsWith('REJECT-')) return 'reject'
  if (v === 'PROXY' || v === 'AUTO') return 'proxy'
  return 'other'
}

const customStats = computed(() => {
  const s: Record<RuleBucket, number> = { proxy: 0, direct: 0, reject: 0, other: 0 }
  for (const r of custom.value) s[targetBucket(parseDisplayRule(r).target)] += 1
  return s
})

const customFiltered = computed(() => {
  const q = customQuery.value.trim().toLowerCase()
  return custom.value
    .map((r, idx) => {
      const d = parseDisplayRule(r)
      return { r, idx, d, bucket: targetBucket(d.target) }
    })
    .filter((x) => (customFilter.value === 'all' || x.bucket === customFilter.value) && (!q || x.r.toLowerCase().includes(q)))
})

const isCustomFiltering = computed(() => !!customQuery.value.trim() || customFilter.value !== 'all')
const canExpandCustom = computed(() => !isCustomFiltering.value && customFiltered.value.length > CUSTOM_PREVIEW_COUNT)
const visibleCustom = computed(() => (customExpanded.value || isCustomFiltering.value)
  ? customFiltered.value
  : customFiltered.value.slice(0, CUSTOM_PREVIEW_COUNT))

function setCustomFilter(f: typeof customFilter.value) {
  customFilter.value = f
  customExpanded.value = false
}
function onCustomQueryInput() {
  customExpanded.value = false
}

function fillSitePreset(p: { name: string; domains: string[]; target?: SiteTarget }) {
  if (p.target) siteTarget.value = p.target
  const cur = siteText.value.trim().split(/\n+/).map((x) => x.trim()).filter(Boolean)
  const merged = Array.from(new Set([...cur, ...p.domains]))
  siteText.value = merged.join('\n')
  toast('已填入「' + p.name + '」' + p.domains.length + ' 个域名，策略：' + (p.target === 'DIRECT' ? '直连' : p.target === 'REJECT' ? '拒绝' : '代理'))
}

async function addSiteRules() {
  const parsed = siteParsed.value
  if (!parsed.rules.length) {
    toast(parsed.invalid.length ? '没有识别到有效域名或 URL（示例：youtube.com 或 https://www.google.com）' : '请先输入网站域名或 URL', true)
    return
  }
  const fresh = parsed.rules.filter((r) => !custom.value.includes(r))
  if (!fresh.length) { toast('这些站点分流规则已经存在', true); return }
  const ok = await persist([...custom.value, ...fresh], '已添加 ' + fresh.length + ' 条站点分流' + (parsed.invalid.length ? '（忽略 ' + parsed.invalid.length + ' 项无效内容）' : ''))
  if (ok) { siteText.value = ''; siteSheetOpen.value = false }
}

function customTargetChoices(r: string): string[] {
  const cur = ruleTargetOf(r)
  const base = isMitmRule(r)
    ? ['REJECT', 'REJECT-DROP', 'REJECT-200', 'REJECT-IMG', 'REJECT-VIDEO', 'REJECT-TINYGIF']
    : ['PROXY', 'DIRECT', 'REJECT', 'REJECT-DROP', ...extraTargets.value]
  const out = Array.from(new Set([...base, ...(cur ? [cur] : [])]))
  return out
}

async function changeRuleTarget(idx: number, target: string): Promise<void> {
  const cur = custom.value[idx]
  if (!cur) return
  const next = retargetRule(cur, target)
  if (!next || next === cur) return
  const arr = custom.value.slice()
  arr[idx] = next
  await persist(arr, '规则已改为：' + next)
}

async function addRule() {
  const manual = newRule.value.trim()
  let r = ''
  if (manual) {
    const t = manual.split(',')[0].trim().toUpperCase()
    if (!KNOWN_TYPES.has(t)) {
      toast('规则格式应以 DOMAIN-SUFFIX,example.com,PROXY 这样的类型开头', true); return
    }
    r = manual
  } else {
    const built = buildRule()
    if (!built) return
    r = built
  }
  const ok = await persist([...custom.value, r])
  if (ok) { newRule.value = ''; rulePayload.value = ''; ruleNoResolve.value = false; ruleExtended.value = false; rulePre.value = false }
}

// 自定义规则拖拽排序（顺序即生效优先级，写在内核配置最前面）
const ruleDragFrom = ref<number | null>(null)
const ruleDragOver = ref<number | null>(null)
function onRuleDragStart(e: DragEvent, idx: number) {
  ruleDragFrom.value = idx
  if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(idx)) }
}
function onRuleDragOver(idx: number) {
  if (ruleDragFrom.value !== null && ruleDragFrom.value !== idx) ruleDragOver.value = idx
}
async function onRuleDrop(idx: number) {
  const from = ruleDragFrom.value
  ruleDragFrom.value = null
  ruleDragOver.value = null
  if (from === null || from === idx) return
  const arr = custom.value.slice()
  const moved = arr.splice(from, 1)[0]
  if (moved === undefined) return
  arr.splice(idx > from ? idx - 1 : idx, 0, moved)
  await persist(arr, '规则顺序已保存')
}
function onRuleDragEnd() { ruleDragFrom.value = null; ruleDragOver.value = null }

async function removeRule(i: number) {
  await persist(custom.value.filter((_, idx) => idx !== i))
}

async function doImport() {
  const r = await window.api.importRules()
  if (!r || !r.ok) { if (r && r.message) toast('导入失败：' + r.message, true); return }
  const cr = await window.api.getCustomRules()
  custom.value = Array.isArray(cr) ? cr : []
  await loadRules()
  toast(`导入 ${r.rules.length} 条，新增 ${r.added} 条` + (r.skipped ? `，跳过 ${r.skipped} 行` : ''))
}

async function doExport() {
  const r = await window.api.exportRules('list')
  if (!r) return
  if (r.ok) toast(`已导出 ${r.count} 条规则`)
  else if (r.message) toast('导出失败：' + r.message, true)
}

async function loadProviders() {
  try {
    const r = await window.api.listRuleProviders()
    providers.value = r?.list || []
    providerHits.value = r?.hits || {}
  } catch (e: any) { toast('读取规则集失败：' + (e.message || e), true) }
}

async function addProvider() {
  const name = rpName.value.trim()
  const url = rpUrl.value.trim()
  if (!name || !url) { toast('名称和地址都要填', true); return }
  if (rpBusy.value) return
  rpBusy.value = true
  try {
    const r: any = await window.api.addRuleProvider({ name, url, behavior: rpBehavior.value, interval: rpInterval.value, target: rpTarget.value })
    rpName.value = ''; rpUrl.value = ''
    await Promise.all([loadProviders(), loadRules()])
    toast('已添加规则集「' + name + '」' + (r?.entries ? ' · ' + r.entries + ' 条' : '') + (r?.bytes ? ' · ' + fmtBytes(r.bytes) : ''))
  } catch (e: any) { toast('添加失败：' + errText(e), true) }
  rpBusy.value = false
}

async function removeProvider(name: string) {
  try {
    await window.api.removeRuleProvider(name)
    await Promise.all([loadProviders(), loadRules()])
    toast('已删除规则集「' + name + '」')
  } catch (e: any) { toast('删除失败：' + errText(e), true) }
}

async function updateProvider(name: string) {
  if (providerBusy.value) return
  providerBusy.value = name
  try {
    const r: any = await window.api.updateRuleProvider(name)
    await loadProviders()
    if (r?.ok) {
      if (r.status === 'not-modified') toast('规则集已是最新「' + name + '」')
      else toast('规则集已更新并生效「' + name + '」' + (r.entries ? ' · ' + r.entries + ' 条' : '') + (r.reloadError ? ' · 配置热重载失败：' + r.reloadError : ''))
    } else {
      toast('更新失败「' + name + '」：' + (r?.reason || '未知错误') + (r?.keptOld ? '，已保留旧缓存' : ''))
    }
  } catch (e: any) { toast('更新失败：' + errText(e)) }
  providerBusy.value = ''
}

function hours(n: number): string {
  const s = Number(n) || 0
  if (s < 3600) return Math.max(1, Math.round(s / 60)) + ' 分钟'
  return Math.round(s / 3600) + ' 小时'
}
function fmtBytes(n: number): string {
  const v = Number(n) || 0
  if (v <= 0) return ''
  if (v < 1024) return v + ' B'
  if (v < 1048576) return (v / 1024).toFixed(1) + ' KB'
  return (v / 1048576).toFixed(2) + ' MB'
}
function fmtTime(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (x: number) => String(x).padStart(2, '0')
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
function verifyMeta(p: any): string {
  const bits: string[] = []
  if (Number(p?.entries) > 0) bits.push(Number(p.entries) + ' 条')
  if (Number(p?.bytes) > 0) bits.push(fmtBytes(Number(p.bytes)))
  if (p?.updatedAt) bits.push('校验 ' + fmtTime(p.updatedAt))
  if (p?.sha256) bits.push('SHA-256 ' + String(p.sha256).slice(0, 12))
  return bits.join(' · ')
}

// ---- 替换策略（手册 §替换策略）----
const replacements = ref<{ id?: string; from: string; to: string }[]>([])
const repOpen = ref(false)
const repFrom = ref('PROXY')
const repTo = ref('')
const repBusy = ref(false)
// 当前配置里可选的策略：内置策略 + 代理分组 + 节点（来自内核 /proxies）
const policyChoices = computed<string[]>(() => {
  const names = new Set<string>(['PROXY', 'AUTO', 'DIRECT', 'REJECT', 'REJECT-DROP'])
  const px = S.proxies?.proxies || {}
  for (const [k, v] of Object.entries<any>(px)) {
    if (k === 'GLOBAL') continue
    const t = String(v?.type || '')
    if (['Direct', 'Reject', 'RejectDrop', 'Compatible', 'Pass'].includes(t)) continue
    names.add(k)
  }
  const gs = Array.isArray(S.settings?.groups) ? S.settings.groups : []
  for (const g of gs) if (g?.name) names.add(g.name)
  return [...names]
})

async function loadReplacements() {
  try {
    const st: any = await window.api.getSettings()
    replacements.value = Array.isArray(st?.policyReplacements) ? st.policyReplacements : []
  } catch { /* 保留当前列表 */ }
}

async function saveReplacements(next: { id?: string; from: string; to: string }[], msg = '替换策略已保存并生效') {
  repBusy.value = true
  try {
    await window.api.setSettings({ policyReplacements: next })
    await window.api.applySettings()
    replacements.value = next
    await loadRules()
    toast(msg)
  } catch (e: any) {
    toast('保存失败：' + errText(e), true)
  } finally { repBusy.value = false }
}

async function addReplacement() {
  const f = String(repFrom.value || '').trim()
  const t = String(repTo.value || '').trim()
  if (!f || !t) { toast('查找策略和替换策略都要选', true); return }
  if (f === t) { toast('查找策略与替换策略不能相同', true); return }
  if (replacements.value.some((x) => x.from === f && x.to === t)) { toast('这条替换已存在', true); return }
  await saveReplacements([...replacements.value, { id: 'pr' + Date.now(), from: f, to: t }])
}

async function removeReplacement(i: number) {
  await saveReplacements(replacements.value.filter((_, idx) => idx !== i), '已删除替换策略')
}

// ---- 规则集预览（手册 §预览规则集）----
const previewOpen = ref(false)
const previewBusy = ref('')
const previewData = ref<any>(null)
async function previewProvider(name: string) {
  previewBusy.value = name
  try {
    const r = await window.api.previewRuleProvider(name)
    previewData.value = r
    previewOpen.value = true
  } catch (e: any) { toast('预览失败：' + errText(e), true) }
  previewBusy.value = ''
}

// 规则命中策略可选：内置策略 + 策略组 / 节点
const extraTargets = computed<string[]>(() => {
  // 内核内置项（AUTO/COMPATIBLE/PASS/PASS-RULE 等）不属于分组或节点，不放进动态候选
  const builtin = new Set([...RULE_TARGETS.map((t) => t.v), 'AUTO', 'COMPATIBLE', 'PASS', 'PASS-RULE', 'GLOBAL'])
  const px = S.proxies?.proxies || {}
  const out: string[] = []
  const seen = new Set<string>(builtin)
  for (const [k, v] of Object.entries<any>(px)) {
    if (seen.has(k)) continue
    const t = String(v?.type || '')
    if (['Direct', 'Reject', 'RejectDrop', 'Compatible', 'Pass'].includes(t)) continue
    seen.add(k); out.push(k)
  }
  const gs = Array.isArray(S.settings?.groups) ? S.settings.groups : []
  for (const g of gs) {
    if (g?.name && !seen.has(g.name)) { seen.add(g.name); out.push(g.name) }
  }
  return out
})

watch(tab, (v) => { if (v === 'providers') void loadProviders() })

onMounted(async () => {
  const cr = await window.api.getCustomRules()
  custom.value = Array.isArray(cr) ? cr : []
  await loadRules()
  await loadProviders()
  await loadReplacements()
})
</script>

<template>
  <NavBar title="分流规则" />
  <FeatureStatusBanner kind="rules" />

  <div class="section rules-tabs-wrap">
    <div class="segmented">
      <button :class="{ active: tab === 'custom' }" @click="tab = 'custom'" aria-label="自定义规则">自定义 ({{ custom.length }})</button>
      <button :class="{ active: tab === 'all' }" @click="tab = 'all'; loadRules()" aria-label="全部规则">全部 ({{ allRules.length }})</button>
      <button :class="{ active: tab === 'providers' }" @click="tab = 'providers'; loadProviders()" aria-label="规则集">规则集 ({{ providers.length }})</button>
    </div>
  </div>

  <template v-if="tab === 'custom'">
    <div class="section rules-custom-top">
      <div class="site-quick-card" role="button" tabindex="0" v-kb @click="siteSheetOpen = true" aria-label="快速添加站点分流">
        <div class="site-card-ico"><Icon name="plus" :size="18" /></div>
        <div class="site-card-titles">
          <div class="site-card-title">快速添加站点分流</div>
          <div class="site-card-sub">输入域名或链接，一键分流到走代理 / 直连 / 拒绝</div>
        </div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>

    <div class="section">
      <div class="rule-adv-card" :class="{ open: advOpen }">
        <div role="button" tabindex="0" v-kb class="rule-adv-head" @click="advOpen = !advOpen" aria-label="展开或收起新增规则">
          <div class="rule-adv-ico"><Icon name="plus" :size="18" /></div>
          <div class="rule-adv-main">
            <div class="rule-adv-title">新增规则</div>
            <div class="rule-adv-sub">手动指定规则类型与策略，或直接手写整条规则</div>
          </div>
          <span class="chev" :class="{ open: advOpen }"><Icon name="chevron-right" :size="18" /></span>
        </div>
        <div v-if="advOpen" class="rule-adv-body">
          <div class="rule-form-grid">
            <div class="rule-select-box">
              <IosSelect v-model="ruleType" label="规则类型">
                <option v-for="t in RULE_TYPES" :key="t.v" :value="t.v">{{ t.label }}</option>
              </IosSelect>
            </div>
            <div class="rule-select-box">
              <IosSelect v-model="ruleTarget" label="命中策略">
                <option v-for="p in RULE_TARGETS" :key="p.v" :value="p.v">{{ p.label }}</option>
                <optgroup v-if="extraTargets.length" label="策略组 / 订阅节点">
                  <option v-for="n in extraTargets" :key="n" :value="n">{{ n }}</option>
                </optgroup>
              </IosSelect>
            </div>
          </div>
          <input class="field-box rule-input" v-model="rulePayload" :placeholder="ruleMeta.ph" :disabled="ruleType === 'MATCH'" aria-label="规则内容" />
          <input class="field-box rule-input" v-model="newRule" placeholder="或手写整条，如 MATCH,PROXY" aria-label="规则输入" />
          <div class="rule-meta-hint">{{ ruleMeta.hint }}</div>
          <div v-if="ruleType !== 'MATCH'" class="rule-flags">
            <label v-if="canNoResolve"><input type="checkbox" v-model="ruleNoResolve" /> no-resolve</label>
            <label v-if="canExtended"><input type="checkbox" v-model="ruleExtended" /> extended-matching</label>
            <label v-if="canPre"><input type="checkbox" v-model="rulePre" /> pre-matching</label>
          </div>
          <div class="rule-preview-line">预览 <code>{{ rulePreview }}</code></div>
          <details class="rule-help"><summary>支持 20 余种规则类型（点开查看）</summary><p>DOMAIN / DOMAIN-SUFFIX / DOMAIN-KEYWORD / DOMAIN-WILDCARD / DOMAIN-REGEX / GEOSITE / GEOIP / IP-CIDR / IP-ASN / DST-PORT / SRC-PORT / AND / OR / NOT / PROCESS-NAME / IN-TYPE / MATCH；USER-AGENT / URL-REGEX / REJECT-IMG 等由 MITM 层等效生效，不会写进内核配置。写在所有规则之前优先生效。</p></details>
          <button class="btn primary rule-adv-submit" :disabled="busy" @click="addRule" aria-label="添加规则">添加规则</button>
        </div>
      </div>
    </div>

    <div class="section rules-list-section">
      <div class="section-header rule-list-header">
        <div class="rule-list-heading">
          <span>我的自定义规则</span>
          <span class="rule-list-count">{{ custom.length }} 条</span>
        </div>
        <div class="rule-head-actions">
          <button class="rule-head-btn" @click="doImport" aria-label="导入规则">导入</button>
          <button class="rule-head-btn" @click="doExport" aria-label="导出规则">导出</button>
        </div>
      </div>

      <template v-if="custom.length">
        <div class="rule-tools">
          <div class="search-wrap rule-search">
            <span class="search-icon"><Icon name="search" :size="16" /></span>
            <input class="search-input" v-model="customQuery" placeholder="搜索自定义规则" aria-label="搜索自定义规则" @input="onCustomQueryInput" />
          </div>
          <div class="rule-filters" role="tablist" aria-label="按策略筛选自定义规则">
            <button :class="{ active: customFilter === 'all' }" @click="setCustomFilter('all')" aria-label="筛选全部规则">全部 <b>{{ custom.length }}</b></button>
            <button :class="{ active: customFilter === 'proxy' }" @click="setCustomFilter('proxy')" aria-label="筛选走代理规则">代理 <b>{{ customStats.proxy }}</b></button>
            <button :class="{ active: customFilter === 'direct' }" @click="setCustomFilter('direct')" aria-label="筛选直连规则">直连 <b>{{ customStats.direct }}</b></button>
            <button :class="{ active: customFilter === 'reject' }" @click="setCustomFilter('reject')" aria-label="筛选拒绝规则">拒绝 <b>{{ customStats.reject }}</b></button>
            <button v-if="customStats.other" :class="{ active: customFilter === 'other' }" @click="setCustomFilter('other')" aria-label="筛选其它策略规则">其它 <b>{{ customStats.other }}</b></button>
          </div>
        </div>

        <div v-if="!customFiltered.length" class="rule-empty-card compact">
          <div class="rule-empty-title">没有匹配的规则</div>
          <div class="rule-empty-sub">换个关键词，或切回「全部」查看</div>
        </div>
        <div v-else class="rule-list-card">
          <div v-for="item in visibleCustom" :key="item.idx" class="rule-item"
            :class="{ dragging: ruleDragFrom === item.idx, dragover: ruleDragOver === item.idx }"
            :draggable="!isCustomFiltering" @dragstart="onRuleDragStart($event, item.idx)" @dragover.prevent="onRuleDragOver(item.idx)"
            @drop.prevent="onRuleDrop(item.idx)" @dragend="onRuleDragEnd">
            <span v-if="!isCustomFiltering" class="rule-drag" title="拖动排序" aria-hidden="true">⋮⋮</span>
            <div class="rule-item-main">
              <div class="rule-item-top">
                <span class="rule-type-chip">{{ item.d.type }}</span>
                <span v-if="item.d.mitm" class="rule-tag">MITM</span>
              </div>
              <div class="rule-item-payload" :title="item.d.payload || '兜底全部流量'">{{ item.d.payload || '兜底全部流量' }}</div>
            </div>
            <div class="rule-policy" :class="'rp-' + item.bucket">
              <IosSelect :modelValue="item.d.target" :label="'修改策略 ' + item.r" inline :disabled="busy" @update:modelValue="(v) => changeRuleTarget(item.idx, String(v))">
                <option v-for="t in customTargetChoices(item.r)" :key="t" :value="t">{{ t }}</option>
              </IosSelect>
            </div>
            <button class="rule-del" :disabled="busy" @click="removeRule(item.idx)" aria-label="删除"><Icon name="trash" :size="16" /></button>
          </div>
          <button v-if="canExpandCustom" class="rule-more" @click="customExpanded = !customExpanded" :aria-label="customExpanded ? '收起规则列表' : '展开全部规则'">
            {{ customExpanded ? '收起，仅显示前 6 条' : '展开全部 ' + customFiltered.length + ' 条规则' }}
          </button>
        </div>
      </template>

      <div v-else class="rule-empty-card">
        <div class="rule-empty-ico"><Icon name="rules" :size="24" /></div>
        <div class="rule-empty-title">还没有自定义规则</div>
        <div class="rule-empty-sub">在上方输入域名或点一个常用预设，三步完成分流</div>
      </div>
    </div>
  </template>

  <template v-else-if="tab === 'all'">
    <div class="section">
      <div class="section-header">替换策略</div>
      <div class="group">
        <div role="button" tabindex="0" v-kb class="row clickable" @click="repOpen = !repOpen" aria-label="展开替换策略">
          <div class="icon blue"><Icon name="swap" :size="18" /></div>
          <div class="row-main">
            <div class="row-title">查找与替换策略</div>
            <div class="row-sub">把规则里的命中策略批量改成另一个策略组，立即生效{{ replacements.length ? ' · 已设 ' + replacements.length + ' 条' : '' }}</div>
          </div>
          <span class="chev"><Icon name="chevron-right" :size="18" /></span>
        </div>
      </div>
      <template v-if="repOpen">
        <div class="group" style="margin-top:12px">
          <div class="row no-icon">
            <div class="row-main"><div class="row-title">查找策略</div></div>
            <IosSelect v-model="repFrom" label="查找策略" inline>
              <option v-for="n in policyChoices" :key="n" :value="n">{{ n }}</option>
            </IosSelect>
          </div>
          <div class="row no-icon">
            <div class="row-main"><div class="row-title">替换为</div></div>
            <IosSelect v-model="repTo" label="替换为" inline>
              <option value="" disabled>选择策略</option>
              <option v-for="n in policyChoices" :key="n" :value="n">{{ n }}</option>
            </IosSelect>
          </div>
        </div>
        <button class="btn primary" style="width:100%;margin-top:10px" :disabled="repBusy" @click="addReplacement" aria-label="添加替换策略">添加替换</button>
        <div v-if="replacements.length" class="group" style="margin-top:12px">
          <div v-for="(rp, i) in replacements" :key="rp.id || i" class="row">
            <div class="row-main"><div class="rule-line">{{ rp.from }} → {{ rp.to }}</div></div>
            <button class="btn btn-sm danger" :disabled="repBusy" @click="removeReplacement(i)" aria-label="删除替换策略">删除</button>
          </div>
        </div>
        <div class="section-footer">按顺序应用；替换目标必须是当前配置里存在的策略，否则该条自动跳过，避免内核启动失败。</div>
      </template>
    </div>
    <div class="section">
      <div class="section-header">当前生效规则（来自内核）</div>
      <div class="group">
        <div v-if="!allRules.length" class="empty">无规则数据</div>
        <div v-for="(r, i) in allRules" :key="i" class="row">
          <div class="row-main">
            <div class="rule-line"><span class="rule-tag">{{ r.type }}</span>{{ r.payload }}</div>
            <div class="row-sub">→ {{ r.proxy }}  {{ r.size > 0 ? '· ' + r.size + ' 条' : '' }}</div>
          </div>
        </div>
      </div>
    </div>
  </template>

  <template v-else>
    <div class="section">
      <div class="section-header">新增规则集</div>
      <div class="field-box">
        <input class="field" v-model="rpName" placeholder="名称（如 my-rules）" aria-label="规则集名称" />
        <input class="field" v-model="rpUrl" placeholder="https://example.com/rules.yaml" aria-label="规则集地址" />
        <div class="form-row">
          <IosSelect v-model="rpBehavior" label="规则类型" class="grow-15">
            <option value="classical">classical（含类型前缀）</option>
            <option value="domain">domain（纯域名）</option>
            <option value="ipcidr">ipcidr（纯 IP 段）</option>
          </IosSelect>
          <input class="field grow-1" v-model.number="rpInterval" type="number" placeholder="更新间隔(秒)" aria-label="更新间隔" />
        </div>
        <IosSelect v-model="rpTarget" label="命中策略" class="block-select">
          <option value="PROXY">命中走 PROXY</option>
          <option value="DIRECT">命中走 DIRECT</option>
          <option value="REJECT">命中拦截 REJECT</option>
        </IosSelect>
      </div>
      <div class="section-footer">格式为 Clash 的 payload 列表；添加前先下载并校验，校验通过才落盘并热重载生效。</div>
      <button class="btn primary" style="width:100%;margin-top:10px" :disabled="rpBusy" @click="addProvider" aria-label="添加规则集">添加规则集</button>
    </div>

    <div class="section">
      <div class="section-header">已添加规则集</div>
      <div class="group">
        <div v-if="!providers.length" class="empty">还没有规则集</div>
        <div v-for="p in providers" :key="p.id" class="row">
          <div class="row-main">
            <div class="row-title">{{ p.name }}<span v-if="providerHits[p.name] && providerHits[p.name].hitCount" style="color:var(--blue);margin-left:6px">命中 {{ providerHits[p.name].hitCount }}</span></div>
            <div class="row-sub" style="word-break:break-all">{{ p.url }}</div>
            <div class="row-sub">{{ p.behavior }} · 命中走 {{ p.target || 'PROXY' }} · 每 {{ hours(p.interval) }}更新</div>
            <div v-if="verifyMeta(p)" class="row-sub">{{ verifyMeta(p) }}</div>
            <div v-if="p.lastError" class="row-sub" style="color:var(--orange)">更新失败，已保留旧缓存：{{ p.lastError }}</div>
          </div>
          <button class="btn btn-sm" :disabled="previewBusy === p.name" @click="previewProvider(p.name)" aria-label="预览规则集">{{ previewBusy === p.name ? '…' : '预览' }}</button>
          <button class="btn btn-sm" :disabled="providerBusy === p.name" @click="updateProvider(p.name)" aria-label="更新规则集">{{ providerBusy === p.name ? '…' : '更新' }}</button>
          <button class="btn btn-sm danger" @click="removeProvider(p.name)" aria-label="删除规则集">删除</button>
        </div>
      </div>
    </div>
  </template>

  <AppSheet v-if="siteSheetOpen" @close="siteSheetOpen = false" sheet-class="site-sheet">
    <div class="sr-sheet-title">快速添加站点分流</div>
    <div class="site-sheet-body">
      <textarea class="site-textarea" v-model="siteText" rows="3" placeholder="每行一个域名或完整 URL，如 youtube.com / https://www.google.com/search" aria-label="站点域名或 URL"></textarea>
      <div class="site-targets" role="tablist" aria-label="站点命中策略">
        <button class="proxy" :class="{ active: siteTarget === 'PROXY' }" @click="siteTarget = 'PROXY'" aria-label="网站走代理"><i></i>走代理</button>
        <button class="direct" :class="{ active: siteTarget === 'DIRECT' }" @click="siteTarget = 'DIRECT'" aria-label="网站直连"><i></i>直连</button>
        <button class="reject" :class="{ active: siteTarget === 'REJECT' }" @click="siteTarget = 'REJECT'" aria-label="网站拒绝"><i></i>拒绝</button>
      </div>
      <div class="site-presets-wrap">
        <span class="site-presets-label">常用</span>
        <div class="site-presets" aria-label="常用站点预设">
          <button v-for="p in SITE_PRESETS" :key="p.name" @click="fillSitePreset(p)" :aria-label="'填入预设 ' + p.name">{{ p.name }}</button>
        </div>
      </div>
      <div v-if="sitePreview.length || siteParsed.invalid.length" class="site-preview">
        <div class="site-preview-head">将新增 <b>{{ siteNewRules.length }}</b> 条规则（识别 {{ siteParsed.rules.length }} 条<template v-if="siteParsed.invalid.length">，忽略 {{ siteParsed.invalid.length }} 项无效内容</template>）</div>
        <code v-for="r in sitePreview" :key="r">{{ r }}</code>
        <div v-if="siteParsed.rules.length > sitePreview.length" class="site-preview-more">…还有 {{ siteParsed.rules.length - sitePreview.length }} 条</div>
      </div>
      <button class="btn primary site-submit" :disabled="busy || !siteNewRules.length" @click="addSiteRules" aria-label="添加站点分流">
        {{ busy ? '保存中…' : '添加站点分流（' + siteNewRules.length + '）' }}
      </button>
      <div class="site-footnote">完整链接会自动提取主域名（去掉 www. 与路径），支持 IP；规则写在所有规则之前，优先生效。</div>
    </div>
  </AppSheet>

  <AppSheet v-if="previewOpen" @close="previewOpen = false">
    <div class="sr-sheet-title">{{ previewData?.name }} · {{ previewData?.total }} 条</div>
    <div class="row-sub" style="text-align:center;margin-bottom:6px">{{ previewData?.behavior }} · 来源：{{ previewData?.source === 'cache' ? '本地缓存' : '在线拉取' }}</div>
    <div class="sr-sheet-rows">
      <div v-if="!previewData?.entries?.length" class="empty">规则集内容为空</div>
      <div v-for="(e, i) in (previewData?.entries || [])" :key="i" class="rule-line" style="padding:7px 4px;word-break:break-all">{{ e }}</div>
      <div v-if="previewData?.total > (previewData?.entries?.length || 0)" class="section-footer">仅显示前 {{ previewData.entries.length }} 条</div>
    </div>
    <div class="sr-sheet-btns">
      <button class="sr-sheet-btn primary" @click="previewOpen = false" aria-label="关闭预览">关闭</button>
    </div>
  </AppSheet>
</template>

<style scoped>
.rules-tabs-wrap { margin-top: 12px; }
.rules-tabs-wrap .segmented { min-height: 36px; }
.rules-tabs-wrap .segmented button { min-height: 32px; font-size: 13px; font-weight: 600; }
.rules-custom-top { margin-top: 12px; }

/* ── 快速添加入口（表单收进 sheet，列表回到主角位置） ── */
.site-quick-card {
  display: flex; align-items: center; gap: 10px; padding: 12px 14px;
  background: var(--lg-surface); border: 0.5px solid var(--lg-line-outer); border-radius: 14px;
  cursor: pointer; box-shadow: 0 1px 2px rgba(0,0,0,.03);
}
.site-quick-card:active { background: var(--lg-surface-hover); }
.site-quick-card .chev { flex: none; display: flex; color: var(--tertiary); }
.site-quick-card .site-card-ico { margin-bottom: 0; }
.site-sheet-body { padding: 4px 16px 20px; }
.site-sheet-body .site-textarea { min-height: 96px; }

.rule-item.dragging { opacity: 0.45; }
.rule-item.dragover { box-shadow: inset 0 0 0 1.5px var(--blue); border-radius: 12px; }
.rule-drag { flex: none; color: var(--tertiary); font-size: 12px; line-height: 1; letter-spacing: -2px; padding: 2px 2px 2px 0; cursor: grab; user-select: none; }

/* ── 快速添加站点分流卡片 ── */
.site-card {
  background: var(--lg-surface);
  border: 0.5px solid var(--lg-line-outer);
  border-radius: 16px;
  padding: 14px;
  box-shadow: 0 1px 2px rgba(0,0,0,.03), 0 8px 24px rgba(15,23,42,.04);
}
.site-card-head { display: flex; align-items: center; gap: 10px; margin-bottom: 11px; }
.site-card-ico {
  width: 34px; height: 34px; flex: none; border-radius: 10px;
  display: flex; align-items: center; justify-content: center;
  color: var(--blue); background: rgba(0,122,255,.11);
}
.site-card-titles { flex: 1; min-width: 0; }
.site-card-title { font-size: 16px; font-weight: 600; letter-spacing: -0.2px; color: var(--label); }
.site-card-sub { font-size: 12px; color: var(--secondary); margin-top: 2px; }
.site-textarea {
  box-sizing: border-box; display: block; width: 100%;
  field-sizing: content;
  min-height: 84px; max-height: 168px; resize: vertical;
  border: 0.5px solid var(--lg-line-outer); border-radius: 12px;
  background: var(--lg-surface-soft); color: var(--label);
  font: inherit; font-size: 14px; line-height: 1.5;
  padding: 10px 12px; outline: none;
}
.site-textarea::placeholder { color: var(--tertiary); }
.site-textarea:focus { border-color: var(--blue); box-shadow: 0 0 0 3px rgba(0,122,255,.12); }
.site-targets { display: flex; gap: 6px; margin-top: 10px; padding: 0; background: transparent; }
.site-targets button {
  flex: 1; display: flex; align-items: center; justify-content: center; gap: 5px;
  min-height: 36px; border: 0; border-radius: 10px;
  background: var(--lg-surface-soft); color: var(--secondary);
  font-size: 13px; font-weight: 600; cursor: pointer;
  transition: background .15s ease, color .15s ease, transform .15s ease;
}
.site-targets button i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; opacity: .75; }
.site-targets button:active { transform: scale(.98); }
.site-targets button.proxy.active { background: rgba(0,122,255,.11); color: var(--blue); box-shadow: inset 0 0 0 0.5px rgba(0,122,255,.28); }
.site-targets button.direct.active { background: var(--green-tint); color: var(--green); box-shadow: inset 0 0 0 0.5px rgba(22,163,74,.28); }
.site-targets button.reject.active { background: var(--red-tint); color: var(--red); box-shadow: inset 0 0 0 0.5px rgba(220,38,38,.26); }
.site-presets-wrap { display: flex; align-items: flex-start; gap: 8px; margin-top: 10px; }
.site-presets-label { flex: none; padding-top: 5px; font-size: 11px; font-weight: 600; letter-spacing: .04em; color: var(--tertiary); }
.site-presets { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; gap: 6px; margin: 0; }
.site-presets button {
  border: 0.5px solid var(--lg-line-outer); background: var(--lg-surface-soft); color: var(--label);
  padding: 5px 9px; border-radius: 8px; font-size: 12px; font-weight: 500; line-height: 1.25;
  cursor: pointer; box-shadow: none;
}
.site-presets button:active { background: var(--lg-surface-hover); transform: scale(.97); }
.site-preview {
  display: flex; flex-direction: column; gap: 3px; margin-top: 10px; padding: 10px 12px;
  border-radius: 11px; background: rgba(0,122,255,.06); border: 0.5px solid rgba(0,122,255,.12);
}
.site-preview-head { font-size: 11.5px; color: var(--secondary); margin-bottom: 2px; line-height: 1.4; }
.site-preview-head b { color: var(--blue); font-weight: 700; }
.site-preview code { font-family: var(--font-mono); font-size: 11px; line-height: 1.5; color: var(--label); word-break: break-all; }
.site-preview-more { font-size: 11px; color: var(--tertiary); }
.site-submit { width: 100%; margin-top: 12px; min-height: 44px; border-radius: 12px; }
.btn.primary.site-submit:disabled { background: var(--fill) !important; color: var(--tertiary) !important; opacity: 1 !important; box-shadow: none !important; }
.site-footnote { margin-top: 8px; font-size: 11.5px; line-height: 1.45; color: var(--tertiary); }

/* ── 手动新增规则（折叠卡片） ── */
.rule-adv-card {
  background: var(--lg-surface); border: 0.5px solid var(--lg-line-outer);
  border-radius: 14px; box-shadow: 0 1px 2px rgba(0,0,0,.03); overflow: hidden;
}
.rule-adv-head { display: flex; align-items: center; gap: 11px; padding: 12px 14px; cursor: pointer; -webkit-user-select: none; }
.rule-adv-head:active { background: var(--lg-surface-hover); }
.rule-adv-ico {
  width: 32px; height: 32px; flex: none; border-radius: 9px;
  display: flex; align-items: center; justify-content: center;
  color: var(--blue); background: rgba(0,122,255,.10);
}
.rule-adv-main { flex: 1; min-width: 0; }
.rule-adv-title { font-size: 15px; font-weight: 600; color: var(--label); }
.rule-adv-sub { font-size: 12px; color: var(--secondary); margin-top: 2px; line-height: 1.35; }
.rule-adv-head .chev { flex: none; display: flex; color: var(--tertiary); transition: transform .18s ease; }
.rule-adv-head .chev.open { transform: rotate(90deg); }
.rule-adv-body { padding: 12px 14px 14px; border-top: 0.5px solid var(--lg-line-outer); }
.rule-form-grid { display: grid; grid-template-columns: 1.15fr 1fr; gap: 8px; }
.rule-select-box {
  min-width: 0; padding: 2px 8px; border-radius: 10px;
  background: var(--lg-surface-soft); border: 0.5px solid var(--lg-line-outer);
}
.rule-select-box :deep(.ios-select) { width: 100%; }
.rule-select-box :deep(select) { min-height: 36px; padding: 6px 20px 6px 2px; font-size: 13px; font-weight: 500; color: var(--label); }
.rule-select-box :deep(.ios-select-chev) { right: 4px; }
.rule-input { width: 100%; margin-top: 8px; }
.rule-meta-hint { margin-top: 7px; font-size: 11.5px; color: var(--secondary); line-height: 1.45; }
.rule-flags { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 7px; font-size: 12px; color: var(--secondary); }
.rule-flags label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
.rule-preview-line { display: flex; align-items: center; gap: 6px; margin-top: 7px; font-size: 11px; color: var(--tertiary); min-width: 0; }
.rule-preview-line code {
  font-family: var(--font-mono); font-size: 11px; color: var(--blue);
  background: rgba(0,122,255,.08); padding: 3px 7px; border-radius: 6px; word-break: break-all;
}
.rule-adv-body :deep(details.rule-help) { margin-top: 8px; }
.rule-adv-submit { width: 100%; margin-top: 10px; min-height: 42px; border-radius: 11px; }

/* ── 我的自定义规则 ── */
.rules-list-section { margin-top: 18px; }
.rule-list-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 4px 8px; }
.rule-list-heading { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
.rule-list-heading > span:first-child { font-size: 13px; font-weight: 600; color: var(--secondary); }
.rule-list-count { font-size: 11px; font-weight: 500; color: var(--tertiary); }
.rule-head-actions { display: flex; gap: 6px; flex: none; }
.rule-head-btn {
  border: 0.5px solid var(--lg-line-outer); background: var(--lg-surface); color: var(--blue);
  border-radius: 8px; padding: 4px 10px; font-size: 12px; font-weight: 600; line-height: 1.3; cursor: pointer;
}
.rule-head-btn:active { background: var(--lg-surface-hover); }
.rule-tools { margin-bottom: 10px; }
.rule-search { margin: 0; }
.rule-search .search-input { min-height: 38px; font-size: 14px; border-radius: 11px !important; background: var(--lg-surface) !important; }
.rule-filters { display: flex; gap: 6px; margin-top: 8px; overflow-x: auto; padding-bottom: 1px; scrollbar-width: none; }
.rule-filters::-webkit-scrollbar { display: none; }
.rule-filters button {
  flex: 1 0 auto; display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  min-height: 30px; padding: 4px 10px; border: 0.5px solid var(--lg-line-outer); border-radius: 8px;
  background: var(--lg-surface); color: var(--secondary); font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap;
}
.rule-filters button b { font-size: 11px; font-weight: 600; opacity: .65; }
.rule-filters button.active { background: var(--blue); color: #fff; border-color: transparent; box-shadow: 0 2px 6px rgba(0,122,255,.22); }
.rule-filters button.active b { opacity: .9; }

.rule-empty-card {
  display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center;
  padding: 26px 18px; background: var(--lg-surface);
  border: 0.5px dashed rgba(60,60,67,.22); border-radius: 14px;
}
.rule-empty-card.compact { padding: 20px 16px; }
.rule-empty-ico {
  width: 48px; height: 48px; border-radius: 14px; margin-bottom: 10px;
  display: flex; align-items: center; justify-content: center;
  background: var(--fill); color: var(--blue);
}
.rule-empty-title { font-size: 14px; font-weight: 600; color: var(--label); }
.rule-empty-sub { margin-top: 4px; font-size: 12px; line-height: 1.45; color: var(--secondary); max-width: 240px; }

.rule-list-card {
  background: var(--lg-surface); border: 0.5px solid var(--lg-line-outer);
  border-radius: 14px; box-shadow: 0 1px 2px rgba(0,0,0,.03); overflow: hidden;
}
.rule-item { position: relative; display: flex; align-items: center; gap: 10px; min-height: 56px; padding: 9px 10px 9px 14px; }
.rule-item + .rule-item::before { content: ''; position: absolute; top: 0; left: 14px; right: 14px; height: 0.5px; background: var(--lg-line-outer); }
.rule-item-main { flex: 1; min-width: 0; }
.rule-item-top { display: flex; align-items: center; gap: 5px; margin-bottom: 2px; }
.rule-type-chip {
  font-size: 10px; font-weight: 700; letter-spacing: .02em; line-height: 1.5;
  color: var(--secondary); background: var(--fill); padding: 1px 5px; border-radius: 4px;
}
.rule-tag {
  display: inline-block; font-size: 10px; font-weight: 700; line-height: 1.5;
  padding: 1px 5px; border-radius: 4px; background: rgba(125,58,201,.10); color: var(--purple); margin: 0;
}
.rule-item-payload {
  font-size: 14px; font-weight: 600; color: var(--label); line-height: 1.35;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.rule-policy { flex: none; width: 112px; max-width: 112px; padding: 0; border-radius: 8px; background: var(--fill); overflow: hidden; }
.rule-policy :deep(.ios-select) { display: flex; width: 100%; max-width: 100%; flex: 1 1 100%; min-width: 0; overflow: hidden; }
.rule-policy :deep(select) { box-sizing: border-box; width: 100%; max-width: 100%; min-width: 0; min-height: 32px; padding: 5px 22px 5px 8px; font-size: 12px; font-weight: 600; text-align: left; text-align-last: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rule-policy :deep(.ios-select-chev) { right: 8px; width: 6px; height: 6px; border-color: currentColor; opacity: .65; }
.rule-policy.rp-proxy { background: rgba(0,122,255,.10); color: var(--blue); }
.rule-policy.rp-proxy :deep(select) { color: var(--blue); }
.rule-policy.rp-direct { background: var(--green-tint); color: var(--green); }
.rule-policy.rp-direct :deep(select) { color: var(--green); }
.rule-policy.rp-reject { background: var(--red-tint); color: var(--red); }
.rule-policy.rp-reject :deep(select) { color: var(--red); }
.rule-policy.rp-other :deep(select) { color: var(--secondary); }
.rule-del {
  flex: none; width: 30px; height: 30px; display: flex; align-items: center; justify-content: center;
  border: none; border-radius: 8px; background: transparent; color: var(--tertiary); cursor: pointer;
}
.rule-del:active { background: var(--red-tint); color: var(--red); }
.rule-more {
  width: 100%; border: none; border-top: 0.5px solid var(--lg-line-outer); background: transparent;
  color: var(--blue); font-size: 13px; font-weight: 600; min-height: 42px; padding: 10px 12px; cursor: pointer;
}
.rule-more:active { background: var(--lg-surface-hover); }

@media (prefers-color-scheme: dark) {
  .site-card, .rule-adv-card, .rule-list-card { box-shadow: none; }
  .site-card-ico, .rule-adv-ico { background: rgba(10,132,255,.18); }
  .site-targets button.proxy.active, .rule-policy.rp-proxy { background: rgba(10,132,255,.20); }
  .site-preview { background: rgba(10,132,255,.10); border-color: rgba(10,132,255,.20); }
  .rule-empty-card { border-color: rgba(255,255,255,.16); }
}
</style>
