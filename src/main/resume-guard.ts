/**
 * 睡眠唤醒后的代理自愈决策（纯函数，便于单测）。
 *
 * macOS 合盖休眠 / 切换 Wi-Fi 后常见三类问题：
 * 1. 内核进程还在，但控制器端口或出口连接已经半死；
 * 2. 新网络服务（如从有线切到无线）没被写入本应用的代理；
 * 3. 用户已经在菜单里手动断开，唤醒后不能擅自重新连接。
 */

export interface ResumeState {
  tunEnabled: boolean
  /** 健康守护是否在运行：用户主动断开时会被停止，不能把主动断开误判为崩溃 */
  guardRunning: boolean
  coreRunning: boolean
  coreReachable: boolean
  sysProxyMode: string
  sysProxyOn: boolean
  nodeCount: number
  ownProxyActive: boolean
  foreignProxy: boolean
}

export type ResumeCoreAction = 'none' | 'start' | 'restart'
export type ResumeProxyAction = 'none' | 'ensure-auto' | 'reapply' | 'skip-foreign' | 'skip-mode' | 'no-nodes'

export interface ResumePlan {
  core: ResumeCoreAction
  proxy: ResumeProxyAction
  reason: string
}

export function planResumeRecovery(state: ResumeState): ResumePlan {
  if (state.tunEnabled) return { core: 'none', proxy: 'none', reason: 'tun-managed' }
  if (!state.guardRunning) return { core: 'none', proxy: 'none', reason: 'user-disconnected' }
  if (state.coreRunning && !state.coreReachable) return { core: 'restart', proxy: 'none', reason: 'core-unresponsive' }
  if (!state.coreRunning) return { core: 'start', proxy: 'none', reason: 'core-stopped' }
  if (state.sysProxyMode !== 'auto') return { core: 'none', proxy: 'skip-mode', reason: 'manual-proxy-mode' }
  if (state.nodeCount <= 0) return { core: 'none', proxy: 'no-nodes', reason: 'no-nodes' }
  if (state.foreignProxy) return { core: 'none', proxy: 'skip-foreign', reason: 'foreign-proxy' }
  if (state.sysProxyOn && !state.ownProxyActive) return { core: 'none', proxy: 'reapply', reason: 'proxy-missing' }
  if (!state.sysProxyOn) return { core: 'none', proxy: 'ensure-auto', reason: 'proxy-off' }
  return { core: 'none', proxy: 'none', reason: 'healthy' }
}