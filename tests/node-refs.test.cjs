/* 不变量 I5 回归测试：节点改名/删除后不得留悬空引用（红队 P1-1）+ P1-3 虚标计数 + P2-1 畸形输入
 * 运行: node tests/node-refs.test.cjs
 * 这条测试是在修复前写成、修复后变绿的 —— 先红后绿，禁止删除。
 */
const fs = require('node:fs')
const path = require('node:path')

const base = path.resolve(__dirname, '..')
const idxSrc = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')

let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }

// 用 esbuild 把 src/main/node-refs.ts 编译成 JS 再 require —— 测的是真模块，不是文本复刻
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-node-refs-'))
const builtJs = path.join(tmpDir, 'node-refs.cjs')
execFileSync(
  path.join(base, 'node_modules/.bin/esbuild'),
  [path.join(base, 'src/main/node-refs.ts'), '--bundle', '--platform=node', '--format=cjs', '--outfile=' + builtJs],
  { stdio: ['ignore', 'pipe', 'pipe'] }
)
const { syncSubGroupRefs, syncSettingsNodeRefs } = require(builtJs)
process.on('exit', () => { try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {} })
console.log('\n== A. 改名：所有引用都要跟着改 ==')
test('改名后自定义组成员不再指向旧名（I5 反例修复点）', () => {
  const st = { groups: [{ id: 'g1', name: 'G1', type: 'select', members: ['RT-A', 'RT-B'] }] }
  syncSettingsNodeRefs(st, { from: 'RT-A', to: 'RT-A-RENAMED' }, new Set())
  ok(st.groups[0].members[0] === 'RT-A-RENAMED', '组成员没跟着改名: ' + JSON.stringify(st.groups[0].members))
  ok(!st.groups[0].members.includes('RT-A'), '仍留旧名悬空引用')
})
test('改名后 folders 与 proxyChains 同步', () => {
  const st = { folders: [{ names: ['RT-A'] }], proxyChains: { 'RT-A': 'RT-B' } }
  syncSettingsNodeRefs(st, { from: 'RT-A', to: 'RT-A2' }, new Set())
  ok(st.folders[0].names[0] === 'RT-A2', 'folders 没同步')
  ok(st.proxyChains['RT-A2'] === 'RT-B', 'proxyChains 的 key 没同步: ' + JSON.stringify(st.proxyChains))
})
test('改名后订阅内 proxy-groups[].proxies 同步', () => {
  const parsed = { groups: [{ name: 'BASE-GROUP', type: 'select', proxies: ['RT-A', 'RT-HY2', 'DUP-1'] }] }
  syncSubGroupRefs(parsed, { from: 'RT-A', to: 'RT-A-RENAMED' }, new Set())
  ok(parsed.groups[0].proxies[0] === 'RT-A-RENAMED', '订阅组没同步: ' + JSON.stringify(parsed.groups[0].proxies))
  ok(!parsed.groups[0].proxies.includes('RT-A'), '订阅组仍留旧名')
  ok(parsed.groups[0].proxies.includes('RT-HY2') && parsed.groups[0].proxies.includes('DUP-1'), '不该动别的成员')
})

console.log('\n== B. 删除：不得留悬空引用 ==')
test('删除后自定义组成员移除该节点', () => {
  const st = { groups: [{ id: 'g1', name: 'G1', type: 'select', members: ['RT-A', 'RT-HY2'] }] }
  syncSettingsNodeRefs(st, null, new Set(['RT-HY2']))
  ok(!st.groups[0].members.includes('RT-HY2'), '仍引用已删节点: ' + JSON.stringify(st.groups[0].members))
  ok(st.groups[0].members.includes('RT-A'), '不该删别的成员')
})
test('删除后 proxyChains 的 key 和 value 都要清理', () => {
  const st = { proxyChains: { 'RT-A': 'RT-B', 'RT-C': 'RT-D' } }
  syncSettingsNodeRefs(st, null, new Set(['RT-B']))
  ok(!('RT-A' in st.proxyChains), 'value 指向已删节点的链没清理: ' + JSON.stringify(st.proxyChains))
  ok(st.proxyChains['RT-C'] === 'RT-D', '不该动无关的链')
})
test('删除后订阅内 proxy-groups 移除已删节点', () => {
  const parsed = { groups: [{ name: 'BASE-GROUP', type: 'select', proxies: ['RT-SS2022', 'RT-HY2', 'DUP-1'] }] }
  syncSubGroupRefs(parsed, null, new Set(['RT-HY2']))
  ok(!parsed.groups[0].proxies.includes('RT-HY2'), '订阅组仍引用已删节点')
  ok(parsed.groups[0].proxies.length === 2, '成员数不对')
})
test('组内成员被删光时兜 DIRECT（避免生成空 proxies 的无效配置）', () => {
  const parsed = { groups: [{ name: 'G', type: 'select', proxies: ['ONLY'] }] }
  syncSubGroupRefs(parsed, null, new Set(['ONLY']))
  ok(Array.isArray(parsed.groups[0].proxies) && parsed.groups[0].proxies.length > 0, 'proxies 不能为空')
  ok(parsed.groups[0].proxies[0] === 'DIRECT', '应兜 DIRECT: ' + JSON.stringify(parsed.groups[0].proxies))
})
test('自定义组成员被删光时兜 DIRECT，原本为空（自动全部）则保持空', () => {
  const st1 = { groups: [{ id: 'g', name: 'G', type: 'select', members: ['ONLY'] }] }
  syncSettingsNodeRefs(st1, null, new Set(['ONLY']))
  ok(st1.groups[0].members.length === 1 && st1.groups[0].members[0] === 'DIRECT', '显式列表被删光应兜 DIRECT')
  const st2 = { groups: [{ id: 'g', name: 'G', type: 'select', members: [] }] }
  syncSettingsNodeRefs(st2, null, new Set(['X']))
  ok(st2.groups[0].members.length === 0, '原本为空（自动全部节点）应保持空')
})

console.log('\n== C. removeMany 的两个回归 ==')
test('removeMany 空数组分支不再硬编码 proxyCount:0（P1-3）', () => {
  const m = idxSrc.match(/ipcMain\.handle\('nodes:removeMany'[\s\S]{0,1200}/)
  ok(m, '找不到 nodes:removeMany')
  ok(!/return \{ ok: true, removed: 0, proxyCount: 0 \}/.test(m[0]), '仍在硬编码 proxyCount:0')
  ok(/proxyMeta\(loadSubs\(\)\)/.test(m[0]), '空数组分支必须返回真实节点数')
})
test('removeMany 非法入参返回结构化错误而不是裸 TypeError（P2-1）', () => {
  const m = idxSrc.match(/ipcMain\.handle\('nodes:removeMany'[\s\S]{0,1200}/)
  ok(m, '找不到 nodes:removeMany')
  ok(/Array\.isArray\(payload\)/.test(m[0]), '缺少数组类型校验')
  ok(!/\(names \|\| \[\]\)\.map\(String\)/.test(m[0]), '仍在用 (names||[]).map —— 数字/对象会抛裸 TypeError')
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }