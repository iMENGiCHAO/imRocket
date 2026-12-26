# TUN 真机授权六场景验收

本文记录 **v0.2.0** TUN（管理员授权启动 mihomo 内核）在真实 macOS 上的验收结果，覆盖首次授权、已授权热切、取消授权、TUN 接管中切节点、正常退出、强杀清理六个场景，共 **21 项断言，全部通过**。

> 验收使用隔离实例：独立 `HOME`、独立端口（mixed `17901` / controller `19096`），不改写系统现有代理配置，也不影响正在运行的 `/Applications/iMrocket.app`。系统代理策略固定为 `keep`（全程保持关闭），避免测试改动本机网络基线。

---

## 1. 环境与结论

| 项 | 值 |
|---|---|
| 日期 | 2026-12-20 |
| 系统 | macOS 15.8.1（x86_64） |
| 应用版本 | iMrocket / iMrocket 0.2.0（`npm run build` 最新产物） |
| 内核 | 随包 mihomo（普通用户 / root 提权两种运行方式） |
| 验收结果 | **PASS=21 FAIL=0**，进程退出码 `0` |
| 验收后基线 | 默认路由 `en1`，无 `utun` 接管路由，系统代理 `Enabled: No`，无遗留 root 内核与 launchd 作业 |

---

## 2. 六场景明细

### 场景一：首次开启 TUN（首次授权）

| 断言 | 结果 | 实测证据 |
|---|---|---|
| TUN-A0 隔离设置未被迁移改写 | PASS | `sysProxyMode=keep sysProxyOn=false proxyOff=true` |
| TUN-0 隔离实例就绪 | PASS | `mainPid=50557 corePid=50606 userCore=1` |
| TUN-1.1 首次开启弹管理员授权框，登录后开启成功 | PASS | 耗时 `20757ms`，`dialog=true` |
| TUN-1.2 提权内核以 root 运行且 TUN 配置落盘 | PASS | `rootPid=50886 coreStatusPid=50886 configTun=true` |
| TUN-1.3 系统网络由本应用 TUN 接管 | PASS | `iface=utun4 routes=1`，网关 `198.18.0.1`，摘要“当前由iMrocket TUN 接管系统网络” |
| TUN-1.4 开启期间网络可用且不改系统代理 | PASS | `curl=200 sysProxyOff=true` |

### 场景二：已授权后热切（不重复弹授权框）

| 断言 | 结果 | 实测证据 |
|---|---|---|
| TUN-2.1 热切栈（mixed→system）无授权框、内核 PID 不变 | PASS | `elapsed=2202ms iface=utun4 pid=50886` |
| TUN-2.2 热关闭 TUN 无授权框、utun 路由撤掉、内核存活 | PASS | `elapsed=1263ms occupied=false routes=0 running=true` |
| TUN-2.2b 热关闭后系统代理保持未改动且网络可用 | PASS | `proxyOff=true curl=200` |
| TUN-2.3 热重开 TUN 无授权框、不重启内核、重新接管 | PASS | `elapsed=2999ms iface=utun4 pid=50886` |
| TUN-2.4 热切全程 root 内核 PID 不变 | PASS | `before=50886 after=50886` |

### 场景三：取消授权（拒绝输入管理员密码）

| 断言 | 结果 | 实测证据 |
|---|---|---|
| TUN-3.1 错误原因明确为已取消授权，TUN 标志回滚 | PASS | 弹出授权框；错误信息包含“已取消授权”，`tun.enable=false` |
| TUN-3.2 回退普通内核、无 root 残留、网络保持连通 | PASS | `corePid=51727 userCore=1 root=0 curl=200` |

> 第二会话就绪（TUN-B0）：`mainPid=51486 corePid=51623 running=true lastError= userCore=1`。该会话之前经历了 13 次内核绑定重试日志（`External controller listen error: listen tcp 127.0.0.1:19096: bind: address already in use`），由启动重试逻辑自动恢复，未向用户报错。

### 场景四：TUN 接管中切换节点

| 断言 | 结果 | 实测证据 |
|---|---|---|
| TUN-4.1 切换节点无授权框、内核 PID 不变 | PASS | `before=AUTO after=测试节点B elapsed=2421ms pid=50886` |
| TUN-4.2 切节点后 TUN 继续接管且网络连通 | PASS | `iface=utun4 curl=200` |

### 场景五：正常退出应用

| 断言 | 结果 | 实测证据 |
|---|---|---|
| TUN-5.1 主进程与 root 内核自动收尾，无需再次授权 | PASS | `mainGone=true rootProcs=0 launchctlJob=false` |
| TUN-5.2 utun 路由撤掉、默认路由恢复、网络连通、系统代理未改 | PASS | `defaultIface=en1 routes=0 curl=200 sysProxyOff=true` |

> 检查 root 域 launchd 作业时，普通用户看不到 root 域任务，改为 `sudo launchctl list` 校验，确认 `com.xiaohuojian.core` 已移除。

### 场景六：强杀主程序

| 断言 | 结果 | 实测证据 |
|---|---|---|
| TUN-6.1 强杀前 TUN 已接管 | PASS | `rootPid=52021 iface=utun4 routes=1` |
| TUN-6.2 强杀主程序：包装器自动结束 root 内核并清理 launchd 作业 | PASS | `mainGone=true rootProcs=0 launchctlJob=false` |
| TUN-6.3 强杀后 utun 路由撤掉、默认路由恢复、网络连通 | PASS | `defaultIface=en1 routes=0 curl=200` |

---

## 3. 本轮验收发现并修复的真实问题

验收过程中暴露出三类只在真机/提权组合下出现的问题，均已在 `src/main/core.ts` 修复并补充回归测试（`tests/tun-auth.test.cjs`）：

1. **遗留内核识别漏掉架构后缀**
   - 现象：`findStaleCoreProcesses()` 只匹配 `mihomo`，随包二进制实际名为 `mihomo-x64` / `mihomo-arm64`，导致旧内核无法被识别与回收。
   - 修复：抽出 `isMihomoCoreCommand()`，匹配可选架构后缀并要求带 `-d` 参数；同步补齐单元测试。

2. **SIGKILL 后立即重试，把自身半死进程误判为外部占用**
   - 现象：旧逻辑等待条件引用了已被置空的 `child` 变量，循环立即跳过；随后 2.2 秒内端口探测失败就直接报“端口被占用”。
   - 修复：改用 `proc.exitCode === null` 等待进程自身退出；将瞬时占用等待窗口提升到 `BIND_RETRY_WINDOW_MS = 18000`，循环重试启动，只有探测到活跃 listener 超过 2 秒宽限才判定为真占用。

3. **跨用户 TIME_WAIT 导致第二会话绑定失败**
   - 根因：macOS 上普通用户无法看到 root 进程的监听 socket；提权 root 内核被终止后，会在端口留下属于 root 的 `TIME_WAIT`，普通用户新内核在该端口上 `bind` 返回 `EADDRINUSE`，直到 `TIME_WAIT` 过期（约 15 秒）。对照实验显示普通用户自身的 `TIME_WAIT` 可正常复用端口。
   - 修复：启动重试循环覆盖 18 秒窗口；`TUN-B0` 在 13 次绑定失败日志后自动恢复成功，未出现“一次抖动即失败”。

4. **TUN 启动就绪校验轮询**
   - mihomo 的 `/version` 会比 `utun` 设备创建先就绪；首次启动后改为在 `TUN_READY_VERIFY_MS = 8000` 内每 200ms 轮询 `/configs`，确认 `tun.enable=true` 且代理端口生效后才判定启动成功，失败时保留原始日志。

---

## 4. 无法自动化的边界与复跑说明

- TUN 首次授权依赖 macOS 原生管理员弹窗，无法在无交互 CI 中运行；本次通过隔离实例 + 系统级按键助手完成真实弹窗输入。复跑时需在真机准备管理员凭据，并按上述六个场景逐项操作与核对系统路由（`route -n get default`、`netstat -rn -f inet | grep 198.18`、`curl`）。
- 验收全程不修改既有 `/Applications/iMrocket.app` 实例的设置；测试结束后系统恢复为原默认网卡与系统代理关闭状态。
- 相关自动化验收脚本与临时日志不提交到仓库，避免把本机路径与系统级交互脚本带入源码。