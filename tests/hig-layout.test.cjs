#!/usr/bin/env node
/* Apple HIG Layout / Accessibility 落地守卫：高对比度、降透明度、深色窗口底色、body 无重复声明 */
const fs = require('node:fs')
const path = require('node:path')
const base = path.resolve(__dirname, '..')
const css = fs.readFileSync(path.join(base, 'src/renderer/src/style.css'), 'utf-8')
const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
let pass = 0, fail = 0
const failures = []
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; failures.push(n + ': ' + e.message); console.log('  FAIL ' + n + ' -> ' + e.message) } }
function bodyBlock() {
  const m = css.match(/(?:^|\n)body \{([^}]*)\}/)
  return m ? m[1] : ''
}
test('高对比度：浅色/深色 prefers-contrast: more 均补齐增强 token', () => {
  const light = css.slice(css.indexOf('@media (prefers-contrast: more)'), css.indexOf('@media (prefers-color-scheme: dark) and (prefers-contrast: more)'))
  const dark = css.slice(css.indexOf('@media (prefers-color-scheme: dark) and (prefers-contrast: more)'))
  for (const tok of ['--secondary', '--tertiary', '--sep', '--inner-border', '--lg-line', '--lg-line-outer', '--neu-line']) {
    ok(light.includes(tok), '浅色高对比缺少 ' + tok)
    ok(dark.includes(tok), '深色高对比缺少 ' + tok)
  }
})
test('降透明度：关闭 backdrop-filter 并改用不透明表面', () => {
  ok(css.includes('@media (prefers-reduced-transparency: reduce)'), '缺少 prefers-reduced-transparency 媒体查询')
  const block = css.slice(css.indexOf('@media (prefers-reduced-transparency: reduce)'))
  ok(block.includes('backdrop-filter: none !important'), '未关闭 backdrop-filter')
  ok(block.includes('background: var(--card) !important'), '未替换不透明表面')
})
test('深色窗口底色跟随 nativeTheme，避免启动/缩放白闪', () => {
  ok(idx.includes("nativeTheme.shouldUseDarkColors ? '#1C1C1E' : '#F7F7F8'"), '缺少深浅窗口底色')
  ok(idx.includes("nativeTheme.on('updated'"), '未监听系统外观切换')
  ok(idx.includes('backgroundColor: windowBgColor()'), 'BrowserWindow 未使用动态底色')
  ok(!idx.includes("backgroundColor: '#F7F7F8'"), '仍残留固定浅色窗口底色')
})
test('body 不再重复声明 font-family / letter-spacing / background', () => {
  const b = bodyBlock()
  ok(b.trim().length > 0, '找不到 body 规则')
  for (const decl of ['font-family', 'letter-spacing', 'background']) {
    const n = (b.match(new RegExp('(^|\\n)\\s*' + decl + '\\s*:', 'g')) || []).length
    ok(n === 1, decl + ' 在 body 中出现 ' + n + ' 次（应为 1）')
  }
})
test('Reduce Motion 与安全区/缩放菜单仍在（不回退）', () => {
  ok(css.includes('@media (prefers-reduced-motion: reduce)'), '缺少 Reduce Motion')
  ok(css.includes('env(safe-area-inset-bottom'), '缺少底部安全区')
  const menu = fs.readFileSync(path.join(base, 'src/main/app-menu.ts'), 'utf-8')
  ok(menu.includes('zoomIn') && menu.includes('zoomOut') && menu.includes('resetZoom'), '原生缩放菜单缺失')
})
console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log(failures.join('\n')); process.exit(1) }
