# iMrocket 需要大爷拍板的事项（2026-12-22 · 梦哥整理）

> 一句话：功能层已基本对齐，**剩下 10 项硬缺口里 5 项卡在需要你出手**，其余豆包能做。

## A. 需要你花钱（Apple Developer Program，$99/年，约 ¥700）

**现状（梦哥实测）**：`security find-identity -v -p codesigning` → **0 valid identities**；本机只有 CommandLineTools（无 Xcode）；`/Applications/iMrocket.app` 签名 = `adhoc`，`TeamIdentifier=not set`。

买了之后能一次性解锁 3 项：
1. **Developer ID Application 签名 + 公证（notarization）** —— 用户第一次打开不再被 Gatekeeper 拦、要右键放行；这是「商用级分发」的底线。
2. **`SMAppService` 持久化特权助手** —— TUN 从「每次连接都要输管理员密码」变成「授权一次、终身免密」。
3. **TUN 级 kill switch** —— 现在断网保护只在系统代理模式生效，TUN 模式因为没 root/pf 规则无法阻断。

**推荐：买。** 这是「比肩原版小火箭」绕不开的一关，一年 $99 相对投入很小。

## B. 需要你配合（不用花钱，但必须真人动手，梦哥不能代输密码）

1. **TUN 授权链路无人值守验证**（矩阵唯一 ⚠️ 项）—— 点一次 macOS 管理员授权弹窗，跑通 TUN 全链路。
2. **MITM installCA 系统钥匙串信任** —— 安装并信任 MITM 根证书（https 解密必需）。

## C. 不需要你出手（豆包可以继续做）

- 脚本 API 面（`$argument`、模块作用域）
- 规则/模块市场 + iCloud 加密同步
- x64/arm64 拆包（271 MiB universal 单包 → 减半）
- 多内核切换（sing-box 第二内核、XHTTP 等协议）—— 「超越 v2rayN」的主要差距
- 真 72 小时连续运行观测

## D. 平台边界，不做

- iOS 专属功能（On-Demand / Tailscale / iCloud / 小组件）
- Network Extension 原生数据面（长期评估，工程量大）

## 怎么回梦哥

回一句就行：「买 / 不买」+「什么时候配合点授权」。梦哥接着让豆包把对应那几项做完。