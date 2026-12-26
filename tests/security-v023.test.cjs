/* v0.2.3 安全加固：控制器密钥 / 0600 落盘 / 脚本沙箱逃逸 / 外部 Scheme 确认 / MITM 缓冲上限 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (a !== b) throw new Error((msg || 'not equal') + ': ' + JSON.stringify(a) + ' !== ' + JSON.stringify(b)) }
function test(name, fn) { try { fn(); pass++; console.log('  PASS ' + name) } catch (e) { fail++; console.log('  FAIL ' + name + ' -> ' + e.message) } }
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

console.log('\n== A. 控制器密钥 ==')
const ca = loadBundle('src/main/controller-auth.ts')
test('首次生成 64 位 hex 密钥，文件 0600，重复读取保持稳定', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir-ca-'))
  const s1 = ca.ensureControllerSecret(dir)
  ok(/^[a-f0-9]{64}$/.test(s1), 'secret=' + s1.slice(0, 8))
  const mode = fs.statSync(path.join(dir, ca.CONTROLLER_SECRET_FILE)).mode & 0o777
  eq(mode, 0o600, 'controller.secret mode')
  eq(ca.ensureControllerSecret(dir), s1, '重复读取应稳定')
  fs.rmSync(dir, { recursive: true, force: true })
})
test('损坏/过短密钥文件自动重新生成而不是沿用', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir-ca-'))
  fs.writeFileSync(path.join(dir, ca.CONTROLLER_SECRET_FILE), 'short')
  const s = ca.ensureControllerSecret(dir)
  ok(/^[a-f0-9]{64}$/.test(s))
  fs.rmSync(dir, { recursive: true, force: true })
})
test('鉴权头拼装正确，空密钥不产生 Authorization', () => {
  eq(ca.controllerAuthHeaders('abc')['Authorization'], 'Bearer abc')
  eq(Object.keys(ca.controllerAuthHeaders('')).length, 0)
})
test('buildConfig 仅在内存 settings 带密钥时写出 secret 字段', () => {
  const sub = loadBundle('src/main/subscription.ts')
  const baseSettings = { mixedPort: 7897, controllerPort: 9090, mode: 'rule', customRules: [], groups: [], dns: {} }
  const yaml = req('js-yaml')
  const c1 = yaml.load(sub.buildConfig([], [], { ...baseSettings, controllerSecret: 'deadbeef'.repeat(8) }))
  eq(c1.secret, 'deadbeef'.repeat(8))
  const c2 = yaml.load(sub.buildConfig([], [], baseSettings))
  ok(!('secret' in c2), '普通单测 settings 不应凭空出现 secret')
})
test('DNS 遵循路由规则开关：respectRules=true 才写 respect-rules，不再错误映射 hijackAnyPort', () => {
  const sub = loadBundle('src/main/subscription.ts')
  const yaml = req('js-yaml')
  const baseSettings = { mixedPort: 7897, controllerPort: 9090, mode: 'rule', customRules: [], groups: [] }
  const c1 = yaml.load(sub.buildConfig([], [], { ...baseSettings, dns: { respectRules: true } }))
  eq(c1.dns['respect-rules'], true)
  const c2 = yaml.load(sub.buildConfig([], [], { ...baseSettings, dns: {} }))
  ok(c2.dns['respect-rules'] === undefined, '默认不应写 respect-rules')
  const src = fs.readFileSync(path.join(base, 'src/main/subscription.ts'), 'utf-8')
  ok(!src.includes("'respect-rules': false"), '不得再把 hijackAnyPort 错误映射为 respect-rules:false')
})
test('主进程写配置时注入密钥、API 与 WebSocket 请求携带 Authorization', () => {
  const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  const core = fs.readFileSync(path.join(base, 'src/main/core.ts'), 'utf-8')
  const streams = fs.readFileSync(path.join(base, 'src/main/streams.ts'), 'utf-8')
  ok(idx.includes('controllerSecret = getControllerSecret()'), 'writeConfig 未注入控制器密钥')
  ok(core.includes('controllerAuthHeaders(getControllerSecret())'), 'HTTP API 未带鉴权头')
  ok(streams.includes('controllerAuthHeaders(getControllerSecret())'), 'WebSocket 未带鉴权头')
})

console.log('\n== B. 敏感文件权限 0600 ==')
test('writeFileAtomic / writeWithBackup 写出与备份均为 0600', () => {
  const af = loadBundle('src/main/atomic-file.ts')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir-perm-'))
  const f = path.join(dir, 'secret.json')
  af.writeWithBackup(f, '{"token":"a"}')
  af.writeWithBackup(f, '{"token":"b"}')
  eq(fs.statSync(f).mode & 0o777, 0o600, '主文件 mode')
  eq(fs.statSync(f + '.bak').mode & 0o777, 0o600, '备份 mode')
  fs.rmSync(dir, { recursive: true, force: true })
})
test('配置文件保存（profiles）使用 0600 模式', () => {
  const src = fs.readFileSync(path.join(base, 'src/main/profiles.ts'), 'utf-8')
  ok(src.includes('mode: 0o600') && src.includes('chmodSync(file, 0o600)'))
})

console.log('\n== C. 脚本沙箱逃逸阻断 ==')
const sc = loadBundle('src/main/script.ts')
test('constructor.constructor 逃逸链（含 $done/console/$request/$persistentStore）全部被阻断', () => {
  const vectors = [
    "this.constructor.constructor('return process')().version",
    "({}).constructor.constructor('return process')().version",
    "$done.constructor.constructor('return process')().version",
    "console.log.constructor.constructor('return process')().version",
    "$request.constructor.constructor('return process')().version",
    "$persistentStore.read.constructor.constructor('return process')().version"
  ]
  for (const code of vectors) {
    const r = sc.runScript(code, { $request: { url: 'https://a.com' } })
    ok(!r.ok, '逃逸脚本不应 ok: ' + code.slice(0, 30))
    ok(!String(r.error || '').includes('v24'), '错误信息不应泄露宿主版本: ' + r.error)
  }
})
test('正常脚本能力保留：$request / console / $persistentStore / base64', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir-sc-'))
  const st = sc.makePersistentStore(path.join(dir, 'kv.json'))
  const r = sc.runScript('console.log("hi", 1); $persistentStore.write("v", "k"); btoa("abc"); $done({u:$request.url, k:$persistentStore.read("k"), b:btoa("abc"), a:atob("YWJj")})', { $request: { url: 'https://a.com' } }, { store: st })
  ok(r.ok, r.error)
  eq(r.output.u, 'https://a.com'); eq(r.output.k, 'v'); eq(r.output.b, 'YWJj'); eq(r.output.a, 'abc')
  ok(r.logs[0].includes('hi'))
  fs.rmSync(dir, { recursive: true, force: true })
})

console.log('\n== D. 外部 Scheme 安装确认与 MITM 上限 ==')
test('Scheme 安装模块/配置前必须弹中文确认框', () => {
  const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  ok(idx.includes("confirmSchemeInstall('config', action.url)") && idx.includes("confirmSchemeInstall('module', action.url)"))
  ok(idx.includes('确认安装远程模块') && idx.includes('确认安装远程配置') && idx.includes('取消'))
})
test('MITM 请求/响应均有 16MB 缓冲上限与超限流式降级', () => {
  const mitm = fs.readFileSync(path.join(base, 'src/main/mitm.ts'), 'utf-8')
  ok(mitm.includes('MITM_REQ_MAX = 16 * 1024 * 1024') && mitm.includes('MITM_RES_REWRITE_MAX = 16 * 1024 * 1024'))
  ok(mitm.includes('if (rb.tooLarge)') && mitm.includes('if (overflow)'))
})

console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) process.exit(1)
process.exit(0)