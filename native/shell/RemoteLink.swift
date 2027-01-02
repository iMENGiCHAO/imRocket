import Foundation
import Network
import Security
import CryptoKit
import Darwin

/// iMrocket Link 原生局域网 HTTPS 伴侣服务（零 Electron 常驻，Studio 关闭时照常可用）。
///
/// 安全边界：
///  - 每个请求校验远端来源 IP：仅放行私有网段（10/8、172.16/12、192.168/16）与回环（127/8、::1）
///  - TLS >= 1.2，复用 userData/remote-link-cert.pem / key.pem（与 v1.4.2 证书一致，已配对 iPhone 无需重配）
///  - 指纹为证书 DER 的 SHA-256（与 iOS SecCertificateCopyData + CryptoKit 完全一致）
///  - 所有 /api/* 要求 Bearer Token 或 X-IMrocket-Token（SHA-256 后常量时间比较），请求体上限 64KB
///  - 路由直接转发给原生 Engine.dispatchControl，协议与 Unix Socket / CLI / MCP 一致
final class RemoteLinkManager {
    static let shared = RemoteLinkManager()

    var handler: ((String, String, [String: String]) -> (Int, [String: Any]))?

    private let lock = NSLock()
    private let queue = DispatchQueue(label: "imrocket.remotelink", qos: .utility)
    private var listeners: [NWListener] = []
    private var appliedSignature = ""
    private var runningFlag = false
    private var portNumber = 47821
    private var tokenValue = ""
    private var fingerprintValue = ""
    private var certificatePemValue = ""
    private var urlsValue: [String] = []
    private var lastErrorValue = ""
    private var identityCache: SecIdentity?
    private var identityCertPath = ""
    private var lastServerStartAt: Date = .distantPast

    private init() {}

    // MARK: - 纯函数（单测可直接覆盖）

    /// 私有 IPv4 / 回环 IPv4 / ::1 判定
    static func isAllowedPrivateIP(_ raw: String) -> Bool {
        var ip = raw.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        if ip.hasPrefix("[") && ip.hasSuffix("]") { ip = String(ip.dropFirst().dropLast()) }
        if ip == "::1" || ip == "localhost" { return true }
        let parts = ip.split(separator: ".").compactMap { Int($0) }
        guard parts.count == 4, parts.allSatisfy({ $0 >= 0 && $0 <= 255 }),
              ip.split(separator: ".").count == 4,
              !ip.split(separator: ".").contains(where: { $0.count > 1 && $0.hasPrefix("0") }) else { return false }
        if parts[0] == 127 || parts[0] == 10 { return true }
        if parts[0] == 172 && (16...31).contains(parts[1]) { return true }
        if parts[0] == 192 && parts[1] == 168 { return true }
        return false
    }

    static func listLanIPv4() -> [String] {
        var out: [String] = []
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return [] }
        defer { freeifaddrs(ifaddr) }
        var ptr: UnsafeMutablePointer<ifaddrs>? = first
        while let cur = ptr {
            let a = cur.pointee
            if a.ifa_flags & UInt32(IFF_LOOPBACK) == 0, a.ifa_flags & UInt32(IFF_UP) != 0,
               let sa = a.ifa_addr, sa.pointee.sa_family == UInt8(AF_INET) {
                var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                if getnameinfo(a.ifa_addr, socklen_t(a.ifa_addr.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
                    let s = String(cString: host)
                    let p = s.split(separator: ".").compactMap { Int($0) }
                    let priv = p.count == 4 && (p[0] == 10 || (p[0] == 172 && (16...31).contains(p[1])) || (p[0] == 192 && p[1] == 168))
                    if priv && !out.contains(s) { out.append(s) }
                }
            }
            ptr = a.ifa_next
        }
        return out.sorted()
    }

    /// 从 PEM 提取第一张证书的 DER 并算冒号分隔大写 SHA-256 指纹
    static func fingerprintFromPEM(_ pem: String) -> String? {
        guard let begin = pem.range(of: "-----BEGIN CERTIFICATE-----"),
              let end = pem.range(of: "-----END CERTIFICATE-----"),
              begin.upperBound <= end.lowerBound else { return nil }
        let body = String(pem[begin.upperBound..<end.lowerBound])
            .components(separatedBy: .whitespacesAndNewlines).joined()
        guard let der = Data(base64Encoded: body), !der.isEmpty else { return nil }
        let digest = SHA256.hash(data: der)
        return digest.map { String(format: "%02X", $0) }.joined(separator: ":")
    }

    /// 从 PEM 提取证书 DER 并编码为无填充 base64url（供移动端 HarmonyOS 作为 caData 固定信任锚）
    static func certificateBase64URLFromPEM(_ pem: String) -> String? {
        guard let begin = pem.range(of: "-----BEGIN CERTIFICATE-----"),
              let end = pem.range(of: "-----END CERTIFICATE-----"),
              begin.upperBound <= end.lowerBound else { return nil }
        let body = String(pem[begin.upperBound..<end.lowerBound])
            .components(separatedBy: .whitespacesAndNewlines).joined()
        guard let der = Data(base64Encoded: body), !der.isEmpty else { return nil }
        return der.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    static func constantTimeEquals(_ a: String, _ b: String) -> Bool {
        guard !a.isEmpty, !b.isEmpty else { return false }
        let ha = Array(SHA256.hash(data: Data(a.utf8)))
        let hb = Array(SHA256.hash(data: Data(b.utf8)))
        var diff: UInt8 = 0
        for i in 0..<ha.count { diff |= ha[i] ^ hb[i] }
        return diff == 0
    }

    static func decodeComponent(_ s: String) -> String {
        s.replacingOccurrences(of: "+", with: " ").removingPercentEncoding ?? s
    }

    static func parseParams(query: String?, body: Data?) -> [String: String] {
        var out: [String: String] = [:]
        func feed(_ raw: String) {
            for pair in raw.split(separator: "&") where !pair.isEmpty {
                let kv = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
                let k = decodeComponent(String(kv[0]))
                let v = kv.count > 1 ? decodeComponent(String(kv[1])) : ""
                if !k.isEmpty { out[k] = v }
            }
        }
        if let q = query, !q.isEmpty { feed(q) }
        if let b = body, !b.isEmpty, b.count <= 65536, let s = String(data: b, encoding: .utf8) { feed(s) }
        return out
    }

    private static func randomToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 24)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private static func queryEncode(_ s: String) -> String {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? s
    }

    // MARK: - 状态查询

    func info() -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        let port = portNumber
        let token = tokenValue
        let fp = fingerprintValue
        let certB64 = certificatePemValue.isEmpty ? "" : (Self.certificateBase64URLFromPEM(certificatePemValue) ?? "")
        let urls = urlsValue
        let running = runningFlag
        var d: [String: Any] = [
            "ok": running || !token.isEmpty,
            "running": running,
            "port": port,
            "token": token,
            "fingerprint": fp,
            "urls": urls,
            "pairUrl": "",
            "qrSvg": ""
        ]
        if !token.isEmpty {
            let host = urls.first.flatMap { u -> String? in
                guard let r = u.range(of: "https://"), let r2 = u.range(of: ":", range: r.upperBound..<u.endIndex) else { return nil }
                return String(u[r.upperBound..<r2.lowerBound])
            } ?? "127.0.0.1"
            var pairUrl = "imrocketlink://pair?host=\(Self.queryEncode(host))&port=\(port)&token=\(Self.queryEncode(token))&fp=\(Self.queryEncode(fp))"
            if !certB64.isEmpty { pairUrl += "&cert=\(Self.queryEncode(certB64))" }
            d["pairUrl"] = pairUrl
        }
        if !lastErrorValue.isEmpty { d["message"] = lastErrorValue }
        return d
    }

    // MARK: - 生命周期同步（幂等：签名不变零动作）

    func syncFromSettings(_ settings: [String: Any]) {
        queue.async { [weak self] in self?.applySync(settings) }
    }

    func syncNow(_ settings: [String: Any]) {
        queue.sync { [weak self] in self?.applySync(settings) }
    }

    private func applySync(_ settings: [String: Any]) {
        var cfg = (settings["remoteLink"] as? [String: Any]) ?? [:]
        let enabled = ((cfg["enabled"] as? Bool) ?? ((cfg["enabled"] as? Int) == 1))
        var port = (cfg["port"] as? Int) ?? Int(String(describing: cfg["port"] ?? "47821")) ?? 47821
        if !(1024...65535).contains(port) { port = 47821 }
        var token = (cfg["token"] as? String) ?? ""
        if enabled && token.isEmpty {
            token = Self.randomToken()
            cfg["enabled"] = true
            cfg["port"] = port
            cfg["token"] = token
            let path = EnvPaths.userData + "/settings.json"
            var s = JSONFile.readDict(path)
            s["remoteLink"] = cfg
            _ = JSONFile.write(path, s, permissions: 0o600)
        }
        let sig = enabled ? "\(port)|\(token)" : "off"
        lock.lock()
        // 签名一致时：已运行或仍在启动窗口内不重建（避免 runningFlag 未置 true 时每轮守护反复 cancel 重建造成 EADDRINUSE）；
        // 若监听失败则冷却 20 秒再重试。
        if sig == appliedSignature {
            if !enabled {
                lock.unlock(); return
            }
            let sinceStart = Date().timeIntervalSince(lastServerStartAt)
            let startingOrRunning = runningFlag || sinceStart < 15
            let failedCoolingDown = !lastErrorValue.isEmpty && sinceStart < 20
            if startingOrRunning || failedCoolingDown {
                lock.unlock(); return
            }
        }
        lock.unlock()
        stopListenersOnly()
        lock.lock()
        appliedSignature = sig
        lastServerStartAt = Date()
        lock.unlock()
        if enabled { startServer(port: port, token: token) }
    }

    func stop() {
        stopListenersOnly()
        lock.lock()
        appliedSignature = ""
        runningFlag = false
        lock.unlock()
    }

    private func stopListenersOnly() {
        lock.lock()
        let ls = listeners
        listeners = []
        runningFlag = false
        lock.unlock()
        for l in ls { l.cancel() }
    }

    // MARK: - 证书与 SecIdentity

    private func ensureIdentity() -> (SecIdentity?, String) {
        let dir = EnvPaths.userData
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let certPath = dir + "/remote-link-cert.pem"
        let keyPath = dir + "/remote-link-key.pem"
        let fpPath = dir + "/remote-link-fp.txt"
        let fm = FileManager.default

        var pem = (try? String(contentsOfFile: certPath, encoding: .utf8)) ?? ""
        var fp = pem.isEmpty ? nil : Self.fingerprintFromPEM(pem)
        let keyPem = (try? String(contentsOfFile: keyPath, encoding: .utf8)) ?? ""

        if pem.isEmpty || fp == nil || !keyPem.contains("PRIVATE KEY") {
            // 首次生成：包含当前私有 IPv4 SAN，避免 iOS SecTrust 主机名/IP SAN 校验失败
            let ips = Self.listLanIPv4() + ["127.0.0.1"]
            let san = ["DNS:localhost"] + ips.map { "IP:" + $0 }
            let tmpC = dir + "/.remote-link-cert-\(UUID().uuidString).pem"
            let tmpK = dir + "/.remote-link-key-\(UUID().uuidString).pem"
            defer { try? fm.removeItem(atPath: tmpC); try? fm.removeItem(atPath: tmpK) }
            let r = Shell.run("/usr/bin/openssl", [
                "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                "-keyout", tmpK, "-out", tmpC, "-days", "3650",
                "-subj", "/CN=iMrocket Remote Link/O=iMrocket",
                "-addext", "subjectAltName=" + san.joined(separator: ",")
            ], timeout: 25)
            guard r.status == 0, fm.fileExists(atPath: tmpC), fm.fileExists(atPath: tmpK) else {
                return (nil, "生成自签名证书失败：\(r.stderr.suffix(200))")
            }
            do {
                let newPem = try String(contentsOfFile: tmpC, encoding: .utf8)
                let newKey = try String(contentsOfFile: tmpK, encoding: .utf8)
                try newPem.write(toFile: certPath, atomically: true, encoding: .utf8)
                try newKey.write(toFile: keyPath, atomically: true, encoding: .utf8)
                chmod(keyPath, 0o600)
                pem = newPem
                fp = Self.fingerprintFromPEM(newPem)
            } catch {
                return (nil, "写入自签名证书失败：\(error.localizedDescription)")
            }
        }

        guard let finalFp = fp else { return (nil, "解析证书指纹失败") }
        try? finalFp.write(toFile: fpPath, atomically: true, encoding: .utf8)
        chmod(certPath, 0o644)
        chmod(keyPath, 0o600)

        lock.lock()
        let cached = identityCache
        let cachedPath = identityCertPath
        lock.unlock()
        if let c = cached, cachedPath == certPath {
            return (c, finalFp)
        }

        // 非持久内存密钥：私钥绝不写入系统/登录钥匙串，不触发 securityd 代码签名 ACL 检查或 SecurityAgent 授权弹窗。
        // （ad-hoc 签名进程无法满足 legacy keychain 的代码要求检查 -67062，钥匙串导入路径会弹窗死等并拖垮全进程。）
        let (optIdentity, msg) = Self.makeNonPersistentIdentity(certPath: certPath, keyPath: keyPath)
        guard let identity = optIdentity else {
            return (nil, msg.isEmpty ? "TLS 身份初始化失败" : msg)
        }
        lock.lock()
        identityCache = identity
        identityCertPath = certPath
        lock.unlock()
        return (identity, finalFp)
    }

    /// 由 PEM 证书与私钥文件构造纯内存 SecIdentity（不碰钥匙串存储项，不写 p12 或密码文件）。
    static func makeNonPersistentIdentity(certPath: String, keyPath: String) -> (SecIdentity?, String) {
        let fm = FileManager.default
        let dir = (keyPath as NSString).deletingLastPathComponent
        let tmpDer = dir + "/.remote-link-key-\(UUID().uuidString).der"
        defer { try? fm.removeItem(atPath: tmpDer) }
        // openssl rsa 同时兼容 PKCS#1 与 PKCS#8 PEM 私钥，统一输出 PKCS#1 DER（SecKeyCreateWithData RSA 标准输入）
        let r = Shell.run("/usr/bin/openssl", ["rsa", "-in", keyPath, "-outform", "DER", "-out", tmpDer, "-passin", "pass:"], timeout: 20)
        guard r.status == 0, let keyDer = try? Data(contentsOf: URL(fileURLWithPath: tmpDer)), !keyDer.isEmpty else {
            return (nil, "解析 RSA 私钥失败：\(r.stderr.suffix(120))")
        }
        guard let pemStr = try? String(contentsOfFile: certPath, encoding: .utf8),
              let pemLines = Optional(pemStr.replacingOccurrences(of: "-----BEGIN CERTIFICATE-----", with: "").replacingOccurrences(of: "-----END CERTIFICATE-----", with: "").replacingOccurrences(of: "\n", with: "").replacingOccurrences(of: "\r", with: "")),
              let certDer = Data(base64Encoded: pemLines),
              let cert = SecCertificateCreateWithData(nil, certDer as CFData) else {
            return (nil, "解析证书失败")
        }
        let attrs: [CFString: Any] = [
            kSecAttrKeyType: kSecAttrKeyTypeRSA,
            kSecAttrKeyClass: kSecAttrKeyClassPrivate,
            kSecAttrIsPermanent: false
        ]
        var keyErr: Unmanaged<CFError>?
        guard let secKey = SecKeyCreateWithData(keyDer as CFData, attrs as CFDictionary, &keyErr) else {
            return (nil, "创建内存私钥失败")
        }
        // 旧 SDK（如 macOS 15.x SDK）的 Security.swiftinterface 未导出 SecIdentityCreate 给 Swift（符号本身自 macOS 10.12 起存在），
        // 用 dlsym 直接调 C 符号：编译期不依赖 Swift overlay 导出，运行时跨 SDK 一致且不硬链接新符号。
        typealias SecIdentityCreateCFn = @convention(c) (CFAllocator?, SecCertificate, SecKey) -> Unmanaged<AnyObject>?
        guard let sym = dlsym(dlopen(nil, RTLD_NOW), "SecIdentityCreate") else {
            return (nil, "系统缺少 SecIdentityCreate 符号")
        }
        let createFn = unsafeBitCast(sym, to: SecIdentityCreateCFn.self)
        guard let unmanaged = createFn(nil, cert, secKey) else {
            return (nil, "证书与私钥不匹配")
        }
        let obj = unmanaged.takeRetainedValue()
        guard CFGetTypeID(obj as CFTypeRef) == SecIdentityGetTypeID() else {
            return (nil, "身份对象类型异常")
        }
        let identity = obj as! SecIdentity
        return (identity, "")
    }

    // MARK: - HTTPS 服务

    private func startServer(port: Int, token: String) {
        let (identity, fp) = ensureIdentity()
        guard let identity = identity else {
            lock.lock()
            lastErrorValue = "TLS 身份初始化失败"
            lock.unlock()
            return
        }

        let tls = NWProtocolTLS.Options()
        if let sid = sec_identity_create(identity) {
            sec_protocol_options_set_local_identity(tls.securityProtocolOptions, sid)
        }
        sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv12)
        let tcp = NWProtocolTCP.Options()
        tcp.enableKeepalive = false
        let params = NWParameters(tls: tls, tcp: tcp)
        params.includePeerToPeer = false
        params.allowLocalEndpointReuse = true

        guard let nwPort = NWEndpoint.Port(rawValue: UInt16(port)),
              let listener = try? NWListener(using: params, on: nwPort) else {
            lock.lock()
            lastErrorValue = "无法监听端口 \(port)"
            lock.unlock()
            return
        }

        let certPem = (try? String(contentsOfFile: EnvPaths.userData + "/remote-link-cert.pem", encoding: .utf8)) ?? ""
        let lanIPs = Self.listLanIPv4()
        let urls = (lanIPs.isEmpty ? ["127.0.0.1"] : lanIPs).map { "https://\($0):\(port)" }
        lock.lock()
        listeners = [listener]
        portNumber = port
        tokenValue = token
        fingerprintValue = fp
        certificatePemValue = certPem
        urlsValue = urls
        lastErrorValue = ""
        lock.unlock()

        listener.stateUpdateHandler = { [weak self, weak listener] state in
            guard let self = self, let l = listener else { return }
            switch state {
            case .ready:
                let actual = Int(l.port?.rawValue ?? UInt16(port))
                self.lock.lock()
                self.portNumber = actual
                self.urlsValue = (Self.listLanIPv4().isEmpty ? ["127.0.0.1"] : Self.listLanIPv4()).map { "https://\($0):\(actual)" }
                self.runningFlag = true
                self.lastErrorValue = ""
                self.lock.unlock()
                AppLog.log("remoteLink HTTPS ready on port \(actual)")
            case .failed(let err):
                self.lock.lock()
                self.runningFlag = false
                self.lastErrorValue = String(describing: err)
                self.lock.unlock()
                AppLog.log("remoteLink listener failed: \(err)")
            case .cancelled:
                self.lock.lock(); self.runningFlag = false; self.lock.unlock()
            default:
                break
            }
        }

        listener.newConnectionHandler = { [weak self] conn in
            guard let self = self else { conn.cancel(); return }
            // 来源 IP 白名单（仅私有网段与回环，公网网段直接拒绝，不进入 TLS/HTTP）
            guard Self.remoteIsPrivate(conn) else { conn.cancel(); return }
            self.handleConnection(conn, token: token)
        }
        listener.start(queue: queue)
    }

    private static func remoteIsPrivate(_ conn: NWConnection) -> Bool {
        guard let ep = conn.currentPath?.remoteEndpoint, case .hostPort(let host, _) = ep else { return false }
        switch host {
        case .ipv4(let addr): return isAllowedPrivateIP(String(describing: addr))
        case .ipv6(let addr):
            let s = String(describing: addr).lowercased()
            if s == "::1" { return true }
            // IPv4-mapped IPv6（如 ::ffff:192.168.1.5）
            if let r = s.range(of: "::ffff:") {
                return isAllowedPrivateIP(String(s[r.upperBound...]))
            }
            return false
        default: return false
        }
    }

    private func handleConnection(_ conn: NWConnection, token: String) {
        let cq = DispatchQueue(label: "imrocket.remotelink.req", qos: .userInitiated)
        conn.start(queue: cq)
        var buf = Data()
        var finished = false
        let maxBody = 65536
        let maxHeader = 32768

        func finishJSON(_ status: Int, _ obj: [String: Any]) {
            if finished { return }
            finished = true
            let bodyData = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{\"ok\":false}".utf8)
            sendRaw(conn, status: status, body: bodyData)
        }

        func parseCompleteRequest() -> (String, String, [String: String], Data)? {
            guard let headerRange = buf.range(of: Data([13, 10, 13, 10])) else { return nil }
            let headerData = Data(buf[..<headerRange.lowerBound])
            guard let headerStr = String(data: headerData, encoding: .utf8) else { return nil }
            var lines = headerStr.components(separatedBy: "\r\n")
            let reqParts = (lines.first ?? "").split(separator: " ", omittingEmptySubsequences: true)
            if !lines.isEmpty { lines.removeFirst() }
            guard reqParts.count >= 2 else { return nil }
            var headers: [String: String] = [:]
            for l in lines {
                if let c = l.firstIndex(of: ":") {
                    let k = String(l[..<c]).trimmingCharacters(in: .whitespaces).lowercased()
                    let v = String(l[l.index(after: c)...]).trimmingCharacters(in: .whitespaces)
                    headers[k] = v
                }
            }
            let cl = Int(headers["content-length"] ?? "0") ?? 0
            var body = Data(buf[headerRange.upperBound...])
            guard body.count >= cl else { return nil }
            if body.count > cl { body = Data(body.prefix(max(0, cl))) }
            return (String(reqParts[0]).uppercased(), String(reqParts[1]), headers, body)
        }

        func readLoop() {
            if finished { return }
            conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, isComplete, err in
                if finished { return }
                if let d = data { buf.append(d) }
                guard buf.count <= 262144 else { finishJSON(413, ["ok": false, "message": "请求过大"]); return }

                if let headerRange = buf.range(of: Data([13, 10, 13, 10])) {
                    if let headerStr = String(data: buf[..<headerRange.lowerBound], encoding: .utf8) {
                        for l in headerStr.components(separatedBy: "\r\n").dropFirst() {
                            if l.lowercased().hasPrefix("content-length:"), let v = Int(l.split(separator: ":", maxSplits: 1)[1].trimmingCharacters(in: .whitespaces)), v > maxBody {
                                finishJSON(413, ["ok": false, "message": "请求体过大"]); return
                            }
                        }
                    }
                    if let parsed = parseCompleteRequest() {
                        self.processRequest(method: parsed.0, target: parsed.1, headers: parsed.2, body: parsed.3, finish: finishJSON)
                        return
                    }
                } else if buf.count > maxHeader {
                    finishJSON(413, ["ok": false, "message": "请求头过大"]); return
                }

                if isComplete || err != nil {
                    finishJSON(400, ["ok": false, "message": "请求不完整"])
                    return
                }
                readLoop()
            }
        }

        cq.asyncAfter(deadline: .now() + 20) { [weak conn] in
            if !finished, let c = conn { finished = true; c.cancel() }
        }
        readLoop()
    }

    private func processRequest(method: String, target: String, headers: [String: String], body: Data, finish: (Int, [String: Any]) -> Void) {
        lock.lock()
        let expectedToken = tokenValue
        lock.unlock()
        let auth = headers["authorization"] ?? ""
        let bearer = auth.lowercased().hasPrefix("bearer ") ? String(auth.dropFirst(7)).trimmingCharacters(in: .whitespaces) : ""
        let headerToken = (headers["x-imrocket-token"] ?? "").trimmingCharacters(in: .whitespaces)
        let candidate = bearer.isEmpty ? headerToken : bearer
        guard !expectedToken.isEmpty, Self.constantTimeEquals(candidate, expectedToken) else {
            finish(401, ["ok": false, "message": "未授权：配对令牌无效"]); return
        }
        let uParts = target.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
        let pathOnly = String(uParts[0])
        let queryStr = uParts.count > 1 ? String(uParts[1]) : nil
        guard pathOnly.hasPrefix("/api/") else {
            finish(404, ["ok": false, "message": "接口不存在（请使用 /api/ 前缀）"]); return
        }
        let internalPath = String(pathOnly.dropFirst(4)) // 去掉 /api，保留前导 / 交由 dispatchControl 归一
        let internalClean = internalPath.isEmpty ? "/" : (internalPath.hasPrefix("/") ? internalPath : "/" + internalPath)
        let params = Self.parseParams(query: queryStr, body: body)
        guard let h = handler else {
            finish(503, ["ok": false, "message": "原生引擎未就绪"]); return
        }
        let (status, out) = h(method, internalClean, params)
        finish(status, out)
    }

    private func sendRaw(_ conn: NWConnection, status: Int, body: Data) {
        let reason: String = {
            switch status {
            case 200: return "OK"
            case 400: return "Bad Request"
            case 401: return "Unauthorized"
            case 404: return "Not Found"
            case 413: return "Payload Too Large"
            case 500: return "Internal Server Error"
            case 503: return "Service Unavailable"
            case 504: return "Gateway Timeout"
            default: return "OK"
            }
        }()
        let head = "HTTP/1.1 \(status) \(reason)\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: \(body.count)\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n"
        var resp = Data(head.utf8)
        resp.append(body)
        conn.send(content: resp, completion: .contentProcessed { _ in conn.cancel() })
    }
}
