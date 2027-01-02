/* iMrocket Link — macOS / Android / HarmonyOS 共用的移动端界面与配对协议实现 */
(function () {
  'use strict'

  const VERSION = '1.4.1'
  const SCHEME = 'imrocketlink'
  const DEMO_CONFIG = {
    host: '192.168.1.20',
    port: 47821,
    token: 'demo-token-not-a-real-secret',
    fingerprint: '4A:9F:1C:7B:2D:8E:55:30:C1:64:AB:9D:0E:72:F3:18:6B:4C:D5:91:2A:7E:08:63:B4:E9:17:FC:5D:32:A8:40'
  }

  const ICON = {
    bolt: '<svg viewBox="0 0 24 24"><path d="M13.2 2.4 4.8 13.1c-.4.5 0 1.3.7 1.3h4.2l-1 7.2c-.1.7.9 1.1 1.3.5l8.4-10.7c.4-.5 0-1.3-.7-1.3h-4.2l1-7.2c.1-.7-.9-1.1-1.3-.5Z"/></svg>',
    power: '<svg viewBox="0 0 24 24"><path d="M11 2.8h2c.4 0 .8.4.8.8v7.2c0 .4-.4.8-.8.8h-2c-.4 0-.8-.4-.8-.8V3.6c0-.4.4-.8.8-.8Zm-3.7 3.3c.3.3.3.8 0 1.1L6 8.6a6.8 6.8 0 1 0 12 0l-1.3-1.4a.8.8 0 0 1 1.1-1.1L19.3 7.6a8.4 8.4 0 1 1-14.6.0l1.4-1.5c.3-.3.9-.3 1.2 0Z"/></svg>',
    refresh: '<svg viewBox="0 0 24 24"><path d="M17.65 6.35A8 8 0 1 0 19.73 14h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35Z"/></svg>',
    wand: '<svg viewBox="0 0 24 24"><path d="m14.7 4.1 1-2.1c.2-.4.8-.4 1 0l1 2.1 2.1 1c.4.2.4.8 0 1l-2.1 1-1 2.1c-.2.4-.8.4-1 0l-1-2.1-2.1-1c-.4-.2-.4-.8 0-1l2.1-1Zm-3.9 5.7 4 4c.3.3.3.8 0 1.1L5.2 24H0l15.3-14.2c.3-.3.8-.3 1.1 0h-.6Z" transform="translate(2 0) scale(.86)"/><path d="m4.5 14.9 4.8 4.8-2.1 2.1a.9.9 0 0 1-1.3 0l-2.3-2.3a.9.9 0 0 1 0-1.3l.9-3.3Z"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M9.4 17.2 4.6 12.4l1.5-1.5 3.3 3.3 8.5-8.5 1.5 1.5-10 10Z"/></svg>',
    globe: '<svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm6.9 8.2h-2.9a13 13 0 0 0-1.2-5.1 7.2 7.2 0 0 1 4.1 5.1ZM12 4.9c.8 1.1 1.5 2.9 1.7 6.3h-3.4c.2-3.4.9-5.2 1.7-6.3ZM7.2 6.1a13 13 0 0 0-1.2 5.1H3.1a7.2 7.2 0 0 1 4.1-5.1ZM3.1 13h2.9a13 13 0 0 0 1.2 5.1A7.2 7.2 0 0 1 3.1 13Zm5 0h3.9c-.2 3.4-.9 5.2-1.7 6.3-.8-1.1-1.5-2.9-2.2-6.3Zm4.3 5.1c.8-1.1 1.5-2.9 1.7-6.3h3.9c-.7 3.4-1.4 5.2-2.2 6.3-.8-.2-1.6-.2-2.4 0Zm5.6-.0a13 13 0 0 0 1.2-5.1h2.9a7.2 7.2 0 0 1-4.1 5.1Z"/></svg>',
    stethoscope: '<svg viewBox="0 0 24 24"><path d="M3 11.2h3.7l2.1-5.7c.2-.5.9-.5 1.1 0l3.5 10.2 1.7-4.5c.1-.4.5-.6.9-.6H21v1.9h-4.2l-2.4 6.4c-.2.5-.9.5-1.1 0L9.8 8.7l-1.3 3.6c-.2.4-.5.7-1 .7H3v-1.8Z"/></svg>',
    crown: '<svg viewBox="0 0 24 24"><path d="m3.2 7.2 4.5 3.4L12 4.4l4.3 6.2 4.5-3.4-1.6 10.3H4.8L3.2 7.2Zm2.3 12h13v1.6h-13v-1.6Z"/></svg>',
    shield: '<svg viewBox="0 0 24 24"><path d="M12 2.6 4.8 5.4v5.5c0 4.8 3 9.2 7.2 10.5 4.2-1.3 7.2-5.7 7.2-10.5V5.4L12 2.6Zm-1 12.9-3.1-3.1 1.4-1.4 1.7 1.7 4.1-4.1 1.4 1.4-5.5 5.5Z"/></svg>',
    lock: '<svg viewBox="0 0 24 24"><path d="M12 2.8a4.2 4.2 0 0 0-4.2 4.2v2.4H6.4A1.4 1.4 0 0 0 5 10.8v8.4c0 .8.6 1.4 1.4 1.4h11.2c.8 0 1.4-.6 1.4-1.4v-8.4c0-.8-.6-1.4-1.4-1.4h-1.4V7A4.2 4.2 0 0 0 12 2.8Zm-2.4 6.6V7a2.4 2.4 0 0 1 4.8 0v2.4H9.6ZM12 12.3c.8 0 1.4.6 1.4 1.4 0 .5-.2.9-.6 1.2v1.8h-1.6v-1.8a1.5 1.5 0 0 1-.6-1.2c0-.8.6-1.4 1.4-1.4Z"/></svg>',
    key: '<svg viewBox="0 0 24 24"><path d="M15.3 3.2a5.8 5.8 0 0 0-5.6 7.3L3 17.2v3.6h3.6v-2h2v-2h2l1.6-1.6a5.8 5.8 0 1 0 3.1-12Zm1.6 4.6a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z"/></svg>',
    wifiOff: '<svg viewBox="0 0 24 24"><path d="m3.3 4.7 1.4-1.4 16 16-1.4 1.4-2.8-2.8A9.8 9.8 0 0 1 12 19a10 10 0 0 1-6.2-2.1l1.4-1.5A8 8 0 0 0 12 17c.9 0 1.7-.2 2.4-.5l-2-2a4.6 4.6 0 0 1-4.3-1.3l1.4-1.5a2.7 2.7 0 0 0 1.6.8L4.6 6.9l-1.3-2.2Zm4.1-.9A10.2 10.2 0 0 1 12 3c2.7 0 5.3.9 7.4 2.4l-1.4 1.5A8 8 0 0 0 12 5c-1.2 0-2.4.2-3.4.7L7.4 3.8Zm4.6 5.8 1.5-1.5v7.2l-1.5-1.5V9.6Z"/></svg>',
    clock: '<svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-.9 4.3h1.8v4.3l3 1.8-.9 1.5-3.9-2.3V7.3Z"/></svg>',
    cpu: '<svg viewBox="0 0 24 24"><path d="M8 4h2V2h4v2h2V2h2v2h2v2h2v2h-2v2h2v4h-2v2h2v2h-2v2h-2v2h-2v-2h-4v2H8v-2H6v2H4v-2H2v-2h2v-2H2v-4h2V9H2V7h2V5h2V3h2v1Zm0 4v8h8V8H8Zm2 2h4v4h-4v-4Z"/></svg>',
    link: '<svg viewBox="0 0 24 24"><path d="M10.6 13.4a4 4 0 0 0 5.6 0l2.3-2.3a4 4 0 0 0-5.6-5.6l-1.2 1.2 1.4 1.4 1.2-1.2a2 2 0 0 1 2.8 2.8l-2.3 2.3a2 2 0 0 1-2.8 0l-1.4 1.4Zm2.8-2.8a4 4 0 0 0-5.6 0l-2.3 2.3a4 4 0 0 0 5.6 5.6l1.2-1.2-1.4-1.4-1.2 1.2a2 2 0 1 1-2.8-2.8l2.3-2.3a2 2 0 0 1 2.8 0l1.4-1.4Z"/></svg>',
    copy: '<svg viewBox="0 0 24 24"><path d="M8 3h10.5c1.1 0 2 .9 2 2v11.5h-2V5H8V3ZM5 7h10c1.1 0 2 .9 2 2v10c0 1.1-.9 2-2 2H5c-1.1 0-2-.9-2-2V9c0-1.1.9-2 2-2Zm0 2v10h10V9H5Z"/></svg>',
    powerOff: '<svg viewBox="0 0 24 24"><path d="M11 2.8h2c.4 0 .8.4.8.8v7.2c0 .4-.4.8-.8.8h-2c-.4 0-.8-.4-.8-.8V3.6c0-.4.4-.8.8-.8Zm-3.7 3.3c.3.3.3.8 0 1.1L6 8.6a6.8 6.8 0 0 0-1.5 7.6l-1.2 1.2A8.4 8.4 0 0 1 5.3 7.2l.8-.9c.3-.3.9-.3 1.2-.2Zm9.4 0c.3-.3.9-.3 1.2 0l.8.9a8.4 8.4 0 0 1 1.8 10.2l-1.2-1.2a6.8 6.8 0 0 0-1.5-7.6l-1.3-1.4c-.3-.3-.3-.8 0-1.1ZM3.3 15.3l1.4-1.4 6.1 6.1-1.4 1.4-6.1-6.1Zm11.9 0 5.5-5.5 1.4 1.4-5.5 5.5-1.4-1.4Z"/></svg>',
    paper: '<svg viewBox="0 0 24 24"><path d="M21.4 3.2 2.6 10.8c-.6.2-.6 1 0 1.2l6.5 2.4 2.4 6.5c.2.6 1 .6 1.2 0l7.6-18.8c.2-.5-.3-1-.9-.9ZM10.3 14.1l7.2-7.4-5.3 8.5-.7 2.2-1.2-3.3Z"/></svg>',
    chevron: '<svg viewBox="0 0 24 24"><path d="m9.3 5.7 6.3 6.3-6.3 6.3 1.4 1.4L17.8 12 10.7 4.3 9.3 5.7Z"/></svg>'
  }

  // ---------------------------------------------------------------------------
  // 配置与原生桥接
  // ---------------------------------------------------------------------------
  const bridge = window.imrocketNative || null
  const storageKey = 'imrocket.link.config.v1'

  function parseConfig(raw) {
    if (!raw) return null
    try {
      const c = typeof raw === 'string' ? JSON.parse(raw) : raw
      if (!c || typeof c.host !== 'string' || !c.host || !Number.isInteger(c.port) || !c.token || !c.fingerprint) return null
      const cfg = { host: c.host, port: c.port, token: c.token, fingerprint: normalizeFingerprint(c.fingerprint) || c.fingerprint }
      if (typeof c.certPem === 'string' && c.certPem.includes('BEGIN CERTIFICATE')) cfg.certPem = c.certPem
      return cfg
    } catch (_) { return null }
  }

  function loadConfig() {
    try {
      if (bridge && bridge.getConfig) return parseConfig(bridge.getConfig())
      return parseConfig(localStorage.getItem(storageKey))
    } catch (_) { return null }
  }

  function saveConfig(cfg) {
    const raw = JSON.stringify(cfg)
    try {
      if (bridge && bridge.saveConfig) bridge.saveConfig(raw)
      else localStorage.setItem(storageKey, raw)
    } catch (_) { /* ignore */ }
  }

  function clearStoredConfig() {
    try {
      if (bridge && bridge.clearConfig) bridge.clearConfig()
      else localStorage.removeItem(storageKey)
    } catch (_) { /* ignore */ }
  }

  function normalizeFingerprint(raw) {
    const hex = String(raw || '').toUpperCase().replace(/[^0-9A-F]/g, '')
    if (hex.length !== 64) return ''
    return hex.match(/.{2}/g).join(':')
  }

  function base64UrlToPem(b64url) {
    try {
      let b64 = String(b64url || '').replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '')
      if (!b64 || /[^A-Za-z0-9+/=]/.test(b64)) return ''
      while (b64.length % 4 !== 0) b64 += '='
      const bin = atob(b64)
      if (!bin || bin.length < 200) return ''
      let lines = []
      for (let i = 0; i < b64.length; i += 64) lines.push(b64.slice(i, i + 64))
      return '-----BEGIN CERTIFICATE-----\n' + lines.join('\n') + '\n-----END CERTIFICATE-----'
    } catch (_) { return '' }
  }

  function pemToBase64Url(pem) {
    try {
      const body = String(pem || '').replace(/-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----|\s+/g, '')
      if (!body) return ''
      return body.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
    } catch (_) { return '' }
  }

  function pemToDer(pem) {
    try {
      const body = String(pem || '').replace(/-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----|\s+/g, '')
      if (!body) return null
      const bin = atob(body)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      return bytes
    } catch (_) { return null }
  }

  function certFingerprintMatches(pem, fp) {
    return new Promise(async (resolve) => {
      try {
        const der = pemToDer(pem)
        if (!der || !window.crypto || !window.crypto.subtle) { resolve(true); return }
        const digest = new Uint8Array(await window.crypto.subtle.digest('SHA-256', der))
        const actual = Array.from(digest).map(b => b.toString(16).padStart(2, '0')).join(':').toUpperCase()
        resolve(actual === normalizeFingerprint(fp))
      } catch (_) { resolve(true) }
    })
  }

  function parsePairingLink(raw) {
    const trimmed = String(raw || '').trim()
    if (!trimmed) return null
    let url
    try { url = new URL(trimmed) } catch (_) { return null }
    if (url.protocol.replace(':', '').toLowerCase() !== SCHEME) return null
    const hostPart = (url.hostname || '').toLowerCase()
    const pathPart = (url.pathname || '').replace(/^\/+|\/+$/g, '').toLowerCase()
    if (!(hostPart === 'pair' || pathPart === 'pair')) return null
    const q = url.searchParams
    const host = (q.get('host') || '').trim()
    if (!host) return null
    const port = Number(q.get('port'))
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return null
    const token = (q.get('token') || '').trim()
    if (token.length < 16) return null
    const fingerprint = normalizeFingerprint(q.get('fp') || '')
    if (!fingerprint) return null
    const cfg = { host, port, token, fingerprint }
    const certPem = base64UrlToPem(q.get('cert') || '')
    if (certPem) cfg.certPem = certPem
    return cfg
  }

  function buildPairingLink(cfg) {
    const q = new URLSearchParams({ host: cfg.host, port: String(cfg.port), token: cfg.token, fp: cfg.fingerprint })
    if (cfg.certPem) {
      const cert = pemToBase64Url(cfg.certPem)
      if (cert) q.set('cert', cert)
    }
    return `imrocketlink://pair?${q.toString()}`
  }

  function shortFingerprint(fp, head = 8, tail = 6) {
    const parts = String(fp || '').split(':').filter(Boolean)
    if (parts.length <= head + tail) return fp
    return parts.slice(0, head).join(':') + ' … ' + parts.slice(-tail).join(':')
  }

  function formEncode(form) {
    return Object.keys(form || {}).sort().map(k => encodeURIComponent(k) + '=' + encodeURIComponent(String(form[k]))).join('&')
  }

  const defaultTimeout = (path) => {
    const p = path.replace(/^\/+/, '').split('?')[0]
    if (p === 'status' || p === 'guard') return 10000
    if (p === 'on') return 35000
    if (p === 'off') return 25000
    if (p === 'nodes') return 12000
    if (p === 'health' || p === 'best') return 80000
    if (p === 'autoheal') return 135000
    return 15000
  }

  let reqSeq = 0
  const pending = new Map()
  window.__nativeResponse = function (id, resultJson) {
    const entry = pending.get(String(id))
    if (!entry) return
    pending.delete(String(id))
    let result
    try { result = typeof resultJson === 'string' ? JSON.parse(resultJson) : resultJson } catch (_) { result = { ok: false, error: '返回格式异常' } }
    entry.resolve(result)
  }

  function nativeRequest(method, path, form, timeout) {
    return new Promise((resolve) => {
      const id = String(++reqSeq)
      pending.set(id, { resolve })
      try {
        bridge.request(id, method.toUpperCase(), path, JSON.stringify(form || {}), timeout)
      } catch (e) {
        pending.delete(id)
        resolve({ ok: false, error: String(e && e.message || e) })
      }
    })
  }

  // ---------------------------------------------------------------------------
  // 演示模式数据（与 iOS DemoLinkService 保持一致；截图与离线体验用）
  // ---------------------------------------------------------------------------
  const DemoService = {
    connected: true,
    mode: 'rule',
    node: '日本 03 · 东京',
    nodes: ['日本 03 · 东京', '日本 01 · 大阪', '新加坡 02 · 新加坡', '新加坡 01 · 新加坡', '香港 04 · 中环', '香港 02 · 九龙', '美国 01 · 洛杉矶', '美国 03 · 圣何塞', '韩国 01 · 首尔', '台湾 02 · 台北', '英国 01 · 伦敦', '德国 01 · 法兰克福', '澳大利亚 01 · 悉尼', '加拿大 01 · 温哥华'],
    delays: { '新加坡 02 · 新加坡': 42, '日本 03 · 东京': 68, '香港 04 · 中环': 55, '日本 01 · 大阪': 74, '韩国 01 · 首尔': 81, '台湾 02 · 台北': 63, '美国 01 · 洛杉矶': 156, '美国 03 · 圣何塞': 148, '英国 01 · 伦敦': 228, '德国 01 · 法兰克福': 241, '澳大利亚 01 · 悉尼': 189, '加拿大 01 · 温哥华': 167, '香港 02 · 九龙': 0, '新加坡 01 · 新加坡': 0 },
    pause(ms) { return new Promise(r => setTimeout(r, ms || 120)) },
    async request(method, path, form) {
      await this.pause(path === 'health' || path === 'best' ? 650 : path === 'autoheal' ? 700 : 140)
      const clean = path.split('?')[0].replace(/^\/+/, '')
      if (clean === 'status') {
        const on = this.connected, proxy = on && this.mode !== 'direct'
        return { ok: true, app: 'iMrocket', version: VERSION, coreRunning: on, corePid: on ? 38675 : 0, coreVersion: 'v1.19.36', mode: this.mode, node: on ? this.node : '', groupNow: 'AUTO', nodePath: ['PROXY', 'AUTO', on ? this.node : ''], kernel: 'mihomo', sysProxyOn: proxy, sysProxyActive: proxy, tunEnabled: false, tunActive: false, exitIp: on ? '203.0.113.42' : '', exitProbing: false, timestamp: Date.now() }
      }
      if (clean === 'guard') return { ok: true, running: true, ticks: 128, coreRestarts: 1, nodeSwitches: 3, proxyRestores: 0, lastAction: 'auto-pick-' + this.node, lastCheckAt: Date.now(), lastError: '' }
      if (clean === 'nodes') return { ok: true, nodes: this.nodes.slice(), current: 'AUTO', currentNode: this.connected ? this.node : '', group: 'PROXY' }
      if (clean === 'on') { this.connected = true; return { ok: true, message: '已开启连接' } }
      if (clean === 'off') { this.connected = false; return { ok: true, message: '已断开连接' } }
      if (clean === 'mode') { this.mode = form.value || 'rule'; return { ok: true, message: '已切换出站模式' } }
      if (clean === 'node') { this.node = form.name || this.node; return { ok: true, message: '已切换节点：' + this.node, name: this.node, delay: this.delays[this.node] || 0 } }
      if (clean === 'health') {
        const top = this.nodes.filter(n => (this.delays[n] || 0) > 0).map(n => ({ name: n, delay: this.delays[n] })).sort((a, b) => a.delay - b.delay)
        return { ok: true, tested: this.nodes.length, alive: top.length, dead: this.nodes.length - top.length, current: this.node, currentDelay: this.delays[this.node] || 0, fastest: top[0] || null, top }
      }
      if (clean === 'best') {
        const best = this.nodes.filter(n => (this.delays[n] || 0) > 0).sort((a, b) => this.delays[a] - this.delays[b])[0]
        if (best) { this.node = best; return { ok: true, message: '已切换到最低延迟节点：' + best, name: best, delay: this.delays[best], tested: this.nodes.length, failed: 2 } }
        return { ok: false, message: '没有可用节点' }
      }
      if (clean === 'autoheal') {
        const steps = []
        if (!this.connected) { this.connected = true; steps.push({ action: 'connect', ok: true, detail: '已开启连接' }) }
        const best = this.nodes.filter(n => (this.delays[n] || 0) > 0).sort((a, b) => this.delays[a] - this.delays[b])[0]
        if (best && best !== this.node) { this.node = best; steps.push({ action: 'pick_fastest', ok: true, detail: '已切换到最低延迟节点：' + best + '（' + this.delays[best] + 'ms）' }) }
        return { ok: true, repaired: true, changed: steps.length > 0, summary: steps.length ? '已自动切换到最低延迟节点：' + this.node : '连接状态正常，无需修复', steps, remaining: [], durationMs: 820 }
      }
      return { ok: false, message: '未知接口' }
    }
  }

  // ---------------------------------------------------------------------------
  // 状态
  // ---------------------------------------------------------------------------
  const params = new URLSearchParams(location.search)
  const state = {
    config: null,
    demoMode: params.get('demo') === '1',
    status: null,
    guard: null,
    nodes: [],
    health: null,
    autoHeal: null,
    busy: false,
    error: '',
    notice: '',
    lastUpdated: null,
    tab: params.get('tab') || 'status',
    showPairing: params.get('pair') === '1',
    showUnpair: false,
    query: '',
    toast: ''
  }
  let pollTimer = null
  let toastTimer = null

  function activeConfig() {
    if (state.demoMode) return DEMO_CONFIG
    return state.config
  }

  function hasService() {
    return state.demoMode || !!state.config
  }

  async function request(method, path, form, timeout) {
    if (state.demoMode) {
      const res = await DemoService.request(method, path, form || {})
      return { ok: true, status: res && res.ok === false ? 400 : 200, body: JSON.stringify(res) }
    }
    if (!state.config) return { ok: false, error: '尚未配对 Mac' }
    const ms = timeout || defaultTimeout(path)
    if (bridge && bridge.request) return nativeRequest(method, path, form || {}, ms)
    // 浏览器调试回退（无原生桥接时直接请求；Mac 端默认只监听局域网）
    try {
      const url = `https://${state.config.host}:${state.config.port}/api/${path.replace(/^\/+/, '')}`
      const opts = { method: method.toUpperCase(), headers: { Authorization: 'Bearer ' + state.config.token, Accept: 'application/json' } }
      if (opts.method === 'GET' && form && Object.keys(form).length) {
        const qs = formEncode(form)
        const joiner = url.includes('?') ? '&' : '?'
        const r = await fetch(url + joiner + qs, opts)
        return { ok: true, status: r.status, body: await r.text() }
      }
      if (form && Object.keys(form).length) {
        opts.headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8'
        opts.body = formEncode(form)
      }
      const r = await fetch(url, opts)
      return { ok: true, status: r.status, body: await r.text() }
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) }
    }
  }

  async function api(method, path, form, timeout) {
    const r = await request(method, path, form, timeout)
    if (!r.ok) {
      const err = new Error(r.pinMismatch ? '证书指纹不匹配，已中止连接（可能连到了错误的设备）' : (r.error || '无法连接到 Mac 上的 iMrocket'))
      err.pinMismatch = !!r.pinMismatch
      throw err
    }
    let body = {}
    try { body = r.body ? JSON.parse(r.body) : {} } catch (_) { throw new Error('返回数据格式异常') }
    if (r.status === 401) throw new Error('配对令牌无效或已重置，请在 Mac 上重新配对')
    if (r.status < 200 || r.status >= 300 || body.ok === false) {
      throw new Error(body.message || body.error || ('HTTP ' + r.status))
    }
    return body
  }

  // ---------------------------------------------------------------------------
  // 操作
  // ---------------------------------------------------------------------------
  let refreshing = false
  async function refreshAll(silent) {
    if (!hasService() || state.busy || refreshing) return
    refreshing = true
    try {
      const [st, gd] = await Promise.all([api('GET', 'status'), api('GET', 'guard')])
      state.status = st
      state.guard = gd
      state.lastUpdated = Date.now()
      try {
        const ns = await api('GET', 'nodes')
        state.nodes = Array.isArray(ns.nodes) ? ns.nodes : []
      } catch (e) {
        if (!silent) state.error = e.message
      }
      if (state.error && !silent) { /* 保留操作错误提示直到下次成功刷新 */ }
    } catch (e) {
      if (!silent) state.error = e.message
    } finally {
      refreshing = false
      render()
    }
  }

  async function withBusy(fn) {
    if (state.busy) return
    state.busy = true
    state.error = ''
    state.notice = ''
    render()
    try {
      const notice = await fn()
      if (notice) state.notice = notice
      await refreshAll(false)
    } catch (e) {
      state.error = e.message || String(e)
    } finally {
      state.busy = false
      render()
    }
  }

  function isOnline(st) {
    if (!st) return false
    return !!st.coreRunning && st.mode !== 'direct' && (st.tunActive === true || (st.sysProxyOn === true && st.sysProxyActive === true))
  }

  async function toggleConnection() {
    const st = state.status
    if (!st) { await refreshAll(false); return }
    if (st.mode === 'direct') {
      await withBusy(async () => { const r = await api('POST', 'mode', { value: 'rule' }); return r.message || '已切换到规则模式' })
      return
    }
    if (isOnline(st)) {
      await withBusy(async () => { const r = await api('POST', 'off', {}, 25000); return r.message || '已断开连接' })
    } else {
      await withBusy(async () => { const r = await api('POST', 'on', {}, 35000); return r.message || '已开启连接' })
    }
  }

  async function setMode(mode) {
    await withBusy(async () => { const r = await api('POST', 'mode', { value: mode }); return r.message || '已切换到' + modeTitle(mode) + '模式' })
  }

  async function runAutoHeal() {
    await withBusy(async () => {
      const res = await api('POST', 'autoheal', {}, 135000)
      state.autoHeal = res
      return null
    })
  }

  async function scanHealth() {
    await withBusy(async () => {
      const res = await api('GET', 'health', {}, 80000)
      state.health = res
      return `体检完成：${res.alive || 0} 个可用，${res.dead || 0} 个超时`
    })
  }

  async function pickFastest() {
    await withBusy(async () => {
      const r = await api('GET', 'best', {}, 80000)
      return r.message || (r.name ? '已切换到最快节点：' + r.name : '已切换最快节点')
    })
  }

  async function selectNode(name) {
    await withBusy(async () => {
      const r = await api('POST', 'node', { name }, 15000)
      return r.message || '已切换节点：' + name
    })
  }

  function enterDemo() {
    state.demoMode = true
    state.config = null
    state.showPairing = false
    state.status = null
    state.guard = null
    state.nodes = []
    state.health = null
    state.autoHeal = null
    state.error = ''
    state.notice = '已进入演示模式'
    refreshAll(false)
    startPolling()
  }

  async function pair(raw) {
    const cfg = parsePairingLink(raw)
    if (!cfg) {
      state.error = '配对链接无效：需要 imrocketlink://pair?host=…&port=…&token=…&fp=…'
      render()
      return false
    }
    if (cfg.certPem && !(await certFingerprintMatches(cfg.certPem, cfg.fingerprint))) {
      state.error = '配对链接中的证书与指纹不匹配，已拒绝配对'
      render()
      return false
    }
    state.demoMode = false
    state.config = cfg
    saveConfig(cfg)
    state.showPairing = false
    state.status = null
    state.guard = null
    state.nodes = []
    state.health = null
    state.autoHeal = null
    state.error = ''
    state.notice = '配对成功，正在连接 Mac…'
    state.lastUpdated = null
    refreshAll(false)
    startPolling()
    return true
  }

  function unpair() {
    clearStoredConfig()
    state.config = null
    state.demoMode = false
    state.status = null
    state.guard = null
    state.nodes = []
    state.health = null
    state.autoHeal = null
    state.error = ''
    state.notice = ''
    state.lastUpdated = null
    state.showUnpair = false
    state.showPairing = true
    stopPolling()
    render()
  }

  window.__incomingPairingLink = function (raw) {
    if (raw) pair(raw)
  }

  function startPolling() {
    stopPolling()
    pollTimer = setInterval(() => {
      if (!state.busy && hasService() && !state.showPairing) refreshAll(true)
    }, 4000)
  }
  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
  }

  function showToast(msg) {
    state.toast = msg
    renderToast()
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { state.toast = ''; renderToast() }, 1800)
  }

  function copyText(text) {
    if (bridge && bridge.copyToClipboard) {
      try { bridge.copyToClipboard(String(text || '')); showToast('已复制'); return } catch (_) {}
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(String(text || '')).then(() => showToast('已复制'), () => showToast('复制失败'))
    } else showToast('当前环境不支持复制')
  }

  function pasteText() {
    if (bridge && bridge.pasteFromClipboard) {
      try { return String(bridge.pasteFromClipboard() || '') } catch (_) { return '' }
    }
    return ''
  }

  if (bridge && bridge.getInitialLink) {
    try {
      const link = bridge.getInitialLink()
      if (link) setTimeout(() => pair(link), 0)
    } catch (_) {}
  }

  // ---------------------------------------------------------------------------
  // 工具
  // ---------------------------------------------------------------------------
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const modeTitle = (m) => m === 'rule' ? '规则' : m === 'global' ? '全局' : m === 'direct' ? '直连' : m
  const modeCaption = (m) => m === 'rule' ? '按规则分流' : m === 'global' ? '全部走代理' : m === 'direct' ? '不经过代理' : ''
  const fmtClock = (ms) => {
    if (!ms) return '—'
    const d = new Date(ms)
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
  }
  const delayClass = (d) => d <= 120 ? 'fast' : d <= 350 ? 'mid' : 'slow'

  function guardLabel(action) {
    if (!action) return '—'
    const map = { 'suspend-sysproxy': '已暂撤系统代理', 'resume-sysproxy': '已恢复系统代理', 'switch-node': '已切换节点', 'restart-core': '已重启内核' }
    return map[action] || action
  }

  // ---------------------------------------------------------------------------
  // 渲染
  // ---------------------------------------------------------------------------
  function render() {
    renderScreen()
    renderTabs()
    renderModal()
  }

  function renderTabs() {
    document.querySelectorAll('#tabbar .tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === state.tab)
    })
  }

  function renderScreen() {
    const el = document.getElementById('screen')
    if (!state.demoMode && !state.config) {
      el.innerHTML = renderPairingInline()
      return
    }
    if (state.tab === 'nodes') el.innerHTML = renderNodes()
    else if (state.tab === 'settings') el.innerHTML = renderSettings()
    else el.innerHTML = renderStatus()
  }

  function bannerHtml() {
    let html = ''
    if (state.error) {
      html += `<div class="banner error">${ICON.shield}<span>${esc(state.error)}</span><button class="act" data-action="refresh">重试</button></div>`
    }
    if (state.notice) {
      html += `<div class="banner notice">${ICON.check}<span>${esc(state.notice)}</span></div>`
    }
    return html
  }

  function brandHeader(sub, rightHtml) {
    return `<header class="page-head">
      <div class="brand-mark">${ICON.paper}</div>
      <div class="brand-text">
        <div class="brand-title">iMrocket Link</div>
        <div class="brand-sub">${esc(sub)}</div>
      </div>
      ${rightHtml || (state.demoMode ? '<span class="pill purple">演示模式</span>' : '')}
    </header>`
  }

  function renderPairingInline() {
    return `${brandHeader('Mac 控制中心 · 局域网加密直连')}
      ${bannerHtml()}
      <div class="card" style="padding:18px">
        <div class="card-title" style="margin-bottom:12px">
          <span class="ico">${ICON.link}</span>
          <div>配对 Mac<div class="sub">粘贴 Mac 上「远程控制」生成的配对链接</div></div>
        </div>
        <textarea id="pair-input" class="field" placeholder="imrocketlink://pair?host=192.168.1.20&port=47821&token=…&fp=…" spellcheck="false"></textarea>
        <div class="sheet-actions">
          <button class="btn primary" data-action="do-pair">配对并连接</button>
          <div class="btn-row" style="margin-top:0">
            <button class="btn soft blue" data-action="paste-link">从剪贴板粘贴</button>
            <button class="btn soft" data-action="demo">进入演示模式</button>
          </div>
        </div>
        <div class="boundary-note">只连接局域网内的 Mac，通过证书指纹固定与配对令牌校验请求；不经过云端。</div>
      </div>`
  }

  function renderStatus() {
    const st = state.status
    const online = isOnline(st)
    const direct = st && st.mode === 'direct'
    const offline = !st
    const ringClass = offline ? 'off' : direct ? 'direct' : online ? '' : 'off'
    const badgeText = offline ? '连接中' : direct ? '直连模式' : online ? '已连接' : '未连接'
    const badgeClass = offline ? '' : direct ? 'orange' : online ? 'green' : ''
    const ringOffset = offline ? 175 : online ? 55 : 214
    const heroTitle = offline ? '正在读取 Mac 状态…' : direct ? '直连模式' : online ? '代理已连接' : '代理未连接'
    const heroNode = st ? (st.node || (st.mode === 'direct' ? '直连模式' : '未选择节点')) : '轻点下方按钮重试'
    const primaryTitle = offline ? '刷新状态' : direct ? '切回规则模式' : online ? '断开连接' : '开启连接'
    const primaryClass = (online && !direct) ? 'danger' : ''
    const primaryIcon = offline || direct ? ICON.refresh : online ? ICON.power : ICON.bolt
    const traffic = st ? (st.tunActive === true || (st.sysProxyOn && st.sysProxyActive === true)) : false
    const gd = state.guard || {}
    const ts = st && st.timestamp ? st.timestamp : state.lastUpdated

    const autoHealHtml = state.autoHeal ? `<div class="card tight">
      <div class="card-title"><span class="ico" style="background:color-mix(in srgb,var(--green) 14%,transparent);color:var(--green)">${ICON.wand}</span>
        <div>自愈结果<div class="sub">${esc(state.autoHeal.summary || '')}</div></div>
      </div>
      <div class="steps">${(state.autoHeal.steps || []).map(s => `<div class="step ${s.ok ? '' : 'bad'}"><span class="dot">${s.ok ? '✓' : '!'}</span><span><b>${esc(s.action === 'connect' ? '开启连接' : s.action === 'disconnect' ? '还原直连' : s.action === 'pick_fastest' ? '切换最快节点' : s.action)}</b><span class="detail"> · ${esc(s.detail || '')}</span></span></div>`).join('') || '<div class="muted">无需修复</div>'}</div>
    </div>` : ''

    return `${brandHeader(state.demoMode ? '演示数据 · Mac 控制中心' : 'Mac 控制中心 · 局域网加密直连', `<span class="pill ${badgeClass}">${badgeText}</span>`)}
      ${bannerHtml()}
      <section class="card hero">
        <div class="hero-top">
          <div class="ring-wrap ${ringClass}">
            <svg viewBox="0 0 86 86"><circle class="ring-bg" cx="43" cy="43" r="36"/><circle class="ring-fg" cx="43" cy="43" r="36" stroke-dasharray="226.2" stroke-dashoffset="${ringOffset}"/></svg>
            <div class="ring-center">${direct ? ICON.power : online ? ICON.bolt : ICON.powerOff}</div>
          </div>
          <div class="hero-copy">
            <div class="hero-title">${heroTitle}</div>
            <div class="hero-node">${esc(heroNode)}</div>
            <div class="hero-tags">
              <span class="pill blue">${ICON.cpu}核心 ${esc(st && st.kernel || 'mihomo')}</span>
              <span class="pill">${esc(st && st.coreVersion || '—')}</span>
            </div>
          </div>
        </div>
        <div class="hero-actions">
          <button class="btn primary ${primaryClass}" data-action="toggle" ${state.busy ? 'disabled' : ''}>${state.busy ? '<span class="spinner"></span>处理中' : primaryIcon + primaryTitle}</button>
          <button class="btn soft accent" data-action="autoheal" ${state.busy ? 'disabled' : ''}>${ICON.wand}一键自愈</button>
        </div>
        <div class="hero-foot">${ICON.clock}<span>${state.lastUpdated ? '更新于 ' + fmtClock(state.lastUpdated) : (state.demoMode ? '演示数据' : '尚未同步')}</span></div>
      </section>
      ${autoHealHtml}
      <section class="card tight">
        <div class="card-title"><span class="ico">${ICON.link}</span><div>出站模式<div class="sub">切换 Mac 当前分流模式</div></div></div>
        <div class="seg">
          ${['rule', 'global', 'direct'].map(m => `<button class="${st && st.mode === m ? 'on' : ''}" data-action="mode" data-mode="${m}" ${state.busy || !st ? 'disabled' : ''}>${modeTitle(m)}</button>`).join('')}
        </div>
        <div class="mode-hint">${st ? modeCaption(st.mode) : '读取状态后可切换'}</div>
      </section>
      <div class="metrics-grid">
        <div class="metric"><div class="k">${ICON.shield}系统代理</div><div class="v ${st && st.sysProxyActive ? 'green' : 'orange'}">${st ? (st.sysProxyActive ? '已接管' : (st.sysProxyOn ? '接管中' : '未接管')) : '—'}</div></div>
        <div class="metric"><div class="k">${ICON.lock}TUN 增强</div><div class="v ${st && st.tunActive ? 'green' : ''}">${st ? (st.tunActive ? '已启用' : st.tunEnabled ? '已开启未生效' : '未启用') : '—'}</div></div>
        <div class="metric"><div class="k">${ICON.globe}出口 IP</div><div class="v small ${st && st.exitIp ? 'blue' : ''}">${st ? (st.exitIp || (st.exitProbing ? '探测中…' : (st.coreRunning ? (traffic ? '—' : '未接管流量') : '未连接'))) : '—'}</div></div>
        <div class="metric"><div class="k">${ICON.cpu}内核</div><div class="v small">${st ? esc(st.kernel || 'mihomo') + (st.corePid ? ' · ' + st.corePid : '') : '—'}</div></div>
      </div>
      <section class="card tight">
        <div class="card-title"><span class="ico" style="background:color-mix(in srgb,var(--teal) 14%,transparent);color:var(--teal)">${ICON.stethoscope}</span>
          <div>自愈守护<div class="sub">每 30 秒自动巡检出口与内核</div></div>
          <span class="pill ${gd.running ? 'green' : ''}" style="margin-left:auto">${gd.running ? '运行中' : '未运行'}</span>
        </div>
        <div class="guard-grid">
          <div class="guard-cell"><div class="num">${gd.ticks != null ? gd.ticks : '—'}</div><div class="lbl">巡检次数</div></div>
          <div class="guard-cell"><div class="num">${gd.nodeSwitches != null ? gd.nodeSwitches : '—'}</div><div class="lbl">节点切换</div></div>
          <div class="guard-cell"><div class="num">${gd.coreRestarts != null ? gd.coreRestarts : '—'}</div><div class="lbl">内核重启</div></div>
        </div>
        <div class="guard-foot"><span>最近动作：${esc(guardLabel(gd.lastAction))}</span><span>${gd.lastError ? '异常：' + esc(gd.lastError) : (ts ? fmtClock(ts) : '')}</span></div>
      </section>`
  }

  function renderNodes() {
    const st = state.status
    const health = state.health
    const healthMap = {}
    if (health && health.top) health.top.forEach(i => { healthMap[i.name] = i.delay })
    const q = state.query.trim().toLowerCase()
    const list = q ? state.nodes.filter(n => n.toLowerCase().includes(q)) : state.nodes
    const current = st && st.node
    const healthHtml = health ? `<div class="card tight">
      <div style="display:flex;align-items:center;justify-content:space-between"><div class="card-title" style="font-size:14px">体检结果</div><span class="muted">实测 ${health.tested || 0} 个</span></div>
      <div class="health-summary">
        <div class="health-tile"><div class="num" style="color:var(--green)">${health.alive || 0}</div><div class="lbl">可用</div></div>
        <div class="health-tile"><div class="num" style="color:${health.dead ? 'var(--orange)' : 'var(--secondary)'}">${health.dead != null ? health.dead : 0}</div><div class="lbl">超时</div></div>
        <div class="health-tile"><div class="num" style="color:var(--blue)">${health.currentDelay ? health.currentDelay + 'ms' : '—'}</div><div class="lbl">当前延迟</div></div>
      </div>
      ${health.fastest ? `<div class="fastest">${ICON.crown}<span class="name">最快：${esc(health.fastest.name)}</span><span class="ms">${health.fastest.delay}ms</span></div>` : ''}
      ${health.top && health.top.length ? `<div class="top-list">${health.top.slice(0, 5).map((it, i) => `<div class="top-row"><span class="rank">${i + 1}</span><span class="name">${esc(it.name)}</span><span class="ms" style="color:var(--${delayClass(it.delay) === 'fast' ? 'green' : delayClass(it.delay) === 'mid' ? 'orange' : 'red'})">${it.delay}ms</span></div>`).join('')}</div>` : ''}
    </div>` : ''

    return `<header class="page-head">
        <div style="min-width:0;flex:1">
          <h1>节点</h1>
          <div class="sub">共 ${state.nodes.length} 个节点 · 当前 ${esc(st ? (st.node || '未选择') : '—')}</div>
        </div>
        <button class="icon-btn" data-action="refresh" aria-label="刷新节点">${ICON.refresh}</button>
      </header>
      ${bannerHtml()}
      <section class="card tight">
        <div class="card-title"><span class="ico">${ICON.stethoscope}</span><div>节点体检与自动选优<div class="sub">只测速不改节点；切最快会立即切换出口。</div></div></div>
        <div class="node-actions">
          <button class="btn primary" data-action="health" ${state.busy || !st ? 'disabled' : ''}>${state.busy ? '<span class="spinner"></span>处理中' : ICON.stethoscope + '体检全部节点'}</button>
          <button class="btn soft accent" data-action="best" ${state.busy || !st ? 'disabled' : ''}>${ICON.bolt}切到最快</button>
        </div>
        ${state.busy ? '<div class="muted" style="margin-top:10px">正在向 Mac 请求并实测节点延迟，大订阅可能需要几十秒…</div>' : ''}
      </section>
      ${healthHtml}
      <div class="search-wrap">${ICON.globe}<input id="node-search" type="search" value="${esc(state.query)}" placeholder="搜索节点" autocomplete="off" autocapitalize="off" spellcheck="false">${state.query ? '<button class="search-clear" data-action="clear-search">清除</button>' : ''}</div>
      <div class="node-list">${list.length ? list.map(name => {
        const cur = name === current
        const d = healthMap[name]
        return `<button class="node-row ${cur ? 'current' : ''}" data-action="select-node" data-name="${esc(name)}" ${state.busy || !st ? 'disabled' : ''}>
          <span class="node-icon">${cur ? ICON.check : ICON.globe}</span>
          <span class="node-main"><span class="node-name">${esc(name)}</span><span class="node-sub">${cur ? '当前节点' : '点击切换到这里'}</span></span>
          ${d != null ? `<span class="delay ${delayClass(d)}">${d}ms</span>` : ''}
        </button>`
      }).join('') : `<div class="empty">${state.nodes.length ? '没有匹配的节点' : (state.demoMode ? '演示数据正在加载…' : '还没有节点数据，连接 Mac 后自动同步。')}</div>`}</div>`
  }

  function renderSettings() {
    const cfg = activeConfig()
    const st = state.status
    const masked = cfg && cfg.token && cfg.token.length > 8 ? cfg.token.slice(0, 4) + '••••••••' + cfg.token.slice(-4) : '—'
    const link = cfg ? buildPairingLink(cfg) : ''
    return `<header class="page-head">
        <div style="flex:1;min-width:0"><h1>设置</h1><div class="sub">配对信息、安全边界与版本</div></div>
        ${state.demoMode ? '<span class="pill purple">演示模式</span>' : ''}
      </header>
      ${bannerHtml()}
      <section class="card">
        <div class="card-title" style="margin-bottom:10px">
          <span class="ico">${ICON.link}</span>
          <div>已配对的 Mac<div class="sub">${cfg ? esc(cfg.host) + ':' + cfg.port : '未配对'}</div></div>
          <span class="pill ${st ? 'green' : ''}" style="margin-left:auto">${st ? '已保存' : '未连接'}</span>
        </div>
        <div class="kv"><span class="k">地址</span><span class="v mono">${esc(cfg ? cfg.host : '—')}</span></div>
        <div class="kv"><span class="k">端口</span><span class="v mono">${cfg ? cfg.port : '—'}</span></div>
        <div class="kv"><span class="k">令牌</span><span class="v mono">${esc(masked)}</span></div>
        <div style="padding-top:10px"><div class="k muted" style="font-size:11.5px;font-weight:600">证书指纹 SHA-256</div><div class="fp">${esc(cfg ? cfg.fingerprint : '—')}</div></div>
        <div class="btn-row">
          <button class="btn soft blue" data-action="copy-link" ${link ? '' : 'disabled'}>${ICON.copy}复制配对链接</button>
          <button class="btn soft" data-action="re-pair">${ICON.link}重新配对</button>
        </div>
        <button class="btn danger-text" data-action="ask-unpair">解除配对</button>
      </section>
      <div class="section-label">可以做什么</div>
      <section class="card tight">
        ${capRow(ICON.bolt, 'var(--blue)', '开关连接', '查看状态，随时开启或断开 Mac 代理')}
        ${capRow(ICON.refresh, 'var(--indigo)', '切换模式', '规则 / 全局 / 直连三种出站模式')}
        ${capRow(ICON.globe, 'var(--teal)', '换节点与体检', '搜索切换节点、只读体检全部节点、切到最快')}
        ${capRow(ICON.wand, 'var(--purple)', '一键自愈', '自动诊断并修复内核、接管、节点问题')}
      </section>
      <div class="section-label">安全边界</div>
      <section class="card tight">
        ${secRow(ICON.shield, 'var(--green)', '证书指纹固定（TLS Pinning）')}
        ${secRow(ICON.key, 'var(--blue)', '32 字节配对令牌，仅保存在本机')}
        ${secRow(ICON.wifiOff, 'var(--orange)', '仅连接局域网私有地址，不经过云端')}
        <div class="boundary-note">移动端是 Mac 的远程控制伴侣，用于控制 Mac 上的 iMrocket；不包含设备级 VPN 隧道。设备级 VPN 需要各平台专用 VPN 权限与签名，独立于本伴侣端。</div>
      </section>
      <section class="card tight">
        <div class="about-row">
          <div class="about-logo">${ICON.paper}</div>
          <div style="flex:1"><div style="font-weight:750;font-size:14px">iMrocket Link</div><div class="muted">版本 ${VERSION} · 配套 iMrocket ${VERSION}</div></div>
          <span class="pill ${state.demoMode ? 'purple' : 'blue'}">${state.demoMode ? '演示数据' : '已配对'}</span>
        </div>
      </section>`
  }

  function capRow(icon, color, title, sub) {
    return `<div class="cap-row"><span class="cap-ico" style="background:color-mix(in srgb,${color} 13%,transparent);color:${color}">${icon}</span><span><div class="cap-title">${title}</div><div class="cap-sub">${sub}</div></span></div>`
  }
  function secRow(icon, color, text) {
    return `<div class="cap-row" style="padding:6px 0"><span style="color:${color};width:20px;flex:none;display:grid;place-items:center">${icon}</span><span style="font-size:12.5px;font-weight:600;flex:1">${text}</span></div>`
  }

  function renderModal() {
    const modal = document.getElementById('modal')
    if (state.showUnpair) {
      modal.classList.remove('hidden')
      modal.innerHTML = `<div class="sheet">
        <div class="sheet-handle"></div>
        <h2>解除与这台 Mac 的配对？</h2>
        <p>会清除本机保存的配对令牌与证书指纹。之后需要重新粘贴或扫码配对链接才能连接。</p>
        <div class="sheet-actions">
          <button class="btn primary danger" data-action="confirm-unpair">解除配对</button>
          <button class="btn soft" data-action="cancel-unpair">取消</button>
        </div>
      </div>`
      return
    }
    if (state.showPairing && state.config) {
      modal.classList.remove('hidden')
      modal.innerHTML = `<div class="sheet">
        <div class="sheet-handle"></div>
        <h2>配对 Mac</h2>
        <p>在 Mac 的 iMrocket「设置 → 远程控制」复制配对链接或二维码内容，粘贴到下方。</p>
        <textarea id="pair-input" class="field" placeholder="imrocketlink://pair?host=192.168.1.20&port=47821&token=…&fp=…" spellcheck="false"></textarea>
        <div class="sheet-actions">
          <button class="btn primary" data-action="do-pair">配对并连接</button>
          <div class="btn-row" style="margin-top:0">
            <button class="btn soft blue" data-action="paste-link">从剪贴板粘贴</button>
            <button class="btn soft" data-action="demo">演示模式</button>
          </div>
          <button class="btn ghost" data-action="close-pairing" ${state.config ? '' : 'style="display:none"'}>取消</button>
        </div>
        <div class="sheet-tip">只接受局域网地址 · 证书指纹固定 · 令牌不上云</div>
      </div>`
      return
    }
    modal.classList.add('hidden')
    modal.innerHTML = ''
  }

  function renderToast() {
    let el = document.querySelector('.toast')
    if (!state.toast) { if (el) el.remove(); return }
    if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el) }
    el.textContent = state.toast
  }

  // ---------------------------------------------------------------------------
  // 事件
  // ---------------------------------------------------------------------------
  document.addEventListener('click', async (ev) => {
    const tab = ev.target.closest('#tabbar .tab')
    if (tab) {
      state.tab = tab.dataset.tab
      state.error = ''
      state.notice = ''
      render()
      if (state.tab === 'nodes' && hasService() && !state.nodes.length) refreshAll(true)
      return
    }
    const t = ev.target.closest('[data-action]')
    if (!t) {
      if (state.showUnpair && ev.target.id === 'modal') { state.showUnpair = false; render() }
      return
    }
    const action = t.dataset.action
    if (action === 'toggle') await toggleConnection()
    else if (action === 'autoheal') await runAutoHeal()
    else if (action === 'mode') await setMode(t.dataset.mode)
    else if (action === 'refresh') { state.error = ''; state.notice = ''; await refreshAll(false) }
    else if (action === 'health') await scanHealth()
    else if (action === 'best') await pickFastest()
    else if (action === 'select-node') await selectNode(t.dataset.name)
    else if (action === 'clear-search') { state.query = ''; render() }
    else if (action === 'copy-link') { const cfg = activeConfig(); if (cfg) copyText(buildPairingLink(cfg)) }
    else if (action === 're-pair') { state.showPairing = true; state.error = ''; render() }
    else if (action === 'ask-unpair') { state.showUnpair = true; render() }
    else if (action === 'cancel-unpair') { state.showUnpair = false; render() }
    else if (action === 'confirm-unpair') unpair()
    else if (action === 'close-pairing') { state.showPairing = false; render() }
    else if (action === 'paste-link') {
      const text = pasteText()
      if (text) {
        const el = document.getElementById('pair-input')
        if (el) el.value = text
        await pair(text)
      } else showToast('剪贴板里没有配对链接')
    }
    else if (action === 'do-pair') {
      const el = document.getElementById('pair-input')
      const raw = el ? el.value : ''
      if (!(await pair(raw))) showToast('配对链接无效或证书不匹配')
    }
    else if (action === 'demo') enterDemo()
  })

  document.addEventListener('input', (ev) => {
    if (ev.target && ev.target.id === 'node-search') {
      state.query = ev.target.value
      const pos = ev.target.selectionStart
      render()
      const next = document.getElementById('node-search')
      if (next) { next.focus(); try { next.setSelectionRange(pos, pos) } catch (_) {} }
    }
  })

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && hasService() && !state.busy) refreshAll(true)
  })

  window.__handleBack = function () {
    if (state.showUnpair) { state.showUnpair = false; render(); return true }
    if (state.showPairing && state.config) { state.showPairing = false; render(); return true }
    return false
  }

  // ---------------------------------------------------------------------------
  // 启动
  // ---------------------------------------------------------------------------
  function boot() {
    if (state.demoMode) {
      state.tab = state.tab || 'status'
      state.showPairing = false
      refreshAll(false)
      startPolling()
    } else {
      const cfg = loadConfig()
      if (cfg) {
        state.config = cfg
        state.showPairing = false
        refreshAll(false)
        startPolling()
      } else {
        state.showPairing = false
      }
    }
    render()
  }
  boot()
})()
