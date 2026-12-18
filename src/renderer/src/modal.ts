import { S, switchTab } from './state'

/**
 * 全局弹层交互与快捷键管理（覆盖所有历史遗留的 .sr-sheet-mask / .ctx-mask）：
 * 1. Esc 关闭最上层弹层（触发遮罩自身的 @click 关闭逻辑，无需逐个视图改模板）；
 * 2. 弹层打开时补 role="dialog" / aria-modal="true" / aria-label，并把焦点移入；
 * 3. Tab / Shift+Tab 在弹层内循环（焦点陷阱），关闭后焦点回到打开前的元素；
 * 4. 全局快捷键：⌘F / ⌘K 打开全局搜索，⌘, 进设置，⌘1-4 切底部 Tab。
 */
const MASK_SELECTOR = '.sr-sheet-mask, .ctx-mask'
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

let activeMask: HTMLElement | null = null
let lastFocused: HTMLElement | null = null
let observer: MutationObserver | null = null
let installed = false

function isVisible(el: HTMLElement | null): boolean {
  return !!el && el.isConnected && el.getClientRects().length > 0
}

function topMask(): HTMLElement | null {
  const masks = Array.from(document.querySelectorAll<HTMLElement>(MASK_SELECTOR)).filter((el) => isVisible(el))
  return masks.length ? masks[masks.length - 1] : null
}

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => isVisible(el))
}

function sheetOf(mask: HTMLElement): HTMLElement {
  return mask.querySelector<HTMLElement>('.sr-sheet, [role="alertdialog"], [role="dialog"]') || mask
}

function decorate(mask: HTMLElement): void {
  const sheet = sheetOf(mask)
  if (sheet === mask) return
  if (!sheet.hasAttribute('role')) sheet.setAttribute('role', 'dialog')
  if (!sheet.hasAttribute('aria-modal')) sheet.setAttribute('aria-modal', 'true')
  if (!sheet.hasAttribute('aria-label') && !sheet.hasAttribute('aria-labelledby')) {
    const title = sheet.querySelector('.sr-sheet-title')?.textContent?.trim()
    if (title) sheet.setAttribute('aria-label', title)
  }
  if (!sheet.hasAttribute('tabindex')) sheet.setAttribute('tabindex', '-1')
}

function focusFirst(mask: HTMLElement): void {
  const sheet = sheetOf(mask)
  const list = focusables(sheet)
  // 优先聚焦文本输入框，其次第一个可交互控件，最后聚焦弹层容器本身
  const target = list.find((el) => el.matches('input, textarea, select')) || list[0] || sheet
  try { target.focus({ preventScroll: true }) } catch { /* 元素可能刚被卸载 */ }
}

function sync(): void {
  const mask = topMask()
  if (mask === activeMask) {
    if (mask) decorate(mask)
    return
  }
  if (mask) {
    if (!activeMask) {
      const ae = document.activeElement as HTMLElement | null
      if (ae && ae !== document.body && !(ae.closest && ae.closest(MASK_SELECTOR))) lastFocused = ae
    }
    activeMask = mask
    decorate(mask)
    requestAnimationFrame(() => {
      if (activeMask === mask && isVisible(mask)) focusFirst(mask)
    })
  } else {
    activeMask = null
    const back = lastFocused
    lastFocused = null
    if (back && back.isConnected) {
      requestAnimationFrame(() => { try { back.focus({ preventScroll: true }) } catch { /* ignore */ } })
    }
  }
}

function closeTop(): boolean {
  const mask = topMask()
  if (!mask) return false
  // 等价于用户点遮罩：触发遮罩上的 @click 关闭处理（ConfirmSheet 会 emit cancel）
  mask.click()
  return true
}

function trapTab(e: KeyboardEvent, mask: HTMLElement): void {
  const sheet = sheetOf(mask)
  const list = focusables(sheet)
  if (!list.length) {
    e.preventDefault()
    try { sheet.focus({ preventScroll: true }) } catch { /* ignore */ }
    return
  }
  const first = list[0]
  const last = list[list.length - 1]
  const current = document.activeElement as HTMLElement | null
  if (e.shiftKey) {
    if (!current || current === first || !sheet.contains(current)) {
      e.preventDefault()
      try { last.focus() } catch { /* ignore */ }
    }
  } else if (!current || current === last || !sheet.contains(current)) {
    e.preventDefault()
    try { first.focus() } catch { /* ignore */ }
  }
}

function onKeydown(e: KeyboardEvent): void {
  const mask = topMask()
  if (e.key === 'Escape') {
    if (mask) {
      e.preventDefault()
      e.stopPropagation()
      closeTop()
    }
    return
  }
  if (e.key === 'Tab' && mask) {
    trapTab(e, mask)
    return
  }
  const mod = e.metaKey || e.ctrlKey
  if (!mod || e.altKey) return
  const key = e.key.toLowerCase()
  if (key === 'f' || key === 'k') {
    e.preventDefault()
    S.searchOpen = true
    return
  }
  if (key === ',') {
    e.preventDefault()
    switchTab('settings')
    return
  }
  if (key === '1' || key === '2' || key === '3' || key === '4') {
    e.preventDefault()
    switchTab(['home', 'config', 'data', 'settings'][Number(key) - 1])
  }
}

export function installUiLifecycle(): () => void {
  if (installed) return () => {}
  installed = true
  window.addEventListener('keydown', onKeydown, true)
  observer = new MutationObserver(() => sync())
  observer.observe(document.body, { childList: true, subtree: true, attributes: false })
  document.addEventListener('click', () => { setTimeout(sync, 0) }, true)
  return () => {
    installed = false
    window.removeEventListener('keydown', onKeydown, true)
    if (observer) { observer.disconnect(); observer = null }
    activeMask = null
    lastFocused = null
  }
}

/** 供测试与调试：当前是否有弹层打开 */
export function hasOpenModal(): boolean {
  return !!activeMask
}