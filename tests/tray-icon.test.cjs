/* 状态栏托盘 LOGO：通网=整个 LOGO 变红；未通=正常 LOGO 原色
 * 运行: node tests/tray-icon.test.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function eq(a, b, m) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; failures.push(n + ': ' + e.message); console.log('  FAIL ' + n + ' -> ' + e.message) } }
const req = createRequire(path.join(base, 'package.json'))
const tsNode = req('typescript')

function loadTs(rel, mods) {
  let src = fs.readFileSync(path.join(base, rel), 'utf-8')
  for (const [from, to] of Object.entries(mods || {})) src = src.split(from).join(to)
  const out = tsNode.transpileModule(src, { compilerOptions: { module: tsNode.ModuleKind.CommonJS, target: tsNode.ScriptTarget.ES2020, esModuleInterop: true } }).outputText
  const m = { exports: {} }
  new Function('require', 'module', 'exports', out)((id) => {
    if (id === 'node:zlib') return zlib
    return req(id)
  }, m, m.exports)
  return m.exports
}

/** 真解码 PNG（RGBA 8bit，支持 filter 0-4），返回 { w, h, px(x,y)->[r,g,b,a] } */
function decodePng(buf) {
  ok(buf.slice(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), 'PNG 签名')
  let off = 8, w = 0, h = 0, colorType = 0
  const idats = []
  while (off < buf.length) {
    const len = buf.readUInt32BE(off)
    const type = buf.slice(off + 4, off + 8).toString('ascii')
    const data = buf.slice(off + 8, off + 8 + len)
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); colorType = data[9] }
    if (type === 'IDAT') idats.push(data)
    off += 12 + len
  }
  eq(colorType, 6, 'RGBA 色型')
  ok(w === 32 && h === 32, '32x32 尺寸, got ' + w + 'x' + h)
  const raw = zlib.inflateSync(Buffer.concat(idats))
  const bpp = 4, stride = w * bpp
  const img = Buffer.alloc(h * stride)
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)]
    const row = raw.slice(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? img[y * stride + x - bpp] : 0
      const b = y > 0 ? img[(y - 1) * stride + x] : 0
      const c = (x >= bpp && y > 0) ? img[(y - 1) * stride + x - bpp] : 0
      let v = row[x]
      if (ft === 1) v = (v + a) & 255
      else if (ft === 2) v = (v + b) & 255
      else if (ft === 3) v = (v + ((a + b) >> 1)) & 255
      else if (ft === 4) { const p = a + b - c; const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255 }
      img[y * stride + x] = v
    }
  }
  return { w, h, px: (x, y) => { const o = y * stride + x * 4; return [img[o], img[o + 1], img[o + 2], img[o + 3]] } }
}

const icon = loadTs('src/main/tray-icon.ts')
const traySrc = fs.readFileSync(path.join(base, 'src/main/tray.ts'), 'utf-8')
const idxSrc = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')

function stats(img) {
  let n = 0, r = 0, g = 0, b = 0, white = 0, orange = 0, blue = 0, redPx = 0
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    const [pr, pg, pb, pa] = img.px(x, y)
    if (pa < 128) continue
    n++; r += pr; g += pg; b += pb
    if (pr > 220 && pg > 220 && pb > 220) white++
    if (pr > 200 && pg > 90 && pg < 190 && pb < 90) orange++
    if (pr > 150 && pg < 110 && pb < 110) redPx++
    if (pb > 170 && pb > pr + 60) blue++
  }
  return { n, r: r / n, g: g / n, b: b / n, white, orange, blue, redPx }
}

test('通网状态图标：32x32 RGBA 真 PNG，透明圆角', () => {
  const img = decodePng(icon.trayIconPng('connected', 32))
  eq(img.px(0, 0)[3], 0, '左上角透明')
  eq(img.px(31, 31)[3], 0, '右下角透明')
  ok(img.px(16, 16)[3] > 200, '中心不透明')
})

test('通网状态：LOGO 图样转红（红底 + 白色火箭轮廓清晰，不是纯红色块）', () => {
  const s = stats(decodePng(icon.trayIconPng('connected', 32)))
  ok(s.n > 500, '不透明像素数 ' + s.n)
  ok(s.r > 220, '平均红 >220, got ' + s.r.toFixed(1))
  ok(s.r > s.g + 80 && s.r > s.b + 80, '红色主导 avg=' + [s.r, s.g, s.b].map(v => v.toFixed(0)).join(','))
  ok(s.blue < 10, '无蓝色残留, got ' + s.blue)
  ok(s.redPx > 600, '红色像素 ' + s.redPx)
  ok(s.white > 80, '白色火箭图样像素 ' + s.white + '（必须保留 LOGO 图样）')
  ok(s.orange < 5, '橙色尾焰已转红, got ' + s.orange)
})

test('未通状态：保持 LOGO 原色（蓝色背景 + 白色火箭 + 橙色尾焰）', () => {
  const s = stats(decodePng(icon.trayIconPng('disconnected', 32)))
  ok(s.n > 500, '不透明像素数 ' + s.n)
  ok(s.blue > 200, '蓝色像素 ' + s.blue)
  ok(s.white > 20, '白色火箭像素 ' + s.white)
  ok(s.orange > 5, '橙色尾焰像素 ' + s.orange)
  ok(s.b > s.r + 80, '蓝通道主导 avg=' + [s.r, s.g, s.b].map(v => v.toFixed(0)).join(','))
})

test('两种状态图标不同且 TRAY_COLORS 语义为红/原色蓝', () => {
  ok(!icon.trayIconPng('connected').equals(icon.trayIconPng('disconnected')), '两态字节不同')
  eq(icon.TRAY_COLORS.connected, [255, 59, 48], 'connected 红')
  eq(icon.TRAY_COLORS.disconnected, [10, 132, 255], 'disconnected 原色蓝')
})

test('托盘状态判定：内核运行且有节点=connected(红)，否则 disconnected(原色)', () => {
  ok(traySrc.includes("trayState.running && trayState.hasNode ? 'connected' : 'disconnected'"), 'currentTrayStatus 判定')
  ok(!traySrc.includes("return 'tun'"), '不再用 TUN 蓝色覆盖 LOGO 状态')
  ok(traySrc.includes('tray.setImage(trayIcon(st))'), '切换状态时设置整图')
  ok(idxSrc.includes('void syncTrayState()'), '连接/断开后立即同步托盘状态')
  ok(idxSrc.includes("setInterval(() => { void syncTrayState() }, 8000)"), '8s 轮询兜底')
})

console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log(failures.join('\n')); process.exit(1) }
