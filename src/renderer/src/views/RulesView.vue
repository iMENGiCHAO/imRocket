<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { S, loadRules, toast, back } from '../state'
import Icon from '../components/Icon.vue'
import IosSelect from '../components/IosSelect.vue'
import { parseSiteRules, SITE_PRESETS, retargetRule, ruleTargetOf, type SiteTarget } from '../site-rules'

const tab = ref<'custom' | 'all' | 'providers'>('custom')
const newRule = ref('')
const custom = ref<string[]>([])
const busy = ref(false)

// 结构化规则编辑器（对齐 Shadowrocket 规则类型）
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
const ruleMeta = computed(() => RULE_TYPES.find(t => t.v === ruleType.value) || RULE_TYPES[0])
const rulePreview = computed(() => {
  if (ruleType.value === 'MATCH') return 'MATCH,' + ruleTarget.value
  return ruleType.value + ',' + (rulePayload.value.trim() || ruleMeta.value.ph) + ',' + ruleTarget.value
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
  return type === 'MATCH' ? 'MATCH,' + target : type + ',' + payload + ',' + target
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

// ---- 快速添加站点分流（对齐小火箭：网站/域名 → 走代理 / 直连 / 拒绝）----
const siteText = ref('')
const siteTarget = ref<SiteTarget>('PROXY')
const siteParsed = computed(() => parseSiteRules(siteText.value, siteTarget.value))
const siteNewRules = computed(() => siteParsed.value.rules.filter((r) => !custom.value.includes(r)))
const sitePreview = computed(() => siteParsed.value.rules.slice(0, 10))
const customQuery = ref('')
const customFiltered = computed(() => {
  const q = customQuery.value.trim().toLowerCase()
  return custom.value.map((r, idx) => ({ r, idx })).filter((x) => !q || x.r.toLowerCase().includes(q))
})

function fillSitePreset(p: { name: string; domains: string[] }) {
  const cur = siteText.value.trim()
  siteText.value = [cur, ...p.domains].filter(Boolean).join('\n')
  toast('已填入「' + p.name + '」' + p.domains.length + ' 个域名，确认策略后添加')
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
  if (ok) siteText.value = ''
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
  if (ok) { newRule.value = ''; rulePayload.value = '' }
}

async function removeRule(i: number) {
  await persist(custom.value.filter((_, idx) => idx !== i))
}

async function doImport() {
  const r = await window.api.importRules()
  if (!r || !r.ok) { if (r && r.message) toast('导入失败：' + r.message, true); return }
  custom.value = await window.api.getCustomRules()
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
  rpBusy.value = true
  try {
    await window.api.addRuleProvider({ name, url, behavior: rpBehavior.value, interval: rpInterval.value, target: rpTarget.value })
    rpName.value = ''; rpUrl.value = ''
    await loadProviders()
    toast('已添加规则集「' + name + '」')
  } catch (e: any) { toast('添加失败：' + (e.message || e), true) }
  rpBusy.value = false
}

async function removeProvider(name: string) {
  try {
    await window.api.removeRuleProvider(name)
    await loadProviders()
    toast('已删除规则集「' + name + '」')
  } catch (e: any) { toast('删除失败：' + (e.message || e), true) }
}

async function updateProvider(name: string) {
  try {
    await window.api.updateRuleProvider(name)
    toast('已触发更新「' + name + '」')
  } catch (e: any) { toast('更新失败：' + (e.message || e), true) }
}

function hours(n: number): string {
  const s = Number(n) || 0
  if (s < 3600) return Math.max(1, Math.round(s / 60)) + ' 分钟'
  return Math.round(s / 3600) + ' 小时'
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

onMounted(async () => {
  custom.value = await window.api.getCustomRules()
  await loadRules()
  await loadProviders()
  await loadReplacements()
})
</script>

<template>
  <div class="navbar">
    <div role="button" tabindex="0" v-kb class="nav-left" @click="back()" aria-label="nav-left"><span class="chevron-back"><Icon name="chevron-left" :size="20" /></span>返回</div>
    <div class="nav-title">分流规则</div>
  </div>

  <div class="section">
    <div class="segmented">
      <button :class="{ active: tab === 'custom' }" @click="tab = 'custom'" aria-label="自定义规则">自定义 ({{ custom.length }})</button>
      <button :class="{ active: tab === 'all' }" @click="tab = 'all'; loadRules()" aria-label="全部规则">全部 ({{ allRules.length }})</button>
      <button :class="{ active: tab === 'providers' }" @click="tab = 'providers'; loadProviders()" aria-label="规则集">规则集 ({{ providers.length }})</button>
    </div>
  </div>

  <template v-if="tab === 'custom'">
    <div class="section">
      <div class="section-header">快速添加站点分流</div>
      <div class="field-box">
        <textarea class="field" v-model="siteText" rows="3" placeholder="输入网站域名或完整 URL，每行一个（自动提取域名）&#10;如 youtube.com / https://www.google.com/search" aria-label="站点域名或 URL"></textarea>
        <div class="site-targets" role="tablist" aria-label="站点命中策略">
          <button :class="{ active: siteTarget === 'PROXY' }" @click="siteTarget = 'PROXY'" aria-label="网站走代理">走代理</button>
          <button :class="{ active: siteTarget === 'DIRECT' }" @click="siteTarget = 'DIRECT'" aria-label="网站直连">直连</button>
          <button :class="{ active: siteTarget === 'REJECT' }" @click="siteTarget = 'REJECT'" aria-label="网站拒绝">拒绝</button>
        </div>
      </div>
      <div class="site-presets" aria-label="常用站点预设">
        <button v-for="p in SITE_PRESETS" :key="p.name" @click="fillSitePreset(p)" :aria-label="'填入预设 ' + p.name">{{ p.name }}</button>
      </div>
      <div v-if="sitePreview.length || siteParsed.invalid.length" class="site-preview">
        <div class="section-footer" style="margin:0">将生成 {{ siteNewRules.length }} 条新规则（共识别 {{ siteParsed.rules.length }} 条<template v-if="siteParsed.invalid.length">，忽略 {{ siteParsed.invalid.length }} 项无效内容</template>）：</div>
        <code v-for="r in sitePreview" :key="r">{{ r }}</code>
        <div v-if="siteParsed.rules.length > sitePreview.length" class="section-footer" style="margin:0">…还有 {{ siteParsed.rules.length - sitePreview.length }} 条</div>
      </div>
      <button class="btn primary" style="width:100%;margin-top:10px" :disabled="busy || !siteNewRules.length" @click="addSiteRules" aria-label="添加站点分流">添加站点分流（{{ siteNewRules.length }}）</button>
      <div class="section-footer">输入完整链接会自动提取主域名（去掉 www. 与路径），支持 IP；规则写在所有规则之前优先生效。</div>
    </div>

    <div class="section">
      <div class="section-header">新增规则</div>
      <div class="field-box">
        <div class="form-row">
          <IosSelect v-model="ruleType" label="规则类型" class="grow-12">
            <option v-for="t in RULE_TYPES" :key="t.v" :value="t.v">{{ t.label }}</option>
          </IosSelect>
          <IosSelect v-model="ruleTarget" label="命中策略" class="grow-1">
            <option v-for="p in RULE_TARGETS" :key="p.v" :value="p.v">{{ p.label }}</option>
            <optgroup v-if="extraTargets.length" label="策略组 / 订阅节点">
              <option v-for="n in extraTargets" :key="n" :value="n">{{ n }}</option>
            </optgroup>
          </IosSelect>
        </div>
        <input class="field" v-model="rulePayload" :placeholder="ruleMeta.ph" :disabled="ruleType === 'MATCH'" aria-label="规则内容" />
        <input class="field" v-model="newRule" placeholder="或手写整条，如 MATCH,PROXY" aria-label="规则输入" style="margin-top:8px" />
      </div>
      <div class="section-footer">{{ ruleMeta.hint }}<br />预览：<code>{{ rulePreview }}</code></div>
      <details class="rule-help"><summary>支持 20 余种规则类型（点开查看）</summary><p>DOMAIN / DOMAIN-SUFFIX / DOMAIN-KEYWORD / DOMAIN-WILDCARD / DOMAIN-REGEX / GEOSITE / GEOIP / IP-CIDR / IP-ASN / DST-PORT / SRC-PORT / AND / OR / NOT / PROCESS-NAME / IN-TYPE / MATCH；USER-AGENT / URL-REGEX / REJECT-IMG 等由 MITM 层等效生效，不会写进内核配置。写在所有规则之前优先生效。</p></details>
      <button class="btn primary" style="width:100%;margin-top:10px" :disabled="busy" @click="addRule" aria-label="添加规则">添加规则</button>
    </div>

    <div class="section">
      <div class="section-header">我的自定义规则<div style="display:flex;gap:8px;margin-left:auto"><button class="btn btn-sm" @click="doImport" aria-label="导入规则">导入</button><button class="btn btn-sm" @click="doExport" aria-label="导出规则">导出</button></div></div>
      <div class="search-wrap" v-if="custom.length > 5" style="margin:0 0 8px">
        <span class="search-icon"><Icon name="search" :size="16" /></span>
        <input class="search-input" v-model="customQuery" placeholder="搜索自定义规则" aria-label="搜索自定义规则" />
      </div>
      <div class="group">
        <div v-if="!custom.length" class="empty">还没有自定义规则</div>
        <div v-else-if="!customFiltered.length" class="empty">没有匹配「{{ customQuery }}」的规则</div>
        <div v-for="item in customFiltered" :key="item.idx" class="row">
          <div class="row-main">
            <div class="rule-line"><span v-if="isMitmRule(item.r)" class="rule-tag">MITM</span>{{ item.r }}</div>
          </div>
          <IosSelect :modelValue="ruleTargetOf(item.r)" :label="'修改策略 ' + item.r" inline :disabled="busy" @update:modelValue="(v) => changeRuleTarget(item.idx, String(v))">
            <option v-for="t in customTargetChoices(item.r)" :key="t" :value="t">{{ t }}</option>
          </IosSelect>
          <button class="btn btn-sm danger" :disabled="busy" @click="removeRule(item.idx)" aria-label="删除">删除</button>
        </div>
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
      <div class="section-footer">规则集由内核按间隔自动拉取，格式为 Clash 的 payload 列表；添加后立即热重载生效。</div>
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
          </div>
          <button class="btn btn-sm" :disabled="previewBusy === p.name" @click="previewProvider(p.name)" aria-label="预览规则集">{{ previewBusy === p.name ? '…' : '预览' }}</button>
          <button class="btn btn-sm" @click="updateProvider(p.name)" aria-label="更新规则集">更新</button>
          <button class="btn btn-sm danger" @click="removeProvider(p.name)" aria-label="删除规则集">删除</button>
        </div>
      </div>
    </div>
  </template>

  <div v-if="previewOpen" class="sr-sheet-mask" @click="previewOpen = false">
    <div class="sr-sheet" @click.stop>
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
    </div>
  </div>
</template>

<style scoped>
.site-targets { display: flex; gap: 3px; margin-top: 10px; padding: 3px; border-radius: 10px; background: var(--fill); }
.site-targets button { flex: 1; border: none; background: none; padding: 8px 0; border-radius: 8px; font-size: 13.5px; font-weight: 600; color: var(--secondary); cursor: pointer; }
.site-targets button.active { background: var(--card); color: var(--blue); box-shadow: 0 1px 4px rgba(15,23,42,.10); }
.site-presets { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.site-presets button { border: none; background: var(--card); color: var(--label); padding: 6px 10px; border-radius: 9px; font-size: 12px; font-weight: 600; cursor: pointer; box-shadow: 0 1px 0 rgba(15,23,42,.06); }
.site-preview { display: flex; flex-direction: column; gap: 4px; margin-top: 10px; padding: 10px 12px; border-radius: 10px; background: var(--fill); }
.site-preview code { font-size: 11.5px; line-height: 1.45; color: var(--secondary); word-break: break-all; }
</style>
