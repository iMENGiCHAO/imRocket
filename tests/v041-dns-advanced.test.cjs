#!/usr/bin/env node
/* v0.4.1：DNS 进阶配置（nameserver-policy / fake-ip-filter / fallback-filter.ipcidr）校验、透传、往返与真实 mihomo -t */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const yaml = req('js-yaml')
const vm = require('node:vm')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ir-v041-'))
function loadBundle(entry, electronExpr = null) {
  let alias
  if (electronExpr) {
    const stub = path.join(tmp, 'electron-stub.cjs')
    fs.writeFileSync(stub, 'module.exports=' + electronExpr + '\n')
    alias = { electron: stub }
  }
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['js-yaml'], alias }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const userData = path.join(tmp, 'ud')
fs.mkdirSync(userData, { recursive: true })
const adv = loadBundle('src/main/dns-advanced.ts')
const sub = loadBundle('src/main/subscription.ts', "{app:{getPath:()=>" + JSON.stringify(userData) + "}}")

let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }
const cases = {
  'validateDnsServer：接受 IP/端口/IPv6/加密 URL/#策略，拒绝非法地址': () => {
    for (const s of ['223.5.5.5', '223.5.5.5:53', '2400:3200::1', '[2400:3200::1]:53', 'https://dns.alidns.com/dns-query', 'tls://dns.google:853', 'quic://dns.adguard.com:853', 'h3://dns.google/dns-query', 'udp://223.5.5.5', '223.5.5.5#DIRECT', 'https://dns.google/dns-query#PROXY', 'system', 'dhcp://en0', 'dns.example.com:53']) {
      const r = adv.validateDnsServer(s)
      ok(r.ok, '应接受 ' + s + ' -> ' + (r.error || ''))
    }
    eq(adv.validateDnsServer('DNS.Example.COM.').value, 'dns.example.com')
    eq(adv.validateDnsServer('223.5.5.5#direct').value, '223.5.5.5#direct')
    for (const bad of ['', 'bad dns', '223.5.5.5, 1.1.1.1', '223.5.5.5|1.1.1.1', 'ftp://1.1.1.1', 'https://', '1.2.3.4:99999', '[::1]:abc', 'https://dns.google/dns-query#a#b', '<script>', 'user@dns.example.com', 'dhcp://', '2401:db8::1::2']) {
      ok(!adv.validateDnsServer(bad).ok, '应拒绝 ' + JSON.stringify(bad))
    }
    for (const v6 of ['::1', '2001:db8::1', '::ffff:192.0.2.1', '2400:3200::1']) ok(adv.isIPv6(v6), 'IPv6 应合法 ' + v6)
    for (const v6 of ['1::2::3', '2001:db8:::1', 'gggg::1', '12345::1', '1.2.3.4']) ok(!adv.isIPv6(v6), 'IPv6 应非法 ' + v6)
  },
  'validateDnsIp：默认 DNS 仅接受 IP（可带端口）': () => {
    for (const s of ['223.5.5.5', '223.5.5.5:53', '2400:3200::1', '[2400:3200::1]:53']) ok(adv.validateDnsIp(s).ok, '应接受 ' + s)
    for (const s of ['dns.alidns.com', 'https://1.1.1.1/dns-query', '999.1.1.1', '[::1', '223.5.5.5:0', '1.2.3.4:70000']) ok(!adv.validateDnsIp(s).ok, '应拒绝 ' + s)
  },
  'validateDnsMatcher：accepts geosite/rule-set/+/通配符并归一化，拒绝非法域名': () => {
    const good = {
      'Geosite:CN.': 'geosite:cn',
      'geosite:category-ads-all': 'geosite:category-ads-all',
      'rule-set:corp_rules': 'rule-set:corp_rules',
      'domain:Example.COM.': 'domain:example.com',
      '+.Example.COM.': '+.example.com',
      '*.google.com': '*.google.com',
      'time.*.com': 'time.*.com',
      'localhost': 'localhost'
    }
    for (const [input, want] of Object.entries(good)) {
      const r = adv.validateDnsMatcher(input)
      ok(r.ok, '应接受 ' + input + ' -> ' + (r.error || ''))
      eq(r.value, want)
    }
    for (const bad of ['', 'bad key', '-bad.com', 'bad-.com', 'example..com', 'geosite:', 'rule-set:', 'a,b', '*.', '+.', 'foo<bar', 'domain:a*b.com']) {
      ok(!adv.validateDnsMatcher(bad).ok, '应拒绝 ' + JSON.stringify(bad))
    }
  },
  'normalizeNameserverPolicy：Record 输入归一化、去重、限制数量并报明确错误': () => {
    const r = adv.normalizeNameserverPolicy({
      'Geosite:CN.': '223.5.5.5 | https://dns.google/dns-query, 223.5.5.5',
      '+.Example.com.': [' 1.1.1.1 ', '1.1.1.1'],
      '  time.*.com  ': '119.29.29.29'
    })
    ok(r.ok, r.error)
    eq(r.value, {
      'geosite:cn': ['223.5.5.5', 'https://dns.google/dns-query'],
      '+.example.com': ['1.1.1.1'],
      'time.*.com': ['119.29.29.29']
    })
    eq(adv.normalizeNameserverPolicy(null).value, {})
    ok(!adv.normalizeNameserverPolicy({ 'bad key': ['223.5.5.5'] }).ok)
    let e = adv.normalizeNameserverPolicy({ 'geosite:cn': ['bad dns'] })
    ok(!e.ok && e.error.includes('域名策略') && e.error.includes('DNS 地址包含非法字符'), '错误应带策略名与原因: ' + e.error)
    ok(!adv.normalizeNameserverPolicy({ 'geosite:cn': [] }).ok, '空 DNS 列表应拒绝')
    ok(!adv.normalizeNameserverPolicy({ 'geosite:cn': Array.from({ length: 17 }, (_, i) => '1.1.1.' + (i + 1)) }).ok, '超过 16 个 DNS 应拒绝')
  },
  'normalizePolicyRows：结构化行校验（空行跳过 / 重复 / 缺 DNS / 行号）': () => {
    const r = adv.normalizePolicyRows([
      { match: '', servers: '' },
      { match: '+.Example.com.', servers: '223.5.5.5, https://dns.google/dns-query' },
      { match: '   ', servers: '' },
      { match: 'geosite:cn', servers: '119.29.29.29' }
    ])
    ok(r.ok, r.error)
    eq(r.value, { '+.example.com': ['223.5.5.5', 'https://dns.google/dns-query'], 'geosite:cn': ['119.29.29.29'] })
    let e = adv.normalizePolicyRows([{ match: '', servers: '223.5.5.5' }])
    ok(!e.ok && e.error.includes('第 1 行') && e.error.includes('匹配规则不能为空'), e.error)
    e = adv.normalizePolicyRows([{ match: 'geosite:cn', servers: '' }])
    ok(!e.ok && e.error.includes('至少填写一个 DNS 地址'), e.error)
    e = adv.normalizePolicyRows([{ match: '+.Example.com', servers: '1.1.1.1' }, { match: '+.example.com.', servers: '8.8.8.8' }])
    ok(!e.ok && e.error.includes('第 2 行') && e.error.includes('重复'), e.error)
    e = adv.normalizePolicyRows([{ match: 'geosite:cn', servers: 'bad dns' }])
    ok(!e.ok && e.error.includes('第 1 行') && e.error.includes('DNS 地址包含非法字符'), e.error)
    eq(adv.normalizePolicyRows([]).value, {})
  },
  'normalizeFakeIpFilter：文本/数组归一化、去重、空列表回退默认、非法项报错': () => {
    eq(adv.normalizeFakeIpFilter('*.LAN\n+.custom.test，time.*.com').value, ['*.lan', '+.custom.test', 'time.*.com'])
    eq(adv.normalizeFakeIpFilter(['*.lan', '*.lan', ' geosite:private ']).value, ['*.lan', 'geosite:private'])
    eq(adv.normalizeFakeIpFilter('').value, [])
    eq(adv.normalizeFakeIpFilter(null).value, [])
    const e = adv.normalizeFakeIpFilter('*.lan\nbad key')
    ok(!e.ok && e.error.includes('第 2 条') && e.error.includes('匹配规则包含非法字符'), e.error)
    ok(!adv.normalizeFakeIpFilter(Array.from({ length: 501 }, (_, i) => 'd' + i + '.example.com')).ok, '超过 500 条应拒绝')
  },
  'fallback IP 段 / fake-ip 地址段 / 国家代码校验': () => {
    eq(adv.normalizeFallbackIpcidr('240.0.0.0/4\n10.0.0.0/8, 240.0.0.0/4').value, ['240.0.0.0/4', '10.0.0.0/8'])
    eq(adv.normalizeFallbackIpcidr('').value, [])
    eq(adv.normalizeFallbackIpcidr('2001:db8::/32').value, ['2001:db8::/32'])
    let e = adv.normalizeFallbackIpcidr('example.com')
    ok(!e.ok && e.error.includes('第 1 条'), e.error)
    ok(!adv.normalizeFallbackIpcidr('1.2.3.4/33').ok, '前缀超范围应拒绝')
    eq(adv.validateFakeIpRange('198.18.0.1/16').value, '198.18.0.1/16')
    ok(!adv.validateFakeIpRange('198.18.0.1').ok, '缺前缀应拒绝')
    ok(!adv.validateFakeIpRange('999.0.0.1/16').ok, '非法 IP 应拒绝')
    eq(adv.validateCountryCode('cn').value, 'CN')
    ok(!adv.validateCountryCode('CHN').ok && !adv.validateCountryCode('C1').ok, '国家代码应限 2 位字母')
  },
  'normalizeDnsPatch：部分更新、未知字段透传、严格类型与原型污染防护': () => {
    const r = adv.normalizeDnsPatch({
      enhancedMode: 'fake-ip',
      nameserver: ['223.5.5.5', '223.5.5.5'],
      defaultNameserver: '223.5.5.5, 119.29.29.29',
      fallbackFilterGeoipCode: 'cn',
      nameserverPolicy: { '+.example.com': ['1.1.1.1'] },
      fakeIpFilter: '*.lan\n+.custom.test',
      fallbackFilterIpcidr: ['240.0.0.0/4', '10.0.0.0/8'],
      fakeIpRange: '198.18.0.1/16',
      respectRules: true,
      xFutureField: { keep: true }
    })
    ok(r.ok, r.error)
    eq(r.value.nameserver, ['223.5.5.5'])
    eq(r.value.defaultNameserver, ['223.5.5.5', '119.29.29.29'])
    eq(r.value.fallbackFilterGeoipCode, 'CN')
    eq(r.value.nameserverPolicy, { '+.example.com': ['1.1.1.1'] })
    eq(r.value.fakeIpFilter, ['*.lan', '+.custom.test'])
    eq(r.value.fallbackFilterIpcidr, ['240.0.0.0/4', '10.0.0.0/8'])
    eq(r.value.xFutureField, { keep: true })
    ok(!('nameserver' in adv.normalizeDnsPatch({ enable: true }).value), '未提交字段不应凭空出现')
    ok(!adv.normalizeDnsPatch(null).ok && !adv.normalizeDnsPatch([]).ok, '非对象应拒绝')
    ok(!adv.normalizeDnsPatch({ enhancedMode: 'redir' }).ok, '非法增强模式应拒绝')
    ok(!adv.normalizeDnsPatch({ enable: 'yes' }).ok, '非法布尔值应拒绝')
    ok(!adv.normalizeDnsPatch({ defaultNameserver: ['dns.example.com'] }).ok, '默认 DNS 域名应拒绝')
    ok(!adv.normalizeDnsPatch({ fakeIpRange: 'bad' }).ok, '非法 fakeIpRange 应拒绝')
    ok(!adv.normalizeDnsPatch({ preset: 'bad preset!' }).ok, '非法 preset 应拒绝')
    const polluted = JSON.parse('{"__proto__":{"polluted":true},"fakeIpFilter":["*.lan"]}')
    const pr = adv.normalizeDnsPatch(polluted)
    ok(pr.ok, pr.error)
    ok(({}).polluted === undefined, '不得污染 Object.prototype')
    eq(pr.value.fakeIpFilter, ['*.lan'])
  },
  'buildDnsConfig：进阶字段透传，空列表/旧坏配置安全回退，redir-host 不写 fake-ip-filter': () => {
    const d0 = sub.buildDnsConfig({ dns: {} })
    ok(!('nameserver-policy' in d0), '默认不应有 nameserver-policy')
    eq(d0['fake-ip-filter'].length, sub.DEFAULT_FAKE_IP_FILTER.length)
    eq(d0['fallback-filter'].ipcidr, ['240.0.0.0/4'])
    eq(d0['fake-ip-range'], '198.18.0.1/16')

    const d1 = sub.buildDnsConfig({ dns: {
      enhancedMode: 'fake-ip',
      fakeIpRange: '198.19.0.1/16',
      nameserverPolicy: { 'Geosite:CN.': '223.5.5.5 | 119.29.29.29', '+.example.com': ['https://dns.google/dns-query'] },
      fakeIpFilter: ['*.lan', '+.custom.test', 'time.*.com'],
      fallbackFilterIpcidr: ['240.0.0.0/4', '10.0.0.0/8'],
      fallbackFilterGeoipCode: 'cn'
    } })
    eq(d1['nameserver-policy'], { 'geosite:cn': ['223.5.5.5', '119.29.29.29'], '+.example.com': ['https://dns.google/dns-query'] })
    eq(d1['fake-ip-filter'], ['*.lan', '+.custom.test', 'time.*.com'])
    eq(d1['fallback-filter'].ipcidr, ['240.0.0.0/4', '10.0.0.0/8'])
    eq(d1['fallback-filter']['geoip-code'], 'CN')
    eq(d1['fake-ip-range'], '198.19.0.1/16')
    ok(!d1['fake-ip-filter'].includes('*.msftconnecttest.com'), '自定义 fake-ip-filter 应替换默认列表')

    const d2 = sub.buildDnsConfig({ dns: { enhancedMode: 'redir-host', nameserverPolicy: { 'geosite:cn': ['223.5.5.5'] }, fakeIpFilter: ['*.lan'], fallbackFilterIpcidr: [] } })
    ok(!('fake-ip-filter' in d2), 'redir-host 不应写 fake-ip-filter')
    eq(d2['nameserver-policy'], { 'geosite:cn': ['223.5.5.5'] })
    eq(d2['fallback-filter'].ipcidr, ['240.0.0.0/4'], '空列表回退默认 IP 段')

    const d3 = sub.buildDnsConfig({ dns: {
      nameserverPolicy: { 'bad key': ['1.1.1.1'] },
      fakeIpFilter: ['bad key'],
      fallbackFilterIpcidr: ['not-a-cidr'],
      fakeIpRange: 'broken'
    } })
    ok(!('nameserver-policy' in d3), '非法策略不应透传给内核')
    eq(d3['fake-ip-filter'].length, sub.DEFAULT_FAKE_IP_FILTER.length, '非法过滤项回退默认保护列表')
    eq(d3['fallback-filter'].ipcidr, ['240.0.0.0/4'])
    eq(d3['fake-ip-range'], '198.18.0.1/16')
  },
  '保存—读取—再保存往返：字段值不丢、不漂移、未知字段仍保留': () => {
    const initial = { enable: true, enhancedMode: 'fake-ip', nameserver: ['223.5.5.5'], fallback: ['1.1.1.1'], fakeIpRange: '198.18.0.1/16', fallbackFilterGeoip: true, fallbackFilterGeoipCode: 'CN' }
    const patch1 = {
      nameserverPolicy: [{ match: '+.Example.com.', servers: '223.5.5.5, https://dns.google/dns-query' }, { match: 'Geosite:CN', servers: '119.29.29.29' }],
      fakeIpFilter: '*.lan\n+.custom.test\ntime.*.com',
      fallbackFilterIpcidr: '240.0.0.0/4, 10.0.0.0/8',
      xFutureField: 'keep-me'
    }
    const pRows = adv.normalizePolicyRows(patch1.nameserverPolicy)
    const pFake = adv.normalizeFakeIpFilter(patch1.fakeIpFilter)
    const pCidr = adv.normalizeFallbackIpcidr(patch1.fallbackFilterIpcidr)
    ok(pRows.ok && pFake.ok && pCidr.ok)
    const saved1 = { ...initial, nameserverPolicy: pRows.value, fakeIpFilter: pFake.value, fallbackFilterIpcidr: pCidr.value, xFutureField: patch1.xFutureField }
    // 模拟 UI 二次保存：把当前值再交给 normalizeDnsPatch 并合并
    const patch2 = adv.normalizeDnsPatch({
      enable: saved1.enable, enhancedMode: saved1.enhancedMode, nameserver: saved1.nameserver, fallback: saved1.fallback,
      fakeIpRange: saved1.fakeIpRange, fallbackFilterGeoip: saved1.fallbackFilterGeoip, fallbackFilterGeoipCode: saved1.fallbackFilterGeoipCode,
      nameserverPolicy: adv.normalizePolicyRows(Object.entries(saved1.nameserverPolicy).map(([match, servers]) => ({ match, servers }))).value,
      fakeIpFilter: adv.normalizeFakeIpFilter(saved1.fakeIpFilter.join('\n')).value,
      fallbackFilterIpcidr: adv.normalizeFallbackIpcidr(saved1.fallbackFilterIpcidr.join('\n')).value
    })
    ok(patch2.ok, patch2.error)
    const saved2 = { ...saved1, ...patch2.value }
    eq(saved2, saved1)
    eq(sub.buildDnsConfig({ dns: saved1 }), sub.buildDnsConfig({ dns: saved2 }))
  },
  '真实 mihomo -t 接受进阶 DNS 配置（域名策略 / 自定义 fake-ip-filter / fallback ipcidr）': () => {
    const bin = path.join(base, 'resources/bin', process.arch === 'arm64' ? 'mihomo-arm64' : 'mihomo-x64')
    if (process.platform !== 'darwin' || !fs.existsSync(bin)) return
    for (const n of ['ASN.mmdb', 'country.mmdb', 'geosite.dat']) {
      try { fs.copyFileSync(path.join(base, 'resources/geo', n), path.join(userData, n)) } catch { /* ignore */ }
    }
    const settings = {
      mode: 'rule', mixedPort: 7897, autoRename: false, groups: [], customRules: [], scenes: [], currentScene: 'daily',
      dns: {
        enable: true, enhancedMode: 'fake-ip', ipv6: false, respectRules: true, fakeIpRange: '198.18.0.1/16',
        nameserver: ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'],
        fallback: ['https://cloudflare-dns.com/dns-query', 'https://dns.google/dns-query'],
        defaultNameserver: ['223.5.5.5', '119.29.29.29'],
        proxyServerNameserver: ['223.5.5.5', '119.29.29.29'],
        fallbackFilterGeoip: true, fallbackFilterGeoipCode: 'CN',
        nameserverPolicy: { 'geosite:cn': ['223.5.5.5', '119.29.29.29'], '+.example.com': ['https://dns.google/dns-query'], 'domain:example.org': ['1.1.1.1'] },
        fakeIpFilter: ['*.lan', '*.local', '+.custom.test', 'time.*.com', 'geosite:private'],
        fallbackFilterIpcidr: ['240.0.0.0/4', '10.0.0.0/8']
      }
    }
    const text = sub.buildConfig([], [], settings)
    const cfg = yaml.load(text)
    eq(cfg.dns['nameserver-policy']['geosite:cn'], ['223.5.5.5', '119.29.29.29'])
    eq(cfg.dns['fake-ip-filter'], settings.dns.fakeIpFilter)
    eq(cfg.dns['fallback-filter'].ipcidr, ['240.0.0.0/4', '10.0.0.0/8'])
    const cfgFile = path.join(userData, 'config.yaml')
    fs.writeFileSync(cfgFile, text)
    const res = spawnSync(bin, ['-t', '-d', userData, '-f', cfgFile], { encoding: 'utf-8', timeout: 15000 })
    ok(res.status === 0, 'mihomo -t 失败: ' + (res.stdout || '') + (res.stderr || ''))
    ok(/test is successful/.test(String(res.stdout) + String(res.stderr)), 'mihomo 未输出测试成功')
  },
  '主进程 / DnsView / i18n / 门禁接线完整': () => {
    const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
    ok(idx.includes("from './dns-advanced'") && idx.includes('normalizeDnsPatch(dns)'), 'dns:set 未使用统一校验模块')
    const handler = idx.slice(idx.indexOf("ipcMain.handle('dns:set'"), idx.indexOf("ipcMain.handle('tun:set'"))
    ok(handler.includes('prevalidateSettings({ ...s, dns: nextDns })') && handler.indexOf('prevalidateSettings') < handler.indexOf('saveSettings(s)'), 'dns:set 应先用 mihomo -t 预检再落盘')
    ok(handler.includes('s.dns = nextDns') && handler.includes('await applyConfigHot()'), 'dns:set 未热重载')
    const vue = fs.readFileSync(path.join(base, 'src/renderer/src/views/DnsView.vue'), 'utf-8')
    for (const k of ['normalizePolicyRows(policyRows.value)', 'normalizeFakeIpFilter(fakeIpFilterText.value)', 'normalizeFallbackIpcidr(fallbackIpcidrText.value)', 'normalizeDnsPatch(patch)', 'policyRows', 'fakeIpFilterText', 'fallbackIpcidrText', 'syncFrom(r', 'aria-label="添加域名策略"', 'aria-label="删除域名策略"', 'aria-label="域名策略匹配规则"', 'aria-label="域名策略 DNS 地址"', 'aria-label="fake-ip 过滤列表"', 'aria-label="回退 IP 段列表"']) {
      ok(vue.includes(k), 'DnsView 缺 ' + k)
    }
    const dict = fs.readFileSync(path.join(base, 'src/renderer/src/i18n-dict.ts'), 'utf-8')
    for (const k of ['添加域名策略', '域名策略匹配规则', 'fake-ip 过滤（fake-ip-filter）', '每行一条域名匹配规则，例如 *.lan、+.ntp.org、time.*.com', '回退 IP 段列表', '命中列表的域名返回真实 IP，不分配 fake-ip；留空使用内置默认保护列表（9 项）；仅 fake-ip 模式生效。']) {
      ok(dict.includes('"' + k + '":'), 'i18n 词典缺 ' + k)
    }
    const sh = fs.readFileSync(path.join(base, 'tests/run-all.sh'), 'utf-8')
    ok(sh.includes('v041-dns-advanced'), 'run-all.sh 未登记 v041-dns-advanced')
  }
}

try {
  for (const [name, fn] of Object.entries(cases)) {
    try { fn(); pass++; console.log('  PASS ' + name) }
    catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
  }
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
  console.log('\n==============================')
  console.log('PASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('\n失败明细:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1) }
}