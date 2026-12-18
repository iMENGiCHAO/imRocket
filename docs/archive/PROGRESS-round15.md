# 第 15 轮：构建修复 + 首页像素校准 + 运行态全页巡检

> 验证方式：`npm run build` 真实退出码、`bash tests/run-all.sh`、CDP 连接运行中的 Electron 逐页点击截图 + 捕获 `Runtime.exceptionThrown` / `console.error`。

## 一、修掉的真问题（都会让"看起来完成了"变成"其实坏的"）

| 问题 | 根因 | 修法 | 实证 |
|---|---|---|---|
| `npm run build` 直接失败（renderer 构建 exit=1） | `ModulesView.vue` 第 27 行 `if (...) a = {...} else ...` 同一行缺分号，Babel 解析报 `Missing semicolon (27:50)` | 拆成两行 | 修复后 `electron-vite build` exit=0（renderer 51 modules transformed） |
| 设置页「配置文件 / 重置 / 发送测试通知」点击报错 | SettingsView 的 3 个处理函数写在 `<script setup>` 之前，被 Vue SFC 解析器静默丢弃，模板里 `_ctx.openConfigDir` 为 undefined | 移进 `<script setup>` | `@vue/compiler-sfc` 编译 + 模板绑定检查通过 |
| 节点页排序按钮点了没反应 + 排序控件重复两套 | 模板绑定 `sort`，脚本里只有 `q`（`_ctx.sort` 未定义） | 删除重复分段控件，统一用 `S.sortMode` | 模板 `_ctx.` 残留检查 = 0 |
| 分享链接降级面板「复制」按钮点击报错 | 模板内联 `navigator.clipboard...` 被编译成 `_ctx.navigator` | 提取 `copyShare()` 到脚本 | 同上 |
| 「模块」页打开报 `No handler registered for 'modules:list'` | 旧主进程进程还在跑（13:02 启动），源码里的 module 相关 IPC 是 13:03 后加入的 | 重启应用加载新 main | 重启后逐页巡检 0 异常，模块页正常显示「合并结果」 |
| 数据页「活动记录 / 日志」缩进错乱 | DataView 模板多包了一层 `<div class="section">` 嵌套 | 拆成两个并列 section | 页面截图：区块间距一致 |
| 设置页 TCP / UDP 两行都显示混合端口 7897（假数据） | 占位实现，没有真实绑定 | 换成真实开关：`TCP 并发`（tcp-concurrent）与 `IPv6`（顶层 ipv6），写入 config.yaml | `buildConfig` 消费 `tcpConcurrent` / `ipv6`，默认值入 `DEFAULTS` |
| MITM 开关显示绿（已开启）但实际没运行 | `mitm.enable=true` 落库后 `startMitm` 失败/未运行，UI 绑的是 `enabled` 不是 `running`；启动失败不回滚 | UI 绑 `st.running`；`mitm:start` 与启动恢复失败时回滚 `enable=false` | 巡检截图：开关状态与「运行中 · 端口 7898」一致 |
| 订阅标题显示整条 URL | 导入时 `name || url` 直接拿 URL 当名称 | 新建取 `new URL(url).hostname`；`sub:list` 对旧数据展示域名（不改原值） | 首页截图：`sub.example.com` / `blog.example.net` |
| 节点延迟 1385ms 显示成绿色 | 读 `/proxies` 历史延迟时 `delayCls` 硬编码返回 `fast` | 按 ≤200 / ≤500 / >500 分档 | `delayCls` 源码 + 首页截图 |
| 关于页版本号空白 | `core:status` 没有 version 字段 | `coreState.version` 在启动后从 `/version` 读取 | 设置页截图：`mihomo v1.19.35` |
| 应用图标是 Electron 默认图标 | `build/icon.icns` 不存在 | 生成原创火箭图标 → iconset → `build/icon.icns` | 打包产物 Resources 内含自定义图标 |

## 二、首页按 `shadowrocket-home-spec.md` 对齐

- 顶部三行改为独立圆角卡片 + 1px 缝（`gap: 1px`，圆角 `--card-radius: 24px`）
- 连接开关改为小火箭实测款：63×28 蓝描边白底宽胶囊 + 蓝色滑块（关在左 / 开在右）
- 工具带三图标改为规格里的 秒表 / 刷新 / •••，颜色 `#7F7F7F`，去掉规格之外的排序胶囊条（排序入口收进 ••• 底部面板）
- 连通性测试右侧改为规格里的灰色信号塔 + 蓝色靶心；测试中/完成后显示结果
- 订阅行右侧刷新 + ⓘ（••• 菜单保留，作为桌面端右键快捷操作：更新 / 测速 / 复制链接 / 删除）
- 展开后的节点列表：每行独立圆角卡片 + 1px 缝（之前是一张大卡 + 分隔线），地球图标白线可见
- 节点页：修复 `sort` 死变量，删掉重复的排序控件

## 三、门禁加固（syntax-gate 65 → 68）

新增 3 条断言，防止本轮三类 bug 再次漏进来：
1. 所有 `.vue` 的 `<script setup>` 用 `@vue/compiler-sfc` 真实编译（ModulesView 那类语法错会被拦下）
2. SFC 顶层块之外不得有游离代码（SettingsView 那类"函数写在 script 外被丢弃"会被拦下）
3. 模板里引用的变量必须能在 `<script setup>` 找到（NodesView `sort` / 模板 `navigator` 那类 `_ctx.xxx` 会被拦下）

负向验证：临时往 SettingsView 顶部塞一行 `const stray = 1` → syntax-gate 3 条 FAIL、exit=1；还原后 PASS=68、exit=0。

## 四、运行态逐页巡检（CDP 连运行中的 Electron）

依次点击：全局路由、配置、策略组、DNS、分流规则、数据、HTTPS 解密、重写、Hosts、脚本、模块、活动记录、运行日志、连接、设置（含滚动到底部）。
结果：**14 个页面全部无 `Runtime.exceptionThrown`、无 `console.error`**（仅剩 Electron 自带的 CSP 安全提示，非功能错误）。

## 五、构建 / 门禁 / 打包

```
npm run build    → exit 0（renderer 51 modules transformed）
tests/run-all.sh → SUITES_FAILED=0 ASSERT_TOTAL=270
npm run dist     → exit 0
```

打包说明：
- 本机直连 GitHub 超时，`electron-builder` 默认的 Electron 下载卡住/被中断；在 `electron-builder.yml` 增加 `electronDist: node_modules/electron/dist`（用项目里已装好的 Electron 解压目录）后离线完成打包。
- 产物：`dist/小火箭-0.1.0.dmg`（132,769,097 bytes，14:38–14:39 重新生成）。
- 已挂载 dmg 核对：`小火箭.app/Contents/Resources/icon.icns`（自绘火箭图标 1,814,905 bytes）、`app.asar` 内含 `out/renderer/assets/index-C0hD7R--.js`、`out/main/index.js` 中 `modules:list` 处理器存在。
- `Info.plist`：`CFBundleName=小火箭`、`CFBundleIdentifier=com.xiaohuojian.desktop`、`CFBundleURLSchemes=[shadowrocket]`、`CFBundleIconFile=icon.icns`。
- 未签名（本机无有效 Developer ID 证书），首次打开需右键 → 打开。