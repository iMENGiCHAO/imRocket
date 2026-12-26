#!/usr/bin/env node
/* v0.9.2 交互打磨门禁：紧凑 Toast / 开机自启与 TUN 提示收敛 / 动效与权限边界 */
const fs = require('node:fs')
const path = require('node:path')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
async function test(n, fn) { try { await fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; failures.push(n + ': ' + e.message); console.log('  FAIL ' + n + ' -> ' + e.message) } }
const read = (p) => fs.readFileSync(path.join(base, p), 'utf-8')

;(async () => {
  const stateSrc = read('src/renderer/src/state.ts')
  const appSrc = read('src/renderer/src/App.vue')
  const settingsSrc = read('src/renderer/src/views/SettingsView.vue')
  const css = read('src/renderer/src/style.css')
  const adminSrc = read('src/main/admin-auth.ts')
  const dict = read('src/renderer/src/i18n-dict.ts')

  console.log('\n== A. 紧凑胶囊 Toast：不撑大提示框 ==')
  await test('Toast 状态包含 kind/id/action/duration/paused，且 loading 不自动消失', () => {
    for (const k of ['toastKind', 'toastId', 'toastAction', 'toastDuration', 'toastPaused']) ok(stateSrc.includes(k), '缺少 ' + k)
    ok(stateSrc.includes("opts.kind === 'loading'") || stateSrc.includes("kind === 'loading' ? 0"), 'loading 应常驻')
    ok(stateSrc.includes('pauseToast') && stateSrc.includes('resumeToast') && stateSrc.includes('runToastAction'), '缺少暂停/恢复/动作入口')
  })
  await test('App 使用 Transition + 图标 + 进度条 + 操作按钮 + 无障碍属性', () => {
    ok(appSrc.includes('<Transition name="toast"'), '缺少 toast Transition')
    ok(appSrc.includes('toast-icon') && appSrc.includes('toast-progress') && appSrc.includes('toast-action'), '缺少结构化 toast 元素')
    ok(appSrc.includes('role="status" aria-live="polite"'), '缺少状态无障碍属性')
    ok(appSrc.includes('@mouseenter="pauseToast"') && appSrc.includes('@mouseleave="resumeToast"'), '缺少悬停暂停')
    ok(appSrc.includes(':aria-label="S.toastAction.label"'), '操作按钮缺少 aria-label')
  })
  await test('CSS 限制胶囊宽度、单行省略、入场回弹与减少动效', () => {
    ok(/max-width:\s*min\(380px,\s*calc\(100% - 40px\)\)/.test(css), 'max-width 未收敛')
    ok(/\.toast-text\s*\{[^}]*text-overflow:\s*ellipsis/s.test(css), 'toast 文本未单行省略')
    ok(css.includes('.toast-enter-active') && css.includes('.toast-enter-from'), '缺少入场动效')
    ok(/\.toast\s*\{[^}]*box-sizing:\s*border-box/s.test(css), 'toast 未使用 border-box，会导致实际高度/宽度超出设计值')
    ok(css.includes('bottom: calc(102px + env(safe-area-inset-bottom, 0px))'), 'toast 底部未避开 tabbar')
    ok(/\.autostart-state\s*\{[^}]*flex-wrap:\s*nowrap/s.test(css) && /\.autostart-status-text\s*\{[^}]*text-overflow:\s*ellipsis/s.test(css), '自启动状态行未保持单行省略')
    ok(css.includes('prefers-reduced-motion') && css.includes('.toast-progress, .toast-spin, .mini-spinner'), '减少动效未覆盖 toast')
    ok(css.includes('.ios-switch:not(:disabled):active::after') && css.includes('@keyframes switch-busy'), '开关按压缩放/busy 动效缺失')
  })

  console.log('\n== B. 开机自启：短提示 + 去系统设置动作 ==')
  await test('toggleAutoStart 有防连点 busy，不把长状态文案整段塞进 toast', () => {
    ok(settingsSrc.includes('autoStartBusy'), '缺少 autoStartBusy')
    ok(!/toast\(autoStartState\.value\.message/.test(settingsSrc), '不应再把长 message 整段 toast')
    ok(settingsSrc.includes("toast('已开启登录时自动启动'"), '缺少开启成功短提示')
    ok(settingsSrc.includes("toast('已关闭登录时自动启动'"), '缺少关闭短提示')
    ok(settingsSrc.includes("toast('需在系统设置中允许登录项'") && settingsSrc.includes("actionLabel: '打开设置'"), '待批准状态缺少短提示/动作')
    ok(settingsSrc.includes('status === \'not-found\'') && settingsSrc.includes("toast('请在系统设置中添加登录项'"), 'not-found 提示缺失')
  })

  console.log('\n== C. TUN：进度只留一句，不再用长段文字撑高界面 ==')
  await test('点击 TUN 发 loading 短提示，成功/失败提示短句', () => {
    ok(stateSrc.includes("toast('等待管理员授权…', { kind: 'loading' })"), '缺少加载短提示')
    ok(!stateSrc.includes('首次开启虚拟网卡模式需要电脑管理员密码'), '长授权前置提示未清除')
    ok(stateSrc.includes("toast(next ? 'TUN 模式已开启' : 'TUN 模式已关闭'"), '成功提示未精简')
    ok(stateSrc.includes('toast(conciseTunError(e?.message || e), true)'), '错误仍走 conciseTunError')
  })
  await test('设置行 busy 使用内联 spinner + 短文案', () => {
    ok(settingsSrc.includes('tun-busy-line') && settingsSrc.includes('mini-spinner') && settingsSrc.includes('等待管理员授权…'), 'TUN busy 行未精简')
    ok(/v-if="S\.tunBusy"[\s\S]{0,400}<template v-else>/.test(settingsSrc), 'TUN busy 时应只保留一行进度，隐藏摘要与出口 IP')
    ok(!settingsSrc.includes('正在切换虚拟网卡模式，请在系统弹出的中文授权窗口中输入密码…'), '旧长 busy 文案仍在')
  })
  await test('系统管理员授权提示缩短为一句，且保留中文原因与密码说明', () => {
    for (const [key, max] of [['tun', 34], ['cleanup', 34], ['install', 34]]) {
      const m = adminSrc.match(new RegExp(key + ":\\s*'([^']+)'"))
      ok(m, key + ' 提示缺失')
      const p = m[1]
      ok(p.length <= max, key + ' 仍过长: ' + p.length)
      ok(p.includes('管理员权限') && p.includes('密码') && p.includes('iMrocket') && !/[A-Za-z0-9]/.test(p.replace(/iMrocket/g, '')), key + ' 内容不合规')
    }
    ok(!adminSrc.includes('密码仅用于本次授权，iMrocket不会保存'), '旧长提示未替换')
  })
  await test('新增中文提示全部有英文词条', () => {
    for (const s of ['等待管理员授权…', '需在系统设置中允许登录项', '请在系统设置中添加登录项', '打开设置', '登录项暂未生效，请重试', '设置登录项失败，请稍后重试', '已开启：登录 Mac 后会自动启动', '待允许：请前往「系统设置 → 通用 → 登录项与扩展」打开iMrocket', '未找到登录项，请前往「系统设置 → 通用 → 登录项与扩展」手动添加']) {
      ok(dict.includes(JSON.stringify(s) + ':'), '缺少英文词条: ' + s)
    }
  })

  console.log(`\n== 结果: PASS=${pass} FAIL=${fail} ==`)
  if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
})()
