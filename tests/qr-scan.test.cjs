/* 扫码导入：jsQR 解码 + 二维码图片读取 IPC + SubsView 接线 */
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function test(name, fn) { try { fn(); pass++; console.log('  PASS ' + name) } catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) } }
const req = createRequire(path.join(base, 'package.json'))
const qrcodeMod = req('qrcode-generator')
const qrcode = qrcodeMod.default || qrcodeMod
const jsqrMod = req('jsqr')
const jsQR = jsqrMod.default || jsqrMod

function qrToImageData(text) {
  const qr = qrcode(0, 'M'); qr.addData(text); qr.make()
  const n = qr.getModuleCount(), quiet = 4, scale = 4
  const size = (n + quiet * 2) * scale
  const data = new Uint8ClampedArray(size * size * 4)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const mx = Math.floor(x / scale) - quiet, my = Math.floor(y / scale) - quiet
    const dark = mx >= 0 && my >= 0 && mx < n && my < n && qr.isDark(my, mx)
    const v = dark ? 0 : 255, i = (y * size + x) * 4
    data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255
  }
  return { data, width: size, height: size }
}

test('jsQR 能从 qrcode-generator 生成的矩阵里解出 ss:// 节点链接', () => {
  const uri = 'ss://YWVzLTI1Ni1nY206cGFzcw@127.0.0.1:8388#QR%20TEST'
  const img = qrToImageData(uri)
  const r = jsQR(img.data, img.width, img.height)
  ok(r && r.data === uri, '解码结果不一致: ' + (r && r.data))
})
test('jsQR 能解出订阅 https 链接', () => {
  const url = 'https://example.com/sub?token=abc123'
  const img = qrToImageData(url)
  const r = jsQR(img.data, img.width, img.height)
  ok(r && r.data === url)
})
test('main 注册 qr:pickImage 并做图片类型/大小校验', () => {
  const m = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(m.includes("ipcMain.handle('qr:pickImage'") && m.includes("data:") && m.includes('base64'), '缺 qr:pickImage 或 dataURL 构造')
  ok(m.includes("extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif']"), '缺图片扩展名过滤')
  ok(m.includes('12 * 1024 * 1024'), '缺图片大小限制')
})
test('preload + env.d.ts 暴露 pickQrImage', () => {
  ok(fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8').includes("ipcRenderer.invoke('qr:pickImage'"), 'preload 未调用 qr:pickImage')
  ok(fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8').includes('pickQrImage'), 'env 缺 pickQrImage 类型')
})
test('SubsView 接线 jsQR 解码 + 节点/订阅识别 + 确认导入', () => {
  const v = fs.readFileSync(path.join(base, 'src/renderer/src/views/SubsView.vue'), 'utf-8')
  ok(v.includes("import jsQR from 'jsqr'") && v.includes('jsQR(data.data, w, h)'), '未接 jsQR 解码')
  ok(v.includes('window.api.pickQrImage('), '未调用 pickQrImage')
  ok(v.includes('NODE_URI_RE.test(text)') && v.includes('扫码节点') && v.includes('扫码订阅'), '缺节点/订阅分类')
  ok(v.includes('window.api.addSub(payload)') && v.includes('二维码图片扫码导入'), '缺确认导入或入口按钮')
})
console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log(failures.join('\n')); process.exit(1) }
