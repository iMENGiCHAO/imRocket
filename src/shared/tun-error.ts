/** 把 TUN 启动失败的原始信息压成一句用户能照着做的中文提示；详细日志只留在日志/诊断包里。 */
export function conciseTunError(raw: unknown): string {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return 'TUN 模式开启失败，请稍后重试（详情见日志）'
  if (/取消|-128|canceled|cancelled/i.test(text)) return '已取消管理员授权，未开启 TUN 模式'
  if (/sing-box[^。]{0,40}不支持\s*TUN/i.test(text)) return 'sing-box 内核第一版暂不支持 TUN 模式，请切回 mihomo 内核'
  if (/还没有可用节点|没有可用节点/.test(text)) return '还没有可用节点，请先添加订阅或节点再开启 TUN 模式'
  if (/wintun\.dll/i.test(text)) return '缺少 Windows TUN 虚拟网卡组件（wintun.dll），请重新安装应用后重试'
  if (/配置校验失败/.test(text)) return '配置校验失败，请检查配置后重试（详情见日志）'
  if (/operation not permitted|not permitted|未允许|系统不允许|权限不足|没有权限/i.test(text)) {
    return '系统不允许创建虚拟网卡，请检查「系统设置 → 隐私与安全性」后重试'
  }
  if (/系统网络已被接管|检测到其他代理|检测到其他\s*VPN|TUN\/VPN/i.test(text)) {
    return '检测到其他 VPN 或代理正在接管网络，请先关闭后再试'
  }
  if (/无法确认系统网络/.test(text)) return '无法确认系统网络状态，请检查网络连接后重试'
  if (/代理端口未按预期监听|端口被占用|address already in use/i.test(text)) {
    return '代理端口未按预期监听或被占用，请检查端口设置后重试'
  }
  if (/超时|timeout/i.test(text)) return 'TUN 启动超时，未真正生效，请重试（详情见日志）'
  if (/TUN 未真正启用|tun\.enable=false|未真正启用|未真正生效|TUN 未生效/.test(text)) return 'TUN 未真正启用，请重试（详情见日志）'
  if (/内核未以管理员权限运行|不是\s*root|uid=\d+/.test(text)) {
    return '内核未以管理员权限运行，请重试并在系统弹窗中允许管理员授权'
  }
  if (/内核进程已退出|内核启动失败/.test(text)) return 'TUN 内核启动失败，请重试（详情见日志）'
  return 'TUN 模式开启失败，请稍后重试（详情见日志）'
}
