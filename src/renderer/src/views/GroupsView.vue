<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { S, toast, loadProxies, loadSubs, toggleSortByPing, runGroupTest, delayRank, pinnedNode, unpinNode, reloadSettingsQuiet } from '../state'
import Icon from '../components/Icon.vue'
import NavBar from '../components/NavBar.vue'
import IosSelect from '../components/IosSelect.vue'

const pinName = computed(() => pinnedNode())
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
// 手册 §913 分组参数：策略正则（policy-regex-filter）与「订阅」开关（节点范围限定到某条订阅）
const newRegex = ref('')
const newSubId = ref('')
const removeConfirm = ref('')
const testing = ref<string>('')
const expanded = ref<Record<string, boolean>>({})

onMounted(async () => {
  customGroups.value = await window.api.getCustomGroups()
  await loadSubs()
  await loadProxies()
})

/** 手册 §913「测试并选择最快服务器」：全局开关，开启后点测试自动选用延迟最低节点 */
async function togglePickFastest() {
  const next = !S.settings?.pickFastest
  try { S.settings = await window.api.setSettings({ pickFastest: next }); toast(next ? '已开启：测试并选择最快服务器' : '已关闭：测试并选择最快服务器') } catch { toast('保存失败', true) }
}

/** 智能选优：组内 / 跨组合并，两者可同时开启（写入共享 settings.json，原生主程序与工具箱都生效） */
async function toggleSmartPick(key: 'smartPickGroup' | 'smartPickCross') {
  const next = !(S.settings as any)?.[key]
  try {
    S.settings = await window.api.setSettings({ [key]: next })
    await loadProxies()
  } catch { toast('保存失败', true) }
}

/** 分组展开成员排序：优先用本组测速结果（S.groupDelays），没有则回退节点延迟/历史；与首页/节点页共用同一排序偏好 */
function sortedMembers(g: any): string[] {
  const arr: string[] = Array.isArray(g?.all) ? [...g.all] : []
  const mode = S.settings?.sortByPing ? 'delay' : S.sortMode
  const rank = (name: string): number => {
    const v = S.groupDelays[g.name]?.[name]
    if (typeof v === 'number') return v
    if (v === 'timeout') return Number.MAX_SAFE_INTEGER
    return delayRank(name)
  }
  if (mode === 'delay') arr.sort((a, b) => rank(a) - rank(b))
  else if (mode === 'name') arr.sort((a, b) => (a || '').localeCompare(b || ''))
  return arr
}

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
    const pick = !!S.settings?.pickFastest
    const r = await runGroupTest(name, pick)
    if (!r.ok) {
      toast('测速失败：' + (r.error || ''), true)
    } else if (r.best && pick && r.selected) {
      toast('测速完成，已选最快：' + r.best + '（' + r.bestDelay + ' ms）')
    } else if (r.best) {
      toast('测速完成，最快：' + r.best + '（' + r.bestDelay + ' ms）')
    } else {
      toast('测速完成：没有可用节点', true)
    }
  } catch (e: any) { toast('测速失败：' + (e?.message || ''), true) }
  testing.value = ''
}

async function selectInGroup(group: string, name: string) {
  try {
    await window.api.selectGroup(group, name)
    await Promise.all([loadProxies(), reloadSettingsQuiet()])
  } catch { toast('切换失败', true) }
}

async function handleUnpin() {
  await unpinNode()
}

async function addGroup() {
  if (!newName.value.trim()) { toast('请填组名', true); return }
  try {
    await window.api.addGroup({
      name: newName.value.trim(),
      type: newType.value,
      members: newMembers.value.length ? newMembers.value : undefined,
      regex: newRegex.value.trim() || undefined,
      subId: newSubId.value || undefined
    })
    toast('已创建分组 ' + newName.value)
    newName.value = ''
    newMembers.value = []
    newRegex.value = ''
    newSubId.value = ''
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
    const pinnedMsg = (r || []).find((x: any) => x && x.pinned)?.message
    if (pinnedMsg) toast(pinnedMsg, true)
    else toast(okN ? '已选优 ' + okN + ' 个分组' : '没有可用节点', !okN)
  } catch (e: any) { toast('选优失败：' + (e.message || e), true) }
  testing.value = ''
}

function customGroupId(name: string): string {
  return String(customGroups.value.find((c: any) => c.name === name)?.id || '')
}

async function removeGroup(id: string) {
  if (!id) return
  if (removeConfirm.value !== id) { removeConfirm.value = id; return }
  removeConfirm.value = ''
  try {
    await window.api.removeGroup(id)
    toast('分组已删除')
    customGroups.value = await window.api.getCustomGroups()
    await loadProxies()
  } catch (e: any) { toast('删除失败：' + (e.message || e), true) }
}
</script>

<template>
  <NavBar title="策略组" right-text="新建" @right="showNew = !showNew" />

  <!-- 新建分组 -->
  <div v-if="showNew" class="section">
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
        <div class="row-main"><div class="row-title">订阅范围</div><div class="row-sub">「订阅」开关：只取该订阅的节点（手册 §913）</div></div>
        <IosSelect v-model="newSubId" label="订阅范围" inline>
          <option value="">全部节点</option>
          <option v-for="sb in S.subs" :key="sb.id" :value="sb.id">{{ sb.name }}</option>
        </IosSelect>
      </div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">策略正则</div><div class="row-sub">policy-regex-filter：按节点名正则筛选，留空=不过滤</div></div>
      </div>
      <div class="row no-icon"><div class="row-main"><input class="field" v-model="newRegex" placeholder="如 香港|HK|IEPL" aria-label="策略正则" /></div></div>
      <div class="row no-icon">
        <div class="row-main"><div class="row-title">手动指定节点（不选=按范围自动取全部）</div></div>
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

  <!-- 智能选优唯一入口：组内 / 跨组合并 / 两者同时开启，避免多处按钮让人迷路 -->
  <div class="section">
    <div class="section-header">智能选优</div>
    <div class="group smart-pick-card">
      <div v-if="pinName" class="row smart-pick-pin">
        <div class="icon" style="background:rgba(255,159,10,.16);color:#c26a00"><Icon name="shield" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">已锁定节点：{{ pinName }}</div>
          <div class="row-sub">锁定期间固定该 IP，不随组内/跨组网速自动跳转；解除后恢复智能选优</div>
        </div>
        <button class="btn btn-sm" @click="handleUnpin" aria-label="解除锁定">解除锁定</button>
      </div>
      <div class="row">
        <div class="icon blue"><Icon name="bolt" :size="18" /></div>
        <div class="row-main">
          <div class="row-title">自动挑选最快节点</div>
          <div class="row-sub">开启后周期巡检，当前节点失效或明显变慢会自动切换</div>
        </div>
      </div>
      <div class="row">
        <div class="row-main"><div class="row-title">组内自动选优</div>
          <div class="row-sub">只在当前分组内部挑选延迟最低的节点</div></div>
        <button class="ios-switch" :class="{ on: !!(S.settings as any)?.smartPickGroup }" @click="toggleSmartPick('smartPickGroup')" aria-label="组内自动选优"></button>
      </div>
      <div class="row">
        <div class="row-main"><div class="row-title">跨组合并选优</div>
          <div class="row-sub">把全部策略组的节点合并为一个候选池，选全局最快</div></div>
        <button class="ios-switch" :class="{ on: !!(S.settings as any)?.smartPickCross }" @click="toggleSmartPick('smartPickCross')" aria-label="跨组合并选优"></button>
      </div>
      <div class="row">
        <div class="row-main"><div class="row-title">测试并选择最快服务器</div>
          <div class="row-sub">点分组「测速」后自动切换延迟最低节点</div></div>
        <button class="ios-switch" :class="{ on: !!S.settings?.pickFastest }" @click="togglePickFastest" aria-label="测试并选择最快服务器"></button>
      </div>
      <div class="row">
        <div class="row-main"><div class="row-title">根据 Ping 排序</div>
          <div class="row-sub">节点列表按延迟测试结果从低到高排序</div></div>
        <button class="ios-switch" :class="{ on: !!S.settings?.sortByPing }" @click="toggleSortByPing" aria-label="根据 Ping 排序"></button>
      </div>
      <div class="row smart-pick-action">
        <div class="row-main"><div class="row-sub">{{ pinName ? '节点已锁定，解除锁定后才能自动选优' : ((S.settings as any)?.smartPickGroup && (S.settings as any)?.smartPickCross ? '当前：组内 + 跨组同时开启，各组先选最快，主组再选全局最快' : ((S.settings as any)?.smartPickGroup ? '当前：仅组内选优' : ((S.settings as any)?.smartPickCross ? '当前：仅跨组合并选优' : '当前：未开启自动切换，可先手动选优一次'))) }}</div></div>
        <button class="btn btn-sm primary" :disabled="testing === '__all__' || !!pinName" @click="autoBestAllGroups" aria-label="立即智能选优">{{ testing === '__all__' ? '选优中…' : '立即智能选优' }}</button>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">策略组（{{ groups.length }}）</div>
    <div class="group" v-for="g in groups" :key="g.name" style="margin-bottom:12px">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="expanded[g.name] = !expanded[g.name]" :aria-label="'展开分组 ' + g.name">
        <div class="row-main">
          <div class="row-title">{{ g.name }}</div>
          <div class="row-sub">{{ g.type }} · {{ g.all.length }} 个节点 · 当前 {{ g.now }}<template v-if="customGroups.find(c => c.name === g.name)?.regex"> · 正则 {{ customGroups.find(c => c.name === g.name)?.regex }}</template></div>
        </div>
        <button v-if="canTest(g)" class="btn btn-sm" :disabled="!!testing" @click.stop="testGroup(g.name)" :aria-label="'测速分组 ' + g.name" title="测速：测试该分组全部成员延迟">{{ testing === g.name ? '…' : '测速' }}</button>
        <span class="chev" :style="{ transform: expanded[g.name] ? 'rotate(90deg)' : 'none', transition: 'transform .15s' }"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div class="row" v-if="expanded[g.name]" style="justify-content:flex-end;padding-top:0;min-height:0">
        <template v-if="canTest(g)">
          <button class="btn btn-sm" :disabled="testing === g.name" @click="testGroup(g.name)" aria-label="测速本组">{{ testing === g.name ? '…' : '测速' }}</button>
        </template>
        <button class="btn btn-sm" @click.stop="hideGroup(g.name)" aria-label="隐藏分组">隐藏</button>
        <button v-if="customGroupId(g.name)" class="btn btn-sm" style="color:var(--red)" @click.stop="removeGroup(customGroupId(g.name))" :aria-label="removeConfirm === customGroupId(g.name) ? '确认删除分组' : '删除分组'">{{ removeConfirm === customGroupId(g.name) ? '确认删除' : '删除分组' }}</button>
      </div>
      <template v-if="expanded[g.name]">
        <div role="button" tabindex="0" v-kb v-for="n in sortedMembers(g)" :key="n" class="node-row" :class="{ current: n === g.now }" @click="selectInGroup(g.name, n)" aria-label="node-row">
          <div class="node-main"><div class="node-name">{{ n }}</div></div>
          <span class="pill" v-if="S.groupDelays[g.name]?.[n] !== undefined"
            :class="typeof S.groupDelays[g.name][n] === 'number' ? ((S.groupDelays[g.name][n] as number) <= 200 ? 'fast' : (S.groupDelays[g.name][n] as number) <= 500 ? 'mid' : 'slow') : 'slow'">
            {{ S.groupDelays[g.name][n] === 'timeout' ? '超时' : S.groupDelays[g.name][n] + ' ms' }}
          </span>
          <span class="sel-dot" v-if="n === g.now"></span>
        </div>
      </template>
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

<style scoped>
.smart-pick-card .smart-pick-action { align-items: center; }
.groups-auto-btn {
  width: 100%; min-height: 44px; display: inline-flex; align-items: center; justify-content: center; gap: 7px;
  border-radius: 13px; font-size: 14.5px; font-weight: 600;
  color: var(--blue) !important; background: var(--lg-surface) !important;
  border: 0.5px solid var(--inner-border) !important; box-shadow: var(--inner-shadow);
}
.groups-auto-btn:active { background: var(--lg-surface-hover) !important; transform: scale(.99); }
.groups-auto-btn:disabled { opacity: .6; }
.section .row-sub { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.section .row-main { min-width: 0; }
</style>
