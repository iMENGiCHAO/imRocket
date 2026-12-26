'use strict'
/* 订阅编辑与解析健壮性：元信息编辑（名称/链接/UA/请求头）、未知协议过滤与明确报错、类型大小写与 Mieru 端口区间归一 */
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), esbuild = require('esbuild'), vm = require('node:vm')
const ROOT = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(c, m) { if (c) pass++; else { fail++; console.error('FAIL ' + m) } }
function loadTs(rel, ud) {
  const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const m = { exports: {} }
  vm.runInThisContext('(function(exports,module,require){' + out + '\n})')(m.exports, m, (id) => id === 'electron' ? { app: { isPackaged: false, getPath: () => ud, getAppPath: () => ROOT, getName: () => 'iMrocket' } } : require(id))
  return m.exports
}
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'imrocket-submeta-'))
fs.writeFileSync(path.join(D, 'settings.json'), JSON.stringify({ mode: 'rule', mixedPort: 0, controllerPort: 0, kernel: 'mihomo' }))
const content = '# local\nproxies:\n  - name: N1\n    type: ss\n    server: 1.2.3.4\n    port: 8388\n    cipher: aes-128-gcm\n    password: p\n'
fs.writeFileSync(path.join(D, 'subscriptions.json'), JSON.stringify([
  { id: 's1', name: '旧名称', url: 'https://old.example.com/sub', content, nodeCount: 1, lastError: 'bad', failCount: 2, lastAttemptAt: '2026-01-01T00:00:00.000Z' },
  { id: 'local', name: '本地订阅', content, nodeCount: 1 }
]))
const sub = loadTs('src/main/subscription.ts', D)
const ops = loadTs('src/main/sub-ops.ts', D)
const read = () => JSON.parse(fs.readFileSync(path.join(D, 'subscriptions.json'), 'utf8'))

// 名称编辑：保留链接、正文与节点数
let r = ops.updateSubscriptionMetaCore({ id: 's1', name: '  新名称  ' })
ok(r.ok && r.sub.name === '新名称', '编辑名称成功并去除首尾空白')
let s1 = read().find(x => x.id === 's1')
ok(s1.url === 'https://old.example.com/sub' && s1.content === content && s1.nodeCount === 1, '只改名称不影响链接 / 正文 / 节点数')
// 链接编辑：清掉旧失败退避，正文仍保留到下次刷新
r = ops.updateSubscriptionMetaCore({ id: 's1', name: '新名称', url: 'https://new.example.com/sub' })
s1 = read().find(x => x.id === 's1')
ok(s1.url === 'https://new.example.com/sub' && !s1.lastError && !s1.failCount && !s1.lastAttemptAt, '改订阅链接后清理旧错误与失败退避')
ok(s1.content === content, '改链接不立即清空已有节点正文')
// 本地订阅允许清空链接
r = ops.updateSubscriptionMetaCore({ id: 'local', name: '本地订阅', url: '' })
ok(!read().find(x => x.id === 'local').url && read().find(x => x.id === 'local').content === content, '本地订阅可清空链接且保留节点内容')
// 校验
let threw = ''
try { ops.updateSubscriptionMetaCore({ id: 's1', name: '   ', url: '' }) } catch (e) { threw = e.message }
ok(/名称不能为空/.test(threw), '空名称被拒绝')
threw = ''
try { ops.updateSubscriptionMetaCore({ id: 's1', name: 'x', url: 'ftp://x.com/sub' }) } catch (e) { threw = e.message }
ok(/http/.test(threw), '非 http(s) 链接被拒绝')
threw = ''
try { ops.updateSubscriptionMetaCore({ id: 's1', name: 'x', url: 'https://a.com/sub path' }) } catch (e) { threw = e.message }
ok(/空格|换行/.test(threw), '含空格换行的链接被拒绝')
threw = ''
try { ops.updateSubscriptionMetaCore({ id: 's1', name: 'x', url: 'https://' }) } catch (e) { threw = e.message }
ok(/格式不正确/.test(threw), '缺少主机名的链接被拒绝')
threw = ''
try { ops.updateSubscriptionMetaCore({ id: 'nope', name: 'x' }) } catch (e) { threw = e.message }
ok(/不存在/.test(threw), '不存在的订阅报错')
// UA 与请求头
r = ops.updateSubscriptionMetaCore({ id: 's1', name: '新名称', url: 'https://new.example.com/sub', userAgent: 'UA-Test/1.0', headers: { 'X-Device': 'abc' } })
s1 = read().find(x => x.id === 's1')
ok(s1.userAgent === 'UA-Test/1.0' && s1.headers && s1.headers['X-Device'] === 'abc', '订阅级 UA 与请求头可保存')
r = ops.updateSubscriptionMetaCore({ id: 's1', name: '新名称', url: 'https://new.example.com/sub', userAgent: '', headers: {} })
s1 = read().find(x => x.id === 's1')
ok(!s1.userAgent && !s1.headers, 'UA 与请求头留空可清除')

// 解析白名单：未知协议不进入节点列表并给出明确报错
const yamlBad = 'proxies:\n  - { name: A, type: Juicity, server: 1.2.3.4, port: 443 }\n  - { name: B, type: Brook, server: 1.2.3.4, port: 443 }\n'
threw = ''
try { sub.parseSubscriptionText(yamlBad) } catch (e) { threw = e.message }
ok(/暂不支持/.test(threw) && /juicity/.test(threw) && /brook/.test(threw), '仅含不支持协议时明确报出协议名：' + threw)
const yamlMix = 'proxies:\n  - { name: A, type: Juicity, server: 1.2.3.4, port: 443 }\n  - { name: B, type: VLESS, server: 2.2.2.2, port: 443, uuid: 11111111-1111-1111-1111-111111111111 }\n'
const mix = sub.parseSubscriptionText(yamlMix)
ok(mix.proxies.length === 1 && mix.proxies[0].name === 'B' && mix.proxies[0].type === 'vless', '混合订阅过滤未知协议并小写化合法类型')
const mieru = sub.parseSubscriptionText('proxies:\n  - { name: M, type: Mieru, server: 2.2.2.2, port: 443, transport: tcp, username: u, password: p, port-range: "10000 : 20000" }\n')
ok(mieru.proxies.length === 1 && mieru.proxies[0].type === 'mieru' && mieru.proxies[0]['port-range'] === '10000-20000' && mieru.proxies[0].port === undefined, 'Mieru 冒号端口区间归一为连字符且去掉冲突的 port')
// worker 接线
const workerSrc = fs.readFileSync(path.join(ROOT, 'src/worker/index.ts'), 'utf8')
ok(workerSrc.includes("cmd === 'update-sub-meta'") && workerSrc.includes('updateSubscriptionMetaCore'), 'worker 提供 update-sub-meta 命令')
ok(workerSrc.includes("cmd === 'list-nodes'") && workerSrc.includes('proxyMeta(loadSubs())'), 'worker 提供离线 list-nodes 命令')
const engSrc = fs.readFileSync(path.join(ROOT, 'native/shell/Engine.swift'), 'utf8')
ok(engSrc.includes('} else if !self.coreRunning {') && engSrc.includes('self.runWorkerRaw(["list-nodes"], timeout: 30)'), '原生 fetchNodes 在未连接时回退到离线节点列表，导入后立即可见')
fs.rmSync(D, { recursive: true, force: true })
console.log('PASS=' + pass + ' FAIL=' + fail)
process.exit(fail ? 1 : 0)
