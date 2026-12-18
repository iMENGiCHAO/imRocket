# Round 28：首页视觉重设计

- 重写 `src/renderer/src/views/HomeView.vue` 的模板与 scoped 样式（脚本逻辑与全部 aria-label 保留）：
  - 顶部导航改为蓝色渐变导航，右侧增加「已连接 / 未连接」状态胶囊（带呼吸点）。
  - 新增 Hero 连接卡：连接态蓝色渐变背景 + 火箭光环呼吸动画，显示当前节点与连接开关；未连接为浅色卡片。
  - 新增三格状态统计：上传 / 下载实时速率与累计流量、当前连接数与内存占用。
  - 快捷操作改为两列圆角卡片：全局路由（显示当前模式）、连通性测试（显示测试结果）。
  - 「节点与订阅」工具条使用胶囊按钮（测速/刷新/更多）；订阅卡重做为彩色图标徽章 + 节点数 + 更新时间；节点列表改成灰底容器内白色圆角行，当前节点高亮描边，延迟改胶囊标签；新增空状态引导卡片。
  - 支持浅色/深色主题（深色下卡片改为深灰渐变与阴影）。
- 验证：`npx electron-vite build` exit 0；`bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=423`；隔离 `--user-data-dir=/tmp/xhj-ui-home-r28 --remote-debugging-port=9283` 启动后用 CDP 截图检查空订阅状态与展开 2 节点订阅状态，布局、文字、节点行、底部 Tab 栏均正常（截图仅作检查，已删除）。
- 收尾：已关闭隔离测试实例并清理 /tmp 临时目录；未触碰真实用户数据与 v2rayN 10808。

## 追加：Logo 展示
- 首页导航栏加入小火箭 Logo（`src/renderer/src/assets/logo.png`，28×28 圆角）；设置「关于」行加入 44×44 Logo 与应用名。
- 开发模式（`npx electron .`）通过 `app.dock.setIcon(build/icon.png)` 使用小火箭 Dock 图标，避免显示 Electron 默认图标；打包版继续使用 `build/icon.icns`。
- CDP 验证 `.home-logo` 加载成功（`complete:true`, `naturalWidth:1024`），截图确认首页顶部 Logo 正常显示；全量门禁仍 423 断言全绿，build exit 0，已重新打包 DMG。
