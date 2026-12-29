/**
 * AI 智能体（本地 MCP）接入元数据与探测：
 * - 给设置页 / AI 智能体 Hub 生成 MCP 客户端配置、CLI 命令与能力清单
 * - 仅暴露本机 Unix Socket 控制通道，不包含订阅链接、节点密码等敏感数据
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'

export interface AgentText {
  zh: string
  en: string
}

export interface AgentToolMeta {
  name: string
  title: AgentText
  description: AgentText
  category: 'read' | 'control'
  icon: string
}

export interface AgentPromptMeta {
  id: string
  title: AgentText
  text: AgentText
  icon: string
}

export interface AgentClientMeta {
  id: string
  name: string
  configPathHint: string
  note: AgentText
}

export interface AgentResourceMeta {
  uri: string
  name: AgentText
  description: AgentText
}

export const AGENT_TOOL_CATALOG: AgentToolMeta[] = [
  {
    name: 'imrocket_status', category: 'read', icon: 'activity',
    title: { zh: '读取运行状态', en: 'Read runtime status' },
    description: { zh: '连接状态、内核、分流模式、当前节点、系统代理 / TUN 与出口 IP。', en: 'Connection state, kernel, routing mode, current node, system proxy / TUN and exit IP.' }
  },
  {
    name: 'imrocket_list_nodes', category: 'read', icon: 'nodes',
    title: { zh: '列出节点', en: 'List nodes' },
    description: { zh: '返回 PROXY 策略组的全部节点名称与当前选择。', en: 'Returns all node names in the PROXY group and the current selection.' }
  },
  {
    name: 'imrocket_diagnose', category: 'read', icon: 'shield',
    title: { zh: '网络诊断', en: 'Diagnose network' },
    description: { zh: '组合状态与节点，给出可直接执行的健康检查与修复建议。', en: 'Combines status and nodes into actionable health checks and fixes.' }
  },
  {
    name: 'imrocket_test_delay', category: 'read', icon: 'gauge',
    title: { zh: '测试节点延迟', en: 'Test node latency' },
    description: { zh: '实测指定节点或当前节点的真实延迟（毫秒），超时返回明确错误。', en: 'Measures real latency (ms) of a given or current node, with explicit timeout errors.' }
  },
  {
    name: 'imrocket_connect', category: 'control', icon: 'power',
    title: { zh: '开启连接', en: 'Connect' },
    description: { zh: '按当前设置启动内核并接管系统代理或 TUN。', en: 'Starts the kernel and takes over system proxy or TUN with current settings.' }
  },
  {
    name: 'imrocket_disconnect', category: 'control', icon: 'power',
    title: { zh: '断开连接', en: 'Disconnect' },
    description: { zh: '停止内核并还原系统代理。', en: 'Stops the kernel and restores the system proxy.' }
  },
  {
    name: 'imrocket_set_mode', category: 'control', icon: 'swap',
    title: { zh: '切换分流模式', en: 'Set routing mode' },
    description: { zh: '在 rule（规则分流）、global（全局代理）、direct（直连）之间切换。', en: 'Switch between rule, global and direct routing modes.' }
  },
  {
    name: 'imrocket_select_node', category: 'control', icon: 'target',
    title: { zh: '选择节点', en: 'Select node' },
    description: { zh: '按名称切换 PROXY 策略组的当前节点（需内核运行）。', en: 'Select a node by name in the PROXY group (kernel must be running).' }
  },
  {
    name: 'imrocket_pick_fastest', category: 'control', icon: 'bolt',
    title: { zh: '自动选最快节点', en: 'Pick fastest node' },
    description: { zh: '实测 PROXY 组全部节点延迟并自动切到最低延迟节点，返回节点名与毫秒数。', en: 'Tests all PROXY nodes and switches to the lowest-latency one, returning its name and ms.' }
  },
  {
    name: 'imrocket_show_window', category: 'control', icon: 'tv',
    title: { zh: '唤起主窗口', en: 'Show main window' },
    description: { zh: '把 iMrocket 主窗口带到前台。', en: 'Bring the iMrocket main window to the foreground.' }
  },
  {
    name: 'imrocket_node_health', category: 'read', icon: 'activity',
    title: { zh: '节点健康巡检', en: 'Node health scan' },
    description: { zh: '实测全部节点，返回可用/超时数量、当前节点延迟与最快节点前几名（只读，不切换）。', en: 'Tests all nodes and returns alive/timeout counts, current node latency and the fastest candidates without switching.' }
  },
  {
    name: 'imrocket_autoheal', category: 'control', icon: 'shield',
    title: { zh: '一键自愈', en: 'Auto-heal connection' },
    description: { zh: '按诊断自动执行修复（启动内核 / 接管网络 / 切换最快节点 / 无可用节点时还原直连），返回每一步动作和最终验证结果。', en: 'Repairs automatically (start core, capture traffic, switch to fastest node, or restore direct when all nodes are dead) and returns every step plus final verification.' }
  },
  {
    name: 'imrocket_flow_query', category: 'read', icon: 'clock',
    title: { zh: '查询流量账本', en: 'Query flow ledger' },
    description: { zh: '按时间段 / 域名 / 规则 / 节点 / 进程查询历史连接账本，可按域名、规则、订阅、节点、进程聚合看上下行与占比（只读）。', en: 'Query the historical connection ledger by time range, host, rule, node or process, optionally grouped by domain, rule, subscription, node or process with byte totals and shares (read-only).' }
  },
  {
    name: 'imrocket_rule_attribution', category: 'read', icon: 'rules',
    title: { zh: '规则流量归因', en: 'Rule traffic attribution' },
    description: { zh: '把流量账本归因到每条分流规则：命中次数、流量、最近命中、内核 hitCount，并给出 0 命中可删 / 顺序可疑 / 可合并建议（只读）。', en: 'Attributes ledger traffic to every rule (hits, bytes, last hit, kernel hitCount) and suggests zero-hit deletions, suspicious ordering and merge candidates (read-only).' }
  },
  {
    name: 'imrocket_audit_log', category: 'read', icon: 'shield',
    title: { zh: '查看写操作审计', en: 'Read write audit log' },
    description: { zh: '读取规则清理、快照回滚等写操作留下的本地审计记录（含快照 id，可回滚）。', en: 'Reads local audit records for write operations such as rule cleanup and snapshot rollback, including rollback snapshot ids.' }
  },
  {
    name: 'imrocket_free_sources', category: 'read', icon: 'nodes',
    title: { zh: '查看免费节点源', en: 'List free-node sources' },
    description: { zh: '列出免费节点池的采集源、启用状态、延迟阈值与上次采集结果（只读）。', en: 'Lists free-pool collection sources, enabled state, delay threshold and last results (read-only).' }
  },
  {
    name: 'imrocket_free_source_test', category: 'read', icon: 'gauge',
    title: { zh: '测试免费节点源', en: 'Test free-node source' },
    description: { zh: '真实抓取并解析候选源，返回可解析节点数与耗时，不修改设置。', en: 'Fetches and parses a candidate source, returning proxy count and latency without changing settings.' }
  },
  {
    name: 'imrocket_free_sources_import', category: 'control', icon: 'nodes',
    title: { zh: '导入免费节点源', en: 'Import free-node sources' },
    description: { zh: '把智能体搜集并初筛通过的源合并进免费池采集列表，自动校验公网地址、去重并限制 40 条。', en: 'Merges agent-vetted sources into the free-pool list with URL validation, dedupe and a 40-source cap.' }
  },
  {
    name: 'imrocket_free_pool_collect', category: 'control', icon: 'bolt',
    title: { zh: '采集免费节点池', en: 'Collect free-node pool' },
    description: { zh: '抓取已启用源、去重测活并更新「免费节点池」订阅，完成后热重载。', en: 'Fetches enabled sources, dedupes, probes and refreshes the free-pool subscription, then hot-reloads.' }
  }
]

export const AGENT_RESOURCE_CATALOG: AgentResourceMeta[] = [
  {
    uri: 'imrocket://status',
    name: { zh: '实时状态快照', en: 'Live status snapshot' },
    description: { zh: '与 imrocket_status 相同的 JSON 快照，可直接作为上下文资源读取。', en: 'The same JSON snapshot as imrocket_status, readable as context.' }
  },
  {
    uri: 'imrocket://nodes',
    name: { zh: '节点列表快照', en: 'Node list snapshot' },
    description: { zh: 'PROXY 策略组节点与当前选择，可直接作为上下文资源读取。', en: 'PROXY group nodes and current selection, readable as context.' }
  }
]

export const AGENT_PROMPT_CATALOG: AgentPromptMeta[] = [
  {
    id: 'fix-unreachable', icon: 'shield',
    title: { zh: '排查连不上 / 打不开网页', en: 'Fix connection failures' },
    text: {
      zh: '我的代理连不上或网页打不开。先调用 imrocket_autoheal 一键修复，再用 imrocket_diagnose 查看是否还有剩余问题；用三句话告诉我你做了什么、现在是否恢复。',
      en: 'My proxy is down or pages will not load. Call imrocket_autoheal first, then imrocket_diagnose to check for remaining issues; tell me in three sentences what you did and whether it is working now.'
    }
  },
  {
    id: 'pick-fastest', icon: 'bolt',
    title: { zh: '切到延迟最低的节点', en: 'Switch to the fastest node' },
    text: {
      zh: '调用 imrocket_pick_fastest 实测全部节点并切到延迟最低的节点，然后用 imrocket_status 确认当前节点，告诉我节点名和延迟。',
      en: 'Call imrocket_pick_fastest to benchmark all nodes and switch to the lowest-latency one, then confirm with imrocket_status and tell me the node name and latency.'
    }
  },
  {
    id: 'status-brief', icon: 'activity',
    title: { zh: '一句话看当前代理状态', en: 'Get a status brief' },
    text: {
      zh: '调用 imrocket_status，用三句话告诉我当前是否已连接、走哪个节点和出口 IP、有没有需要处理的问题。',
      en: 'Call imrocket_status and tell me in three sentences whether it is connected, which node and exit IP are in use, and whether anything needs attention.'
    }
  },
  {
    id: 'node-health', icon: 'gauge',
    title: { zh: '巡检哪些节点还能用', en: 'Scan node health' },
    text: {
      zh: '调用 imrocket_node_health 巡检全部节点，告诉我可用与超时的数量、当前节点延迟，以及最快的三个节点。不要自动切换节点。',
      en: 'Call imrocket_node_health to scan all nodes, report alive/timeout counts, current node latency and the three fastest nodes. Do not switch nodes automatically.'
    }
  },
  {
    id: 'collect-free-sources', icon: 'nodes',
    title: { zh: '全网搜集免费节点源', en: 'Discover free-node sources' },
    text: {
      zh: '帮我全网搜集新的公开免费节点订阅源：先调用 imrocket_free_sources 看已有源；再搜索近 30 天仍在更新的公开免费节点源（GitHub 仓库 / 公开订阅链接 / 技术社区整理页），只选 http(s) 公网地址、不带账号密码、不是本机或内网地址；每个候选先用 imrocket_free_source_test 实测，只把可解析出至少 10 个节点的源通过 imrocket_free_sources_import 导入并去重；最后调用 imrocket_free_pool_collect 采集并告诉我新增了哪些源、各解析多少节点、最终池内节点数。不要提交来源不明或需要登录、付费的链接。',
      en: 'Discover new public free-node subscription sources: call imrocket_free_sources first; search public sources updated within the last 30 days (GitHub repos, public subscription URLs, community roundups), accepting only public http(s) URLs without credentials or private hosts; test every candidate with imrocket_free_source_test and import only those parsing at least 10 nodes via imrocket_free_sources_import; finally call imrocket_free_pool_collect and report new sources, per-source counts and the final pool size. Never submit unknown, login-gated or paid links.'
    }
  }
]

export const AGENT_CLIENTS: AgentClientMeta[] = [
  {
    id: 'claude', name: 'Claude Desktop',
    configPathHint: '~/Library/Application Support/Claude/claude_desktop_config.json',
    note: { zh: '把 mcpServers.imrocket 合并进 claude_desktop_config.json，完全退出并重开 Claude。', en: 'Merge mcpServers.imrocket into claude_desktop_config.json, then fully quit and reopen Claude.' }
  },
  {
    id: 'cursor', name: 'Cursor',
    configPathHint: '~/.cursor/mcp.json',
    note: { zh: '把 mcpServers.imrocket 合并进 ~/.cursor/mcp.json，重启 Cursor 后在 MCP 面板确认。', en: 'Merge mcpServers.imrocket into ~/.cursor/mcp.json, restart Cursor and confirm in the MCP panel.' }
  },
  {
    id: 'generic', name: '通用 MCP 客户端',
    configPathHint: '客户端 MCP 配置（stdio）',
    note: { zh: '任何支持 stdio MCP 的客户端都可以使用这段 JSON；也可运行下方 CLI 命令直接打印配置。', en: 'Any stdio MCP client can use this JSON; you can also run the CLI command below to print it.' }
  }
]

export function defaultControlSocketPath(): string {
  return path.join(os.homedir(), 'Library', 'Application Support', 'iMrocket', 'imrocket-control.sock')
}

/** 根据打包状态定位随包 MCP 启动器与脚本（开发态落在项目 resources/bin） */
export function resolveMcpPaths(input: { isPackaged: boolean; resourcesPath: string; appPath: string }): { launcherPath: string; scriptPath: string } {
  const bin = input.isPackaged
    ? path.join(input.resourcesPath, 'bin')
    : path.join(input.appPath, 'resources', 'bin')
  return { launcherPath: path.join(bin, 'imrocket-mcp'), scriptPath: path.join(bin, 'imrocket-mcp.cjs') }
}

export function buildMcpConfig(launcherPath: string, socketPath: string): Record<string, any> {
  const env: Record<string, string> = {}
  if (socketPath && socketPath !== defaultControlSocketPath()) env.IMROCKET_SOCKET = socketPath
  return {
    mcpServers: {
      imrocket: {
        command: launcherPath,
        args: [],
        env
      }
    }
  }
}

export function buildAgentCliCommand(launcherPath: string): string {
  return `"${launcherPath}" --print-config`
}

export interface AgentGuardSnapshot {
  running: boolean
  ticks: number
  coreRestarts: number
  nodeSwitches: number
  proxyRestores: number
  lastCheckAt: number
  lastAction: string
  lastError: string | null
}

export interface AgentInfoInput {
  version: string
  isPackaged: boolean
  resourcesPath: string
  appPath: string
  socketPath: string
  guard?: AgentGuardSnapshot | null
}

export interface AgentInfo {
  ok: true
  app: 'iMrocket'
  version: string
  packaged: boolean
  socketPath: string
  socketExists: boolean
  launcherPath: string
  launcherExists: boolean
  scriptPath: string
  scriptExists: boolean
  config: Record<string, any>
  configJson: string
  cliCommand: string
  tools: AgentToolMeta[]
  resources: AgentResourceMeta[]
  prompts: AgentPromptMeta[]
  clients: AgentClientMeta[]
  guard?: AgentGuardSnapshot | null
}

export function buildAgentInfo(input: AgentInfoInput): AgentInfo {
  const { launcherPath, scriptPath } = resolveMcpPaths(input)
  const config = buildMcpConfig(launcherPath, input.socketPath)
  let socketExists = false
  let launcherExists = false
  let scriptExists = false
  try { socketExists = fs.existsSync(input.socketPath) } catch { /* ignore */ }
  try { launcherExists = fs.existsSync(launcherPath) } catch { /* ignore */ }
  try { scriptExists = fs.existsSync(scriptPath) } catch { /* ignore */ }
  return {
    ok: true,
    app: 'iMrocket',
    version: input.version,
    packaged: input.isPackaged,
    socketPath: input.socketPath,
    socketExists,
    launcherPath,
    launcherExists,
    scriptPath,
    scriptExists,
    config,
    configJson: JSON.stringify(config, null, 2),
    cliCommand: buildAgentCliCommand(launcherPath),
    tools: AGENT_TOOL_CATALOG,
    resources: AGENT_RESOURCE_CATALOG,
    prompts: AGENT_PROMPT_CATALOG,
    clients: AGENT_CLIENTS,
    guard: input.guard || null
  }
}

/** 通过 Unix Socket GET /ping 探测控制通道，返回延迟（毫秒） */
export function pingControlSocket(socketPath: string, timeoutMs = 1500): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  return new Promise((resolve) => {
    const started = Date.now()
    let settled = false
    const done = (r: { ok: boolean; latencyMs: number; error?: string }) => {
      if (settled) return
      settled = true
      resolve(r)
    }
    if (!socketPath) return done({ ok: false, latencyMs: 0, error: '未配置控制 Socket 路径' })
    let req: http.ClientRequest
    try {
      req = http.request({ socketPath, method: 'GET', path: '/ping', headers: { Host: 'localhost', Connection: 'close' } }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))))
        res.on('end', () => {
          let json: any = null
          try { json = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') } catch { json = null }
          const ok = Number(res.statusCode) === 200 && !!(json && json.ok === true)
          done({ ok, latencyMs: Date.now() - started, error: ok ? undefined : `控制通道响应异常 (HTTP ${res.statusCode || 0})` })
        })
      })
    } catch (e: any) {
      return done({ ok: false, latencyMs: Date.now() - started, error: String((e && e.message) || e) })
    }
    req.on('error', (e: any) => done({ ok: false, latencyMs: Date.now() - started, error: String((e && e.message) || e) }))
    req.setTimeout(Math.max(100, timeoutMs), () => { try { req.destroy(new Error('timeout')) } catch { /* ignore */ } })
    req.end()
  })
}