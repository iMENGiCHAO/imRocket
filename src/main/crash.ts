/**
 * 崩溃与未捕获异常兜底
 *
 * 目标不是「假装没发生」，而是三件事：
 *  1. 任何主进程异常都先落盘（userData/logs/crash.log），用户反馈时能查
 *  2. 渲染进程崩溃后自动恢复一次，避免整窗白屏；短时间连续崩溃则停止重载，防止死循环
 *  3. 不因为一个未捕获异常就静默退出，把用户的网络一起带走
 *
 * 纯本地文件，不上报、不联网。
 */
import { app, BrowserWindow } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

const MAX_LOG_BYTES = 2 * 1024 * 1024
const MAX_FIELD = 8000
let installed = false
let notifier: ((title: string, body: string) => void) | null = null
const rendererCrashes: number[] = []

export function crashLogPath(): string {
  return path.join(app.getPath('userData'), 'logs', 'crash.log')
}

function oneLine(value: unknown): string {
  let text = ''
  if (value instanceof Error) text = (value.stack || '') + (value.message ? '\n' + value.message : '')
  else if (typeof value === 'string') text = value
  else {
    try { text = JSON.stringify(value) } catch { text = String(value) }
  }
  return text.replace(/\r/g, '').slice(0, MAX_FIELD)
}

/** 追加一条崩溃日志；超过 2MB 自动轮转一份 crash.log.1 */
export function appendCrashLog(scope: string, detail: unknown): string {
  const file = crashLogPath()
  const line = '[' + new Date().toISOString() + '] [' + scope + '] ' + oneLine(detail) + '\n'
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    try {
      if (fs.statSync(file).size > MAX_LOG_BYTES) fs.renameSync(file, file + '.1')
    } catch { /* 文件还不存在 */ }
    fs.appendFileSync(file, line, 'utf-8')
  } catch { /* 日志失败不能反过来影响应用 */ }
  return file
}

export function setCrashNotifier(fn: ((title: string, body: string) => void) | null): void {
  notifier = fn
}

function notify(title: string, body: string): void {
  try { notifier?.(title, body) } catch { /* ignore */ }
}

/** 主进程 / 渲染进程 / 子进程的全局兜底，只安装一次 */
export function installCrashHandlers(): void {
  if (installed) return
  installed = true

  process.on('uncaughtException', (err) => {
    appendCrashLog('uncaughtException', err)
    // 保留现场继续运行：代理应用直接退出会把用户网络留在半截状态
    console.error('[crash] uncaughtException:', err)
    notify('iMrocket遇到内部错误', '已记录崩溃日志，网络功能会继续尝试自愈。')
  })

  process.on('unhandledRejection', (reason) => {
    appendCrashLog('unhandledRejection', reason)
    console.error('[crash] unhandledRejection:', reason)
  })

  app.on('render-process-gone', (_event, _contents, details) => {
    appendCrashLog('render-process-gone', details)
    if (details.reason === 'clean-exit') return
    const now = Date.now()
    while (rendererCrashes.length && now - rendererCrashes[0] > 60_000) rendererCrashes.shift()
    rendererCrashes.push(now)
    const wins = BrowserWindow.getAllWindows()
    if (!wins.length) return
    if (rendererCrashes.length > 3) {
      notify('界面连续崩溃', '为避免反复重载，已暂停自动恢复。请重启应用；崩溃日志已保留。')
      return
    }
    try { wins[0].webContents.reload() } catch { /* ignore */ }
    notify('界面已自动恢复', '刚才的页面异常已记录，正在重新加载。')
  })

  app.on('child-process-gone', (_event, details) => {
    // GPU/Utility 进程退出通常可自恢复，只记录不打扰
    appendCrashLog('child-process-gone', details)
  })
}

/** 渲染层错误（Vue errorHandler / window.onerror / unhandledrejection） */
export function reportRendererError(payload: { message?: string; stack?: string; source?: string }): void {
  const text = [
    payload.source ? 'source=' + payload.source : '',
    payload.message ? 'message=' + payload.message : '',
    payload.stack ? 'stack=' + payload.stack : ''
  ].filter(Boolean).join('\n')
  appendCrashLog('renderer', text || 'unknown renderer error')
}

/** 读取崩溃日志尾部，供设置页「诊断」展示 */
export function readCrashLogTail(maxLines = 200): { path: string; lines: string[] } {
  const file = crashLogPath()
  try {
    const text = fs.readFileSync(file, 'utf-8')
    return { path: file, lines: text.trimEnd().split('\n').slice(-maxLines) }
  } catch {
    return { path: file, lines: [] }
  }
}