# 第 17 轮进度：§7.2 ruletypes 规则类型补齐

日期：2026-12-16

## 改动

- 新增 `src/main/ruletypes.ts`（纯函数）：规则行解析（括号感知）、`analyzeRule` 三分类（native/mitm/invalid）、`splitRulesForMihomo`、`collectMitmRules`、域名/UA/URL 匹配、请求/响应阶段判定、`rejectResponseFor` 合成响应。
- `src/main/subscription.ts`：`buildConfig` 用 `splitRulesForMihomo(...).native` 过滤用户/模块/订阅规则；mihomo 不支持的类型不写入 config.yaml。
- `src/main/core.ts`：`parseConfigTestOutput` 按输出文本判定成功/失败（`test is successful` / `test failed`，exit 0 也能抓错）、`validateConfigText`（临时文件预校验）、`geoBundledDir`/`ensureGeoData`（部署内置 ASN.mmdb/country.mmdb/geosite.dat）、`validateConfig` 改走文本校验。
- `src/main/index.ts`：`writeConfig` 同步 MITM 等效规则（`syncMitmRules`）；`prevalidateSettings` 在 `rules:setCustom` / `rules:import` / `modules:set` 保存前做结构 + mihomo -t 预校验，失败抛错不落库；`mitm:status` 暴露 `mitmRules`；启动调用 `ensureGeoData`。
- `src/main/mitm.ts`：`setMitmRules/getMitmRules`；`handleRequest` 请求阶段判 USER-AGENT / URL-REGEX / 请求阶段拒绝策略；`relay` 响应阶段按 Content-Type 判 REJECT-IMG / REJECT-VIDEO / REJECT-TINYGIF。
- `src/renderer/src/views/RulesView.vue`：规则类型下拉 20 项 + 命中策略 10 项 + 实时预览 + 提示 + MITM 标签；保存失败回滚并 toast 报错。
- `electron-builder.yml`：`extraResources` 增加 `resources/geo → geo`；新增 `resources/geo/{ASN.mmdb,country.mmdb,geosite.dat}`（ASN.mmdb 9.07MB，SHA256 `e8cede591d160c88646a255db7f25da9088bbc9fcf8a3301425e375da07f462b`）。

## 门禁

- 新增 `tests/ruletypes.test.cjs`（40 断言），已登记 `tests/run-all.sh`。
- `bash tests/run-all.sh` → `SUITES_FAILED=0 ASSERT_TOTAL=332`（14 套 + ruletypes）。
- `npx electron-vite build` → exit 0。
- 同步修了 3 个旧测试的源码拷贝依赖（subscription/module 补 `ruletypes.ts`）和 1 条源码契约（`nativeUserRules, ...ruleSetRules, ...sceneBody`）。

## 实机证据（Electron CDP + curl + config.yaml + mihomo API）

- 非法规则保存即报错、不落库：`USER-AGENT,foo,DIRECT`（仅支持 REJECT 目标）、`FOO-BAR,x,REJECT`（不支持类型）、`PROTOCOL,UDP,REJECT`（仅可嵌套）、`DOMAIN-REGEX,[bad,REJECT`（正则非法）、`IP-CIDR,not-a-cidr,DIRECT`（mihomo -t 输出 `payloadRule error` 被文本解析拦截）；`customRules` 保持 `[]`。
- 14 条混合规则保存：config.yaml 仅 6 条原生规则（DOMAIN-WILDCARD / DOMAIN-REGEX / DST-PORT / AND / IP-CIDR / IP-ASN），`USER-AGENT`/`URL-REGEX`/MITM 拒绝策略 0 条进内核；mihomo `/rules` 加载 `DomainWildcard / DomainRegex / DstPort / AND / IPCIDR / IPASN`，真实请求 hitCount 均 = 1。
- MITM 7898：UA `MitmUA*` → 403（其他 UA https httpbin /get → 200）；URL-REGEX `/blocked` → 403；REJECT-DICT → `200 {}`；REJECT-ARRAY → `200 []`；REJECT-200 → 200 空体；REJECT-NO-DROP → 403；`https://httpbin.org/image/png` → `200 image/gif` 34B `GIF89a`；video/mp4 响应 → `200 video/mp4` 24B `ftypmp42`；同域 `/get` 正常 200 JSON；mitm:records 逐条含 `REJECT BY MITM RULE (...)`。
- 真机 IP-ASN：`IP-ASN,56040,DIRECT` 配内置 ASN.mmdb，mihomo -t 输出 `test is successful`，`/rules` 出现 `IPASN 56040`。
- UI：配置→分流规则，类型下拉 20 项、策略 10 项、MITM 标签 8 个；USER-AGENT + PROXY 点添加被 toast 拦截；改 REJECT 添加 `USER-AGENT,UiTestUA*,REJECT` 成功（toast「规则已保存并生效」，列表带 MITM 标签，mitmRules=9），`curl -A UiTestUA-1` → 403，config.yaml 中该串出现 0 次。
- 模块非法规则保存被 `prevalidateSettings` 拦截，模块列表不变。
- 测试后已清理 `customRules/modules/hosts/scripts/mitm.hostnames` 与 mitm 记录，`applySettings` 后内核 running=true。

## 待办

- §7.3 qr、§7.4 urlscheme、§7.5 profiles、§7.6 misc 及 §8 最终交付清单（18 页面冒烟、重打 DMG 等）。