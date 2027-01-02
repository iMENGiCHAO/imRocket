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
ok(/showAllNodes/.test(ui) && /显示全部/.test(ui) && /visibleItems/.test(ui), '节点页提供全部节点视图，能看到测速未通过/无速度的订阅节点，避免误以为数据没打通')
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

// G. 订阅板块测速入口（全部/单组/单节点）与测速结果时效性回写
ok(/func startDelayTest/.test(eng) && /func cancelDelayTest/.test(eng), 'Swift 批量测速支持进度与取消')
ok(/uiBatchTestRunning/.test(eng) && /uiBatchTestDone/.test(ui) && /uiBatchTestAlive/.test(ui), '批量测速进度发布到界面')
ok(/Label\(engine\.uiBatchTestRunning \? "停止" : "全部测速"/.test(ui) && /private func startAllTest\(\)/.test(ui), '订阅页提供全部测速并显示停止入口')
ok(/private func startSubTest/.test(ui) && /onTestSub: \{ startSubTest\(sid\) \}/.test(ui), '订阅卡片提供单组测速')
ok(/测试此节点当前延迟/.test(ui) && /Text\("测速中"\)/.test(ui), '订阅节点明细提供显式单节点测速按钮')
ok(/updatePickCache\(results: delays, probed: candidates\)/.test(eng), '候选/后台探测失败会清理旧正缓存')
ok(/updatePickCache\(results: \[cur: d\], probed: \[cur\]\)/.test(eng) && /invalidatePickCache\(name: cur\)/.test(eng), '当前节点守卫失败立即清旧缓存并回写真实结果')
ok(/testSingleDelay[\s\S]{0,900}updatePickCache[\s\S]{0,500}dataRevision \+= 1/.test(eng), '单节点测速回写缓存并刷新界面')
ok(/func startDelayTest[\s\S]{0,7000}invalidatePickCache\(name: name\)/.test(eng), '批量测速逐节点失败清理旧缓存')
ok(/parseProxyHistoryTime/.test(eng), '节点页 history 延迟按时间戳判断新鲜度，不采信旧历史正值')
ok(/private func testAll\(\)[\s\S]{0,900}startDelayTest\(names, key: "__all__"\)/.test(ui), '节点页全部测速复用可取消批量测速')
ok(/currentSlowStreak/.test(eng) && /TUN egress dead, switched/.test(eng), '当前节点无响应时先尝试切到实测可用节点')
ok(/node-sub-map\.json/.test(eng) && /if subGroups\.isEmpty \{[\s\S]{0,200}callPersistentWorker\(\["node-groups"\]/.test(eng), '订阅分组优先读本地 node-sub-map 缓存，冷启动 worker 慢时也不阻塞单组测速与展开')
ok(/readSubNodeNamesFromMap/.test(ui) && /let canTest: Bool/.test(ui) && /canTest: !subNodes\.isEmpty \|\| !\(subNodeNames\[sid\] \?\? \[\]\)\.isEmpty/.test(ui), '单组测速按钮在订阅列表加载后即可用，不依赖内核 /proxies 明细返回')
ok(/var names = nodesForSub\(item\)\.map \{ \$0\.name \}[\s\S]{0,120}names = subNodeNames\[sid\]/.test(ui) && /for n in subNodeNames\[sid\] \?\? \[\] where seen\.insert\(n\)\.inserted/.test(ui), '单组/全部测速在明细未返回前用本地节点映射回退启动')

ok(/XSecondaryButtonStyle\(height: 32, iconOnly: !wideMode\)/.test(ui) && /XPrimaryButtonStyle\(height: 32, iconOnly: !wideMode\)/.test(ui) && /\.help\("添加订阅链接"\)/.test(ui) && /\.help\(engine\.uiBatchTestRunning \? "停止当前测速" : "测试全部订阅节点的当前延迟"\)/.test(ui), '订阅页边栏收起时工具栏只显示图标并带悬停提示，不再把文字挤成两行')

ok(/边栏展开时 LOGO 只出现在左侧边栏[\s\S]*if !wideMode \{\s*MainStatusIcon\(engine: engine, size: 54\)/.test(ui) && /边栏展开时左侧边栏已有 LOGO[\s\S]*if !wideMode \{\s*MainStatusIcon\(engine: engine, size: 46\)/.test(ui), '边栏展开时右侧首页/设置页不重复显示 LOGO，边栏收起时才在内容区显示品牌图标')

// H. 全订阅节点汇总 + 状态栏网速前五共用数据源
ok(eng.includes('func allLeafProxyNames(dict: [String: Any], primaryOrder: [String]) -> [String]') && /for key in dict\.keys\.sorted\(\)[\s\S]{0,500}collectProxyLeaves\(sub, dict: dict, seen: &seen, out: &leaves, leafSet: &leafSet\)/.test(eng), 'Engine 汇总所有策略组/订阅的叶子节点，不再只取主策略组直接成员')
ok(eng.includes('leafSet.insert(n).inserted') && !/!out\.contains\(n\)/.test(eng) && !/!leaves\.contains\(key\)/.test(eng), '节点叶子收集使用 Set 去重，千节点订阅不会因数组 contains 平方级扫描卡住节点页')
ok(eng.includes('let allLeaves = self.allLeafProxyNames(dict: dict, primaryOrder: primaryRaw)') && eng.includes('let unassigned = allLeaves.filter { !used.contains($0) }') && eng.includes('groups.append(NodeGroupData(id: "__other__", name: "其他节点"'), '节点页使用全订阅叶子集合，未映射订阅的节点也进入“其他节点”而不是被丢弃')
ok(eng.includes('func resolveFreshDelay') && (eng.match(/resolveFreshDelay\(/g) || []).length >= 3, 'fetchNodes 与 fetchNodeGroups 共用 resolveFreshDelay 统一 10 分钟新鲜度判断')
ok(/fetchNodes[\s\S]{0,2500}allLeafProxyNames\(dict: dict, primaryOrder: all\)/.test(eng) && /fetchNodes[\s\S]{0,2500}resolveFreshDelay\(n, dict: dict, freshCached: cachedDelays, now: cacheNow\)/.test(eng), '状态栏 fetchNodes 同样汇总全订阅并采信内核 10 分钟内 history')
ok(ui.includes('private var topNodes: [NodeItem]') && /model\.items\.filter \{ \(\$0\.delay \?\? 0\) > 0 \}\.prefix\(5\)/.test(ui), '状态栏弹层只取实测有网速的前 5 个节点')
ok(ui.includes('网速前 5 · 10 分钟内实测') && ui.includes('Text("\\(item.delay ?? 0) ms")') && ui.includes('暂无 10 分钟内测通的节点，打开主窗口测速'), '状态栏前五展示真实延迟与空态提示，不再把无速度节点排进列表')
ok(eng.includes('if head == "policy"') && eng.includes('case "policy":') && eng.includes('smartPickLocked') && eng.includes('if !pinned { refreshSmartPickAfterToggle() }'), '选网策略接口支持读写且固定节点时不自动解锁/切换')
ok(eng.includes('if head == "import" && (method == "POST" || method == "GET")') && eng.includes('addSubscription(url: content, name: name)'), '智能体/CLI 来源导入复用应用 addSubscription 链路并热应用')
ok(ui.includes('static func displayNodeName') && /Text\(XTheme\.displayNodeName\(item\.name\)\)/.test(ui) && /Text\(XTheme\.displayNodeName\(node\.name\)\)/.test(ui), '节点名自带国旗时界面只显示一枚国旗，节点页/状态栏/订阅/详情共用 displayNodeName')
ok(/Text\(hasNode \? XTheme\.displayNodeName\(name\)/.test(ui) && /XTheme\.flagEmoji\(for: item\.name\)/.test(ui), '首页当前节点卡片与状态栏前五不重复显示两枚国旗')

console.log(`PASS=${pass} FAIL=${fail}`)
process.exit(fail ? 1 : 0)
