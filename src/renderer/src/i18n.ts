import { ref } from 'vue'

export type Lang = 'zh' | 'en'
export const currentLang = ref<Lang>('zh')

/**
 * 轻量界面翻译层：对 DOM 文本节点 / placeholder / aria-label 做精确词条替换，未收录词条保持中文。
 * 不侵入各视图模板：Vue 更新文本时 MutationObserver 会重新套用当前语言；切回中文时还原原文。
 */
const DICT: Record<string, string> = {
  // 底部 Tab
  '首页': 'Home', '配置': 'Config', '数据': 'Data', '设置': 'Settings',
  // 二级页标题
  '节点': 'Nodes', '分流规则': 'Rules', '订阅': 'Subscriptions', '策略组': 'Groups', '连接': 'Connections',
  '日志': 'Logs', '全局路由': 'Routing', '场景': 'Scenes', 'URL 重写': 'URL Rewrite', '脚本': 'Scripts',
  '模块': 'Modules', '开源许可': 'Licenses', '返回': 'Back', '全部更新': 'Update All',
  // 通用动作
  '取消': 'Cancel', '确认': 'Confirm', '确定': 'OK', '保存': 'Save', '删除': 'Delete', '关闭': 'Close',
  '编辑': 'Edit', '添加': 'Add', '导入': 'Import', '导出': 'Export', '搜索': 'Search', '更多': 'More',
  '更新': 'Update', '刷新': 'Refresh', '复制': 'Copy', '完成': 'Done', '重置': 'Reset', '清空': 'Clear',
  '开启': 'On', '关闭中': 'Off', '测速': 'Test', '选优': 'Auto Best', '隐藏': 'Hide', '全部': 'All',
  // 设置分区
  '软件更新': 'Software Update', '关于': 'About', '高级': 'Advanced', '代理': 'Proxy', '检测代理': 'Detect Proxy',
  '代理共享': 'Proxy Sharing', '隧道': 'Tunnel', '通知': 'Notifications', '其它': 'Others', '外观与语言': 'Appearance & Language',
  // 设置条目
  '当前版本': 'Current Version', '更新源': 'Update Feed', '检查更新': 'Check for Updates', '检查': 'Check',
  '内核版本': 'Core Version', '检查内核更新': 'Check Core Update', '回滚到上一版本': 'Roll back to Previous Version',
  '回滚': 'Roll back', '崩溃日志': 'Crash Log', '导出诊断包': 'Export Diagnostics',
  '延迟测试方法': 'Latency Test Method', 'URL 测试设置': 'URL Test Settings', '内核状态': 'Core Status',
  '智能选速': 'Smart Auto-Select', '系统代理': 'System Proxy', 'TUN 模式': 'TUN Mode', '允许局域网连接': 'Allow LAN',
  'TCP 并发': 'TCP Concurrent', '禁用 STUN': 'Block STUN', '前置代理': 'Front Proxy', '开机自启': 'Launch at Login',
  '配置文件': 'Config File', '自动更新订阅': 'Auto Update Subscriptions', '更新频率': 'Update Interval',
  '状态通知': 'Status Notifications', '发送测试通知': 'Send Test Notification', '日志级别': 'Log Level',
  '订阅 User-Agent': 'Subscription User-Agent', '界面语言': 'Language', '宽屏布局': 'Wide Layout',
  '保存并应用设置': 'Save & Apply', '重置所有设置': 'Reset All Settings',
  '运行中': 'Running', '已停止': 'Stopped', '正常': 'Normal', '停止': 'Stopped',
  '简体中文': '简体中文', '生成中…': 'Generating…',
  // 全局搜索
  '全局搜索': 'Global Search', '搜索页面、节点、订阅、规则…': 'Search pages, nodes, subscriptions, rules…',
  '页面': 'Pages', '规则': 'Rules', '没有匹配结果': 'No results', '底部标签': 'Tab',
  '设置 / 二级页面': 'Secondary page', '关闭搜索': 'Close search', '搜索结果': 'Search results',
  // 通用提示
  '还没有订阅': 'No subscriptions yet', '我的订阅': 'My Subscriptions', '添加订阅 / 节点': 'Add Subscription / Node',
  '添加订阅': 'Add Subscription', '自定义规则': 'Custom Rules', '全部规则': 'All Rules', '规则集': 'Rule Providers',
  '我的自定义规则': 'My Custom Rules', '新增规则': 'New Rule', '添加规则': 'Add Rule', '导入规则': 'Import Rules',
  '导出规则': 'Export Rules', '搜索自定义规则': 'Search custom rules', '还没有自定义规则': 'No custom rules yet',
  '暂无崩溃记录': 'No crash records'
}

const originals = new WeakMap<Node, string>()
const touched = new Set<Node>()
const attrOriginals = new WeakMap<Element, Map<string, string>>()
let observer: MutationObserver | null = null
let scheduled = false

function translateText(raw: string): string {
  if (currentLang.value !== 'en') return raw
  const lead = raw.match(/^\s*/)?.[0] || ''
  const tail = raw.match(/\s*$/)?.[0] || ''
  const core = raw.trim()
  if (!core) return raw
  const hit = DICT[core]
  return hit ? lead + hit + tail : raw
}

function shouldSkip(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA' || tag === 'CODE' || tag === 'PRE') return true
  return !!(el as HTMLElement).closest && !!(el as HTMLElement).closest('[data-no-i18n]')
}

function applyToTree(root: Node): void {
  if (!root) return
  if (root.nodeType === Node.TEXT_NODE) {
    const parent = root.parentElement
    if (shouldSkip(parent)) return
    const node = root as Text
    if (!originals.has(node)) originals.set(node, node.nodeValue || '')
    const orig = originals.get(node) || ''
    const next = translateText(orig)
    if (node.nodeValue !== next) { node.nodeValue = next; touched.add(node) }
    return
  }
  if (root.nodeType === Node.ELEMENT_NODE) {
    const el = root as Element
    if (shouldSkip(el)) return
    if (el.hasAttribute('placeholder') || el.hasAttribute('aria-label') || el.hasAttribute('title')) {
      let m = attrOriginals.get(el)
      if (!m) { m = new Map(); attrOriginals.set(el, m) }
      for (const attr of ['placeholder', 'aria-label', 'title']) {
        const val = el.getAttribute(attr)
        if (val == null) continue
        if (!m.has(attr)) m.set(attr, val)
        const orig = m.get(attr) || ''
        const next = translateText(orig)
        if (val !== next) el.setAttribute(attr, next)
      }
    }
  }
  const kids = root.childNodes
  if (kids && kids.length) {
    for (let i = 0; i < kids.length; i++) applyToTree(kids[i])
  }
}

function restoreAll(): void {
  for (const node of touched) {
    const orig = originals.get(node)
    if (orig !== undefined && node.parentNode) {
      try { (node as Text).nodeValue = orig } catch { /* ignore */ }
    }
  }
  touched.clear()
  // 属性还原：遍历当前文档内带原值的元素较繁琐，重新走一遍 DOM 用 attrOriginals 还原
  document.querySelectorAll('*').forEach((el) => {
    const m = attrOriginals.get(el)
    if (!m) return
    for (const [attr, orig] of m.entries()) {
      if (el.getAttribute(attr) !== orig) el.setAttribute(attr, orig)
    }
  })
}

function scheduleApply(): void {
  if (scheduled) return
  scheduled = true
  requestAnimationFrame(() => {
    scheduled = false
    if (observer) observer.disconnect()
    try { applyToTree(document.body) } finally {
      if (observer) observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    }
  })
}

export function applyLanguage(lang: string): void {
  const next: Lang = lang === 'en' ? 'en' : 'zh'
  const prev = currentLang.value
  if (next === prev && observer) { scheduleApply(); return }
  if (next === 'zh' && prev === 'en') restoreAll()
  currentLang.value = next
  try { document.documentElement.setAttribute('lang', next === 'en' ? 'en' : 'zh-CN') } catch { /* ignore */ }
  if (!observer && typeof MutationObserver !== 'undefined' && document.body) {
    observer = new MutationObserver(() => { if (currentLang.value === 'en') scheduleApply() })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  }
  if (next === 'en') scheduleApply()
}

export function t(zh: string): string {
  return currentLang.value === 'en' ? (DICT[zh] || zh) : zh
}