/* 状态栏托盘 LOGO：通网=透明底红色火箭；未通=透明底深色模板火箭（不再用蓝色背景块）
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
  return { n, r: n ? r / n : 0, g: n ? g / n : 0, b: n ? b / n : 0, white, orange, blue, redPx }
}

test('通网状态图标：32x32 RGBA，黑剪影火箭 + 仅下方小火焰为红色（浅色菜单栏）', () => {
  const img = decodePng(icon.trayIconPng('connected', 32))
  eq(img.w, 32, '宽 32'); eq(img.h, 32, '高 32')
  eq(img.px(0, 0)[3], 0, '左上角透明')
  eq(img.px(31, 31)[3], 0, '右下角透明')
  ok(img.px(16, 16)[3] > 200, '中心不透明')
  ok(img.px(16, 16)[0] < 130 && img.px(16, 16)[1] < 130 && img.px(16, 16)[2] < 135, '火箭主体保持中性灰剪影而非整枚染红或纯黑')
  const s = stats(img)
  ok(s.n > 300, '不透明像素数 ' + s.n)
  ok(s.blue === 0, '不再有蓝色背景像素 ' + s.blue)
  ok(s.white === 0, '浅色模式箭体为黑，不含白块')
  ok(s.redPx > 30 && s.redPx < 200, '仅火焰为红色像素 ' + s.redPx)
  let body = 0, flameRed = 0
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const [r, g, b, a] = img.px(x, y); if (a < 128) continue
    if (r > 180 && g < 120 && b < 120) { if (x < 12 && y >= 21) flameRed++; else body++ }
  }
  ok(flameRed > 25, '左下角火焰为红色像素 ' + flameRed)
  eq(body, 0, '火焰之外的箭体不应有红色像素 ' + body)
})

test('通网状态图标（深色菜单栏）：白剪影火箭 + 仅下方小火焰为红色', () => {
  const img = decodePng(icon.trayIconPng('connected', 32, 'dark'))
  ok(img.px(16, 16)[0] > 220 && img.px(16, 16)[1] > 220 && img.px(16, 16)[2] > 220, '深色模式箭体为白色剪影')
  const s = stats(img)
  ok(s.blue === 0, '无蓝色背景 ' + s.blue)
  ok(s.redPx > 30 && s.redPx < 200, '仅火焰为红色像素 ' + s.redPx)
  ok(s.white > 250, '箭体为白色像素 ' + s.white)
  ok(!icon.trayIconPng('connected', 32, 'dark').equals(icon.trayIconPng('connected', 32, 'light')), '明暗两套字节不同')
})

test('未通状态：透明底深色模板火箭', () => {
  const img = decodePng(icon.trayIconPng('disconnected', 32))
  eq(img.px(0, 0)[3], 0, '左上角透明')
  eq(img.px(31, 31)[3], 0, '右下角透明')
  ok(img.px(16, 16)[3] > 200, '中心不透明')
  const s = stats(img)
  ok(s.n > 300, '不透明像素数 ' + s.n)
  ok(s.blue === 0, '无蓝色背景 ' + s.blue)
  ok(s.redPx === 0 && s.white === 0, '深色模板不含红/白')
  ok(s.r < 40 && s.g < 40 && s.b < 40, '模板为深色 avg=' + [s.r, s.g, s.b].map(v => v.toFixed(0)).join(','))
})

test('原生 64px 托盘素材：connected 与 normal 同源，箭体保持剪影，仅左下火焰为红色；另有深色菜单栏白剪影版', () => {
  const cn = decodePng(fs.readFileSync(path.join(base, 'build/tray-connected.png')))
  const cd = decodePng(fs.readFileSync(path.join(base, 'build/tray-connected-dark.png')))
  const nm = decodePng(fs.readFileSync(path.join(base, 'build/tray-normal.png')))
  eq([cn.w, cn.h], [64, 64], '64x64 素材')
  eq([nm.w, nm.h], [64, 64], '64x64 素材')
  eq([cd.w, cd.h], [64, 64], '64x64 深色素材')
  eq(cn.px(0, 0)[3], 0, 'connected 左上透明')
  eq(nm.px(0, 0)[3], 0, 'normal 左上透明')
  let red = 0, blue = 0, opaque = 0, bodyRed = 0
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const a = cn.px(x, y), b = nm.px(x, y), d = cd.px(x, y)
    eq(a[3], b[3], 'alpha 与 normal 一致')
    eq(d[3], b[3], 'dark alpha 与 normal 一致')
    if (b[3] >= 128) {
      ok(b[0] < 40 && b[1] < 40 && b[2] < 40, 'normal 仍为深色剪影')
    }
    if (a[3] < 128) continue
    opaque++
    if (a[0] > 150 && a[1] < 120 && a[2] < 120) { red++; if (!(x < 24 && y >= 44)) bodyRed++ }
    if (a[2] > 170 && a[2] > a[0] + 60) blue++
  }
  ok(opaque > 1200, '不透明像素 ' + opaque)
  ok(red > 80 && red < 450, '仅小火焰为红色像素 ' + red)
  eq(bodyRed, 0, '火焰之外箭体不应染红 ' + bodyRed)
  ok(blue === 0, '无蓝色背景 ' + blue)
  ok(cn.px(32, 32)[0] > 40 && cn.px(32, 32)[0] < 130 && cn.px(32, 32)[1] < 130, '浅色素材火箭主体为柔和灰（非纯黑）')
  ok(cd.px(32, 32)[0] > 220 && cd.px(32, 32)[1] > 220 && cd.px(32, 32)[2] > 220, '深色素材火箭主体为白色')
})

test('两种状态图标不同且 TRAY_COLORS 语义为火焰红/深色模板', () => {
  ok(!icon.trayIconPng('connected').equals(icon.trayIconPng('disconnected')), '两态字节不同')
  eq(icon.TRAY_COLORS.connected, [255, 59, 48], 'connected 火焰红')
  eq(icon.TRAY_COLORS.disconnected, [0, 0, 0], 'disconnected 模板')
})

test('独立红色火焰叠层：透明底仅左下火焰有红色像素，供模板火箭叠加', () => {
  const fl = decodePng(fs.readFileSync(path.join(base, 'build/tray-flame.png')))
  eq([fl.w, fl.h], [64, 64], '64x64 火焰素材')
  eq(fl.px(32, 32)[3], 0, '箭体位置透明')
  let red = 0
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const [r, g, b, a] = fl.px(x, y); if (a < 128) continue
    ok(x < 24 && y >= 44, '火焰区域在左下角')
    ok(r > 180 && g < 120 && b < 120, '火焰像素为红色')
    red++
  }
  ok(red > 100, '火焰像素数 ' + red)
  const ui = fs.readFileSync(path.join(base, 'native/shell/AppUI.swift'), 'utf-8')
  ok(ui.includes('img.isTemplate = true') && ui.includes('tray-flame.png'), '原生状态栏：模板火箭 + 独立红火焰叠层（自动跟随菜单栏灰白）')
  ok(ui.includes('override func hitTest(_ point: NSPoint) -> NSView? { nil }'), '火焰叠层不拦截点击')
  const ms = ui.indexOf('struct MainStatusIcon')
  const iconSlice = ui.slice(ms, ui.indexOf('final class TabSelection', ms))
  ok(iconSlice.length > 100 && iconSlice.includes('BrandIcon.image') && !iconSlice.includes('paperplane'), '主窗口图标统一使用品牌火箭 LOGO，不再使用旧版小飞机')
  ok(!iconSlice.includes('Color.green') && !iconSlice.includes('Color.red'), '主窗口 LOGO 不叠加红/绿状态点，保持与边栏/应用图标一致')
})

test('托盘状态判定与模板渲染：内核运行且有节点=connected(红火焰)，否则 disconnected(模板)', () => {
  ok(traySrc.includes("trayState.running && trayState.hasNode ? 'connected' : 'disconnected'"), 'currentTrayStatus 判定')
  ok(!traySrc.includes("return 'tun'"), '不再用 TUN 蓝色覆盖 LOGO 状态')
  ok(traySrc.includes('tray.setImage(trayIcon(st))'), '切换状态时设置整图')
  ok(traySrc.includes('nativeTheme.shouldUseDarkColors'), '已连接图标按菜单栏明暗选黑/白剪影')
  ok(traySrc.includes("if (process.platform === 'darwin' && status === 'disconnected') img.setTemplateImage(true)"), '未连接使用系统模板渲染（仅 macOS 模板图标，Windows/Linux 保持应用彩色图标）')
})

if (fail) { console.error('\nFAILURES:\n' + failures.join('\n')); process.exit(1) }
console.log(`\nPASS=${pass} FAIL=${fail}`)
