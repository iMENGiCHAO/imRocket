<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { toggleSysProxy } from '../state'
const props = defineProps<{ kind: string }>()
const st = ref<any>({ text: '正在检测生效状态…', active: true })
const toggling = ref(false)
let timer: any = null
async function refresh() {
  try { st.value = await window.api.featureStatus(props.kind) } catch {}
}
async function act() {
  if (st.value.active || toggling.value) return
  toggling.value = true
  try { await toggleSysProxy(); await refresh() } finally { toggling.value = false }
}
onMounted(() => { refresh(); timer = setInterval(refresh, 4000) })
onUnmounted(() => { if (timer) clearInterval(timer) })
</script>

<template>
  <div class="feature-status-banner" :class="{ ok: st.active }" style="display:flex;align-items:center;gap:8px;margin:8px 12px;padding:8px 12px;border-radius:10px;font-size:12px;background:rgba(10,132,255,0.06);color:var(--secondary,#6e6e73)">
    <span :style="{ width: '7px', height: '7px', borderRadius: '50%', background: st.active ? '#30D158' : '#FF9F0A', flexShrink: '0' }"></span>
    <span style="flex:1;line-height:1.35">{{ st.text }}</span>
    <button v-if="!st.active && st.mode === 'enhanced'" class="btn btn-sm primary" aria-label="立即生效" style="font-size:11px;padding:2px 10px" :disabled="toggling" @click="act">{{ toggling ? '开启中…' : '立即生效' }}</button>
  </div>
</template>