# 项目用名规范

自 v0.9.4 起，项目的**书面品牌名统一为 `iMrocket`**；「梦火箭」只是口语化的小名，不再用于任何书面材料、界面文案、应用名、安装包名或正式文档。

## 书面上怎么写

| 场景 | 写法 | 示例 |
|---|---|---|
| 中文/英文正文、界面标题、关于页、菜单、托盘 | `iMrocket` | 「设置 → 关于 iMrocket」「Quit iMrocket」 |
| 应用包名、进程名、productName | `iMrocket` | `/Applications/iMrocket.app` |
| 安装包文件名 | `iMrocket-<版本>-<架构>.dmg` | `iMrocket-0.9.4-universal.dmg` |
| 用户数据目录 | `~/Library/Application Support/iMrocket/` | 旧目录在首次启动时自动迁移 |

大小写固定为**小写 i、大写 M、其余小写**（`iMrocket`），不要写成 `IMrocket`、`iMRocket`、`iM Rocket` 或 `imrocket`。句首、标题、按钮中也不改变大小写。

## 技术上保留小写 `imrocket` 的地方

以下属于技术标识（命令、协议、文件名、npm 包名），不是书面品牌，保持全小写，**不要**改成 `iMrocket`：

- npm 包名 `imrocket`
- 命令行 `imrocket`（`resources/bin/imrocket`）与 Unix Socket `imrocket-control.sock`
- URL Scheme `imrocket://`
- IPC 通道名、环境变量（如 `IMROCKET_SOCKET`）、日志/文件名前缀
- 仓库地址 `https://github.com/iMENGiCHAO/imRocket`（GitHub 仓库名沿用，不改）
- 历史版本已发布的安装包文件名 `imRocket-0.9.3-universal.dmg` 等（发布资产不可追溯改名；文档中作为历史记录保留原样）

## 历史旧名与数据迁移

旧书面名 `梦火箭`、`imRocket`（旧展示用名）及更早的 `xiaohuojian`、`梦小火箭` 只允许出现在**迁移代码、兼容性测试和历史变更记录**中，例如：

- `src/main/userdata.ts` 的 `LEGACY_DIRS = ['梦火箭', 'xiaohuojian', 'imrocket', '梦小火箭']`
- `src/main/core.ts` 查找旧内核数据目录的候选列表
- `tests/userdata.test.cjs` 的旧目录迁移用例
- 本规范与 `CHANGELOG.md` 中对旧名称的说明

除此之外，新增代码、注释、测试标题、文档一律写 `iMrocket`。提交前可用下面两条命令自查（只应命中迁移/历史说明）：

```bash
grep -rn "梦火箭" src tests scripts resources README.md docs --include='*.ts' --include='*.vue' --include='*.cjs' --include='*.md' | grep -v -E 'userdata|core\.ts|v110-menubar|NAMING|CHANGELOG|evidence|PERF-'
grep -rn "[^/]imRocket" src tests scripts resources README.md docs --include='*.ts' --include='*.vue' --include='*.cjs' --include='*.md' | grep -v -E 'github\.com/iMENGiCHAO/imRocket|iMENGiCHAO/imRocket|imRocket-[0-9]+\.[0-9]+\.[0-9]+-|NAMING|CHANGELOG|evidence'
```

## 口语约定

日常口头交流仍可说「梦火箭」，但在任何会被保存、截图、分发或展示的书面内容里，一律使用 `iMrocket`。