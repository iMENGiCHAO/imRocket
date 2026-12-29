/* 源码不变量门禁：固化结构性 bug，防止回归
 * 运行: node tests/source-invariants.test.cjs
 */
const fs = require('node:fs')
const path = require('node:path')

const base = path.resolve(__dirname, '..')
const SRC = path.join(base, 'src')

let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(vue|ts)$/.test(e.name)) out.push(p)
  }
  return out
}
const files = walk(SRC)

console.log('\n== A. IPC 契约双向一致 ==')
const pre = fs.readFileSync(path.join(SRC, 'preload/index.ts'), 'utf-8')
const mainIdx = fs.readFileSync(path.join(SRC, 'main/index.ts'), 'utf-8')
const preChans = new Set([...pre.matchAll(/ipcRenderer\.invoke\(\s*'([^']+)'/g)].map(m => m[1]))
const handlers = new Set([...mainIdx.matchAll(/ipcMain\.handle\(\s*'([^']+)'/g)].map(m => m[1]))
test('preload 暴露的通道主进程都有实现', () => {
  const missing = [...preChans].filter(c => !handlers.has(c))
  ok(missing.length === 0, 'missing handlers: ' + missing.join(','))
})
test('主进程实现的通道 preload 都暴露了', () => {
  const orphan = [...handlers].filter(c => !preChans.has(c))
  ok(orphan.length === 0, 'orphan handlers: ' + orphan.join(','))
})
test('渲染层调用的 api 方法都在 preload 声明', () => {
  const declared = new Set([...pre.matchAll(/^\s{2}(\w+):\s*\(/gm)].map(m => m[1]))
  const used = new Set()
  for (const f of files) {
    if (!f.includes(path.join('renderer', 'src'))) continue
    const c = fs.readFileSync(f, 'utf-8')
    for (const m of c.matchAll(/window\.api\.(\w+)/g)) used.add(m[1])
  }
  const undef = [...used].filter(u => !declared.has(u))
  ok(undef.length === 0, 'undefined api: ' + undef.join(','))
})

console.log('\n== B. 无死接口（preload 声明但渲染层从不调用） ==')
test('没有渲染层调不到的 IPC 方法', () => {
  const declared = new Set([...pre.matchAll(/^\s{2}(\w+):\s*\(/gm)].map(m => m[1]))
  const used = new Set()
  for (const f of files) {
    if (!f.includes(path.join('renderer', 'src'))) continue
    const c = fs.readFileSync(f, 'utf-8')
    for (const m of c.matchAll(/window\.api\.(\w+)/g)) used.add(m[1])
  }
  const dead = [...declared].filter(d => !used.has(d))
  ok(dead.length === 0, 'dead api methods: ' + dead.join(','))
})

console.log('\n== C. 托盘刷新必须传 getWin（本轮真实 crash） ==')
test('refreshTrayMenu 所有调用都带 getWin 回调', () => {
  const bad = []
  for (const f of files) {
    const c = fs.readFileSync(f, 'utf-8')
    c.split('\n').forEach((l, i) => {
      if (/refreshTrayMenu\(\s*\)/.test(l)) bad.push(path.relative(base, f) + ':' + (i + 1))
    })
  }
  ok(bad.length === 0, 'missing getWin at: ' + bad.join(','))
})

console.log('\n== D. 渲染层不得出现假反馈文案 ==')
test('没有「开发中/敬请期待/暂不支持」类 toast', () => {
  const bad = []
  const re = /toast\([^)]*(开发中|敬请期待|暂不支持|未实现|待实现|TODO)/
  for (const f of files) {
    if (!f.includes(path.join('renderer', 'src'))) continue
    const c = fs.readFileSync(f, 'utf-8')
    c.split('\n').forEach((l, i) => { if (re.test(l)) bad.push(path.relative(base, f) + ':' + (i + 1)) })
  }
  ok(bad.length === 0, 'fake toast at: ' + bad.join(','))
})
test('没有空 @click 处理器', () => {
  const bad = []
  for (const f of files) {
    if (!f.endsWith('.vue')) continue
    const c = fs.readFileSync(f, 'utf-8')
    c.split('\n').forEach((l, i) => {
      if (/@click(\.stop)?="(\{\}|)"/.test(l)) bad.push(path.relative(base, f) + ':' + (i + 1))
    })
  }
  ok(bad.length === 0, 'empty click at: ' + bad.join(','))
})

console.log('\n== E. 死代码清理 ==')
test('没有 TODO/FIXME 标记残留', () => {
  const bad = []
  for (const f of files) {
    const c = fs.readFileSync(f, 'utf-8')
    c.split('\n').forEach((l, i) => {
      if (/\b(TODO|FIXME)\b/.test(l) && !/^\s*(\/\/|\*)/.test(l)) bad.push(path.relative(base, f) + ':' + (i + 1))
    })
  }
  ok(bad.length === 0, 'TODO at: ' + bad.join(','))
})

console.log('\n== D. preload <-> env.d.ts 三层契约 ==')
const envSrc = fs.readFileSync(path.join(SRC, 'renderer/src/env.d.ts'), 'utf-8')
// env.d.ts 里的 api 接口成员（缩进 2~6 空格）
const envMembers = new Set([...envSrc.matchAll(/^\s{2,6}(\w+):/gm)].map(m => m[1]))
envMembers.delete('api')
// preload 的方法名（2 空格缩进）
const preMethods = new Set([...pre.matchAll(/^\s{2}(\w+):/gm)].map(m => m[1]))
test('preload 每个方法都在 env.d.ts 有声明', () => {
  const miss = [...preMethods].filter(x => !envMembers.has(x))
  ok(miss.length === 0, 'env.d.ts 缺: ' + miss.join(', '))
})
test('env.d.ts 没有死声明（preload 未实现）', () => {
  const dead = [...envMembers].filter(x => !preMethods.has(x))
  ok(dead.length === 0, 'env.d.ts 死声明: ' + dead.join(', '))
})
test('env.d.ts 没有渲染层从未调用的声明', () => {
  const used = new Set()
  for (const f of files) {
    const c = fs.readFileSync(f, 'utf-8')
    for (const m of c.matchAll(/window\.api\.(\w+)/g)) used.add(m[1])
  }
  const dead = [...envMembers].filter(x => !used.has(x))
  ok(dead.length === 0, '声明了但没人用: ' + dead.join(', '))
})
test('渲染层调用的 api 都有声明', () => {
  const used = new Set()
  for (const f of files) {
    const c = fs.readFileSync(f, 'utf-8')
    for (const m of c.matchAll(/window\.api\.(\w+)/g)) used.add(m[1])
  }
  const miss = [...used].filter(x => !envMembers.has(x))
  ok(miss.length === 0, '未声明: ' + miss.join(', '))
})

console.log('\n== E. 页面栈导航一致性 ==')
const stateSrc = fs.readFileSync(path.join(SRC, 'renderer/src/state.ts'), 'utf-8')
test('state.ts 导出 go/back/switchTab', () => {
  ok(/export function go\(/.test(stateSrc), '缺 go')
  ok(/export function back\(/.test(stateSrc), '缺 back')
  ok(/export function switchTab\(/.test(stateSrc), '缺 switchTab')
})
test('二级页返回键用 back() 而非硬编码', () => {
  const bad = []
  for (const f of fs.readdirSync(path.join(SRC, 'renderer/src/views'))) {
    if (!f.endsWith('.vue')) continue
    const c = fs.readFileSync(path.join(SRC, 'renderer/src/views', f), 'utf-8')
    if (/nav-left[^>]*@click="switchTab/.test(c)) bad.push(f)
  }
  ok(bad.length === 0, '硬编码返回: ' + bad.join(', '))
})
test('所有 view 的 S.page 直接赋值已清除', () => {
  const bad = []
  for (const f of fs.readdirSync(path.join(SRC, 'renderer/src/views'))) {
    if (!f.endsWith('.vue')) continue
    const c = fs.readFileSync(path.join(SRC, 'renderer/src/views', f), 'utf-8')
    if (/S\.page\s*=\s*'/.test(c)) bad.push(f)
  }
  ok(bad.length === 0, '直接赋值 S.page: ' + bad.join(', '))
})

console.log('\n== F. Vue API 导入完整性（白屏根因门禁） ==')
const VUE_APIS = ['ref', 'reactive', 'computed', 'watch', 'watchEffect', 'onMounted', 'onBeforeUnmount', 'onUnmounted', 'onActivated', 'onDeactivated', 'nextTick', 'defineProps', 'defineEmits', 'defineExpose', 'shallowRef', 'toRef', 'toRefs']
test('用到的 Vue API 都已导入', () => {
  const bad = []
  for (const f of fs.readdirSync(path.join(SRC, 'renderer/src/views'))) {
    if (!f.endsWith('.vue')) continue
    const p = path.join(SRC, 'renderer/src/views', f)
    const c = fs.readFileSync(p, 'utf-8')
    const script = c.slice(c.indexOf('<script'), c.indexOf('</script>'))
    const imported = new Set()
    for (const m of script.matchAll(/import\s*\{([^}]+)\}\s*from\s*'vue'/g)) {
      for (const n of m[1].split(',')) imported.add(n.trim().split(/\s+as\s+/).pop().trim())
    }
    for (const api of VUE_APIS) {
      // 只在 script 主体里裸调用才算用到（排除 import 行、字符串、属性名）
      const body = script.replace(/import\s*\{[^}]+\}\s*from\s*'vue'/g, '')
      const re = new RegExp('(?<![.\\w])' + api + '\\s*\\(')
      if (re.test(body) && !imported.has(api)) bad.push(f + ' 缺 ' + api)
    }
  }
  ok(bad.length === 0, bad.join(' | '))
})
test('所有 view 的 script 标签成对', () => {
  const bad = []
  for (const f of fs.readdirSync(path.join(SRC, 'renderer/src/views'))) {
    if (!f.endsWith('.vue')) continue
    const c = fs.readFileSync(path.join(SRC, 'renderer/src/views', f), 'utf-8')
    if ((c.match(/<script/g) || []).length !== (c.match(/<\/script>/g) || []).length) bad.push(f)
  }
  ok(bad.length === 0, bad.join(', '))
})

console.log('\n== G. 可访问性与暗色模式 ==')
test('所有 button 都有 aria-label', () => {
  const bad = []
  for (const f of files) {
    const c = fs.readFileSync(f, 'utf-8')
    for (const m of c.matchAll(/<button\b[^>]*>/g)) {
      if (!m[0].includes('aria-label')) bad.push(f.replace(SRC + '/', '') + ' :: ' + m[0].slice(0, 50))
    }
  }
  ok(bad.length === 0, bad.join(' | '))
})
test('定义了 :focus-visible 焦点样式', () => {
  const css = fs.readFileSync(path.join(SRC, 'renderer/src/style.css'), 'utf-8')
  ok(css.includes(':focus-visible'), '缺 focus-visible')
})
test('支持暗色模式（prefers-color-scheme）', () => {
  const css = fs.readFileSync(path.join(SRC, 'renderer/src/style.css'), 'utf-8')
  ok(css.includes('prefers-color-scheme: dark'), '缺暗色模式')
})
test('关键颜色用 CSS 变量（便于暗色切换）', () => {
  const css = fs.readFileSync(path.join(SRC, 'renderer/src/style.css'), 'utf-8')
  ok(css.includes('--bg:') && css.includes('--card:') && css.includes('--label:'), '缺核心变量')
})

console.log('\n== H. 语义化与键盘可达（暴力测试回归门禁） ==')
test('模板区不得出现 window.*（Vue 会解析成 _ctx.window 导致 undefined.api）', () => {
  const bad = []
  for (const f of files) {
    const c = fs.readFileSync(f, 'utf-8')
    const ti = c.indexOf('<template>')
    const te = c.lastIndexOf('</template>')
    if (ti < 0 || te < 0) continue
    const tpl = c.slice(ti, te)
    const hit = tpl.split('\n').find(l => /\bwindow\./.test(l))
    if (hit) bad.push(f.replace(SRC + '/', '') + ' :: ' + hit.trim().slice(0, 60))
  }
  ok(bad.length === 0, bad.join(' | '))
})
test('button 内不得含 div（违反 HTML 内容模型，会导致布局错乱）', () => {
  const bad = []
  for (const f of files) {
    const c = fs.readFileSync(f, 'utf-8')
    const re = /<button\b[^>]*>|<\/button>|<div\b[^>]*>|<\/div>/g
    let m, stack = []
    while ((m = re.exec(c))) {
      if (m[0].startsWith('</')) { stack.pop(); continue }
      const isBtn = /^<button/.test(m[0])
      const isDiv = /^<div/.test(m[0])
      for (const s of stack) {
        if (s.isBtn && (isBtn || isDiv)) { bad.push(f.replace(SRC + '/', '') + ' button 内含 ' + m[0].slice(0, 34)); break }
      }
      stack.push({ isBtn })
    }
  }
  ok(bad.length === 0, bad.slice(0, 4).join(' | '))
})
test('button 内不得嵌套 button', () => {
  const bad = []
  for (const f of files) {
    const c = fs.readFileSync(f, 'utf-8')
    const re = /<button\b[^>]*>|<\/button>/g
    let m, depth = 0
    while ((m = re.exec(c))) {
      if (m[0].startsWith('</')) depth--
      else { if (depth > 0) bad.push(f.replace(SRC + '/', '') + ' :: ' + m[0].slice(0, 40)); depth++ }
    }
  }
  ok(bad.length === 0, bad.join(' | '))
})
test('可点击的非 button 元素必须有 role=button + tabindex', () => {
  const bad = []
  for (const f of files) {
    const c = fs.readFileSync(f, 'utf-8')
    for (const m of c.matchAll(/<(div|span)\b([^>]*@click[^>]*)>/g)) {
      const attrs = m[2]
      if (/role="button"/.test(attrs) && /tabindex="0"/.test(attrs)) continue
      if (/sr-sheet/.test(attrs)) continue
      bad.push(f.replace(SRC + '/', '') + ' :: ' + m[0].slice(0, 60))
    }
  }
  ok(bad.length === 0, bad.slice(0, 4).join(' | '))
})
test('role=button 的元素必须可聚焦（tabindex=0）且有 aria-label', () => {
  const bad = []
  for (const f of files) {
    const c = fs.readFileSync(f, 'utf-8')
    for (const m of c.matchAll(/<div\b([^>]*role="button"[^>]*)>/g)) {
      if (!/tabindex="0"/.test(m[1])) bad.push(f.replace(SRC + '/', '') + ' 缺 tabindex')
      if (!/aria-label=/.test(m[1])) bad.push(f.replace(SRC + '/', '') + ' 缺 aria-label')
    }
  }
  ok(bad.length === 0, bad.slice(0, 4).join(' | '))
})
test('注册了 v-kb 键盘可达指令', () => {
  const m = fs.readFileSync(path.join(SRC, 'renderer/src/main.ts'), 'utf-8')
  ok(m.includes("directive('kb'"), 'main.ts 未注册 v-kb 指令')
})
console.log('\n== I. 管理员授权弹窗回归门禁 ==')
test('stopCoreElevated 必须有 isElevatedRunning 守卫（否则普通重启也弹管理员授权）', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/core.ts'), 'utf-8')
  const seg = c.slice(c.indexOf('export async function stopCoreElevated'))
  const body = seg.slice(0, seg.indexOf('\n}'))
  ok(body.includes('isElevatedRunning()'), 'stopCoreElevated 缺少 isElevatedRunning 守卫')
})
test('订阅更新走热重载 applyConfigHot，不走提权重启', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/index.ts'), 'utf-8')
  for (const h of ['sub:refresh', 'sub:updateAll', 'sub:remove']) {
    const start = c.indexOf("ipcMain.handle('" + h + "'")
    ok(start >= 0, '缺 handler ' + h)
    const end = c.indexOf("ipcMain.handle('", start + 10)
    const seg = c.slice(start, end < 0 ? start + 2000 : end)
    ok(!seg.includes('rebuildAndRestart()'), h + ' 仍在提权重启路径上')
  }
})
test('提供热重载 reloadConfig 且用 mihomo 的 JSON 信封格式', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/core.ts'), 'utf-8')
  ok(c.includes('export async function reloadConfig'), '缺 reloadConfig')
  ok(c.includes('/configs?force=true'), '缺 force=true 热重载端点')
  ok(/reloadConfig[\s\S]{0,1200}JSON\.stringify\(\{ path: configPath\(\) \}\)/.test(c), 'reloadConfig 未用 {path} 信封')
})
test('管理员提权调用会写日志（可实证是否弹过授权窗口）', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/core.ts'), 'utf-8')
  const i = c.indexOf('async function adminRun')
  ok(i >= 0, '缺 adminRun')
  const seg = c.slice(i, i + 500)
  ok(seg.includes('pushLog') && seg.includes('[auth]'), 'adminRun 未记录 [auth] 日志')
})
console.log('\n== J. macOS 窗口控件避让门禁 ==')
test('紧凑窗口红绿灯独立在顶部 28px 拖拽带，导航左侧按钮不再被挤到 70px 之外', () => {
  const css = fs.readFileSync(path.join(SRC, 'renderer/src/style.css'), 'utf-8')
  ok(/\.mac-titlebar\s*\{[^}]*height:\s*28px[^}]*-webkit-app-region:\s*drag/.test(css), '缺独立 28px 顶部拖拽带')
  const m = css.match(/\.navbar \.nav-left\s*\{[^}]*left:\s*(\d+)px;/)
  ok(m && Number(m[1]) >= 10 && Number(m[1]) <= 24, '紧凑模式 nav-left 应靠左对齐 12px 左右')
  ok(/\.phone\s*\{[^}]*padding-top:\s*28px/.test(css), '.phone 未为顶部拖拽带留出 28px')
})
test('除导航栏外无 top:0 的 sticky 元素（避免滚进窗口控件区）', () => {
  const css = fs.readFileSync(path.join(SRC, 'renderer/src/style.css'), 'utf-8')
  const lines = css.split('\n')
  const bad = []
  lines.forEach((l, i) => {
    if (/position:\s*sticky/.test(l) && /top:\s*0/.test(l)) {
      let sel = '?'
      for (let j = i; j >= 0; j--) { if (lines[j].includes('{') && !lines[j].trim().startsWith('@')) { sel = lines[j].split('{')[0].trim(); break } }
      if (!/\.navbar\b/.test(sel)) bad.push(sel + ' (行 ' + (i + 1) + ')')
    }
  })
  ok(bad.length === 0, '存在会滚进标题栏的 sticky 元素: ' + bad.join(', '))
})
console.log('\n== K. 规则导入导出门禁 ==')
test('rules-io 模块导出 parseRuleFile / formatRuleFile', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/rules-io.ts'), 'utf-8')
  ok(c.includes('export function parseRuleFile'), '缺 parseRuleFile')
  ok(c.includes('export function formatRuleFile'), '缺 formatRuleFile')
  ok(c.includes('export function isValidRule'), '缺 isValidRule')
})
test('主进程注册 rules:export / rules:import', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/index.ts'), 'utf-8')
  ok(c.includes("ipcMain.handle('rules:export'"), '缺 rules:export')
  ok(c.includes("ipcMain.handle('rules:import'"), '缺 rules:import')
})
test('preload 暴露 exportRules / importRules', () => {
  const c = fs.readFileSync(path.join(SRC, 'preload/index.ts'), 'utf-8')
  ok(c.includes('exportRules'), '缺 exportRules')
  ok(c.includes('importRules'), '缺 importRules')
})
test('RulesView 有导入导出入口', () => {
  const c = fs.readFileSync(path.join(SRC, 'renderer/src/views/RulesView.vue'), 'utf-8')
  ok(c.includes('doImport') && c.includes('doExport'), '缺 doImport/doExport')
  ok(c.includes('aria-label="导入规则"') && c.includes('aria-label="导出规则"'), '缺 aria-label')
})

console.log('\n== L. 场景模式门禁 ==')
test('store 定义 Scene 模型与内置场景', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/store.ts'), 'utf-8')
  ok(c.includes('export interface Scene'), '缺 Scene 接口')
  ok(c.includes('scenes: Scene[]'), 'Settings 缺 scenes')
  ok(c.includes('currentScene'), 'Settings 缺 currentScene')
  ok(/id:\s*'daily'/.test(c) && /id:\s*'global'/.test(c) && /id:\s*'dev'/.test(c), '内置场景不全')
})
test('buildConfig 规则优先级正确且 MATCH 兜底最后', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/subscription.ts'), 'utf-8')
  ok(c.includes('ruleSetRules'), '缺 ruleSetRules（规则集未生成 RULE-SET 引用规则）')
  ok(c.includes('ruleSetRules'), '缺 ruleSetRules（规则集未生成 RULE-SET 规则）')
  ok(c.includes('RULE-SET,'), '未生成 RULE-SET 引用规则')
  ok(c.includes('nativeUserRules, ...ruleSetRules, ...sceneBody'), '规则优先级错误')
  ok(c.includes('const allUserRules = [...modRules, ...userRules]'), '模块规则未优先于用户规则')
  ok(c.includes('isMatchRule'), '缺 MATCH 摘出逻辑')
})
test('场景切换走热重载而非重启内核', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/index.ts'), 'utf-8')
  const i = c.indexOf("ipcMain.handle('scene:apply'")
  ok(i >= 0, '缺 scene:apply')
  const end = c.indexOf("ipcMain.handle('", i + 10)
  const seg = c.slice(i, end < 0 ? i + 1500 : end)
  ok(seg.includes('applyConfigHot()'), '场景切换未走热重载')
  ok(!seg.includes('rebuildAndRestart()'), '场景切换仍走重启路径')
})
test('RouteView 有场景选择 UI', () => {
  const c = fs.readFileSync(path.join(SRC, 'renderer/src/views/RouteView.vue'), 'utf-8')
  ok(c.includes('applyScene'), '缺 applyScene')
  ok(c.includes('scenes'), '缺场景列表')
})
test('规则导入必须落库并热重载生效（不是只解析）', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/index.ts'), 'utf-8')
  const i = c.indexOf("ipcMain.handle('rules:import'")
  ok(i >= 0, '缺 rules:import')
  const end = c.indexOf("ipcMain.handle('", i + 10)
  const seg = c.slice(i, end < 0 ? i + 1800 : end)
  ok(seg.includes('saveSettings'), '导入未落库')
  ok(seg.includes('applyConfigHot()'), '导入未热重载生效')
  ok(!seg.includes('rebuildAndRestart()'), '导入仍走重启路径')
})
console.log('\n== M. 活动记录门禁 ==')
test('activity 模块存在并导出存储与纯函数', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/activity.ts'), 'utf-8')
  ok(c.includes('export class ActivityStore'), '缺 ActivityStore')
  ok(c.includes('export function getActivityStore'), '缺 getActivityStore')
  ok(c.includes('export function parseLines'), '缺 parseLines')
  ok(c.includes('export function capRecords'), '缺 capRecords')
  ok(c.includes('export function extractHost'), '缺 extractHost')
})
test('主进程注册 activity:get / activity:clear', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/index.ts'), 'utf-8')
  ok(c.includes("ipcMain.handle('activity:get'"), '缺 activity:get')
  ok(c.includes("ipcMain.handle('activity:clear'"), '缺 activity:clear')
})
test('采集链把连接与流量写入活动记录', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/streams.ts'), 'utf-8')
  ok(c.includes('recordVisit'), '未记录域名访问')
  ok(c.includes('recordTraffic'), '未记录流量')
  ok(c.includes('extractHost'), '未提取主机名')
  ok(/60000/.test(c), '流量采样间隔不是 60 秒')
})
test('活动记录能力并入连接页（历史记录分段，不再保留独立活动页）', () => {
  const c = fs.readFileSync(path.join(SRC, 'renderer/src/views/ConnectionsView.vue'), 'utf-8')
  ok(c.includes('getActivity') && c.includes("tab === 'history'"), '连接页应含历史记录分段')
  const a = fs.readFileSync(path.join(SRC, 'renderer/src/App.vue'), 'utf-8')
  ok(!a.includes('ActivityView'), 'App.vue 不应再引入独立活动记录页')
})
test('采集依赖必须真正 import（防 replace 静默失效）', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/streams.ts'), 'utf-8')
  ok(/from '\.\/activity'/.test(c), 'streams.ts 未 import activity —— 采集会 ReferenceError')
  ok(/import \{[^}]*getActivityStore[^}]*\} from '\.\/activity'/.test(c), 'import 未包含 getActivityStore')
  ok(/import \{[^}]*extractHost[^}]*\} from '\.\/activity'/.test(c), 'import 未包含 extractHost')
})
test('采集异常不得静默吞掉（必须落日志可查）', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/streams.ts'), 'utf-8')
  const catches = (c.match(/catch\s*\{[^}]*\}/g) || [])
  ok(catches.length === 0, 'streams.ts 仍有裸 catch {}，异常会被静默吞掉: ' + catches.join(' | '))
  ok(c.includes('console.error'), '采集失败未落日志')
})
console.log('\n== N. 规则集管理门禁 ==')
test('store 定义 RuleProvider 模型', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/store.ts'), 'utf-8')
  ok(c.includes('export interface RuleProvider'), '缺 RuleProvider 接口')
  ok(c.includes('ruleProviders: RuleProvider[]'), 'Settings 缺 ruleProviders')
})
test('buildConfig 注入 rule-providers（已校验缓存用 file，未校验回退 http）', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/subscription.ts'), 'utf-8')
  ok(c.includes("cfg['rule-providers']"), '未注入 rule-providers')
  ok(c.includes("type: 'file'") && c.includes("format: 'yaml'"), '已校验缓存未用 file 类型')
  ok(c.includes("type: 'http'"), '未保留 http 回退类型')
  ok(c.includes("behavior:"), '未设 behavior')
  ok(c.includes("const relPath = './ruleset/' + r.name + '.yaml'"), '未设 ruleset 相对路径')
  ok(c.includes("r.sha256"), 'file 类型前未要求校验摘要')
})
test('规则集增删走热重载，删除可生效', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/index.ts'), 'utf-8')
  ok(c.includes("ipcMain.handle('ruleProviders:add'"), '缺 add')
  ok(c.includes("ipcMain.handle('ruleProviders:remove'"), '缺 remove')
  ok(c.includes("ipcMain.handle('ruleProviders:update'"), '缺 update')
  const seg = c.slice(c.indexOf("ipcMain.handle('ruleProviders:add'"), c.indexOf("ipcMain.handle('activity:get'"))
  ok(seg.includes('applyConfigHot()'), '增删未走热重载')
  ok(!seg.includes('rebuildAndRestart()'), '增删走了重启路径')
})
test('规则集 UI 接入 RulesView', () => {
  const c = fs.readFileSync(path.join(SRC, 'renderer/src/views/RulesView.vue'), 'utf-8')
  ok(c.includes('listRuleProviders'), '缺列表读取')
  ok(c.includes('addRuleProvider'), '缺添加')
  ok(c.includes('removeRuleProvider'), '缺删除')
  ok(c.includes('updateRuleProvider'), '缺更新')
  ok(c.includes('规则集'), '缺规则集 UI')
})
test('MATCH 必须最后兜底（否则吃掉规则集）', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/subscription.ts'), 'utf-8')
  const m = c.match(/cfg\.rules\s*=\s*Array\.from\(new Set\(\[\.\.\.custom,[^\]]*?(finalMatch[^\]]*)\]\)\)/)
  ok(m, '未找到最终 cfg.rules 组装（去重 + MATCH 最后）')
  const tail = m[1]
  ok(/finalMatch/.test(tail), '最终规则链没有 MATCH 兜底')
  ok(!/^RULE-SET/.test(tail.trim()), 'MATCH 之前不该插 RULE-SET')
  ok(c.includes("sceneMatch || explicitMatch || subMatch || 'MATCH,PROXY'"), 'MATCH 兜底来源不正确')
  ok(c.includes("Array.from(new Set([...custom, ...subNative, ...smartProxy, 'GEOIP,CN,DIRECT', finalMatch]))"), '规则去重后 MATCH 仍固定在最后')
})
test('规则集拉取必须走 DIRECT（防被 MATCH,PROXY 打进代理）', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/subscription.ts'), 'utf-8')
  ok(/proxy:\s*'DIRECT'/.test(c), 'rule-providers 未指定 proxy: DIRECT —— 内核拉取会走 MATCH,PROXY 导致 EOF')
})
console.log('\n== O. 主题切换门禁 ==')
test('store 定义 theme 设置且默认 system', () => {
  const c = fs.readFileSync(path.join(SRC, 'main/store.ts'), 'utf-8')
  ok(c.includes("theme: 'system' | 'light' | 'dark'"), '缺 theme 类型')
  ok(c.includes("theme: 'system'"), '缺默认值')
})
test('CSS 用 data-theme 强制覆盖系统偏好', () => {
  const c = fs.readFileSync(path.join(SRC, 'renderer/src/style.css'), 'utf-8')
  ok(c.includes(':root[data-theme="dark"]'), '缺 dark 覆盖')
  ok(c.includes(':root[data-theme="light"]'), '缺 light 覆盖')
})
test('App.vue 把 theme 写到 documentElement', () => {
  const c = fs.readFileSync(path.join(SRC, 'renderer/src/App.vue'), 'utf-8')
  ok(c.includes("setAttribute('data-theme'"), '未写 data-theme')
  ok(c.includes('S.settings?.theme'), '未监听 theme 设置')
})
test('主题固定跟随系统（用户要求：不做手动浅深切换）', () => {
  const c = fs.readFileSync(path.join(SRC, 'renderer/src/views/SettingsView.vue'), 'utf-8')
  const q = String.fromCharCode(34)
  ok(!c.includes('aria-label=' + q + '浅色主题' + q), '设置页不应有手动浅色切换')
  ok(!c.includes('aria-label=' + q + '深色主题' + q), '设置页不应有手动深色切换')
  const a = fs.readFileSync(path.join(SRC, 'renderer/src/App.vue'), 'utf-8')
  ok(a.includes('data-theme') && a.includes('system'), 'App.vue 应固定跟随系统')
})
test('打包配置声明 shadowrocket URL scheme（Info.plist CFBundleURLTypes 前置）', () => {
  const c = fs.readFileSync(path.join(base, 'electron-builder.yml'), 'utf-8')
  ok(/protocols:/.test(c), 'electron-builder.yml 缺 protocols 段')
  ok(/schemes:\s*\n\s*-\s*shadowrocket/.test(c), 'protocols 未声明 shadowrocket scheme')
})
console.log('\n== P. 导出函数死代码门禁（P2-1 / P2-4 加固） ==')
// P2-4：统计引用前先剥掉注释与字符串，避免「注释里提到同名 export」被当成真实引用（文本匹配假阴性）
function stripCommentsAndStrings(src) {
  const NL = String.fromCharCode(10)
  const ESC = String.fromCharCode(92)
  let out = ''
  let state = 'code'
  let i = 0
  const n = src.length
  while (i < n) {
    const c = src[i]
    const d = src[i + 1]
    if (state === 'code') {
      if (c === '/' && d === '/') { state = 'line'; out += '  '; i += 2; continue }
      if (c === '/' && d === '*') { state = 'block'; out += '  '; i += 2; continue }
      if (c === "'") { state = 'sq'; out += ' '; i++; continue }
      if (c === '"') { state = 'dq'; out += ' '; i++; continue }
      if (c === '`') { state = 'tpl'; out += ' '; i++; continue }
      out += c; i++; continue
    }
    if (state === 'line') {
      if (c === NL) { state = 'code'; out += NL } else { out += ' ' }
      i++; continue
    }
    if (state === 'block') {
      if (c === '*' && d === '/') { state = 'code'; out += '  '; i += 2 } else { out += c === NL ? NL : ' '; i++ }
      continue
    }
    if (c === ESC) { out += '  '; i += 2; continue }
    if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) { state = 'code'; out += ' '; i++; continue }
    out += c === NL ? NL : ' '; i++; continue
  }
  return out
}
function collectDeadExports(corpus, declFiles) {
  const stripped = new Map()
  for (const [k, v] of corpus) stripped.set(k, stripCommentsAndStrings(v))
  const dead = []
  for (const f of declFiles) {
    const txt = stripped.get('main/' + f) || ''
    for (const m of txt.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g)) {
      const name = m[1]
      const re = new RegExp('\\b' + name + '\\b', 'g')
      let refs = 0
      for (const [key, val] of stripped) {
        let c = (val.match(re) || []).length
        if (key === 'main/' + f) c -= 1 // 减去声明处自身
        refs += c
      }
      if (refs <= 0) dead.push(f + ':' + name)
    }
  }
  return dead
}
test('src/main 中 export function 必须被其它模块 / 测试引用（无死导出）', () => {
  const mainDir = path.join(SRC, 'main')
  const files = fs.readdirSync(mainDir).filter(f => f.endsWith('.ts'))
  const corpus = new Map()
  for (const f of files) corpus.set('main/' + f, fs.readFileSync(path.join(mainDir, f), 'utf-8'))
  const testsDir = path.join(base, 'tests')
  for (const f of fs.readdirSync(testsDir).filter(f => f.endsWith('.cjs'))) corpus.set('tests/' + f, fs.readFileSync(path.join(testsDir, f), 'utf-8'))
  const preloadDir = path.join(SRC, 'preload')
  if (fs.existsSync(preloadDir)) for (const f of fs.readdirSync(preloadDir).filter(f => f.endsWith('.ts'))) corpus.set('preload/' + f, fs.readFileSync(path.join(preloadDir, f), 'utf-8'))
  // worker 也是 src 下的真实消费者（原生常驻 worker 用 withSettingsLock 等 main 导出），必须纳入引用语料，
  // 否则 worker 独有的引用会被误判成死导出。
  const workerDir = path.join(SRC, 'worker')
  if (fs.existsSync(workerDir)) for (const f of fs.readdirSync(workerDir).filter(f => f.endsWith('.ts') || f.endsWith('.cjs'))) corpus.set('worker/' + f, fs.readFileSync(path.join(workerDir, f), 'utf-8'))
  const dead = collectDeadExports(corpus, files)
  ok(dead.length === 0, '疑似死导出（无任何引用）: ' + dead.join(', '))
})
test('死导出门禁：注释 / 字符串里提到 export 名不算引用（防注释绕过）', () => {
  const decl = 'export function __redteamGateProbe() { return 1 }\n'
  const commentOnly = collectDeadExports(new Map([
    ['main/probe.ts', decl],
    ['main/other.ts', '// __redteamGateProbe 已在别处实现\n/* __redteamGateProbe */\n']
  ]), ['probe.ts'])
  ok(commentOnly.includes('probe.ts:__redteamGateProbe'), '注释里的同名 export 被当成真实引用（门禁可被注释绕过）')
  const stringOnly = collectDeadExports(new Map([
    ['main/probe.ts', decl],
    ['main/other.ts', 'const label = "__redteamGateProbe"\n']
  ]), ['probe.ts'])
  ok(stringOnly.includes('probe.ts:__redteamGateProbe'), '字符串里的同名 export 被当成真实引用')
  const reallyUsed = collectDeadExports(new Map([
    ['main/probe.ts', decl],
    ['main/other.ts', 'export function use() { return __redteamGateProbe() }\n']
  ]), ['probe.ts'])
  ok(!reallyUsed.includes('probe.ts:__redteamGateProbe'), '真实调用被误判成死导出（误报）')
})

test('导航按钮唯一性：每个视图 class="nav-left/nav-right" 至多 1 个（多操作须放进同一容器，防绝对定位重叠）', () => {
  const dir = path.join(base, 'src/renderer/src/views')
  const bad = []
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.vue'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf-8')
    const tpl = src.slice(src.indexOf('<template>'))
    for (const cls of ['nav-left', 'nav-right']) {
      const n = (tpl.match(new RegExp('class="' + cls + '"', 'g')) || []).length
      if (n > 1) bad.push(f + ':' + cls + '×' + n)
    }
  }
  ok(bad.length === 0, '重复导航按钮导致重叠: ' + bad.join(', '))
})

test('首页规格：连通性行右侧为灰色塔+蓝色靶心图形（无「开始测试」文字）', () => {
  const h = fs.readFileSync(path.join(base, 'src/renderer/src/views', 'HomeView.vue'), 'utf-8')
  ok(h.includes('class="sr-ct-icons"'), '缺连通性右图标容器')
  ok(h.includes('class="sr-ct-tower"><Icon name="tower"'), '缺灰色塔图标')
  ok(h.includes('class="sr-ct-target"><Icon name="target"'), '缺蓝色靶心图标')
  ok(!/class="start-btn"/.test(h), '仍残留「开始测试」文字按钮')
  ok(!/开始测试/.test(h), 'HomeView 不应再出现「开始测试」文案')
  const css = fs.readFileSync(path.join(base, 'src/renderer/src/style.css'), 'utf-8')
  ok(css.includes('--ct-tower: #DDDDDD;') && css.includes('.sr-ct-tower { display: inline-flex; color: var(--ct-tower); }'), '缺灰色塔配色')
  ok(css.includes('.sr-ct-target { display: inline-flex; color: var(--blue); }'), '靶心未用主蓝')
})
test('首页规格：卡片与服务器区之间有右对齐三图标灰带（秒表/刷新/•••）', () => {
  const h = fs.readFileSync(path.join(base, 'src/renderer/src/views', 'HomeView.vue'), 'utf-8')
  ok(h.includes('class="home-tools"'), '缺灰带容器')
  ok(h.includes('aria-label="测试全部节点延迟"') && h.includes('aria-label="更新全部订阅"') && h.includes('aria-label="更多操作"'), '灰带缺三按钮')
  ok(/home-tools[\s\S]{0,500}name="timer"[\s\S]{0,300}name="refresh"[\s\S]{0,300}name="ellipsis"/.test(h), '灰带图标顺序应为 秒表/刷新/•••')
  const css = fs.readFileSync(path.join(base, 'src/renderer/src/style.css'), 'utf-8')
  ok(/\.home-tools\s*\{[^}]*justify-content:\s*flex-end/.test(css), '灰带未右对齐')
  ok(css.includes('--home-tool: #7F7F7F;'), '灰带图标色应为 #7F7F7F')
})
test('首页规格：全局路由箭头用 #C5C5C7，且首页模板块无自创序号字符', () => {
  const css = fs.readFileSync(path.join(base, 'src/renderer/src/style.css'), 'utf-8')
  ok(css.includes('--ios-chevron: #C5C5C7;') && /\.sr-arrow\s*\{[^}]*color:\s*var\(--ios-chevron\)/.test(css), '箭头未用 #C5C5C7')
  const h = fs.readFileSync(path.join(base, 'src/renderer/src/views', 'HomeView.vue'), 'utf-8')
  const tpl = h.slice(h.indexOf('<template>'))
  ok(!/[①②③④⑤⑥⑦⑧⑨]/.test(tpl), '模板出现序号字符')
  ok(!/counter\(/.test(css), 'style.css 出现 CSS 计数器序号')
})
test('底部悬浮 Tab 栏：phone border-box 不被 padding 顶出裁切，离底 16px 且内容留白 112px', () => {
  const css = fs.readFileSync(path.join(base, 'src/renderer/src/style.css'), 'utf-8')
  ok(/\.phone\s*\{[^}]*box-sizing:\s*border-box/.test(css), 'phone 缺 border-box')
  ok(/\.tabbar\s*\{[^}]*bottom:\s*16px/.test(css), 'tabbar 未抬高到 16px')
  ok(/\.screen::after\s*\{[^}]*height:\s*112px/.test(css), 'screen 底部留白未加到 112px')
})
test('macOS 标题栏安全区：红黄绿按钮独占 28px 拖拽条，不遮挡页面按钮', () => {
  const app = fs.readFileSync(path.join(base, 'src/renderer/src/App.vue'), 'utf-8')
  const css = fs.readFileSync(path.join(base, 'src/renderer/src/style.css'), 'utf-8')
  ok(app.includes('class="mac-titlebar"'), 'App 缺 mac-titlebar')
  ok(/\.mac-titlebar\s*\{[^}]*height:\s*28px[^}]*-webkit-app-region:\s*drag/.test(css), 'mac-titlebar 未独占 28px 拖拽条')
  ok(/\.phone\s*\{[^}]*padding-top:\s*28px/.test(css), 'phone 未给标题栏让位')
})
test('首页规格：顶部三行图标列固定 24px 宽，三行文字起点一致', () => {
  const css = fs.readFileSync(path.join(base, 'src/renderer/src/style.css'), 'utf-8')
  ok(/\.sr-top-row\s+\.sr-ic\s*\{[^}]*flex:\s*0\s+0\s+24px[^}]*width:\s*24px[^}]*height:\s*24px/.test(css), '图标列未固定 24px 宽高')
})
test('类型检查收敛：png/css 声明独立 shims.d.ts，addSub name 可选', () => {
  ok(fs.existsSync(path.join(base, 'src/renderer/src/shims.d.ts')), '缺 shims.d.ts')
  const sh = fs.readFileSync(path.join(base, 'src/renderer/src/shims.d.ts'), 'utf-8')
  ok(sh.includes("declare module '*.png'") && sh.includes("declare module '*.css'"), 'shims 声明不全')
  const env = fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8')
  ok(env.includes('addSub: (p: { name?: string;'), 'addSub.name 应为可选')
  ok(env.startsWith('export {}'), 'env.d.ts 必须以 export {} 开头保持模块（global augmentation 生效）')
})

test('瘦身清理：无调试截图后门、无死轮询、无旧品牌主标题', () => {
  const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(!/isDebugRun|xhj-shot|XHJ_SHOT|XHJ_KEEPALIVE|xhj-shot-diag/.test(idx), '主进程仍残留截图调试后门')
  const st = fs.readFileSync(path.join(base, 'src/renderer/src/state.ts'), 'utf-8')
  ok(!/__xhjGo/.test(st), '渲染层仍暴露截图调试入口')
  const env = fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8')
  ok(!/guardStats|guard:stats/.test(env), 'env.d.ts 仍残留看门狗死接口')
  const pre = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8')
  ok(!/guardStats|guard:stats/.test(pre), 'preload 仍残留看门狗死接口')
  const home = fs.readFileSync(path.join(base, 'src/renderer/src/views/HomeView.vue'), 'utf-8')
  ok(!/guardStats|refreshGuard|guideGo/.test(home), 'HomeView 仍残留未展示的轮询/引导死代码')
  ok(!/Shadowrocket/.test(home.slice(home.indexOf('<template>'))), '首页模板仍残留 Shadowrocket 标题')
  ok(home.includes('<div class="nav-title">iMrocket</div>'), '首页标题应为 iMrocket')
  const html = fs.readFileSync(path.join(base, 'src/renderer/index.html'), 'utf-8')
  ok(html.includes('<title>iMrocket</title>'), '窗口标题应为 iMrocket')
})

test('实用逻辑：连接开关与更新重启一致', () => {
  const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(/async function startKernel[\s\S]{0,400}startAppHealthGuard\(\)/.test(idx), 'startKernel 未拉起看门狗')
  ok(/async function stopKernel[\s\S]{0,260}stopHealthGuard\(\)/.test(idx), 'stopKernel 未停看门狗')
  const trayConn = idx.indexOf('菜单栏「连接 / 断开」')
  ok(trayConn > 0 && /startKernel\(\)/.test(idx.slice(trayConn, trayConn + 300)) && /stopKernel\(\)/.test(idx.slice(trayConn, trayConn + 300)), '托盘连接未复用内核启停')
  const up = idx.indexOf("ipcMain.handle('updater:install'")
  const upBody = idx.slice(up, up + 2600)
  ok(upBody.includes('relaunchTarget') && upBody.includes('app.quit()'), '更新安装后未触发重启')
  // v0.7.0：before-quit 增加断网保护解除与全局快捷键注销，窗口从 1100 放宽到 1400
  ok(/before-quit[\s\S]{0,2000}spawn\('\/usr\/bin\/open', \['-a', next\]/.test(idx) && /before-quit[\s\S]{0,2000}spawn\(next, \[\]/.test(idx), '退出流程未按平台拉起新版本')
  const settings = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')
  ok(!/window\.location\.reload\(\)/.test(settings), '更新后仅刷新页面无法加载新二进制')
})

test('死功能接线：自定义分组删除 / 节点长按测速菜单 / 分享全部与导出', () => {
  const groups = fs.readFileSync(path.join(base, 'src/renderer/src/views/GroupsView.vue'), 'utf-8')
  ok(groups.includes('removeGroup(customGroupId(g.name))') && groups.includes('确认删除'), '自定义分组缺少删除入口')
  const nodes = fs.readFileSync(path.join(base, 'src/renderer/src/views/NodesView.vue'), 'utf-8')
  ok(nodes.includes('v-if="methodMenu"') && nodes.includes('pickTestMethod(m)'), '节点长按测速方法菜单未渲染')
  const data = fs.readFileSync(path.join(base, 'src/renderer/src/views/DataView.vue'), 'utf-8')
  ok(data.includes('@click="shareAll"') && data.includes('分享全部节点'), '分享全部节点未接线')
  ok(data.includes('@click="exportNodes"') && data.includes('已导出 '), '导出节点反馈不完整')
  const pre = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8')
  ok(pre.includes("shareAllNodes: () => ipcRenderer.invoke('nodes:shareAll')"), 'preload 缺分享全部接口')
})

test('首页连接开关以主进程实时状态为准（防启动瞬间点击竞态）', () => {
  const state = fs.readFileSync(path.join(base, 'src/renderer/src/state.ts'), 'utf-8')
  const i = state.indexOf('export async function toggleConnect')
  const body = state.slice(i, i + 700)
  ok(body.includes('await window.api.coreStatus()') && body.includes("live?.running"), 'toggleConnect 未读取实时内核状态')
})
test('成品回归：Toast 可见性 / 切页滚动与流量历史 / 删除二次确认 / 内核 pid 清理', () => {
  const css = fs.readFileSync(path.join(base, 'src/renderer/src/style.css'), 'utf-8')
  // 末尾玻璃组不得再把 .toast 盖成浅色底（会配白字变空白框）
  const glassGroups = [...css.matchAll(/([^{}]+)\{\s*background:\s*var\(--lg-surface-strong\)\s*!important/g)]
  ok(glassGroups.length > 0 && glassGroups.every((m) => !/\.toast\b/.test(m[1])), '浅色玻璃组又覆盖了 .toast 背景')
  ok(/\.toast\s*\{[^}]*background:\s*var\(--lg-toast-bg\)\s*!important[^}]*color:\s*var\(--lg-toast-text\)\s*!important/.test(css), '.toast 必须同时指定深色背景与白字')
  ok(/\.log-msg\s*\{[^}]*word-break:\s*normal/.test(css), '日志正文不应 break-all 拆词')

  const app = fs.readFileSync(path.join(base, 'src/renderer/src/App.vue'), 'utf-8')
  ok(app.includes('recordTrafficHistory') && app.includes('scrollByPage'), 'App 未统一采样流量历史或记忆切页滚动')
  ok(app.includes(':aria-label="t.label"'), '底部 Tab 仍缺少可读 aria-label')
  const state = fs.readFileSync(path.join(base, 'src/renderer/src/state.ts'), 'utf-8')
  ok(state.includes('export const trafficHistory') && state.includes('TRAFFIC_HISTORY_POINTS'), 'state 未共享流量曲线历史')
  const data = fs.readFileSync(path.join(base, 'src/renderer/src/views/DataView.vue'), 'utf-8')
  ok(data.includes('trafficHistory') && data.includes('padHistory'), '数据页未使用共享流量历史（切页会丢曲线）')

  const core = fs.readFileSync(path.join(base, 'src/main/core.ts'), 'utf-8')
  ok(/export async function stopCore[\s\S]{0,700}coreState\.pid\s*=\s*0/.test(core), 'stopCore 未清 pid')
  ok(/if \(child !== proc\) return/.test(core), '旧内核异步退出可能误伤新内核（缺 proc 身份校验）')

  for (const f of ['HomeView.vue', 'SubsView.vue', 'NodesView.vue', 'ConfigView.vue', 'SettingsView.vue']) {
    const s = fs.readFileSync(path.join(base, 'src/renderer/src/views', f), 'utf-8')
    ok(s.includes('ConfirmSheet') && s.includes('confirm-text='), f + ' 危险操作缺二次确认弹层')
  }
  const settings = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')
  ok(/async function resetAll[\s\S]{0,500}loadSettings\(\)[\s\S]{0,80}loadCore\(\)[\s\S]{0,80}loadProxies\(\)/.test(settings), '重置设置后未刷新渲染层状态')
  const subs = fs.readFileSync(path.join(base, 'src/renderer/src/views/SubsView.vue'), 'utf-8')
  ok(!/__xhjQrTestPath/.test(subs), '订阅页仍残留调试二维码后门')
  const nodes = fs.readFileSync(path.join(base, 'src/renderer/src/views/NodesView.vue'), 'utf-8')
  ok(nodes.includes("String(n.type || '').toUpperCase()") && nodes.includes("'节点 ' + n.name"), '节点协议名未统一大写或行缺少可读标签')
  const home = fs.readFileSync(path.join(base, 'src/renderer/src/views/HomeView.vue'), 'utf-8')
  const toolTitles = [...home.matchAll(/class="home-tool"[^>]*title="([^"]+)"/g)].map((m) => m[1])
  ok(toolTitles.length === 3 && toolTitles.some((t) => t.includes('测速')) && toolTitles.some((t) => t.includes('更新')), '首页三个工具小图标缺中文悬停提示')
})

test('全栈联动：内核端口自检 / 托盘选节点同步 / 统一导入 / 分组测速', () => {
  const core = fs.readFileSync(path.join(base, 'src/main/core.ts'), 'utf-8')
  ok(core.includes('preflightCorePorts') && core.includes('findStaleCoreProcesses') && core.includes('portListening'), '内核启动前缺少端口/遗留进程自检')
  ok(/waitReady\(30000,\s*\(\)\s*=>\s*child === proc && proc\.exitCode === null[^)]*\)/.test(core), 'waitReady 未绑定子进程存活校验（会误认旧内核就绪）')
  ok(/if \(started\) \{[\s\S]{0,500}restartTimer/.test(core), '启动阶段失败仍会自动重连（应仅成功就绪后崩溃才重连）')
  const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const subOps = fs.readFileSync(path.join(base, 'src/main/sub-ops.ts'), 'utf-8')
  ok(subOps.includes('detectImportInput') && subOps.includes('failures: SubUpdateFailure[]') && idx.includes('failures: SubUpdateFailure[]'), '订阅导入未使用统一识别或全量更新未返回失败原因')
  ok(idx.includes('syncProxiesAfterSwitch(true, \'tray\', \'PROXY\', nodeName)'), '托盘选节点后未刷新快照并通知主窗口')
  ok(idx.includes("win.webContents.send('evt:proxies-changed'"), '主进程缺 evt:proxies-changed 广播')
  const pre = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8')
  const env = fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8')
  const app = fs.readFileSync(path.join(base, 'src/renderer/src/App.vue'), 'utf-8')
  ok(pre.includes("on('evt:proxies-changed'") && env.includes('onProxiesChanged') && app.includes('window.api.onProxiesChanged'), 'evt:proxies-changed 未贯通 preload / env / App')
  ok(pre.includes('addSub: (payload: { name?: string;'), 'preload addSub.name 仍为必填')

  const subs = fs.readFileSync(path.join(base, 'src/renderer/src/views/SubsView.vue'), 'utf-8')
  ok(subs.includes('aria-label="订阅或节点导入内容"') && subs.includes('importInput'), '订阅页未合并为单一输入口')
  ok(!/添加节点链接/.test(subs) && !/>添加订阅</.test(subs) && !/const nodeLink = ref/.test(subs), '订阅页仍保留多套添加输入口')
  ok(subs.includes('r?.failures') && subs.includes('更新失败：'), '订阅页全部更新未展示失败原因')

  const state = fs.readFileSync(path.join(base, 'src/renderer/src/state.ts'), 'utf-8')
  ok(state.includes('export async function runGroupTest') && state.includes('testingGroup') && state.includes('groupDelays'), 'state 缺共享分组测速状态')
  const nodes = fs.readFileSync(path.join(base, 'src/renderer/src/views/NodesView.vue'), 'utf-8')
  ok(nodes.includes('policyGroups') && nodes.includes('onGroupTest') && nodes.includes('groupAvailable'), '节点页缺少策略组分组测速入口')
  const groups = fs.readFileSync(path.join(base, 'src/renderer/src/views/GroupsView.vue'), 'utf-8')
  ok(groups.includes('runGroupTest') && groups.includes('S.groupDelays') && !groups.includes('const groupDelays'), '策略组页未接入共享测速状态')
  ok(groups.includes('已选最快'), '策略组页仍缺测试并选择最快提示')

  // 测速超时语义：单节点超时探测要大于用户设置的测速超时；组测速全超时不是接口失败
  ok(idx.includes('Math.max(8000, tmo + 3000)'), '单节点测速的 HTTP 等待时间未跟随用户超时设置')
  ok(state.includes("/timeout|deadline exceeded/i"), '组测速未识别内核「全部超时」语义')
  ok(state.includes('rawMsg && !/timeout|deadline exceeded/i.test(rawMsg)'), '组测速仍会把全超时误判为失败')
  ok(idx.includes("没有可用节点（全部超时）"), '自动选优缺全超时提示')
})

console.log('\n== v0.8.0 死事件门禁：主进程发出的 evt:* 与 preload 监听双向一致 ==')
test('主进程发送的事件都有 preload 监听（无死事件发送）', () => {
  const sent = new Set()
  for (const f of fs.readdirSync(path.join(SRC, 'main')).filter((n) => n.endsWith('.ts'))) {
    const c = fs.readFileSync(path.join(SRC, 'main', f), 'utf-8')
    for (const m of c.matchAll(/send\(\s*'(evt:[a-z0-9-]+)'/g)) sent.add(m[1])
  }
  const listened = new Set([...pre.matchAll(/\bon\(\s*'(evt:[a-z0-9-]+)'/g)].map((m) => m[1]))
  const dead = [...sent].filter((e) => !listened.has(e))
  ok(sent.size >= 10, '未扫描到主进程事件发送')
  ok(dead.length === 0, '无订阅者的事件：' + dead.join(','))
})
test('preload 监听的 evt:* 主进程都有发送（无空订阅）', () => {
  const sent = new Set()
  for (const f of fs.readdirSync(path.join(SRC, 'main')).filter((n) => n.endsWith('.ts'))) {
    const c = fs.readFileSync(path.join(SRC, 'main', f), 'utf-8')
    for (const m of c.matchAll(/send\(\s*'(evt:[a-z0-9-]+)'/g)) sent.add(m[1])
  }
  const listened = new Set([...pre.matchAll(/\bon\(\s*'(evt:[a-z0-9-]+)'/g)].map((m) => m[1]))
  const orphan = [...listened].filter((e) => !sent.has(e))
  ok(orphan.length === 0, '主进程从不发送的订阅：' + orphan.join(','))
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
