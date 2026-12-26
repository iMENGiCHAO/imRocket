# iMrocket · Apple HIG Layout 落地复核（2026-12-23）

对照来源：Apple Human Interface Guidelines — Layout（https://developer.apple.com/design/human-interface-guidelines/layout）及同页关联的 Accessibility（Increase Contrast / Reduce Motion / Reduce Transparency / text size）。

结论：**桌面端 HIG 的主要布局与可访问性要求已经落地；本轮补齐了 3 个明确缺口。** Electron 不是原生 AppKit，下面区分「已按 HIG 实现并可在本应用验证」与「平台/证书限制无法通过代码伪造」。

## 一、已落地（本轮开始时已存在）

| HIG 要求 | iMrocket 实现 | 证据位置 |
|---|---|---|
| 响应式布局：窄窗单列、宽窗多列，避免内容无限拉伸 | 窄窗 360–424px 单列；宽窗（≥960px）左侧 210px 导航 + 主内容区，主内容 max-width 1440px，设置/配置/数据/订阅双列栅格 | `src/renderer/src/style.css` 的 `.app-shell.wide`、`.wide-side`；`App.vue` 宽屏 7 个快捷入口 |
| 安全区：内容避开刘海/圆角/底部指示条 | 窗口顶部 `env(titlebar-area-height)` / 28px 标题栏安全区；底部 `env(safe-area-inset-bottom)`；macOS `titleBarStyle: 'hiddenInset'` + `trafficLightPosition: { x: 14, y: 8 }` | `style.css`、`src/main/index.ts` |
| 最小点击/行高 44pt | 列表行 44–48px，按钮命中区 ≥44px | 各 View / `style.css` |
| 原生菜单与缩放 | 原生应用菜单，View 菜单含 Zoom In / Zoom Out / Reset Zoom（⌘+/⌘-/⌘0） | `src/main/app-menu.ts` |
| 键盘可达性与焦点可见 | `:focus-visible` 4px 焦点环；弹层焦点陷阱、Esc 关闭；⌘F 搜索、⌘K 命令面板、⌘, 设置、⌘1–4 切主 Tab | `modal.ts`、`App.vue` |
| Reduce Motion | `@media (prefers-reduced-motion: reduce)` 关闭过渡/缩放动画 | `style.css` 多处 |
| 系统浅/深色外观 | `prefers-color-scheme` 全量 token；深浅两套主题 | `style.css` `:root` 与 `@media (prefers-color-scheme: dark)` |
| 窗口最小尺寸 | 窄窗 360×520；宽窗 960×600 | `src/main/index.ts` |
| 滚动收缩底栏（X / Instagram 式） | 向上滚动底栏收缩为左下主页胶囊；下滑恢复；点胶囊恢复全部 | `App.vue` + `style.css`；E2E 266 项 |

## 二、本轮补齐的缺口

1. **Respect Increased Contrast（`prefers-contrast: more`）**
   - 在 `style.css` 末尾新增浅色/深色两套高对比 token：提高 `--secondary`、`--tertiary`，加深 `--sep`、`--inner-border`、`--lg-line`、`--lg-line-outer`、`--neu-line`。不改变任何布局尺寸，仅在系统开启「增强对比度」时生效。
2. **Respect Reduce Transparency（`prefers-reduced-transparency: reduce`）**
   - 关闭侧栏、底栏、主页胶囊、弹层、右键菜单、toast、遮罩的 `backdrop-filter`，并把半透明表面改为不透明 `var(--card)`。
3. **深色模式窗口底色**
   - 旧代码 BrowserWindow `backgroundColor` 固定 `#F7F7F8`，深色模式启动/缩放可能白闪。新增 `windowBgColor()` 读取 `nativeTheme.shouldUseDarkColors`，并监听 `nativeTheme.updated` 动态 `setBackgroundColor`；浅色 `#F7F7F8`，深色 `#1C1C1E`。
4. **清理重复声明**
   - 删除 `style.css` `body` 中重复 3 次的 `font-family`、重复 3 次的 `letter-spacing`、重复 2 次的 `background`，保留单一来源。

## 三、未做或不能做（如实说明）

| 项目 | 状态 | 原因 |
|---|---|---|
| App Store / TestFlight / 公证分发 | 未做 | 无 Apple Developer 账号（用户明确排除） |
| 原生 AppKit 控件与系统 VPN 面板 | 未做（不可用代码伪造） | Electron + 系统代理/TUN 形态；iOS 设备级 VPN 需 Network Extension + 签名 |
| 动态字体（macOS 系统字号） | 以页面缩放（⌘+/⌘-/⌘0）与系统显示缩放替代 | Chromium 在 macOS 不跟随系统 Dynamic Type；未硬造伪设置 |
| 72h 长稳样本 | 未有完整样本 | 本轮已有本地重测数值，长稳仍建议单独跑 |

> 说明：HIG 不是「照抄一套像素」；本轮把能落到 Electron/CSS/原生窗口层的部分全部落地，并用测试守住（`tests/css-integrity.test.cjs`、`tests/theme.test.cjs`、`tests/streams-stop.test.cjs` 中新增断言）。