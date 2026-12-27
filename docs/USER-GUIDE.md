# iMrocket用户指南

本文对应 **v2.0.1**，说明每个页面怎么用、每个开关具体做什么，以及遇到问题如何排查。应用要求 macOS **13.0+**，安装包为 universal（Intel / Apple Silicon 通用）。

> 文中截图为隔离测试实例 + 本地假数据；你的真实订阅、节点和凭证只保存在本机应用数据目录。

---

## 1. 界面地图

应用采用底部四个主 Tab + 二级页结构：

| 主 Tab | 作用 | 主要二级页 |
|---|---|---|
| **首页** | 连接开关、当前节点、全局路由、连通性测试、订阅节点列表、测速/排序 | 全局路由（含场景入口）、订阅管理 |
| **配置** | 当前生效配置概览、多配置文件切换、导入/新建/预览/编译 | 策略组、DNS、站点分流、分流规则、配置预览 |
| **数据** | 流量曲线与累计统计、DNS 记录开关、高级工具入口、日志与连接 | MITM（HTTPS 解密）、URL/头部/正文重写、Hosts、脚本、模块、代理日志、连接、全部节点 |
| **设置** | 更新、内核状态、延迟测试、系统代理、TUN、端口、前置代理、代理共享、开机自启、通知、关于与许可 | 订阅、开源许可 |

<p align="center">
  <img src="images/home-light.png" width="260" alt="首页" />
  &nbsp;&nbsp;
  <img src="images/config.png" width="260" alt="配置页" />
  &nbsp;&nbsp;
  <img src="images/data-light.png" width="260" alt="数据页" />
</p>

---

## 2. 第一次使用

### 2.1 添加订阅或节点

入口有三个：

1. 首页右上角 **「+」** → 进入「订阅」页；
2. 设置 → **订阅**；
3. 首页左上角 **扫码图标** → 选择二维码图片导入。

「订阅」页的输入框会自动识别以下内容，无需手动选类型：

- 远程订阅链接（HTTP/HTTPS）；
- 单条或多条节点分享链接；
- Clash / mihomo YAML 配置（含 `proxy-providers` 内联 `payload` 节点）；
- sing-box JSON / YAML 配置；
- V2Ray / Xray JSON 配置（`outbounds` + `protocol` / `settings` / `streamSettings`）；
- Surge、Quantumult X、Loon 配置中的节点段落；
- base64 节点列表（支持 URL 编码、URL-safe、缺省 padding、双层 base64 以及 base64 包裹的 YAML / JSON / INI）；
- SSD 订阅格式。

支持的分享链接协议：`vmess://`、`vless://`、`ss://`、`ssr://`、`trojan://`、`hysteria://`、`hysteria2://` / `hy2://`、`tuic://`、`anytls://`、`snell://`、`socks5://` / `socks://`、`http://` / `https://`、`wireguard://` / `awg://` / `amneziawg://`、`ssh://`。

订阅抓取默认使用设置里的 User-Agent；如果服务器以 403 / 406 / HTML 页面或无法识别的格式拒绝，会依次用常见订阅客户端 UA 重试，仍失败才报错，且不会覆盖已有节点。

### 2.2 选择节点并连接

- 首页展开订阅分组后，**点击节点行**即切换当前节点（首页顶部会显示当前节点名）；未连接时也会列出已导入节点，点击会自动开启连接并切换；
- 首页顶部开关控制连接 / 断开；
- 也可以在 **节点页**（数据 → 全部节点）或 **托盘菜单 → 节点** 中切换；测速需要先开启连接。

### 2.3 测速与排序

- 首页工具区的 **测速图标** 测试全部节点；**「节点排序」** 可切默认 / 延迟 / 名称；
- 节点页顶部可按 **延迟** 或 **名称** 排序，测速后可勾选「测速后自动排序」；
- 筛选支持：全部 / 可用 / 快 / 超时，以及按来源（订阅/策略组）筛选；
- 单节点行右侧有「测速」与「编辑」按钮；
- 长按「测速」可临时切换测试方法：**CONNECT**（经代理 HTTP 探测）、**TCP**（端口连通性探测）、**ICMP**（系统 ping，部分网络可能不可用）。

<p align="center">
  <img src="images/nodes.png" width="300" alt="节点列表" />
</p>

---

## 3. 首页

<p align="center">
  <img src="images/home-light.png" width="280" alt="首页浅色" />
  &nbsp;&nbsp;
  <img src="images/home-dark.png" width="280" alt="首页深色" />
</p>

- **顶部状态卡**：显示「已连接 / 未连接」、当前节点、连接开关；
- **全局路由**：进入路由设置页，当前模式显示在右侧（配置 / 代理 / 直连 / 场景）；
- **连通性测试**：点击后测试当前可用性，有按压反馈与测试中状态；完成后提示可用/超时数量；
- **工具区**：测速（测试全部节点延迟）、更新全部订阅、更多操作；
- **服务器列表**：按订阅分组展示节点，右侧显示延迟徽标（颜色区分快慢/超时），点击节点即切换；订阅行有刷新、详情按钮，支持展开/折叠与「显示更多」；
- **排序与更多**：默认 / 按延迟 / 按名称排序，刷新订阅，订阅上下架等操作。

首页与节点页、策略组、托盘共用同一份状态：在某处切换节点或测速，其他位置会同步更新。

---

## 4. 订阅与节点管理

<p align="center">
  <img src="images/subs.png" width="300" alt="订阅管理" />
</p>

### 4.1 订阅更新

- 首页工具区的刷新图标：更新全部远程订阅；
- 订阅页右上角「全部更新」；
- 首页订阅行右侧刷新按钮：仅更新该订阅；
- 托盘菜单 →「更新订阅」提供三种方式：
  - **更新全部订阅**：内核运行时优先通过本机代理更新，失败自动回退直连；内核未运行时直接连接；
  - **通过代理更新订阅**：强制走本机混合端口代理；内核未运行会提示先连接；
  - **不通过代理更新订阅**：始终直连更新（适合本地网络可直连订阅源的情况）。

更新失败的订阅会提示具体失败原因（不会静默吞错），并在订阅行保留「上次更新失败」原因；旧节点内容不会被清空。自动更新失败后会按 5 分钟起、逐次翻倍、最长 6 小时退避，不会每分钟反复请求。可在设置中调整：
- 订阅自动更新（默认每 360 分钟）；
- 更新订阅时覆盖同名订阅内容；
- 重复节点名自动加后缀；
- 订阅 User-Agent（默认 `clash-verge/1.6.6`，部分机场按 UA 返回不同格式）。

### 4.2 节点操作

- **点击节点**：切换到该节点；
- **测速**：单节点延迟测试；
- **节点详情 / 编辑**（铅笔按钮或右键菜单）：
  - 通用字段：节点名称、服务器地址、端口；
  - 按协议显示：UUID、密码、用户名、加密方式、alterId、SNI / 服务器名称；
  - 开关：启用 TLS、跳过证书校验、启用 UDP；
  - 保存后会重新生成配置并热应用；
- **更多操作**（右键 / 长按菜单）：连接、测试延迟、拷贝链接、二维码、代理通过（设置前置/链式节点）、复制节点、编辑、删除；
- **节点页顶部**：搜索节点、排序、筛选、来源筛选、策略组出站切换（点分组「测速」可自动切换最快节点）；「编辑」进入批量编辑模式；「全部测速」对全部节点测速。

---

## 5. 配置

<p align="center">
  <img src="images/config.png" width="280" alt="配置页" />
</p>

- **当前生效配置卡片**：显示当前配置名、运行状态、生效规则数、DNS 模式、配置文件数；
- **配置文件**：支持多个本地配置文件，点击切换并应用；圆点表示默认配置，勾选表示当前使用配置；
- **快速开始**：新建配置文件（手写配置或粘贴远程配置链接下载）、导入本地 `.conf` / `.txt` 配置文件；
- **配置入口**：导入配置（Clash YAML 节点/规则/策略组）、恢复默认配置、策略组、DNS、站点分流（快速添加）、分流规则、测试规则；
- **本地文件 config.yaml**：显示内核正在使用的配置；可「预览配置」查看生成的全文，「编译并应用配置」重新生成 → 校验 → 重启内核；保留的远程配置/手写 YAML 会合并进最终配置。

---

## 6. 分流规则

<p align="center">
  <img src="images/rules.png" width="280" alt="分流规则" />
  &nbsp;&nbsp;
  <img src="images/rules-custom.png" width="280" alt="自定义规则" />
</p>

分流规则页分为三个 Tab：**自定义**、**全部**、**规则集**。

### 6.1 快速添加站点分流

1. 在文本框粘贴域名或完整 URL（每行一个）；
2. 完整链接会自动提取主域名（去掉 `www.` 与路径），也支持 IP；
3. 选择命中策略：**走代理 / 直连 / 拒绝**；
4. 可点击常用预设一键填入：Google、Telegram、GitHub、OpenAI、X / Twitter、Netflix、**NVIDIA 免费模型（默认直连）**、小红书、微信；
5. 点击「添加站点分流」写入规则。新规则放在自定义规则最前面，优先生效。

> NVIDIA 相关域名（`nvidia.com`、`api.nvidia.com`、`nvidia.cn`）走直连：避免代理改变出口 IP 影响免费模型 API 的额度/风控判断；同时内置的局域网/私网直连规则会自动置顶。

### 6.2 自定义规则

- 支持搜索、按策略筛选（全部 / 代理 / 直连 / 拒绝）；
- 每条规则显示规则类型、匹配内容和当前策略，策略可点击下拉替换（保留 `no-resolve` 等附加字段）；
- 「新增规则」可手动选规则类型、填写内容、选策略，或直接手写整条规则；
- 支持规则导入、导出；
- 规则类型覆盖原生支持：DOMAIN、DOMAIN-SUFFIX、DOMAIN-KEYWORD、DOMAIN-WILDCARD、DOMAIN-REGEX、GEOSITE、GEOIP、IP-CIDR、IP-CIDR6、IP-ASN、DST-PORT、SRC-PORT、AND/OR/NOT、PROCESS-NAME、PROCESS-PATH、IN-TYPE、RULE-SET、MATCH、NETWORK 等；
- 受 mihomo 限制的 `USER-AGENT` / `URL-REGEX` / `PROTOCOL` 及 `REJECT-IMG` 等策略会转由 MITM 层等效执行（需开启 MITM 并匹配主机名），无法实现或非法格式保存前会明确拒绝。

### 6.3 规则集（Rule Providers）

- 支持添加 HTTP(S) 规则集：名称、URL、行为类型（`classical` 含类型前缀 / `domain` / `ipcidr` 等）、更新间隔、命中策略；
- 添加前先下载并校验：响应上限 4 MB / 超时 15 秒，按 `behavior` 校验 YAML payload（拒绝 HTML 错误页、空内容、非法网段、缺类型前缀等）；校验通过才原子写入 `ruleset/<名称>.yaml`（0600）并热重载，失败不会保存或改动设置；
- 已校验的规则集带 SHA-256 / 字节数 / 条目数 / 更新时间 / ETag 元数据，配置生成改用 `file` 类型引用本地缓存；由应用按间隔条件更新（`If-None-Match` / `If-Modified-Since`，304 复用旧缓存），连续失败按 5 分钟起翻倍退避（最高 6 小时）；
- 更新失败（网络/HTTP 错误/超时/超大/格式不符）时**保留旧缓存与旧元数据**，行内显示「更新失败，已保留旧缓存：原因」；手动更新成功/304/失败均有明确提示；
- 支持预览（优先读本地已校验缓存）、手动更新、删除（同时清理本地缓存文件）；旧数据或恢复备份后的规则集先回退为内核 `http` 拉取，应用随后自动补拉校验并切回 `file` 缓存；
- 适合把大量站点规则外包成远程规则集，避免本地规则越堆越长。

### 6.4 策略替换与规则测试

- **策略替换**：按顺序把规则中的命中策略 `from` 改成 `to`（例如把某策略统一替换到某分组）；目标策略不存在时跳过；
- **全部规则** Tab：查看当前生效规则（含内置 LAN 直连、NVIDIA 直连、场景规则、规则集等）；
- **测试规则**：输入域名/IP 测试命中的规则与最终策略。

---

## 7. 策略组与全局路由

<p align="center">
  <img src="images/groups.png" width="280" alt="策略组" />
  &nbsp;&nbsp;
  <img src="images/route.png" width="280" alt="全局路由" />
</p>

### 7.1 策略组

- 内置 `AUTO`（Fallback / URLTest 类）与 `PROXY`（Selector）分组，支持新建自定义分组并指定成员；
- 分组类型：Selector（手动选择）、URLTest（自动选延迟最低）、Fallback（故障转移）、LoadBalance（负载均衡）；
- 顶部开关：
  - **测试并选择最快服务器**：点分组「测速」后自动切到延迟最低节点；
  - **根据 Ping 排序**：节点列表按延迟从低到高排序；
- 点分组行展开成员，可手动切换出站；分组行右侧有「测速」按钮；
- 「全部分组自动选优」批量测速并选择最快。

### 7.2 全局路由

- **配置**：按规则分流（默认）；
- **代理**：所有流量走代理；
- **直连**：不使用代理；
- **场景**：根据当前网络（Wi-Fi / 蜂窝 / 默认）自动匹配场景；
- **启用回退**：当前节点不可用时尝试其他可用节点；
- **智能选速**：把 PROXY 组改为 url-test，自动测速并选择延迟最低的可用节点；间隔/公差在「设置 → URL 测试设置」调整。

---

## 8. 场景

入口：首页 → 全局路由 → 场景（或「场景设置」）。

- 按当前网络连接类型自动切换：路由模式（配置 / 代理 / 直连）、分组、配置文件、节点及场景专属规则；
- **事件驱动**：场景模式且存在场景时启动 `route -n monitor` 监听网络路径（接口/地址/路由变化），切换 Wi-Fi、插拔网线、切换蜂窝立即触发重新识别并应用，事件突发自动去抖合并，监听进程异常退出按指数退避自动重连；
- **兜底复核**：每 60 秒复核一次网络（防睡眠唤醒或系统漏报事件）；
- **零常驻**：普通模式、未配置场景或退出应用时不保留监听进程；
- 场景列表支持添加、编辑、删除；
- 当前网络卡片显示 Wi-Fi、蜂窝接口、命中场景与场景生效状态，提供「重新识别当前网络」；
- 场景页显示「网络路径监听」状态（运行中 PID / 自动重连中 / 已停止）与「最近触发」次数及事件类型；
- 设置页「长稳监测」显示已运行小时数、采样次数、内存、句柄与崩溃计数，每分钟采样并保留 72 小时。

<p align="center">
  <img src="images/scenes.png" width="280" alt="场景管理" />
</p>

---

## 9. 系统代理、TUN 与退出行为

### 9.1 默认行为

- 启动后内核就绪 → 自动将系统代理配置为 `127.0.0.1:7897`（混合端口，可在设置中修改）；
- 如果检测到系统网络已被其他代理/TUN 接管，会跳过自动修改，避免抢占其他工具；
- **关闭主窗口 = 退出应用**：停止内核（含提权内核）、看门狗、流量与 MITM 服务、launchd 作业，并还原系统代理到归一化基线（所有网络服务恢复为关闭、Server 空、Port 0）；
- **睡眠唤醒自愈**：合盖唤醒后会核对内核控制器与系统代理；内核半死会自动重启，从 Wi-Fi 切有线/新网络服务未写代理时会自动补写；如果你之前手动断开、使用 TUN，或检测到 v2rayN 等其他代理/TUN 正在接管，则保持现状不抢；
- 只想临时隐藏窗口可保持窗口打开；从托盘可以打开主窗口或「退出iMrocket」。

> 系统代理的三种模式位于托盘菜单「系统代理」：
> - **自动配置系统代理**：随应用启动接管，退出还原；
> - **清除系统代理**：清空当前系统代理并保持不接管；
> - **不改变系统代理**：完全不读写系统代理，适合自行管理网络或其他代理工具。

### 9.2 TUN 模式

设置 → TUN 模式（或托盘勾选 TUN）。TUN 会接管所有流量，需要管理员授权。

- **开启前护栏**：检查系统路由、DNS、系统代理是否已被其他代理/TUN 接管；命中时拒绝开启并给出原因，避免叠加代理报错；
- **与系统代理互斥**：开启 TUN 前先还原系统代理；关闭 TUN 后如果系统代理模式为自动，会重新接管，保持网络不断；
- **授权流程**：首次开启 TUN 会弹一次管理员密码窗口（macOS 系统授权）；已提权内核运行中切换 TUN 会热更新配置，不再重启内核、不重复弹窗；取消授权/启动失败会回滚 TUN 勾选并恢复原内核；
- **退出清理**：退出应用时停止提权内核并清理，不会在后台残留；
- 网络接管状态卡片会显示：未检测到其他代理接管 / 被其他代理接管 / 由iMrocket TUN 接管，并显示当前出口 IP 或暂不可用原因；
- **TUN 网络栈**（设置 → TUN 网络栈，mihomo 内核）：混合（mixed，默认）/ MIPS（mihomo 1.19.32+ 第二用户态网络栈）/ gVisor / 系统栈。切换后实时热载内核；sing-box 内核自动使用 mixed 栈。

### 9.3 如果启动后无法上网

按顺序检查：

1. 首页是否为「已连接」，当前节点延迟是否可用；
2. 设置 → 混合端口（默认 7897）是否被其他程序占用；
3. 设置 → 系统代理开关是否已开启（或托盘 → 系统代理 → 自动配置系统代理）；
4. 设置 → TUN 是否误开；若开着 TUN，确认授权成功且无「其他代理接管」提示；
5. 设置 → 检测代理状态，检查内核、控制器端口、混合端口、HTTP 代理、DNS、系统代理状态，并查看「代理出口 / 直连出口 / 出口检测 / IPv6 防泄漏 / 加密 DNS / 优化建议」；
6. 分流规则是否误把目标站点设为 REJECT，或全局路由误切到直连/错误场景；
7. 查看「数据 → 代理日志」与系统通知中的错误原因。

---

## 10. DNS、MITM、重写、Hosts、脚本与模块

入口：数据页 → 高级工具；DNS 在配置页「配置入口 → DNS」。

### 10.1 DNS

- 顶部提供三档「加密 DNS 预设」：**加密 DNS（推荐）**（阿里/腾讯 DoH 为主、Cloudflare/Google DoH 兜底，默认开启 DNS 查询遵循路由规则）、**国内直连**（国内 IPv4 DNS，不跟随路由）、**全部走代理**（Google/Cloudflare DoH，`respect-rules` 跟随路由）；点预设只会填入表单，右上角保存后生效；
- 新安装与从旧默认配置迁移的用户默认使用加密 DNS；自定义过的上游 DNS 不会被迁移改写；
- 可手动调整增强模式（默认 `fake-ip`，可切换 redir-host）、上游 DNS / fallback / `default-nameserver` / `proxy-server-nameserver` 与 fake-ip 网段；fake-ip 模式默认写入 `fake-ip-filter`，保护 `*.lan`、`*.local`、时间同步与系统连通性检测等域名；
- 开启「DNS 查询遵循路由规则」会写入 `respect-rules: true`，缺少 `proxy-server-nameserver` 时自动补 `223.5.5.5` / `119.29.29.29` 用于解析节点域名；页面会显示当前上游是否全部为加密协议（DoH / DoT / DoQ）；
- 生成的配置同时启用 `sniffer`（HTTP / TLS / QUIC 嗅探），TUN 下 53 端口同时接管 UDP 与 TCP，并对阿里/腾讯 DoH 域名直连，避免回环；
- 数据页「DNS 查询」默认开启记录：每 2 秒自动刷新（仅停留该标签且页面可见时），可手动输入域名查询、查看解析结果 / 耗时 / 来源（`mihomo DNS` 或 `dns.alidns.com (DoH)` 等），支持搜索与清空；优先走 mihomo 控制器 `/dns/query`，内核或上游超时不可达时自动并发直连配置的 DoH JSON 上游兜底，最后才退回 UDP / 系统 DNS；
- 修改后保存并应用设置。

<p align="center">
  <img src="images/dns-presets.png" width="260" alt="DNS 加密预设" />
  &nbsp;&nbsp;
  <img src="images/dns-advanced.png" width="260" alt="DNS 进阶配置" />
</p>

- **DNS 进阶配置（v0.4.1）**：
  - **域名策略（nameserver-policy）**：结构化行编辑，每行一条「匹配规则 + DNS 地址列表」；匹配规则支持 `geosite:cn`、`rule-set:名称`、`domain:example.com`、`+.example.com`、`*.example.com`、`time.*.com` 与普通域名；DNS 地址每行可用逗号、`|` 或换行分隔，支持 IP、IP:端口、IPv6、`tls://`、`https://`、`quic://`、`h3://`、`#策略名` 等；保存时自动归一化为小写并去重，重复匹配规则、非法域名标签或非法 DNS 地址会明确提示具体行号与原因，不会写入设置；
  - **fake-ip 过滤（fake-ip-filter）**：每行一条域名匹配规则（如 `*.lan`、`+.ntp.org`、`time.*.com`、`geosite:private`）；命中列表的域名返回真实 IP 而不分配 fake-ip；留空保存表示使用内置默认保护列表（9 项：`*.lan`、`*.local`、时间同步与系统连通性检测等）；仅 `fake-ip` 模式生效，`redir-host` 模式不会写入该字段；
  - **fallback-filter.ipcidr**：在「fallback 过滤」中按行自定义 CIDR（默认 `240.0.0.0/4`，可增加 `10.0.0.0/8` 等）；留空保存回退默认值；国家代码自动归一化为大写 2 位字母；
  - **校验与往返**：DNS 设置页、主进程 `dns:set` 与配置生成共用同一套纯校验模块；`dns:set` 在落盘前会用真实 `mihomo -t` 预检生成的配置，非法配置直接拒绝，不写坏设置也不热重载；未识别的透传字段在多次保存与备份恢复中保持不变；保存成功后页面会用归一化结果回填，再次保存字段不丢、不漂移。

### 10.2 HTTPS 解密（MITM）

- 开关 **HTTPS 解密（MITM）**；
- 生成 CA 根证书（`mitm/ca.pem`），支持「导出 CA 证书」与「安装并信任 CA」（加入登录钥匙串，会弹系统授权）；
- 「解密主机名」每行一个，支持 `*.domain.com` 通配；留空则不解密任何 HTTPS；
- 开启后系统代理会指向 MITM 端口，只对列表内主机名做中间人解密，其他流量原样透传；
- 可查看解密记录；关闭 MITM 后恢复正常代理；私钥文件权限 `0600`；
- 请求体超过 16 MB 直接返回 413；响应体超过 16 MB 时不做正文改写，改为流式透传（仍保留头重写）。

### 10.3 URL / 头部 / 正文重写与 Map Local

- **URL 重写**：填写 URL 正则，选择动作（如 302 重定向 / 拒绝），填写重定向目标 URL；
- **头部重写**：改请求/响应头；
- **正文重写**：替换响应体内容；
- **本地映射（Map Local）**：把匹配 URL 映射到本地文件或目录；
- 每条重写规则可单独删除；部分重写/脚本能力依赖 MITM 开启。

### 10.4 Hosts

- 每行一条：`example.com = 1.2.3.4`，支持 `*.example.com = 1.2.3.4` 子域通配；
- 保存后热重载到内核 hosts，无需重启内核。

### 10.5 脚本引擎

- 脚本类型：`http-request`、`http-response`、`rule`、`dns`、`cron`、`event`；
- 每项脚本可设匹配正则（URL 正则或域名/规则匹配）、cron 表达式、启用开关；
- `http-request` 可返回修改后的 `url` / `headers` / `body` 或 `reject`；`http-response` 可改 `status` / `headers` / `body`；`dns` 可返回自定义 `address` 或 `reject`；`cron` 按 5 段 cron 定时执行；`event` 在 core-ready / 事件测试等时机触发；
- http/rule/dns 类脚本需要 HTTPS 解密开启且主机名匹配时生效；
- 脚本运行在独立 Worker 线程 + `node:vm` 双隔离沙箱中，V8 堆上限 64 MB 老生代 / 16 MB 新生代 / 4 MB 栈，并有硬超时；死循环、内存炸弹或 Worker 崩溃不会拖垮主进程；
- 可用能力：`$request` / `$response`、`$done`（支持异步）、`$notify`、`$persistentStore`（脚本结束时由主线程按快照回放 `write` / `remove`，存储文件权限 0600）、`$environment`（`macOS` / `zh-CN`）、`console.log`、`atob` / `btoa`、`setTimeout` / `clearTimeout`；不能访问 Node/Electron 宿主对象（无 `require`/`process`/`Buffer`/`global`）；
- 网络请求：`$httpClient.get/post/put/delete/patch/head/options` 与 `$task.fetch`（Promise）；最多跟随 5 次重定向、4 MB 响应上限、默认 8 秒超时；内核运行时代理请求经本机 mixed 端口（HTTP 绝对 URI / HTTPS CONNECT），支持 `$task.fetch` 链式调用与超时/失败回调；
- 沙箱内的 `$persistentStore` 写入发生在脚本结束统一回放，脚本执行中读取的是启动时快照；
- 脚本运行在 Worker 线程而非 OS 独立进程，仍不要运行来源不明的脚本。

### 10.6 模块（Module）

- 将 MITM 配置、规则、重写、脚本、证书等打包为模块，支持新增、编辑、启用/停用、删除；
- 模块可在停用后保留内容，不影响当前配置；
- 通过外部链接（`install?module=` / `config/add`）安装模块或配置时必须经过中文确认框，取消不会下载或启用。

---

## 11. 数据、流量与日志

<p align="center">
  <img src="images/data-tools.png" width="280" alt="高级工具" />
</p>

- **流量统计**：实时上传/下载曲线（有流量时自动绘制）、累计上传/下载、内存占用、活动连接数；
- **DNS 查询**：默认开启记录；mihomo 内核 / 加密 DoH 实时解析结果、类型徽标、耗时与来源，手动查询、搜索与清空（旧配置升级到 schema v7 时会自动开启一次，之后尊重你的关闭选择）；
- **高级工具**：HTTPS 解密、URL/头部/正文重写、Hosts、脚本引擎、模块、日志、连接、全部节点；
- **代理日志**：内核运行日志（实时），可开启「自动删除：内核退出时清空日志」；
- **连接**：当前活动连接列表（域名、节点、速率、规则等）；
- **流量账本**：见 §24。

---

## 12. 托盘菜单（状态栏）

托盘图标按连接/断开状态变化，左键或右键打开菜单：

- **连接 / 断开连接**：全局开关；
- **节点**：显示当前节点与可选节点（最多前 50 个，其余回主窗口），点击即切换；
- **一键添加节点**：直接打开主窗口的添加订阅/节点面板；
- **更新订阅**：更新全部订阅 / 通过代理更新订阅 / 不通过代理更新订阅；
- **全局路由**：配置 / 代理 / 直连 / 场景；
- **系统代理**：自动配置系统代理 / 清除系统代理 / 不改变系统代理；
- **TUN 模式**：快捷勾选；
- **状态区**：实时 ↑/↓ 速率、连接状态；
- **显示主窗口**、**退出iMrocket**。

> 托盘与主窗口数据联动：节点、路由、系统代理、TUN、流量状态互相同步，不是各自独立的孤岛。

---

## 13. URL Scheme

应用注册 `imrocket://`、`sub://` 以及历史兼容的 deep link 前缀，可在浏览器、快捷指令或其他应用里唤起。

支持动作如下（把示例前缀换成历史兼容前缀同样可用）：

| 动作 | 示例 |
|---|---|
| 连接 / 断开 / 切换 | `imrocket://connect`、`imrocket://disconnect`、`imrocket://toggle` |
| 连通性测试 | `imrocket://connectivity-test` |
| 选择节点 | `imrocket://select?s=节点名称` |
| 添加订阅或节点 | `imrocket://add/https://example.com/sub`、`imrocket://add/vmess://...`、`sub://<base64>` |
| 更新订阅 | `imrocket://update-subs` |
| 安装配置 | `imrocket://config/add/https://example.com/config.yaml` |
| 安装模块 | `imrocket://install?module=https://example.com/module.yaml` |
| 切换路由 | `imrocket://route/proxy`、`imrocket://route/config`、`imrocket://route/direct`、`imrocket://route/scene` |
| 配色 | 已停用：固定跟随系统外观，`imrocket://color?...` 仅保留兼容解析并明确返回不支持 |

通用参数：
- `autoclose=true`：动作完成后隐藏窗口；
- `x-success` / `x-error` / `x-cancel`：X-callback-url 回调地址。

---

## 14. 设置项说明

<p align="center">
  <img src="images/settings.png" width="280" alt="设置" />
</p>

- **软件更新**：当前版本、更新源（默认 GitHub Releases `iMENGiCHAO/imRocket`，留空使用默认）、检查更新；
- **应用更新（原生菜单栏壳）**：设置 →「应用更新」→ 检查更新，直接读取项目 GitHub Releases 最新版本；发现新版本后点「下载并安装 vX」即可在应用内下载 DMG（带进度条）、校验 SHA-256 与开发者签名、备份旧版本到 `userData/rollback/previous.app` 后原子替换 `/Applications/iMrocket.app`，完成后自动重启；无需手动去网页重新下载安装包。下载中断或校验失败不会动当前版本；
- **内核版本**：显示 mihomo 版本，支持独立检查/升级内核；
- **延迟测试方法**：CONNECT / TCP / ICMP；URL 测试设置包含测试地址、间隔（默认 300s）、公差（50ms）、超时（5s）；
- **内核状态**：运行中显示 PID 与状态；
- **智能选速**、**系统代理**、**TUN 模式**、**允许局域网连接**、**混合端口**、**控制器端口**、**TCP 并发**、**禁用 STUN**、**前置代理**、**检测代理状态**、**代理共享**、**开机自启**、**通知**等；
- **订阅**：进入订阅管理页；
- **日志级别**、**订阅 User-Agent**、**订阅请求头**、**多路复用 (Mux)**；修改后点「保存并应用设置」（Mux 保存后会自动重启内核应用）；
- **关于**：查看应用版本、Electron / Chromium / 内核版本；「开源许可」列出第三方组件与 GPL-3.0 全文；「崩溃日志」展示最近 200 行 `crash.log`，反馈问题时可直接附上。

---

## 15. 数据目录与备份

macOS 应用数据目录：`~/Library/Application Support/iMrocket/`

常见文件：

| 文件/目录 | 内容 |
|---|---|
| `settings.json` | 设置（规则、分组、场景、系统代理模式、端口、界面偏好等） |
| `subscriptions.json` | 订阅与节点内容 |
| `profiles.json` | 多配置文件 |
| `config.yaml` | 当前生成的 mihomo 配置（自动生成，可预览） |
| `ruleset/` | 规则集缓存 |
| `mitm/` | CA 证书与私钥（私钥权限 0600） |
| `logs/crash.log` | 崩溃与未捕获异常日志（2MB 轮转到 `.1`） |
| 日志等 | 运行日志与动态数据 |

- 所有写入采用原子写盘 + 备份，防止异常退出损坏配置；
- 设置升级只做「加字段 / 改语义 / 删废弃字段」，不丢用户数据；
- 应用内「设置 → 备份与迁移」可导出/导入完整备份（设置、订阅与多配置文件）：导出前会提示备份含节点凭据，文件权限 0600；
- **可选口令加密导出**：在导出弹层的「备份口令（可选）」输入至少 6 位且不全为空白的口令，备份会用 `scrypt`（N=32768, r=8, p=1，随机 16 字节盐）派生密钥 + `AES-256-GCM`（随机 12 字节 IV，AAD 绑定格式与信封头）加密；密文不包含订阅链接、节点、规则等任何明文；留空则导出旧版明文备份；
- **加密备份导入**：选择加密备份后先弹出「解锁加密备份」，输入口令解锁并核对摘要后才替换数据；口令错误或文件被篡改统一提示「备份口令错误或文件已损坏」，不会改动当前数据；解锁成功后如需确认会沿用同一口令完成恢复；旧版明文备份保持兼容；
- 导入先校验并返回摘要，确认后才会替换，且恢复前自动把当前数据暂存到 `backup-before-restore/`；恢复后 TUN、HTTPS 解密与系统代理标记保持关闭，需要时再手动开启；恢复的规则集配置会丢弃旧缓存摘要元数据，随后自动补拉校验缓存；
- 也可以退出应用后复制整个目录进行备份/迁移。

---

## 16. 常见问题

**Q1：启动后显示已连接但打不开网页？**
按第 9.3 节逐项检查；最常见原因是系统代理被其他代理工具占用、端口冲突，或 TUN/系统代理叠加（应用会自动阻止叠加，但其他软件可能改回）；查看代理日志。

**Q2：首次开启 TUN 多次弹管理员密码窗口？**
v0.1.0 起已修复，v0.2.0 沿用并加了崩溃兜底：首次授权后，提权内核运行期间的 TUN 热切换不会再重启内核或重复弹窗；取消授权会回滚并恢复原内核。如果系统仍弹出，确认是否同时安装了其他 TUN 类应用，或查看「设置 → TUN」的网络接管状态提示。

**Q3：退出后系统代理没还原 / 还有残留进程？**
默认关闭窗口会退出并清理内核、提权内核、launchd 作业并还原系统代理基线。若你手动选择过「不改变系统代理」，应用不会改动系统代理（这是预期行为）；可到托盘 → 系统代理 → 清除系统代理，或检查「活动监视器」中是否还有残留（正常退出后不应存在）。

**Q4：测速都是超时或很慢？**
- 节点本身不可达或无网络；
- 测试 URL 不可访问（设置 → URL 测试设置）；
- CONNECT 依赖代理本身能完成请求，TCP 只看端口连通，ICMP 可能被系统/网络禁 ping；
- 长按「测速」可临时切 TCP/ICMP 判断问题在哪一层。

**Q5：订阅更新失败？**
- 订阅源需要代理时，使用托盘「通过代理更新订阅」（先确保已连接）；
- 订阅源可直连时，用「不通过代理更新订阅」；
- 部分机场依赖 User-Agent 或自定义请求头：可在设置 → 高级设置调整全局订阅 User-Agent / 订阅请求头，或在订阅编辑里为单个订阅覆盖；
- 查看失败提示里的具体原因（超时/HTTP 状态/内容无法解析等）。

**Q6：规则页面站点多了会不会卡？**
规则按 Tab 分类（自定义 / 全部 / 规则集），支持搜索、按策略筛选；大量站点建议用「规则集」按 URL 拉取并自动更新，或导出/导入规则文件维护。

**Q7：macOS 提示应用未签名 / 已损坏？**
本仓库产出的 v0.3.1 是 **ad-hoc 签名**（未公证），首次打开需在「隐私与安全性」放行或执行 README 中的 `xattr` 命令；正式分发版本需由维护者用 Developer ID 重签并公证。请从官方 GitHub Releases 下载。

**Q8：如何查看当前生成的配置？**
配置页 → 「预览配置」查看 `config.yaml` 全文；修改后点「编译并应用配置」。

**Q9：支持哪些节点编辑字段？**
按协议类型动态显示：名称、服务器、端口、UUID/密码/用户名、加密方式、alterId、SNI、TLS、跳过证书校验、UDP 等；不是所有协议都有全部字段。

**Q10：开启 MITM 后部分网站证书报错？**
确认已导出并信任 CA 根证书；只把你需要解密的域名加入「解密主机名」；不使用的域名留空即可原样透传。关闭 MITM 后恢复正常。

**Q11：应用崩溃或白屏怎么办？**
先看「设置 → 关于 → 崩溃日志」，里面记录了未捕获异常、渲染进程崩溃与重载次数；日志超过 2MB 会自动轮转。把最近一段日志附到 issue 里即可定位。若 60 秒内渲染进程连续崩溃 3 次，应用会停止自动重载，避免无限刷屏。

**Q12：怎么确认安装包架构与签名？**
终端执行 `file "/Applications/iMrocket.app/Contents/MacOS/iMrocket"` 应显示 universal（x86_64 + arm64）；`codesign -dv --verbose=2 "/Applications/iMrocket.app"` 查看签名信息。ad-hoc 签名会显示 `Signature=adhoc`，属于本机构建的正常状态。

## 17. v0.5.0 性能与宽屏细节

- **启动更快**：主窗口先创建并显示，首次运行时的 geo 数据复制改为后台异步并发，不再阻塞首屏；内核随后就绪并照常自动接管。
- **按需加载英文词典**：默认中文界面不再加载约 76 KB 的英文词典，也不挂载 DOM 观察器；切换到英文时才加载词典并启用翻译观察器，切回中文立即断开并停止观察。
- **全局搜索按需加载**：全局搜索组件（⌘K / ⌘F）在首次打开时才加载，不占用首屏解析时间。
- **宽屏不只是加宽**：
  - 首页新增「运行状态」卡：内核进程 PID、内核版本、启动时间、混合端口、路由模式、DNS 模式、应用内存、句柄 / 延迟，数据来自真实运行状态与长稳采样（每 30 秒刷新，窗口隐藏时暂停，离开首页自动清理计时器）。
  - 原生壳已接入长稳采样：应用常驻即可每 60 秒写入一条运行样本到 `soak-stats.json`，保留 72 小时；首页「智能选优 / 健康自愈」双卡按两行说明等高对齐。
  - 配置页与数据页在宽屏下改为双列栅格，导航栏与首屏概览通栏，同屏看到更多配置与流量信息。

<p align="center">
  <img src="images/wide-data.png" width="560" alt="宽屏数据页" />
</p>
- 性能测试方法、原始数据与 v0.4.2 对比见 [PERFORMANCE.md](PERFORMANCE.md)；可用 `node scripts/perf-bench.cjs --exe "/Applications/iMrocket.app/Contents/MacOS/iMrocket" --runs 3` 复测（独立临时数据目录与端口，不改系统代理）。

## 18. v0.6.0 订阅生态与 Mux

### 18.1 sing-box JSON 订阅

- 订阅链接返回 sing-box 完整配置（JSON 或 YAML，包含 `outbounds`）时会自动转换为 mihomo 节点与策略组，规则仍使用应用内置分流。
- 字段补全：VMess / VLESS 的 `packet_encoding` 与 `multiplex`、VLESS REALITY 公钥校验（无效公钥自动退化为普通 TLS，避免拖垮整份配置）、Trojan `httpupgrade` / H2 / HTTP / xhttp、WebSocket 自定义请求头与 `max_early_data`、Hysteria2 `server_ports` / `ports` / `hop_interval` / `up_mbps` / `down_mbps` / `utls`、TUIC `disable_sni` / `reduce_rtt` / `udp_over_stream` / `heartbeat`、WireGuard `address` / `local_address`、单 peer `peers[]` 扁平化与 32 字节密钥校验、AmneziaWG `amnezia-wg-option`（`jc/jmin/jmax/s1~s4/h1~h4/i1~i5` 等 mihomo 字段）透传、WireGuard / AmneziaWG 分享链接导入导出（`wireguard://`、`awg://`、`amneziawg://`）、ZeroTier（`type: zerotier`，校验 16 位十六进制 `network`，节点编辑支持改 Network ID）、Mieru（`type: mieru`，`transport` 仅 TCP/UDP，`port` 与 `port-range` 互斥并自动规范化，节点编辑可改用户名/密码/传输/端口范围）、Socks5 与 HTTP 出站；TLS 服务器为 IP 且缺 SNI 时在节点详情里提示并可一键补全。
- 不支持的协议或传输层（如 SOCKS4、QUIC、未知类型）只跳过该条并在订阅体检原因里说明，不影响其余节点；无效 WireGuard 密钥节点会跳过而不是让内核拒绝整份配置；AmneziaWG 节点在 sing-box 内核下会跳过并给出明确原因（请切回 mihomo）。
- 导入后可在订阅编辑里查看节点结果；分享/导出生成的 URI 可再次导入（hy2 / tuic / vmess httpupgrade / trojan 传输层）。

### 18.2 自定义 User-Agent 与请求头

- **全局**：设置 → 高级设置 → 订阅 User-Agent / 订阅请求头（每行一条 `Name: Value`，`#` 或 `//` 开头为注释）。
- **单订阅覆盖**：Electron 工具箱订阅页 > 订阅右键 > 编辑，可改名称/链接并填写自定义 User-Agent 与请求头；原生壳订阅卡片「⋯」或右键 > 编辑订阅可改名称与链接，链接变更后自动刷新节点。留空则跟随全局，单订阅请求头非空时完全覆盖全局请求头。
- 请求头最多 20 项，名称/值禁止控制字符与 CRLF，`Host`、`Connection`、`Content-Length`、`Upgrade`、`Proxy-Authorization`、`User-Agent` 等传输层头不能自定义（User-Agent 用专用字段）。
- 订阅下载（直连、通过代理、自动回退、重定向）都会携带请求头；跨域重定向自动剥离 `Authorization` / `Cookie` / `Proxy-Authorization`。

<p align="center">
  <img src="images/subs-edit.png" width="260" alt="编辑订阅：自定义 User-Agent 与请求头" />
</p>

### 18.3 多路复用（Mux）

- 设置 → 高级设置 → 多路复用 (Mux)：支持协议 `smux` / `yamux` / `h2mux`，最大连接数 1–128，最小流数 1–64，可选填充与流量统计。
- 仅对 Shadowsocks / VMess / VLESS / Trojan / SOCKS5 / HTTP 生效；Hysteria2 / TUIC 等 UDP/QUIC 类不受影响。
- 全局开启时节点自带的 `smux` 协议与参数优先，缺省项用全局值补齐；全局关闭时仅保留节点自带 smux。

<p align="center">
  <img src="images/mux.png" width="260" alt="多路复用（Mux）设置" />
</p>

---

相关文档：[项目主页 README](../README.md) · [架构说明](ARCHITECTURE.md)
## 19. v0.6.1 DNS 查询、透明图标与宽屏细节

- **DNS 查询真实可用**：解析结果优先来自 mihomo 控制器与配置里的 DoH 上游，显示 A / AAAA、耗时与来源；合法域名但无记录（NXDOMAIN）用低饱和橙色标注，非法输入只提示纯中文「域名格式不正确」。第一次查询或 DoH 冷启动可能较慢（约 0.5–1.7 秒），之后同域名通常在 10–50 毫秒内返回；访问真实节点域名时，`www.baidu.com` 等国内域名会走内核 DNS，海外域名在内核上游不可达时由 DoH 兜底。
- **默认开启记录与迁移**：`settings.json` 的 `schemaVersion` 升到 7；旧用户首次启动 v0.6.1 自动把 DNS 记录开关置为开启一次，之后在数据页或 DNS 页关闭就会保留关闭状态。
- **透明圆角图标**：Dock、启动台、DMG 卷图标与应用内宽屏侧栏均使用透明圆角资源，四角 alpha=0，无白色方块或白边。
- **宽屏排版**：内容区最大宽度 1440px 居中；首页快捷操作收为右侧紧凑胶囊；配置 / 数据 / 设置页双列栅格顶部对齐；暗色模式补充前景色变量，侧栏未选中项保持可读。

<p align="center">
  <img src="images/logs-dns.png" width="620" alt="DNS 查询记录页" />
</p>

---

## 20. 单内核全功能、原生菜单栏与本地 MCP

### 20.1 sing-box 内核（设置 → 连接 → 代理内核）

现在 sing-box 不再只是 mixed 入站试验版，和 mihomo 一样可以作为完整内核使用：

- **TUN 与断网保护**：切到 sing-box 后可正常开启 TUN；首次开启 TUN 仍会走一次管理员授权安装持久化助手，之后免密。TUN 启用时关闭窗口/退出仍按既有退出行为回收内核与系统代理。
- **DNS**：支持 fake-ip 持久缓存（`<userData>/singbox-cache.db`）、DoH/DoT/TLS、fallback、域名解析策略；重启后旧 fake-ip 映射保留，不会因缓存丢失出现解析失败。
- **规则与规则集**：支持 GEOSITE/GEOIP、本地 `.srs` 规则集（随包 24 个，位于 `resources/geo/singbox/`）以及 and/or/not 逻辑规则。
- **协议**：ss、ss-obfs、v2ray-plugin、vmess、vless（含 REALITY）、trojan、hysteria2、hysteria v1、tuic、anytls、snell、socks、http；WireGuard 走 endpoints；暂不支持的字段/协议会在内核报告和日志里给出明确 reason，不会静默丢弃。
- **在线升级/回滚**：设置 → 连接 → 内核更新对 mihomo 与 sing-box 分别独立可用（设置项旁标「· 独立在线升级 / 回滚」），下载按 GitHub Release 归档 SHA-256 校验，解包后原子替换并在启动失败时自动回滚。

### 20.2 原生菜单栏伴侣（设置 → 启动与系统 → 原生菜单栏伴侣）

默认关闭，开启后由随包 universal 原生程序 `imrocket-menubar`（AppKit `NSStatusItem` + `NSPopover` + SwiftUI）在菜单栏常驻纸飞机图标，通过本机 Unix Socket 控制通道读取状态：

- 开关连接、查看内核/路由模式/当前节点/出口 IP/TUN/系统代理状态；
- 通过 Picker 切换 `rule` / `global` / `direct` 与节点；
- 「打开主窗口」唤起主应用，「刷新」立即重拉状态，「退出」关闭菜单栏进程；
- 关闭开关或退出主应用时伴侣进程随之退出，不留后台驻留。

### 20.3 本地 MCP 控制接口（给 AI 客户端/自动化用）

随包提供 `Contents/Resources/bin/imrocket-mcp` 启动器与 `imrocket-mcp.cjs`（stdio JSON-RPC 2.0 MCP server，v1.4.0），通过 `imrocket-control.sock` 调用主应用控制通道，不开 TCP 端口；Socket 所在目录 0700、Socket 0600，只允许当前用户读写，请求体上限 64KB。

- 查看接入配置：`"/Applications/iMrocket.app/Contents/Resources/bin/imrocket-mcp" --print-config`；查看版本：`--version`。
- **12 个工具**：`imrocket_status`（状态/出口 IP/内核/接管方式）、`imrocket_list_nodes`（节点及当前选中）、`imrocket_diagnose`（组合状态给出 0–100 评分、阻塞项与可执行建议）、`imrocket_test_delay`（实测指定节点或当前节点延迟）、`imrocket_connect`、`imrocket_disconnect`、`imrocket_set_mode`（`rule`/`global`/`direct`）、`imrocket_select_node`、`imrocket_pick_fastest`（实测 PROXY 组所有节点并自动切到延迟最低的节点）、`imrocket_node_health`（只测速不切换，返回存活/失效/当前延迟/最快节点与 Top 列表，支持 limit 1–200）、`imrocket_autoheal`（一键自愈：诊断 → 连接/切节点/切最快/还原直连 → 回读确认，返回逐步结果）、`imrocket_show_window`。
- **2 个资源**：`imrocket://status`、`imrocket://nodes`，供支持 Resources 的客户端直接读取 JSON 快照。
- **4 个场景提示词**：`fix-connection`（连不上/网页打不开：诊断 → 按建议修复 → 回读确认）、`pick-fastest`（实测延迟自动选最快节点）、`node-health`（节点健康巡检：批量实测后给出可用/失效与推荐节点）、`status-brief`（一句话报状态/模式/出口/当前节点）。
- 如果测试的是隔离实例或非默认数据目录，可设环境变量 `IMROCKET_SOCKET=/path/to/imrocket-control.sock` 指向对应控制 Socket。
- 安全边界：只暴露固定白名单动作，不提供 shell/文件读写，不读取订阅链接与节点密码；每次操作都会写入主应用的活动记录。

### 20.4 Surge 脚本 API 补充

脚本引擎在既有 `$httpClient` / `$persistentStore` / `$notification` / `$done` 等基础上补齐：`$httpAPI`、`$surge.*`、`$utils.geoip/ipasn/ipaso/ungzip`、`$network`、`$trigger`、`$script.startTime`、`$environment`（`surge-version` / `device-model`），GeoIP 读取随包 `GeoLite2-Country.mmdb`，无需联网。

### 20.5 已知限制

- 无 Apple Developer 签名/公证：首次打开仍被 Gatekeeper 拦一次，需按 README「首次打开（未签名应用）」放行。
- 72 小时长稳采样器已接入原生壳并开始累积样本，但目前还没有连续 72 小时实测结论，不能宣称已通过。

---

## 21. v1.2.0：专业网络工作台与底栏自动收缩

### 21.1 专业测速（数据 → 专业测速）

- 指标：延迟（5 次首包采样中位值）、抖动（相邻样本差）、下载（4 并发流 / 25 MB）、上传（4 并发流 / 10 MB），并显示出口 IP 与 Cloudflare colo。
- 两个入口：「代理测速」经当前本机混合代理端口（CONNECT 隧道）测量；「直连测速」绕过代理用于基线对照。阶段进度条实时更新，测速进行中按钮锁定防并发。
- 每次结果写入 `<userData>/speed-history.json`，保留最近 30 条；卡片内展示历史并可一键清空。
- 测速目标默认 `https://speed.cloudflare.com`；测试或私有部署可用环境变量 `IMROCKET_SPEEDTEST_BASE` 指向兼容的 HTTP 目标（需实现 `/cdn-cgi/trace`、`/__down`、`/__up`）。

### 21.2 进程流量（数据 → 进程流量）

- 基于 macOS 自带 `/usr/bin/nettop` 连续两帧采样，按应用名聚合多个 PID 的下行/上行实时速率，每 2.2 秒刷新。
- 顶部显示总下行、总上行、活跃进程数；可在「总速率 / 下行 / 上行」间切换排序，查看进程排行与速率条。
- nettop 不可用（非 macOS 或权限受限）时返回空列表与 `available: false`，不会报错阻塞 UI。

### 21.3 MITM Inspector 2.0（配置 → HTTPS 解密）

- 顶部搜索框按 URL / 主机 / 请求头 / 正文过滤；方法下拉（全部方法 / GET / POST / PUT / DELETE / PATCH / HEAD）与状态码筛选（全部 / 2xx / 3xx / 4xx / 5xx / 失败）。
- 「导出 HAR」弹出系统保存对话框，默认写到桌面 `imrocket-capture-<时间>.har`，符合 HAR 1.2（含 queryString、postData、headers、content、timings、redirectURL）。
- 记录详情新增「复制 cURL」（跳过 Host/Content-Length 等逐跳头，正文用单引号安全转义）、「重放（走代理）」、「直连重放」；重放使用系统 `/usr/bin/curl`，结果显示状态码与响应开头。
- CA 证书导出文件统一命名为 `imrocket-mitm-ca.pem`。

### 21.4 全局 TLS 指纹（设置 → 连接）

- 下拉选项：跟随节点（默认）、Chrome、Firefox、Safari、iOS、Android、Edge、360、QQ、Randomized。
- 只对没有自带 `client-fingerprint` 的节点回填，节点自带值优先；mihomo 与 sing-box 两条配置链路同时生效。mihomo 1.19.35 已移除 `global-client-fingerprint`，因此采用逐节点回填方案。

### 21.5 底栏自动收缩（窄窗口）

- 在首页 / 数据 / 配置 / 设置等可滚动页面向上滑动超过 28px 且滚动位置距顶大于 48px 时，完整底栏下滑收起，底部左侧（与底栏左缘对齐的 14px 处）保留一个横排「图标 + 主页」的液态玻璃胶囊按钮，不再居中。
- 胶囊为 52px 高 / 26px 圆角，使用半透明毛玻璃 `blur(24px)` 与左下方原点的缩放/滑入过渡；悬停上浮 1px、按压缩到 0.94、键盘焦点有橙色焦点环，回到主页时呈橙色描边。
- 向下滑动超过 14px、滚回顶部、切换页面或进入宽屏布局时自动恢复完整底栏；点击「主页」胶囊立即恢复完整底栏。
- 折叠态底栏设置 `inert` 与 `aria-hidden`，不会误触隐藏的标签；系统开启「减弱动态效果」时关闭所有位移过渡。

---

## 22. v1.3.0：AI 智能体入口（解决具体问题，而不是堆功能）

### 22.1 从哪进

设置 → **AI 与自动化** → **AI 智能体与本地 MCP**。入口页在「AI 智能体」标签内按三段组织：

1. **能解决什么问题**：三张场景卡直接对应三个高频问题——
   - **连不上 / 网页打不开**：让 AI 先调用 `imrocket_diagnose`，按返回的阻塞项（内核未运行、无可选节点、无活动节点、模式为 direct、未接管流量、系统代理未生效、延迟过高等）调用 `imrocket_connect` / `imrocket_select_node` / `imrocket_set_mode`，最后再诊断一次确认。
   - **不知道选哪个节点**：调用 `imrocket_pick_fastest` 实测 PROXY 组延迟并自动切到最低的节点；也可先 `imrocket_test_delay` 单独测某个节点。
   - **一句话查状态 / 换地区**：`imrocket_status` 返回内核、路由模式、当前节点、出口 IP、TUN 与系统代理接管状态；按地区名用 `imrocket_select_node` 切换，例如「切到日本」。
2. **接入配置**：在 Claude Desktop / Cursor / 通用 MCP 三个标签间切换，复制 JSON 或启动命令；页头状态胶囊通过 `agent:test` 实测控制 Socket `/ping` 延迟，显示「控制通道可用 · x ms」或不可用原因。
3. **能力与边界**：列出 10 工具 / 2 资源 / 3 提示词；说明 Socket 仅本机、权限 0600、无 TCP 监听、不读取订阅与密码。

### 22.2 怎么验证它真的能干活

- 页面内「快捷指令」三条：复制 `fix-connection` / `pick-fastest` / `status-brief` 提示词，粘贴到已接入的 AI 客户端即可开始。
- 命令行直测（应用运行时）：`node resources/bin/imrocket-mcp.cjs --print-config` 查看配置；配合 `tests/v110-mcp.test.cjs` 的 35 项与 `tests/v130-agent.test.cjs` 的 14 项自动化门禁，覆盖「诊断 → 修复 → 验证」和「延迟实测 → 自动选优」全链路。
- 若客户端未显示可用：先确认主应用正在运行且设置里已打开本地控制通道（默认开启）；再点页面里的「重新检测」按钮。`IMROCKET_SOCKET` 只在调试隔离实例时需要设置。

### 22.3 为什么不做花哨但无用的 AI 功能

- 不内置聊天框、不接云端大模型、不替用户做订阅管理：这些要么与系统代理职责重叠，要么把本地隐私数据送出去。
- AI 只作为「入口与调度层」，所有网络动作仍由主应用内核与控制通道执行，失败会返回明确错误码和可执行建议，AI 可以继续下一步，而不是只给一段泛泛的解释。
- AI 客户端的模型能力由用户自己选（Claude Desktop / Cursor / 任意支持 MCP 的客户端），iMrocket 只提供稳定的本地工具面。

---

## 23. v1.4.0：AI 自愈、节点健康巡检与 iPhone 局域网伴侣（iMrocket Link）

### 23.1 AI 自愈守护（设置 → AI 与自动化）

- **节点健康巡检**：`imrocket_node_health` 对当前分组节点批量实测延迟，返回 `tested / alive / dead / currentDelay / fastest / top`，只读不切换，适合「先看一眼哪条线还活着」。
- **一键自愈**：`imrocket_autoheal` 在应用内按 6 类故障顺序修复——内核未运行（拉起）、模式为 direct（切回规则）、无活动节点（选可用节点）、当前节点失效（切最快/备用）、系统代理未生效（重新接管）、仍不可用（切最快失败或全部失效时还原直连，避免把用户留在断网状态），最后回读状态给出 `repaired / changed / steps / remaining`。MCP 工具超时 120s，步骤结果逐条可读。
- **后台自愈守护**：Agent 页可开启自愈守护（默认关闭），按固定节拍检查内核/节点/系统代理，记录 `ticks / coreRestarts / nodeSwitches / proxyRestores / lastAction`；支持「断网保护优先」：内核反复挂掉时不盲目重连，保持 fail-closed 并提示。
- **边界**：自愈只做本机网络状态修复，不修改订阅内容、不读取节点密码、不调用任何 shell；步骤失败会如实写入 `remaining`，不假装修好。

### 23.2 iPhone 局域网伴侣（iMrocket Link）

- 目的：在同一个 Wi-Fi 下用 iPhone 查看/控制 Mac 上的 iMrocket，不开公网、不上云、不依赖账号。
- Mac 端在 Agent 页生成配对二维码与 `imrocketlink://pair?...` 链接；伴侣服务只绑定私有局域网 IPv4，使用自签 RSA2048 证书，客户端固定 SHA-256 指纹（证书 pinning），每次请求需 `Authorization: Bearer` 或 `X-IMrocket-Token`，错误指纹/令牌直接拒绝。
- iPhone 端为原生 SwiftUI（iOS 16+，`ios/` 工程，XcodeGen 生成）：扫码或粘贴配对链接 → 状态页（连接开关、模式分段、当前节点、出口 IP、系统代理/TUN 接管、自愈结果、守护统计）→ 节点页（搜索、当前节点高亮、只读健康巡检、Top5、切最快、切换节点）→ 设置页（配对信息、脱敏令牌、复制配对链接、重新扫码、解除配对、安全边界说明）。
- 配对信息存 Keychain；令牌在界面默认脱敏；解除配对同时删除本地配对与令牌。
- **定位说明**：在无 Apple Developer 账号的前提下，iOS 端是 Mac 局域网控制伴侣，不包含 Network Extension 设备级 VPN；iOS 本机流量代理需要 Apple 的 Network Extension entitlement 与开发者签名，本版本不伪造该能力。
- 构建验证：GitHub Actions `ios` job 在 macOS runner 上用 XcodeGen 生成工程、跑 iOS 模拟器单元测试（模型解码/请求构造/超时策略/Demo 全流程/配对持久化）、模拟器截图并构建未签名 `iphoneos` 真机包，产物上传为 `ios-build-<sha>` artifact。

### 23.3 隐藏 bug 与 HIG 交互修复

- 修复 `autoheal` 在「切最快」抛异常时未断开代理、可能把用户留在断网状态的问题；异常路径同样执行还原直连。
- 修复程序化滚动（切页恢复位置、聚焦输入框自动滚动）误收起底栏并设置 `inert` 导致底栏不可点的问题：底栏只在 wheel / touch / 键盘主动滚动意图后收起。
- 底栏收起后的主页胶囊仍保持靠左 14px 液态玻璃位置，点击展开完整菜单；点击空白/程序化聚焦不会误触。
- 控制通道加固：Socket 目录 0700、Socket 0600、请求体 >64KB 返回 413；`/health` 的 `limit` 支持 query 或 form 并 clamp 到 1–200，默认 10。
- iOS 修复：状态模型对缺失 `sysProxyActive` 容错；守护动作文案覆盖 Mac 实际 `auto-pick-*` / `switch-to-*` / `restart-core` / `restore-proxy-*` 与测试样例；超时策略同时接受 `status` 与 `/api/status` 写法。

---

## 24. 流量账本与规则体检 2.0

流量账本是 iMrocket 自己的记账能力：每次连接结束都记成一条可查询、可聚合、可导出的长期记录（按天分片 JSONL，重启不丢）；规则体检 2.0 再拿账本里的真实命中反哺规则，并配了写操作审计与可回滚的规则清理。

### 24.1 流量账本（高级工具 → 流量账本）

- **怎么记账**：内核 `/connections` 每 2 秒刷一帧，iMrocket 在内存里跟踪每条连接的上行 / 下行字节，连接从列表消失（结束）时落一条记录到 `~/Library/Application Support/iMrocket/flow-ledger/YYYY-MM-DD.jsonl`，按天分片、`id` 幂等去重，重启后仍在。
- **每条记录**：时间、域名 / IP、端口、网络类型、上下行字节、命中规则（类型 + 条件）、节点链、归属订阅与节点、进程名。
- **看什么**：顶部汇总（连接数 / 总流量 / 上行 / 下行），聚合维度切「域名 / 规则 / 订阅 / 节点 / 进程」，时间范围「今天 / 7 天 / 30 天 / 全部」，柱形占比图点一下即可下钻到对应连接明细；支持按域名、节点、进程、规则筛选。
- **导出**：CSV（带 BOM，Excel 直接打开不乱码）或 JSON，默认文件名 `iMrocket-flow-YYYYMMDD.csv/json`，也可另选保存路径。
- **保留与开关**：设置 → 流量账本保留天数 7 / 30 / 90 天，过期分片自动清理；可一键关闭记账或清空账本（清空需二次确认）。
- **怎么验证真的对得上**：账本里某段时间的总字节与内核 `/connections` 的累计值误差小于 1%（实测见 CHANGELOG 2.0.1 增补 Verified）。

### 24.2 规则体检 2.0（网络洞察 → 规则体检）

- 体检页新增「流量归因（规则体检 2.0）」区块：用账本里的历史连接把流量归到当前每条规则上，显示每条规则的账本命中次数、流量、最近命中时间，以及内核自己的 `hitCount / missCount`（来自 `/rules` 的 `extra`）。
- **三类建议**：`0 命中可删`（账本窗口 0 命中且内核 hitCount 也为 0）、`顺序可疑`（后面一条规则本来能匹配某个域名，却因为前面一条不同策略的规则先命中而被截走）、`可合并`（相邻两条同策略的 DOMAIN-SUFFIX 都 0 命中，可合并后再清理）。GEO / GEOSITE / RULE-SET / 逻辑规则 / MATCH 一律受保护，不出删除建议；没有账本样本时不出任何建议。
- **一键清理与回滚**：点「应用删除建议」只删「自定义规则」里能精确匹配到的条目，删除前自动打配置快照，随后热载生效；结果卡片上有「回滚本次清理」，一键恢复到清理前快照。GEO / 规则集 / 场景规则不会被改。
- **写操作审计**：清理与快照回滚都会往 `audit-log.jsonl` 追加一条记录（动作、时间、快照 id、删了哪几条），体检页底部「写操作审计」直接可查最近 8 条。

### 24.3 给 AI 客户端的新工具（MCP 15 工具）

- `imrocket_flow_query`：按时间段 / 域名 / 规则 / 节点 / 进程查账本，可按 domain / rule / sub / node / process 聚合看上下行与占比。
- `imrocket_rule_attribution`：读当前规则 + 账本，返回每条规则的命中 / 流量 / 内核 hitCount 与三类建议（只读，不替你改配置）。
- `imrocket_audit_log`：查看最近的写操作审计记录（含快照 id，可据此回滚）。
- 这三个工具直接读本机 `flow-ledger/*.jsonl`、`audit-log.jsonl` 并只读请求本机控制器 `/rules`，所以即使安装版由原生 Swift 壳常驻（不代理新路由），在 Claude Desktop / Cursor 里调用也能工作；可用环境变量 `IMROCKET_USER_DATA` 指向别的数据目录。

### 24.4 已知边界

- 账本只记「已经结束」的连接；还在传输中的长连接在断开那一刻才入账（实时流量看连接页）。
- 进程名来自内核 sniff 到的 `metadata.process`，TUN 模式下对部分系统进程可能为空，此时归到「(未知进程)」。
- 规则清理只动自定义规则；若建议的规则来自场景 / 规则集 / 内置 GEO，只展示不建议删除，需到对应页面手动处理。
- 原生 Swift 常驻壳的控制 Socket 暂未转发 `/flow/query`、`/rules/attribution` 等新路由：MCP 新工具不依赖它（直读文件），但第三方脚本若想通过 Socket 调这些路由，需要 Electron 高级工具在运行，或等壳下次重打包。

### WebDAV 加密备份（自带服务器）

在「设置 → 备份与迁移 → WebDAV 加密备份」填写你自己的 WebDAV 地址（如坚果云、NAS 的 WebDAV 根目录）、用户名和应用专用密码，并设置至少 6 位备份口令。可先「测试连接」，再「上传加密备份」；恢复时点「从 WebDAV 恢复」，下载后进入与本地备份相同的口令解锁和确认恢复流程。

- 备份在发送前已用口令加密（scrypt + AES-GCM），远端只保存密文 `imrocket-backup-latest.json`，不会上传口令，也不会经过任何自有云端。
- 上传遇到远端目录不存在会自动尝试 MKCOL 创建；401/403/404、超限（32 MB）都会给出可读错误。
- 这是「自带 WebDAV」方案，不依赖 Apple 开发者账号，也不等于 iCloud 自动同步。
