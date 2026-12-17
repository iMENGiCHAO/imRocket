<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { toast, back } from '../state'
import Icon from '../components/Icon.vue'

const st = ref<any>({ enabled: false, running: false, port: 7898, hostnames: [], caPath: '', recordCount: 0 })
const records = ref<any[]>([])
const hostInput = ref('')
const sel = ref<any>(null)
let timer: any = null

async function load() {
  try {
    st.value = await window.api.mitmStatus()
    const rs = await window.api.mitmRecords()
    records.value = (rs || []).slice(0, 200)
  } catch (e: any) { /* 首次可能还没起 */ }
}

async function toggle() {
  try {
    if (st.value.running) { await window.api.mitmStop(); toast('HTTPS 解密已关闭') }
    else { await window.api.mitmStart(); toast('HTTPS 解密已开启，系统代理已指向 MITM 端口') }
    await load()
  } catch (e: any) { toast('操作失败：' + (e.message || e), true); await load() }
}

async function saveHosts() {
  const list = hostInput.value.split(/[\n,]/).map(s => s.trim()).filter(Boolean)
  await window.api.mitmSetHostnames(list)
  toast('解密主机名已保存：' + list.length + ' 条')
  await load()
}

async function exportCA() {
  try { const r = await window.api.mitmExportCA(); toast('CA 已导出到：' + r.path) } catch (e: any) { toast('导出失败：' + (e.message || e), true) }
}

async function installCA() {
  try { const r = await window.api.mitmInstallCA(); toast(r.ok ? 'CA 已加入钥匙串并信任' : '安装失败：' + r.message) } catch (e: any) { toast('安装失败：' + (e.message || e), true) }
}

async function clear() { await window.api.mitmClear(); records.value = []; toast('解密记录已清空') }

onMounted(async () => { await load(); hostInput.value = (st.value.hostnames || []).join('\n'); timer = setInterval(load, 2000) })
onBeforeUnmount(() => { if (timer) clearInterval(timer) })

function fmtBytes(n: number): string { const v = Number(n) || 0; if (v < 1024) return v + ' B'; if (v < 1048576) return (v / 1024).toFixed(1) + ' KB'; return (v / 1048576).toFixed(1) + ' MB' }
</script>

<template>
  <div class="navbar">
    <div role="button" tabindex="0" v-kb class="nav-left" @click="back()" aria-label="nav-left"><span class="chevron-back"><Icon name="chevron-left" :size="20" /></span>返回</div>
    <div class="nav-title">HTTPS 解密</div>
    <div role="button" tabindex="0" v-kb class="nav-right" @click="clear" aria-label="nav-right">清空</div>
  </div>

  <div class="section" style="margin-top:14px">
    <div class="group">
      <div class="row">
        <div class="icon blue"><Icon name="shield" :size="18" /></div>
        <div class="row-main"><div class="row-title">HTTPS 解密（MITM）</div>
          <div class="row-sub">{{ st.running ? '运行中 · 端口 ' + st.port : '未开启' }}</div></div>
        <button class="ios-switch" :class="{ on: st.running }" @click="toggle" aria-label="HTTPS 解密开关"></button>
      </div>
    </div>
    <div class="section-footer">开启后系统代理指向 MITM 端口，仅对下方「解密主机名」里的域名做中间人解密，其余流量原样透传。</div>
  </div>

  <div class="section">
    <div class="section-header">CA 证书</div>
    <div class="group">
      <div class="row">
        <div class="row-main"><div class="row-title">根证书</div>
          <div class="row-sub" style="word-break:break-all">{{ st.caPath }}</div></div>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="exportCA" aria-label="导出 CA">
        <div class="icon blue"><Icon name="doc-text" :size="18" /></div>
        <div class="row-main"><div class="row-title">导出 CA 证书</div><div class="row-sub">保存到桌面</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="installCA" aria-label="安装并信任 CA">
        <div class="icon blue"><Icon name="shield" :size="18" /></div>
        <div class="row-main"><div class="row-title">安装并信任 CA</div><div class="row-sub">加入登录钥匙串（会弹系统授权）</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">解密主机名</div>
    <div class="field-box">
      <textarea class="field" v-model="hostInput" rows="4" placeholder="example.com&#10;*.googleapis.com"></textarea>
    </div>
    <div class="section-footer">每行一个，支持 *.domain.com 通配；留空则不解密任何 HTTPS。</div>
    <button class="btn primary" style="width:100%;margin-top:10px" @click="saveHosts" aria-label="保存解密主机名">保存</button>
  </div>

  <div class="section">
    <div class="section-header">解密记录 ({{ records.length }})</div>
    <div class="group">
      <div v-if="!records.length" class="empty">还没有解密记录</div>
      <div role="button" tabindex="0" v-kb v-for="r in records" :key="r.id" class="row clickable" @click="sel = r" aria-label="解密记录">
        <div class="row-main">
          <div class="row-title" style="word-break:break-all">{{ r.method }} {{ r.url }}</div>
          <div class="row-sub">{{ r.status }} · {{ fmtBytes(r.respBytes) }} · {{ r.ms }}ms</div>
        </div>
      </div>
    </div>
  </div>

  <div v-if="sel" class="section">
    <div class="section-header">请求详情 #{{ sel.id }}</div>
    <div class="group">
      <div class="row"><div class="row-main"><div class="row-title">请求头</div>
        <pre style="white-space:pre-wrap;word-break:break-all;font-size:11px">{{ JSON.stringify(sel.reqHeaders, null, 1) }}</pre></div></div>
      <div class="row"><div class="row-main"><div class="row-title">请求体</div>
        <pre style="white-space:pre-wrap;word-break:break-all;font-size:11px">{{ sel.reqBody || '(空)' }}</pre></div></div>
      <div class="row"><div class="row-main"><div class="row-title">响应头</div>
        <pre style="white-space:pre-wrap;word-break:break-all;font-size:11px">{{ JSON.stringify(sel.respHeaders, null, 1) }}</pre></div></div>
      <div class="row"><div class="row-main"><div class="row-title">响应体</div>
        <pre style="white-space:pre-wrap;word-break:break-all;font-size:11px">{{ sel.respBody || '(空)' }}</pre></div></div>
    </div>
  </div>
</template>
