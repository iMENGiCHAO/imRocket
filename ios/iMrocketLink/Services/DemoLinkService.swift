import Foundation

/// 演示模式：无 Mac 连接时用于模拟器截图与 UI 冒烟（通过启动参数 --demo 开启）。
final class DemoLinkService: LinkServicing {
    private var connected = true
    private var mode = "rule"
    private var node = "日本 03 · 东京"
    private let nodesList = [
        "日本 03 · 东京", "日本 01 · 大阪", "新加坡 02 · 新加坡", "新加坡 01 · 新加坡",
        "香港 04 · 中环", "香港 02 · 九龙", "美国 01 · 洛杉矶", "美国 03 · 圣何塞",
        "韩国 01 · 首尔", "台湾 02 · 台北", "英国 01 · 伦敦", "德国 01 · 法兰克福",
        "澳大利亚 01 · 悉尼", "加拿大 01 · 温哥华"
    ]
    private var delaySeed: [String: Int] = [
        "新加坡 02 · 新加坡": 42, "日本 03 · 东京": 68, "香港 04 · 中环": 55,
        "日本 01 · 大阪": 74, "韩国 01 · 首尔": 81, "台湾 02 · 台北": 63,
        "美国 01 · 洛杉矶": 156, "美国 03 · 圣何塞": 148, "英国 01 · 伦敦": 228,
        "德国 01 · 法兰克福": 241, "澳大利亚 01 · 悉尼": 189, "加拿大 01 · 温哥华": 167,
        "香港 02 · 九龙": 0, "新加坡 01 · 新加坡": 0
    ]

    private func pause(_ ms: UInt64 = 160) async {
        try? await Task.sleep(nanoseconds: ms * 1_000_000)
    }

    func status() async throws -> LinkStatus {
        await pause(120)
        return LinkStatus(
            ok: true, app: "iMrocket", version: "1.4.1", coreRunning: connected, corePid: connected ? 38675 : 0,
            coreVersion: "v1.19.35", mode: mode, node: connected ? node : nil, groupNow: "AUTO",
            nodePath: ["PROXY", "AUTO", node], kernel: "mihomo",
            sysProxyOn: connected && mode != "direct", sysProxyActive: connected && mode != "direct",
            tunEnabled: false, tunActive: false,
            exitIp: connected ? "203.0.113.42" : "", exitProbing: false, timestamp: Date().timeIntervalSince1970 * 1000
        )
    }

    func connect() async throws -> ActionResponse {
        await pause(500); connected = true
        return ActionResponse(ok: true, message: "已开启连接", name: nil, delay: nil, tested: nil, failed: nil)
    }

    func disconnect() async throws -> ActionResponse {
        await pause(350); connected = false
        return ActionResponse(ok: true, message: "已断开连接", name: nil, delay: nil, tested: nil, failed: nil)
    }

    func setMode(_ mode: String) async throws -> ActionResponse {
        await pause(300); self.mode = mode
        return ActionResponse(ok: true, message: "已切换出站模式", name: nil, delay: nil, tested: nil, failed: nil)
    }

    func nodes() async throws -> NodesResponse {
        await pause(120)
        return NodesResponse(ok: true, nodes: nodesList, current: "AUTO", currentNode: connected ? node : "", group: "PROXY", message: nil)
    }

    func selectNode(_ name: String) async throws -> ActionResponse {
        await pause(260); node = name
        return ActionResponse(ok: true, message: "已切换节点：\(name)", name: name, delay: delaySeed[name], tested: nil, failed: nil)
    }

    func nodeHealth() async throws -> HealthReport {
        await pause(900)
        let top = nodesList.compactMap { name -> DelayItem? in
            guard let d = delaySeed[name], d > 0 else { return nil }
            return DelayItem(name: name, delay: d)
        }.sorted { $0.delay < $1.delay }
        return HealthReport(ok: true, tested: nodesList.count, alive: top.count, dead: nodesList.count - top.count,
                            current: node, currentDelay: delaySeed[node] ?? 0, fastest: top.first, top: top, message: nil)
    }

    func pickFastest() async throws -> ActionResponse {
        await pause(700)
        let best = nodesList.compactMap { name -> (String, Int)? in
            guard let d = delaySeed[name], d > 0 else { return nil }
            return (name, d)
        }.min { $0.1 < $1.1 }
        if let best {
            node = best.0
            return ActionResponse(ok: true, message: "已切换到最低延迟节点：\(best.0)", name: best.0, delay: best.1, tested: nodesList.count, failed: 2)
        }
        return ActionResponse(ok: false, message: "没有可用节点", name: nil, delay: nil, tested: nil, failed: nil)
    }

    func autoHeal() async throws -> AutoHealResult {
        await pause(850)
        var steps: [AutoHealStep] = []
        if !connected {
            connected = true
            steps.append(AutoHealStep(action: "connect", ok: true, detail: "已开启连接"))
        }
        let best = nodesList.compactMap { name -> (String, Int)? in
            guard let d = delaySeed[name], d > 0 else { return nil }
            return (name, d)
        }.min { $0.1 < $1.1 }
        if let best, best.0 != node {
            node = best.0
            steps.append(AutoHealStep(action: "pick_fastest", ok: true, detail: "已切换到最低延迟节点：\(best.0)（\(best.1)ms）"))
        }
        let summary = steps.isEmpty ? "连接状态正常，无需修复" : "已自动切换到最低延迟节点：\(node)"
        return AutoHealResult(ok: true, repaired: true, changed: !steps.isEmpty, summary: summary, steps: steps, remaining: [], durationMs: 820)
    }

    func guardStats() async throws -> GuardStats {
        await pause(80)
        return GuardStats(ok: true, running: true, ticks: 128, coreRestarts: 1, nodeSwitches: 3, proxyRestores: 0,
                          lastAction: "auto-pick-\(node)", lastCheckAt: Date().timeIntervalSince1970 * 1000, lastError: nil)
    }
}