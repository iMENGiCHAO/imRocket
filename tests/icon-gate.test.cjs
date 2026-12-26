/* 图标门禁：所有 <Icon name="x"> 引用的图标必须在 Icon.vue 里存在 */
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const base = path.resolve(__dirname, '..')

const iconFile = path.join(base, 'src/renderer/src/components/Icon.vue')
const iconSrc = fs.readFileSync(iconFile, 'utf-8')
const defined = new Set([...iconSrc.matchAll(/name === '([^']+)'/g)].map(m => m[1]))

let used = 0, fail = 0
const missing = []
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p)
    else if (e.name.endsWith('.vue')) {
      const c = fs.readFileSync(p, 'utf-8')
      for (const m of c.matchAll(/<Icon[^>]*name="([a-z0-9-]+)"/g)) {
        used++
        if (!defined.has(m[1])) missing.push(path.relative(base, p) + ' -> ' + m[1])
      }
    }
  }
}
walk(path.join(base, 'src/renderer/src'))

console.log('图标定义 ' + defined.size + ' 个，引用 ' + used + ' 处')
if (missing.length) {
  console.log('\n缺失图标（会导致空白按钮）：')
  const uniq = Array.from(new Set(missing))
  uniq.forEach(m => console.log(' - ' + m))
  fail = missing.length
}

/* 应用图标资源门禁：build/icon.png 与界面 logo.png 必须是带透明圆角的 RGBA，
 * 四角 alpha=0（不得残留白色方块），主体中心不透明。 */
function decodePngRgba(buf) {
  if (!buf.slice(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('PNG 签名无效')
  let off = 8, w = 0, h = 0, colorType = 0, bitDepth = 0
  const idats = []
  while (off < buf.length) {
    const len = buf.readUInt32BE(off)
    const type = buf.slice(off + 4, off + 8).toString('ascii')
    const data = buf.slice(off + 8, off + 8 + len)
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9] }
    if (type === 'IDAT') idats.push(data)
    off += 12 + len
  }
  if (bitDepth !== 8 || colorType !== 6) throw new Error('必须为 8bit RGBA，实际 bitDepth=' + bitDepth + ' colorType=' + colorType)
  const raw = zlib.inflateSync(Buffer.concat(idats))
  const bpp = 4, stride = w * bpp, img = Buffer.alloc(h * stride)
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
  return { w, h, alpha: (x, y) => img[(y * w + x) * 4 + 3] }
}
function checkTransparentIcon(rel, expectSize) {
  const img = decodePngRgba(fs.readFileSync(path.join(base, rel)))
  if (img.w !== expectSize || img.h !== expectSize) throw new Error(rel + ' 尺寸应为 ' + expectSize + '，实际 ' + img.w + 'x' + img.h)
  for (const [x, y] of [[0, 0], [img.w - 1, 0], [0, img.h - 1], [img.w - 1, img.h - 1]]) {
    if (img.alpha(x, y) !== 0) throw new Error(rel + ' 四角必须透明，(' + x + ',' + y + ') alpha=' + img.alpha(x, y))
  }
  if (img.alpha(img.w >> 1, img.h >> 1) !== 255) throw new Error(rel + ' 中心必须不透明')
}
for (const [rel, size] of [['build/icon.png', 1024], ['src/renderer/src/assets/logo.png', 256]]) {
  try { checkTransparentIcon(rel, size); console.log('  PASS 透明圆角图标 ' + rel + ' (' + size + 'x' + size + ')') }
  catch (e) { console.log('  FAIL ' + rel + ' -> ' + e.message); fail++ }
}
if (!fail) console.log('PASS 全部图标引用都有定义，应用图标四角透明')
else process.exit(1)
