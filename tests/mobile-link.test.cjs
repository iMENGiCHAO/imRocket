#!/usr/bin/env node
'use strict'
// 移动端伴侣（Android / HarmonyOS）基础门禁：共用界面、证书固定逻辑、原生壳安全约束与 APK 结构。
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const root = path.resolve(__dirname, '..')
let passed = 0
let failed = 0
function ok(cond, label) {
  if (cond) { passed++; console.log('PASS  ' + label) }
  else { failed++; console.log('FAIL  ' + label) }
}
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8') }

const html = read('mobile/shared/www/index.html')
const js = read('mobile/shared/www/app.js')
const css = read('mobile/shared/www/styles.css')

ok(html.includes('styles.css') && html.includes('app.js'), '共用界面只引用本地 CSS/JS')
ok(!/https?:\/\//.test(html), '共用界面 HTML 不加载外部资源')
ok(js.includes('certFingerprintMatches') && js.includes('配对链接中的证书与指纹不匹配'), '配对链接校验证书 DER 指纹')
ok(js.includes('base64UrlToPem') && js.includes('pemToBase64Url'), '配对链接携带并解码 cert 信任锚')
ok(js.includes('window.__nativeResponse') && js.includes('window.__incomingPairingLink') && js.includes('window.__handleBack'), '原生桥回调与返回键协议完整')
ok(js.includes("bridge.request(id, method.toUpperCase(), path, JSON.stringify(form || {}), timeout)"), '请求统一走原生桥（不经网页直连）')
const innerHtmlTargets = Array.from(js.matchAll(/innerHTML\s*=\s*([^\n]+)/g)).map(m => m[1].trim())
ok(!/\beval\s*\(/.test(js) && !/new Function\s*\(/.test(js) && innerHtmlTargets.every(v => /^(`|'|"|render[A-Z]\w*\(\))/.test(v)), '共用界面无 eval 与未转义拼接')
ok(/esc\(state\.error\)|esc\(/.test(js) && js.includes('const esc ='), '动态文本统一 HTML 转义')
ok(css.includes('@media (prefers-color-scheme: dark)') && css.includes('env(safe-area-inset-bottom'), '移动端支持深色模式与安全区')
ok(css.includes('.tabbar') && css.includes('backdrop-filter'), '底部悬浮导航样式存在')

// 语法检查
const check = spawnSync(process.execPath, ['--check', path.join(root, 'mobile/shared/www/app.js')], { encoding: 'utf8' })
ok(check.status === 0, 'app.js 语法检查通过')

// Android 原生壳
const manifest = read('android/app/src/main/AndroidManifest.xml')
const activity = read('android/app/src/main/java/com/imengichao/imrocketlink/MainActivity.java')
const pin = read('android/app/src/main/java/com/imengichao/imrocketlink/PinTrust.java')
ok(manifest.includes('android.permission.INTERNET') && !/ACCESS_NETWORK_STATE|READ_EXTERNAL|WRITE_EXTERNAL/.test(manifest), 'Android 只申请 INTERNET 权限')
ok(manifest.includes('android:usesCleartextTraffic="false"') && manifest.includes('android:scheme="imrocketlink"'), 'Android 禁止明文流量并注册配对深链')
ok(activity.includes('setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW)') && activity.includes('setAllowUniversalAccessFromFileURLs(false)'), 'WebView 禁用混合内容与跨文件源访问')
ok(activity.includes('new PinTrust(expectedFp)') && activity.includes('setHostnameVerifier'), 'Android HTTPS 桥使用证书指纹固定')
ok(activity.includes('prefs.getString(KEY_CONFIG') && activity.includes('MODE_PRIVATE'), '配对配置保存在应用私有存储')
ok(pin.includes('constantTimeEquals') && pin.includes('pinMismatch'), 'PinTrust 常量时间比较并拒绝不匹配指纹')

// JVM 单元测试（真实证书）
const javac = spawnSync('bash', ['-c', 'command -v javac && command -v openssl'], { encoding: 'utf8' })
if (javac.status === 0) {
  const pinTest = spawnSync('bash', [path.join(root, 'android/test-pin.sh')], { encoding: 'utf8', timeout: 60000 })
  ok(pinTest.status === 0 && /PINTRUST PASS=8 FAIL=0/.test(pinTest.stdout), 'Android PinTrust JVM 单测 8 项通过')
} else {
  console.log('SKIP  Android PinTrust JVM 单测（缺少 javac/openssl）')
}

// APK 结构（存在时）
const apk = path.join(root, 'android/dist/iMrocketLink-1.4.1-android.apk')
if (fs.existsSync(apk)) {
  const list = spawnSync('unzip', ['-l', apk], { encoding: 'utf8' })
  ok(list.status === 0 && /classes\.dex/.test(list.stdout) && /assets\/www\/app\.js/.test(list.stdout) && /assets\/www\/index\.html/.test(list.stdout) && /assets\/www\/styles\.css/.test(list.stdout), 'APK 包含 dex 与共用界面资源')
  ok(fs.statSync(apk).size > 100000, 'APK 体积与完整性正常')
} else {
  console.log('SKIP  APK 结构检查（未构建 android/dist/*.apk）')
}

// HarmonyOS 工程
const bridge = read('harmonyos/entry/src/main/ets/model/LinkBridge.ets')
const indexEts = read('harmonyos/entry/src/main/ets/pages/Index.ets')
const moduleJson = read('harmonyos/entry/src/main/module.json5')
const mbJson = JSON.parse(read('harmonyos/entry/src/main/module.json5'))
ok(moduleJson.includes('ohos.permission.INTERNET') && mbJson.module.deviceTypes.includes('phone'), 'HarmonyOS 模块配置包含手机与 INTERNET 权限')
ok(indexEts.includes("$rawfile('www/index.html')") && indexEts.includes("name: 'imrocketNative'"), 'HarmonyOS Web 组件加载共用界面并注册原生桥')
ok(bridge.includes('caPath: caPath') && bridge.includes('writeCaFile') && bridge.includes('usingProxy: false'), 'HarmonyOS HTTPS 请求使用 caPath 信任锚且不走系统代理')
ok(bridge.includes("BEGIN CERTIFICATE") && bridge.includes('配对缺少证书信任锚'), 'HarmonyOS 缺少证书时拒绝请求')
ok(read('harmonyos/build-profile.json5').includes('5.0.0(12)'), 'HarmonyOS 工程目标 API 12')
ok(fs.existsSync(path.join(root, 'harmonyos/AppScope/app.json5')) && read('harmonyos/AppScope/app.json5').includes('com.imengichao.imrocketlink'), 'HarmonyOS AppScope 包含包名/版本/图标配置')
const hap = path.join(root, 'harmonyos/dist/iMrocketLink-1.4.1-harmonyos-unsigned.hap')
if (fs.existsSync(hap)) {
  const hl = spawnSync('unzip', ['-l', hap], { encoding: 'utf8' })
  ok(hl.status === 0 && /resources\/rawfile\/www\/app\.js/.test(hl.stdout) && /ets\/modules\.abc/.test(hl.stdout) && /module\.json/.test(hl.stdout), 'HAP 包含编译产物、module.json 与共用界面资源')
  ok(fs.statSync(hap).size > 100000, 'HAP 体积与完整性正常')
} else {
  console.log('SKIP  HAP 结构检查（未构建 harmonyos/dist/*.hap）')
}

// Mac 配对链接携带证书信任锚
const rl = read('native/shell/RemoteLink.swift')
ok(rl.includes('certificateBase64URLFromPEM') && rl.includes('&cert=\\(Self.queryEncode(certB64))'), 'Mac RemoteLink 配对链接附带 cert 信任锚')

console.log(`MOBILE_LINK PASS=${passed} FAIL=${failed}`)
process.exit(failed > 0 ? 1 : 0)
