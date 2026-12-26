import { ref } from 'vue'

/**
 * iOS / Instagram 式下拉刷新（桌面触控板与鼠标拖拽均可触发）。
 * 仅在滚动容器 scrollTop === 0 且向下拉超过阈值时触发；松手前显示进度指示，完成后回弹。
 * 手势用 pointer 事件实现，不影响既有滚动与点击（仅当真正向下拉动后才进入 pulling 态）。
 */
export function usePullRefresh(getEl: () => HTMLElement | null, onRefresh: () => Promise<void> | void) {
  const pulling = ref(false)
  const refreshing = ref(false)
  const distance = ref(0)
  let startY = 0
  let tracking = false
  let active = false
  const THRESHOLD = 64
  const MAX = 96

  function onPointerDown(e: PointerEvent) {
    const el = getEl()
    if (!el || refreshing.value) return
    if (el.scrollTop > 0) return
    // 只响应主按键/触摸
    if (e.pointerType === 'mouse' && e.button !== 0) return
    startY = e.clientY
    tracking = true
    active = false
  }

  function onPointerMove(e: PointerEvent) {
    if (!tracking) return
    const el = getEl()
    if (!el) { tracking = false; return }
    if (!active && el.scrollTop > 0) { tracking = false; return }
    const dy = e.clientY - startY
    if (!active) {
      if (dy <= 0) return
      active = true
      pulling.value = true
    }
    // 阻尼曲线：越拉越紧
    distance.value = Math.min(MAX, dy * 0.5)
  }

  async function onPointerUp() {
    if (!tracking) return
    tracking = false
    if (!active) { pulling.value = false; distance.value = 0; return }
    active = false
    if (distance.value >= THRESHOLD && !refreshing.value) {
      refreshing.value = true
      distance.value = 52
      try { await onRefresh() } finally {
        refreshing.value = false
        pulling.value = false
        distance.value = 0
      }
    } else {
      pulling.value = false
      distance.value = 0
    }
  }

  function onPointerCancel() {
    tracking = false
    active = false
    if (!refreshing.value) { pulling.value = false; distance.value = 0 }
  }

  return { pulling, refreshing, distance, THRESHOLD, onPointerDown, onPointerMove, onPointerUp, onPointerCancel }
}
