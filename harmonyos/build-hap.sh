#!/bin/bash
# 构建 iMrocket Link HarmonyOS HAP（Stage 模型，API 12 / HarmonyOS 5.0.0）
# 需要安装 DevEco Studio 或 Huawei Command Line Tools，并将 ohpm / hvigorw / node 加入 PATH。
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
RAW="$HERE/entry/src/main/resources/rawfile/www"

rm -rf "$RAW"
mkdir -p "$RAW"
cp "$REPO/mobile/shared/www/index.html" "$REPO/mobile/shared/www/styles.css" "$REPO/mobile/shared/www/app.js" "$RAW/"

# 生成/更新应用图标（使用仓库已有 build/icon.png）
python3 - "$REPO" "$HERE" <<'PY'
import sys
from pathlib import Path
from PIL import Image
repo, here = Path(sys.argv[1]), Path(sys.argv[2])
media = here / 'entry/src/main/resources/base/media'
media.mkdir(parents=True, exist_ok=True)
src = Image.open(repo / 'build/icon.png').convert('RGBA')
src.resize((192, 192), Image.LANCZOS).save(media / 'icon.png', optimize=True)
src.resize((192, 192), Image.LANCZOS).save(media / 'startIcon.png', optimize=True)
PY

cd "$HERE"
# 优先使用命令行工具自带的 hvigorw；否则使用 PATH 中的 hvigorw
if command -v hvigorw >/dev/null 2>&1; then
  HVIGORW="$(command -v hvigorw)"
elif [ -x "$HERE/hvigorw" ]; then
  HVIGORW="$HERE/hvigorw"
else
  echo "未找到 hvigorw：请安装 DevEco Studio 或 Command Line Tools 并把 bin 目录加入 PATH。" >&2
  exit 1
fi

"$HVIGORW" assembleHap --mode module -p product=default -p module=entry@default -p buildMode=release --no-daemon
echo "HAP 输出目录：$HERE/entry/build/default/outputs/default"
ls -lh "$HERE/entry/build/default/outputs/default" || true

# 未配置华为签名时 hvigor 产出 unsigned HAP；归档到 dist 便于分发与校验。
# 真机安装需在 DevEco Studio 中登录华为开发者账号完成自动签名（或使用 AppGallery Connect 申请的 profile 签名）。
UNSIGNED="$HERE/entry/build/default/outputs/default/entry-default-unsigned.hap"
if [ -f "$UNSIGNED" ]; then
  mkdir -p "$HERE/dist"
  cp "$UNSIGNED" "$HERE/dist/iMrocketLink-1.4.1-harmonyos-unsigned.hap"
  shasum -a 256 "$HERE/dist/iMrocketLink-1.4.1-harmonyos-unsigned.hap"
fi
