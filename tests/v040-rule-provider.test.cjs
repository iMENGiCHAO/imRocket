#!/usr/bin/env node
/* v0.4.0：rule-provider 下载校验、条件请求、失败保留旧缓存、退避调度与 file 类型配置生成 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tsNode = req('typescript')
const yaml = req('js-yaml')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-rp-'))
const out = path.join(tmp, 'rule-provider.cjs')
esbuild.buildSync({ entryPoints: [path.join(base, 'src/main/rule-provider.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: out })
const rp = require(out)

let pass = 0, fail = 0
const failures = []
const tests = []
function test(name, fn) { tests.push([name, fn]) }
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }

process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })

// ---- 本地真实 HTTP 测试服务 ----
const YAML_V1 = 'payload:\n  - DOMAIN-SUFFIX,example.com\n  - IP-CIDR,1.1.1.0/24,no-resolve\n'
const YAML_V2 = 'payload:\n  - DOMAIN-SUFFIX,example.com\n  - DOMAIN-SUFFIX,example.org\n  - DOMAIN-KEYWORD,ads\n'
const LM = 'Mon, 01 Jan 2024 00:00:00 GMT'
let version = 1
const reqLog = []
let always304Hits = 0
const server = http.createServer((req2, res2) => {
  const url = new URL(req2.url, 'http://127.0.0.1')
  reqLog.push({ path: url.pathname, headers: { ...req2.headers } })
  const send = (code, headers, body) => {
    res2.writeHead(code, headers)
    res2.end(body || '')
  }
  if (url.pathname === '/classical.yaml') {
    const etag = version === 1 ? '"v1"' : '"v2"'
    const body = version === 1 ? YAML_V1 : YAML_V2
    if (req2.headers['if-none-match'] === etag) return send(304, { ETag: etag, 'Last-Modified': LM })
    return send(200, { ETag: etag, 'Last-Modified': LM, 'Content-Type': 'text/yaml' }, body)
  }
  if (url.pathname === '/html') return send(200, { 'Content-Type': 'text/html' }, '<!doctype html><html><body>blocked</body></html>')
  if (url.pathname === '/err500') return send(500, { 'Content-Type': 'text/plain' }, 'server exploded')
  if (url.pathname === '/notfound') return send(404, {}, 'nope')
  if (url.pathname === '/large-cl') {
    const body = 'payload:\n  - DOMAIN,' + 'a'.repeat(600) + '.com\n'
    return send(200, { 'Content-Length': Buffer.byteLength(body) }, body)
  }
  if (url.pathname === '/large-stream') {
    res2.writeHead(200, { 'Content-Type': 'text/yaml' })
    let i = 0
    const timer = setInterval(() => {
      try { res2.write('payload:\n  - DOMAIN-KEYWORD,block' + i + '\n'); i++ } catch { clearInterval(timer) }
      if (i >= 20) { clearInterval(timer); try { res2.end() } catch {} }
    }, 2)
    return
  }
  if (url.pathname === '/slow') {
    const timer = setTimeout(() => { try { if (!res2.destroyed) res2.end(YAML_V1) } catch {} }, 1500)
    timer.unref?.()
    return
  }
  if (url.pathname === '/badcidr') return send(200, {}, 'payload:\n  - 999.1.1.1/33\n')
  if (url.pathname === '/always304') { always304Hits++; return send(304, {}, '') }
  return send(404, {}, 'not found')
})

function hash(s) { return crypto.createHash('sha256').update(Buffer.from(s)).digest('hex') }
function noTemp(dir) {
  try { return fs.readdirSync(dir).filter(n => n.startsWith('.')).length === 0 } catch { return true }
}

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const U = `http://127.0.0.1:${port}`
  const userData = fs.mkdtempSync(path.join(tmp, 'ud-'))

  console.log('\n== A. 内容解析与按 behavior 校验 ==')
  test('classical/domain/ipcidr 合法 payload 通过并统计条目，忽略空行与注释', () => {
    const a = rp.validateRuleProviderContent(YAML_V1, 'classical')
    ok(a.ok, a.reason); eq(a.entries.length, 2)
    const b = rp.validateRuleProviderContent('payload:\n  - example.com\n  - "+.google.com"\n  # comment\n  - ads.example.net\n', 'domain')
    ok(b.ok, b.reason); eq(b.entries.length, 3)
    const c = rp.validateRuleProviderContent('payload:\n  - 1.1.1.0/24\n  - 2001:db8::/32\n  - 10.0.0.1\n', 'ipcidr')
    ok(c.ok, c.reason); eq(c.entries.length, 3)
    const flat = rp.validateRuleProviderContent('- DOMAIN,a.com\n- DOMAIN,b.com\n', 'classical')
    ok(flat.ok, flat.reason); eq(flat.entries.length, 2)
  })
  test('HTML 错误页、空内容、非 payload 结构、非字符串条目、二进制内容被拒绝', () => {
    for (const [text, label] of [
      ['<!doctype html><html><body>blocked</body></html>', 'HTML'],
      ['', '空内容'],
      ['   \n  ', '纯空白'],
      ['just a string', '非列表'],
      ['payload: [1, 2, 3]', '非字符串条目'],
      ['payload:\n  - DOMAIN,a.com\n\u0000', '二进制'],
      ['payload:\n  - DOMAIN,a.com\n  - {a: b}\n', '对象条目']
    ]) {
      const r = rp.validateRuleProviderContent(text, 'classical')
      ok(!r.ok, label + ' 应被拒绝: ' + JSON.stringify(r))
    }
  })
  test('ipcidr 非法网段、domain 非法空白、classical 缺类型前缀均被拒绝', () => {
    let r = rp.validateRuleProviderContent('payload:\n  - 999.1.1.1/33\n', 'ipcidr')
    ok(!r.ok && /ipcidr/.test(r.reason), '非法 CIDR 未拒绝: ' + JSON.stringify(r))
    r = rp.validateRuleProviderContent('payload:\n  - bad domain.com\n', 'domain')
    ok(!r.ok && /domain/.test(r.reason), '非法域名条目未拒绝')
    r = rp.validateRuleProviderContent('payload:\n  - example.com\n', 'classical')
    ok(!r.ok && /classical/.test(r.reason), 'classical 无类型前缀未拒绝: ' + JSON.stringify(r))
  })

  console.log('\n== B. 下载、校验、原子替换与条件请求 ==')
  let v1
  test('首次下载成功：落盘 0600、SHA-256/字节/条目/ETag 元数据准确、无临时文件残留', async () => {
    const r = await rp.updateRuleProviderFile({ userData, name: 'classic', url: U + '/classical.yaml', behavior: 'classical', now: 1700000000000 })
    v1 = r
    ok(r.ok, r.reason)
    eq(r.status, 'updated'); eq(r.httpStatus, 200); eq(r.entries, 2); eq(r.bytes, Buffer.byteLength(YAML_V1))
    eq(r.sha256, hash(YAML_V1)); eq(r.etag, '"v1"'); eq(r.lastModified, LM)
    eq(r.keptOld, false); eq(r.hasOld, true); eq(r.updatedAt, new Date(1700000000000).toISOString())
    const f = rp.ruleSetPath(userData, 'classic')
    eq(fs.readFileSync(f, 'utf-8'), YAML_V1)
    eq(fs.statSync(f).mode & 0o777, 0o600)
    ok(noTemp(rp.ruleSetDir(userData)), '残留临时文件')
    const first = reqLog[reqLog.length - 1]
    ok(/clash-verge/.test(first.headers['user-agent'] || ''), '缺少请求 UA')
    ok(!first.headers['if-none-match'], '首次请求不应带 If-None-Match')
  })
  test('带 ETag/Last-Modified 再次更新走条件请求，304 保留缓存且不重写文件', async () => {
    const before = fs.statSync(rp.ruleSetPath(userData, 'classic')).mtimeMs
    const r = await rp.updateRuleProviderFile({ userData, name: 'classic', url: U + '/classical.yaml', behavior: 'classical', etag: v1.etag, lastModified: v1.lastModified, sha256: v1.sha256, bytes: v1.bytes, entries: v1.entries, updatedAt: v1.updatedAt, now: 1700000060000 })
    ok(r.ok, r.reason)
    eq(r.status, 'not-modified'); eq(r.httpStatus, 304); eq(r.sha256, v1.sha256); eq(r.bytes, v1.bytes); eq(r.updatedAt, v1.updatedAt)
    eq(r.keptOld, false); eq(r.hasOld, true)
    eq(fs.statSync(rp.ruleSetPath(userData, 'classic')).mtimeMs, before, '304 不应触碰缓存文件')
    const last = reqLog[reqLog.length - 1]
    eq(last.headers['if-none-match'], '"v1"'); eq(last.headers['if-modified-since'], LM)
  })
  test('远端版本变化（ETag 更新）后拉取新内容并原子替换，摘要与条目随之更新', async () => {
    version = 2
    const r = await rp.updateRuleProviderFile({ userData, name: 'classic', url: U + '/classical.yaml', behavior: 'classical', etag: v1.etag, lastModified: v1.lastModified, sha256: v1.sha256, bytes: v1.bytes, entries: v1.entries, updatedAt: v1.updatedAt, now: 1700000120000 })
    ok(r.ok, r.reason)
    eq(r.status, 'updated'); eq(r.etag, '"v2"'); eq(r.entries, 3); eq(r.sha256, hash(YAML_V2))
    ok(r.sha256 !== v1.sha256, '新内容摘要应变化')
    eq(fs.readFileSync(rp.ruleSetPath(userData, 'classic'), 'utf-8'), YAML_V2)
    ok(noTemp(rp.ruleSetDir(userData)), '残留临时文件')
    v1 = r
  })

  console.log('\n== C. 各类失败必须保留旧缓存 ==')
  test('返回 HTML 错误页（200）→ 格式校验失败，旧文件逐字节保留', async () => {
    const r = await rp.updateRuleProviderFile({ userData, name: 'classic', url: U + '/html', behavior: 'classical', etag: v1.etag, sha256: v1.sha256, now: 1700000180000 })
    ok(!r.ok); eq(r.status, 'failed'); eq(r.httpStatus, 200); eq(r.keptOld, true); eq(r.hasOld, true)
    ok(/格式校验失败/.test(r.reason), r.reason)
    eq(fs.readFileSync(rp.ruleSetPath(userData, 'classic'), 'utf-8'), YAML_V2, '失败后旧文件被破坏')
    ok(noTemp(rp.ruleSetDir(userData)), '失败时残留临时文件')
    ok(reqLog[reqLog.length - 1].headers['if-none-match'] === '"v2"', '重试更新未带旧 ETag')
  })
  test('HTTP 500 / 404 → 失败并报告状态码，旧文件保留', async () => {
    for (const [p, code] of [['/err500', 500], ['/notfound', 404]]) {
      const r = await rp.updateRuleProviderFile({ userData, name: 'classic', url: U + p, behavior: 'classical' })
      ok(!r.ok); eq(r.status, 'failed'); eq(r.httpStatus, code); eq(r.keptOld, true)
      ok(r.reason.includes('HTTP ' + code), r.reason)
      eq(fs.readFileSync(rp.ruleSetPath(userData, 'classic'), 'utf-8'), YAML_V2)
    }
  })
  test('Content-Length 超限与流式分块超限都被中止，旧文件保留', async () => {
    let r = await rp.updateRuleProviderFile({ userData, name: 'classic', url: U + '/large-cl', behavior: 'classical', maxBytes: 120 })
    ok(!r.ok); ok(/大小上限/.test(r.reason), r.reason); eq(r.keptOld, true)
    r = await rp.updateRuleProviderFile({ userData, name: 'classic', url: U + '/large-stream', behavior: 'classical', maxBytes: 120 })
    ok(!r.ok); ok(/大小上限/.test(r.reason), r.reason); eq(r.keptOld, true)
    eq(fs.readFileSync(rp.ruleSetPath(userData, 'classic'), 'utf-8'), YAML_V2)
  })
  test('请求超时被中止并返回「请求超时」，旧文件保留', async () => {
    const t0 = Date.now()
    const r = await rp.updateRuleProviderFile({ userData, name: 'classic', url: U + '/slow', behavior: 'classical', timeoutMs: 70 })
    const spent = Date.now() - t0
    ok(!r.ok); eq(r.status, 'failed'); ok(/请求超时/.test(r.reason), r.reason); eq(r.keptOld, true)
    ok(spent < 900, '超时未及时中止，耗时 ' + spent + 'ms')
    eq(fs.readFileSync(rp.ruleSetPath(userData, 'classic'), 'utf-8'), YAML_V2)
  })
  test('ipcidr 规则集返回非法网段被拒绝，不创建/覆盖缓存', async () => {
    const r = await rp.updateRuleProviderFile({ userData, name: 'badip', url: U + '/badcidr', behavior: 'ipcidr' })
    ok(!r.ok); ok(/格式校验失败/.test(r.reason), r.reason); eq(r.hasOld, false); eq(r.keptOld, false)
    ok(!fs.existsSync(rp.ruleSetPath(userData, 'badip')), '非法内容不应落盘')
  })
  test('无旧缓存却收到 304：无条件重试一次后失败，不产生死循环或空文件', async () => {
    always304Hits = 0
    const r = await rp.updateRuleProviderFile({ userData, name: 'nocache', url: U + '/always304', behavior: 'classical', etag: '"ghost"' })
    ok(!r.ok); ok(/304/.test(r.reason), r.reason); eq(r.keptOld, false); eq(always304Hits, 2)
    ok(!fs.existsSync(rp.ruleSetPath(userData, 'nocache')))
  })
  test('非法名称（路径穿越）与非法 URL 被拒绝，不写任何文件', async () => {
    const r1 = await rp.updateRuleProviderFile({ userData, name: '../evil', url: U + '/classical.yaml' })
    ok(!r1.ok && /名称不合法/.test(r1.reason), r1.reason)
    ok(!fs.existsSync(path.join(userData, 'evil.yaml')) && !fs.existsSync(path.join(path.dirname(userData), 'evil.yaml')))
    const r2 = await rp.updateRuleProviderFile({ userData, name: 'ftpbad', url: 'ftp://example.com/a.yaml' })
    ok(!r2.ok && /http\/https/.test(r2.reason), r2.reason)
    const r3 = await rp.updateRuleProviderFile({ userData, name: 'noturl', url: 'not a url' })
    ok(!r3.ok && /地址无效/.test(r3.reason), r3.reason)
  })

  console.log('\n== D. 间隔 / 失败退避 / 缓存缺失判定 ==')
  test('退避间隔：成功按 interval，失败 5 分钟起翻倍，最高 6 小时', () => {
    eq(rp.ruleProviderRetryDelayMs(0, 86400), 86400000)
    eq(rp.ruleProviderRetryDelayMs(1, 60), 300000)
    eq(rp.ruleProviderRetryDelayMs(2, 60), 600000)
    eq(rp.ruleProviderRetryDelayMs(3, 60), 1200000)
    eq(rp.ruleProviderRetryDelayMs(10, 60), 21600000)
    eq(rp.ruleProviderRetryDelayMs(1, 86400), 21600000)
  })
  test('isRuleProviderDue / ruleProviderNeedsRefresh 覆盖未尝试、缓存缺失、缺摘要、到期与退避', () => {
    const now = 1700001000000
    const p = { name: 'classic', url: U + '/classical.yaml', enabled: true, interval: 60, lastAttemptAt: new Date(now - 30000).toISOString(), failCount: 0, sha256: 'abc' }
    ok(rp.ruleProviderNeedsRefresh(p, userData, now) === false, '缓存正常且未到期不应刷新')
    ok(rp.ruleProviderNeedsRefresh(p, userData, now + 31000) === true, '到期应刷新')
    ok(rp.ruleProviderNeedsRefresh({ ...p, sha256: '' }, userData, now) === true, '缺校验摘要应刷新')
    ok(rp.ruleProviderNeedsRefresh({ ...p, name: 'missingcache' }, userData, now) === true, '缓存文件缺失应刷新')
    ok(rp.ruleProviderNeedsRefresh({ ...p, enabled: false }, userData, now + 999999) === false, '停用不刷新')
    ok(rp.ruleProviderNeedsRefresh({ ...p, lastAttemptAt: '' }, userData, now) === true, '从未尝试应刷新')
    ok(rp.ruleProviderNeedsRefresh({ ...p, bytes: 999999 }, userData, now) === true, '缓存大小与元数据不一致应刷新')
    const failed = { ...p, failCount: 2, lastAttemptAt: new Date(now).toISOString() }
    eq(rp.isRuleProviderDue(failed, now + 599000), false, '退避期内不应重试')
    eq(rp.isRuleProviderDue(failed, now + 600000), true, '退避到期应重试')
    eq(rp.isRuleProviderDue({ ...p, lastAttemptAt: 'bad-date' }, now), true, '坏时间应视为到期')
  })

  console.log('\n== E. buildConfig：已校验缓存用 file，未校验回退 http ==')
  const work = fs.mkdtempSync(path.join(tmp, 'cfg-'))
  const userData2 = path.join(work, 'ud')
  fs.mkdirSync(path.join(userData2, 'ruleset'), { recursive: true })
  fs.writeFileSync(path.join(userData2, 'ruleset', 'ads.yaml'), YAML_V1)
  try { fs.symlinkSync(path.join(base, 'node_modules'), path.join(work, 'node_modules'), 'dir') } catch {}
  fs.writeFileSync(path.join(work, 'electron-stub.js'), "module.exports={app:{getPath:()=>" + JSON.stringify(userData2) + "}}\n")
  for (const d of ['defaults', 'hosts', 'module', 'ruletypes', 'share-protocols', 'script', 'atomic-file', 'dns-advanced', 'request-options', 'rule-provider', 'tls-fingerprint']) {
    const src = fs.readFileSync(path.join(base, 'src/main/' + d + '.ts'), 'utf-8').replace(/from 'electron'/g, "from './electron-stub'")
    fs.writeFileSync(path.join(work, d + '.js'), tsNode.transpileModule(src, { compilerOptions: { module: tsNode.ModuleKind.CommonJS, target: tsNode.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)
  }
  const subSrc = fs.readFileSync(path.join(base, 'src/main/subscription.ts'), 'utf-8').replace(/from 'electron'/g, "from './electron-stub'")
  fs.writeFileSync(path.join(work, 'subscription.js'), tsNode.transpileModule(subSrc, { compilerOptions: { module: tsNode.ModuleKind.CommonJS, target: tsNode.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)
  const sub = require(path.join(work, 'subscription.js'))
  const BASE = { mode: 'rule', mixedPort: 7897, autoRename: false, dns: {}, groups: [], customRules: [], scenes: [], currentScene: 'daily' }
  const mk = (extra) => ({ ...BASE, ruleProviders: [{ id: 'r1', name: 'ads', url: 'https://example.com/ads.yaml', behavior: 'classical', interval: 3600, target: 'PROXY', enabled: true, ...extra }] })
  test('缓存大小与元数据不一致 → 回退 type=http（不信任内容不符的缓存）', () => {
    const cfg = yaml.load(sub.buildConfig([], [], mk({ sha256: 'a'.repeat(64), bytes: 999999 })))
    eq(cfg['rule-providers'].ads.type, 'http')
  })
  test('有校验摘要且缓存存在 → type=file + format=yaml，不再让内核走网络', () => {
    const cfg = yaml.load(sub.buildConfig([], [], mk({ sha256: 'a'.repeat(64), bytes: Buffer.byteLength(YAML_V1), entries: 2, updatedAt: '2026-12-21T00:00:00.000Z' })))
    const p = cfg['rule-providers'].ads
    eq(p.type, 'file'); eq(p.path, './ruleset/ads.yaml'); eq(p.format, 'yaml'); eq(p.behavior, 'classical')
    ok(!('url' in p) && !('proxy' in p) && !('interval' in p), 'file 类型不应带 url/proxy/interval: ' + JSON.stringify(p))
    ok(cfg.rules.includes('RULE-SET,ads,PROXY'), '缺 RULE-SET 引用规则')
  })
  test('无校验摘要（旧数据/旧缓存）→ 回退 type=http 且 proxy=DIRECT', () => {
    const cfg = yaml.load(sub.buildConfig([], [], mk({})))
    const p = cfg['rule-providers'].ads
    eq(p.type, 'http'); eq(p.url, 'https://example.com/ads.yaml'); eq(p.path, './ruleset/ads.yaml'); eq(p.proxy, 'DIRECT'); eq(p.interval, 3600)
  })
  test('有摘要但缓存文件丢失 → 回退 type=http（避免内核启动时引用不存在文件）', () => {
    const cfg = yaml.load(sub.buildConfig([], [], mk({ name: 'gone', sha256: 'b'.repeat(64) })))
    eq(cfg['rule-providers'].gone.type, 'http')
  })
  test('停用规则集不注入配置也不生成 RULE-SET 规则', () => {
    const cfg = yaml.load(sub.buildConfig([], [], mk({ enabled: false, sha256: 'a'.repeat(64) })))
    ok(!cfg['rule-providers'] || !cfg['rule-providers'].ads, '停用规则集不应注入')
    ok(!(cfg.rules || []).some(r => r.startsWith('RULE-SET,ads')), '停用规则集不应生成引用规则')
  })
  test('真实 mihomo -t 接受 file 类型规则集配置（本机二进制可用时）', () => {
    const bin = path.join(base, 'resources/bin', process.arch === 'arm64' ? 'mihomo-arm64' : 'mihomo-x64')
    if (process.platform !== 'darwin' || !fs.existsSync(bin)) return
    for (const n of ['ASN.mmdb', 'country.mmdb', 'geosite.dat']) {
      try { fs.copyFileSync(path.join(base, 'resources/geo', n), path.join(userData2, n)) } catch { /* 缺少内置库时仍尝试 */ }
    }
    const text = sub.buildConfig([], [], mk({ sha256: 'a'.repeat(64), target: 'DIRECT' }))
    const cfgFile = path.join(userData2, 'config.yaml')
    fs.writeFileSync(cfgFile, text)
    const res = spawnSync(bin, ['-t', '-d', userData2, '-f', cfgFile], { encoding: 'utf-8', timeout: 15000 })
    ok(res.status === 0, 'mihomo -t 失败: ' + (res.stdout || '') + (res.stderr || ''))
    ok(/test is successful/.test(String(res.stdout) + String(res.stderr)), 'mihomo 未输出测试成功')
  })

  console.log('\n== F. 主进程 / 界面 / 门禁接线 ==')
  test('index.ts：更新走校验下载、失败保留旧缓存、自动调度启动/唤醒/恢复/退出清理完整', () => {
    const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
    ok(idx.includes("from './rule-provider'"), '缺 rule-provider 导入')
    ok(idx.includes('updateRuleProviderFile({'), '未调用校验下载')
    const upd = idx.slice(idx.indexOf("ipcMain.handle('ruleProviders:update'"), idx.indexOf("ipcMain.handle('ruleProviders:preview'"))
    ok(upd.includes('runRuleProviderUpdate(name)'), 'update handler 未复用校验更新')
    ok(!upd.includes('/providers/rules/'), 'update handler 仍直接 PUT 内核接口')
    const add = idx.slice(idx.indexOf("ipcMain.handle('ruleProviders:add'"), idx.indexOf("ipcMain.handle('ruleProviders:remove'"))
    ok(add.indexOf('updateRuleProviderFile') < add.indexOf('saveSettings(s)'), 'add 应先下载校验成功再保存设置')
    ok(add.includes("throw new Error('规则集拉取校验失败：'"), 'add 校验失败应拒绝添加')
    ok(idx.includes('cur.lastError = res.reason') && idx.includes('cur.failCount = Math.min(100'), '失败未记录原因/失败计数')
    ok(idx.includes('if (res.status === \'updated\')') && idx.includes('cur.sha256 = res.sha256'), '成功未写入校验元数据')
    ok(idx.includes('cur.etag = res.etag') && idx.includes('cur.lastModified = res.lastModified'), '成功未保存 ETag/Last-Modified')
    ok(idx.includes('await applyConfigHot()'), '更新成功未热重载')
    const resumeAt = idx.indexOf("powerMonitor.on('resume'")
    const ready = idx.slice(resumeAt, resumeAt + 600)
    ok(resumeAt > 0 && ready.includes('scheduleRuleProviderPass(3000)') && ready.includes('startRuleProviderTimer()'), '启动/唤醒未接入规则集调度')
    ok(idx.includes('scheduleRuleProviderPass(1500)'), '恢复备份后未补拉规则集缓存')
    const quit = idx.slice(idx.indexOf("app.on('before-quit'"), idx.indexOf("for (const sig of"))
    ok(quit.includes('stopRuleProviderTimer()'), '退出未清理调度定时器')
    ok(idx.includes('ruleProviderTimer.unref?.()') && idx.includes('ruleProviderKick.unref?.()'), '定时器未 unref 释放事件循环')
  })
  test('RulesView：展示校验元数据与「已保留旧缓存」失败状态，更新按钮有加载态', () => {
    const v = fs.readFileSync(path.join(base, 'src/renderer/src/views/RulesView.vue'), 'utf-8')
    ok(v.includes('verifyMeta(p)') && v.includes('SHA-256 '), '未展示校验摘要/大小/时间')
    ok(v.includes('p.lastError') && v.includes('更新失败，已保留旧缓存：'), '未展示失败保留旧缓存状态')
    ok(v.includes('providerBusy') && v.includes("{{ providerBusy === p.name ? '…' : '更新' }}"), '更新按钮缺加载态')
    ok(v.includes("r?.ok") && v.includes("r.status === 'not-modified'") && v.includes('已保留旧缓存'), '未区分更新结果提示')
    ok(v.includes("watch(tab, (v) => { if (v === 'providers') void loadProviders() })"), '切入规则集页未刷新列表')
  })
  test('run-all.sh 已纳入 v040 套件', () => {
    const sh = fs.readFileSync(path.join(base, 'tests/run-all.sh'), 'utf-8')
    ok(sh.includes('v040-rule-provider'), '未登记 v040-rule-provider')
  })

  for (const [name, fn] of tests) {
    try { await fn(); pass++; console.log('  PASS ' + name) }
    catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
  }
  try { server.closeAllConnections?.() } catch {}
  await new Promise((resolve) => server.close(resolve))
  console.log('\n==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
}
main().catch((e) => { console.error(e); process.exit(1) })
