/* 订阅格式兼容回归：Xray/V2Ray JSON、Surge、Quantumult X、Loon、proxy-providers、多层 base64 */
const path = require('node:path'), fs = require('node:fs'), os = require('node:os'), { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'subfmt-'))
let pass = 0, fail = 0
function ok(c, m) { if (c) pass++; else { fail++; console.error('FAIL ' + m) } }
function eq(a, b, m) { if (a === b) pass++; else { fail++; console.error('FAIL ' + m + ' expected=' + JSON.stringify(b) + ' got=' + JSON.stringify(a)) } }
try {
  let src = fs.readFileSync(path.join(base, 'src/main/subscription.ts'), 'utf-8')
  src = src.replace("import { app } from 'electron'", "const app = { getPath: () => " + JSON.stringify(tmp) + " }")
  const srcPath = path.join(tmp, 'subscription.ts')
  fs.writeFileSync(srcPath, src)
  const copied = new Set(['subscription.ts'])
  function copyDeps(fileName) {
    if (copied.has(fileName) && fileName !== 'subscription.ts') return
    copied.add(fileName)
    const text = fileName === 'subscription.ts' ? src : fs.readFileSync(path.join(base, 'src/main', fileName), 'utf-8')
    fs.writeFileSync(path.join(tmp, fileName), text)
    for (const mm of text.matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)) {
      let dep = mm[1]; if (!dep.endsWith('.ts')) dep += '.ts'
      if (fs.existsSync(path.join(base, 'src/main', dep))) copyDeps(dep)
    }
  }
  copyDeps('subscription.ts')
  esbuild.buildSync({ entryPoints: [srcPath], bundle: true, platform: 'node', format: 'cjs', outfile: path.join(tmp, 'sub.cjs'), absWorkingDir: base, nodePaths: [path.join(base, 'node_modules')] })
  const m = require(path.join(tmp, 'sub.cjs'))
  const P = (t) => m.parseSubscriptionText(t)

  // 1. Xray JSON：VMess WS TLS + VLESS Reality + Trojan + Shadowsocks
  const xray = {
    outbounds: [
      { tag: 'proxy', protocol: 'vmess', settings: { vnext: [{ address: 'vm.example.com', port: 443, users: [{ id: '11111111-1111-1111-1111-111111111111', alterId: 0, security: 'aes-128-gcm' }] }] }, streamSettings: { network: 'ws', security: 'tls', tlsSettings: { serverName: 'cdn.example.com', alpn: ['http/1.1'] }, wsSettings: { path: '/ws', headers: { Host: 'cdn.example.com' } } } },
      { tag: 'vless-r', protocol: 'vless', settings: { vnext: [{ address: 'r.example.com', port: 443, users: [{ id: '22222222-2222-2222-2222-222222222222', flow: 'xtls-rprx-vision', encryption: 'none' }] }] }, streamSettings: { network: 'tcp', security: 'reality', realitySettings: { serverName: 'www.example.com', publicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', shortId: 'abcd', fingerprint: 'chrome' } } },
      { tag: 'trojan', protocol: 'trojan', settings: { servers: [{ address: 't.example.com', port: 443, password: 'pw123' }] }, streamSettings: { network: 'grpc', security: 'tls', tlsSettings: { serverName: 't.example.com' }, grpcSettings: { serviceName: 'svc' } } },
      { tag: 'ss', protocol: 'shadowsocks', settings: { servers: [{ address: 'ss.example.com', port: 8388, method: 'aes-256-gcm', password: 'sspw' }] } },
      { tag: 'direct', protocol: 'freedom', settings: {} }
    ]
  }
  let r = P(JSON.stringify(xray))
  eq(r.proxies.length, 4, 'Xray JSON 解析 4 个节点')
  eq(r.proxies[0].type, 'vmess', 'Xray vmess type')
  eq(r.proxies[0].network, 'ws', 'Xray vmess ws')
  eq(r.proxies[0]['ws-opts'].headers.Host, 'cdn.example.com', 'Xray ws Host')
  eq(r.proxies[0].servername, 'cdn.example.com', 'Xray vmess sni')
  eq(r.proxies[0].cipher, 'aes-128-gcm', 'Xray vmess cipher')
  eq(r.proxies[0].tls, true, 'Xray vmess tls')
  eq(r.proxies[1].flow, 'xtls-rprx-vision', 'Xray vless flow')
  ok(r.proxies[1]['reality-opts'] && r.proxies[1]['reality-opts']['public-key'], 'Xray reality public key')
  eq(r.proxies[1].servername, 'www.example.com', 'Xray reality sni')
  eq(r.proxies[2].network, 'grpc', 'Xray trojan grpc')
  eq(r.proxies[2]['grpc-opts']['grpc-service-name'], 'svc', 'Xray grpc service')
  eq(r.proxies[3].cipher, 'aes-256-gcm', 'Xray ss cipher')

  // 2. Surge 配置
  const surge = `[General]
loglevel = notify
[Proxy]
🇭🇰 HK-SS = ss, hk.example.com, 443, encrypt-method=aes-256-gcm, password=p@ss, obfs=http, obfs-host=bing.com, udp-relay=true
JP-VMess = vmess, jp.example.com, 443, username=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa, vmess-aeid=0, ws=true, ws-path=/ray, ws-headers=Host:jp.example.com, tls=true, sni=jp.example.com, skip-cert-verify=true
SG-Trojan = trojan, sg.example.com, 443, password=trojanpw, sni=sg.example.com, udp-relay=true
US-HY2 = hysteria2, us.example.com, 443, password=hy2pw, sni=us.example.com, skip-cert-verify=true
[Proxy Group]
Proxy = select, 🇭🇰 HK-SS, JP-VMess
[Rule]
DOMAIN-SUFFIX,example.com,Proxy`
  r = P(surge)
  eq(r.proxies.length, 4, 'Surge 解析 4 个节点')
  eq(r.proxies[0].type, 'ss', 'Surge ss type')
  eq(r.proxies[0].cipher, 'aes-256-gcm', 'Surge ss cipher')
  eq(r.proxies[0].password, 'p@ss', 'Surge ss password')
  eq(r.proxies[0]['plugin-opts'].mode, 'http', 'Surge ss obfs mode')
  eq(r.proxies[0]['plugin-opts'].host, 'bing.com', 'Surge ss obfs host')
  eq(r.proxies[1].type, 'vmess', 'Surge vmess type')
  eq(r.proxies[1].uuid, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Surge vmess uuid')
  eq(r.proxies[1].network, 'ws', 'Surge vmess ws')
  eq(r.proxies[1]['ws-opts'].path, '/ray', 'Surge vmess ws path')
  eq(r.proxies[1]['ws-opts'].headers.Host, 'jp.example.com', 'Surge vmess ws host')
  eq(r.proxies[1].servername, 'jp.example.com', 'Surge vmess sni')
  eq(r.proxies[1]['skip-cert-verify'], true, 'Surge vmess skip verify')
  eq(r.proxies[2].type, 'trojan', 'Surge trojan type')
  eq(r.proxies[2].sni, 'sg.example.com', 'Surge trojan sni')
  eq(r.proxies[3].type, 'hysteria2', 'Surge hy2 type')
  eq(r.proxies[3].password, 'hy2pw', 'Surge hy2 password')

  // 3. Quantumult X server_local
  const qx = `[server_local]
shadowsocks=hk.example.com:8388, method=aes-128-gcm, password=abc, obfs=http, obfs-host=example.com, tag=HK
vmess=jp.example.com:443, method=chacha20-poly1305, password=bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb, obfs=wss, obfs-host=jp.example.com, obfs-uri=/qx, tls-verification=false, tag=JP
trojan=sg.example.com:443, password=tpw, tls-host=sg.example.com, tag=SG`
  r = P(qx)
  eq(r.proxies.length, 3, 'QX 解析 3 个节点')
  eq(r.proxies[0].name, 'HK', 'QX tag 作为节点名')
  eq(r.proxies[0].type, 'ss', 'QX ss type')
  eq(r.proxies[1].network, 'ws', 'QX vmess ws')
  eq(r.proxies[1].tls, true, 'QX vmess wss tls')
  eq(r.proxies[1]['ws-opts'].path, '/qx', 'QX vmess ws path')
  eq(r.proxies[1]['skip-cert-verify'], true, 'QX tls-verification=false')
  eq(r.proxies[1].cipher, 'chacha20-poly1305', 'QX vmess cipher')
  eq(r.proxies[2].type, 'trojan', 'QX trojan type')
  eq(r.proxies[2].sni, 'sg.example.com', 'QX trojan sni')

  // 4. Loon 风格（位置参数 Shadowsocks）
  const loon = `[Proxy]
Loon-SS = Shadowsocks, 1.2.3.4, 443, aes-128-gcm, "loonpw", udp=true`
  r = P(loon)
  eq(r.proxies.length, 1, 'Loon 解析 1 个节点')
  eq(r.proxies[0].cipher, 'aes-128-gcm', 'Loon ss cipher')
  eq(r.proxies[0].password, 'loonpw', 'Loon ss password')

  // 5. Clash proxy-providers 内联 payload
  const clashProv = `proxies: []
proxy-providers:
  p1:
    type: inline
    payload:
      - { name: P-SS, type: ss, server: 1.2.3.4, port: 443, cipher: aes-128-gcm, password: x }
      - { name: P-Vmess, type: vmess, server: v.example.com, port: 443, uuid: 33333333-3333-3333-3333-333333333333, alterId: 0, cipher: auto }`
  r = P(clashProv)
  eq(r.proxies.length, 2, 'proxy-providers payload 解析 2 个节点')
  eq(r.proxies[0].name, 'P-SS', 'proxy-providers 节点名')

  // 6. 多层 base64：base64(base64(URI 列表))
  const inner = Buffer.from('trojan://pw@t.example.com:443#B64-Trojan\n').toString('base64')
  const outer = Buffer.from(inner).toString('base64')
  r = P(outer)
  eq(r.proxies.length, 1, '双层 base64 解析 1 个节点')
  eq(r.proxies[0].type, 'trojan', '双层 base64 trojan')

  // 7. base64 包裹 Clash YAML
  const yamlText = `proxies:\n  - { name: Y-SS, type: ss, server: y.example.com, port: 443, cipher: aes-128-gcm, password: ypw }\n  - { name: Y-Trojan, type: trojan, server: yt.example.com, port: 443, password: ytpw, sni: yt.example.com }\n`
  r = P(Buffer.from(yamlText).toString('base64'))
  eq(r.proxies.length, 2, 'base64(Clash YAML) 解析 2 个节点')
  eq(r.proxies[1].type, 'trojan', 'base64 YAML 节点类型')

  // 8. 整段 URL 编码的 base64 节点列表（= 变 %3D）
  const b64 = Buffer.from('ss://YWVzLTEyOC1nY206cHc@1.2.3.4:8388#Pct\n').toString('base64')
  const pct = encodeURIComponent(b64)
  r = P(pct)
  eq(r.proxies.length, 1, 'URL 编码的 base64 解析 1 个节点')
  eq(r.proxies[0].type, 'ss', 'URL 编码 base64 ss')

  // 9. 混合状态行 + 裸 URI + 多余空白
  const mixed = `STATUS=ok\nREMARKS=hello\n  vless://44444444-4444-4444-4444-444444444444@v.example.com:443?security=tls&sni=v.example.com&type=ws&path=%2Fws&host=v.example.com#Mixed  \n`
  r = P(mixed)
  eq(r.proxies.length, 1, '混合前缀行 URI 解析 1 个节点')
  eq(r.proxies[0].network, 'ws', '混合 URI ws')
  eq(r.proxies[0]['ws-opts'].path, '/ws', '混合 URI ws path')

  // 10. 协议细节
  r = P('hysteria2://hy2.example.com:443?auth=queryAuth&sni=hy2.example.com#HY2Auth')
  eq(r.proxies[0].password, 'queryAuth', 'hy2 auth 查询参数兜底')
  r = P('tuic://tokenonly@tuic.example.com:443#TUICToken')
  eq(r.proxies[0].token, 'tokenonly', 'tuic 单 token userinfo 转 token')
  r = P('trojan://t.example.com:443?password=qpass#TrojanQ')
  eq(r.proxies[0].password, 'qpass', 'trojan query password 兜底')
  const vm = { v: '2', ps: 'VM', add: 'v.example.com', port: '443', id: '55555555-5555-5555-5555-555555555555', aid: '0', scy: 'auto', net: 'ws', path: '/v', host: 'v.example.com', tls: 'tls' }
  const vmUri = 'vmess://' + encodeURIComponent(Buffer.from(JSON.stringify(vm)).toString('base64'))
  r = P(vmUri)
  eq(r.proxies.length, 1, 'URL 编码的 vmess base64 解析 1 个节点')
  eq(r.proxies[0].network, 'ws', 'URL 编码 vmess ws')

  // 11. 纯垃圾仍然明确抛错
  for (const junk of ['not a sub', '%%%', '{"a":1}', 'vmess://bad', 'ss://@@@']) {
    let threw = false
    try { P(junk) } catch (e) { threw = /无法识别/.test(String(e.message)) }
    ok(threw, '垃圾输入仍抛 无法识别: ' + junk)
  }
  // 12. 顶层 JSON 数组
  r = P(JSON.stringify([{ name: 'ArrSS', type: 'ss', server: '1.2.3.4', port: 443, cipher: 'aes-128-gcm', password: 'x' }]))
  eq(r.proxies.length, 1, '顶层 JSON 数组解析 1 个节点')

  // 13. 所有新格式解析出的节点生成 mihomo 配置并通过真实内核 -t 校验
  const allProxies = []
  for (const txt of [JSON.stringify(xray), surge, qx, loon, clashProv]) {
    const pr = P(txt); for (const px of pr.proxies) allProxies.push({ ...px, name: px.name + '-' + allProxies.length })
  }
  const cfg = m.buildConfig(allProxies, [], { mixedPort: 17996, controllerPort: 19096, delayTestUrl: 'https://www.gstatic.com/generate_204', delayTestInterval: 300, customRules: [], groups: [], dns: {} }, [])
  const binName = process.arch === 'arm64' ? 'mihomo-arm64' : 'mihomo-x64'
  const bin = path.join(base, 'resources/bin', binName)
  if (fs.existsSync(bin)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subfmt-mh-'))
    try {
      for (const gf of ['country.mmdb', 'geosite.dat', 'ASN.mmdb']) {
        const srcGeo = path.join(base, 'resources/geo', gf)
        if (fs.existsSync(srcGeo)) fs.copyFileSync(srcGeo, path.join(dir, gf))
      }
      const cfgFile = path.join(dir, 'config.yaml')
      fs.writeFileSync(cfgFile, cfg)
      const rr = require('node:child_process').spawnSync(bin, ['-t', '-d', dir, '-f', cfgFile], { encoding: 'utf8', timeout: 40000 })
      ok(/test is successful/i.test((rr.stdout || '') + (rr.stderr || '')), '新格式节点配置通过 mihomo -t: ' + ((rr.stdout || '') + (rr.stderr || '')).slice(-400))
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  } else {
    console.log('SKIP 缺少 ' + binName + '，跳过 mihomo -t')
  }
} catch (e) {
  fail++; console.error('EXCEPTION', e && e.stack || e)
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
console.log('PASS=' + pass + ' FAIL=' + fail)
process.exit(fail ? 1 : 0)
