#!/usr/bin/env node
/* v0.3.1：网络体检（出口 IP / IPv6 泄漏 / 加密 DNS 审计）、加密 DNS 预设与生成的 mihomo 配置 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const { execFileSync } = require('node:child_process')
const { createRequire } = require('node:module')
const forge = require('node-forge')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const yaml = req('js-yaml')

let detect, sub, migrateMod
let pass = 0, fail = 0
const failures = []
async function test(name, fn) {
  try { await fn(); pass++; console.log('  PASS ' + name) }
  catch (e) { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) }
}
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || '') + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) }
function listen(server) { return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))) }
function close(server) {
  return new Promise((resolve) => {
    try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections() } catch { /* ignore */ }
    server.close(() => resolve())
  })
}
function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)) }

function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const vm = require('node:vm')
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}

function makeSelfSigned() {
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 86400000)
  cert.validity.notAfter = new Date(Date.now() + 86400000)
  const attrs = [{ name: 'commonName', value: 'localhost' }]
  cert.setSubject(attrs); cert.setIssuer(attrs)
  cert.setExtensions([
    { name: 'basicConstraints', cA: true },
    { name: 'keyUsage', keyCertSign: true, digitalSignature: true },
    { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }] }
  ])
  cert.sign(keys.privateKey, forge.md.sha256.create())
  return { key: forge.pki.privateKeyToPem(keys.privateKey), cert: forge.pki.certificateToPem(cert) }
}

function startConnectProxy() {
  const seen = []
  const server = http.createServer((rq, rs) => { rs.writeHead(405); rs.end() })
  server.on('connect', (rq, clientSocket, head) => {
    seen.push(rq.url)
    let host = '', port = 0
    const i = rq.url.lastIndexOf(':')
    host = rq.url.slice(0, i); port = Number(rq.url.slice(i + 1))
    const upstream = net.connect(port, host === 'localhost' ? '127.0.0.1' : host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head && head.length) upstream.write(head)
      upstream.pipe(clientSocket); clientSocket.pipe(upstream)
    })
    upstream.on('error', () => clientSocket.destroy())
    clientSocket.on('error', () => upstream.destroy())
    clientSocket.on('close', () => upstream.destroy())
    upstream.on('close', () => clientSocket.destroy())
  })
  return { server, seen }
}

;(async () => {
  const cleanup = []
  try {
    detect = await import('file://' + path.join(base, 'src/main/detect.ts'))
    migrateMod = await import('file://' + path.join(base, 'src/main/settings-migrate.ts'))
    sub = loadBundle('src/main/subscription.ts')

    console.log('\n== A. trace 解析 & 纯函数审计 ==')
    await test('parseCloudflareTrace 解析 IPv4/IPv6/loc/colo', () => {
      const v4 = detect.parseCloudflareTrace('fl=1\nip=80.174.118.15\nloc=IT\ncolo=MXP\n')
      eq(v4.ip, '80.174.118.15'); eq(v4.loc, 'IT'); eq(v4.colo, 'MXP'); eq(v4.ipVersion, 4)
      const v6 = detect.parseCloudflareTrace('ip=240e:1234::abcd\nloc=CN\ncolo=LAX\n')
      eq(v6.ipVersion, 6); eq(v6.ip, '240e:1234::abcd')
      const bad = detect.parseCloudflareTrace('garbage')
      eq(bad.ip, ''); eq(bad.ipVersion, 0)
    })

    await test('isEncryptedDnsServer 仅认可 DoH/DoT/DoQ', () => {
      ok(detect.isEncryptedDnsServer('https://dns.alidns.com/dns-query'))
      ok(detect.isEncryptedDnsServer('tls://8.8.8.8:853'))
      ok(detect.isEncryptedDnsServer('quic://dns.adguard.com'))
      ok(detect.isEncryptedDnsServer('h3://dns.google/dns-query'))
      ok(!detect.isEncryptedDnsServer('223.5.5.5'))
      ok(!detect.isEncryptedDnsServer('udp://1.1.1.1:53'))
      ok(!detect.isEncryptedDnsServer('tcp://1.1.1.1:53'))
      ok(!detect.isEncryptedDnsServer('dhcp://en0'))
      ok(!detect.isEncryptedDnsServer('system'))
    })

    await test('auditDnsPolicy 区分 off/plain/partial/encrypted', () => {
      eq(detect.auditDnsPolicy({ enable: false }).mode, 'off')
      const plain = detect.auditDnsPolicy({ enable: true, nameserver: ['223.5.5.5'], fallback: ['8.8.8.8'] })
      eq(plain.mode, 'plain'); eq(plain.encrypted, false); eq(plain.plainCount, 2); ok(plain.detail.includes('明文'))
      const partial = detect.auditDnsPolicy({ enable: true, nameserver: ['https://dns.alidns.com/dns-query'], fallback: ['8.8.8.8'] })
      eq(partial.mode, 'partial'); eq(partial.encryptedCount, 1); eq(partial.plainCount, 1); ok(partial.detail.includes('部分加密'))
      const enc = detect.auditDnsPolicy({ enable: true, nameserver: ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'], fallback: ['https://cloudflare-dns.com/dns-query', 'https://dns.google/dns-query'] })
      eq(enc.mode, 'encrypted'); eq(enc.encrypted, true); eq(enc.plainCount, 0); ok(enc.detail.includes('均已加密'))
    })

    await test('evaluateIpv6Leak：关闭 IPv6 + TUN + 直连 IPv6 = 风险', () => {
      const direct6 = { ok: true, ip: '240e:1234::1', loc: 'CN', colo: 'LAX', ipVersion: 6, ms: 10 }
      const proxy4 = { ok: true, ip: '80.174.118.15', loc: 'IT', colo: 'MXP', ipVersion: 4, ms: 20 }
      const r1 = detect.evaluateIpv6Leak({ ipv6: false, tun: { enable: true } }, direct6, proxy4)
      ok(r1.risk === true && r1.detail.includes('IPv6 泄漏'), JSON.stringify(r1))
      const r2 = detect.evaluateIpv6Leak({ ipv6: false, tun: { enable: false } }, direct6, proxy4)
      ok(r2.risk === false && r2.detail.includes('开启 TUN 时会提示'), r2.detail)
      const r3 = detect.evaluateIpv6Leak({ ipv6: true, tun: { enable: true } }, direct6, proxy4)
      ok(r3.risk === false && r3.detail.includes('已允许 IPv6'), r3.detail)
      const r4 = detect.evaluateIpv6Leak({ ipv6: false, tun: { enable: true } }, { ok: false, ip: '', loc: '', colo: '', ipVersion: 0, ms: 0 }, proxy4)
      ok(r4.risk === false && r4.detail.includes('无法判断'), r4.detail)
      const direct4 = { ...direct6, ip: '1.2.3.4', ipVersion: 4 }
      const r5 = detect.evaluateIpv6Leak({ ipv6: false, tun: { enable: true } }, direct4, proxy4)
      ok(r5.risk === false && r5.detail.includes('直连出口为 IPv4'), r5.detail)
    })

    console.log('\n== B. 真实 trace 抓取（直连 / HTTPS CONNECT 代理） ==')
    await test('fetchTraceDirect 解析本地 HTTP trace 响应', async () => {
      const srv = http.createServer((rq, rs) => { rs.writeHead(200, { 'content-type': 'text/plain' }); rs.end('ip=203.0.113.9\nloc=JP\ncolo=NRT\n') })
      cleanup.push(() => close(srv))
      const port = await listen(srv)
      const t = await detect.fetchTraceDirect(`http://127.0.0.1:${port}/cdn-cgi/trace`, 2000)
      ok(t.ok, t.error); eq(t.ip, '203.0.113.9'); eq(t.loc, 'JP'); eq(t.colo, 'NRT'); eq(t.ipVersion, 4)
    })

    await test('fetchTraceDirect 失败返回 ok:false 而不是抛错', async () => {
      const t = await detect.fetchTraceDirect('http://127.0.0.1:1/cdn-cgi/trace', 800)
      ok(!t.ok && typeof t.error === 'string' && t.error.length > 0)
    })

    await test('fetchTraceViaProxy 走真实 CONNECT + TLS 并解析 IPv6 出口', async () => {
      const pair = makeSelfSigned()
      const tlsSrv = https.createServer({ key: pair.key, cert: pair.cert }, (rq, rs) => {
        rs.writeHead(200, { 'content-type': 'text/plain' })
        rs.end('ip=2001:db8::9\nloc=US\ncolo=LAX\n')
      })
      cleanup.push(() => close(tlsSrv))
      const tlsPort = await listen(tlsSrv)
      const { server: proxy, seen } = startConnectProxy()
      cleanup.push(() => close(proxy))
      const proxyPort = await listen(proxy)
      const t = await detect.fetchTraceViaProxy(proxyPort, `https://localhost:${tlsPort}/cdn-cgi/trace`, 3000, pair.cert)
      ok(t.ok, t.error)
      eq(t.ip, '2001:db8::9'); eq(t.loc, 'US'); eq(t.colo, 'LAX'); eq(t.ipVersion, 6)
      eq(seen[0], 'localhost:' + tlsPort)
    })

    await test('fetchTraceViaProxy 端口未监听时快速失败', async () => {
      const t = await detect.fetchTraceViaProxy(1, 'https://localhost:443/cdn-cgi/trace', 800)
      ok(!t.ok && !!t.error)
    })

    console.log('\n== C. 生成 mihomo 配置：DNS 预设 / fake-ip-filter / sniffer / TCP DNS ==')
    await test('buildDnsConfig 默认输出加密 DoH 与 default-nameserver / fake-ip-filter', () => {
      const d = sub.buildDnsConfig({ dns: {} })
      eq(d.enable, true); eq(d.ipv6, false); eq(d['enhanced-mode'], 'fake-ip')
      ok(d.nameserver.every((s) => /^https:\/\//.test(s)), JSON.stringify(d.nameserver))
      ok(d.fallback.every((s) => /^https:\/\//.test(s)), JSON.stringify(d.fallback))
      eq(d['default-nameserver'], ['223.5.5.5', '119.29.29.29'])
      ok(Array.isArray(d['fake-ip-filter']) && d['fake-ip-filter'].includes('*.lan') && d['fake-ip-filter'].includes('*.local'))
      ok(d['respect-rules'] === undefined, '未开 respectRules 不应输出 respect-rules')
      ok(d['fallback-filter'] && d['fallback-filter'].geoip === true)
    })

    await test('buildDnsConfig 套用加密预设（respectRules 自动补 proxy-server-nameserver）', () => {
      const p = sub.DNS_PRESETS.encrypted
      const d = sub.buildDnsConfig({ dns: { nameserver: p.nameserver, fallback: p.fallback, respectRules: true } })
      eq(d['respect-rules'], true)
      eq(d['proxy-server-nameserver'], ['223.5.5.5', '119.29.29.29'])
      eq(d.nameserver, p.nameserver)
      eq(d['fake-ip-filter'].length, sub.DEFAULT_FAKE_IP_FILTER.length)
    })

    await test('用户自定义 DNS 原样保留；redir-host 不写 fake-ip-filter', () => {
      const d = sub.buildDnsConfig({ dns: { enhancedMode: 'redir-host', nameserver: ['8.8.4.4'], fallback: ['1.0.0.1'], respectRules: false, proxyServerNameserver: ['9.9.9.9'] } })
      eq(d.nameserver, ['8.8.4.4']); eq(d.fallback, ['1.0.0.1'])
      eq(d['enhanced-mode'], 'redir-host'); ok(!('fake-ip-filter' in d))
      eq(d['proxy-server-nameserver'], ['9.9.9.9']); ok(!('respect-rules' in d))
    })

    await test('buildConfig 输出 sniffer、加密 DNS 与 TUN 双协议 dns-hijack', () => {
      const cfg = yaml.load(sub.buildConfig([], [], { mixedPort: 7897, controllerPort: 9090, mode: 'rule', dns: sub.DNS_PRESETS.encrypted, tun: { enable: true, stack: 'mixed' } }))
      ok(cfg.sniffer && cfg.sniffer.enable === true, '缺 sniffer.enable')
      ok(cfg.sniffer.sniff.TLS.ports.includes(443) && cfg.sniffer.sniff.QUIC.ports.includes(443), 'sniffer 端口不完整')
      ok(cfg.sniffer.sniff.HTTP['override-destination'] === true, 'HTTP 嗅探应 override-destination')
      eq(cfg.dns['respect-rules'], true)
      ok(cfg.dns.nameserver.includes('https://dns.alidns.com/dns-query'))
      ok(Array.isArray(cfg.dns['fake-ip-filter']) && cfg.dns['fake-ip-filter'].length > 0)
      eq(cfg.tun['dns-hijack'], ['any:53', 'tcp://any:53'])
      ok(cfg.rules.some((r) => r === 'DOMAIN-SUFFIX,alidns.com,DIRECT') && cfg.rules.some((r) => r === 'DOMAIN-SUFFIX,doh.pub,DIRECT'), '国内 DoH 域名应直连')
    })

    await test('mips TUN 网络栈写入 mihomo 配置', () => {
      const cfg = yaml.load(sub.buildConfig([], [], { mixedPort: 7897, controllerPort: 9090, mode: 'rule', dns: sub.DNS_PRESETS.encrypted, tun: { enable: true, stack: 'mips' } }))
      ok(cfg.tun && cfg.tun.enable === true, '缺少 tun.enable')
      eq(cfg.tun.stack, 'mips', 'mihomo TUN stack')
    })

    await test('生成的加密 DNS + sniffer 配置通过真实 mihomo -t 校验', () => {
      const binName = process.arch === 'arm64' ? 'mihomo-arm64' : 'mihomo-x64'
      const bin = path.join(base, 'resources/bin', binName)
      if (!fs.existsSync(bin)) { console.log('  SKIP 缺少 ' + binName); return }
      const proxy = { name: '测试节点', type: 'socks5', server: '127.0.0.1', port: 1080 }
      const yml = sub.buildConfig([proxy], [], { mixedPort: 17997, controllerPort: 19097, mode: 'rule', dns: sub.DNS_PRESETS.encrypted, tun: { enable: true, stack: 'mixed' } })
      const dir = tmpDir('ir-v031-mihomo-')
      try {
        const cfg = path.join(dir, 'config.yaml')
        fs.writeFileSync(cfg, yml)
        for (const gf of ['country.mmdb', 'geosite.dat', 'ASN.mmdb']) {
          const src = path.join(base, 'resources/geo', gf)
          if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, gf))
        }
        let out = ''
        try { out = execFileSync(bin, ['-t', '-d', dir, '-f', cfg], { encoding: 'utf-8', timeout: 40000, stdio: ['ignore', 'pipe', 'pipe'] }) }
        catch (e) { throw new Error('mihomo -t 失败: ' + String((e && (e.stderr || e.stdout || e.message)) || e).slice(0, 800)) }
        ok(/test is successful/i.test(out), 'mihomo -t 未返回成功: ' + out)
      } finally { fs.rmSync(dir, { recursive: true, force: true }) }
    })

    await test('DNS_PRESETS 与 store DEFAULTS.dns 同步（新安装默认加密）', () => {
      const st = fs.readFileSync(path.join(base, 'src/main/store.ts'), 'utf-8')
      const block = st.slice(st.indexOf('dns: {'), st.indexOf('tun: { enable: false'))
      for (const u of ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query', 'https://cloudflare-dns.com/dns-query', 'https://dns.google/dns-query']) ok(block.includes(u), 'store DEFAULTS 缺 ' + u)
      ok(block.includes('respectRules: true') && block.includes('proxyServerNameserver:'), 'store DEFAULTS 缺 respectRules/proxyServerNameserver')
      ok(sub.DNS_PRESETS.encrypted.respectRules === true && sub.DNS_PRESETS.cn.respectRules === false && sub.DNS_PRESETS.proxy.respectRules === true)
    })

    console.log('\n== D. 迁移与 UI 接线 ==')
    await test('v5 → v7：旧默认明文 DNS 升级为加密预设；自定义 DNS 保留', () => {
      eq(migrateMod.SETTINGS_SCHEMA_VERSION, 7)
      const legacy = { schemaVersion: 5, dns: { enable: true, enhancedMode: 'fake-ip', nameserver: ['223.5.5.5', '119.29.29.29'], fallback: ['8.8.8.8', '1.1.1.1'], fakeIpRange: '198.18.0.1/16' } }
      const r = migrateMod.migrateSettings(legacy)
      ok(r.changed && r.from === 5 && r.to === 7)
      eq(r.settings.dns.nameserver, ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'])
      eq(r.settings.dns.fallback, ['https://cloudflare-dns.com/dns-query', 'https://dns.google/dns-query'])
      eq(r.settings.dns.respectRules, true); eq(r.settings.dns.preset, 'encrypted')
      eq(r.settings.dns.proxyServerNameserver, ['223.5.5.5', '119.29.29.29'])
      ok(migrateMod.migrateSettings(r.settings).changed === false, '迁移应幂等')
      const custom = { schemaVersion: 5, dns: { enable: true, enhancedMode: 'fake-ip', nameserver: ['1.1.1.1'], fallback: ['8.8.8.8'], fakeIpRange: '198.18.0.1/16' } }
      const r2 = migrateMod.migrateSettings(custom)
      eq(r2.settings.dns.nameserver, ['1.1.1.1']); ok(!r2.settings.dns.respectRules)
    })

    await test('DnsView 预设值与主进程一致且提供三档一键按钮', () => {
      const vue = fs.readFileSync(path.join(base, 'src/renderer/src/views/DnsView.vue'), 'utf-8')
      for (const u of ['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query', 'https://cloudflare-dns.com/dns-query', 'https://dns.google/dns-query']) ok(vue.includes(u), 'DnsView 缺 ' + u)
      for (const label of ['加密 DNS（推荐）', '国内直连', '全部走代理', 'applyPreset(\'encrypted\')', 'applyPreset(\'cn\')', 'applyPreset(\'proxy\')']) ok(vue.includes(label), 'DnsView 缺 ' + label)
      ok(vue.includes('encryptedNow') && vue.includes('appliedPreset'), 'DnsView 缺加密状态/套用提示')
      const idx = fs.readFileSync(path.join(base, 'src/main/index.ts'), 'utf-8')
      ok(idx.includes("ipcMain.handle('dns:set'") && idx.includes('normalizeDnsPatch(dns)') && idx.includes('const nextDns = { ...s.dns, ...norm.value }') && idx.includes('prevalidateSettings({ ...s, dns: nextDns })'), 'dns:set 应校验预检后合并保存新字段')
    })

    await test('SettingsView 检测弹层展示出口/IPv6/加密 DNS/建议，且保留旧断言', () => {
      const sv = fs.readFileSync(path.join(base, 'src/renderer/src/views/SettingsView.vue'), 'utf-8')
      for (const k of ['代理出口', '直连出口', '出口已切换，代理生效', 'IPv6 防泄漏', '加密 DNS', '优化建议', 'detectRes.exit?.changed', 'detectRes.ipv6?.detail', 'detectRes.dnsPolicy?.detail', 'detectRes.warnings']) ok(sv.includes(k), 'SettingsView 缺 ' + k)
      ok(sv.includes('aria-label="检测代理"') && sv.includes('aria-label="关闭检测代理"') && sv.includes('window.api.detectProxy') && sv.includes('控制器 127.0.0.1:{{ S.settings?.controllerPort || 9090 }}'))
      const g = fs.readFileSync(path.join(base, 'src/main/detect.ts'), 'utf-8')
      ok(g.includes('fetchTraceDirect(') && g.includes('fetchTraceViaProxy(') && g.includes('evaluateIpv6Leak(') && g.includes('auditDnsPolicy('), 'detect 接线不完整')
      ok(/exit\s*,\s*ipv6\s*,\s*dnsPolicy\s*,\s*warnings\s*,\s*grade\s*,\s*summary/.test(g), 'detect 返回字段不完整')
    })
  } finally {
    for (const fn of cleanup.reverse()) { try { await fn() } catch { /* ignore */ } }
    console.log(`\nPASS=${pass} FAIL=${fail}`)
    if (fail) console.log('FAILURES:\n' + failures.join('\n'))
    process.exit(fail ? 1 : 0)
  }
})()
