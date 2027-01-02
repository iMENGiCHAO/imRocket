// iMrocket 原生菜单栏伴侣（AppKit + SwiftUI）
// 通过本机 Unix Socket 控制通道与主应用通信：状态 / 开关 / 模式 / 节点 / 打开主窗口。
// 无第三方依赖，随应用打包为 universal 二进制（resources/bin/imrocket-menubar）。
import AppKit
import SwiftUI
import Foundation

// MARK: - Unix Socket HTTP 客户端

enum UnixHTTP {
    private static let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

    private static func enc(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: allowed) ?? s
    }

    static func defaultSocketPath() -> String {
        if let env = ProcessInfo.processInfo.environment["IMROCKET_SOCKET"], !env.isEmpty { return env }
        return NSHomeDirectory() + "/Library/Application Support/iMrocket/imrocket-control.sock"
    }

    static func request(socketPath: String, method: String = "GET", path: String, form: [String: String] = [:]) -> Data? {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
        defer { close(fd) }

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(socketPath.utf8)
        let cap = MemoryLayout.size(ofValue: addr.sun_path)
        guard pathBytes.count < cap else { return nil }
        withUnsafeMutablePointer(to: &addr.sun_path.0) { ptr in
            pathBytes.withUnsafeBufferPointer { buf in
                if let base = buf.baseAddress { memcpy(ptr, base, pathBytes.count) }
            }
        }
        let len = socklen_t(MemoryLayout<sockaddr_un>.size)
        let rc = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, len) }
        }
        guard rc == 0 else { return nil }

        let body = form.map { "\(enc($0.key))=\(enc($0.value))" }.joined(separator: "&")
        var req = "\(method) \(path) HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n"
        if !body.isEmpty {
            req += "Content-Type: application/x-www-form-urlencoded\r\nContent-Length: \(body.utf8.count)\r\n\r\n\(body)"
        } else {
            req += "\r\n"
        }
        let payload = Array(req.utf8)
        var sent = 0
        while sent < payload.count {
            let n = payload.withUnsafeBytes { send(fd, $0.baseAddress!.advanced(by: sent), payload.count - sent, 0) }
            if n <= 0 { break }
            sent += n
        }
        var out = Data()
        var buf = [UInt8](repeating: 0, count: 4096)
        while true {
            let n = recv(fd, &buf, buf.count, 0)
            if n <= 0 { break }
            out.append(contentsOf: buf[0..<n])
        }
        guard let sep = out.range(of: Data("\r\n\r\n".utf8)) else { return nil }
        return out.subdata(in: sep.upperBound..<out.count)
    }
}

// MARK: - 数据模型

struct CoreStatus: Codable {
    var ok: Bool?
    var app: String?
    var version: String?
    var coreRunning: Bool?
    var corePid: Int?
    var coreVersion: String?
    var mode: String?
    var node: String?
    var kernel: String?
    var sysProxyOn: Bool?
    var sysProxyActive: Bool?
    var tunEnabled: Bool?
    var exitIp: String?
}

struct NodesResponse: Codable {
    var ok: Bool?
    var nodes: [String]?
    var current: String?
    var group: String?
    var message: String?
}

struct ActionResponse: Codable {
    var ok: Bool?
    var message: String?
}

// MARK: - 状态仓库

final class MenubarStore: ObservableObject {
    @Published var connectedToApp: Bool = false
    @Published var status: CoreStatus?
    @Published var nodes: [String] = []
    @Published var current: String = ""
    @Published var busy: Bool = false
    @Published var lastError: String = ""
    @Published var lastUpdated: Date?
    var onStatusChanged: ((Bool) -> Void)?

    let socketPath: String = UnixHTTP.defaultSocketPath()
    private var refreshInFlight = false

    private func decode<T: Decodable>(_ type: T.Type, from data: Data?) -> T? {
        guard let data else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    func refresh() {
        if refreshInFlight { return }
        refreshInFlight = true
        let sock = socketPath
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let statusData = UnixHTTP.request(socketPath: sock, path: "/status")
            let nodesData = UnixHTTP.request(socketPath: sock, path: "/nodes")
            let pingData = UnixHTTP.request(socketPath: sock, path: "/ping")
            let st = self?.decode(CoreStatus.self, from: statusData)
            let nd = self?.decode(NodesResponse.self, from: nodesData)
            let alive = pingData != nil && (self?.decode(ActionResponse.self, from: pingData)?.ok ?? false)
            DispatchQueue.main.async {
                guard let self else { return }
                self.refreshInFlight = false
                self.connectedToApp = alive
                if let st { self.status = st; if self.lastError.hasPrefix("无法连接") { self.lastError = "" } }
                else if !alive { self.status = nil; self.lastError = "无法连接主应用（请先启动 iMrocket）" }
                if let nd {
                    self.nodes = nd.nodes ?? []
                    if let cur = nd.current, !cur.isEmpty { self.current = cur }
                    if let n = st?.node, !n.isEmpty { self.current = n }
                }
                self.lastUpdated = Date()
                self.onStatusChanged?(self.status?.coreRunning ?? false)
            }
        }
    }

    private func post(_ path: String, form: [String: String] = [:], done: ((Bool) -> Void)? = nil) {
        if busy { return }
        busy = true
        lastError = ""
        let sock = socketPath
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let data = UnixHTTP.request(socketPath: sock, method: "POST", path: path, form: form)
            let resp = self?.decode(ActionResponse.self, from: data)
            DispatchQueue.main.async {
                guard let self else { return }
                self.busy = false
                if let resp, resp.ok == true {
                    self.lastError = ""
                    done?(true)
                } else {
                    self.lastError = resp?.message ?? "操作失败：主应用未响应"
                    done?(false)
                }
                self.refresh()
            }
        }
    }

    func toggleConnection() {
        let on = status?.coreRunning ?? false
        post(on ? "/off" : "/on")
    }

    func setMode(_ mode: String) {
        post("/mode", form: ["value": mode])
    }

    func selectNode(_ name: String) {
        current = name
        post("/node", form: ["name": name])
    }

    func showMainWindow() {
        let sock = socketPath
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let data = UnixHTTP.request(socketPath: sock, method: "POST", path: "/show")
            let ok = self?.decode(ActionResponse.self, from: data)?.ok ?? false
            if !ok {
                let p = Process()
                p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
                p.arguments = ["-b", "com.imengichao.imrocket"]
                try? p.run()
            }
            DispatchQueue.main.async { self?.refresh() }
        }
    }

    func normalizedMode() -> String {
        let m = status?.mode ?? "rule"
        if m == "global" || m == "direct" || m == "rule" { return m }
        if m == "scene" { return "rule" }
        return "rule"
    }
}

// MARK: - SwiftUI 面板

struct InfoRow: View {
    let label: String
    let value: String
    var tint: Color? = nil
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(label).font(.system(size: 12)).foregroundStyle(.secondary)
            Spacer(minLength: 8)
            Text(value).font(.system(size: 12, weight: .medium)).foregroundStyle(tint ?? .primary).lineLimit(1).truncationMode(.middle)
        }
    }
}

struct MenubarPopoverView: View {
    @ObservedObject var store: MenubarStore

    private var running: Bool { store.status?.coreRunning ?? false }

    private var statusText: String {
        if !store.connectedToApp { return "未连接主应用" }
        return running ? "已连接" : "已断开"
    }

    private var statusColor: Color {
        if !store.connectedToApp { return .orange }
        return running ? .green : .secondary
    }

    private var modeLabel: String {
        switch store.normalizedMode() {
        case "global": return "全局代理"
        case "direct": return "直连"
        default: return "规则分流"
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            // 顶部品牌区
            HStack(spacing: 10) {
                Image(nsImage: NSApp.applicationIconImage ?? NSImage())
                    .resizable()
                    .interpolation(.high)
                    .frame(width: 30, height: 30)
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text("iMrocket").font(.system(size: 16, weight: .bold))
                        Text("v\(store.status?.version ?? "1.1")").font(.system(size: 11)).foregroundStyle(.secondary)
                    }
                    Text("原生菜单栏控制台").font(.system(size: 11)).foregroundStyle(.secondary)
                }
                Spacer()
                HStack(spacing: 5) {
                    Circle().fill(statusColor).frame(width: 8, height: 8)
                    Text(statusText).font(.system(size: 11, weight: .medium)).foregroundStyle(statusColor)
                }
                .padding(.horizontal, 8).padding(.vertical, 4)
                .background(Color(nsColor: .controlBackgroundColor), in: Capsule())
            }
            .padding(.horizontal, 14).padding(.vertical, 12)

            Divider()

            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    // 主开关
                    Button(action: { store.toggleConnection() }) {
                        HStack(spacing: 6) {
                            if store.busy { ProgressView().controlSize(.small) }
                            else { Image(systemName: running ? "stop.fill" : "play.fill") }
                            Text(running ? "断开连接" : "开启连接").fontWeight(.semibold)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(running ? .red : .accentColor)
                    .disabled(store.busy && running == false && !store.connectedToApp)

                    // 运行状态卡片
                    VStack(alignment: .leading, spacing: 7) {
                        InfoRow(label: "运行内核", value: kernelText)
                        InfoRow(label: "当前模式", value: modeLabel)
                        InfoRow(label: "当前节点", value: (store.current.isEmpty ? (store.status?.node ?? "—") : store.current))
                        InfoRow(label: "出口 IP", value: (store.status?.exitIp?.isEmpty == false ? store.status!.exitIp! : "—"))
                        InfoRow(label: "TUN 模式", value: (store.status?.tunEnabled ?? false) ? "已启用" : "未启用")
                        InfoRow(label: "系统代理", value: (store.status?.sysProxyActive ?? false) ? "已接管" : ((store.status?.sysProxyOn ?? false) ? "按配置未接管" : "关闭"))
                    }
                    .padding(10)
                    .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                    // 路由模式
                    VStack(alignment: .leading, spacing: 6) {
                        Text("路由模式").font(.system(size: 12, weight: .semibold)).foregroundStyle(.secondary)
                        Picker("路由模式", selection: Binding(get: { store.normalizedMode() }, set: { store.setMode($0) })) {
                            Text("规则").tag("rule")
                            Text("全局").tag("global")
                            Text("直连").tag("direct")
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                        .disabled(!store.connectedToApp || store.busy)
                    }

                    // 节点选择
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text("节点选择").font(.system(size: 12, weight: .semibold)).foregroundStyle(.secondary)
                            Spacer()
                            Text("\(store.nodes.count) 个节点").font(.system(size: 11)).foregroundStyle(.secondary)
                        }
                        if store.nodes.isEmpty {
                            Text(store.connectedToApp ? "暂无节点（请先开启连接或导入订阅）" : "主应用未运行")
                                .font(.system(size: 12)).foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(8)
                                .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        } else {
                            Picker("节点", selection: Binding(get: { store.current }, set: { store.selectNode($0) })) {
                                ForEach(store.nodes, id: \.self) { n in
                                    Text(n).tag(n)
                                }
                            }
                            .labelsHidden()
                            .disabled(store.busy)
                        }
                    }

                    if !store.lastError.isEmpty {
                        HStack(alignment: .top, spacing: 6) {
                            Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 11)).foregroundStyle(.orange)
                            Text(store.lastError).font(.system(size: 11)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .padding(14)
            }

            Divider()

            HStack(spacing: 10) {
                Button(action: { store.showMainWindow() }) {
                    Label("打开主窗口", systemImage: "macwindow")
                }
                .buttonStyle(.link)
                Button(action: { store.refresh() }) {
                    Label("刷新", systemImage: "arrow.clockwise")
                }
                .buttonStyle(.link)
                Spacer()
                Button(action: { NSApp.terminate(nil) }) {
                    Label("退出菜单栏", systemImage: "power")
                }
                .buttonStyle(.link)
            }
            .font(.system(size: 12))
            .padding(.horizontal, 14).padding(.vertical, 9)
        }
        .frame(width: 330, height: 470)
        .background(Color(nsColor: .windowBackgroundColor))
    }

    private var kernelText: String {
        guard let s = store.status else { return "—" }
        let name = (s.kernel == "singbox") ? "sing-box" : "mihomo"
        let ver = (s.coreVersion ?? "").isEmpty ? "" : " " + (s.coreVersion ?? "")
        return name + ver + (running ? "" : "（未运行）")
    }
}

// MARK: - AppKit 生命周期

final class AppDelegate: NSObject, NSApplicationDelegate {
    var statusItem: NSStatusItem!
    var popover: NSPopover!
    let store = MenubarStore()
    var timer: Timer?

    /// 菜单栏统一使用与主应用一致的火箭剪影（连接态用带红焰的版本），不再使用旧版小飞机符号
    private static func rocketTrayIcon(connected: Bool) -> NSImage? {
        let dir = (Bundle.main.resourcePath ?? "") + "/"
        for name in (connected ? ["tray-connected.png", "tray-normal.png"] : ["tray-normal.png"]) {
            if let img = NSImage(contentsOfFile: dir + name) {
                img.size = NSSize(width: 18, height: 18)
                img.isTemplate = !connected
                return img
            }
        }
        let fallback = (NSApp.applicationIconImage?.copy() as? NSImage) ?? NSImage(size: NSSize(width: 18, height: 18))
        fallback.size = NSSize(width: 18, height: 18)
        fallback.isTemplate = false
        return fallback
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = statusItem.button {
            button.image = Self.rocketTrayIcon(connected: false)
            button.toolTip = "iMrocket 菜单栏"
            button.target = self
            button.action = #selector(togglePopover(_:))
        }
        let host = NSHostingController(rootView: MenubarPopoverView(store: store))
        popover = NSPopover()
        popover.contentSize = NSSize(width: 330, height: 470)
        popover.behavior = .transient
        popover.animates = true
        popover.contentViewController = host
        store.onStatusChanged = { [weak self] running in
            guard let button = self?.statusItem.button else { return }
            button.image = Self.rocketTrayIcon(connected: running)
            button.toolTip = running ? "iMrocket：已连接" : "iMrocket：未连接"
        }
        store.refresh()
        timer = Timer.scheduledTimer(withTimeInterval: 5.0, repeats: true) { [weak self] _ in
            self?.store.refresh()
        }
        RunLoop.main.add(timer!, forMode: .common)
    }

    @objc func togglePopover(_ sender: Any?) {
        guard let button = statusItem.button else { return }
        if popover.isShown {
            popover.performClose(sender)
        } else {
            store.refresh()
            popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
            popover.contentViewController?.view.window?.makeKey()
            NSApp.activate(ignoringOtherApps: true)
        }
    }
}

@main
struct MenubarMain {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        app.setActivationPolicy(.accessory)
        app.run()
        withExtendedLifetime(delegate) {}
    }
}
