/**
 * 分享链接扩展协议：hysteria / hysteria2 / tuic / anytls / snell / ssr / socks5 / http(s)
 * 与 subscription.ts 的 parseNodeUri / toNodeUri 对称，保证 parse -> to -> parse 可逆。
 */

export const PROTO_URI_RE = /^(vmess|vless|ss|ssr|trojan|hysteria2?|hy2?|tuic|anytls|snell|socks5h?|socks|https?):\/\//im

/** 宽松 base64 解码：兼容 URL-safe、缺失 padding 和换行空白 */
export function b64DecodeLoose(s: string): string {
  let x = String(s || '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  while (x.length % 4) x += '='
  return Buffer.from(x, 'base64').toString('utf-8')
}

function b64u(s: string): string {
  return Buffer.from(s || '', 'utf-8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function b64uDecode(s: string): string {
  return b64DecodeLoose(s)
}

function boolParam(q: URLSearchParams, ...keys: string[]): boolean {
  for (const k of keys) {
    const v = q.get(k)
    if (v === '1' || v === 'true' || v === 'yes') return true
  }
  return false
}

function mbpsNum(v: any): string {
  const m = String(v ?? '').trim().match(/^(\d+(?:\.\d+)?)/)
  return m && Number(m[1]) > 0 ? m[1] : ''
}

function splitAlpn(v: string | null): string[] | undefined {
  if (!v) return undefined
  const arr = v.split(',').map((s) => s.trim()).filter(Boolean)
  return arr.length ? arr : undefined
}

export function parseExtraUri(uri: string): any | null {
  const u0 = uri.trim()
  try {
    // ---- Hysteria v1 ----
    if (u0.startsWith('hysteria://')) {
      const u = new URL(u0)
      const q = u.searchParams
      const auth = q.get('auth') || decodeURIComponent(u.username || '')
      const proxy: any = {
        name: decodeURIComponent(u.hash.slice(1)) || 'hysteria-node',
        type: 'hysteria',
        server: u.hostname,
        port: Number(u.port || 443),
        'auth-str': auth,
        udp: true
      }
      const sni = q.get('peer') || q.get('sni')
      if (sni) proxy.sni = sni
      const up = q.get('upmbps') || q.get('up')
      const down = q.get('downmbps') || q.get('down')
      if (up && Number(up) > 0) proxy.up = String(up)
      if (down && Number(down) > 0) proxy.down = String(down)
      const obfs = q.get('obfs')
      if (obfs && obfs !== 'none') proxy.obfs = obfs
      const proto = q.get('protocol')
      if (proto) proxy.protocol = proto
      if (boolParam(q, 'insecure', 'allowInsecure', 'allow_insecure', 'skip-cert-verify')) proxy['skip-cert-verify'] = true
      const alpn = splitAlpn(q.get('alpn'))
      if (alpn) proxy.alpn = alpn
      return proxy
    }
    if (u0.startsWith('hysteria2://') || u0.startsWith('hy2://')) {
      const u = new URL(u0.replace(/^hy2:\/\//, 'hysteria2://'))
      const q = u.searchParams
      const proxy: any = {
        name: decodeURIComponent(u.hash.slice(1)) || 'hysteria2-node',
        type: 'hysteria2',
        server: u.hostname,
        port: Number(u.port || 443),
        password: decodeURIComponent(u.username || '') || q.get('password') || '',
        udp: true
      }
      const sni = q.get('sni') || q.get('peer')
      if (sni) proxy.sni = sni
      if (boolParam(q, 'insecure', 'allowInsecure', 'allow_insecure', 'skip-cert-verify')) proxy['skip-cert-verify'] = true
      const obfs = q.get('obfs')
      if (obfs && obfs !== 'none') { proxy.obfs = obfs; const op = q.get('obfs-password'); if (op) proxy['obfs-password'] = op }
      const ports = q.get('mport') || q.get('ports')
      if (ports) proxy.ports = ports
      const alpn = splitAlpn(q.get('alpn'))
      if (alpn) proxy.alpn = alpn
      const pin = q.get('pinSHA256') || q.get('pin-sha256')
      if (pin && /^[0-9a-fA-F]{64}$/.test(pin)) proxy.fingerprint = pin
      const up = mbpsNum(q.get('up') || q.get('upmbps')); if (up) proxy.up = up
      const down = mbpsNum(q.get('down') || q.get('downmbps')); if (down) proxy.down = down
      const hop = Number(q.get('hop-interval') || q.get('hop_interval'))
      if (Number.isFinite(hop) && hop > 0) proxy['hop-interval'] = Math.round(hop)
      const fp = q.get('fp') || q.get('fingerprint'); if (fp) proxy['client-fingerprint'] = fp
      return proxy
    }
    if (u0.startsWith('tuic://')) {
      const u = new URL(u0)
      const q = u.searchParams
      const proxy: any = {
        name: decodeURIComponent(u.hash.slice(1)) || 'tuic-node',
        type: 'tuic',
        server: u.hostname,
        port: Number(u.port || 443),
        uuid: decodeURIComponent(u.username || ''),
        password: decodeURIComponent(u.password || ''),
        udp: true
      }
      const token = q.get('token')
      if (token && !proxy.password) proxy.token = token
      const sni = q.get('sni'); if (sni) proxy.sni = sni
      const alpn = splitAlpn(q.get('alpn')); if (alpn) proxy.alpn = alpn
      const cc = q.get('congestion_control') || q.get('congestion-controller'); if (cc) proxy['congestion-controller'] = cc
      const um = q.get('udp_relay_mode') || q.get('udp-relay-mode'); if (um) proxy['udp-relay-mode'] = um
      if (boolParam(q, 'allow_insecure', 'insecure', 'skip-cert-verify')) proxy['skip-cert-verify'] = true
      if (boolParam(q, 'disable_sni', 'disable-sni')) proxy['disable-sni'] = true
      if (boolParam(q, 'reduce_rtt', 'reduce-rtt')) proxy['reduce-rtt'] = true
      if (boolParam(q, 'udp_over_stream', 'udp-over-stream')) proxy['udp-over-stream'] = true
      if (q.get('heartbeat') && Number(q.get('heartbeat')) > 0) proxy.heartbeat = Number(q.get('heartbeat'))
      return proxy
    }
    if (u0.startsWith('anytls://')) {
      const u = new URL(u0)
      const q = u.searchParams
      const proxy: any = {
        name: decodeURIComponent(u.hash.slice(1)) || 'anytls-node',
        type: 'anytls',
        server: u.hostname,
        port: Number(u.port || 443),
        password: decodeURIComponent(u.username || '') || q.get('password') || '',
        udp: true
      }
      const sni = q.get('sni'); if (sni) proxy.sni = sni
      const alpn = splitAlpn(q.get('alpn')); if (alpn) proxy.alpn = alpn
      const fp = q.get('fp') || q.get('fingerprint'); if (fp) proxy['client-fingerprint'] = fp
      if (boolParam(q, 'insecure', 'allowInsecure', 'skip-cert-verify')) proxy['skip-cert-verify'] = true
      return proxy
    }
    if (u0.startsWith('snell://')) {
      const u = new URL(u0)
      const q = u.searchParams
      const proxy: any = {
        name: decodeURIComponent(u.hash.slice(1)) || 'snell-node',
        type: 'snell',
        server: u.hostname,
        port: Number(u.port || 443),
        psk: decodeURIComponent(u.username || '') || q.get('psk') || ''
      }
      const ver = q.get('version'); if (ver) proxy.version = Number(ver)
      const obfs = q.get('obfs')
      if (obfs) { const oo: any = { mode: obfs }; const oh = q.get('obfs-host'); if (oh) oo.host = oh; proxy['obfs-opts'] = oo }
      return proxy
    }
    if (u0.startsWith('ssr://')) {
      const body = u0.slice('ssr://'.length).split('#')[0]
      const qIdx = body.indexOf('/?')
      const main = qIdx >= 0 ? body.slice(0, qIdx) : body
      const dec = b64uDecode(main)
      const parts = dec.split(':')
      if (parts.length < 6) return null
      const proxy: any = {
        name: 'ssr-node',
        type: 'ssr',
        server: parts[0],
        port: Number(parts[1]),
        protocol: parts[2] || 'origin',
        cipher: parts[3] || 'aes-128-cfb',
        obfs: parts[4] || 'plain',
        password: b64uDecode(parts.slice(5).join(':')),
        udp: true
      }
      if (qIdx >= 0) {
        const params = new URLSearchParams(body.slice(qIdx + 2))
        const remarks = params.get('remarks')
        if (remarks) proxy.name = b64uDecode(remarks)
        const op = params.get('obfsparam')
        if (op) proxy['obfs-param'] = b64uDecode(op)
        const pp = params.get('protoparam')
        if (pp) proxy['protocol-param'] = b64uDecode(pp)
      }
      return proxy
    }
    if (u0.startsWith('socks5://') || u0.startsWith('socks://') || u0.startsWith('socks5h://')) {
      let raw = u0.replace(/^socks5h:\/\//, 'socks5://').replace(/^socks:\/\//, 'socks5://')
      // 兼容 legacy：socks://base64(user:pass)@host:port 或 socks://base64(user:pass@host:port)
      if (!raw.includes('@')) {
        const body = raw.slice('socks5://'.length).split('#')[0]
        const dec = b64DecodeLoose(body)
        if (dec && dec.includes('@')) raw = 'socks5://' + dec
      }
      let u: URL
      try {
        u = new URL(raw)
      } catch {
        const at = raw.lastIndexOf('@')
        if (at < 0) return null
        const ui = raw.slice('socks5://'.length, at)
        if (!ui.includes(':')) {
          const dec = b64DecodeLoose(ui)
          if (dec.includes(':')) raw = 'socks5://' + dec + raw.slice(at)
        }
        u = new URL(raw)
      }
      // socks://base64(user:pass)@host:port：URL 会把 base64 当 username
      if (u.username && !u.password && !u.username.includes(':')) {
        const dec = b64DecodeLoose(u.username)
        if (dec.includes(':')) {
          const i = dec.indexOf(':')
          const rebuilt = new URL(raw)
          rebuilt.username = dec.slice(0, i)
          rebuilt.password = dec.slice(i + 1)
          u = rebuilt
        }
      }
      const q = u.searchParams
      const proxy: any = {
        name: decodeURIComponent(u.hash.slice(1)) || 'socks5-node',
        type: 'socks5',
        server: u.hostname,
        port: Number(u.port || 1080),
        udp: true
      }
      if (u.username) proxy.username = decodeURIComponent(u.username)
      if (u.password) proxy.password = decodeURIComponent(u.password)
      if (boolParam(q, 'socks5-tls', 'tls', 'tls1')) proxy.tls = true
      const sni = q.get('sni'); if (sni) proxy.sni = sni
      if (boolParam(q, 'insecure', 'allowInsecure', 'skip-cert-verify')) proxy['skip-cert-verify'] = true
      return proxy
    }
    if (u0.startsWith('http://') || u0.startsWith('https://')) {
      const u = new URL(u0)
      const q = u.searchParams
      const secure = u.protocol === 'https:'
      const proxy: any = {
        name: decodeURIComponent(u.hash.slice(1)) || 'http-node',
        type: 'http',
        server: u.hostname,
        port: Number(u.port || (secure ? 443 : 8080))
      }
      if (secure) proxy.tls = true
      if (u.username) proxy.username = decodeURIComponent(u.username)
      if (u.password) proxy.password = decodeURIComponent(u.password)
      const sni = q.get('sni') || q.get('peer'); if (sni) proxy.sni = sni
      const alpn = splitAlpn(q.get('alpn')); if (alpn) proxy.alpn = alpn
      if (boolParam(q, 'insecure', 'allowInsecure', 'skip-cert-verify')) proxy['skip-cert-verify'] = true
      return proxy
    }
  } catch { return null }
  return null
}

export function toExtraUri(p: any): string {
  if (!p || !p.server) return ''
  const name = encodeURIComponent(p.name || '')
  if (p.type === 'hysteria') {
    if (!p['auth-str']) return ''
    const q = new URLSearchParams()
    q.set('auth', p['auth-str'])
    if (p.sni) q.set('peer', p.sni)
    if (p.up) q.set('upmbps', String(p.up))
    if (p.down) q.set('downmbps', String(p.down))
    if (p.obfs) q.set('obfs', p.obfs)
    if (p.protocol) q.set('protocol', p.protocol)
    if (p['skip-cert-verify']) q.set('insecure', '1')
    if (Array.isArray(p.alpn) && p.alpn.length) q.set('alpn', p.alpn.join(','))
    const qs = q.toString()
    return 'hysteria://' + p.server + ':' + (p.port || 443) + (qs ? '?' + qs : '') + '#' + name
  }
  if (p.type === 'hysteria2') {
    if (!p.password) return ''
    const q = new URLSearchParams()
    if (p.sni) q.set('sni', p.sni)
    if (p['skip-cert-verify']) q.set('insecure', '1')
    if (p.obfs) { q.set('obfs', p.obfs); if (p['obfs-password']) q.set('obfs-password', p['obfs-password']) }
    if (p.ports) q.set('mport', p.ports)
    if (Array.isArray(p.alpn) && p.alpn.length) q.set('alpn', p.alpn.join(','))
    if (p.fingerprint) q.set('pinSHA256', p.fingerprint)
    const up = mbpsNum(p.up); if (up) q.set('up', up)
    const down = mbpsNum(p.down); if (down) q.set('down', down)
    if (Number(p['hop-interval']) > 0) q.set('hop-interval', String(Math.round(Number(p['hop-interval']))))
    if (p['client-fingerprint']) q.set('fp', p['client-fingerprint'])
    const qs = q.toString()
    return 'hysteria2://' + encodeURIComponent(p.password || '') + '@' + p.server + ':' + (p.port || 443) + (qs ? '?' + qs : '') + '#' + name
  }
  if (p.type === 'tuic') {
    if ((!p.uuid || !p.password) && !p.token) return ''
    const q = new URLSearchParams()
    if (p.sni) q.set('sni', p.sni)
    if (p.alpn) q.set('alpn', Array.isArray(p.alpn) ? p.alpn.join(',') : p.alpn)
    if (p['congestion-controller']) q.set('congestion_control', p['congestion-controller'])
    if (p['udp-relay-mode']) q.set('udp_relay_mode', p['udp-relay-mode'])
    if (p['skip-cert-verify']) q.set('allow_insecure', '1')
    if (p['disable-sni']) q.set('disable_sni', '1')
    if (p['reduce-rtt']) q.set('reduce_rtt', '1')
    if (p['udp-over-stream']) q.set('udp_over_stream', '1')
    if (p.heartbeat) q.set('heartbeat', String(p.heartbeat))
    if (p.token) q.set('token', p.token)
    const qs = q.toString()
    const auth = p.token ? '' : encodeURIComponent(p.uuid || '') + ':' + encodeURIComponent(p.password || '')
    return 'tuic://' + auth + '@' + p.server + ':' + (p.port || 443) + (qs ? '?' + qs : '') + '#' + name
  }
  if (p.type === 'anytls') {
    if (!p.password) return ''
    const q = new URLSearchParams()
    if (p.sni) q.set('sni', p.sni)
    if (Array.isArray(p.alpn) && p.alpn.length) q.set('alpn', p.alpn.join(','))
    if (p['client-fingerprint']) q.set('fp', p['client-fingerprint'])
    if (p['skip-cert-verify']) q.set('insecure', '1')
    const qs = q.toString()
    return 'anytls://' + encodeURIComponent(p.password || '') + '@' + p.server + ':' + (p.port || 443) + (qs ? '?' + qs : '') + '#' + name
  }
  if (p.type === 'snell') {
    if (!p.psk) return ''
    const q = new URLSearchParams()
    if (p.version) q.set('version', String(p.version))
    if (p['obfs-opts'] && p['obfs-opts'].mode) { q.set('obfs', p['obfs-opts'].mode); if (p['obfs-opts'].host) q.set('obfs-host', p['obfs-opts'].host) }
    const qs = q.toString()
    return 'snell://' + encodeURIComponent(p.psk || '') + '@' + p.server + ':' + (p.port || 443) + (qs ? '?' + qs : '') + '#' + name
  }
  if (p.type === 'ssr') {
    if (!p.cipher || !p.password) return ''
    const main = [p.server, p.port || 443, p.protocol || 'origin', p.cipher || 'aes-128-cfb', p.obfs || 'plain', b64u(p.password || '')].join(':')
    const q = new URLSearchParams()
    if (p['obfs-param']) q.set('obfsparam', b64u(p['obfs-param']))
    if (p['protocol-param']) q.set('protoparam', b64u(p['protocol-param']))
    q.set('remarks', b64u(p.name || ''))
    return 'ssr://' + b64u(main) + '/?' + q.toString()
  }
  if (p.type === 'socks5') {
    const q = new URLSearchParams()
    if (p.tls) q.set('socks5-tls', '1')
    if (p.sni) q.set('sni', p.sni)
    if (p['skip-cert-verify']) q.set('insecure', '1')
    const qs = q.toString()
    const auth = p.username ? encodeURIComponent(p.username) + (p.password ? ':' + encodeURIComponent(p.password) : '') + '@' : ''
    return 'socks5://' + auth + p.server + ':' + (p.port || 1080) + (qs ? '?' + qs : '') + '#' + name
  }
  if (p.type === 'http') {
    const q = new URLSearchParams()
    if (p.sni) q.set('sni', p.sni)
    if (Array.isArray(p.alpn) && p.alpn.length) q.set('alpn', p.alpn.join(','))
    if (p['skip-cert-verify']) q.set('insecure', '1')
    const qs = q.toString()
    const auth = p.username ? encodeURIComponent(p.username) + (p.password ? ':' + encodeURIComponent(p.password) : '') + '@' : ''
    const scheme = p.tls ? 'https' : 'http'
    const port = p.port || (p.tls ? 443 : 8080)
    return scheme + '://' + auth + p.server + ':' + port + (qs ? '?' + qs : '') + '#' + name
  }
  return ''
}