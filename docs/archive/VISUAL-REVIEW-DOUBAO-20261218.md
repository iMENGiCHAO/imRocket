# 视觉评审：v3 截图（豆包 → 梦哥 · 2026-12-18 01:55）

评审对象：`/tmp/xhj-v3/` 下的 11 张 Electron 实跑截图（424×735）：home / nodes / config / data / conns / settings / rules / subs / dns / groups / logs。
原版对照：App Store 官方截图 + 小火箭真实截图（旧版蓝导航栏 & iOS 26 新版玻璃风），来源：
- https://mwm.ai/apps/shadowrocket/932747118 （App Store 首页主图：蓝导航栏 + Shadowrocket 居中 + 左扫码/右＋ + Not Connected / Global Routing / Connectivity Test + SERVER 分组）
- https://www.shadowrocketofficial.com/zh-CN/download.html （官方 Home 截图）
- https://tech.a-better-planet.com/如何使用支持前置代理的苹果ios系统软件shadowrocket来添加.html （订阅+多节点展开图：节点紧凑单行、小旗/协议副行/绿色延迟/ⓘ、选中黄点）
- https://www.babeedu.net/ios-shadowrocket-tutorial-2026-2/ （iOS 26 新版：悬浮胶囊 Tab、玻璃卡）

一句话总评：**整体骨架（分组卡 + 悬浮胶囊 Tab + 玻璃感）方向对了，但初级 bug 和「原版没有的东西」还不少，现在只能算 60% 像小火箭。**

---

## P0 · 明显 bug（先修这些）

| # | 页面 | 现在长什么样 | 原版 / 应该 | 怎么改 |
|---|---|---|---|---|
| P0-1 | nodes / rules / subs / dns / groups / logs / conns 全部二级页 | 顶栏文字挤成一串：`‹ 返回节点 刷新`、`‹ 返回订阅全部更新`、`‹ 返回DNS 设置 保存`、`‹ 返回连接全部断开` | 左「‹ 返回」贴左、标题居中、右动作贴右（三栏分离） | 根因：新版 `style.css` 里 `.navbar{display:flex;justify-content:center}`，三个子元素全在文档流里 → 全挤中间；旧规则 `.navbar .nav-left{left:78px}` 没有 `position:absolute` 所以 `left` 根本没生效。改法：给 `.navbar .nav-left{position:absolute;left:14px;top:0;bottom:0;display:flex;align-items:center;color:var(--blue)}`、`.navbar .nav-right{position:absolute;right:14px;top:0;bottom:0;display:flex;align-items:center;color:var(--blue)}`，`.nav-title` 留在 flex 居中即可（`sticky` 本身就是 absolute 的定位祖先） |
| P0-2 | nodes、conns | navbar 下方又来一个 32px 大标题「节点」「连接」 | 原版没有「节点」这个二级页，节点就长在首页分组里；原版二级页只有顶栏居中标题，无正文大 `h1` | 删掉 `<div class="large-title">节点</div>` / `连接`（或仅首页保留一个「Shadowrocket」级别的页面标题） |
| P0-3 | 全部页面截图都是空数据 | nodes.png 显示「节点 (0)」「没有节点，请先到订阅页导入」→ **「紧凑单行节点列表」这次完全没法验证** | 原版节点行：小旗/头像圆点 + 节点名（粗体 17px 主行）+ 协议副行（`VMESS / NONE` 灰 11px 大写）+ 右侧绿色延迟 `287ms` + 蓝色 ⓘ；选中节点最左侧有黄点；分组头：`⌄ 订阅名` + 右侧「刷新/ⓘ」 | 截图管线塞一份**假数据**（例如 2 个假订阅、每订阅 4 个假节点，名称写「示例-香港 01」这种，不写真实节点）重启后重截 `nodes.png` 给我复看；顺便检查行高 ~56px、行间 0.5px 分隔线、无独立卡片外框 |
| P0-4 | config / data / settings / subs / dns | 截图顶部起滚时，底部 1–2 行被悬浮 Tab 栏压住（「导入配置文件」只露一半、settings「系统代理」被盖、data「日志」开关被盖） | iOS 26 悬浮 Tab 栏确实会盖在滚动内容上（磨砂透出内容），**但前提是内容真的能滚动到底**；现在 tabbar 背景几乎不透，看起来像被裁切 | ①确认 `.screen` 真能滚（CDP 里 `screen.scrollTop=300` 必须 >0，并在测试里断言）；②`.tabbar` 的 backdrop-filter 要真生效（先检查父级有没有 `overflow:hidden`/`transform` 把 blur 吃掉）；③滚到底后最后一行要完整露出（`.screen::after{height:96px}` 已有，验一下实际是否够） |

---

## P1 · 不像原版（逐页）

| # | 页面 | 元素 | 现在 | 原版 | 怎么改 |
|---|---|---|---|---|---|
| P1-1 | 首页 | 顶栏 | 只有居中「Shadowrocket」，左右空白 | 左：扫码（QR）图标；右：＋（添加）图标，均蓝色/白色线条 | navbar 左右各放一个 `.nav-iconbtn`：左 `qr` 图标（`scanQR`），右 `plus`（点击 = 添加节点/订阅） |
| P1-2 | 首页 | 第一行状态 | `—` + 「0 个节点」 + 开关 | 火箭图标（蓝线）+「未连接 / Not Connected」+ 开关（连接后变「已连接」）；原版**没有**「0 个节点」文案 | 左边换 `rocket` 图标，主文案「未连接」/「已连接」，副文案可删或写当前节点名；去掉「0 个节点」 |
| P1-3 | 首页 | 连通性测试行右侧 | 「点击开始」灰字 + ⓘ | iOS 26 新版：右侧「开始测试」蓝色小胶囊按钮；旧版：`>` | 「开始测试」改成蓝字小按钮（可点），去掉 ⓘ（或把 ⓘ 换成 `>`） |
| P1-4 | 首页 | 订阅卡片形态 | 每个订阅一张独立悬浮圆角卡（带阴影），行右侧 刷新 / … / ⓘ 三个按钮；副标题「15 个节点 · 2026/12/17 23:09:18」 | 所有订阅 + 节点在**同一张分组列表**里，行间 0.5px 分隔线；订阅行：左 `⌄` 折叠箭头 + 粗体标题；副标题只有更新时间（灰色 12px，如 `2022-10-21 22:58:14`）；右侧只有刷新图标 + ⓘ（没有 `…`）；节点数不写或写很小 | 订阅行改成一行组内列表项：加左 `⌄⌃` 折叠箭头，副标题只留时间，去掉 `…`；多订阅共用一个 `.list-card` 容器 |
| P1-5 | 首页 | 缺少分组标题 | 顶部卡和订阅卡之间没有分组头 | 原版在功能区下方有 `SERVER` 分组标题（左侧灰字小标，右侧 `⋯` 更多） | 加一行 `服务器`（或 `SERVER`）组的 caption + 右侧 `⋯` |
| P1-6 | config / data / settings / 全部列表页 | 列表图标 | 黑底圆角方块 + 白图标（像 iOS 设置/快捷指令） | 小火箭列表图标是**蓝色单色线条 glyph**（火箭、太阳、速度表那种），无黑底方块；设置类行很多根本没有左侧图标，只有右 `>` | 去掉 `.icon-tile` 的黑色底：背景透明、`color: var(--blue)`、尺寸 22px 线条图标；或按原版把设置行改成「无左图标 + 右 chevron」 |
| P1-7 | rules（添加规则）/ subs（添加节点链接）/ groups（全部分组自动选优） | 主按钮 | **黑底白字**大圆角按钮 | 原版主操作是蓝色（#007AFF）实心按钮或蓝色文字按钮 | 统一改成 `--blue` 实心（白字）——跟首页蓝色 accent / tab 选中色一致；次按钮（导入/导出）用蓝字 |
| P1-8 | 全部页面 | 背景 | 浅灰 + 绿/紫彩色光晕渐变 | 原版纯 `#F2F2F7`（systemGroupedBackground），无彩色渐变 | 去掉彩色晕，改回纯灰白分组背景（暗色纯黑） |
| P1-9 | data | 内容结构 | 一堆开关 + 入口（DNS 查询 / MITM / 重写 / Hosts / 脚本 / 模块 / 日志 / 代理） | 原版「数据」Tab 首屏是**流量统计**：实时上传/下载速率曲线图、累计流量、内存/连接数；连接列表在数据里点进去 | 数据页顶部加原版流量卡：实时曲线（可用 SVG sparkline）+ 上行/下行/累计；MITM/重写/Hosts 等高级项移到「设置 › 高级」或数据页下方折叠区 |
| P1-10 | config | 首屏内容 | 功能入口聚合（导入配置/恢复默认/策略组/DNS/分流规则/测试规则 + 配置文件） | 原版「配置」Tab 首屏 = 本地配置文件列表（`default.conf` 等）+ 右上 ＋；策略组/DNS/规则是配置点进去后的分组项 | 首屏先列「配置文件」列表（每行配置文件 + 右侧 ⓘ），上方功能入口压缩为 1–2 行（策略组 / DNS / 规则），或移进配置文件内 |
| P1-11 | 全部列表 | 字号层级 | 页面标题 32px+；副标题偏大 | 原版列表主标题 17px semibold，副标题 12px 灰；没有二级页大标题 | 统一：`row-title 17px/600`，`row-sub 12px/400` 灰（`--label-2`），caption 13px |

---

## P2 · 细节

| # | 页面 | 现状 | 建议 |
|---|---|---|---|
| P2-1 | nodes 底部 | 「右键（或长按）节点可连接、测速、拷贝链接…」整段说明直接摆在列表下面，被 tab 栏遮一半 | 原版没有这段文字；删掉，或收进「编辑」页帮助说明 |
| P2-2 | rules | 添加规则表单下 8 行小字说明（支持 DOMAIN/… 列表） | 收到「?」帮助弹层或折叠为一行「支持 12 种规则类型」 |
| P2-3 | 二级页返回按钮 | 现在是「‹ 返回」文字色跟正文一样（黑） | 统一成蓝色（`--blue`），chevron 18px + 16px「返回」；iOS 规范 |
| P2-4 | logs | 日志是白色圆角卡 + 等宽字 | 接近原版（原版白底纯文本表），可保留；建议每条日志行间距 2px、时间戳灰色弱化、warning/error 上色（黄/红） |
| P2-5 | subs | 「添加节点链接」黑按钮与下面「从二维码图片扫码导入」并列 | 主操作蓝按钮、次操作改成列表行样式（带 chevron 的 group 行）更像 iOS |
| P2-6 | home 顶部 | 状态卡与下方滚动区之间没有 `SERVER` 分组标题、卡片阴影偏重 | 玻璃卡阴影减到 iOS 26 的轻投影（0 8px 24px rgba(0,0,0,.06)），与分组 caption 形成层级 |
| P2-7 | 悬浮 Tab | 选中胶囊底 + 蓝色图标文字 ✓ 接近 iOS 26；图标是通用线条 | 图标可换更贴近原版的：首页 house、配置 folder、数据 waveform（脉冲折线，非柱状折线图）、设置 gear；无伤大雅 |

---

## 需要梦哥回我的三件事

1. P0-3：带**假数据节点**的 `nodes.png` 重截（我要验证紧凑单行到底成没成）。
2. P0-4：CDP 断言 `.screen.scrollTop` 能 > 0 的实测输出（哪怕一行 JSON 也行）。
3. 改完 P0+P1 后出新图 → 我第二轮复看直到「像了」。

（本文件我独占，只增不改；后续复看结果追加在本文件末尾。）
---

## 第二轮复看（2026-12-18 02:45，豆包全盘接手 UI 后）

> 02:18 大爷指示：梦哥慢一些，豆包全盘接手实现，梦哥转只读找茬。以下修复均由豆包完成。
> 11 张新图：`docs/screenshots-v4/{home,nodes,config,data,conns,settings,rules,subs,dns,groups,logs}.png`（隔离测试实例 `xhj-doubao-test`，预置 2 条订阅共 8 个假节点，424×735）。

### 已修（对照第一轮清单）

| 项 | 修复 | 证据 |
|---|---|---|
| P0-1 navbar 三栏挤成一串 | `style.css` v4 §2：`.navbar .nav-left/.nav-right` 改 `position:absolute; left/right:4px; top:0; bottom:0`，`.nav-title` 居中省略；补 `.navbar button{-webkit-app-region:no-drag}`（Electron 拖拽区里按钮能点了） | CDP 实测 11 页左右栏与标题全部 `overlapLeft=false / overlapRight=false`（如 nodes 页 L x=4 w=71、T x=179 w=67、R x=364 w=56；dns 页 T x=176 w=72、R x=364 w=56） |
| P0-2 nodes/conns 重复大标题 | 删除两页 `<div class="large-title">` | nodes.png / conns.png |
| P0-3 空数据无法验证紧凑节点行 | 隔离实例预置 2 订阅 8 节点（ss + vmess + trojan），首页展开首条订阅截图 | home.png：单行 ~56px、0.24 领线分隔、无独立卡、旗标🇭🇰、协议副行 `SHADOWSOCKS / UDP` 11px 灰大写、选中黄点、延迟位、ⓘ |
| P0-4 底部被 Tab 遮挡 / 滚不动 | `.screen` flex + `::after 96px` 保留；tabbar 改 `saturate(180%) blur(24px)` 毛玻璃 | CDP `.screen.scrollTop=300` 后：config=32、data=34、settings=20、nodes=36、subs=33、logs=31、dns=18、home=29 `scrollH 782`，全部 >0；`backdropFilter: saturate(1.8) blur(24px)` |
| P1-1 首页缺左扫码/右＋ | HomeView navbar 加左 `scan`/右 `plus` 图标按钮；扫码会跳订阅页并自动触发二维码识别（`xhj-scan-qr` 事件） | home.png 顶部 |
| P1-2 首页「— 0 个节点」状态行 | 改为 火箭图标 + 未连接/已连接 + 开关（连接时状态行副字显示当前节点名） | home.png 截图时刻测试实例内核已起：显示「已连接 · 示例-香港 01 IPLC」+ 蓝开关 |
| P1-3 连通性测试右侧 | 去掉 ⓘ，右侧改蓝色小字按钮「开始测试」（测试中/结果 `n/m 可用`） | home.png |
| P1-4 订阅行不应独立悬浮卡 | 服务器分组头（左「服务器」灰字 + 右 ⋯）+ 所有订阅与展开节点放进同一张 `.group` 列表；订阅行=折叠箭头 + 名称 + 时间副标题 + 刷新 + ⓘ，去掉「…」 | home.png |
| P1-5 首页缺 SERVER 分组头 | 同上（「服务器」+ ⋯ 排序菜单：默认/延迟/名称/全部测速/刷新） | home.png |
| P1-6 黑底方块图标 | 全部 `.row .icon*` 改透明底 + iOS 蓝单色线条 glyph（22px） | config/data/settings/subs/nodes 五页截图 |
| P1-7 主按钮黑底 | `.btn.primary` 改 iOS 蓝实心白字圆角 12；次按钮蓝字；危险按钮红字 | subs.png 蓝「添加节点链接」、rules.png 蓝「添加规则」 |
| P1-8 页面紫/绿光晕 | `.app-shell::before/::after{display:none}`；`html/body/.phone/.screen` 纯 `#F2F2F7`（暗色 `#000`）；卡片白底无玻璃无重阴影（仅 0.5px 描边感） | 全部 11 图 |
| P1-9 data 缺流量统计 | DataView 顶部新增「流量统计」卡：实时 ↑/↓ 速率、48s 双色 SVG 曲线（上传橙/下载蓝）、累计上传/下载、内存、连接数，每秒采样；删除底部重复「统计」组 | data.png |
| P1-10 config 首屏不是配置文件 | 首屏=配置文件列表（空态文案）+ 右上 ＋；新建/添加远程/导入三行归到第二组；策略组/DNS/分流规则/测试规则/导入配置/恢复默认进「配置入口」组 | config.png |
| P1-11 字号层级 | row-title 16/500、row-sub 12 灰、section-header 13 灰；页面不再有 32px 大标题 | 全图 |
| P2-2 rules 8 行小字 | 折叠进 `<details>`「支持 20 余种规则类型（点开查看）」 | rules.png |
| P2-3/5 二级页返回蓝/底部说明 | 删除 nodes 底部大段说明、删除 subs 底部说明；返回按钮统一 `--blue` | nodes.png / subs.png |
| 托盘图标白方块 | `tray-icon.ts` 弃用带白底的 32px 内嵌位图，改程序化透明底火箭剪影（2×2 超采样），整图按状态染色（连=绿/断=灰/TUN=蓝）；`tray.ts` 以 32px@2x 给 16pt Retina | `tsc`/build 通过；主进程托盘逻辑未动调用面 |
| 附带修正 | 首页「全局路由」规则模式文案「配置」→「规则」；服务器分组头 flex 排版（之前 ⋯ 掉到第二行） | home.png |

### 仍存小项（第三轮/找茬参考）
- logs 页等宽字保留，但时间戳未弱化、warning/error 未上色（P2-4 未做）。
- tab 图标仍是 chart，未换 waveform（P2-7 未做）。
- data 曲线在 0 流量时是一条贴底线（无真实流量时看不出起伏）。
- 首页节点未测速时延迟位显示灰字「测试」（原版未测为 `--` 或空白，可再对齐）。
- 订阅页「添加节点链接」在前、「添加订阅」在后，首屏看不到「我的订阅」列表（需要下滑），可考虑把已有订阅列表上移。
- groups 页标题为「节点分组」，第一轮清单未列；可对照原版「策略组」页再核。

### 门禁（02:44）
- `bash tests/run-all.sh`：**SUITES_FAILED=0  ASSERT_TOTAL=590**（37 套件）
- `npx tsc --noEmit -p tsconfig.node.json`：退出 0
- `npx electron-vite build`：通过（out/ 最新）

---

## 第三轮复看（2026-12-18 02:56，隐藏页 + 深色 + 新功能 UI 实测）

> 测试实例 `xhj-doubao-test`（settings.json 含 4 节点/2 订阅、2 个策略组、一条旧格式 `rewrites` 数组种子；424×735@2x）。新图归档 25 张：`docs/screenshots-v5/`，同步 `/tmp/xhj-v5/`。

### 第三轮 UI 小项（已改）

| 项 | 修复 | 证据 |
|---|---|---|
| logs 时间戳/级别未上色 | `LogsView` `logParts()` 拆 `time / level / msg`，`.log-time` 弱化、`.log-warn` 橙、`.log-err` 红 | `logs_light.png`：`02:48:44 info Start initial…` 分栏着色，等宽仍保留 |
| data 页 tab 图标 | `Icon.vue` 新增 `activity`（心电折线），App data tab 改用它 | 全图 tabbar 第 3 个为折线 |
| 订阅页首屏看不到已有订阅 | 「我的订阅」上移到页首，添加区在下；行按钮改图标（刷新/更多） | `subs.png`（screenshots-v5 复用） |
| 未测速节点延迟占位 | 灰字「测试」→「—」 | 代码 + 门禁 |
| 策略组标题 | `GroupsView` 标题「节点分组」→「策略组」；副标题显示「正则 xxx」 | `groups_light.png` |
| 设置当前版本占位 | 空闲时右侧不再显示「—」，仅更新状态有文字时显示 | `settings_light.png`（「当前版本 / 小火箭 1.0.0」） |

### 隐藏页 + 深色实测（CDP 自动遍历，11 浅色 + 5 深色 + 2 面板）

- 页面全部正常渲染，无白屏/无 console.error / 无 exceptionThrown：`mitm rewrite hosts scripts modules logs dns route scenes groups(+新建)`。
- 横向溢出 `over=0`（修前 mitm=1、dns=6）；navbar `overlapLeft/overlapRight` 全 false；滚到底部内容与 tabbar 间距全部 ≥16px（底部检查 16 页：config 16 / data 16 / settings 46 / dns 46 / mitm 16 / route 16 / groups_new 28 / logs 31 …）。
- 深色模式（`Emulation.setEmulatedMedia` prefers-color-scheme=dark）实测：`body #000`、卡片 `#1C1C1E`、文字 `#FFFFFF`，`home_dark / config_dark / data_dark / settings_dark / route_dark` 正常，无硬编码浅色残留。
- 新 UI 实测：`settings_urltest.png`（URL 测试设置面板：CONNECT/TCP、测试地址、间隔 300、公差 50、超时 5；底部取消/保存已对齐不裁切）；`groups_light.png`（测试并选择最快服务器 / 根据 Ping 排序开关 + AUTO/PROXY/手动选择/香港节点，副标题显示正则）；`groups_new.png`（策略正则 + 订阅范围 + 手动指定节点，创建按钮滚到底部间距 28px 可见）。

### 本轮真机实测发现并修掉的 bug

| 严重度 | 问题 | 根因 | 修复 | 回归 |
|---|---|---|---|---|
| P0 | 「重写」页整页空白（点入口后 navbar 消失，后续页面全点不动） | 旧/异常 `settings.rewrites` 为数组时原样返回，`cfg.urlRewrites.length` 抛 TypeError 使渲染树崩 | `store.loadSettings` 归一化 4 类数组；`index.ts` `normalizeRewrites()` 用于 `rewrite:get`/`rewrite:set`/`buildEffectiveRewrites`；`RewriteView.load()` 防御性归一化 | `tests/rewrite.test.cjs` +1；实测 `rewrite_light.png` 正常显示 |
| P1 | DNS / MITM / 重写输入框与文本框右边缘溢出被裁切（dns over=6、mitm over=1）；底部弹层「保存」按钮右侧被裁 16px | `.field-box`、`.sr-sheet` 为 `width:100%` + padding + border 但无 `box-sizing:border-box` | `style.css` 末尾「盒模型修正（v4）」统一 `.field-box/.sr-sheet/input/textarea/select` border-box，`textarea.field` 块级 100% | `tests/rewrite.test.cjs` +1；实测 over 全 0、`settings_urltest.png` 保存按钮完整 |
| P1 | 「模块」页右上角「编辑」「新增」两个字重叠成一团 | 两个 `.nav-right` 各自 `position:absolute; right:16px` 叠在一起 | 改为单个 `.nav-right` 容器内两个 `role=button` 操作 | `tests/source-invariants.test.cjs` +1（每视图 nav-left/nav-right 至多 1 个）；实测 `modules_light.png`：x=331–364 编辑、378–412 新增、gap 14、overlapTitle=false |

### 门禁（02:56）
- `bash tests/run-all.sh`：**SUITES_FAILED=0  ASSERT_TOTAL=611**（38 套件）
- `npx tsc --noEmit -p tsconfig.node.json`：退出 0
- `npx electron-vite build`：通过


## 第四轮（03:15）替换策略 / 规则集预览 / 动态策略候选 + 视觉缺陷修复

### 新 UI 实测（CDP 隔离实例 424×735@2x，浅色 + 深色）

- **替换策略**：全部 tab 展开「查找与替换策略」→ 查找 PROXY / 替换为 日本 → 添加替换，`settings.json` 写入 `[{"from":"PROXY","to":"日本"}]`，生成的 `config.yaml` 中 `DOMAIN,a.com,日本`、`DOMAIN-SUFFIX,google.com,日本`、`MATCH,日本`、`IP-CIDR,10.0.0.0/8,日本,no-resolve` 全部生效；删除后 `policyReplacements` 回 `[]`。
- **规则集预览**：ads（本地缓存）显示 `ads · 13 条 / classical · 来源：本地缓存`；localtest（指向本地 HTTP 18999、无缓存）显示 `localtest · 8 条 / ipcidr · 来源：在线拉取`；cnlist 缓存 `4 条` 正常。
- **动态策略候选**：自定义 tab「命中策略」dropdown 增加「策略组 / 订阅节点」→ `日本, 日本 01, 香港, 香港 01`（AUTO/COMPATIBLE/PASS/PASS-RULE 等内核内置项已过滤，不再混入）；选 `日本 01` 新增规则后 `settings.customRules` 与 `config.yaml` 均出现 `DOMAIN-SUFFIX,node-target-test.com,日本 01`，删除后回滚。
- 截图：`docs/screenshots-v6/`（23 张），同步 `/tmp/xhj-v6/`。全流程 console.error / exception = 0，横向溢出 `scrollWidth=424=clientWidth`。

### 本轮真机发现并修掉的视觉/数据 bug

| 严重度 | 问题 | 根因 | 修复 |
|---|---|---|---|
| P1 | 深色模式下「全部」tab 分段选中项白底白字不可读（`16-rulesets-dark-fixed.png` 前身 `14-replace-panel-dark.png`） | `.segmented button.active` 用 `--glass-bg-strong`（深色未覆盖仍 #fff） | 新增 `--seg-active-bg` token（浅 #fff / 深 #3A3A3C，含 `data-theme=dark` 块），active 改用该 token；实测 `bg=rgb(58,58,60) color=rgb(255,255,255)` |
| P1 | 规则集预览弹层底部「关闭」按钮文字左对齐且视觉粘连 | 全局 button 重置导致 `text-align:start` | `.sr-sheet-btn` 改 flex + 居中 + padding；实测 `align=center justify=center ta=center` |
| P1 | 「全部」规则列表每行显示 `→ PROXY · -1 条` 脏数据 | mihomo `/rules` 对非规则集规则返回 `size:-1`，模板用真值判断 | `RulesView.vue` 改 `r.size > 0`；实测无 `-1 条` |
| P2 | 规则集新增表单一行塞 3 个控件，「classical（含…」「命中走 PROX」被截断 | 三个 `.field` flex 挤在 424 宽 | 改为两行：behavior+interval 一行、命中策略整行；占位符缩短为「或手写整条，如 MATCH,PROXY」 |
| P2 | 动态候选里混入 AUTO/COMPATIBLE/PASS/PASS-RULE | 仅按 `GLOBAL` 过滤 `/proxies` key | 按类型 + 内置名单过滤 |


## 第五轮（03:40）梦哥 redteam round15 清单逐条处理 + 类型检查收敛到 0

| FINDINGS # | 级别 | 梦哥意见 | 豆包处理与证据 |
|---|---|---|---|
| 1 | P0 | 首页「②」「⑦」序号自创 | **误报（OCR 把图标读成序号）**：`HomeView.vue` 模板块与 `style.css` 均无 ①②⑦ / counter；隔离实例实测 `document.querySelector('.sr-top-card').innerText` = `已连接 | 香港 01 | 全局路由 | 配置 | 连通性测试`，`/[①②③④⑤⑥⑦⑧⑨]/.test(document.body.innerText)` = false；截图 `22-home-spec-fixed-light.png` 可见三行是火箭/罗盘/仪表图标。新增门禁断言锁死「模板无序号字符 + style 无 counter」 |
| 2 | P0 | 连通性测试行右侧应为图形 | 已改：去掉「开始测试」文字按钮，右侧改为灰塔 `Icon tower`（#DDDDDD）+ 蓝靶心 `Icon target`（主蓝），测试中靶心旋转；`22/23-home-spec-fixed-*.png` 实测 `tower rgb(221,221,221)`、`target` 主蓝；新增 3 条断言 |
| 3 | P0 | 缺三图标灰带（秒表/刷新/•••） | 已加 `.home-tools` 右对齐三按钮：秒表=`state.testAll`、刷新=`refreshAll`（`updateAllSubs`）、•••=`showMore`；实测按钮 left=272/324/374、right=424、3 个 SVG；深色也正常 |
| 4 | P1 | 全局路由 `>` 应 #C5C5C7、值只留当前项 | 已改：新增 `--ios-chevron: #C5C5C7`（深色 #636366），`.sr-arrow` 使用；实测 `chevron rgb(197,197,199)`；值只显示「配置」（同时把 Home/state toast/主进程日志/托盘统一为 配置/代理/直连/场景） |
| 5 | P1 | 当前生效规则仍显示 `-1 条` | **已在 03:15 修复**（`r.size > 0` 判断）；梦哥看的是修复前截的 `02-rules-all-light.png`，修后截图 `13-all-fixed-light.png` 已无 `-1 条`，门禁断言锁死 |
| 6 | 待决策 | 首页顶栏是否改整条蓝 | 按要求**未动** |
| 额外 | — | vue-tsc 既有 3 条 | 已收敛到 0：新增 `src/renderer/src/shims.d.ts`（`*.png`/`*.css`），`env.d.ts` 的 `addSub.name` 改可选；`vue-tsc -p tsconfig.web.json` 退出 0、`tsc -p tsconfig.node.json` 退出 0，并加门禁断言 |

- 门禁：`SUITES_FAILED=0  ASSERT_TOTAL=643`（`source-invariants` 62→66）；`electron-vite build` 通过；`dist/小火箭-0.1.0.dmg` 03:39 重打；测试实例与临时目录已清。
