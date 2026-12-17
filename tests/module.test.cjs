/* 模块（Module）解析 + %APPEND% 语义 + 规则优先级 + MITM 接线门禁
 * 运行: node tests/module.test.cjs
 */
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { createRequire } = require('node:module')

const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')
const yaml = req('js-yaml')

let pass = 0, fail = 0
const failures = []
function test(name, fn) {
  try { fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }

function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const mod = loadBundle('src/main/module.ts')
const rw = loadBundle('src/main/rewrite.ts')
const mitm = loadBundle('src/main/mitm.ts')
const forge = req('node-forge')

// subscription.ts 的 buildConfig 需要同目录相对依赖（electron 打桩）
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-mod-'))
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ } })
// 自动递归复制相对 import 依赖（P2-4：不再手工维护文件清单）
const copied = new Set()
function copyDeps(fileName) {
  if (copied.has(fileName)) return
  copied.add(fileName)
  let text = fs.readFileSync(path.join(base, 'src/main', fileName), 'utf-8')
  if (fileName === 'subscription.ts') text = text.replace("import { app } from 'electron'", "const app = { getPath: () => " + JSON.stringify(tmp) + " }")
  fs.writeFileSync(path.join(tmp, fileName), text)
  for (const mm of text.matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)) {
    let dep = mm[1]
    if (!dep.endsWith('.ts')) dep += '.ts'
    if (fs.existsSync(path.join(base, 'src/main', dep))) copyDeps(dep)
  }
}
copyDeps('subscription.ts')
const srcPath = path.join(tmp, 'subscription.ts')
esbuild.buildSync({ entryPoints: [srcPath], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'sub.cjs'), external: ['js-yaml'] })
const sub = require(path.join(tmp, 'sub.cjs'))

const SAMPLE = [
  '#!name=测试模块',
  '#!desc=用于单测',
  '#!arguments=开关:false, 证书内容:abc',
  '',
  '[MITM]',
  'enable = true',
  'hostname = %APPEND% m1.example.com, m2.example.com',
  '',
  '[Rule]',
  'DOMAIN,module-test.com,REJECT',
  'DOMAIN-SUFFIX,ads.example.com,REJECT',
  '',
  '[URL Rewrite]',
  '^https?://rewrite.example.com/ 302 https://new.example.com/',
  '',
  '[Header Rewrite]',
  'rewrite.example.com header-add X-Mod yes',
  '',
  '[Body Rewrite]',
  'rewrite.example.com "foo" "bar"',
  '',
  '[Map Local]',
  'rewrite.example.com/local /tmp/local.json',
  '',
  '[Script]',
  'type=http-response,script-path=mod.js,pattern=rewrite\\.example\\.com',
  '',
  '[Host]',
  'host.example.com = 10.1.2.3'
].join('\n')

console.log('\n== A. 元数据与分段解析 ==')
test('parseModuleMeta 读取 #!name / #!desc / #!arguments', () => {
  const meta = mod.parseModuleMeta(SAMPLE)
  eq(meta.name, '测试模块')
  eq(meta.desc, '用于单测')
  eq(meta.args, '开关:false, 证书内容:abc')
})
test('parseModule 缺 #!name 时回退为「未命名模块」', () => {
  const p = mod.parseModule('[MITM]\nhostname = a.com')
  eq(p.name, '未命名模块')
  eq(p.desc, '')
})
test('splitSections 忽略注释/空行，段名大小写不敏感', () => {
  const secs = mod.splitSections('# 注释\n[rule]\n// x\nDOMAIN,a.com,DIRECT\n\n[  Rule  ]\nDOMAIN,b.com,REJECT')
  ok(secs['rule'].includes('DOMAIN,a.com,DIRECT'), 'rule 段应有第一条规则')
  ok(secs['rule'].includes('DOMAIN,b.com,REJECT'), '重复段名应合并')
  ok(!secs['rule'].some(x => x.startsWith('#') || x.startsWith('//')), '注释不应进入分段')
})

console.log('\n== B. [MITM] hostname 与 %APPEND% 语义 ==')
test('带 %APPEND%：mitmAppend=true 且主机名去掉占位符', () => {
  const p = mod.parseModule(SAMPLE)
  eq(p.mitmAppend, true)
  eq(p.mitmHostnames, ['m1.example.com', 'm2.example.com'])
  eq(p.mitmEnable, true)
})
test('不带 %APPEND%：mitmAppend=false', () => {
  const p = mod.parseModule('[MITM]\nhostname = override.example.com')
  eq(p.mitmAppend, false)
  eq(p.mitmHostnames, ['override.example.com'])
})
test('多行 hostname 合并解析', () => {
  const p = mod.parseModule('[MITM]\nhostname = %APPEND% a.com\nhostname = b.com')
  eq(p.mitmHostnames, ['a.com', 'b.com'])
  eq(p.mitmAppend, true)
})
test('mergeModules：%APPEND% 追加到配置原有主机名之后', () => {
  const r = mod.mergeModules([{ id: 'm1', enabled: true, order: 0, content: SAMPLE }], ['base.example.com'])
  eq(r.hostnames, ['base.example.com', 'm1.example.com', 'm2.example.com'])
  eq(r.mitmEnable, true)
})
test('mergeModules：不带 %APPEND% 覆盖配置原有主机名', () => {
  const r = mod.mergeModules([{ id: 'm1', enabled: true, order: 0, content: '[MITM]\nhostname = only.example.com' }], ['base.example.com'])
  eq(r.hostnames, ['only.example.com'])
})
test('mergeModules：按 order 排序合并，覆盖语义影响前面模块', () => {
  const append = { id: 'a', enabled: true, order: 10, content: '[MITM]\nhostname = %APPEND% late.example.com' }
  const override = { id: 'b', enabled: true, order: 1, content: '[MITM]\nhostname = first.example.com' }
  // order 1 先执行（覆盖），order 10 后执行（追加）
  eq(mod.mergeModules([append, override], ['base.example.com']).hostnames, ['first.example.com', 'late.example.com'])
  // 反过来：order 1 是 append，order 10 是覆盖 → 覆盖清空前面的结果
  const append2 = { id: 'a', enabled: true, order: 10, content: '[MITM]\nhostname = late.example.com' }
  const append1 = { id: 'b', enabled: true, order: 1, content: '[MITM]\nhostname = %APPEND% early.example.com' }
  eq(mod.mergeModules([append2, append1], ['base.example.com']).hostnames, ['late.example.com'])
})
test('mergeModules：禁用模块被忽略；重复主机名去重', () => {
  const m1 = { id: 'm1', enabled: false, order: 0, content: '[MITM]\nhostname = %APPEND% off.example.com' }
  const m2 = { id: 'm2', enabled: true, order: 1, content: '[MITM]\nhostname = %APPEND% dup.example.com, dup.example.com' }
  eq(mod.mergeModules([m1, m2], ['base.example.com']).hostnames, ['base.example.com', 'dup.example.com'])
})
test('effectiveMitmHostnames 返回合并后的最终白名单', () => {
  eq(mod.effectiveMitmHostnames([{ id: 'm1', enabled: true, order: 0, content: SAMPLE }], ['base.example.com']),
    ['base.example.com', 'm1.example.com', 'm2.example.com'])
})

console.log('\n== C. 各分段解析 ==')
test('parseModule 解析 Rule / URL Rewrite / Header Rewrite / Body Rewrite / Map Local / Script / Host', () => {
  const p = mod.parseModule(SAMPLE)
  eq(p.rules, ['DOMAIN,module-test.com,REJECT', 'DOMAIN-SUFFIX,ads.example.com,REJECT'])
  eq(p.urlRewrites.length, 1)
  ok(p.urlRewrites[0].includes('rewrite.example.com'))
  eq(p.headerRewrites.length, 1)
  eq(p.bodyRewrites.length, 1)
  eq(p.mapLocals.length, 1)
  eq(p.scripts.length, 1)
  ok(p.scripts[0].includes('script-path=mod.js'))
  eq(p.hosts, ['host.example.com = 10.1.2.3'])
})
test('moduleRules 只收集启用模块的规则', () => {
  const r = mod.moduleRules([
    { id: '1', enabled: true, order: 0, content: SAMPLE },
    { id: '2', enabled: false, order: 1, content: '[Rule]\nDOMAIN,off.com,REJECT' }
  ])
  eq(r, ['DOMAIN,module-test.com,REJECT', 'DOMAIN-SUFFIX,ads.example.com,REJECT'])
})
test('moduleRewriteLines 只聚合启用模块', () => {
  const on = { id: '1', enabled: true, order: 0, content: SAMPLE }
  const off = { id: '2', enabled: false, order: 1, content: '[URL Rewrite]\n^x x 302 y' }
  const r = mod.moduleRewriteLines([on, off])
  eq(r.url.length, 1); eq(r.header.length, 1); eq(r.body.length, 1); eq(r.local.length, 1)
})


console.log('\n== C2. 模块 6 段落解析（P0-1）与参数/证书 ==')
test('#!arguments 默认值解析 + {{{key}}} 替换 + 未填写行视为未启用', () => {
  const src = [
    '#!arguments=开关:false, 自定义:默认值',
    '[MITM]',
    'enable = {{{开关}}}',
    'hostname = %APPEND% {{{开关}}}.example.com',
    '[Header Rewrite]',
    'arg.example.com header-add X-Arg {{{自定义}}}',
    'arg.example.com header-add X-Missing {{{未填写}}}'
  ].join('\n')
  const def = mod.parseModule(src)
  eq(def.arguments['开关'], 'false')
  eq(def.arguments['自定义'], '默认值')
  eq(def.mitmEnable, false)
  eq(def.headerRewrites.length, 1, '未填写占位符的行应被丢弃')
  const custom = mod.parseModule(src, { '开关': 'true', '自定义': 'hello' })
  eq(custom.mitmEnable, true)
  eq(custom.mitmHostnames, ['true.example.com'])
  ok(custom.headerRewrites[0].includes('X-Arg hello'), '参数应替换进内容')
  const hdr = rw.parseModuleRewrites({ header: custom.headerRewrites }).headerRewrites
  eq(hdr.length, 2, '未指定方向时同时作用于请求/响应头')
  ok(hdr.every(h => h.name === 'X-Arg' && h.value === 'hello'), 'Header Rewrite 结构体值错误')
})
test('URL Rewrite / Body Rewrite / Map Local 行解析为结构体', () => {
  const cfg = rw.parseModuleRewrites({
    url: ['^https?://rewrite\\.example\\.com/ 302 https://new.example.com/', '^https?://reject\\.example\\.com/ REJECT'],
    body: ['rewrite.example.com "foo" "bar"', 'http-response rewrite.example.com regex "/\\d+/" "N"'],
    local: ['rewrite.example.com/local /tmp/local.json', 'rewrite.example.com/tiny tiny-gif']
  })
  eq(cfg.urlRewrites.length, 2)
  eq(cfg.urlRewrites[0].type, '302')
  eq(cfg.urlRewrites[0].replacement, 'https://new.example.com/')
  eq(cfg.urlRewrites[1].type, 'REJECT')
  eq(cfg.bodyRewrites.length, 3, '未指定方向 body 规则应生成 request+response 两条')
  ok(cfg.bodyRewrites.some(b => b.search === 'foo' && b.replace === 'bar' && b.direction === 'http-response'))
  eq(cfg.bodyRewrites.filter(b => b.isRegex).length, 1)
  const localFile = cfg.mapLocals.find(m => m.type === 'file')
  ok(localFile && localFile.data === '/tmp/local.json' && /json/.test(localFile.contentType || ''), 'Map Local 文件行解析错误')
  const tiny = cfg.mapLocals.find(m => m.type === 'tiny-gif')
  ok(tiny, 'tiny-gif 映射缺失')
})
test('moduleHosts / moduleScriptEntries 只收启用模块并解析 script-path', () => {
  const on = { id: 'm1', enabled: true, order: 0, content: SAMPLE }
  const off = { id: 'm2', enabled: false, order: 1, content: '[Host]\noff.example.com = 1.1.1.1\n[Script]\ntype=rule,script-path=off.js' }
  eq(mod.moduleHosts([on, off]), ['host.example.com = 10.1.2.3'])
  const sc = mod.moduleScriptEntries([on, off])
  eq(sc.length, 1)
  eq(sc[0].scriptPath, 'mod.js')
  eq(sc[0].spec.type, 'http-response')
  eq(sc[0].spec.pattern, 'rewrite\\.example\\.com')
})
test('证书模块 ca-p12 / ca-passphrase 解析 + PKCS12 提取与 ensureCA 切换（P1-4）', () => {
  const p = mod.parseModule('[MITM]\nenable = true\nca-p12 = QUJD\nca-passphrase = 123456')
  eq(p.mitmCaP12, 'QUJD')
  eq(p.mitmCaPassphrase, '123456')
  eq(mod.moduleCAConfig([{ id: 'c', enabled: true, order: 0, content: '[MITM]\nca-p12 = QUJD\nca-passphrase = 123456' }]), { caP12: 'QUJD', caPassphrase: '123456' })
  const keys = forge.pki.rsa.generateKeyPair(1024)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey; cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 86400000); cert.validity.notAfter = new Date(Date.now() + 86400000 * 365)
  const attrs = [{ name: 'commonName', value: 'Module Test CA' }]
  cert.setSubject(attrs); cert.setIssuer(attrs)
  cert.setExtensions([{ name: 'basicConstraints', cA: true }, { name: 'keyUsage', keyCertSign: true, digitalSignature: true }])
  cert.sign(keys.privateKey, forge.md.sha256.create())
  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, cert, 'pass123', { algorithm: '3des' })
  const b64 = forge.util.encode64(forge.asn1.toDer(p12Asn1).getBytes())
  ok(mitm.p12ToPem(b64, 'pass123').cert.includes('BEGIN CERTIFICATE'), 'PKCS12 证书提取失败')
  ok(mitm.p12ToPem(b64, 'pass123').key.includes('PRIVATE KEY'), 'PKCS12 私钥提取失败')
  let threw = false
  try { mitm.p12ToPem(b64, 'wrong') } catch { threw = true }
  ok(threw, '错误密码应抛错')
  const caDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-ca-'))
  mitm.setModuleCAFromP12(caDir, b64, 'pass123')
  eq(mitm.ensureCA(caDir).caPath.endsWith('module-ca.pem'), true)
  eq(mitm.caState.source, 'module')
  mitm.clearModuleCA()
  eq(mitm.caState.source, 'self')
  eq(mitm.ensureCA(caDir).caPath.endsWith('ca.pem'), true)
  fs.rmSync(caDir, { recursive: true, force: true })
})

console.log('\n== D. 模块规则优先级（buildConfig） ==')
const baseSettings = {
  mixedPort: 7897, mode: 'rule', dns: {}, tun: {},
  delayTestUrl: 'http://www.gstatic.com/generate_204',
  customRules: ['DOMAIN,user.example.com,DIRECT'],
  modules: [{ id: 'm1', name: '测试模块', enabled: true, order: 0, content: SAMPLE }]
}
const proxies = [{ name: '节点A', type: 'ss', server: '1.2.3.4', port: 8388, cipher: 'aes-256-gcm', password: 'x' }]
function rulesOf(settings) {
  return yaml.load(sub.buildConfig(proxies, [], settings)).rules || []
}
test('模块规则排在用户手写规则之前', () => {
  const rules = rulesOf(baseSettings)
  const iMod = rules.indexOf('DOMAIN,module-test.com,REJECT')
  const iUser = rules.indexOf('DOMAIN,user.example.com,DIRECT')
  ok(iMod >= 0, '模块规则缺失: ' + JSON.stringify(rules))
  ok(iUser >= 0, '用户规则缺失')
  ok(iMod < iUser, '模块规则应在用户规则之前, got ' + JSON.stringify(rules))
})
test('禁用的模块规则不进入配置', () => {
  const rules = rulesOf({ ...baseSettings, modules: [{ ...baseSettings.modules[0], enabled: false }] })
  ok(!rules.includes('DOMAIN,module-test.com,REJECT'), '禁用模块的规则不应出现: ' + JSON.stringify(rules))
})
test('模块与用户重复规则去重后只保留一条（位置在模块区）', () => {
  const rules = rulesOf({ ...baseSettings, customRules: ['DOMAIN,module-test.com,REJECT', 'DOMAIN,user.example.com,DIRECT'] })
  eq(rules.filter(r => r === 'DOMAIN,module-test.com,REJECT').length, 1)
  ok(rules.indexOf('DOMAIN,module-test.com,REJECT') < rules.indexOf('DOMAIN,user.example.com,DIRECT'))
})

test('P0-3① buildConfig 的 rules 数组首条即模块规则', () => {
  const rules = rulesOf(baseSettings)
  eq(rules[0], 'DOMAIN,module-test.com,REJECT', '模块规则必须位于 rules[0]: ' + JSON.stringify(rules.slice(0, 3)))
})
test('P0-3② effectiveMitmHostnames 保留配置 base 主机名', () => {
  const out = mod.effectiveMitmHostnames([{ id: 'm1', enabled: true, order: 0, content: '[MITM]\nhostname = %APPEND% add.example.com' }], ['base.example.com'])
  eq(out, ['base.example.com', 'add.example.com'])
  ok(out.includes('base.example.com'), 'base 丢失')
})
test('P0-3③ 禁用模块不出现在规则、MITM 白名单与 hosts 配置中', () => {
  const disabled = { id: 'off', name: '禁用模块', enabled: false, order: 0, content: '[MITM]\nhostname = %APPEND% off-mitm.example.com\n[Rule]\nDOMAIN,off-rule.example.com,REJECT\n[Host]\noff-host.example.com = 10.9.9.9' }
  const settings = { ...baseSettings, modules: [disabled] }
  const cfg = yaml.load(sub.buildConfig(proxies, [], settings))
  ok(!(cfg.rules || []).includes('DOMAIN,off-rule.example.com,REJECT'), '禁用模块规则泄漏')
  ok(!(cfg.hosts && cfg.hosts['off-host.example.com']), '禁用模块 Host 泄漏')
  ok(!mod.effectiveMitmHostnames([disabled], []).includes('off-mitm.example.com'), '禁用模块 MITM 主机名泄漏')
})
test('模块 [Host] 并入 buildConfig 的 hosts 配置', () => {
  const cfg = yaml.load(sub.buildConfig(proxies, [], baseSettings))
  eq(cfg.hosts && cfg.hosts['host.example.com'], '10.1.2.3')
})
test('模块 + 手写重写组合顺序：模块重写在前（等效 buildEffectiveRewrites）', () => {
  const modCfg = rw.parseModuleRewrites(mod.moduleRewriteLines(baseSettings.modules))
  const base = { urlRewrites: [{ id: 'u1', type: '302', pattern: 'user', replacement: 'https://u/' }], headerRewrites: [], bodyRewrites: [], mapLocals: [] }
  const eff = {
    urlRewrites: [...modCfg.urlRewrites, ...base.urlRewrites],
    headerRewrites: [...modCfg.headerRewrites, ...base.headerRewrites],
    bodyRewrites: [...modCfg.bodyRewrites, ...base.bodyRewrites],
    mapLocals: [...modCfg.mapLocals, ...base.mapLocals]
  }
  eq(eff.urlRewrites.length, 2)
  eq(eff.urlRewrites[0].pattern, '^https?://rewrite.example.com/')
})

console.log('\n== E. 接线门禁（源码契约） ==')
const read = (p) => fs.readFileSync(path.join(base, p), 'utf-8')
test('index.ts：modules:set 调用 applyEffectiveMitmHostnames 并热重载配置', () => {
  const s = read('src/main/index.ts')
  ok(/import \{[^}]*effectiveMitmHostnames[^}]*\} from '\.\/module'/.test(s), '需 import effectiveMitmHostnames')
  const block = s.slice(s.indexOf("ipcMain.handle('modules:set'"), s.indexOf("ipcMain.handle('modules:parse'"))
  ok(block.includes('applyEffectiveMitmHostnames()'), 'modules:set 需调用 applyEffectiveMitmHostnames()')
  ok(block.includes('applyConfigHot()'), 'modules:set 需调用 applyConfigHot()')
  ok(block.includes('saveSettings(s)'), 'modules:set 需落盘')
})
test('index.ts：mitm 启动 / 重启 / 主机名更新路径都会重算生效白名单', () => {
  const s = read('src/main/index.ts')
  const helper = s.slice(s.indexOf('function applyEffectiveMitmHostnames'), s.indexOf('function ensureConfig'))
  ok(helper.includes('effectiveMitmHostnames(s.modules || [], s.mitm?.hostnames || [])'), 'helper 需合并配置+模块主机名')
  ok(helper.includes('setHostnames(eff)'), 'helper 需喂给 setHostnames')
  const start = s.slice(s.indexOf("ipcMain.handle('mitm:start'"), s.indexOf("ipcMain.handle('mitm:stop'"))
  ok(start.includes('applyEffectiveMitmHostnames()'), 'mitm:start 需调用 helper')
  const setHost = s.slice(s.indexOf("ipcMain.handle('mitm:setHostnames'"), s.indexOf("ipcMain.handle('mitm:records'"))
  ok(setHost.includes('applyEffectiveMitmHostnames()'), 'mitm:setHostnames 需调用 helper')
  ok(s.includes('applyEffectiveMitmHostnames(); await startMitm'), '启动恢复 MITM 前需调用 helper')
  ok(/rebuildAndRestart[\s\S]{0,160}applyEffectiveMitmHostnames\(\)/.test(s), 'rebuildAndRestart 需调用 helper')
})
test('preload / env.d.ts / ModulesView 三层接线完整', () => {
  const preload = read('src/preload/index.ts')
  const env = read('src/renderer/src/env.d.ts')
  const view = read('src/renderer/src/views/ModulesView.vue')
  for (const k of ['modulesList', 'modulesSet', 'modulesParse', 'modulesMerged', 'modulesDownload']) {
    ok(preload.includes(k + ':'), 'preload 缺 ' + k)
    ok(env.includes(k + ':'), 'env.d.ts 缺 ' + k)
  }
  for (const k of ['modulesList()', 'modulesSet(', 'modulesParse(', 'modulesMerged()', 'modulesDownload(']) ok(view.includes(k), 'ModulesView 未调用 ' + k)
})
test('P0-1 六个模块段落均已接线到主进程（源码契约）', () => {
  const idx = read('src/main/index.ts')
  ok(idx.includes('parseModuleRewrites(moduleRewriteLines('), 'index.ts 未把模块重写并入 setRewriteConfig')
  ok(idx.includes('setRewriteConfig(buildEffectiveRewrites(settings))'), 'writeConfig 未刷新重写')
  ok(idx.includes('moduleScriptEntries('), 'index.ts 未接模块 Script')
  ok(idx.includes('setScripts(buildEffectiveScripts(settings)'), 'writeConfig 未刷新脚本')
  ok(idx.includes('materializeModuleScripts('), '未下载/缓存模块 script-path')
  ok(idx.includes('moduleCAConfig(') && idx.includes('setModuleCAFromP12('), '证书模块未接线 ensureCA')
  const subSrc2 = read('src/main/subscription.ts')
  ok(subSrc2.includes('moduleHosts('), 'subscription.ts 未并入模块 Host')
})
test('P1-1 merged 返回 mitmEnable/mitmEnabled，ModulesView 有 MITM 提示', () => {
  const idx = read('src/main/index.ts')
  const seg = idx.slice(idx.indexOf("ipcMain.handle('modules:merged'"), idx.indexOf('notify:test'))
  ok(seg.includes('mitmEnable') && seg.includes('mitmEnabled'), 'merged 缺 MITM 状态')
  const view = read('src/renderer/src/views/ModulesView.vue')
  ok(view.includes('模块要求开启 / 当前未开启'), '缺 MITM 未开启黄色提示')
})
test('P1-3 ModulesView 支持批量启用/禁用/删除 + 上下移排序', () => {
  const view = read('src/renderer/src/views/ModulesView.vue')
  for (const k of ['editMode', 'selected', 'batchSet(true)', 'batchSet(false)', 'batchDelete()', 'move(idx, -1)', 'move(idx, 1)']) ok(view.includes(k), 'ModulesView 缺 ' + k)
})
test('P2-2 modules:download 主进程 / preload / env / UI 四层接线', () => {
  const idx = read('src/main/index.ts')
  const seg = idx.slice(idx.indexOf("ipcMain.handle('modules:download'"), idx.indexOf("ipcMain.handle('modules:merged'"))
  ok(seg.includes('fetchUrl(u)'), 'modules:download 未复用 fetchUrl')
  ok(read('src/preload/index.ts').includes("ipcRenderer.invoke('modules:download'"), 'preload 未 invoke modules:download')
  ok(read('src/renderer/src/views/ModulesView.vue').includes('downloadRemote'), 'UI 缺下载按钮逻辑')
})

console.log('\n==============================')
console.log('PASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log('\n失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
