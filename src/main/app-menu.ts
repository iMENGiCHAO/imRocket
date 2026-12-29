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
export function installAppMenu(getWin: WinGetter, lang: string = 'zh'): void {
  const isMac = process.platform === 'darwin'
  const en = lang === 'en'
  const L = (zh: string, eng: string) => (en ? eng : zh)
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { label: L('关于iMrocket', 'About iMrocket'), role: 'about' as const },
        { label: L('检查更新…', 'Check for Updates…'), click: () => send(getWin, 'check-update') },
        { type: 'separator' as const },
        { label: L('设置…', 'Settings…'), accelerator: 'CommandOrControl+,', click: () => send(getWin, 'settings') },
        { type: 'separator' as const },
        { role: 'services' as const },
        { type: 'separator' as const },
        { role: 'hide' as const },
        { role: 'hideOthers' as const },
        { role: 'unhide' as const },
        { type: 'separator' as const },
        { role: 'quit' as const }
      ]
    }] : [{
      label: L('文件', 'File'),
      submenu: [
        { label: L('设置…', 'Settings…'), accelerator: 'CommandOrControl+,', click: () => send(getWin, 'settings') },
        { label: L('检查更新…', 'Check for Updates…'), click: () => send(getWin, 'check-update') },
        { type: 'separator' as const },
        { label: L('退出', 'Quit'), accelerator: 'CommandOrControl+Q', role: 'quit' as const }
      ]
    }]),
    {
      label: L('编辑', 'Edit'),
      submenu: [
        { label: L('撤销', 'Undo'), role: 'undo' },
        { label: L('重做', 'Redo'), role: 'redo' },
        { type: 'separator' },
        { label: L('剪切', 'Cut'), role: 'cut' },
        { label: L('复制', 'Copy'), role: 'copy' },
        { label: L('粘贴', 'Paste'), role: 'paste' },
        { label: L('全选', 'Select All'), role: 'selectAll' },
        { type: 'separator' },
        { label: L('全局搜索…', 'Global Search…'), accelerator: 'CommandOrControl+F', click: () => send(getWin, 'search') }
      ]
    },
    {
      label: L('显示', 'View'),
      submenu: [
        { label: L('实际大小', 'Actual Size'), role: 'resetZoom' },
        { label: L('放大', 'Zoom In'), role: 'zoomIn' },
        { label: L('缩小', 'Zoom Out'), role: 'zoomOut' },
        { type: 'separator' },
        { label: L('切换全屏', 'Toggle Full Screen'), role: 'togglefullscreen' }
      ]
    },
    {
      label: L('窗口', 'Window'),
      submenu: [
        { label: L('最小化', 'Minimize'), role: 'minimize' },
        { label: L('缩放', 'Zoom'), role: 'zoom' },
        { type: 'separator' },
        { label: L('前置全部窗口', 'Bring All to Front'), role: 'front' }
      ]
    },
    {
      label: L('帮助', 'Help'),
      role: 'help',
      submenu: [
        { label: L('用户指南', 'User Guide'), click: () => { void shell.openExternal('https://github.com/iMENGiCHAO/imRocket/blob/main/docs/USER-GUIDE.md') } },
        { label: L('报告问题', 'Report an Issue'), click: () => { void shell.openExternal('https://github.com/iMENGiCHAO/imRocket/issues') } },
        { type: 'separator' },
        { label: L('开源许可', 'Licenses'), click: () => send(getWin, 'licenses') }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
