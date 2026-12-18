# 第 19 轮：交互 P0-1/2/4 + 新 LOGO + v2rayN 共存实测

## 交付
- 应用图标：`build/icon.png`（1024×1024）与 `build/icon.icns` 换成蓝色渐变圆角方块 + 白色火箭；DMG 内 `icon.icns` SHA256 与 build 一致（`a181adf1…`）。
- 交互 P0-1 右键菜单：
  - 节点行：连接 / 测试延迟 / 拷贝链接 / 二维码 / 复制节点 / 编辑 / 删除（7 项）。
  - 订阅行：更新 / 测试全部 / 编辑 / 删除（4 项）。
  - 新增 IPC：`nodes:duplicate`、`nodes:update`、`nodes:removeMany`、`sub:updateMeta`；二维码使用 `qrcode-generator` 本地 SVG（不联网）。
- 交互 P0-2 编辑模式：工具栏「编辑」→ 勾选框 + 全选/取消全选 + 已选计数；复制（所选节点链接合并写入剪贴板）、删除（弹窗二选一：删除全部节点 / 只删超时节点）、折叠（分类名 + 来源：已选 / 全部本地节点 / 全部订阅节点；写入 `settings.folders`，重启后分类保留，分类内节点从主列表折叠）。
- 交互 P0-4：设置 > 订阅「根据 Ping 排序」开关；写 `settings.sortByPing/sortMode`；`delayRank` 回退读取 mihomo `/proxies` 的 history，重启后立即按延迟升序（超时/未测置底）。
- 交互 P0-3（32 token 配色）本轮未做，留待下一轮。

## 三关证据
- 门禁：`bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=352`；`electron-vite build` exit 0。
- 真机 CDP 实测（临时测试订阅 TMP-R19 + 3 个假节点，测试后已删除并恢复）：
  - 节点右键菜单文字 = 7 项；二维码弹出 SVG 且显示 ss:// 链接；复制节点生成「TMP-R19-B 副本」（proxyCount 466）；编辑改名+改服务器/端口为 `TMP-R19-EDITED · 127.0.0.77:19977`；删除后 toast「节点已删除」。
  - 测速 TMP-R19-A → 超时；编辑模式「已选 2 个」→ 复制 toast「已复制 2 条节点链接」且剪贴板读回两条 ss://；折叠 TMP-FOLD 后主列表 TMP 行 0、`settings.folders` 落盘；`location.reload()` 后分类仍在；删除分类后 B/C 回到列表。
  - 删除弹窗按钮 = 删除全部节点 / 只删超时节点 / 取消；点只删超时节点 → toast「已删除 1 个超时节点」，剩 B/C。
  - 订阅右键菜单 = 更新 / 测试全部 / 编辑 / 删除；测试全部 toast「测试完成：0/2 可用」；编辑订阅改名 TMP-R19-RENAMED 成功；菜单删除订阅成功。
  - 根据 Ping 排序：开启后 `sortByPing:true, sortMode:'delay'`，reload 后开关仍 on；节点页 50 个可见节点与 /proxies history 延迟逐项比对升序违例 0（前 6 个 104/185/260/272/279/285ms）；关闭后 `sortByPing:false, sortMode:'default'`。
  - 清理：临时订阅、本地节点订阅已删除，订阅恢复 2 个（11 + 452 节点），`sortByPing=false, folders=[]`。
- 与 v2rayN 共存：xray PID 38266 监听 127.0.0.1:10808/10809；启动本应用并运行内核（mihomo 监听 7897、controller 9090）后：
  - `curl --proxy http://127.0.0.1:10808 https://www.gstatic.com/generate_204` → `204`（启动前 204 / 启动后 204）。
  - `scutil --proxy` 仍为 HTTPProxy=127.0.0.1 HTTPPort=10808 HTTPSPort=10808 SOCKSEnable=1 SOCKSPort=10808（未改动系统代理）。
  - `curl http://127.0.0.1:9090/version` → mihomo v1.19.35；端口 10808/10809 与 7897/7898/9090 不重叠。
  - 注意：本应用设置 `sysProxyOn=false`、`tun.enable=false`；若手动打开本应用「系统代理」或 TUN，会与 v2rayN 抢占系统代理/路由。
- DMG：`dist/小火箭-0.1.0.dmg` 143,619,312 B，只读挂载校验 icon.icns SHA 一致、bin/mihomo、Resources/geo 三库、shadowrocket scheme、app.asar 含 qrcode-generator。
