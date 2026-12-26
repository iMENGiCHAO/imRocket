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

// MARK: - 轻量日志（限制文件体积，避免长期运行日志膨胀）

enum AppLog {
    static let lock = NSLock()
    static var path: String { EnvPaths.userData + "/native.log" }
    static func log(_ message: String) {
        lock.lock()
        defer { lock.unlock() }
        let fm = FileManager.default
        try? fm.createDirectory(atPath: EnvPaths.userData, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        if let attrs = try? fm.attributesOfItem(atPath: path), let size = attrs[.size] as? Int, size > 512 * 1024 {
            let backup = path + ".1"
            try? fm.removeItem(atPath: backup)
            try? fm.moveItem(atPath: path, toPath: backup)
        }
        let line = ISO8601DateFormatter().string(from: Date()) + " " + message + "\n"
        if let data = line.data(using: .utf8) {
            if !fm.fileExists(atPath: path) {
                fm.createFile(atPath: path, contents: data, attributes: [.posixPermissions: 0o600])
            } else if let fh = FileHandle(forWritingAtPath: path) {
                defer { try? fh.close() }
                do { try fh.seekToEnd(); try fh.write(contentsOf: data) } catch { }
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
        // 确保子进程已退出后读结果，避免截断
        while p.isRunning { Thread.sleep(forTimeInterval: 0.02) }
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

    @discardableResult
    static func appendSample(path: String, sample raw: [String: Any], nowMs: Int64, maxSamples: Int = maxSamples, retentionMs: Int64 = retentionMs) -> Bool {
        guard let sample = sanitizeSample(raw) else {
            let state = sanitizeState(JSONFile.readDict(path), nowMs: nowMs)
            return JSONFile.write(path, ["version": 1, "startedAt": state.startedAt, "samples": state.samples], permissions: 0o600)
        }
        let disk = JSONFile.readDict(path)
        var state = sanitizeState(disk, nowMs: nowMs)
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
        state = (startedAt, kept)
        return JSONFile.write(path, ["version": 1, "startedAt": state.0, "samples": state.1], permissions: 0o600)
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
    static var controllerPort: Int {
        let s = loadSettings()
        let p = (s["controllerPort"] as? Int) ?? ((s["controllerPort"] as? NSNumber)?.intValue ?? 0)
        return p >= 1024 && p <= 65535 ? p : 9090
    }

    static func loadSettings() -> [String: Any] {
        JSONFile.readDict(EnvPaths.userData + "/settings.json")
    }

    static func mixedPort() -> Int {
        let s = loadSettings()
        let p = (s["mixedPort"] as? Int) ?? ((s["mixedPort"] as? NSNumber)?.intValue ?? 0)
        return p >= 1024 && p <= 65535 ? p : 7897
    }

    static func secret() -> String {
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
        let session = cachedSession(viaProxy: viaProxy, proxyPort: proxyPort)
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
        let task = session.dataTask(with: req) { data, resp, _ in
            box.status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            box.data = data ?? Data()
            sem.signal()
        }
        task.resume()
        let waited = sem.wait(timeout: .now() + timeout + 1.5)
        if waited == .timedOut {
            task.cancel()
            session.invalidateAndCancel()
            resetCachedSession(session, viaProxy: viaProxy)
            return (0, Data())
        }
        return (box.status, box.data)
    }

    private static func resetCachedSession(_ session: URLSession, viaProxy: Bool) {
        sLock.lock(); defer { sLock.unlock() }
        if viaProxy { if sProxySession === session { sProxySession = nil } }
        else if sDirectSession === session { sDirectSession = nil }
    }

    private static var sDirectSession: URLSession?
    private static var sProxySession: URLSession?
    private static var sProxySessionPort: Int = 0
    private static let sLock = NSLock()

    static func cachedSession(viaProxy: Bool, proxyPort: Int) -> URLSession {
        sLock.lock(); defer { sLock.unlock() }
        if viaProxy {
            let p = proxyPort > 0 ? proxyPort : mixedPort()
            if let s = sProxySession, sProxySessionPort == p { return s }
            sProxySession?.invalidateAndCancel()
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

    private func ns(_ args: [String]) -> String {
        let r = Shell.run(EnvPaths.networksetup, args, timeout: 15)
        return r.stdout
    }

    func serviceList() -> [String] {
        lock.lock()
        defer { lock.unlock() }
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
            if t.hasPrefix("("), let closeIdx = t.firstIndex(of: ")") {
                currentService = String(t[t.index(after: closeIdx)..<t.endIndex]).trimmingCharacters(in: .whitespaces)
            } else if t.contains("Device:") {
                if let r1 = t.range(of: "Device:") {
                    let rest = String(t[r1.upperBound...]).trimmingCharacters(in: .whitespaces)
                    let dev = rest.components(separatedBy: CharacterSet(charactersIn: "), \t")).first ?? ""
                    if !dev.isEmpty && !currentService.isEmpty {
                        serviceByDevice[dev] = currentService
                    }
                }
            }
        }
        if !iface.isEmpty, let svc = serviceByDevice[iface] { return svc }
        return serviceList().first
    }

    func getProxy(_ proto: Proto, _ service: String) -> State {
        lock.lock()
        defer { lock.unlock() }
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

    func isOwn(_ st: State, _ port: Int) -> Bool {
        guard st.enabled else { return false }
        let s = st.server.lowercased()
        return (s == "127.0.0.1" || s == "localhost") && st.port == port
    }

    private func isLoopback(_ st: State) -> Bool {
        guard st.enabled else { return false }
        let s = st.server.lowercased()
        return s == "127.0.0.1" || s == "localhost"
    }

    private func stateDict(_ st: State) -> [String: Any] {
        var server = st.server
        var port = st.port
        // 非启用态残留的 loopback 地址归一化为空，避免还原时隐式拉起回环地址
        let isLoop = server.lowercased() == "127.0.0.1" || server.lowercased() == "localhost"
        if isLoop && !st.enabled {
            // 若当前是启用态的本应用代理，快照只在 apply 前合并已有快照时才会写入这里，此处仅兜底清回环
            server = ""
            port = 0
        }
        return ["enabled": st.enabled, "server": server, "port": port]
    }

    @discardableResult
    func apply(port: Int) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        let services = serviceList()
        if services.isEmpty { return false }
        let existing = loadSnapshotMap()
        var snap: [[String: Any]] = []
        for svc in services {
            var item: [String: Any] = ["service": svc]
            for p in Proto.allCases {
                let cur = getProxy(p, svc)
                if isOwn(cur, port) || (existing[svc] != nil && isLoopback(cur)) {
                    if let prev = existing[svc], let ps = prev[p.dictKey] as? [String: Any] {
                        item[p.dictKey] = ps
                    } else {
                        item[p.dictKey] = ["enabled": false, "server": "", "port": 0]
                    }
                } else {
                    item[p.dictKey] = stateDict(cur)
                }
            }
            snap.append(item)
        }
        saveSnapshot(snap)
        for svc in services {
            for p in Proto.allCases {
                _ = ns([p.setCmd, svc, "127.0.0.1", String(port)])
                _ = ns([p.stateCmd, svc, "on"])
            }
        }
        return ownProxyActive(port)
    }

    @discardableResult
    func restore(currentPort: Int) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        let services = serviceList()
        let existing = loadSnapshotMap()
        let hasSnap = !existing.isEmpty
        if !hasSnap && !ownProxyActive(currentPort) { return true }
        for svc in services {
            for p in Proto.allCases {
                let cur = getProxy(p, svc)
                // 外部程序后来开启的非本机代理，绝不覆盖
                if cur.enabled && !isOwn(cur, currentPort) { continue }
                let entry = (existing[svc]?[p.dictKey] as? [String: Any]) ?? [:]
                let eEnabled = (entry["enabled"] as? Bool) ?? false
                let eServerRaw = (entry["server"] as? String) ?? ""
                let ePort = (entry["port"] as? Int) ?? ((entry["port"] as? NSNumber)?.intValue ?? 0)
                let isLoop = eServerRaw.lowercased() == "127.0.0.1" || eServerRaw.lowercased() == "localhost"
                let cleanServer = (isLoop || eServerRaw.isEmpty || ePort <= 0) ? "" : eServerRaw
                let cleanPort = cleanServer.isEmpty ? "0" : String(ePort)
                _ = ns([p.stateCmd, svc, "off"])
                if eEnabled && !cleanServer.isEmpty && cleanPort != "0" {
                    _ = ns([p.setCmd, svc, cleanServer, cleanPort])
                    _ = ns([p.stateCmd, svc, "on"])
                }
            }
        }
        try? FileManager.default.removeItem(atPath: snapshotPath)
        return !ownProxyActive(currentPort)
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

    func ownProxyOnActiveService(_ port: Int) -> Bool {
        // SCDynamicStore 的全局代理键即为当前主用网络服务的生效配置，直接复用
        if ProcessInfo.processInfo.environment["IMROCKET_NETWORKSETUP"] == nil {
            return scGlobalProxyOwnActive(port)
        }
        lock.lock()
        defer { lock.unlock() }
        guard let svc = activeServiceName() else { return ownProxyActive(port) }
        for p in Proto.allCases {
            if isOwn(getProxy(p, svc), port) { return true }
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
