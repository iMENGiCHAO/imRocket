/* 稳定性/UI 体验冲刺门禁：订阅链接脱敏、底栏安全区、无障碍标签、订阅列表脱敏展示 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0
function ok(cond, msg) { if (cond) { pass++; console.log('  PASS ' + msg) } else { fail++; console.log('  FAIL ' + msg) } }

const ui = read('native/shell/AppUI.swift')
const subsVue = read('src/renderer/src/views/SubsView.vue')
const worker = read('src/worker/index.ts')

console.log('== UI 体验与隐私护栏 ==')

// 1. 原生订阅卡片不再裸展示完整 URL：只显示 host + 截断 path，query/fragment 打码
ok(ui.includes('private var displayUrl: String') && ui.includes('URLComponents(string: raw.trimmingCharacters') && ui.includes('?•••'), '原生 SubCard 有 displayUrl 脱敏实现（host+截断path+?•••）')
ok(!ui.includes('Text((item["url"] as? String) ?? "")'), '原生订阅列表不再直接 Text(url) 裸显示完整链接')
ok(ui.includes('Text(displayUrl)'), '原生订阅卡片用 displayUrl 渲染脱敏地址')
ok(ui.includes('完整链接请用菜单复制') || ui.includes('help('), '原生卡片保留可发现完整链接的提示')

// 2. Studio 免费源列表脱敏
ok(subsVue.includes('function maskUrl(raw: string)') && subsVue.includes('?•••'), 'Studio 新增 maskUrl 脱敏函数')
ok(subsVue.includes('maskUrl(s.url)') && !subsVue.includes('{{ s.url }}</span>'), 'Studio 订阅列表用 maskUrl 渲染脱敏 URL')

// 3. 悬浮底栏使用 safeAreaInset 自动避让，不再硬编码 92/96
ok(ui.includes('.safeAreaInset(edge: .bottom, spacing: 0)'), 'CompactShellHost 用 safeAreaInset 给悬浮底栏做真实占位')
ok(!ui.includes('.padding(.bottom, 96)') && !ui.includes('.padding(.bottom, 92)'), '移除旧的 92/96 硬编码底栏避让')
ok(ui.includes('.padding(.bottom, wideMode ? 24 : 12)') || ui.includes('.padding(.bottom, wideMode ? 28 : 12)'), '宽屏保留底部留白、紧凑交给 safeAreaInset')

// 4. 底栏无障碍标签
ok(ui.includes('.accessibilityLabel("展开底部导航栏")'), '收缩态主页胶囊有 accessibilityLabel')
ok(ui.includes('accessibilityLabel(tab.title + (selected ? "，当前页面" : ""))'), '底栏 tab 按钮有可读无障碍标签')
ok(ui.includes('.accessibilityAddTraits(selected ? [.isSelected] : [])'), '底栏选中态暴露 isSelected 无障碍特征')

// 5. 清理 worker 死导入
ok(!/import \{[^}]*saveSettings/.test(worker), 'worker/index.ts 不再有未使用的 saveSettings 导入')

console.log('==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
process.exit(fail ? 1 : 0)