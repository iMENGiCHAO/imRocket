#!/bin/bash
# 构建 iMrocket Link Android APK（仅依赖 JDK 17+ 与 Android SDK platform 35 / build-tools 35.0.0）
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/sdk}}"
ANDROID_JAR="$SDK/platforms/android-35/android.jar"
BT="$SDK/build-tools/35.0.0"
BUILD="$HERE/build"
DIST="$HERE/dist"

for f in "$ANDROID_JAR" "$BT/aapt2" "$BT/d8" "$BT/zipalign" "$BT/apksigner"; do
  if [ ! -e "$f" ]; then
    echo "缺少 Android SDK 文件：$f" >&2
    echo "请安装 platform android-35 与 build-tools 35.0.0，或设置 ANDROID_HOME。" >&2
    exit 1
  fi
done

VERSION_NAME="1.4.1"
VERSION_CODE="10401"

rm -rf "$BUILD"
mkdir -p "$BUILD/assets/www" "$BUILD/classes" "$BUILD/dex" "$BUILD/gen" "$DIST"
cp "$REPO/mobile/shared/www/index.html" "$REPO/mobile/shared/www/styles.css" "$REPO/mobile/shared/www/app.js" "$BUILD/assets/www/"

echo "[1/5] aapt2 compile"
"$BT/aapt2" compile --dir "$HERE/app/src/main/res" -o "$BUILD/res.zip"

echo "[2/5] aapt2 link"
"$BT/aapt2" link \
  -o "$BUILD/base-unsigned.apk" \
  -I "$ANDROID_JAR" \
  --manifest "$HERE/app/src/main/AndroidManifest.xml" \
  -A "$BUILD/assets" \
  --min-sdk-version 26 \
  --target-sdk-version 35 \
  --version-code "$VERSION_CODE" \
  --version-name "$VERSION_NAME" \
  --java "$BUILD/gen" \
  --auto-add-overlay \
  "$BUILD/res.zip"

echo "[3/5] javac"
SOURCES=()
while IFS= read -r -d '' f; do SOURCES+=("$f"); done < <(find "$HERE/app/src/main/java" "$BUILD/gen" -name '*.java' -print0)
javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options \
  -bootclasspath "$ANDROID_JAR" \
  -d "$BUILD/classes" "${SOURCES[@]}"

echo "[4/5] d8 + package"
CLASSES=()
while IFS= read -r -d '' f; do CLASSES+=("$f"); done < <(find "$BUILD/classes" -name '*.class' -print0)
"$BT/d8" --release --lib "$ANDROID_JAR" --min-api 26 --output "$BUILD/dex" "${CLASSES[@]}"
cp "$BUILD/dex/classes.dex" "$BUILD/classes.dex"
(cd "$BUILD" && zip -q base-unsigned.apk classes.dex)
"$BT/zipalign" -f 4 "$BUILD/base-unsigned.apk" "$BUILD/aligned.apk"

echo "[5/5] sign"
KEYSTORE="$HERE/keystore/imrocket-link.p12"
KS_PASS="imrocket-link"
if [ ! -f "$KEYSTORE" ]; then
  mkdir -p "$(dirname "$KEYSTORE")"
  keytool -genkeypair -keystore "$KEYSTORE" -storetype PKCS12 \
    -alias imrocket-link -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$KS_PASS" -keypass "$KS_PASS" \
    -dname "CN=iMrocket Link, OU=iMENGiCHAO, O=iMrocket, L=Wuhan, ST=Hubei, C=CN" >/dev/null 2>&1
fi
OUT="$DIST/iMrocketLink-${VERSION_NAME}-android.apk"
"$BT/apksigner" sign \
  --ks "$KEYSTORE" --ks-key-alias imrocket-link \
  --ks-pass "pass:$KS_PASS" --key-pass "pass:$KS_PASS" \
  --out "$OUT" "$BUILD/aligned.apk"
"$BT/apksigner" verify --verbose --print-certs "$OUT" | sed -n '1,12p'
echo "APK: $OUT"
ls -lh "$OUT"
shasum -a 256 "$OUT"
