/**
 * macOS 管理员授权：中文原生弹窗 + 统一调用入口。
 *
 * 为什么不用 `osascript ... with administrator privileges`：
 *   AppleScript 的授权窗口标题由系统固定显示 osascript，中文说明只能放在正文里。
 *   这里改为随应用分发的原生小助手 `resources/bin/iMrocket授权`，通过 Security.framework
 *   弹出系统原生授权窗口 —— 窗口标题里的应用名和提示正文都是中文，普通用户看不到英文
 *   命令或脚本引擎名称。
 *
 * 安全边界：
 *  - 密码只由用户在系统原生窗口里输入，本程序与助手都不读取、不保存、不打印凭据；
 *  - 提示文案必须是中文说明（除官方品牌名 iMrocket 外不含英文字母/数字），所有提权调用统一走本模块；
 *  - 助手通过一次性结果文件回传退出码，不建立长驻管道，避免 launchd 托管的 TUN
 *    内核继承管道让主进程一直等待。
 */
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export const ADMIN_HELPER_NAME = 'iMrocket授权'

export const ADMIN_PROMPTS = {
  /** 开启 TUN（虚拟网卡全局接管）——一句话说明，避免系统授权框被长文案撑大 */
  tun: 'iMrocket需要管理员权限开启虚拟网卡模式，请输入登录密码。',
  /** 清理遗留的提权内核 / 停止提权后台 */
  cleanup: 'iMrocket需要管理员权限清理残留的网络进程，请输入登录密码。',
  /** 更新安装 / 替换内核 */
  install: 'iMrocket需要管理员权限安装更新，请输入登录密码。',
  /** 首次安装持久化特权助手：一次授权，之后 TUN 开启/关闭与断网保护不再弹窗 */
  helper: 'iMrocket需要管理员权限安装持久化辅助组件，以后开启虚拟网卡无需再次输入密码。请输入登录密码。',
  /** 卸载持久化助手并清理 LaunchDaemon/pf anchor */
  helperUninstall: 'iMrocket需要管理员权限卸载持久化辅助组件并清理网络规则，请输入登录密码。'
} as const

/** 按优先级查找打包态 / 开发态的原生授权助手 */
export function resolveAdminHelper(explicitPath?: string): string {
  const candidates: string[] = []
  if (explicitPath) candidates.push(explicitPath)
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'bin', ADMIN_HELPER_NAME))
  candidates.push(path.join(process.cwd(), 'resources', 'bin', ADMIN_HELPER_NAME))
  try {
    // 开发态编译产物位于 out/main，向上两级即项目根目录
    candidates.push(path.resolve(__dirname, '../../resources/bin', ADMIN_HELPER_NAME))
  } catch { /* 某些打包上下文没有 __dirname，忽略 */ }
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p } catch { /* 忽略无权限路径 */ }
  }
  throw new Error('管理员授权组件缺失（' + ADMIN_HELPER_NAME + '），请重新安装应用')
}

/** 参数校验：提示必须是中文说明，仅允许包含官方品牌名 iMrocket，禁止其他英文/数字与命令片段 */
export function adminAuthArgs(command: string, prompt: string): [string, string] {
  const cmd = String(command || '')
  const tip = String(prompt || '')
  if (!cmd.trim()) throw new Error('管理员授权命令为空')
  const withoutBrand = tip.replace(/iMrocket/gi, '')
  if (!tip.trim() || !/[\u4e00-\u9fff]/.test(tip) || /[A-Za-z0-9]/.test(withoutBrand)) {
    throw new Error('管理员授权提示必须为中文说明（仅允许品牌名 iMrocket）')
  }
  return [tip, cmd]
}

/**
 * 把授权助手返回的原始错误翻译成用户看得懂的中文原因。
 * 保留原始信息：未知错误一律带上原文，不吞原因。
 */
export function describeAdminAuthError(raw: unknown): string {
  const s = String(raw ?? '').trim()
  if (!s) return '未知的管理员授权错误'
  const lower = s.toLowerCase()
  if (lower.includes('user canceled') || s.includes('(-128)') || lower.includes('-128')) {
    return '已取消管理员授权（未输入 Mac 密码）'
  }
  if (lower.includes('not allowed to do a shell script') || lower.includes('not authorized') || lower.includes('not permitted')) {
    return '系统未允许本应用执行提权操作。请到「系统设置 → 隐私与安全性」中允许iMrocket后再试。'
  }
  if (lower.includes('user timeout') || lower.includes('timed out') || lower.includes('timeout')) {
    return '等待管理员授权超时（120 秒内未响应），请重试'
  }
  if (lower.includes('authorization failed') || lower.includes('privileged execution failed')) {
    return '系统未授予管理员权限，请确认当前账户是管理员后重试'
  }
  const exitMatch = s.match(/privileged command failed \(exit code (\d+)\)/i)
  if (exitMatch) return '管理员命令执行失败（退出码 ' + exitMatch[1] + '）'
  if (lower.includes('authorization') || lower.includes('privilege')) {
    return '管理员授权失败：' + s
  }
  return '管理员授权失败：' + s
}

export interface AdminRunOptions {
  /** 单次调用最长等待时间，默认 120 秒（与系统授权窗口超时一致） */
  timeout?: number
  /** 便于测试注入助手路径；生产环境不需要传 */
  helperPath?: string
}

function normalizeExecError(err: any, stderr: unknown): Error {
  if (err && (err.killed === true || err.code === 'ETIMEDOUT')) return new Error('User timeout')
  const detail = String(stderr || '').trim()
  if (detail) return new Error(detail)
  return new Error(String((err && err.message) || err || '管理员授权失败'))
}

/** 异步请求管理员授权并执行 shell 命令（返回助手输出；失败抛原始可翻译信息） */
export function runAdminCommand(command: string, prompt: string, opts?: AdminRunOptions): Promise<string> {
  let helper = ''
  let args: [string, string]
  try {
    helper = resolveAdminHelper(opts?.helperPath)
    args = adminAuthArgs(command, prompt)
  } catch (e: any) {
    return Promise.reject(e)
  }
  return new Promise((resolve, reject) => {
    execFile(helper, args, { timeout: opts?.timeout ?? 120000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(normalizeExecError(err, stderr))
      else resolve(String(stdout || '').trim())
    })
  })
}

/** 同步版本：供更新安装、内核替换等同步 API 使用 */
export function runAdminCommandSync(command: string, prompt: string, opts?: AdminRunOptions): string {
  const helper = resolveAdminHelper(opts?.helperPath)
  const args = adminAuthArgs(command, prompt)
  try {
    return String(execFileSync(helper, args, { encoding: 'utf-8', timeout: opts?.timeout ?? 120000, maxBuffer: 4 * 1024 * 1024 }) || '').trim()
  } catch (e: any) {
    throw normalizeExecError(e, e && e.stderr)
  }
}
