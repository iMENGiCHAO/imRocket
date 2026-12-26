/**
 * 启动分段计时（仅在 IMROCKET_STARTUP_TRACE=1 时输出，用于性能排查与回归对比）。
 * 使用 performance.now()：同一进程内主进程各模块共享同一时间原点，便于跨模块对齐。
 * 设置 IMROCKET_STARTUP_TRACE_FILE 时同步追加到文件（便于打包态/CI 在窗口出现前就开始收集）。
 */
import fs from 'node:fs'
export function traceStartup(label: string): void {
  if (process.env.IMROCKET_STARTUP_TRACE !== '1') return
  try {
    const line = '[startup] ' + label + ' ' + performance.now().toFixed(1) + 'ms'
    console.error(line)
    const file = process.env.IMROCKET_STARTUP_TRACE_FILE
    if (file) fs.appendFileSync(file, line + '\n', 'utf-8')
  } catch { /* ignore */ }
}
