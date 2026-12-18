/* HTTPS MITM 真解密端到端门禁：起真 HTTPS 服务器 + 真 CONNECT 上游 + 真客户端
   断言：明文解密、请求体捕获、http-response 脚本注入、URL rewrite 302、白名单外透传 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const tls = require('node:tls')
const { createRequire } = require('node:module')
const base = path.resolve(__dirname, '..')
const req = createRequire(path.join(base, 'package.json'))
const esbuild = req('esbuild')
const vm = require('node:vm')
const forge = req('node-forge')

let pass = 0, fail = 0
const failures = []
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy') }
function test(name, fn) {
  return Promise.resolve().then(fn).then(() => { pass++; console.log('  PASS ' + name) },
    (e) => { fail++; failures.push(name + ': ' + e.message); console.log('  FAIL ' + name + ' -> ' + e.message) })
}
function loadBundle(entry) {
  const out = esbuild.buildSync({ entryPoints: [path.join(base, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', external: ['electron'] }).outputFiles[0].text
  const module = { exports: {} }
  const fn = vm.runInThisContext('(function(exports, module, require){' + out + '\n})')
  fn(module.exports, module, require)
  return module.exports
}
const mitm = loadBundle('src/main/mitm.ts')
const rewriteMod = loadBundle('src/main/rewrite.ts')

const SECRET = 'PLAIN_TEXT_SECRET_9f3a'
const HOST = 'localhost'
const HTTPS_PORT = 14433
const UPSTREAM_PORT = 17899

function makeSelfSigned(host, caCertPem, caKeyPem) {
  const caCert = forge.pki.certificateFromPem(caCertPem)
  const caKey = forge.pki.privateKeyFromPem(caKeyPem)
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 86400000)
  cert.validity.notAfter = new Date(Date.now() + 365 * 86400000)
  cert.setSubject([{ name: 'commonName', value: host }])
  cert.setIssuer(caCert.subject.attributes)
  cert.setExtensions([{ name: 'basicConstraints', cA: false }, { name: 'keyUsage', digitalSignature: true, keyEncipherment: true }, { name: 'extKeyUsage', serverAuth: true }, { name: 'subjectAltName', altNames: [{ type: 2, value: host }] }])
  cert.sign(caKey, forge.md.sha256.create())
  return { cert: forge.pki.certificateToPem(cert), key: forge.pki.privateKeyToPem(keys.privateKey) }
}

function startHttpsServer(ca) {
  const kp = makeSelfSigned(HOST, ca.cert, ca.key)
  const srv = https.createServer({ key: kp.key, cert: kp.cert }, (req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf-8')
      if (req.url === '/api/secret') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ secret: SECRET, echo: body }))
      } else { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('PLAIN_ROOT_' + body) }
    })
  })
  return new Promise(r => srv.listen(HTTPS_PORT, '127.0.0.1', () => r(srv)))
}

/** 极简 CONNECT 上游代理（模拟 mihomo 混合端口）：只做隧道透传 */
function startUpstream() {
  const srv = http.createServer((req, res) => { res.writeHead(400); res.end() })
  srv.on('connect', (req, clientSocket, head) => {
    const [host, port] = String(req.url || '').split(':')
    const up = net.connect(Number(port || 443), host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head && head.length) up.write(head)
      up.pipe(clientSocket); clientSocket.pipe(up)
    })
    up.on('error', () => clientSocket.destroy())
    clientSocket.on('error', () => up.destroy())
  })
  return new Promise(r => srv.listen(UPSTREAM_PORT, '127.0.0.1', () => r(srv)))
}

/** 通过 MITM 代理发 HTTPS 请求，返回明文响应体 */
function httpsThroughMitm(port, path, method, body, caPem) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      sock.write('CONNECT ' + HOST + ':' + HTTPS_PORT + ' HTTP/1.1\r\nHost: ' + HOST + ':' + HTTPS_PORT + '\r\n\r\n')
    })
    let buf = Buffer.alloc(0)
    let established = false
    let t = null
    const done = (err, val) => { if (t) clearTimeout(t); try { sock.destroy() } catch {}; if (err) reject(err); else resolve(val) }
    t = setTimeout(() => done(new Error('MITM 请求超时')), 12000)
    sock.on('data', (chunk) => {
      if (!established) {
        buf = Buffer.concat([buf, chunk])
        const i = buf.indexOf('\r\n\r\n')
        if (i < 0) return
        const head = buf.slice(0, i).toString('latin1')
        if (!/^HTTP\/1\.[01] 200/.test(head)) { done(new Error('CONNECT 未建立: ' + head.split('\r\n')[0])); return }
        established = true
        const rest = buf.slice(i + 4)
        const ts = tls.connect({ socket: sock, ca: caPem, servername: HOST }, () => {
          const payload = body === undefined ? null : Buffer.from(body, 'utf-8')
          const req = method + ' ' + path + ' HTTP/1.1\r\nHost: ' + HOST + ':' + HTTPS_PORT +
            '\r\nAccept: */*\r\nConnection: close\r\n' +
            (payload ? 'Content-Type: application/json\r\nContent-Length: ' + payload.length + '\r\n' : '') + '\r\n'
          ts.write(req)
          if (payload) ts.write(payload)
        })
        let raw = ''
        ts.on('data', d => { raw += d.toString('utf-8') })
        ts.on('end', () => done(null, raw))
        ts.on('error', e => done(new Error('TLS 错误: ' + e.message)))
        if (rest.length) ts.unshift(rest)
        return
      }
    })
    sock.on('error', e => done(new Error('socket 错误: ' + e.message)))
  })
}

(async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'xhj-mitm-e2e-'))
  const ca = mitm.ensureCA(userData)
  const httpsSrv = await startHttpsServer(ca)
  const upstream = await startUpstream()
  mitm.mitmState.port = 17898
  mitm.setHostnames([HOST])
  const port = await mitm.startMitm(userData, UPSTREAM_PORT)

  console.log('\n== A. 真 HTTPS 解密（核心）==')
  await test('GET 经 MITM 拿到明文响应体（证明 TLS 真的被解密）', async () => {
    const raw = await httpsThroughMitm(port, '/api/secret', 'GET', undefined, ca.cert)
    ok(raw.includes(SECRET), '响应体未解密出明文 SECRET，实际: ' + raw.slice(0, 200))
    ok(raw.startsWith('HTTP/1.1 200'), '状态行异常: ' + raw.slice(0, 80))
  })
  await test('解密记录里 reqBody/respBody 是明文', async () => {
    const recs = mitm.mitmState.records
    ok(recs.length > 0, '无解密记录')
    const r = recs[0]
    ok(r.url.startsWith('https://'), '记录 URL 非 https: ' + r.url)
    ok(r.respBody.includes(SECRET), '记录 respBody 非明文')
  })
  await test('POST 请求体被解密捕获', async () => {
    const payload = JSON.stringify({ user: 'alice', pw: 'p@ss' })
    await httpsThroughMitm(port, '/api/secret', 'POST', payload, ca.cert)
    const rec = mitm.mitmState.records.find(r => r.method === 'POST')
    ok(rec, '无 POST 记录')
    ok(rec.reqBody.includes('alice'), '请求体未解密: ' + rec.reqBody.slice(0, 120))
  })

  console.log('\n== B. http-response 脚本注入（证明脚本真执行）==')
  mitm.setScripts([{ id: 's1', name: 'mod', type: 'http-response', engine: 'auto', pattern: '.*/api/secret', enabled: true,
    code: '$response.body = $response.body.replace(/' + SECRET + '/g, "PWNED_BY_SCRIPT"); $done({ body: $response.body });' }])
  await test('脚本把响应体里的 SECRET 改掉，客户端收到改后内容', async () => {
    const raw = await httpsThroughMitm(port, '/api/secret', 'GET', undefined, ca.cert)
    ok(raw.includes('PWNED_BY_SCRIPT'), '脚本未生效，响应: ' + raw.slice(-260))
    ok(!raw.includes(SECRET), '脚本未替换原 SECRET')
  })
  mitm.setScripts([])

  console.log('\n== C. URL rewrite 302 ==')
  const rw = rewriteMod.emptyRewrite()
  rw.urlRewrites = [{ id: 'u1', type: '302', pattern: '^https?://[^/]+/api/secret$', replacement: 'https://example.com/moved' }]
  mitm.setRewriteConfig(rw)
  await test('URL 重写命中返回 302 且不发上游', async () => {
    const raw = await httpsThroughMitm(port, '/api/secret', 'GET', undefined, ca.cert)
    ok(/^HTTP\/1\.1 302/.test(raw), '未返回 302: ' + raw.slice(0, 120))
  })
  mitm.setRewriteConfig(rewriteMod.emptyRewrite())

  console.log('\n== D. 白名单外主机透传（不污染全部流量）==')
  mitm.setHostnames(['decoy.test'])
  await test('不在白名单的主机走纯隧道，不产生解密记录', async () => {
    const before = mitm.mitmState.records.length
    const raw = await httpsThroughMitm(port, '/other', 'GET', undefined, ca.cert)
    ok(raw.includes('PLAIN_ROOT_'), '透传响应异常: ' + raw.slice(0, 160))
    ok(mitm.mitmState.records.length === before, '透传不应新增解密记录，实际 ' + before + ' → ' + mitm.mitmState.records.length)
  })

  mitm.stopMitm()
  httpsSrv.close(); upstream.close()
  console.log('\nPASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
  mitm.setRewriteConfig(rw)
  await test('URL 重写命中返回 302 且不发上游', async () => {
    const raw = await httpsThroughMitm(port, '/api/secret', 'GET', undefined, ca.cert)
    ok(/^HTTP\/1\.1 302/.test(raw), '未返回 302: ' + raw.slice(0, 120))
  })
  mitm.setRewriteConfig(rewriteMod.emptyRewrite())

  console.log('\n== D. 白名单外主机透传（不污染全部流量）==')
  await test('不在白名单的主机走纯隧道，不产生解密记录', async () => {
    const before = mitm.mitmState.records.length
    const raw = await httpsThroughMitm(port, '/other', 'GET', undefined, ca.cert)
    ok(raw.includes('PLAIN_ROOT_'), '透传响应异常: ' + raw.slice(0, 160))
    ok(mitm.mitmState.records.length === before, '透传不应新增解密记录')
  })

  mitm.stopMitm()
  httpsSrv.close(); upstream.close()
  console.log('\nPASS=' + pass + ' FAIL=' + fail)
  if (fail) { console.log('失败明细:'); failures.forEach(f => console.log(' - ' + f)); process.exit(1) }
  process.exit(0)
})().catch(e => { console.error('测试异常: ' + (e && e.stack || e)); process.exit(1) })