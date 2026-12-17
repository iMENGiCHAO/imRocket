#!/bin/bash
# 假的 networksetup：状态文件每行 svc|proto|enabled(0/1)|server|port
STATE="$FAKE_STATE"
LOG="$FAKE_LOG"
echo "$@" >> "$LOG"
if [ "$1" = "-listallnetworkservices" ]; then
  echo "An asterisk (*) denotes that a network service is disabled."
  cut -d"|" -f1 "$STATE" | sort -u
  exit 0
fi
PROTO=""
case "$1" in
  -getwebproxy) PROTO=http ;;
  -getsecurewebproxy) PROTO=https ;;
  -getsocksfirewallproxy) PROTO=socks ;;
  -setwebproxy) PROTO=http ;;
  -setsecurewebproxy) PROTO=https ;;
  -setsocksfirewallproxy) PROTO=socks ;;
  -setwebproxystate) PROTO=http ;;
  -setsecurewebproxystate) PROTO=https ;;
  -setsocksfirewallproxystate) PROTO=socks ;;
esac
SVC="$2"
LINE=$(awk -F"|" -v s="$SVC" -v p="$PROTO" '$1==s && $2==p {print; exit}' "$STATE")
if [ -z "$LINE" ]; then exit 1; fi
EN=$(echo "$LINE" | cut -d"|" -f3)
SRV=$(echo "$LINE" | cut -d"|" -f4)
PORT=$(echo "$LINE" | cut -d"|" -f5)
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
esac
awk -F"|" -v OFS="|" -v k="$SVC|$PROTO" -v v="$NEW" '{ if(($1 "|" $2)==k) print v; else print }' "$STATE" > "$STATE.tmp"
mv "$STATE.tmp" "$STATE"
exit 0