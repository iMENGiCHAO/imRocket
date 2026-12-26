import Foundation
import CryptoKit
import Security

enum LinkError: LocalizedError, Equatable {
    case invalidURL
    case unauthorized
    case pinMismatch
    case http(Int, String)
    case invalidResponse
    case transport(String)

    var errorDescription: String? {
        switch self {
        case .invalidURL: return "配对信息无效"
        case .unauthorized: return "配对令牌无效或已重置，请在 Mac 上重新扫码"
        case .pinMismatch: return "证书指纹不匹配，已中止连接（可能连到了错误的设备）"
        case .http(_, let message): return message.isEmpty ? "请求失败" : message
        case .invalidResponse: return "返回数据格式异常"
        case .transport(let message): return message.isEmpty ? "无法连接到 Mac 上的 iMrocket" : "无法连接：\(message)"
        }
    }
}

protocol LinkServicing {
    func status() async throws -> LinkStatus
    func connect() async throws -> ActionResponse
    func disconnect() async throws -> ActionResponse
    func setMode(_ mode: String) async throws -> ActionResponse
    func nodes() async throws -> NodesResponse
    func selectNode(_ name: String) async throws -> ActionResponse
    func nodeHealth() async throws -> HealthReport
    func pickFastest() async throws -> ActionResponse
    func autoHeal() async throws -> AutoHealResult
    func guardStats() async throws -> GuardStats
}

enum LinkRequestBuilder {
    private static let formAllowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

    static func formEncode(_ params: [String: String]) -> String {
        params.keys.sorted().map { key in
            let k = key.addingPercentEncoding(withAllowedCharacters: formAllowed) ?? key
            let v = (params[key] ?? "").addingPercentEncoding(withAllowedCharacters: formAllowed) ?? ""
            return "\(k)=\(v)"
        }.joined(separator: "&")
    }

    static func timeout(for path: String) -> TimeInterval {
        // 同时接受 "status" 与 "/api/status"（可带 query），避免调用方写法不同导致超时策略失效
        var p = path.trimmingCharacters(in: .whitespacesAndNewlines)
        if let r = p.range(of: "/api/") { p = String(p[r.upperBound...]) }
        if let q = p.firstIndex(of: "?") { p = String(p[..<q]) }
        switch p.trimmingCharacters(in: CharacterSet(charactersIn: "/")) {
        case "status", "guard": return 10
        case "connect", "on": return 35
        case "disconnect", "off": return 25
        case "nodes": return 12
        case "node_health", "health", "pick_fastest", "best": return 80
        case "autoheal": return 135
        default: return 15
        }
    }

    static func makeRequest(config: LinkConfig, method: String, path: String, form: [String: String] = [:], timeout: TimeInterval = 15) -> URLRequest? {
        var comps = URLComponents()
        comps.scheme = "https"
        comps.host = config.host
        comps.port = config.port
        comps.path = "/api/" + path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let upper = method.uppercased()
        let encoded = formEncode(form)
        if upper == "GET" && !encoded.isEmpty {
            comps.queryItems = form.keys.sorted().map { URLQueryItem(name: $0, value: form[$0] ?? "") }
        }
        guard let url = comps.url else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = upper
        req.timeoutInterval = timeout
        req.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if upper != "GET" && !encoded.isEmpty {
            req.setValue("application/x-www-form-urlencoded; charset=utf-8", forHTTPHeaderField: "Content-Type")
            req.httpBody = Data(encoded.utf8)
        }
        return req
    }
}

/// 校验服务端证书 SHA-256 指纹（固定指纹），并且只信任这张证书，避免局域网中间人。
final class PinnedSessionDelegate: NSObject, URLSessionDelegate {
    private let expectedFingerprint: String
    private let lock = NSLock()
    private var mismatch = false

    init(expectedFingerprint: String) {
        self.expectedFingerprint = expectedFingerprint.uppercased()
    }

    func didDetectMismatch() -> Bool {
        lock.lock(); defer { lock.unlock() }
        return mismatch
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let cert = chain.first else {
            markMismatch(); completionHandler(.cancelAuthenticationChallenge, nil); return
        }
        let der = SecCertificateCopyData(cert) as Data
        let digest = SHA256.hash(data: der)
        let actual = digest.map { String(format: "%02X", $0) }.joined(separator: ":")
        guard constantTimeEquals(actual, expectedFingerprint) else {
            markMismatch(); completionHandler(.cancelAuthenticationChallenge, nil); return
        }
        SecTrustSetAnchorCertificates(trust, [cert] as CFArray)
        SecTrustSetAnchorCertificatesOnly(trust, true)
        var cfError: CFError?
        if SecTrustEvaluateWithError(trust, &cfError) {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            markMismatch(); completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }

    private func markMismatch() {
        lock.lock(); mismatch = true; lock.unlock()
    }

    private func constantTimeEquals(_ a: String, _ b: String) -> Bool {
        let x = Array(a.utf8), y = Array(b.utf8)
        guard x.count == y.count else { return false }
        var diff: UInt8 = 0
        for i in 0..<x.count { diff |= x[i] ^ y[i] }
        return diff == 0
    }
}

final class LinkClient: LinkServicing {
    let config: LinkConfig
    private let session: URLSession
    private let delegate: PinnedSessionDelegate

    init(config: LinkConfig) {
        self.config = config
        let pin = PinnedSessionDelegate(expectedFingerprint: config.fingerprint)
        self.delegate = pin
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 15
        cfg.timeoutIntervalForResource = 140
        cfg.waitsForConnectivity = false
        cfg.httpShouldSetCookies = false
        self.session = URLSession(configuration: cfg, delegate: pin, delegateQueue: nil)
    }

    deinit {
        session.invalidateAndCancel()
    }

    private func send<T: Decodable>(_ method: String, _ path: String, form: [String: String] = [:], timeout: TimeInterval = 15, as type: T.Type = T.self) async throws -> T {
        guard let req = LinkRequestBuilder.makeRequest(config: config, method: method, path: path, form: form, timeout: timeout) else {
            throw LinkError.invalidURL
        }
        do {
            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse else { throw LinkError.invalidResponse }
            if http.statusCode == 401 { throw LinkError.unauthorized }
            guard (200..<300).contains(http.statusCode) else {
                let body = try? JSONDecoder().decode(APIErrorBody.self, from: data)
                throw LinkError.http(http.statusCode, body?.message ?? body?.error ?? "HTTP \(http.statusCode)")
            }
            do {
                return try JSONDecoder().decode(T.self, from: data)
            } catch {
                throw LinkError.invalidResponse
            }
        } catch let error as LinkError {
            throw error
        } catch {
            if delegate.didDetectMismatch() { throw LinkError.pinMismatch }
            throw LinkError.transport(error.localizedDescription)
        }
    }

    func status() async throws -> LinkStatus {
        try await send("GET", "status", timeout: 10)
    }

    func connect() async throws -> ActionResponse {
        try await send("POST", "on", timeout: 35)
    }

    func disconnect() async throws -> ActionResponse {
        try await send("POST", "off", timeout: 25)
    }

    func setMode(_ mode: String) async throws -> ActionResponse {
        try await send("POST", "mode", form: ["value": mode], timeout: 15)
    }

    func nodes() async throws -> NodesResponse {
        try await send("GET", "nodes", timeout: 12)
    }

    func selectNode(_ name: String) async throws -> ActionResponse {
        try await send("POST", "node", form: ["name": name], timeout: 15)
    }

    func nodeHealth() async throws -> HealthReport {
        try await send("GET", "health", timeout: 80)
    }

    func pickFastest() async throws -> ActionResponse {
        try await send("GET", "best", timeout: 80)
    }

    func autoHeal() async throws -> AutoHealResult {
        try await send("POST", "autoheal", timeout: 135)
    }

    func guardStats() async throws -> GuardStats {
        try await send("GET", "guard", timeout: 10)
    }
}