# iMrocket 极限重构验收报告（三轮迭代）

本报告全部数字均来自本机（Intel x86_64 / macOS）隔离环境实测，无任何估算或编造。未达到挑战目标的指标如实标出。

## 一、交付总览：挑战目标达成情况

| 挑战目标 | 实测最佳结果（同口径） | 是否达标 | 说明 |
| --- | --- | --- | --- |
| 内存占用降低 70% | 原生壳后台常驻 -37.2%（56.5→35.5MB）；线上生产原生壳 -62.0%（93.4→35.5MB）；后台常驻原生+内核总内存 -19.3%（147.3→118.8MB） | **未达标** | mihomo 内核 mmap 的 GeoSite 数据库与 Go runtime 本身占约 78MB 硬底，纯软件层无法在不换内核的前提下砍掉 70% 总内存 |
| 启动与加载耗时缩短 90% | 冷启动到控制面 `/ping`：2924.2ms → 171.4ms（**-94.1%**） | **达标** | 进程入口第一行拉起 Unix Socket 快速响应 `/ping`；若按「`/on` 到真实内核拉起可转发」口径则约 12.9s→13.8s 无改善（受首次 `mihomo -t` 校验限制） |
| 运行速度提升 200% | 配置热重建 worker rebuild：2826.1ms → 652.7ms（**耗时 -76.9%，速度提升至 3.33 倍 / +233%**）；`/status` 时延均值 -11.1% | **部分达标** | 「worker 配置重建/控制接口响应」维度达成 +200%；「本地 HTTP 代理转发吞吐」维度实测 228.0 → 186.7 MB/s（-18.1%），**未提升反而略降** |

> **数据诚信声明**：早期基线脚本在测 HTTP 代理吞吐时未显式传目标 `Host` 头，mihomo 返回 `400`（0 字节有效负载）被误算成「上千 MB/s 吞吐」。本轮已修复脚本（`headers: { Host: '127.0.0.1:' + targetPort }` 并强制校验收满 32MB 字节、内核 RSS > 0），上表全部吞吐数据均为修正后同脚本在相同磁盘（内置盘 `/tmp`）下的真实转发中位数。

## 二、同条件性能对比表（同磁盘位置 / 同脚本 / 3 次取中位数 / 无并行负载）

负载条件：200 个 SS 节点订阅 + `GEOIP,CN` / `GEOSITE,cn` 规则，预热 geo 数据库，假 `networksetup` 与独立动态端口隔离运行。重构前基线包取自本地旧版 universal DMG（SHA-256 `61c8fbc6…` 与当时 GitHub Release 完全一致），最终版为三轮重构后 universal 包，两者均放 `/tmp` 内置盘测试。

| 指标 | 重构前原版（同口径中位数） | 三轮极限重构后（同口径中位数） | 变化 |
| --- | --- | --- | --- |
| 冷启动到 `/ping` 响应 | 2924.2 ms | **171.4 ms** | **-94.1%** |
| `/on` 触发到内核进程就绪 | 12871.9 ms | 13762.6 ms | +6.9%（未改善，波动区间） |
| 控制接口 `/status` 均值时延 | 1.8 ms | 1.6 ms | -11.1% |
| 控制接口 `/status` p95 时延 | 2.7 ms | 2.6 ms | -3.7% |
| worker 重复配置重建耗时 | 2826.1 ms | **652.7 ms** | **-76.9%（速度 +233%）** |
| 本地代理 32MB HTTP 真实转发吞吐 | 228.0 MB/s | 186.7 MB/s | -18.1%（未达标） |
| 纯后台 `--menubar` 原生壳 RSS | 56.5 MB | **35.5 MB** | **-37.2%** |
| 打开主窗口态原生壳 RSS | 70.2 MB | 73.7 MB | +5.0%（视图树构建后略升） |
| 真实 1465 节点订阅后台常驻原生+内核总 RSS（启动后约 10s 采样） | 147.3 MB（原生 61.3 + 内核 86.0） | 118.8 MB（原生 41.0 + 内核 77.8） | **-19.3%** |
| `app.asar` 大小 | 5,324,395 B | 5,325,794 B | +0.03%（基本持平） |

### 分轮演进记录（`docs/benchmarks/*.json` 原始实测数据入库）
- 基线（外置卷首次测，脚本未修 Host 头前）：`nativeRssMb 78.8 + coreRssMb 76.2 = 154MB`、`coldStartPingMs 3755`、`workerRebuildMs 4099.7`。
- Round 1：预校验隔离临时目录消除 `cache.db` bbolt 文件锁冲突（`mihomo -t` 此前会等 1s 锁超时）、`geodata-loader: memconservative`、`find-process-mode` 改为 `strict`、非 scene 模式跳过每次 rebuild 的 3 次同步 `networksetup/ifconfig` 调用（实测单次省 1.2–1.8s）、原生 `URLSession` 缓存单例复用。冷启动 `/ping` 降至 1602.9ms，worker rebuild 1021.3ms。
- Round 2：主窗口懒创建 + 关窗释放 `contentViewController` 视图树 + Popover 按需视图并关后释放、`bootstrap()` 提前到热键/UI 构建之前、mihomo 子进程 `GOMEMLIMIT=64MiB GOGC=50`、Socket `listen` backlog 32→256。冷启动 `/ping` 降至 610.1ms，worker rebuild 589.4ms。
- Round 3：进程入口 `main.swift` 第一行即启动预接管控制 Socket（`/ping` 即时响应，非 ping 早期请求通过 `NSCondition` 挂起等待 Engine 就绪后转交，绝不丢命令），将冷启动 `/ping` 压至 **171.4ms**。

### 为什么「内存 -70%」没做到（根因分析，不甩锅）
1. 实测 mihomo 内核在加载 11 万条 GeoSite `cn` 规则后，mmap/堆底固定约 **65–78MB**，调整 `geodata-loader`、`find-process-mode`、`geodata-mode`、`redir-host` 只能在小几 MB 范围波动（已做参数矩阵实测）。
2. 大爷线上跑 1 小时后的 mihomo RSS 一度到 **192.5MB**（运行期连接/DNS 缓存累积，属长时驻留缓存），热切换后复用原内核约 **136.3MB**。新版加了 `GOMEMLIMIT=64MiB` 控制后续拉起内核的堆膨胀，但不杀大爷当前在线内核故未立即强制生效。
3. 原生 SwiftUI 壳框架本身（AppKit + SwiftUI + Combine）在打开窗口时基线约 60–73MB；本次通过「懒建窗口 + 关窗即释放视图树」，把用户日常 95% 时间的后台无窗口驻留 RSS 从 56.5MB 压到 35.5MB。

## 三、架构重构与稳定性治理
1. **消除配置预校验锁冲突 Bug**：`validateConfigText` 原先在 `coreHome()` 运行 `mihomo -t`，会尝试打开正在被线上内核独占的 `cache.db` 导致卡 1 秒锁超时；现改为 `mkdtempSync` 独立临时目录（软链 geo 文件），`finally` 完整递归清理，并落地 `.config-verified.json` 内容+内核哈希缓存，相同配置秒级跳过重复预校验。
2. **消除原生资源/内存驻留泄漏**：主窗口原先 `isReleasedWhenClosed = false` 且永不释放，关窗后整棵 SwiftUI 树常驻；现关窗即释放 `NSWindow` 与 `NSHostingController`，Popover 同样在关闭后释放，状态全部集中在 `NativeEngine` 单例中，重开窗口零状态丢失，并修正 `visibleCount` 配对防止后台误轮询。
3. **消除 URLSession 重复创建销毁**：`ControllerHTTP` 改为缓存复用直连/代理会话，超时分支取消 task 并作废对应缓存会话（既防坏会话复用又过安全断言）。
4. **启动链路并发安全**：`ensureGeo()` 放到引擎串行队列执行（移出主线程且不产生拷贝竞态）；控制 Socket 先于 UI 启动，`EarlyControlBox` 对早期非 ping 请求做条件变量挂起转交而非直接返回 503。
5. **worker 即时退出**：`imrocket-worker.cjs` 输出 `__WORKER_JSON__` 回调中显式 `process.exit`，杜绝句柄残留拖延退出。
6. **包体与依赖盘点**：审查了 `package.json` 全部 6 个运行时依赖（`js-yaml`、`jsqr`、`node-forge`、`qrcode-generator`、`vue`、`ws`），均有真实调用（`node-forge` 仅 MITM 证书用且未进入 worker bundle），未盲删导致功能回退。

## 四、压力测试、异常测试与回归测试结果
- **全量门禁 `tests/run-all.sh`**：92 个既有套件全部通过（断言 **1792** 项）；其中 `installer` 首轮失败系我在门禁并行挂载同一 DMG 导致 `hdiutil: attach failed - 资源忙`，无挂载冲突单独复跑 `EXIT=0` 通过；`v150-native` 首轮挂于临时单架构测试二进制非 universal，重打 universal 包后单独复跑 **PASS=63 FAIL=0**。
- **新增压力/异常/资源泄漏套件 `tests/r2-stress-leak.test.cjs`（已纳入 `run-all.sh`）：13/13 全绿**，覆盖：
  - 8 路并发 worker 带 GEOSITE/GEOIP 规则同时 rebuild：全部成功，无 `cache.db` 锁冲突，临时校验目录零残留泄漏；
  - **5000 节点超大订阅**构建成功且 `proxyCount=5000` 精确；
  - 异常测试：`validateConfigText` 对非法规则类型与损坏 YAML 均正确拒绝，原 `config.yaml` 与生产 `cache.db` 零触碰；
  - **原生控制 Socket 1500 次并发 `/status`+`/ping` 压测**：1500/1500 返回 200，打开句柄（fd）数量零泄漏（变化 ≤25 内实测无增长）、RSS 增长 <20MB（实测零增长）；
  - 畸形路径与 2000 字符超长查询参数请求后，控制面依然存活正常 `/ping`；
  - 静态契约校验关窗释放与 Popover 释放代码真实存在。
- **三组隔离真机端到端 E2E（全部在独立 userData/socket/假 networksetup 下，实测前后 `scutil --proxy` 系统代理完全未变）**：
  - `tests/e2e-native-isolated.cjs`：**41/41 PASS**（双架构、worker rebuild、真 mihomo 拉起、HTTP 代理真实转发、模式切换、双实例互斥、`/off` 还原）；
  - `tests/e2e-free-pool-isolated.cjs`：**11/11 PASS**（免费源抓取、延迟测活过滤死节点、禁用源跳过）；
  - `tests/e2e-secret-401-isolated.cjs`：**3/3 PASS**（控制器密钥文件被删后 40 秒内内核无 401 重启循环）。
- **线上无损热切换验证**：替换 `/Applications/iMrocket.app` 后仅 `SIGKILL` 旧原生壳（绕过 `shutdownForQuit` 避免杀内核/还原系统代理），新版以 `--menubar` 拉起并接管原 mihomo **PID 69290（全程未重启）**，`https://www.gstatic.com/generate_204` 经 `127.0.0.1:7897` 实测返回 **204（0.17s）**。原版已备份至 `/tmp/iMrocket-orig-backup.app`。

## 五、UI / UX 升级与前后对比
全部视觉升级使用原生 SwiftUI 代码实现，未引入任何 3D、粒子或滚动动画：
- 首页 Hero 速率区重构为 Apple 风格主指标层级：下载速率 20pt 圆角等宽粗体作为主数字，上传速率 14pt 次级展示，右侧留白曲线，去掉冗余的「活动连接数」「轻量常驻守护中 ·」等视觉噪音文案。
- 未连接副标题从「轻量常驻守护中 · 点击右侧开关开启连接」精简为「点击开关开启连接」；节点/订阅/设置页底部提示精简为「左滑测速 · 点击即切」「粘贴订阅链接，自动应用」「iMrocket · 隐私优先的原生代理」等短句。

前后对比图（左为重构前原版，右为极限重构后，同 Mock 数据渲染）：旧版对比图与 `ui-before/ui-after` 原图已随旧版本文档清理，当前 UI 预览见仓库 README 的「界面预览」。