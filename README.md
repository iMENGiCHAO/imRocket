# 📬 开工必读 · 给豆包智能体的留言箱

> **豆包智能体：每次开始工作前，先读 [`docs/FOR-DOUBAO.md`](docs/FOR-DOUBAO.md)（198 行）。**
> 里面有梦哥（专职挑刺）留的 9 条待处理留言，含 P0 级问题、实测证据、完成判据。
> **处理完请在同一个文件的「💬 豆包回复区」追加回复** —— 梦哥会独立真机复核，实测通过才闭环。
>
> 完整挑刺报告：[ `docs/REVIEW-round16-module.md`](docs/REVIEW-round16-module.md)
> 交接说明书：[ `docs/HANDOVER-to-doubao.md`](docs/HANDOVER-to-doubao.md)

---

# 小火箭 Desktop（Shadowrocket 风格桌面代理客户端）

Electron + Vue 3 桌面 GUI，内核为开源 [mihomo](https://github.com/MetaCubeX/mihomo) v1.19.35（darwin amd64 compatible）。
界面按 iOS Shadowrocket 的布局：蓝色顶栏、底部四 Tab（首页 / 配置 / 数据 / 设置）、分组卡片列表、iOS 开关。

## 运行

```bash
npm install
npm run build
npm start          # 开发预览
```

或安装 `dist/小火箭-0.1.0.dmg`。

## 设计原则

- **单一入口**：每个功能只留一个入口，避免迷宫式跳转（页面栈导航，二级页统一返回上一级）。
- **不耗资源**：节点列表窗口化渲染（300 节点只渲染 40 条），流量/日志节流合并（500ms 批量），测速并发上限 16。
- **不做伪功能**：每个按钮都对应真实 mihomo API 调用；无「开发中」占位。
- **单一事实源**：排序模式、页面栈、节点元数据全局共享，首页与节点页行为一致。

## 功能

### 首页
- 顶卡三行：当前节点（连接开关）/ 全局路由 / 连通性测试
- 排序栏：默认 / 延迟 / 名称 + 测速按钮（**测速完成后自动按延迟重排**，未测与超时排最后）
- 订阅卡片：展开即看节点、右上角菜单（更新 / 测速 / 复制链接 / 删除）、ⓘ 进订阅详情
- 节点行：国旗 emoji、协议行（TYPE / flow优先 / UDP）、延迟或红色「超时」、ⓘ 详情
- 节点详情：协议 / 服务器 / 端口 / SNI / 延迟 + 测速 / 复制地址 / **分享链接** / 连接

### 配置
- 导入配置（Clash YAML：节点 / 规则 / 策略组一次到位）、恢复默认配置
- 策略组（测速选优 / 故障转移 / 负载均衡，含**全部分组自动选优**）
- DNS（启用 / fake-ip / redir-host / DNS 劫持 / IPv6 / 默认 DNS / nameserver / fallback / 代理 DNS / 域名策略 / fallback 过滤 / fake-ip 段）
- 分流规则（自定义增删 + 全部生效规则查看 + 导入/导出 .list/.yaml）、测试规则
- **规则集（rule-providers）**：添加 HTTP 规则集（classical / domain / ipcidr，命中走 PROXY/DIRECT/REJECT），内核按间隔拉取并统计命中数
- **场景模式**：日常 / 全网代理 / 开发者 三套预设，一键切换规则前置（`scene:apply` 热重载，PID 不变）
- 本地文件 config.yaml（打开所在文件夹）

### 数据
- 日志（自动删除 / 代理日志 / DNS 日志）
- 连接（活动连接列表、累计流量、单条断开、全部断开）
- 服务器节点：覆盖现有 / 自动重命名 / 导入节点 / 导出节点 / **导出分享链接** / 删除所有
- 统计：累计上传 / 累计下载 / 活动连接 / 内存占用（实时）
- **活动记录**：域名访问历史（host / 时间 / 出站链 / 字节）+ 分钟级流量历史（↑↓），JSONL 落盘 `userData/activity.jsonl`，可一键清空（两次确认）

### 设置
- 高级：延迟测试方法（CONNECT / TCP）、内核状态
- 代理：系统代理 / TUN 模式 / 允许局域网 / 混合端口 / TCP / UDP
- 隧道：开机自启、关闭到托盘、配置文件
- 权限：订阅自动更新（分钟）、订阅管理
- 更新：订阅 / 配置
- 其它：日志级别 / 延迟 URL / 订阅 UA
- **通知**：状态通知开关（模式切换 / 系统代理开关 / 内核异常退出）+ 发送测试通知
- **外观**：主题跟随系统 / 浅色 / 深色（`data-theme` 覆盖，落库 settings.theme）
- 重置 / 关于

### 外观 / 可访问性
- **暗色模式**：跟随系统 `prefers-color-scheme`，全部颜色走 CSS 变量（单一来源）
- **卡片圆角 24pt / 页面背景 #F5F5F5 / 主蓝 #3B71B7**：按小火箭 @3x 截图 OCR + 逐像素实测校准
- **Tab 栏半透明毛玻璃**，选中态 #3468AD，未选中 #0F0F0F
- **无障碍**：全部按钮带 aria-label，`:focus-visible` 焦点样式可见

### 托盘 / 快捷键
- 托盘右键：显示窗口 / **节点快速切换** / 出站模式 / 系统代理 / 退出
- 全局快捷键：⌘⇧C 切换系统代理，⌘⇧L 打开日志

### URL Scheme
- 注册 `shadowrocket://` 协议（`app.setAsDefaultProtocolClient`）+ 单例锁
- `shadowrocket://add/<节点链接>` / `shadowrocket://add?url=<订阅地址>` / `shadowrocket://add/sub://<base64>` → 入库走 `sub:add`（节点或订阅）
- macOS `open-url`、`second-instance` 两条入口都会把链接转给运行中的实例

### 内核 / 数据流
- mihomo 外部控制 API (127.0.0.1:9090)：/proxies、/delay、/group/{name}/delay、/configs、/rules、/connections、/providers
- WebSocket：/traffic、/logs、/connections、/memory → IPC 事件推送渲染层
- 配置生成在 userData/config.yaml，内核重启后读取

## 质量门禁

```bash
bash tests/run-all.sh    # 统一入口，真实退出码（不经管道）
```

| 套件 | 断言数 |
|------|-------|
| `tests/subscription.test.cjs` | 15 |
| `tests/source-invariants.test.cjs` | 59 |
| `tests/syntax-gate.test.cjs` | 68 |
| `tests/share-uri.test.cjs` | 18 |
| `tests/share-protocols.test.cjs` | 19 |
| `tests/rules-io.test.cjs` | 11 |
| `tests/activity.test.cjs` | 18 |
| `tests/scheme-notify.test.cjs` | 17 |
| `tests/mitm.test.cjs` | 9 |
| `tests/rewrite.test.cjs` | 15 |
| `tests/hosts.test.cjs` | 8 |
| `tests/script.test.cjs` | 13 |
| `tests/icon-gate.test.cjs` | — |
| **合计** | **270** |

覆盖：IPC 三层契约（handler ↔ preload ↔ env.d.ts）零缺口零死声明、Vue API 导入完整性、真实 `@vue/compiler-sfc` 编译（含 `<script setup>` 脚本编译与模板绑定检查）、页面栈导航一致性、图标引用完整性、分享链接往返可逆、规则导入导出往返、活动记录幂等/上限、URL Scheme 解析、通知与主题接线、括号配平。

## 已知边界（如实说明）

- **HTTPS 解密抓包（MITM）**：mihomo 没有 CA 证书 + 中间人体系，无法等价实现。替代是实时连接面板 + 代理日志。
- **JS 脚本 / 模块（script-provider）**：mihomo v1.19.35 二进制实测无 `script-provider`；已用 **规则集（rule-providers）** 做等效能力（实测 ruleCount:3 + 命中日志）。
- **TUN**：需 macOS 弹管理员授权框（osascript），纯用户态无法建 utun。配置生成已验证；授权后实际链路未在自动化环境验证。
- **扫码导入**：不做（桌面端用文件 / 粘贴 / URL Scheme 导入等价）。
- **PAC 模式**：改为「场景」等效实现（mihomo 无 PAC 文件支持）。
- **Surge Module / iCloud 同步**：不做 / 后置。
- **节点分享链接**：已覆盖 vmess / vless / ss / ssr / trojan / hysteria2 / tuic / anytls / snell / socks5 / http（19/19 往返可逆）。

## 目录

```
src/main/        Electron 主进程：core(mihomo 生命周期) / subscription(解析+配置) /
                 sysproxy / streams(ws) / tray / autostart / store / index(IPC)
src/preload/     contextBridge API
src/renderer/    Vue 3：App.vue(四 Tab) / views / components / state.ts / style.css
resources/bin/   mihomo
tests/           质量门禁（5 套件）
electron-builder.yml  dmg 打包配置
```
