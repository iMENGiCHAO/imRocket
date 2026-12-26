<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { S, toast } from '../state'
import NavBar from '../components/NavBar.vue'
import { normalizeDnsPatch, normalizePolicyRows, normalizeFakeIpFilter, normalizeFallbackIpcidr } from '../../../main/dns-advanced'

const nameserver = ref('')
const fallback = ref('')
const enhanced = ref('fake-ip')
const fakeIpRange = ref('')
const enable = ref(true)
const ipv6 = ref(false)
const defaultNs = ref('')
const proxyNs = ref('')
const respectRules = ref(false)
const fallbackGeoip = ref(true)
const fallbackCode = ref('CN')
const policyRows = ref<Array<{ match: string; servers: string }>>([])
const fakeIpFilterText = ref('')
const fallbackIpcidrText = ref('')

/** 一键 DNS 预设：与主进程 DNS_PRESETS 保持一致（门禁测试核对） */
const PRESETS = {
  encrypted: {
    nameserver: ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'],
    fallback: ['https://cloudflare-dns.com/dns-query', 'https://dns.google/dns-query'],
    defaultNameserver: ['223.5.5.5', '119.29.29.29'],
    proxyServerNameserver: ['223.5.5.5', '119.29.29.29'],
    respectRules: true,
    fallbackFilterGeoip: true,
    fallbackFilterGeoipCode: 'CN',
    ipv6: false
  },
  cn: {
    nameserver: ['223.5.5.5', '119.29.29.29'],
    fallback: ['119.29.29.29', '223.5.5.5'],
    defaultNameserver: ['223.5.5.5', '119.29.29.29'],
    proxyServerNameserver: ['223.5.5.5', '119.29.29.29'],
    respectRules: false,
    fallbackFilterGeoip: true,
    fallbackFilterGeoipCode: 'CN',
    ipv6: false
  },
  proxy: {
    nameserver: ['https://dns.google/dns-query', 'https://cloudflare-dns.com/dns-query'],
    fallback: ['https://dns.google/dns-query', 'https://cloudflare-dns.com/dns-query'],
    defaultNameserver: ['223.5.5.5', '119.29.29.29'],
    proxyServerNameserver: ['223.5.5.5', '119.29.29.29'],
    respectRules: true,
    fallbackFilterGeoip: false,
    fallbackFilterGeoipCode: 'CN',
    ipv6: false
  }
} as const
const appliedPreset = ref('')
const encryptedNow = computed(() => {
  const all = [...split(nameserver.value), ...split(fallback.value)]
  return all.length > 0 && all.every((s) => /^(https|tls|quic|h3):\/\//i.test(s))
})

function applyPreset(name: 'encrypted' | 'cn' | 'proxy') {
  const p = PRESETS[name]
  nameserver.value = p.nameserver.join(', ')
  fallback.value = p.fallback.join(', ')
  defaultNs.value = p.defaultNameserver.join(', ')
  proxyNs.value = p.proxyServerNameserver.join(', ')
  respectRules.value = !!p.respectRules
  fallbackGeoip.value = !!p.fallbackFilterGeoip
  fallbackCode.value = p.fallbackFilterGeoipCode
  ipv6.value = !!p.ipv6
  appliedPreset.value = name
}

function syncFrom(d: any): void {
  nameserver.value = (d.nameserver || []).join(', ')
  fallback.value = (d.fallback || []).join(', ')
  enhanced.value = d.enhancedMode || 'fake-ip'
  fakeIpRange.value = d.fakeIpRange || '198.18.0.1/16'
  enable.value = d.enable !== false
  ipv6.value = !!d.ipv6
  defaultNs.value = (d.defaultNameserver || []).join(', ')
  proxyNs.value = (d.proxyServerNameserver || []).join(', ')
  respectRules.value = d.respectRules === true
  fallbackGeoip.value = d.fallbackFilterGeoip !== false
  fallbackCode.value = d.fallbackFilterGeoipCode || 'CN'
  policyRows.value = Object.entries(d.nameserverPolicy || {}).map(([k, v]: any) => ({
    match: k,
    servers: Array.isArray(v) ? v.join(', ') : String(v ?? '')
  }))
  fakeIpFilterText.value = Array.isArray(d.fakeIpFilter) ? d.fakeIpFilter.join('\n') : ''
  fallbackIpcidrText.value = Array.isArray(d.fallbackFilterIpcidr) ? d.fallbackFilterIpcidr.join('\n') : ''
}

onMounted(async () => {
  const d = await window.api.getDns()
  syncFrom(d || {})
})

function split(s: string): string[] {
  return s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean)
}

function addPolicy(): void {
  policyRows.value.push({ match: '', servers: '' })
}

function removePolicy(i: number): void {
  policyRows.value.splice(i, 1)
}

async function save() {
  try {
    // 结构化「域名策略」与 fake-ip-filter / fallback ipcidr 先做与主进程一致的本地校验
    const pRes = normalizePolicyRows(policyRows.value)
    if (!pRes.ok) { toast(pRes.error, true); return }
    const fRes = normalizeFakeIpFilter(fakeIpFilterText.value)
    if (!fRes.ok) { toast(fRes.error, true); return }
    const cRes = normalizeFallbackIpcidr(fallbackIpcidrText.value)
    if (!cRes.ok) { toast(cRes.error, true); return }
    const patch = {
      enable: enable.value,
      ipv6: ipv6.value,
      enhancedMode: enhanced.value,
      nameserver: split(nameserver.value),
      fallback: split(fallback.value),
      defaultNameserver: split(defaultNs.value),
      proxyServerNameserver: split(proxyNs.value),
      respectRules: respectRules.value,
      fallbackFilterGeoip: fallbackGeoip.value,
      fallbackFilterGeoipCode: fallbackCode.value.trim() || 'CN',
      nameserverPolicy: pRes.value,
      fakeIpFilter: fRes.value,
      fallbackFilterIpcidr: cRes.value,
      fakeIpRange: fakeIpRange.value.trim()
    }
    const check = normalizeDnsPatch(patch)
    if (!check.ok) { toast(check.error, true); return }
    const r = await window.api.setDns(patch)
    S.settings.dns = r
    syncFrom(r || {})
    toast('DNS 设置已保存并生效')
  } catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}
</script>

<template>
  <NavBar title="DNS 设置" right-text="保存" @right="save" />

  <div class="section">
    <div class="section-header">加密 DNS 预设</div>
    <div class="group">
      <div class="row">
        <div class="row-main">
          <div class="row-title">加密 DNS（推荐）</div>
          <div class="row-sub">国内 DoH 主解析 + 国外 DoH 备用，遵循分流规则，防 DNS 泄漏</div>
        </div>
        <button class="btn btn-sm" @click="applyPreset('encrypted')" aria-label="套用加密 DNS（推荐）">套用</button>
      </div>
      <div class="row">
        <div class="row-main">
          <div class="row-title">国内直连</div>
          <div class="row-sub">阿里 / 腾讯明文 DNS，延迟最低，适合只访问国内服务</div>
        </div>
        <button class="btn btn-sm" @click="applyPreset('cn')" aria-label="套用国内直连">套用</button>
      </div>
      <div class="row">
        <div class="row-main">
          <div class="row-title">全部走代理</div>
          <div class="row-sub">Google / Cloudflare DoH 全部经代理查询，隐私最强</div>
        </div>
        <button class="btn btn-sm" @click="applyPreset('proxy')" aria-label="套用全部走代理">套用</button>
      </div>
    </div>
    <div class="section-footer">
      <span v-if="encryptedNow">DNS 上游已全部加密（DoH/DoT/DoQ）</span>
      <span v-else>当前包含明文 DNS，建议套用加密预设</span>
      <span v-if="appliedPreset">已套用预设，点右上角保存生效</span>
    </div>
  </div>

  <div class="section">
    <div class="group">
      <div class="row">
        <div class="row-main"><div class="row-title">启用 DNS</div></div>
        <button class="ios-switch" :class="{ on: enable }" @click="enable = !enable" aria-label="启用 DNS"></button>
      </div>
      <div class="row">
        <div class="row-main"><div class="row-title">增强模式</div></div>
        <div class="segmented" style="width:200px">
          <button :class="{ active: enhanced === 'fake-ip' }" @click="enhanced = 'fake-ip'" aria-label="fake-ip">fake-ip</button>
          <button :class="{ active: enhanced === 'redir-host' }" @click="enhanced = 'redir-host'" aria-label="redir-host">redir-host</button>
        </div>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="group">
      <div class="row">
        <div class="row-main"><div class="row-title">DNS 查询遵循路由规则</div>
          <div class="row-sub">开启后 DNS 上游请求也按分流规则走代理；TUN 模式下 53 端口 DNS 始终接管</div></div>
        <button class="ios-switch" :class="{ on: respectRules }" @click="respectRules = !respectRules" aria-label="DNS 查询遵循路由规则"></button>
      </div>
      <div class="row">
        <div class="row-main"><div class="row-title">IPv6 解析</div>
          <div class="row-sub">关闭可避免 IPv6 泄漏</div></div>
        <button class="ios-switch" :class="{ on: ipv6 }" @click="ipv6 = !ipv6" aria-label="IPv6 解析"></button>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">默认 DNS（解析 DNS 服务器自身用）</div>
    <div class="field-box"><input class="field" v-model="defaultNs" placeholder="223.5.5.5, 119.29.29.29" /></div>
    <div class="section-footer">必须是 IP，不能是域名，否则会形成解析循环。</div>
  </div>

  <div class="section">
    <div class="section-header">名称服务器（nameserver）</div>
    <div class="field-box"><textarea class="field" v-model="nameserver" rows="2" placeholder="223.5.5.5, 119.29.29.29"></textarea></div>
    <div class="section-footer">用逗号或换行分隔，可填 IP、tls://、https:// 等。</div>
  </div>

  <div class="section">
    <div class="section-header">备用 DNS（fallback）</div>
    <div class="field-box"><textarea class="field" v-model="fallback" rows="2" placeholder="8.8.8.8, 1.1.1.1"></textarea></div>
  </div>

  <div class="section">
    <div class="section-header">代理 DNS（proxy-server-nameserver）</div>
    <div class="field-box"><input class="field" v-model="proxyNs" placeholder="223.5.5.5" /></div>
    <div class="section-footer">走代理的域名用这个 DNS 解析，避免 DNS 泄露。</div>
  </div>

  <div class="section">
    <div class="section-header">域名策略（nameserver-policy）</div>
    <div v-if="policyRows.length" class="group">
      <div v-for="(r, i) in policyRows" :key="i" class="row policy-row">
        <div class="policy-col">
          <input class="sr-inline-input policy-input" v-model="r.match" placeholder="匹配规则，如 geosite:cn 或 +.example.com" aria-label="域名策略匹配规则" />
          <input class="sr-inline-input policy-input" v-model="r.servers" placeholder="DNS 地址，逗号分隔，如 223.5.5.5, 119.29.29.29" aria-label="域名策略 DNS 地址" />
        </div>
        <button class="btn btn-sm policy-del" @click="removePolicy(i)" aria-label="删除域名策略">删除</button>
      </div>
    </div>
    <div v-else class="policy-empty">尚未添加域名策略，点击下方按钮为指定域名或 geosite 指定专用 DNS。</div>
    <button class="btn" style="width:100%;margin-top:8px" @click="addPolicy" aria-label="添加域名策略">+ 添加域名策略</button>
    <div class="section-footer">为指定域名、geosite 或 rule-set 指定专用 DNS；每行一条匹配规则与一组 DNS，支持 +.example.com、geosite:cn、rule-set:xxx。</div>
  </div>

  <div class="section">
    <div class="section-header">fake-ip 过滤（fake-ip-filter）</div>
    <div class="field-box"><textarea class="field" v-model="fakeIpFilterText" rows="4" placeholder="每行一条域名匹配规则，例如 *.lan、+.ntp.org、time.*.com" aria-label="fake-ip 过滤列表"></textarea></div>
    <div class="section-footer">命中列表的域名返回真实 IP，不分配 fake-ip；留空使用内置默认保护列表（9 项）；仅 fake-ip 模式生效。</div>
  </div>

  <div class="section">
    <div class="section-header">fallback 过滤</div>
    <div class="group">
      <div class="row">
        <div class="row-main"><div class="row-title">按地理位置过滤</div>
          <div class="row-sub">境内域名不走 fallback</div></div>
        <button class="ios-switch" :class="{ on: fallbackGeoip }" @click="fallbackGeoip = !fallbackGeoip" aria-label="fallback 地理位置过滤"></button>
      </div>
      <div v-if="fallbackGeoip" class="row no-icon">
        <div class="row-main"><div class="row-title">国家代码</div></div>
        <input v-model="fallbackCode" class="sr-inline-input w64" aria-label="回落 DNS 编号" />
      </div>
    </div>
    <div v-if="fallbackGeoip" class="field-box" style="margin-top:8px">
      <textarea class="field" v-model="fallbackIpcidrText" rows="2" placeholder="240.0.0.0/4" aria-label="回退 IP 段列表"></textarea>
    </div>
    <div v-if="fallbackGeoip" class="section-footer">回退 IP 段（ipcidr）：每行一个 CIDR，命中这些网段的解析结果改用 fallback；留空使用默认 240.0.0.0/4。</div>
  </div>

  <div class="section">
    <div class="section-header">fake-ip 地址段</div>
    <div class="field-box"><input class="field" v-model="fakeIpRange" placeholder="198.18.0.1/16" /></div>
  </div>

  <div class="section" style="padding-bottom:30px">
    <button class="btn primary" style="width:100%" @click="save" aria-label="保存并应用">保存并应用</button>
  </div>
</template>

<style scoped>
.policy-row { align-items: center; gap: 10px; padding: 10px 12px; }
.policy-col { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.policy-col .policy-input { width: 100%; text-align: left; font-size: 14px; }
.policy-del { flex: none; }
.policy-empty { padding: 14px 16px; border-radius: 12px; background: var(--fill); color: var(--secondary); font-size: 13px; line-height: 1.5; }
</style>