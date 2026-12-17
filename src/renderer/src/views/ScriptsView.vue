<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { toast, back } from '../state'
import Icon from '../components/Icon.vue'
import IosSelect from '../components/IosSelect.vue'

const list = ref<any[]>([])
const types = ref<string[]>(['http-request', 'http-response', 'rule', 'dns', 'cron', 'event'])
const engines = ref<string[]>(['auto', 'jsc', 'webview'])
const editing = ref<any | null>(null)
const code = ref('')
const testOut = ref('')
const cronStatus = ref<any[]>([])

async function load() {
  try {
    list.value = await window.api.scriptsList() || []
    const t = await window.api.scriptsTypes()
    if (t && t.types) types.value = t.types
    if (t && t.engines) engines.value = t.engines
    cronStatus.value = await window.api.scriptsCronStatus() || []
  } catch (e: any) { toast('读取失败：' + (e.message || e), true) }
}
async function save() {
  try { await window.api.scriptsSet(list.value); toast('脚本已保存') }
  catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}
function addNew() {
  editing.value = { id: 'sc' + Date.now(), name: '新脚本', type: 'http-request', engine: 'auto', pattern: '', code: '', enabled: true, cron: '*/5 * * * *' }
  code.value = ''
}
function edit(s: any) { editing.value = { ...s }; code.value = s.code || '' }
function closeEdit() { editing.value = null; testOut.value = '' }
async function commitEdit() {
  if (!editing.value) return
  editing.value.code = code.value
  const i = list.value.findIndex(x => x.id === editing.value.id)
  if (i >= 0) list.value[i] = { ...editing.value }
  else list.value.push({ ...editing.value })
  await save()
  closeEdit()
}
async function del(id: string) { list.value = list.value.filter(x => x.id !== id); await save() }
async function toggle(s: any) { s.enabled = !s.enabled; await save() }
async function runTest() {
  try {
    const t = editing.value?.type || 'http-request'
    const ctx: any = t === 'event' ? { $event: 'ui-test', $payload: { from: 'ScriptsView' } }
      : t === 'dns' ? { $domain: 'example.com', $dnsQuery: { domain: 'example.com', type: 'A' } }
      : { $request: { url: 'https://example.com/test', method: 'GET', headers: {}, body: '' }, $response: { status: 200, headers: {}, body: 'test body' } }
    const r = await window.api.scriptsTest(code.value, ctx)
    let extra = ''
    if (t === 'event') {
      const ev = await window.api.scriptsEmitEvent('ui-test', { from: 'ScriptsView' })
      extra = '\n[事件总线] ' + JSON.stringify(ev)
    }
    testOut.value = (JSON.stringify(r, null, 1) + extra).slice(0, 2000)
  } catch (e: any) { testOut.value = 'ERR: ' + (e.message || e) }
}
onMounted(load)
</script>

<template>
  <div class="navbar">
    <div role="button" tabindex="0" v-kb class="nav-left" @click="back()" aria-label="nav-left"><span class="chevron-back"><Icon name="chevron-left" :size="20" /></span>返回</div>
    <div class="nav-title">脚本</div>
    <div role="button" tabindex="0" v-kb class="nav-right" @click="addNew" aria-label="nav-right">新增</div>
  </div>

  <div class="section">
    <div class="section-header">脚本 ({{ list.length }})</div>
    <div class="group">
      <div v-if="!list.length" class="empty">还没有脚本。点右上角「新增」创建。</div>
      <div v-for="s in list" :key="s.id" class="row">
        <div class="row-main">
          <div class="row-title">{{ s.name }} <span style="color:var(--secondary);font-size:12px">{{ s.type }}</span></div>
          <div class="row-sub">{{ s.type === 'cron' ? ('cron: ' + (s.cron || '*/5 * * * *') + (cronStatus.find(c => c.id === s.id)?.nextAt ? ' · 下次 ' + new Date(cronStatus.find(c => c.id === s.id).nextAt).toLocaleTimeString() : (cronStatus.find(c => c.id === s.id)?.error ? ' · ' + cronStatus.find(c => c.id === s.id).error : ''))) : s.type === 'event' ? ('事件: ' + (s.pattern || '全部事件')) : (s.pattern || '匹配全部 URL') }}</div>
        </div>
        <button class="ios-switch" :class="{ on: s.enabled }" @click="toggle(s)" aria-label="启用脚本"></button>
        <button class="btn btn-sm" @click="edit(s)" aria-label="编辑脚本">编辑</button>
        <button class="btn btn-sm danger" @click="del(s.id)" aria-label="删除脚本">删除</button>
      </div>
    </div>
    <div class="section-footer">脚本类型：http-request / http-response / rule / dns / cron / event。http/rule/dns 在 HTTPS 解密开启且匹配时生效；cron 按表达式定时执行；event 在 core-ready 或「事件测试」时触发。</div>
  </div>

  <div v-if="editing" class="section">
    <div class="section-header">编辑脚本</div>
    <div class="field-box">
      <input class="field" v-model="editing.name" placeholder="脚本名称" aria-label="脚本名称" />
      <IosSelect v-model="editing.type" label="脚本类型">
        <option v-for="t in types" :key="t" :value="t">{{ t }}</option>
      </IosSelect>
      <IosSelect v-model="editing.engine" label="脚本引擎">
        <option v-for="e in engines" :key="e" :value="e">{{ e }}</option>
      </IosSelect>
      <input class="field" v-model="editing.pattern" :placeholder="editing.type === 'event' ? '事件名正则（如 core-ready，留空=全部）' : editing.type === 'cron' ? 'cron 不生效，见下方 cron 表达式' : 'URL 正则（留空=全部）'" aria-label="匹配规则" />
      <input v-if="editing.type === 'cron'" class="field" v-model="editing.cron" placeholder="cron 表达式：分 时 日 月 周，如 */5 * * * *" aria-label="cron 表达式" />
      <textarea class="field" v-model="code" rows="10" placeholder="// $request.headers['X-A'] = '1'; $done({})" aria-label="脚本代码"></textarea>
    </div>
    <div style="display:flex;gap:8px;margin-top:8px">
      <button class="btn" style="flex:1" @click="runTest" aria-label="测试脚本">测试</button>
      <button class="btn primary" style="flex:1" @click="commitEdit" aria-label="保存脚本">保存</button>
      <button class="btn" style="flex:1" @click="closeEdit" aria-label="取消编辑">取消</button>
    </div>
    <pre v-if="testOut" style="white-space:pre-wrap;word-break:break-all;font-size:11px;margin-top:8px">{{ testOut }}</pre>
    <div class="section-footer">脚本可用 $request / $response / $done / $notify / $persistentStore / console.log。超时 3 秒。</div>
  </div>
</template>
