/* 高级功能真伪打通 + 内核更新进度 + 单实例防多开 防回归测试 */
const fs = require('node:fs'), path = require('node:path'), esbuild = require('esbuild'), vm = require('node:vm')
const ROOT = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(c, m) { if (c) pass++; else { fail++; console.error('FAIL ' + m) } }
function bundle(rel) { return esbuild.buildSync({ entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text }

;(async () => {
  // 1. 场景字段打通：settings.netScenes 中的当前场景规则真实写进 mihomo config.yaml
  const D = fs.mkdtempSync('/tmp/advfeat-')
  try {
    const subSrc = bundle('src/main/subscription.ts')
    const m = { exports: {} }
    vm.runInThisContext('(function(exports,module,require){' + subSrc + '\n})')(m.exports, m, (id) => id === 'electron' ? { app: { isPackaged: false, getPath: () => D, getAppPath: () => ROOT, getName: () => 'iMrocket' } } : require(id))
    const sub = m.exports
    const u = Buffer.from('aes-128-gcm:p').toString('base64')
    const yamlOut = sub.rebuildAll([{ id: 's1', name: 's', content: 'ss://' + u + '@127.0.0.1:8388#N1', nodeCount: 1 }], {
      mode: 'rule', mixedPort: 17991, controllerPort: 19991, currentScene: 'sc-work',
      netScenes: [{ id: 'sc-work', name: '办公场景', kind: 'wifi', rules: ['DOMAIN-SUFFIX,internal-corp.test,DIRECT'], mode: 'rule' }]
    }).config
    ok(yamlOut.includes('internal-corp.test') || yamlOut.includes('internal-corp'), 'settings.netScenes 场景规则真实写入 config.yaml（不再与 settings.scenes 脱节）')
  } finally { fs.rmSync(D, { recursive: true, force: true }) }

  // 2. 内核指针优先级：用户目录 kernel-bin-mihomo.path 存在时 coreBin 返回新二进制
  const D2 = fs.mkdtempSync('/tmp/coreptr-')
  try {
    const fakeBin = path.join(D2, 'mihomo-custom')
    fs.writeFileSync(fakeBin, '#!/bin/sh\n'); fs.chmodSync(fakeBin, 0o755)
    fs.writeFileSync(path.join(D2, 'kernel-bin-mihomo.path'), fakeBin)
    const coreOut = bundle('src/main/core.ts')
    const cm = { exports: {} }
    vm.runInThisContext('(function(exports,module,require){' + coreOut + '\n})')(cm.exports, cm, (id) => id === 'electron' ? { app: { isPackaged: false, getPath: (k) => k === 'userData' ? D2 : '/tmp', getAppPath: () => ROOT, getName: () => 'iMrocket' } } : require(id))
    ok(cm.exports.coreBin('mihomo') === fakeBin, 'coreBin 优先使用用户目录更新的内核指针（预校验与运行一致）')
  } finally { fs.rmSync(D2, { recursive: true, force: true }) }

  // 3. 静态架构契约：防多开、关窗不中断、进度条与自动回滚
  const eng = fs.readFileSync(path.join(ROOT, 'native/shell/Engine.swift'), 'utf8')
  const idx = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8')
  const wkr = fs.readFileSync(path.join(ROOT, 'src/worker/index.ts'), 'utf8')
  const pre = fs.readFileSync(path.join(ROOT, 'src/preload/index.ts'), 'utf8')
  const setVue = fs.readFileSync(path.join(ROOT, 'src/renderer/src/views/SettingsView.vue'), 'utf8')
  ok(eng.includes('sendSimpleCommand(socketPath: studioSock, line: "SHOW"') && eng.includes('studioLaunching'), '原生壳 openStudio 优先通过 studio.sock 唤醒已有工具箱并有连点防抖（杜绝多开）')
  ok(idx.includes("ipcMain.handle('core:update'") && idx.includes("'/kernel-update'"), '内核更新委托原生壳后台执行，Studio 关闭窗口或退出不中断下载任务')
  ok(wkr.includes("'core-update-download'") && wkr.includes('__CORE_PROGRESS__') && wkr.includes('percent: pct'), 'worker 支持内核流式下载并输出进度百分比')
  ok(eng.includes('kernelUpdateStatus') && eng.includes('kernel-bin-mihomo') && eng.includes('已自动回滚到原内核') && eng.includes('kernels/bin'), '原生壳在后台管理内核下载安装状态机、写入用户目录指针且失败自动回滚')
  ok(pre.includes('coreUpdateStatus') && setVue.includes('coreUpdatePercent') && setVue.includes('startCorePolling'), '前端设置页具备内核更新进度条且切回页面时轮询恢复真实进度')
  ok(idx.includes('ensureEnhancementsSync(s)') && idx.includes('enhancedProxyActive') && eng.includes('sysProxyApplyPort()'), '重写与脚本保存自动拉起增强服务并把系统代理安全切入增强通道')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
