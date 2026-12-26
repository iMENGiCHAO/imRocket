/**
 * 生命周期守护（纯函数模块，不依赖 Electron，便于单测与隔离验证）。
 *
 * 背景：macOS 上主程序被强杀（SIGKILL / 崩溃 / 断电重启前）时，Node/Electron 不会执行 before-quit：
 *  - 普通模式 mihomo 子进程会成为孤儿继续占用混合端口与内存；
 *  - 系统代理可能仍指向 127.0.0.1:混合端口，若内核随后退出，浏览器就会断网。
 * 这里启动一个极轻量的 `/bin/sh` 守护进程（不依赖 Node/Electron），只做两件事：
 *  1) 主程序 PID 消失且不是正常停止 → 回收本次启动的 mihomo 内核；
 *  2) 若存在系统代理基线快照 → 按与 restoreServices 相同的安全规则还原系统代理。
 * 正常退出时主进程会先还原代理、停止内核并显式杀掉守护进程；快照清空后守护也会自行退出，不留后台。
 */

export interface GuardProtoState {
  enabled: boolean
  server: string
  port: number
}

export interface GuardServiceState {
  service: string
  http: GuardProtoState
  https: GuardProtoState
  socks: GuardProtoState
}

/** 把系统代理快照编码为守护脚本可解析的 TSV（用 0x1f 单元分隔符，服务名/服务器地址保留空格但清洗分隔符与换行） */
export function serializeGuardSnapshot(snap: GuardServiceState[]): string {
  const SEP = '\u001f'
  const clean = (s: unknown) => String(s || '').replace(/[\u001f\t\r\n]+/g, ' ')
  const lines: string[] = []
  for (const svc of snap || []) {
    if (!svc || !svc.service) continue
    for (const k of ['http', 'https', 'socks'] as const) {
      const p = svc[k] || { enabled: false, server: '', port: 0 }
      lines.push([clean(svc.service), k, p.enabled ? '1' : '0', clean(p.server), String(Number(p.port) || 0)].join(SEP))
    }
  }
  return lines.join('\n') + '\n'
}

/**
 * 守护脚本参数：APP_PID CORE_PID SNAP_JSON SNAP_TSV STOP_FILE OUR_PORT
 * 环境变量（仅测试注入，生产使用系统默认）：
 *  IMROCKET_NETWORKSETUP / IMROCKET_GUARD_INTERVAL
 */
export function guardScript(): string {
  return [
    'APP="$1"; CORE="$2"; SNAP_JSON="$3"; SNAP_TSV="$4"; STOP="$5"; OUR_PORT="$6"',
    'NS="${IMROCKET_NETWORKSETUP:-/usr/sbin/networksetup}"; INTERVAL="${IMROCKET_GUARD_INTERVAL:-1}"',
    'while kill -0 "$APP" 2>/dev/null; do',
    '  [ -e "$STOP" ] && exit 0',
    '  sleep "$INTERVAL" 2>/dev/null || sleep 1',
    'done',
    '[ -e "$STOP" ] && exit 0',
    '# 主进程异常消失：先回收普通内核（TUN 内核由提权包装器自行清理）',
    'if [ -n "$CORE" ] && kill -0 "$CORE" 2>/dev/null; then',
    '  kill -TERM "$CORE" 2>/dev/null || true',
    '  i=0; while kill -0 "$CORE" 2>/dev/null && [ "$i" -lt 8 ]; do sleep 0.1; i=$((i+1)); done',
    '  kill -0 "$CORE" 2>/dev/null && kill -KILL "$CORE" 2>/dev/null || true',
    'fi',
    'if [ -f "$SNAP_TSV" ]; then',
    '  failed=0; SEP="$(printf \'\\037\')"',
    '  while IFS="$SEP" read -r svc proto enabled server port; do',
    '    [ -z "$proto" ] && continue',
    '    case "$proto" in',
    '      http) get="-getwebproxy"; set="-setwebproxy"; off="-setwebproxystate" ;;',
    '      https) get="-getsecurewebproxy"; set="-setsecurewebproxy"; off="-setsecurewebproxystate" ;;',
    '      socks) get="-getsocksfirewallproxy"; set="-setsocksfirewallproxy"; off="-setsocksfirewallproxystate" ;;',
    '      *) continue ;;',
    '    esac',
    '    out=$("$NS" "$get" "$svc" 2>/dev/null) || continue',
    '    cur_enabled=0; cur_server=""; cur_port=0',
    '    while IFS= read -r line; do',
    '      case "$line" in',
    '        Enabled:*Yes*) cur_enabled=1 ;;',
    '        Server:*) cur_server=${line#Server:} ;;',
    '        Port:*) cur_port=${line#Port:} ;;',
    '      esac',
    '    done <<EOF',
    '$out',
    'EOF',
    '    while [ "${cur_server# }" != "$cur_server" ]; do cur_server=${cur_server# }; done',
    '    while [ "${cur_server% }" != "$cur_server" ]; do cur_server=${cur_server% }; done',
    '    cur_server=${cur_server%$(printf \'\\r\')}',
    '    while [ "${cur_port# }" != "$cur_port" ]; do cur_port=${cur_port# }; done',
    '    while [ "${cur_port% }" != "$cur_port" ]; do cur_port=${cur_port% }; done',
    '    case "$cur_port" in \'\'|*[!0-9]*) cur_port=0 ;; esac',
    '    # 其他程序当前启用的代理不覆盖（与 restoreServices 安全约束一致）',
    '    if [ "$cur_enabled" = "1" ]; then',
    '      if [ "$cur_port" = "$OUR_PORT" ]; then',
    '        case "$cur_server" in 127.0.0.1|localhost|::1|"[::1]") ;; *) continue ;; esac',
    '      else',
    '        continue',
    '      fi',
    '    fi',
    '    if [ "$enabled" = "1" ] && [ "$port" != "0" ]; then',
    '      "$NS" "$set" "$svc" "${server:-127.0.0.1}" "$port" >/dev/null 2>&1 || failed=1',
    '    else',
    '      "$NS" "$set" "$svc" "$server" "$port" >/dev/null 2>&1 || failed=1',
    '      "$NS" "$off" "$svc" off >/dev/null 2>&1 || failed=1',
    '    fi',
    '  done < "$SNAP_TSV"',
    '  # 全部还原成功才清理快照；失败则保留给下次启动对账继续重试',
    '  if [ "$failed" = "0" ]; then rm -f "$SNAP_TSV" "$SNAP_JSON" 2>/dev/null; fi',
    'fi',
    'exit 0'
  ].join('\n')
}