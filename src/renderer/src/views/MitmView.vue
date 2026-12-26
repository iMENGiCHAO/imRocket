<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { toast, fmtBytes } from '../state'
import Icon from '../components/Icon.vue'
import NavBar from '../components/NavBar.vue'
import IosSelect from '../components/IosSelect.vue'

const st = ref<any>({ enabled: false, running: false, port: 7898, hostnames: [], caPath: '', recordCount: 0 })
const records = ref<any[]>([])
const hostInput = ref('')
const sel = ref<any>(null)
const query = ref('')
const methodFilter = ref('')
const statusFilter = ref('')
const exporting = ref(false)
const replaying = ref(false)
const replayResult = ref<any>(null)
let timer: any = null

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  const method = methodFilter.value.toUpperCase()
  const sf = statusFilter.value
  return records.value.filter((r) => {
    if (method && String(r.method || '').toUpperCase() !== method) return false
    if (sf) {
      const s = Number(r.status) || 0
      if (sf === 'fail') { if (s >= 200 && s < 400) return false }
      else if (sf === '2xx') { if (s < 200 || s >= 300) return false }
      else if (sf === '3xx') { if (s < 300 || s >= 400) return false }
      else if (sf === '4xx') { if (s < 400 || s >= 500) return false }
      else if (sf === '5xx') { if (s < 500) return false }
    }
    if (!q) return true
    const hay = [r.method, r.url, r.host, r.reqBody, r.respBody, JSON.stringify(r.reqHeaders || {}), JSON.stringify(r.respHeaders || {})].join(' ').toLowerCase()
    return hay.includes(q)
  })
})

async function load() {
  try {
    st.value = await window.api.mitmStatus()
    // 解密未运行时没有新记录，不必每 2 秒再拉一次记录列表
    if (st.value && st.value.running) {
      const rs = await window.api.mitmRecords()
      records.value = (rs || []).slice(0, 300)
      if (sel.value) {
        const fresh = records.value.find((x) => x.id === sel.value.id)
        if (fresh) sel.value = fresh
      }
    }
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

async function clear() { await window.api.mitmClear(); records.value = []; sel.value = null; replayResult.value = null; toast('解密记录已清空') }

async function exportHar() {
  if (exporting.value) return
  exporting.value = true
  try {
    const r = await window.api.mitmExportHar()
    if (r?.canceled) return
    if (!r?.ok) { toast(r?.message || '导出失败', true); return }
    toast('已导出 ' + r.count + ' 条记录到：' + r.path)
  } catch (e: any) { toast('导出失败：' + (e.message || e), true) }
  finally { exporting.value = false }
}

async function copyCurl(r: any) {
  try {
    const res = await window.api.mitmCopyCurl(r.id)
    toast(res?.ok ? 'cURL 命令已复制到剪贴板' : (res?.message || '复制失败'), !res?.ok)
  } catch (e: any) { toast('复制失败：' + (e.message || e), true) }
}

async function replay(r: any, direct: boolean) {
  if (replaying.value) return
  replaying.value = true
  replayResult.value = null
  try {
    const res = await window.api.mitmReplay(r.id, { direct, timeoutMs: 15000 })
    replayResult.value = { ...res, recordId: r.id, direct }
    if (res?.ok) toast('重放完成：HTTP ' + res.status + ' · ' + res.ms + 'ms')
    else toast('重放失败：' + (res?.error || '未知错误'), true)
  } catch (e: any) { toast('重放失败：' + (e.message || e), true) }
  finally { replaying.value = false }
}

function pick(r: any) { sel.value = r; replayResult.value = null }

onMounted(async () => { await load(); hostInput.value = (st.value.hostnames || []).join('\n'); timer = setInterval(() => { if (!document.hidden) void load() }, 2000) })
onBeforeUnmount(() => { if (timer) clearInterval(timer) })

</script>

<template>
  <NavBar title="HTTPS 解密" right-text="清空" @right="clear" />

  <div class="section">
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
    <div class="section-header">解密记录 ({{ filtered.length }}/{{ records.length }})</div>
    <div class="mitm-filter">
      <div class="field-box"><input class="field" v-model="query" placeholder="搜索 URL / 主机 / 请求头 / 正文" aria-label="搜索解密记录" /></div>
      <div class="mitm-filter-row">
        <IosSelect v-model="methodFilter" label="请求方法">
          <option value="">全部方法</option>
          <option value="GET">GET</option><option value="POST">POST</option><option value="PUT">PUT</option>
          <option value="DELETE">DELETE</option><option value="PATCH">PATCH</option><option value="OPTIONS">OPTIONS</option><option value="HEAD">HEAD</option>
        </IosSelect>
        <IosSelect v-model="statusFilter" label="状态码">
          <option value="">全部状态</option>
          <option value="2xx">2xx</option><option value="3xx">3xx</option><option value="4xx">4xx</option>
          <option value="5xx">5xx</option><option value="fail">失败</option>
        </IosSelect>
        <button class="btn btn-sm" :disabled="!records.length || exporting" @click="exportHar" aria-label="导出 HAR">导出 HAR</button>
      </div>
    </div>
    <div class="group">
      <div v-if="!records.length" class="empty">还没有解密记录</div>
      <div v-else-if="!filtered.length" class="empty">没有匹配的记录</div>
      <div role="button" tabindex="0" v-kb v-for="r in filtered" :key="r.id" class="row clickable mitm-row" :class="{ chosen: sel && sel.id === r.id }" @click="pick(r)" aria-label="解密记录">
        <div class="row-main">
          <div class="row-title" style="word-break:break-all">{{ r.method }} {{ r.url }}</div>
          <div class="row-sub">{{ r.status }} · {{ fmtBytes(r.respBytes) }} · {{ r.ms }}ms</div>
        </div>
      </div>
    </div>
    <div class="section-footer">记录最多保留 500 条；搜索覆盖 URL、主机、请求头、响应头与正文（正文单条最多缓存 4 KB 展示，HAR 导出同样受 64 KB 缓存上限约束）。</div>
  </div>

  <div v-if="sel" class="section">
    <div class="section-header">请求详情 #{{ sel.id }}</div>
    <div class="mitm-actions">
      <button class="btn btn-sm" @click="copyCurl(sel)" aria-label="复制 cURL">复制 cURL</button>
      <button class="btn btn-sm primary" :disabled="replaying" @click="replay(sel, false)" aria-label="经代理重放">{{ replaying ? '重放中…' : '重放（走代理）' }}</button>
      <button class="btn btn-sm" :disabled="replaying" @click="replay(sel, true)" aria-label="直连重放">直连重放</button>
    </div>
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

  <div v-if="replayResult" class="section">
    <div class="section-header">重放结果（{{ replayResult.direct ? '直连' : '经代理' }}）</div>
    <div class="group">
      <div class="row">
        <div class="row-main">
          <div class="row-title">{{ replayResult.ok ? 'HTTP ' + replayResult.status : '重放失败' }} · {{ replayResult.ms }}ms<span v-if="replayResult.bytes"> · {{ fmtBytes(replayResult.bytes) }}</span></div>
          <div v-if="replayResult.error" class="row-sub" data-no-i18n style="color:var(--red,#ff3b30)">{{ replayResult.error }}</div>
        </div>
      </div>
      <div class="row"><div class="row-main"><div class="row-title">响应头</div>
        <pre style="white-space:pre-wrap;word-break:break-all;font-size:11px">{{ JSON.stringify(replayResult.headers || {}, null, 1) }}</pre></div></div>
      <div class="row"><div class="row-main"><div class="row-title">响应体（预览）</div>
        <pre style="white-space:pre-wrap;word-break:break-all;font-size:11px">{{ replayResult.body || '(空)' }}</pre></div></div>
    </div>
  </div>
</template>

<style scoped>
.mitm-filter { padding: 0 2px 10px; }
.mitm-filter-row { display: flex; align-items: center; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
.mitm-filter-row .btn { margin-left: auto; }
.mitm-row.chosen { background: var(--lg-surface); }
.mitm-actions { display: flex; gap: 8px; padding: 0 2px 10px; flex-wrap: wrap; }
.mitm-actions .btn { flex: 1; min-width: 96px; }
</style>