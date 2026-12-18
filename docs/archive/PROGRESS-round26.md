# Round 26：检测代理 + 代理共享

- `src/main/detect.ts`：`parseScutilProxy()` 解析 `scutil --proxy`；`detectProxy()` 并发检查控制器(9090)、混合端口(7897)、HTTP 代理请求（默认 delayTestUrl，https 目标转明文 http 做代理诊断）、DNS（www.gstatic.com）和系统代理。`getSysProxy` 在 mac 下读取 scutil。
- `src/main/index.ts`：新增 `proxy:detect` 与 `net:lan`。`ipcMain.handle('net:lan')` 读取 `os.networkInterfaces()`，返回监听端口、allowLan 状态，以及每个局域网地址的 `http://ip:port` / `socks5://ip:port`。
- 接线：`src/preload/index.ts` 暴露 `detectProxy` / `lanAddresses`，`src/renderer/src/env.d.ts` 补类型；`SettingsView.vue` 增加「检测代理」区块（按钮 `aria-label="检测代理"` + 结果弹层）和「代理共享」区块（开关 `aria-label="代理共享开关"`，开启后显示并支持复制 LAN 地址）。修复了模板插入错位导致的 SFC 编译错误。
- 测试：新增 `tests/detect-lan.test.cjs`（5 断言：4 个 scutil 解析用例 + main/preload/env/SettingsView 接线），并加入 `tests/run-all.sh`。全量门禁：`SUITES_FAILED=0 ASSERT_TOTAL=410`。
- 构建：`npx electron-vite build` exit 0。
- 真机 CDP（`--remote-debugging-port=9283`）：确认设置页渲染 `uiBtns:["检测代理","代理共享开关"]`；`window.api.detectProxy()` 返回核心运行=true、controller `{ok:true,ms:112}`、mixedPort `{ok:true,port:7897}`、dns `{ok:true,ip:"180.163.151.162"}`、systemProxy `{on:true,port:"10808"}`；`lanAddresses()` 返回 `{port:7897,allowLan:false,addresses:[{ip:"192.168.1.2",http:"http://192.168.1.2:7897",socks5:"socks5://192.168.1.2:7897"}]}`。
- 边界与说明：检测代理的 HTTP 代理请求在真实内核未能出站时会如实返回摘要 `异常 1 项：代理请求失败`（本轮测试时为 `ECONNRESET`，同端口 curl 亦 000），不是误报成功；代理共享只负责 allowLan 开关与地址展示，不修改系统代理（用户 v2rayN 的 10808 系统代理未动）。
- 收尾：已停止测试启动的 app/mihomo，恢复 `settings.json` 与 3 个真实订阅（466 节点），清理临时备份日志。
