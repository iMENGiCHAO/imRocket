<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { S, setMode, toast, loadSettings, go } from '../state'
import Icon from '../components/Icon.vue'
import NavBar from '../components/NavBar.vue'

const fallback = ref(false)
const simpleMode = ref(false)
const routeCompat = ref(true)
const gentlePolicy = ref(true)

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
  { id: 'direct', name: '直连', desc: '不使用代理转发流量。' },
  { id: 'scene', name: '场景', desc: '根据不同的网络连接类型（Wi-Fi、蜂窝数据）自动切换到预先设置的路由模式，并选择对应的节点连接。' }
]

// 场景（手册 §376）：显示当前命中的网络场景
const netSceneName = ref('')
const netSsid = ref('')
async function loadNetState() {
  try {
    const r = await window.api.netScenesState()
    if (r?.ok) { netSceneName.value = r.activeSceneName || ''; netSsid.value = r.ctx?.ssid || '' }
  } catch { /* ignore */ }
}
const sceneSummary = computed(() => {
  const n = (S.settings as any)?.netScenes?.length || 0
  if (!n) return '按 WiFi / 蜂窝 / 默认 自动切换（未配置）'
  if (S.settings?.mode !== 'scene') return n + ' 个场景 · 选择「场景」模式后生效'
  return n + ' 个场景 · 当前命中：' + (netSceneName.value || '默认（配置）')
})

async function pick(id: string) {
  await setMode(id)
  if (id === 'scene') await loadNetState()
}

onMounted(() => {
  simpleMode.value = !!(S.settings as any)?.simpleMode
  fallback.value = !!(S.settings as any)?.enableFallback
  routeCompat.value = (S.settings as any)?.routeCompat !== false
  gentlePolicy.value = (S.settings as any)?.gentlePolicy !== false
  void loadNetState()
})

async function toggleRouteCompat() {
  routeCompat.value = !routeCompat.value
  try {
    S.settings = await window.api.setSettings({ routeCompat: routeCompat.value })
    await window.api.applySettings()
    toast(routeCompat.value ? '兼容模式已开启：兼容旧版分流，未命中规则走代理' : '兼容模式已关闭：严格分流，未命中规则走直连')
  } catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}

async function toggleGentlePolicy() {
  gentlePolicy.value = !gentlePolicy.value
  try {
    S.settings = await window.api.setSettings({ gentlePolicy: gentlePolicy.value })
    await window.api.applySettings()
    toast(gentlePolicy.value ? '温和策略已开启：延迟差超过公差才切换节点' : '温和策略已关闭：始终切换到延迟最低的节点')
  } catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}

async function toggleSimpleMode() {
  simpleMode.value = !simpleMode.value
  try {
    S.settings = await window.api.setSettings({ simpleMode: simpleMode.value })
    await window.api.applySettings()
    toast(simpleMode.value ? '智能选速已开启：PROXY 自动测速并切到延迟最低的节点' : '智能选速已关闭：恢复手动选择与 AUTO 分组')
  } catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}

async function toggleFallback() {
  fallback.value = !fallback.value
  try {
    S.settings = await window.api.setSettings({ enableFallback: fallback.value })
    await window.api.applySettings()
    toast(fallback.value ? '已启用回退：当前节点不可用时自动使用其它可用节点' : '已关闭回退')
  } catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}
</script>

<template>
  <NavBar title="全局路由" />

  <div class="section">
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
        <div class="row-main"><div class="row-title">智能选速</div>
          <div class="row-sub">PROXY 组改为 url-test，自动测速并选择延迟最低的节点</div></div>
        <button class="ios-switch" :class="{ on: simpleMode }" @click="toggleSimpleMode" aria-label="简单模式开关"></button>
      </div>
    </div>
    <div class="section-footer">开启后所有指向 PROXY 的规则会自动使用延迟最低的可用节点（间隔与公差在 设置 > URL 测试设置 中调整）；关闭后恢复手动选择与 AUTO 分组。</div>
  </div>

  <div class="section">
    <div class="section-header">分流策略</div>
    <div class="group">
      <div class="row">
        <div class="row-main"><div class="row-title">兼容模式</div>
          <div class="row-sub">兼容旧版分流：FINAL 规则归一为 MATCH，未命中规则按旧版习惯走代理</div></div>
        <button class="ios-switch" :class="{ on: routeCompat }" @click="toggleRouteCompat" aria-label="兼容模式开关"></button>
      </div>
      <div class="row">
        <div class="row-main"><div class="row-title">温和策略</div>
          <div class="row-sub">节点延迟差超过公差才切换；关闭后每次直接切到延迟最低的节点</div></div>
        <button class="ios-switch" :class="{ on: gentlePolicy }" @click="toggleGentlePolicy" aria-label="温和策略开关"></button>
      </div>
    </div>
    <div class="section-footer">兼容模式关闭后，未命中任何规则的流量改为直连；温和策略的公差在 设置 &gt; URL 测试设置 中调整。</div>
  </div>

  <div class="section">
    <div class="section-header">全局路由</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb v-for="m in modes" :key="m.id" class="row clickable" @click="pick(m.id)" :aria-label="'路由模式 ' + m.name">
        <div class="row-main">
          <div class="row-title">{{ m.name }}</div>
          <div class="row-sub">{{ m.desc }}</div>
        </div>
        <span v-if="S.settings?.mode === m.id" style="color:var(--blue);display:flex"><Icon name="check" :size="20" /></span>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('scenes')" aria-label="场景设置">
        <div class="row-main">
          <div class="row-title">场景</div>
          <div class="row-sub">{{ sceneSummary }}</div>
        </div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
    <div class="section-footer">按当前网络连接类型（Wi-Fi 名称 / 蜂窝接口 / 默认）自动切换路由模式，并选择对应的节点或分组、配置文件。</div>
  </div>

  <div class="section">
    <div class="section-header">规则场景（分流预设）</div>
    <div class="group">
      <div v-for="sc in scenes" :key="sc.id" role="button" tabindex="0" v-kb class="row clickable" @click="applyScene(sc.id)" :aria-label="'场景 ' + sc.name">
        <div class="row-main">
          <div class="row-title">{{ sc.name }}</div>
          <div class="row-sub">{{ sc.desc }}</div>
        </div>
        <span v-if="currentScene === sc.id" style="color:var(--blue);display:flex"><Icon name="check" :size="20" /></span>
      </div>
    </div>
    <div class="section-footer">预设的分流策略组合，规则优先于自定义规则；切换立即生效，不重启内核。</div>
  </div>

  <div class="section">
    <div class="section-header">设置</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('groups')" aria-label="分组">
        <div class="row-main"><div class="row-title">分组</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('nodes')" aria-label="节点">
        <div class="row-main"><div class="row-title">节点</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>
</template>
