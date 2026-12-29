/**
 * 本地写操作审计日志
 * 任何会改配置/规则的写操作（规则体检一键清理、快照回滚…）都追加一条 JSONL 记录，
 * 便于事后追责与回滚定位；文件保持纯 Node，方便测试。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { writeFileAtomic } from './atomic-file'

export interface AuditEntry {
  id: string
  ts: number
  action: string
  detail?: string
  [key: string]: unknown
}

export const AUDIT_FILE = 'audit-log.jsonl'

function newId(): string {
  try { return crypto.randomUUID() } catch { return 'a-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) }
}

export function appendAudit(dir: string, entry: Record<string, unknown>): AuditEntry {
  const src = entry && typeof entry === 'object' ? entry : {}
  const out: AuditEntry = {
    ...src,
    id: typeof src.id === 'string' && src.id ? src.id : newId(),
    ts: Number.isFinite(Number(src.ts)) && Number(src.ts) > 0 ? Number(src.ts) : Date.now(),
    action: String(src.action || 'unknown')
  } as AuditEntry
  try {
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, AUDIT_FILE)
    fs.appendFileSync(file, JSON.stringify(out) + '\n', { encoding: 'utf-8', mode: 0o600 })
    // 审计日志只追加会无限增长：超过 2MB 时压回最近 2000 条（原子替换，不留下半截文件）
    try {
      const st = fs.statSync(file)
      if (st.size > 2 * 1024 * 1024) {
        const lines = fs.readFileSync(file, 'utf-8').split('\n').filter((l) => l.trim())
        writeFileAtomic(file, lines.slice(-2000).join('\n') + '\n')
      }
    } catch { /* 压缩失败不影响本次审计已写入 */ }
  } catch { /* 审计写失败不阻断业务，由调用方自行决定是否提示 */ }
  return out
}

export function readAudit(dir: string, limit = 50): AuditEntry[] {
  let text = ''
  try { text = fs.readFileSync(path.join(dir, AUDIT_FILE), 'utf-8') } catch { return [] }
  const list: AuditEntry[] = []
  for (const line of text.split('\n')) {
    const s = line.trim()
    if (!s) continue
    try {
      const o = JSON.parse(s)
      if (o && typeof o === 'object' && typeof o.action === 'string') {
        if (!o.id) o.id = newId()
        if (!Number.isFinite(Number(o.ts))) o.ts = 0
        list.push(o as AuditEntry)
      }
    } catch { /* 坏行跳过 */ }
  }
  list.sort((a, b) => b.ts - a.ts)
  const n = Number(limit)
  const cap = Number.isFinite(n) && n > 0 ? Math.min(1000, Math.floor(n)) : 50
  return list.slice(0, cap)
}

/** 运行期单例（Electron 主进程） */
function userDataDir(): string {
  try {
    return require('electron').app.getPath('userData')
  } catch {
    return ''
  }
}

export function recordAudit(entry: Record<string, unknown>): AuditEntry | null {
  const dir = userDataDir()
  if (!dir) return null
  return appendAudit(dir, entry)
}

export function getAuditLog(limit = 50): AuditEntry[] {
  const dir = userDataDir()
  if (!dir) return []
  return readAudit(dir, limit)
}