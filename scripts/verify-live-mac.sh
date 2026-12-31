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

MIXED_PORT="$(python3 -c "import json,os; print(json.load(open(os.path.expanduser('~/Library/Application Support/iMrocket/settings.json'))).get('mixedPort',7897))" 2>/dev/null || echo 7897)"
printf '%s' "$MIXED_PORT" | grep -Eq '^[0-9]+$' || MIXED_PORT=7897
STATUS="$(curl -s --max-time 8 --unix-socket "$SOCK" http://localhost/status 2>/dev/null || true)"
if [ -n "$STATUS" ] && printf '%s' "$STATUS" | python3 -c 'import json,sys; d=json.load(sys.stdin); sys.exit(0 if d.get("ok") and d.get("coreRunning") else 1)' 2>/dev/null; then
  check 1 "控制接口响应且内核运行中"
  printf '%s' "$STATUS" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("      version=%s node=%s exitIp=%s sysProxyActive=%s tunEnabled=%s tunActive=%s" % (d.get("version"), d.get("node") or d.get("nodePath"), d.get("exitIp"), d.get("sysProxyActive"), d.get("tunEnabled"), d.get("tunActive")))'
  # 当前稳定版不自动开启 TUN：只要求状态一致（开启时路由必须已生效，不能出现 enabled=true/active=false 的半接管状态）
  printf '%s' "$STATUS" | python3 -c 'import json,sys; d=json.load(sys.stdin); sys.exit(0 if bool(d.get("tunEnabled")) == bool(d.get("tunActive")) else 1)' 2>/dev/null && t=1 || t=0
  check "$t" "TUN 状态一致（enabled 与 active 同步，不强制开启）"
  if scutil --proxy 2>/dev/null | python3 -c 'import re,sys; t=sys.stdin.read(); ok=True
for k in ("HTTP","HTTPS","SOCKS"):
 m=re.search(k+r"Enable\s*:\s*1",t)
 if not m: continue
 h=re.search(k+r"Proxy\s*:\s*(\S+)",t); p=re.search(k+r"Port\s*:\s*(\d+)",t)
 if not h or not p or h.group(1) not in ("127.0.0.1","localhost","::1") or p.group(1)!=sys.argv[1]: ok=False
sys.exit(0 if ok else 1)' "$MIXED_PORT" 2>/dev/null; then sp=1; else sp=0; fi
  check "$sp" "系统代理为未开启或仅指向本应用本地端口" "mixedPort=${MIXED_PORT}"
else
  check 0 "控制接口响应且内核运行中" "无法读取 $SOCK"
fi

PING="$(printf 'PING\n' | nc -U -w 2 "$HELPER_SOCK" 2>/dev/null | head -1 | tr -d '\r' || true)"
case "$PING" in
  OK*PING*3*) check 1 "特权助手响应协议 3" ;;
  *) check 0 "特权助手响应协议 3" "${PING:-无响应}" ;;
esac

# 只做单次请求、显式走本应用本地代理，不依赖系统代理设置，也不修改系统网络
CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 --proxy "http://127.0.0.1:${MIXED_PORT}" https://www.google.com/generate_204 2>/dev/null || true)"
[ "$CODE" = "204" ] && c=1 || c=0
check "$c" "本地代理出口 generate_204 返回 204" "http_code=${CODE:-000} proxy=127.0.0.1:${MIXED_PORT}"

echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = "0" ]
