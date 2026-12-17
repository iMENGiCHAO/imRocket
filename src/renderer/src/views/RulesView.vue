<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { S, loadRules, toast, go, switchTab, back } from '../state'
import Icon from '../components/Icon.vue'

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

async function persist(next: string[]): Promise<boolean> {
  busy.value = true
  try {
    // 主进程保存前会用 mihomo -t 解析输出文本预校验，非法规则会抛错（不会落库、不会让内核崩溃）
    await window.api.setCustomRules(next)
    custom.value = next
    await loadRules()
    toast('规则已保存并生效')
    return true
  } catch (e: any) {
    toast('保存失败：' + errText(e), true)
    return false
  } finally { busy.value = false }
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

onMounted(async () => {
  custom.value = await window.api.getCustomRules()
  await loadRules()
  await loadProviders()
})
</script>

<template>
  <div class="navbar">
    <div role="button" tabindex="0" v-kb class="nav-left" @click="back()" aria-label="nav-left"><span class="chevron-back"><Icon name="chevron-left" :size="20" /></span>返回</div>
    <div class="nav-title">分流规则</div>
  </div>

  <div class="section" style="margin-top:14px">
    <div class="segmented">
      <button :class="{ active: tab === 'custom' }" @click="tab = 'custom'" aria-label="自定义规则">自定义 ({{ custom.length }})</button>
      <button :class="{ active: tab === 'all' }" @click="tab = 'all'; loadRules()" aria-label="全部规则">全部 ({{ allRules.length }})</button>
      <button :class="{ active: tab === 'providers' }" @click="tab = 'providers'; loadProviders()" aria-label="规则集">规则集 ({{ providers.length }})</button>
    </div>
  </div>

  <template v-if="tab === 'custom'">
    <div class="section">
      <div class="section-header">新增规则</div>
      <div class="field-box">
        <div style="display:flex;gap:8px;padding:8px 0">
          <select class="field" v-model="ruleType" aria-label="规则类型" style="flex:1.2">
            <option v-for="t in RULE_TYPES" :key="t.v" :value="t.v">{{ t.label }}</option>
          </select>
          <select class="field" v-model="ruleTarget" aria-label="命中策略" style="flex:1">
            <option v-for="p in RULE_TARGETS" :key="p.v" :value="p.v">{{ p.label }}</option>
          </select>
        </div>
        <input class="field" v-model="rulePayload" :placeholder="ruleMeta.ph" :disabled="ruleType === 'MATCH'" aria-label="规则内容" />
        <input class="field" v-model="newRule" placeholder="或直接手写整条：DOMAIN-SUFFIX,example.com,PROXY" aria-label="规则输入" style="margin-top:8px" />
      </div>
      <div class="section-footer">{{ ruleMeta.hint }}<br />预览：<code>{{ rulePreview }}</code></div>
      <div class="section-footer">支持 DOMAIN / DOMAIN-SUFFIX / DOMAIN-KEYWORD / DOMAIN-WILDCARD / DOMAIN-REGEX / GEOSITE / GEOIP / IP-CIDR / IP-ASN / DST-PORT / SRC-PORT / AND / OR / NOT / PROCESS-NAME / IN-TYPE / MATCH；USER-AGENT / URL-REGEX / REJECT-IMG 等由 MITM 层等效生效，不会写进内核配置。写在所有规则之前优先生效。</div>
      <button class="btn primary" style="width:100%;margin-top:10px" :disabled="busy" @click="addRule" aria-label="添加规则">添加规则</button>
    </div>

    <div class="section">
      <div class="section-header">我的自定义规则<div style="display:flex;gap:8px;margin-left:auto"><button class="btn btn-sm" @click="doImport" aria-label="导入规则">导入</button><button class="btn btn-sm" @click="doExport" aria-label="导出规则">导出</button></div></div>
      <div class="group">
        <div v-if="!custom.length" class="empty">还没有自定义规则</div>
        <div v-for="(r, i) in custom" :key="i" class="row">
          <div class="row-main">
            <div class="rule-line"><span v-if="isMitmRule(r)" class="rule-tag">MITM</span>{{ r }}</div>
          </div>
          <button class="btn btn-sm danger" @click="removeRule(i)" aria-label="删除">删除</button>
        </div>
      </div>
    </div>
  </template>

  <template v-else-if="tab === 'all'">
    <div class="section">
      <div class="section-header">当前生效规则（来自内核）</div>
      <div class="group">
        <div v-if="!allRules.length" class="empty">无规则数据</div>
        <div v-for="(r, i) in allRules" :key="i" class="row">
          <div class="row-main">
            <div class="rule-line"><span class="rule-tag">{{ r.type }}</span>{{ r.payload }}</div>
            <div class="row-sub">→ {{ r.proxy }}  {{ r.size ? '· ' + r.size + ' 条' : '' }}</div>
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
        <div style="display:flex;gap:8px;padding:8px 0">
          <select class="field" v-model="rpBehavior" aria-label="规则类型">
            <option value="classical">classical（含类型前缀）</option>
            <option value="domain">domain（纯域名）</option>
            <option value="ipcidr">ipcidr（纯 IP 段）</option>
          </select>
          <select class="field" v-model="rpTarget" aria-label="命中策略">
            <option value="PROXY">命中走 PROXY</option>
            <option value="DIRECT">命中走 DIRECT</option>
            <option value="REJECT">命中拦截 REJECT</option>
          </select>
          <input class="field" v-model.number="rpInterval" type="number" placeholder="更新间隔(秒)" aria-label="更新间隔" />
        </div>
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
          <button class="btn btn-sm" @click="updateProvider(p.name)" aria-label="更新规则集">更新</button>
          <button class="btn btn-sm danger" @click="removeProvider(p.name)" aria-label="删除规则集">删除</button>
        </div>
      </div>
    </div>
  </template>
</template>
