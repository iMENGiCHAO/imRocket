# 路由规则完全说明

> 本文按 iMrocket **实际配置生成代码与实跑配置**写成（不是设想）。
> 验证方式：`src/main/subscription.ts` 的 `buildConfig()` 生成规则 → `tests/routing-rules.test.cjs`（14 断言）、`tests/parity-batch.test.cjs`（6 断言）→ 真机 `config.yaml` 实读（2026-12-26 实测 49 条、0 重复、MATCH 唯一且末条）。

---

## 一、总原则（先看懂这三条，后面都好懂）

**1. 规则自上而下匹配，命中第一条就生效。**
mihomo 按 `rules` 数组顺序逐条比对，第一个匹配上的规则直接决定这个连接走哪条路，后面不再看。
所以**顺序 = 优先级**，排在前面的规则会「吃掉」排后面的同类规则。

**2. `MATCH` 是最终兜底，必须有且仅有一条，且排在最后。**
`MATCH` 的含义是「以上全都不匹配，那就走这里」。一旦 `MATCH` 出现在中间，
它后面所有规则（规则集、订阅规则、场景规则）就永远不会被检查到——
这会导致「规则明明写了却不生效」这类玄学问题。
iMrocket 在生成配置时会强制去重，实跑配置里 `MATCH` 始终只有 1 条且是末条。

**3. 同一段规则不允许出现两条一模一样的。**
重复规则不会让规则更强，只会让排查变困难（你改了一条，另一条还在生效）。
实测：场景里已经写了 `GEOIP,CN,DIRECT` 时，生成器不会再追加第二条。

---

## 二、规则优先级分层（实际顺序）

iMrocket 生成规则时按下面 8 层依次拼接：

| 顺序 | 层 | 内容 | 为什么放这一层 |
|---|---|---|---|
| ① | **STUN 拦截** | `DST-PORT,3478/5349/19302/19303,REJECT` | 「禁用 STUN」是全局开关，必须先拦掉 STUN 端口，否则后面的规则会先把它匹配走，导致禁用失效 |
| ② | **模块规则** | 来自「模块」功能的 Rule 段 | **模块规则优先级最高**，必须压过用户手写规则 |
| ③ | **LAN 直连** | `DOMAIN-SUFFIX,local,DIRECT` + 私有网段 + `GEOIP,LAN` | **防断网第一道防线**：访问路由器、NAS、打印机、公司内网必须直连，走代理会失败或绕远 |
| ④ | **需直连的国外服务** | `DOMAIN-SUFFIX,nvidia.com,DIRECT`、`nvidia.cn,DIRECT` | 这类服务对出口 IP 敏感/国内有 CDN，走代理反而更慢或被拒 |
| ⑤ | **用户手写 + 规则集 + 场景** | 你在规则页/场景页写的规则 | 用户意图优先于订阅自带规则 |
| ⑥ | **订阅自带规则** | 订阅里附带的 `rules` | 供应商的通用规则，作为兜底；其中的 MATCH / GEOIP,CN 会被剥离后统一兜底，避免重复 |
| ⑦ | **智能分流默认直连** | `GEOSITE,private/cn/geolocation-cn/apple/microsoft/tencent/alibaba/baidu/bilibili,DIRECT` | 国内站点与系统生态优先直连 |
| ⑧ | **订阅自带规则（续）** | 同上 | 供应商规则在智能直连之后、智能代理之前 |
| ⑨ | **智能分流默认代理** | `GEOSITE,category-ai-!cn/openai/github/google/youtube/netflix/twitter/facebook/instagram/telegram/geolocation-!cn,PROXY` | AI、开发者、海外内容与社交强制走代理 |
| ⑩ | **国内 IP 直连** | `GEOIP,CN,DIRECT` | 国内地址不走代理，省流量也更快 |
| ⑪ | **MATCH 兜底** | `MATCH,PROXY`（场景可覆盖为 DIRECT 等） | 以上都不匹配时的最终去向；始终唯一且最后 |

> 注：第 ⑦ 层智能直连位于用户手写/场景规则之后，用户手写规则可以覆盖；第 ⑨ 层智能代理位于订阅规则之后、GEOIP,CN 之前；最终列表再经 `Array.from(new Set(...))` 全局去重，MATCH 始终只保留一条并强制排在末尾。

**实测（真机 config.yaml，2026-12-26）**：共 49 条规则，0 条重复，`MATCH,PROXY` 唯一且最后；`GEOSITE,cn,DIRECT` 位于 `GEOSITE,geolocation-!cn,PROXY` 之前，后者位于 `GEOIP,CN,DIRECT` 之前。

---

## 三、逐条规则说明

### ③ LAN 直连（防断网核心）

| 规则 | 作用 | 不加会怎样 |
|---|---|---|
| `DOMAIN-SUFFIX,local,DIRECT` | 所有 `.local` 域名（AirPlay、Bonjour、局域网服务）直连 | 投屏、AirPlay、局域网设备发现失败 |
| `IP-CIDR,0.0.0.0/8,DIRECT,no-resolve` | 「本机」地址段 | 本机回环被代理劫持 |
| `IP-CIDR,10.0.0.0/8,DIRECT,no-resolve` | 10.x 私有网段（企业/家庭内网） | **访问公司内网、路由器后台、NAS 全部失败** |
| `IP-CIDR,100.64.0.0/10,DIRECT,no-resolve` | 运营商级 NAT（部分宽带/移动网络） | 移动热点下部分服务异常 |
| `IP-CIDR,127.0.0.0/8,DIRECT,no-resolve` | 回环 | 本机服务自访问异常 |
| `IP-CIDR,169.254.0.0/16,DIRECT,no-resolve` | 链路本地地址 | 自动配置/发现协议异常 |
| `IP-CIDR,172.16.0.0/12,DIRECT,no-resolve` | 172.16–172.31 私有段 | 同 10.x |
| `IP-CIDR,192.168.0.0/16,DIRECT,no-resolve` | 家庭/办公路由器段 | **打不开路由器管理页、连不上家里摄像头** |
| `IP-CIDR,224.0.0.0/4,DIRECT,no-resolve` | 组播（mDNS/发现） | 局域网设备发现不到 |
| `GEOIP,LAN,DIRECT,no-resolve` | 上面所有网段的集合兜底 | 漏网的私网地址被代理 |

> `no-resolve` 的作用：让内核**不要为了匹配这条规则去做 DNS 解析**，
> 既更快，也避免 DNS 解析失败时把请求错误地丢给代理。

### ④ 需直连的国外服务

| 规则 | 说明 |
|---|---|
| `DOMAIN-SUFFIX,nvidia.com,DIRECT` | NVIDIA 官网与 API 直连（实测 `www.nvidia.com` 直连返回 307 正常） |
| `DOMAIN-SUFFIX,nvidia.cn,DIRECT` | NVIDIA 中国站直连（国内 CDN，代理反而更慢） |
| `DOMAIN-SUFFIX,alidns.com,DIRECT` / `doh.pub,DIRECT` | 国内加密 DNS 上游直连，避免解析绕代理 |

### ⑦ / ⑨ 智能分流默认规则

| 类型 | 规则 | 作用 |
|---|---|---|
| 直连 | `GEOSITE,private/cn/geolocation-cn,DIRECT` | 私有地址、国内站点与国内域名 |
| 直连 | `GEOSITE,apple/microsoft/tencent/alibaba/baidu/bilibili,DIRECT` | 国内可直连的系统生态与 CDN |
| 代理 | `GEOSITE,category-ai-!cn/openai/github,PROXY` | AI 与开发者服务 |
| 代理 | `GEOSITE,google/youtube/netflix/twitter/facebook/instagram/telegram,PROXY` | 海外内容与社交 |
| 代理 | `GEOSITE,geolocation-!cn,PROXY` | 所有非中国大陆站点兜底（严格模式下也保证海外走代理） |

> 以上分类均同时存在于随包 `resources/geo/geosite.dat` 与 `resources/geo/singbox/` 的 `.srs` 中，mihomo / sing-box 双内核都能映射；订阅规则里若带 `MATCH` 或 `GEOIP,CN,DIRECT` 会被剥离统一处理，保证整份规则表无重复。

> 注意：`api.nvidia.com` 实测**直连和走代理都不通**（000），
> 那是 NVIDIA 自身的区域/账号限制，**不是规则造成的**。

### ① STUN 拦截

启用「禁用 STUN」后，内核会追加 4 条端口拒绝规则：
`DST-PORT,3478` / `5349` / `19302` / `19303` 全部 `REJECT`。
这四条**必须排在最前**——否则如果前面有规则先匹配上了这个连接，禁用就形同虚设。

---

## 四、常见问题

**Q：关了代理之后，某些网站反而打不开了？**
A：先看是不是被「其他代理软件」抢了设置。iMrocket 开启时会检查所有网络服务，
如果发现别的软件（比如 v2rayN）已经指向别的端口，会在日志里提示互斥。
两个软件同时改系统代理是典型的「一会儿通一会儿不通」根因。

**Q：内网设备（路由器/NAS/摄像头）访问不了？**
A：检查 LAN 直连那几条规则还在不在。本版本已把它们固定放在用户规则之前。

**Q：我改了规则怎么没生效？**
A：① 确认 `MATCH` 没有跑到中间；② 确认没有两条一样的规则；
③ 规则改完需要重新生成配置并重载内核（应用会自动做）。

**Q：规则重复了怎么办？**
A：iMrocket 生成时已做全局去重。若你手动导入的规则集内部本身重复，需要在规则源侧修。

---

## 五、你可以怎么配

1. **规则页**手写规则 → 会进第 ⑤ 层，压过订阅自带规则，但压不过模块规则。
2. **模块**里的 Rule 段 → 第 ② 层，优先级最高。
3. **场景**（Wi-Fi/蜂窝/默认）→ 也在第 ⑤ 层，且 `MATCH` 可按场景改成 `DIRECT`。
4. **订阅**里带的规则 → 第 ⑥ 层，最低优先级之一。

**回滚方式**：把该条规则删掉即可；场景里的 `MATCH` 改回 `PROXY` 就会恢复默认兜底。

---

*生成时间：2026-12-17｜对应代码：`src/main/subscription.ts`（`buildConfig`）｜
配套测试：`tests/routing-rules.test.cjs`、`tests/parity-batch.test.cjs`｜
自动化守门：`tests/source-invariants.test.cjs`（锁定 MATCH 必须最后且唯一）*