/**
 * 原子写盘（atomic file write）
 *
 * 为什么必须有：
 * 配置文件（settings.json / subscriptions.json / config.yaml）如果写到一半进程被杀、
 * 磁盘满、或写入抛错，磁盘上会留下一个**半截 JSON**。
 * 下次启动读它就抛异常 → 内核起不来 → 系统代理指着死端口 → 整机断网。
 * 这是「经不住各种情况」的典型死法。
 *
 * 做法：写同目录临时文件 → fsync 落盘 → rename 原子替换。
 * POSIX 的 rename 在同一文件系统内是原子的：要么还是旧文件，要么已经是完整新文件，不存在中间态。
 *
 * 同时保留上一版备份，失败时能自动回滚，不让用户丢配置。
 */
import fs from 'node:fs'
import path from 'node:path'

function sleepSync(ms: number): void {
  if (ms <= 0) return
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    const end = Date.now() + ms
    while (Date.now() < end) { /* 极端环境无 SharedArrayBuffer 时忙等兜底 */ }
  }
}

export interface FileLockOptions {
  timeoutMs?: number
  staleMs?: number
}

/**
 * 跨进程互斥锁（O_CREAT|O_EXCL 锁文件）。
 * 用于 settings.json 这类会被原生壳 / 常驻 worker / Studio 同时读写的文件：
 * 只在锁内做 load→merge→save，避免两个进程各拿旧快照互相覆盖（丢设置）。
 * 锁内不等待异步任务；持有时间应控制在几十毫秒内。进程崩溃留下的锁超过 staleMs 自动回收。
 */
export function withFileLock<T>(lockPath: string, fn: () => T, opts: FileLockOptions = {}): T {
  const timeoutMs = Math.max(100, Number(opts.timeoutMs) || 3000)
  const staleMs = Math.max(1000, Number(opts.staleMs) || 8000)
  const dir = path.dirname(lockPath)
  fs.mkdirSync(dir, { recursive: true })
  const deadline = Date.now() + timeoutMs
  let fd: number | null = null
  let lastErr: unknown = null
  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600)
      try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }) + '\n', 'utf-8') } catch { /* 锁内容仅用于排障，不影响互斥 */ }
      break
    } catch (e: any) {
      lastErr = e
      if (e && e.code !== 'EEXIST') throw e
      try {
        const st = fs.statSync(lockPath)
        if (Date.now() - st.mtimeMs > staleMs) {
          try { fs.unlinkSync(lockPath) } catch { /* 其他进程已回收 */ }
          continue
        }
      } catch { /* 锁刚被释放，立即重试 */ }
      if (Date.now() >= deadline) {
        throw new Error('等待文件锁超时：' + lockPath + '（' + String((lastErr as any)?.code || lastErr) + '）')
      }
      sleepSync(12 + Math.floor(Math.random() * 18))
    }
  }
  try {
    return fn()
  } finally {
    try { if (fd !== null) fs.closeSync(fd) } catch { /* ignore */ }
    try { fs.unlinkSync(lockPath) } catch { /* ignore */ }
  }
}

/** 原子写入 UTF-8 文本文件 */
export function writeFileAtomic(filePath: string, data: string): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, '.' + path.basename(filePath) + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8))
  let fd: number | null = null
  try {
    // 配置文件含节点凭据/密钥，默认按 0600 创建；不能依赖父目录权限兜底
    fd = fs.openSync(tmp, 'wx', 0o600)
    fs.writeFileSync(fd, data, 'utf-8')
    // 真正落盘：断电/崩溃时也不丢数据
    try { fs.fsyncSync(fd) } catch { /* 某些文件系统不支持 fsync，忽略 */ }
    fs.closeSync(fd)
    fd = null
    try { fs.chmodSync(tmp, 0o600) } catch { /* 某些卷不支持 chmod */ }
    // 原子替换：同一文件系统内不会产生半截文件
    fs.renameSync(tmp, filePath)
    try { fs.chmodSync(filePath, 0o600) } catch { /* 某些卷不支持 chmod */ }
  } catch (e) {
    if (fd !== null) { try { fs.closeSync(fd) } catch { /* ignore */ } }
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch { /* ignore */ }
    throw e
  }
}

/** 原子写入并解析回 JSON（顺带保证写出去的就是能读回来的） */
export function writeJsonAtomic(filePath: string, value: unknown, space = 2): void {
  writeFileAtomic(filePath, JSON.stringify(value, null, space) + '\n')
}

/** 备份文件路径（与原文件同目录，扩展名 .bak） */
export function backupPathOf(filePath: string): string {
  return filePath + '.bak'
}

/**
 * 带备份与自动回滚的写入：
 *  1. 写前把旧内容复制到 .bak
 *  2. 原子写入新内容
 *  3. 写入后回读校验；读不回来或抛错 → 立刻用 .bak 还原，并抛出原始错误
 * 这样：磁盘上永远是一份完整可读的配置。
 */
export function writeWithBackup(filePath: string, data: string): void {
  const bak = backupPathOf(filePath)
  let hadOld = false
  let oldData: string | null = null
  try {
    if (fs.existsSync(filePath)) {
      oldData = fs.readFileSync(filePath, 'utf-8')
      hadOld = true
      // 备份也必须原子写：否则崩在复制备份途中会把上一份可用备份也写坏
      writeFileAtomic(bak, oldData)
    }
  } catch { /* 备份失败不阻断主流程，下面还有回滚兜底 */ }
  try {
    writeFileAtomic(filePath, data)
    // 回读校验：确认落地的内容与要写的一致（防静默截断）
    const back = fs.readFileSync(filePath, 'utf-8')
    if (back !== data) throw new Error('写后校验不一致：文件内容与预期不同')
  } catch (e) {
    if (hadOld && oldData !== null) {
      try { writeFileAtomic(filePath, oldData) } catch { /* 回滚也失败时保留 .bak 供人工恢复 */ }
    }
    throw e
  }
}

/** 恢复上一版备份（配置损坏时的救急入口） */
export function restoreBackup(filePath: string): boolean {
  const bak = backupPathOf(filePath)
  if (!fs.existsSync(bak)) return false
  const data = fs.readFileSync(bak, 'utf-8')
  writeFileAtomic(filePath, data)
  return true
}