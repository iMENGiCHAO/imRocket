import Foundation

/// imrocketlink://pair?host=192.168.1.20&port=47821&token=...&fp=AA:BB:...
enum PairingLink {
    static let scheme = "imrocketlink"

    static func normalizeFingerprint(_ raw: String) -> String? {
        let hex = raw.uppercased().filter { $0.isHexDigit }
        guard hex.count == 64 else { return nil }
        var pairs: [String] = []
        var idx = hex.startIndex
        while idx < hex.endIndex {
            let next = hex.index(idx, offsetBy: 2)
            pairs.append(String(hex[idx..<next]))
            idx = next
        }
        return pairs.joined(separator: ":")
    }

    static func parse(_ raw: String) -> LinkConfig? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let comps = URLComponents(string: trimmed) else { return nil }
        guard comps.scheme?.lowercased() == scheme else { return nil }
        let target = (comps.host ?? "").lowercased()
        let path = comps.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
        guard target == "pair" || path == "pair" else { return nil }
        var map: [String: String] = [:]
        for item in comps.queryItems ?? [] {
            if let value = item.value { map[item.name.lowercased()] = value }
        }
        guard let host = map["host"]?.trimmingCharacters(in: .whitespacesAndNewlines), !host.isEmpty else { return nil }
        guard let portRaw = map["port"], let port = Int(portRaw), (1024...65535).contains(port) else { return nil }
        guard let token = map["token"]?.trimmingCharacters(in: .whitespacesAndNewlines), token.count >= 16 else { return nil }
        guard let fpRaw = map["fp"], let fp = normalizeFingerprint(fpRaw) else { return nil }
        return LinkConfig(host: host, port: port, token: token, fingerprint: fp)
    }

    static func build(_ config: LinkConfig) -> String {
        var comps = URLComponents()
        comps.scheme = scheme
        comps.host = "pair"
        comps.queryItems = [
            URLQueryItem(name: "host", value: config.host),
            URLQueryItem(name: "port", value: String(config.port)),
            URLQueryItem(name: "token", value: config.token),
            URLQueryItem(name: "fp", value: config.fingerprint)
        ]
        return comps.string ?? ""
    }

    static func shortFingerprint(_ fp: String, head: Int = 8, tail: Int = 6) -> String {
        let parts = fp.split(separator: ":").map(String.init)
        guard parts.count > head + tail else { return fp }
        return parts.prefix(head).joined(separator: ":") + " … " + parts.suffix(tail).joined(separator: ":")
    }
}