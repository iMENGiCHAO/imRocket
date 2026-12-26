/**
 * 配置快照：把 settings/config/profiles/subscriptions 复制成一个时间点，支持文本 Diff 与一键回滚。
 * 纯 Diff 逻辑与文件存储分离，便于单测；回滚前自动留一份当前快照，避免二次误操作。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const SNAPSHOT_FILES = ['settings.json', 'config.yaml', 'config.json', 'profiles.json', 'subscriptions.json'] as const
export const SNAPSHOT_MAX = 30

export interface SnapshotFile {
  name: string
  bytes: number
  sha256: string
  text: string
}

export interface SnapshotMeta {
  id: string
  label: string
  reason: string
  createdAt: number
  files: Array<{ name: string; bytes: number; sha256: string }>
  totalBytes: number
}

export interface SnapshotDiffLine {
  type: 'add' | 'del' | 'same'
  text: string
  oldLine?: number
  newLine?: number
}

export interface SnapshotFileDiff {
  name: string
  changed: boolean
  added: number
  removed: number
  lines: SnapshotDiffLine[]
  truncated?: boolean
}

export interface SnapshotDiff {
  from: string
  to: string
  changedFiles: string[]
  added: number
  removed: number
  files: SnapshotFileDiff[]
}

const MAX_DIFF_LINES = 1200

function sha256(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

/** 行级 LCS diff：先裁掉公共前后缀，再对中间段做 LCS（超过 2500 行时退化为前后缀+整段替换，防 O(n^2) 卡界面） */
export function diffText(before: string, after: string): { lines: SnapshotDiffLine[]; added: number; removed: number; truncated: boolean } {
  const a = String(before ?? '').replace(/\r\n?/g, '\n').split('\n')
  const b = String(after ?? '').replace(/\r\n?/g, '\n').split('\n')
  // 去掉末尾空行造成的假差异（保留内容本身）
  if (a.length && a[a.length - 1] === '') a.pop()
  if (b.length && b[b.length - 1] === '') b.pop()
  let pre = 0
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++
  let suf = 0
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++
  const am = a.slice(pre, a.length - suf)
  const bm = b.slice(pre, b.length - suf)
  const out: SnapshotDiffLine[] = []
  for (let i = 0; i < pre; i++) out.push({ type: 'same', text: a[i], oldLine: i + 1, newLine: i + 1 })
  let added = 0, removed = 0
  if (am.length * bm.length > 2500 * 2500) {
    for (let i = 0; i < am.length; i++) { out.push({ type: 'del', text: am[i], oldLine: pre + i + 1 }); removed++ }
    for (let j = 0; j < bm.length; j++) { out.push({ type: 'add', text: bm[j], newLine: pre + j + 1 }); added++ }
  } else {
    const n = am.length, m = bm.length
    // 滚动数组 LCS 长度，再回溯方向；n*m 最大约 6.25M，用 Int32Array 控制在百 MB 内
    const dp: Int32Array[] = new Array(n + 1)
    for (let i = 0; i <= n; i++) dp[i] = new Int32Array(m + 1)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = am[i] === bm[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
      }
    }
    let i = 0, j = 0
    while (i < n && j < m) {
      if (am[i] === bm[j]) { out.push({ type: 'same', text: am[i], oldLine: pre + i + 1, newLine: pre + j + 1 }); i++; j++ }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'del', text: am[i], oldLine: pre + i + 1 }); removed++; i++ }
      else { out.push({ type: 'add', text: bm[j], newLine: pre + j + 1 }); added++; j++ }
    }
    while (i < n) { out.push({ type: 'del', text: am[i], oldLine: pre + i + 1 }); removed++; i++ }
    while (j < m) { out.push({ type: 'add', text: bm[j], newLine: pre + j + 1 }); added++; j++ }
  }
  for (let k = 0; k < suf; k++) {
    out.push({ type: 'same', text: a[a.length - suf + k], oldLine: a.length - suf + k + 1, newLine: b.length - suf + k + 1 })
  }
  const truncated = out.length > MAX_DIFF_LINES
  return { lines: (truncated ? out.slice(0, MAX_DIFF_LINES) : out), added, removed, truncated }
}

/** 把完整文本 diff 折叠成「只显示变更行 + 少量上下文」，便于手机宽度内阅读 */
export function compactDiffLines(lines: SnapshotDiffLine[], context = 2): SnapshotDiffLine[] {
  const keep: boolean[] = new Array(lines.length).fill(false)
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].type !== 'same') {
      for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true
    }
  }
  const out: SnapshotDiffLine[] = []
  let skipped = 0
  for (let i = 0; i < lines.length; i++) {
    if (keep[i]) {
      if (skipped > 0) { out.push({ type: 'same', text: '… 省略 ' + skipped + ' 行未变化内容' }); skipped = 0 }
      out.push(lines[i])
    } else skipped++
  }
  if (skipped > 0) out.push({ type: 'same', text: '… 省略 ' + skipped + ' 行未变化内容' })
  return out
}

export function diffSnapshotFiles(prev: Record<string, string>, next: Record<string, string>): SnapshotFileDiff[] {
  const names = Array.from(new Set([...Object.keys(prev || {}), ...Object.keys(next || {})])).sort()
  return names.map((name) => {
    const a = String(prev?.[name] ?? '')
    const b = String(next?.[name] ?? '')
    const d = diffText(a, b)
    return { name, changed: a !== b, added: d.added, removed: d.removed, lines: compactDiffLines(d.lines, 2), truncated: d.truncated }
  })
}

export class SnapshotStore {
  private readonly root: string
  private readonly sourceDir: string
  private readonly max: number

  constructor(userDataDir: string, sourceDir = userDataDir, max = SNAPSHOT_MAX) {
    this.sourceDir = sourceDir
    this.root = path.join(userDataDir, 'config-snapshots')
    this.max = Math.max(3, Number(max) || SNAPSHOT_MAX)
  }

  private idNow(): string {
    const d = new Date()
    const p = (n: number, l = 2) => String(n).padStart(l, '0')
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '-' + Math.random().toString(36).slice(2, 6)
  }

  private readMeta(dir: string): SnapshotMeta | null {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf-8'))
      if (!m || !m.id || !Array.isArray(m.files)) return null
      return m
    } catch { return null }
  }

  list(): SnapshotMeta[] {
    const out: SnapshotMeta[] = []
    try {
      if (!fs.existsSync(this.root)) return out
      for (const ent of fs.readdirSync(this.root, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue
        const m = this.readMeta(path.join(this.root, ent.name))
        if (m) out.push(m)
      }
    } catch { /* ignore */ }
    return out.sort((a, b) => b.createdAt - a.createdAt)
  }

  capture(label = '', reason = 'manual'): SnapshotMeta {
    fs.mkdirSync(this.root, { recursive: true })
    let id = this.idNow()
    while (fs.existsSync(path.join(this.root, id))) id = this.idNow()
    const dir = path.join(this.root, id)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const files: SnapshotMeta['files'] = []
    for (const name of SNAPSHOT_FILES) {
      const src = path.join(this.sourceDir, name)
      try {
        if (!fs.existsSync(src) || !fs.statSync(src).isFile()) continue
        const buf = fs.readFileSync(src)
        fs.writeFileSync(path.join(dir, name), buf, { mode: 0o600 })
        files.push({ name, bytes: buf.length, sha256: sha256(buf) })
      } catch { /* 单个文件读失败跳过，不丢其它文件 */ }
    }
    const meta: SnapshotMeta = {
      id, label: String(label || '').trim().slice(0, 80) || ('快照 ' + new Date().toLocaleString('zh-CN')),
      reason: String(reason || 'manual').slice(0, 40),
      createdAt: Date.now(), files, totalBytes: files.reduce((n, f) => n + f.bytes, 0)
    }
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2), { mode: 0o600 })
    this.prune()
    return meta
  }

  prune(): void {
    const all = this.list()
    for (const old of all.slice(this.max)) {
      try { fs.rmSync(path.join(this.root, old.id), { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }

  readFiles(id: string): Record<string, string> {
    const dir = path.join(this.root, String(id || '').replace(/[^A-Za-z0-9-]/g, ''))
    const out: Record<string, string> = {}
    for (const name of SNAPSHOT_FILES) {
      try {
        const p = path.join(dir, name)
        if (fs.existsSync(p)) out[name] = fs.readFileSync(p, 'utf-8')
      } catch { /* ignore */ }
    }
    return out
  }

  /** 当前磁盘内容（按快照同一组文件） */
  currentFiles(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const name of SNAPSHOT_FILES) {
      try {
        const p = path.join(this.sourceDir, name)
        if (fs.existsSync(p)) out[name] = fs.readFileSync(p, 'utf-8')
      } catch { /* ignore */ }
    }
    return out
  }

  diff(fromId: string, toId: string): SnapshotDiff {
    const prev = this.readFiles(fromId)
    const next = toId === 'current' ? this.currentFiles() : this.readFiles(toId)
    const files = diffSnapshotFiles(prev, next)
    const changedFiles = files.filter(f => f.changed).map(f => f.name)
    return {
      from: fromId, to: toId, changedFiles,
      added: files.reduce((n, f) => n + f.added, 0),
      removed: files.reduce((n, f) => n + f.removed, 0),
      files
    }
  }

  /** 回滚：先自动保存当前状态，再逐文件写回；返回当前备份快照 id */
  rollback(id: string): { ok: boolean; restored: string[]; backupId: string; message: string } {
    const files = this.readFiles(id)
    const names = Object.keys(files)
    if (!names.length) return { ok: false, restored: [], backupId: '', message: '快照不存在或为空' }
    const backup = this.capture('回滚前自动快照', 'before-rollback')
    const restored: string[] = []
    for (const name of names) {
      try {
        if (!(SNAPSHOT_FILES as readonly string[]).includes(name)) continue
        const dest = path.join(this.sourceDir, name)
        const tmp = dest + '.tmp-snap-' + process.pid
        fs.writeFileSync(tmp, files[name], { encoding: 'utf-8', mode: 0o600 })
        fs.renameSync(tmp, dest)
        restored.push(name)
      } catch { /* 单个失败继续，最后汇总 */ }
    }
    return { ok: restored.length > 0, restored, backupId: backup.id, message: restored.length ? '已回滚 ' + restored.length + ' 个文件' : '回滚失败：没有可写文件' }
  }

  remove(id: string): boolean {
    const safe = String(id || '').replace(/[^A-Za-z0-9-]/g, '')
    if (!safe) return false
    try { fs.rmSync(path.join(this.root, safe), { recursive: true, force: true }); return true } catch { return false }
  }
}
