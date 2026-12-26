/* 一次性 worker 的 electron 最小桩（在 ELECTRON_RUN_AS_NODE=1 下运行）：
 * 只提供纯配置/订阅模块用到的 app.getPath 与 Notification，禁止启动任何窗口/Chromium。 */
'use strict'
const Module = require('node:module')
const path = require('node:path')
const os = require('node:os')

const userData = process.env.IMROCKET_USER_DATA || path.join(os.homedir(), 'Library', 'Application Support', 'iMrocket')
const resourcesDir = process.env.IMROCKET_RESOURCES_DIR || process.resourcesPath
try {
  Object.defineProperty(process, 'resourcesPath', { value: resourcesDir, configurable: true })
} catch { process.resourcesPath = resourcesDir }

const electronStub = {
  app: {
    isPackaged: true,
    getName: () => 'iMrocket',
    getVersion: () => process.env.IMROCKET_APP_VERSION || '1.5.0',
    isReady: () => true,
    getAppPath: () => process.env.IMROCKET_APP_PATH || path.dirname(resourcesDir),
    getPath: (name) => {
      switch (name) {
        case 'userData': return userData
        case 'appData': return path.dirname(userData)
        case 'home': return os.homedir()
        case 'temp': return os.tmpdir()
        case 'logs': return path.join(userData, 'logs')
        case 'exe': return process.execPath
        case 'desktop': return path.join(os.homedir(), 'Desktop')
        case 'documents': return path.join(os.homedir(), 'Documents')
        case 'downloads': return path.join(os.homedir(), 'Downloads')
        default: return userData
      }
    },
    getLocale: () => 'zh-CN'
  },
  Notification: class { static isSupported() { return false } show() {} close() {} },
  shell: { openExternal: async () => {}, openPath: async () => '' },
  ipcMain: { on() {}, handle() {}, once() {} }
}

const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub
  return origLoad.call(this, request, parent, isMain)
}
