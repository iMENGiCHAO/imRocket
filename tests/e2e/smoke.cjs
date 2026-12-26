#!/usr/bin/env node
/**
 * 真实 Electron 端到端测试（Playwright _electron 驱动生产构建 out/）
 * 隔离：临时 --user-data-dir + 独立内核端口 17897/19090，不读写用户真实数据目录、不改系统代理。
 * 前置：先跑 `npm run build`。
 */
const path = require('path')
const fs = require('fs')
const os = require('os')
const http = require('http')
const { execFileSync } = require('child_process')
const assert = require('assert')
const yaml = require('js-yaml')
const { _electron: electron } = require('playwright-core')

const root = path.resolve(__dirname, '..', '..')
let pass = 0, fail = 0
const failures = []
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ok  ' + msg) }
  else { fail++; failures.push(msg); console.log('  FAIL ' + msg) }
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, timeout = 10000, interval = 120) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v } catch { /* retry */ }
    await pause(interval)
  }
  return false
}

function startSubServer() {
  const text = [
    'ss://' + Buffer.from('aes-128-gcm:pass1').toString('base64') + '@198.51.100.10:8388#' + encodeURIComponent('测试节点A'),
    'ss://' + Buffer.from('aes-128-gcm:pass2').toString('base64') + '@198.51.100.11:8388#' + encodeURIComponent('测试节点B')
  ].join('\n')
  const body = Buffer.from(text).toString('base64')
  const state = { log: [] }
  const server = http.createServer((req, res) => {
    state.log.push({ url: req.url || '', headers: { ...req.headers } })
    if (req.url && req.url.startsWith('/fail')) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('bad gateway')
      return
    }
    if (req.url && req.url.startsWith('/sub')) {
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'subscription-userinfo': 'upload=104857600; download=209715200; total=1073741824; expire=1893456000'
      })
      res.end(body)
      return
    }
    res.writeHead(404); res.end('not found')
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, state })))
}

function startRuleServer() {
  const y1 = 'payload:\n  - DOMAIN-SUFFIX,e2e.example\n  - DOMAIN-SUFFIX,e2e2.example\n'
  const y2 = 'payload:\n  - DOMAIN-SUFFIX,e2e.example\n  - DOMAIN-SUFFIX,e2e2.example\n  - DOMAIN-KEYWORD,e2eads\n'
  const state = { mode: 'v1', log: [] }
  const server = http.createServer((req, res) => {
    state.log.push({ url: req.url, headers: { ...req.headers } })
    if (req.url && req.url.startsWith('/rules.yaml')) {
      if (state.mode === 'html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<!doctype html><html><body>blocked</body></html>')
        return
      }
      const isV2 = state.mode === 'v2'
      const body = isV2 ? y2 : y1
      const etag = isV2 ? '"e2e-v2"' : '"e2e-v1"'
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Last-Modified': 'Mon, 01 Jan 2024 00:00:00 GMT' })
        res.end()
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/yaml', ETag: etag, 'Last-Modified': 'Mon, 01 Jan 2024 00:00:00 GMT' })
      res.end(body)
      return
    }
    if (req.url && req.url.startsWith('/bad.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><html><body>blocked</body></html>')
      return
    }
    res.writeHead(404); res.end('not found')
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, state, y1, y2 })))
}

;(async () => {
  if (!fs.existsSync(path.join(root, 'out/main/index.js'))) {
    console.error('先运行 npm run build 生成 out/')
    process.exit(2)
  }
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-e2e-'))
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    mixedPort: 17897, controllerPort: 19090, sysProxyOn: false, wideLayout: false, lang: 'zh',
    autoUpdateMin: 0, autoStart: false, simpleMode: true, notify: false, overwriteExisting: false
  }, null, 2))

  let app
  let subSrv = null
  let ruleSrv = null
  try {
    subSrv = await startSubServer()
    ruleSrv = await startRuleServer()
    app = await electron.launch({
      args: [root, '--user-data-dir=' + userData, '--disable-gpu'],
      cwd: root,
      env: { ...process.env, NODE_ENV: 'production', IMROCKET_E2E: '1' },
      timeout: 30000,
    })
    const win = await app.firstWindow({ timeout: 45000 }) // 宿主高负载时 Electron 首窗可能 >20s（实测 load avg 50+）
    await win.waitForLoadState('domcontentloaded')

    // ---------- 1. 启动与基础导航 ----------
    ok(await waitFor(async () => (await win.locator('.tab').count()) === 4), '主窗口渲染 4 个底部 Tab')
    const apiKeys = await win.evaluate(() => Object.keys(window.api || {}).length)
    ok(apiKeys > 140, `preload 暴露 API 数量 = ${apiKeys}`)
    ok(await waitFor(async () => (await win.locator('.tab.active').innerText()).includes('首页')), '默认停留在首页')
    ok(await waitFor(async () => (await win.locator('.home-empty').count()) === 1, 4000), '首页空状态只渲染一次（无重复卡片）')
    ok((await win.locator('.home-empty .home-empty-btn').count()) === 2, '首页空状态提供添加订阅 / 扫码导入两个一键入口')
    await win.locator('.home-empty [aria-label="添加订阅"]').click()
    ok(await waitFor(async () => await win.evaluate(() => document.activeElement?.getAttribute('aria-label') === '订阅或节点导入内容'), 6000), '空状态「添加订阅」直达订阅页并自动聚焦输入框')
    ok(await win.locator('.tabbar').evaluate((el) => !el.classList.contains('collapsed') && !el.hasAttribute('inert')), '聚焦输入框触发的程序化滚动不会误收起底栏')
    await win.locator('.tab').nth(0).click()
    ok(await waitFor(async () => (await win.locator('.tab.active').innerText()).includes('首页') && (await win.locator('.home-empty').count()) === 1, 4000), '返回首页空状态正常')
    const menuInfo = await app.evaluate(({ Menu }) => {
      const m = Menu.getApplicationMenu()
      if (!m) return null
      const labels = []
      const acc = []
      for (const item of m.items) {
        labels.push(item.label)
        for (const sub of (item.submenu ? item.submenu.items : [])) if (sub.accelerator) acc.push(sub.accelerator)
      }
      return { labels, acc }
    })
    ok(!!menuInfo && menuInfo.labels.includes('编辑') && menuInfo.labels.includes('帮助') && menuInfo.acc.length >= 2, '原生应用菜单已安装（编辑/帮助/快捷键 ' + (menuInfo ? menuInfo.acc.join(' ') : '') + '）')

    // ---------- 2. 内核连接 / 断开（隔离端口） ----------
    const coreUp = await waitFor(async () => {
      const c = await win.evaluate(() => window.api.coreStatus())
      return !!(c && c.running)
    }, 15000)
    ok(coreUp, '隔离实例内核自动启动（独立端口 17897/19090）')
    const secretFile = path.join(userData, 'controller.secret')
    ok(await waitFor(async () => fs.existsSync(secretFile), 5000), '控制器密钥文件 controller.secret 已生成')
    const ctrlSecret = fs.readFileSync(secretFile, 'utf-8').trim()
    ok(/^[a-f0-9]{64}$/.test(ctrlSecret), '控制器密钥为 64 位随机 hex')
    ok((fs.statSync(secretFile).mode & 0o777) === 0o600, '控制器密钥文件权限 0600')
    ok(await waitFor(async () => {
      try {
        const r = await fetch('http://127.0.0.1:19090/version', { headers: { Authorization: 'Bearer ' + ctrlSecret } })
        return r.status === 200
      } catch { return false }
    }, 6000), '带 Bearer 密钥访问控制器返回 200')
    let unauthStatus = 0
    try { unauthStatus = (await fetch('http://127.0.0.1:19090/version')).status } catch { unauthStatus = 0 }
    ok(unauthStatus === 401, '无鉴权访问控制器必须 401（实际 ' + unauthStatus + '）')
    if (coreUp) {
      await win.locator('.sr-switch').click()
      const stopped = await waitFor(async () => !(await win.evaluate(() => window.api.coreStatus())).running, 10000)
      ok(stopped, '首页连接开关：断开内核')
      await win.locator('.sr-switch').click()
      const restarted = await waitFor(async () => (await win.evaluate(() => window.api.coreStatus())).running, 12000)
      ok(restarted, '首页连接开关：重新连接内核')
    }

    // ---------- 3. 通过本地服务预置带流量头的订阅 + 本地订阅 ----------
    const subRes = await win.evaluate(async (port) => {
      const a = await window.api.addSub({ name: '带流量订阅', url: 'http://127.0.0.1:' + port + '/sub' })
      const b = await window.api.addSub({ name: '本地订阅B', content: 'ss://' + btoa('aes-128-gcm:pass3') + '@198.51.100.12:8388#%E6%9C%AC%E5%9C%B0%E8%8A%82%E7%82%B9C' })
      const subs = await window.api.listSubs()
      return { a, b, subs }
    }, subSrv.port)
    ok(subRes.a && subRes.a.proxyCount === 2, '远程订阅导入 2 个节点')
    const withUsage = subRes.subs.find((s) => s.name === '带流量订阅')
    ok(!!(withUsage && withUsage.usage), '解析 subscription-userinfo 响应头并入库')
    ok(withUsage && withUsage.usage.upload === 104857600 && withUsage.usage.download === 209715200 && withUsage.usage.total === 1073741824 && withUsage.usage.expire === 1893456000, '流量/到期字段数值精确匹配响应头')
    const refreshRes = await win.evaluate(async () => {
      const subs = await window.api.listSubs()
      const target = subs.find((s) => s.name === '带流量订阅')
      const r = await window.api.refreshSub(target.id)
      const subs2 = await window.api.listSubs()
      return { r, usage: subs2.find((s) => s.name === '带流量订阅').usage }
    })
    ok(refreshRes.r && refreshRes.r.ok && refreshRes.usage.total === 1073741824, '刷新订阅后保留并更新流量信息')

    // ---------- 4. 设置页：弹层 Esc / 焦点陷阱 / role=dialog ----------
    await win.locator('.tab').nth(3).click()
    ok(await waitFor(async () => (await win.locator('.screen').innerText()).includes('软件更新'), 8000), '切到设置页（懒加载视图）')
    await win.locator('[aria-label="崩溃日志"]').first().click()
    const dialogShown = await waitFor(async () => (await win.locator('.sr-sheet-mask [role="dialog"]').count()) > 0, 4000)
    ok(dialogShown, '弹层自动补 role="dialog"')
    const ariaModal = await win.locator('.sr-sheet-mask [role="dialog"]').first().getAttribute('aria-modal')
    ok(ariaModal === 'true', '弹层 aria-modal="true"')
    const focusInside = await win.evaluate(() => !!document.activeElement && !!document.activeElement.closest('.sr-sheet-mask'))
    ok(focusInside, '弹层打开后焦点移入弹层')
    await win.keyboard.press('Tab'); await win.keyboard.press('Tab'); await win.keyboard.press('Tab')
    const stillInside = await win.evaluate(() => !!document.activeElement && !!document.activeElement.closest('.sr-sheet-mask'))
    ok(stillInside, 'Tab 焦点陷阱：焦点保持在弹层内')
    await win.keyboard.press('Escape')
    ok(await waitFor(async () => (await win.locator('.sr-sheet-mask').count()) === 0, 3000), 'Esc 关闭弹层')

    // ---------- 4.1 v0.6.0：订阅请求头与 Mux 设置弹层 ----------
    await win.locator('.section.settings-fold-card summary.settings-fold-summary').click()
    await waitFor(async () => await win.locator('.section.settings-fold-card[open]').count() === 1, 3000)
    ok((await win.locator('[aria-label="订阅请求头"]').count()) >= 1, '设置页提供「订阅请求头」入口')
    await win.locator('[aria-label="订阅请求头"]').first().click()
    ok(await waitFor(async () => (await win.locator('.sr-sheet-mask textarea[aria-label="订阅请求头"]').count()) === 1, 4000), '打开订阅请求头弹层')
    await win.locator('.sr-sheet-mask textarea[aria-label="订阅请求头"]').fill('X-E2E-Global: g1')
    await win.locator('.sr-sheet-mask button[aria-label="保存订阅请求头"]').click()
    ok(await waitFor(async () => (await win.locator('.toast').innerText()).includes('订阅请求头已保存'), 4000), '保存全局订阅请求头')
    const hdrSet = await win.evaluate(() => window.api.getSettings())
    ok(!!hdrSet.subHeaders && hdrSet.subHeaders['X-E2E-Global'] === 'g1', '全局 subHeaders 已持久化：' + JSON.stringify(hdrSet.subHeaders))
    ok((await win.locator('[aria-label="多路复用"]').count()) >= 1, '设置页提供「多路复用」入口')
    await win.locator('[aria-label="多路复用"]').first().click()
    ok(await waitFor(async () => (await win.locator('.sr-sheet-mask [aria-label="启用多路复用"]').count()) === 1, 4000), '打开多路复用弹层')
    await win.locator('.sr-sheet-mask [aria-label="启用多路复用"]').click()
    await win.locator('.sr-sheet-mask button[aria-label="保存多路复用设置"]').click()
    ok(await waitFor(async () => (await win.locator('.toast').innerText()).includes('多路复用'), 12000), '开启多路复用并应用')
    const muxOn = await win.evaluate(() => window.api.getSettings())
    ok(!!muxOn.mux && muxOn.mux.enable === true && muxOn.mux.protocol === 'smux' && muxOn.mux.maxConnections === 8, 'Mux 设置已持久化：' + JSON.stringify(muxOn.mux))
    await win.locator('[aria-label="多路复用"]').first().click()
    await waitFor(async () => (await win.locator('.sr-sheet-mask [aria-label="启用多路复用"]').count()) === 1, 4000)
    await win.locator('.sr-sheet-mask [aria-label="启用多路复用"]').click()
    await win.locator('.sr-sheet-mask button[aria-label="保存多路复用设置"]').click()
    ok(await waitFor(async () => (await win.locator('.toast').innerText()).includes('已关闭多路复用'), 12000), '关闭多路复用并应用')
    const muxOff = await win.evaluate(() => window.api.getSettings())
    ok(!!muxOff.mux && muxOff.mux.enable === false, 'Mux 关闭状态已持久化')

    // ---------- 5. 宽屏布局 ----------
    const widthBefore = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds().width)
    await win.locator('[aria-label="宽屏布局开关"]').click()
    const wideOk = await waitFor(async () => {
      const w = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds().width)
      const cls = await win.evaluate(() => document.querySelector('.app-shell')?.classList.contains('wide'))
      return w > 700 && cls
    }, 4000)
    const widthWide = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds().width)
    ok(wideOk && widthBefore <= 480 && widthWide >= 960, `宽屏布局：窗口 ${widthBefore} → ${widthWide} 并启用 .wide`)
    ok(await waitFor(async () => (await win.locator('.wide-side').count()) === 1, 3000), '宽屏桌面：左侧导航渲染')
    await win.locator('.wide-side button[aria-label="首页"]').click()
    ok(await waitFor(async () => (await win.locator('.home-layout.wide .home-aside .wd-card').count()) >= 6, 4000), '宽屏桌面：首页双栏仪表盘（运行状态/实时流量/线路/连接/订阅/日志）渲染')
    ok(await waitFor(async () => (await win.locator('.home-aside .wd-runtime .wd-kv').count()) === 8, 3000), '宽屏桌面：首页运行状态卡 8 项指标（PID/版本/启动/端口/路由/DNS/内存/句柄延迟）')
    const runtimeTxt = await win.locator('.wd-runtime').innerText()
    ok(runtimeTxt.includes('内核进程') && runtimeTxt.includes('应用内存') && runtimeTxt.includes('句柄'), '运行状态卡包含内核进程/应用内存/句柄延迟')
    await win.locator('.wide-side button[aria-label="配置"]').click()
    await win.waitForTimeout(900)
    const cfgInfo = await win.evaluate(() => {
      const el = document.querySelector('.screen.page-config'); const sc = document.querySelector('.screen')
      if (!el) return { cls: sc && sc.className, display: sc && getComputedStyle(sc).display, gtc: sc && getComputedStyle(sc).gridTemplateColumns, html: sc && sc.outerHTML.slice(0, 200) }
      return { cls: el.className, display: getComputedStyle(el).display, gtc: getComputedStyle(el).gridTemplateColumns }
    })
    ok(cfgInfo.display === 'grid' && cfgInfo.gtc.split(' ').length >= 2, '宽屏桌面：配置页双列栅格 ' + JSON.stringify(cfgInfo))
    await win.locator('.wide-side button[aria-label="数据"]').click()
    await win.waitForTimeout(900)
    const dataInfo = await win.evaluate(() => {
      const el = document.querySelector('.screen.page-data'); const sc = document.querySelector('.screen')
      if (!el) return { cls: sc && sc.className, display: sc && getComputedStyle(sc).display, gtc: sc && getComputedStyle(sc).gridTemplateColumns, html: sc && sc.outerHTML.slice(0, 200) }
      return { cls: el.className, display: getComputedStyle(el).display, gtc: getComputedStyle(el).gridTemplateColumns }
    })
    ok(dataInfo.display === 'grid' && dataInfo.gtc.split(' ').length >= 2, '宽屏桌面：数据页双列栅格 ' + JSON.stringify(dataInfo))
    await win.locator('.wide-side button[aria-label="设置"]').click()
    await waitFor(async () => (await win.locator('[aria-label="宽屏布局开关"]').count()) > 0, 4000)
    await win.locator('[aria-label="宽屏布局开关"]').click()
    ok(await waitFor(async () => (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds().width)) <= 480, 4000), '关闭宽屏恢复 424 宽')

    // ---------- 6. 界面语言 ----------
    await win.locator('select[aria-label="界面语言"], select[aria-label="Language"]').selectOption('en')
    ok(await waitFor(async () => (await win.locator('.tab-label').first().innerText()) === 'Home', 4000), '切换英文：Tab 文案变 Home')
    const enMenu = await app.evaluate(({ Menu }) => (Menu.getApplicationMenu()?.items || []).map((i) => i.label))
    ok(enMenu.includes('Edit') && enMenu.includes('Help'), '切换英文：原生应用菜单变 Edit/Help（' + enMenu.join(' / ') + '）')
    await win.locator('select[aria-label="界面语言"], select[aria-label="Language"]').selectOption('zh')
    const zhBack = await waitFor(async () => {
      const labels = await app.evaluate(({ Menu }) => (Menu.getApplicationMenu()?.items || []).map((i) => i.label))
      return labels.includes('编辑') && labels.includes('帮助')
    }, 4000)
    ok(zhBack, '切回中文：原生应用菜单恢复 编辑/帮助')
    ok(await waitFor(async () => (await win.locator('.tab-label').first().innerText()) === '首页', 4000), '切回中文：Tab 文案恢复首页')

    // ---------- 7. 诊断包导出 ----------
    await win.locator('[aria-label="导出诊断包"]').first().click()
    ok(await waitFor(async () => (await win.locator('.toast').innerText()).includes('诊断包已导出'), 15000), '导出诊断包提示')
    const diagDir = path.join(userData, 'diagnostics')
    const zips = fs.existsSync(diagDir) ? fs.readdirSync(diagDir).filter((f) => f.endsWith('.zip')) : []
    ok(zips.length > 0, '诊断包 zip 已生成：' + (zips[0] || '无'))
    if (zips.length) {
      const zipPath = path.join(diagDir, zips[0])
      const jsonText = execFileSync('/usr/bin/unzip', ['-p', zipPath, '*diagnostic.json'], { encoding: 'utf-8', maxBuffer: 8 * 1024 * 1024 })
      const diag = JSON.parse(jsonText)
      ok(!!diag.app && !!diag.app.version && !!diag.settings, '诊断包含应用版本与设置摘要')
      ok(!!diag.soak && diag.soak.samples >= 1, '诊断包含长稳监测摘要')
      ok(JSON.stringify(diag).indexOf('pass3') === -1, '诊断包不含订阅节点内容')
    }

    // ---------- 8. 全局搜索（⌘F / ⌘K）+ 回车导航 ----------
    await win.keyboard.press('Meta+f')
    ok(await waitFor(async () => (await win.locator('.gs-input').count()) === 1, 3000), '⌘F 打开全局搜索')
    const gsFocused = await win.evaluate(() => document.activeElement && document.activeElement.classList.contains('gs-input'))
    ok(gsFocused, '全局搜索输入框自动聚焦')
    await win.keyboard.type('DNS')
    ok(await waitFor(async () => (await win.locator('.gs-item').count()) > 0, 3000), '全局搜索有匹配结果')
    await win.keyboard.press('Escape')
    ok(await waitFor(async () => (await win.locator('.gs-input').count()) === 0, 3000), 'Esc 关闭全局搜索')
    await win.keyboard.press('Meta+k')
    ok(await waitFor(async () => (await win.locator('.gs-input').count()) === 1, 3000), '⌘K 打开全局搜索')
    await win.keyboard.type('分流规则')
    ok(await waitFor(async () => (await win.locator('.gs-item').first().innerText()).includes('分流规则'), 3000), '搜索命中「分流规则」页面')
    await win.keyboard.press('Enter')
    ok(await waitFor(async () => (await win.locator('.site-quick-card').count()) === 1, 8000), '回车跳转到分流规则页')

    // ---------- 9. 规则页：快速添加收进 sheet + 自定义规则拖拽排序 ----------
    ok((await win.locator('.site-card:visible').count()) === 0, '规则页首屏不再平铺站点分流表单')
    await win.locator('.site-quick-card').click()
    ok(await waitFor(async () => (await win.locator('.site-sheet[role="dialog"]').count()) > 0, 3000), '点击入口以 sheet 弹出站点分流表单')
    await win.keyboard.press('Escape')
    ok(await waitFor(async () => (await win.locator('.site-sheet').count()) === 0, 3000), 'Esc 关闭站点分流 sheet')
    // 通过 sheet 表单真实添加两条站点分流
    await win.locator('.site-quick-card').click()
    await waitFor(async () => (await win.locator('.site-sheet').count()) > 0, 3000)
    await win.locator('textarea[aria-label="站点域名或 URL"]').fill('alpha.example')
    await win.locator('button[aria-label="添加站点分流"]').click()
    ok(await waitFor(async () => (await win.locator('.rule-item').count()) === 1, 8000), 'sheet 添加 alpha.example 生成 1 条规则')
    await win.locator('.site-quick-card').click()
    await waitFor(async () => (await win.locator('.site-sheet').count()) > 0, 3000)
    await win.locator('textarea[aria-label="站点域名或 URL"]').fill('beta.example')
    await win.locator('button[aria-label="网站直连"]').click()
    await win.locator('button[aria-label="添加站点分流"]').click()
    ok(await waitFor(async () => (await win.locator('.rule-item').count()) === 2, 8000), 'sheet 添加 beta.example 后共 2 条规则')
    ok((await win.locator('.rule-item').first().getAttribute('draggable')) === 'true', '自定义规则行可拖拽')
    await win.evaluate(() => {
      const rows = document.querySelectorAll('.rule-item')
      const dt = new DataTransfer()
      rows[1].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }))
      rows[0].dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
      rows[0].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
      rows[1].dispatchEvent(new DragEvent('dragend', { bubbles: true }))
    })
    const reordered = await waitFor(async () => {
      const rules = await win.evaluate(() => window.api.getCustomRules())
      return Array.isArray(rules) && rules[0] && rules[0].includes('beta.example')
    }, 5000)
    ok(reordered, '拖拽后规则顺序已保存（beta 提到首位）')

    // ---------- 10. 订阅页：流量头展示 + 拖拽排序 ----------
    await win.keyboard.press('Meta+f')
    ok(await waitFor(async () => (await win.locator('.gs-input').count()) === 1, 3000), '再次打开全局搜索')
    await win.keyboard.type('订阅')
    ok(await waitFor(async () => (await win.locator('.gs-item').first().innerText()).includes('订阅'), 3000), '搜索命中「订阅」页面')
    await win.locator('.gs-item').first().click()
    ok(await waitFor(async () => (await win.locator('.sub-row').count()) >= 2, 6000), '进入订阅页并渲染 2 条订阅')
    const usageText = await win.locator('.sub-row').filter({ hasText: '带流量订阅' }).innerText()
    ok(/已用 300 MB \/ 1\.00 GB/.test(usageText) && /到期 20\d\d-\d\d-\d\d/.test(usageText), '订阅行展示已用/总量/到期：' + usageText.replace(/\s+/g, ' ').slice(0, 80))
    ok((await win.locator('.sub-row .sub-usage-bar').count()) >= 1, '订阅行展示流量进度条')
    ok((await win.locator('.sub-row').first().getAttribute('draggable')) === 'true', '订阅行可拖拽')
    const beforeOrder = await win.evaluate(() => window.api.listSubs().then((l) => l.map((s) => s.name)))
    await win.evaluate(() => {
      const rows = document.querySelectorAll('.sub-row')
      const dt = new DataTransfer()
      rows[1].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }))
      rows[0].dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
      rows[0].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
      rows[1].dispatchEvent(new DragEvent('dragend', { bubbles: true }))
    })
    const orderChanged = await waitFor(async () => {
      const now = await win.evaluate(() => window.api.listSubs().then((l) => l.map((s) => s.name)))
      return now[0] !== beforeOrder[0]
    }, 4000)
    const afterOrder = await win.evaluate(() => window.api.listSubs().then((l) => l.map((s) => s.name)))
    ok(orderChanged, '拖拽后订阅顺序持久化：' + beforeOrder.join(' / ') + ' → ' + afterOrder.join(' / '))

    // ---------- 10.0 v0.6.0：订阅请求头全局生效 + 单订阅覆盖 + 清空恢复 ----------
    await win.evaluate(async (id) => { await window.api.refreshSub(id) }, withUsage.id)
    const hdrGlobal = subSrv.state.log.filter((x) => x.url.startsWith('/sub')).pop()
    ok(!!hdrGlobal && hdrGlobal.headers['x-e2e-global'] === 'g1', '刷新订阅发送全局自定义请求头：' + JSON.stringify((hdrGlobal || {}).headers || {}).slice(0, 120))
    await win.evaluate(async (id) => {
      await window.api.updateSubMeta({ id, userAgent: 'SubUA-E2E', headers: { 'X-E2E-Sub': 's1' } })
      await window.api.refreshSub(id)
    }, withUsage.id)
    const hdrSub = subSrv.state.log.filter((x) => x.url.startsWith('/sub')).pop()
    ok(!!hdrSub && hdrSub.headers['x-e2e-sub'] === 's1' && hdrSub.headers['user-agent'] === 'SubUA-E2E', '单订阅 UA/请求头覆盖全局：' + JSON.stringify((hdrSub || {}).headers || {}).slice(0, 140))
    ok(!!hdrSub && !hdrSub.headers['x-e2e-global'], '单订阅请求头覆盖时不混入全局请求头')
    await win.evaluate(async (id) => {
      await window.api.updateSubMeta({ id, userAgent: '', headers: {} })
      await window.api.refreshSub(id)
    }, withUsage.id)
    const hdrBack = subSrv.state.log.filter((x) => x.url.startsWith('/sub')).pop()
    ok(!!hdrBack && hdrBack.headers['x-e2e-global'] === 'g1' && !hdrBack.headers['x-e2e-sub'] && !hdrBack.headers['user-agent'].includes('SubUA-E2E'), '清空单订阅覆盖后恢复全局请求头')

    // ---------- 10.1 订阅更新失败：保留旧节点 + 行内展示失败原因 + 恢复后清除 ----------
    const failFlow = await win.evaluate(async (port) => {
      const subs = await window.api.listSubs()
      const target = subs.find((s) => s.name === '带流量订阅')
      await window.api.updateSubMeta({ id: target.id, url: 'http://127.0.0.1:' + port + '/fail' })
      let err = ''
      try { await window.api.refreshSub(target.id) } catch (e) { err = String((e && e.message) || e) }
      const after = await window.api.listSubs()
      const row = after.find((s) => s.id === target.id)
      return { err, row: row ? { lastError: row.lastError, failCount: row.failCount, hasContent: !!row.hasContent, contentBytes: row.contentBytes, nodeCount: row.nodeCount } : null }
    }, subSrv.port)
    ok(!!failFlow.err && failFlow.row && !!failFlow.row.lastError && failFlow.row.failCount === 1, '刷新失败记录 lastError 与 failCount：' + String(failFlow.err).slice(0, 60))
    ok(failFlow.row && failFlow.row.hasContent && failFlow.row.nodeCount === 2, '刷新失败保留旧节点内容（不清空订阅）')
    ok(await waitFor(async () => (await win.locator('.sub-row').filter({ hasText: '带流量订阅' }).locator('.sub-error-line').count()) === 1, 4000), '订阅行展示失败原因')
    const errLine = await win.locator('.sub-row').filter({ hasText: '带流量订阅' }).locator('.sub-error-line').innerText()
    ok(errLine.includes('上次更新失败') && !errLine.includes('undefined'), '失败原因文案正确：' + errLine.replace(/\s+/g, ' ').slice(0, 60))
    const recoverFlow = await win.evaluate(async (port) => {
      const subs = await window.api.listSubs()
      const target = subs.find((s) => s.name === '带流量订阅')
      await window.api.updateSubMeta({ id: target.id, url: 'http://127.0.0.1:' + port + '/sub' })
      await window.api.refreshSub(target.id)
      const after = await window.api.listSubs()
      const row = after.find((s) => s.id === target.id)
      return { lastError: row && row.lastError, failCount: row && row.failCount }
    }, subSrv.port)
    ok(recoverFlow.failCount === 0 && !recoverFlow.lastError, '改回可用地址刷新成功后清除失败状态')
    ok(await waitFor(async () => (await win.locator('.sub-row .sub-error-line').count()) === 0, 4000), '成功后界面移除失败提示')

    // ---------- 11. 返回首页 + 遮罩点击关闭弹层 ----------
    await win.locator('.tab').nth(0).click()
    ok(await waitFor(async () => (await win.locator('.tab.active').innerText()).includes('首页'), 3000), 'Tab 返回首页正常')
    await win.locator('[aria-label="测试全部节点延迟"]').click()
    await pause(300)
    await win.locator('[aria-label="更多操作"]').click()
    ok(await waitFor(async () => (await win.locator('.sr-sheet-mask').count()) > 0, 3000), '首页「更多操作」打开弹层')
    await win.locator('.sr-sheet-mask').click({ position: { x: 8, y: 8 } })
    ok(await waitFor(async () => (await win.locator('.sr-sheet-mask').count()) === 0, 3000), '点击遮罩关闭弹层')

    // ---------- 12. 完整备份导出 / 恢复 ----------
    await win.locator('.tab').nth(3).click()
    ok(await waitFor(async () => (await win.locator('[aria-label="导出完整备份"]').count()) === 1 && (await win.locator('[aria-label="导入备份恢复"]').count()) === 1, 8000), '设置页渲染备份与迁移两个入口')
    await win.locator('[aria-label="导出完整备份"]').click()
    ok(await waitFor(async () => (await win.locator('.sr-sheet-title').innerText()).includes('导出完整备份'), 3000), '导出备份先弹确认，提示含节点凭据')
    await win.keyboard.press('Escape')
    ok(await waitFor(async () => (await win.locator('.sr-sheet-mask').count()) === 0, 3000), 'Esc 关闭导出确认弹层')
    const backupPath = path.join(userData, 'e2e-backup.json')
    const expRes = await win.evaluate((p) => window.api.backupExport(p), backupPath)
    ok(!!(expRes && expRes.ok && expRes.subscriptions >= 2), '完整备份已导出（含订阅）')
    ok(fs.existsSync(backupPath), '备份文件已写入指定路径')
    const backupMode = fs.statSync(backupPath).mode & 0o777
    ok(backupMode === 0o600, '备份文件权限为 0600（' + backupMode.toString(8) + '）')
    const backupJson = JSON.parse(fs.readFileSync(backupPath, 'utf-8'))
    ok(backupJson.format === 'imrocket-backup' && backupJson.version === 1 && Array.isArray(backupJson.data.subscriptions) && backupJson.data.subscriptions.length >= 2, '备份文件结构与订阅数据完整')
    ok(JSON.stringify(backupJson).includes('测试节点A') || backupJson.data.subscriptions.some((s) => {
      if (typeof s.content !== 'string') return false
      try { return decodeURIComponent(Buffer.from(s.content, 'base64').toString('utf-8')).includes('测试节点A') } catch { return false }
    }), '完整备份包含订阅节点内容（Base64 订阅解码后含节点 A）')
    const backupAutoMin = Number(backupJson.data.settings.autoUpdateMin)
    const mutatedValue = backupAutoMin === 120 ? 240 : 120
    await win.evaluate((v) => window.api.setSettings({ autoUpdateMin: v }), mutatedValue)
    const mutated = await win.evaluate(async () => (await window.api.getSettings()).autoUpdateMin)
    ok(mutated === mutatedValue, '备份前修改设置用于验证恢复（autoUpdateMin=' + mutatedValue + '）')
    const preview = await win.evaluate((p) => window.api.backupImport({ path: p }), backupPath)
    ok(!!(preview && preview.needsConfirm && preview.summary && preview.summary.subscriptions >= 2 && preview.summary.customRules >= 2), '导入先返回摘要并要求确认')
    const badPath = path.join(userData, 'bad-backup.json')
    fs.writeFileSync(badPath, JSON.stringify({ format: 'other', version: 1, data: {} }))
    const badRes = await win.evaluate((p) => window.api.backupImport({ path: p, confirm: true }), badPath)
    ok(!!(badRes && !badRes.ok && !badRes.restored && /format/.test(String(badRes.reason))), '非法备份被拒绝且不改动当前数据')
    const impRes = await win.evaluate((p) => window.api.backupImport({ path: p, confirm: true }), backupPath)
    ok(!!(impRes && impRes.ok && impRes.restored), '确认后导入备份成功')
    const restoredState = await win.evaluate(async () => {
      const s = await window.api.getSettings()
      const subs = await window.api.listSubs()
      const rules = await window.api.getCustomRules()
      return { autoUpdateMin: s.autoUpdateMin, subs: subs.length, rules: rules.length, sysProxyOn: !!s.sysProxyOn, tun: !!s.tun?.enable, mitm: !!s.mitm?.enable }
    })
    ok(restoredState.autoUpdateMin === backupAutoMin, '设置已从备份恢复（autoUpdateMin 回到备份值 ' + backupAutoMin + '）')
    ok(restoredState.subs >= 2 && restoredState.rules === 2, '订阅与自定义规则已从备份恢复')
    ok(restoredState.sysProxyOn === false && restoredState.tun === false && restoredState.mitm === false, '恢复后系统代理/TUN/MITM 保持安全关闭')
    const snapRoot = path.join(userData, 'backup-before-restore')
    const snaps = fs.existsSync(snapRoot) ? fs.readdirSync(snapRoot) : []
    ok(snaps.length >= 1 && fs.existsSync(path.join(snapRoot, snaps[0], 'settings.json')), '恢复前已自动留存当前数据快照')
    ok(await waitFor(async () => {
      const c = await win.evaluate(() => window.api.coreStatus())
      return !!(c && c.running)
    }, 15000), '恢复备份后内核重新启动并保持运行')

    // ---------- 13. v0.3.1：加密 DNS 预设 + 网络体检弹层 ----------
    await win.keyboard.press('Meta+k')
    ok(await waitFor(async () => (await win.locator('.gs-input').count()) === 1, 3000), '打开全局搜索以进入 DNS 设置')
    await win.keyboard.type('DNS')
    await waitFor(async () => (await win.locator('.gs-item').count()) > 0, 3000)
    await win.locator('.gs-item').filter({ hasText: 'DNS' }).first().click()
    ok(await waitFor(async () => (await win.locator('[aria-label="套用加密 DNS（推荐）"]').count()) === 1 && (await win.locator('[aria-label="套用国内直连"]').count()) === 1 && (await win.locator('[aria-label="套用全部走代理"]').count()) === 1, 8000), 'DNS 页面渲染三档加密预设按钮')
    const dnsFooter = () => win.locator('.section-footer').filter({ hasText: /DNS 上游|包含明文 DNS/ }).innerText()
    ok((await dnsFooter()).includes('已全部加密'), '新安装默认 DNS 上游全部加密')
    await win.locator('[aria-label="套用国内直连"]').click()
    ok(await waitFor(async () => (await dnsFooter()).includes('包含明文 DNS'), 3000), '套用国内直连后状态提示切为明文')
    await win.locator('[aria-label="套用加密 DNS（推荐）"]').click()
    ok(await waitFor(async () => { const t = await dnsFooter(); return t.includes('已全部加密') && t.includes('已套用预设') }, 3000), '套用加密预设后恢复加密并提示保存')
    await win.locator('button[aria-label="保存"], .nav-right, [aria-label="保存"]').first().click()
    ok(await waitFor(async () => (await win.locator('.toast').innerText()).includes('DNS 设置已保存并生效'), 12000), 'DNS 预设保存并热重载成功')
    const savedDns = await win.evaluate(async () => (await window.api.getSettings()).dns)
    ok(Array.isArray(savedDns.nameserver) && savedDns.nameserver.some((u) => u.includes('dns.alidns.com')) && savedDns.respectRules === true, '保存后的 DNS 设置为加密 DoH + respectRules')
    await win.locator('.tab').nth(3).click()
    ok(await waitFor(async () => (await win.locator('[aria-label="检测代理"]').count()) === 1, 8000), '切回设置页并渲染检测代理入口')
    await win.locator('[aria-label="检测代理"]').first().click()
    ok(await waitFor(async () => {
      const sheet = win.locator('.sr-sheet-mask')
      if ((await sheet.count()) === 0) return false
      const t = await sheet.innerText()
      return t.includes('检测代理') && t.includes('代理出口') && t.includes('直连出口') && t.includes('IPv6 防泄漏') && t.includes('加密 DNS') && t.includes('优化建议')
    }, 18000), '网络体检弹层展示出口 IP / IPv6 / 加密 DNS / 优化建议')
    await win.locator('[aria-label="关闭检测代理"]').click()
    ok(await waitFor(async () => (await win.locator('.sr-sheet-mask').count()) === 0, 3000), '关闭网络体检弹层')

    // ---------- 14. v0.4.0：备份口令加密与兼容导入 ----------
    await win.locator('[aria-label="导出完整备份"]').click()
    ok(await waitFor(async () => {
      const sheet = win.locator('.sr-sheet-mask')
      if ((await sheet.count()) === 0) return false
      const t = await sheet.innerText()
      return t.includes('导出完整备份') && t.includes('备份口令（可选）') && t.includes('AES-256-GCM')
    }, 3000), '导出弹层提供可选备份口令与加密说明')
    await win.locator('input[aria-label="备份口令（可选）"]').fill('123')
    await win.locator('[aria-label="选择保存位置"]').click()
    ok(await waitFor(async () => {
      try { return (await win.locator('.toast').last().innerText()).includes('备份口令至少 6 位') } catch { return false }
    }, 3000), '过短备份口令在打开保存框前被拦截')
    ok((await win.locator('.sr-sheet-mask').count()) > 0, '口令校验失败时导出弹层保持打开')
    await win.keyboard.press('Escape')
    ok(await waitFor(async () => (await win.locator('.sr-sheet-mask').count()) === 0, 3000), 'Esc 关闭口令导出弹层')
    const encPath = path.join(userData, 'e2e-encrypted-backup.json')
    const encPw = 'e2e-Backup-2026'
    const encExp = await win.evaluate(({ p, pw }) => window.api.backupExport({ path: p, password: pw }), { p: encPath, pw: encPw })
    ok(!!(encExp && encExp.ok && encExp.encrypted === true), '带口令导出返回 encrypted=true')
    ok((fs.statSync(encPath).mode & 0o777) === 0o600, '加密备份文件权限为 0600')
    const encRaw = fs.readFileSync(encPath, 'utf-8')
    const encJson = JSON.parse(encRaw)
    ok(encJson.format === 'imrocket-backup' && encJson.encrypted === true && encJson.kdf?.name === 'scrypt' && encJson.kdf?.N === 32768 && encJson.cipher?.name === 'aes-256-gcm' && typeof encJson.ciphertext === 'string' && encJson.ciphertext.length > 100, '加密信封结构含 scrypt + AES-256-GCM 参数')
    ok(!encRaw.includes('测试节点A') && !encRaw.includes('alpha.example') && !encRaw.includes('e2e-secret'), '加密备份不泄露订阅节点/规则等明文')
    const encNoPw = await win.evaluate((p) => window.api.backupImport({ path: p }), encPath)
    ok(!!(encNoPw && encNoPw.ok === false && encNoPw.needsPassword === true && encNoPw.encrypted === true), '加密备份直接导入时要求先输入口令')
    const beforePwProbe = await win.evaluate(async () => (await window.api.getSettings()).autoUpdateMin)
    const encWrong = await win.evaluate(({ p }) => window.api.backupImport({ path: p, password: 'wrong-password', confirm: true }), { p: encPath })
    ok(!!(encWrong && encWrong.ok === false && encWrong.wrongPassword === true && /口令错误或文件已损坏/.test(String(encWrong.reason))), '错误口令统一提示「口令错误或文件已损坏」')
    ok((await win.evaluate(async () => (await window.api.getSettings()).autoUpdateMin)) === beforePwProbe, '错误口令不会改动当前设置')
    const encPreview = await win.evaluate(({ p, pw }) => window.api.backupImport({ path: p, password: pw }), { p: encPath, pw: encPw })
    ok(!!(encPreview && encPreview.needsConfirm === true && encPreview.encrypted === true && encPreview.summary && encPreview.summary.subscriptions >= 2), '正确口令解锁后先返回摘要并要求确认')
    const backupMin = Number(beforePwProbe)
    const flipMin = backupMin === 120 ? 240 : 120
    await win.evaluate((v) => window.api.setSettings({ autoUpdateMin: v }), flipMin)
    const encImp = await win.evaluate(({ p, pw }) => window.api.backupImport({ path: p, password: pw, confirm: true }), { p: encPath, pw: encPw })
    ok(!!(encImp && encImp.ok && encImp.restored && encImp.encrypted === true), '口令确认后加密备份恢复成功')
    ok((await win.evaluate(async () => (await window.api.getSettings()).autoUpdateMin)) === backupMin, '加密备份把设置恢复到导出时状态（autoUpdateMin=' + backupMin + '）')
    ok(await waitFor(async () => {
      const c = await win.evaluate(() => window.api.coreStatus())
      return !!(c && c.running)
    }, 15000), '加密备份恢复后内核重新就绪')

    // ---------- 15. v0.4.0：规则集下载校验、失败保留旧缓存、热更新与清理 ----------
    await win.keyboard.press('Meta+k')
    ok(await waitFor(async () => (await win.locator('.gs-input').count()) === 1, 3000), '打开全局搜索进入分流规则页')
    await win.keyboard.type('分流规则')
    await waitFor(async () => (await win.locator('.gs-item').count()) > 0, 3000)
    await win.keyboard.press('Enter')
    ok(await waitFor(async () => (await win.locator('.site-quick-card').count()) === 1, 8000), '到达分流规则页')
    await win.locator('[aria-label="规则集"]').click()
    ok(await waitFor(async () => (await win.locator('input[aria-label="规则集名称"]').count()) === 1 && (await win.locator('input[aria-label="规则集地址"]').count()) === 1, 5000), '规则集面板渲染新增表单')
    ok((await win.locator('.group .empty').innerText()).includes('还没有规则集'), '初始没有规则集')
    await win.locator('input[aria-label="规则集名称"]').fill('e2e-bad')
    await win.locator('input[aria-label="规则集地址"]').fill(`http://127.0.0.1:${ruleSrv.port}/bad.html`)
    await win.locator('[aria-label="添加规则集"]').click()
    ok(await waitFor(async () => {
      try { const t = await win.locator('.toast').last().innerText(); return t.includes('添加失败') && t.includes('规则集拉取校验失败') } catch { return false }
    }, 10000), 'HTML 错误页规则集添加时被校验拒绝')
    const afterBadAdd = await win.evaluate(async () => {
      const s = await window.api.getSettings()
      return { list: s.ruleProviders || [], core: (await window.api.coreStatus()).running }
    })
    ok(afterBadAdd.list.length === 0 && !fs.existsSync(path.join(userData, 'ruleset', 'e2e-bad.yaml')), '校验失败的规则集不落设置也不写缓存')
    ok((await win.locator('.group .empty').count()) === 1, '校验失败后列表仍为空')
    await win.locator('input[aria-label="规则集名称"]').fill('e2e-rules')
    await win.locator('input[aria-label="规则集地址"]').fill(`http://127.0.0.1:${ruleSrv.port}/rules.yaml`)
    await win.locator('[aria-label="添加规则集"]').click()
    ok(await waitFor(async () => {
      try { return (await win.locator('.toast').last().innerText()).includes('已添加规则集「e2e-rules」') } catch { return false }
    }, 15000), '合法规则集下载校验后添加并热重载生效')
    const rp1 = await win.evaluate(async () => {
      const s = await window.api.getSettings()
      const c = await window.api.coreStatus()
      return { list: s.ruleProviders || [], running: !!c.running }
    })
    const p1 = rp1.list[0] || {}
    ok(rp1.list.length === 1 && p1.name === 'e2e-rules' && p1.enabled === true && p1.target === 'PROXY', '规则集设置已保存且启用')
    ok(/^[0-9a-f]{64}$/.test(String(p1.sha256)) && p1.bytes === Buffer.byteLength(ruleSrv.y1) && p1.entries === 2, '规则集元数据含 SHA-256 / 字节数 / 条目数')
    ok(p1.etag === '"e2e-v1"' && !!p1.updatedAt && !!p1.lastAttemptAt && !p1.lastError && p1.failCount === 0, '首次更新记录 ETag/时间/零失败计数')
    ok(rp1.running === true, '添加规则集后内核保持运行（热重载）')
    const cacheFile = path.join(userData, 'ruleset', 'e2e-rules.yaml')
    ok(fs.existsSync(cacheFile) && fs.readFileSync(cacheFile, 'utf-8') === ruleSrv.y1, '规则集校验通过后写入本地缓存')
    ok((fs.statSync(cacheFile).mode & 0o777) === 0o600, '规则集缓存文件权限为 0600')
    const ruleLog1 = ruleSrv.state.log.filter((x) => x.url.startsWith('/rules.yaml'))
    ok(ruleLog1.length >= 1 && !ruleLog1[0].headers['if-none-match'], '首次拉取规则集不带 If-None-Match')
    const row = () => win.locator('.row').filter({ hasText: 'e2e-rules' }).first()
    ok((await row().innerText()).includes('SHA-256 ' + String(p1.sha256).slice(0, 12)) && (await row().innerText()).includes('2 条') && (await row().innerText()).includes('校验'), '规则集行展示校验摘要/条目/校验时间')
    const cfgText1 = fs.readFileSync(path.join(userData, 'config.yaml'), 'utf-8')
    ok(/rule-providers:/.test(cfgText1) && /type: file/.test(cfgText1) && cfgText1.includes('path: ./ruleset/e2e-rules.yaml') && cfgText1.includes('RULE-SET,e2e-rules,PROXY'), '配置生成切换为 file 类型并注入 RULE-SET 引用')
    await win.locator('[aria-label="更新规则集"]').click()
    ok(await waitFor(async () => {
      try { return (await win.locator('.toast').last().innerText()).includes('规则集已是最新「e2e-rules」') } catch { return false }
    }, 10000), 'ETag 命中 304 时提示规则集已是最新')
    const ruleLog304 = ruleSrv.state.log.filter((x) => x.url.startsWith('/rules.yaml'))
    ok(ruleLog304.length >= 2 && ruleLog304[ruleLog304.length - 1].headers['if-none-match'] === '"e2e-v1"', '条件更新请求携带旧 ETag')
    const rp2 = await win.evaluate(async () => (await window.api.getSettings()).ruleProviders[0])
    ok(rp2.sha256 === p1.sha256 && rp2.updatedAt === p1.updatedAt && rp2.failCount === 0 && !rp2.lastError && fs.readFileSync(cacheFile, 'utf-8') === ruleSrv.y1, '304 复用旧缓存且不改写摘要/更新时间')
    const prev304Attempt = rp2.lastAttemptAt
    ruleSrv.state.mode = 'html'
    await win.locator('[aria-label="更新规则集"]').click()
    ok(await waitFor(async () => {
      try { const t = await win.locator('.toast').last().innerText(); return t.includes('更新失败「e2e-rules」') && t.includes('已保留旧缓存') } catch { return false }
    }, 10000), '远端返回 HTML 时更新失败并提示已保留旧缓存')
    ok(await waitFor(async () => (await row().innerText()).includes('更新失败，已保留旧缓存：') && (await row().innerText()).includes('格式校验失败'), 4000), '规则集行内展示失败原因与保留旧缓存状态')
    const rpFail = await win.evaluate(async () => {
      const s = await window.api.getSettings()
      const c = await window.api.coreStatus()
      return { p: s.ruleProviders[0], running: !!c.running }
    })
    ok(rpFail.p.sha256 === p1.sha256 && rpFail.p.bytes === p1.bytes && rpFail.p.updatedAt === p1.updatedAt, '更新失败不改写旧摘要/字节数/更新时间')
    ok(rpFail.p.failCount === 1 && /格式校验失败/.test(String(rpFail.p.lastError)) && rpFail.p.lastAttemptAt !== prev304Attempt, '更新失败记录原因/失败计数/尝试时间（可用于退避）')
    ok(fs.readFileSync(cacheFile, 'utf-8') === ruleSrv.y1 && rpFail.running === true, '更新失败保留旧缓存文件且内核继续运行')
    ok(/type: file/.test(fs.readFileSync(path.join(userData, 'config.yaml'), 'utf-8')), '失败后配置仍引用已校验的旧缓存')
    ruleSrv.state.mode = 'v2'
    await win.locator('[aria-label="更新规则集"]').click()
    ok(await waitFor(async () => {
      try { return (await win.locator('.toast').last().innerText()).includes('规则集已更新并生效「e2e-rules」') } catch { return false }
    }, 10000), '远端恢复并更新版本后规则集更新生效')
    const rp3 = await win.evaluate(async () => {
      const s = await window.api.getSettings()
      const c = await window.api.coreStatus()
      return { p: s.ruleProviders[0], running: !!c.running }
    })
    const p3 = rp3.p || {}
    ok(p3.sha256 !== p1.sha256 && p3.bytes === Buffer.byteLength(ruleSrv.y2) && p3.entries === 3 && p3.etag === '"e2e-v2"', '更新成功后摘要/字节数/条目数/ETag 全部刷新')
    ok(!p3.lastError && p3.failCount === 0 && p3.updatedAt !== p1.updatedAt && rp3.running === true, '更新成功清除失败状态并保持内核运行')
    ok(fs.readFileSync(cacheFile, 'utf-8') === ruleSrv.y2 && (await row().innerText()).includes('3 条') && (await row().innerText()).includes('SHA-256 ' + String(p3.sha256).slice(0, 12)), '新缓存落盘且界面展示新校验元数据')
    const prev = await win.evaluate(() => window.api.previewRuleProvider('e2e-rules'))
    ok(!!(prev && prev.ok && prev.source === 'cache' && prev.total === 3), '预览读取本地已校验缓存（3 条）')
    await win.locator('[aria-label="删除规则集"]').click()
    ok(await waitFor(async () => {
      try { return (await win.locator('.toast').last().innerText()).includes('已删除规则集「e2e-rules」') } catch { return false }
    }, 10000), '删除规则集热重载生效')
    const rpGone = await win.evaluate(async () => {
      const s = await window.api.getSettings()
      const c = await window.api.coreStatus()
      return { list: s.ruleProviders || [], running: !!c.running }
    })
    ok(rpGone.list.length === 0 && rpGone.running === true, '删除后规则集设置移除且内核保持运行')
    ok(!fs.existsSync(cacheFile), '删除规则集同时清理本地缓存文件')
    ok(!/rule-providers:/.test(fs.readFileSync(path.join(userData, 'config.yaml'), 'utf-8')), '删除后配置不再包含 rule-providers')

    // ---------- 16. v0.4.1：DNS 进阶配置（域名策略 / fake-ip-filter / fallback ipcidr）与往返校验 ----------
    await win.keyboard.press('Meta+k')
    ok(await waitFor(async () => (await win.locator('.gs-input').count()) === 1, 3000), '打开全局搜索进入 DNS 设置')
    await win.keyboard.type('DNS')
    await waitFor(async () => (await win.locator('.gs-item').count()) > 0, 3000)
    await win.locator('.gs-item').filter({ hasText: 'DNS' }).first().click()
    const dnsMatch = () => win.locator('input[aria-label="域名策略匹配规则"]')
    const dnsServers = () => win.locator('input[aria-label="域名策略 DNS 地址"]')
    const dnsSave = () => win.locator('button[aria-label="保存"], .nav-right, [aria-label="保存"]').first()
    ok(await waitFor(async () => (await win.locator('[aria-label="添加域名策略"]').count()) === 1 && (await win.locator('textarea[aria-label="fake-ip 过滤列表"]').count()) === 1 && (await win.locator('textarea[aria-label="回退 IP 段列表"]').count()) === 1, 8000), 'DNS 页面渲染域名策略 / fake-ip-filter / fallback ipcidr 进阶入口')
    ok((await win.locator('.policy-empty').innerText()).includes('尚未添加域名策略'), '初始域名策略为空态')
    await win.locator('[aria-label="添加域名策略"]').click()
    await dnsMatch().nth(0).fill('bad key')
    await dnsServers().nth(0).fill('223.5.5.5')
    await dnsSave().click()
    ok(await waitFor(async () => { try { const t = await win.locator('.toast').last().innerText(); return t.includes('匹配规则包含非法字符') } catch { return false } }, 5000), '非法域名策略在 UI 被拦截并给出中文原因')
    const dnsBefore = await win.evaluate(async () => (await window.api.getDns()).nameserverPolicy || null)
    ok(dnsBefore === null || Object.keys(dnsBefore).length === 0, '非法域名策略不写入设置')
    await dnsMatch().nth(0).fill('+.Example.com.')
    await dnsServers().nth(0).fill('223.5.5.5 | https://dns.google/dns-query')
    await win.locator('[aria-label="添加域名策略"]').click()
    await dnsMatch().nth(1).fill('Geosite:CN')
    await dnsServers().nth(1).fill('119.29.29.29')
    await win.locator('[aria-label="添加域名策略"]').click()
    await dnsMatch().nth(2).fill('geosite:private')
    await dnsSave().click()
    ok(await waitFor(async () => { try { const t = await win.locator('.toast').last().innerText(); return t.includes('至少填写一个 DNS 地址') } catch { return false } }, 5000), '域名策略缺 DNS 地址被拦截')
    await win.locator('[aria-label="删除域名策略"]').nth(2).click()
    await win.locator('textarea[aria-label="fake-ip 过滤列表"]').fill('*.lan\n+.custom.test\ntime.*.com')
    await win.locator('textarea[aria-label="回退 IP 段列表"]').fill('240.0.0.0/4\n10.0.0.0/8')
    await win.locator('input[aria-label="回落 DNS 编号"]').fill('cn')
    await dnsSave().click()
    ok(await waitFor(async () => { try { return (await win.locator('.toast').last().innerText()).includes('DNS 设置已保存并生效') } catch { return false } }, 12000), '合法 DNS 进阶配置保存并热重载成功')
    const dnsState1 = await win.evaluate(async () => {
      const d = await window.api.getDns()
      const c = await window.api.coreStatus()
      return { d, running: !!c.running }
    })
    const d1 = dnsState1.d
    ok(dnsState1.running === true, 'DNS 进阶配置热重载后内核保持运行')
    ok(JSON.stringify(d1.nameserverPolicy?.['+.example.com']) === JSON.stringify(['223.5.5.5', 'https://dns.google/dns-query']) && JSON.stringify(d1.nameserverPolicy?.['geosite:cn']) === JSON.stringify(['119.29.29.29']), '归一化保存 +.example.com / geosite:cn 域名策略（| 分隔兼容）')
    ok(JSON.stringify(d1.fakeIpFilter) === JSON.stringify(['*.lan', '+.custom.test', 'time.*.com']), '保存自定义 fake-ip-filter')
    ok(JSON.stringify(d1.fallbackFilterIpcidr) === JSON.stringify(['240.0.0.0/4', '10.0.0.0/8']) && d1.fallbackFilterGeoipCode === 'CN', '保存自定义 fallback ipcidr 且国家代码归一化为大写')
    const cfg1 = yaml.load(fs.readFileSync(path.join(userData, 'config.yaml'), 'utf-8'))
    ok(JSON.stringify(cfg1.dns?.['nameserver-policy']?.['+.example.com']) === JSON.stringify(['223.5.5.5', 'https://dns.google/dns-query']) && JSON.stringify(cfg1.dns?.['nameserver-policy']?.['geosite:cn']) === JSON.stringify(['119.29.29.29']), '生成的 config.yaml 透传 nameserver-policy')
    ok(JSON.stringify(cfg1.dns?.['fake-ip-filter']) === JSON.stringify(['*.lan', '+.custom.test', 'time.*.com']), '生成的 config.yaml 使用自定义 fake-ip-filter 并替换默认列表')
    ok(JSON.stringify(cfg1.dns?.['fallback-filter']?.ipcidr) === JSON.stringify(['240.0.0.0/4', '10.0.0.0/8']) && cfg1.dns?.['fallback-filter']?.['geoip-code'] === 'CN', '生成的 config.yaml 透传 fallback ipcidr 与 geoip-code')
    ok(await waitFor(async () => { try { return !(await win.locator('.toast').innerText()).includes('DNS 设置已保存并生效') } catch { return true } }, 6000), '保存提示自动消失')
    // 重新进入 DNS 页面：回填不丢字段，再原样保存一次，验证往返一致
    await win.keyboard.press('Meta+k')
    ok(await waitFor(async () => (await win.locator('.gs-input').count()) === 1, 3000), '重新打开全局搜索')
    await win.keyboard.type('DNS')
    await waitFor(async () => (await win.locator('.gs-item').count()) > 0, 3000)
    await win.locator('.gs-item').filter({ hasText: 'DNS' }).first().click()
    ok(await waitFor(async () => (await dnsMatch().count()) === 2, 8000), '重新进入 DNS 页恢复 2 条域名策略')
    ok((await dnsMatch().nth(0).inputValue()) === '+.example.com' && (await dnsServers().nth(0).inputValue()) === '223.5.5.5, https://dns.google/dns-query' && (await dnsMatch().nth(1).inputValue()) === 'geosite:cn' && (await dnsServers().nth(1).inputValue()) === '119.29.29.29', '域名策略匹配规则与 DNS 回填不丢字段')
    ok((await win.locator('textarea[aria-label="fake-ip 过滤列表"]').inputValue()).includes('+.custom.test') && (await win.locator('textarea[aria-label="回退 IP 段列表"]').inputValue()).includes('10.0.0.0/8'), 'fake-ip 过滤与回退 IP 段回填不丢字段')
    await dnsSave().click()
    ok(await waitFor(async () => { try { return (await win.locator('.toast').last().innerText()).includes('DNS 设置已保存并生效') } catch { return false } }, 12000), '不改参数再次保存成功')
    const dnsState2 = await win.evaluate(async () => {
      const d = await window.api.getDns()
      const c = await window.api.coreStatus()
      return { d, running: !!c.running }
    })
    let roundtripSame = true
    try { assert.deepStrictEqual(dnsState2.d, d1) } catch { roundtripSame = false }
    ok(roundtripSame && dnsState2.running === true, '重新加载页面后再次保存：DNS 设置所有字段往返一致且内核保持运行')
    const badIpc = await win.evaluate(async () => {
      try { await window.api.setDns({ nameserverPolicy: { 'bad key': ['223.5.5.5'] } }); return 'accepted' } catch (e) { return String(e?.message || e) }
    })
    ok(badIpc.includes('域名策略') || badIpc.includes('匹配规则'), '主进程 dns:set 也拒绝非法域名策略')
    const dnsAfterBad = await win.evaluate(async () => await window.api.getDns())
    let badKept = true
    try { assert.deepStrictEqual(dnsAfterBad, d1) } catch { badKept = false }
    ok(badKept, '主进程拒绝非法配置后设置保持不变')
    // 清空 fake-ip-filter / fallback ipcidr 保存：回退默认保护列表与默认 IP 段
    await waitFor(async () => { try { return !(await win.locator('.toast').innerText()).includes('DNS 设置已保存并生效') } catch { return true } }, 6000)
    await win.locator('textarea[aria-label="fake-ip 过滤列表"]').fill('')
    await win.locator('textarea[aria-label="回退 IP 段列表"]').fill('')
    await dnsSave().click()
    ok(await waitFor(async () => { try { return (await win.locator('.toast').last().innerText()).includes('DNS 设置已保存并生效') } catch { return false } }, 12000), '清空进阶列表后保存成功')
    const dnsDefault = await win.evaluate(async () => {
      const d = await window.api.getDns()
      const c = await window.api.coreStatus()
      return { d, running: !!c.running }
    })
    ok(Array.isArray(dnsDefault.d.fakeIpFilter) && dnsDefault.d.fakeIpFilter.length === 0 && Array.isArray(dnsDefault.d.fallbackFilterIpcidr) && dnsDefault.d.fallbackFilterIpcidr.length === 0 && dnsDefault.running === true, '清空后保存为空列表且内核保持运行')
    const cfg2 = yaml.load(fs.readFileSync(path.join(userData, 'config.yaml'), 'utf-8'))
    ok(Array.isArray(cfg2.dns?.['fake-ip-filter']) && cfg2.dns['fake-ip-filter'].length === 9 && cfg2.dns['fake-ip-filter'].includes('*.msftconnecttest.com'), '空 fake-ip-filter 回退内置 9 项默认保护列表')
    ok(JSON.stringify(cfg2.dns?.['fallback-filter']?.ipcidr) === JSON.stringify(['240.0.0.0/4']), '空 fallback ipcidr 回退默认 240.0.0.0/4')
    ok(JSON.stringify(cfg2.dns?.['nameserver-policy']?.['geosite:cn']) === JSON.stringify(['119.29.29.29']), '清空过滤列表后域名策略仍保留')

    // ---------- 17. v0.4.2 事件驱动场景监听 + 长稳监测 ----------
    await win.evaluate(() => window.api.setMode('rule'))
    await win.keyboard.press('Meta+k')
    ok(await waitFor(async () => (await win.locator('.gs-input').count()) === 1, 3000), '打开全局搜索进入场景页')
    await win.keyboard.type('场景')
    await waitFor(async () => (await win.locator('.gs-item').count()) > 0, 3000)
    await win.locator('.gs-item').filter({ hasText: '场景' }).first().click()
    ok(await waitFor(async () => (await win.locator('.screen').innerText()).includes('网络路径监听'), 8000), '场景页渲染事件驱动监听状态')
    const sceneTxt0 = await win.locator('.screen').innerText()
    ok(sceneTxt0.includes('事件驱动') && sceneTxt0.includes('每 60 秒兜底复核'), '场景页展示事件驱动与 60 秒兜底复核说明')
    ok(!sceneTxt0.includes('每 10 秒检测一次网络变化'), '场景页不再显示旧 10 秒轮询文案')
    // UI 新建默认场景
    await win.locator('[aria-label="添加场景"]').click()
    ok(await waitFor(async () => (await win.locator('input[aria-label="场景名称"]').count()) === 1, 4000), '打开新建场景编辑器')
    await win.locator('input[aria-label="场景名称"]').fill('E2E 默认场景')
    await win.locator('[aria-label="默认场景"]').click()
    await win.locator('[aria-label="保存场景"]').click()
    ok(await waitFor(async () => { try { return (await win.locator('.toast').last().innerText()).includes('场景已保存：E2E 默认场景') } catch { return false } }, 8000), '通过场景页保存默认场景成功')
    ok(await waitFor(async () => (await win.locator('.screen').innerText()).includes('E2E 默认场景'), 5000), '场景列表显示新建场景')
    const modeRuleState = await win.evaluate(async () => await window.api.netScenesState())
    ok(modeRuleState.mode === 'rule' && modeRuleState.watch && modeRuleState.watch.active === false && modeRuleState.watch.route === null, '普通模式不启用场景监听（无 route monitor 子进程）')
    // 切到场景模式：事件监听应立即启动真实 route 子进程
    await win.evaluate(() => window.api.setMode('scene'))
    const sceneWatch = await win.evaluate(async () => await window.api.netScenesState())
    ok(sceneWatch.mode === 'scene' && sceneWatch.watch && sceneWatch.watch.active === true && sceneWatch.watch.eventSource === 'route-monitor', '场景模式启用事件驱动监听')
    ok(!!(sceneWatch.watch && sceneWatch.watch.route && sceneWatch.watch.route.running && sceneWatch.watch.route.pid > 0 && sceneWatch.watch.route.starts >= 1), 'route monitor 子进程已启动（PID ' + (sceneWatch.watch?.route?.pid || 0) + '）')
    const routePid = Number(sceneWatch.watch?.route?.pid || 0)
    let routeAlive = false
    try { process.kill(routePid, 0); routeAlive = true } catch { routeAlive = false }
    ok(routeAlive, 'route monitor 子进程真实存活')
    ok(sceneWatch.activeSceneName === 'E2E 默认场景' && sceneWatch.effectiveMode === 'rule', '场景模式命中新建的默认场景（生效路由：配置）')
    await win.locator('[aria-label="刷新当前网络"]').click()
    ok(await waitFor(async () => { const t = await win.locator('.screen').innerText(); return t.includes('运行中（PID ' + routePid + '）') && t.includes('监听中') }, 6000), '场景页显示监听运行中与 PID')
    ok(await waitFor(async () => { const t = await win.locator('.screen').innerText(); return t.includes('已触发 0 次') || t.includes('已触发') }, 3000), '场景页显示触发计数与最近触发')
    // 切回普通模式：监听子进程必须立刻退出，不常驻
    await win.evaluate(() => window.api.setMode('rule'))
    const ruleAgain = await win.evaluate(async () => await window.api.netScenesState())
    ok(ruleAgain.mode === 'rule' && ruleAgain.watch && ruleAgain.watch.active === false && ruleAgain.watch.route === null, '切回普通模式后监听状态清空')
    ok(await waitFor(() => { try { process.kill(routePid, 0); return false } catch { return true } }, 4000), '切回普通模式后 route monitor 子进程已退出（无残留）')
    await win.locator('[aria-label="刷新当前网络"]').click()
    ok(await waitFor(async () => { const t = await win.locator('.screen').innerText(); return t.includes('已停止') && t.includes('未监听') }, 5000), '场景页恢复「已停止 / 未监听」状态')
    // 长稳监测：已采样、落盘 0600、摘要字段完整
    const soak1 = await win.evaluate(async () => await window.api.soakStats())
    ok(soak1 && soak1.enabled === true && soak1.intervalSec === 60 && soak1.retentionHours === 72 && soak1.maxSamples === 4320, '长稳监测已启用（60 秒采样 / 72 小时 / 4320 条上限）')
    ok(soak1.samples >= 1 && soak1.rssLast > 0 && soak1.rssAvg > 0 && soak1.handlesLast >= 0 && Array.isArray(soak1.recent), '长稳摘要包含采样数、RSS、句柄与最近样本')
    ok(typeof soak1.file === 'string' && soak1.file.endsWith('soak-stats.json') && fs.existsSync(soak1.file), '长稳数据已落盘 soak-stats.json')
    if (fs.existsSync(soak1.file)) {
      const soakMode = fs.statSync(soak1.file).mode & 0o777
      ok(soakMode === 0o600, '长稳数据文件权限为 0600（实际 ' + soakMode.toString(8) + '）')
      const soakDisk = JSON.parse(fs.readFileSync(soak1.file, 'utf-8'))
      ok(soakDisk.version === 1 && Array.isArray(soakDisk.samples) && soakDisk.samples.length >= 1 && soakDisk.samples.length <= 4320, '长稳落盘 JSON 可解析且样本数在 72 小时上限内')
    }
    // 设置页「长稳监测」展示
    await win.locator('.tab').nth(3).click()
    ok(await waitFor(async () => (await win.locator('[aria-label="长稳监测"]').count()) === 1, 8000), '设置页渲染「长稳监测」行')
    ok(await waitFor(async () => { const t = await win.locator('[aria-label="长稳监测"]').innerText(); return t.includes('采样') && t.includes('MB') && (t.includes('稳定') || t.includes('需关注')) }, 6000), '设置页显示采样数、内存与稳定性状态')

    // ---------- 18. v0.7.0 隐私与安全：断网保护 / 泄漏演练 / 全局快捷键 / 菜单栏速率 / Profiles 补段 ----------
    ok(await waitFor(async () => (await win.locator('[aria-label="断网保护开关"]').count()) === 1, 6000), '设置页渲染「隐私与安全」分组与断网保护开关')
    const ks0 = await win.evaluate(async () => await window.api.killSwitchStatus())
    ok(ks0.enabled === false && ks0.listening === false && ks0.wantEngage === false, '断网保护默认关闭且未监听')

    // 18.1 菜单栏实时速率：默认开启显示 ↑/↓，开关关闭后清空，再开恢复
    ok(await waitFor(async () => {
      const st = await win.evaluate(async () => await window.api.shortcutStatus())
      return st.traySpeed === true && typeof st.trayTitle === 'string' && st.trayTitle.includes('↑') && st.trayTitle.includes('↓')
    }, 15000), '菜单栏实时速率标题显示 ↑/↓')
    const trayTitleOn = await win.evaluate(async () => (await window.api.shortcutStatus()).trayTitle)
    await win.locator('[aria-label="菜单栏速率开关"]').click()
    ok(await waitFor(async () => {
      const st = await win.evaluate(async () => await window.api.shortcutStatus())
      return st.traySpeed === false && st.trayTitle === ''
    }, 6000), '关闭菜单栏速率后标题清空')
    await win.locator('[aria-label="菜单栏速率开关"]').click()
    ok(await waitFor(async () => {
      const st = await win.evaluate(async () => await window.api.shortcutStatus())
      return st.traySpeed === true && st.trayTitle.includes('↑')
    }, 8000), '重新开启菜单栏速率后标题恢复（' + trayTitleOn + '）')

    // 18.2 全局快捷键：非法值主进程拒绝 + UI 保存启用并真实注册
    const badSc = await win.evaluate(async () => {
      try { await window.api.setSettings({ shortcuts: { enable: true, showWindow: 'R' } }); return 'accepted' }
      catch (e) { return String(e && e.message || e) }
    })
    ok(badSc !== 'accepted' && /快捷键|修饰键|主键/.test(badSc), '非法快捷键（无修饰键）被主进程拒绝：' + badSc)
    ok((await win.evaluate(async () => !!(await window.api.getSettings()).shortcuts?.enable)) === false, '非法快捷键不写入设置')
    await win.locator('[aria-label="全局快捷键"]').click()
    ok(await waitFor(async () => (await win.locator('[aria-label="启用全局快捷键"]').count()) === 1, 4000), '打开全局快捷键设置弹层')
    await win.locator('[aria-label="启用全局快捷键"]').click()
    await win.locator('[aria-label="显示主窗口快捷键"]').fill('Option+Command+R')
    await win.locator('[aria-label="连接或断开快捷键"]').fill('Option+Command+C')
    await win.locator('[aria-label="保存快捷键"]').click()
    ok(await waitFor(async () => { try { return (await win.locator('.toast').last().innerText()).includes('快捷键已保存') } catch { return false } }, 5000), '保存全局快捷键成功')
    const sc1 = await win.evaluate(async () => await window.api.shortcutStatus())
    const okMap = {}
    for (const r of (sc1.registered || [])) okMap[r.action] = r.ok
    ok(sc1.settings && sc1.settings.enable === true && sc1.settings.showWindow === 'Command+Option+R' && sc1.settings.toggleConnection === 'Command+Option+C', '快捷键设置已持久化并规范化（Option+Command+R → Command+Option+R）')
    ok(okMap.showWindow === true && okMap.toggleConnection === true, '显示窗口/连接切换快捷键已向系统注册（registered=' + JSON.stringify(sc1.registered) + '）')
    await win.locator('[aria-label="取消"]').click()
    ok(await waitFor(async () => (await win.locator('[aria-label="启用全局快捷键"]').count()) === 0, 3000), '关闭快捷键弹层')

    // 18.3 Profiles .conf 补段：创建含 5 类补段的配置，preview 返回合并结果与 counts
    const confTest = await win.evaluate(async () => {
      const confText = [
        '[Rule]',
        'DOMAIN-SUFFIX,e2e-conf.example,DIRECT',
        '',
        '[URL Rewrite]',
        '^https?://e2e-conf\\.com/ 302 https://e2e.example/',
        '',
        '[Header Rewrite]',
        '^https?://e2e-conf\\.com/ http-request header-add X-E2E 1',
        '',
        '[Body Rewrite]',
        'http-response ^https?://e2e-conf\\.com/ "a" "b"',
        '',
        '[Map Local]',
        '^https?://e2e-conf\\.com/ text "hi e2e"',
        '',
        '[Script]',
        'type=http-request,script-path=/tmp/e2e-conf.js,pattern=^https?://e2e-conf\\.com/,engine=jsc'
      ].join('\n')
      const c = await window.api.createProfile({ name: 'E2E CONF', content: confText })
      if (!c || !c.ok) return { ok: false, step: 'create', msg: c && c.message }
      const pv = await window.api.previewProfile(c.profile.id)
      const d = await window.api.deleteProfile(c.profile.id)
      return { ok: true, pvOk: !!pv.ok, counts: pv.counts || {}, delOk: !!d }
    })
    ok(confTest.ok && confTest.pvOk && confTest.delOk, 'Profiles .conf 补段：创建/预览/删除闭环成功')
    ok(confTest.counts && confTest.counts.rules >= 1 && confTest.counts.urlRewrites >= 1 && confTest.counts.headerRewrites >= 1 && confTest.counts.bodyRewrites >= 1 && confTest.counts.mapLocals >= 1 && confTest.counts.scripts >= 1, 'Profiles preview counts 识别 5 类补段与规则：' + JSON.stringify(confTest.counts))

    // 18.4 泄漏演练：设置页入口打开弹层并自动真实探测（直连 + 假节点代理 + DNS + WebRTC）
    await win.locator('[aria-label="泄漏演练"]').first().click()
    ok(await waitFor(async () => (await win.locator('[aria-label="开始泄漏演练"]').count()) === 1, 6000), '点击「泄漏演练」打开演练弹层并开始')
    ok(await waitFor(async () => (await win.locator('.ld-card[data-report-grade]').count()) === 1, 60000), '泄漏演练完成并渲染报告卡（真实网络探测）')
    const ld = await win.evaluate(() => {
      const card = document.querySelector('.ld-card[data-report-grade]')
      const checks = Array.from(document.querySelectorAll('.ld-check[data-check-id]')).map((el) => ({
        id: el.getAttribute('data-check-id'),
        status: el.getAttribute('data-status'),
        text: ((el.querySelector('.ld-check-title')?.textContent || '') + ' ' + (el.querySelector('.row-sub')?.textContent || '')).trim()
      }))
      return {
        grade: card ? card.getAttribute('data-report-grade') : '',
        score: (card?.querySelector('.ld-score')?.textContent || '').trim(),
        summary: (card?.querySelector('.ld-summary')?.textContent || '').trim(),
        checks,
        historyCount: document.querySelectorAll('.ld-h-item').length,
        emptyVisible: !!document.querySelector('.ld-empty')
      }
    })
    ok(['ok', 'warn', 'fail'].includes(ld.grade) && /^\d+ 分$/.test(ld.score) && ld.summary.length > 0, '报告卡展示等级/评分/摘要：' + ld.grade + ' · ' + ld.score + ' · ' + ld.summary)
    ok(ld.checks.length === 6 && ['policy', 'exit-consistency', 'dns-leak', 'dns-policy', 'ipv6-leak', 'webrtc'].every((id) => ld.checks.some((c) => c.id === id)), '报告包含 6 项检查（系统接管/出口一致性/DNS 出口/DNS 策略/IPv6/WebRTC）')
    ok(ld.checks.every((c) => ['pass', 'warn', 'fail', 'skip'].includes(c.status) && c.text.length > 0), '6 项检查均有状态与说明：' + ld.checks.map((c) => c.id + '=' + c.status).join(', '))
    ok(ld.historyCount === 1 && !ld.emptyVisible, '演练历史出现 1 条并隐藏空态')
    const leakHistory = await win.evaluate(async () => await window.api.leakDrillHistory())
    ok(Array.isArray(leakHistory) && leakHistory.length === 1 && leakHistory[0].grade === ld.grade && leakHistory[0].summary === ld.summary, '主进程演练历史可读取并与界面一致')
    const leakFile = path.join(userData, 'leak-reports.json')
    ok(fs.existsSync(leakFile) && (fs.statSync(leakFile).mode & 0o777) === 0o600, 'leak-reports.json 已落盘且权限 0600')
    const mdText = await win.evaluate(async (id) => await window.api.leakDrillMarkdown(id), leakHistory[0].id)
    ok(typeof mdText === 'string' && mdText.startsWith('# 隐私泄漏演练报告') && mdText.includes('评分 ' + leakHistory[0].score) && mdText.includes('| 检查项 | 状态 | 说明 | 证据 |'), 'Markdown 报告格式完整（长度 ' + (mdText ? mdText.length : 0) + '）')
    await win.locator('[aria-label="复制演练报告"]').click()
    ok(await waitFor(async () => { try { return (await win.locator('.toast').last().innerText()).includes('已复制 Markdown 报告') } catch { return false } }, 4000), '复制 Markdown 报告成功（剪贴板写入）')
    await win.locator('.ld-h-item').first().click()
    ok((await win.locator('.ld-h-item').first().getAttribute('class') || '').includes('active'), '点击历史项可切换选中报告')
    await win.locator('.sr-sheet-mask').first().click({ position: { x: 6, y: 6 } })
    ok(await waitFor(async () => (await win.locator('.ld-card[data-report-grade]').count()) === 0, 4000), '点击遮罩关闭泄漏演练弹层')

    // 18.5 数据页「隐私与安全」卡片：展示最近一次结果，入口可再次打开并清空历史
    await win.locator('.tab[aria-label="数据"]').click()
    ok(await waitFor(async () => (await win.locator('[aria-label="打开泄漏演练"]').count()) === 1, 8000), '数据页渲染泄漏演练卡片入口')
    ok(await waitFor(async () => /最近 (通过|有提醒|发现风险) · \d+ 分 · \d{2}:\d{2}/.test(await win.locator('.screen').innerText()), 5000), '数据页展示最近一次演练结果（等级 · 分数 · 时间）')
    await win.locator('[aria-label="打开泄漏演练"]').click()
    ok(await waitFor(async () => (await win.locator('.ld-card[data-report-grade]').count()) === 1, 6000), '数据页入口打开演练弹层并展示历史报告')
    await win.locator('[aria-label="清空演练历史"]').click()
    ok(await waitFor(async () => (await win.locator('[aria-label="再次点击确认清空"]').count()) === 1, 3000), '清空历史需二次确认')
    await win.locator('[aria-label="再次点击确认清空"]').click()
    ok(await waitFor(async () => { const t = await win.locator('.ld-empty').innerText().catch(() => ''); return t.includes('还没有演练记录') }, 5000), '二次确认后历史清空并显示空态')
    const leakAfterClear = await win.evaluate(async () => await window.api.leakDrillHistory())
    ok(Array.isArray(leakAfterClear) && leakAfterClear.length === 0 && !fs.existsSync(leakFile), '清空后主进程历史为空且存档文件已删除')
    await win.locator('.sr-sheet-mask').first().click({ position: { x: 6, y: 6 } })
    await waitFor(async () => (await win.locator('.ld-card[data-report-grade]').count()) === 0, 4000)

    // 18.6 断网保护：隔离环境把 sysProxyOn 仅作为策略输入；SIGKILL 内核 → 阻断回环端口 → 自动重启解除
    await win.locator('.tab[aria-label="设置"]').click()
    ok(await waitFor(async () => (await win.locator('[aria-label="断网保护开关"]').count()) === 1, 6000), '返回设置页')
    await win.evaluate(async () => { await window.api.setSettings({ sysProxyOn: true }) })
    await win.locator('[aria-label="断网保护开关"]').click()
    ok(await waitFor(async () => {
      const st = await win.evaluate(async () => ({ s: await window.api.getSettings(), k: await window.api.killSwitchStatus() }))
      return st.s.killSwitch?.enable === true && st.k.enabled === true && st.k.listening === false && st.k.wantEngage === false
    }, 5000), '在设置页打开断网保护开关并落盘（未崩溃时不监听）')
    const preCrash = await win.evaluate(async () => await window.api.coreStatus())
    ok(preCrash.running === true && preCrash.pid > 0, '崩溃前内核运行中（PID ' + preCrash.pid + '）')
    const corePid = preCrash.pid
    process.kill(corePid, 'SIGKILL')
    const ksEngaged = await waitFor(async () => {
      const st = await win.evaluate(async () => await window.api.killSwitchStatus())
      return st.listening === true && st.wantEngage === true && st.port === 17897
    }, 6000)
    ok(ksEngaged, '内核被 SIGKILL 后断网保护立即占用回环端口 17897（fail-closed）')
    ok(await waitFor(async () => (await win.locator('[aria-label="断网保护已生效"]').count()) === 1, 1400), '设置页出现「断网保护已生效」警示条')
    const ksProbe = await new Promise((resolve) => {
      const s = require('net').connect({ host: '127.0.0.1', port: 17897 })
      let got = ''
      let settled = false
      const t0 = Date.now()
      const fin = (r) => { if (!settled) { settled = true; try { s.destroy() } catch { /* ignore */ } resolve(r) } }
      s.on('connect', () => { try { s.write('GET http://example.com/ HTTP/1.1\r\nHost: example.com\r\n\r\n') } catch { /* ignore */ } })
      s.on('data', (d) => { got += d.toString() })
      s.on('end', () => fin({ closed: true, got, ms: Date.now() - t0 }))
      s.on('close', () => fin({ closed: true, got, ms: Date.now() - t0 }))
      s.on('error', (e) => fin({ closed: true, error: e.code, got, ms: Date.now() - t0 }))
      setTimeout(() => fin({ closed: false, got, ms: Date.now() - t0 }), 1500)
    })
    ok(ksProbe.closed === true && ksProbe.got === '' && ksProbe.ms < 1200, '断网保护期间发往 17897 的连接被立即断开且不回传任何字节（' + JSON.stringify(ksProbe) + '）')
    const ksBlocked = await win.evaluate(async () => await window.api.killSwitchStatus())
    ok(ksBlocked.blockedCount >= 1, '断网保护阻断计数已累加（blockedCount=' + ksBlocked.blockedCount + '）')
    const ksRecovered = await waitFor(async () => {
      const st = await win.evaluate(async () => {
        const c = await window.api.coreStatus()
        const k = await window.api.killSwitchStatus()
        return { running: !!c.running, pid: c.pid, wantEngage: k.wantEngage, listening: k.listening }
      })
      return st.running === true && st.pid && st.pid !== corePid && st.wantEngage === false && st.listening === false
    }, 38000)
    ok(ksRecovered, '内核自动重启（新 PID）并解除断网保护，端口归还内核')
    ok(await waitFor(async () => (await win.locator('[aria-label="断网保护已生效"]').count()) === 0, 5000), '内核恢复后设置页警示条消失')
    const coreAfterCrash = await win.evaluate(async () => await window.api.coreStatus())
    ok(coreAfterCrash.running === true && coreAfterCrash.pid !== corePid, '崩溃恢复后内核以新 PID 运行（' + corePid + ' → ' + coreAfterCrash.pid + '）')
    const ksRecoverNoop = await win.evaluate(async () => await window.api.killSwitchRecover())
    ok(ksRecoverNoop && ksRecoverNoop.ok === true && String(ksRecoverNoop.message || '').includes('未处于断网保护'), '未生效时调用恢复接口为幂等 no-op')
    await win.locator('[aria-label="断网保护开关"]').click()
    ok(await waitFor(async () => {
      const st = await win.evaluate(async () => ({ s: await window.api.getSettings(), k: await window.api.killSwitchStatus() }))
      return st.s.killSwitch?.enable === false && st.k.enabled === false
    }, 5000), '在设置页关闭断网保护开关并落盘')
    await win.evaluate(async () => { await window.api.setSettings({ sysProxyOn: false }) })
    ok((await win.evaluate(async () => !!(await window.api.getSettings()).sysProxyOn)) === false, '还原 sysProxyOn=false（隔离设置收尾）')
    const ksOff = await win.evaluate(async () => await window.api.killSwitchStatus())
    ok(ksOff.enabled === false && ksOff.listening === false && ksOff.wantEngage === false, '收尾后断网保护处于关闭且未监听状态')

    // 退出应用：监听子进程必须自动回收（不因开了场景监听而残留后台）
    await win.evaluate(() => window.api.setMode('scene'))
    const quitWatch = await win.evaluate(async () => await window.api.netScenesState())
    const quitPid = Number(quitWatch.watch?.route?.pid || 0)
    let quitPidAlive = false
    try { process.kill(quitPid, 0); quitPidAlive = quitPid > 0 } catch { quitPidAlive = false }
    ok(quitWatch.watch?.route?.running === true && quitPidAlive, '退出前场景监听子进程正在运行（PID ' + quitPid + '）')
    await app.close(); app = null
    ok(await waitFor(() => { try { process.kill(quitPid, 0); return false } catch { return true } }, 5000), '退出应用后监听子进程自动回收（零残留）')
    ok(!fs.existsSync(path.join(userData, 'soak-stats.json')) || JSON.parse(fs.readFileSync(path.join(userData, 'soak-stats.json'), 'utf-8')).samples.length >= 1, '退出时长稳数据完整落盘')

    console.log(`PASS=${pass} FAIL=${fail}`)
    if (fail) {
      console.log('失败项：\n - ' + failures.join('\n - '))
      process.exitCode = 1
    }
  } catch (e) {
    console.error('E2E 异常：', (e && e.stack) || e)
    process.exitCode = 1
  } finally {
    try { if (app) await app.close() } catch { /* ignore */ }
    try { if (subSrv) subSrv.server.close() } catch { /* ignore */ }
    try { if (ruleSrv) ruleSrv.server.close() } catch { /* ignore */ }
    try { if (ruleSrv) ruleSrv.server.closeAllConnections?.() } catch { /* ignore */ }
    try { fs.rmSync(userData, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})()