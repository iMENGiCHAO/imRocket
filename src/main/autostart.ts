import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

const LABEL = 'com.xiaohuojian.desktop'

export type AutoStartStatus = 'enabled' | 'requires-approval' | 'not-registered' | 'not-found' | 'unsupported' | 'error'

export interface AutoStartState {
  /** 真实生效状态：只有系统确认 enabled 才为 true，不把“已申请但待批准”当成功 */
  enabled: boolean
  status: AutoStartStatus
  message: string
}

function plistPath(): string {
  return path.join(app.getPath('home'), 'Library', 'LaunchAgents', LABEL + '.plist')
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function programArgs(): string[] {
  if (app.isPackaged) return [process.execPath]
  return [process.execPath, app.getAppPath()]
}

const MSG_ENABLED = '已开启：登录 Mac 后会自动启动'
const MSG_OFF = '未开启：登录 Mac 后不会自动启动'
const MSG_APPROVAL = '待允许：请前往「系统设置 → 通用 → 登录项与扩展」打开iMrocket'
const MSG_NOT_FOUND = '未找到登录项，请前往「系统设置 → 通用 → 登录项与扩展」手动添加'
const MSG_ERROR = '系统未接受登录项设置，请稍后重试或到系统设置中检查'
const MSG_PLATFORM_ON = '已开启：登录系统后会自动启动'
const MSG_PLATFORM_OFF = '未开启：登录系统后不会自动启动'

function linuxAutostartPath(): string {
  const base = process.env.XDG_CONFIG_HOME || path.join(app.getPath('home'), '.config')
  return path.join(base, 'autostart', 'imrocket.desktop')
}

/** freedesktop Exec 双引号转义：反斜杠、双引号、反引号与美元符号 */
function desktopExecQuote(s: string): string {
  return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/`/g, '\\`').replace(/\$/g, '\\$') + '"'
}

function linuxAutostartContent(): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=iMrocket',
    'Comment=iMrocket proxy client',
    'Exec=' + programArgs().map(desktopExecQuote).join(' '),
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    ''
  ].join('\n')
}

/** 把 Electron getLoginItemSettings() 的原始结果归一化成稳定的状态对象（纯函数便于单测） */
export function normalizeMacLoginState(raw: any): AutoStartState {
  const status = String(raw?.status || '')
  const open = !!raw?.openAtLogin
  if (status === 'enabled') return { enabled: true, status: 'enabled', message: MSG_ENABLED }
  if (status === 'requires-approval') return { enabled: false, status: 'requires-approval', message: MSG_APPROVAL }
  if (status === 'not-found') return { enabled: false, status: 'not-found', message: MSG_NOT_FOUND }
  if (status === 'not-registered') return { enabled: false, status: 'not-registered', message: MSG_OFF }
  // 旧版 Electron / 非 macOS 没有 status 字段时退回 openAtLogin
  if (open) return { enabled: true, status: 'enabled', message: MSG_ENABLED }
  return { enabled: false, status: 'not-registered', message: MSG_OFF }
}

/** 读取开机自启的真实状态（打包版 macOS 以系统登录项状态为准） */
export function getAutoStartState(): AutoStartState {
  try {
    if (process.platform === 'win32') {
      const on = !!app.getLoginItemSettings().openAtLogin
      return { enabled: on, status: on ? 'enabled' : 'not-registered', message: on ? MSG_PLATFORM_ON : MSG_PLATFORM_OFF }
    }
    if (process.platform === 'linux') {
      const on = fs.existsSync(linuxAutostartPath())
      return { enabled: on, status: on ? 'enabled' : 'not-registered', message: on ? MSG_PLATFORM_ON : MSG_PLATFORM_OFF }
    }
    if (!app.isPackaged) {
      const on = fs.existsSync(plistPath())
      return { enabled: on, status: on ? 'enabled' : 'not-registered', message: on ? MSG_ENABLED : MSG_OFF }
    }
    return normalizeMacLoginState(app.getLoginItemSettings())
  } catch {
    return { enabled: false, status: 'error', message: MSG_ERROR }
  }
}

/**
 * 开关开机自启：打包版 macOS 走系统登录项（SMAppService），并回读真实状态。
 * 需要用户在系统设置里批准时返回 requires-approval，绝不把“已申请”冒充“已开启”。
 */
export function setAutoStart(on: boolean): AutoStartState {
  try {
    if (process.platform === 'win32') {
      app.setLoginItemSettings({ openAtLogin: on })
      return getAutoStartState()
    }
    if (process.platform === 'linux') {
      const file = linuxAutostartPath()
      if (on) {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, linuxAutostartContent(), 'utf-8')
      } else {
        fs.rmSync(file, { force: true })
      }
      return getAutoStartState()
    }
    if (app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: on })
      const st = getAutoStartState()
      if (on && !st.enabled && st.status === 'not-registered') return { enabled: false, status: 'error', message: MSG_ERROR }
      return st
    }
    const file = plistPath()
    if (on) {
      const args = programArgs().map((a) => '    <string>' + xmlEscape(a) + '</string>').join('\n')
      const plist = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0">',
        '<dict>',
        '  <key>Label</key><string>' + LABEL + '</string>',
        '  <key>ProgramArguments</key>',
        '  <array>',
        args,
        '  </array>',
        '  <key>RunAtLoad</key><true/>',
        '  <key>WorkingDirectory</key><string>' + xmlEscape(app.getAppPath()) + '</string>',
        '</dict>',
        '</plist>'
      ].join('\n')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, plist)
      return { enabled: true, status: 'enabled', message: '已开启（开发模式 LaunchAgent）：下次登录自动启动' }
    }
    fs.rmSync(file, { force: true })
    return { enabled: false, status: 'not-registered', message: MSG_OFF }
  } catch {
    return { enabled: false, status: 'error', message: MSG_ERROR }
  }
}

