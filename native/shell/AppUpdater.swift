import Foundation
import Darwin
import CryptoKit

/// 应用内自更新（原生常驻壳）：直接读项目 GitHub Releases 的 latest release，
/// 下载当前架构可用的 .dmg → SHA-256 校验 → 挂载 → 备份旧版本 → 安装到 /Applications → 重启。
/// 纯逻辑与安装步骤集中在这里，便于 Swift 单测离线验证（版本比较 / 资产挑选 / 校验 / plist 解析）。
struct AppReleaseInfo: Equatable {
    let version: String
    let tag: String
    let dmgName: String
    let dmgURL: String
    let sha256: String
    let size: Int64
    let notes: String
    let htmlURL: String
}

enum AppUpdater {
    static let feedURL = "https://api.github.com/repos/iMENGiCHAO/imRocket/releases/latest"
    /// 发布清单（release 资产 latest.json）：不经过 GitHub API，避免共享出口 IP 触发匿名限流
    static let manifestURL = "https://github.com/iMENGiCHAO/imRocket/releases/latest/download/latest.json"

    /// 检查/下载更新时是否走本机代理：内核运行中且端口合法才走，避免直连 GitHub 被网络环境阻断
    static func updateProxyPort(coreRunning: Bool, mixedPort: Int) -> Int? {
        guard coreRunning, mixedPort >= 1024, mixedPort <= 65535 else { return nil }
        return mixedPort
    }

    /// 给 URLSessionConfiguration 配置本机 HTTP/HTTPS 代理（仅用于更新请求，不改系统代理）
    static func applyLocalProxy(_ cfg: URLSessionConfiguration, port: Int?) {
        guard let port = port, port >= 1024, port <= 65535 else {
            cfg.connectionProxyDictionary = [:]
            return
        }
        cfg.connectionProxyDictionary = [
            "HTTPEnable": 1,
            "HTTPProxy": "127.0.0.1",
            "HTTPPort": port,
            "HTTPSEnable": 1,
            "HTTPSProxy": "127.0.0.1",
            "HTTPSPort": port
        ]
    }
    static let productName = "iMrocket.app"
    static let bundleId = "com.imengichao.imrocket"
    static let defaultTargetDir = "/Applications"

    // MARK: - 版本比较（semver：数字段逐段比，数字段相同则预发布版 < 正式版）

    static func cleanVersion(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("v") || s.hasPrefix("V") { s.removeFirst() }
        return s
    }

    static func versionParts(_ raw: String) -> (nums: [Int], pre: String) {
        let cleaned = cleanVersion(raw)
        if cleaned.isEmpty { return ([], "") }
        let segs = cleaned.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
        let nums = String(segs[0]).split(separator: ".").map { Int($0.prefix(while: { $0.isNumber })) ?? 0 }
        let pre = segs.count > 1 ? String(segs[1]) : ""
        return (nums, pre)
    }

    static func compareVersions(_ a: String, _ b: String) -> Int {
        let pa = versionParts(a)
        let pb = versionParts(b)
        let n = max(pa.nums.count, pb.nums.count)
        for i in 0..<n {
            let x = i < pa.nums.count ? pa.nums[i] : 0
            let y = i < pb.nums.count ? pb.nums[i] : 0
            if x != y { return x > y ? 1 : -1 }
        }
        if pa.pre == pb.pre { return 0 }
        if pa.pre.isEmpty { return 1 }
        if pb.pre.isEmpty { return -1 }
        let sa = pa.pre.split(separator: ".").map(String.init)
        let sb = pb.pre.split(separator: ".").map(String.init)
        let m = max(sa.count, sb.count)
        for i in 0..<m {
            if i >= sa.count { return -1 }
            if i >= sb.count { return 1 }
            let x = sa[i], y = sb[i]
            let xn = Int(x), yn = Int(y)
            if let xn = xn, let yn = yn {
                if xn != yn { return xn > yn ? 1 : -1 }
            } else if xn != nil {
                return -1
            } else if yn != nil {
                return 1
            } else if x != y {
                return x > y ? 1 : -1
            }
        }
        return 0
    }

    static func isNewerVersion(_ latest: String, than current: String) -> Bool {
        let l = cleanVersion(latest)
        let c = cleanVersion(current)
        if l.isEmpty { return false }
        if c.isEmpty { return true }
        return compareVersions(l, c) > 0
    }

    // MARK: - Release JSON 解析与资产挑选

    static func currentArch() -> String {
        var info = utsname()
        uname(&info)
        let machine = withUnsafeBytes(of: &info.machine) { raw -> String in
            let ptr = raw.bindMemory(to: CChar.self)
            return String(cString: ptr.baseAddress!)
        }
        return machine == "arm64" || machine == "arm64e" ? "arm64" : "x64"
    }

    static func normalizeArch(_ arch: String) -> String {
        let a = arch.lowercased()
        if a == "arm64" || a == "aarch64" { return "arm64" }
        return "x64"
    }

    /// 从资产文件名识别目标架构；带 universal 字样的包两种架构通用
    static func classifyArch(_ name: String) -> String {
        let n = name.lowercased()
        if n.contains("universal") || n.contains("通用") { return "universal" }
        if n.contains("arm64") || n.contains("aarch64") || n.contains("apple silicon") || n.contains("apple-silicon") || n.contains("apple_silicon") { return "arm64" }
        let x64Tokens = ["x64", "amd64", "x86_64", "intel"]
        for t in x64Tokens { if n.contains(t) { return "x64" } }
        return "unknown"
    }

    /// 按当前架构挑选 .dmg：x64 → x64 > universal；arm64 → arm64 > universal；绝不跨架构降级
    static func pickDmgAsset(_ assets: [[String: Any]], arch: String) -> [String: Any]? {
        let target = normalizeArch(arch)
        let dmgs = assets.filter { a in
            let name = String(describing: a["name"] ?? "")
            let url = String(describing: a["browser_download_url"] ?? "")
            return name.lowercased().hasSuffix(".dmg") && (url.hasPrefix("https://") || url.hasPrefix("http://"))
        }
        if dmgs.isEmpty { return nil }
        if let exact = dmgs.first(where: { classifyArch(String(describing: $0["name"] ?? "")) == target }) { return exact }
        if let universal = dmgs.first(where: { classifyArch(String(describing: $0["name"] ?? "")) == "universal" }) { return universal }
        return nil
    }

    /// 解析 GitHub asset 的 digest 字段（`sha256:<64hex>`），缺失/格式非法返回 nil
    static func parseDigest(_ digest: Any?) -> String? {
        guard let raw = digest as? String else { return nil }
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard s.lowercased().hasPrefix("sha256:") else { return nil }
        let hex = String(s.dropFirst("sha256:".count)).lowercased()
        guard hex.count == 64, hex.allSatisfy({ ($0.isNumber) || ("a"..."f").contains($0) }) else { return nil }
        return hex
    }

    /// 解析 GitHub Releases API 的 latest release JSON：按架构挑 .dmg，并要求带 SHA-256 摘要（无摘要拒绝安装）
    static func parseRelease(_ json: [String: Any], arch: String) -> AppReleaseInfo? {
        guard let tag = json["tag_name"] as? String, !cleanVersion(tag).isEmpty else { return nil }
        let version = cleanVersion(tag)
        let assets = (json["assets"] as? [[String: Any]]) ?? []
        guard let pick = pickDmgAsset(assets, arch: arch) else { return nil }
        guard let url = (pick["browser_download_url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              url.hasPrefix("https://") || url.hasPrefix("http://") else { return nil }
        guard let sha = parseDigest(pick["digest"]) else { return nil }
        let name = (pick["name"] as? String) ?? "iMrocket-\(version).dmg"
        let size: Int64 = (pick["size"] as? NSNumber)?.int64Value ?? 0
        let notes = (json["body"] as? String) ?? ""
        let html = (json["html_url"] as? String) ?? ""
        return AppReleaseInfo(version: version, tag: tag, dmgName: name, dmgURL: url, sha256: sha, size: size, notes: notes, htmlURL: html)
    }

    /// 把 latest.json 清单（version/tag/dmgName/dmgURL/digest/size/notes）转成与 GitHub Release API 同构的字典，
    /// 复用 parseRelease 做按架构挑包、sha256 摘要与大小校验。
    static func manifestToRelease(_ obj: [String: Any]) -> [String: Any]? {
        let version = String(describing: obj["version"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let tagRaw = String(describing: obj["tag"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let digest = String(describing: obj["digest"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let dmgURL = String(describing: obj["dmgURL"] ?? obj["browser_download_url"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let dmgName = String(describing: obj["dmgName"] ?? obj["name"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !version.isEmpty, !digest.isEmpty, !dmgURL.isEmpty, !dmgName.isEmpty else { return nil }
        let segs = version.split(separator: ".").map(String.init)
        let verOK = segs.count >= 2 && segs.allSatisfy { Int($0) != nil }
        guard verOK else { return nil }
        let tag = tagRaw.isEmpty ? ("v" + version) : tagRaw
        var size = 0
        if let n = obj["size"] as? Int { size = n } else if let n = obj["size"] as? NSNumber { size = n.intValue }
        let notes = String(describing: obj["notes"] ?? "")
        return [
            "tag_name": tag,
            "body": notes,
            "assets": [[
                "name": dmgName,
                "browser_download_url": dmgURL,
                "size": size,
                "digest": digest
            ]]
        ]
    }

    // MARK: - 完整性校验

    static func sha256File(_ path: String) -> String? {
        guard let fh = FileHandle(forReadingAtPath: path) else { return nil }
        defer { try? fh.close() }
        var hasher = SHA256()
        while true {
            let chunk = (try? fh.read(upToCount: 1024 * 1024)) ?? Data()
            if chunk.isEmpty { break }
            hasher.update(data: chunk)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    static func verifySHA256(file: String, expected: String) -> Bool {
        let exp = expected.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard exp.count == 64, let actual = sha256File(file) else { return false }
        return actual == exp
    }

    // MARK: - DMG 挂载 / 查找 .app / 安装（独立步骤，便于单测解析逻辑）

    static func parseMountPoint(plistData: Data) -> String? {
        guard let plist = try? PropertyListSerialization.propertyList(from: plistData, options: [], format: nil) as? [String: Any] else { return nil }
        let entities = (plist["system-entities"] as? [[String: Any]]) ?? []
        for e in entities {
            if let pm = e["potentially-mountable"] as? Bool, pm, let mp = e["mount-point"] as? String, !mp.isEmpty { return mp }
            if let pm = e["potentially-mountable"] as? Int, pm != 0, let mp = e["mount-point"] as? String, !mp.isEmpty { return mp }
        }
        for e in entities {
            if let mp = e["mount-point"] as? String, !mp.isEmpty { return mp }
        }
        return nil
    }

    static func findApp(inMountPoint dir: String) -> String? {
        guard let entries = try? FileManager.default.contentsOfDirectory(atPath: dir) else { return nil }
        let apps = entries.filter { $0.hasSuffix(".app") }
        if apps.isEmpty { return nil }
        let preferred = apps.first(where: { $0.lowercased().contains("imrocket") || $0.contains("火箭") || $0.lowercased().contains("rocket") })
        return dir + "/" + (preferred ?? apps[0])
    }

    static func bundleInfo(_ appPath: String) -> [String: Any] {
        let plist = appPath + "/Contents/Info.plist"
        guard let data = FileManager.default.contents(atPath: plist),
              let obj = try? PropertyListSerialization.propertyList(from: data, options: [], format: nil) as? [String: Any] else { return [:] }
        return obj
    }

    static func shellQuote(_ s: String) -> String {
        return "'" + s.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    static func detach(_ mountPoint: String) -> Bool {
        for _ in 0..<2 {
            if Shell.run("/usr/bin/hdiutil", ["detach", mountPoint], timeout: 30).status == 0 { return true }
        }
        return Shell.run("/usr/bin/hdiutil", ["detach", mountPoint, "-force"], timeout: 30).status == 0
    }

    /// 安装结果：失败时 reason 为中文可读原因；成功时 targetPath 为安装后的 .app 路径
    struct InstallResult { let ok: Bool; let reason: String; let targetPath: String }

    /// 从 DMG 安装应用到目标目录（默认 /Applications/iMrocket.app）。
    /// 安全约束：必须通过 codesign 校验 + 包 ID 匹配 + 版本号与 Release 声明一致；先备份旧版本，再原子替换，失败回滚旧版本。
    static func install(dmgPath: String, targetDir: String = AppUpdater.defaultTargetDir, productName: String = AppUpdater.productName, backupPath: String = "", backupMetaPath: String = "", currentVersion: String = "", expectedVersion: String = "", verifySignature: Bool = true) -> InstallResult {
        let fm = FileManager.default
        guard fm.fileExists(atPath: dmgPath) else { return InstallResult(ok: false, reason: "更新包不存在", targetPath: "") }
        let target = targetDir + "/" + productName
        // 目标目录可写性预检：不可写时提前给出明确原因，绝不动旧版本
        let probe = targetDir + "/.imrocket-write-test-" + UUID().uuidString.prefix(8)
        do {
            try fm.createDirectory(atPath: probe, withIntermediateDirectories: false)
            try? fm.removeItem(atPath: probe)
        } catch {
            return InstallResult(ok: false, reason: "没有写入 \(targetDir) 的权限，请确认当前用户是管理员后重试", targetPath: "")
        }
        let att = Shell.run("/usr/bin/hdiutil", ["attach", "-nobrowse", "-readonly", "-plist", dmgPath], timeout: 180)
        guard att.status == 0, let mountPoint = parseMountPoint(plistData: Data(att.stdout.utf8)) else {
            return InstallResult(ok: false, reason: "挂载更新包失败：" + String((att.stderr.isEmpty ? att.stdout : att.stderr).prefix(160)), targetPath: "")
        }
        defer { _ = detach(mountPoint) }
        guard let appPath = findApp(inMountPoint: mountPoint) else {
            return InstallResult(ok: false, reason: "更新包里没有 .app", targetPath: "")
        }
        let info = bundleInfo(appPath)
        guard (info["CFBundleIdentifier"] as? String) == bundleId else {
            return InstallResult(ok: false, reason: "更新包不是 iMrocket 应用，已拒绝安装", targetPath: "")
        }
        let newVer = cleanVersion((info["CFBundleShortVersionString"] as? String) ?? "")
        guard !newVer.isEmpty else { return InstallResult(ok: false, reason: "更新包缺少版本号", targetPath: "") }
        if !expectedVersion.isEmpty && newVer != cleanVersion(expectedVersion) {
            return InstallResult(ok: false, reason: "更新包版本（\(newVer)）与 Release 声明（\(cleanVersion(expectedVersion))）不一致，已拒绝安装", targetPath: "")
        }
        if verifySignature {
            let sig = Shell.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], timeout: 90)
            if sig.status != 0 {
                return InstallResult(ok: false, reason: "更新包签名校验失败：" + String((sig.stderr.isEmpty ? sig.stdout : sig.stderr).prefix(160)), targetPath: "")
            }
        }
        // 先备份旧版本（回滚用）：ditto 到临时目录再原子改名，避免备份到一半覆盖可用备份
        if !backupPath.isEmpty && fm.fileExists(atPath: target) {
            let tmpBackup = backupPath + ".tmp-" + UUID().uuidString.prefix(8)
            try? fm.createDirectory(atPath: (backupPath as NSString).deletingLastPathComponent, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            let bk = Shell.run("/usr/bin/ditto", [target, tmpBackup], timeout: 180)
            if bk.status == 0 {
                try? fm.removeItem(atPath: backupPath)
                try? fm.moveItem(atPath: tmpBackup, toPath: backupPath)
                if !backupMetaPath.isEmpty {
                    _ = JSONFile.write(backupMetaPath, ["version": currentVersion, "savedAt": ISO8601DateFormatter().string(from: Date()), "source": "native-app-update"], permissions: 0o600)
                }
            } else {
                try? fm.removeItem(atPath: tmpBackup)
            }
        }
        // 原子替换：旧版本改名 .old-<ts> → 新版本复制到位 → 删除旧版本；任一步失败恢复旧版本
        let oldPath = target + ".old-\(Int(Date().timeIntervalSince1970))"
        var hadOld = false
        if fm.fileExists(atPath: target) {
            do {
                try fm.moveItem(atPath: target, toPath: oldPath)
                hadOld = true
            } catch {
                return InstallResult(ok: false, reason: "无法替换旧版本：" + error.localizedDescription, targetPath: "")
            }
        }
        let cp = Shell.run("/usr/bin/ditto", [appPath, target], timeout: 240)
        if cp.status != 0 {
            if hadOld { try? fm.removeItem(atPath: target); try? fm.moveItem(atPath: oldPath, toPath: target) }
            return InstallResult(ok: false, reason: "复制新版本失败：" + String((cp.stderr.isEmpty ? cp.stdout : cp.stderr).prefix(160)), targetPath: "")
        }
        if hadOld { try? fm.removeItem(atPath: oldPath) }
        return InstallResult(ok: true, reason: "", targetPath: target)
    }
}

// MARK: - 带进度的下载器（URLSession delegate + 信号量同步封装，供后台队列调用）

final class AppUpdateDownloader: NSObject, URLSessionDownloadDelegate {
    private let dest: URL
    private let onProgress: (Double, Int64) -> Void
    private let lock = NSLock()
    private let sem = DispatchSemaphore(value: 0)
    private var result: Result<URL, Error>?
    private var session: URLSession?

    init(dest: URL, onProgress: @escaping (Double, Int64) -> Void) {
        self.dest = dest
        self.onProgress = onProgress
        super.init()
    }

    func run(url: URL, timeout: TimeInterval = 900, proxyPort: Int? = nil) -> Result<URL, Error> {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 30
        cfg.timeoutIntervalForResource = timeout
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        AppUpdater.applyLocalProxy(cfg, port: proxyPort)
        let q = OperationQueue()
        q.maxConcurrentOperationCount = 1
        let s = URLSession(configuration: cfg, delegate: self, delegateQueue: q)
        session = s
        var req = URLRequest(url: url)
        req.setValue("iMrocket", forHTTPHeaderField: "User-Agent")
        s.downloadTask(with: req).resume()
        if sem.wait(timeout: .now() + timeout + 5) == .timedOut {
            s.invalidateAndCancel()
            return .failure(NSError(domain: "iMrocket.AppUpdater", code: -1, userInfo: [NSLocalizedDescriptionKey: "下载超时"]))
        }
        s.finishTasksAndInvalidate()
        lock.lock(); defer { lock.unlock() }
        return result ?? .failure(NSError(domain: "iMrocket.AppUpdater", code: -2, userInfo: [NSLocalizedDescriptionKey: "下载未完成"]))
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard totalBytesExpectedToWrite > 0 else { return }
        let pct = min(100, max(0, Double(totalBytesWritten) / Double(totalBytesExpectedToWrite) * 100))
        onProgress(pct, totalBytesWritten)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        do {
            let fm = FileManager.default
            try fm.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? fm.removeItem(at: dest)
            try fm.moveItem(at: location, to: dest)
            lock.lock(); result = .success(dest); lock.unlock()
        } catch {
            lock.lock(); result = .failure(error); lock.unlock()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error = error {
            lock.lock()
            if result == nil { result = .failure(error) }
            lock.unlock()
        }
        sem.signal()
    }
}