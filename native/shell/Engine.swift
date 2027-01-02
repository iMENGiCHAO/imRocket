import Foundation
import Darwin
import Combine
import AppKit

struct NodeItem: Identifiable {
    let id: String
    let name: String
    let type: String
    var delay: Int?
    var isCurrent: Bool
}

/// 节点页的分组：按订阅链接来源分组，组内节点名与配置/内核保持一致
struct NodeGroupData: Identifiable {
    let id: String
    let name: String
    let type: String
    let nowLeaf: String
    let nodeNames: [String]
}

/// 批量测速句柄：用户点「停止测速」后，工作线程不再领取新节点；已发出的单次探测自然返回后结束。
final class DelayBatchHandle {
    private let lock = NSLock()
    private var cancelled = false
    func cancel() {
        lock.lock(); cancelled = true; lock.unlock()
    }
    var isCancelled: Bool {
        lock.lock(); defer { lock.unlock() }
        return cancelled
    }
}

/// 批量测速累加器：工作线程并发写入，完成后由主线程一次性读取。
private final class DelayBatchAccumulator {
    let lock = NSLock()
    var results: [String: Int] = [:]
    var done = 0
    var alive = 0
    var lastEmit: TimeInterval = 0
}

/// 一条实时连接（来自 mihomo / sing-box 控制器的 /connections）
private struct RuleSaveOutcome {
    let ok: Bool
    let unchanged: Bool
    let msg: String
}

struct ConnectionRow: Identifiable, Equatable {
    let id: String
    let host: String
    let port: String
    let rule: String
    let chain: String
    let network: String
    let process: String
    let upload: Int
    let download: Int
}

/// 高频活动数据（速率 / 连接明细）：与 NativeEngine 低频状态分离，
/// 仅首页速率卡、侧栏状态与连接页订阅它，避免 2 秒轮询触发整个主窗口 SwiftUI 视图树重绘。
final class RateStore: ObservableObject {
    @Published var upRate = 0
    @Published var downRate = 0
    @Published var connections = 0
    /// 实时下行速率采样历史（最多保留 40 个点，UI 可见且内核运行时更新）
    @Published var uiRateHistory: [Int] = []
}

final class ConnectionStore: ObservableObject {
    @Published var rows: [ConnectionRow] = []
}

final class ActivityStore {
    let rate = RateStore()
    let rows = ConnectionStore()
}

/// 原生常驻引擎：内核/状态变更在单一串行队列执行，网络 I/O 与 worker 各自独立队列，
/// 慢任务绝不堵塞按钮与开关响应；高频速率/连接数据放入 activity 单独发布。
final class NativeEngine: NSObject, ObservableObject {
    let queue = DispatchQueue(label: "imrocket.engine", qos: .userInitiated)
    let activity = ActivityStore()
    private let healthQueue = DispatchQueue(label: "imrocket.probe.health", qos: .utility)
    private let probeQueue = DispatchQueue(label: "imrocket.probe", qos: .utility)
    /// 批量测速调度队列与单节点测速队列：与守卫/引擎状态队列隔离，长时间全量测速不阻塞切换节点和 30 秒守卫
    private let batchProbeQueue = DispatchQueue(label: "imrocket.delay.batch", qos: .userInitiated)
    private let singleProbeQueue = DispatchQueue(label: "imrocket.delay.single", qos: .userInitiated, attributes: .concurrent)
    private let delayBatchLock = NSLock()
    private var activeDelayBatch: (id: Int, key: String, handle: DelayBatchHandle)?
    private var delayBatchSeq = 0
    /// 当前出口节点上一轮守卫探测的存活状态（仅 probeQueue 访问），用于只在死↔活切换时触发界面刷新
    private var lastGuardAlive = true
    /// 轻量控制器 HTTP（选节点、测速、拉取节点/连接）专用，绝不占用引擎状态队列
    private let ioQueue = DispatchQueue(label: "imrocket.io", qos: .userInitiated, attributes: .concurrent)
    /// 速率/连接轮询专用串行队列
    private let metricsQueue = DispatchQueue(label: "imrocket.metrics", qos: .utility)
    /// 30 秒守卫的网络探测队列（探测在后台，结果回引擎队列落地）
    private let guardQueue = DispatchQueue(label: "imrocket.guard", qos: .utility)
    /// 长 worker 任务（订阅更新/导入/导出/测速）与快速常驻 worker 分离，互不阻塞
    private let slowWorkerQueue = DispatchQueue(label: "imrocket.worker.slow", qos: .userInitiated)
    private let fastWorkerQueue = DispatchQueue(label: "imrocket.worker.fast", qos: .userInitiated)
    private let workerWriteLock = NSLock()
    private let pWorkerCallLock = NSLock()
    private let pWorkerStateLock = NSLock()
    private var pWorkerProc: Process?
    private var pWorkerInput: FileHandle?
    private var pWorkerBuffer = Data()
    private var pWorkerNextId = 1
    private var pWorkerPendingId = 0
    private var pWorkerPendingSem: DispatchSemaphore?
    private var pWorkerPendingResult: (ok: Bool, obj: [String: Any]?)?
    private var pWorkerLastUse = Date()
    private var workerIdleTimer: DispatchSourceTimer?
    private var flowSampler: NativeFlowSampler?
    private let rlControlQueue = DispatchQueue(label: "imrocket.rl.control", qos: .userInitiated)
    private let healthCacheLock = NSLock()
    private var healthCache: (limit: Int, at: Date, result: [String: Any])?
    private let lock = NSLock()
    private var lockFD: Int32 = -1
    private var controlServer: UnixControlServer?
    private var guardTimer: DispatchSourceTimer?
    private var autoUpdateTimer: DispatchSourceTimer?
    private var ratesTimer: DispatchSourceTimer?
    private var soakTimer: DispatchSourceTimer?
    private var updateCheckTimer: DispatchSourceTimer?
    private var childProc: Process?
    private var lastProbeFailed = false
    private var guardFailStreak = 0
    private var guardRestartStreak = 0
    private var lastGuardHealthyAt: TimeInterval = 0
    private var proxyReapplyStreak = 0
    private var lastProxyReapplyAt: TimeInterval = 0
    /// 当前出口节点已失效时临时撤下本应用系统代理：避免整个浏览器/系统流量被指向死节点而像“整机断网”。
    /// 节点恢复、切到可用节点或用户重新连接后清除并重新接管。
    private var egressProxySuspended = false
    private var lastEgressDeadLogAt: TimeInterval = 0
    /// TUN 模式下出口连续无响应的计数；达到阈值自动关闭 TUN 恢复网络，避免整机流量被锁在死节点上
    private var tunEgressDeadStreak = 0
    private var tunEgressSuspendScheduled = false
    private var lastCoreRestartAt: TimeInterval = 0
    /// 内核启动/TUN 切换期间暂停失败计数与自动重启，避免与正在进行的切换互相打断
    private var guardSuppressUntil: TimeInterval = 0
    private let qualityIOQueue = DispatchQueue(label: "imrocket.nodequality.io", qos: .utility)
    private var lastSwitchAt: TimeInterval = 0
    private var lastExitProbeAt: TimeInterval = 0
    private var prevUpload: Int = 0
    private var prevDownload: Int = 0
    private var prevRateAt: TimeInterval = 0
    private var visibleCount = 0
    private var connectionsPageVisible = false
    private var autoUpdateBusy = false

    // UI 状态（仅主线程修改）
    @Published var uiConnected = false
    @Published var uiCoreRunning = false
    @Published var uiCorePid = 0
    @Published var uiCoreVersion = ""
    @Published var uiMode = "rule"
    @Published var uiCurrentNode = ""
    @Published var uiCurrentDelay = 0
    @Published var uiPinnedNode = ""
    @Published var uiGroupNow = "PROXY"
    @Published var uiKernel = "mihomo"
    @Published var uiSysProxyOn = false
    @Published var uiSysProxyActive = false
    /// 本地 mixed 代理端口（只监听 127.0.0.1，不修改系统网络设置）
    @Published var uiMixedPort = 7897
    @Published var uiTunEnabled = false
    @Published var uiTunActive = false
    @Published var uiTunStack = "mixed"
    @Published var uiExitIp = ""
    @Published var uiBusy = ""
    @Published var uiLastError = ""
    @Published var uiLastAction = "idle"
    @Published var uiKillswitchActive = false
    /// 数据修订号：订阅/配置变更并同步内核后自增，驱动首页/节点页/订阅页统一刷新，杜绝各视图缓存孤岛
    @Published var dataRevision = 0
    @Published var uiFastestProbeDone = false
    /// 订阅页 / 节点页批量测速的全局进度（key: "__all__" 或 "sub:<订阅id>"）
    @Published var uiBatchTestKey = ""
    @Published var uiBatchTestRunning = false
    @Published var uiBatchTestDone = 0
    @Published var uiBatchTestTotal = 0
    @Published var uiBatchTestAlive = 0
    /// 内核更新状态机（常驻原生壳内维护，切窗口/关 Studio 均不中断）：phase=idle/checking/downloading/verifying/installing/restarting/done/error
    @Published var kernelUpdateStatus: [String: Any] = ["phase": "idle", "percent": 0]
    private var kernelUpdateBusy = false
    private var kernelUpdateTask: Process?
    private var lastAppAutoCheckAt: TimeInterval = 0
    private var lastKernelAutoCheckAt: TimeInterval = 0
    /// 应用自更新状态机（检查 GitHub Release → 下载 → SHA-256 → 安装 → 重启）：
    /// phase=idle/checking/available/uptodate/downloading/verifying/installing/relaunching/error
    @Published var appUpdateStatus: [String: Any] = ["phase": "idle", "percent": 0]
    private var appUpdateBusy = false
    private var pendingAppRelease: AppReleaseInfo?
    private var relaunchTask: Process?
    var onShowMainWindow: (() -> Void)?

    // 快照字段（lock 保护，供 /status 即时读取，绝不阻塞在慢操作后面）
    private var coreRunning = false
    private var corePid: Int32 = 0
    private var coreVersion = ""
    private var wantConnected = false
    private var terminating = false
    private var mode = "rule"
    private var currentNode = ""
    private var groupNow = "PROXY"
    /// 仅表示「本次运行中用户明确开启过系统代理」：启动/连接/自动恢复永不把它置 true
    private var sysProxyOn = false
    private var sysProxyActive = false
    private var tunEnabled = false
    private var tunActive = false
    private var exitIp = ""
    private var exitProbing = false
    private var guardRunning = false
    private var ticks = 0
    private var coreRestarts = 0
    private var nodeSwitches = 0
    private var proxyRestores = 0
    private var proxyReapplies = 0
    private var lastCheckAt: Int64 = 0
    private var lastAction = "idle"
    private var lastError = ""
    private var busyLabel = ""

    override init() {
        super.init()
    }

    deinit {
        flushNodeQuality()
        guardTimer?.cancel()
        autoUpdateTimer?.cancel()
        ratesTimer?.cancel()
        soakTimer?.cancel()
        updateCheckTimer?.cancel()
        workerIdleTimer?.cancel()
        flowSampler?.stop()
        stopPersistentWorker()
        controlServer?.stop()
        if lockFD >= 0 { close(lockFD) }
    }

    // MARK: - 基础工具

    private var userData: String { EnvPaths.userData }
    private var settingsPath: String { userData + "/settings.json" }
    private var pidFilePath: String { userData + "/native-core.pid" }

    private var settingsCacheLock = NSLock()
    private let settingsWriteLock = NSLock()
    private var settingsCache: (mtime: Date?, value: [String: Any])?

    func settings() -> [String: Any] {
        let attrs = try? FileManager.default.attributesOfItem(atPath: settingsPath)
        let mtime = attrs?[.modificationDate] as? Date
        settingsCacheLock.lock()
        if let c = settingsCache, c.mtime == mtime {
            settingsCacheLock.unlock()
            return c.value
        }
        settingsCacheLock.unlock()
        let d = JSONFile.readDict(settingsPath)
        settingsCacheLock.lock()
        settingsCache = (mtime, d)
        settingsCacheLock.unlock()
        return d
    }

    private var settingsLockPath: String { userData + "/settings.lock" }

    /// 与 Node 侧 withFileLock 使用同一把 O_CREAT|O_EXCL 锁文件：原生壳 / 常驻 worker / Studio 串行写 settings.json
    private func acquireSettingsFileLock() -> Int32 {
        let deadline = Date().addingTimeInterval(3.0)
        while true {
            let fd = open(settingsLockPath, O_CREAT | O_EXCL | O_WRONLY, 0o600)
            if fd >= 0 {
                let payload = "\(getpid()) \(Int(Date().timeIntervalSince1970 * 1000))\n"
                _ = payload.withCString { write(fd, $0, strlen($0)) }
                return fd
            }
            if errno != EEXIST { return -1 }
            if let attrs = try? FileManager.default.attributesOfItem(atPath: settingsLockPath),
               let mtime = attrs[.modificationDate] as? Date, Date().timeIntervalSince(mtime) > 8.0 {
                try? FileManager.default.removeItem(atPath: settingsLockPath)
                continue
            }
            if Date() >= deadline { return -1 }
            usleep(15000)
        }
    }

    private func releaseSettingsFileLock(_ fd: Int32) {
        guard fd >= 0 else { return }
        close(fd)
        try? FileManager.default.removeItem(atPath: settingsLockPath)
    }

    private func invalidateSettingsCache() {
        settingsCacheLock.lock()
        settingsCache = nil
        settingsCacheLock.unlock()
    }

    func updateSettings(_ patch: [String: Any]) -> [String: Any] {
        settingsWriteLock.lock()
        defer { settingsWriteLock.unlock() }
        let fileLock = acquireSettingsFileLock()
        defer { releaseSettingsFileLock(fileLock) }
        // 锁内必须重新读盘：settings() 的 mtime 缓存可能已被其他进程改写，拿旧缓存合并会覆盖别人的字段
        var s = JSONFile.readDict(settingsPath)
        for (k, v) in patch { s[k] = v }
        _ = JSONFile.write(settingsPath, s, permissions: 0o600)
        let attrs = try? FileManager.default.attributesOfItem(atPath: settingsPath)
        settingsCacheLock.lock()
        settingsCache = (attrs?[.modificationDate] as? Date, s)
        settingsCacheLock.unlock()
        ControllerHTTP.invalidateCaches()
        DispatchQueue.main.async { [weak self] in self?.onSettingsChanged?() }
        return s
    }

    private func mixedPort() -> Int { ControllerHTTP.mixedPort() }

    /// 本应用可能写入系统代理的全部端口：mixed 端口 + 增强规则通道端口（默认 7898）。
    /// 还原/核验必须同时覆盖两者，避免增强端口切换后把 127.0.0.1:7898 误判为外部代理而漏还原。
    private func allOwnProxyPorts() -> [Int] {
        let s = settings()
        let mp = s["mitm"] as? [String: Any]
        let ep = (mp?["port"] as? Int) ?? (mp?["port"] as? NSNumber)?.intValue ?? 7898
        return [mixedPort(), ep]
    }

    private func proxyActiveAny() -> Bool {
        SysProxyManager.shared.ownProxyActiveAny(allOwnProxyPorts())
    }

    @discardableResult
    private func restoreSysProxy() -> Bool {
        let ps = allOwnProxyPorts()
        let primary = ps.first ?? mixedPort()
        return SysProxyManager.shared.restore(currentPort: primary, extraPorts: Array(ps.dropFirst()))
    }

    /// 当前出口节点已失效：若系统代理正指向本应用，先还原系统代理，避免浏览器和系统流量全部卡在死节点上，
    /// 表现成“整个电脑断网”。节点切活或恢复后由 resumeSystemProxyIfSuspended 重新接管。
    private func suspendSystemProxyForDeadEgress(_ why: String) {
        lock.lock()
        let on = sysProxyOn
        let tunOn = tunEnabled
        let already = egressProxySuspended
        let now = Date().timeIntervalSince1970
        let shouldLog = now - lastEgressDeadLogAt >= 60
        if shouldLog { lastEgressDeadLogAt = now }
        lock.unlock()
        if already || !on || tunOn { return }
        let restored = restoreSysProxy()
        lock.lock()
        sysProxyActive = false
        egressProxySuspended = true
        lastAction = "suspend-sysproxy"
        if !restored { lastError = "出口节点不可用，系统代理还原失败，请手动关闭系统代理" }
        lock.unlock()
        if shouldLog {
            AppLog.log("guard: egress dead (\(why)) -> suspended system proxy restored=\(restored)")
        }
        queue.async { [weak self] in self?.refreshUIFlags() }
    }

    /// 出口恢复或切到可用节点后把临时撤下的系统代理接回来；固定节点语义不变，只恢复系统代理接管状态。
    private func resumeSystemProxyIfSuspended() {
        lock.lock()
        let suspended = egressProxySuspended
        let want = sysProxyOn
        let tunOn = tunEnabled
        lock.unlock()
        guard suspended else { return }
        lock.lock(); egressProxySuspended = false; lock.unlock()
        guard want && !tunOn, coreRunningSnapshot() else { return }
        let ok = SysProxyManager.shared.apply(port: sysProxyApplyPort())
        let active = ok || SysProxyManager.shared.ownProxyActive(sysProxyApplyPort())
        lock.lock()
        sysProxyActive = active
        lastAction = "resume-sysproxy"
        if active { lastError = "" }
        lock.unlock()
        AppLog.log("guard: egress recovered -> re-applied system proxy ok=\(active)")
        queue.async { [weak self] in self?.refreshUIFlags() }
    }

    /// 智能选优先把主组切到 AUTO 安全兜底：随后即使全部实测失败，也不会停留在 cache.db 里已被恢复出来的旧死节点。
    @discardableResult
    private func preselectAutoGroupForSafety() -> Bool {
        guard pinnedNodeName().isEmpty else { return false }
        guard let p = ControllerHTTP.jsonObject("GET", "/proxies", timeout: 5) else { return false }
        let dict = p["proxies"] as? [String: Any] ?? [:]
        let gName = selectorGroupName(proxies: dict)
        guard let grp = dict[gName] as? [String: Any], (grp["type"] as? String) == "Selector",
              let all = grp["all"] as? [String], all.contains("AUTO") else { return false }
        let old = (grp["now"] as? String) ?? ""
        if old == "AUTO" { return true }
        guard selectProxyNode(group: gName, name: "AUTO") else { return false }
        ControllerHTTP.invalidateCaches()
        lock.lock(); groupNow = gName; currentNode = "AUTO"; lock.unlock()
        AppLog.log("smart-pick: preselect AUTO for safety (was \(old))")
        return true
    }

    /// 是否需要动系统网络设置：只有本会话显式开过系统代理、存在本应用快照，或系统当前确实指向本应用端口时才调用 networksetup。
    /// 本地代理模式下启动/连接/断开/退出全程零 networksetup 调用，避免高负载下退出被 9 个串行查询拖到 20 秒以上。
    private func needsSystemProxyRestore() -> Bool {
        if FileManager.default.fileExists(atPath: userData + "/sysproxy-snapshot.json") { return true }
        lock.lock()
        let on = sysProxyOn
        lock.unlock()
        if on { return true }
        return proxyActiveAny()
    }

    /// 系统代理写入端口：若增强规则通道（重写/脚本/UA规则）开启且 7898 增强端口真实存活则走它，否则回退 mihomo mixed 端口，绝不指向死端口。
    private func sysProxyApplyPort() -> Int {
        let s = settings()
        let enhanced = (s["enhancedProxyActive"] as? Bool) ?? false
        guard enhanced else { return mixedPort() }
        let mp = s["mitm"] as? [String: Any]
        let p = (mp?["port"] as? Int) ?? (mp?["port"] as? NSNumber)?.intValue ?? 7898
        if p > 0, ControllerHTTP.request("GET", "/configs", timeout: 2).status >= 0 {
            var addr = sockaddr_in()
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = in_port_t(p).bigEndian
            addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
            let tfd = Darwin.socket(AF_INET, Int32(SOCK_STREAM), 0)
            if tfd >= 0 {
                var tv = timeval(tv_sec: 0, tv_usec: 500000)
                setsockopt(tfd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
                let ok = withUnsafePointer(to: &addr) { ptr -> Bool in
                    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in Darwin.connect(tfd, sa, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0 }
                }
                close(tfd)
                if ok { return p }
            }
        }
        return mixedPort()
    }

    private func kernelKind() -> String {
        let k = String(describing: settings()["kernel"] ?? "mihomo").lowercased().replacingOccurrences(of: "-", with: "").replacingOccurrences(of: "_", with: "")
        return k == "singbox" ? "sing-box" : "mihomo"
    }

    private func isArm64() -> Bool {
        #if arch(arm64)
        return true
        #else
        return false
        #endif
    }

    private func coreBinPath() -> String {
        let archName = isArm64() ? "arm64" : "x64"
        let binDir = EnvPaths.resourcesDir + "/bin"
        let k = kernelKind()
        // 用户目录更新的内核指针优先（与 worker core.ts coreBin 同一权威指针，确保预校验与运行二进制一致）
        let pointerName = k == "sing-box" ? "kernel-bin-singbox.path" : "kernel-bin-mihomo.path"
        let ptrFile = userData + "/" + pointerName
        if let custom = try? String(contentsOfFile: ptrFile, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
           !custom.isEmpty, FileManager.default.fileExists(atPath: custom), FileManager.default.isExecutableFile(atPath: custom) {
            return custom
        }
        let candidates = [k + "-" + archName, k == "sing-box" ? "sing-box" : "mihomo"]
        for c in candidates {
            let p = binDir + "/" + c
            if FileManager.default.fileExists(atPath: p) { return p }
        }
        return binDir + "/" + k + "-" + archName
    }

    private func configFilePath() -> String {
        return userData + (kernelKind() == "sing-box" ? "/config.json" : "/config.yaml")
    }

    /// 当前运行内核里真实加载的叶子节点数（只数代理节点，不计策略组/内置出站）；控制器不可达返回 nil。
    private func runningProxyNodeCount() -> Int? {
        let alive = coreRunning || ControllerHTTP.request("GET", "/version", timeout: 2).status == 200
        guard alive, let p = ControllerHTTP.jsonObject("GET", "/proxies", timeout: 5) else { return nil }
        let dict = p["proxies"] as? [String: Any] ?? [:]
        var count = 0
        for (name, raw) in dict {
            guard let obj = raw as? [String: Any] else { continue }
            let t = (obj["type"] as? String) ?? ""
            if proxyGroupTypes.contains(t) || proxySpecialNames.contains(name) { continue }
            count += 1
        }
        return count
    }

    /// 订阅/配置里可用的叶子节点数（内核未运行时走常驻 worker 解析订阅）；无法确认时返回 nil。
    private func configuredProxyNodeCount() -> Int? {
        func parse(_ res: (ok: Bool, obj: [String: Any]?)?) -> Int? {
            guard let res, res.ok, let o = res.obj else { return nil }
            if let n = (o["count"] as? Int) ?? (o["count"] as? NSNumber)?.intValue { return n }
            if let arr = o["nodes"] as? [[String: Any]] { return arr.count }
            return nil
        }
        let fast = fastWorkerQueue.sync { self.callPersistentWorker(["list-nodes"], timeout: 12) }
        if let n = parse(fast) { return n }
        let cold = runWorkerRaw(["list-nodes"], timeout: 20)
        return parse(cold)
    }

    /// 开启 TUN 前的节点可用性检查：运行内核与落盘配置任一确认有节点即放行；两者都为 0 或无法确认时拒绝开启。
    private func availableProxyNodeCount() -> Int? {
        let running = runningProxyNodeCount()
        if let r = running, r > 0 { return r }
        let configured = configuredProxyNodeCount()
        if let c = configured { return max(c, running ?? 0) }
        return running
    }

    private func ensureGeo() {
        let fm = FileManager.default
        try? fm.createDirectory(atPath: userData, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let geoDir = EnvPaths.resourcesDir + "/geo"
        for name in ["ASN.mmdb", "country.mmdb", "geosite.dat"] {
            let src = geoDir + "/" + name
            let dst = userData + "/" + name
            var isDir: ObjCBool = false
            guard fm.fileExists(atPath: src, isDirectory: &isDir), !isDir.boolValue else { continue }
            let srcSize = (try? fm.attributesOfItem(atPath: src))?[.size] as? NSNumber ?? 0
            let dstSize = (try? fm.attributesOfItem(atPath: dst))?[.size] as? NSNumber ?? 0
            let needCopy = !fm.fileExists(atPath: dst) || dstSize.int64Value <= 0 || (name == "ASN.mmdb" && dstSize != srcSize)
            if needCopy {
                try? fm.removeItem(atPath: dst)
                try? fm.copyItem(atPath: src, toPath: dst)
            }
        }
    }

    private func pidAlive(_ pid: Int32) -> Bool {
        if pid <= 0 { return false }
        return kill(pid, 0) == 0
    }

    private func findCorePid() -> Int32 {
        let cfg = configFilePath()
        let r = Shell.run("/usr/bin/pgrep", ["-f", cfg], timeout: 3)
        for line in r.stdout.components(separatedBy: .newlines) {
            if let p = Int32(line.trimmingCharacters(in: .whitespaces)), p != getpid(), pidAlive(p) { return p }
        }
        let pf = settings()
        _ = pf
        return 0
    }

    private func readSavedPid() -> Int32 {
        guard let data = FileManager.default.contents(atPath: pidFilePath),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let p = (obj["pid"] as? Int) ?? (obj["pid"] as? NSNumber)?.intValue else { return 0 }
        return pidAlive(Int32(p)) ? Int32(p) : 0
    }

    private func savePid(_ pid: Int32) {
        if pid > 0 { _ = JSONFile.write(pidFilePath, ["pid": Int(pid), "bin": coreBinPath()]) }
        else { try? FileManager.default.removeItem(atPath: pidFilePath) }
    }

    private func notifyUI(_ block: @escaping () -> Void) {
        if Thread.isMainThread { block() }
        else { DispatchQueue.main.async(execute: block) }
    }

    var onSettingsChanged: (() -> Void)?

    /// 提前获取单实例 flock（在任何窗口/状态栏创建之前）；重复实例通过原生控制 socket 唤起已有窗口后退出
    @discardableResult
    func acquireInstanceLock() -> Bool {
        try? FileManager.default.createDirectory(atPath: userData, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        // 全机硬单实例锁：默认锁路径固定在同一 uid 的全局位置，防止从不同目录（/Applications、下载目录、桌面）双击 App 开出两个原生壳
        let allowIsolated = ProcessInfo.processInfo.environment["IMROCKET_ALLOW_TEST_LOCK"] == "1"
        let lockPath = allowIsolated ? (userData + "/native-instance.lock") : ("/tmp/imrocket-global-shell-\(getuid()).lock")
        lockFD = open(lockPath, O_CREAT | O_RDWR, 0o600)
        if lockFD >= 0 && flock(lockFD, LOCK_EX | LOCK_NB) != 0 {
            AppLog.log("another native shell is running; notify /show and exit")
            notifyExistingInstanceShow()
            exit(0)
        }
        return true
    }

    private func notifyExistingInstanceShow() {
        let sem = DispatchSemaphore(value: 0)
        var req = URLRequest(url: URL(string: "http://localhost/show")!)
        req.httpMethod = "POST"
        req.timeoutInterval = 1.5
        // URLSession 不支持 Unix socket，直接用极简 AF_UNIX 客户端发 HTTP/1.1
        DispatchQueue.global().async {
            let fd = socket(AF_UNIX, Int32(SOCK_STREAM), 0)
            if fd >= 0 {
                var tv = timeval(tv_sec: 1, tv_usec: 200000)
                setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
                var addr = sockaddr_un()
                addr.sun_family = sa_family_t(AF_UNIX)
                let sp = EnvPaths.socketPath
                withUnsafeMutablePointer(to: &addr.sun_path) { dst in
                    _ = dst.withMemoryRebound(to: CChar.self, capacity: 104) { strncpy($0, sp, 103) }
                }
                let ok = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
                if ok == 0 {
                    let body = ""
                    let text = "POST /show HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Length: 0\r\n\r\n" + body
                    _ = text.withCString { send(fd, $0, strlen($0), Int32(MSG_NOSIGNAL)) }
                    var buf = [UInt8](repeating: 0, count: 256)
                    _ = recv(fd, &buf, buf.count, 0)
                }
                close(fd)
            }
            sem.signal()
        }
        _ = sem.wait(timeout: .now() + 2.5)
    }

    // MARK: - 生命周期与定时器

    /// 一次性迁移：清掉旧版本内置的节点池订阅（仅按稳定 id=free-pool 识别，不误删用户同名自建订阅）
    /// 与 settings.freePool 配置；同时删除可能含旧节点的生成配置与备份，随后从剩余订阅重建。
    private func purgeLegacyFreePoolData() -> Bool {
        var changed = false
        let subsPath = userData + "/subscriptions.json"
        let subs = JSONFile.readArray(subsPath)
        let kept = subs.filter { item in
            let id = String((item["id"] as? String) ?? "")
            return id != "free-pool"
        }
        if kept.count != subs.count {
            if JSONFile.write(subsPath, kept) {
                changed = true
                AppLog.log("migrate: removed legacy free-pool subscription (\(subs.count - kept.count) entry)")
            }
        }
        settingsWriteLock.lock()
        var cur = JSONFile.readDict(settingsPath)
        if cur["freePool"] != nil {
            cur.removeValue(forKey: "freePool")
            let fileLock = acquireSettingsFileLock()
            if JSONFile.write(settingsPath, cur, permissions: 0o600) {
                changed = true
                invalidateSettingsCache()
                ControllerHTTP.invalidateCaches()
                AppLog.log("migrate: removed legacy settings.freePool")
            }
            releaseSettingsFileLock(fileLock)
        }
        settingsWriteLock.unlock()
        return changed
    }

    func bootstrap() {
        // 单实例锁在 applicationWillFinishLaunching 中已提前获取
        if lockFD < 0 { _ = acquireInstanceLock() }
        let migratedFreePool = purgeLegacyFreePoolData()
        // 旧节点池清理后删除旧生成配置与备份并立即从剩余订阅重建，绝不能让含旧池节点的配置继续被拉起内核使用
        if migratedFreePool {
            for name in ["config.yaml", "config.json", "config.yaml.bak", "config.json.bak", "config-direct.yaml", "config-direct.json"] {
                try? FileManager.default.removeItem(atPath: userData + "/" + name)
            }
            let rebuilt = runWorkerWrite(["rebuild"], timeout: 90)
            AppLog.log("migrate: free-pool cleanup rebuild ok=\(rebuilt)")
            if !rebuilt {
                // 重建失败时保留已删除旧配置的状态：后续连接会再次尝试重建，不会带着旧节点池配置启动
                invalidateSettingsCache()
                AppLog.log("migrate: rebuild failed after legacy cleanup; stale config removed")
            }
        }
        lock.lock()
        let s = settings()
        // 启动策略：启动即自动运行本地内核并按规则模式分流；macOS 系统代理由本应用临时接管，
        // 接管前先完整快照原有代理配置，退出/崩溃后严格还原（快照由 SysProxyManager 维护）。
        // TUN 不自动开启；快照模式/隔离测试不碰系统代理。
        let localOnlyBoot = CommandLine.arguments.contains("--snapshot-ui") || CommandLine.arguments.contains("--snapshot-live-home")
            || ProcessInfo.processInfo.environment["IMROCKET_NO_AUTO_SYSPROXY"] == "1"
        wantConnected = true
        mode = (s["mode"] as? String) ?? "rule"
        sysProxyOn = !localOnlyBoot
        tunEnabled = false
        kernel = s["kernel"] as? String ?? "mihomo"
        lock.unlock()

        // 清理上次遗留的 TUN 开关并落盘；系统代理开关按本次自动接管策略落盘
        var bootPatch: [String: Any] = [:]
        if (s["sysProxyOn"] as? Bool) != !localOnlyBoot { bootPatch["sysProxyOn"] = !localOnlyBoot }
        var bootNeedsRebuild = false
        if var tun = s["tun"] as? [String: Any], (tun["enable"] as? Bool) == true {
            tun["enable"] = false
            bootPatch["tun"] = tun
            bootNeedsRebuild = true
        }
        if !bootPatch.isEmpty { _ = updateSettings(bootPatch) }

        // 若进程入口已预启动控制 Socket（用于极致冷启动速度），直接复用并绑定业务处理器
        let server: UnixControlServer
        if let early = EarlyControlState.shared.takeServer() {
            server = early
            EarlyControlState.shared.bindRealHandler { [weak self] method, path, params -> (Int, [String: Any]) in
                guard let self = self else { return (503, ["ok": false, "error": "engine gone"]) }
                return self.dispatchControl(method: method, path: path, params: params)
            }
        } else {
            server = UnixControlServer(path: EnvPaths.socketPath) { [weak self] method, path, params -> (Int, [String: Any]) in
                guard let self = self else { return (503, ["ok": false, "error": "engine gone"]) }
                return self.dispatchControl(method: method, path: path, params: params)
            }
            if !server.start() {
                AppLog.log("failed to start control socket")
            }
        }
        lock.lock()
        controlServer = server
        guardRunning = wantConnected
        lock.unlock()

        // 启动提速：geo 库拷到独立队列异步执行，不阻塞主线程与控制通道监听
        queue.async { self.ensureGeo() }
        startTimers()
        RemoteLinkManager.shared.handler = { [weak self] method, path, params in
            guard let self = self else { return (503, ["ok": false, "error": "engine gone"]) }
            return self.dispatchControl(method: method, path: path, params: params)
        }
        RemoteLinkManager.shared.syncFromSettings(settings())
        if wantConnected {
            queue.async {
                // 先还原上次本应用未完成还原的旧系统代理（有快照才动）；与配置重建并行，避免启动被串行拖慢
                let reconcileGroup = DispatchGroup()
                reconcileGroup.enter()
                self.slowWorkerQueue.async {
                    SysProxyManager.shared.reconcileStaleOnLaunch(port: self.mixedPort(), extraPorts: Array(self.allOwnProxyPorts().dropFirst()))
                    reconcileGroup.leave()
                }
                // 上次遗留 TUN 开关被复位后需重建配置：放到 slowWorkerQueue 异步执行，绝不阻塞启动连接；
                // 普通直连配置由 writeDirectConfig 强制关闭 TUN 段，旧配置不会带 TUN 拉起。
                if bootNeedsRebuild {
                    self.slowWorkerQueue.async {
                        _ = self.runWorkerWrite(["rebuild"], timeout: 90)
                    }
                }
                _ = reconcileGroup.wait(timeout: .now() + 15)
                _ = self.connectInternal()
            }
        } else {
            queue.async {
                SysProxyManager.shared.reconcileStaleOnLaunch(port: self.mixedPort(), extraPorts: Array(self.allOwnProxyPorts().dropFirst()))
                if bootNeedsRebuild {
                    self.slowWorkerQueue.async {
                        _ = self.runWorkerWrite(["rebuild"], timeout: 90)
                    }
                }
                self.refreshCoreState()
            }
        }
        AppLog.log("native shell bootstrapped, wantConnected=\(wantConnected)")
    }

    private var kernel = "mihomo"

    private func startTimers() {
        let gt = DispatchSource.makeTimerSource(queue: queue)
        gt.schedule(deadline: .now() + 15, repeating: 30, leeway: .seconds(3))
        gt.setEventHandler { [weak self] in self?.guardTick() }
        gt.resume()
        lock.lock(); guardTimer = gt; lock.unlock()

        let at = DispatchSource.makeTimerSource(queue: slowWorkerQueue)
        at.schedule(deadline: .now() + 45, repeating: 300, leeway: .seconds(20))
        at.setEventHandler { [weak self] in self?.autoUpdateCheck() }
        at.resume()
        lock.lock(); autoUpdateTimer = at; lock.unlock()

        // 速率与实时连接统一在 metricsQueue 上轮询：每 2 秒只发一次 /connections，绝不占用引擎状态队列
        let rt = DispatchSource.makeTimerSource(queue: metricsQueue)
        rt.schedule(deadline: .now() + 1, repeating: 2, leeway: .milliseconds(300))
        rt.setEventHandler { [weak self] in self?.pollMetrics() }
        rt.resume()
        lock.lock(); ratesTimer = rt; lock.unlock()

        // 长稳采样：原生壳常驻时每 60s 落一条 soak-stats.json（与 Studio 同一 schema），才能积累真实 72h 样本
        let st = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        st.schedule(deadline: .now() + 5, repeating: 60, leeway: .seconds(5))
        st.setEventHandler { [weak self] in self?.soakTick() }
        st.resume()
        lock.lock(); soakTimer = st; lock.unlock()

        // 应用与内核版本自动巡检：启动 25 秒后首查（不阻塞启动），之后每 6 小时一次；
        // 只查版本并在发现新版时通过状态驱动 UI 提示，用户点更新才下载安装。
        let ut = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        ut.schedule(deadline: .now() + 25, repeating: 6 * 3600, leeway: .seconds(60))
        ut.setEventHandler { [weak self] in self?.autoCheckUpdates() }
        ut.resume()
        lock.lock(); updateCheckTimer = ut; lock.unlock()

        // 流量账本采样迁入原生壳：不依赖常驻 Electron worker，后台常驻内存省约 100MB
        let sampler = NativeFlowSampler(userData: userData)
        flowSampler = sampler
        sampler.start()

        // 常驻快速 worker 空闲 120 秒无请求自动退出；需要时按需冷启动，不再全天常驻占内存
        let wt = DispatchSource.makeTimerSource(queue: queue)
        wt.schedule(deadline: .now() + 60, repeating: 30, leeway: .seconds(5))
        wt.setEventHandler { [weak self] in self?.stopIdlePersistentWorkerIfNeeded() }
        wt.resume()
        lock.lock(); workerIdleTimer = wt; lock.unlock()
    }

    private func stopIdlePersistentWorkerIfNeeded() {
        pWorkerStateLock.lock()
        let shouldStop = pWorkerProc != nil && pWorkerPendingId == 0 && Date().timeIntervalSince(pWorkerLastUse) > 120
        pWorkerStateLock.unlock()
        guard shouldStop else { return }
        resetPersistentWorker()
        AppLog.log("worker: idle 120s -> stopped")
    }

    private func autoCheckUpdates() {
        let now = Date().timeIntervalSince1970
        lock.lock()
        let stopped = terminating
        let appDue = now - lastAppAutoCheckAt >= 6 * 3600
        let kernelDue = now - lastKernelAutoCheckAt >= 6 * 3600
        if appDue { lastAppAutoCheckAt = now }
        if kernelDue { lastKernelAutoCheckAt = now }
        lock.unlock()
        guard !stopped else { return }
        if appDue { startAppUpdateCheck(silent: true) }
        if kernelDue { startKernelUpdateCheck(interactive: false) }
    }

    private func soakTick() {
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        lock.lock(); let running = coreRunning; lock.unlock()
        let sample = SoakStore.makeSample(core: running, crashBytes: SoakStore.crashBytes(userData: userData), nowMs: nowMs)
        _ = SoakStore.appendSample(path: SoakStore.statePath(userData), sample: sample, nowMs: nowMs)
    }

    func uiAppear() {
        lock.lock(); visibleCount += 1; lock.unlock()
        metricsQueue.async { [weak self] in self?.pollMetrics(force: true) }
    }

    func uiDisappear() {
        lock.lock(); if visibleCount > 0 { visibleCount -= 1 }; lock.unlock()
    }

    /// 连接页可见性：页面出现时复用同一个 2 秒 metrics 轮询刷新连接明细，页面离开即停止，避免额外定时器与重复请求
    func setConnectionsVisible(_ on: Bool) {
        lock.lock(); connectionsPageVisible = on; lock.unlock()
        if on {
            metricsQueue.async { [weak self] in self?.pollMetrics(force: true) }
        } else {
            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                if !self.activity.rows.rows.isEmpty { self.activity.rows.rows = [] }
                if self.activity.rate.connections != 0 { self.activity.rate.connections = 0 }
            }
        }
    }

    /// 立即刷新一次实时连接（规则保存/断开后调用，不等待下一个 2 秒周期）
    func refreshConnectionsNow() {
        metricsQueue.async { [weak self] in self?.pollMetrics(force: true) }
    }

    /// 显式退出（⌘Q / 菜单「退出」）：停内核并还原系统代理；关窗口不走这里，网络持续不断
    /// 主线程兜底强制清理：引擎串行队列被长任务（guardTick 里的 networksetup 调用等）占住时，
    /// shutdownForQuit 排队等不到；此时必须在 .terminateNow 之前直接停内核/Studio、还原系统代理，绝不留孤儿。
    func forceQuitCleanup() {
        AppLog.log("forceQuitCleanup: begin")
        lock.lock(); terminating = true; wantConnected = false; guardRunning = false; lock.unlock()
        flowSampler?.cancelAtQuit()
        stopPersistentWorker()
        // 1) 最优先：停内核 + 退 Studio（必须快，绝不能被 networksetup 的 15 秒超时拖死）
        _ = HelperBridge.command("STOP", timeout: 4)
        stopStaleCoreProcesses()
        if let p = childProc, p.isRunning { p.terminate(); Thread.sleep(forTimeInterval: 0.3); if p.isRunning { kill(p.processIdentifier, SIGKILL) } }
        _ = updateSettings(["nativeConnected": false])
        let studioSock = userData + "/studio.sock"
        if FileManager.default.fileExists(atPath: studioSock) {
            _ = sendSimpleCommand(socketPath: studioSock, line: "QUIT", timeout: 1.5)
        }
        _ = Shell.run("/usr/bin/pkill", ["-TERM", "-f", "^" + EnvPaths.studioBinary + " --studio"], timeout: 3)
        // 2) 还原系统代理：独立线程限时等待 3 秒（系统负载高时 networksetup 可能 15 秒不返回，
        //    绝不能因此让退出卡死或留下内核/Studio 孤儿）
        if self.needsSystemProxyRestore() {
            let sem = DispatchSemaphore(value: 0)
            DispatchQueue.global(qos: .utility).async { [weak self] in
                _ = self?.restoreSysProxy()
                sem.signal()
            }
            let waited = sem.wait(timeout: .now() + 5)
            AppLog.log("forceQuitCleanup: restore waited=\(waited == .success)")
            if waited == .timedOut { AppLog.log("forceQuitCleanup: restore timed out; detached proxy guard will finish restore") }
        } else {
            AppLog.log("forceQuitCleanup: system proxy untouched, skip restore")
        }
        if HelperBridge.status().ksEnabled { _ = HelperBridge.command("KILLSWITCH 0", timeout: 3) }
        let deadline = Date().addingTimeInterval(2)
        let ports = [mixedPort(), ControllerHTTP.controllerPort]
        while Date() < deadline && ports.contains(where: { isTcpPortBusy($0) }) { Thread.sleep(forTimeInterval: 0.1) }
        AppLog.log("forceQuitCleanup: done")
    }

    func shutdownForQuit(completion: @escaping () -> Void) {
        lock.lock()
        terminating = true
        wantConnected = false
        guardRunning = false
        let gt = guardTimer
        guardTimer = nil
        lock.unlock()
        gt?.cancel()
        flowSampler?.cancelAtQuit()
        stopPersistentWorker()
        AppLog.log("shutdownForQuit: begin")
        let s = settings()
        let tunOn = ((s["tun"] as? [String: Any])?["enable"] as? Bool) ?? false
        let needRestore = needsSystemProxyRestore()
        let restoreSem = DispatchSemaphore(value: 0)
        if needRestore {
            // 还原不依赖引擎串行队列：队列可能正被测速/守卫的长任务占用，退出必须独立线程立刻执行
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                let ok = self?.restoreSysProxy() ?? false
                AppLog.log("shutdownForQuit: restore finished ok=\(ok)")
                restoreSem.signal()
            }
        } else {
            AppLog.log("shutdownForQuit: system proxy untouched, skip restore")
            restoreSem.signal()
        }
        // 退出高级工具箱走异步：socket 发 QUIT，再异步 TERM，绝不在退出主路径上等子进程
        let studioSock = userData + "/studio.sock"
        let studioBin = EnvPaths.studioBinary
        DispatchQueue.global(qos: .utility).async {
            if FileManager.default.fileExists(atPath: studioSock) {
                _ = self.sendSimpleCommand(socketPath: studioSock, line: "QUIT", timeout: 0.2)
            }
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/pkill")
            p.arguments = ["-TERM", "-f", "^" + studioBin + " --studio"]
            p.standardInput = FileHandle.nullDevice
            p.standardOutput = FileHandle.nullDevice
            p.standardError = FileHandle.nullDevice
            try? p.run()
        }
        RemoteLinkManager.shared.stop()
        controlServer?.stop()
        // 等还原完成后再停内核：清空系统代理（含地址端口清空）正常 0.5–2 秒完成；系统负载高时进程先退，独立守护会继续清空代理
        let waited = restoreSem.wait(timeout: .now() + 4.2)
        if waited == .timedOut {
            AppLog.log("shutdownForQuit: restore still running; proxy guard will finish after exit")
        }
        // 停本应用内核：直接按 PID 发信号，不创建 ps/networksetup 子进程
        lock.lock(); let cpid = corePid; lock.unlock()
        let saved = cpid > 0 ? cpid : readSavedPid()
        if saved > 0 && pidAlive(saved) {
            kill(saved, SIGTERM)
            let dl = Date().addingTimeInterval(0.25)
            while Date() < dl && pidAlive(saved) { Thread.sleep(forTimeInterval: 0.03) }
            if pidAlive(saved) { kill(saved, SIGKILL) }
        }
        if let p = childProc, p.isRunning {
            kill(p.processIdentifier, SIGKILL)
            childProc = nil
        }
        if tunOn {
            DispatchQueue.global(qos: .utility).async { _ = HelperBridge.command("STOP", timeout: 4) }
        }
        savePid(0)
        _ = updateSettings(["nativeConnected": false, "sysProxyOn": false])
        lock.lock()
        coreRunning = false
        corePid = 0
        sysProxyOn = false
        lock.unlock()
        if lockFD >= 0 { close(lockFD); lockFD = -1 }
        AppLog.log("shutdownForQuit: done waited=\(waited == .success)")
        completion()
    }

    // MARK: - 连接 / 断开 / 重启

    func setConnected(_ on: Bool, completion: ((Bool, String) -> Void)? = nil) {
        queue.async {
            let ok: Bool
            if on { ok = self.connectInternal() } else { self.disconnectInternal(clearPreference: true); ok = true }
            DispatchQueue.main.async { completion?(ok, self.lastErrorSnapshot()) }
        }
    }

    private func lastErrorSnapshot() -> String {
        lock.lock(); defer { lock.unlock() }
        return lastError
    }

    private func coreRunningSnapshot() -> Bool {
        lock.lock(); defer { lock.unlock() }
        return coreRunning
    }

    private func connectInternal() -> Bool {
        lock.lock()
        if terminating { lock.unlock(); return false }
        wantConnected = true
        guardRunning = true
        lock.unlock()
        let s = updateSettings(["nativeConnected": true])
        let tunOn = ((s["tun"] as? [String: Any])?["enable"] as? Bool) ?? false
        // sysProxyOn 由启动策略（自动接管）或用户手动开关决定；applyPostCoreConnectedState 按它写入/跳过系统代理
        guardSuppressUntil = Date().timeIntervalSince1970 + 45
        setBusy("正在连接…")
        defer { setBusy("") }

        ensureGeo()
        // 已在外部运行的同内核若控制器可达则直接接管，避免重复 spawn
        let v0 = ControllerHTTP.jsonObject("GET", "/version", timeout: 2.5)
        let expectedKernel = kernelKind()
        if v0 != nil {
            let runningComm = coreCommandName()
            let matches = expectedKernel == "sing-box" ? runningComm.contains("sing-box") : runningComm.contains("mihomo")
            if matches {
                lock.lock(); coreRunning = true; corePid = findCorePid() > 0 ? findCorePid() : readSavedPid(); coreVersion = ((v0?["version"] as? String) ?? ""); lock.unlock()
                savePid(corePid)
                applyPostCoreConnectedState(s, tunOn: tunOn)
                scheduleSmartPickIfNeeded()
                return true
            }
        }

        // 需要拉起内核：配置缺失或内核类型变更时先跑一次性 worker 生成并预校验
        if !FileManager.default.fileExists(atPath: configFilePath()) {
            if !runWorkerWrite(["rebuild"], timeout: 120) { return false }
        }
        // 清理残留的同 userData 内核（旧进程/切换内核/控制器不可达），避免占住 mixed/controller 端口导致新内核被误判启动失败
        stopStaleCoreProcesses()
        let started = tunOn ? startCoreViaHelper() : startCoreDirect()
        if !started {
            if !tunOn { _ = restoreSysProxy() }
            updateSysProxyAndCoreFlags()
            return false
        }
        // 1300+ 节点配置冷启动加载 geosite 约 9-15s，等待上限需留足余量，否则会把刚起好的内核杀掉并触发守卫重启
        let ready = waitForCore(timeout: 35, helperExpected: tunOn)
        lock.lock(); let aborted = terminating; lock.unlock()
        if aborted {
            if tunOn { _ = HelperBridge.command("STOP", timeout: 6) } else { stopDirectChild() }
            lock.lock(); coreRunning = false; corePid = 0; sysProxyActive = false; tunActive = false; lock.unlock()
            savePid(0)
            _ = restoreSysProxy()
            return false
        }
        if !ready {
            // 启动失败绝不能留下半活的内核进程，更不能让系统代理继续指向它
            if tunOn { _ = HelperBridge.command("STOP", timeout: 6) } else { stopDirectChild() }
            lock.lock()
            coreRunning = false
            corePid = 0
            sysProxyActive = false
            tunActive = false
            lastError = "内核启动后控制器未就绪，已停止内核并还原系统代理"
            lastAction = "start-failed"
            lock.unlock()
            savePid(0)
            _ = restoreSysProxy()
            publishFlags(lastErr: "内核启动后控制器未就绪，已停止内核并还原系统代理")
            refreshUIFlags()
            return false
        }
        corePid = tunOn ? helperCorePid() : (corePid > 0 ? corePid : findCorePid())
        savePid(corePid)
        applyPostCoreConnectedState(loadSettingsAfter(), tunOn: tunOn)
        lock.lock()
        lastAction = "connected"
        lastError = ""
        lock.unlock()
        publishFlags(lastErr: "")
        AppLog.log("connected corePid=\(corePid) tun=\(tunOn)")
        scheduleSmartPickIfNeeded()
        return true
    }

    private func loadSettingsAfter() -> [String: Any] { settings() }


    /// 读取设置中的断网保护开关（兼容 Bool 与 {enable: Bool} 两种形态）
    private func killSwitchWantedFromSettings() -> Bool {
        let ks = settings()["killSwitch"]
        if let b = ks as? Bool { return b }
        if let d = ks as? [String: Any] { return (d["enable"] as? Bool) ?? false }
        return false
    }

    /// 对齐 pf 级 TUN 断网保护：TUN 开启且断网保护开启 → KILLSWITCH 1；其余情况解除。
    /// helperd 负责写入/清理 anchor 规则与 pf 引用，原生壳不再绕过它直接改 pf。
    private func syncTunKillSwitch(tunOn: Bool) {
        let hs = HelperBridge.status()
        guard hs.ok else { return }
        // 只有 TUN 路由确实接管系统流量时才允许开启 pf 断网保护；TUN 没起来就开保护会把整台电脑锁成断网
        let want = tunOn && killSwitchWantedFromSettings()
        if want {
            if !hs.ksEnabled || !hs.ksActive {
                let r = HelperBridge.command("KILLSWITCH 1", timeout: 6)
                let ok = (r?.first ?? "") == "OK"
                AppLog.log("tun-killswitch: enable ok=\(ok)")
                if !ok { lastError = "TUN 断网保护启用失败" }
            }
        } else if hs.ksEnabled || hs.ksActive {
            let r = HelperBridge.command("KILLSWITCH 0", timeout: 6)
            AppLog.log("tun-killswitch: disable ok=\((r?.first ?? "") == "OK")")
        }
        let active = HelperBridge.status().ksActive
        notifyUI { [weak self] in self?.assignIfChanged(\.uiKillswitchActive, active) }
    }

    private func applyPostCoreConnectedState(_ s: [String: Any], tunOn: Bool) {
        if let v = ControllerHTTP.jsonObject("GET", "/version", timeout: 4) {
            lock.lock(); coreVersion = ((v["version"] as? String) ?? ""); coreRunning = true; lock.unlock()
        }
        if tunOn {
            lock.lock()
            let savedBefore = (self.settings()["sysProxyBeforeTun"] as? Bool) ?? false
            let prevSP = savedBefore || sysProxyOn
            sysProxyOn = false
            lock.unlock()
            _ = updateSettings(["sysProxyOn": false, "sysProxyBeforeTun": prevSP])
            // TUN 开启前先把可能残留的系统代理还原掉，避免双重代理
            if proxyActiveAny() {
                _ = restoreSysProxy()
            }
            let actualTunActive = waitForTunActive(timeout: 6)
            lock.lock()
            proxyRestores += 1
            sysProxyActive = false
            tunActive = actualTunActive
            egressProxySuspended = false
            lock.unlock()
        } else {
            // 用户本次运行中显式开启过系统代理才写入；否则只拉起本地代理端口，绝不改 macOS 网络代理设置
            lock.lock()
            let userWantsSysProxy = sysProxyOn
            tunActive = false
            egressProxySuspended = false
            lock.unlock()
            if userWantsSysProxy {
                let ok = SysProxyManager.shared.apply(port: sysProxyApplyPort())
                lock.lock()
                sysProxyActive = ok || SysProxyManager.shared.ownProxyActive(sysProxyApplyPort())
                if !sysProxyActive { lastError = "系统代理写入失败，请在网络设置中检查" }
                lock.unlock()
            } else {
                // 仅读取真实状态做展示，不写入任何系统设置（用户手工把系统代理指到本机端口时仍如实显示）
                let actualOwn = SysProxyManager.shared.ownProxyActiveAny(allOwnProxyPorts())
                lock.lock(); sysProxyActive = actualOwn; lock.unlock()
                AppLog.log("connected local-only port=\(mixedPort()) sysProxyTouched=false")
            }
        }
        syncTunKillSwitch(tunOn: tunOn && tunActive)
        syncNodeAndModeFromCore()
        refreshExitIp(force: true)
        publishFlags(lastErr: lastErrorSnapshot())
        refreshUIFlags()
    }

    func disconnectInternal(clearPreference: Bool) {
        if clearPreference {
            _ = updateSettings(["nativeConnected": false])
            lock.lock(); wantConnected = false; guardRunning = false; lock.unlock()
        }
        setBusy("正在断开…")
        defer { setBusy("") }
        // 1. 先还原系统代理，再停内核：系统尽快回到直连/原有代理，不留下指向死端口的窗口
        let s = settings()
        let tunOn = ((s["tun"] as? [String: Any])?["enable"] as? Bool) ?? false
        let needRestore = needsSystemProxyRestore()
        var restored = true
        if needRestore {
            restored = restoreSysProxy()
        } else {
            AppLog.log("disconnect: system proxy untouched, skip restore")
        }
        // 2. 停内核（helper / 直连子进程）
        if tunOn || HelperBridge.status().coreAlive {
            _ = HelperBridge.command("STOP", timeout: 6)
        }
        stopDirectChild()
        // 3. 清理断网保护 pf 锚点（若曾启用 killswitch）
        if HelperBridge.status().ksEnabled {
            _ = HelperBridge.command("KILLSWITCH 0", timeout: 6)
        }
        notifyUI { [weak self] in self?.assignIfChanged(\.uiKillswitchActive, false) }
        lock.lock()
        coreRunning = false
        corePid = 0
        coreVersion = ""
        sysProxyActive = needRestore ? proxyActiveAny() : false
        tunActive = false
        lastAction = "disconnected"
        if !restored && sysProxyActive { lastError = "系统代理还原异常" }
        lock.unlock()
        savePid(0)
        _ = updateSettings(["sysProxyOn": false])
        lock.lock(); sysProxyOn = false; lock.unlock()
        publishFlags(lastErr: restored ? "" : "系统代理还原异常")
        refreshUIFlags()
        notifyUI {
            self.uiSysProxyOn = false
            self.uiSysProxyActive = false
        }
        AppLog.log("disconnected restored=\(restored)")
        if !restored { scheduleProxyRestoreRetry(attempt: 1) }
    }

    /// 断开/关闭系统代理时若 networksetup 被高负载拖到超时：应用仍在前台也持续补做还原，绝不让浏览器一直指着死端口。
    private func scheduleProxyRestoreRetry(attempt: Int) {
        guard attempt <= 6 else { return }
        queue.asyncAfter(deadline: .now() + Double(attempt) * 3) { [weak self] in
            guard let self = self else { return }
            let s = self.settings()
            let tunOn = ((s["tun"] as? [String: Any])?["enable"] as? Bool) ?? false
            if tunOn || ((s["sysProxyOn"] as? Bool) ?? false) { return }
            let ok = self.restoreSysProxy()
            if !ok {
                self.scheduleProxyRestoreRetry(attempt: attempt + 1)
                return
            }
            self.lock.lock(); self.sysProxyActive = false; self.lastError = ""; self.lock.unlock()
            self.refreshUIFlags()
            self.publishFlags(lastErr: "")
            AppLog.log("disconnected proxy restore retry succeeded attempt=\(attempt)")
        }
    }

    private func setBusy(_ text: String) {
        lock.lock(); busyLabel = text; lock.unlock()
        notifyUI { [weak self] in
            guard let self = self else { return }
            if self.uiBusy != text { self.uiBusy = text }
        }
    }

    /// 仅当值真实变化时才写入 @Published：守卫/状态对账频繁调用 refreshUIFlags 时，
    /// 不再把整棵 SwiftUI 视图树无意义地全部标记失效。
    private func assignIfChanged<T: Equatable>(_ keyPath: ReferenceWritableKeyPath<NativeEngine, T>, _ value: T) {
        if self[keyPath: keyPath] != value { self[keyPath: keyPath] = value }
    }

    /// 首页当前节点延迟：只在实测成功后发布，切换节点/探测失败时清零，避免展示上一个节点的过期延迟。
    private func publishCurrentDelay(_ ms: Int) {
        let v = max(0, ms)
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if self.uiCurrentDelay != v { self.uiCurrentDelay = v }
        }
    }

    private func refreshUIFlags() {
        lock.lock()
        let cr = coreRunning, cp = Int(corePid), cv = coreVersion, m = mode, nd = currentNode, g = groupNow
        let sp = sysProxyOn, sa = sysProxyActive, te = tunEnabled, ta = tunActive, er = lastError, la = lastAction, ex = exitIp
        lock.unlock()
        let k = kernelKind()
        let pin = ((self.settings()["pinnedNode"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let stack = ((self.settings()["tun"] as? [String: Any])?["stack"] as? String) ?? "mixed"
        let mp = mixedPort()
        notifyUI { [weak self] in
            guard let self = self else { return }
            self.assignIfChanged(\.uiCoreRunning, cr)
            self.assignIfChanged(\.uiCorePid, cp)
            self.assignIfChanged(\.uiCoreVersion, cv)
            self.assignIfChanged(\.uiMode, m)
            self.assignIfChanged(\.uiCurrentNode, nd)
            self.assignIfChanged(\.uiPinnedNode, pin)
            self.assignIfChanged(\.uiGroupNow, g)
            self.assignIfChanged(\.uiKernel, k)
            self.assignIfChanged(\.uiSysProxyOn, sp)
            self.assignIfChanged(\.uiSysProxyActive, sa)
            self.assignIfChanged(\.uiTunEnabled, te)
            self.assignIfChanged(\.uiTunActive, ta)
            self.assignIfChanged(\.uiTunStack, stack)
            self.assignIfChanged(\.uiMixedPort, mp)
            self.assignIfChanged(\.uiExitIp, ex)
            self.assignIfChanged(\.uiLastError, er)
            self.assignIfChanged(\.uiLastAction, la)
            // 连接状态以本地内核是否在跑为准：本地端口模式（不改系统代理）同样算已连接
            self.assignIfChanged(\.uiConnected, cr)
        }
    }

    private func publishFlags(lastErr: String) {
        lock.lock()
        if !lastErr.isEmpty { lastError = lastErr }
        lock.unlock()
        refreshUIFlags()
    }

    private func updateSysProxyAndCoreFlags() {
        refreshUIFlags()
    }

    // MARK: - 内核进程托管（直接子进程 或 特权 helper TUN）

    private func directConfigPath() -> String {
        return userData + (kernelKind() == "sing-box" ? "/config-direct.json" : "/config-direct.yaml")
    }

    /// 生成普通内核专用配置（控制器端口与 root 内核错开，并强制关闭 TUN 段）：
    /// 即使上次遗留的 config.yaml 仍带 tun.enable=true，普通用户内核也绝不会尝试拉起 TUN 导致启动失败。
    private func writeDirectConfig() -> String {
        let src = configFilePath()
        guard let raw = try? String(contentsOfFile: src, encoding: .utf8) else { return src }
        let p = ControllerHTTP.directControllerPort
        var out = raw
        if kernelKind() == "sing-box" {
            out = raw.replacingOccurrences(of: "127.0.0.1:\(ControllerHTTP.helperControllerPort)", with: "127.0.0.1:\(p)")
            if var obj = (try? JSONSerialization.jsonObject(with: Data(out.utf8))) as? [String: Any],
               var tun = obj["tun"] as? [String: Any] {
                tun["enable"] = false
                tun["enabled"] = false
                obj["tun"] = tun
                if let d = try? JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys]),
                   let s = String(data: d, encoding: .utf8) { out = s }
            }
        } else {
            var lines = raw.components(separatedBy: "\n")
            var replaced = false
            var inTun = false
            for i in lines.indices {
                let line = lines[i]
                if line.trimmingCharacters(in: .whitespaces).hasPrefix("external-controller:") {
                    lines[i] = "external-controller: 127.0.0.1:\(p)"
                    replaced = true
                    continue
                }
                // 顶层键（无缩进）判断 tun: 段；段内缩进行关闭 enable
                if !line.hasPrefix(" ") && !line.hasPrefix("\t") {
                    inTun = line.trimmingCharacters(in: .whitespaces).hasPrefix("tun:")
                } else if inTun {
                    let t = line.trimmingCharacters(in: .whitespaces)
                    if t == "enable: true" || t == "enable: yes" {
                        lines[i] = line.replacingOccurrences(of: "enable: true", with: "enable: false")
                            .replacingOccurrences(of: "enable: yes", with: "enable: false")
                    }
                }
            }
            out = lines.joined(separator: "\n")
            if !replaced { out += "\nexternal-controller: 127.0.0.1:\(p)\n" }
        }
        let dst = directConfigPath()
        do {
            try out.write(toFile: dst, atomically: true, encoding: .utf8)
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: dst)
            return dst
        } catch {
            return src
        }
    }

    private func startCoreDirect() -> Bool {
        // 普通内核请求一律走非 root 专用控制器端口，避免与 root helper 内核的 9090 TIME_WAIT 冲突
        ControllerHTTP.setActivePort(ControllerHTTP.directControllerPort)
        // 已有存活内核时直接复用，绝不重复拉起第二个实例争抢同一个 mixed/controller 端口
        if let existing = childProc, existing.isRunning {
            lock.lock(); corePid = existing.processIdentifier; coreRunning = true; lock.unlock()
            return true
        }
        let bin = coreBinPath()
        let cfg = writeDirectConfig()
        let home = userData
        guard FileManager.default.fileExists(atPath: bin) else {
            lock.lock(); lastError = "内核二进制不存在：" + bin; lock.unlock()
            return false
        }
        let logPath = userData + "/core-native.log"
        let fm = FileManager.default
        if let attrs = try? fm.attributesOfItem(atPath: logPath), let sz = attrs[.size] as? Int, sz > 5 * 1024 * 1024 {
            try? fm.removeItem(atPath: logPath)
        }
        if !fm.fileExists(atPath: logPath) {
            fm.createFile(atPath: logPath, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: bin)
        if kernelKind() == "sing-box" {
            p.arguments = ["-D", home, "-c", cfg, "run"]
        } else {
            p.arguments = ["-d", home, "-f", cfg]
        }
        // Go 内核堆上限：64MiB 低于 1242 节点配置的真实存活堆，会触发持续 GC 抖动（实测单核吃满一个 CPU、启动 22s+、等待超时后重复拉起内核并拖垮网络）。
        // 保留软上限但给足工作集（384MiB），只回收临时对象，不把运行时逼进无休止 GC。
        var env = ProcessInfo.processInfo.environment
        env["GOMEMLIMIT"] = env["GOMEMLIMIT"] ?? "384MiB"
        env["GOGC"] = env["GOGC"] ?? "100"
        p.environment = env
        if let fh = FileHandle(forWritingAtPath: logPath) {
            _ = try? fh.seekToEnd()
            p.standardOutput = fh
            p.standardError = fh
        }
        p.terminationHandler = { [weak self] proc in
            guard let self = self else { return }
            self.queue.async {
                if self.childProc === proc {
                    self.childProc = nil
                    self.lock.lock()
                    self.coreRunning = false
                    self.corePid = 0
                    self.lock.unlock()
                    try? FileManager.default.removeItem(atPath: self.pidFilePath)
                    self.refreshUIFlags()
                }
            }
        }
        do {
            try p.run()
            childProc = p
            corePid = p.processIdentifier
            lock.lock(); corePid = p.processIdentifier; lock.unlock()
            savePid(p.processIdentifier)
            return true
        } catch {
            lock.lock(); lastError = "启动内核失败：" + String(describing: error); lock.unlock()
            return false
        }
    }

    /// 本机是否还有 TCP 端口在监听（用于确认旧内核让出端口后再拉新内核）
    private func isTcpPortBusy(_ port: Int) -> Bool {
        guard port > 0 && port < 65536 else { return false }
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        if fd < 0 { return false }
        defer { close(fd) }
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = in_port_t(UInt16(port).bigEndian)
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        let rc = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        return rc == 0
    }

    /// 精确回收本应用 userData 目录的旧 mihomo/sing-box 进程（含脱离句柄的残留进程），再等待 mixed/controller 端口释放。
    /// 只匹配命令行同时包含本应用 userData 与 config.yaml / config.json 的进程，绝不误伤其他实例或其它应用的内核。
    private func stopStaleCoreProcesses() {
        let markerA = userData + "/config.yaml"
        let markerB = userData + "/config.json"
        let ps = Shell.run("/bin/ps", ["-axo", "pid=,command="], timeout: 5).stdout
        var killed: [Int32] = []
        for raw in ps.components(separatedBy: "\n") {
            let t = raw.trimmingCharacters(in: .whitespaces)
            guard let firstSpace = t.firstIndex(of: " "), let pid = Int32(t[..<firstSpace].trimmingCharacters(in: .whitespaces)) else { continue }
            if pid == getpid() { continue }
            let cmd = String(t[firstSpace...])
            let isCore = cmd.contains("mihomo") || cmd.contains("sing-box")
            guard isCore, (cmd.contains(markerA) || cmd.contains(markerB)) else { continue }
            kill(pid, SIGTERM)
            killed.append(pid)
        }
        if !killed.isEmpty {
            let deadline = Date().addingTimeInterval(1.5)
            while Date() < deadline && killed.contains(where: { pidAlive($0) }) { Thread.sleep(forTimeInterval: 0.05) }
            for pid in killed where pidAlive(pid) { kill(pid, SIGKILL) }
        }
    }

    private func stopDirectChild() {
        if let p = childProc, p.isRunning {
            let pid = p.processIdentifier
            p.terminate()
            // mihomo 收到 SIGTERM 通常 0.2–0.5s 内退出；最多等 0.9s，超时立即 SIGKILL，
            // 避免 TUN 切换时在旧内核优雅退出上白等 2 秒以上（进程不写状态文件，强杀安全）
            let deadline = Date().addingTimeInterval(0.9)
            while p.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
            if p.isRunning { kill(pid, SIGKILL) }
            childProc = nil
        } else {
            // 接管的外部进程或脱离句柄：按 pid 文件精确回收（确认命令行含本应用配置路径）
            let saved = readSavedPid()
            if saved > 0 {
                let out = Shell.run("/bin/ps", ["-p", String(saved), "-o", "command="], timeout: 3).stdout
                if out.contains(configFilePath()) || out.contains(coreBinPath()) {
                    kill(saved, SIGTERM)
                    Thread.sleep(forTimeInterval: 0.4)
                    if pidAlive(saved) { kill(saved, SIGKILL) }
                }
            }
        }
        // 彻底停净：旧版本切换内核残留/外部复制的同 userData 内核进程也要回收，否则占住 mixed/controller 端口会让新内核起不来
        stopStaleCoreProcesses()
        // 等端口真正释放（最多 2 秒；进程已被 SIGKILL 兜底时端口通常 100ms 内释放）
        let ports = [mixedPort(), ControllerHTTP.controllerPort]
        let deadline = Date().addingTimeInterval(1.2)
        while Date() < deadline && ports.contains(where: { isTcpPortBusy($0) }) { Thread.sleep(forTimeInterval: 0.06) }
        savePid(0)
    }

    private func startCoreViaHelper() -> Bool {
        // root 内核始终使用 settings.controllerPort（9090）
        ControllerHTTP.setActivePort(ControllerHTTP.helperControllerPort)
        // 确保 helper 已安装且绑定当前内核 bin/home
        var hs = HelperBridge.status()
        let bound = hs.ok && HelperBridge.matches(bin: coreBinPath(), home: userData)
        if !hs.ok || hs.corePid < 0 || !bound {
            // helper 未运行、切换内核/更新内核或应用被移动后 bin/home 失配时，重装/更新 helper 配置（已在运行且匹配时不弹窗）
            AppLog.log("helper: binding check ok=\(hs.ok) bound=\(bound) bin=\(coreBinPath())")
            if runWorker(["install-helper"], timeout: 240) {
                Thread.sleep(forTimeInterval: 0.8)
            }
            hs = HelperBridge.status()
        }
        if !HelperBridge.alive() {
            lock.lock(); lastError = "特权助手未就绪，TUN 无法启动（可在高级工具箱中完成安装）"; lock.unlock()
            publishFlags(lastErr: lastErrorSnapshot())
            return false
        }
        if !HelperBridge.matches(bin: coreBinPath(), home: userData) {
            lock.lock(); lastError = "特权助手仍绑定旧内核或旧安装路径，已取消开启 TUN，请重新安装特权助手"; lock.unlock()
            publishFlags(lastErr: lastErrorSnapshot())
            return false
        }
        let pid = Int(getpid())
        guard let r = HelperBridge.command("START \(pid)", timeout: 15), r.first == "OK" else {
            lock.lock(); lastError = "助手启动 TUN 内核被拒绝"; lock.unlock()
            publishFlags(lastErr: lastErrorSnapshot())
            return false
        }
        // 等 helper 拉起 core 子进程：START 已确认 fork 后短时间存活，通常 <1 秒；不在这里空等 30 秒
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            let st = HelperBridge.status()
            if st.coreAlive && st.corePid > 0 {
                lock.lock(); corePid = Int32(st.corePid); lock.unlock()
                return true
            }
            Thread.sleep(forTimeInterval: 0.15)
        }
        return false
    }

    private func helperCorePid() -> Int32 {
        let st = HelperBridge.status()
        return st.coreAlive ? Int32(st.corePid) : 0
    }

    private func coreCommandName() -> String {
        let p = corePid > 0 ? corePid : readSavedPid()
        if p <= 0 { return "" }
        return Shell.run("/bin/ps", ["-p", String(p), "-o", "comm="], timeout: 3).stdout.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func waitForCore(timeout: Double, helperExpected: Bool = false) -> Bool {
        let started = Date()
        let deadline = started.addingTimeInterval(timeout)
        while Date() < deadline {
            let r = ControllerHTTP.request("GET", "/version", timeout: 1.5)
            if r.status == 200 { return true }
            // 内核进程已退出时立即返回失败，不能把「TUN 启动失败」拖成 75 秒断网等待
            if helperExpected {
                if Date().timeIntervalSince(started) > 0.5 {
                    let hs = HelperBridge.status()
                    if !hs.ok || !hs.coreAlive { return false }
                }
            } else if let p = childProc {
                if !p.isRunning { return false }
            }
            Thread.sleep(forTimeInterval: 0.15)
        }
        return false
    }

    /// TUN 路由接管确认：mihomo 创建 utun 与路由略晚于控制器就绪，轮询等待但设上限，不能只看 API enable 就当作系统已接管
    private func waitForTunActive(timeout: Double = 6) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if checkTunActive() { return true }
            if Date() >= deadline { break }
            Thread.sleep(forTimeInterval: 0.25)
        }
        return checkTunActive()
    }

    private func hotReloadOrRestart() -> Bool {
        if kernelKind() == "sing-box" {
            if HelperBridge.status().coreAlive {
                // root 提权内核不可由普通用户直接 SIGHUP（EPERM），走 helper STOP + START 重启
                return restartCoreInternal()
            }
            if corePid > 0 {
                ControllerHTTP.setActivePort(ControllerHTTP.directControllerPort)
                _ = writeDirectConfig()
                kill(corePid, SIGHUP)
            }
            Thread.sleep(forTimeInterval: 0.8)
            return waitForCore(timeout: 10)
        }
        // mihomo PUT /configs?force=true
        var cfg = configFilePath()
        let hs = HelperBridge.status()
        if hs.coreAlive && !(hs.ok && HelperBridge.matches(bin: coreBinPath(), home: userData)) {
            // 助手绑定的仍是旧内核/旧路径：热载会把新配置灌给旧内核，直接走重启并重装助手绑定
            AppLog.log("hot-reload: helper binding mismatch -> restart core")
            return restartCoreInternal()
        }
        if hs.coreAlive {
            ControllerHTTP.setActivePort(ControllerHTTP.helperControllerPort)
        } else {
            ControllerHTTP.setActivePort(ControllerHTTP.directControllerPort)
            cfg = writeDirectConfig()
        }
        let body = "{\"path\":\"\(cfg)\"}"
        let r = ControllerHTTP.request("PUT", "/configs?force=true", body: body, contentType: "application/json", timeout: 20)
        if r.status == 204 || r.status == 200 {
            ControllerHTTP.invalidateCaches()
            applyPinnedNodeIfNeeded()
            return true
        }
        // 回退重启（原生壳控制，非 Studio 子进程）
        _ = restartCoreInternal()
        return waitForCore(timeout: 15)
    }

    private func restartCoreInternal() -> Bool {
        lastCoreRestartAt = Date().timeIntervalSince1970
        guardSuppressUntil = Date().timeIntervalSince1970 + 45
        let wasConnected = wantConnected
        _ = wasConnected
        let s = settings()
        let tunOn = ((s["tun"] as? [String: Any])?["enable"] as? Bool) ?? false
        if !tunOn {
            // 重启期间旧系统代理指向的内核端口即将失效：先还原系统代理，成功后按 sysProxyOn 再接管，避免浏览器断网
            _ = restoreSysProxy()
        }
        if tunOn || HelperBridge.status().coreAlive { _ = HelperBridge.command("STOP", timeout: 10) }
        stopDirectChild()
        corePid = 0
        let started = tunOn ? startCoreViaHelper() : startCoreDirect()
        if !started { return false }
        let ok = waitForCore(timeout: tunOn ? 20 : 15, helperExpected: tunOn)
        if ok {
            if tunOn { corePid = helperCorePid() } else if corePid <= 0 { corePid = findCorePid() }
            savePid(corePid)
            if !tunOn {
                lock.lock(); let spOn = sysProxyOn; lock.unlock()
                if spOn { _ = SysProxyManager.shared.apply(port: sysProxyApplyPort()) }
            }
            if tunOn {
                let ta = waitForTunActive(timeout: 6)
                lock.lock(); tunActive = ta; lock.unlock()
                syncTunKillSwitch(tunOn: ta)
            }
            syncNodeAndModeFromCore()
            publishFlags(lastErr: "")
        } else {
            // 重启失败：停掉未就绪的新内核并还原系统代理，避免浏览器继续指着死端口断网
            if tunOn || HelperBridge.status().coreAlive { _ = HelperBridge.command("STOP", timeout: 6) }
            stopDirectChild()
            lock.lock()
            coreRunning = false
            corePid = 0
            sysProxyActive = false
            tunActive = false
            lastError = "内核重启后控制器未就绪，已停止内核并还原系统代理"
            lastAction = "restart-failed"
            lock.unlock()
            savePid(0)
            _ = restoreSysProxy()
            publishFlags(lastErr: "内核重启后控制器未就绪，已停止内核并还原系统代理")
            refreshUIFlags()
        }
        return ok
    }

    func restartCore(completion: ((Bool) -> Void)? = nil) {
        queue.async {
            self.setBusy("正在重启内核…")
            let ok = self.restartCoreInternal()
            self.setBusy("")
            DispatchQueue.main.async { completion?(ok) }
        }
    }

    // MARK: - 控制器同步（模式 / 当前节点 / 出口 IP）

    private func selectorGroupName(proxies: [String: Any]?) -> String {
        let dict = proxies ?? [:]
        let groupTypes: Set<String> = ["Selector", "URLTest", "Fallback", "LoadBalance", "Relay"]
        // PROXY 是规则路由的主出站组，类型会随「智能选速」在 selector / url-test 之间切换；
        // 只要它存在就始终视为主组，否则会误取订阅里的其他选择组（导致界面显示与切换都落错组）。
        if let p = dict["PROXY"] as? [String: Any], let t = p["type"] as? String, groupTypes.contains(t) { return "PROXY" }
        for (k, v) in dict {
            if let obj = v as? [String: Any], let t = obj["type"] as? String, groupTypes.contains(t), k != "GLOBAL" { return k }
        }
        return "PROXY"
    }

    private func resolveNodeChain(_ proxies: [String: Any], group: String, now: String) -> (leaf: String, path: [String]) {
        var path: [String] = []
        var cur = now
        for _ in 0..<8 {
            if cur.isEmpty { break }
            path.append(cur)
            guard let obj = proxies[cur] as? [String: Any], obj["type"] as? String == "Selector" || obj["type"] as? String == "URLTest" || obj["type"] as? String == "Fallback" || obj["type"] as? String == "LoadBalance" else { break }
            let next = (obj["now"] as? String) ?? ""
            if next.isEmpty || next == cur { break }
            cur = next
        }
        let leaf = path.last ?? now
        _ = group
        return (leaf, path.isEmpty ? (now.isEmpty ? [] : [now]) : path)
    }

    private func syncNodeAndModeFromCore() {
        guard coreRunning || ControllerHTTP.request("GET", "/version", timeout: 2).status == 200 else { return }
        if let cfg = ControllerHTTP.jsonObject("GET", "/configs", timeout: 4), let m = cfg["mode"] as? String, !m.isEmpty {
            lock.lock(); mode = m; lock.unlock()
            _ = updateSettings(["mode": m])
        }
        if let p = ControllerHTTP.jsonObject("GET", "/proxies", timeout: 6) {
            let dict = p["proxies"] as? [String: Any] ?? [:]
            // 固定节点若已不存在（如旧订阅被删/节点改名），清掉僵死锁定，恢复自动选优，避免智能选优被永久跳过
            let pin = ((settings()["pinnedNode"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !pin.isEmpty {
                let info = dict[pin] as? [String: Any]
                let ptype = String((info?["type"] as? String) ?? "")
                let exists = info != nil && !proxyGroupTypes.contains(ptype) && !proxySpecialNames.contains(pin)
                if !exists {
                    _ = updateSettings(["pinnedNode": ""])
                    AppLog.log("pin: cleared stale pinnedNode \(pin)")
                }
            }
            let gName = selectorGroupName(proxies: dict)
            let grp = dict[gName] as? [String: Any] ?? [:]
            let now = (grp["now"] as? String) ?? ""
            let resolved = resolveNodeChain(dict, group: gName, now: now)
            lock.lock()
            groupNow = gName
            currentNode = resolved.leaf
            lock.unlock()
        }
        lock.lock()
        coreRunning = true
        if corePid <= 0 { corePid = readSavedPid() }
        lock.unlock()
        applyPinnedNodeIfNeeded()
        refreshUIFlags()
    }

    private func refreshCoreState() {
        let spActive = proxyActiveAny()
        let tunOn = ((settings()["tun"] as? [String: Any])?["enable"] as? Bool) ?? false
        let tunAct = checkTunActive()
        lock.lock()
        sysProxyActive = spActive
        tunEnabled = tunOn
        tunActive = tunAct
        lock.unlock()
        let v = ControllerHTTP.jsonObject("GET", "/version", timeout: 2.5)
        lock.lock()
        if let v = v {
            coreRunning = true
            coreVersion = ((v["version"] as? String) ?? "")
            if corePid <= 0 { corePid = readSavedPid() > 0 ? readSavedPid() : findCorePid() }
        } else {
            coreRunning = false
            corePid = 0
        }
        lock.unlock()
        if coreRunning { syncNodeAndModeFromCore() }
        refreshUIFlags()
    }

    private func checkTunActive() -> Bool {
        let st = HelperBridge.status()
        guard st.coreAlive else { return false }
        // mihomo 在 macOS 上以 1/2/4…/128/1 二分路由注入 TUN（default 路由仍留在物理网卡 en* 上），
        // 原先查 `route get default` 含 utun 导致 TUN 实际生效也误判为 false。
        let r = Shell.run("/usr/sbin/netstat", ["-rn", "-f", "inet"], timeout: 4)
        if r.status == 0 {
            for raw in r.stdout.components(separatedBy: "\n") {
                let cols = raw.split(separator: " ").map(String.init)
                guard cols.count >= 4 else { continue }
                let gw = cols[1]
                let iface = cols.first(where: { $0.hasPrefix("utun") }) ?? ""
                if !iface.isEmpty && (gw.hasPrefix("198.18.") || gw.hasPrefix("198.19.")) {
                    return true
                }
            }
        }
        return false
    }

    private func refreshExitIp(force: Bool = false) {
        guard coreRunning || wantConnected else { lock.lock(); exitIp = ""; exitProbing = false; lock.unlock(); return }
        let now = Date().timeIntervalSince1970
        lock.lock()
        let shouldProbe = force || (now - lastExitProbeAt > 60)
        if shouldProbe { exitProbing = true; lastExitProbeAt = now }
        lock.unlock()
        guard shouldProbe else { return }
        // 出口 IP 探测走外网、节点故障时单次最长 10s，绝不在引擎串行控制队列上同步阻塞（否则拖慢 TUN/开关机响应）
        DispatchQueue.global(qos: .utility).async { [weak self] in
            guard let self = self else { return }
            let ip = self.fetchExitIpViaProxy()
            self.lock.lock()
            self.exitIp = ip
            // 启动瞬间内核可能尚未就绪，首次探测失败后清零时间戳，让下一轮巡检尽快重试，而不是空 60 秒
            if ip.isEmpty { self.lastExitProbeAt = 0 }
            self.exitProbing = false
            self.lock.unlock()
            self.refreshUIFlags()
        }
    }

    private func fetchExitIpViaProxy() -> String {
        let cfg = URLSessionConfiguration.ephemeral
        let port = mixedPort()
        cfg.connectionProxyDictionary = [
            kCFNetworkProxiesHTTPEnable as String: 1,
            kCFNetworkProxiesHTTPProxy as String: "127.0.0.1",
            kCFNetworkProxiesHTTPPort as String: port,
            kCFNetworkProxiesHTTPSEnable as String: 1,
            kCFNetworkProxiesHTTPSProxy as String: "127.0.0.1",
            kCFNetworkProxiesHTTPSPort as String: port
        ]
        cfg.timeoutIntervalForRequest = 8
        cfg.timeoutIntervalForResource = 10
        let session = URLSession(configuration: cfg)
        defer { session.finishTasksAndInvalidate() }
        let sem = DispatchSemaphore(value: 0)
        let box = ExitBox()
        let task = session.dataTask(with: URLRequest(url: URL(string: "https://api.ipify.org")!)) { data, _, _ in
            box.ip = data.flatMap { String(data: $0, encoding: .utf8) }?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            sem.signal()
        }
        task.resume()
        _ = sem.wait(timeout: .now() + 11)
        return box.ip.count <= 45 ? box.ip : ""
    }

    final class ExitBox: @unchecked Sendable { var ip = "" }

    // MARK: - 30 秒健康自愈看门狗

    /// 30 秒健康守卫分两段：引擎队列只做状态判定与落地；/version、代理核验、netstat、/proxies 全放 guardQueue，
    /// 避免一次控制器超时或 TUN 检测把按钮操作堵在串行队列后面。
    private func guardTick() {
        RemoteLinkManager.shared.syncFromSettings(settings())
        lock.lock()
        let active = wantConnected
        let sysOn = sysProxyOn
        let tunOn = tunEnabled
        ticks += 1
        let tickNum = ticks
        lastCheckAt = nowMs()
        lock.unlock()
        guard active else {
            // 未连接时只做低频状态对账（不打扰外部代理），每 2 分钟核对一次，且探测不占用引擎队列
            if tickNum % 4 == 0 { refreshCoreStateAsync() }
            return
        }
        let needSync = tickNum % 2 == 1 || currentNodeNameSnapshot().isEmpty
        let curEmpty = currentNodeNameSnapshot().isEmpty
        guardQueue.async { [weak self] in
            guard let self = self else { return }
            let versionStatus = ControllerHTTP.request("GET", "/version", timeout: 4).status
            var ownAny = false
            var ownActiveSvc = true
            if versionStatus == 200 && !tunOn && sysOn {
                ownAny = self.proxyActiveAny()
                ownActiveSvc = SysProxyManager.shared.ownProxyOnActiveService(self.sysProxyApplyPort())
            }
            let tunAct = (versionStatus == 200 && tunOn) ? self.checkTunActive() : false
            var syncedMode: String? = nil
            var syncedGroup: String? = nil
            var syncedNode: String? = nil
            if versionStatus == 200 && needSync {
                if let cfg = ControllerHTTP.jsonObject("GET", "/configs", timeout: 4),
                   let m = cfg["mode"] as? String, !m.isEmpty { syncedMode = m }
                if let p = ControllerHTTP.jsonObject("GET", "/proxies", timeout: 5) {
                    let dict = p["proxies"] as? [String: Any] ?? [:]
                    let gName = self.selectorGroupName(proxies: dict)
                    let grp = dict[gName] as? [String: Any] ?? [:]
                    let now = (grp["now"] as? String) ?? ""
                    let resolved = self.resolveNodeChain(dict, group: gName, now: now)
                    syncedGroup = gName
                    syncedNode = resolved.leaf
                }
            }
            self.queue.async {
                self.applyGuardProbe(tickNum: tickNum, versionStatus: versionStatus, tunOn: tunOn, sysOn: sysOn, ownAny: ownAny, ownActiveSvc: ownActiveSvc, tunProbeActive: tunAct, syncedMode: syncedMode, syncedGroup: syncedGroup, syncedNode: syncedNode, wasEmptyNode: curEmpty)
            }
        }
    }

    /// 守卫探测结果统一回到引擎队列落地（串行修改核心/代理状态，不并发竞态）
    private func applyGuardProbe(tickNum: Int, versionStatus: Int, tunOn: Bool, sysOn: Bool, ownAny: Bool, ownActiveSvc: Bool, tunProbeActive: Bool, syncedMode: String?, syncedGroup: String?, syncedNode: String?, wasEmptyNode: Bool) {
        if versionStatus != 200 {
            let nowSec = Date().timeIntervalSince1970
            // 刚启动/正在切换 TUN 时控制器短暂不可达是正常过程，不能被守卫判成故障并重启内核
            if nowSec < guardSuppressUntil {
                guardFailStreak = 0
                if let node = syncedNode { lock.lock(); if !node.isEmpty { currentNode = node }; lock.unlock() }
                return
            }
            let hs = HelperBridge.status()
            let childAlive = childProc?.isRunning == true
            let pidAlive = self.findCorePid() > 0 || self.readSavedPid() > 0
            let coreProcessAlive = childAlive || pidAlive || (hs.ok && hs.coreAlive)
            let sinceRestart = nowSec - lastCoreRestartAt
            // 连续失败确认：进程还在但控制器超时要连续 3 次（约 90s）才重启；进程确实不在也要 2 次确认，避免瞬断误杀
            guardFailStreak += 1
            var proxyRestoredThisTick = false
            if guardFailStreak == 1 && !coreProcessAlive {
                // 仅在确认内核进程已不存在时才在首次失败即撤掉断网保护与本应用系统代理；
                // 进程仍存活时只可能是控制器短暂超时（系统高负载/刚启动），不能动系统代理，否则会把正常网络“守卫”成断网。
                if tunOn { syncTunKillSwitch(tunOn: false) }
                if sysOn && !tunOn {
                    let restored = restoreSysProxy()
                    lock.lock(); sysProxyActive = false; lock.unlock()
                    proxyRestoredThisTick = true
                    AppLog.log("guard: core process gone, restored system proxy ok=\(restored)")
                }
            }
            let neededFailures = coreProcessAlive ? 3 : 2
            // 指数退避：连续重启越多，冷却越长（120s→240s→…上限 30min；进程已死时从 30s 起）
            let baseCooldown: Double = coreProcessAlive ? 120 : 30
            let backoff = min(1800.0, baseCooldown * pow(2.0, Double(min(max(0, guardRestartStreak), 5))))
            let shouldRestart = guardFailStreak >= neededFailures && sinceRestart >= backoff
            AppLog.log("guard: /version status=\(versionStatus) processAlive=\(coreProcessAlive) failStreak=\(guardFailStreak)/\(neededFailures) sinceRestart=\(Int(sinceRestart))s backoff=\(Int(backoff))s -> \(shouldRestart ? "restart" : "observe")")
            if shouldRestart {
                // 已确认故障（进程在但连续 3 次控制器无响应 / 进程不在连续 2 次）：重启前先撤掉断网保护与系统代理，
                // 重启成功后会重新接管；瞬时超时不会走到这里。
                if tunOn { syncTunKillSwitch(tunOn: false) }
                if sysOn && !tunOn && !proxyRestoredThisTick {
                    let restored = restoreSysProxy()
                    lock.lock(); sysProxyActive = false; lock.unlock()
                    AppLog.log("guard: confirmed core failure, restored system proxy ok=\(restored)")
                }
                lastProbeFailed = false
                guardFailStreak = 0
                guardRestartStreak += 1
                lastCoreRestartAt = nowSec
                lock.lock()
                coreRestarts += 1
                lastAction = "restart-core"
                lastError = "内核无响应，已自动重启"
                lock.unlock()
                AppLog.log("guard: restarting core")
                _ = restartCoreInternal()
                refreshUIFlags()
            } else {
                lastProbeFailed = true
                lock.lock(); lastError = "控制器探测超时，已连续失败 \(guardFailStreak) 次，等待确认"; lock.unlock()
                refreshUIFlags()
            }
            return
        }
        lastProbeFailed = false
        guardFailStreak = 0
        let healthyNow = Date().timeIntervalSince1970
        lastGuardHealthyAt = healthyNow
        // 稳定运行 30 分钟后再清零连续重启计数，避免长期退避惩罚
        if guardRestartStreak > 0 && healthyNow - lastCoreRestartAt > 1800 { guardRestartStreak = 0 }

        if syncedMode != nil || syncedGroup != nil || syncedNode != nil {
            if let m = syncedMode {
                lock.lock(); mode = m; lock.unlock()
                _ = updateSettings(["mode": m])
            }
            if let g = syncedGroup, let n = syncedNode {
                lock.lock(); groupNow = g; currentNode = n; lock.unlock()
            }
            lock.lock(); coreRunning = true; if corePid <= 0 { corePid = readSavedPid() }; lock.unlock()
        }

        // 系统代理接管核验（切网/关 Wi-Fi 后自动重开）
        if !tunOn && sysOn {
            lock.lock(); let egressSuspended = egressProxySuspended; sysProxyActive = ownAny && !egressSuspended; lock.unlock()
            if egressSuspended {
                // 出口节点失效期间已主动撤下系统代理保命，绝不自动重新接管回去
                proxyReapplyStreak = 0
                lastProxyReapplyAt = 0
            } else if !ownActiveSvc {
                // 系统代理重写也要确认：连续 2 个守卫周期缺失才补，且指数退避（15s → 30s → … 上限 5min）
                proxyReapplyStreak += 1
                let nowSec = Date().timeIntervalSince1970
                let backoff = min(300.0, 15.0 * pow(2.0, Double(min(max(0, proxyReapplyStreak - 2), 5))))
                if proxyReapplyStreak >= 2 && nowSec - lastProxyReapplyAt >= backoff {
                    lastProxyReapplyAt = nowSec
                    let ok = SysProxyManager.shared.apply(port: sysProxyApplyPort())
                    lock.lock()
                    proxyReapplies += 1
                    proxyRestores += 1
                    sysProxyActive = ok || SysProxyManager.shared.ownProxyActive(sysProxyApplyPort())
                    lastAction = "reapply-proxy"
                    lastError = ""
                    lock.unlock()
                    if ok { proxyReapplyStreak = 0; lastProxyReapplyAt = 0 }
                    AppLog.log("guard: re-applied system proxy ok=\(ok)")
                }
            } else {
                proxyReapplyStreak = 0
                lastProxyReapplyAt = 0
            }
        }

        // TUN 状态对齐
        if tunOn {
            lock.lock(); tunActive = tunProbeActive; lock.unlock()
        }

        // 当前节点延迟探测与自动切换（每 30s 探测一次；出口失效时立即撤下系统代理并切到可用节点）
        if !currentNodeNameSnapshot().isEmpty {
            probeQueue.async { [weak self] in self?.probeCurrentNodeAndSwitchIfDead() }
        }

        refreshExitIp()
        refreshUIFlags()
    }

    /// 未连接时的低频对账：网络探测在 guardQueue，结果回引擎队列落地
    private func refreshCoreStateAsync() {
        guardQueue.async { [weak self] in
            guard let self = self else { return }
            let spActive = self.proxyActiveAny()
            let s = self.settings()
            let tunOn = ((s["tun"] as? [String: Any])?["enable"] as? Bool) ?? false
            let tunAct = tunOn ? self.checkTunActive() : false
            let v = ControllerHTTP.jsonObject("GET", "/version", timeout: 2.5)
            var syncedMode: String? = nil
            var syncedGroup: String? = nil
            var syncedNode: String? = nil
            if v != nil {
                if let cfg = ControllerHTTP.jsonObject("GET", "/configs", timeout: 4),
                   let m = cfg["mode"] as? String, !m.isEmpty { syncedMode = m }
                if let p = ControllerHTTP.jsonObject("GET", "/proxies", timeout: 5) {
                    let dict = p["proxies"] as? [String: Any] ?? [:]
                    let gName = self.selectorGroupName(proxies: dict)
                    let grp = dict[gName] as? [String: Any] ?? [:]
                    let now = (grp["now"] as? String) ?? ""
                    let resolved = self.resolveNodeChain(dict, group: gName, now: now)
                    syncedGroup = gName
                    syncedNode = resolved.leaf
                }
            }
            self.queue.async {
                self.lock.lock()
                self.sysProxyActive = spActive
                self.tunEnabled = tunOn
                self.tunActive = tunAct
                if let v = v {
                    self.coreRunning = true
                    self.coreVersion = ((v["version"] as? String) ?? "")
                    if self.corePid <= 0 { self.corePid = self.readSavedPid() > 0 ? self.readSavedPid() : self.findCorePid() }
                } else {
                    self.coreRunning = false
                    self.corePid = 0
                }
                self.lock.unlock()
                if let m = syncedMode {
                    self.lock.lock(); self.mode = m; self.lock.unlock()
                    _ = self.updateSettings(["mode": m])
                }
                if let g = syncedGroup, let n = syncedNode {
                    self.lock.lock(); self.groupNow = g; self.currentNode = n; self.lock.unlock()
                }
                self.refreshUIFlags()
            }
        }
    }

    private func currentNodeNameSnapshot() -> String {
        lock.lock(); defer { lock.unlock() }
        return currentNode
    }

    private func lastActionSnapshot() -> String {
        lock.lock(); defer { lock.unlock() }
        return lastAction
    }

    private func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

    private func delayOf(_ name: String, timeoutMs: Int = 8000) -> Int {
        let u = "https://www.gstatic.com/generate_204"
        let path = "/proxies/\(ControllerHTTP.urlEncode(name))/delay?url=\(ControllerHTTP.urlEncode(u))&timeout=\(timeoutMs)"
        // 请求超时比内核 delay 的 timeout 多预留 2.5s：WireGuard / OpenVPN / MASQUE 冷启动握手可能超过 4s
        let r = ControllerHTTP.request("GET", path, timeout: Double(timeoutMs) / 1000.0 + 2.5)
        guard r.status == 200, let obj = (try? JSONSerialization.jsonObject(with: r.data)) as? [String: Any], let d = (obj["delay"] as? Int) ?? (obj["delay"] as? NSNumber)?.intValue else {
            // 批量测速时失败是可预期的常态；逐节点同步写日志会在上千节点测速时引发磁盘/锁竞争，汇总日志在批次结束时写一次
            return -1
        }
        return d > 0 ? d : -1
    }

    private func probeCurrentNodeAndSwitchIfDead() {
        var cur = currentNodeNameSnapshot()
        // 以控制器实时解析结果为准（AUTO/fallback 组可能已由内核切到另一个成员，内存 currentNode 会滞后）
        if let p = ControllerHTTP.jsonObject("GET", "/proxies", timeout: 5) {
            let dict = p["proxies"] as? [String: Any] ?? [:]
            let gName = selectorGroupName(proxies: dict)
            let grp = dict[gName] as? [String: Any] ?? [:]
            let resolved = resolveNodeChain(dict, group: gName, now: (grp["now"] as? String) ?? "").leaf
            if !resolved.isEmpty { cur = resolved }
            lock.lock(); if !resolved.isEmpty { currentNode = resolved; groupNow = gName }; lock.unlock()
        }
        guard !cur.isEmpty else { return }
        let pin = pinnedNodeName()
        let d = delayOf(cur, timeoutMs: 3000)
        recordNodeQuality(name: cur, delayMs: d)
        // 守卫实测是节点时效性的最高优先级证据：成功立即刷新缓存，失败立刻清掉旧的“有速度”正缓存，
        // 避免节点页/后续选优继续拿过期正值把已失效节点当成可用节点。
        if d > 0 {
            updatePickCache(results: [cur: d], probed: [cur])
        } else {
            invalidatePickCache(name: cur)
        }
        publishCurrentDelay(d)
        let wasAlive = lastGuardAlive
        lastGuardAlive = d > 0
        if wasAlive != (d > 0) {
            // 出口由活变死或恢复时立刻让节点页/订阅页重新拉取，不等到 2 分钟定时刷新
            DispatchQueue.main.async { [weak self] in self?.dataRevision += 1 }
        }
        let now = Date().timeIntervalSince1970
        let smart = smartPickEnabled()
        if d > 0 {
            lock.lock(); tunEgressDeadStreak = 0; tunEgressSuspendScheduled = false; lock.unlock()
            // 出口恢复：如果之前因节点失效临时撤下过系统代理，这里接回来
            resumeSystemProxyIfSuspended()
            // 用户已固定节点：不自动测速切换，保持出口 IP 稳定
            if !pin.isEmpty { return }
            // 节点存活也要看“现在快不快”：30s 守卫实测延迟连续 2 次 >=900ms（或单次 >=2s）视为明显变慢，
            // 立即缩短评估间隔并允许切换；正常节点 3 分钟复评一次，避免只靠历史测速结果卡在已限速/拥堵节点。
            if d >= 900 { currentSlowStreak += 1 } else { currentSlowStreak = 0 }
            let pendingConfirm = !smartPickPendingNode.isEmpty
            let slowNow = currentSlowStreak >= 2 || d >= 2000
            let interval: TimeInterval = slowNow ? 60 : (pendingConfirm ? 60 : 180)
            let switchGap: TimeInterval = slowNow ? 60 : (pendingConfirm ? 30 : 90)
            if smart, now - lastSmartPickAt >= interval, now - lastSwitchAt >= switchGap {
                lastSmartPickAt = now
                let (ok, name, ms) = pickFastestSync(autoMode: true, referenceDelay: d)
                if ok && !name.isEmpty && name != cur {
                    lastSwitchAt = now
                    currentSlowStreak = 0
                    AppLog.log("smart-pick: \(cur) -> \(name) (\(ms)ms)")
                }
            }
            return
        }
        // TUN 模式下出口无响应：先尝试立即切到当前真正能测通的节点（固定节点锁 IP 语义除外）；
        // 成功则继续保留 TUN 恢复网络，避免必须等 60 秒关 TUN 再切节点。找不到活节点时仍走下面的关 TUN 保命兜底。
        let tunOnNow: Bool = { lock.lock(); defer { lock.unlock() }; return tunEnabled && tunActive }()
        if tunOnNow && pin.isEmpty && (smart || mainGroupIsSelector()) && now - lastSwitchAt >= 30 {
            lastSwitchAt = now
            lastSmartPickAt = now
            let (ok, name, ms) = pickFastestSync()
            if ok && !name.isEmpty && name != cur {
                lock.lock(); tunEgressDeadStreak = 0; tunEgressSuspendScheduled = false; lock.unlock()
                AppLog.log("guard: TUN egress dead, switched \(cur) -> \(name) (\(ms)ms) without dropping TUN")
                return
            }
        }
        // TUN 模式出口持续无响应：连续 2 次探测确认（约 60s）后自动关闭 TUN 恢复系统直连，避免整机流量被死节点锁死。
        // 提前退出本轮后续选优，防止与停 TUN / 重建配置并发操作内核。
        var scheduleTunOff = false
        lock.lock()
        if tunEnabled && tunActive {
            tunEgressDeadStreak += 1
            if tunEgressDeadStreak >= 2 && !tunEgressSuspendScheduled {
                tunEgressSuspendScheduled = true
                scheduleTunOff = true
            }
        } else {
            tunEgressDeadStreak = 0
        }
        lock.unlock()
        if scheduleTunOff {
            let why = pin.isEmpty ? "当前节点无响应" : "固定节点无响应"
            AppLog.log("guard: TUN egress dead (\(why)) confirmed -> auto disable TUN to restore network")
            queue.async { [weak self] in
                guard let self = self else { return }
                self.lock.lock(); let stillOn = self.tunEnabled; self.lock.unlock()
                if !stillOn {
                    self.lock.lock(); self.tunEgressDeadStreak = 0; self.tunEgressSuspendScheduled = false; self.lock.unlock()
                    return
                }
                let off = self.setTunSync(false)
                self.lock.lock()
                self.tunEgressDeadStreak = 0
                self.tunEgressSuspendScheduled = false
                self.lastAction = "suspend-tun"
                self.lastError = off
                    ? "出口节点持续无响应，已自动关闭 TUN 并恢复系统网络；节点恢复后可重新开启"
                    : "出口节点持续无响应，自动关闭 TUN 未完成，请手动关闭 TUN 或切换可用节点"
                self.lock.unlock()
                // 关闭 TUN 会按进入 TUN 前的偏好恢复系统代理；若出口仍死，立刻撤下系统代理保命，避免再次断网
                if off { self.suspendSystemProxyForDeadEgress(why) }
                self.publishFlags(lastErr: self.lastErrorSnapshot())
                self.refreshUIFlags()
            }
            return
        }
        // 固定节点无响应：绝不清除 pinnedNode（锁 IP 语义不变），但先还原系统代理保命，节点恢复后自动重新接管
        if !pin.isEmpty {
            let shouldLog: Bool = {
                lock.lock(); defer { lock.unlock() }
                let n = Date().timeIntervalSince1970
                if n - lastEgressDeadLogAt < 60 { return false }
                lastEgressDeadLogAt = n
                return true
            }()
            suspendSystemProxyForDeadEgress("固定节点无响应")
            if shouldLog {
                AppLog.log("guard: pinned node dead -> keep pin, system proxy suspended until node recovers")
            }
            return
        }
        // 未开启智能选优且主组是内核自动测速组：由其自身测速切换，守护不再做一次无意义的“切回当前节点”
        if !smart && !mainGroupIsSelector() { return }
        if now - lastSwitchAt < 30 { return }
        lastSwitchAt = now
        lastSmartPickAt = now
        // 选优可能耗时十几秒，先撤下系统代理，避免用户在选优期间整机网页打不开
        suspendSystemProxyForDeadEgress("当前节点无响应")
        let (ok, name, ms) = pickFastestSync()
        if ok && !name.isEmpty {
            AppLog.log("guard: switched \(cur) -> \(name) (\(ms)ms)")
            resumeSystemProxyIfSuspended()
        } else if preselectAutoGroupForSafety() {
            AppLog.log("guard: no live candidate, fallback to AUTO group instead of dead leaf")
        }
    }

    private func parallelDelays(_ names: [String], concurrency: Int, timeoutMs: Int) -> [String: Int] {
        guard !names.isEmpty else { return [:] }
        let q = DispatchQueue(label: "imrocket.delay.pool", attributes: .concurrent)
        let resultLock = NSLock()
        var out: [String: Int] = [:]
        var nextIdx = 0
        let group = DispatchGroup()
        let workerCount = max(1, min(concurrency, names.count))
        // 截止时间随节点数动态放宽：至少够跑两轮，避免节点多时后半段直接被截断当作超时
        let waves = max(1, Int(ceil(Double(names.count) / Double(workerCount))))
        let budgetMs = min(60000, max(timeoutMs + 5000, waves * (timeoutMs + 2600)))
        let stopDeadline = DispatchTime.now() + .milliseconds(budgetMs)
        for _ in 0..<workerCount {
            group.enter()
            q.async {
                while true {
                    if DispatchTime.now() >= stopDeadline { break }
                    resultLock.lock()
                    if nextIdx >= names.count {
                        resultLock.unlock()
                        break
                    }
                    let name = names[nextIdx]
                    nextIdx += 1
                    resultLock.unlock()
                    let d = self.delayOf(name, timeoutMs: timeoutMs)
                    resultLock.lock()
                    if d > 0 { out[name] = d }
                    resultLock.unlock()
                }
                group.leave()
            }
        }
        _ = group.wait(timeout: .now() + .milliseconds(budgetMs + 5000))
        return out
    }

    // MARK: - 连接页：实时连接列表 / 断开

    /// 拉一次 /connections，把明细映射成 UI 行（在主线程发布）
    func fetchConnections() {
        metricsQueue.async { [weak self] in self?.pollMetrics(force: true) }
    }

    private func parseConnectionRows(_ list: [[String: Any]]) -> [ConnectionRow] {
        var rows: [ConnectionRow] = []
        rows.reserveCapacity(list.count)
        for c in list {
            let id = (c["id"] as? String) ?? UUID().uuidString
            let meta = (c["metadata"] as? [String: Any]) ?? [:]
            let host = (meta["host"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? (meta["destinationIP"] as? String) ?? ""
            let port = String(describing: meta["destinationPort"] ?? "")
            let chain = ((c["chains"] as? [String]) ?? []).joined(separator: " → ")
            let rule = (c["rule"] as? String) ?? ""
            let payload = (c["rulePayload"] as? String) ?? ""
            let ruleText = payload.isEmpty ? rule : (rule + " " + payload)
            let network = (c["network"] as? String) ?? ""
            let process = (meta["process"] as? String) ?? ""
            let up = (c["upload"] as? Int) ?? (c["upload"] as? NSNumber)?.intValue ?? 0
            let down = (c["download"] as? Int) ?? (c["download"] as? NSNumber)?.intValue ?? 0
            rows.append(ConnectionRow(id: id, host: host, port: port, rule: ruleText, chain: chain, network: network, process: process, upload: up, download: down))
        }
        return rows
    }

    /// 断开一条连接（mihomo: DELETE /connections/{id}；sing-box 的 clash api 同样支持）
    func closeConnection(_ id: String, completion: ((Bool) -> Void)? = nil) {
        ioQueue.async { [weak self] in
            let path = "/connections/" + (id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? id)
            let r = ControllerHTTP.request("DELETE", path, timeout: 4)
            let ok = r.status == 200 || r.status == 204
            if ok { self?.refreshConnectionsNow() }
            DispatchQueue.main.async { completion?(ok) }
        }
    }

    /// 断开全部连接
    func closeAllConnections(completion: ((Bool) -> Void)? = nil) {
        ioQueue.async { [weak self] in
            let r = ControllerHTTP.request("DELETE", "/connections", timeout: 4)
            let ok = r.status == 200 || r.status == 204
            DispatchQueue.main.async {
                if ok, let self = self {
                    if !self.activity.rows.rows.isEmpty { self.activity.rows.rows = [] }
                    if self.activity.rate.connections != 0 { self.activity.rate.connections = 0 }
                }
                completion?(ok)
            }
        }
    }

    /// 读取用户自定义规则（实时连接页据此识别当前连接命中的规则能否直接编辑）
    func loadCustomRules(completion: @escaping ([String]) -> Void) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let s = JSONFile.readDict(self.settingsPath)
            let rules = (s["customRules"] as? [String]) ?? []
            DispatchQueue.main.async { completion(rules) }
        }
    }

    /// 从连接一键生成规则（默认 DOMAIN-SUFFIX / IP-CIDR → PROXY），交由统一规则保存链路校验并热载
    func addCustomRule(forHost host: String, target: String = "PROXY", completion: ((Bool, String) -> Void)? = nil) {
        let h = host.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !h.isEmpty else { DispatchQueue.main.async { completion?(false, "无主机名") }; return }
        let isV6 = h.contains(":")
        let isIp = isV6 || h.range(of: "^[0-9]{1,3}(\\.[0-9]{1,3}){3}$", options: .regularExpression) != nil
        saveCustomRule(type: isIp ? (isV6 ? "IP-CIDR6" : "IP-CIDR") : "DOMAIN-SUFFIX",
                       value: h, target: target, originalRule: nil, completion: completion)
    }

    /// 添加或编辑一条分流规则：支持域名/域名后缀/关键字/IP 段/进程名 → 代理/直连/拦截。
    /// 配置重建走常驻快速 worker（毫秒级），重建失败严格回滚；热重载回到引擎队列串行执行，不阻塞其它按钮。
    func saveCustomRule(type: String, value: String, target: String, originalRule: String? = nil, completion: ((Bool, String) -> Void)? = nil) {
        let built = RouteRuleDraft.build(type: type, value: value, target: target)
        guard let rule = built.rule else {
            DispatchQueue.main.async { completion?(false, built.error ?? "规则格式不正确") }
            return
        }
        fastWorkerQueue.async { [weak self] in
            guard let self = self else { return }
            let outcome: RuleSaveOutcome = self.withWorkerWriteLock {
                var s = JSONFile.readDict(self.settingsPath)
                let oldRules = (s["customRules"] as? [String]) ?? []
                let nextRules = RouteRuleDraft.applying(existing: oldRules, rule: rule, originalRule: originalRule)
                if nextRules == oldRules && oldRules.first == rule {
                    return RuleSaveOutcome(ok: true, unchanged: true, msg: "规则未变化")
                }
                s["customRules"] = nextRules
                _ = JSONFile.write(self.settingsPath, s, permissions: 0o600)
                let builtConfig: (ok: Bool, obj: [String: Any]?)
                if let fast = self.callPersistentWorker(["rebuild"], timeout: 30) {
                    builtConfig = fast
                } else {
                    builtConfig = self.runWorkerRaw(["rebuild"], timeout: 90)
                }
                guard builtConfig.ok else {
                    // 严格回滚到保存前的完整规则表，不能按字符串过滤（否则可能误删同值旧规则）
                    var back = JSONFile.readDict(self.settingsPath)
                    back["customRules"] = oldRules
                    _ = JSONFile.write(self.settingsPath, back, permissions: 0o600)
                    let err = (builtConfig.obj?["error"] as? String) ?? (builtConfig.obj?["message"] as? String) ?? self.lastErrorSnapshot()
                    return RuleSaveOutcome(ok: false, unchanged: false, msg: err.isEmpty ? "配置无效，已回滚" : err)
                }
                return RuleSaveOutcome(ok: true, unchanged: false, msg: rule)
            }
            if outcome.unchanged || !outcome.ok {
                DispatchQueue.main.async { completion?(outcome.ok, outcome.msg) }
                return
            }
            self.queue.async {
                let applied = self.coreRunning ? self.hotReloadOrRestart() : true
                self.refreshCoreState()
                if applied { self.refreshConnectionsNow() }
                DispatchQueue.main.async {
                    self.dataRevision += 1
                    completion?(applied, applied ? "已生效规则：" + rule : "规则已保存但热载失败")
                }
            }
        }
    }

    /// 每 2 秒只发一次 /connections：同时驱动速率、速率曲线与连接页明细；全部 HTTP I/O 都在 metricsQueue 上完成，
    /// UI 更新前做值比较，数值未变化时绝不触发 SwiftUI 重绘。
    private func pollMetrics(force: Bool = false) {
        lock.lock()
        let vis = visibleCount
        let running = coreRunning
        let connPage = connectionsPageVisible
        lock.unlock()
        if !force && vis == 0 { return }
        guard running else {
            if connPage || force {
                DispatchQueue.main.async { [weak self] in
                    guard let self = self else { return }
                    if !self.activity.rows.rows.isEmpty { self.activity.rows.rows = [] }
                    if self.activity.rate.connections != 0 { self.activity.rate.connections = 0 }
                    if self.activity.rate.upRate != 0 { self.activity.rate.upRate = 0 }
                    if self.activity.rate.downRate != 0 { self.activity.rate.downRate = 0 }
                }
            }
            return
        }
        let r = ControllerHTTP.request("GET", "/connections", timeout: 2.5)
        guard r.status == 200, let obj = (try? JSONSerialization.jsonObject(with: r.data)) as? [String: Any] else { return }
        let up = (obj["uploadTotal"] as? NSNumber)?.intValue ?? 0
        let down = (obj["downloadTotal"] as? NSNumber)?.intValue ?? 0
        let list = (obj["connections"] as? [[String: Any]]) ?? []
        let count = list.count
        let now = Date().timeIntervalSince1970
        var upRate = 0
        var downRate = 0
        if prevRateAt > 0, now > prevRateAt {
            let dt = now - prevRateAt
            // 窗口不可见时已停止轮询：恢复首帧若间隔过长或内核计数器回退（重启），直接重建基线，不输出失真均值
            if dt <= 10 && up >= prevUpload && down >= prevDownload {
                upRate = Int(max(0, Double(up - prevUpload) / dt))
                downRate = Int(max(0, Double(down - prevDownload) / dt))
            }
        }
        prevUpload = up; prevDownload = down; prevRateAt = now
        let rowsOut: [ConnectionRow]? = (connPage || force) ? parseConnectionRows(list) : nil
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let rate = self.activity.rate
            if rate.upRate != upRate { rate.upRate = upRate }
            if rate.downRate != downRate { rate.downRate = downRate }
            if rate.connections != count { rate.connections = count }
            if let rowsOut = rowsOut, rowsOut != self.activity.rows.rows { self.activity.rows.rows = rowsOut }
            var hist = rate.uiRateHistory
            hist.append(max(0, downRate))
            if hist.count > 40 { hist.removeFirst(hist.count - 40) }
            if hist != rate.uiRateHistory { rate.uiRateHistory = hist }
        }
    }

    // MARK: - 原生首页网络测速（复用 worker 的 TCP/TLS 测速引擎，支持经本机混合端口代理或直连）

    /// 运行带宽测速并写入本地历史（最多 30 条）。代理测速走当前混合端口；直连测速绕过系统代理。
    /// 完成回调固定回到主线程；失败时给出可展示的短错误。
    func runSpeedtest(via: String, completion: @escaping ([String: Any]?, String?) -> Void) {
        let isProxy = via == "proxy"
        if isProxy {
            lock.lock(); let running = coreRunning; lock.unlock()
            if !running {
                DispatchQueue.main.async { completion(nil, "请先开启连接再测速") }
                return
            }
        }
        let port = mixedPort()
        let envBase = ProcessInfo.processInfo.environment["IMROCKET_SPEEDTEST_BASE"] ?? ""
        slowWorkerQueue.async { [weak self] in
            guard let self = self else { return }
            var args = ["speedtest", "--via", isProxy ? "proxy" : "direct"]
            if isProxy { args += ["--port", String(port)] }
            if !envBase.isEmpty { args += ["--base-url", envBase] }
            let r = self.runWorkerRaw(args, timeout: 110)
            if r.ok, let res = r.obj?["result"] as? [String: Any] {
                _ = SpeedHistoryStore.append(userData: self.userData, result: res)
                AppLog.log("speedtest: via=\(via) down=\(res["downMbps"] ?? "-") up=\(res["upMbps"] ?? "-") latency=\(res["latencyMs"] ?? "-")")
                DispatchQueue.main.async { completion(res, nil) }
            } else {
                let msg = self.lastErrorSnapshot()
                DispatchQueue.main.async { completion(nil, msg.isEmpty ? "测速失败" : msg) }
            }
        }
    }

    // MARK: - 一次性 worker 调用（跑完即退，绝不常驻）

    private func runWorker(_ args: [String], timeout: Double) -> Bool {
        let res = runWorkerRaw(args, timeout: timeout)
        return res.ok
    }

    /// 写入型命令优先复用常驻快速 worker（毫秒级热执行），只有常驻 worker 起不来时才冷启动一次性 worker。
    /// 用于启动重建、TUN 切换、设置保存等高频路径，避免每次切换都冷启动 Electron 拖慢十余秒。
    private func runWorkerWrite(_ args: [String], timeout: Double) -> Bool {
        let res = withWorkerWriteLock { () -> (Bool, [String: Any]?) in
            // 常驻 worker 首次请求给短超时：某些启动态下可能无响应，超时即改走一次性 worker 兜底，绝不干等满 90 秒
            let fastTimeout = min(timeout, 20)
            if let r = self.callPersistentWorker(args, timeout: fastTimeout) { return r }
            return self.runWorkerRaw(args, timeout: timeout)
        }
        return res.0
    }

    private func runWorkerRaw(_ args: [String], timeout: Double) -> (ok: Bool, obj: [String: Any]?) {
        let electron = EnvPaths.workerElectron
        let script = EnvPaths.workerPath
        let preload = EnvPaths.workerPreload
        guard FileManager.default.fileExists(atPath: electron), FileManager.default.fileExists(atPath: script) else {
            lock.lock(); lastError = "一次性 worker 未找到，请重新安装 iMrocket"; lock.unlock()
            return (false, nil)
        }
        var fullArgs: [String] = []
        if FileManager.default.fileExists(atPath: preload) { fullArgs += ["-r", preload] }
        fullArgs.append(script)
        fullArgs.append(contentsOf: args)
        // 透传 IMROCKET_* 隔离/覆盖环境（如 IMROCKET_HELPER_SOCKET / IMROCKET_NETWORKSETUP），避免子 worker 逃逸到线上配置
        var env = ProcessInfo.processInfo.environment.filter { $0.key.hasPrefix("IMROCKET_") }.mapValues { $0 }
        env["ELECTRON_RUN_AS_NODE"] = "1"
        env["IMROCKET_USER_DATA"] = userData
        env["IMROCKET_RESOURCES_DIR"] = EnvPaths.resourcesDir
        env["IMROCKET_WORKER"] = "1"
        let r = Shell.run(electron, fullArgs, timeout: timeout, env: env)
        var found: [String: Any]? = nil
        for line in r.stdout.components(separatedBy: .newlines) where line.hasPrefix("__WORKER_JSON__") {
            let payload = String(line.dropFirst("__WORKER_JSON__".count))
            if let d = payload.data(using: .utf8), let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
                found = obj
            }
        }
        let ok = r.status == 0 && (found?["ok"] as? Bool ?? true) && !r.timedOut
        if !ok {
            let rawMsg = (found?["error"] as? String) ?? (found?["message"] as? String) ?? r.stderr
            let msg = rawMsg.replacingOccurrences(of: "\u{001B}\\[[0-9;]*m", with: "", options: .regularExpression)
            lock.lock()
            lastError = msg.isEmpty ? "后台任务执行失败" : String(msg.suffix(300))
            lock.unlock()
        }
        return (ok, found)
    }

    // MARK: - 常驻快速 worker（毫秒级配置/读取命令，避免每次点击冷启动 Electron）

    private func withWorkerWriteLock<T>(_ body: () -> T) -> T {
        workerWriteLock.lock()
        defer { workerWriteLock.unlock() }
        return body()
    }

    private func ensurePersistentWorker() -> Bool {
        pWorkerStateLock.lock()
        defer { pWorkerStateLock.unlock() }
        if let p = pWorkerProc, p.isRunning { pWorkerLastUse = Date(); return true }
        pWorkerProc = nil
        pWorkerInput = nil
        pWorkerBuffer = Data()
        let electron = EnvPaths.workerElectron
        let script = EnvPaths.workerPath
        let preload = EnvPaths.workerPreload
        guard FileManager.default.fileExists(atPath: electron), FileManager.default.fileExists(atPath: script) else {
            lock.lock(); lastError = "后台 worker 未找到，请重新安装 iMrocket"; lock.unlock()
            return false
        }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: electron)
        var fullArgs: [String] = []
        if FileManager.default.fileExists(atPath: preload) { fullArgs += ["-r", preload] }
        fullArgs += [script, "__serve__"]
        p.arguments = fullArgs
        var env = ProcessInfo.processInfo.environment.filter { $0.key.hasPrefix("IMROCKET_") }.mapValues { $0 }
        env["ELECTRON_RUN_AS_NODE"] = "1"
        env["IMROCKET_USER_DATA"] = userData
        env["IMROCKET_RESOURCES_DIR"] = EnvPaths.resourcesDir
        env["IMROCKET_WORKER"] = "1"
        p.environment = env
        let inPipe = Pipe()
        let outPipe = Pipe()
        let errPipe = Pipe()
        p.standardInput = inPipe
        p.standardOutput = outPipe
        p.standardError = errPipe
        outPipe.fileHandleForReading.readabilityHandler = { [weak self] fh in
            let d = fh.availableData
            if d.isEmpty {
                fh.readabilityHandler = nil
                return
            }
            self?.consumePersistentData(d)
        }
        errPipe.fileHandleForReading.readabilityHandler = { fh in
            let d = fh.availableData
            if d.isEmpty { fh.readabilityHandler = nil }
        }
        p.terminationHandler = { [weak self] proc in
            guard let self = self else { return }
            self.pWorkerStateLock.lock()
            var sem: DispatchSemaphore? = nil
            if self.pWorkerProc === proc {
                self.pWorkerProc = nil
                self.pWorkerInput = nil
                self.pWorkerBuffer = Data()
                sem = self.pWorkerPendingSem
            }
            self.pWorkerStateLock.unlock()
            sem?.signal()
        }
        do {
            try p.run()
            pWorkerProc = p
            pWorkerInput = inPipe.fileHandleForWriting
            pWorkerLastUse = Date()
            return true
        } catch {
            lock.lock(); lastError = "后台 worker 启动失败：" + error.localizedDescription; lock.unlock()
            return false
        }
    }

    private func consumePersistentData(_ data: Data) {
        pWorkerStateLock.lock()
        pWorkerBuffer.append(data)
        var lines: [String] = []
        while let idx = pWorkerBuffer.firstIndex(of: 0x0A) {
            let slice = pWorkerBuffer.subdata(in: pWorkerBuffer.startIndex..<idx)
            pWorkerBuffer.removeSubrange(pWorkerBuffer.startIndex...idx)
            if let text = String(data: slice, encoding: .utf8) { lines.append(text) }
        }
        pWorkerStateLock.unlock()
        for raw in lines {
            let line = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard line.hasPrefix("__WORKER_RESULT__") else { continue }
            let payload = String(line.dropFirst("__WORKER_RESULT__".count))
            guard let d = payload.data(using: .utf8),
                  let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { continue }
            let rid = (obj["id"] as? Int) ?? (obj["id"] as? NSNumber)?.intValue ?? -1
            let ok = (obj["ok"] as? Bool) ?? true
            var result = (obj["result"] as? [String: Any]) ?? [:]
            if !ok && result.isEmpty {
                let msg = String(describing: obj["error"] ?? "后台任务执行失败")
                result = ["ok": false, "error": msg]
            }
            if !ok {
                let msg = String(describing: result["error"] ?? result["message"] ?? "后台任务执行失败")
                lock.lock(); lastError = String(msg.suffix(300)); lock.unlock()
            }
            pWorkerStateLock.lock()
            if rid == pWorkerPendingId {
                pWorkerPendingResult = (ok, result)
                let sem = pWorkerPendingSem
                pWorkerStateLock.unlock()
                sem?.signal()
            } else {
                pWorkerStateLock.unlock()
            }
        }
    }

    private func resetPersistentWorker() {
        pWorkerStateLock.lock()
        let proc = pWorkerProc
        let sem = pWorkerPendingSem
        pWorkerProc = nil
        pWorkerInput = nil
        pWorkerBuffer = Data()
        pWorkerPendingId = 0
        pWorkerPendingSem = nil
        pWorkerPendingResult = nil
        pWorkerStateLock.unlock()
        if let proc, proc.isRunning { proc.terminate() }
        sem?.signal()
    }

    func stopPersistentWorker() {
        resetPersistentWorker()
    }

    private func callPersistentWorker(_ args: [String], timeout: Double) -> (ok: Bool, obj: [String: Any]?)? {
        guard ensurePersistentWorker() else { return nil }
        pWorkerStateLock.lock()
        pWorkerLastUse = Date()
        let rid = pWorkerNextId
        pWorkerNextId += 1
        let sem = DispatchSemaphore(value: 0)
        pWorkerPendingId = rid
        pWorkerPendingSem = sem
        pWorkerPendingResult = nil
        let input = pWorkerInput
        pWorkerStateLock.unlock()
        guard let input,
              JSONSerialization.isValidJSONObject(["id": rid, "args": args]),
              let json = try? JSONSerialization.data(withJSONObject: ["id": rid, "args": args]) else {
            resetPersistentWorker()
            return nil
        }
        var payload = json
        payload.append(0x0A)
        do {
            try input.write(contentsOf: payload)
        } catch {
            resetPersistentWorker()
            return nil
        }
        if sem.wait(timeout: .now() + timeout) == .success {
            pWorkerStateLock.lock()
            let res = pWorkerPendingResult
            pWorkerPendingId = 0
            pWorkerPendingSem = nil
            pWorkerPendingResult = nil
            pWorkerLastUse = Date()
            pWorkerStateLock.unlock()
            // 进程在请求途中退出且无结果时返回 nil，由调用方回退一次性 worker（rebuild 幂等）
            if let res { return res }
            return nil
        }
        resetPersistentWorker()
        lock.lock(); lastError = "后台快速任务超时"; lock.unlock()
        // 返回 nil 让调用方回退一次性 worker（rebuild 幂等；恢复类只读命令也可安全重试）
        return nil
    }

    /// 在 fastWorkerQueue 上执行快速命令：优先常驻 worker，首次启动失败时回退一次性 worker
    private func runFastWorker(_ args: [String], timeout: Double, write: Bool = false, completion: @escaping (Bool, [String: Any]?) -> Void) {
        fastWorkerQueue.async { [weak self] in
            guard let self = self else { return }
            let work = { () -> (Bool, [String: Any]?) in
                if let res = self.callPersistentWorker(args, timeout: timeout) { return res }
                return self.runWorkerRaw(args, timeout: max(30, timeout))
            }
            let res = write ? self.withWorkerWriteLock(work) : work()
            DispatchQueue.main.async { completion(res.0, res.1) }
        }
    }

    private func reloadAfterWorkerChange() -> Bool {
        var ok = true
        let tunWasOn = ((self.settings()["tun"] as? [String: Any])?["enable"] as? Bool) ?? false
        if tunWasOn, let nodes = configuredProxyNodeCount(), nodes == 0 {
            // 订阅被删空或更新后已无任何节点：TUN 配置无可用出口，继续保留路由会锁死整机流量
            AppLog.log("tun: configured nodes cleared -> auto disable TUN")
            let off = setTunSync(false)
            lock.lock()
            self.lastAction = "tun-auto-off"
            self.lastError = off ? "节点已清空，已自动关闭 TUN 并恢复网络" : "节点已清空，自动关闭 TUN 未完成，请检查系统网络设置"
            lock.unlock()
            refreshCoreState()
            publishFlags(lastErr: lastErrorSnapshot())
            DispatchQueue.main.async { self.dataRevision += 1 }
            return off
        }
        if coreRunning {
            ok = hotReloadOrRestart()
            // 热重载后复核控制器可达：确保新配置确实已经生效进运行中的内核，而不是只改了磁盘文件
            if ok { ok = ControllerHTTP.request("GET", "/version", timeout: 4).status == 200 }
        } else if wantConnected {
            ok = connectInternal()
        }
        refreshCoreState()
        DispatchQueue.main.async { self.dataRevision += 1 }
        return ok
    }

    // MARK: - 自动订阅更新（Swift 预检查，无到期订阅不唤醒 worker）

    private func autoUpdateCheck() {
        lock.lock()
        if autoUpdateBusy || terminating { lock.unlock(); return }
        lock.unlock()
        let s = settings()
        let minMin = (s["autoUpdateMin"] as? Int) ?? ((s["autoUpdateMin"] as? NSNumber)?.intValue ?? 0)
        guard minMin >= 5 else { return }
        let subs = JSONFile.readArray(userData + "/subscriptions.json")
        let now = Date().timeIntervalSince1970 * 1000
        let interval = Double(minMin) * 60 * 1000
        var anyDue = false
        for sub in subs {
            if (sub["enabled"] as? Bool) == false { continue }
            guard let url = sub["url"] as? String, !url.isEmpty else { continue }
            let updatedMs: Double
            if let ts = sub["lastCheckedAt"] as? String, let d = ISO8601DateFormatter().date(from: ts) {
                updatedMs = d.timeIntervalSince1970 * 1000
            } else if let s = sub["updatedAt"] as? String, let d = ISO8601DateFormatter().date(from: s) {
                updatedMs = d.timeIntervalSince1970 * 1000
            } else {
                updatedMs = (sub["updatedAt"] as? NSNumber)?.doubleValue ?? (sub["updatedAt"] as? Double) ?? 0
            }
            if updatedMs <= 0 || now - updatedMs >= interval { anyDue = true; break }
        }
        guard anyDue else { return }
        lock.lock(); autoUpdateBusy = true; lock.unlock()
        let cr = coreRunningSnapshot()
        // 先在 slowWorkerQueue 跑 worker，绝不占用引擎状态队列；结果再回 queue 串行热载
        let res: (ok: Bool, obj: [String: Any]?) = withWorkerWriteLock {
            runWorkerRaw(["update-subs", "--due-only", "1", "--via", "auto", "--core-running", cr ? "1" : "0"], timeout: 240)
        }
        lock.lock(); autoUpdateBusy = false; lock.unlock()
        guard res.ok, let o = res.obj else { return }
        let changedCnt = (o["contentChanged"] as? Int) ?? (o["contentChanged"] as? NSNumber)?.intValue ?? 0
        if changedCnt > 0 {
            queue.async { [weak self] in
                guard let self = self else { return }
                self.lock.lock(); self.lastAction = "auto-update-subs"; self.lock.unlock()
                _ = self.reloadAfterWorkerChange()
            }
        } else {
            DispatchQueue.main.async { [weak self] in self?.dataRevision += 1 }
        }
    }

    // MARK: - 面向 UI 的公开异步方法

    func switchMode(_ newMode: String, completion: ((Bool, String) -> Void)? = nil) {
        let normalized = newMode.lowercased()
        // 控制器 PATCH 走并发 I/O 队列，即使内核短暂响应慢也不排队挡按钮；状态落地回引擎队列
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            if ["rule", "global", "direct"].contains(normalized) && self.kernelKind() == "mihomo" {
                let r = ControllerHTTP.request("PATCH", "/configs", body: "{\"mode\":\"\(normalized)\"}", timeout: 5)
                if r.status == 204 || r.status == 200 {
                    self.queue.async {
                        self.mode = normalized
                        _ = self.updateSettings(["mode": normalized])
                        self.refreshUIFlags()
                        DispatchQueue.main.async { completion?(true, "") }
                    }
                    return
                }
            }
            // sing-box 或 scene 模式：更新设置后走 worker 全量重建 + 热重载/重启
            self.fastWorkerQueue.async {
                let rebuilt: (ok: Bool, obj: [String: Any]?) = self.withWorkerWriteLock { self.callPersistentWorker(["rebuild"], timeout: 30) ?? self.runWorkerRaw(["rebuild"], timeout: 120) }
                if rebuilt.ok {
                    self.queue.async {
                        var applyOk = true
                        if self.coreRunningSnapshot() { applyOk = self.hotReloadOrRestart() }
                        self.mode = normalized
                        self.refreshCoreState()
                        self.syncNodeAndModeFromCore()
                        let msg = applyOk ? "" : (self.lastErrorSnapshot().isEmpty ? "模式已保存，但应用到运行内核失败" : self.lastErrorSnapshot())
                        DispatchQueue.main.async { completion?(applyOk, msg) }
                    }
                } else {
                    let err = self.workerErr(rebuilt.obj, fallback: self.lastErrorSnapshot())
                    DispatchQueue.main.async { completion?(false, err.isEmpty ? "模式切换失败" : err) }
                }
            }
        }
    }

    func setSystemProxy(_ on: Bool, completion: ((Bool, String) -> Void)? = nil) {
        queue.async {
            self.lock.lock(); let quitting = self.terminating; self.lock.unlock()
            if quitting {
                DispatchQueue.main.async { completion?(false, "应用正在退出") }
                return
            }
            let tunOn = ((self.settings()["tun"] as? [String: Any])?["enable"] as? Bool) ?? false
            if on && tunOn {
                let msg = "TUN 增强模式已开启，请先关闭 TUN 再开启系统代理"
                self.lock.lock(); self.lastError = msg; self.lock.unlock()
                self.publishFlags(lastErr: msg)
                DispatchQueue.main.async { completion?(false, msg) }
                return
            }
            if on {
                // 这是用户手动打开系统代理开关的路径；应用启动/连接时是否接管由 sysProxyOn 与启动快照决定
                self.lock.lock(); self.sysProxyOn = true; self.lock.unlock()
                _ = self.updateSettings(["sysProxyOn": true])
                if !self.coreRunning {
                    let connected = self.connectInternal()
                    if !connected {
                        self.lock.lock(); self.sysProxyOn = false; self.sysProxyActive = false; self.lock.unlock()
                        _ = self.updateSettings(["sysProxyOn": false])
                        _ = self.restoreSysProxy()
                        self.refreshUIFlags()
                        let err = self.lastErrorSnapshot()
                        DispatchQueue.main.async { completion?(false, err.isEmpty ? "内核启动失败，未修改系统代理" : err) }
                        return
                    }
                }
                let applyPort = self.sysProxyApplyPort()
                if !SysProxyManager.shared.ownProxyOnActiveService(applyPort) {
                    _ = SysProxyManager.shared.apply(port: applyPort)
                }
                self.lock.lock()
                self.sysProxyActive = SysProxyManager.shared.ownProxyActiveAny(self.allOwnProxyPorts())
                if !self.sysProxyActive {
                    self.lastError = "系统代理写入失败，请检查网络设置"
                    self.lock.unlock()
                    self.publishFlags(lastErr: "系统代理写入失败，请检查网络设置")
                } else {
                    self.lastError = ""
                    self.lock.unlock()
                }
            } else {
                let restored = self.restoreSysProxy()
                self.lock.lock(); self.sysProxyOn = false; self.sysProxyActive = self.proxyActiveAny(); self.lock.unlock()
                _ = self.updateSettings(["sysProxyOn": false])
                if !restored || self.sysProxyActive {
                    self.lock.lock(); self.lastError = "系统代理还原尚未完成，正在自动重试"; self.lock.unlock()
                    self.publishFlags(lastErr: "系统代理还原尚未完成，正在自动重试")
                    self.scheduleProxyRestoreRetry(attempt: 1)
                } else {
                    self.lock.lock(); self.lastError = ""; self.lock.unlock()
                }
            }
            self.refreshUIFlags()
            let err = self.lastErrorSnapshot()
            DispatchQueue.main.async { completion?(on ? self.sysProxyActive : !self.sysProxyActive, err) }
        }
    }

    func setTun(_ on: Bool, completion: ((Bool, String) -> Void)? = nil) {
        queue.async {
            self.setBusy(on ? "正在开启 TUN…" : "正在关闭 TUN…")
            defer { self.setBusy("") }
            let ok = self.setTunSync(on)
            let err = self.lastErrorSnapshot()
            DispatchQueue.main.async { completion?(ok, err) }
        }
    }

    /// 切换 TUN 网络栈（mixed / mips / gvisor / system）。TUN 开启时热载配置，关闭时仅落盘。
    func setTunStack(_ stack: String) {
        guard ["mixed", "mips", "gvisor", "system"].contains(stack) else { return }
        queue.async {
            self.setBusy("正在切换 TUN 网络栈…")
            defer { self.setBusy("") }
            let on = ((self.settings()["tun"] as? [String: Any])?["enable"] as? Bool) ?? false
            if on {
                _ = self.setTunSync(true, stack: stack)
            } else {
                var tun = (self.settings()["tun"] as? [String: Any]) ?? ["enable": false, "stack": "mixed"]
                tun["enable"] = false
                tun["stack"] = stack
                _ = self.updateSettings(["tun": tun])
            }
            self.refreshUIFlags()
        }
    }

    /// 必须在控制串行 queue 上调用（handleControlSync / setTun 内）
    /// 检查系统是否被非本机 TUN/代理软件占用接管路由（fail-closed 前先确保 netstat 可执行成功）
    private func externalTunOccupancyMessage() -> String? {
        let r = Shell.run("/usr/sbin/netstat", ["-rn", "-f", "inet"], timeout: 5)
        guard r.status == 0 else {
            return "无法确认系统路由状态（netstat 探测失败），为安全起见暂不开 TUN"
        }
        let myPort = self.mixedPort()
        _ = myPort
        for raw in r.stdout.components(separatedBy: "\n") {
            let cols = raw.split(separator: " ").map(String.init)
            guard cols.count >= 4 else { continue }
            let dest = cols[0]
            let gw = cols[1]
            // mihomo / Clash TUN 的接管路由：网关为 198.18.x.x / 198.19.x.x 或目的为 default/1/128.0/1 且落在 utun 上
            let isFakeGateway = gw.hasPrefix("198.18.") || gw.hasPrefix("198.19.") || gw.hasPrefix("172.19.")
            let isCatchAll = dest == "default" || dest == "0/0" || dest == "0.0.0.0/0" || dest == "1" || dest == "0/1" || dest == "0.0.0.0/1" || dest == "128.0/1" || dest == "128.0.0.0/1"
            let iface = cols.first(where: { $0.hasPrefix("utun") || $0.hasPrefix("tun") || $0.hasPrefix("wg") }) ?? ""
            if !iface.isEmpty && (isFakeGateway || isCatchAll) {
                // 若已有本机 TUN 内核在跑（网关是 198.18.x.x 且 helper coreAlive），属于本机已有 TUN，不算外部冲突
                if isFakeGateway && HelperBridge.status().coreAlive { continue }
                return "系统路由已被其他代理或 VPN 接管（接口 \(iface)，目的 \(dest)，网关 \(gw)），请先关闭其它代理/VPN 后再开启 TUN"
            }
        }
        return nil
    }

    private func tunStatusEnableFromCore() -> Bool? {
        guard let cfg = ControllerHTTP.jsonObject("GET", "/configs", timeout: 3),
              let tun = cfg["tun"] as? [String: Any] else { return nil }
        return (tun["enable"] as? Bool) ?? ((tun["enable"] as? NSNumber)?.boolValue)
    }

    /// TUN 开关只改变配置里的 tun 段：直接在已生成的 config.yaml 上原地增删 tun 块（毫秒级），
    /// 避免每次切换 TUN 都冷启动 worker + 重跑 mihomo -t 校验（实测 4–5 秒）。
    /// 仅在 mihomo 内核且配置文件可读写时生效；任何异常都返回 false 由调用方回退完整 rebuild。
    private func patchConfigTun(enabled: Bool, stack: String?) -> Bool {
        guard kernelKind() == "mihomo" else { return false }
        let path = configFilePath()
        guard let text = try? String(contentsOfFile: path, encoding: .utf8) else { return false }
        let lines = text.components(separatedBy: "\n")
        var out: [String] = []
        var i = 0
        while i < lines.count {
            let line = lines[i]
            if line == "tun:" || line.hasPrefix("tun: ") || line.hasPrefix("tun:#") {
                i += 1
                while i < lines.count {
                    let l = lines[i]
                    if !l.isEmpty && !l.hasPrefix(" ") && !l.hasPrefix("\t") && !l.hasPrefix("#") { break }
                    i += 1
                }
                continue
            }
            out.append(line)
            i += 1
        }
        var body = out.joined(separator: "\n").trimmingCharacters(in: .newlines)
        if enabled {
            let rawStack = (stack ?? ((settings()["tun"] as? [String: Any])?["stack"] as? String) ?? "mixed").lowercased()
            let st = ["mixed", "system", "gvisor", "mips"].contains(rawStack) ? rawStack : "mixed"
            var block = ["tun:", "  enable: true", "  stack: \(st)", "  auto-route: true", "  auto-detect-interface: true", "  dns-hijack:", "    - any:53", "    - tcp://any:53"]
            if let arr = (settings()["tun"] as? [String: Any])?["inet4RouteAddress"] as? [Any] {
                var cidrs: [String] = []
                for raw in arr {
                    let c = String(describing: raw).trimmingCharacters(in: .whitespaces)
                    let parts = c.split(separator: "/")
                    guard parts.count == 2, parts[0].split(separator: ".").count == 4, let m = Int(parts[1]), (0...32).contains(m) else { continue }
                    cidrs.append(c)
                }
                if !cidrs.isEmpty {
                    block.append("  inet4-route-address:")
                    for c in cidrs { block.append("    - \(c)") }
                }
            }
            body = (body.isEmpty ? "" : body + "\n") + block.joined(separator: "\n")
        }
        let newText = body + "\n"
        do {
            try newText.write(toFile: path, atomically: true, encoding: .utf8)
            return true
        } catch { return false }
    }

    private func setTunSync(_ on: Bool, stack: String? = nil) -> Bool {
        let tunT0 = Date()
        func tunElapsed() -> String { String(format: "%.2fs", Date().timeIntervalSince(tunT0)) }
        lock.lock(); let quitting = terminating; lock.unlock()
        if quitting { return false }
        AppLog.log("tun: begin on=\(on) stack=\(stack ?? "-")")
        let prevTun = (self.settings()["tun"] as? [String: Any]) ?? [:]
        let prevEnabled = (prevTun["enable"] as? Bool) ?? false
        var tunDict = prevTun
        tunDict["enable"] = on
        if let st = stack, ["mixed", "system", "gvisor", "mips"].contains(st) { tunDict["stack"] = st }

        if on {
            // 1. 安全检查：无可用节点或未通过外部 TUN 占用检查时不开启（配置都没写、代理都没关）
            if let occ = externalTunOccupancyMessage() {
                lock.lock(); lastError = occ; lock.unlock()
                publishFlags(lastErr: occ)
                return false
            }
            let nodeCount = availableProxyNodeCount()
            if nodeCount == nil || nodeCount == 0 {
                let msg = nodeCount == 0 ? "没有可用节点，无法开启 TUN（请先添加订阅或节点）" : "无法确认当前节点配置，为安全起见已取消开启 TUN"
                lock.lock(); lastError = msg; lock.unlock()
                publishFlags(lastErr: msg)
                return false
            }
            lock.lock(); tunEgressDeadStreak = 0; tunEgressSuspendScheduled = false; lock.unlock()
            // 2. 先落盘设置并重建 config.yaml（这是此前根因：只改 settings 不 rebuild，内核读的还是无 tun 段的旧配置）
            _ = self.updateSettings(["tun": tunDict])
            let patchedOn = self.patchConfigTun(enabled: true, stack: tunDict["stack"] as? String)
            let rebuildOK = patchedOn || runWorkerWrite(["rebuild"], timeout: 60)
            AppLog.log("tun: rebuild(on) patched=\(patchedOn) ok=\(rebuildOK) elapsed=\(tunElapsed())")
            guard rebuildOK else {
                _ = self.updateSettings(["tun": prevTun])
                let msg = lastErrorSnapshot()
                lock.lock(); lastError = msg.isEmpty ? "TUN 配置生成或预校验失败" : msg; lock.unlock()
                publishFlags(lastErr: lastErrorSnapshot())
                return false
            }
        } else {
            _ = self.updateSettings(["tun": tunDict])
            let patchedOff = self.patchConfigTun(enabled: false, stack: nil)
            let rebuildOK = patchedOff || runWorkerWrite(["rebuild"], timeout: 120)
            AppLog.log("tun: rebuild(off) patched=\(patchedOff) ok=\(rebuildOK) elapsed=\(tunElapsed())")
            guard rebuildOK else {
                // 关闭 TUN 时即便 rebuild 失败也优先还原系统代理保证不断网
                _ = self.updateSettings(["tun": ["enable": false, "stack": tunDict["stack"] ?? "mixed"]])
                return restoreSystemProxyAfterTunClose()
            }
        }

        self.lock.lock(); self.tunEnabled = on; self.lock.unlock()

        // 3. 仅当「root helper 内核已在跑且目标也是开 TUN」时尝试 PUT 热重载（切 stack/参数不重启进程）。
        //    注意 mihomo 的 utun 生命周期绑定进程，关闭 TUN 靠热载不会销毁路由，必须停 root 内核换普通内核。
        let hs = HelperBridge.status()
        let helperBound = hs.ok && HelperBridge.matches(bin: coreBinPath(), home: userData)
        let directAlive = self.coreRunning && (self.corePid > 0 && self.pidAlive(self.corePid)) && !hs.coreAlive
        if hs.coreAlive && on && helperBound {
            ControllerHTTP.setActivePort(ControllerHTTP.helperControllerPort)
            let body = "{\"path\":\"\(configFilePath())\"}"
            let r = ControllerHTTP.request("PUT", "/configs?force=true", body: body, contentType: "application/json", timeout: 25)
            if r.status == 200 || r.status == 204 {
                Thread.sleep(forTimeInterval: 1.2)
                if on {
                    _ = self.updateSettings(["sysProxyOn": false, "nativeConnected": true])
                    if proxyActiveAny() {
                        _ = restoreSysProxy()
                    }
                    self.lock.lock()
                    self.wantConnected = true; self.coreRunning = true; self.sysProxyOn = false; self.sysProxyActive = false
                    self.lock.unlock()
                    let ok = waitForTunActive(timeout: 6)
                    if !ok {
                        // 热载成功≠系统路由已接管：路由未生效必须回滚关闭 TUN，不能把整机流量留在半配置状态
                        AppLog.log("tun: hot reload route inactive, rolling back")
                        let rolled = self.setTunSync(false)
                        self.lock.lock()
                        self.tunActive = false
                        self.lastAction = "tun-rollback"
                        self.lastError = rolled
                            ? "TUN 配置已加载但系统路由未生效，已自动关闭 TUN 并恢复网络"
                            : "TUN 配置已加载但系统路由未生效，自动回退关闭 TUN 未完成，请手动关闭 TUN"
                        self.lock.unlock()
                        self.publishFlags(lastErr: self.lastErrorSnapshot())
                        return false
                    }
                    self.lock.lock(); self.tunActive = true; self.lastError = ""; self.lock.unlock()
                    self.syncTunKillSwitch(tunOn: true)
                    self.refreshUIFlags()
                    return true
                } else {
                    return restoreSystemProxyAfterTunClose()
                }
            }
            // 热载失败继续走重启路径（热重载仅 best-effort，重启兜底保证配置生效）
        } else if hs.coreAlive && on && !helperBound {
            // 助手仍绑定旧内核/旧安装路径：不能把新配置热载进旧内核，走冷启动重装助手配置
            AppLog.log("tun: helper binding mismatch, fallback to cold restart")
        }

        if on {
            guardSuppressUntil = Date().timeIntervalSince1970 + 120
            let prevSP = (self.settings()["sysProxyOn"] as? Bool) ?? false
            _ = self.updateSettings(["sysProxyOn": false, "sysProxyBeforeTun": prevSP])
            if directAlive {
                // 从普通用户内核切到 TUN：先优雅停普通内核，再由 helper 拉 root 内核
                stopDirectChild()
            } else {
                stopDirectChild()
                _ = HelperBridge.command("STOP", timeout: 10)
            }
            lock.lock(); corePid = 0; self.sysProxyActive = false; self.sysProxyOn = false; lock.unlock()
            // 系统代理还原（networksetup 多服务串行约 3–4 秒）与提权内核冷启动（约 3–4 秒）互不依赖，并行执行
            let spawned = startCoreViaHelper()
            let proxyGrp = DispatchGroup()
            proxyGrp.enter()
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                _ = self?.restoreSysProxy()
                AppLog.log("tun: system proxy restored elapsed=\(tunElapsed())")
                proxyGrp.leave()
            }
            let started = spawned && waitForCore(timeout: 60, helperExpected: true)
            _ = proxyGrp.wait(timeout: .now() + 12)
            AppLog.log("tun: helper core ready=\(started) elapsed=\(tunElapsed())")
            if started {
                corePid = helperCorePid()
                savePid(corePid)
                lock.lock(); coreRunning = true; wantConnected = true; lock.unlock()
                let ta = waitForTunActive(timeout: 6)
                AppLog.log("tun: routes active=\(ta) elapsed=\(tunElapsed())")
                lock.lock(); tunActive = ta; lock.unlock()
                applyPostCoreConnectedState(loadSettingsAfter(), tunOn: true)
                lock.lock()
                let ok = tunActive
                if !ok { lastError = "TUN 内核已启动但未检测到系统接管路由，已回退系统代理" }
                lock.unlock()
                if ok { publishFlags(lastErr: ""); AppLog.log("tun: enabled ok elapsed=\(tunElapsed())"); return true }
            }
            AppLog.log("tun: enable failed elapsed=\(tunElapsed()) starting rollback")
            // 失败回滚：停掉未生效的 TUN 内核与任何残余断网保护，回退普通本地内核；不把整机锁在断网状态
            syncTunKillSwitch(tunOn: false)
            _ = HelperBridge.command("STOP", timeout: 10)
            stopDirectChild()
            tunDict["enable"] = false
            _ = self.updateSettings(["tun": tunDict, "sysProxyOn": false, "nativeConnected": true])
            lock.lock(); tunEnabled = false; wantConnected = true; sysProxyOn = false; lock.unlock()
            let rebuildBack = runWorkerWrite(["rebuild"], timeout: 60)
            let restoredCore = rebuildBack && (startCoreDirect() && waitForCore(timeout: 20))
            if restoredCore {
                corePid = findCorePid()
                savePid(corePid)
                lock.lock()
                coreRunning = true; tunActive = false; sysProxyActive = proxyActiveAny()
                let errMsg = lastError.isEmpty ? "TUN 启动失败，已回退本地代理（未修改系统代理）" : (lastError + "（已回退本地代理，未修改系统代理）")
                lastError = errMsg
                lock.unlock()
                syncNodeAndModeFromCore()
            } else {
                // 回退内核也没起来：保持系统设置原样（不写入也不破坏），仅清理本应用可能残留的旧快照
                stopDirectChild()
                _ = restoreSysProxy()
                _ = updateSettings(["sysProxyOn": false, "nativeConnected": false])
                lock.lock()
                wantConnected = false; guardRunning = false
                coreRunning = false; corePid = 0; sysProxyOn = false; sysProxyActive = false; tunActive = false
                lastError = "TUN 启动失败，且本地内核回退失败"
                lock.unlock()
            }
            refreshUIFlags()
            publishFlags(lastErr: lastErrorSnapshot())
            return false
        } else {
            // 关闭 TUN：先停掉持有 utun 的 helper 内核并确认路由释放，再拉起普通内核并恢复系统代理
            if hs.coreAlive {
                _ = HelperBridge.command("STOP", timeout: 12)
                Thread.sleep(forTimeInterval: 0.15)
                AppLog.log("tun: helper stopped elapsed=\(tunElapsed())")
            }
            lock.lock(); coreRunning = false; corePid = 0; tunActive = false; lock.unlock()
            _ = prevEnabled
            let offOK = restoreSystemProxyAfterTunClose()
            AppLog.log("tun: disabled ok=\(offOK) elapsed=\(tunElapsed())")
            return offOK
        }
    }

    private func restoreSystemProxyAfterTunClose() -> Bool {
        syncTunKillSwitch(tunOn: false)
        // helper root 内核已停：后续普通内核与所有控制器请求立即切到非 root 专用端口（避开 9090 的 root TIME_WAIT）
        ControllerHTTP.setActivePort(ControllerHTTP.directControllerPort)
        if !wantConnected && !((settings()["nativeConnected"] as? Bool) ?? false) {
            _ = restoreSysProxy()
            _ = updateSettings(["sysProxyOn": false, "sysProxyBeforeTun": false])
            lock.lock(); sysProxyOn = false; sysProxyActive = false; tunActive = false; coreRunning = false; corePid = 0; lock.unlock()
            refreshUIFlags()
            return true
        }
        // 确保非提权内核在跑（root 内核退出后普通直连内核接管系统代理）
        if !coreRunning || corePid <= 0 || !pidAlive(corePid) {
            // helper 内核退出后端口可能还要几百毫秒才释放；不等待就拉起普通内核会撞 9090 端口并卡到超时
            let portDeadline = Date().addingTimeInterval(6)
            while Date() < portDeadline && isTcpPortBusy(mixedPort()) {
                Thread.sleep(forTimeInterval: 0.08)
            }
            let directStarted = startCoreDirect()
            let directReady = directStarted && waitForCore(timeout: 20)
            AppLog.log("tun: fallback direct core started=\(directStarted) ready=\(directReady)")
            if directStarted && directReady {
                corePid = findCorePid() > 0 ? findCorePid() : corePid
                savePid(corePid)
                lock.lock(); coreRunning = true; lock.unlock()
            }
        }
        var coreReady = ControllerHTTP.request("GET", "/version", timeout: 3).status == 200
        if !coreReady {
            // 进程还在但控制器没响应：清掉卡死内核后重启一次，避免关闭 TUN 直接失败
            stopDirectChild()
            lock.lock(); coreRunning = false; corePid = 0; lock.unlock()
            let retryDeadline = Date().addingTimeInterval(4)
            while Date() < retryDeadline && isTcpPortBusy(mixedPort()) {
                Thread.sleep(forTimeInterval: 0.08)
            }
            if startCoreDirect() && waitForCore(timeout: 20) {
                corePid = findCorePid() > 0 ? findCorePid() : 0
                savePid(corePid)
                lock.lock(); coreRunning = true; lock.unlock()
                coreReady = ControllerHTTP.request("GET", "/version", timeout: 3).status == 200
            }
        }
        if !coreReady {
            // 没有可用的非提权内核就不能把系统代理指过去，否则关闭 TUN 后网页直接打不开
            stopDirectChild()
            _ = restoreSysProxy()
            _ = updateSettings(["sysProxyOn": false])
            lock.lock()
            coreRunning = false; corePid = 0; sysProxyOn = false; sysProxyActive = false; tunActive = false
            lastError = "关闭 TUN 后普通内核未就绪，已还原系统代理避免断网"
            lock.unlock()
            refreshUIFlags()
            publishFlags(lastErr: lastErrorSnapshot())
            return false
        }
        // 关闭 TUN 后恢复用户进入 TUN 前的系统代理选择：之前开着系统代理就重新接管，避免关掉 TUN 后流量直连像“断网”；
        // 之前没开则只拉起普通本地内核（127.0.0.1），若系统代理还残留指向本应用旧端口则还原，其他代理设置保持原样。
        let resumeSP = (settings()["sysProxyBeforeTun"] as? Bool) ?? false
        if resumeSP {
            let ok = SysProxyManager.shared.apply(port: sysProxyApplyPort())
            let active = ok || SysProxyManager.shared.ownProxyActiveAny(allOwnProxyPorts())
            _ = updateSettings(["sysProxyOn": true, "nativeConnected": true, "sysProxyBeforeTun": false])
            lock.lock()
            sysProxyOn = true; sysProxyActive = active
            tunActive = false; wantConnected = true
            if !active { lastError = "系统代理写入失败，请在网络设置中检查" }
            lock.unlock()
            AppLog.log("tun: pre-tun system proxy re-applied ok=\(active)")
        } else {
            if proxyActiveAny() { _ = restoreSysProxy() }
            _ = updateSettings(["sysProxyOn": false, "nativeConnected": true, "sysProxyBeforeTun": false])
            lock.lock()
            sysProxyOn = false; sysProxyActive = false
            tunActive = false; wantConnected = true
            lock.unlock()
        }
        syncNodeAndModeFromCore()
        refreshUIFlags()
        // 关闭 TUN 成功的主标准是 TUN 路由已撤除且配置已回退；网络接口名查询偶发失败不应让关闭操作整体报错
        return true
    }

    /// 智能选优设置切换后立即重建配置（让 PROXY 在 select/url-test 间正确切换）并执行一次选优
    func refreshSmartPickAfterToggle() {
        // 只重算配置与自动策略，绝不清除 pinnedNode：固定节点锁 IP 只能由用户显式解除
        probeQueue.async { [weak self] in
            guard let self = self else { return }
            let built: (ok: Bool, obj: [String: Any]?) = (self.runWorkerWrite(["rebuild"], timeout: 100), nil)
            if built.ok, self.coreRunningSnapshot() {
                _ = self.hotReloadOrRestart()
                Thread.sleep(forTimeInterval: 0.4)
            }
            if self.coreRunningSnapshot() {
                // 热载会从 cache.db 恢复旧选中节点：先切回 AUTO 安全兜底，再实测选优；实测全失败也不会停在死节点
                _ = self.preselectAutoGroupForSafety()
            }
            if self.smartPickEnabled(), self.coreRunningSnapshot() {
                _ = self.pickFastestSync()
            }
            self.refreshUIFlags()
        }
    }

    /// 配置应用完成后，如开启智能选优则异步按当前模式（组内/跨组/同时）选一次最快节点
    private func scheduleSmartPickIfNeeded() {
        guard smartPickEnabled() else { return }
        probeQueue.async { [weak self] in
            guard let self = self, self.coreRunningSnapshot() else { return }
            Thread.sleep(forTimeInterval: 0.4)
            _ = self.preselectAutoGroupForSafety()
            _ = self.pickFastestSync()
            self.refreshUIFlags()
        }
    }

    /// Studio 保存设置后委托原生壳应用：统一由原生壳重建配置并热载/重启/切 TUN，Studio 绝不直接操作内核进程与系统代理。
    private func applyExternalSettingsSync(restart: Bool, reload: Bool = true) -> (Bool, String) {
        // 外部进程刚写完 settings.json：先清 mtime 缓存强制读盘，避免相同时间戳粒度下读到旧值
        invalidateSettingsCache()
        let s = settings()
        let newMode = ((s["mode"] as? String) ?? "rule").lowercased()
        if ["rule", "global", "direct", "scene"].contains(newMode) {
            lock.lock(); mode = newMode; lock.unlock()
        }
        if !reload {
            // 纯显示设置（主题/语言/布局等）：只刷新设置缓存与界面，不重建配置、不热重载内核
            DispatchQueue.main.async { [weak self] in
                self?.dataRevision += 1
                self?.onSettingsChanged?()
            }
            refreshUIFlags()
            return (true, "")
        }
        DispatchQueue.main.async { [weak self] in self?.onSettingsChanged?() }
        let built: (ok: Bool, obj: [String: Any]?) = (self.runWorkerWrite(["rebuild"], timeout: 100), nil)
        guard built.ok else {
            let msg = lastErrorSnapshot()
            return (false, msg.isEmpty ? "配置构建失败" : msg)
        }
        let tunWant = ((s["tun"] as? [String: Any])?["enable"] as? Bool) ?? false
        if tunWant != tunEnabled || tunWant != tunActive {
            let ok = setTunSync(tunWant)
            return (ok, ok ? "" : lastErrorSnapshot())
        }
        syncTunKillSwitch(tunOn: tunActive)
        if !coreRunning {
            if restart || wantConnected || ((s["nativeConnected"] as? Bool) ?? false) {
                let ok = connectInternal()
                if ok { scheduleSmartPickIfNeeded() }
                return (ok, ok ? "" : lastErrorSnapshot())
            }
            return (true, "")
        }
        let ok = restart ? restartCoreInternal() : hotReloadOrRestart()
        refreshUIFlags()
        if ok { scheduleSmartPickIfNeeded() }
        return (ok, ok ? "" : lastErrorSnapshot())
    }

    func setLaunchAtLogin(_ enabled: Bool) {
        // launchctl 外部命令可能耗时数百毫秒到数秒：移到后台队列，开关切换立即响应、不卡主线程
        DispatchQueue.global(qos: .utility).async {
            let label = "com.imengichao.imrocket"
            let dir = NSHomeDirectory() + "/Library/LaunchAgents"
            let plistPath = dir + "/" + label + ".plist"
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            let uid = String(getuid())
            if enabled {
                let exe = Bundle.main.bundlePath + "/Contents/MacOS/iMrocketNative"
                let plist: [String: Any] = [
                    "Label": label,
                    "ProgramArguments": [exe, "--menubar"],
                    "RunAtLoad": true,
                    "ProcessType": "Background"
                ]
                if let data = try? PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0) {
                    try? data.write(to: URL(fileURLWithPath: plistPath), options: .atomic)
                    _ = Shell.run("/bin/launchctl", ["bootout", "gui/\(uid)/\(label)"], timeout: 5)
                    _ = Shell.run("/bin/launchctl", ["bootstrap", "gui/\(uid)", plistPath], timeout: 5)
                }
            } else {
                _ = Shell.run("/bin/launchctl", ["bootout", "gui/\(uid)/\(label)"], timeout: 5)
                try? FileManager.default.removeItem(atPath: plistPath)
            }
        }
    }

    func isLaunchAtLoginEnabled() -> Bool {
        FileManager.default.fileExists(atPath: NSHomeDirectory() + "/Library/LaunchAgents/com.imengichao.imrocket.plist")
    }

    func fetchNodes(completion: @escaping ([NodeItem], String, String) -> Void) {
        if coreRunningSnapshot() {
            ioQueue.async { [weak self] in
                guard let self = self else { return }
                var items: [NodeItem] = []
                var groupName = self.groupNowName()
                var current = self.currentNodeNameSnapshot()
                if let p = ControllerHTTP.jsonObject("GET", "/proxies", timeout: 5) {
                    let dict = p["proxies"] as? [String: Any] ?? [:]
                    groupName = self.selectorGroupName(proxies: dict)
                    let grp = dict[groupName] as? [String: Any] ?? [:]
                    current = (grp["now"] as? String) ?? current
                    let all = grp["all"] as? [String] ?? []
                    // 汇总全部分组/订阅叶子节点，使用 10 分钟内的真实实测延迟；
                    // 节点页与状态栏前五都消费这份结果，过期缓存不再冒充“当前网速”。
                    let cacheNow = Date().timeIntervalSince1970
                    self.pickCacheLock.lock()
                    // 只展示 10 分钟内的真实实测延迟；过期缓存/历史值不再冒充“当前网速”
                    let cachedDelays = self.pickDelayCache.filter { cacheNow - $0.value.1 < 600 }
                    self.pickCacheLock.unlock()
                    // 汇总全部分组/订阅的真实叶子节点，而不是只看主策略组直接成员
                    let leaves = self.allLeafProxyNames(dict: dict, primaryOrder: all)
                    for n in leaves {
                        let obj = dict[n] as? [String: Any] ?? [:]
                        let t = (obj["type"] as? String) ?? ""
                        let fresh = self.resolveFreshDelay(n, dict: dict, freshCached: cachedDelays, now: cacheNow)
                        items.append(NodeItem(id: n, name: n, type: t, delay: fresh, isCurrent: n == current))
                    }
                    items.sort { a, b in
                        switch (a.delay, b.delay) {
                        case let (x?, y?) where x != y: return x < y
                        case (_?, nil): return true
                        case (nil, _?): return false
                        default: return a.name.localizedCompare(b.name) == .orderedAscending
                        }
                    }
                }
                DispatchQueue.main.async { completion(items, groupName, current) }
            }
            return
        }
        // 离线也能浏览与预选订阅节点：走常驻快速 worker 读取已落盘订阅，不再冷启动一次性 Electron
        self.runFastWorker(["list-nodes"], timeout: 15) { [weak self] ok, obj in
            var items: [NodeItem] = []
            let current = self?.currentNodeNameSnapshot() ?? ""
            if ok, let arr = obj?["nodes"] as? [[String: Any]] {
                items = arr.compactMap { n in
                    guard let name = n["name"] as? String, !name.isEmpty else { return nil }
                    let t = (n["type"] as? String) ?? ""
                    return NodeItem(id: name, name: name, type: t, delay: nil, isCurrent: false)
                }
            }
            let groupName = self?.groupNowName() ?? "PROXY"
            completion(items, groupName, current)
        }
    }

    /// 首页「最快 6」后台探测：用质量分短名单跨全部分组挑最多 24 个候选并发实测（16 并发 / 2.5s 超时），
    /// 只更新本会话延迟缓存/节点质量并触发一次界面刷新；90 秒节流、同一时刻只允许一轮，避免常态测速风暴。
    func refreshFastestDelays(force: Bool = false) {
        guard coreRunningSnapshot() else { return }
        let now = Date().timeIntervalSince1970
        pickCacheLock.lock()
        if fastestProbeRunning || (!force && now - fastestProbeAt < 90) {
            pickCacheLock.unlock()
            return
        }
        fastestProbeRunning = true
        fastestProbeAt = now
        pickCacheLock.unlock()
        DispatchQueue.main.async { [weak self] in self?.uiFastestProbeDone = false }
        let probeStart = Date()
        probeQueue.async { [weak self] in
            guard let self = self else { return }
            var probed = 0
            var okCount = 0
            defer {
                self.pickCacheLock.lock(); self.fastestProbeRunning = false; self.pickCacheLock.unlock()
                AppLog.log("home-fastest: probed \(probed) candidates ok=\(okCount) elapsed=\(String(format: "%.2fs", Date().timeIntervalSince(probeStart)))")
                // 无论成功与否都通知首页结束“测速中”，避免全部节点不可达时一直卡在加载文案
                DispatchQueue.main.async {
                    self.uiFastestProbeDone = true
                    self.dataRevision += 1
                }
            }
            guard let p = ControllerHTTP.jsonObject("GET", "/proxies", timeout: 5) else { return }
            let dict = p["proxies"] as? [String: Any] ?? [:]
            let gName = self.selectorGroupName(proxies: dict)
            guard let grp = dict[gName] as? [String: Any], let all = grp["all"] as? [String] else { return }
            var groupLeaves: [(String, [String])] = []
            for n in all where !self.proxySpecialNames.contains(n) {
                let t = (dict[n] as? [String: Any])?["type"] as? String ?? ""
                if self.proxyGroupTypes.contains(t) {
                    let leaves = self.proxyGroupLeaves(named: n, dict: dict)
                    if !leaves.isEmpty { groupLeaves.append((n, leaves)) }
                }
            }
            var leaves: [String] = []
            var seen = Set<String>()
            self.collectProxyLeaves(all, dict: dict, seen: &seen, out: &leaves)
            if leaves.isEmpty { return }
            // 所有分组都公平取候选：每个分组先取 2 个，再按短名单补齐；当前节点必测，保证首页汇总的是全部分组当前真实网速
            var candidates: [String] = []
            var pickedSet = Set<String>()
            for (_, gLeaves) in groupLeaves {
                for n in self.shortlistPickCandidates(gLeaves, limit: 2) where pickedSet.insert(n).inserted {
                    candidates.append(n)
                    if candidates.count >= 24 { break }
                }
                if candidates.count >= 24 { break }
            }
            if candidates.count < 24 {
                for n in self.shortlistPickCandidates(leaves, limit: 24) where pickedSet.insert(n).inserted {
                    candidates.append(n)
                    if candidates.count >= 24 { break }
                }
            }
            let curLeaf = self.resolveNodeChain(dict, group: gName, now: (grp["now"] as? String) ?? "").leaf
            if !curLeaf.isEmpty && pickedSet.insert(curLeaf).inserted {
                candidates.insert(curLeaf, at: 0)
                if candidates.count > 24 { candidates.removeLast() }
            }
            candidates = Array(candidates.prefix(24))
            guard !candidates.isEmpty else { return }
            probed = candidates.count
            let delays = self.parallelDelays(candidates, concurrency: 16, timeoutMs: 2500)
            // 本轮每个候选都有真实结论：成功刷新缓存，失败清掉旧正值，避免过期快节点长期占位
            self.updatePickCache(results: delays, probed: candidates)
            for n in candidates { self.recordNodeQuality(name: n, delayMs: delays[n] ?? -1) }
            okCount = delays.count
        }
    }

    /// 节点页分组数据：返回业务策略组及其节点名、去重后的节点列表、主组名、当前叶子节点
    func fetchNodeGroups(completion: @escaping ([NodeGroupData], [NodeItem], String, String) -> Void) {
        if coreRunningSnapshot() {
            ioQueue.async { [weak self] in
                guard let self = self else { return }
                var groups: [NodeGroupData] = []
                var items: [NodeItem] = []
                var groupName = self.groupNowName()
                var current = self.currentNodeNameSnapshot()
                if let p = ControllerHTTP.jsonObject("GET", "/proxies", timeout: 5) {
                    let dict = p["proxies"] as? [String: Any] ?? [:]
                    let groupTypes: Set<String> = ["Selector", "URLTest", "Fallback", "LoadBalance", "Relay"]
                    let specialNames: Set<String> = ["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE"]
                    groupName = self.selectorGroupName(proxies: dict)
                    let primary = dict[groupName] as? [String: Any] ?? [:]
                    let primaryNow = (primary["now"] as? String) ?? current
                    current = self.resolveNodeChain(dict, group: groupName, now: primaryNow).leaf

                    func leafNames(_ name: String) -> [String] {
                        guard let g = dict[name] as? [String: Any], let all = g["all"] as? [String] else { return [] }
                        var seen = Set<String>()
                        return all.filter { n in
                            guard !specialNames.contains(n), let obj = dict[n] as? [String: Any] else { return false }
                            let t = (obj["type"] as? String) ?? ""
                            guard !groupTypes.contains(t) else { return false }
                            return seen.insert(n).inserted
                        }
                    }

                    let primaryLeaves = leafNames(groupName)
                    let primaryRaw = (primary["all"] as? [String]) ?? primaryLeaves
                    // 节点页汇总所有策略组/订阅的叶子节点，避免部分订阅节点只存在于子策略组时被漏掉
                    let allLeaves = self.allLeafProxyNames(dict: dict, primaryOrder: primaryRaw)
                    let leafSet = Set(allLeaves)
                    let cacheNow = Date().timeIntervalSince1970
                    self.pickCacheLock.lock()
                    let freshCached = self.pickDelayCache.filter { cacheNow - $0.value.1 < 600 }
                    self.pickCacheLock.unlock()
                    var itemMap: [String: NodeItem] = [:]
                    var itemOrder: [String] = []
                    func ensureItem(_ n: String) {
                        guard itemMap[n] == nil else { return }
                        let obj = dict[n] as? [String: Any] ?? [:]
                        let t = (obj["type"] as? String) ?? ""
                        let lastDelay = self.resolveFreshDelay(n, dict: dict, freshCached: freshCached, now: cacheNow)
                        itemMap[n] = NodeItem(id: n, name: n, type: t, delay: lastDelay, isCurrent: n == current)
                        itemOrder.append(n)
                    }
                    // 节点页按订阅链接来源分组：优先读配置构建时落盘的 node-sub-map.json（O(n) 无 IPC），
                    // 订阅更新/导入时该文件与 config.yaml 同步重写，节点顺序沿用内核代理组原始顺序；
                    // 只有映射缺失或为空时才回退常驻 worker，避免冷启动 worker 未就绪时订阅页展开/单组测速一直不可用。
                    var subGroups: [[String: Any]] = []
                    var subIdByName: [String: (id: String, name: String)] = [:]
                    if let d = FileManager.default.contents(atPath: self.userData + "/node-sub-map.json"),
                       let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                       let map = obj["map"] as? [String: [String: Any]] {
                        for (nodeName, meta) in map {
                            let sid = (meta["id"] as? String) ?? ""
                            let sname = (meta["name"] as? String) ?? ""
                            if !sid.isEmpty { subIdByName[nodeName] = (sid, sname) }
                        }
                    }
                    if !subIdByName.isEmpty {
                        var order: [String] = []
                        var subsNodes: [String: [String]] = [:]
                        var subsName: [String: String] = [:]
                        for n in allLeaves {
                            guard let meta = subIdByName[n] else { continue }
                            if subsNodes[meta.id] == nil {
                                order.append(meta.id)
                                subsNodes[meta.id] = []
                                subsName[meta.id] = meta.name
                            }
                            subsNodes[meta.id]?.append(n)
                        }
                        for sid in order {
                            let nodes = subsNodes[sid] ?? []
                            guard !nodes.isEmpty else { continue }
                            subGroups.append(["id": sid, "name": subsName[sid] ?? "订阅", "nodes": nodes])
                        }
                    }
                    if subGroups.isEmpty {
                        let subRes = self.fastWorkerQueue.sync { self.callPersistentWorker(["node-groups"], timeout: 12) }
                        subGroups = (subRes?.obj?["groups"] as? [[String: Any]]) ?? []
                    }
                    var used = Set<String>()
                    for (idx, g) in subGroups.enumerated() {
                        let names = ((g["nodes"] as? [String]) ?? []).filter { leafSet.contains($0) && used.insert($0).inserted }
                        if names.isEmpty { continue }
                        let gid = (g["id"] as? String) ?? ("sub-\(idx)")
                        let gname = (g["name"] as? String) ?? "订阅 \(idx + 1)"
                        groups.append(NodeGroupData(id: gid, name: gname, type: "Subscription", nowLeaf: names.contains(current) ? current : "", nodeNames: names))
                        for n in names { ensureItem(n) }
                    }
                    let unassigned = allLeaves.filter { !used.contains($0) }
                    if !unassigned.isEmpty {
                        groups.append(NodeGroupData(id: "__other__", name: "其他节点", type: "Subscription", nowLeaf: unassigned.contains(current) ? current : "", nodeNames: unassigned))
                        for n in unassigned { ensureItem(n) }
                    }
                    if groups.isEmpty && !allLeaves.isEmpty {
                        groups.append(NodeGroupData(id: "__all__", name: "全部节点", type: (primary["type"] as? String) ?? "", nowLeaf: current, nodeNames: allLeaves))
                        for n in allLeaves { ensureItem(n) }
                    }
                    items = itemOrder.compactMap { itemMap[$0] }
                }
                DispatchQueue.main.async { completion(groups, items, groupName, current) }
            }
            return
        }
        // 离线也能浏览与预选订阅节点：走常驻快速 worker 读取已落盘订阅，不再冷启动一次性 Electron
        self.runFastWorker(["node-groups"], timeout: 15) { [weak self] ok, obj in
            var groups: [NodeGroupData] = []
            var items: [NodeItem] = []
            var seen = Set<String>()
            let current = self?.currentNodeNameSnapshot() ?? ""
            if ok, let arr = obj?["groups"] as? [[String: Any]] {
                for (idx, g) in arr.enumerated() {
                    let names = (g["nodes"] as? [String] ?? []).filter { !$0.isEmpty && seen.insert($0).inserted }
                    guard !names.isEmpty else { continue }
                    let gid = (g["id"] as? String) ?? ("sub-\(idx)")
                    let gname = (g["name"] as? String) ?? "订阅 \(idx + 1)"
                    groups.append(NodeGroupData(id: gid, name: gname, type: "Subscription", nowLeaf: names.contains(current) ? current : "", nodeNames: names))
                    for n in names { items.append(NodeItem(id: n, name: n, type: "", delay: nil, isCurrent: n == current)) }
                }
            }
            let groupName = self?.groupNowName() ?? "PROXY"
            completion(groups, items, groupName, current)
        }
    }

    /// 单个节点测速（供订阅节点明细、节点页、节点详情即时刷新）
    func testSingleDelay(_ name: String, completion: @escaping (Int) -> Void) {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else {
            DispatchQueue.main.async { completion(-1) }
            return
        }
        singleProbeQueue.async { [weak self] in
            guard let self = self else { DispatchQueue.main.async { completion(-1) }; return }
            // 单节点手动测速给足 8 秒握手时间，避免慢节点被误判超时
            let d = self.delayOf(clean, timeoutMs: 8000)
            let alive = d > 0
            // 手动测速也是当前时效性证据：成功回写缓存，失败清掉旧正值并在界面立即消失
            self.updatePickCache(results: alive ? [clean: d] : [:], probed: [clean])
            self.recordNodeQuality(name: clean, delayMs: d)
            let isCurrent = self.currentNodeNameSnapshot() == clean
            if isCurrent { self.publishCurrentDelay(alive ? d : 0) }
            DispatchQueue.main.async {
                self.dataRevision += 1
                completion(alive ? d : -1)
            }
            if isCurrent && !alive {
                // 手动测到当前出口已失效：不等下一个 30 秒守卫周期，立即复测并走自动切换/撤代理兜底
                self.probeQueue.async { [weak self] in self?.probeCurrentNodeAndSwitchIfDead() }
            }
        }
    }

    private func groupNowName() -> String {
        lock.lock(); defer { lock.unlock() }
        return groupNow
    }

    /// 读取节点完整配置（协议凭据 / TLS 等），供详情编辑表单回填
    func fetchNodeDetail(_ name: String, completion: @escaping ([String: Any]?, String) -> Void) {
        self.runFastWorker(["node-detail", "--name", name], timeout: 15) { [weak self] ok, obj in
            var proxy = (obj?["proxy"] as? [String: Any]) ?? [:]
            if let warn = obj?["sniWarning"] as? String, !warn.isEmpty { proxy["_sniWarning"] = warn }
            if let sug = obj?["suggestedSni"] as? String, !sug.isEmpty { proxy["_suggestedSni"] = sug }
            if let uri = obj?["uri"] as? String, !uri.isEmpty { proxy["_shareUri"] = uri }
            let msg = (obj?["message"] as? String) ?? (obj?["error"] as? String) ?? self?.lastErrorSnapshot() ?? ""
            completion(ok ? proxy : nil, ok ? "" : msg)
        }
    }

    /// 编辑单个节点：写回订阅、重建配置并热重载（改名时同步引用与当前节点名）
    func updateNodeInfo(_ name: String, patch: [String: Any], completion: @escaping (Bool, String, String) -> Void) {
        guard JSONSerialization.isValidJSONObject(patch),
              let data = try? JSONSerialization.data(withJSONObject: patch),
              let json = String(data: data, encoding: .utf8) else {
            DispatchQueue.main.async { completion(false, name, "节点修改参数无效") }
            return
        }
        let wasCurrent = self.currentNodeNameSnapshot() == name
        slowWorkerQueue.async { [weak self] in
            guard let self = self else { return }
            self.setBusy("正在保存节点修改…")
            let r: (ok: Bool, obj: [String: Any]?) = self.withWorkerWriteLock {
                self.runWorkerRaw(["node-update", "--name", name, "--patch", json], timeout: 90)
            }
            self.setBusy("")
            guard r.ok else {
                let msg = (r.obj?["message"] as? String) ?? self.lastErrorSnapshot()
                DispatchQueue.main.async { completion(false, name, msg.isEmpty ? "保存失败" : msg) }
                return
            }
            let newName = (r.obj?["name"] as? String) ?? name
            self.queue.async {
                let applied = self.reloadAfterWorkerChange()
                if newName != name && wasCurrent {
                    if applied && self.coreRunning { _ = self.switchNodeSync(newName) }
                    self.lock.lock()
                    if self.currentNode == name { self.currentNode = newName }
                    self.lock.unlock()
                    self.notifyUI { self.uiCurrentNode = newName }
                }
                let msg = applied ? "" : self.lastErrorSnapshot()
                DispatchQueue.main.async { completion(applied, newName, applied ? "" : (msg.isEmpty ? "已保存，但热重载失败" : msg)) }
            }
        }
    }

    func selectNode(_ name: String, group: String? = nil, completion: ((Bool) -> Void)? = nil) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            let oldPin = self.pinnedNodeName()
            // 手动选中即视为“固定此节点”，撤销智能选优的自动切换；若当前主组是 url-test 先重建切成 select
            _ = self.updateSettings(["pinnedNode": name])
            self.rebuildForPinIfNeeded()
            let actualGroup = group ?? self.groupNowName()
            guard let bodyData = try? JSONSerialization.data(withJSONObject: ["name": name]),
                  let body = String(data: bodyData, encoding: .utf8) else {
                _ = self.updateSettings(["pinnedNode": oldPin])
                DispatchQueue.main.async { completion?(false) }
                return
            }
            let r = ControllerHTTP.request("PUT", "/proxies/\(ControllerHTTP.urlEncode(actualGroup))", body: body, timeout: 6)
            let ok = r.status == 204 || r.status == 200
            if ok {
                ControllerHTTP.invalidateCaches()
                self.queue.async {
                    self.lock.lock(); self.currentNode = name; self.groupNow = actualGroup; self.lock.unlock()
                    self.refreshUIFlags()
                    self.notifyUI { self.uiCurrentNode = name }
                    self.publishCurrentDelay(0)
                    AppLog.log("pinned: user selected \(name)")
                    DispatchQueue.main.async { completion?(true) }
                }
            } else {
                _ = self.updateSettings(["pinnedNode": oldPin])
                DispatchQueue.main.async { completion?(ok) }
            }
        }
    }

    /// 兼容旧调用：全部节点批量测速（可取消、上报全局进度、结果回写时效缓存）
    func testDelays(_ names: [String], completion: @escaping ([String: Int]) -> Void) {
        startDelayTest(names, key: "__all__") { map, _ in completion(map) }
    }

    /// 批量测速（全部测速 / 单组测速）：
    /// - 独立并发队列探测，不阻塞引擎队列、切换节点和 30 秒守卫；
    /// - 每测完一个节点立即回写缓存/质量分，失败立刻清掉旧正缓存；
    /// - 主线程节流上报进度，支持取消；取消后未领取的节点保持原状，不误标为失败。
    func startDelayTest(_ names: [String], key: String, timeoutMs: Int = 4000, concurrency: Int = 32,
                        completion: @escaping ([String: Int], Bool) -> Void) {
        var unique: [String] = []
        var seen = Set<String>()
        for raw in names {
            let n = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if !n.isEmpty && seen.insert(n).inserted { unique.append(n) }
        }
        guard !unique.isEmpty else {
            DispatchQueue.main.async { completion([:], false) }
            return
        }
        let handle = DelayBatchHandle()
        delayBatchLock.lock()
        let old = activeDelayBatch?.handle
        delayBatchSeq += 1
        let batchId = delayBatchSeq
        activeDelayBatch = (id: batchId, key: key, handle: handle)
        delayBatchLock.unlock()
        old?.cancel()
        let total = unique.count
        notifyUI { [weak self] in
            guard let self = self else { return }
            self.uiBatchTestKey = key
            self.uiBatchTestRunning = true
            self.uiBatchTestDone = 0
            self.uiBatchTestTotal = total
            self.uiBatchTestAlive = 0
        }
        let startedAt = Date()
        batchProbeQueue.async { [weak self] in
            guard let self = self else {
                DispatchQueue.main.async { completion([:], true) }
                return
            }
            let acc = DelayBatchAccumulator()
            let idxLock = NSLock()
            var next = 0
            let workers = max(1, min(concurrency, total))
            let group = DispatchGroup()
            let q = DispatchQueue(label: "imrocket.delay.batch.workers", qos: .userInitiated, attributes: .concurrent)
            func report(_ force: Bool) {
                let now = Date().timeIntervalSince1970
                acc.lock.lock()
                let shouldEmit = force || now - acc.lastEmit >= 0.15
                if shouldEmit { acc.lastEmit = now }
                let done = acc.done
                let alive = acc.alive
                acc.lock.unlock()
                guard shouldEmit else { return }
                self.postBatchProgress(id: batchId, key: key, done: done, total: total, alive: alive)
            }
            for _ in 0..<workers {
                group.enter()
                q.async { [weak self] in
                    guard let self = self else { group.leave(); return }
                    while !handle.isCancelled {
                        idxLock.lock()
                        if next >= total { idxLock.unlock(); break }
                        let name = unique[next]
                        next += 1
                        idxLock.unlock()
                        let d = self.delayOf(name, timeoutMs: timeoutMs)
                        if d > 0 {
                            self.updatePickCache(results: [name: d], probed: [name])
                        } else {
                            self.invalidatePickCache(name: name)
                        }
                        self.recordNodeQuality(name: name, delayMs: d)
                        acc.lock.lock()
                        acc.done += 1
                        if d > 0 {
                            acc.alive += 1
                            acc.results[name] = d
                        }
                        let finished = acc.done >= total
                        acc.lock.unlock()
                        report(finished || handle.isCancelled)
                    }
                    group.leave()
                }
            }
            group.notify(queue: .main) { [weak self] in
                guard let self = self else { completion([:], true); return }
                acc.lock.lock()
                let results = acc.results
                let done = acc.done
                let alive = acc.alive
                acc.lock.unlock()
                let cancelled = handle.isCancelled
                self.finishBatchUI(id: batchId, key: key)
                AppLog.log("delay batch \(key.isEmpty ? "-" : key): \(alive)/\(done) alive, total=\(total), cancelled=\(cancelled), elapsed=\(String(format: "%.1f", Date().timeIntervalSince(startedAt)))s")
                self.dataRevision += 1
                completion(results, cancelled)
            }
        }
    }

    /// 取消正在进行的批量测速（key 为空取消任意，否则只取消对应订阅/全部任务）
    func cancelDelayTest(key: String? = nil) {
        delayBatchLock.lock()
        guard let active = activeDelayBatch, key == nil || active.key == key else {
            delayBatchLock.unlock()
            return
        }
        active.handle.cancel()
        let activeKey = active.key
        activeDelayBatch = nil
        delayBatchLock.unlock()
        // 界面立即恢复为可操作；已发出的少量并发探测返回后仍会写真实结果并触发一次刷新
        notifyUI { [weak self] in
            guard let self = self else { return }
            if key == nil || self.uiBatchTestKey == activeKey {
                self.uiBatchTestRunning = false
                self.uiBatchTestKey = ""
                self.uiBatchTestDone = 0
                self.uiBatchTestTotal = 0
                self.uiBatchTestAlive = 0
            }
        }
    }

    private func postBatchProgress(id: Int, key: String, done: Int, total: Int, alive: Int) {
        delayBatchLock.lock()
        let currentId = activeDelayBatch?.id
        delayBatchLock.unlock()
        guard currentId == id else { return }
        notifyUI { [weak self] in
            guard let self = self else { return }
            self.delayBatchLock.lock()
            let stillActive = self.activeDelayBatch?.id == id
            self.delayBatchLock.unlock()
            guard stillActive else { return }
            self.uiBatchTestKey = key
            self.uiBatchTestRunning = true
            self.uiBatchTestDone = done
            self.uiBatchTestTotal = total
            self.uiBatchTestAlive = alive
        }
    }

    private func finishBatchUI(id: Int, key: String) {
        delayBatchLock.lock()
        let matched = activeDelayBatch?.id == id
        if matched { activeDelayBatch = nil }
        delayBatchLock.unlock()
        guard matched else { return }
        notifyUI { [weak self] in
            guard let self = self else { return }
            if self.uiBatchTestKey == key || self.uiBatchTestKey.isEmpty {
                self.uiBatchTestRunning = false
                self.uiBatchTestKey = ""
                self.uiBatchTestDone = 0
                self.uiBatchTestTotal = 0
                self.uiBatchTestAlive = 0
            }
        }
    }

    /// 解除节点锁定：重建配置恢复 simpleMode/智能选优；先切回 AUTO 安全兜底，再按策略选一次最快节点
    func unpinCurrentNode() {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            guard !self.pinnedNodeName().isEmpty else { return }
            _ = self.updateSettings(["pinnedNode": ""])
            let built: (ok: Bool, obj: [String: Any]?) = (self.runWorkerWrite(["rebuild"], timeout: 100), nil)
            if built.ok, self.coreRunningSnapshot() {
                _ = self.hotReloadOrRestart()
                Thread.sleep(forTimeInterval: 0.4)
                self.applyPinnedNodeIfNeeded()
            }
            // 关键：热载/启动会从 cache.db 恢复旧选中节点（可能是已失效的固定节点）。
            // 解锁后先显式切回 AUTO，再执行组内/跨组智能选优；选优无结果时保留 AUTO，绝不继续挂在旧死节点上。
            var autoSafe = false
            if self.coreRunningSnapshot() {
                autoSafe = self.preselectAutoGroupForSafety()
            }
            var picked = false
            var pickedName = ""
            if self.smartPickEnabled(), self.coreRunningSnapshot() {
                let (ok, name, _) = self.pickFastestSync()
                picked = ok && !name.isEmpty
                pickedName = name
            }
            if picked {
                AppLog.log("unpin: cleared pin -> smart-pick \(pickedName)")
                self.resumeSystemProxyIfSuspended()
            } else if autoSafe {
                AppLog.log("unpin: cleared pin -> smart-pick unavailable, kept AUTO fallback")
            } else {
                AppLog.log("unpin: cleared pin -> auto selection restored")
            }
            self.refreshUIFlags()
        }
    }

    func pickFastest(completion: ((Bool, String, Int) -> Void)? = nil) {
        ioQueue.async { [weak self] in
            guard let self = self else { return }
            // 用户主动点击智能选优：解除手动固定，回到自动选优；若主组是内核自动组则强制实测并固定最优节点
            if !self.pinnedNodeName().isEmpty { _ = self.updateSettings(["pinnedNode": ""]) }
            let (ok, name, d) = self.pickFastestSync(forceManual: true)
            DispatchQueue.main.async { completion?(ok, name, d) }
        }
    }

    private let proxyGroupTypes: Set<String> = ["Selector", "URLTest", "Fallback", "LoadBalance", "Relay"]
    private let proxySpecialNames: Set<String> = ["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "GLOBAL"]
    private var lastSmartPickAt: TimeInterval = 0
    private var currentSlowStreak = 0
    private var smartPickPendingNode = ""
    private var smartPickPendingAt: TimeInterval = 0
    private var pickDelayCache: [String: (Int, TimeInterval)] = [:]
    private let pickCacheLock = NSLock()

    /// 写入一轮真实探测结论：成功带当前时间戳入缓存，失败立刻删除旧正缓存（含超时/不可达），
    /// 保证「有速度」只代表最近一次实测结果，不会拿几分钟前的旧值长期占位。
    private func updatePickCache(results: [String: Int], probed: [String]) {
        guard !probed.isEmpty else { return }
        let now = Date().timeIntervalSince1970
        pickCacheLock.lock()
        for n in probed {
            if let d = results[n], d > 0 {
                pickDelayCache[n] = (d, now)
            } else {
                pickDelayCache.removeValue(forKey: n)
            }
        }
        if pickDelayCache.count > 4000 {
            pickDelayCache = pickDelayCache.filter { now - $0.value.1 < 1800 }
        }
        pickCacheLock.unlock()
    }

    private func invalidatePickCache(name: String) {
        guard !name.isEmpty else { return }
        pickCacheLock.lock()
        pickDelayCache.removeValue(forKey: name)
        pickCacheLock.unlock()
    }

    private static let historyISOFractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let historyISOPlain: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    /// 解析内核 /proxies 节点 history 的 time 字段（ISO8601 或秒/毫秒时间戳）
    private static func parseProxyHistoryTime(_ raw: Any?) -> TimeInterval? {
        if let n = raw as? NSNumber {
            let v = n.doubleValue
            if v <= 0 { return nil }
            return v > 1_000_000_000_000 ? v / 1000.0 : v
        }
        if let s = raw as? String, !s.isEmpty {
            if let d = historyISOFractional.date(from: s) { return d.timeIntervalSince1970 }
            if let d = historyISOPlain.date(from: s) { return d.timeIntervalSince1970 }
        }
        return nil
    }
    private var fastestProbeAt: TimeInterval = 0
    private var fastestProbeRunning = false
    private var nodeQualityScorer = SmartNodeScorer()
    private var nodeQualityLoaded = false
    private var nodeQualityDirty = false
    private var lastNodeQualitySaveAt: TimeInterval = 0
    private let nodeQualityLock = NSLock()
    private var nodeQualityPath: String { userData + "/node-quality.json" }

    private func ensureNodeQualityLoadedLocked() {
        guard !nodeQualityLoaded else { return }
        nodeQualityLoaded = true
        guard let data = FileManager.default.contents(atPath: nodeQualityPath),
              let decoded = try? JSONDecoder().decode(SmartNodeScorer.self, from: data) else { return }
        nodeQualityScorer = decoded
    }

    private func persistNodeQuality(_ scorer: SmartNodeScorer) {
        guard let data = try? JSONEncoder().encode(scorer) else { return }
        let path = nodeQualityPath
        do {
            try FileManager.default.createDirectory(atPath: userData, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try data.write(to: URL(fileURLWithPath: path), options: .atomic)
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path)
        } catch {
            AppLog.log("node-quality save failed: \(error.localizedDescription)")
        }
    }

    /// 记录一次真实节点探测（delayMs <= 0 视为失败），最多每 60 秒落盘一次，避免频繁磁盘写。
    private func recordNodeQuality(name: String, delayMs: Int) {
        guard !name.isEmpty else { return }
        let now = Date().timeIntervalSince1970
        var toPersist: SmartNodeScorer? = nil
        nodeQualityLock.lock()
        ensureNodeQualityLoadedLocked()
        nodeQualityScorer.record(node: name, delayMs: delayMs, at: now)
        nodeQualityDirty = true
        if now - lastNodeQualitySaveAt >= 60 {
            nodeQualityScorer.prune()
            lastNodeQualitySaveAt = now
            nodeQualityDirty = false
            toPersist = nodeQualityScorer
        }
        nodeQualityLock.unlock()
        // 编码与原子写放到串行 IO 队列，不在探测线程/锁内做，避免阻塞测速与界面刷新
        if let snapshot = toPersist {
            qualityIOQueue.async { [weak self] in self?.persistNodeQuality(snapshot) }
        }
    }

    private func nodeQualitySnapshot() -> SmartNodeScorer {
        nodeQualityLock.lock()
        ensureNodeQualityLoadedLocked()
        let copy = nodeQualityScorer
        nodeQualityLock.unlock()
        return copy
    }

    private func flushNodeQuality() {
        nodeQualityLock.lock()
        defer { nodeQualityLock.unlock() }
        guard nodeQualityDirty && nodeQualityLoaded else { return }
        nodeQualityScorer.prune()
        nodeQualityDirty = false
        persistNodeQuality(nodeQualityScorer)
    }

    /// 从节点名里提取自带的速度标注（如 10.3MB/s、690KB/s），用于候选池排序；没有标注返回 0
    private static let embeddedSpeedRegex = try? NSRegularExpression(pattern: "([0-9]+(?:\\.[0-9]+)?)(KB|MB)/s")

    private func embeddedSpeedKB(_ name: String) -> Double {
        let ns = name as NSString
        guard let re = Self.embeddedSpeedRegex,
              let m = re.firstMatch(in: name, range: NSRange(location: 0, length: ns.length)) else { return 0 }
        let v = Double(ns.substring(with: m.range(at: 1))) ?? 0
        return ns.substring(with: m.range(at: 2)) == "MB" ? v * 1024 : v
    }

    /// 订阅可能有上千个节点，逐个测速要一分钟；先按近期实测延迟与自带速度挑出最有希望的一批（几十个）再实测
    private func shortlistPickCandidates(_ names: [String], limit: Int) -> [String] {
        if names.count <= limit { return names }
        let now = Date().timeIntervalSince1970
        pickCacheLock.lock()
        let cache = pickDelayCache
        pickCacheLock.unlock()
        let scorer = nodeQualitySnapshot()
        // 1) 明确健康的节点（近期实测成功且延迟合理 / 10 分钟内刚测通）必须优先入围，
        //    不能被上千条历史失败记录按分数挤掉；2) 其余名额按等距抽样覆盖整个节点池，
        //    避免短名单永远落在节点列表开头同一批节点上、漏掉后面订阅里真正可用的快节点。
        var healthy: [(String, Double)] = []
        var healthySet = Set<String>()
        for n in names {
            // 时效性：测速缓存只认 3 分钟内结果，历史质量分只认 30 分钟内样本；
            // 过期记录只作为抽样候选，不再直接占健康名额，避免旧快节点把当前已变慢的节点顶进短名单。
            if let c = cache[n], now - c.1 < 180, c.0 > 0 {
                healthy.append((n, Double(c.0))); healthySet.insert(n)
            } else if let q = scorer.nodes[n], q.samples > 0, now - q.lastAt < 1800, q.ewmaSuccess >= 0.6, q.ewmaDelayMs > 0, q.ewmaDelayMs < 4000 {
                healthy.append((n, q.ewmaDelayMs + 200.0)); healthySet.insert(n)
            }
        }
        healthy.sort { $0.1 < $1.1 }
        var chosen: [String] = []
        var seen = Set<String>()
        let healthyCap = max(1, min(limit - 4, limit / 2))
        for (n, _) in healthy where chosen.count < healthyCap {
            if seen.insert(n).inserted { chosen.append(n) }
        }
        // 自带速度标注的节点也优先补入（通常来自订阅里质量较好的节点）
        let fastMarked = names.filter { !seen.contains($0) && embeddedSpeedKB($0) > 0 }
            .sorted { embeddedSpeedKB($0) > embeddedSpeedKB($1) }
        for n in fastMarked where chosen.count < min(limit, healthyCap + 8) {
            if seen.insert(n).inserted { chosen.append(n) }
        }
        // 剩余名额等距抽样：首尾兼顾，覆盖所有分组/订阅
        if chosen.count < limit {
            let pool = names.filter { !seen.contains($0) }
            let need = limit - chosen.count
            if pool.count <= need {
                for n in pool where chosen.count < limit { chosen.append(n) }
            } else {
                let step = Double(pool.count) / Double(need)
                for i in 0..<need {
                    let idx = min(pool.count - 1, Int(Double(i) * step))
                    let n = pool[idx]
                    if seen.insert(n).inserted { chosen.append(n) }
                }
                for n in pool where chosen.count < limit {
                    if seen.insert(n).inserted { chosen.append(n) }
                }
            }
        }
        return Array(chosen.prefix(limit))
    }

    private func smartPickFlagsEnabled() -> Bool {
        let s = settings()
        return ((s["smartPickGroup"] as? Bool) ?? false) || ((s["smartPickCross"] as? Bool) ?? false)
    }

    /// 固定节点（用户手动选中的节点）：非空时暂停智能选优与自动巡检切换，锁住出口 IP
    private func pinnedNodeName() -> String {
        let s = settings()
        return ((s["pinnedNode"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func smartPickEnabled() -> Bool {
        return pinnedNodeName().isEmpty && smartPickFlagsEnabled()
    }

    private func mainGroupIsSelector() -> Bool {
        guard let p = ControllerHTTP.jsonObject("GET", "/proxies", timeout: 5) else { return false }
        let dict = p["proxies"] as? [String: Any] ?? [:]
        let g = selectorGroupName(proxies: dict)
        return (((dict[g] as? [String: Any])?["type"] as? String) ?? "") == "Selector"
    }

    /// 手动固定节点前如果主组还是 url-test（simpleMode），先重建配置切成 select 才能 PUT 选中该节点
    private func rebuildForPinIfNeeded() {
        if mainGroupIsSelector() { return }
        let built = withWorkerWriteLock { runWorkerRaw(["rebuild"], timeout: 100) }
        if built.ok {
            _ = hotReloadOrRestart()
            Thread.sleep(forTimeInterval: 0.4)
        }
    }

    /// 启动、热重载或恢复配置后，把主组重新切回已固定的节点，避免被默认选择/自动组覆盖
    private func applyPinnedNodeIfNeeded() {
        let pin = pinnedNodeName()
        guard !pin.isEmpty, coreRunningSnapshot() else { return }
        guard let p = ControllerHTTP.jsonObject("GET", "/proxies", timeout: 5) else { return }
        let dict = p["proxies"] as? [String: Any] ?? [:]
        let gName = selectorGroupName(proxies: dict)
        guard let grp = dict[gName] as? [String: Any], (grp["type"] as? String) == "Selector",
              let all = grp["all"] as? [String], all.contains(pin) else { return }
        let now = (grp["now"] as? String) ?? ""
        let curLeaf = resolveNodeChain(dict, group: gName, now: now).leaf
        if curLeaf == pin { return }
        if selectProxyNode(group: gName, name: pin) {
            ControllerHTTP.invalidateCaches()
            lock.lock(); currentNode = pin; groupNow = gName; lock.unlock()
            notifyUI { self.uiCurrentNode = pin }
            AppLog.log("pinned: restored \(pin)")
        }
    }

    /// 递归收集策略组下的真实叶子节点（跳过内置策略与组名），用于组内/跨组合并选优
    private func collectProxyLeaves(_ names: [String], dict: [String: Any], seen: inout Set<String>, out: inout [String]) {
        var leafSet = Set(out)
        collectProxyLeaves(names, dict: dict, seen: &seen, out: &out, leafSet: &leafSet)
    }

    /// O(1) 叶子去重：千节点订阅下避免用数组 contains 做平方级扫描阻塞节点页加载。
    private func collectProxyLeaves(_ names: [String], dict: [String: Any], seen: inout Set<String>, out: inout [String], leafSet: inout Set<String>) {
        for n in names {
            if proxySpecialNames.contains(n) { continue }
            guard let obj = dict[n] as? [String: Any] else { continue }
            let t = (obj["type"] as? String) ?? ""
            if proxyGroupTypes.contains(t) {
                if seen.contains(n) { continue }
                seen.insert(n)
                if let sub = obj["all"] as? [String] {
                    collectProxyLeaves(sub, dict: dict, seen: &seen, out: &out, leafSet: &leafSet)
                }
            } else if leafSet.insert(n).inserted {
                out.append(n)
            }
        }
    }

    private func proxyGroupLeaves(named name: String, dict: [String: Any]) -> [String] {
        var seen = Set<String>()
        var leaves: [String] = []
        collectProxyLeaves([name], dict: dict, seen: &seen, out: &leaves)
        return leaves
    }

    /// 全部分组/订阅的叶子节点（主策略组顺序优先，其余策略组按名称稳定补齐）：
    /// 节点页、状态栏前五和测速缓存共用这份集合，避免不同板块各自只取主组导致数据割裂。
    private func allLeafProxyNames(dict: [String: Any], primaryOrder: [String]) -> [String] {
        var seen = Set<String>()
        var leaves: [String] = []
        var leafSet = Set<String>()
        collectProxyLeaves(primaryOrder, dict: dict, seen: &seen, out: &leaves, leafSet: &leafSet)
        for key in dict.keys.sorted() {
            guard let obj = dict[key] as? [String: Any],
                  let t = obj["type"] as? String, proxyGroupTypes.contains(t),
                  let sub = obj["all"] as? [String] else { continue }
            collectProxyLeaves(sub, dict: dict, seen: &seen, out: &leaves, leafSet: &leafSet)
        }
        // 兜底：未挂到任何策略组的顶层真实节点也属于可用节点来源
        for key in dict.keys.sorted() {
            guard !proxySpecialNames.contains(key), !proxyGroupTypes.contains((dict[key] as? [String: Any])?["type"] as? String ?? "") else { continue }
            if let obj = dict[key] as? [String: Any],
               !(obj["type"] as? String ?? "").isEmpty,
               leafSet.insert(key).inserted {
                leaves.append(key)
            }
        }
        return leaves
    }

    /// 读取单个节点的新鲜实测延迟：进程内 10 分钟缓存与内核最近 10 分钟 history 取较新者，
    /// 过期正值与失败结果一律不采信，防止旧网速长期占位。
    private func resolveFreshDelay(_ name: String, dict: [String: Any], freshCached: [String: (Int, TimeInterval)], now: TimeInterval) -> Int? {
        let obj = dict[name] as? [String: Any] ?? [:]
        let histArr = obj["history"] as? [[String: Any]] ?? []
        let histLast = histArr.last
        let histDelay = histLast.flatMap { ($0["delay"] as? Int) ?? ($0["delay"] as? NSNumber)?.intValue }
        let histAt = Self.parseProxyHistoryTime(histLast?["time"])
        var lastDelay: Int?
        if let c = freshCached[name] {
            if let ht = histAt, ht > c.1 {
                lastDelay = (histDelay ?? 0) > 0 ? histDelay : nil
            } else {
                lastDelay = c.0
            }
        } else if let ht = histAt, now - ht < 600, (histDelay ?? 0) > 0 {
            lastDelay = histDelay
        }
        return (lastDelay ?? 0) > 0 ? lastDelay : nil
    }

    private func measureCandidateDelays(_ candidates: [String], directAll: [String], proxyGroup: String, dict: [String: Any]) -> [String: Int] {
        let candidateSet = Set(candidates)
        var delays: [String: Int] = [:]
        // 只有主组直接成员本身不多时，才用内核原生分组并发测速（它测的是主组全部成员，节点上千时会 504 超时）
        if directAll.count <= 120 && candidateSet.isSubset(of: Set(directAll)) {
            let gr = ControllerHTTP.request("GET", "/group/\(ControllerHTTP.urlEncode(proxyGroup))/delay?url=\(ControllerHTTP.urlEncode("https://www.gstatic.com/generate_204"))&timeout=4000", timeout: 25)
            if gr.status == 200, let obj = (try? JSONSerialization.jsonObject(with: gr.data)) as? [String: Any] {
                for (k, v) in obj where v is NSNumber && candidateSet.contains(k) {
                    let d = (v as? NSNumber)?.intValue ?? 0
                    if d > 0 { delays[k] = d }
                }
            }
        }
        if delays.isEmpty {
            delays = parallelDelays(candidates, concurrency: 32, timeoutMs: 2500)
        }
        // 本轮所有候选都是真实探测结果：成功的刷新时间戳，失败的立刻清掉旧正值，避免过期节点继续占候选/展示位
        updatePickCache(results: delays, probed: candidates)
        for n in candidates { recordNodeQuality(name: n, delayMs: delays[n] ?? -1) }
        return delays
    }

    @discardableResult
    private func selectProxyNode(group: String, name: String) -> Bool {
        let bodyData = try? JSONSerialization.data(withJSONObject: ["name": name])
        guard let body = bodyData.flatMap({ String(data: $0, encoding: .utf8) }) else { return false }
        let r = ControllerHTTP.request("PUT", "/proxies/\(ControllerHTTP.urlEncode(group))", body: body, timeout: 10)
        return r.status == 204 || r.status == 200
    }

    /// 智能选优：组内（当前分组内最快）/ 跨组（全部策略组叶子合并池）/ 两者同时开启（各组先选最快，主组再从合并池选全局最快）
    private func pickFastestSync(forceManual: Bool = false, autoMode: Bool = false, referenceDelay: Int = 0) -> (Bool, String, Int) {
        guard coreRunningSnapshot(), let p = ControllerHTTP.jsonObject("GET", "/proxies", timeout: 5) else { return (false, "", -1) }
        let dict = p["proxies"] as? [String: Any] ?? [:]
        let gName = selectorGroupName(proxies: dict)
        guard let grp = dict[gName] as? [String: Any], let all = grp["all"] as? [String] else { return (false, "", -1) }
        let s = settings()
        let groupMode = (s["smartPickGroup"] as? Bool) ?? false
        let crossMode = (s["smartPickCross"] as? Bool) ?? false
        let now = (grp["now"] as? String) ?? ""
        let currentLeaf = resolveNodeChain(dict, group: gName, now: now).leaf
        let gTypeEarly = (grp["type"] as? String) ?? ""
        // 后台自动选优只热切 Selector；url-test/fallback 由内核自己轮换，绝不为了自动选优去重建配置
        if autoMode && gTypeEarly != "Selector" {
            return currentLeaf.isEmpty ? (false, "", -1) : (true, currentLeaf, referenceDelay)
        }
        // 未开启智能选优且主组是内核自动测速组（url-test/fallback/load-balance）时无需逐个测速：
        // 内核自己会选，直接返回它当前实际选中的叶子即可，避免关闭智能选优或主组热重载后白测几十个节点造成卡顿
        if !forceManual && !groupMode && !crossMode && gTypeEarly != "Selector" {
            return currentLeaf.isEmpty ? (false, "", -1) : (true, currentLeaf, 0)
        }
        // 各一级分组及其叶子集合
        var groupLeaves: [(String, [String])] = []
        for n in all where !proxySpecialNames.contains(n) {
            let t = (dict[n] as? [String: Any])?["type"] as? String ?? ""
            if proxyGroupTypes.contains(t) {
                let leaves = proxyGroupLeaves(named: n, dict: dict)
                if !leaves.isEmpty { groupLeaves.append((n, leaves)) }
            }
        }
        var allLeaves: [String] = []
        var seenAll = Set<String>()
        collectProxyLeaves(all, dict: dict, seen: &seenAll, out: &allLeaves)
        var candidates: [String]
        if crossMode {
            candidates = allLeaves
        } else if groupMode {
            // 组内选优：优先当前所在分组，其次包含当前节点的一级分组；找不到则退化为全量叶子
            if let curG = groupLeaves.first(where: { $0.0 == now || $0.1.contains(currentLeaf) }) {
                candidates = curG.1
            } else {
                candidates = allLeaves
            }
        } else {
            candidates = all.filter { !proxySpecialNames.contains($0) && !proxyGroupTypes.contains((dict[$0] as? [String: Any])?["type"] as? String ?? "") }
            if candidates.isEmpty { candidates = allLeaves }
        }
        if candidates.isEmpty { return (false, "", -1) }
        // 千节点订阅先做候选短名单，避免一次选优耗时一分钟；跨组合并时给每个分组都留名额
        // 后台自动选优只测更短的候选名单（12 个），进一步减少 CPU 与测速风暴
        let pickLimit = autoMode ? 24 : (crossMode ? 48 : 32)
        if candidates.count > pickLimit {
            var chosen: [String] = []
            var seenPick = Set<String>()
            if crossMode {
                for (_, leaves) in groupLeaves {
                    for n in shortlistPickCandidates(leaves, limit: 3) where !seenPick.contains(n) {
                        seenPick.insert(n); chosen.append(n)
                        if chosen.count >= pickLimit { break }
                    }
                    if chosen.count >= pickLimit { break }
                }
            }
            if chosen.count < pickLimit {
                for n in shortlistPickCandidates(candidates, limit: pickLimit) where !seenPick.contains(n) {
                    seenPick.insert(n); chosen.append(n)
                    if chosen.count >= pickLimit { break }
                }
            }
            if !chosen.isEmpty { candidates = chosen }
        }
        let delays = measureCandidateDelays(candidates, directAll: all, proxyGroup: gName, dict: dict)
        let scorer = nodeQualitySnapshot()
        let pickNow = Date().timeIntervalSince1970
        let ranked = delays.map { (name: $0.key, delay: $0.value, quality: scorer.score(node: $0.key, freshDelayMs: $0.value, at: pickNow)) }
        guard let rawBest = ranked.min(by: { $0.delay < $1.delay }) else { return (false, "", -1) }
        // 手动“自动选最快”按当前实测延迟；后台自动选优额外结合历史成功率，避免低延迟但频繁超时的节点反复抢占出口
        let best = autoMode ? (ranked.min(by: { $0.quality < $1.quality }) ?? rawBest) : rawBest
        if autoMode {
            // 滞回：新节点必须比当前质量分好至少 22%，且连续两轮都是同一候选才切换，避免 3 分钟一换出口 IP
            let curD = referenceDelay > 0 ? referenceDelay : (delays[currentLeaf] ?? 0)
            let curName = currentLeaf.isEmpty ? best.name : currentLeaf
            let curQuality = scorer.score(node: curName, freshDelayMs: curD > 0 ? curD : 8000, at: pickNow)
            // 当前节点实测已明显变慢（>=1.2s）时，只要新候选实测延迟低于当前 60% 即可切换，
            // 不被历史成功率惩罚长期卡在慢节点上；其余情况仍要求质量分好 22% 以上。
            let significantlyBetter = curD > 0 && best.name != curName && (best.quality <= curQuality * 0.78 || (curD >= 1200 && best.delay * 10 <= curD * 6))
            if !significantlyBetter {
                smartPickPendingNode = ""
                smartPickPendingAt = 0
                return (true, curName, curD > 0 ? curD : best.delay)
            }
            if smartPickPendingNode == best.name && pickNow - smartPickPendingAt <= 900 {
                smartPickPendingNode = ""
                smartPickPendingAt = 0
            } else {
                smartPickPendingNode = best.name
                smartPickPendingAt = pickNow
                AppLog.log("smart-pick: candidate \(best.name) \(best.delay)ms quality=\(String(format: "%.1f", best.quality)) vs current \(curName) \(curD)ms quality=\(String(format: "%.1f", curQuality)), awaiting confirmation")
                return (true, curName, curD)
            }
        }
        // 组内 + 跨组同时开启：先让每个可选中的子分组各自切到组内最快，再把主组切到合并池全局最快
        if crossMode && groupMode {
            for (gn, leaves) in groupLeaves {
                guard let gobj = dict[gn] as? [String: Any], (gobj["type"] as? String) == "Selector" else { continue }
                let leafSet = Set(leaves)
                let sub = delays.filter { leafSet.contains($0.key) }
                if let subBest = sub.min(by: { $0.value < $1.value }), (gobj["now"] as? String) != subBest.key {
                    _ = selectProxyNode(group: gn, name: subBest.key)
                }
            }
        }
        let gType = (grp["type"] as? String) ?? ""
        if gType == "Selector" {
            guard selectProxyNode(group: gName, name: best.name) else { return (false, "", -1) }
            // 自动选优关闭时，手动选最快视为用户固定该节点，避免下次重建被 simpleMode 覆盖
            if forceManual && !groupMode && !crossMode { _ = updateSettings(["pinnedNode": best.name]) }
            lock.lock()
            let changed = currentLeaf != best.name
            if changed { nodeSwitches += 1 }
            currentNode = best.name
            if changed { lastAction = "switch-node" }
            lastError = ""
            lock.unlock()
            notifyUI { self.uiCurrentNode = best.name }
            publishCurrentDelay(best.delay)
            return (true, best.name, best.delay)
        }
        // 默认 simpleMode 下主组是 url-test，无法直接 PUT 选中叶子节点：
        // 手动“自动选最快”必须真正固定最优节点并切到 Selector 配置后再选中，否则按钮只会返回内核当前节点。
        if forceManual {
            _ = updateSettings(["pinnedNode": best.name])
            rebuildForPinIfNeeded()
            guard let p2 = ControllerHTTP.jsonObject("GET", "/proxies", timeout: 5),
                  let dict2 = p2["proxies"] as? [String: Any] else {
                _ = updateSettings(["pinnedNode": ""])
                return (false, "", -1)
            }
            let gName2 = selectorGroupName(proxies: dict2)
            guard let grp2 = dict2[gName2] as? [String: Any], (grp2["type"] as? String) == "Selector",
                  selectProxyNode(group: gName2, name: best.name) else {
                _ = updateSettings(["pinnedNode": ""])
                return (false, "", -1)
            }
            ControllerHTTP.invalidateCaches()
            lock.lock()
            let changed = currentLeaf != best.name
            if changed { nodeSwitches += 1 }
            currentNode = best.name
            groupNow = gName2
            if changed { lastAction = "switch-node" }
            lastError = ""
            lock.unlock()
            notifyUI { self.uiCurrentNode = best.name }
            publishCurrentDelay(best.delay)
            return (true, best.name, best.delay)
        }
        // URLTest/Fallback 等自动测速组由内核自行切换，不再强行 PUT；展示内核实际选中的叶子节点
        let actualLeaf = resolveNodeChain(dict, group: gName, now: now).leaf
        let shown = actualLeaf.isEmpty ? best.name : actualLeaf
        lock.lock(); currentNode = shown; lock.unlock()
        notifyUI { self.uiCurrentNode = shown }
        publishCurrentDelay(delays[shown] ?? best.delay)
        return (true, shown, delays[shown] ?? best.delay)
    }

    func testHealth(limit: Int) -> [String: Any] {
        guard coreRunning, let p = ControllerHTTP.jsonObject("GET", "/proxies", timeout: 6) else {
            return ["ok": false, "tested": 0, "alive": 0, "dead": 0, "total": 0, "available": 0, "top": [], "message": "内核未运行或控制器不可达"]
        }
        let dict = p["proxies"] as? [String: Any] ?? [:]
        let gName = selectorGroupName(proxies: dict)
        let grp = dict[gName] as? [String: Any] ?? [:]
        let all = grp["all"] as? [String] ?? []
        let groupTypes: Set<String> = ["Selector", "URLTest", "Fallback", "LoadBalance", "Relay"]
        let special: Set<String> = ["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "GLOBAL"]
        var candidates: [String] = []
        for n in all {
            if special.contains(n) { continue }
            let t = (dict[n] as? [String: Any])?["type"] as? String ?? ""
            if groupTypes.contains(t) { continue }
            candidates.append(n)
            if candidates.count >= 50 { break }
        }
        let delays = parallelDelays(candidates, concurrency: 10, timeoutMs: 4000)
        let sorted = delays.sorted { $0.value < $1.value }
        let topN = Array(sorted.prefix(max(1, min(limit > 0 ? limit : 10, 50)))).map { ["name": $0.key, "delay": $0.value] as [String: Any] }
        let cur = currentNodeNameSnapshot()
        let curDelay = delays[cur] ?? 0
        var out: [String: Any] = [
            "ok": true,
            "tested": candidates.count,
            "alive": delays.count,
            "dead": max(0, candidates.count - delays.count),
            "total": candidates.count,
            "available": delays.count,
            "current": cur,
            "currentDelay": curDelay,
            "top": topN
        ]
        if let first = topN.first { out["fastest"] = first }
        return out
    }

    func autoHeal() -> [String: Any] {
        let t0 = Date()
        func msElapsed() -> Int { max(0, Int(Date().timeIntervalSince(t0) * 1000)) }
        func trafficCaptured(_ st: [String: Any]) -> Bool {
            // 本地代理模式（系统代理未开启）内核运行即视为可用，不再强迫接管系统流量
            if (st["tunEnabled"] as? Bool) == true { return (st["tunActive"] as? Bool) == true }
            if (st["sysProxyOn"] as? Bool) == true { return (st["sysProxyActive"] as? Bool) == true }
            return (st["coreRunning"] as? Bool) == true
        }
        func remainingIssues(_ st: [String: Any]) -> [String] {
            var out: [String] = []
            let cr = (st["coreRunning"] as? Bool) ?? false
            let direct = (st["mode"] as? String) == "direct"
            if !cr { out.append("内核未运行") }
            if cr && !direct && (st["sysProxyOn"] as? Bool) == true && (st["sysProxyActive"] as? Bool) != true {
                out.append("系统代理未生效")
            }
            if cr && !direct && (st["tunEnabled"] as? Bool) == true && (st["tunActive"] as? Bool) != true {
                out.append("TUN 未生效")
            }
            if cr && !direct && (st["node"] as? String ?? "").trimmingCharacters(in: .whitespaces).isEmpty {
                out.append("没有可用节点")
            }
            return out
        }
        func step(_ action: String, _ ok: Bool, _ detail: String) -> [String: Any] {
            return ["action": action, "ok": ok, "detail": detail]
        }

        let before = statusDict()
        var steps: [[String: Any]] = []

        if (before["mode"] as? String) == "direct" {
            return ["ok": true, "repaired": true, "changed": false, "summary": "当前为直连模式，无需自愈", "steps": steps, "before": before, "after": before, "remaining": [], "durationMs": msElapsed()]
        }

        var after = before
        let needConnect = (before["coreRunning"] as? Bool) != true
            || ((before["sysProxyOn"] as? Bool) == true && (before["sysProxyActive"] as? Bool) != true && (before["tunActive"] as? Bool) != true)
            || ((before["tunEnabled"] as? Bool) == true && (before["tunActive"] as? Bool) != true)
        if needConnect {
            let ok = connectInternal()
            steps.append(step("connect", ok, ok ? "已开启连接" : (lastErrorSnapshot().isEmpty ? "开启连接失败" : lastErrorSnapshot())))
            after = statusDict()
        }

        if (after["coreRunning"] as? Bool) != true {
            let rem = remainingIssues(after)
            return ["ok": true, "repaired": false, "changed": steps.contains { ($0["ok"] as? Bool) == true }, "summary": "内核未能启动，需要人工检查内核日志或管理员授权", "steps": steps, "before": before, "after": after, "remaining": rem, "durationMs": msElapsed()]
        }

        let nodeName = (after["node"] as? String ?? "").trimmingCharacters(in: .whitespaces)
        var needFastest = nodeName.isEmpty
        if !needFastest {
            let d = delayOf(nodeName, timeoutMs: 4000)
            if d <= 0 { needFastest = true }
        }

        if needFastest {
            let (ok, name, d) = pickFastestSync(forceManual: true)
            if ok && !name.isEmpty && d > 0 {
                steps.append(step("pick_fastest", true, "已切换到最低延迟节点：\(name)（\(d)ms）"))
            } else {
                steps.append(step("pick_fastest", false, "没有可用节点"))
                disconnectInternal(clearPreference: true)
                steps.append(step("disconnect", true, "全部节点不可用，已断开代理并还原直连"))
            }
            after = statusDict()
        }

        let disconnectedFallback = steps.contains { ($0["action"] as? String) == "disconnect" && ($0["ok"] as? Bool) == true }
        let rem = disconnectedFallback ? ["全部节点不可用，已还原直连"] : remainingIssues(after)
        var summary = "网络已恢复正常"
        if disconnectedFallback { summary = "全部节点不可用，已断开代理并还原直连" }
        else if steps.isEmpty { summary = "连接状态正常，无需修复" }
        else if !rem.isEmpty { summary = "已完成部分修复，仍有待处理项：" + rem.joined(separator: "；") }
        else if steps.contains(where: { ($0["action"] as? String) == "pick_fastest" && ($0["ok"] as? Bool) == true }) { summary = "已自动切换到可用节点" }

        return [
            "ok": true,
            "repaired": !disconnectedFallback && rem.isEmpty,
            "changed": steps.contains { ($0["ok"] as? Bool) == true },
            "summary": summary,
            "steps": steps,
            "before": before,
            "after": after,
            "remaining": rem,
            "durationMs": msElapsed()
        ]
    }

    private func refreshUIFlagsSync() {
        let cr = coreRunning
        notifyUI { self.uiCoreRunning = cr }
    }

    // MARK: - 控制 Socket 路由（与 MCP / CLI / URL Scheme 完全兼容）

    func dispatchControl(method: String, path: String, params: [String: String]) -> (Int, [String: Any]) {
        let p = path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let segs = p.components(separatedBy: "/").filter { !$0.isEmpty }
        let head = segs.first ?? ""

        // 简单快路径直接读锁内快照
        if method == "GET" {
            if head == "ping" {
                return (200, ["ok": true, "service": "imrocket", "pid": Int(getpid())])
            }
            if head == "status" {
                return (200, statusDict())
            }
            if head == "kernel-update-status" {
                return (200, ["ok": true, "status": kernelUpdateStatusSnapshot()])
            }
            if head == "app-update-status" {
                return (200, ["ok": true, "status": appUpdateStatusSnapshot()])
            }
            if head == "guard" {
                return (200, guardDict())
            }
            if head == "policy" {
                return (200, policyDict())
            }
        }
        if head == "show" {
            // 唤醒窗口不排引擎串行网络队列，避免测速/自愈进行中唤醒卡顿或客户端超时断开
            DispatchQueue.main.async { [weak self] in self?.onShowMainWindow?() }
            return (200, ["ok": true])
        }
        if head == "quit" || head == "exit" {
            // 彻底退出：走 NSApp.terminate → applicationShouldTerminate → shutdownForQuit 的完整清理链
            // （停内核、还原系统代理、停断网保护、通知 Studio 退出并兜底回收、释放单实例锁）
            DispatchQueue.main.async { NSApp.terminate(nil) }
            return (200, ["ok": true, "message": "正在彻底退出 iMrocket"])
        }
        if head == "remotelink" {
            // RemoteLink 启停与查询走独立控制队列，带排队/等待上限，绝不占用 imrocket.engine 串行队列
            let enqueuedAt = Date()
            let sem = DispatchSemaphore(value: 0)
            let box = ResultBox()
            rlControlQueue.async { [self] in
                defer { sem.signal() }
                if Date().timeIntervalSince(enqueuedAt) > 8 {
                    box.result = (408, ["ok": false, "error": "remotelink 排队超时已丢弃", "dropped": true])
                    return
                }
                RemoteLinkManager.shared.syncNow(self.settings())
                box.result = (200, RemoteLinkManager.shared.info())
            }
            if sem.wait(timeout: .now() + 12) == .timedOut {
                return (504, ["ok": false, "error": "remotelink 响应超时"])
            }
            return box.result
        }

        // 只读测速巡检走独立队列 + 过期排队丢弃，绝不占用引擎串行控制队列（防连接/模式/唤醒被慢测速拖死）
        if head == "health" {
            let lim = Int(params["limit"] ?? "10") ?? 10
            healthCacheLock.lock()
            if let c = healthCache, c.limit == lim, Date().timeIntervalSince(c.at) < 8 {
                healthCacheLock.unlock()
                return (200, c.result)
            }
            healthCacheLock.unlock()
            let enqueuedAt = Date()
            let sem = DispatchSemaphore(value: 0)
            let box = ResultBox()
            healthQueue.async { [self] in
                defer { sem.signal() }
                if Date().timeIntervalSince(enqueuedAt) > 6 {
                    box.result = (408, ["ok": false, "error": "health 排队超时已丢弃", "dropped": true])
                    return
                }
                let r = handleControlSync(method: method, head: head, segs: segs, params: params)
                box.result = r
                if r.0 == 200, (r.1["ok"] as? Bool) != false {
                    healthCacheLock.lock(); healthCache = (lim, Date(), r.1); healthCacheLock.unlock()
                }
            }
            if sem.wait(timeout: .now() + 30) == .timedOut {
                return (504, ["ok": false, "error": "health 超时"])
            }
            return box.result
        }
        if head == "delay" {
            let enqueuedAt = Date()
            let sem = DispatchSemaphore(value: 0)
            let box = ResultBox()
            probeQueue.async { [self] in
                defer { sem.signal() }
                if Date().timeIntervalSince(enqueuedAt) > 8 {
                    box.result = (408, ["ok": false, "error": "delay 排队超时已丢弃", "dropped": true])
                    return
                }
                box.result = handleControlSync(method: method, head: head, segs: segs, params: params)
            }
            if sem.wait(timeout: .now() + 20) == .timedOut {
                return (504, ["ok": false, "error": "delay 超时"])
            }
            return box.result
        }

        // 网络测速最长约 30-60 秒，独立于引擎串行队列执行，不阻塞连接/切换节点等操作
        if head == "speedtest" {
            let raw = (params["via"] ?? "proxy").lowercased()
            let via = raw == "direct" ? "direct" : "proxy"
            let sem = DispatchSemaphore(value: 0)
            let box = ResultBox()
            let started = Date()
            runSpeedtest(via: via) { res, err in
                if let res = res {
                    box.result = (200, ["ok": true, "via": via, "result": res, "elapsedMs": Int(Date().timeIntervalSince(started) * 1000)])
                } else {
                    box.result = (500, ["ok": false, "via": via, "error": err ?? "测速失败"])
                }
                sem.signal()
            }
            if sem.wait(timeout: .now() + 120) == .timedOut {
                return (504, ["ok": false, "error": "测速超时"])
            }
            return box.result
        }

        // 智能体/CLI 导入订阅、单节点链接或 Base64 节点内容：独立连接线程等待完整导入并热应用，不占用引擎串行队列
        if head == "import" && (method == "POST" || method == "GET") {
            let content = (params["content"] ?? params["url"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !content.isEmpty else { return (400, ["ok": false, "error": "缺少 content（订阅地址 / 单节点分享链接 / Base64 内容）"]) }
            guard content.utf8.count <= 60000 else { return (400, ["ok": false, "error": "内容超过 60KB 上限"]) }
            let name = (params["name"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let sem = DispatchSemaphore(value: 0)
            let box = ResultBox()
            addSubscription(url: content, name: name) { ok, msg in
                box.result = (ok ? 200 : 500, ["ok": ok, "message": msg, "source": "agent"])
                sem.signal()
            }
            if sem.wait(timeout: .now() + 130) == .timedOut {
                return (504, ["ok": false, "error": "导入超时，请检查链接可达性或稍后在主窗口查看订阅状态"])
            }
            return box.result
        }

        // 其余操作排入引擎串行队列；只读/非关键请求超时排队丢弃，但「开关连接 / 开关 TUN / 开关系统代理」等用户主动操作永不丢弃！
        let enqueuedAt = Date()
        let isCriticalControl = ["on", "off", "tun", "sysproxy", "kernel", "restart", "apply-settings", "rebuild"].contains(head)
        let maxQueueWait: Double = isCriticalControl ? 9999 : (["best", "autoheal"].contains(head) ? 30.0 : 20.0)
        let sem = DispatchSemaphore(value: 0)
        let box = ResultBox()
        queue.async { [self] in
            if Date().timeIntervalSince(enqueuedAt) > maxQueueWait {
                box.result = (408, ["ok": false, "error": "控制队列繁忙，过期请求已丢弃", "dropped": true])
                sem.signal()
                return
            }
            box.result = self.handleControlSync(method: method, head: head, segs: segs, params: params)
            sem.signal()
        }
        let w = sem.wait(timeout: .now() + (isCriticalControl ? 240 : 200))
        if w == .timedOut {
            return (504, ["ok": false, "error": "操作超时"])
        }
        return box.result
    }

    final class ResultBox: @unchecked Sendable { var result: (Int, [String: Any]) = (500, ["ok": false, "error": "internal"]) }

    private func statusDict() -> [String: Any] {
        lock.lock()
        let cr = coreRunning, cp = Int(corePid), cv = coreVersion, m = mode, nd = currentNode, g = groupNow
        let spOn = sysProxyOn, spAct = sysProxyActive, tOn = tunEnabled, tAct = tunActive, ex = exitIp, exP = exitProbing
        lock.unlock()
        let k = kernelKind()
        return [
            "ok": true,
            "pinnedNode": pinnedNodeName(),
            "app": "iMrocket",
            "version": (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "1.5.0",
            "pid": Int(getpid()),
            "coreRunning": cr,
            "corePid": cp,
            "coreVersion": cv,
            "mode": m,
            "node": nd,
            "groupNow": g,
            "nodePath": nd.isEmpty ? [] : [nd],
            "kernel": k,
            "sysProxyOn": spOn,
            "sysProxyActive": spAct,
            "tunEnabled": tOn,
            "tunActive": tAct,
            "exitIp": ex,
            "exitProbing": exP,
            "timestamp": nowMs()
        ]
    }

    private func guardDict() -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        return [
            "ok": true,
            "running": guardRunning,
            "ticks": ticks,
            "coreRestarts": coreRestarts,
            "nodeSwitches": nodeSwitches,
            "proxyRestores": proxyRestores,
            "proxyReapplies": proxyReapplies,
            "lastCheckAt": lastCheckAt,
            "lastAction": lastAction,
            "lastError": lastError
        ]
    }

    /// 当前选网策略快照（供 MCP / CLI 读取；固定节点时明确标记 smartPickLocked，避免误以为策略已生效）
    private func policyDict() -> [String: Any] {
        let s = settings()
        let group = (s["smartPickGroup"] as? Bool) ?? false
        let cross = (s["smartPickCross"] as? Bool) ?? false
        let pin = pinnedNodeName()
        let mode = group && cross ? "both" : (group ? "group" : (cross ? "cross" : "off"))
        return [
            "ok": true,
            "smartPickGroup": group,
            "smartPickCross": cross,
            "smartPickMode": mode,
            "pinnedNode": pin,
            "smartPickLocked": !pin.isEmpty,
            "note": pin.isEmpty ? "智能选优按当前模式生效" : "当前已锁定节点，智能选优开关已保存但不会自动切换；需用户显式解锁"
        ]
    }

    private func parseControlBool(_ raw: String?) -> Bool? {
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !raw.isEmpty else { return nil }
        if ["1", "true", "yes", "on"].contains(raw) { return true }
        if ["0", "false", "no", "off"].contains(raw) { return false }
        return nil
    }

    private func handleControlSync(method: String, head: String, segs: [String], params: [String: String]) -> (Int, [String: Any]) {
        let writeAction = (method == "POST" || method == "GET")
        if writeAction {
            switch head {
            case "on":
                let ok = connectInternal()
                return (ok ? 200 : 500, ["ok": ok, "status": ok ? "connected" : "failed"])
            case "off":
                disconnectInternal(clearPreference: true)
                return (200, ["ok": true, "status": "disconnected"])
            case "kernel-update":
                let r = startKernelUpdate()
                return (r.0 ? 200 : 500, ["ok": r.0, "message": r.1])
            case "app-update":
                let action = (params["action"] ?? (segs.count > 1 ? segs[1] : "status")).lowercased()
                switch action {
                case "check":
                    startAppUpdateCheck()
                    return (200, ["ok": true, "status": appUpdateStatusSnapshot()])
                case "install":
                    let r = startAppUpdateInstall()
                    return (r.0 ? 200 : 409, ["ok": r.0, "message": r.1, "status": appUpdateStatusSnapshot()])
                default:
                    return (200, ["ok": true, "status": appUpdateStatusSnapshot()])
                }
            case "kernel":
                let rawK = (params["value"] ?? params["kernel"] ?? (segs.count > 1 ? segs[1] : "mihomo")).lowercased()
                let kr = setKernelOnQueue(rawK.contains("sing") ? "sing-box" : "mihomo")
                return (kr.0 ? 200 : 500, ["ok": kr.0, "message": kr.1])
            case "restart":
                let ok = restartCoreInternal()
                return (ok ? 200 : 500, ["ok": ok])
            case "rebuild":
                let ok = runWorkerWrite(["rebuild"], timeout: 120)
                let applied = ok ? (coreRunning ? hotReloadOrRestart() : true) : false
                return (applied ? 200 : 500, ["ok": applied, "message": applied ? "" : lastErrorSnapshot()])
            case "apply-settings":
                let rv = (params["reload"] ?? "1").lowercased()
                let reload = !(rv == "0" || rv == "false")
                let r = applyExternalSettingsSync(restart: params["restart"] == "1" || params["restart"] == "true", reload: reload)
                return (r.0 ? 200 : 500, ["ok": r.0, "message": r.1])
            case "tun":
                let raw = (params["enable"] ?? params["value"] ?? (segs.count > 1 ? segs[1] : "0")).lowercased()
                let on = (raw == "1" || raw == "true" || raw == "on")
                let stack = params["stack"]
                let ok = setTunSync(on, stack: stack)
                return (ok ? 200 : 500, ["ok": ok, "tun": tunActive, "message": ok ? "" : lastErrorSnapshot()])
            case "mode":
                let raw = params["value"] ?? params["mode"] ?? (segs.count > 1 ? segs[1] : "rule")
                let val = raw.lowercased()
                guard ["rule", "global", "direct", "scene"].contains(val) else {
                    return (400, ["ok": false, "message": "用法：imrocket mode <rule|global|direct|scene>"])
                }
                let r = modeSync(val)
                return (r.0 ? 200 : 500, ["ok": r.0, "mode": val, "message": r.1])
            case "node":
                let name = params["name"] ?? (segs.count > 1 ? segs[1] : "")
                if name.isEmpty { return (400, ["ok": false, "message": "用法：imrocket node <节点名>"]) }
                let (ok, msg) = switchNodeSync(name)
                return (ok ? 200 : 500, ["ok": ok, "node": name, "message": msg])
            case "autoheal":
                return (200, autoHeal())
            case "policy":
                let current = settings()
                var patch: [String: Any] = [:]
                for key in ["smartPickGroup", "smartPickCross"] {
                    guard let raw = params[key] else { continue }
                    guard let val = parseControlBool(raw) else {
                        return (400, ["ok": false, "error": "用法：policy smartPickGroup=0|1 [smartPickCross=0|1]"])
                    }
                    if ((current[key] as? Bool) ?? false) != val { patch[key] = val }
                }
                guard !patch.isEmpty else {
                    var out = policyDict(); out["unchanged"] = true
                    return (200, out)
                }
                _ = updateSettings(patch)
                let pinned = !pinnedNodeName().isEmpty
                // 固定节点锁 IP 只能由用户显式解除：只保存策略开关，不自动解锁、不自动切节点
                if !pinned { refreshSmartPickAfterToggle() }
                var out = policyDict()
                out["changed"] = Array(patch.keys).sorted()
                out["applied"] = !pinned
                return (200, out)
            default:
                break
            }
        }
        switch head {
        case "nodes" where method == "GET":
            if !coreRunning { return (200, ["ok": true, "group": groupNowName(), "current": "", "currentNode": "", "nodes": []]) }
            let p = ControllerHTTP.jsonObject("GET", "/proxies", timeout: 6) ?? [:]
            let dict = p["proxies"] as? [String: Any] ?? [:]
            let gName = selectorGroupName(proxies: dict)
            let grp = dict[gName] as? [String: Any] ?? [:]
            let all = (grp["all"] as? [String]) ?? []
            let cur = (grp["now"] as? String) ?? currentNodeNameSnapshot()
            return (200, ["ok": true, "group": gName, "current": cur, "currentNode": currentNodeNameSnapshot(), "nodes": all])
        case "delay" where writeAction:
            let name = params["name"] ?? params["node"] ?? (segs.count > 1 ? segs[1] : "")
            guard !name.isEmpty else { return (400, ["ok": false, "message": "用法：imrocket delay <节点名>"]) }
            let d = delayOf(name, timeoutMs: 6000)
            return (200, d > 0 ? ["ok": true, "name": name, "delay": d] : ["ok": false, "name": name, "delay": 0])
        case "best" where writeAction:
            if !pinnedNodeName().isEmpty { _ = updateSettings(["pinnedNode": ""]) }
            let (ok, name, d) = pickFastestSync(forceManual: true)
            return (200, ok ? ["ok": true, "name": name, "delay": d] : ["ok": false, "error": "未找到可用节点"])
        case "health" where writeAction:
            let lim = Int(params["limit"] ?? "10") ?? 10
            return (200, testHealth(limit: lim))
        default:
            break
        }
        return (404, ["ok": false, "error": "未知路由 \(method) /\(head)"])
    }

    private func modeSync(_ newMode: String) -> (Bool, String) {
        let normalized = newMode.lowercased()
        if ["rule", "global", "direct"].contains(normalized) && kernelKind() == "mihomo" {
            let r = ControllerHTTP.request("PATCH", "/configs", body: "{\"mode\":\"\(normalized)\"}", timeout: 8)
            if r.status == 204 || r.status == 200 {
                lock.lock(); mode = normalized; lock.unlock()
                _ = updateSettings(["mode": normalized])
                refreshUIFlags()
                return (true, "")
            }
        }
        _ = updateSettings(["mode": normalized])
        if runWorkerWrite(["rebuild"], timeout: 60) {
            if coreRunning && !hotReloadOrRestart() {
                return (false, "模式配置已写入，但应用到内核失败：" + lastErrorSnapshot())
            }
            lock.lock(); mode = normalized; lock.unlock()
            refreshCoreState()
            syncNodeAndModeFromCore()
            return (true, coreRunning ? "" : "模式已保存，开启连接后生效")
        }
        return (false, lastErrorSnapshot())
    }

    private func switchNodeSync(_ name: String) -> (Bool, String) {
        let oldPin = pinnedNodeName()
        _ = updateSettings(["pinnedNode": name])
        rebuildForPinIfNeeded()
        let g = groupNowName()
        let bodyData = try? JSONSerialization.data(withJSONObject: ["name": name])
        guard let body = bodyData.flatMap({ String(data: $0, encoding: .utf8) }) else {
            _ = updateSettings(["pinnedNode": oldPin])
            return (false, "编码失败")
        }
        let r = ControllerHTTP.request("PUT", "/proxies/\(ControllerHTTP.urlEncode(g))", body: body, timeout: 10)
        let ok = r.status == 204 || r.status == 200
        if ok {
            ControllerHTTP.invalidateCaches()
            lock.lock(); currentNode = name; lock.unlock()
            refreshUIFlags()
            notifyUI { self.uiCurrentNode = name }
            AppLog.log("pinned: user selected \(name)")
        } else {
            _ = updateSettings(["pinnedNode": oldPin])
        }
        return (ok, ok ? "" : "控制器切换失败，节点名可能不存在")
    }

    // MARK: - URL Scheme（imrocket://、历史兼容前缀、sub://）

    func handleScheme(_ urlStr: String) {
        guard let comps = URLComponents(string: urlStr) else { return }
        let host = (comps.host ?? "").lowercased()
        let q = URLQueryItem.values(from: comps.queryItems ?? [])
        if host == "connect" {
            setConnected(true)
            if q["autoclose"] != "true" { onShowMainWindow?() }
        } else if host == "disconnect" {
            setConnected(false)
        } else if host == "mode", let m = q["mode"] ?? comps.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).split(separator: "/").first.map(String.init), !m.isEmpty {
            let mapped = m == "proxy" ? "global" : (m == "config" ? "rule" : m)
            switchMode(mapped)
        } else if host == "route" {
            let seg = comps.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).split(separator: "/").first.map(String.init) ?? ""
            let mapped: String = seg == "proxy" || seg == "global" ? "global" : (seg == "direct" ? "direct" : (seg == "scene" ? "scene" : "rule"))
            switchMode(mapped)
        } else if host == "select", let n = q["s"] ?? q["name"], !n.isEmpty {
            selectNode(n)
        } else if host == "node", let n = q["name"] ?? q["s"], !n.isEmpty {
            selectNode(n)
        } else if host == "autoheal" {
            queue.async { _ = self.autoHeal() }
        } else if host == "show" || host == "main" {
            onShowMainWindow?()
        } else {
            // 复杂配置/模块/脚本链接交给按需 Studio 处理，处理完关闭 Studio 不影响内核
            presentStudio(extraArgs: [urlStr])
        }
    }

    // MARK: - 高级工具箱（按需拉起，作为主窗口的高级形态切入；关闭不影响原生网络）

    private var studioProcess: Process?
    private var studioLaunching = false
    private var studioExitHandler: (() -> Void)?
    /// 由 AppDelegate 注入：把工具台作为「同一个应用窗口的另一种形态」打开（隐藏主窗口、退出时恢复）
    var openStudioPresenter: (([String]) -> Void)?

    func presentStudio(extraArgs: [String] = []) {
        // 可能由控制 Socket / 后台队列触发（如 URL Scheme），窗口切换必须回到主线程
        let run = { [weak self] in
            guard let self else { return }
            if let p = self.openStudioPresenter { p(extraArgs) } else { self.openStudio(extraArgs: extraArgs) }
        }
        if Thread.isMainThread { run() } else { DispatchQueue.main.async(execute: run) }
    }

    func openStudio(extraArgs: [String] = [], frame: NSRect? = nil, onExit: (() -> Void)? = nil) {
        let bin = EnvPaths.studioBinary
        guard FileManager.default.fileExists(atPath: bin) else {
            notifyUI { self.uiLastError = "未找到高级工具箱组件，请重新安装 iMrocket" }
            onExit?()
            return
        }
        // 防多开与即时唤醒：若已有 Studio 在跑（本壳拉起的句柄在跑，或磁盘上已有 studio.sock 可连），直接发 SHOW 唤醒原窗口，绝不新起 Electron 进程
        let studioSock = userData + "/studio.sock"
        if studioProcess?.isRunning == true || FileManager.default.fileExists(atPath: studioSock) {
            DispatchQueue.global(qos: .userInitiated).async {
                if self.sendSimpleCommand(socketPath: studioSock, line: "SHOW", timeout: 1.5) {
                    DispatchQueue.main.async { self.onStudioShown?() }
                    return
                }
                // 旧版本 Studio 没有 studio.sock 时才回退原有机制
                DispatchQueue.main.async { self.openStudioFallback(bin: bin, extraArgs: extraArgs, frame: frame, onExit: onExit) }
            }
            return
        }
        openStudioFallback(bin: bin, extraArgs: extraArgs, frame: frame, onExit: onExit)
    }

    var onStudioShown: (() -> Void)?

    private func sendSimpleCommand(socketPath: String, line: String, timeout: Double) -> Bool {
        let fd = socket(AF_UNIX, Int32(SOCK_STREAM), 0)
        if fd < 0 { return false }
        defer { close(fd) }
        var tv = timeval(tv_sec: 1, tv_usec: 500000)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let maxLen = MemoryLayout.size(ofValue: addr.sun_path) - 1
        guard socketPath.utf8.count <= maxLen else { return false }
        withUnsafeMutablePointer(to: &addr.sun_path) { dst in
            _ = dst.withMemoryRebound(to: CChar.self, capacity: maxLen + 1) { p in strncpy(p, socketPath, maxLen) }
        }
        let ok = withUnsafePointer(to: &addr) { ptr -> Bool in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in connect(fd, sa, socklen_t(MemoryLayout<sockaddr_un>.size)) == 0 }
        }
        guard ok else { return false }
        let payload = Array((line + "\n").utf8)
        guard payload.withUnsafeBytes({ Darwin.send(fd, $0.baseAddress, $0.count, Int32(MSG_NOSIGNAL)) }) == payload.count else { return false }
        var buf = [UInt8](repeating: 0, count: 16)
        let n = recv(fd, &buf, buf.count, 0)
        return n > 0
    }

    private func openStudioFallback(bin: String, extraArgs: [String], frame: NSRect?, onExit: (() -> Void)?) {
        if studioLaunching { return }
        let already = studioProcess?.isRunning ?? false
        if already {
            if let onExit { studioExitHandler = onExit }
        } else {
            studioExitHandler = onExit
            studioLaunching = true
        }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: bin)
        p.arguments = ["--studio"] + extraArgs
        var env = ProcessInfo.processInfo.environment
        env["IMROCKET_STUDIO"] = "1"
        env["IMROCKET_USER_DATA"] = userData
        env["IMROCKET_RESOURCES_DIR"] = EnvPaths.resourcesDir
        if !already, let frame, let screenH = NSScreen.screens.first?.frame.height {
            // NSWindow.frame 原点在左下；Electron bounds 原点在左上
            let topY = screenH - frame.maxY
            env["IMROCKET_STUDIO_FRAME"] = "\(Int(frame.origin.x)),\(Int(topY)),\(Int(frame.size.width)),\(Int(frame.size.height))"
        }
        p.environment = env
        if already {
            // 仅用于把现有工具箱窗口拉到前台（新实例被 Electron 单实例锁立刻退出），绝不能挂恢复主窗口的回调
            p.terminationHandler = { _ in AppLog.log("Studio activate helper exited") }
        } else {
            p.terminationHandler = { [weak self] _ in
                DispatchQueue.main.async {
                    AppLog.log("Studio exited")
                    let cb = self?.studioExitHandler
                    self?.studioExitHandler = nil
                    self?.studioProcess = nil
                    cb?()
                }
            }
            studioProcess = p
        }
        do {
            try p.run()
            studioLaunching = false
            if !already { AppLog.log("Studio launched pid=\(p.processIdentifier)") }
        } catch {
            AppLog.log("Studio launch failed: \(error)")
            if !already {
                studioExitHandler = nil
                studioProcess = nil
                onExit?()
            }
        }
    }


    // MARK: - 订阅与内核设置（供原生 UI 调用，全部后台串行执行）

    func readSubscriptions() -> (subs: [[String: Any]], autoUpdateMin: Int) {
        let subs = JSONFile.readArray(userData + "/subscriptions.json")
        let m = (settings()["autoUpdateMin"] as? Int) ?? (settings()["autoUpdateMin"] as? NSNumber)?.intValue ?? 0
        return (subs, m)
    }

    /// 长 worker 任务统一入口：在 slowWorkerQueue 串行执行（写操作加文件写锁），绝不占用引擎状态队列。
    /// completion 在 slowWorkerQueue 回调；需要改引擎状态时由调用方 queue.async 回到引擎队列。
    private func runSlowWorkerTask(_ args: [String], timeout: Double, busy: String, write: Bool = true, completion: @escaping (Bool, [String: Any]?) -> Void) {
        if !busy.isEmpty { setBusy(busy) }
        slowWorkerQueue.async { [weak self] in
            guard let self = self else { return }
            let r: (ok: Bool, obj: [String: Any]?)
            if write {
                r = self.withWorkerWriteLock { self.runWorkerRaw(args, timeout: timeout) }
            } else {
                r = self.runWorkerRaw(args, timeout: timeout)
            }
            if !busy.isEmpty { self.setBusy("") }
            completion(r.ok, r.obj)
        }
    }

    private func workerErr(_ obj: [String: Any]?, fallback: String) -> String {
        let e = (obj?["error"] as? String) ?? (obj?["message"] as? String) ?? self.lastErrorSnapshot()
        return e.isEmpty ? fallback : e
    }

    func addSubscription(url: String, name: String, completion: ((Bool, String) -> Void)? = nil) {
        let cr = coreRunningSnapshot()
        // 统一走 --content：由 addSubscriptionCore 识别订阅地址 / 单节点分享链接 / Base64 内容，避免节点链接被当成 HTTP 订阅下载
        var args = ["import-sub", "--content", url, "--core-running", cr ? "1" : "0"]
        if !name.isEmpty { args += ["--name", name] }
        runSlowWorkerTask(args, timeout: 120, busy: "正在拉取订阅…") { [weak self] ok, obj in
            guard let self = self else { return }
            if !ok {
                // 根因修复：worker 本身失败时必须展示真实失败原因，不能误报成“已下载但应用到内核失败”
                let msg = self.workerErr(obj, fallback: "导入失败，请检查链接或网络后重试")
                DispatchQueue.main.async { completion?(false, msg) }
                return
            }
            self.queue.async {
                let applyOk = self.reloadAfterWorkerChange()
                let msg: String
                if !applyOk {
                    let e = self.lastErrorSnapshot()
                    msg = "订阅已下载，但应用到内核失败：" + (e.isEmpty ? "请稍后重试或重启应用" : e)
                } else {
                    msg = "订阅已导入并同步到节点组"
                }
                DispatchQueue.main.async { completion?(applyOk, msg) }
            }
        }
    }

    /// 编辑已导入订阅的元信息（名称 / 链接），只落盘不改节点内容；走常驻快速 worker，毫秒级返回
    func updateSubscriptionMeta(id: String, name: String, url: String, completion: ((Bool, String) -> Void)? = nil) {
        setBusy("正在保存订阅信息…")
        runFastWorker(["update-sub-meta", "--id", id, "--name", name, "--url", url], timeout: 10, write: true) { [weak self] ok, obj in
            guard let self = self else { return }
            self.setBusy("")
            if ok { self.dataRevision += 1 }
            let msg = ok ? "" : self.workerErr(obj, fallback: "保存失败，请稍后重试")
            completion?(ok, msg)
        }
    }

    func refreshSubscription(id: String, completion: ((Bool, String) -> Void)? = nil) {
        let cr = coreRunningSnapshot()
        runSlowWorkerTask(["refresh-sub", "--id", id, "--core-running", cr ? "1" : "0"], timeout: 120, busy: "正在检查订阅更新…") { [weak self] ok, obj in
            guard let self = self else { return }
            if !ok {
                let msg = self.workerErr(obj, fallback: "更新失败：请检查网络或链接后重试")
                self.lock.lock(); self.lastError = msg; self.lock.unlock(); self.publishFlags(lastErr: msg)
                DispatchQueue.main.async { completion?(false, msg) }
                return
            }
            let o = obj ?? [:]
            let name = String(describing: o["name"] ?? "订阅")
            let n = (o["nodeCount"] as? Int) ?? (o["nodeCount"] as? NSNumber)?.intValue ?? 0
            let delta = (o["nodeDelta"] as? Int) ?? (o["nodeDelta"] as? NSNumber)?.intValue ?? 0
            let changed = (o["changed"] as? Bool) ?? false
            let cfgChanged = (o["configChanged"] as? Bool) ?? false
            let finish: (Bool, String) -> Void = { okFinal, msg in
                if !okFinal {
                    self.lock.lock(); self.lastError = msg; self.lock.unlock(); self.publishFlags(lastErr: msg)
                }
                DispatchQueue.main.async { completion?(okFinal, msg) }
            }
            if !cfgChanged {
                DispatchQueue.main.async { self.dataRevision += 1 }
                if changed {
                    let sign = delta >= 0 ? "+\(delta)" : "\(delta)"
                    finish(true, "「\(name)」已更新为 \(n) 个节点（变化 \(sign)）")
                } else {
                    finish(true, "「\(name)」已检查：内容无变化（当前 \(n) 个节点，已是最新）")
                }
                return
            }
            self.queue.async {
                let applyOk = self.reloadAfterWorkerChange()
                if !applyOk {
                    finish(false, "「\(name)」订阅已下载，但应用到运行内核失败：\(self.lastErrorSnapshot())")
                } else if changed {
                    let sign = delta >= 0 ? "+\(delta)" : "\(delta)"
                    finish(true, "「\(name)」已更新为 \(n) 个节点（变化 \(sign)），已同步到内核")
                } else {
                    finish(true, "「\(name)」已检查：内容无变化（当前 \(n) 个节点，已是最新）")
                }
            }
        }
    }

    func updateAllSubscriptions(completion: ((Bool, String) -> Void)? = nil) {
        let cr = coreRunningSnapshot()
        runSlowWorkerTask(["update-subs", "--via", "auto", "--core-running", cr ? "1" : "0"], timeout: 240, busy: "正在检查全部订阅更新…") { [weak self] okIn, obj in
            guard let self = self else { return }
            func intVal(_ o: [String: Any], _ k: String) -> Int { (o[k] as? Int) ?? (o[k] as? NSNumber)?.intValue ?? 0 }
            func finish(_ ok: Bool, _ msg: String) {
                if !ok { self.lock.lock(); self.lastError = msg; self.lock.unlock(); self.publishFlags(lastErr: msg) }
                DispatchQueue.main.async { completion?(ok, msg) }
            }
            guard okIn, let o = obj else {
                let raw = obj ?? [:]
                let fList = raw["failures"] as? [[String: Any]] ?? []
                let msg: String
                if let f0 = fList.first {
                    msg = "订阅更新失败（\(fList.count) 个）：\(String(describing: f0["name"] ?? "")) · \(String(describing: f0["error"] ?? "网络错误").prefix(80))"
                } else {
                    msg = "更新失败：" + self.workerErr(obj, fallback: "请稍后重试")
                }
                finish(false, msg)
                return
            }
            let okCount = intVal(o, "okCount"), failCount = intVal(o, "failCount"), contentChanged = intVal(o, "contentChanged"), totalNodes = intVal(o, "totalNodes"), deltaTotal = intVal(o, "nodeDeltaTotal")
            let cfgChanged = (o["configChanged"] as? Bool) ?? false
            let buildMsg: (Bool) -> (Bool, String) = { ok in
                var msg = ""
                if contentChanged > 0 || ok {
                    let sign = deltaTotal >= 0 ? "+\(deltaTotal)" : "\(deltaTotal)"
                    if contentChanged > 0 {
                        msg = "已更新 \(contentChanged) 个订阅（共 \(totalNodes) 节点，净变化 \(sign)），已同步到节点组"
                    } else if okCount > 0 && failCount == 0 {
                        msg = "已检查 \(okCount) 个订阅：内容均无变化，已是最新（共 \(totalNodes) 节点）"
                    } else if okCount == 0 && failCount == 0 {
                        msg = "没有需要联网更新的远程订阅（本地订阅已重新加载）"
                    } else {
                        msg = "部分订阅已检查：\(okCount) 个正常，\(failCount) 个失败"
                    }
                    if failCount > 0, let failures = o["failures"] as? [[String: Any]], let f0 = failures.first {
                        let fname = String(describing: f0["name"] ?? "订阅")
                        let ferr = String(describing: f0["error"] ?? "失败").prefix(60)
                        msg += "（\(fname)：\(ferr)）"
                    }
                    return (ok, msg)
                }
                let fList = o["failures"] as? [[String: Any]] ?? []
                if let f0 = fList.first {
                    msg = "订阅更新失败（\(fList.count) 个）：\(String(describing: f0["name"] ?? "")) · \(String(describing: f0["error"] ?? "网络错误").prefix(80))"
                } else {
                    msg = "订阅更新失败：" + self.workerErr(o, fallback: "请稍后重试")
                }
                return (false, msg)
            }
            if contentChanged > 0 || cfgChanged {
                self.queue.async {
                    let applied = self.reloadAfterWorkerChange()
                    if applied {
                        finish(true, buildMsg(true).1)
                    } else {
                        finish(false, "订阅已拉取，但同步到内核失败：\(self.lastErrorSnapshot())")
                    }
                }
            } else {
                DispatchQueue.main.async { self.dataRevision += 1 }
                let (okFinal, msg) = buildMsg(true)
                finish(okFinal, msg)
            }
        }
    }

    func removeSubscription(id: String, completion: ((Bool, String) -> Void)? = nil) {
        runSlowWorkerTask(["remove-sub", "--id", id], timeout: 60, busy: "正在移除订阅…") { [weak self] ok, obj in
            guard let self = self else { return }
            let finish: (Bool, String) -> Void = { okFinal, msg in
                DispatchQueue.main.async { completion?(okFinal, msg) }
            }
            if ok {
                self.queue.async {
                    let applied = self.reloadAfterWorkerChange()
                    if applied {
                        finish(true, "")
                    } else {
                        finish(false, self.workerErr(nil, fallback: "订阅已移除，但应用新配置失败"))
                    }
                }
            } else {
                DispatchQueue.main.async { self.dataRevision += 1 }
                finish(false, self.workerErr(obj, fallback: "移除订阅失败"))
            }
        }
    }

    func setAutoUpdateMin(_ minutes: Int) {
        _ = updateSettings(["autoUpdateMin": max(0, minutes)])
    }

    func setKernel(_ kind: String, completion: ((Bool, String) -> Void)? = nil) {
        queue.async {
            let r = self.setKernelOnQueue(kind)
            DispatchQueue.main.async { completion?(r.0, r.1) }
        }
    }

    private func setKernelOnQueue(_ kind: String) -> (Bool, String) {
        var result: (Bool, String) = (false, "")
        func setResult(_ ok: Bool, _ msg: String) { result = (ok, msg) }

            let k = (kind.lowercased().contains("sing")) ? "sing-box" : "mihomo"
            let kSetting = k == "sing-box" ? "singbox" : "mihomo" // 标准 TS KernelKind 写法，不带连字符
            let prevKernelKind = self.kernelKind()
            let prevSetting = prevKernelKind == "sing-box" ? "singbox" : "mihomo"
            if k == prevKernelKind {
                setResult(true, "当前已是 " + (k == "sing-box" ? "sing-box" : "mihomo") + " 内核")
                return result
            }
            self.setBusy("正在切换到 " + (k == "sing-box" ? "sing-box" : "mihomo") + "…")
            defer { self.setBusy("") }
            // 1. 先把目标内核写入 settings 并生成/预校验目标配置；若配置校验失败则立即恢复原内核设置且不动现有内核进程
            _ = self.updateSettings(["kernel": kSetting])
            let built = self.runWorkerRaw(["rebuild"], timeout: 90)
            if !built.ok {
                _ = self.updateSettings(["kernel": prevSetting])
                _ = self.runWorkerRaw(["rebuild"], timeout: 90)
                self.refreshCoreState()
                DispatchQueue.main.async { self.dataRevision += 1 }
                let reason = self.lastErrorSnapshot()
                self.publishFlags(lastErr: "切换内核失败，已保留原内核：" + (reason.isEmpty ? "目标配置未通过内核校验" : reason))
                setResult(false, self.lastErrorSnapshot())
                return result
            }
            // 2. 停掉旧内核并拉起新内核（重启前旧内核必须让出 mixed/controller 端口，restartCoreInternal 已按 tun 状态处理 helper）
            let needRun = self.wantConnected || self.coreRunning || ((self.settings()["nativeConnected"] as? Bool) ?? false)
            if needRun {
                self.lock.lock(); self.wantConnected = true; self.lock.unlock()
                let restarted = self.restartCoreInternal() && self.waitForCore(timeout: 20)
                if restarted {
                    self.applyPostCoreConnectedState(self.loadSettingsAfter(), tunOn: ((self.settings()["tun"] as? [String: Any])?["enable"] as? Bool) ?? false)
                    DispatchQueue.main.async { self.dataRevision += 1 }
                    self.publishFlags(lastErr: "")
                    setResult(true, "已切换到 " + (k == "sing-box" ? "sing-box" : "mihomo") + " 内核")
                    return result
                }
                // 3. 新内核启动失败：回滚原内核设置并重建原配置、重启恢复原网络
                _ = self.updateSettings(["kernel": prevSetting, "nativeConnected": needRun ? true : false])
                _ = self.runWorkerRaw(["rebuild"], timeout: 90)
                self.lock.lock(); self.wantConnected = true; self.lock.unlock()
                _ = self.restartCoreInternal()
                self.applyPostCoreConnectedState(self.loadSettingsAfter(), tunOn: ((self.settings()["tun"] as? [String: Any])?["enable"] as? Bool) ?? false)
                DispatchQueue.main.async { self.dataRevision += 1 }
                self.publishFlags(lastErr: "新内核启动验证未通过，已自动切回原内核并恢复网络")
                setResult(false, self.lastErrorSnapshot())
                return result
            }
            self.refreshCoreState()
            DispatchQueue.main.async { self.dataRevision += 1 }
            setResult(true, k == "sing-box" ? "已切换到 sing-box 内核（开启连接后生效）" : "已切换到 mihomo 内核（开启连接后生效）")
        return result
    }

    // MARK: - 后台内核下载与更新（由原生壳常驻引擎全权负责，关窗口/切窗口不中断）

    private func publishKernelUpdate(_ patch: [String: Any]) {
        DispatchQueue.main.async {
            var s = self.kernelUpdateStatus
            for (k, v) in patch { s[k] = v }
            s["updatedAt"] = Date().timeIntervalSince1970
            self.kernelUpdateStatus = s
        }
    }

    func kernelUpdateStatusSnapshot() -> [String: Any] {
        var r = kernelUpdateStatus
        if Thread.isMainThread { return kernelUpdateStatus }
        // 非主线程安全读取主线程快照
        DispatchQueue.main.sync { r = self.kernelUpdateStatus }
        return r
    }

    /// 只检查内核是否有新版（不下载）；发现新版时把状态置为 available，由设置页/全局提示条引导用户更新
    func startKernelUpdateCheck(interactive: Bool = true) {
        lock.lock()
        if kernelUpdateBusy { lock.unlock(); return }
        kernelUpdateBusy = true
        let runningCopy = coreRunning
        lock.unlock()
        if interactive {
            DispatchQueue.main.async { self.kernelUpdateStatus = ["phase": "checking", "percent": 0, "kernel": self.kernelKind()] }
        }
        DispatchQueue.global(qos: .utility).async { [weak self] in
            guard let self = self else { return }
            defer { self.lock.lock(); self.kernelUpdateBusy = false; self.lock.unlock() }
            self.lock.lock(); let prevLastError = self.lastError; self.lock.unlock()
            let r = self.runWorkerRaw(["core-check-update", "--core-running", runningCopy ? "1" : "0"], timeout: 45)
            if !r.ok && !interactive {
                // 后台静默巡检失败不污染首页/状态栏的错误提示
                self.lock.lock(); self.lastError = prevLastError; self.lock.unlock()
            }
            guard r.ok, let latest = (r.obj?["version"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !latest.isEmpty else {
                if interactive {
                    let reason = (r.obj?["error"] as? String) ?? "检查内核更新失败，请检查网络后重试"
                    self.publishKernelUpdate(["phase": "error", "reason": reason])
                }
                return
            }
            self.lock.lock(); let cur = self.coreVersion.trimmingCharacters(in: .whitespacesAndNewlines); self.lock.unlock()
            if cur.isEmpty || AppUpdater.isNewerVersion(latest, than: cur) {
                let msg = cur.isEmpty ? "发现新内核版本 v\(latest)" : "发现新内核版本 v\(latest)（当前 v\(cur)）"
                self.publishKernelUpdate(["phase": "available", "version": latest, "current": cur, "percent": 0, "kernel": self.kernelKind(), "message": msg])
            } else if interactive {
                self.publishKernelUpdate(["phase": "done", "version": latest, "percent": 100, "message": "内核已是最新版本 " + (cur.isEmpty ? latest : cur)])
            } else {
                let snap = self.kernelUpdateStatusSnapshot()
                if String(describing: snap["phase"] ?? "idle") == "available" {
                    self.publishKernelUpdate(["phase": "idle", "percent": 0, "message": ""])
                }
            }
        }
    }

    func startKernelUpdate() -> (Bool, String) {
        lock.lock()
        if kernelUpdateBusy { lock.unlock(); return (true, "内核正在更新中") }
        kernelUpdateBusy = true
        lock.unlock()
        DispatchQueue.main.async { self.kernelUpdateStatus = ["phase": "checking", "percent": 0, "kernel": self.kernelKind()] }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            defer {
                self.lock.lock(); self.kernelUpdateBusy = false; self.lock.unlock()
            }
            let electron = EnvPaths.workerElectron
            let preload = EnvPaths.workerPreload
            let script = EnvPaths.workerPath
            guard FileManager.default.fileExists(atPath: electron), FileManager.default.fileExists(atPath: script) else {
                self.publishKernelUpdate(["phase": "error", "reason": "更新组件缺失"])
                return
            }
            // 先轻量查上游版本：已是最新就直接结束，不再下载几十 MB 安装包
            self.lock.lock(); let coreRunningCopy = self.coreRunning; let currentBefore = self.coreVersion; self.lock.unlock()
            let preCheck = self.runWorkerRaw(["core-check-update", "--core-running", coreRunningCopy ? "1" : "0"], timeout: 45)
            if preCheck.ok, let latest = (preCheck.obj?["version"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !latest.isEmpty,
               !currentBefore.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
               !AppUpdater.isNewerVersion(latest, than: currentBefore) {
                self.publishKernelUpdate(["phase": "done", "version": latest, "percent": 100, "message": "当前内核已是最新版本 " + currentBefore])
                return
            }
            let p = Process()
            p.executableURL = URL(fileURLWithPath: electron)
            var args: [String] = []
            if FileManager.default.fileExists(atPath: preload) { args += ["-r", preload] }
            args += [script, "core-update-download", "--core-running", self.coreRunning ? "1" : "0"]
            p.arguments = args
            var env = ProcessInfo.processInfo.environment.filter { $0.key.hasPrefix("IMROCKET_") }.mapValues { $0 }
            env["ELECTRON_RUN_AS_NODE"] = "1"
            env["IMROCKET_USER_DATA"] = self.userData
            env["IMROCKET_RESOURCES_DIR"] = EnvPaths.resourcesDir
            p.environment = env
            let outPipe = Pipe()
            p.standardOutput = outPipe
            p.standardError = outPipe
            let lineGroup = DispatchGroup()
            let resultLock = NSLock()
            let pendingLock = NSLock()
            var finalObj: [String: Any]? = nil
            var pending = ""
            let handleLine: (String) -> Void = { raw in
                if raw.hasPrefix("__CORE_STAGE__") {
                    let st = String(raw.dropFirst("__CORE_STAGE__".count)).trimmingCharacters(in: .whitespacesAndNewlines)
                    if st.hasPrefix("downloading:") {
                        let ver = String(st.dropFirst("downloading:".count))
                        self.publishKernelUpdate(["phase": "downloading", "version": ver, "percent": 0])
                    } else if st == "verifying" || st == "verified" {
                        self.publishKernelUpdate(["phase": "verifying", "percent": 100])
                    }
                } else if raw.hasPrefix("__CORE_PROGRESS__") {
                    if let d = String(raw.dropFirst("__CORE_PROGRESS__".count)).data(using: .utf8), let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
                        self.publishKernelUpdate(["phase": "downloading", "percent": j["percent"] ?? 0, "received": j["received"] ?? 0, "total": j["total"] ?? 0])
                    }
                } else if raw.hasPrefix("__WORKER_JSON__") {
                    if let d = String(raw.dropFirst("__WORKER_JSON__".count)).data(using: .utf8), let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
                        resultLock.lock(); finalObj = j; resultLock.unlock()
                    }
                }
            }
            lineGroup.enter()
            outPipe.fileHandleForReading.readabilityHandler = { fh in
                let data = fh.availableData
                if data.isEmpty {
                    outPipe.fileHandleForReading.readabilityHandler = nil
                    pendingLock.lock(); let rest = pending; pending = ""; pendingLock.unlock()
                    if !rest.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { handleLine(rest) }
                    lineGroup.leave()
                    return
                }
                guard let text = String(data: data, encoding: .utf8) else { return }
                pendingLock.lock()
                pending += text
                let parts = pending.components(separatedBy: "\n")
                pending = parts.last ?? ""
                pendingLock.unlock()
                for raw in parts.dropLast() { handleLine(raw) }
            }
            do { try p.run() } catch {
                self.publishKernelUpdate(["phase": "error", "reason": "无法启动下载任务：" + error.localizedDescription])
                return
            }
            lock.lock(); self.kernelUpdateTask = p; lock.unlock()
            // 等待下载子进程完成（最长 12 分钟），下载在原生壳子进程中运行，不受窗口开关影响
            let deadline = Date().addingTimeInterval(720)
            while p.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.5) }
            if p.isRunning { p.terminate(); Thread.sleep(forTimeInterval: 1); if p.isRunning { kill(p.processIdentifier, SIGKILL) } }
            lock.lock(); self.kernelUpdateTask = nil; lock.unlock()
            _ = lineGroup.wait(timeout: .now() + 3)

            resultLock.lock(); let obj = finalObj; resultLock.unlock()
            guard let o = obj, (o["ok"] as? Bool) == true, let src = o["file"] as? String, FileManager.default.fileExists(atPath: src), let version = o["version"] as? String else {
                let reason = (obj?["error"] as? String) ?? "下载失败或超时"
                // 若只是当前版本已是最新，由版本比较前置拦截，这里如实报错误原因
                self.publishKernelUpdate(["phase": "error", "reason": reason])
                return
            }
            // 检查是否比当前运行版本新（统一去掉前缀 v 后再比较，避免 v1.19.35 != 1.19.35 反复重复下载已是最新的内核）
            self.lock.lock(); let runningVer = self.coreVersion; self.lock.unlock()
            func normalizeCoreVer(_ s: String) -> String {
                return s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().replacingOccurrences(of: "^v", with: "", options: .regularExpression)
            }
            let curNorm = normalizeCoreVer(runningVer)
            let newNorm = normalizeCoreVer(version)
            // 只有上游确实比当前运行版本更新才安装；相等或本地版本更新时不降级、不重复安装
            if !curNorm.isEmpty && !AppUpdater.isNewerVersion(newNorm, than: curNorm) {
                // 已是最新：清掉刚下载的临时文件，不再重复安装/重启
                try? FileManager.default.removeItem(atPath: src)
                self.publishKernelUpdate(["phase": "done", "version": version, "percent": 100, "message": "当前内核已是最新版本 " + version])
                return
            }
            // 安装到用户目录（无需管理员密码、绝不修改 .app 内签名文件）
            self.publishKernelUpdate(["phase": "installing", "version": version, "percent": 100])
            let kName = self.kernelKind() == "sing-box" ? "sing-box" : "mihomo"
            let arch = self.isArm64() ? "arm64" : "x64"
            let installDir = self.userData + "/kernels/bin"
            try? FileManager.default.createDirectory(atPath: installDir, withIntermediateDirectories: true)
            let dest = installDir + "/" + kName + "-" + arch + "-" + version
            try? FileManager.default.removeItem(atPath: dest)
            let prevPointerPath = self.userData + (kName == "sing-box" ? "/kernel-bin-singbox.path" : "/kernel-bin-mihomo.path")
            let prevPointer = try? String(contentsOfFile: prevPointerPath, encoding: .utf8)
            do {
                try FileManager.default.copyItem(atPath: src, toPath: dest)
                try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: dest)
            } catch {
                self.publishKernelUpdate(["phase": "error", "reason": "安装内核文件失败：" + error.localizedDescription])
                return
            }
            // 写新内核指针并重启托管内核验证
            try? dest.write(toFile: prevPointerPath, atomically: true, encoding: .utf8)
            self.publishKernelUpdate(["phase": "restarting", "version": version])
            // 把换核重启排入引擎串行队列执行，确保并发安全（当前在 global 队列，信号量等待不会死锁）
            let sem = DispatchSemaphore(value: 0)
            let box = NSLock()
            var restartOk = false
            var wasConnectedCopy = false
            self.queue.async {
                self.lock.lock(); let wasConnected = self.wantConnected || self.coreRunning; let keepSysProxy = self.sysProxyOn; self.lock.unlock()
                box.lock(); wasConnectedCopy = wasConnected; box.unlock()
                var ok = false
                if wasConnected {
                    // 保持用户当前是否接管系统代理的状态，换核重启后若仍接管则重新写入新内核端口，避免升级后系统代理静默失效
                    _ = self.updateSettings(["nativeConnected": true, "sysProxyOn": keepSysProxy])
                    ok = self.restartCoreInternal() && self.waitForCore(timeout: 18)
                    if ok && keepSysProxy {
                        let applyPort = self.sysProxyApplyPort()
                        let applied = SysProxyManager.shared.apply(port: applyPort)
                        self.lock.lock(); self.sysProxyActive = SysProxyManager.shared.ownProxyActiveAny(self.allOwnProxyPorts()); self.lock.unlock()
                        _ = applied
                    }
                } else {
                    let r = Shell.run(dest, ["-v"], timeout: 10)
                    ok = r.status == 0
                }
                box.lock(); restartOk = ok; box.unlock()
                sem.signal()
            }
            _ = sem.wait(timeout: .now() + 90)
            box.lock(); let success = restartOk; box.unlock()
            box.lock(); let wasConnected = wasConnectedCopy; box.unlock()
            if success {
                self.publishKernelUpdate(["phase": "done", "version": version, "percent": 100, "message": "内核已升级至 " + version])
                self.refreshCoreState()
            } else {
                // 启动失败自动回滚旧指针并恢复连接
                if let prev = prevPointer, !prev.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    try? prev.write(toFile: prevPointerPath, atomically: true, encoding: .utf8)
                } else {
                    try? FileManager.default.removeItem(atPath: prevPointerPath)
                }
                if wasConnected { _ = self.restartCoreInternal() }
                self.refreshCoreState()
                self.publishKernelUpdate(["phase": "error", "reason": "新内核启动验证未通过，已自动回滚到原内核"])
            }
        }
        return (true, "已开始后台下载并安装内核更新")
    }

    // MARK: - 应用内自更新（原生壳）：检查 GitHub Release → 下载 DMG → SHA-256 校验 → 安装 → 重启

    private func publishAppUpdate(_ patch: [String: Any]) {
        DispatchQueue.main.async {
            var s = self.appUpdateStatus
            for (k, v) in patch { s[k] = v }
            s["updatedAt"] = Date().timeIntervalSince1970
            self.appUpdateStatus = s
        }
    }

    func appUpdateStatusSnapshot() -> [String: Any] {
        var r = appUpdateStatus
        if Thread.isMainThread { return appUpdateStatus }
        DispatchQueue.main.sync { r = self.appUpdateStatus }
        return r
    }

    func currentAppVersion() -> String {
        let v = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "2.0.12"
        return AppUpdater.cleanVersion(v)
    }

    func startAppUpdateCheck() { startAppUpdateCheck(silent: false) }

    /// 检查 GitHub Releases 最新版（只查不下，不弹浏览器）；silent=true 用于后台定时巡检，不闪“检查中”也不覆盖已有可用更新状态
    func startAppUpdateCheck(silent: Bool) {
        lock.lock()
        if appUpdateBusy { lock.unlock(); return }
        appUpdateBusy = true
        lock.unlock()
        if !silent { publishAppUpdate(["phase": "checking", "percent": 0, "message": "正在检查最新版本…"]) }
        let cur = currentAppVersion()
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            defer { self.lock.lock(); self.appUpdateBusy = false; self.lock.unlock() }
            guard let manifestURL = URL(string: AppUpdater.manifestURL), let apiURL = URL(string: AppUpdater.feedURL) else {
                if !silent { self.publishAppUpdate(["phase": "error", "reason": "更新地址无效"]) }
                return
            }
            let proxyPort = AppUpdater.updateProxyPort(coreRunning: self.coreRunning, mixedPort: self.mixedPort())
            func fetchJSON(_ url: URL, proxyPort: Int?) -> [String: Any]? {
                let cfg = URLSessionConfiguration.ephemeral
                cfg.timeoutIntervalForRequest = 15
                cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
                AppUpdater.applyLocalProxy(cfg, port: proxyPort)
                var req = URLRequest(url: url)
                req.setValue("iMrocket", forHTTPHeaderField: "User-Agent")
                req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
                let sem = DispatchSemaphore(value: 0)
                var respData: Data?
                var respErr: Error?
                URLSession(configuration: cfg).dataTask(with: req) { data, _, err in
                    respData = data; respErr = err; sem.signal()
                }.resume()
                _ = sem.wait(timeout: .now() + 20)
                guard let data = respData, respErr == nil else { return nil }
                return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            }
            func fetchRelease(url: URL, isManifest: Bool, proxyPort: Int?) -> AppReleaseInfo? {
                guard let obj = fetchJSON(url, proxyPort: proxyPort) else { return nil }
                if isManifest {
                    guard let rel = AppUpdater.manifestToRelease(obj) else { return nil }
                    return AppUpdater.parseRelease(rel, arch: AppUpdater.currentArch())
                }
                return AppUpdater.parseRelease(obj, arch: AppUpdater.currentArch())
            }
            // 顺序：清单（优先走本机代理 → 直连）→ GitHub API（优先走本机代理 → 直连），避免 API 限流导致检查失败
            var info: AppReleaseInfo? = nil
            if proxyPort != nil { info = fetchRelease(url: manifestURL, isManifest: true, proxyPort: proxyPort) }
            if info == nil { info = fetchRelease(url: manifestURL, isManifest: true, proxyPort: nil) }
            if info == nil && proxyPort != nil { info = fetchRelease(url: apiURL, isManifest: false, proxyPort: proxyPort) }
            if info == nil { info = fetchRelease(url: apiURL, isManifest: false, proxyPort: nil) }
            guard let info = info else {
                if silent {
                    AppLog.log("app-update: background check failed (network or release assets unavailable)")
                    return
                }
                self.lock.lock(); self.pendingAppRelease = nil; self.lock.unlock()
                self.publishAppUpdate(["phase": "error", "reason": "检查更新失败，请检查网络后重试（或最新 Release 缺少带 SHA-256 摘要的 DMG 资产）"])
                return
            }
            if AppUpdater.isNewerVersion(info.version, than: cur) {
                self.lock.lock(); self.pendingAppRelease = info; self.lock.unlock()
                self.publishAppUpdate(["phase": "available", "latest": info.version, "tag": info.tag, "size": info.size, "notes": info.notes, "current": cur, "percent": 0, "message": "发现新版本 v\(info.version)"])
                DispatchQueue.main.async { NSApp.dockTile.badgeLabel = "1" }
            } else {
                self.lock.lock(); self.pendingAppRelease = nil; self.lock.unlock()
                self.publishAppUpdate(["phase": "uptodate", "current": cur, "latest": info.version, "percent": 0, "message": "已是最新版本 v\(cur)"])
                DispatchQueue.main.async { NSApp.dockTile.badgeLabel = nil }
            }
        }
    }

    /// 下载并可一键安装已发现的新版本；安装成功后自动退出并用新版本重启
    func startAppUpdateInstall() -> (Bool, String) {
        lock.lock()
        if appUpdateBusy { lock.unlock(); return (false, "应用更新正在进行中") }
        guard let info = pendingAppRelease else { lock.unlock(); return (false, "请先检查更新") }
        let ph = String(describing: appUpdateStatus["phase"] ?? "idle")
        guard ph == "available" else { lock.unlock(); return (false, "当前没有可安装的新版本") }
        appUpdateBusy = true
        lock.unlock()
        DispatchQueue.main.async { NSApp.dockTile.badgeLabel = nil }
        let cur = currentAppVersion()
        publishAppUpdate(["phase": "downloading", "percent": 0, "latest": info.version, "message": "正在下载 v\(info.version)…"])
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            var handedOff = false
            defer {
                if !handedOff { self.lock.lock(); self.appUpdateBusy = false; self.lock.unlock() }
            }
            guard let dlURL = URL(string: info.dmgURL) else {
                self.publishAppUpdate(["phase": "error", "reason": "下载地址无效"])
                return
            }
            let tmpDir = NSTemporaryDirectory() + "imrocket-app-update-" + String(UUID().uuidString.prefix(8))
            let dmgPath = tmpDir + "/" + info.dmgName
            let downloader = AppUpdateDownloader(dest: URL(fileURLWithPath: dmgPath)) { pct, _ in
                self.publishAppUpdate(["phase": "downloading", "percent": min(100, max(0, pct)), "latest": info.version])
            }
            let dlProxy = AppUpdater.updateProxyPort(coreRunning: self.coreRunning, mixedPort: self.mixedPort())
            switch downloader.run(url: dlURL, proxyPort: dlProxy) {
            case .failure(let err):
                try? FileManager.default.removeItem(atPath: tmpDir)
                self.publishAppUpdate(["phase": "error", "reason": "下载失败：" + err.localizedDescription])
                return
            case .success(let path):
                self.publishAppUpdate(["phase": "verifying", "percent": 100, "latest": info.version, "message": "正在校验安装包完整性…"])
                guard AppUpdater.verifySHA256(file: path.path, expected: info.sha256) else {
                    try? FileManager.default.removeItem(atPath: tmpDir)
                    self.publishAppUpdate(["phase": "error", "reason": "安装包 SHA-256 校验失败，已中止安装"])
                    return
                }
                self.publishAppUpdate(["phase": "installing", "percent": 100, "latest": info.version, "message": "正在安装 v\(info.version)…"])
                let backupDir = self.userData + "/rollback"
                let r = AppUpdater.install(
                    dmgPath: path.path,
                    targetDir: AppUpdater.defaultTargetDir,
                    productName: AppUpdater.productName,
                    backupPath: backupDir + "/previous.app",
                    backupMetaPath: backupDir + "/meta.json",
                    currentVersion: cur,
                    expectedVersion: info.version
                )
                try? FileManager.default.removeItem(atPath: tmpDir)
                if !r.ok {
                    self.publishAppUpdate(["phase": "error", "reason": r.reason])
                    return
                }
                handedOff = true
                self.lock.lock(); self.appUpdateBusy = false; self.pendingAppRelease = nil; self.lock.unlock()
                self.publishAppUpdate(["phase": "relaunching", "percent": 100, "latest": info.version, "message": "已安装 v\(info.version)，正在重启应用…"])
                self.relaunchAfterAppUpdate(targetPath: r.targetPath)
            }
        }
        return (true, "已开始后台下载并安装应用更新")
    }

    /// 安装完成：等旧进程退出清理（还原代理/停旧核）后由独立 shell 重新拉起 /Applications 里的新版本
    private func relaunchAfterAppUpdate(targetPath: String) {
        let target = targetPath.isEmpty ? (AppUpdater.defaultTargetDir + "/" + AppUpdater.productName) : targetPath
        DispatchQueue.main.async {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/bin/sh")
            p.arguments = ["-c", "sleep 2; /usr/bin/open -n " + AppUpdater.shellQuote(target)]
            p.standardInput = FileHandle.nullDevice
            p.standardOutput = FileHandle.nullDevice
            p.standardError = FileHandle.nullDevice
            do { try p.run() } catch { AppLog.log("app-update: relaunch spawn failed: \(error.localizedDescription)") }
            self.relaunchTask = p
            AppLog.log("app-update: installed, relaunching \(target)")
            NSApp.terminate(nil)
        }
    }

    static func isNewerVersion(_ latest: String, than current: String) -> Bool {
        return AppUpdater.isNewerVersion(latest, than: current)
    }
}

private extension URLQueryItem {
    static func values(from items: [URLQueryItem]) -> [String: String] {
        var out: [String: String] = [:]
        for i in items where i.value != nil { out[i.name] = i.value }
        return out
    }
}
