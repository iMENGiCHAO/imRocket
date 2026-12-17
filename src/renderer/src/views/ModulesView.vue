<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { toast, back } from '../state'
import Icon from '../components/Icon.vue'

const list = ref<any[]>([])
const editing = ref<any | null>(null)
const content = ref('')
const parsed = ref<any | null>(null)
const merged = ref<any | null>(null)
const editMode = ref(false)
const selected = ref<string[]>([])
const downloading = ref(false)

async function load() {
  try {
    list.value = await window.api.modulesList() || []
    merged.value = await window.api.modulesMerged()
  } catch (e: any) { toast('读取失败：' + (e.message || e), true) }
}
async function save(msg = '模块已保存并生效') {
  try {
    // 不能直接传 Vue 响应式 Proxy（IPC 结构化克隆会报 An object could not be cloned）
    await window.api.modulesSet(JSON.parse(JSON.stringify(list.value)))
    toast(msg)
    list.value = await window.api.modulesList() || []
    merged.value = await window.api.modulesMerged()
  } catch (e: any) { toast('保存失败：' + (e.message || e), true); await load() }
}
function addNew() {
  editing.value = { id: 'md' + Date.now(), name: '新模块', desc: '', url: '', content: '', enabled: true, order: list.value.length, args: {} }
  content.value = ''; parsed.value = null
}
async function edit(m: any) {
  editing.value = { ...m, args: { ...(m.args || {}) } }
  content.value = m.content || ''
  try { parsed.value = await window.api.modulesParse(content.value, editing.value.args) } catch { parsed.value = null }
}
async function parseNow() {
  try { parsed.value = await window.api.modulesParse(content.value, (editing.value && editing.value.args) || {}) }
  catch (e: any) { toast('解析失败：' + (e.message || e), true) }
}
async function downloadRemote() {
  if (!editing.value) return
  const url = String(editing.value.url || '').trim()
  if (!url) { toast('请先填写远程模块地址', true); return }
  downloading.value = true
  try {
    const r = await window.api.modulesDownload(url)
    if (!r || !r.ok) { toast('下载失败：' + ((r && r.error) || '未知错误'), true); return }
    content.value = r.content
    if (r.name) editing.value.name = r.name
    if (r.desc) editing.value.desc = r.desc
    editing.value.url = url
    parsed.value = await window.api.modulesParse(content.value, editing.value.args || {})
    toast('模块已下载并解析：' + (r.name || '未命名'))
  } catch (e: any) { toast('下载失败：' + (e.message || e), true) }
  finally { downloading.value = false }
}
async function commit() {
  if (!editing.value) return
  editing.value.content = content.value
  if (parsed.value && parsed.value.name && parsed.value.name !== '未命名模块') editing.value.name = parsed.value.name
  if (editing.value.url) editing.value.url = String(editing.value.url).trim()
  const i = list.value.findIndex(x => x.id === editing.value.id)
  if (i >= 0) list.value[i] = { ...editing.value }
  else list.value.push({ ...editing.value })
  await save(); editing.value = null; parsed.value = null
}
async function del(id: string) { list.value = list.value.filter(x => x.id !== id); await save('模块已删除') }
async function toggle(m: any) { m.enabled = !m.enabled; await save(m.enabled ? '模块已启用' : '模块已禁用') }
function toggleEditMode() { editMode.value = !editMode.value; selected.value = [] }
function isSel(m: any) { return selected.value.includes(m.id) }
function toggleSel(m: any) {
  if (isSel(m)) selected.value = selected.value.filter(x => x !== m.id)
  else selected.value.push(m.id)
}
function selectAll() { selected.value = selected.value.length === list.value.length ? [] : list.value.map(m => m.id) }
async function batchSet(enabled: boolean) {
  if (!selected.value.length) { toast('请先勾选模块', true); return }
  list.value.forEach(m => { if (selected.value.includes(m.id)) m.enabled = enabled })
  selected.value = []
  await save(enabled ? '已批量启用' : '已批量禁用')
}
async function batchDelete() {
  if (!selected.value.length) { toast('请先勾选模块', true); return }
  list.value = list.value.filter(m => !selected.value.includes(m.id))
  selected.value = []
  await save('已批量删除')
}
async function move(idx: number, dir: number) {
  const j = idx + dir
  if (j < 0 || j >= list.value.length) return
  const arr = list.value.slice()
  const tmp = arr[idx]; arr[idx] = arr[j]; arr[j] = tmp
  list.value = arr.map((m, i) => ({ ...m, order: i }))
  await save('模块顺序已更新')
}
onMounted(load)
</script>

<template>
  <div class="navbar">
    <div role="button" tabindex="0" v-kb class="nav-left" @click="back()" aria-label="nav-left"><span class="chevron-back"><Icon name="chevron-left" :size="20" /></span>返回</div>
    <div class="nav-title">模块</div>
    <div style="display:flex;gap:10px">
      <div role="button" tabindex="0" v-kb class="nav-right" @click="toggleEditMode" :aria-label="editMode ? '完成编辑' : '编辑模式'">{{ editMode ? '完成' : '编辑' }}</div>
      <div role="button" tabindex="0" v-kb class="nav-right" @click="addNew" aria-label="nav-right">新增</div>
    </div>
  </div>

  <div v-if="editMode" class="section" style="margin-top:14px">
    <div class="group" style="display:flex;gap:8px;padding:10px;flex-wrap:wrap">
      <button class="btn btn-sm" @click="selectAll" aria-label="全选或取消全选">{{ selected.length === list.length && list.length ? '取消全选' : '全选' }}</button>
      <button class="btn btn-sm" @click="batchSet(true)" aria-label="批量启用">启用所选 ({{ selected.length }})</button>
      <button class="btn btn-sm" @click="batchSet(false)" aria-label="批量禁用">禁用所选</button>
      <button class="btn btn-sm danger" @click="batchDelete" aria-label="批量删除">删除所选</button>
    </div>
  </div>

  <div class="section" style="margin-top:14px">
    <div class="section-header">模块 ({{ list.length }})</div>
    <div class="group">
      <div v-if="!list.length" class="empty">还没有模块。模块是含 [MITM]/[Rule]/[Rewrite]/[Script]/[Host] 等字段的配置文件，优先级高于配置。</div>
      <div v-for="(m, idx) in list" :key="m.id" class="row">
        <input v-if="editMode" type="checkbox" :checked="isSel(m)" @change="toggleSel(m)" aria-label="选择模块" style="margin-right:6px" />
        <div class="row-main">
          <div class="row-title">{{ m.name }}</div>
          <div class="row-sub">{{ m.desc || m.url || '本地模块' }}</div>
        </div>
        <template v-if="editMode">
          <button class="btn btn-sm" :disabled="idx === 0" @click="move(idx, -1)" aria-label="上移">↑</button>
          <button class="btn btn-sm" :disabled="idx === list.length - 1" @click="move(idx, 1)" aria-label="下移">↓</button>
        </template>
        <button v-else class="ios-switch" :class="{ on: m.enabled }" @click="toggle(m)" aria-label="启用模块"></button>
        <button v-if="!editMode" class="btn btn-sm" @click="edit(m)" aria-label="编辑模块">编辑</button>
        <button v-if="!editMode" class="btn btn-sm danger" @click="del(m.id)" aria-label="删除模块">删除</button>
      </div>
    </div>
  </div>

  <div v-if="editing" class="section">
    <div class="section-header">编辑模块</div>
    <div class="field-box">
      <input class="field" v-model="editing.name" placeholder="模块名称" aria-label="模块名称" />
      <div style="display:flex;gap:8px">
        <input class="field" v-model="editing.url" placeholder="远程地址（可选）" aria-label="模块地址" />
        <button class="btn" :disabled="downloading" @click="downloadRemote" aria-label="下载模块">{{ downloading ? '下载中…' : '下载' }}</button>
      </div>
      <textarea class="field" v-model="content" rows="12" placeholder="#!name=模块名&#10;[MITM]&#10;hostname = %APPEND% example.com" aria-label="模块内容"></textarea>
    </div>
    <div v-if="parsed && parsed.arguments && Object.keys(parsed.arguments).length" class="section" style="margin-top:10px">
      <div class="section-header">模块参数</div>
      <div class="field-box">
        <div v-for="(dv, k) in parsed.arguments" :key="k" style="display:flex;align-items:center;gap:8px">
          <span style="font-size:13px;min-width:90px;word-break:break-all">{{ k }}</span>
          <input class="field" :value="(editing.args && editing.args[k] !== undefined) ? editing.args[k] : dv"
            @input="(e:any) => { editing.args = { ...(editing.args || {}), [k]: e.target.value } }" :placeholder="String(dv)" :aria-label="'参数 ' + k" />
        </div>
        <div style="font-size:11px;color:#8e8e93">内容中的三花括号参数占位符会替换为这里的值；未填写时对应行视为未启用。</div>
        <button class="btn btn-sm" @click="parseNow" aria-label="应用参数">应用参数并重新解析</button>
      </div>
    </div>
    <div style="display:flex;gap:8px;margin-top:8px">
      <button class="btn" style="flex:1" @click="parseNow" aria-label="解析模块">解析预览</button>
      <button class="btn primary" style="flex:1" @click="commit" aria-label="保存模块">保存</button>
    </div>
    <pre v-if="parsed" style="white-space:pre-wrap;word-break:break-all;font-size:11px;margin-top:8px">{{ JSON.stringify(parsed, null, 1).slice(0, 1800) }}</pre>
    <div class="section-footer">支持 [MITM] hostname（%APPEND% 追加）、ca-p12/ca-passphrase 证书模块、#!arguments 参数、[Rule]、[URL Rewrite]、[Header Rewrite]、[Body Rewrite]、[Map Local]、[Script]、[Host]。</div>
  </div>

  <div v-if="merged" class="section">
    <div class="section-header">合并结果</div>
    <div v-if="merged.mitmEnable && !merged.mitmEnabled" style="margin:0 0 8px;padding:10px 12px;border-radius:10px;background:#fff4d6;color:#8a5a00;font-size:13px" role="alert">
      ⚠️ MITM 解密：模块要求开启 / 当前未开启（需要到首页开启 HTTPS 解密，模块内重写/脚本才会生效）
    </div>
    <div v-else-if="merged.mitmEnable && merged.mitmEnabled" style="margin:0 0 8px;padding:8px 12px;border-radius:10px;background:#e7f6ea;color:#1c6b2d;font-size:13px">
      MITM 解密：模块要求开启 / 当前已开启
    </div>
    <div class="group">
      <div class="row"><div class="row-main"><div class="row-title">MITM 主机名 ({{ (merged.hostnames || []).length }}) {{ merged.mitmEnable ? '· 模块要求解密' : '' }}</div>
        <div class="row-sub" style="word-break:break-all">{{ (merged.hostnames || []).join(', ') || '无' }}</div></div></div>
      <div class="row"><div class="row-main"><div class="row-title">规则 ({{ (merged.rules || []).length }})</div>
        <div class="row-sub" style="word-break:break-all">{{ (merged.rules || []).slice(0, 5).join(' | ') || '无' }}</div></div></div>
      <div class="row"><div class="row-main"><div class="row-title">重写 / 脚本 / Hosts</div>
        <div class="row-sub">URL {{ merged.counts?.urlRewrites || 0 }} · Header {{ merged.counts?.headerRewrites || 0 }} · Body {{ merged.counts?.bodyRewrites || 0 }} · MapLocal {{ merged.counts?.mapLocals || 0 }} · Script {{ merged.counts?.scripts || 0 }} · Host {{ merged.counts?.hosts || 0 }}{{ merged.counts?.caModule ? ' · 证书模块' : '' }}</div></div></div>
    </div>
  </div>
</template>
