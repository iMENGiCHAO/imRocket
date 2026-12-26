<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { S, toast, loadSettings, loadProxies } from '../state'
import Icon from '../components/Icon.vue'
import NavBar from '../components/NavBar.vue'
import IosSelect from '../components/IosSelect.vue'

// 场景（Shadowrocket 手册 §376 / §346）：
// 按当前网络连接类型（Wi-Fi / 蜂窝数据 / 默认）自动切换全局路由模式，并选择对应的节点或分组、配置文件。
type Kind = 'wifi' | 'cellular' | 'default'
type RMode = 'rule' | 'global' | 'direct'

const scenes = computed<any[]>(() => (Array.isArray(S.settings?.netScenes) ? S.settings.netScenes : []))
type WatchState = { active: boolean; eventSource: string; route: any; fallbackSec: number; lastTrigger: string; triggerCount: number }
const netState = ref<{ ctx: { ssid: string; cellularIface: string }; activeSceneId: string; activeSceneName: string; effectiveMode: string; watch?: WatchState }>({
  ctx: { ssid: '', cellularIface: '' }, activeSceneId: '', activeSceneName: '', effectiveMode: 'rule'
})
let offNetScene: (() => void) | null = null
const profiles = ref<any[]>([])
const refreshing = ref(false)

const editor = ref<any | null>(null)
const fName = ref('')
const fKind = ref<Kind>('wifi')
const fSsid = ref('')
const fIface = ref('pdp_ip0')
const fMode = ref<RMode>('rule')
const fTargetType = ref<'' | 'node' | 'group'>('')
const fTargetName = ref('')
const fProfileId = ref('')
const fNote = ref('')

const modeNames: Record<string, string> = { rule: '配置', global: '代理', direct: '直连' }
const kindNames: Record<string, string> = { wifi: 'Wi-Fi', cellular: '蜂窝数据', default: '默认' }
const isSceneMode = computed(() => S.settings?.mode === 'scene')
const effectiveLabel = computed(() => modeNames[netState.value.effectiveMode] || '配置')
const watchInfo = computed<WatchState | undefined>(() => netState.value.watch)
const watcherActive = computed(() => !!(watchInfo.value && watchInfo.value.active))
const routeStats = computed<any>(() => (watchInfo.value && watchInfo.value.route) || null)
const watcherRunning = computed(() => !!(routeStats.value && routeStats.value.running))
const watcherStatusText = computed(() => {
  if (!watcherActive.value) return '已停止'
  if (watcherRunning.value) return '运行中（PID ' + (routeStats.value?.pid || 0) + '）'
  return '自动重连中'
})
const triggerLabel = computed(() => {
  const r = String(watchInfo.value?.lastTrigger || '')
  const map: Record<string, string> = {
    'route:ifinfo': '网络接口变化',
    'route:newaddr': '新增网络地址',
    'route:deladdr': '移除网络地址',
    'route:add': '新增路由',
    'route:delete': '删除路由',
    'route:change': '路由变更'
  }
  return map[r] || '暂无触发'
})
const triggerCountText = computed(() => String(watchInfo.value?.triggerCount || 0))

function nodes(): string[] {
  const all = S.proxies?.proxies || {}
  const groups = new Set<string>(['AUTO'])
  for (const v of Object.values(all) as any[]) if (v && Array.isArray(v.all)) groups.add(v.name)
  const proxy = all['PROXY']
  return (proxy?.all || []).filter((n: string) => !groups.has(n))
}
function groupNames(): string[] {
  const all = S.proxies?.proxies || {}
  return (Object.values(all) as any[]).filter((g) => g && g.name !== 'GLOBAL' && Array.isArray(g.all) && g.all.length > 0).map((g) => g.name)
}
function profileName(id?: string): string {
  if (!id) return ''
  return profiles.value.find((p: any) => p.id === id)?.name || id
}

async function refreshNet() {
  refreshing.value = true
  try {
    const r = await window.api.refreshNetScenes()
    if (r?.ok) netState.value = r
  } catch { /* 读取失败保留上次状态 */ }
  refreshing.value = false
}

async function refreshState() {
  try { const r = await window.api.netScenesState(); if (r?.ok) netState.value = r } catch { /* ignore */ }
}

async function openNew() {
  editor.value = { id: '' }
  fName.value = ''
  fKind.value = netState.value.ctx.ssid ? 'wifi' : 'default'
  fSsid.value = ''
  fIface.value = 'pdp_ip0'
  fMode.value = 'rule'
  fTargetType.value = ''
  fTargetName.value = ''
  fProfileId.value = ''
  fNote.value = ''
}

function openEdit(sc: any) {
  editor.value = sc
  fName.value = sc.name || ''
  fKind.value = sc.kind || 'default'
  fSsid.value = sc.ssid || ''
  fIface.value = sc.iface || 'pdp_ip0'
  fMode.value = sc.mode || 'rule'
  fTargetType.value = sc.targetType || ''
  fTargetName.value = sc.targetName || ''
  fProfileId.value = sc.profileId || ''
  fNote.value = sc.note || ''
}

function useCurrentSsid() {
  const ctx = netState.value.ctx as any; if (ctx.ssid) { fSsid.value = ctx.ssid; fKind.value = 'wifi'; toast('已填入当前 Wi-Fi：' + ctx.ssid) } else if (ctx.gateway) { fSsid.value = '网关:' + ctx.gateway; fKind.value = 'wifi'; toast('已绑定当前网络指纹（网关 ' + ctx.gateway + '），不受系统隐藏 Wi-Fi 名称影响') } else { toast('未识别到活跃网络，请检查网络连接', true) }
}

function onTargetType(t: '' | 'node' | 'group') {
  fTargetType.value = t
  fTargetName.value = ''
}

async function save() {
  if (!editor.value) return
  const payload: any = {
    ...(editor.value.id ? { id: editor.value.id } : {}),
    name: fName.value,
    kind: fKind.value,
    mode: fMode.value,
    ssid: fKind.value === 'wifi' ? fSsid.value : '',
    iface: fKind.value === 'cellular' ? fIface.value : '',
    targetType: fTargetType.value,
    targetName: fTargetType.value ? fTargetName.value : '',
    profileId: fProfileId.value,
    note: fNote.value
  }
  try {
    const r = await window.api.saveNetScene(payload)
    if (!r?.ok) { toast(r?.message || '保存失败', true); return }
    await loadSettings()
    await refreshNet()
    editor.value = null
    toast('场景已保存：' + r.scene.name)
  } catch (e: any) { toast('保存失败：' + (e.message || e), true) }
}

async function remove(sc: any) {
  const next = scenes.value.filter((x: any) => x.id !== sc.id)
  try {
    S.settings = await window.api.setSettings({ netScenes: next })
    await refreshNet()
    if (editor.value && editor.value.id === sc.id) editor.value = null
    toast('已删除场景：' + sc.name)
  } catch (e: any) { toast('删除失败：' + (e.message || e), true) }
}

onMounted(async () => {
  await loadProxies()
  await refreshState()
  try { const r = await window.api.listProfiles(); profiles.value = r?.profiles || [] } catch { profiles.value = [] }
  try { offNetScene = window.api.onNetScene(() => { void refreshState() }) } catch { offNetScene = null }
})
onUnmounted(() => { try { if (offNetScene) offNetScene() } catch { /* ignore */ } offNetScene = null })
</script>

<template>
  <NavBar title="场景" right-text="添加" right-aria="添加场景" @right="openNew" />

  <div class="section">
    <div class="section-header">当前网络</div>
    <div class="group">
      <div class="row">
        <div class="row-main"><div class="row-title">当前连接</div></div>
        <span class="row-value">{{ (netState.ctx as any).networkLabel || netState.ctx.ssid || ((netState.ctx as any).gateway ? '网关 ' + (netState.ctx as any).gateway : '未连接') }}</span>
      </div>
      <div class="row">
        <div class="row-main"><div class="row-title">出口网卡 / 内网 IP</div></div>
        <span class="row-value">{{ ((netState.ctx as any).iface || '—') + ' / ' + ((netState.ctx as any).localIp || '—') }}</span>
      </div>
      <div class="row">
        <div class="row-main"><div class="row-title">蜂窝接口</div></div>
        <span class="row-value">{{ netState.ctx.cellularIface || '无' }}</span>
      </div>
      <div class="row">
        <div class="row-main"><div class="row-title">命中场景</div></div>
        <span class="row-value">{{ netState.activeSceneName || '未命中（按配置）' }}</span>
      </div>
      <div class="row">
        <div class="row-main">
          <div class="row-title">场景生效</div>
          <div class="row-sub">{{ isSceneMode ? '全局路由已选「场景」，当前生效：' + effectiveLabel : '未开启：请到 全局路由 选择「场景」' }}</div>
        </div>
        <span class="pill" :class="isSceneMode ? 'fast' : ''">{{ isSceneMode ? '已开启' : '未开启' }}</span>
      </div>
      <div class="row">
        <div class="row-main">
          <div class="row-title">网络路径监听</div>
          <div class="row-sub">事件驱动 · 路由变化时立即触发，每 {{ watchInfo?.fallbackSec || 60 }} 秒兜底复核；仅场景模式且存在场景时运行</div>
        </div>
        <span class="pill" :class="watcherRunning ? 'fast' : ''">{{ watcherStatusText }}</span>
      </div>
      <div class="row">
        <div class="row-main">
          <div class="row-title">最近触发</div>
          <div class="row-sub">已触发 {{ triggerCountText }} 次 · {{ triggerLabel }}</div>
        </div>
        <span class="row-value">{{ watcherRunning ? '监听中' : (watcherActive ? '重连中' : '未监听') }}</span>
      </div>
    </div>
    <div style="padding:8px 16px">
      <button class="btn btn-sm" :disabled="refreshing" @click="refreshNet" aria-label="刷新当前网络">{{ refreshing ? '识别中…' : '重新识别当前网络' }}</button>
    </div>
    <div class="section-footer">场景按当前网络连接类型自动切换路由模式（配置 / 代理 / 直连），可同时选择节点或分组、配置文件。切 Wi-Fi、插拔网线或切换蜂窝时立即触发；普通模式不常驻监听，退出应用自动回收监听进程。</div>
  </div>

  <!-- 新建 / 编辑场景 -->
  <div v-if="editor" class="section">
    <div class="section-header">{{ editor.id ? '编辑场景' : '新建场景' }}</div>
    <div class="group">
      <div class="row no-icon"><div class="row-main"><input class="field" v-model="fName" placeholder="场景名称（如 家里、公司、出门）" aria-label="场景名称" /></div></div>
      <div class="row">
        <div class="row-main"><div class="row-title">网络类型</div></div>
        <div class="segmented" style="width:200px">
          <button :class="{ active: fKind === 'wifi' }" @click="fKind = 'wifi'" aria-label="Wi-Fi 场景">Wi-Fi</button>
          <button :class="{ active: fKind === 'cellular' }" @click="fKind = 'cellular'" aria-label="蜂窝数据场景">蜂窝</button>
          <button :class="{ active: fKind === 'default' }" @click="fKind = 'default'" aria-label="默认场景">默认</button>
        </div>
      </div>
      <div v-if="fKind === 'wifi'" class="row no-icon">
        <div class="row-main" style="display:flex;align-items:center;gap:8px">
          <input class="field" v-model="fSsid" placeholder="Wi-Fi 名称（SSID，需完全一致）" aria-label="Wi-Fi 名称" />
          <button class="btn btn-sm" @click="useCurrentSsid" aria-label="填入当前 Wi-Fi">当前</button>
        </div>
      </div>
      <div v-if="fKind === 'cellular'" class="row no-icon">
        <div class="row-main"><input class="field" v-model="fIface" placeholder="网络接口（默认 pdp_ip0）" aria-label="蜂窝接口" /></div>
      </div>
      <div class="row">
        <div class="row-main"><div class="row-title">路由模式</div></div>
        <div class="segmented" style="width:200px">
          <button :class="{ active: fMode === 'rule' }" @click="fMode = 'rule'" aria-label="配置">配置</button>
          <button :class="{ active: fMode === 'global' }" @click="fMode = 'global'" aria-label="代理">代理</button>
          <button :class="{ active: fMode === 'direct' }" @click="fMode = 'direct'" aria-label="直连">直连</button>
        </div>
      </div>
      <div class="row">
        <div class="row-main"><div class="row-title">同时选择</div></div>
        <div class="segmented" style="width:200px">
          <button :class="{ active: fTargetType === '' }" @click="onTargetType('')" aria-label="不选择">不选</button>
          <button :class="{ active: fTargetType === 'node' }" @click="onTargetType('node')" aria-label="选择节点">节点</button>
          <button :class="{ active: fTargetType === 'group' }" @click="onTargetType('group')" aria-label="选择分组">分组</button>
        </div>
      </div>
      <div v-if="fTargetType === 'node'" class="row no-icon">
        <div class="row-main">
          <IosSelect v-model="fTargetName" label="选择节点">
            <option value="">选择节点…</option>
            <option v-for="n in nodes()" :key="n" :value="n">{{ n }}</option>
          </IosSelect>
        </div>
      </div>
      <div v-if="fTargetType === 'group'" class="row no-icon">
        <div class="row-main">
          <IosSelect v-model="fTargetName" label="选择分组">
            <option value="">选择分组…</option>
            <option v-for="g in groupNames()" :key="g" :value="g">{{ g }}</option>
          </IosSelect>
        </div>
      </div>
      <div class="row no-icon">
        <div class="row-main">
          <IosSelect v-model="fProfileId" label="选择配置文件">
            <option value="">不切换配置文件</option>
            <option v-for="p in profiles" :key="p.id" :value="p.id">{{ p.name }}</option>
          </IosSelect>
        </div>
      </div>
      <div class="row no-icon"><div class="row-main"><input class="field" v-model="fNote" placeholder="备注（可选）" aria-label="备注" /></div></div>
    </div>
    <div style="display:flex;gap:8px;margin-top:10px">
      <button class="btn" style="flex:1" @click="editor = null" aria-label="取消">取消</button>
      <button class="btn primary" style="flex:2" @click="save" aria-label="保存场景">保存场景</button>
    </div>
  </div>

  <div class="section">
    <div class="section-header">场景列表（{{ scenes.length }}）</div>
    <div v-if="!scenes.length" class="group">
      <div class="row">
        <div class="row-main"><div class="row-sub">还没有场景。点右上角「添加」创建，例如：家里 Wi-Fi → 直连；公司 Wi-Fi → 配置 + 公司分组。</div></div>
      </div>
    </div>
    <div v-for="sc in scenes" :key="sc.id" class="group" style="margin-bottom:10px">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openEdit(sc)" aria-label="编辑场景">
        <div class="row-main">
          <div class="row-title">{{ sc.name }}</div>
          <div class="row-sub">
            {{ kindNames[sc.kind] || '默认' }}{{ sc.kind === 'wifi' && sc.ssid ? '：' + sc.ssid : (sc.kind === 'cellular' ? '：' + (sc.iface || 'pdp_ip0') : '') }}
            · 路由 {{ modeNames[sc.mode] || '配置' }}
            <template v-if="sc.targetType && sc.targetName"> · {{ sc.targetType === 'node' ? '节点' : '分组' }} {{ sc.targetName }}</template>
            <template v-if="sc.profileId"> · 配置 {{ profileName(sc.profileId) }}</template>
          </div>
          <div class="row-sub" v-if="sc.note">{{ sc.note }}</div>
        </div>
        <span v-if="isSceneMode && netState.activeSceneId === sc.id" style="color:var(--blue);display:flex"><Icon name="check" :size="20" /></span>
      </div>
      <div class="row" style="justify-content:flex-end;padding-top:0;min-height:0;gap:8px">
        <button class="btn btn-sm" @click="openEdit(sc)" aria-label="编辑">编辑</button>
        <button class="btn btn-sm" @click="remove(sc)" aria-label="删除">删除</button>
      </div>
    </div>
    <div class="section-footer">匹配顺序：Wi-Fi 名称（完全一致）→ 蜂窝接口 → 默认。命中后自动切换路由模式并把 PROXY 组选到对应节点/分组；Wi-Fi 读取受系统「定位」权限限制，读不到名称时按默认场景处理。</div>
  </div>
</template>

<style scoped>
/* 仅本页：iOS 三栏导航（返回居左、标题居中、添加居右），不改全局 style.css */
.navbar { justify-content: center; }
.navbar .nav-left { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); z-index: 1; min-width: 0; color: var(--blue); cursor: pointer; -webkit-user-select: none; }
.navbar .nav-right { position: absolute; right: 14px; top: 50%; transform: translateY(-50%); z-index: 1; min-width: 0; color: var(--blue); font-weight: 500; cursor: pointer; -webkit-user-select: none; }
</style>