#!/bin/bash
# 假的 networksetup：状态文件每行 svc|proto|enabled(0/1)|server|port
# 全程纯 bash（不 fork cut/awk）：外置卷 + 高负载下也能快速跑完门禁
STATE="$FAKE_STATE"
LOG="$FAKE_LOG"
echo "$@" >> "$LOG"
if [ "$1" = "-listallnetworkservices" ]; then
  echo "An asterisk (*) denotes that a network service is disabled."
  seen=""
  while IFS='|' read -r svc _rest; do
    [ -z "$svc" ] && continue
    case "|$seen|" in *"|$svc|"*) ;; *) seen="${seen:+$seen|}$svc"; echo "$svc" ;; esac
  done < "$STATE"
  exit 0
fi
PROTO=""
case "$1" in
  -getwebproxy|-setwebproxy|-setwebproxystate) PROTO=http ;;
  -getsecurewebproxy|-setsecurewebproxy|-setsecurewebproxystate) PROTO=https ;;
  -getsocksfirewallproxy|-setsocksfirewallproxy|-setsocksfirewallproxystate) PROTO=socks ;;
esac
SVC="$2"
LINE=""
while IFS= read -r l; do
  case "$l" in "$SVC|$PROTO|"*) LINE="$l"; break ;; esac
done < "$STATE"
if [ -z "$LINE" ]; then exit 1; fi
IFS='|' read -r _ _ EN SRV PORT <<< "$LINE"
case "$1" in
  -getwebproxy|-getsecurewebproxy|-getsocksfirewallproxy)
    if [ "$EN" = "1" ]; then echo "Enabled: Yes"; else echo "Enabled: No"; fi
    echo "Server: $SRV"
    echo "Port: $PORT"
    exit 0 ;;
  -setwebproxy|-setsecurewebproxy|-setsocksfirewallproxy)
    NEW="$SVC|$PROTO|1|$3|$4" ;;
  -setwebproxystate|-setsecurewebproxystate|-setsocksfirewallproxystate)
    NEW="$SVC|$PROTO|0|$SRV|$PORT" ;;
  *) exit 0 ;;
esac
# 同一服务的三种协议可能并发下发：用目录锁串行化读改写，避免互相覆盖丢更新
LOCK="$STATE.lock"
while ! mkdir "$LOCK" 2>/dev/null; do sleep 0.01; done
OUT=""
while IFS= read -r l; do
  case "$l" in "$SVC|$PROTO|"*) OUT="${OUT}${NEW}"$'\n' ;; *) OUT="${OUT}${l}"$'\n' ;; esac
done < "$STATE"
printf '%s' "$OUT" > "$STATE.tmp.$$"
mv "$STATE.tmp.$$" "$STATE"
rmdir "$LOCK" 2>/dev/null
exit 0
