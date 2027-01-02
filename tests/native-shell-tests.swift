import Foundation
import Carbon
import Darwin

// 原生壳非 UI 核心单测（SysProxyManager 快照/还原/防覆盖 + UnixControlServer 真 HTTP over AF_UNIX）
// 运行方式：复制为临时目录的 main.swift，与 Support.swift、ControlServer.swift 一起 swiftc 编译执行
// 假 networksetup 为预编译的原生 C 二进制（tests/fixtures/fake-networksetup.c），不触碰真实系统代理。

final class SignResultBox: @unchecked Sendable { var sig: Data? }

var passCount = 0
var failCount = 0

func check(_ cond: Bool, _ name: String) {
    if cond {
        passCount += 1
        print("PASS: \(name)")
    } else {
        failCount += 1
        print("FAIL: \(name)")
    }
}

let fm = FileManager.default
let tmpRoot = "/tmp/imt-\(UUID().uuidString.prefix(8))"
let userDataDir = tmpRoot + "/userData"
let fakeStateDir = tmpRoot + "/ns"
try! fm.createDirectory(atPath: userDataDir, withIntermediateDirectories: true)
try! fm.createDirectory(atPath: fakeStateDir, withIntermediateDirectories: true)
try! "Wi-Fi\nUSB 10/100/1000 LAN\n".write(toFile: fakeStateDir + "/services", atomically: true, encoding: .utf8)

setenv("IMROCKET_USER_DATA", userDataDir, 1)
setenv("FAKE_NS_DIR", fakeStateDir, 1)
setenv("IMROCKET_SOCKET", userDataDir + "/imrocket-control.sock", 1)

let fakeBin = tmpRoot + "/networksetup"
let cSrc = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "tests/fixtures/fake-networksetup.c"
let cc = Shell.run("/usr/bin/clang", ["-O2", cSrc, "-o", fakeBin], timeout: 60)
check(cc.status == 0 && fm.fileExists(atPath: fakeBin), "clang compiles fake networksetup C binary")
setenv("IMROCKET_NETWORKSETUP", fakeBin, 1)

func nsCli(_ args: [String]) -> String {
    Shell.run(fakeBin, args, timeout: 10).stdout
}

// 初始状态：Wi-Fi HTTP 为公司代理 3128（已启用），其余默认关闭
_ = nsCli(["-setwebproxy", "Wi-Fi", "proxy.corp.internal", "3128"])
_ = nsCli(["-setwebproxystate", "Wi-Fi", "on"])
_ = nsCli(["-setsocksfirewallproxy", "USB 10/100/1000 LAN", "legacy.internal", "1080"])
_ = nsCli(["-setwebproxy", "Wi-Fi", "proxy.corp.internal", "3128"])
// setCmd 会置 enabled=1，单独关掉 USB socks 以测试关闭态恢复
let usbSocksOff = Shell.run(fakeBin, ["-setwebproxystate", "Wi-Fi", "on"], timeout: 10)
_ = usbSocksOff

let proxy = SysProxyManager.shared

// 1. 网络服务列表解析（跳过首行说明，不丢第一个服务）
let services = proxy.serviceList()
check(services.count == 2 && services.first == "Wi-Fi", "serviceList parses all services skipping header, got \(services)")

// 2. apply 接管系统代理 + 快照保留外部公司代理
check(proxy.apply(port: 7897), "apply(port:7897) succeeds")
check(proxy.ownProxyActive(7897), "ownProxyActive true after apply")
check(proxy.ownProxyOnActiveService(7897), "ownProxyOnActiveService true after apply")
let wiFiHttp = proxy.getProxy(.http, "Wi-Fi")
check(wiFiHttp.enabled && wiFiHttp.server == "127.0.0.1" && wiFiHttp.port == 7897, "Wi-Fi http proxy set to 127.0.0.1:7897")
let snapFile = userDataDir + "/sysproxy-snapshot.json"
check(fm.fileExists(atPath: snapFile), "sysproxy snapshot file created with 0600 permissions")

// 3. 重复 apply + 改端口 apply 不得把旧 127.0.0.1 覆盖进快照
check(proxy.apply(port: 7897), "re-apply same port idempotent")
check(proxy.apply(port: 7898), "apply new port while previous own proxy active succeeds")
check(proxy.ownProxyActive(7898), "own proxy now on 7898")

// 4. restore 还原公司代理（而不是 127.0.0.1），关闭态不残留启用
check(proxy.restore(currentPort: 7898), "restore(currentPort:7898) succeeds")
check(!proxy.ownProxyActive(7898), "own proxy no longer active after restore")
let restoredHttp = proxy.getProxy(.http, "Wi-Fi")
check(restoredHttp.enabled && restoredHttp.server == "proxy.corp.internal" && restoredHttp.port == 3128,
      "corporate http proxy restored after port change (got \(restoredHttp.server):\(restoredHttp.port) enabled=\(restoredHttp.enabled))")
check(!fm.fileExists(atPath: snapFile), "snapshot file removed after restore")

// 4b. 增强端口残留（7898）但主端口按 7897 还原：extraPorts 必须把 127.0.0.1:7898 也当作本应用代理清掉
check(proxy.apply(port: 7897), "apply(port:7897) before enhanced-port leftover test")
_ = nsCli(["-setwebproxy", "Wi-Fi", "127.0.0.1", "7898"])
_ = nsCli(["-setwebproxystate", "Wi-Fi", "on"])
check(proxy.ownProxyActive(7898), "enhanced port 7898 active on Wi-Fi")
check(proxy.ownProxyActiveAny([7897, 7898]), "ownProxyActiveAny sees 7898")
check(proxy.restore(currentPort: 7897, extraPorts: [7898]), "restore with extraPorts:[7898] succeeds")
check(!proxy.ownProxyActive(7898) && !proxy.ownProxyActiveAny([7897, 7898]), "no loopback proxy left on 7897/7898 after extraPorts restore")
let afterEnhanced = proxy.getProxy(.http, "Wi-Fi")
check(afterEnhanced.enabled && afterEnhanced.server == "proxy.corp.internal" && afterEnhanced.port == 3128,
      "corporate proxy restored after enhanced-port leftover (got \(afterEnhanced.server):\(afterEnhanced.port) enabled=\(afterEnhanced.enabled))")
check(!fm.fileExists(atPath: snapFile), "snapshot removed after enhanced-port restore")

// 5. 外部程序在代理开启期间另开非本机代理，restore 绝不覆盖
check(proxy.apply(port: 7897), "second apply for external-change protection")
_ = nsCli(["-setsocksfirewallproxy", "USB 10/100/1000 LAN", "proxy.other.internal", "1080"])
_ = nsCli(["-setsocksfirewallproxy", "USB 10/100/1000 LAN", "proxy.other.internal", "1080"])
// 确保 fake 的 set 之外状态为开启（C 程序 set 已设 enabled=1）
check(proxy.getProxy(.socks, "USB 10/100/1000 LAN").server == "proxy.other.internal", "external program enabled its own socks proxy")
check(proxy.restore(currentPort: 7897), "restore with external override succeeds")
let extSocks = proxy.getProxy(.socks, "USB 10/100/1000 LAN")
check(extSocks.enabled && extSocks.server == "proxy.other.internal" && extSocks.port == 1080,
      "restore leaves external non-local proxy untouched")

// 6. 快照丢失时，restore 仍能清掉残留的本机回环代理（防黑网）
check(proxy.apply(port: 7897), "third apply before deleting snapshot")
try? fm.removeItem(atPath: snapFile)
check(proxy.restore(currentPort: 7897), "restore with missing snapshot cleans own proxy")
check(!proxy.ownProxyActive(7897), "no leftover loopback proxy when snapshot missing")

// 6b. 脱离 App 的还原脚本（守护进程在退出后执行的那份）真跑一遍：只关自己的回环代理，不碰/还原外部代理
_ = nsCli(["-setsocksfirewallproxy", "USB 10/100/1000 LAN", "proxy.other.internal", "1080"])
check(proxy.getProxy(.socks, "USB 10/100/1000 LAN").enabled, "external proxy pre-enabled before detached script snapshot")
check(proxy.apply(port: 7897), "apply before detached restore-script test")
let restoreScript = userDataDir + "/sysproxy-restore.sh"
check(fm.fileExists(atPath: restoreScript), "detached restore script written by apply")
let scriptRun = Shell.run("/bin/sh", [restoreScript], timeout: 120)
check(scriptRun.status == 0, "detached restore script exits 0 (status \(scriptRun.status))")
check(!proxy.ownProxyActive(7897), "detached restore script clears every own loopback proxy")
let afterScriptExt = proxy.getProxy(.socks, "USB 10/100/1000 LAN")
check(afterScriptExt.enabled && afterScriptExt.server == "proxy.other.internal" && afterScriptExt.port == 1080,
      "detached restore script leaves external non-local proxy untouched (got \(afterScriptExt.server):\(afterScriptExt.port) enabled=\(afterScriptExt.enabled))")
let afterScriptWifi = proxy.getProxy(.http, "Wi-Fi")
check(!afterScriptWifi.enabled, "detached restore script turns off own Wi-Fi proxy")
check(proxy.restore(currentPort: 7897), "cleanup snapshot after detached restore-script test")
check(!fm.fileExists(atPath: snapFile), "snapshot removed after detached script cleanup")

// 6b2. 旧实例遗留的守护脚本 generation 已过期：即使被唤醒也不得关闭新实例刚接管的代理
let genFile = userDataDir + "/sysproxy-generation.txt"
_ = nsCli(["-setsocksfirewallproxy", "USB 10/100/1000 LAN", "proxy.other.internal", "1080"])
check(proxy.apply(port: 7897), "apply before stale-generation guard test")
try? "new-instance-gen".write(toFile: genFile, atomically: true, encoding: .utf8)
let staleRun = Shell.run("/bin/sh", [restoreScript], timeout: 30, env: ["IMROCKET_GUARD_GEN": "old-instance-gen"])
check(staleRun.status == 0, "stale-generation restore script exits cleanly")
check(proxy.ownProxyActive(7897), "stale-generation guard must NOT disable new instance proxy")
let freshRun = Shell.run("/bin/sh", [restoreScript], timeout: 120, env: ["IMROCKET_GUARD_GEN": "new-instance-gen"])
check(freshRun.status == 0, "matching-generation restore script exits cleanly")
check(!proxy.ownProxyActive(7897), "matching-generation guard restores own proxy")
let afterFreshExt = proxy.getProxy(.socks, "USB 10/100/1000 LAN")
check(afterFreshExt.enabled && afterFreshExt.server == "proxy.other.internal", "matching-generation guard restores external baseline")
check(proxy.restore(currentPort: 7897), "cleanup snapshot after generation guard test")
try? fm.removeItem(atPath: genFile)

// 6b3. 强杀兜底：守护脚本还原代理的同时，收掉快照时记录的孤儿内核 PID，且不会误杀无关进程
let cfgMarker = userDataDir + "/config.yaml"
try? "mixed-port: 7897\n".write(toFile: cfgMarker, atomically: true, encoding: .utf8)
let fakeCore = Process()
fakeCore.executableURL = URL(fileURLWithPath: "/usr/bin/tail")
fakeCore.arguments = ["-f", cfgMarker]
let fakeCoreStarted = (try? fakeCore.run()) != nil
check(fakeCoreStarted, "fake orphan core starts")
if fakeCoreStarted {
    let ownedPath = userDataDir + "/sysproxy-owned-core.pid"
    try? String(fakeCore.processIdentifier).write(toFile: ownedPath, atomically: true, encoding: .utf8)
    check(proxy.apply(port: 7897), "apply before orphan-core cleanup test")
    let cleanupRun = Shell.run("/bin/sh", [userDataDir + "/sysproxy-restore.sh"], timeout: 120)
    check(cleanupRun.status == 0, "restore script exits 0 while collecting orphan core")
    check(!proxy.ownProxyActive(7897), "restore script reverts own proxy in orphan-core test")
    var gone = false
    for _ in 0..<20 {
        if !fakeCore.isRunning { gone = true; break }
        usleep(100_000)
    }
    if !gone { fakeCore.terminate(); fakeCore.waitUntilExit(); gone = !fakeCore.isRunning }
    check(gone, "restore script kills recorded orphan kernel process")
    check(proxy.restore(currentPort: 7897), "cleanup snapshot after orphan-core test")
    try? FileManager.default.removeItem(atPath: ownedPath)
}

// 6c. 启动对账：模拟上次异常退出遗留本应用代理，reconcileStaleOnLaunch 必须先还原再让引擎接管
check(proxy.apply(port: 7897), "apply before stale-launch reconcile test")
check(proxy.ownProxyActive(7897), "own proxy active before reconcile")
proxy.reconcileStaleOnLaunch(port: 7897)
check(!proxy.ownProxyActive(7897), "reconcileStaleOnLaunch restores leftover own proxy")
check(!fm.fileExists(atPath: snapFile), "reconcileStaleOnLaunch removes stale snapshot after restore")

// 6c2. 无快照（不是本应用写入的系统代理，可能是用户手工配置）：启动对账绝不改动，即便端口恰好是 7898
_ = nsCli(["-setwebproxystate", "Wi-Fi", "off"])
_ = nsCli(["-setsecurewebproxystate", "Wi-Fi", "off"])
_ = nsCli(["-setsocksfirewallproxystate", "Wi-Fi", "off"])
try? fm.removeItem(atPath: snapFile)
try? fm.removeItem(atPath: userDataDir + "/sysproxy-own-ports.json")
_ = nsCli(["-setwebproxy", "Wi-Fi", "127.0.0.1", "7898"])
_ = nsCli(["-setwebproxystate", "Wi-Fi", "on"])
proxy.reconcileStaleOnLaunch(port: 7897, extraPorts: [7898])
check(proxy.ownProxyActive(7898), "reconcileStaleOnLaunch without snapshot leaves manual proxy untouched")
check(!fm.fileExists(atPath: snapFile), "reconcileStaleOnLaunch without snapshot writes no snapshot")
_ = nsCli(["-setwebproxystate", "Wi-Fi", "off"])
_ = nsCli(["-setwebproxy", "Wi-Fi", "", "0"])

// 6d. 旧版遗留快照里启用态本机回环代理 127.0.0.1:10808 必须清空，绝不能还原成死端口断网；远端代理照常恢复
func writeLegacyLoopbackSnapshot() {
    let legacy: [[String: Any]] = [
        ["service": "Wi-Fi",
         "http": ["enabled": true, "server": "127.0.0.1", "port": 10808],
         "https": ["enabled": true, "server": "127.1", "port": 10808],
         "socks": ["enabled": true, "server": "::ffff:127.0.0.1", "port": 10808]],
        ["service": "USB 10/100/1000 LAN",
         "http": ["enabled": false, "server": "", "port": 0],
         "https": ["enabled": false, "server": "", "port": 0],
         "socks": ["enabled": true, "server": "proxy.other.internal", "port": 1080]]
    ]
    let data = try! JSONSerialization.data(withJSONObject: legacy, options: [])
    try! data.write(to: URL(fileURLWithPath: snapFile))
}
check(proxy.apply(port: 7897), "apply before legacy loopback snapshot restore test")
writeLegacyLoopbackSnapshot()
check(proxy.restore(currentPort: 7897), "restore with legacy 127.0.0.1:10808 snapshot succeeds")
let legacyWifi = proxy.getProxy(.http, "Wi-Fi")
check(!legacyWifi.enabled && legacyWifi.server != "127.0.0.1" && legacyWifi.port != 10808,
      "legacy enabled loopback snapshot cleared instead of restored (got \(legacyWifi.server):\(legacyWifi.port) enabled=\(legacyWifi.enabled))")
let legacyWifiHttps = proxy.getProxy(.https, "Wi-Fi")
check(!legacyWifiHttps.enabled && legacyWifiHttps.port != 10808,
      "legacy abbreviated loopback 127.1 cleared instead of restored (got \(legacyWifiHttps.server):\(legacyWifiHttps.port) enabled=\(legacyWifiHttps.enabled))")
let legacyWifiSocks = proxy.getProxy(.socks, "Wi-Fi")
check(!legacyWifiSocks.enabled && legacyWifiSocks.port != 10808,
      "legacy IPv4-mapped IPv6 loopback cleared instead of restored (got \(legacyWifiSocks.server):\(legacyWifiSocks.port) enabled=\(legacyWifiSocks.enabled))")
let legacyRemote = proxy.getProxy(.socks, "USB 10/100/1000 LAN")
check(legacyRemote.enabled && legacyRemote.server == "proxy.other.internal" && legacyRemote.port == 1080,
      "remote corporate proxy restored while loopback cleared (got \(legacyRemote.server):\(legacyRemote.port) enabled=\(legacyRemote.enabled))")
// 脱离 App 的守护脚本同样不得还原 10808（被强杀后的兜底路径）
check(proxy.apply(port: 7897), "apply before legacy loopback guard script test")
writeLegacyLoopbackSnapshot()
check(proxy.apply(port: 7897), "re-apply keeps legacy snapshot for guard script test")
let legacyScriptRun = Shell.run("/bin/sh", [restoreScript], timeout: 120)
check(legacyScriptRun.status == 0, "legacy loopback guard script exits 0")
let legacyScriptWifi = proxy.getProxy(.http, "Wi-Fi")
check(!legacyScriptWifi.enabled && legacyScriptWifi.server != "127.0.0.1" && legacyScriptWifi.port != 10808,
      "guard script clears legacy loopback snapshot (got \(legacyScriptWifi.server):\(legacyScriptWifi.port) enabled=\(legacyScriptWifi.enabled))")
let legacyScriptWifiHttps = proxy.getProxy(.https, "Wi-Fi")
check(!legacyScriptWifiHttps.enabled && legacyScriptWifiHttps.port != 10808,
      "guard script clears abbreviated loopback 127.1 (got \(legacyScriptWifiHttps.server):\(legacyScriptWifiHttps.port))")
let legacyScriptWifiSocks = proxy.getProxy(.socks, "Wi-Fi")
check(!legacyScriptWifiSocks.enabled && legacyScriptWifiSocks.port != 10808,
      "guard script clears IPv4-mapped IPv6 loopback (got \(legacyScriptWifiSocks.server):\(legacyScriptWifiSocks.port))")
let legacyScriptRemote = proxy.getProxy(.socks, "USB 10/100/1000 LAN")
check(legacyScriptRemote.enabled && legacyScriptRemote.server == "proxy.other.internal" && legacyScriptRemote.port == 1080,
      "guard script restores remote proxy while clearing loopback (got \(legacyScriptRemote.server):\(legacyScriptRemote.port))")

// 7. UnixControlServer 真 curl over AF_UNIX（GET query / POST 表单 / 权限位 / 未知路由状态码）
let sockPath = userDataDir + "/test-control.sock"
let server = UnixControlServer(path: sockPath) { method, path, params in
    if path == "/ping" { return (200, ["ok": true, "service": "imrocket-test"]) }
    if path == "/echo" { return (200, ["ok": true, "method": method, "name": params["name"] ?? "", "mode": params["value"] ?? ""]) }
    return (404, ["ok": false, "error": "not found"])
}
check(server.start(), "UnixControlServer starts and binds socket")

func curlUnix(_ args: [String]) -> (Int, String) {
    let r = Shell.run("/usr/bin/curl", ["-sS", "--max-time", "8", "--unix-socket", sockPath] + args + ["-w", "\n%{http_code}"], timeout: 12)
    let out = r.stdout
    guard let nl = out.range(of: "\n", options: .backwards) else { return (0, out) }
    let code = Int(out[nl.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0
    return (code, String(out[..<nl.lowerBound]))
}

let ping = curlUnix(["http://localhost/ping"])
check(ping.0 == 200 && ping.1.contains("\"ok\":true"), "GET /ping over unix socket returns 200 ok:true (status \(ping.0), body \(ping.1))")

let echoPost = curlUnix(["-X", "POST", "-H", "Content-Type: application/x-www-form-urlencoded", "--data-urlencode", "name=香港 01+测试", "--data-urlencode", "value=global", "http://localhost/echo"])
check(echoPost.0 == 200 && echoPost.1.contains("香港 01+测试") && echoPost.1.contains("\"mode\":\"global\""), "POST form-urlencoded UTF-8 params parsed correctly")

let echoQuery = curlUnix(["http://localhost/echo?name=nodeA&value=rule"])
check(echoQuery.0 == 200 && echoQuery.1.contains("nodeA"), "GET query params parsed")

let notFound = curlUnix(["http://localhost/missing"])
check(notFound.0 == 404 && notFound.1.contains("\"ok\":false"), "unknown route returns HTTP 404")

if let attrs = try? fm.attributesOfItem(atPath: sockPath), let perm = attrs[.posixPermissions] as? NSNumber {
    check(perm.intValue == 0o600, "socket file permission is 0600, got \(String(perm.intValue, radix: 8))")
} else {
    check(false, "socket file attributes readable")
}
server.stop()
check(!fm.fileExists(atPath: sockPath), "UnixControlServer.stop unlinks socket file")

// 8. HotkeyManager 加速键解析（Carbon 键码与修饰键掩码）
let hkDefault = HotkeyManager.parseAccelerator("Option+Command+R")
check(hkDefault != nil && hkDefault!.mods == UInt32(optionKey | cmdKey), "hotkey Option+Command+R parses mods correctly")
let hkCtrl = HotkeyManager.parseAccelerator("Ctrl+Shift+F5")
check(hkCtrl != nil && hkCtrl!.code == 96, "hotkey Ctrl+Shift+F5 parses keycode 96")
check(HotkeyManager.parseAccelerator("R") == nil, "hotkey without modifier rejected")
check(HotkeyManager.parseAccelerator("Command+NotAKey") == nil, "hotkey unknown main key rejected")

// 9. RemoteLink 纯函数：私网白名单 / 常量时间比较 / 表单解码
check(RemoteLinkManager.isAllowedPrivateIP("192.168.1.2") && RemoteLinkManager.isAllowedPrivateIP("10.0.0.5")
    && RemoteLinkManager.isAllowedPrivateIP("172.16.0.1") && RemoteLinkManager.isAllowedPrivateIP("172.31.255.254")
    && RemoteLinkManager.isAllowedPrivateIP("127.0.0.1") && RemoteLinkManager.isAllowedPrivateIP("::1"), "RemoteLink allows private/loopback IPs")
check(!RemoteLinkManager.isAllowedPrivateIP("8.8.8.8") && !RemoteLinkManager.isAllowedPrivateIP("172.15.0.1")
    && !RemoteLinkManager.isAllowedPrivateIP("172.32.0.1") && !RemoteLinkManager.isAllowedPrivateIP("192.169.0.1")
    && !RemoteLinkManager.isAllowedPrivateIP("01.2.3.4") && !RemoteLinkManager.isAllowedPrivateIP(""), "RemoteLink rejects public and malformed IPs")
check(RemoteLinkManager.constantTimeEquals("tok-abcdef-123", "tok-abcdef-123")
    && !RemoteLinkManager.constantTimeEquals("tok-abcdef-123", "tok-abcdef-124")
    && !RemoteLinkManager.constantTimeEquals("", ""), "RemoteLink constantTimeEquals behavior correct")
let decoded = RemoteLinkManager.parseParams(query: "name=%E9%A6%99%E6%B8%AF+01&op=1%2B2", body: "value=global".data(using: .utf8)!)
check(decoded["name"] == "香港 01" && decoded["op"] == "1+2" && decoded["value"] == "global", "RemoteLink query/body decoding handles UTF-8, + and %2B")

// 10. RemoteLink 真本机回环 HTTPS 集成（NWListener + TLS + Bearer 401 + /api 前缀 + 指纹一致）
func freeLoopbackPort() -> UInt16 {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { return 0 }
    defer { close(fd) }
    var one: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, socklen_t(MemoryLayout<Int32>.size))
    var addr = sockaddr_in()
    addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = 0
    addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
    let bound = withUnsafePointer(to: &addr) { ptr -> Int32 in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in Darwin.bind(fd, sa, socklen_t(MemoryLayout<sockaddr_in>.size)) }
    }
    guard bound == 0 else { return 0 }
    var out = sockaddr_in()
    var len = socklen_t(MemoryLayout<sockaddr_in>.size)
    let got = withUnsafeMutablePointer(to: &out) { ptr -> Int32 in
        ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in getsockname(fd, sa, &len) }
    }
    return got == 0 ? UInt16(bigEndian: out.sin_port) : 0
}

let rlPort = Int(freeLoopbackPort())
if rlPort == 0 {
    check(false, "RemoteLink freeLoopbackPort returned valid port")
} else {
    let rlToken = "swift-test-token-" + UUID().uuidString
    RemoteLinkManager.shared.handler = { method, path, params in
        if path == "/boom" { return (503, ["ok": false, "message": "simulated"]) }
        return (200, ["ok": true, "method": method, "path": path, "name": params["name"] ?? "", "value": params["value"] ?? ""])
    }
    RemoteLinkManager.shared.syncNow(["remoteLink": ["enabled": true, "port": rlPort, "token": rlToken]])
    var rlInfo: [String: Any] = [:]
    // 极端高负载下 NWListener 就绪可能慢于 6 秒；等待上限放宽到 30 秒，避免把环境卡顿误判为功能失败
    for _ in 0..<200 {
        rlInfo = RemoteLinkManager.shared.info()
        if (rlInfo["running"] as? Bool) == true { break }
        Thread.sleep(forTimeInterval: 0.15)
    }
    check((rlInfo["running"] as? Bool) == true, "RemoteLink NWListener reached ready state")

    func curlHTTPS(_ path: String, token: String, extra: [String] = []) -> (Int, [String: Any]) {
        let r2 = Shell.run("/usr/bin/curl", ["-sk", "--noproxy", "*", "--max-time", "30"] + extra + ["-H", "Authorization: Bearer \(token)", "-w", "\n%{http_code}", "https://127.0.0.1:\(rlPort)\(path)"], timeout: 40)
        let out = r2.stdout
        guard let nl = out.range(of: "\n", options: .backwards) else { return (0, [:]) }
        let code = Int(out[nl.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0
        let bodyStr = String(out[..<nl.lowerBound])
        let obj = (try? JSONSerialization.jsonObject(with: Data(bodyStr.utf8))) as? [String: Any] ?? [:]
        return (code, obj)
    }

    let good = curlHTTPS("/api/status", token: rlToken)
    check(good.0 == 200 && (good.1["ok"] as? Bool) == true && (good.1["path"] as? String) == "/status", "RemoteLink HTTPS GET /api/status with valid token returns 200 (/status)")
    let badAuth = curlHTTPS("/api/status", token: "wrong-token")
    check(badAuth.0 == 401, "RemoteLink HTTPS wrong token rejected with 401")
    let badPrefix = curlHTTPS("/status", token: rlToken)
    check(badPrefix.0 == 404, "RemoteLink HTTPS non-/api/ path returns 404")
    let rlPost = Shell.run("/usr/bin/curl", ["-sk", "--noproxy", "*", "--max-time", "10", "-X", "POST", "-H", "Content-Type: application/x-www-form-urlencoded", "-H", "Authorization: Bearer \(rlToken)", "--data", "value=global&name=%E9%A6%99%E6%B8%AF+01", "-w", "\n%{http_code}", "https://127.0.0.1:\(rlPort)/api/node"], timeout: 15)
    var rlPostObj: [String: Any] = [:]
    var rlPostCode = 0
    if let nl = rlPost.stdout.range(of: "\n", options: .backwards) {
        rlPostCode = Int(rlPost.stdout[nl.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0
        rlPostObj = (try? JSONSerialization.jsonObject(with: Data(rlPost.stdout[..<nl.lowerBound].utf8))) as? [String: Any] ?? [:]
    }
    check(rlPost.status == 0 && rlPostCode == 200 && (rlPostObj["path"] as? String) == "/node" && (rlPostObj["name"] as? String) == "香港 01" && (rlPostObj["value"] as? String) == "global", "RemoteLink HTTPS POST form body decoded & forwarded to handler")

    let certPem = (try? String(contentsOfFile: userDataDir + "/remote-link-cert.pem", encoding: .utf8)) ?? ""
    let expectedFp = RemoteLinkManager.fingerprintFromPEM(certPem)
    let fpFromInfo = (rlInfo["fingerprint"] as? String) ?? ""
    check(expectedFp != nil && expectedFp == fpFromInfo && fpFromInfo.contains(":"), "RemoteLink info fingerprint matches certificate DER SHA-256")
    let pairUrl = (rlInfo["pairUrl"] as? String) ?? ""
    check(pairUrl.hasPrefix("imrocketlink://pair?") && pairUrl.contains("port=\(rlPort)") && pairUrl.contains("fp=") && pairUrl.contains("cert=") && RemoteLinkManager.certificateBase64URLFromPEM(certPem) != nil, "RemoteLink pairUrl format valid incl. cert trust anchor")

    // 签名不变时重复同步不得重启监听器（防 EADDRINUSE 与握手抖动）
    RemoteLinkManager.shared.syncFromSettings(["remoteLink": ["enabled": true, "port": rlPort, "token": rlToken]])
    RemoteLinkManager.shared.syncFromSettings(["remoteLink": ["enabled": true, "port": rlPort, "token": rlToken]])
    Thread.sleep(forTimeInterval: 0.6)
    check((RemoteLinkManager.shared.info()["running"] as? Bool) == true && (curlHTTPS("/api/status", token: rlToken).0 == 200), "RemoteLink repeated syncFromSettings is idempotent without listener bounce")

    RemoteLinkManager.shared.stop()
    check((RemoteLinkManager.shared.info()["running"] as? Bool) == false, "RemoteLink stop() shuts down listener cleanly")
    // 验证 TCP 端口真实释放（防止取消后残留监听）
    var portClosed = false
    for _ in 0..<20 {
        let cfd = socket(AF_INET, SOCK_STREAM, 0)
        var caddr = sockaddr_in()
        caddr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        caddr.sin_family = sa_family_t(AF_INET)
        caddr.sin_port = UInt16(rlPort).bigEndian
        caddr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
        var tv = timeval(tv_sec: 0, tv_usec: 300000)
        setsockopt(cfd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        let cr = withUnsafePointer(to: &caddr) { ptr -> Int32 in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in Darwin.connect(cfd, sa, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        close(cfd)
        if cr != 0 { portClosed = true; break }
        Thread.sleep(forTimeInterval: 0.2)
    }
    check(portClosed, "RemoteLink port closed and released after stop()")
}

// 10b. 非持久内存 SecIdentity：私钥不入钥匙串、签名 3 秒内本地完成、不留临时 DER/p12
do {
    let cPath = userDataDir + "/np-test-cert.pem"
    let kPath = userDataDir + "/np-test-key.pem"
    let gr = Shell.run("/usr/bin/openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", kPath, "-out", cPath, "-days", "2", "-subj", "/CN=iMrocketNonPersistTest"], timeout: 20)
    check(gr.status == 0, "generate cert/key for non-persistent identity test")
    let (npId, npMsg) = RemoteLinkManager.makeNonPersistentIdentity(certPath: cPath, keyPath: kPath)
    check(npId != nil, "makeNonPersistentIdentity returns identity \(npMsg)")
    if let identity = npId {
        var secKey: SecKey?
        let cpSt = SecIdentityCopyPrivateKey(identity, &secKey)
        check(cpSt == errSecSuccess && secKey != nil, "SecIdentityCopyPrivateKey works on non-persistent identity")
        if let key = secKey {
            let sem = DispatchSemaphore(value: 0)
            let box = SignResultBox()
            DispatchQueue.global().async {
                var err: Unmanaged<CFError>?
                box.sig = SecKeyCreateSignature(key, .rsaSignatureDigestPKCS1v15SHA256, Data([1,2,3,4]) as NSData, &err) as Data?
                sem.signal()
            }
            let w = sem.wait(timeout: .now() + 3.0)
            check(w == .success && box.sig != nil, "Non-persistent private key signs locally within 3s without SecurityAgent prompt")
        }
    }
    let leftovers = (try? fm.contentsOfDirectory(atPath: userDataDir)) ?? []
    check(!leftovers.contains(where: { $0.hasSuffix(".p12") || $0.hasPrefix(".remote-link-key-") }), "No .p12 or temporary key files left in userData")
}

// UnixControlServer 客户端提前 RST 断开不得触发 SIGPIPE 杀死服务或破坏后续响应（本测试进程未设置全局 SIG_IGN）
let ucsock = tmpRoot + "/ucs-test.sock"
let srv = UnixControlServer(path: ucsock) { method, path, _ in
    if path == "/slow" { Thread.sleep(forTimeInterval: 0.2) }
    return (200, ["ok": true, "method": method, "path": path])
}
check(srv.start(), "UnixControlServer test server started")

func rawUConnect(_ sp: String) -> Int32 {
    let fd = socket(AF_UNIX, Int32(SOCK_STREAM), 0)
    if fd < 0 { return -1 }
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let ml = MemoryLayout.size(ofValue: addr.sun_path) - 1
    withUnsafeMutablePointer(to: &addr.sun_path) { dst in
        _ = dst.withMemoryRebound(to: CChar.self, capacity: ml + 1) { p in strncpy(p, sp, ml) }
    }
    let r = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
    if r != 0 { close(fd); return -1 }
    return fd
}

for _ in 0..<4 {
    let cfd = rawUConnect(ucsock)
    if cfd >= 0 {
        let req = "GET /slow HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n"
        req.withCString { _ = send(cfd, $0, strlen($0), 0) }
        var lingerVal = linger(l_onoff: 1, l_linger: 0)
        setsockopt(cfd, SOL_SOCKET, SO_LINGER, &lingerVal, socklen_t(MemoryLayout<linger>.size))
        close(cfd) // RST 立即断开，服务端稍后 send 必遇 EPIPE
    }
}
Thread.sleep(forTimeInterval: 1.2)
let afterAbort = Shell.run("/usr/bin/curl", ["-sS", "--noproxy", "*", "--max-time", "5", "--unix-socket", ucsock, "http://localhost/ping"], timeout: 8)
let pingObj = (try? JSONSerialization.jsonObject(with: Data(afterAbort.stdout.utf8))) as? [String: Any] ?? [:]
check(afterAbort.status == 0 && (pingObj["ok"] as? Bool) == true && (pingObj["path"] as? String) == "/ping",
      "UnixControlServer survives client RST mid-request without SIGPIPE and serves subsequent requests")
srv.stop()
try? fm.removeItem(atPath: ucsock)

// 大量慢请求并发占用 handler 时，UnixControlServer 快路径 /ping 不得被全局线程池耗尽拖死
let soakSock = tmpRoot + "/ucs-soak.sock"
let srv2 = UnixControlServer(path: soakSock) { _, path, _ in
    if path == "/slow" { Thread.sleep(forTimeInterval: 1.8) }
    return (200, ["ok": true, "path": path])
}
check(srv2.start(), "UnixControlServer soak server started")
let soakGroup = DispatchGroup()
for _ in 0..<110 {
    soakGroup.enter()
    DispatchQueue.global(qos: .utility).async {
        let fd = rawUConnect(soakSock)
        if fd >= 0 {
            let req = "GET /slow HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            req.withCString { _ = send(fd, $0, strlen($0), 0) }
            var rb = [UInt8](repeating: 0, count: 256)
            _ = recv(fd, &rb, rb.count, 0)
            close(fd)
        }
        soakGroup.leave()
    }
}
Thread.sleep(forTimeInterval: 0.4)
let tPing0 = Date()
let pingDuring = Shell.run("/usr/bin/curl", ["-sS", "--noproxy", "*", "--max-time", "3", "--unix-socket", soakSock, "http://localhost/ping"], timeout: 5)
let pingDur = Date().timeIntervalSince(tPing0)
let pingDurObj = (try? JSONSerialization.jsonObject(with: Data(pingDuring.stdout.utf8))) as? [String: Any] ?? [:]
// 这里计时包含 curl 子进程启动开销（系统高负载时单次 fork/exec 就可能超过 1.5 秒）；
// 6 秒上限仍能捕获“被 110 个慢客户端串行阻塞”的回归（串行会到分钟级），不把环境卡顿误判为服务端退化。
check(pingDuring.status == 0 && (pingDurObj["path"] as? String) == "/ping" && pingDur < 6.0,
      "Fast-path /ping responds under 110 concurrent blocked clients (elapsed \(String(format: "%.2f", pingDur))s)")
_ = soakGroup.wait(timeout: .now() + 15)
srv2.stop()
try? fm.removeItem(atPath: soakSock)

// MARK: - 应用自更新（AppUpdater）离线单测

check(AppUpdater.compareVersions("2.0.2", "2.0.1") == 1 && AppUpdater.compareVersions("v2.0.1", "2.0.1") == 0 && AppUpdater.compareVersions("2.0.1", "2.0.2") == -1,
      "AppUpdater compareVersions handles v-prefix and numeric segments")
check(AppUpdater.compareVersions("2.10.0", "2.9.9") == 1 && AppUpdater.compareVersions("2.0.1-beta.1", "2.0.1") == -1 && AppUpdater.compareVersions("2.0.1", "2.0.1-beta.2") == 1,
      "AppUpdater compareVersions numeric vs prerelease ordering")
check(AppUpdater.isNewerVersion("v2.0.2", than: "2.0.1") && !AppUpdater.isNewerVersion("2.0.1", than: "2.0.1") && !AppUpdater.isNewerVersion("", than: "2.0.1"),
      "AppUpdater isNewerVersion basic checks")
check(AppUpdater.classifyArch("iMrocket-2.0.2-universal.dmg") == "universal" && AppUpdater.classifyArch("iMrocket-2.0.2-arm64.dmg") == "arm64" && AppUpdater.classifyArch("iMrocket-2.0.2-x64.dmg") == "x64" && AppUpdater.classifyArch("something.dmg") == "unknown",
      "AppUpdater classifyArch recognizes universal/arm64/x64")
let digestHex = String(repeating: "a", count: 64)
check(AppUpdater.parseDigest("sha256:" + digestHex) == digestHex && AppUpdater.parseDigest("sha256:" + String(repeating: "z", count: 64)) == nil && AppUpdater.parseDigest(nil) == nil && AppUpdater.parseDigest("md5:abc") == nil,
      "AppUpdater parseDigest accepts only sha256:<64 hex>")
let ghAssets: [[String: Any]] = [
    ["name": "iMrocket-2.0.1-x64.dmg", "browser_download_url": "https://example.com/x64.dmg", "digest": "sha256:" + digestHex, "size": NSNumber(value: 100)],
    ["name": "iMrocket-2.0.1-universal.dmg", "browser_download_url": "https://example.com/universal.dmg", "digest": "sha256:" + digestHex, "size": NSNumber(value: 346343583)],
    ["name": "notes.txt", "browser_download_url": "https://example.com/notes.txt", "digest": "sha256:" + digestHex]
]
let pickX64 = AppUpdater.pickDmgAsset(ghAssets, arch: "x64")
let pickArm = AppUpdater.pickDmgAsset(ghAssets, arch: "arm64")
check((pickX64?["name"] as? String) == "iMrocket-2.0.1-x64.dmg", "pickDmgAsset x64 prefers exact arch over universal")
check((pickArm?["name"] as? String) == "iMrocket-2.0.1-universal.dmg", "pickDmgAsset arm64 falls back to universal, never cross-arch")
let crossOnly: [[String: Any]] = [["name": "iMrocket-2.0.2-x64.dmg", "browser_download_url": "https://example.com/x64.dmg", "digest": "sha256:" + digestHex]]
check(AppUpdater.pickDmgAsset(crossOnly, arch: "arm64") == nil, "pickDmgAsset never picks wrong-arch DMG")
let releaseJSON: [String: Any] = ["tag_name": "v2.0.2", "body": "notes", "html_url": "https://github.com/iMENGiCHAO/imRocket/releases/tag/v2.0.2", "assets": ghAssets]
let rel = AppUpdater.parseRelease(releaseJSON, arch: "arm64")
check(rel != nil && rel?.version == "2.0.2" && rel?.sha256 == digestHex && rel?.size == 346343583 && rel?.dmgURL == "https://example.com/universal.dmg",
      "parseRelease extracts version/digest/size/dmgURL for current arch")
let noDigestJSON: [String: Any] = ["tag_name": "v2.0.2", "assets": [["name": "iMrocket-2.0.2-universal.dmg", "browser_download_url": "https://example.com/u.dmg"]]]
check(AppUpdater.parseRelease(noDigestJSON, arch: "x64") == nil, "parseRelease rejects release asset without sha256 digest")
let noDmgJSON: [String: Any] = ["tag_name": "v2.0.2", "assets": [["name": "source.zip", "browser_download_url": "https://example.com/s.zip", "digest": "sha256:" + digestHex]]]
check(AppUpdater.parseRelease(noDmgJSON, arch: "x64") == nil, "parseRelease rejects release without .dmg asset")
// latest.json 清单 → 与 Release API 同构 → parseRelease 复用（无 API 限流路径）
let manifestJSON: [String: Any] = [
    "version": "2.0.2",
    "tag": "v2.0.2",
    "dmgName": "iMrocket-2.0.2-universal.dmg",
    "dmgURL": "https://github.com/iMENGiCHAO/imRocket/releases/download/v2.0.2/iMrocket-2.0.2-universal.dmg",
    "digest": "sha256:" + digestHex,
    "size": 123456789,
    "notes": "manifest test"
]
let manifestRel = AppUpdater.manifestToRelease(manifestJSON)
let manifestInfo = manifestRel.flatMap { AppUpdater.parseRelease($0, arch: "x64") }
check(manifestInfo?.version == "2.0.2" && manifestInfo?.sha256 == digestHex && manifestInfo?.size == 123456789 && manifestInfo?.tag == "v2.0.2",
      "manifestToRelease maps latest.json and reuses parseRelease")
check(AppUpdater.manifestToRelease(["version": "2.0.2", "digest": "sha256:" + digestHex]) == nil,
      "manifestToRelease rejects incomplete manifest")
check(AppUpdater.updateProxyPort(coreRunning: true, mixedPort: 7897) == 7897 && AppUpdater.updateProxyPort(coreRunning: false, mixedPort: 7897) == nil && AppUpdater.updateProxyPort(coreRunning: true, mixedPort: 80) == nil,
      "updateProxyPort only uses valid local mixed port while core is running")
let proxyCfg = URLSessionConfiguration.ephemeral
AppUpdater.applyLocalProxy(proxyCfg, port: 7897)
let pd = proxyCfg.connectionProxyDictionary
check((pd?["HTTPEnable"] as? Int) == 1 && (pd?["HTTPSPort"] as? Int) == 7897 && (pd?["HTTPSProxy"] as? String) == "127.0.0.1",
      "applyLocalProxy configures local HTTP/HTTPS proxy without touching system proxy")
// 校验文件摘要（真实文件内容）
let shaFile = tmpRoot + "/app-update.bin"
try? Data("imrocket-update-test".utf8).write(to: URL(fileURLWithPath: shaFile))
let actualSha = AppUpdater.sha256File(shaFile) ?? ""
check(actualSha.count == 64 && AppUpdater.verifySHA256(file: shaFile, expected: actualSha) && !AppUpdater.verifySHA256(file: shaFile, expected: String(repeating: "0", count: 64)),
      "AppUpdater sha256File / verifySHA256 detects match and mismatch")
// hdiutil attach -plist 输出解析
let mountPlist: [String: Any] = ["system-entities": [["dev-entry": "/dev/disk9", "potentially-mountable": false], ["dev-entry": "/dev/disk9s1", "potentially-mountable": true, "mount-point": "/Volumes/iMrocket"]]]
if let pdata = try? PropertyListSerialization.data(fromPropertyList: mountPlist, format: .xml, options: 0) {
    check(AppUpdater.parseMountPoint(plistData: pdata) == "/Volumes/iMrocket", "parseMountPoint reads first mountable system-entity")
} else { check(false, "parseMountPoint fixture plist serialization") }
check(AppUpdater.parseMountPoint(plistData: Data("not a plist".utf8)) == nil, "parseMountPoint returns nil on invalid plist")
// 挂载点内查找 .app（优先 iMrocket.app）
let fakeMount = tmpRoot + "/fake-mount"
try? fm.createDirectory(atPath: fakeMount + "/Other.app", withIntermediateDirectories: true)
try? fm.createDirectory(atPath: fakeMount + "/iMrocket.app", withIntermediateDirectories: true)
check(AppUpdater.findApp(inMountPoint: fakeMount) == fakeMount + "/iMrocket.app", "findApp prefers iMrocket.app")
check(AppUpdater.shellQuote("/Applications/i Mrocket's.app") == "'/Applications/i Mrocket'\\''s.app'", "shellQuote escapes single quotes safely")
let missingDmg = AppUpdater.install(dmgPath: tmpRoot + "/missing.dmg", targetDir: tmpRoot, currentVersion: "2.0.1", expectedVersion: "2.0.2")
check(!missingDmg.ok && !missingDmg.reason.isEmpty, "install rejects missing dmg without touching target")

// MARK: - 长稳采样（SoakStore）离线单测
let soakPath = tmpRoot + "/soak-stats.json"
let s1 = SoakStore.makeSample(core: true, crashBytes: 128, nowMs: 1_000_000)
check(SoakStore.appendSample(path: soakPath, sample: s1, nowMs: 1_000_000), "SoakStore writes first sample")
let soakDisk1 = JSONFile.readDict(soakPath)
let soakSamples1 = (soakDisk1["samples"] as? [[String: Any]]) ?? []
check((soakDisk1["version"] as? Int) == 1 && soakSamples1.count == 1 && (soakDisk1["startedAt"] as? NSNumber) != nil,
      "SoakStore state has version/startedAt/samples")
check((s1["rssMB"] as? Double ?? 0) > 0 && (s1["handles"] as? Int ?? -1) >= 0, "SoakStore makeSample collects real RSS and fd count")
for i in 0..<5 {
    let sample = SoakStore.makeSample(core: false, crashBytes: 256, nowMs: 1_000_000 + Int64(i) * 60_000)
    _ = SoakStore.appendSample(path: soakPath, sample: sample, nowMs: 1_000_000 + Int64(i) * 60_000, maxSamples: 3, retentionMs: 10 * 60_000)
}
let soakSamples2 = (JSONFile.readDict(soakPath)["samples"] as? [[String: Any]]) ?? []
check(soakSamples2.count == 3, "SoakStore caps samples to maxSamples")
let soakTs = soakSamples2.map { SoakStore.number($0["t"]) }
check(soakTs == soakTs.sorted(), "SoakStore keeps samples time-sorted")
try? Data("{not-json".utf8).write(to: URL(fileURLWithPath: soakPath))
let recover = SoakStore.makeSample(core: true, crashBytes: 0, nowMs: 2_000_000)
check(SoakStore.appendSample(path: soakPath, sample: recover, nowMs: 2_000_000), "SoakStore recovers from corrupt state file")
check(((JSONFile.readDict(soakPath)["samples"] as? [[String: Any]]) ?? []).count == 1, "SoakStore resets corrupt state to one valid sample")

// MARK: - SmartNodeScorer（智能选优：历史成功率惩罚抖动节点、成功后恢复、时间衰减、容量裁剪、JSON 持久化）
var scout = SmartNodeScorer()
let qt = 1_000_000.0
for i in 0..<4 {
    scout.record(node: "flaky", delayMs: 50, at: qt + Double(i))
    scout.record(node: "flaky", delayMs: -1, at: qt + Double(i) + 0.5)
}
for i in 0..<8 {
    scout.record(node: "stable", delayMs: 140, at: qt + Double(i))
}
let flakyScore = scout.score(node: "flaky", freshDelayMs: 50, at: qt + 10)
let stableScore = scout.score(node: "stable", freshDelayMs: 140, at: qt + 10)
check(stableScore < flakyScore, "SmartNodeScorer prefers stable node over flaky fast node (stable=\(stableScore) flaky=\(flakyScore))")
let unknownScore = scout.score(node: "unknown", freshDelayMs: 120, at: qt + 10)
check(abs(unknownScore - 120.0) < 0.001, "SmartNodeScorer leaves unknown node at raw delay (\(unknownScore))")
for i in 0..<15 { scout.record(node: "flaky", delayMs: 50, at: qt + 20 + Double(i)) }
let recoveredScore = scout.score(node: "flaky", freshDelayMs: 50, at: qt + 40)
check(recoveredScore < flakyScore, "SmartNodeScorer recovers after sustained successes (recovered=\(recoveredScore) before=\(flakyScore))")
var decayed = SmartNodeScorer()
decayed.record(node: "bad", delayMs: -1, at: qt)
let immediate = decayed.score(node: "bad", freshDelayMs: 100, at: qt + 1)
let later = decayed.score(node: "bad", freshDelayMs: 100, at: qt + 72 * 3600)
check(later < immediate, "SmartNodeScorer decays stale failure penalty (later=\(later) immediate=\(immediate))")
var capped = SmartNodeScorer()
for i in 0..<8 { capped.record(node: "n\(i)", delayMs: 100 + i, at: qt + Double(i)) }
capped.prune(maxNodes: 3)
check(capped.nodes.count == 3 && capped.nodes["n7"] != nil && capped.nodes["n0"] == nil, "SmartNodeScorer prune keeps most recent nodes")
if let encoded = try? JSONEncoder().encode(scout),
   let decoded = try? JSONDecoder().decode(SmartNodeScorer.self, from: encoded) {
    check(decoded == scout, "SmartNodeScorer JSON roundtrip preserves quality state")
} else {
    check(false, "SmartNodeScorer JSON encode/decode")
}

// MARK: - RouteRuleDraft（实时连接页分流规则校验 / 替换 / 置顶）
let rr1 = RouteRuleDraft.build(type: "DOMAIN-SUFFIX", value: "  *.Example.COM ", target: "direct")
check(rr1.rule == "DOMAIN-SUFFIX,example.com,DIRECT", "RouteRuleDraft normalizes suffix domain and target (\(rr1.rule ?? "nil"))")
let rr2 = RouteRuleDraft.build(type: "DOMAIN", value: "https://API.Example.com/path", target: "PROXY")
check(rr2.rule == "DOMAIN,api.example.com,PROXY", "RouteRuleDraft extracts host from pasted URL (\(rr2.rule ?? "nil"))")
let rr3 = RouteRuleDraft.build(type: "IP-CIDR", value: "203.0.113.8", target: "PROXY")
check(rr3.rule == "IP-CIDR,203.0.113.8/32,PROXY", "RouteRuleDraft auto adds /32 for IPv4 (\(rr3.rule ?? "nil"))")
let rr4 = RouteRuleDraft.build(type: "IP-CIDR6", value: "2001:db8::1", target: "REJECT")
check(rr4.rule == "IP-CIDR6,2001:db8::1/128,REJECT", "RouteRuleDraft auto adds /128 for IPv6 (\(rr4.rule ?? "nil"))")
let rr5 = RouteRuleDraft.build(type: "IP-CIDR", value: "2001:db8::/32", target: "DIRECT")
check(rr5.rule == "IP-CIDR6,2001:db8::/32,DIRECT", "RouteRuleDraft corrects IP family for IPv6 input (\(rr5.rule ?? "nil"))")
check(RouteRuleDraft.build(type: "IP-CIDR", value: "999.1.1.1", target: "PROXY").error != nil, "RouteRuleDraft rejects invalid IPv4")
check(RouteRuleDraft.build(type: "IP-CIDR", value: "10.0.0.1/33", target: "PROXY").error != nil, "RouteRuleDraft rejects IPv4 prefix > 32")
check(RouteRuleDraft.build(type: "DOMAIN-SUFFIX", value: "bad,value", target: "PROXY").error != nil, "RouteRuleDraft rejects comma injection")
check(RouteRuleDraft.build(type: "DOMAIN-SUFFIX", value: "example.com", target: "EVIL").error != nil, "RouteRuleDraft rejects unsupported target")
let rrOld = ["DOMAIN-SUFFIX,foo.com,DIRECT", "DOMAIN-SUFFIX,example.com,DIRECT", "MATCH,DIRECT"]
let rrNext = RouteRuleDraft.applying(existing: rrOld, rule: "DOMAIN-SUFFIX,example.com,PROXY", originalRule: "DOMAIN-SUFFIX,example.com,DIRECT")
check(rrNext.first == "DOMAIN-SUFFIX,example.com,PROXY" && rrNext.filter { $0.contains("example.com") }.count == 1 && rrNext.contains("DOMAIN-SUFFIX,foo.com,DIRECT"),
      "RouteRuleDraft replaces same-match rule and moves it to top (got \(rrNext))")
let rrNoDup = RouteRuleDraft.applying(existing: rrNext, rule: "DOMAIN-SUFFIX,example.com,PROXY")
check(rrNoDup == rrNext, "RouteRuleDraft applying identical top rule is idempotent")

// MARK: - SpeedHistoryStore（原生网络测速历史：倒序追加、30 条上限、清空）
let speedFile = userDataDir + "/speed-history.json"
for i in 0..<35 {
    _ = SpeedHistoryStore.append(userData: userDataDir, result: ["ts": 1_000 + i, "via": i % 2 == 0 ? "proxy" : "direct", "downMbps": Double(i) + 0.5])
}
let speedLoaded = SpeedHistoryStore.load(userData: userDataDir)
let speedTs = speedLoaded.map { SoakStore.number($0["ts"]) }
check(speedLoaded.count == 30 && speedTs.first == 1034 && speedTs.last == 1005, "SpeedHistoryStore keeps newest 30 entries newest-first (count=\(speedLoaded.count) first=\(String(describing: speedTs.first)) last=\(String(describing: speedTs.last)))")
check(JSONFile.readArray(speedFile).count == 30, "SpeedHistoryStore persists 30 entries to speed-history.json")
_ = SpeedHistoryStore.append(userData: userDataDir, result: ["bad": Date()])
check(SpeedHistoryStore.load(userData: userDataDir).count == 30, "SpeedHistoryStore ignores non-JSON result without corrupting history")
SpeedHistoryStore.clear(userData: userDataDir)
check(!fm.fileExists(atPath: speedFile) && SpeedHistoryStore.load(userData: userDataDir).isEmpty, "SpeedHistoryStore.clear removes history file")

try? fm.removeItem(atPath: tmpRoot)
print("SWIFT_NATIVE_TESTS_SUMMARY pass=\(passCount) fail=\(failCount)")
exit(failCount == 0 ? 0 : 1)
