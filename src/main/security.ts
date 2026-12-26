/**
 * 渲染层安全边界
 *
 * 这个应用会处理订阅链接、规则、模块脚本、MITM 流量，渲染层也就会接触到外部内容。
 * 因此把「页面能干什么」收紧到最小：
 *  - 不允许页面自己跳转 / 开新窗口，外链只交给系统浏览器
 *  - 不允许网页嵌入 <webview>
 *  - 摄像头、麦克风、定位、通知、屏幕共享等权限一律拒绝（应用不需要）
 *  - 渲染层不触发下载（所有文件导出都走主进程对话框）
 */
import { session, shell } from 'electron'

const EXTERNAL_OK = /^(https?:|mailto:)/i

export function openExternalSafely(url: string): void {
  if (typeof url !== 'string' || !EXTERNAL_OK.test(url.trim())) return
  void shell.openExternal(url.trim())
}

export function hardenWebContents(contents: Electron.WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url)
    return { action: 'deny' }
  })

  contents.on('will-navigate', (event, url) => {
    // 单页应用 + 本地文件：不存在合法的页面级跳转。比较完整 URL，避免 hash 变化被误伤
    const current = contents.getURL()
    if (url !== current) {
      event.preventDefault()
      openExternalSafely(url)
    }
  })

  contents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
}

export function applySessionPolicy(): void {
  const ses = session.defaultSession

  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  try { ses.setDevicePermissionHandler(() => false) } catch { /* 旧版本没有该 API */ }
  try {
    ses.setDisplayMediaRequestHandler((_request, callback) => { callback({}) })
  } catch { /* 旧版本没有该 API */ }
  ses.on('will-download', (event) => { event.preventDefault() })
}