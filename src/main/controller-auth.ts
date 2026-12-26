import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

/** 控制器密钥文件名（位于 userData 下，0600，每次缺失时重新生成 256-bit 随机值） */
export const CONTROLLER_SECRET_FILE = 'controller.secret'

/**
 * 读取或生成 mihomo 控制器密钥。
 * 控制器只监听 127.0.0.1，但仍必须带鉴权：否则本机任意进程/网页都能读连接记录、切节点或改配置。
 */
export function ensureControllerSecret(userDataDir: string): string {
  const file = path.join(userDataDir, CONTROLLER_SECRET_FILE)
  try {
    const cur = fs.readFileSync(file, 'utf-8').trim()
    if (/^[a-f0-9]{48,128}$/i.test(cur)) {
      try { fs.chmodSync(file, 0o600) } catch { /* 忽略不支持 chmod 的卷 */ }
      return cur
    }
  } catch { /* 不存在或损坏：重新生成 */ }
  const secret = crypto.randomBytes(32).toString('hex')
  fs.mkdirSync(userDataDir, { recursive: true })
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now()
  fs.writeFileSync(tmp, secret + '\n', { encoding: 'utf-8', mode: 0o600 })
  try { fs.chmodSync(tmp, 0o600) } catch { /* ignore */ }
  fs.renameSync(tmp, file)
  return secret
}

/** 构造发往本机控制器的鉴权请求头；空密钥时返回空对象（便于纯逻辑单测/旧内核降级） */
export function controllerAuthHeaders(secret: string | undefined | null): Record<string, string> {
  const s = String(secret || '').trim()
  return s ? { Authorization: 'Bearer ' + s } : {}
}