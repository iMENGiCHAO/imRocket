# 第 22 轮进度：扫码导入（MATRIX #37 / §7.3）

## 完成内容

- **主进程** `src/main/index.ts` 新增 `qr:pickImage` IPC：`dialog.showOpenDialog` 选择图片（png/jpg/jpeg/webp/bmp/gif），限制 12MB，返回 `data:image/<mime>;base64,...` dataURL；可选 `filePath` 参数用于自动化直读。
- **preload / env.d.ts**：暴露 `pickQrImage(filePath?)` 类型。
- **渲染层** `src/renderer/src/views/SubsView.vue`：
  - 添加节点链接区新增按钮 `aria-label="二维码图片扫码导入"`。
  - `import jsQR from 'jsqr'`；`decodeQrFromDataUrl` 用 `new Image()` + Canvas `getImageData` + `jsQR(data,w,h)` 解码。
  - `NODE_URI_RE` 识别 `vmess/vless/ss/ssr/trojan/hysteria2/hy2/tuic/anytls/snell/socks5/socks`；`http(s)://` 识别为订阅。
  - 识别结果用底部弹层 `sr-sheet` 显示原文，提供取消 / 确认导入；确认后节点用 `content`、订阅用 `url` 调 `addSub`，toast 后刷新订阅与代理。
  - 扫描时 `window.__xhjQrTestPath` 存在则作为 `pickQrImage(filePath)` 传入，便于 CDP 自动化；正常用户为 `undefined` 走系统选图。

## 三关证据

1. **纯逻辑单测**：新增 `tests/qr-scan.test.cjs` 5 断言，全部通过：
   - jsQR 能解出 `qrcode-generator` 生成的 `ss://...#QR%20TEST` 矩阵。
   - jsQR 能解出 `https://example.com/sub?token=abc123` 矩阵。
   - main `qr:pickImage` 存在、dataURL 构造、扩展名过滤、12MB 限制。
   - preload 调 `qr:pickImage`、env 有 `pickQrImage` 类型。
   - SubsView 接线 jsQR、pickQrImage、节点/订阅分类、确认导入与入口按钮。
2. **接线门禁**：`bash tests/run-all.sh` → `SUITES_FAILED=0  ASSERT_TOTAL=370`，其中 `qr-scan exit=0 PASS=5 FAIL=0`；`npx electron-vite build` exit 0。
3. **真机 CDP + 文件实测**：
   - 用 `qrcode-generator` 生成二维码 SVG，经本地 Google Chrome headless 截图为 `/tmp/xhj-qr-test.png`（3,144 B）。
   - `window.api.pickQrImage('/tmp/xhj-qr-test.png')` → `{"ok":true,"name":"xhj-qr-test.png","len":4214,"head":"data:image/png;base64,iVBORw0K"}`。
   - 打开订阅页点击扫码按钮 → 预览 `{"sheetText":"扫码结果 · 节点链接\nss://YWVzLTI1Ni1nY206cGFzcw@127.0.0.1:8388#QR%20TEST\n取消导入","previewShown":true}`。
   - 点击导入 → `{"toast":"扫码导入成功，共 468 个节点","sheetGone":true,"headers":["添加节点链接","添加订阅","我的订阅（5）"],...}`，`/proxies` 出现 `QR TEST`，`subscriptions.json` 中 `扫码节点` 的 `content` 为二维码原文。
   - 清理：删除临时 `扫码节点` 订阅，最终 `subscriptions.json` id 列表与测试前备份完全一致：`sub-1797339695549`(11 节点)、`sub-1797344345137`(452 节点)、`sub-local-nodes`(3 节点)；测试 app 已停。

## 未完成 / 人工依赖

- **TUN 模式**（MATRIX #6 ⚠️）：`tun:set` 通过 `osascript ... with administrator privileges` 启动 root 内核（`core.ts startCoreElevated`）。当前环境 `sudo -n true` 返回 `sudo: a password is required`，自动化无法替用户输入 macOS 管理员密码，需真机人工点一次授权弹窗验证。代码路径、回滚逻辑、普通内核恢复均已存在。
