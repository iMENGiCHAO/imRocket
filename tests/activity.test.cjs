/* 活动记录纯逻辑测试 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')

let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}

const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')
function loadBundle(entry) {
  const out = esbuild.buildSync({
    entryPoints: [path.join(base, entry)],
    bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
    external: ['electron']
  }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const A = loadBundle('src/main/activity.ts')
const { parseLines, capRecords, extractHost, connBytes, formatBytes, ActivityStore, serialize } = A

console.log('\n== A. 解析 ==')
test('解析 visit 与 traffic', () => {
  const text = [
    serialize({ t: 'visit', ts: 1, host: 'a.com', chains: ['P'], rule: 'DomainSuffix', bytes: 10 }),
    serialize({ t: 'traffic', ts: 2, up: 1, down: 2 })
  ].join('\n')
  const r = parseLines(text)
  ok(r.length === 2, '数=' + r.length)
  ok(r[0].t === 'visit' && r[0].host === 'a.com')
  ok(r[1].t === 'traffic' && r[1].down === 2)
})
test('坏行跳过不炸', () => {
  const r = parseLines('坏行\n{"t":"visit","host":"x.com","ts":1}\n')
  ok(r.length === 1, '数=' + r.length)
})
test('缺 host 的 visit 被拒', () => {
  ok(parseLines('{"t":"visit","ts":1}').length === 0)
})

console.log('\n== B. 裁剪 ==')
test('visit 超限被裁', () => {
  const list = Array.from({ length: 10 }, (_, i) => ({ t: 'visit', ts: i, host: 'h' + i, chains: [], rule: '', bytes: 0 }))
  const c = capRecords(list, 3, 100)
  ok(c.filter(x => x.t === 'visit').length === 3, 'visit 数=' + c.filter(x => x.t === 'visit').length)
})
test('traffic 超限被裁', () => {
  const list = Array.from({ length: 10 }, (_, i) => ({ t: 'traffic', ts: i, up: i, down: i }))
  const c = capRecords(list, 100, 4)
  ok(c.filter(x => x.t === 'traffic').length === 4)
})
test('裁剪后按时间倒序', () => {
  const list = [
    { t: 'visit', ts: 1, host: 'a', chains: [], rule: '', bytes: 0 },
    { t: 'traffic', ts: 5, up: 0, down: 0 }
  ]
  const c = capRecords(list)
  ok(c[0].ts === 5, '首条 ts=' + c[0].ts)
})

console.log('\n== C. 主机名提取 ==')
test('优先取 metadata.host', () => {
  ok(extractHost({ metadata: { host: 'example.com', destinationIP: '1.2.3.4' } }) === 'example.com')
})
test('无 host 时回落到 IP:端口', () => {
  ok(extractHost({ metadata: { destinationIP: '1.2.3.4', destinationPort: 443 } }) === '1.2.3.4:443')
})
test('空连接返回空串', () => {
  ok(extractHost({}) === '' && extractHost(null) === '')
})
test('累计字节 = 上传 + 下载', () => {
  ok(connBytes({ upload: 100, download: 250 }) === 350)
})
test('字节格式化', () => {
  ok(formatBytes(500) === '500 B')
  ok(formatBytes(2048) === '2.0 KB')
  ok(formatBytes(3 * 1024 * 1024) === '3.0 MB')
})

console.log('\n== D. 存储（幂等 + 落盘 + 清空） ==')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-act-'))
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 清理失败不影响结果 */ } })
const st = new ActivityStore(dir)
test('首次记录返回 true', () => {
  ok(st.recordVisit('a.com', ['P'], 'DomainSuffix', 100) === true)
})
test('同 host 重复记录被拒（幂等）', () => {
  ok(st.recordVisit('a.com', ['P'], 'DomainSuffix', 100) === false)
})
test('记录落盘可读回', () => {
  const all = st.readAll()
  ok(all.some(r => r.t === 'visit' && r.host === 'a.com'), '没读到 a.com')
})
test('重启后仍记得已访问 host（不重复记）', () => {
  const st2 = new ActivityStore(dir)
  ok(st2.recordVisit('a.com') === false, '重启后又记了一遍')
  ok(st2.recordVisit('b.com') === true)
})
test('traffic 可记录并读回', () => {
  st.recordTraffic(1000, 2000)
  const t = st.readAll().find(r => r.t === 'traffic')
  ok(t && t.up === 1000 && t.down === 2000)
})
test('清空后为空且可再记', () => {
  st.clear()
  ok(st.readAll().length === 0, '未清空')
  ok(st.recordVisit('c.com') === true, '清空后仍记重复')
})
test('trim 后保留上限内记录', () => {
  const st3 = new ActivityStore(dir)
  for (let i = 0; i < 20; i++) st3.recordVisit('t' + i + '.com')
  st3.trim()
  ok(st3.readAll().filter(r => r.t === 'visit').length <= A.MAX_VISIT)
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
