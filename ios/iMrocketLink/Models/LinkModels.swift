import Foundation

struct LinkConfig: Codable, Equatable {
    var host: String
    var port: Int
    var token: String
    var fingerprint: String

    static let demo = LinkConfig(
        host: "192.168.1.20",
        port: 47821,
        token: "demo-token-not-a-real-secret",
        fingerprint: "4A:9F:1C:7B:2D:8E:55:30:C1:64:AB:9D:0E:72:F3:18:6B:4C:D5:91:2A:7E:08:63:B4:E9:17:FC:5D:32:A8:40"
    )
}

struct LinkStatus: Codable, Equatable {
    let ok: Bool?
    let app: String?
    let version: String?
    let coreRunning: Bool
    let corePid: Int?
    let coreVersion: String?
    let mode: String
    let node: String?
    let groupNow: String?
    let nodePath: [String]?
    let kernel: String?
    let sysProxyOn: Bool
    let sysProxyActive: Bool?
    let tunEnabled: Bool?
    let tunActive: Bool?
    let exitIp: String?
    let exitProbing: Bool?
    let timestamp: Double?

    var displayNode: String {
        let n = (node ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !n.isEmpty { return n }
        return mode == "direct" ? "直连模式" : "未选择节点"
    }

    var trafficCaptured: Bool {
        if tunActive == true { return true }
        return sysProxyOn && (sysProxyActive == true)
    }
}

struct NodesResponse: Codable, Equatable {
    let ok: Bool?
    let nodes: [String]
    let current: String?
    let currentNode: String?
    let group: String?
    let message: String?

    var activeNode: String? {
        let cur = (currentNode ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !cur.isEmpty { return cur }
        return current
    }
}

struct ActionResponse: Codable, Equatable {
    let ok: Bool
    let message: String?
    let name: String?
    let delay: Int?
    let tested: Int?
    let failed: Int?
}

struct DelayItem: Codable, Equatable, Identifiable {
    let name: String
    let delay: Int
    var id: String { name }
}

struct HealthReport: Codable, Equatable {
    let ok: Bool?
    let tested: Int
    let alive: Int
    let dead: Int
    let current: String?
    let currentDelay: Int?
    let fastest: DelayItem?
    let top: [DelayItem]
    let message: String?
}

struct GuardStats: Codable, Equatable {
    let ok: Bool?
    let running: Bool?
    let ticks: Int?
    let coreRestarts: Int?
    let nodeSwitches: Int?
    let proxyRestores: Int?
    let lastAction: String?
    let lastCheckAt: Double?
    let lastError: String?
}

struct AutoHealStep: Codable, Equatable, Identifiable {
    let action: String
    let ok: Bool
    let detail: String
    var id: String { action + "|" + detail + "|" + String(ok) }

    var title: String {
        switch action {
        case "connect": return "开启连接"
        case "disconnect": return "还原直连"
        case "pick_fastest": return "切换最快节点"
        default: return action
        }
    }
}

struct AutoHealResult: Codable, Equatable {
    let ok: Bool?
    let repaired: Bool
    let changed: Bool?
    let summary: String
    let steps: [AutoHealStep]
    let remaining: [String]
    let durationMs: Int?
}

struct APIErrorBody: Codable {
    let ok: Bool?
    let message: String?
    let error: String?
}

enum LinkMode: String, CaseIterable, Identifiable {
    case rule
    case global
    case direct

    var id: String { rawValue }
    var title: String {
        switch self {
        case .rule: return "规则"
        case .global: return "全局"
        case .direct: return "直连"
        }
    }
    var caption: String {
        switch self {
        case .rule: return "按规则分流"
        case .global: return "全部走代理"
        case .direct: return "不经过代理"
        }
    }
}

struct LaunchOptions: Equatable {
    let argv: [String]

    init(argv: [String] = ProcessInfo.processInfo.arguments) {
        self.argv = argv
    }

    static var current: LaunchOptions { LaunchOptions() }

    var isDemo: Bool { argv.contains("--demo") }

    var initialTab: Int {
        guard let idx = argv.firstIndex(of: "--demo-tab"), idx + 1 < argv.count else { return 0 }
        if argv[idx + 1] == "nodes" { return 1 }
        if argv[idx + 1] == "settings" { return 2 }
        return 0
    }

    var skipPairingSheet: Bool { isDemo }
}