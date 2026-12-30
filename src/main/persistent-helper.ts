/**
 * 持久化特权助手客户端（无 Developer ID，本机 LaunchDaemon 方案）。
 *
 * 背景：TUN 模式需要 root 才能创建 utun/路由。v0.9.5 及之前每次开启都要弹管理员授权；
 * 本模块配合 native/helperd.c：
 *  - 首次开启 TUN 通过系统原生授权安装一次 LaunchDaemon（一次性管理员密码）；
 *  - 后续 START/STOP/自动重启/pf 级 TUN 断网保护全部走本地 Unix socket，不再弹窗；
 *  - 助手只接受固定命令，配置路径由 root 拥有的 helper.conf 固定，不接受任意命令/路径；
 *  - 助手未安装或不可用时，core.ts 仍可回退旧的每次授权 wrapper 流程。
 *
 * 本模块不 import electron，便于离线单测。
 */
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

export const HELPER_LABEL = 'com.imengichao.imrocket.helper'
export const HELPER_DAEMON_NAME = 'imrocket-helperd'
export const HELPER_INSTALL_PATH = '/Library/PrivilegedHelperTools/com.imengichao.imrocket.helper'
export const HELPER_CONFIG_DIR = '/Library/Application Support/iMrocket'
export const HELPER_CONFIG_PATH = HELPER_CONFIG_DIR + '/helper.conf'
export const HELPER_PLIST_PATH = '/Library/LaunchDaemons/' + HELPER_LABEL + '.plist'
export const HELPER_STATE_PATH = HELPER_CONFIG_DIR + '/helper.state'
export const HELPER_SOCKET_PATH = '/var/run/imrocket-helper.sock'
export const HELPER_PROTOCOL = 3
export const PF_ANCHOR_NAME = 'com.imengichao.imrocket.killswitch'
export const PF_ANCHOR_FILE = '/etc/pf.anchors/' + PF_ANCHOR_NAME

export interface HelperInstallSpec {
  uid: number
  home: string
  bin: string
  config?: string
  log?: string
  pidfile?: string
  stopfile?: string
  socket?: string
  statefile?: string
}

export interface HelperPing extends HelperResult {
  protocol?: number
  bin?: string
  home?: string
  ksEnabled?: boolean
  ksActive?: boolean
  coreRunning?: boolean
  corePid?: number
  appPid?: number
}

export interface HelperStatus extends HelperResult {
  corePid?: number
  coreRunning?: boolean
  ksEnabled?: boolean
  ksActive?: boolean
  appPid?: number
}

export interface HelperResult {
  ok: boolean
  raw?: string
  fields?: string[]
  code?: string
  error?: string
}

export interface HelperRequestOptions {
  socketPath?: string
  timeoutMs?: number
}

function cleanField(value: unknown, name: string): string {
  const s = String(value ?? '')
  if (!s || /[\r\n\t]/.test(s)) throw new Error('持久化助手配置字段无效：' + name)
  return s
}

function shQuote(s: string): string {
  return "'" + String(s).replace(/'/g, "'\\''") + "'"
}

function xmlEscape(s: string): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** 解析当前平台架构对应的内核文件名（助手只接受 root 配置里写死的路径，这里仅用于安装配置生成） */
export function helperSpecWithDefaults(spec: HelperInstallSpec): Required<HelperInstallSpec> {
  const uid = Number(spec.uid)
  if (!Number.isInteger(uid) || uid < 0) throw new Error('持久化助手 uid 无效')
  const home = cleanField(spec.home, 'home')
  const bin = cleanField(spec.bin, 'bin')
  return {
    uid,
    home,
    bin,
    config: cleanField(spec.config || path.posix.join(home, 'config.yaml'), 'config'),
    log: cleanField(spec.log || path.posix.join(home, 'core-elevated.log'), 'log'),
    pidfile: cleanField(spec.pidfile || path.posix.join(home, 'core-elevated.pid'), 'pidfile'),
    stopfile: cleanField(spec.stopfile || path.posix.join(home, 'core.stop'), 'stopfile'),
    socket: cleanField(spec.socket || HELPER_SOCKET_PATH, 'socket'),
    statefile: cleanField(spec.statefile || HELPER_STATE_PATH, 'statefile')
  }
}

/** root 拥有的 helper.conf 内容（C 助手按 key=value 读取） */
export function buildHelperConfig(spec: HelperInstallSpec): string {
  const s = helperSpecWithDefaults(spec)
  return [
    'uid=' + s.uid,
    'home=' + s.home,
    'bin=' + s.bin,
    'config=' + s.config,
    'log=' + s.log,
    'pidfile=' + s.pidfile,
    'stopfile=' + s.stopfile,
    'socket=' + s.socket,
    'statefile=' + s.statefile,
    'pf_enabled=1',
    'pf_conf=/etc/pf.conf',
    'pf_anchor_file=' + PF_ANCHOR_FILE,
    'pf_anchor_name=' + PF_ANCHOR_NAME,
    ''
  ].join('\n')
}

/** LaunchDaemon plist（不依赖 SMAppService / Developer ID） */
export function buildHelperPlist(): string {
  const args = [HELPER_INSTALL_PATH, '--config', HELPER_CONFIG_PATH]
  const argXml = args.map((a) => '    <string>' + xmlEscape(a) + '</string>').join('\n')
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    '  <string>' + xmlEscape(HELPER_LABEL) + '</string>',
    '  <key>ProgramArguments</key>',
    '  <array>',
    argXml,
    '  </array>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '  <key>ThrottleInterval</key>',
    '  <integer>5</integer>',
    '  <key>StandardOutPath</key>',
    '  <string>' + xmlEscape(HELPER_CONFIG_DIR + '/helperd-launchd.log') + '</string>',
    '  <key>StandardErrorPath</key>',
    '  <string>' + xmlEscape(HELPER_CONFIG_DIR + '/helperd-launchd.log') + '</string>',
    '</dict>',
    '</plist>',
    ''
  ].join('\n')
}

/** 构造一次性管理员授权安装命令：复制助手、写 root 配置/plist、bootstrap LaunchDaemon */
export function buildHelperInstallCommand(spec: HelperInstallSpec, daemonSource: string): string {
  const s = helperSpecWithDefaults(spec)
  const src = cleanField(daemonSource, 'daemonSource')
  const cfg = buildHelperConfig(s)
  const plist = buildHelperPlist()
  return [
    'umask 022',
    'if [ "$(id -u)" != "0" ]; then echo "helper install: not root" >&2; exit 97; fi',
    '/bin/mkdir -p ' + shQuote(path.posix.dirname(HELPER_INSTALL_PATH)) + ' ' + shQuote(HELPER_CONFIG_DIR),
    '/bin/cp ' + shQuote(src) + ' ' + shQuote(HELPER_INSTALL_PATH),
    '/usr/sbin/chown root:wheel ' + shQuote(HELPER_INSTALL_PATH),
    '/bin/chmod 755 ' + shQuote(HELPER_INSTALL_PATH),
    'printf %s ' + shQuote(cfg) + ' > ' + shQuote(HELPER_CONFIG_PATH),
    '/usr/sbin/chown root:wheel ' + shQuote(HELPER_CONFIG_PATH),
    '/bin/chmod 644 ' + shQuote(HELPER_CONFIG_PATH),
    'printf %s ' + shQuote(plist) + ' > ' + shQuote(HELPER_PLIST_PATH),
    '/usr/sbin/chown root:wheel ' + shQuote(HELPER_PLIST_PATH),
    '/bin/chmod 644 ' + shQuote(HELPER_PLIST_PATH),
    '/bin/launchctl bootout system/' + HELPER_LABEL + ' >/dev/null 2>&1 || true',
    '/usr/bin/pkill -9 -f ' + shQuote('^' + HELPER_INSTALL_PATH) + ' >/dev/null 2>&1 || true',
    '/bin/rm -f ' + shQuote(s.statefile) + ' ' + shQuote(s.socket || HELPER_SOCKET_PATH),
    '/bin/launchctl bootstrap system ' + shQuote(HELPER_PLIST_PATH),
    '/bin/sleep 0.3',
    'echo helper-installed'
  ].join('; ')
}

/** 卸载持久化助手：撤 LaunchDaemon、删配置/状态/socket/anchor 文件、从 pf.conf 删除本应用 anchor 引用并重载（不关闭系统 pf） */
export function buildHelperUninstallCommand(): string {
  const anchorLine = shQuote(pfAnchorReference())
  const commentPat = shQuote('# iMrocket kill switch anchor')
  return [
    'if [ "$(id -u)" != "0" ]; then echo "helper uninstall: not root" >&2; exit 97; fi',
    '/bin/launchctl bootout system/' + HELPER_LABEL + ' >/dev/null 2>&1 || true',
    '/bin/sleep 0.4',
    '/bin/rm -f ' + shQuote(HELPER_PLIST_PATH) + ' ' + shQuote(HELPER_INSTALL_PATH) + ' ' + shQuote(HELPER_CONFIG_PATH) + ' ' + shQuote(HELPER_STATE_PATH) + ' ' + shQuote(HELPER_STATE_PATH + '.tmp') + ' ' + shQuote(HELPER_SOCKET_PATH) + ' ' + shQuote(PF_ANCHOR_FILE) + ' ' + shQuote(HELPER_CONFIG_DIR + '/helperd-launchd.log'),
    '/sbin/pfctl -a ' + shQuote(PF_ANCHOR_NAME) + ' -F states >/dev/null 2>&1 || true',
    '/sbin/pfctl -a ' + shQuote(PF_ANCHOR_NAME) + ' -F all >/dev/null 2>&1 || true',
    'if /usr/bin/grep -Fq ' + anchorLine + ' /etc/pf.conf 2>/dev/null; then /usr/bin/grep -v -F -e ' + commentPat + ' -e ' + anchorLine + ' /etc/pf.conf > /etc/pf.conf.imrocket.tmp && /bin/mv /etc/pf.conf.imrocket.tmp /etc/pf.conf && /usr/sbin/chown root:wheel /etc/pf.conf && /bin/chmod 644 /etc/pf.conf && /sbin/pfctl -f /etc/pf.conf >/dev/null 2>&1 || true; fi',
    '/bin/rm -f /etc/pf.conf.imrocket.bak /etc/pf.conf.imrocket.tmp',
    '/bin/rmdir ' + shQuote(HELPER_CONFIG_DIR) + ' >/dev/null 2>&1 || true',
    'echo helper-uninstalled'
  ].join('; ')
}

/** 按优先级查找随包/开发态助手二进制 */
export function resolveHelperDaemon(explicitPath?: string): string {
  const candidates: string[] = []
  if (explicitPath) candidates.push(explicitPath)
  try { if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'bin', HELPER_DAEMON_NAME)) } catch { /* ignore */ }
  candidates.push(path.join(process.cwd(), 'resources', 'bin', HELPER_DAEMON_NAME))
  try { candidates.push(path.resolve(__dirname, '../../resources/bin', HELPER_DAEMON_NAME)) } catch { /* ignore */ }
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p } catch { /* ignore */ }
  }
  return ''
}

/** 发一条固定命令给助手；每次只开一个短连接，读一行响应 */
export function helperRequest(command: string, opts?: HelperRequestOptions): Promise<HelperResult> {
  const socketPath = opts?.socketPath || process.env.IMROCKET_HELPER_SOCKET || HELPER_SOCKET_PATH
  const timeoutMs = opts?.timeoutMs ?? 5000
  const cmd = String(command || '').replace(/[\r\n]/g, ' ').trim()
  if (!cmd) return Promise.resolve({ ok: false, code: 'BADCMD', error: '命令为空' })
  return new Promise((resolve) => {
    let settled = false
    let buf = ''
    const sock = net.createConnection({ path: socketPath })
    const finish = (r: HelperResult): void => {
      if (settled) return
      settled = true
      try { sock.destroy() } catch { /* ignore */ }
      resolve(r)
    }
    const timer = setTimeout(() => finish({ ok: false, code: 'TIMEOUT', error: '持久化助手响应超时' }), timeoutMs)
    timer.unref?.()
    sock.setEncoding('utf8')
    sock.on('connect', () => { try { sock.write(cmd + '\n') } catch (e: any) { finish({ ok: false, code: 'WRITE', error: String(e?.message || e) }) } })
    sock.on('data', (chunk: string) => {
      buf += chunk
      const nl = buf.indexOf('\n')
      if (nl < 0) return
      clearTimeout(timer)
      const line = buf.slice(0, nl).trim()
      const parts = line.split('\t')
      if (parts[0] === 'OK') finish({ ok: true, raw: line, fields: parts.slice(1) })
      else if (parts[0] === 'ERR') finish({ ok: false, raw: line, code: parts[1] || 'ERR', error: parts.slice(2).join('\t') || '助手返回错误' })
      else finish({ ok: false, raw: line, code: 'BADRESP', error: '无法识别的助手响应' })
    })
    sock.on('error', (e: any) => {
      clearTimeout(timer)
      const code = String(e?.code || 'ERR')
      const msg = code === 'ENOENT' || code === 'ECONNREFUSED'
        ? '持久化助手未安装或未运行'
        : String(e?.message || e)
      finish({ ok: false, code, error: msg })
    })
    sock.on('close', () => {
      if (!settled) { clearTimeout(timer); resolve({ ok: false, code: 'CLOSED', error: '持久化助手连接被关闭' }) }
    })
  })
}

export async function helperPing(opts?: HelperRequestOptions): Promise<HelperPing> {
  const r = await helperRequest('PING', opts)
  if (!r.ok || !r.fields || r.fields[0] !== 'PING') return { ...r, ok: false, error: r.error || '持久化助手未就绪' }
  const f = r.fields
  const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
  return {
    ...r,
    protocol: num(f[1]),
    bin: f[2] || '',
    home: f[3] || '',
    ksEnabled: f[4] === '1',
    ksActive: f[5] === '1',
    coreRunning: f[6] === '1',
    corePid: num(f[7]),
    appPid: num(f[8])
  }
}

export async function helperStatus(opts?: HelperRequestOptions): Promise<HelperStatus> {
  const r = await helperRequest('STATUS', opts)
  if (!r.ok || !r.fields || r.fields[0] !== 'STATUS') return { ...r, ok: false, error: r.error || '无法读取助手状态' }
  const f = r.fields
  const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
  return {
    ...r,
    corePid: num(f[1]),
    coreRunning: f[2] === '1',
    ksEnabled: f[3] === '1',
    ksActive: f[4] === '1',
    appPid: num(f[5])
  }
}

export async function helperStart(appPid: number, opts?: HelperRequestOptions): Promise<HelperResult & { corePid?: number }> {
  const r = await helperRequest('START ' + Math.max(0, Math.round(Number(appPid) || 0)), { timeoutMs: 6000, ...(opts || {}) })
  if (!r.ok) return r
  const f = r.fields || []
  return { ...r, corePid: Number(f[1]) || 0 }
}

export function helperStop(opts?: HelperRequestOptions): Promise<HelperResult> {
  return helperRequest('STOP', { timeoutMs: 8000, ...(opts || {}) })
}

export async function helperSetKillSwitch(enable: boolean, opts?: HelperRequestOptions): Promise<HelperResult & { ksEnabled?: boolean; ksActive?: boolean }> {
  const r = await helperRequest('KILLSWITCH ' + (enable ? '1' : '0'), { timeoutMs: 7000, ...(opts || {}) })
  if (!r.ok) return r
  const f = r.fields || []
  return { ...r, ksEnabled: f[1] === '1', ksActive: f[2] === '1' }
}

/** 助手返回的 bin/home 是否与当前应用一致（应用被移动或升级后需要重装助手配置） */
export async function helperMatches(bin: string, home: string, opts?: HelperRequestOptions): Promise<boolean> {
  const p = await helperPing(opts)
  return !!(p.ok && p.protocol === HELPER_PROTOCOL && p.bin === bin && p.home === home)
}

/** pf 级 TUN 断网保护规则文本（与 native/helperd.c 保持逐行一致，供测试与文档校验） */
export function pfKillSwitchRules(block = true): string {
  if (!block) return ''
  const utuns = Array.from({ length: 16 }, (_, i) => 'utun' + i).join(' ')
  return [
    'pass in quick all',
    'pass out quick on lo0 all',
    'pass out quick on { ' + utuns + ' } all',
    'pass out quick all user root',
    'pass out quick proto udp from any port 68 to any port 67 keep state',
    'block drop out quick all',
    ''
  ].join('\n')
}

/** pf.conf 中需要引用的一次 anchor 行 */
export function pfAnchorReference(): string {
  return 'anchor "' + PF_ANCHOR_NAME + '"'
}

/** 安装后轮询等待助手就绪并确认 bin/home 匹配 */
export async function waitHelperReady(bin: string, home: string, timeoutMs = 6000, opts?: HelperRequestOptions): Promise<HelperPing | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const p = await helperPing({ ...(opts || {}), timeoutMs: 800 })
    if (p.ok && p.protocol === HELPER_PROTOCOL && p.bin === bin && p.home === home) return p
    await new Promise((r) => setTimeout(r, 150))
  }
  return null
}