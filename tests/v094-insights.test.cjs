#!/usr/bin/env node
/* v0.9.4 网络洞察基础门禁：时间线 / 配置快照 Diff+回滚 / 本机 CLI Unix Socket 控制 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { execFile } = require('node:child_process')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
let pass = 0, fail = 0
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function eq(a, b, m) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }
async function test(n, fn) { try { await fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; console.log('  FAIL ' + n + ' -> ' + e.message) } }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-v094-'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })

async function bundle(entry, out) {
  await esbuild.build({ entryPoints: [path.join(base, entry)], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, out) })
  return require(path.join(tmp, out))
}

function runCli(cli, args, env) {
  return new Promise((resolve) => {
    execFile(cli, args, { env, encoding: 'utf-8', timeout: 8000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: stdout || '', stderr: stderr || '' })
    })
  })
}

function request(sock, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ socketPath: sock, path: urlPath, method, headers: body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {} }, (res) => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf-8')) }) } catch (e) { reject(e) } })
    })
    r.on('error', reject)
    if (body) r.write(body)
    r.end()
  })
}

;(async () => {
  const TL = await bundle('src/main/timeline.ts', 'timeline.cjs')
  const SN = await bundle('src/main/snapshots.ts', 'snapshots.cjs')
  const CS = await bundle('src/main/control-server.ts', 'control-server.cjs')

  console.log('\n== A. 网络时间线 ==')
  await test('连接事件提取 host/rule/chains，缺少主机名返回 null', () => {
    const ev = TL.makeConnectionEvent({ id: 'c1', metadata: { host: 'api.example.com', destinationPort: 443 }, rule: 'DOMAIN-SUFFIX', rulePayload: 'example.com', chains: ['PROXY', 'node'] })
    ok(ev && ev.type === 'connection' && ev.title === 'api.example.com', '连接事件不正确')
    ok(ev.detail.includes('DOMAIN-SUFFIX') && ev.detail.includes('PROXY'), '规则/链路缺失')
    ok(TL.makeConnectionEvent({ metadata: {} }) === null, '空连接应为 null')
    ok(TL.makeConnectionEvent({ metadata: { destinationIP: '1.2.3.4', destinationPort: 80 } }).title === '1.2.3.4:80', 'IP:端口 兜底')
  })
  await test('连接按 id 去重；无 id 按 host|rule 去重', () => {
    const s = new TL.TimelineStore('')
    const c = { id: 'x1', metadata: { host: 'a.example.com' }, rule: 'DOMAIN', rulePayload: 'a.example.com' }
    ok(s.recordConnection(c), '第一次应记录')
    ok(!s.recordConnection(c), '同 id 不应重复')
    const c2 = { metadata: { host: 'b.example.com' }, rule: 'DOMAIN', rulePayload: 'b.example.com' }
    ok(s.recordConnection(c2), '无 id 第一次记录')
    ok(!s.recordConnection(c2), '无 id 同 host/rule 不重复')
  })
  await test('长连接去重键为 LRU：超过 2000 条新连接后旧 id 再次出现也不重复记账', () => {
    const s = new TL.TimelineStore('')
    const long = { id: 'long-lived', metadata: { host: 'stream.example.com' }, rule: 'DOMAIN', rulePayload: 'stream.example.com' }
    ok(s.recordConnection(long), '首次长连接应记录')
    const mk = (i) => ({ id: 'short-' + i, metadata: { host: 's' + i + '.example.com' }, rule: 'DOMAIN', rulePayload: 'x' })
    for (let i = 0; i < 1000; i++) s.recordConnection(mk(i))
    ok(!s.recordConnection(long), '再次上报长连接应命中并刷新 LRU')
    for (let i = 1000; i < 2500; i++) s.recordConnection(mk(i))
    ok(!s.recordConnection(long), '刷新后的长连接不应被挤出（否则会重复记账）')
  })
  await test('日志级别判断 + info 降噪 + error/warn 全量记录', () => {
    eq(TL.classifyLogLevel({ type: 'warning', payload: 'x' }), 'warn', 'warning 级别')
    eq(TL.classifyLogLevel({ payload: 'level=error msg="boom"' }), 'error', 'error 日志')
    const s = new TL.TimelineStore('')
    ok(s.recordLog({ payload: 'level=error msg="Tun adapter failed"' }), 'error 应记录')
    ok(s.recordLog('[tun] 已开启'), '带模块前缀应记录')
    ok(!s.recordLog({ payload: '[TCP] 1.2.3.4:80 --> 5.6.7.8:443 match Direct' }), '普通流量 info 应降噪')
  })
  await test('模式与出口 IP 仅在变化时记录', () => {
    const s = new TL.TimelineStore('')
    ok(s.recordMode('rule'), '首次模式记录')
    ok(!s.recordMode('rule'), '同模式不重复')
    ok(s.recordMode('global'), '模式变化记录')
    ok(s.recordExitIp('1.1.1.1'), '首次 IP 记录为已确认')
    ok(!s.recordExitIp('1.1.1.1'), '同 IP 不重复')
    const ev = s.recordExitIp('2.2.2.2')
    ok(ev && ev.title.includes('变化') && ev.meta.prev === '1.1.1.1', 'IP 变化事件不正确')
    eq(s.summary().lastExitIp, '2.2.2.2', 'summary lastExitIp')
    eq(s.summary().lastMode, 'global', 'summary lastMode')
  })
  await test('过滤（type/level/q/since/limit）与倒序，摘要统计告警数', () => {
    const s = new TL.TimelineStore('')
    s.record('connection', 'apple.com', 'rule DOMAIN', 'info', { host: 'apple.com' })
    s.recordAlert('TUN 失败', '管理员取消授权', 'error')
    s.recordMode('rule')
    const all = s.query({}).events
    eq(all.length, 3, '总数')
    ok(all[0].ts >= all[1].ts && all[1].ts >= all[2].ts, '应倒序')
    eq(s.query({ type: 'connection' }).events.length, 1, 'type 过滤')
    eq(s.query({ level: 'error' }).events.length, 1, 'level 过滤')
    eq(s.query({ q: 'APPLE' }).events.length, 1, 'q 大小写无关')
    eq(s.query({ limit: 2 }).events.length, 2, 'limit')
    eq(s.query({ since: Date.now() + 100000 }).events.length, 0, 'since 过滤')
    ok(s.summary().alerts >= 1, '告警数应累计')
  })
  await test('时间线持久化：flush 后新实例可读回，clear 写回空', () => {
    const f = path.join(tmp, 'timeline.json')
    const s = new TL.TimelineStore(f)
    s.record('core', '应用已启动', 'v0.9.4')
    s.recordMode('direct')
    s.flush()
    const s2 = new TL.TimelineStore(f)
    eq(s2.query({}).events.length, 2, '重载条数')
    ok(s2.query({ q: '应用已启动' }).events.length === 1, '重载内容')
    s2.clear(); s2.flush()
    eq(new TL.TimelineStore(f).query({}).events.length, 0, '清空后重载')
  })
  await test('sanitize 丢弃坏事件、截断超长文本、保留 meta', () => {
    ok(TL.sanitizeTimelineEvent({ ts: 0, title: 'x' }) === null, 'ts=0 应丢弃')
    const e = TL.sanitizeTimelineEvent({ id: 'a', ts: 123, type: 'weird', level: 'error', title: 'x'.repeat(500), detail: 'd'.repeat(2000), meta: { host: 'a.com' } })
    ok(e.type === 'log' && e.level === 'error' && e.title.length <= 300 && e.detail.length <= 1200 && e.meta.host === 'a.com', '清洗不正确')
  })

  console.log('\n== B. 配置快照 Diff 与回滚 ==')
  await test('diffText LCS：新增/删除/相同行计数与行号', () => {
    const d = SN.diffText('a\nb\nc\n', 'a\nB\nc\nd\n')
    eq(d.added, 2, 'added'); eq(d.removed, 1, 'removed')
    ok(d.lines.some(x => x.type === 'add' && x.text === 'B'), '缺少新增 B')
    ok(d.lines.some(x => x.type === 'del' && x.text === 'b'), '缺少删除 b')
    ok(d.lines.some(x => x.type === 'same' && x.text === 'a' && x.oldLine === 1 && x.newLine === 1), '相同行行号')
  })
  await test('diffText 空文本/纯新增/纯删除/CRLF 归一', () => {
    eq(SN.diffText('', 'x\ny').added, 2, '纯新增')
    eq(SN.diffText('x\ny', '').removed, 2, '纯删除')
    eq(SN.diffText('a\r\nb\r\n', 'a\nb\n').added, 0, 'CRLF 归一')
  })
  await test('compactDiffLines 折叠远处未变化行', () => {
    const lines = []
    for (let i = 0; i < 40; i++) lines.push({ type: 'same', text: 's' + i, oldLine: i + 1, newLine: i + 1 })
    lines[20] = { type: 'add', text: 'NEW', newLine: 21 }
    const out = SN.compactDiffLines(lines, 2)
    ok(out.length < 12, '应折叠: ' + out.length)
    ok(out.some(x => x.type === 'add' && x.text === 'NEW'), '保留变更行')
    ok(out.some(x => /省略/.test(x.text)), '有省略提示')
  })
  await test('SnapshotStore capture/list/diff/rollback/delete/prune', () => {
    const source = path.join(tmp, 'snap-src'); const ud = path.join(tmp, 'snap-ud')
    fs.mkdirSync(source, { recursive: true })
    fs.writeFileSync(path.join(source, 'settings.json'), '{"mode":"rule","mixedPort":7897}\n')
    fs.writeFileSync(path.join(source, 'config.yaml'), 'mode: rule\nport: 7897\n')
    const store = new SN.SnapshotStore(ud, source, 3)
    const a = store.capture('初始快照')
    ok(a.id && a.files.length === 2 && a.totalBytes > 0, 'capture 元数据')
    eq(store.list().length, 1, 'list')
    fs.writeFileSync(path.join(source, 'settings.json'), '{"mode":"global","mixedPort":7897}\n')
    const d = store.diff(a.id, 'current')
    eq(d.changedFiles, ['settings.json'], 'changedFiles')
    ok(d.added >= 1 && d.removed >= 1, 'diff 行数')
    const b = store.capture('改模式')
    const d2 = store.diff(a.id, b.id)
    eq(d2.changedFiles, ['settings.json'], '快照间 diff')
    const rb = store.rollback(a.id)
    ok(rb.ok && rb.restored.includes('settings.json'), '回滚成功')
    ok(rb.backupId && rb.backupId !== a.id, '回滚前自动快照')
    ok(fs.readFileSync(path.join(source, 'settings.json'), 'utf-8').includes('"rule"'), 'settings 已还原')
    const list = store.list()
    ok(list.length >= 3, '自动快照已创建')
    for (let i = 0; i < 3; i++) store.capture('p' + i)
    eq(store.list().length, 3, 'prune 上限')
    ok(store.remove(store.list()[0].id), 'delete')
    ok(!store.rollback('not-exist').ok, '不存在快照回滚失败')
  })
  await test('diffSnapshotFiles 处理新增/缺失文件', () => {
    const f = SN.diffSnapshotFiles({ 'settings.json': 'a\n' }, { 'settings.json': 'b\n', 'config.yaml': 'x\n' })
    eq(f.length, 2, '文件数')
    ok(f.find(x => x.name === 'config.yaml').changed, '新增文件应标记 changed')
    ok(f.find(x => x.name === 'settings.json').added === 1 && f.find(x => x.name === 'settings.json').removed === 1, '行数')
  })

  console.log('\n== C. 本机 CLI 控制通道（真实 Unix Socket） ==')
  let server = null; let sock = ''
  let state = { mode: 'rule', node: 'A' }
  let hits = []
  await test('parseControlRequest 解析 status/on/off/mode/node/unknown 与表单体', () => {
    eq(CS.parseControlRequest('GET', '/status').action, 'status', 'status')
    eq(CS.parseControlRequest('POST', '/on').action, 'on', 'on')
    eq(CS.parseControlRequest('POST', '/off').action, 'off', 'off')
    eq(CS.parseControlRequest('POST', '/mode?value=global').arg, 'global', 'mode query')
    const n = CS.parseControlRequest('POST', '/node', 'name=' + encodeURIComponent('香港 01'))
    ok(n.action === 'node' && n.arg === '香港 01', 'node form: ' + JSON.stringify(n))
    eq(CS.parseControlRequest('GET', '/nope').action, 'unknown', 'unknown')
    ok(!CS.parseControlRequest('POST', '/mode').arg, 'mode 空参数')
  })
  await test('控制服务支持 status/on/off/mode/node 与错误分支', async () => {
    sock = path.join(tmp, 'control.sock')
    server = CS.startControlServer(sock, {
      getStatus: () => ({ mode: state.mode, node: state.node, coreRunning: true, version: '0.9.4' }),
      on: () => { hits.push('on'); return { ok: true, message: 'on' } },
      off: () => { hits.push('off'); return { ok: true, message: 'off' } },
      setMode: (m) => { hits.push('mode:' + m); state.mode = m; return { ok: true, message: 'mode' } },
      selectNode: (n) => { if (n === '不存在') return { ok: false, message: '节点不存在' }; hits.push('node:' + n); state.node = n; return { ok: true, message: 'node' } }
    })
    await new Promise(r => server.once('listening', r))
    eq(fs.statSync(sock).mode & 0o777, 0o600, 'socket 应为 600')
    const ping = await request(sock, 'GET', '/ping'); ok(ping.body.ok && ping.body.service === 'imrocket', 'ping')
    const st = await request(sock, 'GET', '/status'); ok(st.body.ok && st.body.mode === 'rule' && st.body.node === 'A', 'status')
    eq((await request(sock, 'POST', '/on')).body.ok, true, 'on')
    eq((await request(sock, 'POST', '/off')).body.ok, true, 'off')
    const bad = await request(sock, 'POST', '/mode', 'value=weird'); eq(bad.status, 400, '非法模式 400')
    eq((await request(sock, 'POST', '/mode', 'value=global')).body.ok, true, 'mode')
    const n1 = await request(sock, 'POST', '/node', 'name=' + encodeURIComponent('香港 01')); eq(n1.body.ok, true, 'node')
    const n2 = await request(sock, 'POST', '/node', 'name=' + encodeURIComponent('不存在')); eq(n2.status, 500, '节点失败 500')
    eq((await request(sock, 'GET', '/what')).status, 404, '未知命令 404')
    eq(state.mode, 'global', 'state mode'); eq(state.node, '香港 01', 'state node')
    ok(hits.includes('on') && hits.includes('off'), '回调命中')
  })
  await test('真实 resources/bin/imrocket 脚本：status / mode / node / 非法参数', async () => {
    const cli = path.join(base, 'resources', 'bin', 'imrocket')
    ok(fs.existsSync(cli), 'CLI 脚本存在')
    ok((fs.statSync(cli).mode & 0o111) !== 0, 'CLI 应可执行')
    const env = { ...process.env, IMROCKET_SOCKET: sock, IMROCKET_TIMEOUT: '5' }
    const r0 = await runCli(cli, ['status'], env)
    eq(r0.code, 0, 'CLI status 退出码: ' + r0.stderr)
    const j = JSON.parse(r0.stdout.trim()); ok(j.ok && j.mode === 'global' && j.node === '香港 01', 'CLI status: ' + r0.stdout)
    const r1 = await runCli(cli, ['mode', 'direct'], env)
    const m = JSON.parse(r1.stdout.trim()); ok(r1.code === 0 && m.ok && state.mode === 'direct', 'CLI mode: ' + r1.stdout + r1.stderr)
    const r2 = await runCli(cli, ['node', '节点 B'], env)
    const n = JSON.parse(r2.stdout.trim()); ok(r2.code === 0 && n.ok && state.node === '节点 B', 'CLI node 中文/空格: ' + r2.stdout + r2.stderr)
    const rb = await runCli(cli, ['mode', 'bogus'], env)
    eq(rb.code, 2, '非法 mode 退出码 2')
    const rm = await runCli(cli, ['status'], { ...env, IMROCKET_SOCKET: path.join(tmp, 'nope.sock') })
    eq(rm.code, 1, '应用未运行退出码 1')
  })
  await test('CLI 脚本打包清单包含 resources/bin/imrocket', () => {
    const yml = fs.readFileSync(path.join(base, 'electron-builder.yml'), 'utf-8')
    ok(/from: resources\/bin[\s\S]*to: bin/.test(yml), 'universal 配置应携带 bin 目录')
    for (const arch of ['x64', 'arm64']) {
      const y = fs.readFileSync(path.join(base, 'electron-builder.' + arch + '.yml'), 'utf-8')
      ok(y.includes('from: build/bin-' + arch), arch + ' 配置应使用精简 bin')
    }
    const prep = fs.readFileSync(path.join(base, 'scripts', 'prepare-arch-bins.cjs'), 'utf-8')
    ok(prep.includes("'imrocket'"), 'prepare-arch-bins 应复制 imrocket CLI')
  })
  if (server) { try { server.close() } catch {} }
  console.log('\n==============================')
  console.log('PASS=' + (pass + fail) + ' FAIL=' + fail + ' TOTAL=' + (pass + fail))
  process.exit(fail ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
