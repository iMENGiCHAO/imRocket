/* 弹窗交互统一规范回归测试：防止弹窗无关闭入口、Esc 失灵、遮罩误关、详情刷新重开 */
const fs = require('node:fs')
const path = require('node:path')
const ROOT = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(c, m) { if (c) { pass++ } else { fail++; console.error('FAIL ' + m) } }

const ui = fs.readFileSync(path.join(ROOT, 'native/shell/AppUI.swift'), 'utf8')
const appSheet = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/AppSheet.vue'), 'utf8')
const confirmSheet = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/ConfirmSheet.vue'), 'utf8')
const modal = fs.readFileSync(path.join(ROOT, 'src/renderer/src/modal.ts'), 'utf8')

const nd0 = ui.indexOf('struct NodeDetailSheet: View')
const nd1 = ui.indexOf('// MARK: - 订阅页', nd0)
const nd = ui.slice(nd0, nd1)

ok(nd.includes('onClose: (() -> Void)?') && nd.includes('closeSheet()'), '节点详情弹窗具备显式关闭回调（清空绑定 item 源）')
ok(!nd.includes('xmark.circle.fill') && nd.includes('Button("关闭") { closeSheet() }'), '节点详情去掉右上角关闭符号，只保留底部关闭按钮')
ok(nd.includes('keyboardShortcut(.cancelAction)') && nd.includes('keyboardShortcut("w", modifiers: .command)'), '节点详情支持 Esc 与 ⌘W 关闭')
ok(nd.includes('Button("编辑节点")') && nd.includes('"保存修改"'), '节点详情支持查看/编辑切换与保存')
ok(!ui.includes('detailNode = dn'), '节点详情测试延迟回调不得重写 detailNode 导致弹窗重新弹出或闪烁')
ok((ui.match(/onClose: \{ detailNode = nil \}/g) || []).length >= 2, '首页与节点页的详情 sheet 绑定均已接入显式关闭回调')
ok(ui.includes('struct XModalHost<Content: View>: View'), '原生主窗口弹层统一走 XModalHost 自适应宿主')
ok((ui.match(/XModalHost\(wideMode:/g) || []).length >= 3, '节点详情 / 订阅添加编辑 / 命令面板均接入 XModalHost')
ok(!ui.includes('.sheet(isPresented:'), '原生主窗口不再使用尺寸不受控的 .sheet 弹窗')
ok(ui.includes('accessibilityLabel(isEditingSub ? "关闭编辑订阅" : "关闭添加订阅")') && ui.includes('.onExitCommand { if !busy { closeForm() } }'), '订阅添加/编辑弹窗具备显式关闭按钮与 Esc 关闭（忙碌中不误关）')
ok(ui.includes('XModalHost(wideMode: wideMode, maxWidth: 440, maxHeight: 460'), '订阅弹窗按宽屏/紧凑模式自适应尺寸')

ok(appSheet.includes('<Teleport to="body">') && appSheet.includes('@click.self='), 'Studio AppSheet 挂载到 body 且遮罩点击限定 .self 防冒泡误关')
ok(confirmSheet.includes('@click.self="emit(\'cancel\')"'), 'ConfirmSheet 遮罩点击限定 .self（点弹窗内空白绝不误取消）')
ok(!modal.includes('mask.click()'), '全局 Esc 关闭不再使用 mask.click() 合成冒泡点击（防误关多层弹窗）')
ok(modal.includes(".sr-sheet-x") && modal.includes("bubbles: false"), '全局 Esc 优先触发真实关闭/取消按钮，无按钮时发送非冒泡点击')

console.log('PASS=' + pass + ' FAIL=' + fail)
process.exit(fail ? 1 : 0)