/**
 * 分享链接扩展协议：hysteria2 / tuic / anytls / snell / ssr / socks5 / http
 * 与 subscription.ts 的 parseNodeUri / toNodeUri 对称，保证 parse -> to -> parse 可逆。
 */

export const PROTO_URI_RE = /^(vmess|vless|ss|ssr|trojan|hysteria2|hy2|tuic|anytls|snell|socks5|socks|http|https):\/\//m

function b64u(s: string): string {
  return Buffer.from(s || '', 'utf-8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function b64uDecode(s: string): string {
  return Buffer.from((s || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8')
}

export function parseExtraUri(uri: string): any | null {
  const u0 = uri.trim()
  try {
    if (u0.startsWith('hysteria2://') || u0.startsWith('hy2://')) {
      const u = new URL(u0.replace(/^hy2:\/\//, 'hysteria2://'))
      const q = u.searchParams
      const proxy: any = {
        name: decodeURIComponent(u.hash.slice(1)) || 'hysteria2-node',
        type: 'hysteria2',
        server: u.hostname,
        port: Number(u.port || 443),
        password: decodeURIComponent(u.username || ''),
        udp: true
      }
      const sni = q.get('sni') || q.get('peer')
      if (sni) proxy.sni = sni
      if (q.get('insecure') === '1' || q.get('allowInsecure') === '1' || q.get('skip-cert-verify') === '1') proxy['skip-cert-verify'] = true
      const obfs = q.get('obfs')
      if (obfs) { proxy.obfs = obfs; const op = q.get('obfs-password'); if (op) proxy['obfs-password'] = op }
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
      const sni = q.get('sni'); if (sni) proxy.sni = sni
      const alpn = q.get('alpn'); if (alpn) proxy.alpn = alpn.split(',').map(s => s.trim()).filter(Boolean)
      const cc = q.get('congestion_control') || q.get('congestion-controller'); if (cc) proxy['congestion-controller'] = cc
      const um = q.get('udp_relay_mode') || q.get('udp-relay-mode'); if (um) proxy['udp-relay-mode'] = um
      if (q.get('allow_insecure') === '1' || q.get('insecure') === '1' || q.get('skip-cert-verify') === '1') proxy['skip-cert-verify'] = true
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
        password: decodeURIComponent(u.username || ''),
        udp: true
      }
      const sni = q.get('sni'); if (sni) proxy.sni = sni
      if (q.get('insecure') === '1' || q.get('allowInsecure') === '1' || q.get('skip-cert-verify') === '1') proxy['skip-cert-verify'] = true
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
        psk: decodeURIComponent(u.username || '')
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
        password: Buffer.from(parts.slice(5).join(':'), 'base64').toString('utf-8'),
        udp: true
      }
      if (qIdx >= 0) {
        const params = new URLSearchParams(body.slice(qIdx + 2))
        const remarks = params.get('remarks')
        if (remarks) proxy.name = Buffer.from(remarks, 'base64').toString('utf-8')
        const op = params.get('obfsparam')
        if (op) proxy['obfs-param'] = Buffer.from(op, 'base64').toString('utf-8')
        const pp = params.get('protoparam')
        if (pp) proxy['protocol-param'] = Buffer.from(pp, 'base64').toString('utf-8')
      }
      return proxy
    }
    if (u0.startsWith('socks5://') || u0.startsWith('socks://')) {
      const u = new URL(u0)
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
      if (q.get('socks5-tls') === '1' || q.get('tls') === '1') proxy.tls = true
      const sni = q.get('sni'); if (sni) proxy.sni = sni
      if (q.get('insecure') === '1' || q.get('allowInsecure') === '1') proxy['skip-cert-verify'] = true
      return proxy
    }
    if (u0.startsWith('http://') || u0.startsWith('https://')) {
      const u = new URL(u0)
      const q = u.searchParams
      const proxy: any = {
        name: decodeURIComponent(u.hash.slice(1)) || 'http-node',
        type: 'http',
        server: u.hostname,
        port: Number(u.port || 8080)
      }
      if (u.username) proxy.username = decodeURIComponent(u.username)
      if (u.password) proxy.password = decodeURIComponent(u.password)
      const sni = q.get('sni'); if (sni) proxy.sni = sni
      if (q.get('insecure') === '1' || q.get('allowInsecure') === '1') proxy['skip-cert-verify'] = true
      return proxy
    }
  } catch { return null }
  return null
}

export function toExtraUri(p: any): string {
  if (!p || !p.server) return ''
  const name = encodeURIComponent(p.name || '')
  if (p.type === 'hysteria2') {
    if (!p.password) return ''
    const q = new URLSearchParams()
    if (p.sni) q.set('sni', p.sni)
    if (p['skip-cert-verify']) q.set('insecure', '1')
    if (p.obfs) { q.set('obfs', p.obfs); if (p['obfs-password']) q.set('obfs-password', p['obfs-password']) }
    const qs = q.toString()
    return 'hysteria2://' + encodeURIComponent(p.password || '') + '@' + p.server + ':' + (p.port || 443) + (qs ? '?' + qs : '') + '#' + name
  }
  if (p.type === 'tuic') {
    if (!p.uuid || !p.password) return ''
    const q = new URLSearchParams()
    if (p.sni) q.set('sni', p.sni)
    if (p.alpn) q.set('alpn', Array.isArray(p.alpn) ? p.alpn.join(',') : p.alpn)
    if (p['congestion-controller']) q.set('congestion_control', p['congestion-controller'])
    if (p['udp-relay-mode']) q.set('udp_relay_mode', p['udp-relay-mode'])
    if (p['skip-cert-verify']) q.set('allow_insecure', '1')
    const qs = q.toString()
    return 'tuic://' + encodeURIComponent(p.uuid || '') + ':' + encodeURIComponent(p.password || '') + '@' + p.server + ':' + (p.port || 443) + (qs ? '?' + qs : '') + '#' + name
  }
  if (p.type === 'anytls') {
    if (!p.password) return ''
    const q = new URLSearchParams()
    if (p.sni) q.set('sni', p.sni)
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
    if (p['skip-cert-verify']) q.set('insecure', '1')
    const qs = q.toString()
    const auth = p.username ? encodeURIComponent(p.username) + (p.password ? ':' + encodeURIComponent(p.password) : '') + '@' : ''
    return 'http://' + auth + p.server + ':' + (p.port || 8080) + (qs ? '?' + qs : '') + '#' + name
  }
  return ''
}
