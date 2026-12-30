#!/bin/bash
# 实机验收：核对已安装 Mac 应用、控制接口、特权助手、系统代理与联网结果。
# 只读检查，不修改系统网络设置；需要 iMrocket 正在运行。
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="/Applications/iMrocket.app"
SOCK="$HOME/Library/Application Support/iMrocket/imrocket-control.sock"
HELPER_SOCK="/var/run/imrocket-helper.sock"
PASS=0
FAIL=0

check() {
  local ok="$1" label="$2" detail="${3:-}"
  if [ "$ok" = "1" ]; then
    PASS=$((PASS + 1)); printf 'PASS  %s%s\n' "$label" "${detail:+ ($detail)}"
  else
    FAIL=$((FAIL + 1)); printf 'FAIL  %s%s\n' "$label" "${detail:+ ($detail)}"
  fi
}

[ -d "$APP" ] && app_ok=1 || app_ok=0
check "$app_ok" "已安装 /Applications/iMrocket.app"

if [ "$app_ok" = "1" ]; then
  APP_VER="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$APP/Contents/Info.plist" 2>/dev/null || true)"
  PKG_VER="$(node -p "require('$ROOT/package.json').version" 2>/dev/null || true)"
  [ -n "$APP_VER" ] && [ "$APP_VER" = "$PKG_VER" ] && v=1 || v=0
  check "$v" "应用版本与仓库 package.json 一致" "app=${APP_VER:-?} repo=${PKG_VER:-?}"

  APP_HELPER="$APP/Contents/Resources/bin/imrocket-helperd"
  if [ -x "$APP_HELPER" ]; then
    ARCHS="$(/usr/bin/lipo -archs "$APP_HELPER" 2>/dev/null || true)"
    if printf '%s' "$ARCHS" | grep -qw x86_64 && printf '%s' "$ARCHS" | grep -qw arm64; then h=1; else h=0; fi
    check "$h" "应用内置 helper 可执行且为 universal" "${ARCHS:-无法读取架构}"
  else
    check 0 "应用内置 helper 可执行且为 universal" "缺少可执行 helper"
  fi
fi

STATUS="$(curl -s --max-time 8 --unix-socket "$SOCK" http://localhost/status 2>/dev/null || true)"
if [ -n "$STATUS" ] && printf '%s' "$STATUS" | python3 -c 'import json,sys; d=json.load(sys.stdin); sys.exit(0 if d.get("ok") and d.get("coreRunning") else 1)' 2>/dev/null; then
  check 1 "控制接口响应且内核运行中"
  printf '%s' "$STATUS" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("      version=%s node=%s exitIp=%s sysProxyActive=%s tunEnabled=%s tunActive=%s" % (d.get("version"), d.get("node") or d.get("nodePath"), d.get("exitIp"), d.get("sysProxyActive"), d.get("tunEnabled"), d.get("tunActive")))'
  printf '%s' "$STATUS" | python3 -c 'import json,sys; d=json.load(sys.stdin); sys.exit(0 if d.get("tunEnabled") and d.get("tunActive") else 1)' 2>/dev/null && t=1 || t=0
  check "$t" "TUN 已开启且生效"
  printf '%s' "$STATUS" | python3 -c 'import json,sys; d=json.load(sys.stdin); sys.exit(1 if d.get("sysProxyActive") else 0)' 2>/dev/null && sp=1 || sp=0
  check "$sp" "未启用系统代理接管"
else
  check 0 "控制接口响应且内核运行中" "无法读取 $SOCK"
fi

PING="$(printf 'PING\n' | nc -U -w 2 "$HELPER_SOCK" 2>/dev/null | head -1 | tr -d '\r' || true)"
case "$PING" in
  OK*PING*3*) check 1 "特权助手响应协议 3" ;;
  *) check 0 "特权助手响应协议 3" "${PING:-无响应}" ;;
esac

PROXY_FLAGS="$(scutil --proxy 2>/dev/null | grep -E 'HTTPEnable|HTTPSEnable|SOCKSEnable' || true)"
if [ -n "$PROXY_FLAGS" ] && printf '%s\n' "$PROXY_FLAGS" | grep -Eq 'HTTPEnable *: *0' && printf '%s\n' "$PROXY_FLAGS" | grep -Eq 'HTTPSEnable *: *0' && printf '%s\n' "$PROXY_FLAGS" | grep -Eq 'SOCKSEnable *: *0'; then
  check 1 "系统代理开关均未开启"
else
  check 0 "系统代理开关均未开启" "$(printf '%s' "$PROXY_FLAGS" | tr '\n' ' ')"
fi

CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 https://www.google.com/generate_204 2>/dev/null || true)"
[ "$CODE" = "204" ] && c=1 || c=0
check "$c" "联网验证 generate_204 返回 204" "http_code=${CODE:-000}"

echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = "0" ]
