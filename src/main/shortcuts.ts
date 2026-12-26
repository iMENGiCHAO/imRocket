/**
 * 全局快捷键纯逻辑模块（v0.7.0）。
 *
 * 本模块不 import electron：快捷键注册表（globalShortcut）由调用方注入，
 * 便于离线单测跑逻辑，也便于在其他平台复用同一套加速键规则。
 *  - 加速键校验 / 规范化：别名归一、修饰键固定顺序、主键白名单；
 *  - 设置归一化：非法清空、冲突先到先得、缺省回退默认值；
 *  - 冲突查询、macOS 符号描述；
 *  - applyShortcuts：注册表注入式注册，失败 / 异常全部兜底不崩溃。
 */

/** 可绑定的全局快捷键动作 */
export type ShortcutAction =
  | 'showWindow'
  | 'toggleConnection'
  | 'toggleSysProxy'
  | 'toggleMode'
  | 'runLeakDrill'

/** 动作顺序：与设置面板、默认值、冲突判定顺序保持一致 */
export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  'showWindow',
  'toggleConnection',
  'toggleSysProxy',
  'toggleMode',
  'runLeakDrill'
]

/** 动作中文文案（错误提示 / 冲突提示前缀统一从这里取） */
export const SHORTCUT_LABELS: Record<ShortcutAction, string> = {
  showWindow: '显示主窗口',
  toggleConnection: '连接或断开',
  toggleSysProxy: '开关系统代理',
  toggleMode: '切换规则与全局',
  runLeakDrill: '立即泄漏演练'
}

/** 快捷键设置（持久化到 Settings，缺省值见 DEFAULT_SHORTCUTS） */
export interface ShortcutSettings {
  enable: boolean
  showWindow: string
  toggleConnection: string
  toggleSysProxy: string
  toggleMode: string
  runLeakDrill: string
}

/** 默认快捷键：默认关闭，开启后逐项可改 */
export const DEFAULT_SHORTCUTS: ShortcutSettings = {
  enable: false,
  showWindow: 'Option+Command+R',
  toggleConnection: 'Option+Command+C',
  toggleSysProxy: 'Option+Command+P',
  toggleMode: 'Option+Command+M',
  runLeakDrill: 'Option+Command+L'
}

/** 修饰键规范化后的固定输出顺序 */
const MODIFIER_ORDER = ['Command', 'CommandOrControl', 'Control', 'Option', 'Shift'] as const

/** 修饰键别名（小写归一）：Cmd/Super/Meta → Command，Ctrl → Control，Alt → Option */
const MODIFIER_ALIASES: Record<string, string> = {
  cmd: 'Command',
  command: 'Command',
  super: 'Command',
  meta: 'Command',
  ctrl: 'Control',
  control: 'Control',
  alt: 'Option',
  option: 'Option',
  commandorcontrol: 'CommandOrControl',
  shift: 'Shift'
}

/** 主键白名单命名键（大小写不敏感，输出取规范拼写） */
const NAMED_KEYS = [
  'Space', 'Tab', 'Enter', 'Escape', 'Backspace', 'Delete',
  'Left', 'Right', 'Up', 'Down',
  'Plus', 'Comma', 'Period', 'Slash', 'Backslash', 'Semicolon',
  'Quote', 'BracketLeft', 'BracketRight', 'Minus', 'Equal', 'Backquote'
]
const NAMED_KEY_MAP: Record<string, string> = Object.fromEntries(
  NAMED_KEYS.map((k) => [k.toLowerCase(), k])
)

/** 加速键规范化结果上限（字符数） */
const MAX_ACCEL_LENGTH = 64

/** 主键归一化：识别不了返回 null */
function normalizeMainKey(token: string): string | null {
  const t = token.trim()
  if (/^[A-Za-z]$/.test(t)) return t.toUpperCase()
  if (/^[0-9]$/.test(t)) return t
  const fMatch = /^F([1-9]|1[0-9]|2[0-4])$/i.exec(t)
  if (fMatch) return 'F' + Number(fMatch[1])
  const named = NAMED_KEY_MAP[t.toLowerCase()]
  return named || null
}

/**
 * 校验并规范化一个加速键。
 * 空串表示不绑定（合法）；非法返回纯中文错误。
 */
export function validateAccelerator(input: string): { ok: boolean; value: string; error?: string } {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (raw === '') return { ok: true, value: '' }

  const modifiers: string[] = []
  const mains: string[] = []
  const unknown: string[] = []

  for (const seg of raw.split('+')) {
    const token = seg.trim()
    if (token === '') { unknown.push('+'); continue }
    const modCanon = MODIFIER_ALIASES[token.toLowerCase()]
    if (modCanon) { modifiers.push(modCanon); continue }
    const main = normalizeMainKey(token)
    if (main) { mains.push(main); continue }
    unknown.push(token)
  }

  if (unknown.length > 0) return { ok: false, value: '', error: `未知按键：${unknown.join('、')}` }
  if (mains.length === 0) return { ok: false, value: '', error: '缺少主键（修饰键需搭配一个可识别按键）' }
  if (mains.length > 1) return { ok: false, value: '', error: `存在多个主键：${mains.join('、')}` }
  if (modifiers.length === 0) return { ok: false, value: '', error: '缺少修饰键（需组合 Command/Control/Option/Shift 之一）' }

  const orderIndex = new Map<string, number>(MODIFIER_ORDER.map((m, i) => [m, i]))
  const dedupMods = Array.from(new Set(modifiers)).sort(
    (a, b) => (orderIndex.get(a) ?? 99) - (orderIndex.get(b) ?? 99)
  )
  const value = [...dedupMods, mains[0]].join('+')
  if (value.length > MAX_ACCEL_LENGTH) return { ok: false, value: '', error: `加速键过长（最多 ${MAX_ACCEL_LENGTH} 字符）` }
  return { ok: true, value }
}

/**
 * 归一化外部传入的快捷键设置。
 * - enable 仅布尔 true 生效，其余一律 false；
 * - 非法加速键清空并记入 errors（带动作名前缀）；
 * - 非空加速键重复按 SHORTCUT_ACTIONS 顺序先到先得，后者清空并记冲突；
 * - 缺省字段回退 DEFAULT_SHORTCUTS；返回新对象，不修改输入。
 */
export function normalizeShortcutSettings(input: any): {
  settings: ShortcutSettings
  errors: string[]
  cleared: string[]
} {
  const src = input && typeof input === 'object' ? input : {}
  const settings: ShortcutSettings = {
    enable: src.enable === true,
    showWindow: DEFAULT_SHORTCUTS.showWindow,
    toggleConnection: DEFAULT_SHORTCUTS.toggleConnection,
    toggleSysProxy: DEFAULT_SHORTCUTS.toggleSysProxy,
    toggleMode: DEFAULT_SHORTCUTS.toggleMode,
    runLeakDrill: DEFAULT_SHORTCUTS.runLeakDrill
  }
  const errors: string[] = []
  const cleared: string[] = []
  const taken = new Map<string, ShortcutAction>()

  for (const action of SHORTCUT_ACTIONS) {
    const raw = src[action]
    if (raw === undefined || raw === null) {
      taken.set(DEFAULT_SHORTCUTS[action], action)
      continue
    }
    const label = SHORTCUT_LABELS[action]
    const rawStr = typeof raw === 'string' ? raw : ''
    const v = validateAccelerator(rawStr)
    if (!v.ok) {
      settings[action] = ''
      cleared.push(label)
      errors.push(`${label}：${v.error}`)
      continue
    }
    if (v.value === '') {
      settings[action] = ''
      continue
    }
    const dup = taken.get(v.value)
    if (dup) {
      settings[action] = ''
      cleared.push(label)
      errors.push(`快捷键冲突：${label} 与「${SHORTCUT_LABELS[dup]}」已占用 ${v.value}`)
      continue
    }
    taken.set(v.value, action)
    settings[action] = v.value
  }

  return { settings, errors, cleared }
}

/** 查询设置中重复绑定同一加速键的动作组（仅返回冲突组，按首次出现顺序） */
export function findShortcutConflicts(settings: ShortcutSettings): Array<{ accelerator: string; actions: ShortcutAction[] }> {
  const byAccel = new Map<string, ShortcutAction[]>()
  for (const action of SHORTCUT_ACTIONS) {
    const accel = settings[action]
    if (!accel) continue
    const list = byAccel.get(accel) || []
    list.push(action)
    byAccel.set(accel, list)
  }
  const out: Array<{ accelerator: string; actions: ShortcutAction[] }> = []
  for (const [accelerator, actions] of byAccel) {
    if (actions.length > 1) out.push({ accelerator, actions })
  }
  return out
}

/** 修饰键 → macOS 符号 */
const MODIFIER_SYMBOLS: Record<string, string> = {
  Command: '⌘',
  Option: '⌥',
  Control: '⌃',
  Shift: '⇧',
  CommandOrControl: '⌘/⌃'
}

/**
 * 规范加速键 → macOS 符号串，如 Option+Command+R → ⌥⌘R。
 * 修饰键符号顺序按输入顺序保留；无法识别时原样返回。
 */
export function describeShortcut(accel: string): string {
  if (typeof accel !== 'string' || accel.trim() === '') return accel
  const v = validateAccelerator(accel)
  if (!v.ok) return accel
  if (v.value === '') return ''
  const tokens = accel.trim().split('+').map((s) => s.trim()).filter(Boolean)
  const main = v.value.split('+').pop() as string
  const symbols = tokens.slice(0, -1).map((p) => {
    const modCanon = MODIFIER_ALIASES[p.toLowerCase()]
    return MODIFIER_SYMBOLS[modCanon] || p
  })
  return symbols.join('') + main
}

/** applyShortcuts 注册结果 */
export interface ApplyShortcutsResult {
  enabled: boolean
  registered: Array<{ action: ShortcutAction; accelerator: string; ok: boolean }>
}

/**
 * 注入注册表并完成注册。
 * - 先 unregisterAll() 清掉旧绑定（异常兜底）；
 * - enable=false 时只清理，不注册；
 * - 每个动作包一层 try/catch，动作执行异常交给 log，不影响其他快捷键；
 * - register 返回 false 或抛错记为失败并 log 中文提示。
 */
export function applyShortcuts(opts: {
  settings: ShortcutSettings
  actions: Record<ShortcutAction, () => void>
  register: (accelerator: string, cb: () => void) => boolean
  unregisterAll: () => void
  log?: (msg: string) => void
}): ApplyShortcutsResult {
  const { settings, actions, register, unregisterAll, log } = opts
  const registered: ApplyShortcutsResult['registered'] = []

  try { unregisterAll() } catch (e) {
    log?.('快捷键清理异常：' + String((e as { message?: string })?.message || e))
  }

  if (!settings.enable) return { enabled: false, registered }

  for (const action of SHORTCUT_ACTIONS) {
    const accel = settings[action]
    if (!accel) continue
    const cb = () => {
      try {
        actions[action]()
      } catch (e) {
        log?.(`${SHORTCUT_LABELS[action]} 执行失败：` + String((e as { message?: string })?.message || e))
      }
    }
    let ok = false
    try {
      ok = !!register(accel, cb)
    } catch {
      ok = false
    }
    if (!ok) log?.('快捷键注册失败（可能被占用）：' + accel)
    registered.push({ action, accelerator: accel, ok })
  }

  return { enabled: true, registered }
}
