# TUN 与固定节点实机验收（v2.0.12 稳定版）

> 日期：2026-12-31；环境：macOS 15.8.1，`/Applications/iMrocket.app` v2.0.12（原生壳），mihomo 1.19.36，持久化特权助手协议 3。旧的 v0.2.0 六场景报告已被本文件替代，不再作为当前版本验收依据。

## 1. 验收结果摘要

| 场景 | 断言 | 实测证据 |
| --- | --- | --- |
| 开启 TUN | 开关成功、路由生效、代理可用 | `{"ok":true,"tun":true}`；日志 `tun: enabled ok elapsed=18.75s`；单次 `curl --proxy http://127.0.0.1:7897 https://www.gstatic.com/generate_204` 返回 `204` |
| 固定节点锁 IP | 锁定期间不被 TUN/设置/守护解锁 | 首页辅助功能文本：`已锁定 免费·http-node-86，不会随网速自动切换；点击解除锁定`；进入设置页后 `settings.json` 的 `pinnedNode` 仍为 `免费·http-node-86` |
| 关闭 TUN | 关闭成功、恢复普通内核、恢复 TUN 前系统代理 | 日志 `tun: helper stopped elapsed=0.93s`、`tun: fallback direct core started=true ready=true`、`tun: pre-tun system proxy re-applied ok=true`、`tun: disabled ok=true elapsed=9.77s`；状态 `tunEnabled=false, tunActive=false, sysProxyOn=true, sysProxyActive=true` |
| 守护瞬时超时保护 | 控制器短暂不可达不撤系统代理、不把正常网络守成断网 | 修复后仅在确认内核进程不存在或连续多次失效（存活进程连续 3 次 / 进程消失连续 2 次）后才恢复系统代理；实测开启期间 `sysProxyActive=true` |
| 固定节点持久化 | 重启与设置页访问不丢锁定 | 重启后 `/status` 返回 `pinnedNode=免费·http-node-86` |

## 2. 关键修复记录

- 关闭 TUN 时记录进入 TUN 前的系统代理偏好（`sysProxyBeforeTun`），关闭后若之前开启系统代理则自动重新接管，否则只拉起本地代理内核并保证不残留指向本应用的旧系统代理。
- 修复 `applyPostCoreConnectedState` 覆盖 `sysProxyBeforeTun` 的问题，保证进入 TUN 前 `sysProxyOn=true` 的用户在关闭 TUN 后仍自动恢复接管。
- 守护进程不再在第一次控制器超时时直接撤掉本应用系统代理；瞬时超时只观察，避免高负载下误断网。
- 固定节点只能由用户显式解除；进入设置页、回填开关、重建配置及后台智能选优均不清除 `pinnedNode`。

## 3. 复跑命令

```bash
APP="$HOME/Library/Application Support/iMrocket"
curl --unix-socket "$APP/imrocket-control.sock" -sS http://localhost/status
curl --unix-socket "$APP/imrocket-control.sock" -sS -X POST http://localhost/tun -d 'enable=1&stack=mixed'
curl -s -m 12 --proxy http://127.0.0.1:7897 -o /dev/null -w '%{http_code}\n' https://www.gstatic.com/generate_204
curl --unix-socket "$APP/imrocket-control.sock" -sS -X POST http://localhost/tun -d 'enable=0&stack=mixed'
curl --unix-socket "$APP/imrocket-control.sock" -sS http://localhost/status
```

> 负载说明：本次验收宿主系统负载很高（load average 一度 200+），TUN 开启内层计时 18.75 s；这是当前环境实测值，不写成空载指标。共享载入时请以 `native.log` 的 `tun: enabled ok` / `disabled ok` 与状态接口为准。
