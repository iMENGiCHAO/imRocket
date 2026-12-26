/* 全局样式与 SFC 样式块结构门禁：防止注释残缺/漏括号导致整段 CSS 失效（开关变细线、样式回到 UA 默认） */
const fs = require('node:fs')
const path = require('node:path')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; failures.push(n + ': ' + e.message); console.log('  FAIL ' + n + ' -> ' + e.message) } }
function scanCss(src, label) {
  let i = 0, n = src.length, depth = 0, inComment = false, inStr = null, line = 1
  const errs = []
  while (i < n) {
    const c = src[i], nxt = i + 1 < n ? src[i + 1] : ''
    if (c === '\n') line++
    if (inComment) {
      if (c === '*' && nxt === '/') { inComment = false; i += 2; continue }
      i++; continue
    }
    if (inStr) {
      if (c === '\\') { i += 2; continue }
      if (c === inStr) inStr = null
      i++; continue
    }
    if (c === '/' && nxt === '*') { inComment = true; i += 2; continue }
    if (c === '*' && nxt === '/') { errs.push(label + ' 第 ' + line + ' 行出现无主的 */'); i += 2; continue }
    if (c === '"' || c === "'") { inStr = c; i++; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth < 0) { errs.push(label + ' 第 ' + line + ' 行多出 }'); depth = 0 } }
    i++
  }
  if (inComment) errs.push(label + ' 存在未闭合的 /* 注释')
  if (depth !== 0) errs.push(label + ' 花括号未配对，剩余 depth=' + depth)
  return errs
}
const css = fs.readFileSync(path.join(base, 'src/renderer/src/style.css'), 'utf-8')
test('全局 style.css 括号与注释严格配对', () => {
  const errs = scanCss(css, 'style.css')
  ok(errs.length === 0, errs.join('；'))
})
test('全局样式禁止普通规则内意外嵌套（避免整段样式失效）', () => {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'(?:\\.|[^'\\])*'/g, "''")
  let depth = 0, segStart = 0, blockSel = '', bad = []
  for (let i = 0; i < stripped.length; i++) {
    const c = stripped[i]
    if (c === '{') {
      const sel = stripped.slice(segStart, i).trim()
      if (depth === 0) blockSel = sel
      else if (depth === 1 && blockSel && !blockSel.startsWith('@')) bad.push((blockSel || '').slice(0, 60) + ' 内出现 ' + sel.slice(0, 60))
      depth++
      segStart = i + 1
    } else if (c === '}') {
      depth--
      segStart = i + 1
      if (depth === 0) blockSel = ''
    }
  }
  ok(bad.length === 0, bad.slice(0, 3).join('；'))
})
test('全局 style.css 必须包含有效的开关与导航栏规则', () => {
  ok(/\.ios-switch\s*\{[^}]*width:\s*51px;\s*height:\s*31px/s.test(css), 'ios-switch 基础规则缺失')
  ok(/\.ios-switch::after\s*\{[^}]*width:\s*27px/s.test(css), 'ios-switch 滑块规则缺失')
  ok(/\.tabbar\s*\{[^}]*border-radius:\s*29px/s.test(css), 'tabbar 规则缺失')
})

// ---- v0.9.4 死代码清理后的回归门禁 ----
test('动态/状态类选择器必须保留（page-*、data-theme、on、active、has-* 等）', () => {
  ok(/\.screen\.page-subs\b/.test(css), 'page-subs 动态类缺失')
  ok(/\.screen\.page-settings\b/.test(css), 'page-settings 动态类缺失')
  ok(/\.screen\.page-config\b/.test(css), 'page-config 动态类缺失')
  ok(/\.screen\.page-data\b/.test(css), 'page-data 动态类缺失')
  ok(/\[data-theme=/.test(css), 'data-theme 主题属性选择器缺失')
  ok(/\.on\b/.test(css), 'on 状态类缺失')
  ok(/\.active\b/.test(css), 'active 状态类缺失')
  ok(/\.has-action\b/.test(css), 'has-* 动态类缺失')
})

test('每个 var(--x) 引用都有对应的 --x 声明（无悬空变量）', () => {
  const declared = new Set([...css.matchAll(/(--[A-Za-z0-9-]+)\s*:/g)].map(m => m[1]))
  const refs = new Set([...css.matchAll(/var\(\s*(--[A-Za-z0-9-]+)/g)].map(m => m[1]))
  const missing = [...refs].filter(v => !declared.has(v))
  ok(missing.length === 0, '悬空变量: ' + missing.join(', '))
})

test('旧版遗留选择器不得残留（conn-head / speed-box / metric-grid / cg-row 等）', () => {
  const legacy = ['conn-head', 'conn-status', 'speed-box', 'speed-row', 'metric-grid',
    'sr-subcard', 'sr-sub-badge', 'sr-top-tools', 'sr-tool', 'start-btn', 'seg-wrap',
    'cg-row', 'cg-list', 'cg-guide', 'cg-section', 'cg-toggle', 'cg-switch',
    'conn-card', 'setting-card', 'profile-card', 'list-card', 'sr-btn', 'sr-iconbtn']
  const hit = legacy.filter(c => new RegExp('\\.' + c + '\\b').test(css))
  ok(hit.length === 0, '残留遗留选择器: ' + hit.join(', '))
})

test('仍被模板使用的组件类不得被误删', () => {
  for (const c of ['cg-iconbtn', 'sr-top-card', 'segmented', 'ios-switch', 'sr-switch', 'ctx-menu', 'sr-sheet']) {
    ok(new RegExp('\\.' + c + '\\b').test(css), '组件类 .' + c + ' 缺失')
  }
})
const dir = path.join(base, 'src/renderer/src')
const vueFiles = []
function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.vue')) vueFiles.push(p) } }
walk(dir)
test('所有 Vue 样式块括号与注释严格配对', () => {
  const errs = []
  for (const f of vueFiles) {
    const src = fs.readFileSync(f, 'utf-8')
    for (const m of src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) errs.push(...scanCss(m[1], path.relative(base, f)))
  }
  ok(errs.length === 0, errs.slice(0, 5).join('；'))
})
console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log(failures.join('\n')); process.exit(1) }
