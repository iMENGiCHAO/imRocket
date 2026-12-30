#!/bin/bash
# 编译外层原生常驻壳（AppKit 生命周期 + SwiftUI 界面 + 原生内核/代理/守护引擎）为 universal 二进制
# 不用 WMO（在内存紧张的 Intel 机上会严重拖慢编译）；在内置盘 /tmp 快照上构建避免外置 Time Machine 卷 I/O 争抢
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC_DIR="$ROOT/native/shell"
OUT_DIR="$ROOT/build/native-shell"
mkdir -p "$OUT_DIR"
WORK="$(mktemp -d /tmp/imrocket-native-build.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
for f in Support.swift AppUpdater.swift ControlServer.swift Engine.swift FlowSampler.swift AppUI.swift HotkeyManager.swift RemoteLink.swift main.swift; do
  cp "$SRC_DIR/$f" "$WORK/$f"
done
FILES=("$WORK/Support.swift" "$WORK/AppUpdater.swift" "$WORK/ControlServer.swift" "$WORK/Engine.swift" "$WORK/FlowSampler.swift" "$WORK/AppUI.swift" "$WORK/HotkeyManager.swift" "$WORK/RemoteLink.swift" "$WORK/main.swift")
for ARCH in x86_64 arm64; do
  swiftc -O -num-threads 2 -swift-version 5 -Xlinker -dead_strip -target "${ARCH}-apple-macos13.0" "${FILES[@]}" -o "$WORK/iMrocketNative-$ARCH"
done
lipo -create "$WORK/iMrocketNative-x86_64" "$WORK/iMrocketNative-arm64" -output "$OUT_DIR/iMrocketNative"
chmod 755 "$OUT_DIR/iMrocketNative"
lipo -info "$OUT_DIR/iMrocketNative"
echo "[native-shell] universal binary ready: $OUT_DIR/iMrocketNative"
