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
  const server = http.createServer((req, res) => {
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
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })))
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
  try {
    subSrv = await startSubServer()
    app = await electron.launch({
      args: [root, '--user-data-dir=' + userData, '--disable-gpu'],
      cwd: root,
      env: { ...process.env, NODE_ENV: 'production', IMROCKET_E2E: '1' },
      timeout: 30000,
    })
    const win = await app.firstWindow({ timeout: 20000 })
    await win.waitForLoadState('domcontentloaded')

    // ---------- 1. 启动与基础导航 ----------
    ok(await waitFor(async () => (await win.locator('.tab').count()) === 4), '主窗口渲染 4 个底部 Tab')
    const apiKeys = await win.evaluate(() => Object.keys(window.api || {}).length)
    ok(apiKeys > 140, `preload 暴露 API 数量 = ${apiKeys}`)
    ok(await waitFor(async () => (await win.locator('.tab.active').innerText()).includes('首页')), '默认停留在首页')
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

    // ---------- 5. 宽屏布局 ----------
    const widthBefore = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds().width)
    await win.locator('[aria-label="宽屏布局开关"]').click()
    const wideOk = await waitFor(async () => {
      const w = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds().width)
      const cls = await win.evaluate(() => document.querySelector('.app-shell')?.classList.contains('wide'))
      return w > 700 && cls
    }, 4000)
    ok(wideOk && widthBefore <= 480, `宽屏布局：窗口 ${widthBefore} → 960 并启用 .wide`)
    await win.locator('[aria-label="宽屏布局开关"]').click()
    ok(await waitFor(async () => (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds().width)) <= 480, 4000), '关闭宽屏恢复 424 宽')

    // ---------- 6. 界面语言 ----------
    await win.locator('select[aria-label="界面语言"], select[aria-label="Language"]').selectOption('en')
    ok(await waitFor(async () => (await win.locator('.tab-label').first().innerText()) === 'Home', 4000), '切换英文：Tab 文案变 Home')
    await win.locator('select[aria-label="界面语言"], select[aria-label="Language"]').selectOption('zh')
    ok(await waitFor(async () => (await win.locator('.tab-label').first().innerText()) === '首页', 4000), '切回中文：Tab 文案恢复首页')

    // ---------- 7. 诊断包导出 ----------
    await win.locator('[aria-label="导出诊断包"]').first().click()
    ok(await waitFor(async () => (await win.locator('.toast').innerText()).includes('诊断包已导出'), 5000), '导出诊断包提示')
    const diagDir = path.join(userData, 'diagnostics')
    const zips = fs.existsSync(diagDir) ? fs.readdirSync(diagDir).filter((f) => f.endsWith('.zip')) : []
    ok(zips.length > 0, '诊断包 zip 已生成：' + (zips[0] || '无'))
    if (zips.length) {
      const zipPath = path.join(diagDir, zips[0])
      const jsonText = execFileSync('/usr/bin/unzip', ['-p', zipPath, '*diagnostic.json'], { encoding: 'utf-8', maxBuffer: 8 * 1024 * 1024 })
      const diag = JSON.parse(jsonText)
      ok(!!diag.app && !!diag.app.version && !!diag.settings, '诊断包含应用版本与设置摘要')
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

    // ---------- 11. 返回首页 + 遮罩点击关闭弹层 ----------
    await win.locator('.tab').nth(0).click()
    ok(await waitFor(async () => (await win.locator('.tab.active').innerText()).includes('首页'), 3000), 'Tab 返回首页正常')
    await win.locator('[aria-label="测试全部节点延迟"]').click()
    await pause(300)
    await win.locator('[aria-label="更多操作"]').click()
    ok(await waitFor(async () => (await win.locator('.sr-sheet-mask').count()) > 0, 3000), '首页「更多操作」打开弹层')
    await win.locator('.sr-sheet-mask').click({ position: { x: 8, y: 8 } })
    ok(await waitFor(async () => (await win.locator('.sr-sheet-mask').count()) === 0, 3000), '点击遮罩关闭弹层')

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
    try { fs.rmSync(userData, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})()