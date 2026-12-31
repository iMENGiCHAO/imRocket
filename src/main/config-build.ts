/**
 * 纯配置构建器：供 Electron Studio 与一次性 worker 共用，避免订阅/配置生成只能常驻 Electron。
 * 只负责 mihomo YAML / sing-box JSON 的生成、预校验与原子备份写盘；MITM/脚本本地服务由 Studio 运行时叠加。
 */
import fs from 'node:fs'
import yaml from 'js-yaml'
import path from 'node:path'
import { rebuildAll, rebuildAllSingbox, loadSubs, parseSubscriptionText, applySubFilter } from './subscription'
import { setKernel, setControllerPort, setMixedPort, getControllerSecret, validateConfigText, configPath, coreBin } from './core'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import { withSceneMode, readNetworkContext, emptyNetContext, type NetContext } from './net-scenes'
import { writeWithBackup } from './atomic-file'
import { DEFAULT_MIXED_PORT } from './defaults'

export interface BuiltConfigResult {
  text: string
  proxyCount: number
  kernel: 'mihomo' | 'singbox'
  path: string
  report: any
  changed: boolean
}

function defaultNetContext(): NetContext {
  try {
    return readNetworkContext((cmd, args) => {
      const bin = cmd === 'networksetup' ? (process.env.IMROCKET_NETWORKSETUP || '/usr/sbin/networksetup') : cmd === 'ifconfig' ? '/sbin/ifconfig' : cmd === 'route' ? '/sbin/route' : cmd === 'ipconfig' ? '/usr/sbin/ipconfig' : cmd
      return String(execFileSync(bin, args, { encoding: 'utf-8', timeout: 3000 }))
    })
  } catch {
    return { ssid: '', cellularIface: '' }
  }
}

/** 生成配置文本（不落盘）：mode=scene 按网络上下文解析，写前调用 validateConfigText 预校验 */
export function buildConfigText(settings: any, subs: any[] = loadSubs(), netCtx?: NetContext): { text: string; proxyCount: number; kernel: 'mihomo' | 'singbox'; report: any } {
  const secret = String((settings && settings.controllerSecret) || getControllerSecret() || '')
  // 非 scene 模式 withSceneMode 不读取网络上下文，直接复用空上下文，避免每次 rebuild 同步执行 networksetup/ifconfig（实测省 1.2–1.8s）
  const ctx = netCtx || (settings && settings.mode === 'scene' ? defaultNetContext() : emptyNetContext())
  const base = withSceneMode({ ...settings, controllerSecret: secret }, ctx)
  const kernel: 'mihomo' | 'singbox' = base.kernel === 'singbox' ? 'singbox' : 'mihomo'
  setKernel(kernel)
  setControllerPort(Number(base.controllerPort) || 9090)
  setMixedPort(Number(base.mixedPort) || DEFAULT_MIXED_PORT)
  if (kernel === 'singbox') {
    const built = rebuildAllSingbox(subs, base)
    // sing-box JSON 保持原样输出；controllerSecret 已由 rebuildAllSingbox 写入 experimental.clash_api
    return { text: built.config, proxyCount: built.proxyCount, kernel, report: built.report }
  }
  const built = rebuildAll(subs, base)
  return { text: built.config, proxyCount: built.proxyCount, kernel, report: null }
}


/** 把「订阅节点名 -> 订阅 id/名称」写成原生流量账本采样器可读的小缓存；订阅/配置变化时同步刷新 */
export function writeNodeSubMapCache(subs: any[], settings: any, dir: string): void {
  const map: Record<string, { id: string; name: string }> = {}
  const seen = new Map<string, number>()
  const autoRename = !settings || settings.autoRename !== false
  for (const sub of Array.isArray(subs) ? subs : []) {
    if (!sub || !sub.content) continue
    let proxies: any[] = []
    try {
      const parsed = parseSubscriptionText(String(sub.content))
      try { proxies = applySubFilter(parsed.proxies, sub.filter) } catch { proxies = parsed.proxies }
    } catch { proxies = [] }
    for (const p of proxies) {
      let name = String((p && p.name) || '')
      if (!name) continue
      const n = seen.get(name)
      if (n !== undefined) {
        seen.set(name, n + 1)
        if (autoRename) name = name + '-' + (n + 1)
      } else seen.set(name, 0)
      if (!map[name]) map[name] = { id: String(sub.id || ''), name: String(sub.name || '') }
    }
  }
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'node-sub-map.json'), JSON.stringify({ at: Date.now(), map }), { encoding: 'utf-8', mode: 0o600 })
  } catch { /* 缓存失败不影响主流程 */ }
}

/** 从已生成的配置文本中提取真实节点名；解析失败返回 null（调用方应跳过清理，避免误删全部引用） */
export function extractConfigNodeNames(built: { text: string; kernel: 'mihomo' | 'singbox' }): Set<string> | null {
  try {
    const out = new Set<string>()
    if (built.kernel === 'singbox') {
      const cfg = JSON.parse(built.text)
      const groupTypes = new Set(['selector', 'urltest', 'direct', 'block', 'dns'])
      for (const ob of (Array.isArray(cfg?.outbounds) ? cfg.outbounds : [])) {
        if (!ob || !ob.tag) continue
        if (groupTypes.has(String(ob.type || ''))) continue
        out.add(String(ob.tag))
      }
      return out
    }
    const cfg: any = yaml.load(built.text)
    for (const p of (Array.isArray(cfg?.proxies) ? cfg.proxies : [])) {
      if (p && p.name != null && String(p.name) !== '') out.add(String(p.name))
    }
    return out
  } catch {
    return null
  }
}

/**
 * 事务式写配置：先在临时文件用真实内核校验，校验通过且内容有变化才原子备份落盘。
 * 返回 changed=false 表示与现盘完全一致（热重载可跳过或照常 reload）。
 */
export function writeConfigValidated(settings: any, subs: any[] = loadSubs(), netCtx?: NetContext): BuiltConfigResult {
  const built = buildConfigText(settings, subs, netCtx)
  const target = configPath(built.kernel)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  // 配置预校验缓存：配置文本 + 内核二进制未变化时跳过重复的 mihomo -t（与启动路径共用同一缓存文件）
  let verifyKey: string | null = null
  try {
    const st = fs.statSync(coreBin(built.kernel))
    verifyKey = crypto.createHash('sha256').update(built.kernel + '\0' + st.size + '\0' + Math.trunc(st.mtimeMs) + '\0').update(built.text).digest('hex')
  } catch { verifyKey = null }
  let cached = false
  if (verifyKey) {
    try { const c = JSON.parse(fs.readFileSync(path.join(path.dirname(target), '.config-verified.json'), 'utf-8')); cached = c && c.kernel === built.kernel && c.key === verifyKey } catch { cached = false }
  }
  if (!cached) {
    const err = validateConfigText(built.text)
    if (err) throw new Error('新配置未通过内核预校验，已保留原配置：' + err)
    if (verifyKey) { try { fs.writeFileSync(path.join(path.dirname(target), '.config-verified.json'), JSON.stringify({ kernel: built.kernel, key: verifyKey }), { encoding: 'utf-8', mode: 0o600 }) } catch { /* 缓存失败不阻断 */ } }
  }
  let old = ''
  try { old = fs.readFileSync(target, 'utf-8') } catch { /* 首次 */ }
  const changed = old !== built.text
  if (changed) writeWithBackup(target, built.text)
  writeNodeSubMapCache(subs, settings, path.dirname(target))
  return { ...built, path: target, changed }
}
