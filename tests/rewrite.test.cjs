/* URL/头部/正文重写 + 本地映射 引擎测试 */
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function test(name, fn) { try { fn(); pass++; console.log('  PASS ' + name) } catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) } }
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')
function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const rw = loadBundle('src/main/rewrite.ts')

console.log('\n== A. URL 重写 ==')
test('302 命中返回 redirect', () => {
  const r = rw.applyUrlRewrite([{ id: '1', type: '302', pattern: 'example\\.com', replacement: 'https://x.com' }], 'https://example.com/a')
  ok(r && r.kind === 'redirect' && r.value === 'https://x.com', '应返回 redirect')
})
test('REJECT 命中返回 reject', () => {
  const r = rw.applyUrlRewrite([{ id: '1', type: 'REJECT', pattern: 'ads\\.', replacement: '' }], 'https://ads.x.com/a')
  ok(r && r.kind === 'reject', '应返回 reject')
})
test('未命中返回 null', () => {
  ok(rw.applyUrlRewrite([{ id: '1', type: '302', pattern: 'nomatch', replacement: 'x' }], 'https://a.com') === null)
})

console.log('\n== B. 头部重写 ==')
test('header-add 添加头', () => {
  const h = rw.applyHeaderRewrite([{ id: '1', direction: 'http-request', action: 'header-add', name: 'X-Test', value: 'v1', pattern: '' }], 'http-request', { host: 'a.com' }, 'https://a.com/')
  ok(h['x-test'] === 'v1' || h['X-Test'] === 'v1', '应添加 X-Test')
})
test('header-del 删除头', () => {
  const h = rw.applyHeaderRewrite([{ id: '1', direction: 'http-request', action: 'header-del', name: 'user-agent', value: '', pattern: '' }], 'http-request', { 'user-agent': 'curl' }, 'https://a.com/')
  ok(h['user-agent'] === undefined, '应删除 user-agent')
})
test('header-replace-regex 正则替换', () => {
  const h = rw.applyHeaderRewrite([{ id: '1', direction: 'http-response', action: 'header-replace-regex', name: 'server', value: 'cloudflare', replace: 'CF', pattern: '' }], 'http-response', { server: 'cloudflare' }, 'https://a.com/')
  ok(h.server === 'CF', '应替换为 CF')
})
test('direction 不匹配不生效', () => {
  const h = rw.applyHeaderRewrite([{ id: '1', direction: 'http-request', action: 'header-add', name: 'X-A', value: 'v', pattern: '' }], 'http-response', { host: 'a' }, 'https://a.com/')
  ok(!h['x-a'], '响应方向不应应用请求头规则')
})

console.log('\n== C. 正文重写 ==')
test('字符串替换', () => {
  const out = rw.applyBodyRewrite([{ id: '1', direction: 'http-response', pattern: '', search: 'hello', replace: 'HI', isRegex: false }], 'http-response', 'hello world', 'https://a.com')
  ok(out === 'HI world')
})
test('正则替换', () => {
  const out = rw.applyBodyRewrite([{ id: '1', direction: 'http-response', pattern: '', search: '\\d+', replace: 'N', isRegex: true }], 'http-response', 'a1b22', 'https://a.com')
  ok(out === 'aNbN')
})

console.log('\n== D. 本地映射 ==')
test('text 映射返回文本', () => {
  const m = rw.applyMapLocal([{ id: '1', pattern: 'a\\.com', type: 'text', data: 'LOCAL' }], 'https://a.com/x')
  ok(m && m.body.toString() === 'LOCAL')
})
test('tiny-gif 返回 1px GIF', () => {
  const m = rw.applyMapLocal([{ id: '1', pattern: 'a\\.com', type: 'tiny-gif', data: '' }], 'https://a.com/x')
  ok(m && m.contentType === 'image/gif' && m.body.length > 10)
})
test('base64 解码', () => {
  const m = rw.applyMapLocal([{ id: '1', pattern: 'a\\.com', type: 'base64', data: Buffer.from('B64').toString('base64') }], 'https://a.com/x')
  ok(m && m.body.toString() === 'B64')
})


console.log('\n== D2. 模块 Surge 文本行解析 + 本地文件映射 ==')
test('Map Local file 读取真实文件并推断 Content-Type', () => {
  const fs2 = require('node:fs'); const os2 = require('node:os')
  const d = fs2.mkdtempSync(path.join(os2.tmpdir(), 'xhj-ml-'))
  const f = path.join(d, 'data.json')
  fs2.writeFileSync(f, '{"ok":true}')
  const m = rw.applyMapLocal([{ id: '1', pattern: 'a\\.com', type: 'file', data: f }], 'https://a.com/x')
  ok(m && m.body.toString() === '{"ok":true}', '应读取文件内容')
  ok(/application\/json/.test(m.contentType), '应推断 JSON contentType, got ' + (m && m.contentType))
  fs2.rmSync(d, { recursive: true, force: true })
})
test('Map Local file 文件不存在返回 null', () => {
  const m = rw.applyMapLocal([{ id: '1', pattern: 'a\\.com', type: 'file', data: '/nonexistent/xhj-xyz.json' }], 'https://a.com/x')
  ok(m === null, '不存在文件应返回 null')
})
test('parseSurgeHeaderRewriteLine 支持显式方向 / header-del / replace-regex', () => {
  const a = rw.parseSurgeHeaderRewriteLine('httpbin.org http-response header-add X-Resp 1', 'h1')
  ok(a.length === 1 && a[0].direction === 'http-response' && a[0].name === 'X-Resp' && a[0].value === '1')
  const b = rw.parseSurgeHeaderRewriteLine('httpbin.org http-request header-del User-Agent', 'h2')
  ok(b.length === 1 && b[0].action === 'header-del' && b[0].name === 'User-Agent')
  const c = rw.parseSurgeHeaderRewriteLine('httpbin.org http-response header-replace-regex Server cloudflare CF', 'h3')
  ok(c.length === 1 && c[0].value === 'cloudflare' && c[0].replace === 'CF', 'replace-regex 解析错误: ' + JSON.stringify(c))
})
test('parseSurgeUrlRewriteLine 兼容旧逗号格式与空格格式', () => {
  const a = rw.parseSurgeUrlRewriteLine('^https?://a\\.com/ 302 https://b.com/', 'u1')
  ok(a && a.type === '302' && a.replacement === 'https://b.com/')
  const b = rw.parseSurgeUrlRewriteLine('^https?://c\\.com/,https://d.com/,307', 'u2')
  ok(b && b.type === '307' && b.replacement === 'https://d.com/', JSON.stringify(b))
})
console.log('\n== E. 接线门禁 ==')
test('mitm 引入重写引擎并调用', () => {
  const c = fs.readFileSync(path.join(base, 'src/main/mitm.ts'), 'utf-8')
  ok(c.includes('applyUrlRewrite'), '缺 URL 重写调用')
  ok(c.includes('applyHeaderRewrite'), '缺头部重写调用')
  ok(c.includes('applyBodyRewrite'), '缺正文重写调用')
  ok(c.includes('applyMapLocal'), '缺本地映射调用')
})
test('rewrite IPC + preload + env 存在', () => {
  const m = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(m.includes("ipcMain.handle('rewrite:get'") && m.includes("ipcMain.handle('rewrite:set'"), '缺 rewrite IPC')
  const p = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8')
  ok(p.includes('rewriteGet') && p.includes('rewriteSet'), 'preload 缺 rewrite')
  const e = fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8')
  ok(e.includes('rewriteGet'), 'env.d.ts 缺 rewriteGet')
})
test('RewriteView 已接路由', () => {
  const a = fs.readFileSync(path.join(base, 'src/renderer/src/App.vue'), 'utf-8')
  ok(a.includes('RewriteView'), 'App.vue 未接 RewriteView')
  const d = fs.readFileSync(path.join(base, 'src/renderer/src/views/DataView.vue'), 'utf-8')
  ok(d.includes("go('rewrite')"), 'DataView 缺重写入口')
})

test('重写配置归一化：settings.rewrites 为数组/残缺对象时不崩（回归：重写页空白）', () => {
  const m = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(m.includes('function normalizeRewrites'), 'index.ts 缺 normalizeRewrites')
  ok(m.includes('normalizeRewrites(loadSettings().rewrites)'), 'rewrite:get 未归一化')
  ok(m.includes('const base = normalizeRewrites(settings.rewrites)'), 'buildEffectiveRewrites 未归一化')
  const st = fs.readFileSync(path.join(base, 'src/main/store.ts'), 'utf-8')
  ok(st.includes('Array.isArray(rw?.urlRewrites)') && st.includes('Array.isArray(rw?.mapLocals)'), 'store.loadSettings 未归一化 rewrites')
  const v = fs.readFileSync(path.join(base, 'src/renderer/src/views/RewriteView.vue'), 'utf-8')
  ok(v.includes('Array.isArray(d?.urlRewrites)'), 'RewriteView 未防御性归一化')
  ok(!v.includes('cfg.value = await window.api.rewriteGet()'), 'RewriteView 仍直接赋值')
})
test('输入框/弹层盒模型：width:100% 不溢出（回归：textarea 与弹层按钮被右边缘裁切）', () => {
  const css = fs.readFileSync(path.join(base, 'src/renderer/src/style.css'), 'utf-8')
  const block = css.slice(css.indexOf('盒模型修正'))
  ok(block.length > 0, '缺盒模型修正段')
  ok(block.includes('.sr-sheet,') && block.includes('.field-box,') && /box-sizing:\s*border-box/.test(block), '缺 .sr-sheet/.field-box box-sizing')
  ok(block.includes('textarea.field') && block.includes('max-width: 100%'), '缺 textarea.field 宽度修正')
})

console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
process.exit(0)
