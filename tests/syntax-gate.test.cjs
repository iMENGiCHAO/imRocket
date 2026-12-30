/* 语法门禁：防止括号/结构错误进入构建
 * 运行: node tests/syntax-gate.test.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')

let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(ts|vue)$/.test(e.name)) out.push(p)
  }
  return out
}

console.log('\n== A. TypeScript 主进程/预加载语法可解析 ==')
const tsFiles = walk(path.join(base, 'src')).filter(f => f.endsWith('.ts'))
for (const f of tsFiles) {
  test('可解析: ' + path.relative(base, f), () => {
    esbuild.buildSync({
      entryPoints: [f], bundle: false, write: false, format: 'cjs', platform: 'node',
      loader: { '.ts': 'ts' }, logLevel: 'silent'
    })
  })
}

console.log('\n== B. Vue SFC 结构完整 ==')
const vueFiles = walk(path.join(base, 'src')).filter(f => f.endsWith('.vue'))
for (const f of vueFiles) {
  test('结构完整: ' + path.relative(base, f), () => {
    const c = fs.readFileSync(f, 'utf-8')
    const hasTemplate = /<template(?:\s[^>]*)?>/.test(c)
    const isRenderFn = c.includes('<script') && /defineComponent\s*\(/.test(c) && /return\s*\(\)\s*=>/.test(c)
    if (!hasTemplate && !c.includes('<script setup') && !isRenderFn) throw new Error('missing template/script')
    // Vue 允许嵌套 <template v-if>，只校验顶层 SFC 块配对；render 函数组件允许无 template
    if (hasTemplate) {
      const topClose = /<\/template>/.test(c)
      if (!topClose) throw new Error('unclosed template block')
    }
    const openS = (c.match(/<script/g) || []).length
    const closeS = (c.match(/<\/script>/g) || []).length
    if (openS !== closeS) throw new Error('script tag mismatch ' + openS + '/' + closeS)
    if (openS > 0 && !c.includes('</script>')) throw new Error('unclosed script')
  })
}

console.log('\n== C. 正则/字符串字面量排除后的括号配平 ==')
for (const f of tsFiles) {
  test('配平: ' + path.relative(base, f), () => {
    const c = fs.readFileSync(f, 'utf-8')
    let round = 0, square = 0, curly = 0
    let mode = 'code', esc = false, cls = ''
    for (let i = 0; i < c.length; i++) {
      const ch = c[i], nx = c[i+1]
      if (mode === 'line') { if (ch === '\n') mode = 'code'; continue }
      if (mode === 'block') { if (ch === '*' && nx === '/') { mode = 'code'; i++ } continue }
      if (mode === 'sq') { if (esc) { esc = false; continue } if (ch === '\\') { esc = true; continue } if (ch === "'") mode = 'code'; continue }
      if (mode === 'dq') { if (esc) { esc = false; continue } if (ch === '\\') { esc = true; continue } if (ch === '"') mode = 'code'; continue }
      if (mode === 'tpl') { if (esc) { esc = false; continue } if (ch === '\\') { esc = true; continue } if (ch === '`') mode = 'code'; continue }
      if (mode === 'regex') { if (esc) { esc = false; continue } if (ch === '\\') { esc = true; continue } if (ch === '[') cls = '['; else if (ch === ']') cls = ''; else if (ch === '/' && !cls) mode = 'code'; continue }
      if (ch === '/' && nx === '/') { mode = 'line'; i++; continue }
      if (ch === '/' && nx === '*') { mode = 'block'; i++; continue }
      if (ch === "'") { mode = 'sq'; continue }
      if (ch === '"') { mode = 'dq'; continue }
      if (ch === '`') { mode = 'tpl'; continue }
      // 正则字面量：前置字符是 ( , = : [ ! & | ? { } ; 或行首 -> 视为除号
      if (ch === '/') {
        let k = i - 1
        while (k >= 0 && /\s/.test(c[k])) k--
        const prev = k >= 0 ? c[k] : ''
        let regexStart = prev === '' || '(,=:[!&|?{};+'.includes(prev)
        if (!regexStart && /[A-Za-z]/.test(prev)) {
          const word = (c.slice(0, k + 1).match(/([A-Za-z_$]+)$/) || [])[1] || ''
          if (['return', 'case', 'throw', 'typeof', 'void', 'delete', 'yield', 'await', 'in', 'of', 'else', 'do'].includes(word)) regexStart = true
        }
        if (regexStart) { mode = 'regex'; cls = ''; continue }
      }
      if (ch === '(') round++
      else if (ch === ')') round--
      else if (ch === '[') square++
      else if (ch === ']') square--
      else if (ch === '{') curly++
      else if (ch === '}') curly--
      if (round < 0 || square < 0 || curly < 0) throw new Error('unbalanced at offset ' + i + ' mode=' + mode)
    }
    if (round !== 0) throw new Error('round mismatch ' + round)
    if (square !== 0) throw new Error('square mismatch ' + square)
    if (curly !== 0) throw new Error('curly mismatch ' + curly)
  })
}
console.log('\n== 真实 Vue SFC 编译（防模板/属性错位） ==')
const vueCompiler = req('@vue/compiler-sfc')
test('所有 .vue 都能被 @vue/compiler-sfc 解析并编译模板', () => {
  const bad = []
  for (const f of vueFiles) {
    const src = fs.readFileSync(f, 'utf-8')
    const { descriptor, errors } = vueCompiler.parse(src, { filename: f })
    if (errors && errors.length) { bad.push(path.relative(base, f) + ': ' + errors[0].message); continue }
    if (descriptor.template) {
      const r = vueCompiler.compileTemplate({
        source: descriptor.template.content,
        filename: f,
        id: 'x'
      })
      if (r.errors && r.errors.length) {
        const e = r.errors[0]
        bad.push(path.relative(base, f) + ': ' + (e.message || String(e)))
      }
    }
  }
  if (bad.length) throw new Error(bad.slice(0, 3).join(' | '))
})

test('所有 .vue 的 <script setup> 都能编译（防脚本语法错误漏进门禁）', () => {
  const bad = []
  for (const f of vueFiles) {
    const src = fs.readFileSync(f, 'utf-8')
    const { descriptor } = vueCompiler.parse(src, { filename: f })
    if (!descriptor.scriptSetup) continue
    try { vueCompiler.compileScript(descriptor, { id: 'x' }) }
    catch (e) { bad.push(path.relative(base, f) + ': ' + String(e.message || e).split('\n')[0]) }
  }
  if (bad.length) throw new Error(bad.slice(0, 3).join(' | '))
})

test('SFC 顶层块之外没有游离代码（写在 <script setup> 外面会被静默丢弃）', () => {
  const bad = []
  for (const f of vueFiles) {
    let rest = fs.readFileSync(f, 'utf-8')
    const { descriptor } = vueCompiler.parse(rest, { filename: f })
    for (const b of [descriptor.template, descriptor.script, descriptor.scriptSetup, ...(descriptor.styles || []), ...(descriptor.customBlocks || [])]) {
      if (b && b.loc && b.loc.source) rest = rest.replace(b.loc.source, '')
    }
    rest = rest.replace(/<\/?(template|script|style)\b[^>]*>/g, '')
    if (rest.trim()) bad.push(path.relative(base, f) + ' 游离文本: ' + rest.trim().slice(0, 50).replace(/\n/g, ' '))
  }
  if (bad.length) throw new Error(bad.slice(0, 3).join(' | '))
})

test('模板里引用的变量都能在 <script setup> 找到（防 _ctx.xxx 运行时报错）', () => {
  const bad = []
  for (const f of vueFiles) {
    const src = fs.readFileSync(f, 'utf-8')
    const { descriptor } = vueCompiler.parse(src, { filename: f })
    if (!descriptor.template || !descriptor.scriptSetup) continue
    const s = vueCompiler.compileScript(descriptor, { id: 'x' })
    const t = vueCompiler.compileTemplate({
      source: descriptor.template.content, filename: f, id: 'x',
      compilerOptions: { bindingMetadata: s.bindings, prefixIdentifiers: true }
    })
    // Vue 模板内置实例属性由编译器生成（<slot> 会编译出 _ctx.$slots），不属于未定义变量
    const BUILTIN = new Set(['$slots', '$attrs', '$emit', '$el', '$refs', '$props'])
    const refs = new Set()
    for (const m of String(t.code || '').matchAll(/_ctx\.([A-Za-z_$][\w$]*)/g)) {
      if (!BUILTIN.has(m[1])) refs.add(m[1])
    }
    if (refs.size) bad.push(path.relative(base, f) + ': ' + [...refs].join(','))
  }
  if (bad.length) throw new Error(bad.slice(0, 4).join(' | '))
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
