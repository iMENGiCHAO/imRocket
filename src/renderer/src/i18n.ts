import { ref } from 'vue'

export type Lang = 'zh' | 'en'
export const currentLang = ref<Lang>('zh')

/**
 * 界面翻译层（中文原文 → 英文）：
 * 1. 精确词条：静态标签、按钮、placeholder / aria-label / title；
 * 2. 模式规则：带数字/名称的动态文案（节点数、流量用量、规则命中、日志统计等）；
 * 3. 短语替换：脚本拼接出来的 toast / 状态句（保留数字与名称）；
 * 4. 动态节点同步：Vue 更新文本后自动重新翻译；切回中文时恢复原文。
 * 用户数据容器可加 data-no-i18n 避免被翻译。
 */
// 英文词典按需分包：中文界面首屏不加载约 100KB 词典，切到英文时才动态 import
let DICT: Record<string, string> = {}
let dictLoaded = false
let dictPromise: Promise<void> | null = null
export function loadEnglishDict(): Promise<void> {
  if (dictLoaded) return Promise.resolve()
  if (!dictPromise) {
    dictPromise = import('./i18n-dict').then((m) => {
      DICT = m.EN_DICT
      PHRASES = buildPhrases()
      dictLoaded = true
    }).catch(() => { dictPromise = null })
  }
  return dictPromise
}

const RULES: Array<[RegExp, string]> = [
  [/^(\d+)\s*条$/, '$1 items'],
  [/^(\d+)\s*个$/, '$1'],
  // v0.7.0 泄漏演练评分：「84 分」「84 分 · 10:00」
  [/^(.+) 分$/, '$1 pts'],
  [/^(.+) 分 · (.+)$/, '$1 pts · $2'],
  [/^第 (\d+) 条 \/ 共 (\d+) 条$/, '#$1 of $2'],
  [/^(\d+) 个节点 · 当前 (.+)$/, '$1 nodes · Current $2'],
  [/^(.+) · (\d+) 个节点 · 当前 (.+)$/, '$1 · $2 nodes · Current $3'],
  [/^DNS 查询（(.+)）$/, 'DNS query ($1)'],
  [/^DNS 解析 (.+)$/, 'DNS resolve $1'],
  [/^URL 重写 \((.+)\)$/, 'URL Rewrites ($1)'],
  [/^头部重写 \((.+)\)$/, 'Header Rewrites ($1)'],
  [/^正文重写 \((.+)\)$/, 'Body Rewrites ($1)'],
  [/^本地映射 \((.+)\)$/, 'Local Map ($1)'],
  [/^规则 \((.+)\)$/, 'Rules ($1)'],
  [/^规则集 \((.+)\)$/, 'Rule Sets ($1)'],
  [/^脚本 \((.+)\)$/, 'Scripts ($1)'],
  [/^模块 \((.+)\)$/, 'Modules ($1)'],
  [/^解密记录 \((.+)\)$/, 'Decrypt Records ($1)'],
  [/^最近 (\d+) 次，本地保存$/, 'Latest $1 saved locally'],
  [/^重放结果（(.+)）$/, 'Replay result ($1)'],
  [/^进程排行 \((.+)\)$/, 'Process ranking ($1)'],
  [/^PID (.+) · 1 秒 ↓ (.+) ↑ (.+)$/, 'PID $1 · 1s ↓ $2 ↑ $3'],
  [/^实时连接（(.+)）$/, 'Live Connections ($1)'],
  [/^历史记录（(.+)）$/, 'History ($1)'],
  [/^场景列表（(.+)）$/, 'Scenes ($1)'],
  [/^策略组（(.+)）$/, 'Policy Groups ($1)'],
  [/^分类（已折叠 (.+) 个）$/, 'Categories ($1 collapsed)'],
  [/^包含已选节点（(.+)）$/, 'Includes selected nodes ($1)'],
  [/^启用所选 \((.+)\)$/, 'Enable Selected ($1)'],
  [/^已选 (.+) 个$/, '$1 selected'],
  [/^我的订阅（(.+)）$/, 'My Subscriptions ($1)'],
  [/^已隐藏分组（(.+)）$/, 'Hidden Groups ($1)'],
  [/^上一版本 (.+) · 安装更新前已自动备份$/, 'Previous version $1 · Backed up before update'],
  [/^仅显示前 (\d+) 条$/, 'Showing first $1 items'],
  [/^…还有 (\d+) 条$/, '…and $1 more'],
  [/^显示更多（还有 (\d+) 个）$/, 'Show more ($1 remaining)'],
  [/^(\d+) 条规则生效中 · 支持搜索、改策略、规则集$/, '$1 rules active · Search, policy replace, rule sets'],
  [/^将新增 条规则（识别 (\d+) 条）$/, 'Will add site rules ($1 detected)'],
  [/^当前 (\d+) 条活动连接$/, '$1 active connections'],
  [/^当前显示 (\d+) \/ (\d+) 个$/, 'Showing $1 / $2'],
  [/^混合端口 (\d+)$/, 'Mixed port $1'],
  [/^配置预览（(\d+) 行）$/, 'Config preview ($1 lines)'],
  [/^间隔 (.+)s · 公差 (.+)ms · 超时 (.+)s$/, 'Interval $1s · Tolerance $2ms · Timeout $3s'],
  [/^，忽略 (\d+) 项无效内容$/, ' ($1 invalid items ignored)'],
  [/^· 跳过 (\d+) 条需内核判定的规则$/, '· $1 rules skipped (handled by core)'],
  [/^发现新内核 (.+)$/, 'New core available $1'],
  [/^发现新版本 (.+)$/, 'New version available $1'],
  [/^命中 (\d+)$/, 'Hits $1'],
  [/^请求详情 #(.+)$/, 'Request details #$1'],
  [/^路径：(.+)$/, 'Path: $1'],
  [/^进程：(.+)$/, 'Process: $1'],
  [/^过滤节点 · (.+)$/, 'Filter nodes · $1'],
  [/^配置预览 · (.+)$/, 'Config preview · $1'],
  [/^二维码 · (.+)$/, 'QR code · $1'],
  [/^分享 (.+)$/, 'Share $1'],
  [/^代理通过 · (.+)$/, 'Via Proxy · $1'],
  [/^扫码结果 · (.+)$/, 'Scan result · $1'],
  [/^筛选：(.+)$/, 'Filter: $1'],
  [/^当前：(.+)$/, 'Current: $1'],
  [/^mihomo (.+) · macOS 桌面代理客户端$/, 'mihomo $1 · macOS desktop proxy client'],
  [/^mihomo (.+) · 独立升级$/, 'mihomo $1 · self-updated'],
  [/^iMrocket (.+)$/, 'iMrocket $1'],
  [/^127\.0\.0\.1:(\d+) · 自动模式随应用启动接管、退出还原$/, '127.0.0.1:$1 · Auto takeover on launch, restore on quit'],
  [/^当前由iMrocket TUN 接管系统网络（(.+)，网关 (.+)）$/, 'TUN is taking over system network ($1, gateway $2)'],
  [/^已选中 (\d+) 个节点$/, '$1 nodes selected'],
  [/^选中 (\d+) 个节点$/, '$1 nodes selected'],
  [/^更新完成：成功 (\d+) 个，失败 (\d+) 个$/, 'Update complete: $1 succeeded, $2 failed'],
  [/^更新完成：成功 (\d+) 个$/, 'Update complete: $1 succeeded'],
  [/^已切换节点：(.+)$/, 'Switched node: $1'],
  [/^每 (\d+) 分钟自动更新$/, 'Auto-update every $1 min'],
  [/^每 (\d+) 小时自动更新$/, 'Auto-update every $1 h'],
  [/^每 (\d+) 天自动更新$/, 'Auto-update every $1 d'],
  [/^每 (\d+) 秒自动更新$/, 'Auto-update every $1 s'],
  [/^(\d+) 小时更新$/, 'Updates every $1 h'],
  [/^(\d+) 分钟更新$/, 'Updates every $1 min'],
  [/^剩余 (\d+) 天 (.+)$/, '$1 days left ($2)'],
  [/^剩余 (\d+) 天$/, '$1 days left'],
  [/^剩余 (\d+) 小时 (.+)$/, '$1 h left ($2)'],
  [/^剩余 (\d+) 小时$/, '$1 h left'],
  [/^剩余 (\d+) 分钟$/, '$1 min left'],
  [/^状态检测失败：(.+)$/, 'Status check failed: $1'],
  [/^已用 (.+) \/ (.+)（剩余 (.+)）$/, 'Used $1 / $2 ($3 left)'],
  [/^已用 (.+)（剩余 (.+)）$/, 'Used $1 ($2 left)'],
  [/^已用 (.+)$/, 'Used $1'],
  [/^已过期 (.+)$/, 'Expired $1'],
  [/^到期 (.+)$/, 'Expires $1'],
  [/^(.+) · 命中走 (.+) · 每 (.+)更新$/, '$1 · via $2 · updates every $3'],
  [/^(.+) · 来源：(.+)$/, '$1 · Source: $2'],
  [/^(.+) · (\d+) 行$/, '$1 · $2 lines'],
  [/^(.+) · (.+) 条$/, '$1 · $2 items'],
  [/^(.+) · 命中走 (.+)$/, '$1 · via $2'],
  [/^将新增 (\d+) 条规则（识别 (\d+) 条）$/, 'Will add $1 rules ($2 detected)'],
  [/^(.+) 可用$/, '$1 available'],
  [/^选中 (.+)$/, 'Selected $1'],
  [/^更新于 (.+)$/, 'Updated $1'],
  [/^显示 (.+) \/ (.+)$/, 'Showing $1 / $2'],
  [/^当前由iMrocket TUN 接管系统网络（(.+)）$/, 'TUN is taking over system network ($1)'],
  [/^当前由iMrocket TUN 接管系统网络$/, 'TUN is taking over system network'],
  [/^出口路由：(.+)$/, 'Exit route: $1'],
  [/^另有 (\d+) 个订阅$/, '$1 more subscriptions'],
  [/^(.+) · (.+):(\d+)，iMrocket暂未接管。点击右侧按钮可立即切换，退出时自动恢复原设置。$/, '$1 · $2:$3, iMrocket has not taken over yet. Tap the button on the right to switch now; original settings restore on exit.'],
  [/^系统代理被 (.+) 占用$/, 'System proxy is occupied by $1'],
  [/^已运行 (.+) 小时 · 采样 (.+) 次 · 内存 (.+) MB（均值 (.+) MB）· 句柄 (.+) · 崩溃 (.+) 次$/, 'Running $1 h · $2 samples · RSS $3 MB (avg $4 MB) · handles $5 · crashes $6'],
  [/^运行中（PID (.+)）$/, 'Running (PID $1)'],
  [/^已触发 (.+) 次 · (.+)$/, '$1 triggers · $2'],
  [/^事件驱动 · 路由变化时立即触发，每 (.+) 秒兜底复核；仅场景模式且存在场景时运行$/, 'Event-driven: triggers immediately on route changes, reconciles every $1 s as fallback; runs only in Scene mode with scenes'],
  [/^已设置 (\d+) 项附加请求头$/, '$1 custom headers set'],
  [/^(.+) · 最大连接 (\d+) · 最小流 (\d+)$/, '$1 · max connections $2 · min streams $3'],
  // 流量账本 / 规则体检 2.0
  [/^(.+) 天$/, '$1 days'],
  [/^(.+) 条连接 · 最近 (.+)$/, '$1 connections · latest $2'],
  [/^活跃 (.+) 天 · 峰值 (.+)$/, 'Active $1 days · peak $2'],
  [/^连接明细（(.+?)\s*条）$/, 'Connections ($1 items)'],
  [/^连接明细（(.+)）$/, 'Connections ($1)'],
  [/^当前筛选：(.+) 条 · ↓ (.+) \/ ↑ (.+)$/, 'Current filter: $1 items · ↓ $2 / ↑ $3'],
  [/^已清理 (\d+) 条自定义规则（快照 (.+)）；仅删除「自定义规则」里的匹配项，内置\/场景\/规则集不受影响$/, 'Removed $1 custom rules (snapshot $2); only matches in “Custom Rules” are deleted; built-in/scenes/rule sets are untouched'],
  [/^顺序可疑（(.+)）$/, 'Suspicious order ($1)'],
  [/^可合并（(.+)）$/, 'Merge candidates ($1)'],
  [/^可删 · 0 命中（(.+)）$/, 'Deletable · 0 hits ($1)'],
  // 规则推荐（流量账本驱动）——流量账本驱动的候选规则建议
  [/^规则推荐（流量账本驱动 · (\d+)）$/, 'Rule suggestions (flow-ledger driven · $1)'],
]

let PHRASES: Array<[string, string]> = []
function buildPhrases(): Array<[string, string]> {
  return Object.entries(DICT)
    .filter(([k, v]) => k.length >= 2 && k.length <= 40 && v !== k && !/^[\s\p{P}]+$/u.test(k))
    .sort((a, b) => b[0].length - a[0].length)
}

function cleanup(s: string): string {
  return s
    .replace(/（/g, ' (').replace(/）/g, ')')
    .replace(/：/g, ': ').replace(/，/g, ', ').replace(/。/g, '. ')
    .replace(/「/g, '“').replace(/」/g, '”').replace(/；/g, '; ').replace(/、/g, ', ')
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(').replace(/\s+\)/g, ')')
    .replace(/\s+([,.:;!?])/g, '$1')
    .replace(/,([^\s])/g, ', $1').replace(/:([^\s/])/g, ': $1')
    .replace(/\s+([’”])/g, '$1').replace(/([“‘])\s+/g, '$1')
    .trim()
}

const cache = new Map<string, string>()

function translateCore(core: string): string {
  const hitExact = DICT[core]
  if (hitExact !== undefined) return hitExact
  const cached = cache.get(core)
  if (cached !== undefined) return cached
  let out: string | null = null
  for (const [re, rep] of RULES) {
    if (re.test(core)) { out = core.replace(re, rep); break }
  }
  if (out == null) {
    out = core
    for (const [k, v] of PHRASES) {
      if (out.includes(k)) out = out.split(k).join(v)
    }
    // 量词与常见残片兜底（仅当仍有中文时执行）
    if (/[\u4e00-\u9fff]/.test(out)) {
      out = out
        .replace(/每\s*/g, 'every ')
        .replace(/第\s*/g, '#')
        .replace(/(\d+)\s*个\s*节点/g, '$1 nodes')
        .replace(/(\d+)\s*条\s*规则/g, '$1 rules')
        .replace(/(\d+)\s*条/g, '$1 items')
        .replace(/(\d+)\s*个/g, '$1')
        .replace(/共\s*/g, '/ ')
    }
  }
  const res = cleanup(out)
  if (cache.size < 4000) cache.set(core, res)
  return res
}

/** 导出给测试与脚本：把一段中文界面文案翻译成当前语言 */
export function translate(raw: string): string {
  if (currentLang.value !== 'en') return raw
  return translateText(raw)
}

function translateText(raw: string): string {
  if (currentLang.value !== 'en') return raw
  const lead = raw.match(/^\s*/)?.[0] || ''
  const tail = raw.match(/\s*$/)?.[0] || ''
  const core = raw.trim()
  if (!core || !/[\u4e00-\u9fff]/.test(core)) return raw
  const hit = translateCore(core)
  return hit ? lead + hit + tail : raw
}

interface Rec { orig: string; last: string }
const originals = new WeakMap<Node, Rec>()
const touched = new Set<Node>()
const attrOriginals = new WeakMap<Element, Map<string, Rec>>()
let observer: MutationObserver | null = null
let scheduled = false

function skipContent(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA' || tag === 'CODE' || tag === 'PRE') return true
  return !!(el as HTMLElement).closest && !!(el as HTMLElement).closest('[data-no-i18n]')
}
function skipAttrs(el: Element | null): boolean {
  if (!el) return false
  return !!(el as HTMLElement).closest && !!(el as HTMLElement).closest('[data-no-i18n]')
}

function applyText(node: Node): void {
  const parent = node.parentElement
  if (skipContent(parent)) return
  const text = node as Text
  const cur = text.nodeValue || ''
  let rec = originals.get(node)
  if (!rec) { rec = { orig: cur, last: cur }; originals.set(node, rec) }
  else if (cur !== rec.last) { rec.orig = cur }
  const next = translateText(rec.orig)
  rec.last = next
  if (cur !== next) text.nodeValue = next
  if (next !== rec.orig) touched.add(node)
  else touched.delete(node)
}

function applyAttrs(el: Element): void {
  if (skipAttrs(el)) return
  if (!el.hasAttribute('placeholder') && !el.hasAttribute('aria-label') && !el.hasAttribute('title')) return
  let m = attrOriginals.get(el)
  if (!m) { m = new Map(); attrOriginals.set(el, m) }
  for (const attr of ['placeholder', 'aria-label', 'title']) {
    const val = el.getAttribute(attr)
    if (val == null) continue
    let rec = m.get(attr)
    if (!rec) { rec = { orig: val, last: val }; m.set(attr, rec) }
    else if (val !== rec.last) { rec.orig = val }
    const next = translateText(rec.orig)
    rec.last = next
    if (val !== next) el.setAttribute(attr, next)
  }
}

function applyToTree(root: Node): void {
  if (!root) return
  if (root.nodeType === Node.TEXT_NODE) { applyText(root); return }
  if (root.nodeType === Node.ELEMENT_NODE) { applyAttrs(root as Element) }
  const kids = root.childNodes
  if (kids && kids.length) {
    for (let i = 0; i < kids.length; i++) applyToTree(kids[i])
  }
}

function restoreAll(): void {
  for (const node of touched) {
    const rec = originals.get(node)
    if (rec && node.parentNode) {
      try { (node as Text).nodeValue = rec.orig; rec.last = rec.orig } catch { /* ignore */ }
    }
  }
  touched.clear()
  document.querySelectorAll('*').forEach((el) => {
    const m = attrOriginals.get(el)
    if (!m) return
    for (const [attr, rec] of m.entries()) {
      if (el.getAttribute(attr) !== rec.orig) el.setAttribute(attr, rec.orig)
      rec.last = rec.orig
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

let langSeq = 0
export async function applyLanguage(lang: string): Promise<void> {
  const next: Lang = lang === 'en' ? 'en' : 'zh'
  const seq = ++langSeq
  if (next === currentLang.value) {
    if (next === 'zh') {
      try { document.documentElement.setAttribute('lang', 'zh-CN') } catch { /* ignore */ }
      return
    }
    scheduleApply()
    return
  }
  if (next === 'en') {
    // 词典加载完成前保持中文状态，避免出现半截英文；期间若再次切换则放弃本次
    await loadEnglishDict()
    if (seq !== langSeq) return
  }
  const prev = currentLang.value
  if (next === 'zh' && prev === 'en') restoreAll()
  currentLang.value = next
  try { document.documentElement.setAttribute('lang', next === 'en' ? 'en' : 'zh-CN') } catch { /* ignore */ }
  if (next === 'en') {
    if (!observer && typeof MutationObserver !== 'undefined' && document.body) {
      // 仅英文模式才挂 DOM 观察器；中文模式零观察开销
      observer = new MutationObserver(() => { if (currentLang.value === 'en') scheduleApply() })
      observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    }
    scheduleApply()
  } else {
    if (observer) { observer.disconnect(); observer = null }
    if (prev === 'en') restoreAll()
  }
}

export function t(zh: string): string {
  return currentLang.value === 'en' ? (DICT[zh] || zh) : zh
}
