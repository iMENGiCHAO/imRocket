/**
 * 完整数据备份与恢复（设置 / 订阅 / 配置文件）。
 *
 * 备份文件包含订阅链接、节点凭据、脚本等敏感信息：
 * - 导出由渲染层二次确认，文件权限写为 0600；
 * - 导入先校验结构，再由渲染层确认后才落盘；
 * - 恢复时关闭 TUN / MITM 与 sysProxyOn 跟踪，避免旧备份里的开关在当前网络环境下突然弹授权或抢占；
 * - 恢复前主进程会把现有文件另存一份 pre-restore 快照。
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const BACKUP_FORMAT = 'imrocket-backup'
export const BACKUP_VERSION = 1
export const BACKUP_MAX_BYTES = 32 * 1024 * 1024
export const BACKUP_MIN_PASSWORD = 6
const BACKUP_AAD = Buffer.from('imrocket-backup:v1', 'utf8')
const KDF_DEFAULTS = { name: 'scrypt' as const, N: 32768, r: 8, p: 1 }

export interface BackupPayload {
  format: typeof BACKUP_FORMAT
  version: number
  appVersion: string
  exportedAt: string
  data: {
    settings: Record<string, any>
    subscriptions: any[]
    profiles?: { activeId?: string; profiles: any[] }
  }
}

export interface BackupSummary {
  appVersion: string
  exportedAt: string
  subscriptions: number
  profiles: number
  customRules: number
  moduleCount: number
  scriptCount: number
  tunWasEnabled: boolean
  mitmWasEnabled: boolean
}

export type BackupValidation =
  | { ok: true; payload: BackupPayload; summary: BackupSummary }
  | { ok: false; error: string }

function isPlainObject(v: unknown): v is Record<string, any> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export function createBackupPayload(input: {
  appVersion: string
  settings: Record<string, any>
  subscriptions: any[]
  profiles?: { activeId?: string; profiles: any[] } | null
  exportedAt?: string
}): BackupPayload {
  const exportedAt = input.exportedAt || new Date().toISOString()
  const data: BackupPayload['data'] = {
    settings: input.settings || {},
    subscriptions: Array.isArray(input.subscriptions) ? input.subscriptions : []
  }
  if (input.profiles && Array.isArray(input.profiles.profiles)) {
    data.profiles = {
      activeId: typeof input.profiles.activeId === 'string' ? input.profiles.activeId : 'default',
      profiles: input.profiles.profiles
    }
  }
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    appVersion: String(input.appVersion || ''),
    exportedAt,
    data
  }
}


export interface EncryptedBackupEnvelope {
  format: typeof BACKUP_FORMAT
  version: number
  encrypted: true
  appVersion: string
  exportedAt: string
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string }
  cipher: { name: 'aes-256-gcm'; iv: string; tag: string }
  ciphertext: string
}

export type EncryptedBackupDecryptResult =
  | { ok: true; payload: BackupPayload }
  | { ok: false; error: string; wrongPassword?: boolean }

/** 区分加密备份信封与旧版明文备份（两者共用 format，encrypted:true 表示加密信封） */
export function isEncryptedBackup(raw: unknown): boolean {
  return isPlainObject(raw) && raw.format === BACKUP_FORMAT && raw.encrypted === true
}

function deriveBackupKey(password: string, salt: Buffer, N: number, r: number, p: number): Buffer {
  return crypto.scryptSync(password, salt, 32, { N, r, p, maxmem: 128 * 1024 * 1024 })
}

/** 口令派生密钥 + AES-256-GCM 认证加密完整备份；明文内容只存在于密文中 */
export function encryptBackupPayload(payload: BackupPayload, password: string): EncryptedBackupEnvelope {
  if (typeof password !== 'string' || password.length < BACKUP_MIN_PASSWORD || !password.trim()) {
    throw new Error(`备份口令至少 ${BACKUP_MIN_PASSWORD} 位，且不能全为空格`)
  }
  const salt = crypto.randomBytes(16)
  const iv = crypto.randomBytes(12)
  const key = deriveBackupKey(password, salt, KDF_DEFAULTS.N, KDF_DEFAULTS.r, KDF_DEFAULTS.p)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
  // AAD 绑定格式版本与信封元数据，篡改头部（appVersion/exportedAt）同样导致 GCM 认证失败
  cipher.setAAD(Buffer.from(`${BACKUP_AAD}|${BACKUP_VERSION}|${payload.appVersion}|${payload.exportedAt}`, 'utf8'))
  const plain = Buffer.from(JSON.stringify(payload), 'utf8')
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    encrypted: true,
    appVersion: payload.appVersion,
    exportedAt: payload.exportedAt,
    kdf: { ...KDF_DEFAULTS, salt: salt.toString('base64') },
    cipher: { name: 'aes-256-gcm', iv: iv.toString('base64'), tag: tag.toString('base64') },
    ciphertext: ciphertext.toString('base64')
  }
}

function decodeB64(v: unknown): Buffer | null {
  if (typeof v !== 'string' || !v || !/^[A-Za-z0-9+/]+=*$/.test(v)) return null
  try { return Buffer.from(v, 'base64') } catch { return null }
}

/** 解密并校验加密备份；口令错误、密文篡改或信封被替换都返回同一提示，不泄露细节 */
export function decryptBackupEnvelope(raw: unknown, password: string): EncryptedBackupDecryptResult {
  if (!isPlainObject(raw) || raw.format !== BACKUP_FORMAT) {
    return { ok: false, error: '不是iMrocket备份文件（format 不匹配）' }
  }
  if (raw.encrypted !== true) return { ok: false, error: '该备份不是加密备份' }
  const version = Number(raw.version)
  if (!Number.isFinite(version) || version < 1) return { ok: false, error: '备份文件版本无效' }
  if (version > BACKUP_VERSION) return { ok: false, error: '备份文件来自更新版本的iMrocket，当前版本无法导入' }
  if (typeof password !== 'string' || !password) return { ok: false, error: '请输入备份口令' }
  const kdf = raw.kdf
  if (!isPlainObject(kdf) || kdf.name !== 'scrypt') return { ok: false, error: '加密备份的密钥派生参数无效' }
  const N = Number(kdf.N), r = Number(kdf.r), p = Number(kdf.p)
  if (!Number.isInteger(N) || N < 16384 || N > 262144 || (N & (N - 1)) !== 0 || !Number.isInteger(r) || r < 1 || r > 16 || !Number.isInteger(p) || p < 1 || p > 4) {
    return { ok: false, error: '加密备份的密钥派生参数超出安全范围' }
  }
  const salt = decodeB64(kdf.salt)
  if (!salt || salt.length < 16 || salt.length > 64) return { ok: false, error: '加密备份的盐值格式错误' }
  const cipherInfo = raw.cipher
  if (!isPlainObject(cipherInfo) || cipherInfo.name !== 'aes-256-gcm') return { ok: false, error: '加密备份的加密算法不受支持' }
  const iv = decodeB64(cipherInfo.iv)
  const tag = decodeB64(cipherInfo.tag)
  const ciphertext = decodeB64(raw.ciphertext)
  if (!iv || iv.length !== 12 || !tag || tag.length !== 16 || !ciphertext || ciphertext.length === 0) {
    return { ok: false, error: '加密备份密文格式错误' }
  }
  if (ciphertext.length > BACKUP_MAX_BYTES) return { ok: false, error: '备份文件过大（上限 32 MB）' }
  if (typeof raw.appVersion !== 'string' || typeof raw.exportedAt !== 'string') {
    return { ok: false, error: '加密备份头信息损坏', wrongPassword: true }
  }
  let plaintext: Buffer
  try {
    const key = deriveBackupKey(password, salt, N, r, p)
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
    decipher.setAAD(Buffer.from(`${BACKUP_AAD}|${version}|${raw.appVersion}|${raw.exportedAt}`, 'utf8'))
    decipher.setAuthTag(tag)
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch {
    return { ok: false, error: '备份口令错误或文件已损坏', wrongPassword: true }
  }
  let rawPayload: unknown
  try { rawPayload = JSON.parse(plaintext.toString('utf8')) } catch {
    return { ok: false, error: '解密后的备份内容不是有效 JSON', wrongPassword: true }
  }
  const checked = validateBackupPayload(rawPayload)
  if (!checked.ok) return { ok: false, error: checked.error, wrongPassword: true }
  return { ok: true, payload: checked.payload }
}

export function validateBackupPayload(raw: unknown): BackupValidation {
  if (!isPlainObject(raw)) return { ok: false, error: '备份文件内容不是有效的 JSON 对象' }
  if (raw.encrypted === true) return { ok: false, error: '加密备份需要先输入口令解锁' }
  if (raw.format !== BACKUP_FORMAT) return { ok: false, error: '不是iMrocket备份文件（format 不匹配）' }
  const version = Number(raw.version)
  if (!Number.isFinite(version) || version < 1) return { ok: false, error: '备份文件版本无效' }
  if (version > BACKUP_VERSION) return { ok: false, error: '备份文件来自更新版本的iMrocket，当前版本无法导入' }
  const data = raw.data
  if (!isPlainObject(data)) return { ok: false, error: '备份文件缺少 data 内容' }
  if (!isPlainObject(data.settings)) return { ok: false, error: '备份文件缺少设置数据' }
  if (!Array.isArray(data.subscriptions)) return { ok: false, error: '备份文件缺少订阅数据' }
  if (data.subscriptions.length > 1000) return { ok: false, error: '备份文件中的订阅数量异常' }
  for (const s of data.subscriptions) {
    if (!isPlainObject(s)) return { ok: false, error: '备份文件包含格式错误的订阅条目' }
    if (typeof s.id !== 'string' || !s.id) return { ok: false, error: '备份文件的订阅条目缺少 id' }
    if (typeof s.name !== 'string') return { ok: false, error: '备份文件的订阅条目缺少名称' }
    if (s.content !== undefined && typeof s.content !== 'string') return { ok: false, error: '备份文件的订阅内容格式错误' }
    if (s.url !== undefined && typeof s.url !== 'string') return { ok: false, error: '备份文件的订阅链接格式错误' }
  }
  if (data.profiles !== undefined) {
    if (!isPlainObject(data.profiles) || !Array.isArray(data.profiles.profiles)) {
      return { ok: false, error: '备份文件中的配置文件数据格式错误' }
    }
    for (const p of data.profiles.profiles) {
      if (!isPlainObject(p) || typeof p.id !== 'string' || typeof p.name !== 'string') {
        return { ok: false, error: '备份文件包含格式错误的配置文件条目' }
      }
    }
  }
  const settings = data.settings
  const payload: BackupPayload = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    appVersion: String(raw.appVersion || ''),
    exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : '',
    data: {
      settings: JSON.parse(JSON.stringify(settings)),
      subscriptions: JSON.parse(JSON.stringify(data.subscriptions)),
      ...(data.profiles ? { profiles: JSON.parse(JSON.stringify(data.profiles)) } : {})
    }
  }
  const summary: BackupSummary = {
    appVersion: payload.appVersion,
    exportedAt: payload.exportedAt,
    subscriptions: payload.data.subscriptions.length,
    profiles: payload.data.profiles?.profiles.length || 0,
    customRules: Array.isArray(settings.customRules) ? settings.customRules.length : 0,
    moduleCount: Array.isArray(settings.modules) ? settings.modules.length : 0,
    scriptCount: Array.isArray(settings.scripts) ? settings.scripts.length : 0,
    tunWasEnabled: !!settings.tun?.enable,
    mitmWasEnabled: !!settings.mitm?.enable
  }
  return { ok: true, payload, summary }
}

/** 恢复到当前机器前归一化危险运行态：代理/TUN/MITM 开关不直接照搬，避免弹授权或抢占当前网络 */
export function sanitizeRestoredSettings(settings: Record<string, any>): Record<string, any> {
  const next = JSON.parse(JSON.stringify(settings || {}))
  next.sysProxyOn = false
  if (!['auto', 'clear', 'keep'].includes(next.sysProxyMode)) next.sysProxyMode = 'auto'
  const tun = isPlainObject(next.tun) ? next.tun : {}
  next.tun = { ...tun, enable: false, stack: ['mixed', 'system', 'gvisor', 'mips'].includes(tun.stack) ? tun.stack : 'mixed' }
  const mitm = isPlainObject(next.mitm) ? next.mitm : {}
  next.mitm = { ...mitm, enable: false }
  // 第三方备份不可信：不恢复自定义更新源，防止被引导到非官方更新地址
  delete next.updateFeedUrl
  delete next.themeTokens
  // 规则集：只保留配置本身，丢弃缓存校验元数据（ruleset 缓存文件不在备份里）——
  // 恢复后先由内核 http 回退或应用自动补拉重新下载校验，避免拿旧摘要信任未知文件；
  // 同时过滤非法名称/地址，防止恶意备份用 ../ 做路径穿越。
  if (Array.isArray(next.ruleProviders)) {
    next.ruleProviders = next.ruleProviders
      .filter((r: any) => r && typeof r === 'object' && typeof r.name === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(r.name) && typeof r.url === 'string' && /^https?:\/\//i.test(r.url))
      .map((r: any) => ({
        id: typeof r.id === 'string' && r.id ? r.id.slice(0, 80) : r.name + '-restored',
        name: r.name,
        url: r.url,
        behavior: ['domain', 'ipcidr', 'classical'].includes(r.behavior) ? r.behavior : 'classical',
        interval: Number(r.interval) > 0 ? Math.min(30 * 86400, Math.max(60, Math.floor(Number(r.interval)))) : 86400,
        target: ['PROXY', 'DIRECT', 'REJECT'].includes(r.target) ? r.target : 'PROXY',
        enabled: r.enabled !== false
      }))
  }
  return next
}

/**
 * 恢复前快照保留策略：backup-before-restore 下只保留最近 keep 份（默认 3），
 * 防止每次导入都复制 settings/subscriptions/profiles 造成无限增长；只删真实目录，不动符号链接/普通文件。
 */
export function pruneRestoreSnapshots(rootDir: string, keep = 3): string[] {
  const removed: string[] = []
  const limit = Math.min(50, Math.max(1, Math.floor(Number(keep) || 3)))
  let names: string[] = []
  try {
    names = fs.readdirSync(rootDir).filter((name) => {
      try {
        const st = fs.lstatSync(path.join(rootDir, name))
        return st.isDirectory() && !st.isSymbolicLink()
      } catch { return false }
    })
  } catch { return removed }
  // 快照目录按 ISO 时间戳命名，字典序即时间序；倒序保留最新 limit 份
  names.sort((a, b) => b.localeCompare(a))
  for (const stale of names.slice(limit)) {
    const p = path.join(rootDir, stale)
    try {
      fs.rmSync(p, { recursive: true, force: true })
      removed.push(p)
    } catch { /* 单个清理失败不影响恢复 */ }
  }
  return removed
}