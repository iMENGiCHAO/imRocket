#!/bin/bash
# 在 JVM 上验证 Android 证书指纹固定逻辑（无需模拟器或设备）
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d "$HERE/build/pin-test.XXXXXX" 2>/dev/null || mktemp -d /tmp/imr-pin-test.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$TMP/key.pem" -out "$TMP/cert.pem" -days 2 -subj "/CN=iMrocket Pin Test" >/dev/null 2>&1
javac -encoding UTF-8 -d "$TMP/classes" \
  "$HERE/app/src/main/java/com/imengichao/imrocketlink/PinTrust.java" \
  "$HERE/test/PinTrustTest.java"
java -cp "$TMP/classes" PinTrustTest "$TMP/cert.pem"
