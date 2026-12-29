/**
 * v1.1 原生 SwiftUI/AppKit 菜单栏伴侣进程管理
 * 二进制随包：Contents/Resources/bin/imrocket-menubar（universal）
 * 与主应用通过本机 Unix Socket 控制通道通信，不开放 TCP 端口。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { controlSocketPath } from './control-server'

let child: ChildProcess | null = null

export function menubarBinPath(): string {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'bin', 'imrocket-menubar') : '',
    path.join(app.getAppPath(), 'resources', 'bin', 'imrocket-menubar'),
    path.join(app.getAppPath(), 'build', 'menubar', 'iMrocketMenu-universal'),
    path.join(app.getAppPath(), 'build', 'menubar', 'iMrocketMenu-arm64'),
    path.join(app.getAppPath(), 'build', 'menubar', 'iMrocketMenu-x64')
  ]
  return candidates.find((p) => !!p && fs.existsSync(p)) || ''
}

export function isMenubarRunning(): boolean {
  return !!(child && !child.killed && child.exitCode === null)
}

export function startMenubar(): boolean {
  if (process.platform !== 'darwin') return false
  if (isMenubarRunning()) return true
  const bin = menubarBinPath()
  if (!bin) {
    console.warn('[menubar] 未找到菜单栏伴侣二进制，跳过启动')
    return false
  }
  try {
    const sock = controlSocketPath(app.getPath('userData'))
    child = spawn(bin, [], {
      stdio: 'ignore',
      detached: false,
      env: { ...process.env, IMROCKET_SOCKET: sock }
    })
    child.on('exit', () => { child = null })
    child.on('error', (e) => {
      console.warn('[menubar] 启动失败：', e && e.message ? e.message : e)
      child = null
    })
    return true
  } catch (e: any) {
    console.warn('[menubar] 启动异常：', String((e && e.message) || e))
    child = null
    return false
  }
}

export function stopMenubar(): void {
  const c = child
  child = null
  if (!c) return
  try { c.kill('SIGTERM') } catch { /* ignore */ }
  // 兜底：若 1.5s 后仍存活则强制结束，避免退出应用后残留菜单栏图标
  const pid = c.pid
  if (pid) {
    setTimeout(() => {
      try { if (c.exitCode === null && !c.killed) c.kill('SIGKILL') } catch { /* ignore */ }
    }, 1500).unref?.()
  }
}

/** 按设置同步菜单栏伴侣启停 */
export function syncMenubar(enabled: boolean): boolean {
  if (enabled) return startMenubar()
  stopMenubar()
  return true
}