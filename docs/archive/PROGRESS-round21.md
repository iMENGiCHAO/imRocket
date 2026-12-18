# 第 21 轮：脚本引擎补齐 cron / event / rule / dns（MATRIX #32）

## 实现
- `script.ts` 新增纯函数：`parseCron` / `cronMatches` / `nextCronDelay`（5 段 cron，支持 */n、a-b、列表、周 0/7）、`runRuleScript`、`runDnsScript`、`runEventScript`。
- `index.ts`：cron 定时调度器（启用 cron 脚本 → `nextCronDelay` 计算下次触发 → setTimeout 执行脚本，带 `$persistentStore` 落盘与 `$notify`；`scripts:set` 与启动时刷新调度）；event 事件总线（`core-ready` 启动触发；`scripts:emitEvent` 可测试触发，支持 pattern 过滤事件名）；新增 IPC `scripts:cronStatus` / `scripts:emitEvent`。
- `mitm.ts`：请求阶段接入 `rule` 脚本（可 `reject`/`action:'REJECT'` 返回 403，可 `{status, headers, body}` 直接合成响应，也可改请求头/请求体）；接入 `dns` 脚本（`$domain/$dnsQuery`，`{reject:true}` 403，`{address:'x.x.x.x'}` 覆盖上游连接地址）。
- `ScriptsView`：cron 表达式输入框 + 列表显示 cron 与下次触发时间；测试按钮按脚本类型注入 `$event/$payload`、`$domain/$dnsQuery`、`$request/$response`；event 类型测试会调用 `scriptsEmitEvent` 走真实事件总线。
- preload/env.d.ts 暴露 `scriptsCronStatus` / `scriptsEmitEvent`。

## 三关证据
- 单测：`tests/script.test.cjs` 20 断言（原 13 + 新增 7：parseCron 合法/非法、cronMatches 分/时/周与 7=周日、nextCronDelay 150000ms 与次日 08:30、rule 脚本 reject/合成响应、dns 脚本 address/reject、event 脚本 $event/$payload/$notify、mitm/main/preload/env 接线门禁）。
- 门禁：`bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=373`；`electron-vite build` exit 0。
- 真机（新 main 构建重启，CDP 9283 + 真实 MITM 7898 + mihomo 7897/9090）：
  - `scriptsSet` 4 条脚本 → `{ok:true,count:4}`；`scriptsCronStatus` → `[{"id":"t-cron","cron":"* * * * *","nextAt":"2026-12-16T10:23:00.001Z"}]`。
  - event 脚本 `$done({ev:$event,got:$payload.from})` 经 `scriptsEmitEvent('ui-test',{from:'CDP'})` → `{"ev":"ui-test","got":"CDP"}`。
  - cron 到点真实执行：18:23 秒后 `script-store.json` 出现 `{"r21_key":"CRON_FIRED"}`，进程日志 `[cron] R21 cron ok=true`。
  - rule 脚本：`curl --proxy 127.0.0.1:7898 --cacert ca.pem https://httpbin.org/rule-script-test` → `HTTP/1.1 200 OK`、`x-by: rule-script`、`content-type: text/plain`、正文 `RULE_SCRIPT_OK`。
  - dns 脚本：`https://httpbin.org/dns-script-test` → `HTTP/1.1 403 Forbidden`、正文 `REJECT BY DNS SCRIPT`。
  - 清理：scripts 恢复 `[]`、mitm hostnames 恢复 `[]`、删除 script-store.json、停掉测试 app/mihomo；`scutil --proxy` 仍 10808，v2rayN curl 仍 204。
- 备注：MATRIX 行 12 仍写「缺 hysteria2…」，实际 `share-protocols.ts` 已实现且 `share-protocols` 套件 19 断言全绿（行 19 已标 ✅），本轮把行 12 同步为 ✅。TUN（⚠️ 需管理员授权自动化环境未验证）与扫码导入仍为剩余项。
