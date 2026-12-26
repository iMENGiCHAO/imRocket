import { createApp } from 'vue'
import App from './App.vue'
import './style.css'

// 首页是默认页：主包执行时并行预取 HomeView chunk，不等初始 IPC 完成后再串行读取磁盘
void import('./views/HomeView.vue')

const app = createApp(App)

// 渲染层任何未捕获错误都回传主进程落盘，避免只剩一个白屏、什么线索都没有
function reportError(payload: { message?: string; stack?: string; source?: string }): void {
  try { if (window.api) void window.api.reportError(payload) } catch { /* 主进程不可用时只能放弃 */ }
}

app.config.errorHandler = (err, _instance, info) => {
  const e = err as any
  reportError({ source: 'vue:' + info, message: e?.message ? String(e.message) : String(err), stack: e?.stack ? String(e.stack) : '' })
  console.error('[vue]', err, info)
}

window.addEventListener('error', (event) => {
  reportError({
    source: 'window.error',
    message: event.message || 'unknown error',
    stack: event.error?.stack ? String(event.error.stack) : ''
  })
})

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason as any
  reportError({
    source: 'window.unhandledrejection',
    message: reason?.message ? String(reason.message) : String(reason),
    stack: reason?.stack ? String(reason.stack) : ''
  })
})

// 键盘可达指令：让 role="button" 的非 button 元素支持 Enter/Space 触发。
// 单一来源，避免每个可点击元素重复写 keydown 表达式。
app.directive('kb', {
  mounted(el: HTMLElement) {
    el.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault()
        el.click()
      }
    })
  }
})

try {
  app.mount('#app')
} catch (e: any) {
  reportError({ source: 'mount', message: String(e?.message || e), stack: String(e?.stack || '') })
  const el = document.getElementById('app')
  if (el) el.textContent = '界面加载失败，请重启iMrocket。错误已记录到崩溃日志。'
}