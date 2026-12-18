import { Menu, app, shell, BrowserWindow } from 'electron'

type WinGetter = () => BrowserWindow | null

function send(getWin: WinGetter, action: string): void {
  const w = getWin() || BrowserWindow.getAllWindows()[0]
  if (w && !w.isDestroyed()) w.webContents.send('evt:menu', action)
}

/**
 * 原生 macOS 菜单栏：替换 Electron 默认菜单（默认菜单带 Reload / DevTools，不像正式 Mac 应用）。
 * 菜单动作通过 evt:menu 发给渲染层；编辑菜单提供系统级 复制/粘贴/全选（输入框必需）。
 */
export function installAppMenu(getWin: WinGetter): void {
  const isMac = process.platform === 'darwin'
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { label: '关于梦火箭', role: 'about' as const },
        { label: '检查更新…', click: () => send(getWin, 'check-update') },
        { type: 'separator' as const },
        { label: '设置…', accelerator: 'CommandOrControl+,', click: () => send(getWin, 'settings') },
        { type: 'separator' as const },
        { role: 'services' as const },
        { type: 'separator' as const },
        { role: 'hide' as const },
        { role: 'hideOthers' as const },
        { role: 'unhide' as const },
        { type: 'separator' as const },
        { role: 'quit' as const }
      ]
    }] : []),
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
        { type: 'separator' },
        { label: '全局搜索…', accelerator: 'CommandOrControl+F', click: () => send(getWin, 'search') }
      ]
    },
    {
      label: '显示',
      submenu: [
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { type: 'separator' },
        { label: '切换全屏', role: 'togglefullscreen' }
      ]
    },
    {
      label: '窗口',
      submenu: [
        { label: '最小化', role: 'minimize' },
        { label: '缩放', role: 'zoom' },
        { type: 'separator' },
        { label: '前置全部窗口', role: 'front' }
      ]
    },
    {
      label: '帮助',
      role: 'help',
      submenu: [
        { label: '用户指南', click: () => { void shell.openExternal('https://github.com/iMENGiCHAO/imRocket/blob/main/docs/USER-GUIDE.md') } },
        { label: '报告问题', click: () => { void shell.openExternal('https://github.com/iMENGiCHAO/imRocket/issues') } },
        { type: 'separator' },
        { label: '开源许可', click: () => send(getWin, 'licenses') }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
