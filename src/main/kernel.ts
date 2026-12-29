/**
 * 内核种类与命令行形态（纯函数，不依赖 Electron，便于单测）。
 *
 * v0.9.0 加入第二内核 sing-box：
 *  - mihomo：`mihomo -d <home> -f <config.yaml>`，校验 `mihomo -t -d <home> -f <config.yaml>`
 *  - sing-box：`sing-box -D <home> -c <config.json> run`，校验 `sing-box -D <home> -c <config.json> check`
 */

export type KernelKind = 'mihomo' | 'singbox'

/** 任意输入归一化为合法内核：只有明确的 singbox 变体才走 sing-box，其余一律 mihomo（默认内核） */
export function normalizeKernel(v: unknown): KernelKind {
  const s = String(v ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '')
  return s === 'singbox' ? 'singbox' : 'mihomo'
}

/** 按当前 CPU 架构选择随包二进制文件名（与 resources/bin 内的命名一致） */
export function kernelBinaryNames(kernel: KernelKind, arch: string, platform: string = process.platform): string[] {
  const a = arch === 'arm64' ? 'arm64' : 'x64'
  const base = kernel === 'singbox' ? 'sing-box' : 'mihomo'
  // Windows 只识别 .exe；macOS / Linux 共用 <base>-<arch> 命名（每个平台独立打包）
  const ext = platform === 'win32' ? '.exe' : ''
  return [base + '-' + a + ext, base + ext]
}

export function kernelConfigFileName(kernel: KernelKind): string {
  return kernel === 'singbox' ? 'config.json' : 'config.yaml'
}

/** 启动参数（不含二进制路径） */
export function kernelRunArgs(kernel: KernelKind, home: string, config: string): string[] {
  return kernel === 'singbox'
    ? ['-D', home, '-c', config, 'run']
    : ['-d', home, '-f', config]
}

/** 配置预校验参数（mihomo -t 兼容校验 / sing-box check） */
export function kernelCheckArgs(kernel: KernelKind, home: string, config: string): string[] {
  return kernel === 'singbox'
    ? ['check', '-D', home, '-c', config]
    : ['-t', '-d', home, '-f', config]
}

/** mihomo 进程命令行识别（-d 数据目录；兼容 macOS/Linux 与 Windows 路径分隔符及 .exe） */
export function isMihomoCoreCommand(cmd: string): boolean {
  return /(^|[\s"\\/])mihomo(?:-[A-Za-z0-9_]+)?(?:\.exe)?["']?\s+.*-d\s/i.test(cmd || '')
}

/** sing-box 进程命令行识别（-D 数据目录 + run 子命令） */
export function isSingboxCoreCommand(cmd: string): boolean {
  return /(^|[\s"\\/])sing-box(?:-[A-Za-z0-9_]+)?(?:\.exe)?["']?\s+.*-D\s/i.test(cmd || '') && /\srun(\s|$)/i.test(cmd || '')
}

/** 命令行是否属于本项目遗留内核（含 -d/-D 指向的数据目录） */
export function isOwnedCoreCommand(cmd: string, homes: string[]): boolean {
  const c = String(cmd || '')
  const list = Array.isArray(homes) ? homes : []
  if (isMihomoCoreCommand(c)) {
    return list.some((h) => c.includes('-d ' + h) || c.includes('-d "' + h) || c.includes("-d '" + h))
  }
  if (isSingboxCoreCommand(c)) {
    return list.some((h) => c.includes('-D ' + h) || c.includes('-D "' + h) || c.includes("-D '" + h))
  }
  return false
}