/* 配置文件 Profiles（手册 §配置文件 ~ §扩展配置） */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
let pass = 0, fail = 0
const failures = []
function ok(v, m) { if (!v) throw new Error(m || 'expected truthy') }
function eq(a, b, m) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'not equal') + ': ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)) }
function test(n, fn) { try { fn(); pass++; console.log('  PASS ' + n) } catch (e) { fail++; failures.push(n + ': ' + e.message); console.log('  FAIL ' + n + ' -> ' + e.message) } }
const req = createRequire(path.join(base, 'package.json'))
const tsNode = req('typescript')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-prof-'))
const transpileTo = (rel, out) => fs.writeFileSync(path.join(dir, out), tsNode.transpileModule(fs.readFileSync(path.join(base, rel), 'utf-8'), { compilerOptions: { module: tsNode.ModuleKind.CommonJS, target: tsNode.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)
transpileTo('src/main/rule-audit.ts', 'rule-audit.js')
transpileTo('src/main/profiles.ts', 'profiles.js')
const P = require(path.join(dir, 'profiles.js'))

test('解析 Shadowrocket .conf 全段落：General/Rule/Hosts/MITM', () => {
  const c = P.parseShadowrocketConf(`# test
[General]
ipv6 = false
skip-proxy = 127.0.0.1, *.local
dns-server = 223.5.5.5, https://dns.alidns.com/dns-query

[Rule]
DOMAIN-SUFFIX,example.com,PROXY
FINAL,DIRECT

[Hosts]
example.com = 127.0.0.1
*.test.com = 10.0.0.1

[MITM]
hostname = %APPEND% a.com, b.com
`)
  eq(c.general['ipv6'], 'false')
  eq(c.general['skip-proxy'], '127.0.0.1, *.local')
  eq(c.rules, ['DOMAIN-SUFFIX,example.com,PROXY', 'MATCH,DIRECT'])
  eq(c.hosts, ['example.com = 127.0.0.1', '*.test.com = 10.0.0.1'])
  eq(c.mitmHostnames, ['a.com', 'b.com'])
})
test('FINAL 归一化为 MATCH，注释与空行忽略', () => {
  const c = P.parseShadowrocketConf('; c\n// x\n[rule]\n\nfinal,PROXY\n')
  eq(c.rules, ['MATCH,PROXY'])
})
test('扩展配置包含链：b 包含 a，规则去重且 b 优先', () => {
  let st = P.emptyStore()
  const a = P.createProfile(st.profiles, { name: 'a', content: '[Rule]\nDOMAIN,a.com,DIRECT\nDOMAIN,b.com,DIRECT\n[Hosts]\nx.com = 1.1.1.1' })
  st.profiles.push(a)
  const b = P.createProfile(st.profiles, { name: 'b', content: '[Rule]\nDOMAIN,b.com,PROXY\nDOMAIN,c.com,PROXY\n[Hosts]\nx.com = 2.2.2.2' })
  b.include = a.id; st.profiles.push(b)
  const merged = P.mergeProfileConfs(st, b.id)
  eq(merged.rules, ['DOMAIN,b.com,PROXY', 'DOMAIN,c.com,PROXY', 'DOMAIN,a.com,DIRECT'])
  eq(merged.hosts, ['x.com = 2.2.2.2'])
  eq(P.resolveProfileChain(st, b.id).map((x) => x.name), ['a', 'b'])
})
test('包含链循环引用抛错', () => {
  let st = P.emptyStore()
  const a = P.createProfile(st.profiles, { name: 'a', content: '[Rule]\nMATCH,DIRECT' }); st.profiles.push(a)
  const b = P.createProfile(st.profiles, { name: 'b', content: '' }); st.profiles.push(b)
  st = P.setProfileInclude(st, b.id, a.id)
  let threw = false
  try { P.setProfileInclude(st, a.id, b.id) } catch (e) { threw = /循环/.test(e.message) }
  ok(threw, '应当检测到循环引用')
})
test('包含配置不存在 / 包含自身 抛错', () => {
  let st = P.emptyStore()
  const a = P.createProfile(st.profiles, { name: 'a', content: '' }); st.profiles.push(a)
  let t1 = false, t2 = false
  try { P.setProfileInclude(st, a.id, a.id) } catch { t1 = true }
  try { P.setProfileInclude(st, a.id, 'nope') } catch { t2 = true }
  ok(t1 && t2)
})
test('扩展配置：duplicateProfile 生成副本并包含源配置', () => {
  let st = P.emptyStore()
  const a = P.createProfile(st.profiles, { name: 'a', content: '[Rule]\nMATCH,DIRECT' }); st.profiles.push(a)
  const r = P.duplicateProfile(st, a.id)
  eq(r.profile.name, 'a 副本')
  eq(r.profile.include, a.id)
  eq(r.store.profiles.length, 2)
})
test('重命名：空名/重名报错，正常改名', () => {
  let st = P.emptyStore()
  const a = P.createProfile(st.profiles, { name: 'a', content: '' }); st.profiles.push(a)
  const b = P.createProfile(st.profiles, { name: 'b', content: '' }); st.profiles.push(b)
  let t1 = false, t2 = false
  try { P.renameProfile(st.profiles, a.id, '') } catch { t1 = true }
  try { P.renameProfile(st.profiles, a.id, 'b') } catch { t2 = true }
  ok(t1 && t2)
  eq(P.renameProfile(st.profiles, a.id, 'c')[0].name, 'c')
})
test('删除配置：解除子配置 include 引用，活动配置回到 default', () => {
  let st = P.emptyStore()
  const a = P.createProfile(st.profiles, { name: 'a', content: '' }); st.profiles.push(a)
  const r = P.duplicateProfile(st, a.id); st = r.store; st.activeId = a.id
  st = P.deleteProfile(st, a.id)
  eq(st.profiles.length, 1)
  eq(st.profiles[0].include, undefined)
  eq(st.activeId, 'default')
})
test('applyConfToSettings：规则/Hosts/ipv6/bypass/dns/mitm 应用正确', () => {
  const s = { customRules: ['old'], hosts: [], bypass: [], ipv6: true, dns: { enable: false, nameserver: ['8.8.8.8'], fallback: [] }, mitm: { hostnames: ['keep.com'] } }
  const c = P.parseShadowrocketConf('[General]\nipv6 = false\nskip-proxy = 127.0.0.1,*.local\ndns-server = 223.5.5.5,https://dns.alidns.com/dns-query\nfallback-dns-server = 1.1.1.1\n[Rule]\nDOMAIN-SUFFIX,example.com,PROXY\n[Hosts]\nexample.com = 127.0.0.1\n[MITM]\nhostname = a.com')
  const n = P.applyConfToSettings(s, c)
  eq(n.customRules, ['DOMAIN-SUFFIX,example.com,PROXY'])
  eq(n.hosts, ['example.com = 127.0.0.1'])
  eq(n.ipv6, false)
  eq(n.bypass, ['127.0.0.1', '*.local'])
  eq(n.dns.nameserver, ['223.5.5.5', 'https://dns.alidns.com/dns-query'])
  eq(n.dns.fallback, ['1.1.1.1'])
  eq(n.mitm.hostnames, ['keep.com', 'a.com'])
  eq(s.customRules, ['old'], '原 settings 不应被原地修改')
})
test('profiles.json 读写往返', () => {
  const file = path.join(dir, 'data', 'profiles.json')
  let st = P.emptyStore()
  st.profiles.push(P.createProfile(st.profiles, { name: 'a', content: '[Rule]\nMATCH,DIRECT', url: 'https://x/c.conf' }))
  st.activeId = st.profiles[0].id
  P.saveProfileStore(file, fs, st)
  const back = P.loadProfileStore(file, fs)
  eq(back.activeId, st.activeId)
  eq(back.profiles[0].name, 'a')
  eq(back.profiles[0].source, 'remote')
})
test('接线：main IPC + preload/env + ConfigView 配置文件 UI', () => {
  const main = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
  for (const ch of ['profiles:list','profiles:create','profiles:save','profiles:rename','profiles:duplicate','profiles:delete','profiles:setInclude','profiles:preview','profiles:apply','profiles:update','profiles:export','profiles:import']) ok(main.includes(`ipcMain.handle('${ch}'`), 'main 缺 ' + ch)
  ok(main.includes('mergeProfileConfs') && main.includes('applyConfToSettings'), 'main 未调用 profiles 逻辑')
  const pre = fs.readFileSync(path.join(base, 'src/preload/index.ts'), 'utf-8')
  for (const m of ['listProfiles','createProfile','saveProfile','renameProfile','duplicateProfile','deleteProfile','setProfileInclude','previewProfile','applyProfile','updateProfile','exportProfile','importProfile']) ok(pre.includes(m + ':'), 'preload 缺 ' + m)
  const env = fs.readFileSync(path.join(base, 'src/renderer/src/env.d.ts'), 'utf-8')
  ok(env.includes('listProfiles') && env.includes('applyProfile') && env.includes('setProfileInclude'), 'env 缺类型')
  const vue = fs.readFileSync(path.join(base, 'src/renderer/src/views/ConfigView.vue'), 'utf-8')
  for (const a of ['新建配置','粘贴远程配置链接','导入配置文件','使用配置','编辑纯文本','预览配置文件','扩展配置','重命名配置','更新配置','导出配置','删除配置','配置纯文本','包含配置']) ok(vue.includes(a), 'ConfigView 缺 ' + a)
  ok(vue.includes('window.api.applyProfile') && vue.includes('window.api.createProfile') && vue.includes('window.api.duplicateProfile'), 'ConfigView 未接线 API')
})
try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
console.log('\nPASS=' + pass + ' FAIL=' + fail)
if (fail) { console.log(failures.join('\n')); process.exit(1) }
