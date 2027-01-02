import Foundation
import Darwin
import SystemConfiguration
import Security

// MARK: - 路径与运行时环境（支持环境变量覆盖，便于隔离单测不碰真实系统代理）

enum EnvPaths {
    static var userData: String {
        if let s = ProcessInfo.processInfo.environment["IMROCKET_USER_DATA"], !s.isEmpty { return s }
        return NSHomeDirectory() + "/Library/Application Support/iMrocket"
    }
    static var resourcesDir: String {
        if let s = ProcessInfo.processInfo.environment["IMROCKET_RESOURCES_DIR"], !s.isEmpty { return s }
        return Bundle.main.resourcePath ?? (FileManager.default.currentDirectoryPath + "/resources")
    }
    static var socketPath: String {
        if let s = ProcessInfo.processInfo.environment["IMROCKET_SOCKET"], !s.isEmpty { return s }
        return userData + "/imrocket-control.sock"
    }
    static var helperSocketPath: String {
        if let s = ProcessInfo.processInfo.environment["IMROCKET_HELPER_SOCKET"], !s.isEmpty { return s }
        return "/var/run/imrocket-helper.sock"
    }
    static var networksetup: String {
        if let s = ProcessInfo.processInfo.environment["IMROCKET_NETWORKSETUP"], !s.isEmpty { return s }
        return "/usr/sbin/networksetup"
    }
    static var studioBinary: String {
        if let s = ProcessInfo.processInfo.environment["IMROCKET_STUDIO_BIN"], !s.isEmpty { return s }
        let bundle = Bundle.main.bundlePath
        return bundle + "/Contents/Helpers/iMrocketStudio.app/Contents/MacOS/iMrocket"
    }
    static var workerPath: String { resourcesDir + "/bin/imrocket-worker.cjs" }
    static var workerPreload: String { resourcesDir + "/bin/imrocket-worker-preload.cjs" }
    static var workerElectron: String {
        if let s = ProcessInfo.processInfo.environment["IMROCKET_WORKER_ELECTRON"], !s.isEmpty { return s }
        return studioBinary
    }
}

// MARK: - 分流规则草稿（实时连接页添加/编辑规则共用，纯逻辑便于单测）

struct RouteRuleBuildResult {
    let rule: String?
    let type: String
    let value: String
    let error: String?
}

enum RouteRuleDraft {
    static let types = ["DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD", "IP-CIDR", "IP-CIDR6", "PROCESS-NAME"]
    static let targets = ["PROXY", "DIRECT", "REJECT"]

    private static func validIPv4(_ host: String) -> Bool {
        var addr = in_addr()
        return host.withCString { inet_pton(AF_INET, $0, &addr) } == 1
    }

    private static func validIPv6(_ host: String) -> Bool {
        var addr = in6_addr()
        return host.withCString { inet_pton(AF_INET6, $0, &addr) } == 1
    }

    /// 校验并归一化一条规则：域名自动小写/去通配前缀，IP 自动补齐 /32 或 /128 并按地址族纠正类型
    static func build(type: String, value: String, target: String) -> RouteRuleBuildResult {
        let t = type.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        var v = value.trimmingCharacters(in: .whitespacesAndNewlines)
        let tg = target.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        func fail(_ msg: String, _ t2: String) -> RouteRuleBuildResult {
            RouteRuleBuildResult(rule: nil, type: t2, value: v, error: msg)
        }
        guard types.contains(t) else { return fail("不支持的规则类型", t) }
        guard targets.contains(tg) else { return fail("规则目标只支持代理 / 直连 / 拦截", t) }
        guard !v.isEmpty else { return fail("匹配内容不能为空", t) }
        if v.contains(",") || v.rangeOfCharacter(from: .newlines) != nil { return fail("匹配内容不能包含逗号或换行", t) }
        if t == "PROCESS-NAME" {
            return RouteRuleBuildResult(rule: "\(t),\(v),\(tg)", type: t, value: v, error: nil)
        }
        if v.contains("://") {
            if let u = URL(string: v), let h = u.host, !h.isEmpty { v = h } else { return fail("地址格式不正确", t) }
        }
        if t == "IP-CIDR" || t == "IP-CIDR6" {
            if v.hasPrefix("[") && v.hasSuffix("]") { v = String(v.dropFirst().dropLast()) }
            if v.rangeOfCharacter(from: .whitespaces) != nil { return fail("IP 地址不能包含空格", t) }
            let parts = v.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
            if parts.count > 2 { return fail("IP 段格式应为 IP/前缀长度", t) }
            var host = parts[0]
            if host.hasPrefix("[") && host.hasSuffix("]") { host = String(host.dropFirst().dropLast()) }
            if host.contains("%") { host = String(host.split(separator: "%").first ?? "") }
            let isV6 = host.contains(":")
            let actualType = isV6 ? "IP-CIDR6" : "IP-CIDR"
            guard isV6 ? validIPv6(host) : validIPv4(host) else { return fail("IP 地址不合法", actualType) }
            let maxBits = isV6 ? 128 : 32
            var prefix = maxBits
            if parts.count == 2 {
                guard !parts[1].isEmpty, parts[1].allSatisfy({ $0.isNumber }), let n = Int(parts[1]), n >= 0, n <= maxBits else {
                    return fail("前缀长度必须在 0-\(maxBits)", actualType)
                }
                prefix = n
            }
            let clean = "\(host)/\(prefix)"
            return RouteRuleBuildResult(rule: "\(actualType),\(clean),\(tg)", type: actualType, value: clean, error: nil)
        }
        v = v.lowercased()
        if t == "DOMAIN-SUFFIX" {
            while v.hasPrefix("*.") || v.hasPrefix(".") {
                v = String(v.dropFirst(v.hasPrefix("*.") ? 2 : 1))
            }
        }
        if v.rangeOfCharacter(from: .whitespaces) != nil || v.contains("/") || v.isEmpty {
            return fail("域名格式不正确", t)
        }
        if v.contains(":") { return fail("域名规则不能填写端口或 IPv6 地址", t) }
        return RouteRuleBuildResult(rule: "\(t),\(v),\(tg)", type: t, value: v, error: nil)
    }

    /// 同类型同匹配内容视为同一条规则（目标可被编辑替换）
    static func matchKey(_ rule: String) -> String? {
        let parts = rule.split(separator: ",", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
        guard parts.count >= 2, !parts[0].isEmpty, !parts[1].isEmpty else { return nil }
        return parts[0].uppercased() + "," + parts[1].lowercased()
    }

    /// 应用保存：替换原规则/同匹配规则并置顶，保证新目标立即优先生效；失败时调用方可按原数组回滚
    static func applying(existing: [String], rule: String, originalRule: String? = nil) -> [String] {
        var out = existing
        if let orig = originalRule, !orig.isEmpty { out.removeAll { $0 == orig } }
        if let key = matchKey(rule) { out.removeAll { matchKey($0) == key } }
        out.insert(rule, at: 0)
        return out
    }
}

// MARK: - 轻量日志（限制文件体积，避免长期运行日志膨胀）

enum AppLog {
    static let lock = NSLock()
    static var path: String { EnvPaths.userData + "/native.log" }
    private static let formatter = ISO8601DateFormatter()
    private static var cachedPath = ""
    private static var cachedSize = -1
    static func log(_ message: String) {
        let line = formatter.string(from: Date()) + " " + message + "\n"
        guard let data = line.data(using: .utf8) else { return }
        lock.lock()
        defer { lock.unlock() }
        let fm = FileManager.default
        let logPath = path
        if cachedPath != logPath {
            cachedPath = logPath
            if let attrs = try? fm.attributesOfItem(atPath: logPath), let size = attrs[.size] as? Int {
                cachedSize = size
            } else {
                cachedSize = 0
            }
        }
        // 高频日志不再每次 stat 磁盘；文件大小在内存中累计，超过 512KB 才轮转
        if cachedSize + data.count > 512 * 1024 {
            let backup = logPath + ".1"
            try? fm.removeItem(atPath: backup)
            try? fm.moveItem(atPath: logPath, toPath: backup)
            cachedSize = 0
        }
        try? fm.createDirectory(atPath: EnvPaths.userData, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        if cachedSize == 0 && !fm.fileExists(atPath: logPath) {
            if fm.createFile(atPath: logPath, contents: data, attributes: [.posixPermissions: 0o600]) {
                cachedSize = data.count
            }
        } else if let fh = FileHandle(forWritingAtPath: logPath) {
            defer { try? fh.close() }
            do {
                try fh.seekToEnd()
                try fh.write(contentsOf: data)
                cachedSize += data.count
            } catch {
                cachedSize = -1
            }
        }
    }
}

// MARK: - 子进程执行（stdout/stderr 落临时文件，彻底避免 64KB Pipe 缓冲写满死锁）

enum Shell {
    struct Result {
        let status: Int32
        let stdout: String
        let stderr: String
        let timedOut: Bool
    }

    @discardableResult
    static func run(_ path: String, _ args: [String], timeout: Double = 20, env: [String: String]? = nil, cwd: String? = nil) -> Result {
        let fm = FileManager.default
        let id = UUID().uuidString
        let outPath = NSTemporaryDirectory() + "imrs-\(id).out"
        let errPath = NSTemporaryDirectory() + "imrs-\(id).err"
        fm.createFile(atPath: outPath, contents: nil)
        fm.createFile(atPath: errPath, contents: nil)
        defer {
            try? fm.removeItem(atPath: outPath)
            try? fm.removeItem(atPath: errPath)
        }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: path)
        p.arguments = args
        if let cwd = cwd { p.currentDirectoryURL = URL(fileURLWithPath: cwd) }
        if let env = env {
            p.environment = ProcessInfo.processInfo.environment.merging(env) { _, new in new }
        }
        guard let outFH = FileHandle(forWritingAtPath: outPath), let errFH = FileHandle(forWritingAtPath: errPath) else {
            return Result(status: -1, stdout: "", stderr: "cannot open tmp files", timedOut: false)
        }
        p.standardOutput = outFH
        p.standardError = errFH
        do {
            try p.run()
        } catch {
            try? outFH.close()
            try? errFH.close()
            return Result(status: -1, stdout: "", stderr: String(describing: error), timedOut: false)
        }
        let deadline = Date().addingTimeInterval(timeout)
        var timedOut = false
        while p.isRunning && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.05)
        }
        if p.isRunning {
            timedOut = true
            p.terminate()
            let killDeadline = Date().addingTimeInterval(2.0)
            while p.isRunning && Date() < killDeadline {
                Thread.sleep(forTimeInterval: 0.05)
            }
            if p.isRunning { kill(p.processIdentifier, SIGKILL) }
        }
        // 确保子进程已退出后读结果，避免截断；必须有超时上界，Process.isRunning 在极少数被信号终止场景会一直为 true
        let settleDeadline = Date().addingTimeInterval(1.0)
        while p.isRunning && Date() < settleDeadline { Thread.sleep(forTimeInterval: 0.02) }
        try? outFH.close()
        try? errFH.close()
        let outData = (try? Data(contentsOf: URL(fileURLWithPath: outPath))) ?? Data()
        let errData = (try? Data(contentsOf: URL(fileURLWithPath: errPath))) ?? Data()
        return Result(
            status: p.terminationStatus,
            stdout: String(data: outData, encoding: .utf8) ?? "",
            stderr: String(data: errData, encoding: .utf8) ?? "",
            timedOut: timedOut
        )
    }
}

// MARK: - 智能选优节点历史质量（EWMA 延迟 + 成功率 + 时间衰减，纯逻辑便于单测）

struct NodeQuality: Codable, Equatable {
    var samples: Int
    var ewmaDelayMs: Double
    var ewmaSuccess: Double
    var lastAt: Double
}

struct SmartNodeScorer: Codable, Equatable {
    static let maxNodes = 4000
    static let neutralSuccess = 0.75
    static let failurePenaltyMs = 900.0
    static let latencyFailureFactor = 0.9

    var version: Int = 1
    var nodes: [String: NodeQuality] = [:]

    init() {}

    /// 记录一次真实探测结果：delayMs <= 0 代表超时/失败。
    mutating func record(node: String, delayMs: Int, at: Double) {
        guard !node.isEmpty, at.isFinite else { return }
        let ok = delayMs > 0
        var q = nodes[node] ?? NodeQuality(samples: 0, ewmaDelayMs: 0, ewmaSuccess: Self.neutralSuccess, lastAt: at)
        let gap = max(0, at - q.lastAt)
        if gap > 6 * 3600 {
            let keep = exp(-gap / (36 * 3600))
            q.ewmaSuccess = Self.neutralSuccess + (q.ewmaSuccess - Self.neutralSuccess) * keep
        }
        if ok {
            let d = Double(delayMs)
            if q.samples == 0 || q.ewmaDelayMs <= 0 { q.ewmaDelayMs = d }
            else { q.ewmaDelayMs = q.ewmaDelayMs * 0.65 + d * 0.35 }
            q.ewmaSuccess = q.samples == 0 ? 0.85 : min(1.0, max(0.0, q.ewmaSuccess * 0.7 + 0.3))
        } else {
            q.ewmaSuccess = q.samples == 0 ? 0.25 : min(1.0, max(0.0, q.ewmaSuccess * 0.45))
            if q.ewmaDelayMs <= 0 { q.ewmaDelayMs = 8000 }
        }
        q.samples = min(q.samples + 1, 9999)
        q.lastAt = at
        nodes[node] = q
    }

    private func decayedSuccess(_ q: NodeQuality, at: Double) -> Double {
        let gap = max(0, at - q.lastAt)
        let keep = exp(-gap / (36 * 3600))
        return Self.neutralSuccess + (q.ewmaSuccess - Self.neutralSuccess) * keep
    }

    /// 分数越低越好：当前新测延迟决定速度，历史成功率对频繁超时/抖动做惩罚；久未观测的记录逐渐回到中性权重。
    func score(node: String, freshDelayMs: Int, at: Double) -> Double {
        let base = Double(freshDelayMs > 0 ? freshDelayMs : 8000)
        guard let q = nodes[node], q.samples > 0 else { return base }
        let success = min(1.0, max(0.0, decayedSuccess(q, at: at)))
        let gap = max(0.0, 1.0 - success)
        return base * (1.0 + gap * Self.latencyFailureFactor) + gap * Self.failurePenaltyMs
    }

    mutating func prune(maxNodes: Int = SmartNodeScorer.maxNodes) {
        guard nodes.count > maxNodes else { return }
        let ordered = nodes.sorted { $0.value.lastAt > $1.value.lastAt }.prefix(maxNodes)
        nodes = Dictionary(uniqueKeysWithValues: ordered.map { ($0.key, $0.value) })
    }
}

// MARK: - JSON 文件读写（原子写入 + 0600 权限）

enum JSONFile {
    static func readDict(_ path: String) -> [String: Any] {
        guard let data = FileManager.default.contents(atPath: path),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
        return obj
    }
    static func readArray(_ path: String) -> [[String: Any]] {
        guard let data = FileManager.default.contents(atPath: path),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return [] }
        return obj
    }
    @discardableResult
    static func write(_ path: String, _ obj: Any, permissions: Int = 0o600) -> Bool {
        guard JSONSerialization.isValidJSONObject(obj),
              let data = try? JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys]) else { return false }
        let fm = FileManager.default
        try? fm.createDirectory(atPath: (path as NSString).deletingLastPathComponent, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        do {
            try data.write(to: URL(fileURLWithPath: path), options: .atomic)
            try fm.setAttributes([.posixPermissions: permissions], ofItemAtPath: path)
            return true
        } catch {
            return false
        }
    }
}

enum SpeedHistoryStore {
    static let maxItems = 30
    static func path(_ userData: String) -> String { userData + "/speed-history.json" }
    static func load(userData: String) -> [[String: Any]] {
        Array(JSONFile.readArray(path(userData)).prefix(maxItems))
    }
    @discardableResult
    static func append(userData: String, result: [String: Any]) -> [[String: Any]] {
        guard JSONSerialization.isValidJSONObject(result) else { return load(userData: userData) }
        let next = Array(([result] + load(userData: userData)).prefix(maxItems))
        _ = JSONFile.write(path(userData), next, permissions: 0o600)
        return next
    }
    static func clear(userData: String) {
        try? FileManager.default.removeItem(atPath: path(userData))
    }
}

// MARK: - 长稳采样（原生壳常驻 72h 监测，schema 与 src/main/soak.ts 对齐）

enum SoakStore {
    static let maxSamples = 4320
    static let retentionMs: Int64 = 72 * 3600 * 1000

    static func statePath(_ userData: String = EnvPaths.userData) -> String { userData + "/soak-stats.json" }

    static func round(_ v: Double, _ digits: Int) -> Double {
        let p = pow(10.0, Double(digits))
        return (v * p).rounded() / p
    }

    static func number(_ v: Any?) -> Double {
        if let n = v as? NSNumber { return n.doubleValue }
        if let d = v as? Double { return d }
        if let i = v as? Int { return Double(i) }
        if let s = v as? String, let d = Double(s) { return d }
        return 0
    }

    static func sanitizeSample(_ raw: [String: Any]) -> [String: Any]? {
        let t = number(raw["t"])
        guard t.isFinite, t > 0 else { return nil }
        func nonNeg(_ key: String) -> Double {
            let n = number(raw[key])
            return n.isFinite && n >= 0 ? n : 0
        }
        let core: Bool
        if let b = raw["core"] as? Bool { core = b }
        else if let n = raw["core"] as? NSNumber { core = n.boolValue }
        else { core = false }
        return [
            "t": Int64(t.rounded()),
            "rssMB": round(nonNeg("rssMB"), 1),
            "heapMB": round(nonNeg("heapMB"), 1),
            "handles": Int64(nonNeg("handles").rounded()),
            "lagMs": round(nonNeg("lagMs"), 2),
            "core": core,
            "crashBytes": Int64(nonNeg("crashBytes").rounded())
        ]
    }

    static func sanitizeState(_ raw: [String: Any], nowMs: Int64) -> (startedAt: Int64, samples: [[String: Any]]) {
        guard let rawSamples = raw["samples"] as? [[String: Any]] else { return (nowMs, []) }
        var samples: [[String: Any]] = []
        for r in rawSamples {
            if let s = sanitizeSample(r) { samples.append(s) }
        }
        samples.sort { number($0["t"]) < number($1["t"]) }
        let lastT: Int64 = samples.last.map { Int64(number($0["t"])) } ?? 0
        let minT = lastT - retentionMs
        samples = samples.filter { Int64(number($0["t"])) >= minT }
        if samples.count > maxSamples { samples = Array(samples.suffix(maxSamples)) }
        let firstT: Int64 = samples.first.map { Int64(number($0["t"])) } ?? nowMs
        let startedRaw = Int64(number(raw["startedAt"]))
        var startedAt: Int64 = startedRaw > 0 ? startedRaw : firstT
        if nowMs - startedAt > retentionMs { startedAt = firstT }
        return (startedAt, samples)
    }

    // 进程内缓存：旧实现每分钟把 4320 条样本以 prettyPrinted+sortedKeys 重新解析/编码一次，单次 CPU 超过 1 秒。
    // 现在仅在文件签名变化时读盘，并改为紧凑 JSON 写盘，避免周期性卡顿。
    private static let cacheLock = NSLock()
    private static var cachePath = ""
    private static var cacheStartedAt: Int64 = 0
    private static var cacheSamples: [[String: Any]] = []
    private static var cacheMTime: Date?
    private static var cacheSize: Int = -1
    private static var cacheReady = false

    private static func fileSignature(_ path: String) -> (Date?, Int) {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: path) else { return (nil, -1) }
        return (attrs[.modificationDate] as? Date, (attrs[.size] as? NSNumber)?.intValue ?? 0)
    }

    private static func loadStateLocked(_ path: String, nowMs: Int64) -> (startedAt: Int64, samples: [[String: Any]]) {
        let sig = fileSignature(path)
        if cacheReady && cachePath == path && cacheMTime == sig.0 && cacheSize == sig.1 {
            return (cacheStartedAt, cacheSamples)
        }
        let state = sanitizeState(JSONFile.readDict(path), nowMs: nowMs)
        cachePath = path
        cacheStartedAt = state.startedAt
        cacheSamples = state.samples
        cacheMTime = sig.0
        cacheSize = sig.1
        cacheReady = true
        return state
    }

    private static func writeStateLocked(_ path: String, startedAt: Int64, samples: [[String: Any]]) -> Bool {
        let obj: [String: Any] = ["version": 1, "startedAt": startedAt, "samples": samples]
        guard JSONSerialization.isValidJSONObject(obj),
              let data = try? JSONSerialization.data(withJSONObject: obj, options: []) else { return false }
        let fm = FileManager.default
        try? fm.createDirectory(atPath: (path as NSString).deletingLastPathComponent, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        do {
            try data.write(to: URL(fileURLWithPath: path), options: .atomic)
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path)
        } catch {
            return false
        }
        cachePath = path
        cacheStartedAt = startedAt
        cacheSamples = samples
        cacheReady = true
        let sig = fileSignature(path)
        cacheMTime = sig.0
        cacheSize = sig.1
        return true
    }

    @discardableResult
    static func appendSample(path: String, sample raw: [String: Any], nowMs: Int64, maxSamples: Int = maxSamples, retentionMs: Int64 = retentionMs) -> Bool {
        cacheLock.lock()
        defer { cacheLock.unlock() }
        guard let sample = sanitizeSample(raw) else {
            let state = loadStateLocked(path, nowMs: nowMs)
            return writeStateLocked(path, startedAt: state.startedAt, samples: state.samples)
        }
        let state = loadStateLocked(path, nowMs: nowMs)
        let t = Int64(number(sample["t"]))
        let maxKeep = Swift.max(1, maxSamples)
        let keepRetention = Swift.max(0, retentionMs)
        let minT = t - keepRetention
        var kept = state.samples.filter {
            let st = Int64(number($0["t"]))
            return st >= minT && st <= t + 1000
        }
        if let last = kept.last, Int64(number(last["t"])) == t { kept[kept.count - 1] = sample }
        else { kept.append(sample) }
        if kept.count > maxKeep { kept = Array(kept.suffix(maxKeep)) }
        var startedAt = state.startedAt
        if startedAt <= 0 || t - startedAt > keepRetention { startedAt = t }
        return writeStateLocked(path, startedAt: startedAt, samples: kept)
    }

    /// 当前进程常驻内存（MB，保留 1 位）
    static func currentRSSMB() -> Double {
        var info = mach_task_basic_info()
        var count = mach_msg_type_number_t(MemoryLayout<mach_task_basic_info>.size / MemoryLayout<natural_t>.size)
        let kr = withUnsafeMutablePointer(to: &info) { ptr -> kern_return_t in
            ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { p in
                task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), p, &count)
            }
        }
        guard kr == KERN_SUCCESS else { return 0 }
        return round(Double(info.resident_size) / 1048576.0, 1)
    }

    /// 当前进程打开的 fd 数量（句柄趋势监测）
    static func openFDCount() -> Int {
        let ent = (try? FileManager.default.contentsOfDirectory(atPath: "/dev/fd")) ?? []
        return Swift.max(0, ent.count - 1)
    }

    /// 崩溃日志字节数（crash.log + 轮转文件）
    static func crashBytes(userData: String = EnvPaths.userData) -> Int {
        let fm = FileManager.default
        var total = 0
        for name in ["crash.log", "crash.log.1"] {
            if let attrs = try? fm.attributesOfItem(atPath: userData + "/" + name),
               let size = attrs[.size] as? NSNumber {
                total += Swift.max(0, size.intValue)
            }
        }
        return total
    }

    static func makeSample(core: Bool, crashBytes: Int, nowMs: Int64) -> [String: Any] {
        [
            "t": nowMs,
            "rssMB": currentRSSMB(),
            "heapMB": 0.0,
            "handles": openFDCount(),
            "lagMs": 0.0,
            "core": core,
            "crashBytes": Swift.max(0, crashBytes)
        ]
    }
}

// MARK: - mihomo / sing-box 控制器 HTTP 客户端（同步封装，仅在后台队列调用）

enum ControllerHTTP {
    private static let cacheLock = NSLock()
    private static var portCache: (at: Date, controller: Int, mixed: Int)?
    private static var secretCache: (at: Date, value: String)?
    // 运行期控制器端口：提权内核以 root 绑定 settings.controllerPort（如 9090），普通内核固定用相邻高位端口（如 9091）。
    // macOS 上 root 进程被杀后 9090 会留下 root 所有的服务端 TIME_WAIT，普通用户 socket 即使带 SO_REUSEADDR 也会 bind EADDRINUSE；
    // 两个内核分端口可彻底避免 TUN 关闭回退时 9090 被 root TIME_WAIT 卡死 30 秒。控制器客户端请求必须跟随当前实际运行的内核端口。
    private static var activeControllerPort: Int = 0

    static func invalidateCaches() {
        cacheLock.lock()
        portCache = nil
        secretCache = nil
        cacheLock.unlock()
    }

    static func setActivePort(_ port: Int) {
        cacheLock.lock()
        activeControllerPort = (port >= 1024 && port <= 65535) ? port : 0
        cacheLock.unlock()
    }

    private static func cachedPorts() -> (controller: Int, mixed: Int) {
        cacheLock.lock()
        if let c = portCache, Date().timeIntervalSince(c.at) < 2.0 {
            cacheLock.unlock()
            return (c.controller, c.mixed)
        }
        cacheLock.unlock()
        let s = loadSettings()
        let cp = (s["controllerPort"] as? Int) ?? ((s["controllerPort"] as? NSNumber)?.intValue ?? 0)
        let mp = (s["mixedPort"] as? Int) ?? ((s["mixedPort"] as? NSNumber)?.intValue ?? 0)
        let ctrl = cp >= 1024 && cp <= 65535 ? cp : 9090
        let mix = mp >= 1024 && mp <= 65535 ? mp : 7897
        cacheLock.lock()
        portCache = (Date(), ctrl, mix)
        cacheLock.unlock()
        return (ctrl, mix)
    }

    static var helperControllerPort: Int { cachedPorts().controller }

    /// 普通（非 root）内核专用控制器端口：避开 root 内核在 9090 留下的 root TIME_WAIT
    static var directControllerPort: Int {
        let base = cachedPorts().controller
        return base >= 65535 ? 9091 : base + 1
    }

    static var controllerPort: Int {
        cacheLock.lock()
        let active = activeControllerPort
        cacheLock.unlock()
        if active >= 1024 && active <= 65535 { return active }
        return cachedPorts().controller
    }

    static func loadSettings() -> [String: Any] {
        JSONFile.readDict(EnvPaths.userData + "/settings.json")
    }

    static func mixedPort() -> Int { cachedPorts().mixed }

    static func secret() -> String {
        cacheLock.lock()
        if let c = secretCache, Date().timeIntervalSince(c.at) < 2.0 {
            cacheLock.unlock()
            return c.value
        }
        cacheLock.unlock()
        let v = loadSecretUncached()
        cacheLock.lock()
        secretCache = (Date(), v)
        cacheLock.unlock()
        return v
    }

    private static func loadSecretUncached() -> String {
        // 根因修复（防 401 死循环）：内核 secret 来自 buildConfigText（优先 settings.controllerSecret，其次 controller.secret 文件）。
        // 之前原生只读 controller.secret 文件：文件缺失/损坏而 settings.controllerSecret 存在时原生请求不带 Bearer → 401 → 每 30s 重启内核。
        let filePath = EnvPaths.userData + "/controller.secret"
        if let s = try? String(contentsOfFile: filePath, encoding: .utf8) {
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.range(of: "^[a-f0-9]{48,128}$", options: .regularExpression) != nil { return t }
        }
        let fromSettings = String(describing: loadSettings()["controllerSecret"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if fromSettings.range(of: "^[a-f0-9]{48,128}$", options: .regularExpression) != nil {
            try? (fromSettings + "\n").write(toFile: filePath, atomically: true, encoding: .utf8)
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: filePath)
            return fromSettings
        }
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, 32, &bytes)
        let generated = bytes.map { String(format: "%02x", $0) }.joined()
        try? (generated + "\n").write(toFile: filePath, atomically: true, encoding: .utf8)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: filePath)
        var s = loadSettings()
        s["controllerSecret"] = generated
        _ = JSONFile.write(EnvPaths.userData + "/settings.json", s, permissions: 0o600)
        return generated
    }

    @discardableResult
    static func request(_ method: String, _ path: String, body: String? = nil, contentType: String = "application/json", timeout: Double = 8, viaProxy: Bool = false, proxyPort: Int = 0) -> (status: Int, data: Data) {
        let port = controllerPort
        guard let url = URL(string: "http://127.0.0.1:\(port)\(path)") else { return (0, Data()) }
        // 性能与资源优化：复用缓存 URLSession（避免每次请求创建销毁会话导致的内存/线程分配与重复 TLS/TCP 握手）
        var req = URLRequest(url: url, timeoutInterval: timeout)
        req.httpMethod = method
        let sec = secret()
        if !sec.isEmpty { req.setValue("Bearer \(sec)", forHTTPHeaderField: "Authorization") }
        if let body = body, !body.isEmpty {
            req.httpBody = body.data(using: .utf8)
            req.setValue(contentType, forHTTPHeaderField: "Content-Type")
        }
        let sem = DispatchSemaphore(value: 0)
        let box = ResponseBox()
        // 关键修复：取会话 + 创建 task 必须在同一把锁内完成，避免并发请求拿到旧会话引用后
        // 该会话被另一路超时请求 invalidateAndCancel，再调 dataTask 触发 NSException 崩溃。
        let task = makeTask(viaProxy: viaProxy, proxyPort: proxyPort, request: req) { data, resp, _ in
            box.status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            box.data = data ?? Data()
            sem.signal()
        }
        task.resume()
        let waited = sem.wait(timeout: .now() + timeout + 1.5)
        if waited == .timedOut {
            // 仅取消本次任务，绝不销毁共享会话：URLSession 会自动回收失效连接，
            // 但销毁会话会让其他并发请求拿到已失效会话而崩溃。
            task.cancel()
            return (0, Data())
        }
        return (box.status, box.data)
    }

    /// 在锁内获取/创建当前会话并立即创建 task；会话切换只对之后的新请求生效，
    /// 旧会话用 finishTasksAndInvalidate 等已创建的任务自然结束，避免任何 dataTask 落在已失效会话上。
    private static func makeTask(viaProxy: Bool, proxyPort: Int, request: URLRequest, completion: @escaping (Data?, URLResponse?, Error?) -> Void) -> URLSessionDataTask {
        sLock.lock()
        defer { sLock.unlock() }
        let session = cachedSessionLocked(viaProxy: viaProxy, proxyPort: proxyPort)
        return session.dataTask(with: request, completionHandler: completion)
    }

    private static var sDirectSession: URLSession?
    private static var sProxySession: URLSession?
    private static var sProxySessionPort: Int = 0
    private static let sLock = NSLock()

    private static func cachedSessionLocked(viaProxy: Bool, proxyPort: Int) -> URLSession {
        if viaProxy {
            let p = proxyPort > 0 ? proxyPort : mixedPort()
            if let s = sProxySession, sProxySessionPort == p { return s }
            let old = sProxySession
            let cfg = URLSessionConfiguration.ephemeral
            cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
            cfg.httpShouldSetCookies = false
            cfg.httpMaximumConnectionsPerHost = 8
            cfg.connectionProxyDictionary = [
                kCFNetworkProxiesHTTPEnable as String: 1,
                kCFNetworkProxiesHTTPProxy as String: "127.0.0.1",
                kCFNetworkProxiesHTTPPort as String: p,
                kCFNetworkProxiesHTTPSEnable as String: 1,
                kCFNetworkProxiesHTTPSProxy as String: "127.0.0.1",
                kCFNetworkProxiesHTTPSPort as String: p
            ]
            let s = URLSession(configuration: cfg)
            sProxySession = s; sProxySessionPort = p
            old?.finishTasksAndInvalidate()
            return s
        }
        if let s = sDirectSession { return s }
        let cfg = URLSessionConfiguration.ephemeral
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.httpShouldSetCookies = false
        cfg.httpMaximumConnectionsPerHost = 8
        // 本机回环控制器请求必须直连：显式清空代理字典，杜绝自代理回环
        cfg.connectionProxyDictionary = [:]
        let s = URLSession(configuration: cfg)
        sDirectSession = s
        return s
    }

    static func cachedSession(viaProxy: Bool, proxyPort: Int) -> URLSession {
        sLock.lock(); defer { sLock.unlock() }
        return cachedSessionLocked(viaProxy: viaProxy, proxyPort: proxyPort)
    }

    final class ResponseBox: @unchecked Sendable {
        var status = 0
        var data = Data()
    }

    static func jsonObject(_ method: String, _ path: String, body: String? = nil, timeout: Double = 8) -> [String: Any]? {
        let r = request(method, path, body: body, timeout: timeout)
        guard r.status >= 200 && r.status < 300 else { return nil }
        return (try? JSONSerialization.jsonObject(with: r.data)) as? [String: Any]
    }

    static func urlEncode(_ s: String) -> String {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "/?#%")
        return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? s
    }
}

// MARK: - 持久化特权助手 AF_UNIX 命令通道

enum HelperBridge {
    static func command(_ cmd: String, timeout: Double = 5) -> [String]? {
        let fd = socket(AF_UNIX, Int32(SOCK_STREAM), 0)
        if fd < 0 { return nil }
        defer { close(fd) }
        var tv = timeval(tv_sec: Int(timeout), tv_usec: 0)
        withUnsafePointer(to: &tv) { ptr in
            setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, ptr, socklen_t(MemoryLayout<timeval>.size))
            setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, ptr, socklen_t(MemoryLayout<timeval>.size))
        }
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let path = EnvPaths.helperSocketPath
        let maxLen = MemoryLayout.size(ofValue: addr.sun_path) - 1
        guard path.utf8.count <= maxLen else { return nil }
        withUnsafeMutablePointer(to: &addr.sun_path) { dst in
            _ = dst.withMemoryRebound(to: CChar.self, capacity: maxLen + 1) { p in
                strncpy(p, path, maxLen)
            }
        }
        let connected = withUnsafePointer(to: &addr) { ptr -> Int32 in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                connect(fd, sa, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        if connected != 0 { return nil }
        let line = cmd + "\n"
        guard let bytes = line.data(using: .ascii) else { return nil }
        let written = bytes.withUnsafeBytes { raw in
            Darwin.send(fd, raw.baseAddress, raw.count, Int32(MSG_NOSIGNAL))
        }
        if written < 0 { return nil }
        var data = Data()
        var buf = [UInt8](repeating: 0, count: 1024)
        while data.count < 16384 {
            let n = recv(fd, &buf, buf.count, 0)
            if n <= 0 { break }
            data.append(buf, count: Int(n))
            if let first = data.firstIndex(of: 10) {
                data = Data(data.prefix(upTo: first))
                break
            }
        }
        guard !data.isEmpty, let text = String(data: data, encoding: .utf8) else { return nil }
        return text.trimmingCharacters(in: .newlines).components(separatedBy: "\t")
    }

    static func alive() -> Bool {
        guard let p = command("PING") else { return false }
        return p.first == "OK"
    }

    /// 解析 PING 返回的助手身份（协议版本、绑定的内核二进制与数据目录）。
    /// 字段：[OK, PING, protocol, bin, home, ksEnabled, ksActive, coreAlive, corePid, appPid]
    static func identity() -> (ok: Bool, protocol: Int, bin: String, home: String) {
        guard let p = command("PING"), p.count >= 5, p[0] == "OK", p[1] == "PING" else {
            return (false, 0, "", "")
        }
        return (true, Int(p[2]) ?? 0, p[3], p[4])
    }

    /// 助手绑定的内核 bin 与数据目录是否仍与当前应用一致；切换内核、内核更新或应用被移动后必须重装配置
    static func matches(bin: String, home: String) -> Bool {
        let info = identity()
        return info.ok && info.protocol == 3 && info.bin == bin && info.home == home
    }

    static func status() -> (ok: Bool, corePid: Int, coreAlive: Bool, ksEnabled: Bool, ksActive: Bool, appPid: Int) {
        guard let p = command("STATUS"), p.count > 6, p[0] == "OK" else { return (false, 0, false, false, false, 0) }
        func num(_ i: Int) -> Int { Int(p[i]) ?? 0 }
        return (true, num(2), num(3) == 1, num(4) == 1, num(5) == 1, num(6))
    }
}

// MARK: - 系统代理管理（快照 / 串行写入 / 外部代理不覆盖 / 安全还原，与 sysproxy.ts 语义一致）

final class SysProxyManager {
    static let shared = SysProxyManager()
    private let lock = NSRecursiveLock()
    private init() {}

    enum Proto: String, CaseIterable {
        case http, https, socks
        var getCmd: String {
            switch self {
            case .http: return "-getwebproxy"
            case .https: return "-getsecurewebproxy"
            case .socks: return "-getsocksfirewallproxy"
            }
        }
        var setCmd: String {
            switch self {
            case .http: return "-setwebproxy"
            case .https: return "-setsecurewebproxy"
            case .socks: return "-setsocksfirewallproxy"
            }
        }
        var stateCmd: String {
            switch self {
            case .http: return "-setwebproxystate"
            case .https: return "-setsecurewebproxystate"
            case .socks: return "-setsocksfirewallproxystate"
            }
        }
        var dictKey: String { rawValue }
    }

    struct State {
        var enabled: Bool = false
        var server: String = ""
        var port: Int = 0
    }

    private var snapshotPath: String { EnvPaths.userData + "/sysproxy-snapshot.json" }
    private var ownPortsPath: String { EnvPaths.userData + "/sysproxy-own-ports.json" }
    private var restoreScriptPath: String { EnvPaths.userData + "/sysproxy-restore.sh" }
    private var generationPath: String { EnvPaths.userData + "/sysproxy-generation.txt" }
    private var ownedCorePidPath: String { EnvPaths.userData + "/sysproxy-owned-core.pid" }
    private var guardProc: Process?
    private var guardPorts: Set<Int> = []
    private var guardLoaded = false
    private var guardGeneration = ""

    /// 测试注入 fake networksetup 时不启动后台守护脚本，避免真机误写系统代理
    private var isIsolatedTest: Bool { ProcessInfo.processInfo.environment["IMROCKET_NETWORKSETUP"] != nil }

    /// 正常运行时直接用 SystemConfiguration 进程内读写系统代理（实测整轮 <50ms）；
    /// 注入 IMROCKET_NETWORKSETUP 的隔离单测仍走原 networksetup 假脚本路径。
    private var useSCFramework: Bool { ProcessInfo.processInfo.environment["IMROCKET_NETWORKSETUP"] == nil }

    private func scKeys(_ p: Proto) -> (enable: String, host: String, port: String) {
        switch p {
        case .http:
            return (kSCPropNetProxiesHTTPEnable as String, kSCPropNetProxiesHTTPProxy as String, kSCPropNetProxiesHTTPPort as String)
        case .https:
            return (kSCPropNetProxiesHTTPSEnable as String, kSCPropNetProxiesHTTPSProxy as String, kSCPropNetProxiesHTTPSPort as String)
        case .socks:
            return (kSCPropNetProxiesSOCKSEnable as String, kSCPropNetProxiesSOCKSProxy as String, kSCPropNetProxiesSOCKSPort as String)
        }
    }

    private func scBool(_ v: Any?) -> Bool {
        if let b = v as? Bool { return b }
        if let n = v as? NSNumber { return n.intValue != 0 }
        if let i = v as? Int { return i != 0 }
        return false
    }

    private func scInt(_ v: Any?) -> Int {
        if let n = v as? NSNumber { return n.intValue }
        if let i = v as? Int { return i }
        return 0
    }

    private func scState(_ cfg: [String: Any], _ p: Proto) -> State {
        let k = scKeys(p)
        var st = State()
        st.enabled = scBool(cfg[k.enable])
        st.server = (cfg[k.host] as? String) ?? ""
        st.port = scInt(cfg[k.port])
        return st
    }

    private func scOpen(lockPrefs: Bool) -> (SCPreferences, [(String, SCNetworkProtocol)])? {
        guard let prefs = SCPreferencesCreate(nil, "iMrocket" as CFString, nil) else { return nil }
        if lockPrefs && !SCPreferencesLock(prefs, true) { return nil }
        let svcs = SCNetworkServiceCopyAll(prefs) as? [SCNetworkService] ?? []
        var out: [(String, SCNetworkProtocol)] = []
        for svc in svcs {
            guard let name = SCNetworkServiceGetName(svc) as String?, !name.isEmpty else { continue }
            if let proto = SCNetworkServiceCopyProtocol(svc, kSCNetworkProtocolTypeProxies) {
                out.append((name, proto))
            }
        }
        return (prefs, out)
    }

    private func scApplyAndWait(_ prefs: SCPreferences, port: Int) -> Bool {
        let committed = SCPreferencesCommitChanges(prefs)
        let applied = committed && SCPreferencesApplyChanges(prefs)
        if !applied {
            AppLog.log("SysProxyManager(SC): commit/apply failed")
            return false
        }
        for _ in 0..<16 {
            if ownProxyActive(port) { return true }
            Thread.sleep(forTimeInterval: 0.04)
        }
        return true
    }

    private func nsResult(_ args: [String], timeout: Double = 15) -> Shell.Result {
        Shell.run(EnvPaths.networksetup, args, timeout: timeout)
    }

    private func ns(_ args: [String]) -> String {
        nsResult(args).stdout
    }

    func serviceList() -> [String] {
        lock.lock()
        defer { lock.unlock() }
        if useSCFramework, let (_, svcs) = scOpen(lockPrefs: false), !svcs.isEmpty {
            return svcs.map { $0.0 }
        }
        let out = ns(["-listallnetworkservices"])
        return out.components(separatedBy: .newlines).dropFirst().compactMap { line in
            let t = line.trimmingCharacters(in: .whitespaces)
            if t.isEmpty || t.hasPrefix("*") { return nil }
            return t
        }
    }

    func activeServiceName() -> String? {
        lock.lock()
        defer { lock.unlock() }
        let routeOut = Shell.run("/sbin/route", ["-n", "get", "default"], timeout: 5).stdout
        var iface = ""
        for line in routeOut.components(separatedBy: .newlines) {
            let t = line.trimmingCharacters(in: .whitespaces)
            if t.hasPrefix("interface:") {
                iface = t.replacingOccurrences(of: "interface:", with: "").trimmingCharacters(in: .whitespaces)
            }
        }
        let orderOut = ns(["-listnetworkserviceorder"])
        var serviceByDevice: [String: String] = [:]
        var currentService = ""
        for line in orderOut.components(separatedBy: .newlines) {
            let t = line.trimmingCharacters(in: .whitespaces)
            // 先处理硬件行（它同样以 "(" 开头），否则会把刚解析出的服务名覆盖成空
            if let devRange = t.range(of: "Device:") {
                let rest = String(t[devRange.upperBound...]).trimmingCharacters(in: .whitespaces)
                let dev = rest.components(separatedBy: CharacterSet(charactersIn: "), \t")).first ?? ""
                if !dev.isEmpty && !currentService.isEmpty {
                    serviceByDevice[dev] = currentService
                }
                currentService = ""
            } else if t.hasPrefix("("), let closeIdx = t.firstIndex(of: ")") {
                let name = String(t[t.index(after: closeIdx)..<t.endIndex]).trimmingCharacters(in: .whitespaces)
                if !name.isEmpty { currentService = name }
            }
        }
        if !iface.isEmpty, let svc = serviceByDevice[iface] { return svc }
        return serviceList().first
    }

    func getProxy(_ proto: Proto, _ service: String) -> State {
        lock.lock()
        defer { lock.unlock() }
        return getProxyUnlocked(proto, service)
    }

    private func getProxyUnlocked(_ proto: Proto, _ service: String) -> State {
        if useSCFramework, let (_, svcs) = scOpen(lockPrefs: false) {
            if let item = svcs.first(where: { $0.0 == service }) {
                let cfg = (SCNetworkProtocolGetConfiguration(item.1) as? [String: Any]) ?? [:]
                return scState(cfg, proto)
            }
            return State()
        }
        let out = ns([proto.getCmd, service])
        var st = State()
        for line in out.components(separatedBy: .newlines) {
            let parts = line.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
            guard parts.count == 2 else { continue }
            let key = parts[0].trimmingCharacters(in: .whitespaces)
            let val = parts[1].trimmingCharacters(in: .whitespaces)
            if key == "Enabled" { st.enabled = (val == "Yes") }
            else if key == "Server" { st.server = val }
            else if key == "Port" { st.port = Int(val) ?? 0 }
        }
        return st
    }

    /// 并发执行有限的 networksetup 调用：串行 30+ 次子进程在系统高负载时会拖到十几秒，
    /// 导致退出流程超时；改为受控并发（默认 6 路）后单次读写通常在 1–2 秒内完成。
    private func runParallel(_ count: Int, concurrency: Int = 6, _ body: @escaping (Int) -> Void) {
        guard count > 0 else { return }
        let group = DispatchGroup()
        let sem = DispatchSemaphore(value: max(1, concurrency))
        let q = DispatchQueue(label: "imrocket.sysproxy.pool", attributes: .concurrent)
        for i in 0..<count {
            sem.wait()
            group.enter()
            q.async {
                body(i)
                sem.signal()
                group.leave()
            }
        }
        group.wait()
    }

    func isOwn(_ st: State, _ port: Int) -> Bool {
        guard st.enabled else { return false }
        return isLoopbackHost(st.server) && st.port == port
    }

    /// 与 JS 侧 isLoopbackProxyHost 对齐：覆盖 127/8 简写、localhost 子域、IPv6 展开/映射写法。
    private func parseIPv6Hextets(_ raw: String) -> [Int]? {
        var h = raw.lowercased()
        if let pct = h.firstIndex(of: "%") { h = String(h[..<pct]) }
        guard h.contains(":") else { return nil }
        let halves = h.components(separatedBy: "::")
        guard halves.count <= 2 else { return nil }
        func parseSide(_ side: String) -> [Int]? {
            if side.isEmpty { return [] }
            var out: [Int] = []
            for part in side.split(separator: ":", omittingEmptySubsequences: false) {
                let p = String(part)
                if p.contains(".") {
                    let v4 = p.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
                    guard v4.count == 4,
                          v4.allSatisfy({ !$0.isEmpty && $0.count <= 3 && $0.allSatisfy({ $0.isNumber }) && (Int($0) ?? 999) <= 255 }) else { return nil }
                    out.append(((Int(v4[0]) ?? 0) << 8) | (Int(v4[1]) ?? 0))
                    out.append(((Int(v4[2]) ?? 0) << 8) | (Int(v4[3]) ?? 0))
                } else {
                    guard (1...4).contains(p.count), let v = Int(p, radix: 16) else { return nil }
                    out.append(v)
                }
            }
            return out
        }
        guard let left = parseSide(halves[0]) else { return nil }
        let right: [Int]
        if halves.count == 2 {
            guard let r = parseSide(halves[1]) else { return nil }
            right = r
        } else {
            right = []
        }
        let missing = 8 - left.count - right.count
        if halves.count == 2 {
            guard missing >= 0 else { return nil }
        } else {
            guard missing == 0 else { return nil }
        }
        return left + Array(repeating: 0, count: missing) + right
    }

    private func isLoopbackHost(_ raw: String) -> Bool {
        var s = raw.trimmingCharacters(in: .whitespaces).lowercased()
        if s.hasPrefix("[") && s.hasSuffix("]") { s = String(s.dropFirst().dropLast()) }
        if s.isEmpty { return false }
        if s == "localhost" || s.hasSuffix(".localhost") { return true }
        let parts = s.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        if (1...4).contains(parts.count),
           parts.allSatisfy({ !$0.isEmpty && $0.count <= 3 && $0.allSatisfy({ $0.isNumber }) && (Int($0) ?? 999) <= 255 }),
           let first = Int(parts[0]), first == 127 {
            return true
        }
        guard let h = parseIPv6Hextets(s), h.count == 8 else { return false }
        if h[0..<7].allSatisfy({ $0 == 0 }) && h[7] == 1 { return true }
        if h[0..<5].allSatisfy({ $0 == 0 }) && h[5] == 0xffff && ((h[6] >> 8) & 255) == 127 { return true }
        if h[0..<6].allSatisfy({ $0 == 0 }) && ((h[6] >> 8) & 255) == 127 { return true }
        return false
    }

    private func isLoopback(_ st: State) -> Bool {
        guard st.enabled else { return false }
        return isLoopbackHost(st.server)
    }

    private func isOwnAnyPort(_ st: State, _ ports: Set<Int>) -> Bool {
        guard st.enabled else { return false }
        return isLoopbackHost(st.server) && ports.contains(st.port)
    }

    private func stateDict(_ st: State) -> [String: Any] {
        var server = st.server
        var port = st.port
        // 非启用态残留的 loopback 地址归一化为空，避免还原时隐式拉起回环地址
        let isLoop = isLoopbackHost(server)
        if isLoop && !st.enabled {
            server = ""
            port = 0
        }
        return ["enabled": st.enabled, "server": server, "port": port]
    }

    private func loadOwnPortsFile() -> Set<Int> {
        let arr = JSONFile.readArray(ownPortsPath)
        var out: Set<Int> = []
        for item in arr {
            if let p = item["port"] as? Int { out.insert(p) }
            else if let p = (item["port"] as? NSNumber)?.intValue { out.insert(p) }
        }
        return out
    }

    private func loadOwnPortsIfNeeded() {
        if !guardLoaded {
            guardLoaded = true
            guardPorts.formUnion(loadOwnPortsFile())
        }
    }

    private func saveOwnPorts() {
        let arr: [[String: Int]] = guardPorts.sorted().map { ["port": $0] }
        _ = JSONFile.write(ownPortsPath, arr, permissions: 0o600)
    }

    private func knownPorts(currentPort: Int, extraPorts: [Int] = []) -> Set<Int> {
        loadOwnPortsIfNeeded()
        var out = guardPorts
        out.insert(currentPort)
        for p in extraPorts where p > 0 { out.insert(p) }
        return out
    }

    private func shQuote(_ raw: String) -> String {
        "'" + raw.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    /// 生成可脱离 App 独立运行的还原脚本：只处理仍指向本应用端口的服务，
    /// 外部程序后来开启的代理与快照里的原始代理都不会被误改。
    private func recordOwnedCorePidLocked() {
        let fm = FileManager.default
        let pidFile = EnvPaths.userData + "/native-core.pid"
        var pidVal = 0
        if let data = try? Data(contentsOf: URL(fileURLWithPath: pidFile)),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let n = obj["pid"] as? NSNumber {
            pidVal = n.intValue
        }
        if pidVal > 0 {
            try? String(pidVal).write(toFile: ownedCorePidPath, atomically: true, encoding: .utf8)
            try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: ownedCorePidPath)
        } else {
            try? fm.removeItem(atPath: ownedCorePidPath)
        }
    }

    private func writeRestoreScript(snapshot: [[String: Any]], ports: Set<Int>) {
        let portPattern = ports.sorted().map(String.init).joined(separator: "|")
        let nsPath = shQuote(EnvPaths.networksetup)
        var lines: [String] = []
        lines.append("#!/bin/sh")
        lines.append("# iMrocket auto restore: clear proxies pointing at our loopback ports; never restore stale local proxy snapshots")
        lines.append("GENFILE=\(shQuote(generationPath))")
        lines.append("[ -z \"${IMROCKET_GUARD_GEN:-}\" ] || [ \"$(cat \"$GENFILE\" 2>/dev/null)\" = \"$IMROCKET_GUARD_GEN\" ] || exit 0")
        lines.append("NS=\(nsPath)")
        lines.append("PORTS_RE=\(shQuote(portPattern.isEmpty ? "0" : portPattern))")
        lines.append("restore_one() {")
        lines.append("  svc=\"$1\"; proto=\"$2\"; oe=\"$3\"; os=\"$4\"; op=\"$5\"")
        lines.append("  case \"$proto\" in")
        lines.append("    http) out=$(\"$NS\" -getwebproxy \"$svc\" 2>/dev/null) || return 1 ;;")
        lines.append("    https) out=$(\"$NS\" -getsecurewebproxy \"$svc\" 2>/dev/null) || return 1 ;;")
        lines.append("    socks) out=$(\"$NS\" -getsocksfirewallproxy \"$svc\" 2>/dev/null) || return 1 ;;")
        lines.append("    *) return 0 ;;")
        lines.append("  esac")
        lines.append("  [ -n \"$out\" ] || return 1")
        lines.append("  printf '%s\\n' \"$out\" | grep -q '^Enabled: Yes' || return 0")
        lines.append("  printf '%s\\n' \"$out\" | grep -Eq '^Server: (127\\.0\\.0\\.1|localhost)$' || return 0")
        lines.append("  printf '%s\\n' \"$out\" | grep -Eq \"^Port: ($PORTS_RE)$\" || return 0")
        lines.append("  case \"$proto\" in")
        lines.append("    http) setc=-setwebproxy; statec=-setwebproxystate ;;")
        lines.append("    https) setc=-setsecurewebproxy; statec=-setsecurewebproxystate ;;")
        lines.append("    socks) setc=-setsocksfirewallproxy; statec=-setsocksfirewallproxystate ;;")
        lines.append("  esac")
        lines.append("  if [ \"$oe\" = \"1\" ] && [ -n \"$os\" ] && [ \"$op\" != \"0\" ]; then")
        lines.append("    \"$NS\" \"$setc\" \"$svc\" \"$os\" \"$op\" >/dev/null 2>&1 || return 1")
        lines.append("    \"$NS\" \"$statec\" \"$svc\" on >/dev/null 2>&1 || return 1")
        lines.append("  else")
        lines.append("    \"$NS\" \"$statec\" \"$svc\" off >/dev/null 2>&1 || return 1")
        lines.append("    \"$NS\" \"$setc\" \"$svc\" \"\" 0 >/dev/null 2>&1 || true")
        lines.append("    \"$NS\" \"$statec\" \"$svc\" off >/dev/null 2>&1 || return 1")
        lines.append("  fi")
        lines.append("  return 0")
        lines.append("}")
        lines.append("RC=0")
        lines.append("FAILFILE=\"${TMPDIR:-/tmp}/imrocket-restore.$$.fail\"")
        lines.append("rm -f \"$FAILFILE\"")
        for item in snapshot {
            guard let svc = item["service"] as? String else { continue }
            for p in Proto.allCases {
                let entry = (item[p.dictKey] as? [String: Any]) ?? [:]
                let eEnabled = ((entry["enabled"] as? Bool) ?? false) ? "1" : "0"
                let eServer = (entry["server"] as? String) ?? ""
                let ePort = (entry["port"] as? Int) ?? ((entry["port"] as? NSNumber)?.intValue ?? 0)
                // 任何本机回环代理（包括 v2rayN 遗留的 127.0.0.1:10808）退出后都清空；只还原真正的外部远端代理
                let isLoop = isLoopbackHost(eServer)
                let cleanServer = (isLoop || eServer.isEmpty || ePort <= 0) ? "" : eServer
                let cleanPort = cleanServer.isEmpty ? 0 : ePort
                // 并发执行：9 组服务×协议同时查/改，高负载下也不会把退出后的还原拖成几十秒
                lines.append("( restore_one \(shQuote(svc)) \(shQuote(p.rawValue)) \(shQuote(eEnabled)) \(shQuote(cleanServer)) \(shQuote(String(cleanPort))) || : > \"$FAILFILE\" ) &")
            }
        }
        lines.append("wait")
        lines.append("[ ! -f \"$FAILFILE\" ] || RC=1")
        lines.append("rm -f \"$FAILFILE\"")
        let cfgA = EnvPaths.userData + "/config.yaml"
        let cfgB = EnvPaths.userData + "/config.json"
        lines.append("if [ \"$RC\" = \"0\" ]; then")
        lines.append("  CP=$(cat \(shQuote(ownedCorePidPath)) 2>/dev/null)")
        lines.append("  if [ -n \"$CP\" ] && kill -0 \"$CP\" 2>/dev/null; then")
        lines.append("    CMD=$(ps -p \"$CP\" -o command= 2>/dev/null || true)")
        lines.append("    case \"$CMD\" in")
        lines.append("      *\(shQuote(cfgA))*|*\(shQuote(cfgB))*)")
        lines.append("        kill -TERM \"$CP\" >/dev/null 2>&1 || true")
        lines.append("        n=0; while kill -0 \"$CP\" 2>/dev/null && [ \"$n\" -lt 8 ]; do sleep 0.25; n=$((n+1)); done")
        lines.append("        if kill -0 \"$CP\" 2>/dev/null; then kill -KILL \"$CP\" >/dev/null 2>&1 || true; fi")
        lines.append("        ;;")
        lines.append("    esac")
        lines.append("  fi")
        lines.append("  rm -f \(shQuote(snapshotPath)) \(shQuote(ownPortsPath)) \(shQuote(ownedCorePidPath))")
        lines.append("fi")
        lines.append("exit $RC")
        let script = lines.joined(separator: "\n") + "\n"
        let fm = FileManager.default
        try? fm.createDirectory(atPath: (restoreScriptPath as NSString).deletingLastPathComponent, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try? script.write(toFile: restoreScriptPath, atomically: true, encoding: .utf8)
        try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: restoreScriptPath)
    }

    /// 拉起独立守护进程：App 正常退出/崩溃/被强杀后，由它把系统代理恢复。
    /// 只要 App 还活着就每 1 秒轻量检查一次；退出后循环重试直到所有本应用代理还原完成。
    private func ensureGuardLocked(pid: Int32, snapshot: [[String: Any]], ports: Set<Int>) {
        writeRestoreScript(snapshot: snapshot, ports: ports)
        guard !isIsolatedTest else { return }
        // 每次 App 进程会话使用独立 generation：旧实例被强杀后遗留的守护进程一旦发现 generation 已被新实例接管，
        // 必须直接退出，绝不能用旧快照/旧脚本把新实例刚接管的系统代理关掉。
        if guardGeneration.isEmpty {
            guardGeneration = UUID().uuidString
            try? guardGeneration.write(toFile: generationPath, atomically: true, encoding: .utf8)
        }
        if let p = guardProc, p.isRunning { return }
        let cmd = """
        APP_PID=\(pid)
        RESTORE=\(shQuote(restoreScriptPath))
        GEN=\(shQuote(guardGeneration))
        GENFILE=\(shQuote(generationPath))
        while kill -0 "$APP_PID" 2>/dev/null; do sleep 1; done
        [ "$(cat "$GENFILE" 2>/dev/null)" = "$GEN" ] || exit 0
        DEADLINE=$(( $(date +%s) + 900 ))
        while true; do
          [ "$(cat "$GENFILE" 2>/dev/null)" = "$GEN" ] || exit 0
          IMROCKET_GUARD_GEN="$GEN" /bin/sh "$RESTORE" >/dev/null 2>&1 && exit 0
          [ "$(date +%s)" -ge "$DEADLINE" ] && exit 1
          sleep 2
        done
        """
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        p.arguments = ["-c", cmd]
        p.currentDirectoryURL = URL(fileURLWithPath: "/")
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin"
        p.environment = env
        do {
            try p.run()
            guardProc = p
        } catch {
            guardProc = nil
        }
    }

    private func stopGuardLocked() {
        if let p = guardProc, p.isRunning { p.terminate() }
        guardProc = nil
        guardGeneration = ""
        try? FileManager.default.removeItem(atPath: generationPath)
    }

    /// 用 SystemConfiguration 零进程读取主用网络服务与现有代理状态，只对主用服务执行 networksetup 写入。
    /// SCPreferences 写锁只对 root 开放，普通权限写不了；读锁不需要，所以读取仍走毫秒级通道，写入次数从 27 次压到 6 次并行。
    private func scActiveService(_ svcs: [(String, SCNetworkProtocol)]) -> String? {
        guard let store = SCDynamicStoreCreate(nil, "iMrocket.ActiveSvc" as CFString, nil, nil),
              let raw = SCDynamicStoreCopyValue(store, "State:/Network/Global/IPv4" as CFString) as? [String: Any],
              let primary = raw["PrimaryService"] as? String, !primary.isEmpty,
              let prefs = SCPreferencesCreate(nil, "iMrocket.ActiveSvc" as CFString, nil) else {
            return svcs.first?.0
        }
        let all = SCNetworkServiceCopyAll(prefs) as? [SCNetworkService] ?? []
        for svc in all {
            if let sid = SCNetworkServiceGetServiceID(svc) as String?, sid == primary {
                return (SCNetworkServiceGetName(svc) as String?) ?? svcs.first?.0
            }
        }
        return svcs.first?.0
    }

    private func applyViaSCLocked(port: Int) -> Bool {
        guard let (_, svcs) = scOpen(lockPrefs: false), !svcs.isEmpty else { return false }
        guard let active = scActiveService(svcs), let activeItem = svcs.first(where: { $0.0 == active }) else { return false }
        loadOwnPortsIfNeeded()
        let known = knownPorts(currentPort: port)
        let existing = loadSnapshotMap()
        let cfg = (SCNetworkProtocolGetConfiguration(activeItem.1) as? [String: Any]) ?? [:]
        var item: [String: Any] = ["service": active]
        for p in Proto.allCases {
            let st = scState(cfg, p)
            if isOwnAnyPort(st, known) {
                if let prev = existing[active], let ps = prev[p.dictKey] as? [String: Any] {
                    item[p.dictKey] = ps
                } else {
                    item[p.dictKey] = ["enabled": false, "server": "", "port": 0]
                }
            } else {
                item[p.dictKey] = stateDict(st)
            }
        }
        var merged = existing
        merged[active] = item
        let snap = Array(merged.values)
        saveSnapshot(snap)
        guardPorts.insert(port)
        saveOwnPorts()
        recordOwnedCorePidLocked()
        ensureGuardLocked(pid: getpid(), snapshot: snap, ports: guardPorts)
        var okAll = true
        let protos = Proto.allCases
        runParallel(protos.count) { i in
            let pr = protos[i]
            // macOS 的 -setwebproxy/-setsecurewebproxy/-setsocksfirewallproxy 会同时启用该代理，无需再单独调用 -set…state on
            let r1 = self.nsResult([pr.setCmd, active, "127.0.0.1", String(port)], timeout: 12)
            if r1.status != 0 || r1.timedOut { okAll = false }
        }
        if !okAll { AppLog.log("SysProxyManager.apply: networksetup write failed for \(active)"); return false }
        for _ in 0..<12 {
            if ownProxyActive(port) { return true }
            Thread.sleep(forTimeInterval: 0.05)
        }
        return true
    }

    @discardableResult
    func apply(port: Int) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if useSCFramework { return applyViaSCLocked(port: port) }
        let services = serviceList()
        if services.isEmpty { return false }
        loadOwnPortsIfNeeded()
        let known = knownPorts(currentPort: port)
        let existing = loadSnapshotMap()
        let n = services.count
        let protoCount = Proto.allCases.count
        var states = [State](repeating: State(), count: n * protoCount)
        runParallel(n * protoCount) { k in
            states[k] = self.getProxyUnlocked(Proto.allCases[k % protoCount], services[k / protoCount])
        }
        var snap: [[String: Any]] = []
        for si in 0..<n {
            let svc = services[si]
            var item: [String: Any] = ["service": svc]
            for pi in 0..<protoCount {
                let p = Proto.allCases[pi]
                let cur = states[si * protoCount + pi]
                if isOwnAnyPort(cur, known) {
                    // 已经是本应用端口：保留上一份快照里的原始配置，避免二次 apply 覆盖原始代理
                    if let prev = existing[svc], let ps = prev[p.dictKey] as? [String: Any] {
                        item[p.dictKey] = ps
                    } else {
                        item[p.dictKey] = ["enabled": false, "server": "", "port": 0]
                    }
                } else {
                    // 非本应用端口（包括用户自己的其他回环代理）如实记录
                    item[p.dictKey] = stateDict(cur)
                }
            }
            snap.append(item)
        }
        saveSnapshot(snap)
        guardPorts.insert(port)
        saveOwnPorts()
        // 记录当前归属本应用的内核 PID：若 App 被强杀，退出守护在还原代理后同时收掉这个孤儿内核（只认快照时的 PID，避免误杀新实例内核）
        recordOwnedCorePidLocked()
        // 先立起独立还原守护，再做实际写入：即使写入过程中崩溃/被强杀也能自动恢复
        ensureGuardLocked(pid: getpid(), snapshot: snap, ports: guardPorts)
        runParallel(n * protoCount) { k in
            let svc = services[k / protoCount]
            let p = Proto.allCases[k % protoCount]
            _ = self.ns([p.setCmd, svc, "127.0.0.1", String(port)])
            _ = self.ns([p.stateCmd, svc, "on"])
        }
        return ownProxyActive(port)
    }

    @discardableResult
    func restore(currentPort: Int, extraPorts: [Int] = []) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return restoreLocked(currentPort: currentPort, extraPorts: extraPorts)
    }

    private func restoreViaSCLocked(currentPort: Int, extraPorts: [Int] = []) -> Bool {
        let ports = knownPorts(currentPort: currentPort, extraPorts: extraPorts)
        let snapArray = JSONFile.readArray(snapshotPath)
        let existing = loadSnapshotMap()
        guard let (_, svcs) = scOpen(lockPrefs: false) else { return false }
        let allNames = svcs.map { $0.0 }
        if allNames.isEmpty { return false }
        var protoByName: [String: SCNetworkProtocol] = [:]
        var cfgByName: [String: [String: Any]] = [:]
        for (name, proto) in svcs {
            protoByName[name] = proto
            cfgByName[name] = (SCNetworkProtocolGetConfiguration(proto) as? [String: Any]) ?? [:]
        }
        let fromSnap = snapArray.compactMap { $0["service"] as? String }
        let services = !existing.isEmpty ? (fromSnap.isEmpty ? allNames : fromSnap.filter { protoByName[$0] != nil }) : allNames
        struct Op { let svc: String; let proto: Proto; let needOn: Bool; let server: String; let port: Int }
        var ops: [Op] = []
        for svc in services {
            guard let cfg = cfgByName[svc] else { continue }
            for p in Proto.allCases {
                let cur = scState(cfg, p)
                if cur.enabled && !isOwnAnyPort(cur, ports) { continue }
                let entry = (existing[svc]?[p.dictKey] as? [String: Any]) ?? [:]
                let eEnabled = (entry["enabled"] as? Bool) ?? false
                let eServerRaw = (entry["server"] as? String) ?? ""
                let ePort = (entry["port"] as? Int) ?? ((entry["port"] as? NSNumber)?.intValue ?? 0)
                // 本机回环代理（v2rayN 旧快照 127.0.0.1:10808 等）退出时一律清空，绝不还原成死端口把整机网络带断
                let isLoop = isLoopbackHost(eServerRaw)
                let cleanServer = (isLoop || eServerRaw.isEmpty || ePort <= 0) ? "" : eServerRaw
                let needOn = eEnabled && !cleanServer.isEmpty && ePort > 0
                if !needOn {
                    if !cur.enabled { continue }
                } else if cur.enabled && cur.server == cleanServer && cur.port == ePort {
                    continue
                }
                ops.append(Op(svc: svc, proto: p, needOn: needOn, server: cleanServer, port: ePort))
            }
        }
        var allOk = true
        if !ops.isEmpty {
            var opOK = [Bool](repeating: true, count: ops.count)
            runParallel(ops.count) { i in
                let o = ops[i]
                if o.needOn {
                    let r1 = self.nsResult([o.proto.setCmd, o.svc, o.server, String(o.port)], timeout: 12)
                    opOK[i] = r1.status == 0 && !r1.timedOut
                } else {
                    let r = self.nsResult([o.proto.stateCmd, o.svc, "off"], timeout: 12)
                    var ok = r.status == 0 && !r.timedOut
                    if ok {
                        // 清空地址端口后再关一次，避免退出后系统设置还残留 127.0.0.1:本应用端口
                        _ = self.nsResult([o.proto.setCmd, o.svc, "", "0"], timeout: 8)
                        let r2 = self.nsResult([o.proto.stateCmd, o.svc, "off"], timeout: 8)
                        ok = r2.status == 0 && !r2.timedOut
                    }
                    opOK[i] = ok
                }
            }
            if opOK.contains(false) { allOk = false }
            if allOk, let (_, fresh) = scOpen(lockPrefs: false) {
                for (_, proto) in fresh {
                    let cfg = (SCNetworkProtocolGetConfiguration(proto) as? [String: Any]) ?? [:]
                    for p in Proto.allCases where isOwnAnyPort(scState(cfg, p), ports) {
                        allOk = false
                    }
                }
            }
        }
        if !allOk {
            AppLog.log("SysProxyManager.restore(SC) incomplete: keep snapshot for retry")
            var guardSnap = snapArray
            if guardSnap.isEmpty {
                guardSnap = allNames.map { svc in
                    var item: [String: Any] = ["service": svc]
                    for p in Proto.allCases { item[p.dictKey] = ["enabled": false, "server": "", "port": 0] }
                    return item
                }
            }
            ensureGuardLocked(pid: getpid(), snapshot: guardSnap, ports: ports)
            return false
        }
        try? FileManager.default.removeItem(atPath: snapshotPath)
        try? FileManager.default.removeItem(atPath: ownPortsPath)
        try? FileManager.default.removeItem(atPath: ownedCorePidPath)
        stopGuardLocked()
        guardPorts.removeAll()
        guardLoaded = true
        return true
    }

    private func restoreLocked(currentPort: Int, extraPorts: [Int] = []) -> Bool {
        if useSCFramework { return restoreViaSCLocked(currentPort: currentPort, extraPorts: extraPorts) }
        let ports = knownPorts(currentPort: currentPort, extraPorts: extraPorts)
        let snapArray = JSONFile.readArray(snapshotPath)
        let existing = loadSnapshotMap()
        let hasSnap = !existing.isEmpty
        let services: [String]
        if hasSnap {
            let fromSnap = snapArray.compactMap { $0["service"] as? String }
            services = fromSnap.isEmpty ? serviceList() : fromSnap
        } else {
            services = serviceList()
        }
        if services.isEmpty { return false }
        struct RestoreOp {
            let svc: String
            let proto: Proto
            let needOn: Bool
            let server: String
            let port: Int
        }
        let protoCount = Proto.allCases.count
        let n = services.count
        var curStates = [State](repeating: State(), count: n * protoCount)
        runParallel(n * protoCount) { k in
            curStates[k] = self.getProxyUnlocked(Proto.allCases[k % protoCount], services[k / protoCount])
        }
        var ops: [RestoreOp] = []
        for si in 0..<n {
            let svc = services[si]
            for pi in 0..<protoCount {
                let p = Proto.allCases[pi]
                let cur = curStates[si * protoCount + pi]
                // 外部程序后来开启的非本机代理，绝不覆盖
                if cur.enabled && !isOwnAnyPort(cur, ports) { continue }
                let entry = (existing[svc]?[p.dictKey] as? [String: Any]) ?? [:]
                let eEnabled = (entry["enabled"] as? Bool) ?? false
                let eServerRaw = (entry["server"] as? String) ?? ""
                let ePort = (entry["port"] as? Int) ?? ((entry["port"] as? NSNumber)?.intValue ?? 0)
                // 本机回环代理（v2rayN 旧快照 127.0.0.1:10808 等）退出时一律清空，绝不还原成死端口把整机网络带断
                let isLoop = isLoopbackHost(eServerRaw)
                let cleanServer = (isLoop || eServerRaw.isEmpty || ePort <= 0) ? "" : eServerRaw
                let needOn = eEnabled && !cleanServer.isEmpty && ePort > 0
                // 已经处于目标状态：跳过调用，降低高负载下 networksetup 阻塞概率
                if !needOn {
                    if !cur.enabled { continue }
                } else if cur.enabled && cur.server == cleanServer && cur.port == ePort {
                    continue
                }
                ops.append(RestoreOp(svc: svc, proto: p, needOn: needOn, server: cleanServer, port: ePort))
            }
        }
        var allOk = true
        let acted = ops.count
        if acted > 0 {
            var opOK = [Bool](repeating: true, count: acted)
            runParallel(acted) { i in
                let o = ops[i]
                if o.needOn {
                    let r1 = self.nsResult([o.proto.setCmd, o.svc, o.server, String(o.port)], timeout: 12)
                    let r2 = self.nsResult([o.proto.stateCmd, o.svc, "on"], timeout: 12)
                    opOK[i] = r1.status == 0 && !r1.timedOut && r2.status == 0 && !r2.timedOut
                } else {
                    let r = self.nsResult([o.proto.stateCmd, o.svc, "off"], timeout: 12)
                    var ok = r.status == 0 && !r.timedOut
                    if ok {
                        // 清空地址端口后再关一次，避免退出后系统设置还残留 127.0.0.1:本应用端口
                        _ = self.nsResult([o.proto.setCmd, o.svc, "", "0"], timeout: 8)
                        let r2 = self.nsResult([o.proto.stateCmd, o.svc, "off"], timeout: 8)
                        ok = r2.status == 0 && !r2.timedOut
                    }
                    opOK[i] = ok
                }
            }
            if opOK.contains(false) { allOk = false }
        }
        if allOk && acted > 0 {
            // 对刚操作过的服务做一次读回校验，防止 networksetup 返回成功但配置未落地
            var verify = [State](repeating: State(), count: n * protoCount)
            runParallel(n * protoCount) { k in
                verify[k] = self.getProxyUnlocked(Proto.allCases[k % protoCount], services[k / protoCount])
            }
            for k in 0..<(n * protoCount) {
                if isOwnAnyPort(verify[k], ports) { allOk = false; break }
            }
        }
        if !allOk {
            // 保留快照与守护脚本，退出后由后台守护重试 / 下次启动对账；守护进程若意外缺失则立即补起
            AppLog.log("SysProxyManager.restore incomplete: keep snapshot for retry")
            var guardSnap = snapArray
            if guardSnap.isEmpty {
                guardSnap = services.map { svc in
                    var item: [String: Any] = ["service": svc]
                    for p in Proto.allCases { item[p.dictKey] = ["enabled": false, "server": "", "port": 0] }
                    return item
                }
            }
            ensureGuardLocked(pid: getpid(), snapshot: guardSnap, ports: ports)
            return false
        }
        try? FileManager.default.removeItem(atPath: snapshotPath)
        try? FileManager.default.removeItem(atPath: ownPortsPath)
        try? FileManager.default.removeItem(atPath: ownedCorePidPath)
        stopGuardLocked()
        guardPorts.removeAll()
        guardLoaded = true
        return true
    }

    /// 启动时对账上次遗留：若快照/守护未完成还原，先把仍指向本应用的代理清掉再让引擎接管；
    /// 若已无残留，清掉过期快照与端口记录，避免下次 apply 沿用错误基线。
    func reconcileStaleOnLaunch(port: Int, extraPorts: [Int] = []) {
        lock.lock()
        defer { lock.unlock() }
        let snapArray = JSONFile.readArray(snapshotPath)
        let ports = knownPorts(currentPort: port, extraPorts: extraPorts)
        if snapArray.isEmpty {
            // 没有本应用留下的快照：说明系统代理不是本应用写入的（可能是用户手工配置或其他软件），
            // 启动阶段绝不读取/改写系统代理，只清理过期的守护标记，避免上一实例遗留守护事后误触。
            try? FileManager.default.removeItem(atPath: generationPath)
            try? FileManager.default.removeItem(atPath: ownedCorePidPath)
            guardGeneration = ""
            return
        }
        let services = snapArray.compactMap { $0["service"] as? String }
        let protoCount = Proto.allCases.count
        var states = [State](repeating: State(), count: services.count * protoCount)
        if !services.isEmpty {
            runParallel(services.count * protoCount) { k in
                states[k] = self.getProxyUnlocked(Proto.allCases[k % protoCount], services[k / protoCount])
            }
        }
        let anyOwn = states.contains { isOwnAnyPort($0, ports) }
        if !anyOwn {
            try? FileManager.default.removeItem(atPath: snapshotPath)
            try? FileManager.default.removeItem(atPath: ownPortsPath)
            try? FileManager.default.removeItem(atPath: generationPath)
            try? FileManager.default.removeItem(atPath: ownedCorePidPath)
            guardGeneration = ""
            guardPorts.removeAll()
            guardLoaded = true
            return
        }
        let ok = restoreLocked(currentPort: port, extraPorts: extraPorts)
        AppLog.log("reconcileStaleOnLaunch: stale own proxy restored=\(ok)")
    }

    static func dictHasOwnProxy(_ raw: [String: Any], port: Int) -> Bool {
        let loopbacks: Set<String> = ["127.0.0.1", "localhost", "::1", "[::1]"]
        func own(_ enableKey: String, _ hostKey: String, _ portKey: String) -> Bool {
            let en = (raw[enableKey] as? NSNumber)?.intValue ?? 0
            guard en == 1 else { return false }
            let host = String(describing: raw[hostKey] ?? "").trimmingCharacters(in: .whitespaces).lowercased()
            let prt = (raw[portKey] as? NSNumber)?.intValue ?? 0
            return loopbacks.contains(host) && prt == port
        }
        return own("HTTPEnable", "HTTPProxy", "HTTPPort")
            || own("HTTPSEnable", "HTTPSProxy", "HTTPSPort")
            || own("SOCKSEnable", "SOCKSProxy", "SOCKSPort")
    }

    /// 进程内读取系统当前全局生效代理：替代旧版每次 20+ 个 networksetup/route 子进程轮询，零进程创建、微秒级完成
    private func scGlobalProxyOwnActive(_ port: Int) -> Bool {
        guard let store = SCDynamicStoreCreate(nil, "iMrocket.SysProxyCheck" as CFString, nil, nil) else { return false }
        guard let raw = SCDynamicStoreCopyValue(store, "State:/Network/Global/Proxies" as CFString) as? [String: Any] else { return false }
        return Self.dictHasOwnProxy(raw, port: port)
    }

    func ownProxyActive(_ port: Int) -> Bool {
        if ProcessInfo.processInfo.environment["IMROCKET_NETWORKSETUP"] == nil {
            return scGlobalProxyOwnActive(port)
        }
        lock.lock()
        defer { lock.unlock() }
        for svc in serviceList() {
            for p in Proto.allCases {
                if isOwn(getProxy(p, svc), port) { return true }
            }
        }
        return false
    }

    /// 任一已知本应用端口（如 mixed 7897 与增强端口 7898）是否仍在系统代理上生效
    func ownProxyActiveAny<S: Sequence>(_ ports: S) -> Bool where S.Element == Int {
        for p in Set(ports) where p > 0 {
            if ownProxyActive(p) { return true }
        }
        return false
    }

    func ownProxyOnActiveService(_ port: Int) -> Bool {
        // SCDynamicStore 的全局代理键即为当前主用网络服务的生效配置，直接复用
        if ProcessInfo.processInfo.environment["IMROCKET_NETWORKSETUP"] == nil {
            return scGlobalProxyOwnActive(port)
        }
        lock.lock()
        defer { lock.unlock() }
        if let svc = activeServiceName() {
            for p in Proto.allCases {
                if isOwn(getProxy(p, svc), port) { return true }
            }
            return false
        }
        // 无法解析主用服务时退回全服务扫描（持有 lock 时不能重入 ownProxyActive）
        for svc in serviceList() {
            for p in Proto.allCases {
                if isOwn(getProxy(p, svc), port) { return true }
            }
        }
        return false
    }

    private func loadSnapshotMap() -> [String: [String: Any]] {
        var map: [String: [String: Any]] = [:]
        for item in JSONFile.readArray(snapshotPath) {
            if let s = item["service"] as? String { map[s] = item }
        }
        return map
    }

    private func saveSnapshot(_ items: [[String: Any]]) {
        _ = JSONFile.write(snapshotPath, items, permissions: 0o600)
    }
}
