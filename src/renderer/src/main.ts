import { createApp } from 'vue'
import App from './App.vue'
import './style.css'

const app = createApp(App)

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

app.mount('#app')
