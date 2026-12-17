<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { S, toast, loadSettings, go, switchTab, back } from '../state'
import Icon from '../components/Icon.vue'

const nameserver = ref('')
const fallback = ref('')
const enhanced = ref('fake-ip')
const fakeIpRange = ref('')
const enable = ref(true)
const ipv6 = ref(false)
const defaultNs = ref('')
const proxyNs = ref('')
const hijackAnyPort = ref(true)
const fallbackGeoip = ref(true)
const fallbackCode = ref('CN')
const policyText = ref('')

onMounted(async () => {
  const d = await window.api.getDns()
  nameserver.value = (d.nameserver || []).join(', ')
  fallback.value = (d.fallback || []).join(', ')
  enhanced.value = d.enhancedMode || 'fake-ip'
  fakeIpRange.value = d.fakeIpRange || '198.18.0.1/16'
  enable.value = d.enable !== false
  ipv6.value = !!d.ipv6
  defaultNs.value = (d.defaultNameserver || []).join(', ')
  proxyNs.value = (d.proxyServerNameserver || []).join(', ')
  hijackAnyPort.value = d.hijackAnyPort !== false
  fallbackGeoip.value = d.fallbackFilterGeoip !== false
  fallbackCode.value = d.fallbackFilterGeoipCode || 'CN'
  policyText.value = Object.entries(d.nameserverPolicy || {})
    .map(([k, v]: any) => k + ',' + (Array.isArray(v) ? v.join('|') : v))
    .join('\n')
})

function split(s: string): string[] {
  return s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean)
}

async function save() {
  try {
    // 域名策略：每行 "匹配域,nameserver|nameserver"
    const nameserverPolicy: Record<string, string[]> = {}
    for (const line of policyText.value.split('\n')) {
      const t = line.trim()
      if (!t) continue
      const idx = t.indexOf(',')
      if (idx <= 0) continue
      const key = t.slice(0, idx).trim()
      const val = t.slice(idx + 1).split('|').map(x => x.trim()).filter(Boolean)
      if (key && val.length) nameserverPolicy[key] = val
    }
    const r = await window.api.setDns({
      enable: enable.value,
      ipv6: ipv6.value,
      enhancedMode: enhanced.value,
      nameserver: split(nameserver.value),
      fallback: split(fallback.value),
      defaultNameserver: split(defaultNs.value),
      proxyServerNameserver: split(proxyNs.value),
      hijackAnyPort: hijackAnyPort.value,
      fallbackFilterGeoip: fallbackGeoip.value,
      fallbackFilterGeoipCode: fallbackCode.value.trim() || 'CN',
      nameserverPolicy,
      fakeIpRange: fakeIpRange.value.trim()
    })
    S.settings.dns = r
    toast('DNS 设置已保存并生效')
  } catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}
</script>

<template>
  <div class="navbar">
    <div role="button" tabindex="0" v-kb class="nav-left" @click="back()" aria-label="nav-left"><span class="chevron-back"><Icon name="chevron-left" :size="20" /></span>返回</div>
    <div class="nav-title">DNS 设置</div>
    <div role="button" tabindex="0" v-kb class="nav-right" @click="save" aria-label="nav-right">保存</div>
  </div>

  <div class="section" style="margin-top:14px">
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
        <div class="row-main"><div class="row-title">DNS 劫持</div>
          <div class="row-sub">拦截所有 53 端口 DNS 请求，防止绕过</div></div>
        <button class="ios-switch" :class="{ on: hijackAnyPort }" @click="hijackAnyPort = !hijackAnyPort" aria-label="DNS 劫持"></button>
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
    <div class="field-box"><textarea class="field" v-model="policyText" rows="3" placeholder="geosite:cn,223.5.5.5|119.29.29.29"></textarea></div>
    <div class="section-footer">每行一条：匹配规则,DNS地址|DNS地址。支持 geosite:cn、+.example.com 等。</div>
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
        <input v-model="fallbackCode" style="width:64px;text-align:right;border:none;outline:none;font-size:16px;color:var(--secondary);background:transparent" />
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">fake-ip 地址段</div>
    <div class="field-box"><input class="field" v-model="fakeIpRange" placeholder="198.18.0.1/16" /></div>
  </div>

  <div class="section" style="padding-bottom:30px">
    <button class="btn primary" style="width:100%" @click="save" aria-label="保存并应用">保存并应用</button>
  </div>
</template>
