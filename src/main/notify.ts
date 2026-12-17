import { Notification } from 'electron'

/** 状态通知：受 settings.notify 开关控制，失败静默（不能因为通知失败影响主流程） */
export function notify(title: string, body: string, enabled: boolean): void {
  if (!enabled) return
  try {
    if (!Notification.isSupported()) return
    new Notification({ title, body }).show()
  } catch (e) {
    console.error('[notify] failed:', e)
  }
}
