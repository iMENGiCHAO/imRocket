<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { S, toast, loadProxies, go, switchTab, back } from '../state'
import Icon from '../components/Icon.vue'

const hiddenGroups = computed<string[]>(() => Array.isArray((S.settings as any)?.hiddenGroups) ? (S.settings as any).hiddenGroups : [])
const allGroups = computed(() => {
  const all = S.proxies?.proxies || {}
  return Object.values(all).filter((g: any) => g.name !== 'GLOBAL' && Array.isArray(g.all) && g.all.length > 0) as any[]
})
const groups = computed(() => allGroups.value.filter((g: any) => !hiddenGroups.value.includes(g.name)))
const hiddenVisibleGroups = computed(() => allGroups.value.filter((g: any) => hiddenGroups.value.includes(g.name)))

async function hideGroup(name: string) {
  const next = Array.from(new Set([...hiddenGroups.value, name]))
  try { S.settings = await window.api.setSettings({ hiddenGroups: next }); toast('已隐藏分组：' + name) } catch (e: any) { toast('隐藏失败', true) }
}
async function showGroup(name: string) {
  const next = hiddenGroups.value.filter((n) => n !== name)
  try { S.settings = await window.api.setSettings({ hiddenGroups: next }); toast('已恢复显示分组：' + name) } catch (e: any) { toast('恢复失败', true) }
}

function canTest(g: any): boolean {
  return g.type === 'URLTest' || g.type === 'Fallback' || g.type === 'LoadBalance'
}

const customGroups = ref<any[]>([])
const showNew = ref(false)
const newName = ref('')
const newType = ref<'select' | 'url-test' | 'fallback' | 'load-balance'>('url-test')
const newMembers = ref<string[]>([])
const editing = ref<any | null>(null)
const groupDelays = ref<Record<string, Record<string, number | 'timeout'>>>({})
const testing = ref<string>('')
const expanded = ref<Record<string, boolean>>({})

onMounted(async () => {
  customGroups.value = await window.api.getCustomGroups()
  await loadProxies()
})

function allNodes(): string[] {
  const all = S.proxies?.proxies || {}
  const auto = all['AUTO']
  if (auto?.all) return auto.all
  return []
}

function toggleMember(n: string) {
  const i = newMembers.value.indexOf(n)
  if (i >= 0) newMembers.value.splice(i, 1)
  else newMembers.value.push(n)
}

async function testGroup(name: string) {
  testing.value = name
  try {
    const r = await window.api.testGroup(name)
    if (r && typeof r === 'object' && !r.message) {
      groupDelays.value[name] = r
      toast('测速完成')
    } else toast('测速失败：' + (r?.message || ''), true)
  } catch (e: any) { toast('测速失败', true) }
  testing.value = ''
}

async function autoBest(name: string) {
  testing.value = name
  try {
    const r = await window.api.autoBestGroup(name)
    if (r?.ok) {
      toast('已自动选最优节点：' + r.name + ' (' + r.delay + 'ms)')
      await loadProxies()
    } else toast('选优失败：' + (r?.message || ''), true)
  } catch (e: any) { toast('选优失败', true) }
  testing.value = ''
}

async function selectInGroup(group: string, name: string) {
  try {
    await window.api.selectGroup(group, name)
    await loadProxies()
    toast('已选择 ' + name)
  } catch (e: any) { toast('切换失败', true) }
}

async function addGroup() {
  if (!newName.value.trim()) { toast('请填组名', true); return }
  try {
    await window.api.addGroup({
      name: newName.value.trim(),
      type: newType.value,
      members: newMembers.value.length ? newMembers.value : undefined,
      interval: 300,
      tolerance: 50
    })
    toast('已创建分组 ' + newName.value)
    newName.value = ''
    newMembers.value = []
    showNew.value = false
    customGroups.value = await window.api.getCustomGroups()
    await loadProxies()
  } catch (e: any) { toast('创建失败：' + (e.message || e), true) }
}

async function autoBestAllGroups() {
  testing.value = '__all__'
  try {
    const r = await window.api.autoBestAll()
    const okN = (r || []).filter((x: any) => x.ok).length
    await loadProxies()
    toast(okN ? '已选优 ' + okN + ' 个分组' : '没有可用节点', !okN)
  } catch (e: any) { toast('选优失败：' + (e.message || e), true) }
  testing.value = ''
}

async function removeGroup(id: string) {
  try {
    await window.api.removeGroup(id)
    toast('分组已删除')
    customGroups.value = await window.api.getCustomGroups()
    await loadProxies()
  } catch (e: any) { toast('删除失败', true) }
}
</script>

<template>
  <div class="navbar">
    <div role="button" tabindex="0" v-kb class="nav-left" @click="back()" aria-label="nav-left"><span class="chevron-back"><Icon name="chevron-left" :size="20" /></span>返回</div>
    <div class="nav-title">节点分组</div>
    <div role="button" tabindex="0" v-kb class="nav-right" @click="showNew = !showNew" aria-label="nav-right">新建</div>
  </div>

  <!-- 新建分组 -->
  <div v-if="showNew" class="section" style="margin-top:12px">
    <div class="section-header">新建分组</div>
    <div class="group">
      <div class="row no-icon"><div class="row-main"><input class="field" v-model="newName" placeholder="分组名称（如 日本、低延迟、游戏）" /></div></div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">策略类型</div></div>
        <div class="segmented" style="width:260px">
          <button :class="{ active: newType === 'url-test' }" @click="newType = 'url-test'" aria-label="测速选优">测速选优</button>
          <button :class="{ active: newType === 'select' }" @click="newType = 'select'" aria-label="手动选择">手动选择</button>
          <button :class="{ active: newType === 'fallback' }" @click="newType = 'fallback'" aria-label="故障转移">故障转移</button>
          <button :class="{ active: newType === 'load-balance' }" @click="newType = 'load-balance'" aria-label="负载均衡">负载均衡</button>
        </div>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">包含节点（不选=全部）</div></div>
        <span class="row-value">{{ newMembers.length || allNodes().length }} 个</span>
      </div>
    </div>
    <div class="group" style="margin-top:8px">
      <div role="button" tabindex="0" v-kb v-for="n in allNodes()" :key="n" class="node-row" @click="toggleMember(n)" aria-label="node-row">
        <div class="node-main"><div class="node-name">{{ n }}</div></div>
        <span class="sel-dot" v-if="newMembers.includes(n)"></span>
      </div>
    </div>
    <button class="btn primary" style="width:100%;margin-top:10px" @click="addGroup" aria-label="创建分组">创建分组</button>
  </div>

  <div class="section" style="margin-top:12px">
    <button class="btn primary" style="width:100%" :disabled="testing === '__all__'" @click="autoBestAllGroups" aria-label="全部分组测速选优">
      {{ testing === '__all__' ? '正在测速选优…' : '全部分组自动选优' }}
    </button>
  </div>

  <div class="section">
    <div class="section-header">策略组（{{ groups.length }}）</div>
    <div class="group" v-for="g in groups" :key="g.name" style="margin-bottom:12px">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="expanded[g.name] = !expanded[g.name]" aria-label="row clickable">
        <div class="row-main">
          <div class="row-title">{{ g.name }}</div>
          <div class="row-sub">{{ g.type }} · {{ g.all.length }} 个节点 · 当前 {{ g.now }}</div>
        </div>
        <span class="chev" :style="{ transform: expanded[g.name] ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div class="row" v-if="expanded[g.name]" style="justify-content:flex-end;padding-top:0;min-height:0">
        <template v-if="canTest(g)">
          <button class="btn btn-sm" :disabled="testing === g.name" @click="testGroup(g.name)" aria-label="测速本组">{{ testing === g.name ? '…' : '测速' }}</button>
          <button class="btn btn-sm" :disabled="testing === g.name" @click="autoBest(g.name)" aria-label="选优">选优</button>
          <button class="btn btn-sm" @click.stop="hideGroup(g.name)" aria-label="隐藏分组">隐藏</button>
        </template>
      </div>
      <div role="button" tabindex="0" v-kb v-if="expanded[g.name]" v-for="n in g.all" :key="n" class="node-row" :class="{ current: n === g.now }" @click="selectInGroup(g.name, n)" aria-label="node-row">
        <div class="node-main"><div class="node-name">{{ n }}</div></div>
        <span class="pill" v-if="groupDelays[g.name]?.[n] !== undefined"
          :class="typeof groupDelays[g.name][n] === 'number' ? ((groupDelays[g.name][n] as number) <= 200 ? 'fast' : (groupDelays[g.name][n] as number) <= 500 ? 'mid' : 'slow') : 'slow'">
          {{ groupDelays[g.name][n] === 'timeout' ? '超时' : groupDelays[g.name][n] + ' ms' }}
        </span>
        <span class="sel-dot" v-if="n === g.now"></span>
      </div>
    </div>
  </div>

  <div v-if="hiddenVisibleGroups.length" class="section">
    <div class="section-header">已隐藏分组（{{ hiddenVisibleGroups.length }}）</div>
    <div class="group">
      <div v-for="g in hiddenVisibleGroups" :key="g.name" class="row">
        <div class="row-main"><div class="row-title">{{ g.name }}</div><div class="row-sub">{{ g.all.length }} 个成员</div></div>
        <button class="btn btn-sm" @click="showGroup(g.name)" aria-label="显示分组">显示</button>
      </div>
    </div>
  </div>
</template>
