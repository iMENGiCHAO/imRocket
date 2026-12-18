<script setup lang="ts">
import { ref, computed, onMounted, nextTick } from 'vue'
import { S, switchTab, go } from '../state'
import Icon from './Icon.vue'

const emit = defineEmits<{ (e: 'close'): void }>()
const q = ref('')
const active = ref(0)
const inputEl = ref<HTMLInputElement | null>(null)
const customRules = ref<string[]>([])
const resultsEl = ref<HTMLElement | null>(null)

interface PageItem { id: string; label: string; icon: string; kw: string; root?: boolean; page: string }
const PAGES: PageItem[] = [
  { id: 'p-home', label: '首页', icon: 'home', kw: 'home dashboard 首页', root: true, page: 'home' },
  { id: 'p-config', label: '配置', icon: 'folder', kw: 'config profile 配置 配置文件', root: true, page: 'config' },
  { id: 'p-data', label: '数据', icon: 'activity', kw: 'data traffic 数据 流量', root: true, page: 'data' },
  { id: 'p-settings', label: '设置', icon: 'gear', kw: 'settings preference 设置', root: true, page: 'settings' },
  { id: 'p-nodes', label: '节点', icon: 'nodes', kw: 'nodes proxy server 节点 代理', page: 'nodes' },
  { id: 'p-rules', label: '分流规则', icon: 'rules', kw: 'rules 规则 分流', page: 'rules' },
  { id: 'p-subs', label: '订阅', icon: 'cloud', kw: 'subscription 订阅', page: 'subs' },
  { id: 'p-groups', label: '策略组', icon: 'list', kw: 'groups policy 策略组', page: 'groups' },
  { id: 'p-dns', label: 'DNS', icon: 'globe', kw: 'dns 解析', page: 'dns' },
  { id: 'p-conns', label: '连接', icon: 'link', kw: 'connections 连接', page: 'conns' },
  { id: 'p-logs', label: '日志', icon: 'doc', kw: 'logs 日志', page: 'logs' },
  { id: 'p-route', label: '全局路由', icon: 'compass', kw: 'route mode 全局路由 模式', page: 'route' },
  { id: 'p-scenes', label: '场景', icon: 'bolt', kw: 'scene 场景', page: 'scenes' },
  { id: 'p-mitm', label: 'MITM', icon: 'shield', kw: 'mitm https 证书', page: 'mitm' },
  { id: 'p-rewrite', label: 'URL 重写', icon: 'edit', kw: 'rewrite 重写', page: 'rewrite' },
  { id: 'p-hosts', label: 'Hosts', icon: 'server', kw: 'hosts 域名', page: 'hosts' },
  { id: 'p-scripts', label: '脚本', icon: 'doc', kw: 'scripts 脚本', page: 'scripts' },
  { id: 'p-modules', label: '模块', icon: 'list', kw: 'modules 模块', page: 'modules' },
  { id: 'p-licenses', label: '开源许可', icon: 'info', kw: 'license 开源 许可', page: 'licenses' }
]

const GROUP_TYPES = new Set(['Selector', 'URLTest', 'Fallback', 'LoadBalance', 'Direct', 'Reject', 'Compatible', 'Pass', 'Relay'])
const BUILTIN = new Set(['DIRECT', 'REJECT', 'GLOBAL', 'AUTO', 'PROXY', 'PASS', 'COMPATIBLE'])

interface Item { id: string; kind: 'page' | 'node' | 'sub' | 'rule'; label: string; sub: string; icon: string; run: () => void }

const query = computed(() => q.value.trim().toLowerCase())

function close(): void { emit('close') }

function focusNode(name: string): void {
  ;(window as any).__xhjFocusNode = name
  switchTab('nodes')
  setTimeout(() => window.dispatchEvent(new CustomEvent('xhj-focus-node', { detail: name })), 60)
}

function match(hay: string, needle: string): boolean { return !needle || hay.toLowerCase().includes(needle) }

const grouped = computed(() => {
  const n = query.value
  const groups: { key: string; title: string; items: (Item & { index: number })[] }[] = []
  const push = (key: string, title: string, list: Omit<Item, 'index'>[]) => {
    if (list.length) groups.push({ key, title, items: list.map((it) => ({ ...it, index: 0 })) })
  }

  // 页面
  push('page', '页面', PAGES.filter((p) => match(p.label + ' ' + p.kw, n)).map((p) => ({
    id: p.id, kind: 'page', label: p.label, sub: p.root ? '底部标签' : '设置 / 二级页面', icon: p.icon,
    run: () => { close(); if (p.root) switchTab(p.page); else go(p.page) }
  })))

  // 订阅
  push('sub', '订阅', (S.subs || []).filter((s: any) => match(String(s.name || '') + ' ' + String(s.url || ''), n)).slice(0, 6).map((s: any, i: number) => ({
    id: 's-' + (s.id || i), kind: 'sub', label: String(s.name || '未命名订阅'), sub: '订阅 · ' + (s.nodeCount || 0) + ' 个节点', icon: 'cloud',
    run: () => { close(); switchTab('subs') }
  })))

  // 节点：来自运行态 proxies（排除策略组与内置出站）
  const all = S.proxies?.proxies || {}
  const nodes = Object.keys(all).filter((name) => {
    const p: any = all[name]
    if (!p || GROUP_TYPES.has(String(p.type || ''))) return false
    if (BUILTIN.has(name.toUpperCase())) return false
    return match(name + ' ' + String(p.type || '') + ' ' + String(p.server || ''), n)
  }).slice(0, n ? 10 : 5)
  push('node', '节点', nodes.map((name) => {
    const p: any = all[name] || {}
    return {
      id: 'n-' + name, kind: 'node', label: name, sub: [p.type, p.server].filter(Boolean).join(' · ') || '节点', icon: 'nodes',
      run: () => { close(); focusNode(name) }
    }
  }))

  // 规则：自定义规则优先，其次当前生效规则
  const seen = new Set<string>()
  const ruleRows: any[] = []
  for (const r of customRules.value) {
    if (!match(r, n) || seen.has(r)) continue
    seen.add(r)
    ruleRows.push({ label: r, sub: '自定义规则', icon: 'rules' })
    if (ruleRows.length >= 8) break
  }
  if (n) {
    for (const r of (S.rules || []) as any[]) {
      const text = `${r.type},${r.payload},${r.proxy}`
      if (!match(text, n) || seen.has(text)) continue
      seen.add(text)
      ruleRows.push({ label: `${r.type},${r.payload}`, sub: '生效规则 → ' + (r.proxy || ''), icon: 'rules' })
      if (ruleRows.length >= 14) break
    }
  }
  push('rule', '规则', ruleRows.slice(0, 12).map((r, i) => ({
    id: 'r-' + i, kind: 'rule', label: r.label, sub: r.sub, icon: r.icon,
    run: () => { close(); go('rules') }
  })))

  let idx = 0
  for (const g of groups) for (const it of g.items) it.index = idx++
  return groups
})

const items = computed(() => grouped.value.flatMap((g) => g.items))

async function run(it: Item): Promise<void> { it.run() }

function onInputKeydown(e: KeyboardEvent): void {
  const list = items.value
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    if (list.length) active.value = (active.value + 1) % list.length
    scrollActive()
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    if (list.length) active.value = (active.value - 1 + list.length) % list.length
    scrollActive()
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const it = list[active.value]
    if (it) void run(it)
  }
}

function scrollActive(): void {
  nextTick(() => {
    const el = resultsEl.value?.querySelector<HTMLElement>('.gs-item.active')
    if (el) el.scrollIntoView({ block: 'nearest' })
  })
}

onMounted(async () => {
  await nextTick()
  inputEl.value?.focus()
  try { customRules.value = (await window.api.getCustomRules()) || [] } catch { customRules.value = [] }
})
</script>

<template>
  <div class="sr-sheet-mask gs-mask" @click="close">
    <div class="sr-sheet gs-sheet" @click.stop>
      <div class="gs-search-row">
        <Icon name="search" :size="18" />
        <input ref="inputEl" v-model="q" class="gs-input" placeholder="搜索页面、节点、订阅、规则…" aria-label="全局搜索"
          @keydown="onInputKeydown" @input="active = 0" />
        <button class="gs-esc" @click="close" aria-label="关闭搜索">Esc</button>
      </div>
      <div ref="resultsEl" class="gs-results" role="region" aria-label="搜索结果">
        <template v-for="g in grouped" :key="g.key">
          <div class="gs-group-title">{{ g.title }}</div>
          <div v-for="it in g.items" :key="it.id" role="button" tabindex="0" v-kb class="gs-item" :class="{ active: it.index === active }"
            :aria-label="it.label" :aria-current="it.index === active ? 'true' : undefined" @click="run(it)" @mouseenter="active = it.index">
            <span class="gs-ico"><Icon :name="it.icon" :size="17" /></span>
            <span class="gs-main">
              <span class="gs-label">{{ it.label }}</span>
              <span class="gs-sub">{{ it.sub }}</span>
            </span>
            <Icon name="chevron-right" :size="16" />
          </div>
        </template>
        <div v-if="!items.length" class="gs-empty">没有匹配结果</div>
      </div>
      <div class="gs-foot">↑↓ 选择 · ↵ 打开 · Esc 关闭</div>
    </div>
  </div>
</template>

<style scoped>
.gs-sheet { max-width: 640px; margin: 0 auto; max-height: 78vh; display: flex; flex-direction: column; padding-bottom: 10px; }
.gs-search-row { display: flex; align-items: center; gap: 8px; padding: 14px 16px 10px; color: var(--secondary); }
.gs-input { flex: 1; min-width: 0; border: none; outline: none; background: transparent; font-size: 16px; color: var(--label); }
.gs-esc { border: none; background: var(--fill); color: var(--secondary); font-size: 11px; padding: 3px 8px; border-radius: 6px; }
.gs-results { flex: 1; min-height: 120px; overflow-y: auto; padding: 0 10px 6px; }
.gs-group-title { font-size: 12px; color: var(--secondary); padding: 10px 8px 4px; letter-spacing: .02em; }
.gs-item { display: flex; align-items: center; gap: 10px; padding: 9px 8px; border-radius: 10px; cursor: pointer; color: var(--secondary); }
.gs-item.active { background: var(--fill); color: var(--blue); }
.gs-ico { width: 30px; height: 30px; border-radius: 8px; background: var(--fill); display: flex; align-items: center; justify-content: center; color: var(--blue); flex: none; }
.gs-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.gs-label { font-size: 14px; color: var(--label); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.gs-sub { font-size: 11px; color: var(--secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.gs-empty { padding: 28px 0; text-align: center; color: var(--secondary); font-size: 13px; }
.gs-foot { text-align: center; font-size: 11px; color: var(--secondary); padding-top: 6px; }
</style>
