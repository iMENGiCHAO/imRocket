<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { S, toast, loadSettings, loadRules, loadCore, loadProxies, go } from '../state'
import Icon from '../components/Icon.vue'
import ConfirmSheet from '../components/ConfirmSheet.vue'
import IosSelect from '../components/IosSelect.vue'

const configPath = ref('')
const ruleCount = ref(0)
const preview = ref<{ content: string; lines: number; path: string } | null>(null)
const compileBusy = ref(false)
const profiles = ref<any[]>([])
const activeProfileId = ref('default')
const profileMenu = ref<any | null>(null)
const deleteConfirm = ref<any | null>(null)
const resetConfirm = ref(false)
const editor = ref<{ mode: 'new' | 'edit'; id: string; name: string; url: string; content: string } | null>(null)
const editorBusy = ref(false)
const renameOpen = ref<any | null>(null)
const renameText = ref('')
const profilePreview = ref<any | null>(null)
const includeSelect = ref('')
const ruleTestOpen = ref(false)
const ruleHost = ref('')
const rulePort = ref('')
const ruleUrl = ref('')
const ruleUA = ref('')
const ruleTesting = ref(false)
const ruleResult = ref<any | null>(null)

function openRuleTest() { ruleResult.value = null; ruleTestOpen.value = true }
async function runRuleTest() {
  if (!ruleHost.value.trim() && !ruleUrl.value.trim()) { toast('请输入域名或 URL', true); return }
  ruleTesting.value = true
  try {
    const r = await window.api.testRule({ host: ruleHost.value.trim(), port: rulePort.value ? Number(rulePort.value) : undefined, url: ruleUrl.value.trim(), userAgent: ruleUA.value.trim() })
    if (!r?.ok) { toast(r?.message || '测试失败', true); ruleResult.value = null }
    else ruleResult.value = r
  } catch (e: any) { toast('测试失败：' + (e.message || e), true) }
  ruleTesting.value = false
}

async function refreshProfiles() {
  try {
    const r = await window.api.listProfiles()
    if (r?.ok) { profiles.value = r.profiles || []; activeProfileId.value = r.activeId || 'default' }
  } catch {}
}
function openNewProfile() {
  editor.value = { mode: 'new', id: '', name: '', url: '', content: '[General]\nipv6 = false\n\n[Rule]\n\n[Hosts]\n\n[MITM]\nhostname = \n' }
}
function openEditProfile(p: any) {
  editor.value = { mode: 'edit', id: p.id, name: p.name, url: p.url || '', content: p.content || '' }
  includeSelect.value = p.include || ''
  profileMenu.value = null
}
async function saveProfileEditor() {
  const e = editor.value; if (!e) return
  if (!e.name.trim() && !e.url.trim()) { toast('请填写配置名称或链接', true); return }
  editorBusy.value = true
  try {
    const r = e.mode === 'new'
      ? await window.api.createProfile({ name: e.name, url: e.url, content: e.content })
      : (e.url ? await window.api.updateProfile(e.id).catch(() => ({ ok: false })) : { ok: true })
    if (!r?.ok) {
      // 编辑模式可能是本地配置，直接保存内容
      if (e.mode === 'edit') {
        const r2 = await window.api.saveProfile({ id: e.id, content: e.content })
        if (!r2?.ok) { toast(r2?.message || '保存失败', true); return }
      } else { toast(r?.message || '创建失败', true); return }
    }
    if (e.mode === 'edit') {
      // 同时保存内容与名称
      await window.api.saveProfile({ id: e.id, content: e.content })
      const cur = profiles.value.find((x) => x.id === e.id)
      if (cur && cur.name !== e.name.trim() && e.name.trim()) {
        const rn = await window.api.renameProfile({ id: e.id, name: e.name.trim() })
        if (!rn?.ok) { toast(rn?.message || '重命名失败', true); return }
      }
      await window.api.setProfileInclude({ id: e.id, include: includeSelect.value || '' })
    }
    await refreshProfiles(); editor.value = null
    toast(e.mode === 'new' ? '配置文件已创建' : '配置已保存')
  } catch (err: any) { toast('保存失败：' + (err.message || err), true) }
  editorBusy.value = false
}
async function doApplyProfile(p: any) {
  profileMenu.value = null
  try {
    const r = await window.api.applyProfile(p.id)
    if (r?.ok) { toast('已使用配置：' + p.name + '（' + r.rules + ' 条规则 / ' + r.hosts + ' 条 Hosts）'); await refreshProfiles() }
    else toast('应用配置失败：' + (r?.message || r?.lastError || '内核未启动'), true)
  } catch (err: any) { toast('应用失败：' + (err.message || err), true) }
}
async function doDuplicateProfile(p: any) {
  profileMenu.value = null
  const r = await window.api.duplicateProfile(p.id)
  if (r?.ok) { await refreshProfiles(); toast('已扩展配置：' + r.profile.name + '（包含 ' + p.name + '）') } else toast(r?.message || '扩展失败', true)
}
async function doDeleteProfile(p: any) {
  profileMenu.value = null
  deleteConfirm.value = null
  const r = await window.api.deleteProfile(p.id)
  if (r?.ok) { await refreshProfiles(); toast('已删除配置：' + p.name) } else toast(r?.message || '删除失败', true)
}
async function doPreviewProfile(p: any) {
  profileMenu.value = null
  const r = await window.api.previewProfile(p.id)
  if (!r?.ok) { toast(r?.message || '预览失败', true); return }
  profilePreview.value = r
}
async function doUpdateProfile(p: any) {
  profileMenu.value = null
  const r = await window.api.updateProfile(p.id)
  if (r?.ok) { await refreshProfiles(); toast('远程配置已更新') } else toast(r?.message || '更新失败', true)
}
async function doExportProfile(p: any) {
  profileMenu.value = null
  try { const r = await window.api.exportProfile(p.id); if (r?.ok) toast('已导出：' + r.path); else if (!r?.canceled) toast(r?.message || '导出失败', true) } catch (e: any) { toast('导出失败：' + (e.message || e), true) }
}
function openRename(p: any) { profileMenu.value = null; renameOpen.value = p; renameText.value = p.name }
async function confirmRename() {
  const p = renameOpen.value; if (!p) return
  const r = await window.api.renameProfile({ id: p.id, name: renameText.value })
  if (!r?.ok) { toast(r?.message || '重命名失败', true); return }
  renameOpen.value = null; await refreshProfiles(); toast('已重命名')
}
async function importProfileFile() {
  try { const r = await window.api.importProfile(); if (r?.ok) { await refreshProfiles(); toast('已导入配置：' + r.profile.name) } else if (!r?.canceled) toast(r?.message || '导入失败', true) } catch (e: any) { toast('导入失败：' + (e.message || e), true) }
}
async function copyProfilePreview() {
  if (!profilePreview.value) return
  const c = profilePreview.value
  const text = c.profile?.content || ''
  try { await navigator.clipboard.writeText(text); toast('已复制配置纯文本') } catch { toast('复制失败', true) }
}

async function compileConfig() {
  compileBusy.value = true
  try {
    const r = await window.api.compileConfig()
    if (r?.ok) toast('配置已编译并应用：' + r.proxyCount + ' 个节点 / ' + ruleCount.value + ' 条规则')
    else toast('配置已生成但内核未启动：' + (r?.lastError || '未知错误'), true)
  } catch (e: any) { toast('编译失败：' + (e.message || e), true) }
  compileBusy.value = false
}

async function openPreview() {
  try {
    const r = await window.api.previewConfig()
    if (!r?.ok) { toast(r?.message || '预览失败', true); return }
    preview.value = { content: r.content, lines: r.lines, path: r.path }
  } catch (e: any) { toast('预览失败：' + (e.message || e), true) }
}

async function copyPreview() {
  if (!preview.value) return
  try { await navigator.clipboard.writeText(preview.value.content); toast('已复制配置全文') } catch { toast('复制失败', true) }
}

async function refreshRuleCount() {
  try { await loadRules(); ruleCount.value = S.rules?.length || 0 } catch { /* 规则数仅展示 */ }
}
onMounted(async () => {
  await refreshProfiles()
  try { configPath.value = await window.api.configPath() } catch {}
  await refreshRuleCount()
  // 内核稍后才就绪时补刷一次，避免概览卡一直显示 0 条规则
  if (!ruleCount.value) setTimeout(() => { void refreshRuleCount() }, 1200)
})
watch(() => S.core?.running, (on) => { if (on) void refreshRuleCount() })

async function resetConfig() {
  resetConfirm.value = false
  try {
    await window.api.resetSettings()
    await Promise.all([loadSettings(), loadCore(), loadProxies(), loadRules()])
    ruleCount.value = S.rules?.length || 0
    await refreshProfiles()
    toast('已恢复默认配置并重启内核')
  } catch (e: any) { toast('恢复失败：' + (e.message || e), true) }
}

async function testRule() {
  openRuleTest()
  try { await loadRules(); ruleCount.value = S.rules?.length || 0 } catch { /* 规则数仅展示 */ }
}

async function openConfig() { try { await window.api.openConfig() } catch {} }

async function importConfigFile() {
  try {
    const r = await window.api.pickConfigFile()
    if (!r?.ok) { if (!r?.canceled) toast(r?.message || '读取文件失败', true); return }
    const res = await window.api.importConfig(r.content)
    if (!res?.ok) { toast(res?.message || '导入失败', true); return }
    toast('已导入：' + res.proxies + ' 节点 / ' + res.rules + ' 规则 / ' + res.groups + ' 策略组')
  } catch (e: any) { toast('导入失败：' + (e.message || e), true) }
}

const dnsMode = computed(() => S.settings?.dns?.enhancedMode || 'fake-ip')
const activeProfileName = computed(() => profiles.value.find((p) => p.id === activeProfileId.value)?.name || '默认配置')
</script>

<template>
  <div class="navbar">
    <div class="nav-left"></div>
    <div class="nav-title">配置</div>
    <div class="nav-right"><button class="nav-iconbtn" @click="openNewProfile" aria-label="新建配置"><Icon name="plus" :size="23" /></button></div>
  </div>

  <div class="section config-hero-section">
    <div class="config-hero">
      <div class="config-hero-head">
        <div class="config-hero-ico"><Icon name="shield" :size="20" /></div>
        <div class="config-hero-main">
          <div class="config-hero-label">当前生效配置</div>
          <div class="config-hero-name">{{ activeProfileName }}</div>
        </div>
        <span class="config-hero-status" :class="{ on: S.core?.running }"><i></i>{{ S.core?.running ? '运行中' : '未运行' }}</span>
      </div>
      <div class="config-stats">
        <div class="cstat"><b>{{ ruleCount }}</b><span>生效规则</span></div>
        <div class="cstat"><b>{{ dnsMode }}</b><span>DNS 模式</span></div>
        <div class="cstat"><b>{{ profiles.length }}</b><span>配置文件</span></div>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">配置文件</div>
    <div class="group">
      <div v-for="p in profiles" :key="p.id" role="button" tabindex="0" v-kb class="row clickable" @click="profileMenu = p" :aria-label="'配置文件 ' + p.name">
        <div class="icon"><Icon :name="activeProfileId === p.id ? 'check' : 'doc-text'" :size="20" /></div>
        <div class="row-main"><div class="row-title">{{ p.name }}</div>
          <div class="row-sub">{{ p.source === 'remote' ? '远程配置' : '本地配置' }} · {{ (p.content || '').split('\n').length }} 行<template v-if="activeProfileId === p.id"> · 正在使用</template><template v-if="p.includeNames && p.includeNames.length"> · 包含 {{ p.includeNames.join(' → ') }}</template><template v-if="p.error"> · {{ p.error }}</template></div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div v-if="!profiles.length" class="config-empty">
        <div class="config-empty-ico"><Icon name="doc-text" :size="22" /></div>
        <div class="config-empty-title">还没有配置文件</div>
        <div class="config-empty-sub">点右上角 ＋ 新建，或从下方导入本地配置</div>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-header">快速开始</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openNewProfile" aria-label="新建配置文件">
        <div class="icon"><Icon name="plus" :size="20" /></div>
        <div class="row-main"><div class="row-title">新建配置文件</div><div class="row-sub">手写配置，或粘贴远程配置链接下载</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="importProfileFile" aria-label="导入配置文件">
        <div class="icon"><Icon name="doc-text" :size="20" /></div>
        <div class="row-main"><div class="row-title">导入配置文件</div><div class="row-sub">从本地 .conf / .txt 导入</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>


  <div class="section">
    <div class="section-header">配置入口</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="importConfigFile" aria-label="导入配置">
        <div class="icon"><Icon name="arrow-up-right" :size="18" /></div>
        <div class="row-main"><div class="row-title">导入配置</div>
          <div class="row-sub">Clash YAML：节点 / 规则 / 策略组</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="resetConfirm = true" aria-label="恢复默认配置">
        <div class="icon"><Icon name="refresh" :size="18" /></div>
        <div class="row-main"><div class="row-title">恢复默认配置</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('groups')" aria-label="策略组">
        <div class="icon"><Icon name="list" :size="18" /></div>
        <div class="row-main"><div class="row-title">策略组</div>
          <div class="row-sub">测速选优 · 故障转移 · 负载均衡</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('dns')" aria-label="DNS">
        <div class="icon"><Icon name="globe" :size="18" /></div>
        <div class="row-main"><div class="row-title">DNS</div>
          <div class="row-sub">{{ dnsMode }}</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('rules')" aria-label="站点分流">
        <div class="icon"><Icon name="rules" :size="18" /></div>
        <div class="row-main"><div class="row-title">站点分流（快速添加）</div>
          <div class="row-sub">手动添加网站/域名 → 走代理 / 直连 / 拒绝</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="go('rules')" aria-label="分流规则">
        <div class="icon"><Icon name="rules" :size="18" /></div>
        <div class="row-main"><div class="row-title">分流规则</div>
          <div class="row-sub">{{ ruleCount }} 条规则生效中 · 支持搜索、改策略、规则集</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="testRule" aria-label="测试规则">
        <div class="icon"><Icon name="flask" :size="18" /></div>
        <div class="row-main"><div class="row-title">测试规则</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>


  <div class="section">
    <div class="section-header">本地文件</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openConfig" aria-label="config.yaml">
        <div class="icon warn"><Icon name="doc-text" :size="20" /></div>
        <div class="row-main">
          <div class="row-title">config.yaml</div>
          <div class="row-sub">{{ S.core?.running ? '内核正在使用' : '未加载' }}</div>
        </div>
        <span style="color:var(--blue);display:flex"><Icon name="check" :size="18" /></span>
      </div>
    </div>
    <div class="section-footer">圆点代表默认配置，复选标记代表正在使用的配置。</div>
  </div>

  <div class="section">
    <div class="section-header">配置操作</div>
    <div class="group">
      <div role="button" tabindex="0" v-kb class="row clickable" @click="openPreview" aria-label="预览配置">
        <div class="icon blue"><Icon name="doc-text" :size="18" /></div>
        <div class="row-main"><div class="row-title">预览配置</div><div class="row-sub">查看当前生成的 config.yaml 全文</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
      <div role="button" tabindex="0" v-kb class="row clickable" @click="compileConfig" aria-label="编译配置">
        <div class="icon blue"><Icon name="bolt" :size="18" /></div>
        <div class="row-main"><div class="row-title">{{ compileBusy ? '编译中…' : '编译并应用配置' }}</div><div class="row-sub">重新生成 config.yaml → 校验 → 重启内核</div></div>
        <span class="chev"><Icon name="chevron-right" :size="18" /></span>
      </div>
    </div>
  </div>

  <div v-if="preview" class="sr-sheet-mask" @click="preview = null">
    <div class="sr-sheet" @click.stop>
      <div class="sr-sheet-title">配置预览（{{ preview.lines }} 行）</div>
      <textarea class="field" readonly :value="preview.content" aria-label="配置预览内容" style="height:50vh;margin-top:8px;font-family:monospace;font-size:12px"></textarea>
      <div class="sr-sheet-btns">
        <button class="sr-sheet-btn" @click="preview = null" aria-label="关闭配置预览">关闭</button>
        <button class="sr-sheet-btn primary" @click="copyPreview" aria-label="复制配置内容">复制</button>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-footer" style="word-break:break-all">路径：{{ configPath }}</div>
  </div>

  <div v-if="ruleTestOpen" class="sr-sheet-mask" @click="ruleTestOpen = false">
    <div class="sr-sheet" @click.stop style="max-height:90vh;overflow:auto">
      <div class="sr-sheet-title">测试规则</div>
      <div class="row-sub" style="margin-bottom:8px">按当前生效配置测试指定请求会命中哪条规则、最终走哪个策略。</div>
      <input class="field-box" style="width:100%;margin-bottom:8px" v-model="ruleHost" placeholder="域名或 IP，如 github.com / 1.1.1.1" aria-label="测试域名或 IP" />
      <div style="display:flex;gap:8px;margin-bottom:8px">
        <input class="field-box" style="flex:1" v-model="rulePort" placeholder="端口（可选）" aria-label="测试端口" />
        <input class="field-box" style="flex:2" v-model="ruleUrl" placeholder="完整 URL（可选）" aria-label="测试 URL" />
      </div>
      <input class="field-box" style="width:100%;margin-bottom:10px" v-model="ruleUA" placeholder="User-Agent（可选）" aria-label="测试 User-Agent" />
      <button class="btn primary" style="width:100%" :disabled="ruleTesting" @click="runRuleTest" aria-label="开始测试规则">{{ ruleTesting ? '匹配中…' : '测试匹配' }}</button>
      <div v-if="ruleResult" style="margin-top:12px;padding:12px;border-radius:12px;background:var(--fill)">
        <div class="row-sub">命中结果</div>
        <div style="font-size:16px;font-weight:700;margin-top:4px">{{ ruleResult.matched ? ('策略：' + ruleResult.policy) : '没有匹配到规则' }}</div>
        <div v-if="ruleResult.rule" style="margin-top:6px;font-size:12.5px;font-family:monospace;word-break:break-all">{{ ruleResult.rule }}</div>
        <div class="row-sub" style="margin-top:6px">第 {{ ruleResult.index + 1 }} 条 / 共 {{ ruleResult.total }} 条<template v-if="ruleResult.skipped"> · 跳过 {{ ruleResult.skipped }} 条需内核判定的规则</template></div>
      </div>
      <div class="sr-sheet-btns">
        <button class="sr-sheet-btn" aria-label="关闭测试规则" @click="ruleTestOpen = false">关闭</button>
      </div>
    </div>
  </div>

  <div v-if="profileMenu" class="sr-sheet-mask" @click="profileMenu = null">
    <div class="sr-sheet" @click.stop>
      <div class="sr-sheet-title">{{ profileMenu.name }}</div>
      <div class="sr-sheet-btns" style="flex-wrap:wrap;gap:8px;margin-top:10px">
        <button class="sr-sheet-btn primary" @click="doApplyProfile(profileMenu)" aria-label="使用配置">使用配置</button>
        <button class="sr-sheet-btn" @click="openEditProfile(profileMenu)" aria-label="编辑纯文本">编辑纯文本</button>
        <button class="sr-sheet-btn" @click="doPreviewProfile(profileMenu)" aria-label="预览配置文件">预览配置</button>
        <button class="sr-sheet-btn" @click="doDuplicateProfile(profileMenu)" aria-label="扩展配置">扩展配置</button>
        <button class="sr-sheet-btn" @click="openRename(profileMenu)" aria-label="重命名配置">重新命名</button>
        <button v-if="profileMenu.source === 'remote'" class="sr-sheet-btn" @click="doUpdateProfile(profileMenu)" aria-label="更新配置">更新配置</button>
        <button class="sr-sheet-btn" @click="doExportProfile(profileMenu)" aria-label="导出配置">导出配置</button>
        <button class="sr-sheet-btn sr-danger-text" @click="deleteConfirm = profileMenu; profileMenu = null" aria-label="删除配置">删除配置</button>
      </div>
      <div class="sr-sheet-btns" style="margin-top:10px">
        <button class="sr-sheet-btn" aria-label="关闭配置菜单" @click="profileMenu = null">取消</button>
      </div>
    </div>
  </div>

  <div v-if="editor" class="sr-sheet-mask" @click="editor = null">
    <div class="sr-sheet" @click.stop style="max-height:90vh;overflow:auto">
      <div class="sr-sheet-title">{{ editor.mode === 'new' ? '新建配置' : '编辑纯文本' }}</div>
      <input class="field" v-model="editor.name" placeholder="配置名称（如 lazy.conf）" aria-label="配置名称" style="margin-top:8px" />
      <input class="field" v-model="editor.url" placeholder="远程配置链接（可选）" aria-label="配置链接" style="margin-top:8px" />
      <div v-if="editor.mode === 'edit'" style="margin-top:8px">
        <div class="row-sub" style="margin-bottom:4px">包含配置（当前配置优先级更高）</div>
        <IosSelect v-model="includeSelect" label="包含配置">
          <option value="">不包含</option>
          <option v-for="op in profiles.filter(x => x.id !== editor!.id)" :key="op.id" :value="op.id">{{ op.name }}</option>
        </IosSelect>
      </div>
      <textarea class="field" v-model="editor.content" aria-label="配置纯文本" placeholder="[General]&#10;ipv6 = false&#10;[Rule]&#10;DOMAIN-SUFFIX,example.com,PROXY" style="height:40vh;margin-top:8px;font-family:monospace;font-size:12px"></textarea>
      <div class="sr-sheet-btns">
        <button class="sr-sheet-btn" aria-label="取消编辑配置" @click="editor = null">取消</button>
        <button class="sr-sheet-btn primary" @click="saveProfileEditor" :disabled="editorBusy" aria-label="保存配置">{{ editorBusy ? '保存中…' : '保存' }}</button>
      </div>
    </div>
  </div>

  <div v-if="renameOpen" class="sr-sheet-mask" @click="renameOpen = null">
    <div class="sr-sheet" @click.stop>
      <div class="sr-sheet-title">重新命名配置</div>
      <input class="field" v-model="renameText" aria-label="重命名输入" style="margin-top:8px" />
      <div class="sr-sheet-btns">
        <button class="sr-sheet-btn" aria-label="取消重命名" @click="renameOpen = null">取消</button>
        <button class="sr-sheet-btn primary" @click="confirmRename" aria-label="确认重命名">完成</button>
      </div>
    </div>
  </div>

  <div v-if="profilePreview" class="sr-sheet-mask" @click="profilePreview = null">
    <div class="sr-sheet" @click.stop style="max-height:90vh;overflow:auto">
      <div class="sr-sheet-title">配置预览 · {{ profilePreview.profile.name }}</div>
      <div class="row-sub" style="margin-top:6px">包含链：{{ (profilePreview.chain || []).join(' → ') }}</div>
      <div class="row-sub" style="margin-top:4px">合并结果：{{ (profilePreview.conf?.rules || []).length }} 条规则 / {{ (profilePreview.conf?.hosts || []).length }} 条 Hosts / {{ Object.keys(profilePreview.conf?.general || {}).length }} 项通用参数</div>
      <textarea class="field" readonly :value="profilePreview.profile.content || ''" aria-label="配置文件预览内容" style="height:45vh;margin-top:8px;font-family:monospace;font-size:12px"></textarea>
      <div class="sr-sheet-btns">
        <button class="sr-sheet-btn" @click="profilePreview = null" aria-label="关闭配置预览">关闭</button>
        <button class="sr-sheet-btn primary" @click="copyProfilePreview" aria-label="复制配置文件内容">复制</button>
      </div>
    </div>
  </div>
  <ConfirmSheet :open="!!deleteConfirm" title="删除配置"
    :message="'将删除配置文件「' + (deleteConfirm?.name || '') + '」，此操作不可撤销。'"
    confirm-text="删除" @cancel="deleteConfirm = null" @confirm="deleteConfirm && doDeleteProfile(deleteConfirm)" />
  <ConfirmSheet :open="resetConfirm" title="恢复默认配置"
    message="将恢复默认设置并重启内核，订阅与节点不会被删除。"
    confirm-text="恢复" @cancel="resetConfirm = false" @confirm="resetConfig" />
</template>

<style scoped>
.config-hero-section { margin-top: 12px; }
.config-hero {
  background: var(--lg-surface);
  border: 0.5px solid var(--inner-border);
  border-radius: 16px;
  padding: 14px 14px 0;
  box-shadow: var(--inner-shadow);
  overflow: hidden;
}
.config-hero-head { display: flex; align-items: center; gap: 11px; padding-bottom: 13px; }
.config-hero-ico {
  width: 38px; height: 38px; flex: none; border-radius: 11px;
  display: flex; align-items: center; justify-content: center;
  background: rgba(0,122,255,.11); color: var(--blue);
}
.config-hero-main { flex: 1; min-width: 0; }
.config-hero-label { font-size: 11.5px; color: var(--secondary); letter-spacing: .02em; }
.config-hero-name {
  font-size: 17px; font-weight: 600; color: var(--label); margin-top: 1px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; letter-spacing: -0.2px;
}
.config-hero-status {
  flex: none; display: inline-flex; align-items: center; gap: 5px;
  font-size: 11px; font-weight: 600; color: var(--secondary);
  background: var(--fill); padding: 4px 8px; border-radius: 999px;
}
.config-hero-status i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; opacity: .6; }
.config-hero-status.on { color: var(--green); background: var(--green-tint); }
.config-hero-status.on i { opacity: 1; }
.config-stats {
  display: flex; margin: 0 -14px;
  border-top: 0.5px solid var(--lg-line-outer);
  background: rgba(118,118,128,.04);
}
.cstat { flex: 1; min-width: 0; text-align: center; padding: 10px 6px 11px; }
.cstat + .cstat { border-left: 0.5px solid var(--lg-line-outer); }
.cstat b {
  display: block; font-size: 15px; font-weight: 600; color: var(--label);
  font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.cstat span { display: block; margin-top: 2px; font-size: 11px; color: var(--secondary); }
.config-empty { display: flex; flex-direction: column; align-items: center; text-align: center; padding: 22px 16px 24px; }
.config-empty-ico {
  width: 44px; height: 44px; border-radius: 13px; margin-bottom: 9px;
  display: flex; align-items: center; justify-content: center;
  background: var(--inner-tile); color: var(--blue);
}
.config-empty-title { font-size: 14px; font-weight: 600; color: var(--label); }
.config-empty-sub { margin-top: 4px; font-size: 12px; color: var(--secondary); line-height: 1.45; }
@media (prefers-color-scheme: dark) {
  .config-hero { box-shadow: none; }
  .config-hero-ico { background: rgba(10,132,255,.18); }
  .config-stats { background: rgba(255,255,255,.025); }
}
</style>
