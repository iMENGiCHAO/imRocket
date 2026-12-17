import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

const LABEL = 'com.xiaohuojian.desktop'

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

/** 开机自启：打包版用 LoginItem；开发版写 ~/Library/LaunchAgents 的 plist（下次登录由 launchd 自动加载） */
export function setAutoStart(on: boolean): boolean {
  try {
    if (process.platform !== 'darwin') {
      app.setLoginItemSettings({ openAtLogin: on })
      return app.getLoginItemSettings().openAtLogin
    }
    if (app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: on })
      return app.getLoginItemSettings().openAtLogin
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
      return true
    } else {
      fs.rmSync(file, { force: true })
      return false
    }
  } catch {
    return false
  }
}

export function getAutoStart(): boolean {
  try {
    if (process.platform === 'darwin' && !app.isPackaged) return fs.existsSync(plistPath())
    return app.getLoginItemSettings().openAtLogin
  } catch { return false }
}
