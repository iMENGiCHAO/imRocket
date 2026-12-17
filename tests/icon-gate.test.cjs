/* 图标门禁：所有 <Icon name="x"> 引用的图标必须在 Icon.vue 里存在 */
const fs = require('node:fs')
const path = require('node:path')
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
if (!fail) console.log('PASS 全部图标引用都有定义')
process.exit(fail ? 1 : 0)
