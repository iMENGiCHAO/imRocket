import Foundation
import SwiftUI

@MainActor
final class LinkStore: ObservableObject {
    @Published var status: LinkStatus?
    @Published var guardStats: GuardStats?
    @Published var nodes: [String] = []
    @Published var health: HealthReport?
    @Published var autoHeal: AutoHealResult?
    @Published var isBusy = false
    @Published var errorMessage: String?
    @Published var notice: String?
    @Published var lastUpdated: Date?
    @Published var paired = false
    @Published var config: LinkConfig?
    @Published var showPairing = false
    @Published var selectedTab: Int = LaunchOptions.current.initialTab

    private var service: LinkServicing?
    private let pairingStore: PairingStoring
    private let serviceFactory: ((LinkConfig) -> LinkServicing)?
    private var pollTask: Task<Void, Never>?
    private var started = false
    let demoMode: Bool

    init(pairingStore: PairingStoring = KeychainPairingStore(), demo: Bool = LaunchOptions.current.isDemo, serviceFactory: ((LinkConfig) -> LinkServicing)? = nil) {
        self.pairingStore = pairingStore
        self.serviceFactory = serviceFactory
        self.demoMode = demo
        if demo {
            let cfg = LinkConfig.demo
            self.config = cfg
            self.service = DemoLinkService()
            self.paired = true
            self.showPairing = false
            return
        }
        if let saved = pairingStore.load() {
            self.config = saved
            self.service = serviceFactory?(saved) ?? LinkClient(config: saved)
            self.paired = true
        } else {
            self.paired = false
            self.showPairing = true
        }
    }

    // MARK: - Lifecycle

    func start() async {
        guard !started else { return }
        started = true
        guard let svc = service else { return }
        await refreshAll(svc: svc)
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 4_000_000_000)
                guard let self else { break }
                if !self.isBusy { await self.refreshStatusOnly() }
            }
        }
    }

    func stop() {
        pollTask?.cancel()
        pollTask = nil
    }

    // MARK: - Pairing

    func pair(raw: String) -> Bool {
        guard let cfg = PairingLink.parse(raw) else {
            errorMessage = "配对链接无效：需要 imrocketlink://pair?host=…&port=…&token=…&fp=…"
            return false
        }
        apply(config: cfg)
        return true
    }

    func handleIncoming(_ url: URL) {
        let ok = pair(raw: url.absoluteString)
        if ok { notice = "配对成功，正在连接 Mac…" }
        showPairing = false
    }

    func unpair() {
        pollTask?.cancel()
        pollTask = nil
        pairingStore.clear()
        service = nil
        config = nil
        status = nil
        guardStats = nil
        nodes = []
        health = nil
        autoHeal = nil
        errorMessage = nil
        notice = nil
        paired = false
        started = false
        showPairing = true
    }

    private func apply(config cfg: LinkConfig) {
        pairingStore.save(cfg)
        self.config = cfg
        self.service = serviceFactory?(cfg) ?? LinkClient(config: cfg)
        self.paired = true
        self.started = false
        self.status = nil
        self.guardStats = nil
        self.nodes = []
        self.health = nil
        self.autoHeal = nil
        self.errorMessage = nil
        self.showPairing = false
        Task { await self.start() }
    }

    var pairingLink: String {
        guard let cfg = config else { return "" }
        return PairingLink.build(cfg)
    }

    // MARK: - Refresh

    func refreshAll() async {
        guard let svc = service else { return }
        await refreshAll(svc: svc)
    }

    private func refreshAll(svc: LinkServicing) async {
        await refreshStatus(svc: svc)
        do {
            let list = try await svc.nodes()
            nodes = list.nodes
        } catch {
            if errorMessage == nil { errorMessage = error.localizedDescription }
        }
    }

    private func refreshStatusOnly() async {
        guard let svc = service else { return }
        await refreshStatus(svc: svc)
    }

    private func refreshStatus(svc: LinkServicing) async {
        do {
            async let st = svc.status()
            async let gd = svc.guardStats()
            let (statusValue, guardValue) = try await (st, gd)
            status = statusValue
            guardStats = guardValue
            lastUpdated = Date()
            if errorMessage != nil { errorMessage = nil }
        } catch {
            handleError(error)
        }
    }

    // MARK: - Actions

    private func withBusy(_ action: @escaping (LinkServicing) async throws -> Void) async {
        guard let svc = service, !isBusy else { return }
        isBusy = true
        errorMessage = nil
        notice = nil
        do {
            try await action(svc)
            await refreshStatus(svc: svc)
            if let list = try? await svc.nodes() { nodes = list.nodes }
        } catch {
            handleError(error)
        }
        isBusy = false
    }

    func toggleConnection() async {
        guard let st = status else {
            await refreshAll()
            return
        }
        if st.coreRunning && st.mode != "direct" && st.trafficCaptured {
            await withBusy { svc in
                let r = try await svc.disconnect()
                self.notice = r.message ?? "已断开连接"
            }
        } else {
            await withBusy { svc in
                let r = try await svc.connect()
                self.notice = r.message ?? "已开启连接"
            }
        }
    }

    func connect() async {
        await withBusy { svc in
            let r = try await svc.connect()
            self.notice = r.message ?? "已开启连接"
        }
    }

    func disconnect() async {
        await withBusy { svc in
            let r = try await svc.disconnect()
            self.notice = r.message ?? "已断开连接"
        }
    }

    func setMode(_ mode: LinkMode) async {
        await withBusy { svc in
            let r = try await svc.setMode(mode.rawValue)
            self.notice = r.message ?? "已切换到\(mode.title)模式"
        }
    }

    func selectNode(_ name: String) async {
        await withBusy { svc in
            let r = try await svc.selectNode(name)
            self.notice = r.message ?? "已切换节点：\(name)"
        }
    }

    func scanHealth() async {
        await withBusy { svc in
            let report = try await svc.nodeHealth()
            self.health = report
            self.notice = "节点体检完成：\(report.alive) 个可用，\(report.dead) 个超时"
        }
    }

    func pickFastest() async {
        await withBusy { svc in
            let r = try await svc.pickFastest()
            self.notice = r.message ?? (r.name.map { "已切换到：\($0)" } ?? "已选择最快节点")
        }
    }

    func runAutoHeal() async {
        await withBusy { svc in
            let result = try await svc.autoHeal()
            self.autoHeal = result
            self.notice = result.summary
        }
    }

    func dismissAutoHeal() {
        autoHeal = nil
    }

    private func handleError(_ error: Error) {
        if let linkError = error as? LinkError {
            switch linkError {
            case .transport:
                errorMessage = "无法连接 Mac：请确认 iPhone 与 Mac 在同一 Wi-Fi，且 Mac 上 iMrocket 已开启 iPhone 伴侣并保持运行。"
            default:
                errorMessage = linkError.localizedDescription
            }
        } else {
            errorMessage = error.localizedDescription
        }
    }
}