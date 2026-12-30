'use strict'
/**
 * 单节点详情编辑 + 原生详情弹层形态 + 许可/作者信息回归测试
 * 运行: node tests/node-edit.test.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
let pass = 0, fail = 0
const failures = []
function ok(cond, msg) { if (cond) pass++; else { fail++; failures.push(msg); console.log('  FAIL ' + msg) } }
function test(name, fn) { try { fn(); pass++; console.log('  PASS ' + name) } catch (e) { fail++; failures.push(name + ': ' + (e && e.message || e)); console.log('  FAIL ' + name + ' -> ' + (e && e.message || e)) } }
function assert(c, m) { if (!c) throw new Error(m || 'assert failed') }

// —— 真模块测试：esbuild 打包 node-edit.ts，用 worker preload 桩加载 ——
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-node-edit-'))
process.env.IMROCKET_USER_DATA = tmpDir
process.env.IMROCKET_RESOURCES_DIR = path.join(ROOT, 'resources')
require(path.join(ROOT, 'src/worker/preload.cjs'))
const builtJs = path.join(tmpDir, 'node-edit.cjs')
execFileSync(path.join(ROOT, 'node_modules/.bin/esbuild'),
  [path.join(ROOT, 'src/main/node-edit.ts'), '--bundle', '--platform=node', '--format=cjs', '--external:electron', '--outfile=' + builtJs],
  { stdio: ['ignore', 'pipe', 'pipe'] })
const { findNodeTarget, getNodeDetail, applyNodePatch } = require(builtJs)
process.on('exit', () => { try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {} })

function makeSubs() {
  return [{
    id: 'sub-test', name: '测试订阅', nodeCount: 2,
    content: [
      'proxies:',
      '  - name: 节点A',
      '    type: ss',
      '    server: 1.1.1.1',
      '    port: 443',
      '    cipher: aes-128-gcm',
      '    password: pw1',
      '  - name: 节点B',
      '    type: trojan',
      '    server: 2.2.2.2',
      '    port: 8443',
      '    password: pw2',
      '    sni: b.example.com',
      'proxy-groups:',
      '  - name: PROXY',
      '    type: select',
      '    proxies: [节点A, 节点B]',
      'rules:',
      '  - MATCH,PROXY',
      ''
    ].join('\n')
  }]
}

console.log('== A. 节点定位与详情读取 ==')
test('findNodeTarget / getNodeDetail 返回真实节点，重名自动编号为 -2', () => {
  const subs = makeSubs()
  const hit = findNodeTarget(subs, '节点B')
  assert(hit && hit.proxy.port === 8443, '未定位到节点B')
  const d = getNodeDetail(subs, '节点A')
  assert(d.ok && d.proxy.server === '1.1.1.1' && d.proxy.password === 'pw1', '详情内容不完整')
  assert(getNodeDetail(subs, '不存在').ok === false, '不存在节点应报错')
})
test('同名节点第二个按 名称-1 定位（与 proxyMeta 编号规则一致）', () => {
  const subs = makeSubs()
  subs[0].content = subs[0].content.replace('proxy-groups:', '  - name: 节点A\n    type: ss\n    server: 9.9.9.9\n    port: 1000\n    cipher: aes-128-gcm\n    password: pw9\nproxy-groups:')
  const hit = findNodeTarget(subs, '节点A-1')
  assert(hit && hit.proxy.port === 1000, '未按 -1 规则定位重名节点')
})

console.log('\n== B. 编辑节点：校验 / 落盘内容 / 引用同步 ==')
test('改名 + 改服务器/端口/密码：写回订阅并同步策略组引用', () => {
  const subs = makeSubs()
  const st = { folders: [{ id: 'f1', names: ['节点A', '节点B'] }], groups: [{ id: 'g1', members: ['节点A'] }], proxyChains: { '节点A': '节点B' } }
  const r = applyNodePatch(subs, st, '节点A', { name: '节点A-新', server: '5.6.7.8', port: 9443, password: 'newpw' })
  assert(r.ok && r.name === '节点A-新' && r.renamed === true, '编辑失败: ' + JSON.stringify(r))
  const hit = findNodeTarget(subs, '节点A-新')
  assert(hit && hit.proxy.server === '5.6.7.8' && hit.proxy.port === 9443 && hit.proxy.password === 'newpw', '新字段未写入')
  assert(!findNodeTarget(subs, '节点A'), '旧节点名仍存在')
  assert(findNodeTarget(subs, '节点B').proxy.port === 8443, '其他节点被误改')
  assert(st.folders[0].names[0] === '节点A-新', 'folders 引用未同步')
  assert(st.groups[0].members[0] === '节点A-新', '自定义组引用未同步')
  assert(st.proxyChains['节点A-新'] === '节点B' && !('节点A' in st.proxyChains), '代理链引用未同步')
  assert(subs[0].content.includes('节点A-新') && !subs[0].content.includes('- 节点A\n'), '订阅内容未写回')
})
test('保持原名只改端口与 TLS：仅更新目标节点', () => {
  const subs = makeSubs()
  const st = {}
  const r = applyNodePatch(subs, st, '节点B', { server: '2.2.2.2', port: 443, tls: true, 'skip-cert-verify': false })
  assert(r.ok && r.renamed === false, '编辑失败')
  const hit = findNodeTarget(subs, '节点B')
  assert(hit.proxy.port === 443 && hit.proxy.tls === true && hit.proxy['skip-cert-verify'] === false, 'TLS 字段未写入')
})
test('非法输入被拒绝且不改动订阅：空服务器 / 越界端口 / 重复名称 / 空 UUID', () => {
  const subs = makeSubs()
  const before = subs[0].content
  assert(applyNodePatch(subs, {}, '节点A', { server: '  ' }).ok === false, '空服务器应拒绝')
  assert(applyNodePatch(subs, {}, '节点B', { port: 99999 }).ok === false, '越界端口应拒绝')
  assert(applyNodePatch(subs, {}, '节点B', { port: 0 }).ok === false, '端口 0 应拒绝')
  assert(applyNodePatch(subs, {}, '节点A', { name: '节点B' }).ok === false, '重名应拒绝')
  assert(applyNodePatch(subs, {}, '节点A', { uuid: '' }).ok === false, '空 UUID 应拒绝')
  assert(applyNodePatch(subs, {}, '不存在', { port: 443 }).ok === false, '不存在节点应拒绝')
  assert(subs[0].content === before, '拒绝的编辑不应改动订阅内容')
})

console.log('\n== C. 原生节点详情弹层：单一关闭入口 + 可编辑 + 自适应 ==')
const appui = read('native/shell/AppUI.swift')
const sheet = appui.slice(appui.indexOf('struct NodeDetailHost'), appui.indexOf('// MARK: - 订阅页'))
test('详情弹层去掉右上角关闭符号，只保留底部关闭按钮', () => {
  assert(sheet.includes('struct NodeDetailHost') && sheet.includes('struct NodeDetailSheet'), '缺少详情宿主/弹层')
  assert(!sheet.includes('xmark.circle.fill') && !sheet.includes('关闭详情'), '详情弹层仍有右上角关闭符号')
  assert(sheet.includes('Button("关闭") { closeSheet() }'), '缺少底部关闭按钮')
  assert(appui.includes('.overlay { if let n = detailNode { NodeDetailHost('), '详情未改用自适应 overlay 宿主')
  assert(!appui.includes('.sheet(item: $detailNode)'), '旧 .sheet 弹层仍存在')
})
test('详情支持编辑单节点：表单字段 + 保存调用 worker 并热重载', () => {
  for (const k of ['编辑节点', '保存修改', '节点名称', '服务器地址', 'UUID', '启用 TLS', '跳过证书校验', 'alterId']) {
    assert(sheet.includes(k), '编辑表单缺少：' + k)
  }
  assert(sheet.includes('engine.fetchNodeDetail') && sheet.includes('engine.updateNodeInfo'), '详情未接入读取/保存接口')
  const eng = read('native/shell/Engine.swift')
  assert(eng.includes('func fetchNodeDetail') && eng.includes('func updateNodeInfo'), 'Engine 缺少节点详情/编辑方法')
  assert(eng.includes('["node-update", "--name", name, "--patch", json]'), 'Engine 未调用 node-update worker')
  assert(eng.includes('reloadAfterWorkerChange()'), '编辑后未热重载')
})
test('详情交互细节：取消编辑还原已保存配置 / 未连接时给出明确动作反馈', () => {
  assert(sheet.includes('private func cancelEdit()') && sheet.includes('if !proxy.isEmpty { fillForm(from: proxy) }'), '取消编辑未还原表单到已保存配置')
  assert(sheet.includes('Button("取消") { cancelEdit() }'), '取消按钮未接入 restore')
  assert(sheet.includes('private func useNode()') && sheet.includes('engine.setConnected(true)') && sheet.includes('engine.selectNode(node.name)'), '未连接时“使用此节点”应自动连接再切换并反馈失败原因')
  assert(sheet.includes('.disabled(testing || !engine.uiCoreRunning)'), '未连接时测速按钮未禁用（避免点了只显示超时）')
  assert(sheet.includes('连接并使用'), '未连接时缺少清晰的“连接并使用”文案')
  assert(sheet.includes('copiedHint') && sheet.includes('已复制节点名称'), '复制节点名缺少可见反馈')
})
test('本地订阅不展示空的链接行与无意义的复制链接入口', () => {
  const subs = appui.slice(appui.indexOf('struct SubsTabView: View'), appui.indexOf('// MARK: - 设置页'))
  assert(subs.includes('private var hasUrl: Bool'), 'SubCard 缺少链接是否存在判断')
  assert(subs.includes('if hasUrl {') && subs.includes('if hasUrl { Button("复制订阅链接", action: onCopy) }'), '本地订阅应隐藏空链接和复制链接')
  const card = subs.slice(subs.indexOf('struct SubCard: View'))
  assert(!card.includes('Text(item["url"] as? String ?? "")'), 'SubCard 仍渲染空白 URL 行')
})
test('详情形态适配边栏：宽屏居中卡片 / 收起边栏底部面板且尺寸随窗口变化', () => {
  assert(appui.includes('NodesTabView(engine: engine, wideMode: wideMode,'), '节点页未获取 wideMode')
  const modal = appui.slice(appui.indexOf('struct XModalHost'), appui.indexOf('struct NodeDetailHost'))
  assert(modal.includes('private var compact: Bool { !wideMode }'), '未按边栏状态切换形态')
  assert(modal.includes('alignment: compact ? .bottom : .center'), '未按形态切换对齐方式')
  assert(modal.includes('geo.size.width') && modal.includes('geo.size.height'), '卡片尺寸未随窗口自适应')
  assert(modal.includes('let compactBottomInset: CGFloat = compact ? 84 : 0') && modal.includes('.padding(.bottom, compactBottomInset)'), '收起边栏时卡片未让出底栏高度，底部关闭按钮会被底栏遮挡')
  assert(modal.includes('geo.size.height - 40 - compactBottomInset'), '卡片最大高度未扣除底栏避让高度')
  assert(sheet.includes('XModalHost(wideMode: wideMode, maxWidth: 460, maxHeight: 640, onClose: onClose)'), '节点详情未复用统一 XModalHost')
})
test('worker 提供 node-detail / node-update 命令且校验失败不落盘', () => {
  const w = read('src/worker/index.ts')
  assert(w.includes("cmd === 'node-detail'") && w.includes("cmd === 'node-update'"), 'worker 缺少节点命令')
  assert(w.includes('const built = writeConfigValidated(previewSettings, previewSubs)') && w.includes('const applied = updateSubs((subs) => {') && w.indexOf('writeConfigValidated(previewSettings, previewSubs)') < w.indexOf('const applied = updateSubs((subs) => {'), '应先按内存设置/订阅预校验，再锁内提交')
  assert(read('resources/bin/imrocket-worker.cjs').includes('node-update'), '打包后的 worker 未重建')
})

console.log('\n== D. 主窗口 UI 调整 / 作者信息 / 许可 ==')
test('设置页不再渲染顶部「连接与代理」分组标题', () => {
  assert(appui.includes('group("") {'), '设置页仍使用命名分组标题')
  assert(appui.includes('if !title.isEmpty {'), '空标题未跳过渲染')
  assert(!appui.includes('group("连接与代理")'), '旧的「连接与代理」标题仍存在')
})
test('底栏收起态只保留首页图标，不显示「首页」文字', () => {
  const a = appui.indexOf('if bottomCollapsed {')
  const b = appui.indexOf('} else {', a)
  const block = appui.slice(a, b)
  assert(a >= 0 && block.includes('Image(systemName: "house.fill")'), '未找到收起态首页图标')
  assert(!block.includes('Text('), '收起态仍显示文字')
  assert(block.includes('.frame(width: 22, height: 22)'), '收起态图标尺寸样式缺失')
  assert(appui.includes('.padding(.leading, 20)'), '收起态入口保留左侧 20pt 位置')
})
test('原生设置页与许可页包含作者联系信息与商用授权说明', () => {
  assert(appui.includes('作者：梦哥（iMENGiCHAO）') && appui.includes('Link("GitHub @iMENGiCHAO"') && appui.includes('Link("zchaom@gmail.com"'), '原生设置页缺作者联系信息')
  assert(appui.includes('任何商业用途需事先取得作者书面授权'), '原生设置页缺商用授权说明')
  const lv = read('src/renderer/src/views/LicensesView.vue')
  for (const k of ['作者与授权', 'iMENGiCHAO', 'zchaom@gmail.com', '商业用途需作者书面授权']) assert(lv.includes(k), '许可页缺：' + k)
})
test('许可协议：个人学习免费、商用需书面授权，并保留第三方声明与 GPL', () => {
  const lic = read('LICENSE')
  assert(lic.includes('iMrocket Personal Use License 1.0') && lic.includes('商业用途') && lic.includes('书面授权') && lic.includes('zchaom@gmail.com'), 'LICENSE 条款不完整')
  assert(!lic.includes('MIT License'), 'LICENSE 仍是 MIT')
  assert(read('package.json').includes('"license": "SEE LICENSE IN LICENSE"'), 'package.json license 未更新')
  const rd = read('README.md')
  assert(!rd.includes('license-MIT') && !rd.includes('[MIT License]'), 'README 仍标注 MIT')
  assert(rd.includes('iMrocket Personal Use License 1.0'), 'README 未更新许可说明')
  const tp = read('THIRD-PARTY-NOTICES.md')
  assert(tp.includes('iMrocket Personal Use License 1.0') && tp.includes('GPL-3.0'), '第三方声明未同步许可与 GPL')
})

if (fail) { console.log('\nFAILURES:\n' + failures.join('\n')); process.exit(1) }
console.log(`\nPASS=${pass} FAIL=${fail}`)
