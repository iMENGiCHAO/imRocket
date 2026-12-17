<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { toast, back } from '../state'
import Icon from '../components/Icon.vue'

const lines = ref<string>('')
const saved = ref(0)

async function load() {
  try { const r = await window.api.hostsGet(); lines.value = (r.lines || []).join('\n'); saved.value = (r.parsed || []).length }
  catch (e: any) { toast('读取失败：' + (e.message || e), true) }
}

async function save() {
  try {
    const arr = lines.value.split('\n').map(s => s.trim()).filter(Boolean)
    const r = await window.api.hostsSet(arr)
    saved.value = r.count
    toast('Hosts 已保存并热重载：' + r.count + ' 条' + (r.skipped && r.skipped.length ? '，跳过 ' + r.skipped.length + ' 条 server: 形式' : ''))
  } catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}

onMounted(load)
</script>

<template>
  <div class="navbar">
    <div role="button" tabindex="0" v-kb class="nav-left" @click="back()" aria-label="nav-left"><span class="chevron-back"><Icon name="chevron-left" :size="20" /></span>返回</div>
    <div class="nav-title">Hosts</div>
  </div>

  <div class="section" style="margin-top:14px">
    <div class="section-header">自定义域名解析 ({{ saved }})</div>
    <div class="field-box">
      <textarea class="field" v-model="lines" rows="8" placeholder="example.com = 1.2.3.4"></textarea>
    </div>
    <div class="section-footer">每行一条：<code>example.com = 1.2.3.4</code>。支持子域通配 <code>*.example.com = 1.2.3.4</code>。保存后热重载到内核 hosts。</div>
    <button class="btn primary" style="width:100%;margin-top:10px" @click="save" aria-label="保存 Hosts">保存并生效</button>
  </div>
</template>
