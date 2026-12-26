import Foundation
import Darwin

/// 原生控制 Socket：HTTP over AF_UNIX，目录 0700 / socket 0600，表单 POST（与 MCP / CLI / imrocket:// 兼容）
final class UnixControlServer {
    typealias Handler = (String, String, [String: String]) -> (Int, [String: Any])

    private let path: String
    private var handler: Handler
    private var serverFD: Int32 = -1
    private var running = false
    private let acceptQueue = DispatchQueue(label: "imrocket.control.accept", qos: .userInitiated)
    private let connLock = NSLock()
    private var activeConnections = 0
    private let maxConnections = 256

    init(path: String, handler: @escaping Handler) {
        self.path = path
        self.handler = handler
    }

    /// 冷启动优化：允许在进程入口提前启动监听后，由 Engine bootstrap 绑定完整业务处理器
    func setHandler(_ h: @escaping Handler) {
        connLock.lock(); handler = h; connLock.unlock()
    }

    func start() -> Bool {
        if running { return true }
        let dir = (path as NSString).deletingLastPathComponent
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        unlink(path)
        let fd = socket(AF_UNIX, Int32(SOCK_STREAM), 0)
        if fd < 0 { return false }
        var one: Int32 = 1
        _ = withUnsafePointer(to: &one) { setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, $0, socklen_t(MemoryLayout<Int32>.size)) }
        _ = withUnsafePointer(to: &one) { setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, $0, socklen_t(MemoryLayout<Int32>.size)) }

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let maxLen = MemoryLayout.size(ofValue: addr.sun_path) - 1
        guard path.utf8.count <= maxLen else { close(fd); return false }
        withUnsafeMutablePointer(to: &addr.sun_path) { dst in
            _ = dst.withMemoryRebound(to: CChar.self, capacity: maxLen + 1) { p in
                strncpy(p, path, maxLen)
            }
        }
        let bound = withUnsafePointer(to: &addr) { ptr -> Int32 in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                bind(fd, sa, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        if bound != 0 {
            AppLog.log("control server bind failed errno=\(errno)")
            close(fd)
            return false
        }
        chmod(path, 0o600)
        // 并发压测优化：32 的 listen backlog 在瞬时并发连接时容易溢出丢连接，提升至 256 减少突发握手丢弃
        if listen(fd, 256) != 0 {
            close(fd)
            return false
        }
        serverFD = fd
        running = true
        acceptQueue.async { [weak self] in
            self?.acceptLoop(fd)
        }
        AppLog.log("control socket ready at \(path)")
        return true
    }

    func stop() {
        running = false
        if serverFD >= 0 {
            close(serverFD)
            serverFD = -1
        }
        unlink(path)
    }

    private func acceptLoop(_ fd: Int32) {
        while running {
            var caddr = sockaddr()
            var clen = socklen_t(MemoryLayout<sockaddr>.size)
            let cfd = accept(fd, &caddr, &clen)
            if cfd < 0 {
                if !running || fd != serverFD { break }
                Thread.sleep(forTimeInterval: 0.05)
                continue
            }
            // 长耗时操作（TUN 切换/配置重建/内核重启）最长可达 120s+，读写超时放宽至 230s 与客户端 220s 超时匹配
            var tv = timeval(tv_sec: 230, tv_usec: 0)
            withUnsafePointer(to: &tv) { ptr in
                setsockopt(cfd, SOL_SOCKET, SO_RCVTIMEO, ptr, socklen_t(MemoryLayout<timeval>.size))
                setsockopt(cfd, SOL_SOCKET, SO_SNDTIMEO, ptr, socklen_t(MemoryLayout<timeval>.size))
            }
            var noSigPipe: Int32 = 1
            _ = withUnsafePointer(to: &noSigPipe) { ptr in
                setsockopt(cfd, SOL_SOCKET, SO_NOSIGPIPE, ptr, socklen_t(MemoryLayout<Int32>.size))
            }
            // 每连接独立线程：慢 handler 阻塞时不会占满 libdispatch 线程池，/ping 快路径始终即时响应
            connLock.lock()
            if activeConnections >= maxConnections {
                connLock.unlock()
                sendResponse(cfd, 503, ["ok": false, "error": "busy"])
                close(cfd)
                continue
            }
            activeConnections += 1
            connLock.unlock()
            Thread.detachNewThread { [weak self] in
                if let self {
                    self.handleClient(cfd)
                    self.connLock.lock()
                    self.activeConnections -= 1
                    self.connLock.unlock()
                } else {
                    close(cfd)
                }
            }
        }
    }

    private func handleClient(_ fd: Int32) {
        defer { close(fd) }
        var buf = [UInt8]()
        var tmp = [UInt8](repeating: 0, count: 4096)
        var headerEnd = -1
        while headerEnd < 0 {
            let n = recv(fd, &tmp, tmp.count, 0)
            if n <= 0 { return }
            buf.append(contentsOf: tmp[0..<n])
            if buf.count > 32768 {
                sendResponse(fd, 431, ["ok": false, "error": "headers too large"])
                return
            }
            if let idx = findHeaderEnd(buf) { headerEnd = idx }
        }
        let headerData = Data(buf[0..<headerEnd])
        guard let headerStr = String(data: headerData, encoding: .utf8) else {
            sendResponse(fd, 400, ["ok": false, "error": "bad headers"])
            return
        }
        let lines = headerStr.components(separatedBy: "\r\n")
        let parts = lines.first?.components(separatedBy: " ") ?? []
        guard parts.count >= 2 else {
            sendResponse(fd, 400, ["ok": false, "error": "bad request line"])
            return
        }
        let method = parts[0].uppercased()
        let target = parts[1]
        var contentLength = 0
        for l in lines.dropFirst() {
            let kv = l.split(separator: ":", maxSplits: 1)
            if kv.count == 2, kv[0].trimmingCharacters(in: .whitespaces).lowercased() == "content-length" {
                contentLength = Int(kv[1].trimmingCharacters(in: .whitespaces)) ?? 0
            }
        }
        if contentLength > 65536 {
            sendResponse(fd, 413, ["ok": false, "error": "payload too large"])
            return
        }
        var bodyBytes = Array(buf[(headerEnd + 4)..<buf.count])
        while bodyBytes.count < contentLength {
            let n = recv(fd, &tmp, min(tmp.count, contentLength - bodyBytes.count), 0)
            if n <= 0 { break }
            bodyBytes.append(contentsOf: tmp[0..<n])
        }
        if bodyBytes.count > contentLength { bodyBytes = Array(bodyBytes.prefix(contentLength)) }

        let pathPart: String
        let queryStr: String?
        if let qi = target.firstIndex(of: "?") {
            pathPart = String(target[..<qi])
            queryStr = String(target[target.index(after: qi)...])
        } else {
            pathPart = target
            queryStr = nil
        }
        var params: [String: String] = [:]
        if let q = queryStr { parseForm(q).forEach { params[$0.key] = $0.value } }
        if !bodyBytes.isEmpty, let bs = String(bytes: bodyBytes, encoding: .utf8) {
            parseForm(bs).forEach { params[$0.key] = $0.value }
        }
        let pathDecoded = (pathPart.removingPercentEncoding ?? pathPart)
        connLock.lock(); let h = handler; connLock.unlock()
        let (code, json) = h(method, pathDecoded, params)
        sendResponse(fd, code, json)
    }

    private func findHeaderEnd(_ b: [UInt8]) -> Int? {
        if b.count < 4 { return nil }
        for i in 0..<(b.count - 3) {
            if b[i] == 13 && b[i + 1] == 10 && b[i + 2] == 13 && b[i + 3] == 10 { return i }
        }
        return nil
    }

    private func parseForm(_ s: String) -> [String: String] {
        var out: [String: String] = [:]
        for pair in s.components(separatedBy: "&") where !pair.isEmpty {
            let kv = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            let kRaw = String(kv[0]).replacingOccurrences(of: "+", with: " ")
            let k = kRaw.removingPercentEncoding ?? kRaw
            let vRaw = kv.count > 1 ? String(kv[1]).replacingOccurrences(of: "+", with: " ") : ""
            let v = vRaw.removingPercentEncoding ?? vRaw
            if !k.isEmpty { out[k] = v }
        }
        return out
    }

    private func sendResponse(_ fd: Int32, _ code: Int, _ obj: [String: Any]) {
        let payload: Data
        if JSONSerialization.isValidJSONObject(obj), let d = try? JSONSerialization.data(withJSONObject: obj, options: []) {
            payload = d
        } else {
            payload = Data("{\"ok\":false,\"error\":\"serialize\"}".utf8)
        }
        let reason: String
        switch code {
        case 200: reason = "OK"
        case 400: reason = "Bad Request"
        case 404: reason = "Not Found"
        case 413: reason = "Payload Too Large"
        case 500: reason = "Internal Server Error"
        case 503: reason = "Service Unavailable"
        default: reason = "Status"
        }
        let head = "HTTP/1.1 \(code) \(reason)\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: \(payload.count)\r\nConnection: close\r\n\r\n"
        var headData = Data(head.utf8)
        headData.append(payload)
        headData.withUnsafeBytes { raw in
            var offset = 0
            while offset < raw.count {
                let n = Darwin.send(fd, raw.baseAddress!.advanced(by: offset), raw.count - offset, Int32(MSG_NOSIGNAL))
                if n < 0 && errno == EINTR { continue }
                if n <= 0 { break }
                offset += Int(n)
            }
        }
    }
}

/// 冷启动极速控制面：在 NSApplication/SwiftUI 初始化之前拉起 Unix Control Socket，
/// 让 /ping /status 在进程 exec 后几十毫秒内即可响应；Engine bootstrap 时接管已有监听。
final class EarlyControlBox: @unchecked Sendable {
    private let lock = NSLock()
    private var server: UnixControlServer?
    private let gate = NSCondition()
    private var realHandler: UnixControlServer.Handler?

    func startEarly() {
        lock.lock()
        guard server == nil else { lock.unlock(); return }
        // 已有实例在跑时不要 unlink 别人的 socket：先试探能否连接，连得上则交给后续单实例锁退出流程
        let path = EnvPaths.socketPath
        let fd = socket(AF_UNIX, Int32(SOCK_STREAM), 0)
        if fd >= 0 {
            var addr = sockaddr_un()
            addr.sun_family = sa_family_t(AF_UNIX)
            let maxLen = MemoryLayout.size(ofValue: addr.sun_path) - 1
            if path.utf8.count <= maxLen {
                withUnsafeMutablePointer(to: &addr.sun_path) { dst in
                    _ = dst.withMemoryRebound(to: CChar.self, capacity: maxLen + 1) { p in strncpy(p, path, maxLen) }
                }
                let connected = withUnsafePointer(to: &addr) { ptr -> Bool in
                    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                        connect(fd, sa, socklen_t(MemoryLayout<sockaddr_un>.size)) == 0
                    }
                }
                close(fd)
                if connected { lock.unlock(); return }
            } else {
                close(fd)
            }
        }
        let s = UnixControlServer(path: path) { [weak self] method, p, params -> (Int, [String: Any]) in
            guard let self = self else { return (503, ["ok": false, "error": "gone"]) }
            let head = p.trimmingCharacters(in: CharacterSet(charactersIn: "/")).components(separatedBy: "/").first ?? ""
            if method == "GET" && head == "ping" {
                self.gate.lock()
                let ready = self.realHandler != nil
                self.gate.unlock()
                if !ready { return (200, ["ok": true, "service": "imrocket", "pid": Int(getpid())]) }
            }
            // 引擎接管前到达的非 ping 请求挂起等待就绪后转交，绝不丢命令
            self.gate.lock()
            if self.realHandler == nil {
                _ = self.gate.wait(until: Date(timeIntervalSinceNow: 20))
            }
            let h = self.realHandler
            self.gate.unlock()
            if let h = h { return h(method, p, params) }
            return (503, ["ok": false, "error": "starting timeout"])
        }
        if s.start() { server = s } else { _ = s }
        lock.unlock()
    }

    func takeServer() -> UnixControlServer? {
        gate.lock()
        gate.unlock()
        lock.lock(); defer { lock.unlock() }
        let s = server
        server = nil
        return s
    }

    func bindRealHandler(_ h: @escaping UnixControlServer.Handler) {
        gate.lock()
        realHandler = h
        gate.broadcast()
        gate.unlock()
    }
}

enum EarlyControlState {
    static let shared = EarlyControlBox()
}
