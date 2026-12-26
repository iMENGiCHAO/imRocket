/**
 * v0.7.0 WebRTC 泄漏探测（渲染进程可用，亦可在 Node 单测中直接加载）
 *
 * 做什么：
 *  - 解析本地 SDP / ICE candidate 里的 IP，按 host / srflx / prflx / relay 分类；
 *  - 建一条本地 PeerConnection（只挂 STUN，不把 SDP 发给任何人），收集 STUN 反射候选，
 *    用来核对 WebRTC 是否绕过代理暴露公网 IP。
 *
 * 约束：
 *  - 本模块不 import electron，也不依赖 node 内置模块；
 *  - 全程 try/catch 兜底，ICE 收集完成、超时、构造异常都走同一返回结构；
 *  - rtcImpl 可注入 fake，离线单测不需要真实 WebRTC 栈。
 */

/** 按候选类型分类的 IP 集合 */
export interface CandidateIps {
  host: string[]
  srflx: string[]
  prflx: string[]
  relay: string[]
}

/** 探测结果 */
export interface WebRtcLeakResult {
  ok: boolean
  /** STUN 反射（公网）候选 IP */
  srflx: string[]
  /** 主机（本地/内网）候选 IP */
  host: string[]
  /** 全部去重后的候选 IP */
  all: string[]
  /** 耗时（毫秒） */
  ms: number
  error?: string
}

/** 探测选项 */
export interface ProbeWebRtcOptions {
  /** ICE 收集超时，默认 4500ms */
  timeoutMs?: number
  /** STUN/TURN 服务器 URL 列表，默认 Google STUN */
  iceServers?: string[]
  /** 注入 RTCPeerConnection 构造器（单测 fake 用） */
  rtcImpl?: any
}

/** candidate 行：a=candidate:<foundation> <component> <protocol> <priority> <ip> <port> typ <type> ... */
const CANDIDATE_RE = /^a=candidate:\S+\s+\d+\s+\S+\s+\d+\s+(\S+)\s+\d+\s+typ\s+(\S+)/i

/** 校验是否为可解析的 IP；过滤 0.0.0.0、::、mDNS(.local) 等无效项 */
function isValidIp(ip: string): boolean {
  if (!ip || ip === '0.0.0.0' || ip === '::') return false
  if (/\.local$/i.test(ip)) return false
  if (ip.includes(':')) {
    return /^[0-9a-fA-F:]+$/.test(ip) && ip.split(':').filter((p) => p !== '').length >= 1
  }
  const parts = ip.split('.')
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
}

/**
 * 从 SDP 文本中提取候选 IP，按 typ 分类、去重。
 * 解析 `a=candidate:<foundation> <component> <protocol> <priority> <ip> <port> typ <type> ...` 行。
 */
export function extractCandidateIps(sdp: string): CandidateIps {
  const buckets: CandidateIps = { host: [], srflx: [], prflx: [], relay: [] }
  const seen = new Set<string>()
  for (const line of String(sdp || '').split(/\r?\n/)) {
    const m = line.match(CANDIDATE_RE)
    if (!m) continue
    const ip = m[1]
    const typ = m[2].toLowerCase()
    if (!isValidIp(ip)) continue
    const key = typ + '|' + ip
    if (seen.has(key)) continue
    seen.add(key)
    if (typ === 'host') buckets.host.push(ip)
    else if (typ === 'srflx') buckets.srflx.push(ip)
    else if (typ === 'prflx') buckets.prflx.push(ip)
    else if (typ === 'relay') buckets.relay.push(ip)
  }
  return buckets
}

/** 把收集到的候选字符串/整段 SDP 拼成可解析的候选行文本 */
function combineCandidates(collected: string[]): string {
  return collected.map((c) => {
    let s = String(c || '').trim()
    if (!s) return ''
    if (s.includes('\n')) return s
    if (!s.startsWith('a=candidate:')) s = 'a=candidate:' + s.replace(/^candidate:/, '')
    return s
  }).filter(Boolean).join('\n')
}

/**
 * 执行 WebRTC 泄漏探测：
 *  1. 用全局（或注入的）RTCPeerConnection，挂默认/注入的 STUN；
 *  2. createDataChannel('x') → createOffer → setLocalDescription，监听 icecandidate 收集候选；
 *  3. iceGatheringState === 'complete' 或超时（默认 4500ms）结束，close()；
 *  4. 全程不把 SDP 发给任何人。
 */
export function probeWebRtcLeak(opts: ProbeWebRtcOptions = {}): Promise<WebRtcLeakResult> {
  const started = Date.now()
  const timeoutMs = opts.timeoutMs ?? 4500
  const iceServers = opts.iceServers && opts.iceServers.length
    ? opts.iceServers.map((urls) => ({ urls }))
    : [{ urls: 'stun:stun.l.google.com:19302' }]
  const RtcCtor = opts.rtcImpl ?? (globalThis as any).RTCPeerConnection

  return new Promise((resolve) => {
    let settled = false
    let pc: any = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const collected: string[] = []

    const collectCandidate = (ev: any): void => {
      const cand = ev && ev.candidate
      if (!cand) return
      if (typeof cand === 'string') collected.push(cand)
      else if (typeof cand.candidate === 'string') collected.push(cand.candidate)
    }

    const finish = (ok: boolean, error?: string): void => {
      if (settled) return
      settled = true
      if (timer) { try { clearTimeout(timer) } catch { /* ignore */ } }
      try { pc?.close() } catch { /* ignore */ }
      const buckets = extractCandidateIps(combineCandidates(collected))
      const all = [...new Set([...buckets.host, ...buckets.srflx, ...buckets.prflx, ...buckets.relay])]
      resolve({ ok, srflx: buckets.srflx, host: buckets.host, all, ms: Date.now() - started, error })
    }

    try {
      if (typeof RtcCtor !== 'function') {
        finish(false, 'RTCPeerConnection 不可用')
        return
      }
      pc = new RtcCtor({ iceServers })
      pc.createDataChannel('x')

      const attachListeners = (): void => {
        if (typeof pc.addEventListener === 'function') {
          pc.addEventListener('icecandidate', collectCandidate)
        } else {
          pc.onicecandidate = collectCandidate
        }
      }

      const checkComplete = (): void => {
        try { if (pc && pc.iceGatheringState === 'complete') finish(true) } catch { /* ignore */ }
      }

      const afterOffer = (offer: any): void => {
        attachListeners()
        if (offer) pc.setLocalDescription(offer)
        // localDescription.sdp 可能直接带候选，一并纳入解析
        const sdpText = pc.localDescription && pc.localDescription.sdp
        if (sdpText) collected.push(sdpText)
        if (typeof pc.addEventListener === 'function') {
          pc.addEventListener('icegatheringstatechange', checkComplete)
        }
        checkComplete()
      }

      const offer = pc.createOffer()
      if (offer && typeof offer.then === 'function') {
        offer.then(afterOffer).catch((e: any) => finish(false, String(e && (e.message || e) || e)))
      } else {
        afterOffer(offer)
      }
      timer = setTimeout(() => finish(true), timeoutMs)
    } catch (e: any) {
      finish(false, String(e && (e.message || e) || e))
    }
  })
}
