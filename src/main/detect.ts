import net from 'node:net'
import http from 'node:http'
import dns from 'node:dns'
import { execFile } from 'node:child_process'

export interface DetectResult {
  ts: number
  coreRunning: boolean
  controller: { ok: boolean; ms: number }
  mixedPort: { ok: boolean; ms: number; port: number }
  proxy: { ok: boolean; status: number; ms: number; error?: string; url: string }
  dns: { ok: boolean; ip: string; ms: number; error?: string; host: string }
  systemProxy: { on: boolean; port: string }
  summary: string
}

export function parseScutilProxy(text: string): { on: boolean; port: string } {
  const get = (k: string) => { const m = String(text || '').match(new RegExp('\\b' + k + '\\s*:\\s*(\\S+)')); return m ? m[1] : '' }
  const httpOn = get('HTTPEnable') === '1'
  const httpsOn = get('HTTPSEnable') === '1'
  const socksOn = get('SOCKSEnable') === '1'
  const port = (httpsOn && get('HTTPSPort')) || (httpOn && get('HTTPPort')) || (socksOn && get('SOCKSPort')) || ''
  return { on: httpOn || httpsOn || socksOn, port: String(port || '') }
}

function tcpCheck(host: string, port: number, timeoutMs = 1500): Promise<{ ok: boolean; ms: number }> {
  return new Promise((resolve) => {
    const t0 = Date.now()
    let done = false
    const doneWith = (ok: boolean) => { if (done) return; done = true; try { sock.destroy() } catch { /* ignore */ } resolve({ ok, ms: Date.now() - t0 }) }
    const sock = net.createConnection({ host, port })
    sock.setTimeout(timeoutMs)
    sock.once('connect', () => doneWith(true))
    sock.once('timeout', () => doneWith(false))
    sock.once('error', () => doneWith(false))
  })
}

function proxyHttpCheck(port: number, url = 'http://www.gstatic.com/generate_204', timeoutMs = 5000): Promise<{ ok: boolean; status: number; ms: number; error?: string }> {
  return new Promise((resolve) => {
    const t0 = Date.now()
    // HTTP 代理诊断走明文 HTTP 请求（https 目标需要 CONNECT 隧道，205 状态会被误报为失败）
    const pathUrl = String(url || '').replace(/^https:\/\//i, 'http://')
    const req = http.request({ host: '127.0.0.1', port, path: pathUrl, method: 'GET', timeout: timeoutMs }, (res) => {
      res.resume()
      const status = res.statusCode || 0
      resolve({ ok: status >= 200 && status < 400, status, ms: Date.now() - t0 })
    })
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 0, ms: Date.now() - t0, error: 'timeout' }) })
    req.on('error', (e: any) => resolve({ ok: false, status: 0, ms: Date.now() - t0, error: String(e && e.code || e && e.message || e) }))
    req.end()
  })
}

function sysProxyInfoFromMac(): Promise<{ on: boolean; port: string }> {
  return new Promise((resolve) => {
    if (process.platform !== 'darwin') { resolve({ on: false, port: '' }); return }
    execFile('scutil', ['--proxy'], { timeout: 2000 }, (err, stdout) => {
      if (err) resolve({ on: false, port: '' })
      else resolve(parseScutilProxy(String(stdout || '')))
    })
  })
}

/** 检测代理（手册 §检测代理）：内核/控制器/混合端口/HTTP 代理连通性/DNS/系统代理 */
export async function detectProxy(settings: any, coreRunning: boolean): Promise<DetectResult> {
  const mixedPort = Number(settings?.mixedPort || 7897)
  const controllerPort = Number(settings?.controllerPort || 9090)
  const testUrl = String(settings?.delayTestUrl || 'http://www.gstatic.com/generate_204')
  const [controller, mixed, proxy, sys] = await Promise.all([
    tcpCheck('127.0.0.1', controllerPort),
    tcpCheck('127.0.0.1', mixedPort),
    proxyHttpCheck(mixedPort, testUrl),
    sysProxyInfoFromMac()
  ])
  const dnsT0 = Date.now()
  let dnsRes: { ok: boolean; ip: string; ms: number; error?: string; host: string } = { ok: false, ip: '', ms: 0, host: 'www.gstatic.com' }
  try {
    const r = await dns.promises.lookup('www.gstatic.com', { family: 4 })
    dnsRes = { ok: true, ip: r.address, ms: Date.now() - dnsT0, host: 'www.gstatic.com' }
  } catch (e: any) { dnsRes = { ok: false, ip: '', ms: Date.now() - dnsT0, host: 'www.gstatic.com', error: String(e && e.code || e) } }
  const items = [coreRunning, controller.ok, mixed.ok, proxy.ok, dnsRes.ok]
  const okCount = items.filter(Boolean).length
  const summary = okCount === items.length ? '全部正常' : `异常 ${items.length - okCount} 项：` + [
    !coreRunning && '内核未运行', !controller.ok && '控制器不可达', !mixed.ok && '混合端口不可达',
    !proxy.ok && '代理请求失败', !dnsRes.ok && 'DNS 解析失败'
  ].filter(Boolean).join('、')
  return { ts: Date.now(), coreRunning, controller, mixedPort: { ...mixed, port: mixedPort }, proxy: { ...proxy, url: testUrl }, dns: dnsRes, systemProxy: sys, summary }
}
