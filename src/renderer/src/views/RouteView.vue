<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { S, setMode, toast, loadSettings, go, switchTab, back } from '../state'
import Icon from '../components/Icon.vue'

const fallback = ref(false)
const simpleMode = ref(false)

const scenes = computed(() => (S.settings as any)?.scenes || [])
const currentScene = computed(() => (S.settings as any)?.currentScene || '')

async function applyScene(id: string) {
  try {
    const r = await window.api.applyScene(id)
    if (r && r.ok) {
      await loadSettings()
      toast(`已切换到「${r.scene.name}」场景`)
    }
  } catch (e: any) { toast('切换场景失败：' + (e.message || e), true) }
}

const modes = [
  { id: 'rule', name: '配置', desc: '根据配置文件规则转发流量。' },
  { id: 'global', name: '代理', desc: '通过代理转发流量。' },
  { id: 'direct', name: '直连', desc: '不使用代理转发流量。' }
]

async function pick(id: string) {
  await setMode(id)
}

onMounted(() => { simpleMode.value = !!(S.settings as any)?.simpleMode })

async function toggleSimpleMode() {
  simpleMode.value = !simpleMode.value
  try {
    S.settings = await window.api.setSettings({ simpleMode: simpleMode.value })
    await window.api.applySettings()
    toast(simpleMode.value ? '简单模式已开启：PROXY 自动选择低延迟节点（每 600s 测速，公差 0ms）' : '简单模式已关闭')
  } catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}

async function toggleFallback() {
  fallback.value = !fallback.value
  try { await window.api.setSettings({ enableFallback: fallback.value }) } catch {}
  toast(fallback.value ? '已启用回退：当前节点不可用时自动使用其它可用节点' : '已关闭回退')
}
</script>

<template>
  <div class="navbar">
    <div role="button" tabindex="0" v-kb class="nav-left" @click="back()" aria-label="nav-left"><span class="chevron-back"><Icon name="chevron-left" :size="20" /></span>返回</div>
    <div class="nav-title">全局路由</div>
  </div>

  <div class="section" style="margin-top:14px">
    <div class="group">
      <div class="row">
        <div class="row-main"><div class="row-title">启用回退</div></div>
        <button class="ios-switch" :class="{ on: fallback }" @click="toggleFallback" aria-label="fallback 模式"></button>
      </div>
    </div>
    <div class="section-footer">如果当前节点不可用，将尝试使用其他可用节点。</div>
  </div>

  <div class="section">
    <div class="group">
      <div class="row">
        <div class="row-main"><div class="row-title">简单模式</div>
          <div class="row-sub">PROXY 组改为 url-test，自动测速并选择低延迟节点</div></div>
        <button class="ios-switch" :class="{ on: simpleMode }" @click="toggleSimpleMode" aria-label="简单模式开关"></button>
      </div>
    </div>
    <div class="section-footer">开启后所有指向 PROXY 的规则会自动使用延迟最低的节点；关闭后恢复手动选择与 AUTO 分组。</div>
  </div>

  <div class="section">
    <div class="section-header">全局路由</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb v-for="m in modes" :key="m.id" class="row clickable" @click="pick(m.id)" aria-label="row clickable">
        <div class="row-main">
          <div class="row-title">{{ m.name }}</div>
          <div class="row-sub">{{ m.desc }}</div>
        </div>
        <span v-if="S.settings?.mode === m.id" style="color:var(--blue);display:flex"><Icon name="check" :size="20" /></span>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">场景</div>
    <div class="group">
      <div v-for="sc in scenes" :key="sc.id" role="button" tabindex="0" v-kb class="row clickable" @click="applyScene(sc.id)" :aria-label="'场景 ' + sc.name">
        <div class="row-main">
          <div class="row-title">{{ sc.name }}</div>
          <div class="row-sub">{{ sc.desc }}</div>
        </div>
        <span v-if="currentScene === sc.id" style="color:var(--blue);display:flex"><Icon name="check" :size="20" /></span>
      </div>
    </div>
    <div class="section-footer">场景是预设的分流策略组合，规则优先于自定义规则；切换立即生效，不重启内核。</div>
  </div>

  <div class="section">
    <div class="section-header">设置</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('groups')" aria-label="row clickable">
        <div class="row-main"><div class="row-title">分组</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('nodes')" aria-label="row clickable">
        <div class="row-main"><div class="row-title">节点</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>
</template>
