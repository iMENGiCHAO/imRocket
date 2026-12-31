import Foundation

/// 原生壳内置流量账本采样器。
/// 连接结束（上一轮在表、这一轮消失）时按最终字节数落盘到 flow-ledger/YYYY-MM-DD.jsonl，
/// 并维护紧凑的 .ids 幂等索引；不再依赖常驻 Electron-as-Node worker，节省约 100MB 常驻内存。
/// 同时周期性刷新 flow-ledger/.sampler.lock，Studio 打开时看到活跃锁会跳过自身账本结算，避免重复记账。
final class NativeFlowSampler {
    private struct PendingConn {
        var conn: [String: Any]
        let firstSeenAt: Int64
    }
    private struct ClosedConn {
        let conn: [String: Any]
        let firstSeenAt: Int64
        let endAt: Int64
    }
    private struct SubInfo {
        let id: String
        let name: String
    }

    private let userData: String
    private let ledgerDir: String
    private let lockPath: String
    private let queue = DispatchQueue(label: "imrocket.flow.sampler", qos: .utility)
    private var timer: DispatchSourceTimer?
    private var pending: [String: PendingConn] = [:]
    private var seq = 0
    private var stopped = false
    private var enabled = true
    private var retentionDays = 30
    private var wasEnabled = true
    private var lastSettingsAt: Int64 = 0
    private var lastLockAt: Int64 = 0
    private var lastPruneDay = ""
    private var nextFetchAt: Int64 = 0
    private var dayIds: [String: Set<String>] = [:]
    private var portLock = NSLock()
    private var processPortMap: [Int: String] = [:]
    private var portBusy = false
    private var lastPortAt: Int64 = 0
    private var subMap: [String: SubInfo] = [:]
    private var subMapAt: Int64 = 0

    init(userData: String) {
        self.userData = userData
        self.ledgerDir = userData + "/flow-ledger"
        self.lockPath = userData + "/flow-ledger/.sampler.lock"
    }

    func start() {
        queue.async { [weak self] in
            guard let self = self, !self.stopped else { return }
            let t = DispatchSource.makeTimerSource(queue: self.queue)
            t.schedule(deadline: .now() + 1.5, repeating: 3.0, leeway: .milliseconds(600))
            t.setEventHandler { [weak self] in self?.tick() }
            self.timer = t
            t.resume()
        }
    }

    /// 退出专用：只取消定时器、不等待采样队列里可能正在写大量账本记录的 flush，避免退出被磁盘慢 IO 卡住数十秒。
    func cancelAtQuit() {
        timer?.cancel()
        timer = nil
        stopped = true
    }

    func stop() {
        queue.sync {
            if self.stopped { return }
            self.stopped = true
            self.timer?.cancel()
            self.timer = nil
            let now = Self.nowMs()
            self.flush(now)
            try? FileManager.default.removeItem(atPath: self.lockPath)
        }
    }

    // MARK: - 基础工具

    private static func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

    private static func dayKey(_ ms: Int64) -> String {
        let d = Date(timeIntervalSince1970: Double(ms) / 1000.0)
        let comp = Calendar.current.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", comp.year ?? 1970, comp.month ?? 1, comp.day ?? 1)
    }

    private static func toDouble(_ v: Any?) -> Double {
        if let n = v as? NSNumber { return n.doubleValue }
        if let s = v as? String, let d = Double(s) { return d }
        return 0
    }

    private static func nonNeg(_ v: Any?) -> Int64 {
        let d = toDouble(v)
        return d.isFinite && d > 0 ? Int64(d) : 0
    }

    private static func parseTime(_ v: Any?) -> Int64? {
        if let n = v as? NSNumber {
            let d = n.doubleValue
            return d.isFinite && d > 0 ? Int64(d) : nil
        }
        if let s = v as? String {
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.isEmpty { return nil }
            if let d = Double(t), d.isFinite, d > 0 { return Int64(d) }
            let iso = ISO8601DateFormatter()
            iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let date = iso.date(from: t) { return Int64(date.timeIntervalSince1970 * 1000.0) }
            iso.formatOptions = [.withInternetDateTime]
            if let date = iso.date(from: t) { return Int64(date.timeIntervalSince1970 * 1000.0) }
            let df = DateFormatter()
            df.locale = Locale(identifier: "en_US_POSIX")
            df.timeZone = TimeZone.current
            df.dateFormat = "yyyy-MM-dd HH:mm:ss"
            if let date = df.date(from: t) { return Int64(date.timeIntervalSince1970 * 1000.0) }
        }
        return nil
    }

    private static func cleanIp(_ raw: Any?) -> String {
        var ip = String(describing: raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if ip.isEmpty || ip == "nil" { return "" }
        let parts = ip.split(separator: ":", omittingEmptySubsequences: false)
        if parts.count == 2 {
            let host = String(parts[0])
            let dotParts = host.split(separator: ".", omittingEmptySubsequences: false)
            if dotParts.count == 4, dotParts.allSatisfy({ Int($0) != nil }), Int(parts[1]) != nil {
                ip = host
            }
        }
        return ip
    }

    // MARK: - 配置、锁与订阅映射

    private func touchLock(_ now: Int64) {
        if now - lastLockAt < 5000 { return }
        lastLockAt = now
        try? FileManager.default.createDirectory(atPath: ledgerDir, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        let text = "\(getpid()) \(now)\n"
        try? text.data(using: .utf8)?.write(to: URL(fileURLWithPath: lockPath), options: .atomic)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: lockPath)
    }

    private func reloadSettings(_ now: Int64) {
        lastSettingsAt = now
        let s = JSONFile.readDict(userData + "/settings.json")
        var en = true
        var days = 30
        if let fl = s["flowLedger"] as? [String: Any] {
            if let e = fl["enabled"] as? Bool { en = e }
            let d = Self.toDouble(fl["retentionDays"])
            if d.isFinite && d > 0 { days = max(1, min(365, Int(d.rounded()))) }
        }
        enabled = en
        retentionDays = days
    }

    private func reloadSubMap(_ now: Int64) {
        if now - subMapAt < 300000 && !subMap.isEmpty { return }
        subMapAt = now
        guard let data = FileManager.default.contents(atPath: userData + "/node-sub-map.json"),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let map = obj["map"] as? [String: Any] else { return }
        var next: [String: SubInfo] = [:]
        next.reserveCapacity(map.count)
        for (name, raw) in map {
            guard let info = raw as? [String: Any] else { continue }
            next[name] = SubInfo(id: String(describing: info["id"] ?? ""), name: String(describing: info["name"] ?? ""))
        }
        subMap = next
    }

    // MARK: - 轮询与结算

    private func tick() {
        if stopped { return }
        let now = Self.nowMs()
        touchLock(now)
        if now - lastSettingsAt >= 10000 { reloadSettings(now) }
        if wasEnabled && !enabled { flush(now) }
        wasEnabled = enabled
        if !enabled { return }
        if now < nextFetchAt { return }

        let r = ControllerHTTP.request("GET", "/connections", timeout: 2.5)
        guard r.status == 200,
              let obj = (try? JSONSerialization.jsonObject(with: r.data)) as? [String: Any] else {
            nextFetchAt = now + 3000
            return
        }
        var list = (obj["connections"] as? [[String: Any]]) ?? []
        scanMissingProcess(list, now: now)

        portLock.lock()
        let ports = processPortMap
        portLock.unlock()

        for i in list.indices {
            guard var md = list[i]["metadata"] as? [String: Any] else { continue }
            if let p = md["process"] as? String, !p.isEmpty { continue }
            if let p = md["processPath"] as? String, !p.isEmpty { continue }
            if String(describing: md["network"] ?? "") != "tcp" { continue }
            let port = Int(Self.toDouble(md["sourcePort"]))
            if port > 0, let name = ports[port] {
                md["process"] = name
                var c = list[i]; c["metadata"] = md; list[i] = c
            }
        }
        enrichPendingProcess(ports)

        let closed = ingest(list, now: now)
        if !closed.isEmpty {
            reloadSubMap(now)
            try? FileManager.default.createDirectory(atPath: ledgerDir, withIntermediateDirectories: true,
                                                     attributes: [.posixPermissions: 0o700])
            for item in closed {
                writeRecord(buildRecord(item), now: now)
            }
        }
        nextFetchAt = list.isEmpty ? now + 6000 : 0
    }

    private func scanMissingProcess(_ list: [[String: Any]], now: Int64) {
        var need = false
        for c in list {
            guard let md = c["metadata"] as? [String: Any] else { continue }
            if let p = md["process"] as? String, !p.isEmpty { continue }
            if let p = md["processPath"] as? String, !p.isEmpty { continue }
            if String(describing: md["network"] ?? "") != "tcp" { continue }
            if Int(Self.toDouble(md["sourcePort"])) > 0 { need = true; break }
        }
        guard need else { return }
        portLock.lock()
        let canStart = !portBusy && now - lastPortAt >= 20000
        if canStart { portBusy = true; lastPortAt = now }
        portLock.unlock()
        guard canStart else { return }
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let r = Shell.run("/usr/sbin/lsof", ["-nP", "-iTCP", "-sTCP:ESTABLISHED"], timeout: 4)
            let map = Self.parseLsof(r.stdout)
            guard let self = self else { return }
            self.portLock.lock()
            if !map.isEmpty { self.processPortMap = map }
            self.portBusy = false
            self.portLock.unlock()
        }
    }

    private static func parseLsof(_ output: String) -> [Int: String] {
        var map: [Int: String] = [:]
        for raw in output.split(whereSeparator: { $0 == "\n" || $0 == "\r" }) {
            let parts = String(raw).trimmingCharacters(in: .whitespaces).split(whereSeparator: { $0 == " " || $0 == "\t" }).map(String.init)
            if parts.count < 9 || parts[0] == "COMMAND" { continue }
            guard let namePart = parts.first(where: { $0.contains("->") }) else { continue }
            guard let arrow = namePart.range(of: "->") else { continue }
            let beforeArrow = namePart[..<arrow.lowerBound]
            guard let colon = beforeArrow.lastIndex(of: ":") else { continue }
            let portStr = String(beforeArrow[beforeArrow.index(after: colon)...])
            if let port = Int(portStr), port > 0, map[port] == nil { map[port] = parts[0] }
        }
        return map
    }

    private func enrichPendingProcess(_ ports: [Int: String]) {
        if ports.isEmpty { return }
        for (key, cur) in pending {
            guard var md = cur.conn["metadata"] as? [String: Any] else { continue }
            if let p = md["process"] as? String, !p.isEmpty { continue }
            if let p = md["processPath"] as? String, !p.isEmpty { continue }
            if String(describing: md["network"] ?? "") != "tcp" { continue }
            let port = Int(Self.toDouble(md["sourcePort"]))
            if port > 0, let name = ports[port] {
                md["process"] = name
                var c = cur.conn; c["metadata"] = md
                pending[key] = PendingConn(conn: c, firstSeenAt: cur.firstSeenAt)
            }
        }
    }

    private func keyOf(_ conn: [String: Any]) -> String {
        if let id = conn["id"] as? String, !id.isEmpty { return id }
        let md = (conn["metadata"] as? [String: Any]) ?? [:]
        let host = String(describing: md["host"] ?? md["sniffHost"] ?? md["destinationIP"] ?? "")
        let port = String(describing: md["destinationPort"] ?? "")
        let start = String(describing: conn["start"] ?? "")
        let k = host + "|" + port + "|" + start
        if k != "||" { return "anon:" + k }
        seq += 1
        return "anon:#\(seq)"
    }

    private func ingest(_ list: [[String: Any]], now: Int64) -> [ClosedConn] {
        var nextIds = Set<String>()
        nextIds.reserveCapacity(list.count)
        for raw in list {
            var conn = raw
            let key = keyOf(conn)
            if (conn["id"] as? String ?? "").isEmpty { conn["id"] = key }
            nextIds.insert(key)
            if var cur = pending[key] {
                cur.conn = conn
                pending[key] = cur
            } else {
                pending[key] = PendingConn(conn: conn, firstSeenAt: now)
            }
        }
        var closed: [ClosedConn] = []
        var closedKeys: [String] = []
        for (key, cur) in pending where !nextIds.contains(key) {
            closed.append(ClosedConn(conn: cur.conn, firstSeenAt: cur.firstSeenAt, endAt: now))
            closedKeys.append(key)
        }
        for key in closedKeys { pending.removeValue(forKey: key) }
        return closed
    }

    private func flush(_ now: Int64) {
        guard !pending.isEmpty else { return }
        let all = pending.values.map { ClosedConn(conn: $0.conn, firstSeenAt: $0.firstSeenAt, endAt: now) }
        pending.removeAll()
        reloadSubMap(now)
        try? FileManager.default.createDirectory(atPath: ledgerDir, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        for item in all { writeRecord(buildRecord(item), now: now) }
    }

    private func buildRecord(_ item: ClosedConn) -> [String: Any] {
        let conn = item.conn
        let md = (conn["metadata"] as? [String: Any]) ?? [:]
        let chains: [String] = ((conn["chains"] as? [Any]) ?? [])
            .map { String(describing: $0).trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && $0 != "nil" }
        let nodeName = chains.first ?? ""
        let outbound = chains.last ?? ""
        let ip = Self.cleanIp(md["destinationIP"] ?? md["remoteDestination"])
        var host = ""
        if let h = md["host"] as? String, !h.isEmpty { host = h }
        else if let h = md["sniffHost"] as? String, !h.isEmpty { host = h }
        else { host = ip }
        host = host.trimmingCharacters(in: .whitespacesAndNewlines)
        let port = max(0, Int64(Self.nonNeg(md["destinationPort"])))
        let endAt = item.endAt
        var startAt = Self.parseTime(conn["start"]) ?? item.firstSeenAt
        if startAt > endAt { startAt = endAt }
        let sub = nodeName.isEmpty ? nil : subMap[nodeName]
        var proc = ""
        if let p = md["process"] as? String, !p.isEmpty { proc = p }
        else if let p = md["processPath"] as? String, !p.isEmpty { proc = p }
        return [
            "id": String(describing: conn["id"] ?? ""),
            "host": host,
            "ip": ip,
            "port": NSNumber(value: port),
            "network": String(describing: md["network"] ?? ""),
            "startAt": NSNumber(value: startAt),
            "endAt": NSNumber(value: endAt),
            "durationMs": NSNumber(value: max(0, endAt - startAt)),
            "up": NSNumber(value: Self.nonNeg(conn["upload"])),
            "down": NSNumber(value: Self.nonNeg(conn["download"])),
            "rule": String(describing: conn["rule"] ?? ""),
            "rulePayload": String(describing: conn["rulePayload"] ?? ""),
            "chains": chains,
            "subId": sub?.id ?? "",
            "subName": sub?.name ?? "",
            "nodeName": nodeName,
            "process": proc,
            "outbound": outbound
        ]
    }

    // MARK: - 分片写入、幂等索引与保留期清理

    private func loadDayIds(_ day: String) -> Set<String> {
        var ids = Set<String>()
        let idsPath = ledgerDir + "/" + day + ".ids"
        if let text = try? String(contentsOfFile: idsPath, encoding: .utf8) {
            for line in text.split(whereSeparator: { $0 == "\n" || $0 == "\r" }) where !line.isEmpty {
                ids.insert(String(line))
            }
            return ids
        }
        let jsonl = ledgerDir + "/" + day + ".jsonl"
        if let text = try? String(contentsOfFile: jsonl, encoding: .utf8) {
            for line in text.split(whereSeparator: { $0 == "\n" || $0 == "\r" }) where !line.isEmpty {
                if let d = String(line).data(using: .utf8),
                   let obj = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
                   let id = obj["id"] as? String, !id.isEmpty {
                    ids.insert(id)
                }
            }
            if !ids.isEmpty {
                try? (ids.joined(separator: "\n") + "\n").data(using: .utf8)?.write(to: URL(fileURLWithPath: idsPath), options: .atomic)
            }
        }
        return ids
    }

    private func prune(_ now: Int64) {
        let cutoff = Self.dayKey(now - Int64(retentionDays - 1) * 86400000)
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: ledgerDir) else { return }
        for name in names {
            let isJsonl = name.hasSuffix(".jsonl")
            let isIds = name.hasSuffix(".ids")
            guard isJsonl || isIds else { continue }
            let day = String(name.prefix(10))
            guard day.count == 10, day < cutoff else { continue }
            try? FileManager.default.removeItem(atPath: ledgerDir + "/" + name)
        }
    }

    private func appendFile(_ path: String, _ text: String) {
        let fm = FileManager.default
        if !fm.fileExists(atPath: path) {
            fm.createFile(atPath: path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        guard let data = text.data(using: .utf8) else { return }
        do {
            let fh = try FileHandle(forWritingTo: URL(fileURLWithPath: path))
            defer { try? fh.close() }
            try fh.seekToEnd()
            try fh.write(contentsOf: data)
        } catch { /* 半写或磁盘错误不阻塞采样 */ }
    }

    private func writeRecord(_ rec: [String: Any], now: Int64) {
        guard let id = rec["id"] as? String, !id.isEmpty else { return }
        let endAt = (rec["endAt"] as? NSNumber)?.int64Value ?? now
        let day = Self.dayKey(endAt)
        var ids = dayIds[day]
        if ids == nil {
            ids = loadDayIds(day)
            dayIds[day] = ids
        }
        guard var set = ids, !set.contains(id) else { return }
        guard JSONSerialization.isValidJSONObject(rec),
              let data = try? JSONSerialization.data(withJSONObject: rec, options: []),
              let line = String(data: data, encoding: .utf8) else { return }
        try? FileManager.default.createDirectory(atPath: ledgerDir, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        appendFile(ledgerDir + "/" + day + ".jsonl", line + "\n")
        appendFile(ledgerDir + "/" + day + ".ids", id + "\n")
        set.insert(id)
        dayIds[day] = set
        let today = Self.dayKey(now)
        if lastPruneDay != today {
            lastPruneDay = today
            prune(now)
        }
    }
}
