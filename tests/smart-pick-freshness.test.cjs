#!/usr/bin/env node
// 智能选优时效性 + 首页全分组实时汇总 + 订阅展开节点明细的回归门禁
const fs = require('fs')
const path = require('path')
const root = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(root, p), 'utf-8')
let pass = 0, fail = 0
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.log('FAIL  ' + msg) } }

const eng = read('native/shell/Engine.swift')
const ui = read('native/shell/AppUI.swift')
const idx = read('src/main/index.ts')

// A. 过期测速缓存/历史质量分不得直接占健康候选名额
ok(/now - c\.1 < 180/.test(eng), 'Swift 短名单只认 3 分钟内测速缓存')
ok(/now - q\.lastAt < 1800/.test(eng), 'Swift 短名单只认 30 分钟内质量样本')
ok(/nowSec - Number\(q\.lastAt\) > 1800/.test(idx), 'JS 质量分载入过滤 30 分钟前样本')
// B. 当前节点变慢可提前复评，不卡 10 分钟
ok(/currentSlowStreak/.test(eng) && /d >= 900/.test(eng) && /d >= 2000/.test(eng), 'Swift 守卫识别当前节点明显变慢')
ok(/let interval: TimeInterval = slowNow \? 60 : \(pendingConfirm \? 60 : 180\)/.test(eng), 'Swift 自动复评 3 分钟，慢节点/待确认 60 秒')
ok(/curD >= 1200 && best\.delay \* 10 <= curD \* 6/.test(eng), 'Swift 当前明显变慢时允许实测快 40% 候选切换')
ok(/let pickLimit = autoMode \? 24/.test(eng), 'Swift 自动选优现场测速候选扩到 24')
ok(/curDelay >= 1200 && bestDelay <= curDelay \* 0\.6/.test(idx), 'JS 当前明显变慢时允许实测快 40% 候选切换')
ok(/now - lastAutoSmartPickAt < 3 \* 60 \* 1000/.test(idx), 'JS 自动复评改为 3 分钟')
ok(/now - smartPickPendingAt > 10 \* 60 \* 1000/.test(idx), 'JS 待确认候选窗口 10 分钟')
// C. 首页汇总所有分组当前真实有速度节点
ok(/pickDelayCache\.filter \{ cacheNow - \$0\.value\.1 < 600 \}/.test(eng), 'fetchNodes 首页只取 10 分钟内实测延迟')
ok(/shortlistPickCandidates\(gLeaves, limit: 2\)/.test(eng), 'refreshFastestDelays 每个分组先取候选')
ok(/candidates\.insert\(curLeaf, at: 0\)/.test(eng), 'refreshFastestDelays 必测当前节点')
ok(/uiFastestProbeDone/.test(eng), '测速结束状态（含全部不可达）会结束加载，不再永久卡测速中')
ok(/onChange\(of: engine\.uiConnected\)/.test(ui) && /onChange\(of: engine\.uiCoreRunning\)/.test(ui), '冷启动连接完成后自动触发节点测速与订阅明细刷新')
ok(/Timer\.publish\(every: 120/.test(ui), '每 2 分钟自动刷新有效节点延迟，避免长时间停在旧速度结果')
ok(!/previewNodes/.test(ui) && !/服务器列表直达/.test(ui), '首页已移除服务器板块，节点统一收进节点页')
ok(/暂无有效测速节点/.test(ui) && /全部订阅 · 当前有网速/.test(ui), '节点页展示有效有网速节点与空态提示')
ok(/refreshSubscriptions\(\)/.test(ui) && /updateAllSubscriptions/.test(ui), '节点页承接更新全部订阅与重新测速')
// D. 订阅卡片可展开节点明细
ok(/@State private var expandedSubs: Set<String>/.test(ui), 'SubsTabView 维护展开状态')
ok(/private func reloadNodes\(\)/.test(ui) && /engine\.fetchNodeGroups \{/.test(ui), ' SubsTabView 通过 fetchNodeGroups 拉取订阅节点明细')
ok(/private func nodesForSub/.test(ui), '按订阅 id 映射节点明细')
ok(/let nodes: \[NodeItem\]/.test(ui) && /let isExpanded: Bool/.test(ui), 'SubCard 接收节点与展开状态')
ok(/onSelectNode/.test(ui) && /onTestNode/.test(ui), '订阅节点明细支持切换与测速')
ok(/暂无节点明细 · 更新订阅后可查看/.test(ui), '订阅无节点时有明确空态')
ok(/展开更多节点（还有/.test(ui), '订阅节点过多时分页展开')
// E. 信息架构：节点页扁平展示所有有效有网速节点；详细分组/编辑合并到订阅展开
ok(/private var liveItems: \[NodeItem\] \{ sorted\(items\.filter \{ matches\(\$0\) && \(\$0\.delay \?\? 0\) > 0 \}\) \}/.test(ui), '节点页只保留有效且有实测网速的节点')
ok(/全部订阅 · 当前有网速/.test(ui) && /节点页只做一件事/.test(ui), '节点页跨全部订阅扁平展示，不按订阅分组')
ok(!/groupCard\(/.test(ui) && !/shownGroups/.test(ui), '节点页已移除分组卡片与分组折叠状态')
ok(/onDetailNode/.test(ui) && /查看与编辑节点详情/.test(ui), '订阅展开明细提供节点详情/编辑入口')
ok(/pickDelayCache\.filter \{ cacheNow - \$0\.value\.1 < 600 \}/.test(eng), '节点页分组数据优先使用 10 分钟内实测延迟')
// F. 首页视觉与信息层级：原生分组状态卡 + 真实数据，不堆节点列表也不做看板式瓦片；紧凑/宽屏避免双套模式选择器
ok(/@Published var uiCurrentDelay = 0/.test(eng) && /publishCurrentDelay\(d\)/.test(eng) && /publishCurrentDelay\(0\)/.test(eng), '首页当前节点延迟来自实测并在切换节点时清零')
ok(/private var connectionCard/.test(ui) && /private var currentStatusSection/.test(ui) && /SectionHeaderX\(title: "当前运行"/.test(ui), '首页包含连接主卡与原生分组式当前运行卡')
ok(!/struct StatBox/.test(ui) && !/SectionHeaderX\(title: "运行概览"/.test(ui) && !/LazyVGrid\(columns: statColumns/.test(ui), '首页已移除看板式运行概览瓦片')
ok(/private func statusMetric/.test(ui) && /Divider\(\)\.overlay\(XTheme\.hairline\)\.padding\(\.leading, 54\)/.test(ui), '当前运行卡采用原生分组列表分隔，节点行与参数行同卡')
ok(/private var currentNodeRow/.test(ui) && /\.foregroundStyle\(\.tertiary\)/.test(ui) && !/background\(XTheme\.blue\.opacity\(0\.1\), in: Capsule\(\)\)/.test(ui.slice(ui.indexOf('private var currentNodeRow'), ui.indexOf('private func statusMetric'))), '当前节点行使用无胶囊箭头披露，不再是蓝色按钮块')
ok(/if !wideMode \{\s*\/\/ 紧凑模式没有顶部工具栏模式切换/.test(ui), '宽屏由顶部工具栏切换路由模式，首页不重复渲染第二套模式选择器')
ok(ui.includes('private var metaText: some View') && ui.includes('最快 \\(best!) ms'), '节点页摘要展示有效节点数与最快延迟')
ok(/Text\(isExpanded \? "收起" : "展开"\)/.test(ui), '订阅卡片提供明确的展开/收起文字入口')
ok(ui.includes('private var totalSubNodeCount: Int') && ui.includes('共 \\(subs.count) 个订阅 · \\(totalSubNodeCount) 个节点'), '订阅页头部汇总订阅与节点总数')

console.log(`PASS=${pass} FAIL=${fail}`)
process.exit(fail ? 1 : 0)
