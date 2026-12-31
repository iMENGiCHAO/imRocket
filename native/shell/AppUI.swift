import SwiftUI
import AppKit
import Combine

// MARK: - Tab 与导航

enum AppTab: Int, CaseIterable, Identifiable {
    case home = 0, nodes, conns, subs, settings
    var id: Int { rawValue }
    var title: String {
        switch self {
        case .home: return "首页"
        case .nodes: return "节点"
        case .conns: return "连接"
        case .subs: return "订阅"
        case .settings: return "设置"
        }
    }
    var icon: String {
        switch self {
        case .home: return "house"
        case .nodes: return "server.rack"
        case .conns: return "link"
        case .subs: return "arrow.triangle.2.circlepath"
        case .settings: return "gearshape"
        }
    }
    var selectedIcon: String {
        switch self {
        case .home: return "house.fill"
        case .nodes: return "server.rack"
        case .conns: return "link"
        case .subs: return "arrow.triangle.2.circlepath"
        case .settings: return "gearshape.fill"
        }
    }
}

// MARK: - X / Instagram 设计 Token（单一色彩与材质来源）

enum XTheme {
    static let blue = Color(red: 0.114, green: 0.608, blue: 0.941)
    static let blueSoft = Color(red: 0.114, green: 0.608, blue: 0.941).opacity(0.12)
    static var pageBg: Color { Color(NSColor.windowBackgroundColor) }
    static var cardBg: Color { Color(NSColor.controlBackgroundColor) }
    static var fillSubtle: Color { Color.primary.opacity(0.05) }
    static var hairline: Color { Color(NSColor.separatorColor).opacity(0.38) }

    static func delayColor(_ d: Int?) -> Color {
        guard let d = d, d > 0 else { return Color.secondary }
        if d < 180 { return Color(red: 0.13, green: 0.68, blue: 0.36) }
        if d < 450 { return Color(red: 0.92, green: 0.58, blue: 0.10) }
        return Color(red: 0.90, green: 0.30, blue: 0.28)
    }

    static func flagEmoji(for name: String) -> String? {
        let pairs: [(String, String)] = [
            ("香港", "🇭🇰"), ("HK", "🇭🇰"), ("Hong Kong", "🇭🇰"),
            ("台湾", "🇹🇼"), ("TW", "🇹🇼"), ("Taiwan", "🇹🇼"),
            ("日本", "🇯🇵"), ("JP", "🇯🇵"), ("Japan", "🇯🇵"), ("东京", "🇯🇵"), ("大阪", "🇯🇵"),
            ("新加坡", "🇸🇬"), ("SG", "🇸🇬"), ("Singapore", "🇸🇬"),
            ("美国", "🇺🇸"), ("US", "🇺🇸"), ("United States", "🇺🇸"), ("洛杉矶", "🇺🇸"), ("圣何塞", "🇺🇸"), ("纽约", "🇺🇸"),
            ("韩国", "🇰🇷"), ("KR", "🇰🇷"), ("Korea", "🇰🇷"), ("首尔", "🇰🇷"),
            ("英国", "🇬🇧"), ("UK", "🇬🇧"), ("London", "🇬🇧"), ("伦敦", "🇬🇧"),
            ("德国", "🇩🇪"), ("DE", "🇩🇪"), ("Germany", "🇩🇪"), ("法兰克福", "🇩🇪"),
            ("法国", "🇫🇷"), ("FR", "🇫🇷"), ("Paris", "🇫🇷"),
            ("加拿大", "🇨🇦"), ("CA", "🇨🇦"), ("Australia", "🇦🇺"), ("澳洲", "🇦🇺"), ("澳大利亚", "🇦🇺"),
            ("印度", "🇮🇳"), ("IN", "🇮🇳"), ("土耳其", "🇹🇷"), ("TR", "🇹🇷"),
            ("马来西亚", "🇲🇾"), ("MY", "🇲🇾"), ("泰国", "🇹🇭"), ("TH", "🇹🇭"),
            ("越南", "🇻🇳"), ("菲律宾", "🇵🇭"), ("印尼", "🇮🇩"),
            ("荷兰", "🇳🇱"), ("俄罗斯", "🇷🇺"), ("RU", "🇷🇺"),
            ("阿根廷", "🇦🇷"), ("巴西", "🇧🇷"), ("迪拜", "🇦🇪"), ("阿联酋", "🇦🇪")
        ]
        for (k, f) in pairs where name.localizedCaseInsensitiveContains(k) {
            // macOS/iOS 在中国大陆及部分地区设置下会屏蔽 U+1F1F9 U+1F1FC（台湾旗）显示为豆腐块，统一返回 TW 徽章标记
            return f == "🇹🇼" ? "TW" : f
        }
        return nil
    }
}

func formatSpeed(_ bytesPerSec: Int) -> String {
    let d = Double(max(0, bytesPerSec))
    if d < 1024 { return "\(Int(d)) B/s" }
    if d < 1024 * 1024 { return String(format: "%.1f KB/s", d / 1024.0) }
    return String(format: "%.2f MB/s", d / 1024.0 / 1024.0)
}

func formatBytesCompact(_ bytes: Double) -> String {
    let b = max(0, bytes)
    if b < 1024 { return "\(Int(b)) B" }
    if b < 1024 * 1024 { return String(format: "%.1f KB", b / 1024.0) }
    if b < 1024 * 1024 * 1024 { return String(format: "%.2f MB", b / 1024.0 / 1024.0) }
    return String(format: "%.2f GB", b / 1024.0 / 1024.0 / 1024.0)
}

func planeTint(connected: Bool, fallback: Color = Color.accentColor) -> Color {
    connected ? Color.red : fallback
}

func friendlyAction(_ code: String) -> String {
    switch code {
    case "idle", "": return "持续监测内核与系统代理状态"
    case "connected": return "已建立连接并接管流量"
    case "disconnected": return "已断开并还原网络"
    case "restart-core": return "检测到内核异常，已自动重启恢复"
    case "reapply-proxy": return "检测到系统代理漂移，已自动恢复"
    case "switch-node": return "当前节点失效，已自动切换可用节点"
    case "auto-update-subs": return "已自动更新到期订阅"
    case "autoheal": return "刚刚完成了一次全面体检"
    default: return code
    }
}

func applyAppTheme(_ theme: String) {
    switch theme {
    case "light": NSApp.appearance = NSAppearance(named: .aqua)
    case "dark": NSApp.appearance = NSAppearance(named: .darkAqua)
    default: NSApp.appearance = nil
    }
}

func copyToPasteboard(_ text: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
}

struct CardSurface: ViewModifier {
    func body(content: Content) -> some View {
        content
            .background(Color(NSColor.controlBackgroundColor), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(Color(NSColor.separatorColor).opacity(0.35), lineWidth: 0.5)
            )
    }
}

struct PressScaleButtonStyle: ButtonStyle {
    var pressedScale: CGFloat = 0.94
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? pressedScale : 1)
            .animation(.spring(response: 0.24, dampingFraction: 0.72), value: configuration.isPressed)
    }
}

struct XPrimaryButtonStyle: ButtonStyle {
    var tint: Color = XTheme.blue
    var height: CGFloat = 36
    var fullWidth: Bool = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(Color.white)
            .padding(.horizontal, 16)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: height)
            .background(tint.opacity(enabled ? (configuration.isPressed ? 0.82 : 1) : 0.4), in: Capsule())
            .scaleEffect(configuration.isPressed ? 0.95 : 1)
            .animation(.spring(response: 0.26, dampingFraction: 0.72), value: configuration.isPressed)
    }
}

struct XSecondaryButtonStyle: ButtonStyle {
    var height: CGFloat = 34
    var fullWidth: Bool = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12.5, weight: .medium))
            .foregroundStyle(configuration.isPressed ? Color.primary.opacity(0.7) : Color.primary)
            .padding(.horizontal, 12)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: height)
            .background(Color.primary.opacity(configuration.isPressed ? 0.1 : 0.06), in: Capsule())
            .scaleEffect(configuration.isPressed ? 0.96 : 1)
            .animation(.spring(response: 0.24, dampingFraction: 0.75), value: configuration.isPressed)
    }
}

extension View {
    func cardSurface() -> some View { modifier(CardSurface()) }
    func trackScrollOffset() -> some View {
        background(
            ScrollOffsetSpy { offset in
                NotificationCenter.default.post(name: .imrocketScrollOffset, object: nil, userInfo: ["offset": offset])
            }
            .frame(width: 0, height: 0)
        )
    }
}

extension Notification.Name {
    static let imrocketScrollOffset = Notification.Name("imrocket.scrollOffset")
}

/// macOS 的 SwiftUI ScrollView 在程序/手势滚动后不会刷新 `onPreferenceChange`（已实测：滚动后偏好值恒为初始值）。
/// 用 AppKit 的 `boundsDidChange`（clip view 的 bounds 变化）精确拿到滚动偏移，再通知 SwiftUI 层驱动底栏收缩/展开。
struct ScrollOffsetSpy: NSViewRepresentable {
    var onOffset: (CGFloat) -> Void
    func makeNSView(context: Context) -> ScrollOffsetSpyView {
        let v = ScrollOffsetSpyView()
        v.onOffset = onOffset
        return v
    }
    func updateNSView(_ v: ScrollOffsetSpyView, context: Context) {
        v.onOffset = onOffset
    }
}

final class ScrollOffsetSpyView: NSView {
    var onOffset: ((CGFloat) -> Void)?
    private var obs: NSObjectProtocol?
    private weak var watchedClip: NSView?

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let o = obs { NotificationCenter.default.removeObserver(o); obs = nil }
        guard window != nil, let sv = enclosingScrollView else { return }
        let clip = sv.contentView
        watchedClip = clip
        clip.postsBoundsChangedNotifications = true
        obs = NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: clip, queue: .main) { [weak self] _ in
            guard let self = self, let c = self.watchedClip else { return }
            self.onOffset?(c.bounds.origin.y)
        }
        onOffset?(clip.bounds.origin.y)
    }

    deinit {
        if let o = obs { NotificationCenter.default.removeObserver(o) }
    }
}

// MARK: - X / Instagram 通用微交互组件

struct XToastBanner: View {
    let text: String
    var isError: Bool = false
    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: isError ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
                .foregroundStyle(isError ? Color.orange : XTheme.blue)
                .font(.system(size: 14, weight: .semibold))
            Text(text).font(.system(size: 13, weight: .medium)).lineLimit(2)
        }
        .padding(.horizontal, 16).padding(.vertical, 11)
        .background(.regularMaterial, in: Capsule())
        .overlay(Capsule().strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.5))
        .shadow(color: Color.black.opacity(0.12), radius: 16, y: 6)
    }
}

extension View {
    func xToast(_ message: Binding<String>, isError: Binding<Bool>? = nil) -> some View {
        modifier(XToastModifier(message: message, isError: isError))
    }
}

private struct XToastModifier: ViewModifier {
    @Binding var message: String
    var isError: Binding<Bool>?
    @State private var visible = false
    @State private var clearWork: DispatchWorkItem?

    func body(content: Content) -> some View {
        ZStack(alignment: .top) {
            content
            if visible && !message.isEmpty {
                XToastBanner(text: message, isError: isError?.wrappedValue ?? message.contains("失败"))
                    .padding(.top, 10).padding(.horizontal, 16)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .onTapGesture { hide() }
                    .zIndex(999)
            }
        }
        .onChange(of: message) { newVal in
            clearWork?.cancel()
            if newVal.isEmpty {
                withAnimation(.easeOut(duration: 0.18)) { visible = false }
            } else {
                withAnimation(.spring(response: 0.34, dampingFraction: 0.82)) { visible = true }
                let w = DispatchWorkItem {
                    withAnimation(.easeOut(duration: 0.2)) { visible = false }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.22) {
                        if message == newVal { message = "" }
                    }
                }
                clearWork = w
                DispatchQueue.main.asyncAfter(deadline: .now() + 2.2, execute: w)
            }
        }
    }

    private func hide() {
        clearWork?.cancel()
        withAnimation(.easeOut(duration: 0.18)) { visible = false }
    }
}

struct ShimmerSkeletonRow: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    // 性能：骨架屏只做静态占位，不再使用 repeatForever 无限动画，避免加载态长期占用 SwiftUI 主线程图形更新
    var body: some View {
        HStack(spacing: 12) {
            RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.primary.opacity(0.06)).frame(width: 38, height: 38)
            VStack(alignment: .leading, spacing: 7) {
                RoundedRectangle(cornerRadius: 4).fill(Color.primary.opacity(0.07)).frame(width: 180, height: 12)
                RoundedRectangle(cornerRadius: 4).fill(Color.primary.opacity(0.05)).frame(width: 104, height: 10)
            }
            Spacer()
            Capsule().fill(Color.primary.opacity(0.06)).frame(width: 52, height: 22)
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

struct SpeedSparkline: View {
    let values: [Int]
    var tint: Color = XTheme.blue
    var height: CGFloat = 64

    var body: some View {
        Canvas { ctx, size in
            let n = max(values.count, 2)
            let maxV = Double(max(values.max() ?? 0, 64 * 1024)) * 1.15
            var pts: [CGPoint] = []
            for i in 0..<n {
                let v = i < values.count ? Double(max(0, values[i])) : 0
                let x = size.width * CGFloat(i) / CGFloat(n - 1)
                let y = size.height - 4 - CGFloat(v / maxV) * (size.height - 10)
                pts.append(CGPoint(x: x, y: y))
            }
            var line = Path()
            guard let first = pts.first else { return }
            line.move(to: first)
            for i in 1..<pts.count {
                let p0 = pts[i - 1], p1 = pts[i]
                let midX = (p0.x + p1.x) / 2
                line.addCurve(to: p1, control1: CGPoint(x: midX, y: p0.y), control2: CGPoint(x: midX, y: p1.y))
            }
            var area = line
            area.addLine(to: CGPoint(x: size.width, y: size.height))
            area.addLine(to: CGPoint(x: 0, y: size.height))
            area.closeSubpath()
            ctx.fill(area, with: .linearGradient(Gradient(colors: [tint.opacity(0.24), tint.opacity(0.02)]), startPoint: CGPoint(x: 0, y: 0), endPoint: CGPoint(x: 0, y: size.height)))
            ctx.stroke(line, with: .color(tint.opacity(0.9)), style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
            if let last = pts.last {
                ctx.fill(Path(ellipseIn: CGRect(x: last.x - 3, y: last.y - 3, width: 6, height: 6)), with: .color(tint))
            }
        }
        .frame(height: height)
        .allowsHitTesting(false)
    }
}

struct NodeAvatar: View {
    let name: String
    var size: CGFloat = 38
    private var palette: [Color] {
        [
            Color(red: 0.11, green: 0.61, blue: 0.94), Color(red: 0.49, green: 0.36, blue: 0.95),
            Color(red: 0.93, green: 0.38, blue: 0.52), Color(red: 0.15, green: 0.72, blue: 0.58),
            Color(red: 0.94, green: 0.60, blue: 0.18), Color(red: 0.22, green: 0.65, blue: 0.90)
        ]
    }
    private var colorIndex: Int { abs(name.hashValue) % palette.count }
    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 11, style: .continuous).fill(palette[colorIndex].opacity(0.14))
            if let flag = XTheme.flagEmoji(for: name), flag != "TW" {
                Text(flag).font(.system(size: size * 0.48))
            } else if XTheme.flagEmoji(for: name) == "TW" {
                Text("TW").font(.system(size: size * 0.32, weight: .heavy)).foregroundStyle(XTheme.blue)
            } else {
                Text(String(name.prefix(1))).font(.system(size: size * 0.40, weight: .bold)).foregroundStyle(palette[colorIndex])
            }
        }
        .frame(width: size, height: size)
    }
}

struct DelayPill: View {
    let delay: Int?
    var testing: Bool = false
    var body: some View {
        HStack(spacing: 4) {
            if testing { ProgressView().controlSize(.mini).scaleEffect(0.7).frame(width: 12, height: 12) }
            Text(label).font(.system(size: 11.5, weight: .semibold).monospacedDigit()).foregroundStyle(delayColor)
        }
        .padding(.horizontal, 9).padding(.vertical, 4)
        .background(delayColor.opacity(0.11), in: Capsule())
    }
    private var label: String {
        if testing { return "测速" }
        guard let d = delay else { return "-- ms" }
        return d > 0 ? "\(d) ms" : "超时"
    }
    private var delayColor: Color { testing ? XTheme.blue : XTheme.delayColor(delay) }
}

struct SheetGrabber: View {
    var body: some View {
        Capsule().fill(Color.primary.opacity(0.22)).frame(width: 36, height: 5)
            .padding(.top, 8).padding(.bottom, 4).frame(maxWidth: .infinity).contentShape(Rectangle())
    }
}

struct SectionHeaderX: View {
    let title: String
    var trailing: String? = nil
    var body: some View {
        HStack {
            Text(title).font(.system(size: 13, weight: .semibold)).foregroundStyle(.secondary)
            Spacer()
            if let trailing { Text(trailing).font(.system(size: 12)).foregroundStyle(.secondary) }
        }
        .padding(.horizontal, 4)
    }
}
/// 侧栏底部状态胶囊：只观察高频速率 Store，避免主窗口根视图被 2 秒速率刷新反复重绘
struct ShellSidebarStatus: View {
    @ObservedObject var engine: NativeEngine
    @ObservedObject var rate: RateStore
    var onTap: () -> Void

    init(engine: NativeEngine, onTap: @escaping () -> Void) {
        self._engine = ObservedObject(wrappedValue: engine)
        self._rate = ObservedObject(wrappedValue: engine.activity.rate)
        self.onTap = onTap
    }

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 9) {
                Circle()
                    .fill(engine.uiConnected ? Color.green : Color.secondary.opacity(0.5))
                    .frame(width: 8, height: 8)
                VStack(alignment: .leading, spacing: 2) {
                    Text(engine.uiConnected ? (engine.uiPinnedNode.isEmpty ? "已连接 · \(engine.uiKernel)" : "已连接 · 已锁定") : "未连接")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(.primary)
                    Text(engine.uiConnected ? ((engine.uiPinnedNode.isEmpty ? "" : "节点已锁定 · ") + "↓ \(formatSpeed(rate.downRate))") : "点击回到首页开启")
                        .font(.system(size: 10).monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                Spacer()
            }
            .padding(10)
            .background(Color.primary.opacity(0.045), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(PressScaleButtonStyle(pressedScale: 0.97))
    }
}

// MARK: - 主窗口外壳（紧凑悬浮底栏 / 宽屏标准侧栏）

/// 品牌 ICON 统一入口：始终读取包内真实应用图标，不依赖 NSApp.applicationIconImage
/// （开发/锁屏/资源尚未注册时后者可能退化成系统通用文件夹图标）。
enum BrandIcon {
    private static var cache: NSImage?

    static var image: NSImage {
        if let img = cache { return img }
        let dir = EnvPaths.resourcesDir
        for name in ["icon.png", "icon.icns", "icon-dock.png"] {
            let path = dir + "/" + name
            if let img = NSImage(contentsOfFile: path), img.size.width > 0 {
                cache = img
                return img
            }
        }
        if let url = Bundle.main.url(forResource: "icon", withExtension: "png"),
           let img = NSImage(contentsOf: url), img.size.width > 0 {
            cache = img
            return img
        }
        let fallback: NSImage = NSApp.applicationIconImage ?? NSImage(size: NSSize(width: 64, height: 64))
        cache = fallback
        return fallback
    }
}

/// 主窗口状态图标：与菜单栏一致（灰白/系统色剪影火箭，仅连接后下方小火焰变红）；火焰红已表示连接，不再叠绿色圆点
struct MainStatusIcon: View {
    @ObservedObject var engine: NativeEngine
    var size: CGFloat = 52

    /// NSImage 静态缓存：状态图标在首页/设置页/侧栏每次 body 求值都会出现，
    /// 旧实现每帧都从磁盘新建 NSImage，空闲重绘也会产生大量解码与内存分配。
    private static var imageCache: [String: NSImage] = [:]
    private static func image(named name: String) -> NSImage? {
        if let cached = imageCache[name] { return cached }
        let path = EnvPaths.resourcesDir + "/" + name + ".png"
        if let img = NSImage(contentsOfFile: path), img.size.width > 0 { imageCache[name] = img; return img }
        if let url = Bundle.main.url(forResource: name, withExtension: "png"), let img = NSImage(contentsOf: url), img.size.width > 0 { imageCache[name] = img; return img }
        return nil
    }

    var body: some View {
        let connected = engine.uiConnected
        ZStack(alignment: .bottomTrailing) {
            if let img = Self.image(named: "tray-normal") {
                Image(nsImage: img)
                    .renderingMode(.template)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFit()
                    .frame(width: size, height: size)
                    .foregroundStyle(connected ? Color.primary.opacity(0.88) : Color.secondary)
                if connected, let flame = Self.image(named: "tray-flame") {
                    Image(nsImage: flame)
                        .renderingMode(.original)
                        .resizable()
                        .interpolation(.high)
                        .scaledToFit()
                        .frame(width: size, height: size)
                        .allowsHitTesting(false)
                }
            } else {
                Image(systemName: connected ? "paperplane.fill" : "paperplane")
                    .font(.system(size: size * 0.68, weight: .semibold))
                    .foregroundStyle(connected ? Color.red : Color.secondary)
                    .frame(width: size, height: size)
            }
        }
        .frame(width: size + 4, height: size + 4)
        .accessibilityLabel(connected ? "已连接" : "未连接")
    }
}

/// 页面选择状态：独立成对象，只让侧栏、内容区、底栏各自观察；
/// 切换页面时主壳、侧栏、顶栏都不重算，只替换内容区，避免旧实现“整棵主窗口每次点击重建”的卡顿。
final class TabSelection: ObservableObject {
    @Published var tab: AppTab = .home
    /// 节点页排序选择挂在窗口级状态上：切换页面、点击其他区域或重新进入节点页都保持不变
    @Published var nodesSortOrder: NodeSortOrder = .default
}

/// 主窗口布局状态：只发布 wideMode。
final class AppState: ObservableObject {
    let tabs = TabSelection()
    @Published var wideMode: Bool = false
}

/// 把布局状态与页面选择注入主壳：宽屏/紧凑布局由 wideMode 驱动，页面切换由子视图按需响应。
struct RootHostView: View {
    @ObservedObject var state: AppState
    @ObservedObject var engine: NativeEngine

    var body: some View {
        MainShellView(engine: engine, state: state, tabs: state.tabs)
    }
}

struct MainShellView: View {
    @ObservedObject var engine: NativeEngine
    @ObservedObject var state: AppState
    let tabs: TabSelection

    @State private var showPalette = false
    // 滚动收缩诊断（离屏 E2E 验证用）
    static var debugLastMinY: CGFloat = 0
    static var debugCollapsed: Bool = false
    static var debugHandleCalls: Int = 0

    var body: some View {
        Group {
            if state.wideMode {
                wideBody
            } else {
                CompactShellHost(engine: engine, tabs: tabs, wideMode: $state.wideMode)
            }
        }
        .background(Color(NSColor.windowBackgroundColor))
        .onAppear {
            applyAppTheme((engine.settings()["theme"] as? String) ?? "system")
        }
        .onChange(of: state.wideMode) { newValue in
            _ = engine.updateSettings(["wideLayout": newValue])
        }
        .overlay {
            if showPalette {
                XModalHost(wideMode: state.wideMode, maxWidth: 480, maxHeight: 460, onClose: { showPalette = false }) {
                    CommandPaletteView(engine: engine, selectedTab: Binding(get: { tabs.tab }, set: { tabs.tab = $0 }), isPresented: $showPalette)
                }
            }
        }
        .animation(.spring(response: 0.30, dampingFraction: 0.86), value: showPalette)
        .onReceive(NotificationCenter.default.publisher(for: Notification.Name("imrocket.openPalette"))) { _ in
            showPalette = true
        }
    }

    // 宽屏模式：轻量纯 SwiftUI 侧栏 + 顶部操作条 + 内容区；不经过 AppKit NavigationSplitView/List，
    // 侧栏、顶栏、内容区各自观察自己需要的状态，切换页面只重算内容区。
    private var wideBody: some View {
        HStack(spacing: 0) {
            WideSidebarHost(engine: engine, tabs: tabs)
                .frame(width: 208)
            Divider()
            VStack(spacing: 0) {
                WideTopBar(engine: engine)
                Divider().opacity(0.5)
                TabContentHost(engine: engine, tabs: tabs, wideMode: $state.wideMode)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }
}

private struct WideTopBar: View {
    @ObservedObject var engine: NativeEngine

    var body: some View {
        HStack(spacing: 10) {
            Spacer(minLength: 0)
            Picker("模式", selection: Binding(get: { engine.uiMode }, set: { m in engine.switchMode(m) })) {
                Text("规则").tag("rule")
                Text("全局").tag("global")
                Text("直连").tag("direct")
            }
            .pickerStyle(.segmented)
            .frame(width: 176)
            .labelsHidden()

            Button {
                engine.setConnected(!engine.uiConnected)
            } label: {
                Label(engine.uiConnected ? "断开" : "连接", systemImage: engine.uiConnected ? "stop.circle.fill" : "play.circle.fill")
            }
            .foregroundStyle(engine.uiConnected ? Color.red : XTheme.blue)
            .help(engine.uiConnected ? "断开连接" : "开启连接")

            Button {
                engine.presentStudio()
            } label: {
                Label("高级工具", systemImage: "slider.horizontal.3")
            }
            .help("打开高级工具箱（脚本 / 分流规则 / DNS / MITM / AI 智能体）")
        }
        .padding(.horizontal, 16)
        .frame(height: 46)
        .background(Color(NSColor.windowBackgroundColor))
    }
}

private struct WideSidebarHost: View {
    @ObservedObject var engine: NativeEngine
    @ObservedObject var tabs: TabSelection

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                Image(nsImage: BrandIcon.image)
                    .resizable()
                    .interpolation(.high)
                    .frame(width: 30, height: 30)
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                VStack(alignment: .leading, spacing: 1) {
                    Text("iMrocket").font(.system(size: 14, weight: .bold))
                    HStack(spacing: 5) {
                        Text(engine.uiCurrentNode.isEmpty ? "iMrocket" : engine.uiCurrentNode)
                            .font(.system(size: 10.5))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                        if !engine.uiPinnedNode.isEmpty {
                            Button { engine.unpinCurrentNode() } label: {
                                Label("已锁定", systemImage: "lock.fill")
                                    .font(.system(size: 9, weight: .bold))
                                    .foregroundStyle(.orange)
                                    .padding(.horizontal, 5).padding(.vertical, 1)
                                    .background(Color.orange.opacity(0.14), in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .help("已锁定 \(engine.uiPinnedNode)，不会随网速自动切换；点击解除锁定")
                        }
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)

            ScrollView {
                VStack(alignment: .leading, spacing: 2) {
                    groupLabel("概览")
                    sidebarRow(.home)
                    groupLabel("网络")
                    sidebarRow(.nodes)
                    sidebarRow(.conns)
                    sidebarRow(.subs)
                    groupLabel("系统")
                    sidebarRow(.settings)
                }
                .padding(.horizontal, 10)
                .padding(.bottom, 8)
            }

            Spacer(minLength: 0)

            ShellSidebarStatus(engine: engine, onTap: { tabs.tab = .home })
                .padding(10)
        }
        .background(Color(NSColor.controlBackgroundColor).opacity(0.65))
    }

    private func groupLabel(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 11))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 10)
            .padding(.top, 10)
            .padding(.bottom, 2)
    }

    private var settingsHasUpdate: Bool {
        String(describing: engine.appUpdateStatus["phase"] ?? "") == "available"
            || String(describing: engine.kernelUpdateStatus["phase"] ?? "") == "available"
    }

    private func sidebarRow(_ tab: AppTab) -> some View {
        let selected = tabs.tab == tab
        return Button { tabs.tab = tab } label: {
            rowLabel(icon: selected ? tab.selectedIcon : tab.icon, title: tab.title, selected: selected, showDot: tab == .settings && settingsHasUpdate)
        }
        .buttonStyle(.plain)
    }

    private func rowLabel(icon: String, title: String, selected: Bool, showDot: Bool = false) -> some View {
        HStack(spacing: 9) {
            ZStack(alignment: .topTrailing) {
                Image(systemName: icon)
                    .font(.system(size: 13, weight: .medium))
                    .frame(width: 18)
                if showDot {
                    Circle().fill(Color.red).frame(width: 6, height: 6).offset(x: 3, y: -2)
                }
            }
            Text(title)
                .font(.system(size: 13, weight: selected ? .semibold : .regular))
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .foregroundStyle(selected ? XTheme.blue : Color.primary)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(selected ? XTheme.blue.opacity(0.12) : Color.clear)
        )
        .contentShape(Rectangle())
    }
}

/// 内容区唯一响应页面选择的地方：只替换当前页面内容，不重建外层侧栏与顶栏。
private struct TabContentHost: View {
    @ObservedObject var engine: NativeEngine
    @ObservedObject var tabs: TabSelection
    @Binding var wideMode: Bool

    var body: some View {
        let selection = Binding<AppTab>(get: { tabs.tab }, set: { tabs.tab = $0 })
        Group {
            switch tabs.tab {
            case .home:
                HomeTabView(engine: engine, wideMode: wideMode, selectedTab: selection)
            case .nodes:
                NodesTabView(engine: engine, wideMode: wideMode, sortOrder: Binding(
                    get: { tabs.nodesSortOrder },
                    set: { tabs.nodesSortOrder = $0 }
                ))
            case .conns:
                ConnectionsTabView(engine: engine, wideMode: wideMode)
            case .subs:
                SubsTabView(engine: engine, wideMode: wideMode)
            case .settings:
                SettingsTabView(engine: engine, wideMode: $wideMode)
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            UpdateNoticeBar(engine: engine, hidden: tabs.tab == .settings) { tabs.tab = .settings }
        }
        .onChange(of: tabs.tab) { newVal in
            let t = CFAbsoluteTimeGetCurrent()
            AppLog.log(String(format: "ui.tab.change begin=%d t=%.3f", newVal.rawValue, t))
            DispatchQueue.main.async {
                AppLog.log(String(format: "ui.tab.change rendered=%d dt=%.1fms", newVal.rawValue, (CFAbsoluteTimeGetCurrent() - t) * 1000))
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                AppLog.log(String(format: "ui.tab.change flushed=%d dt=%.1fms", newVal.rawValue, (CFAbsoluteTimeGetCurrent() - t) * 1000))
            }
        }
    }
}

/// 全局更新提示条：后台巡检发现应用或内核有新版本时出现在内容区顶部，点“去更新”进入设置页，点关闭仅忽略本次提示
private struct UpdateNoticeBar: View {
    @ObservedObject var engine: NativeEngine
    let hidden: Bool
    let onOpen: () -> Void
    @AppStorage("updatePromptDismissedKey") private var dismissedKey = ""

    private var appAvailable: Bool { String(describing: engine.appUpdateStatus["phase"] ?? "") == "available" }
    private var kernelAvailable: Bool { String(describing: engine.kernelUpdateStatus["phase"] ?? "") == "available" }
    private var appLatest: String { (engine.appUpdateStatus["latest"] as? String) ?? "" }
    private var kernelLatest: String { (engine.kernelUpdateStatus["version"] as? String) ?? "" }
    private var promptKey: String { (appAvailable ? "app:" + appLatest : "") + "|" + (kernelAvailable ? "kernel:" + kernelLatest : "") }
    private var promptText: String {
        if appAvailable && kernelAvailable { return "发现新版本 v\(appLatest) 和新内核 v\(kernelLatest)" }
        if appAvailable { return "发现新版本 v\(appLatest)，可下载安装" }
        return "发现新内核版本 v\(kernelLatest)"
    }

    @ViewBuilder var body: some View {
        if !hidden && (appAvailable || kernelAvailable) && !promptKey.isEmpty && dismissedKey != promptKey {
            HStack(spacing: 10) {
                Image(systemName: "arrow.down.circle.fill")
                    .font(.system(size: 13))
                    .foregroundStyle(XTheme.blue)
                Text(promptText)
                    .font(.system(size: 12.5, weight: .medium))
                    .lineLimit(1)
                Spacer(minLength: 8)
                Button("去更新") { onOpen() }
                    .buttonStyle(XSecondaryButtonStyle(height: 24))
                Button { dismissedKey = promptKey } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 22, height: 22)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("忽略本次更新提示")
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            .background(XTheme.blue.opacity(0.10))
            .overlay(alignment: .bottom) { Divider().opacity(0.45) }
        }
    }
}

// 紧凑模式：悬浮毛玻璃底栏，上滑收缩为靠左主页胶囊（保留 v150 结构约束）
private struct CompactShellHost: View {
    @ObservedObject var engine: NativeEngine
    @ObservedObject var tabs: TabSelection
    @Binding var wideMode: Bool

    @State private var bottomCollapsed = false
    @State private var lastScrollY: CGFloat = 0

    private var settingsHasUpdate: Bool {
        String(describing: engine.appUpdateStatus["phase"] ?? "") == "available"
            || String(describing: engine.kernelUpdateStatus["phase"] ?? "") == "available"
    }

    var body: some View {
        TabContentHost(engine: engine, tabs: tabs, wideMode: $wideMode)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            // 用 safeAreaInset 给悬浮底栏真实占位：滚动内容自动避让，不会出现末行被胶囊压住/半透明穿透。
            .safeAreaInset(edge: .bottom, spacing: 0) {
                bottomBarOverlay
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onReceive(NotificationCenter.default.publisher(for: .imrocketScrollOffset)) { n in
            if let y = n.userInfo?["offset"] as? CGFloat { self.handleScroll(y) }
        }
        .onChange(of: tabs.tab) { _ in
            bottomCollapsed = false
            lastScrollY = 0
        }
    }

    private var bottomBarOverlay: some View {
        HStack {
            if bottomCollapsed {
                Button {
                    withAnimation(.spring(response: 0.32, dampingFraction: 0.86)) {
                        bottomCollapsed = false
                    }
                } label: {
                    Image(systemName: "house.fill")
                        .font(.system(size: 16, weight: .semibold))
                        .frame(width: 22, height: 22)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 10)
                        .background(.ultraThinMaterial, in: Capsule())
                        .overlay(Capsule().strokeBorder(Color.primary.opacity(0.10), lineWidth: 0.6))
                        .shadow(color: Color.black.opacity(0.10), radius: 10, y: 3)
                        .foregroundStyle(XTheme.blue)
                }
                .buttonStyle(PressScaleButtonStyle(pressedScale: 0.92))
                .accessibilityLabel("展开底部导航栏")
                .accessibilityHint("回到首页并恢复完整导航")
                .padding(.leading, 20)
                .transition(.scale(scale: 0.85).combined(with: .opacity))
            } else {
                Spacer(minLength: 0)
                HStack(spacing: 2) {
                    ForEach(AppTab.allCases) { tab in
                        let selected = tabs.tab == tab
                        Button {
                            // 页面切换不做整树 spring 动画：旧实现会把新页面整棵 SwiftUI 视图放进动画事务，
                            // 400px 紧凑窗口切到设置页实测耗时 1–14 秒；按钮按压缩放仍由 PressScaleButtonStyle 提供。
                            tabs.tab = tab
                        } label: {
                            VStack(spacing: 3) {
                                Image(systemName: selected ? tab.selectedIcon : tab.icon)
                                    .font(.system(size: 18, weight: selected ? .semibold : .regular))
                                    .overlay(alignment: .topTrailing) {
                                        if tab == .settings && settingsHasUpdate {
                                            Circle().fill(Color.red).frame(width: 7, height: 7).offset(x: 4, y: -2)
                                        }
                                    }
                                Text(tab.title)
                                    .font(.system(size: 10, weight: selected ? .semibold : .medium))
                            }
                            .frame(width: 64, height: 48)
                            .contentShape(Rectangle())
                            .foregroundStyle(selected ? XTheme.blue : Color.secondary)
                        }
                        .buttonStyle(PressScaleButtonStyle(pressedScale: 0.88))
                        .accessibilityLabel(tab.title + (selected ? "，当前页面" : ""))
                        .accessibilityAddTraits(selected ? [.isSelected] : [])
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(.ultraThinMaterial, in: Capsule())
                .overlay(Capsule().strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.6))
                .shadow(color: Color.black.opacity(0.12), radius: 16, y: 5)
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        // 底栏不完全贴底：与窗口底边留出呼吸空间（X / Instagram 式悬浮胶囊）
        .padding(.bottom, 12)
        .animation(.spring(response: 0.32, dampingFraction: 0.86), value: bottomCollapsed)
    }

    /// offset 为 AppKit NSScrollView clipView 的 bounds.origin.y：顶部 0，向下滚动变大（与 SwiftUI 坐标相反）。
    private func handleScroll(_ offset: CGFloat) {
        MainShellView.debugLastMinY = offset
        MainShellView.debugHandleCalls += 1
        defer { MainShellView.debugCollapsed = bottomCollapsed }
        if offset < 28 {
            // 回到顶部：展开底栏
            if bottomCollapsed { withAnimation(.spring(response: 0.32, dampingFraction: 0.86)) { bottomCollapsed = false } }
        } else if offset > lastScrollY + 4 {
            // 页面向下滚动（内容上移）：收缩为首页小胶囊
            if !bottomCollapsed { withAnimation(.spring(response: 0.32, dampingFraction: 0.86)) { bottomCollapsed = true } }
        } else if offset < lastScrollY - 4 {
            // 页面向上滚动（回看前面）：展开底栏
            if bottomCollapsed { withAnimation(.spring(response: 0.32, dampingFraction: 0.86)) { bottomCollapsed = false } }
        }
        lastScrollY = offset
    }
}

// MARK: - 连接（原生主窗口直达 /connections，规则命中 + 节点链 + 一键断开）

/// 单条实时连接行：独立 Equatable 视图，2 秒轮询刷新时未变化的行直接跳过重算
private struct ConnectionRowView: View, Equatable {
    let row: ConnectionRow
    let hitRule: String?
    let onDisconnect: (String) -> Void
    let onRule: (ConnectionRow) -> Void

    static func == (l: ConnectionRowView, r: ConnectionRowView) -> Bool {
        l.row == r.row && l.hitRule == r.hitRule
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(row.port.isEmpty ? row.host : row.host + ":\(row.port)")
                    .font(.system(size: 13, weight: .semibold))
                    .lineLimit(1).truncationMode(.middle)
                if !row.rule.isEmpty {
                    Label(row.rule, systemImage: "arrow.triangle.branch")
                        .font(.system(size: 11)).foregroundStyle(XTheme.blue).lineLimit(1)
                }
                if !row.chain.isEmpty {
                    Text(row.chain).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                }
                HStack(spacing: 8) {
                    if !row.process.isEmpty { Text(row.process) }
                    if !row.network.isEmpty { Text(row.network.uppercased()) }
                    Text("↑ \(formatBytesCompact(Double(max(0, row.upload)))) · ↓ \(formatBytesCompact(Double(max(0, row.download))))")
                }
                .font(.system(size: 10.5)).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 4)
            VStack(spacing: 4) {
                Button("断开") { onDisconnect(row.id) }
                    .buttonStyle(XSecondaryButtonStyle(height: 26))
                Button(hitRule == nil ? "＋规则" : "编辑规则") { onRule(row) }
                    .buttonStyle(XSecondaryButtonStyle(height: 26))
                    .help(hitRule == nil ? "为这个连接添加分流规则：可选匹配方式与代理 / 直连 / 拦截" : "直接编辑命中当前连接的自定义规则")
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
    }
}

struct ConnectionsTabView: View {
    @ObservedObject var engine: NativeEngine
    @ObservedObject var rowsStore: ConnectionStore
    var wideMode: Bool = false
    @State private var query = ""

    init(engine: NativeEngine, wideMode: Bool = false) {
        self._engine = ObservedObject(wrappedValue: engine)
        self.wideMode = wideMode
        self._rowsStore = ObservedObject(wrappedValue: engine.activity.rows)
    }
    @State private var toastMsg = ""
    @State private var customRules: [String] = []
    @State private var ruleOpen = false
    @State private var ruleOriginal: String? = nil
    @State private var ruleType = "DOMAIN-SUFFIX"
    @State private var ruleValue = ""
    @State private var ruleTarget = "PROXY"
    @State private var ruleError = ""
    @State private var ruleSaving = false

    private let ruleTypeOptions: [(String, String)] = [
        ("DOMAIN-SUFFIX", "域名后缀（含子域名）"),
        ("DOMAIN", "精确域名"),
        ("DOMAIN-KEYWORD", "域名关键字"),
        ("IP-CIDR", "IPv4 / IPv4 段"),
        ("IP-CIDR6", "IPv6 / IPv6 段"),
        ("PROCESS-NAME", "进程名")
    ]

    private var filtered: [ConnectionRow] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return rowsStore.rows }
        return rowsStore.rows.filter { r in
            (r.host + " " + r.rule + " " + r.process + " " + r.network).lowercased().contains(q)
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 10) {
                    Text("实时连接")
                        .font(.system(size: 20, weight: .bold))
                    Text("\(rowsStore.rows.count)")
                        .font(.system(size: 12, weight: .semibold).monospacedDigit())
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 7).padding(.vertical, 2)
                        .background(Color.primary.opacity(0.06), in: Capsule())
                    Spacer()
                    Button("全部断开") {
                        engine.closeAllConnections { ok in
                            toastMsg = ok ? "已断开全部连接" : "断开失败"
                        }
                    }
                    .buttonStyle(XSecondaryButtonStyle(height: 28))
                    .disabled(rowsStore.rows.isEmpty)
                }

                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                    TextField("搜索域名 / IP / 规则 / 进程", text: $query)
                        .textFieldStyle(.plain)
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(Color(NSColor.controlBackgroundColor), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(XTheme.hairline, lineWidth: 0.5))

                if !engine.uiCoreRunning {
                    VStack(spacing: 8) {
                        Image(systemName: "link.badge.plus").font(.system(size: 26)).foregroundStyle(.secondary)
                        Text("开启连接后，这里会实时显示每条连接的规则命中与节点链").font(.system(size: 12.5)).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .center).padding(.vertical, 36)
                } else if filtered.isEmpty {
                    Text(query.isEmpty ? "当前没有活跃连接。打开网页后这里会实时出现。" : "没有匹配的连接")
                        .font(.system(size: 12.5)).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .center).padding(.vertical, 36)
                } else {
                    LazyVStack(spacing: 0) {
                        ForEach(Array(filtered.enumerated()), id: \.element.id) { idx, row in
                            ConnectionRowView(
                                row: row,
                                hitRule: customRule(for: row),
                                onDisconnect: { id in
                                    engine.closeConnection(id) { ok in
                                        toastMsg = ok ? "已断开" : "断开失败"
                                    }
                                },
                                onRule: { r in openRuleEditor(for: r) }
                            )
                            .equatable()
                            if idx < filtered.count - 1 { Divider().overlay(XTheme.hairline) }
                        }
                    }
                    .background(Color(NSColor.controlBackgroundColor))
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(XTheme.hairline, lineWidth: 0.5))
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 12)
            .trackScrollOffset()
        }
        .coordinateSpace(name: "imrocketScroll")
        .background(XTheme.pageBg)
        .xToast($toastMsg)
        .overlay {
            if ruleOpen {
                XModalHost(wideMode: wideMode, maxWidth: 480, maxHeight: 560, onClose: { if !ruleSaving { ruleOpen = false } }) {
                    ruleEditorView
                }
            }
        }
        .animation(.spring(response: 0.30, dampingFraction: 0.86), value: ruleOpen)
        .onAppear {
            AppLog.log("ui.tab.appear.conns")
            engine.setConnectionsVisible(true)
            loadCustomRules()
        }
        .onDisappear { engine.setConnectionsVisible(false) }
    }

    // MARK: 规则识别 / 编辑

    private func normalizedRuleType(_ raw: String) -> String {
        let k = raw.uppercased().replacingOccurrences(of: "-", with: "").replacingOccurrences(of: "_", with: "")
        switch k {
        case "DOMAIN": return "DOMAIN"
        case "DOMAINSUFFIX": return "DOMAIN-SUFFIX"
        case "DOMAINKEYWORD": return "DOMAIN-KEYWORD"
        case "IPCIDR": return "IP-CIDR"
        case "IPCIDR6": return "IP-CIDR6"
        case "PROCESSNAME": return "PROCESS-NAME"
        default: return raw.uppercased()
        }
    }

    private func customRule(for row: ConnectionRow) -> String? {
        let text = row.rule.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        let comps = text.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: true).map(String.init)
        guard let first = comps.first else { return nil }
        let type = normalizedRuleType(first)
        let payload = comps.count > 1 ? comps[1].trimmingCharacters(in: .whitespacesAndNewlines) : ""
        for rule in customRules {
            let parts = rule.split(separator: ",", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
            guard parts.count >= 3 else { continue }
            if parts[0].uppercased() == type && parts[1].caseInsensitiveCompare(payload) == .orderedSame { return rule }
        }
        return nil
    }

    private func loadCustomRules() {
        engine.loadCustomRules { rules in self.customRules = rules }
    }

    private func openRuleEditor(for row: ConnectionRow) {
        ruleError = ""
        if let existing = customRule(for: row) {
            ruleOriginal = existing
            let parts = existing.split(separator: ",", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
            ruleType = parts.count > 0 ? parts[0].uppercased() : "DOMAIN-SUFFIX"
            ruleValue = parts.count > 1 ? parts[1] : row.host
            ruleTarget = parts.count > 2 ? parts[2].uppercased() : "PROXY"
        } else {
            ruleOriginal = nil
            let h = row.host.trimmingCharacters(in: .whitespacesAndNewlines)
            let isV6 = h.contains(":")
            let isV4 = h.range(of: "^[0-9]{1,3}(\\.[0-9]{1,3}){3}$", options: .regularExpression) != nil
            ruleType = isV6 ? "IP-CIDR6" : (isV4 ? "IP-CIDR" : "DOMAIN-SUFFIX")
            if isV6 && !h.contains("/") { ruleValue = h + "/128" }
            else if isV4 && !h.contains("/") { ruleValue = h + "/32" }
            else { ruleValue = h }
            ruleTarget = "PROXY"
        }
        ruleOpen = true
    }

    private var rulePreview: String {
        let built = RouteRuleDraft.build(type: ruleType, value: ruleValue, target: ruleTarget)
        if let r = built.rule { return r }
        return "\(ruleType),\(ruleValue.isEmpty ? "…" : ruleValue),\(ruleTarget)"
    }

    private func saveRuleDraft() {
        guard !ruleSaving else { return }
        ruleError = ""
        let built = RouteRuleDraft.build(type: ruleType, value: ruleValue, target: ruleTarget)
        if let err = built.error { ruleError = err; return }
        ruleSaving = true
        engine.saveCustomRule(type: ruleType, value: ruleValue, target: ruleTarget, originalRule: ruleOriginal) { ok, msg in
            ruleSaving = false
            if ok {
                ruleOpen = false
                toastMsg = msg
                loadCustomRules()
                engine.refreshConnectionsNow()
            } else {
                ruleError = msg.isEmpty ? "保存失败，已回滚原规则" : msg
            }
        }
    }

    private var ruleEditorTitle: String {
        ruleOriginal == nil ? "添加分流规则" : "编辑分流规则"
    }

    private var ruleSaveButtonTitle: String {
        ruleSaving ? "保存中…" : "保存并生效"
    }

    @ViewBuilder
    private var ruleEditorHeader: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(ruleEditorTitle).font(.system(size: 18, weight: .bold))
            Text("选择匹配方式和流量去向；保存后规则置顶并立即热载，无需重启连接")
                .font(.system(size: 11.5)).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var ruleTypeSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("匹配方式").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(.secondary)
            Picker("匹配方式", selection: $ruleType) {
                ForEach(ruleTypeOptions, id: \.0) { opt in
                    Text(opt.1).tag(opt.0)
                }
            }
            .pickerStyle(.menu).labelsHidden().disabled(ruleSaving)
        }
    }

    private var ruleValueSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("匹配内容").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(.secondary)
            TextField(ruleValuePlaceholder, text: $ruleValue)
                .textFieldStyle(.roundedBorder)
                .disabled(ruleSaving)
                .onSubmit { saveRuleDraft() }
            Text(ruleValueHint).font(.system(size: 10.5)).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var ruleTargetSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("流量去向").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(.secondary)
            Picker("流量去向", selection: $ruleTarget) {
                Text("代理 PROXY").tag("PROXY")
                Text("直连 DIRECT").tag("DIRECT")
                Text("拦截 REJECT").tag("REJECT")
            }
            .pickerStyle(.segmented).labelsHidden().disabled(ruleSaving)
            Text("代理：走当前代理组；直连：不经过内核节点；拦截：直接拒绝请求。")
                .font(.system(size: 10.5)).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var rulePreviewSection: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text("生效规则预览").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(.secondary)
            Text(rulePreview)
                .font(.system(size: 12, weight: .medium))
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(10)
                .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            Text("规则会置于自定义规则最前；同匹配方式的旧规则会被替换，确保新去向立即生效。")
                .font(.system(size: 10.5)).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder
    private var ruleErrorBanner: some View {
        if !ruleError.isEmpty {
            HStack(alignment: .top, spacing: 7) {
                Image(systemName: "exclamationmark.circle.fill").font(.system(size: 13)).foregroundStyle(.red)
                Text(ruleError).font(.system(size: 12)).foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                Spacer(minLength: 0)
            }
            .padding(10).frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
    }

    private var ruleEditorForm: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                ruleTypeSection
                ruleValueSection
                ruleTargetSection
                rulePreviewSection
                ruleErrorBanner
            }
            .padding(.vertical, 1)
        }
        .frame(maxHeight: 340)
    }

    private var ruleEditorFooter: some View {
        HStack(spacing: 10) {
            Spacer(minLength: 0)
            Button("取消") { if !ruleSaving { ruleOpen = false } }
                .buttonStyle(XSecondaryButtonStyle(height: 36)).disabled(ruleSaving)
            Button(ruleSaveButtonTitle) { saveRuleDraft() }
                .buttonStyle(XPrimaryButtonStyle(height: 36)).disabled(ruleSaving)
        }
    }

    private var ruleEditorView: some View {
        VStack(alignment: .leading, spacing: 12) {
            ruleEditorHeader
            ruleEditorForm
            ruleEditorFooter
        }
        .padding(18)
        .onExitCommand { if !ruleSaving { ruleOpen = false } }
    }

    private var ruleValuePlaceholder: String {
        switch ruleType {
        case "IP-CIDR": return "例如 203.0.113.8 或 203.0.113.0/24"
        case "IP-CIDR6": return "例如 2001:db8::1 或 2001:db8::/32"
        case "PROCESS-NAME": return "例如 Telegram 或 curl"
        case "DOMAIN-KEYWORD": return "例如 example"
        default: return "例如 example.com"
        }
    }

    private var ruleValueHint: String {
        switch ruleType {
        case "DOMAIN-SUFFIX": return "匹配该域名及其全部子域名，自动转为小写并去掉 *./ 前缀。"
        case "DOMAIN": return "只匹配这一个精确域名。"
        case "DOMAIN-KEYWORD": return "域名中包含该关键字即命中。"
        case "IP-CIDR", "IP-CIDR6": return "不写前缀长度时自动补 /32（IPv4）或 /128（IPv6），也可填写网段。"
        case "PROCESS-NAME": return "按发起连接的进程名匹配，例如某个应用。"
        default: return ""
        }
    }
}

// MARK: - ⌘K 命令面板（键盘模糊搜索：页面 / 节点 / 开关，一步直达）

struct CommandPaletteView: View {
    @ObservedObject var engine: NativeEngine
    @Binding var selectedTab: AppTab
    @Binding var isPresented: Bool
    @State private var query = ""
    @State private var nodes: [String] = []
    @State private var highlighted = 0
    @FocusState private var fieldFocused: Bool

    enum ActionKind { case tab(AppTab), node(String), toggleConnect, toggleSysProxy, toggleTun, mode(String) }

    struct Entry: Identifiable {
        let id: String
        let kind: ActionKind
        let icon: String
        let title: String
        let sub: String
    }

    private var entries: [Entry] {
        var out: [Entry] = []
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let match: (String) -> Bool = { q.isEmpty || $0.lowercased().contains(q) }

        if match("页面 首页") { out.append(Entry(id: "tab-home", kind: .tab(.home), icon: "house", title: "首页", sub: "页面")) }
        if match("页面 节点") { out.append(Entry(id: "tab-nodes", kind: .tab(.nodes), icon: "server.rack", title: "节点", sub: "页面")) }
        if match("页面 连接") { out.append(Entry(id: "tab-conns", kind: .tab(.conns), icon: "link", title: "连接", sub: "页面")) }
        if match("页面 订阅") { out.append(Entry(id: "tab-subs", kind: .tab(.subs), icon: "arrow.triangle.2.circlepath", title: "订阅", sub: "页面")) }
        if match("页面 设置") { out.append(Entry(id: "tab-settings", kind: .tab(.settings), icon: "gearshape", title: "设置", sub: "页面")) }

        if match("开关 连接 断开") {
            out.append(Entry(id: "toggle-connect", kind: .toggleConnect, icon: engine.uiConnected ? "stop.circle" : "play.circle",
                             title: engine.uiConnected ? "断开连接" : "开启连接", sub: "开关"))
        }
        if match("开关 系统代理 sysproxy") {
            out.append(Entry(id: "toggle-sysproxy", kind: .toggleSysProxy, icon: "network",
                             title: (engine.uiSysProxyOn ? "关闭" : "开启") + "系统代理", sub: "开关"))
        }
        if match("开关 tun 增强 全局") {
            out.append(Entry(id: "toggle-tun", kind: .toggleTun, icon: "globe.asia.australia.fill",
                             title: engine.uiTunEnabled ? "关闭 TUN 增强" : "开启 TUN 增强", sub: "开关"))
        }
        for (m, name) in [("rule", "规则"), ("global", "全局"), ("direct", "直连")] where match("模式 " + name) {
            out.append(Entry(id: "mode-" + m, kind: .mode(m), icon: "arrow.left.arrow.right",
                             title: "切换到「" + name + "」模式", sub: "模式"))
        }
        for n in nodes where match("节点 " + n) {
            out.append(Entry(id: "node-" + n, kind: .node(n), icon: "circle", title: n, sub: "节点"))
        }
        return Array(out.prefix(40))
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("搜索页面 / 节点 / 开关…", text: $query)
                    .textFieldStyle(.plain)
                    .font(.system(size: 15))
                    .focused($fieldFocused)
                    .onSubmit { if let e = entries[safe: highlighted] { run(e) } }
                Text("esc").font(.system(size: 10)).foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 14).padding(.vertical, 12)
            Divider().overlay(XTheme.hairline)
            if entries.isEmpty {
                Text("没有匹配的命令").foregroundStyle(.secondary).padding(24)
            } else {
                ScrollView {
                    VStack(spacing: 2) {
                        ForEach(Array(entries.enumerated()), id: \.element.id) { idx, e in
                            Button { run(e) } label: {
                                HStack(spacing: 10) {
                                    Image(systemName: e.icon).frame(width: 18).foregroundStyle(idx == highlighted ? XTheme.blue : .secondary)
                                    Text(e.title).font(.system(size: 13)).lineLimit(1)
                                    Spacer()
                                    Text(e.sub).font(.system(size: 10.5)).foregroundStyle(.tertiary)
                                }
                                .padding(.horizontal, 10).padding(.vertical, 7)
                                .background(idx == highlighted ? XTheme.blue.opacity(0.10) : Color.clear, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .onHover { over in if over { highlighted = idx } }
                        }
                    }
                    .padding(6)
                }
                .frame(maxHeight: 380)
            }
        }
        .frame(maxWidth: .infinity)
        .background(Color(NSColor.windowBackgroundColor))
        .onAppear {
            fieldFocused = true
            engine.fetchNodes { items, _, _ in nodes = items.map { $0.name } }
        }
        .onChange(of: query) { _ in highlighted = 0 }
        .background(Button("") { isPresented = false }.keyboardShortcut(.escape, modifiers: []).opacity(0).frame(width: 0, height: 0))
    }

    private func run(_ e: Entry) {
        isPresented = false
        switch e.kind {
        case .tab(let t): selectedTab = t
        case .node(let n): engine.selectNode(n)
        case .toggleConnect: engine.setConnected(!engine.uiConnected)
        case .toggleSysProxy: engine.setSystemProxy(!engine.uiSysProxyOn)
        case .toggleTun: engine.setTun(!engine.uiTunEnabled)
        case .mode(let m): engine.switchMode(m)
        }
    }
}

private extension Array {
    subscript(safe i: Int) -> Element? { i >= 0 && i < count ? self[i] : nil }
}

// MARK: - 首页（直达服务器列表 × X 风视觉层级）

struct HomeTabView: View {
    @ObservedObject var engine: NativeEngine
    @ObservedObject var rate: RateStore
    var wideMode: Bool
    @Binding var selectedTab: AppTab
    @State private var healNote = ""

    init(engine: NativeEngine, wideMode: Bool, selectedTab: Binding<AppTab>) {
        self._engine = ObservedObject(wrappedValue: engine)
        self._rate = ObservedObject(wrappedValue: engine.activity.rate)
        self.wideMode = wideMode
        self._selectedTab = selectedTab
    }
    @State private var healing = false
    @State private var toastMsg = ""
    @State private var previewNodes: [NodeItem] = []
    @State private var loadingPreview = false
    @State private var testingNames: Set<String> = []
    @State private var refreshSpin = false
    @State private var detailNode: NodeItem? = nil

    /// 首页「服务器」区：统一展示所有分组中延迟最快的 6 条节点（按延迟升序），控制首屏长度，与节点页分组浏览互补
    private var visibleNodes: [NodeItem] { Array(previewNodes.prefix(6)) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                // 1. 连接主卡：信息层级 + X 蓝分段控件 + 实时曲线
                VStack(alignment: .leading, spacing: 14) {
                    HStack(spacing: 13) {
                        MainStatusIcon(engine: engine, size: 54)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(statusTitle)
                                .font(.system(size: 21, weight: .bold))
                            HStack(spacing: 6) {
                                Text(subtitleText)
                                    .font(.system(size: 12.5))
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                                if !engine.uiPinnedNode.isEmpty && engine.uiConnected {
                                    Button { engine.unpinCurrentNode() } label: {
                                        Label("已锁定", systemImage: "lock.fill")
                                            .font(.system(size: 9.5, weight: .bold))
                                            .foregroundStyle(.orange)
                                            .padding(.horizontal, 6).padding(.vertical, 2)
                                            .background(Color.orange.opacity(0.14), in: Capsule())
                                    }
                                    .buttonStyle(.plain)
                                    .help("已锁定 \(engine.uiPinnedNode)，不会随网速自动切换；点击解除锁定")
                                }
                            }
                        }
                        Spacer(minLength: 8)
                        Toggle("连接", isOn: Binding(
                            get: { engine.uiConnected },
                            set: { on in engine.setConnected(on) }
                        ))
                        .tint(XTheme.blue)
                        .toggleStyle(.switch)
                        .labelsHidden()
                        .controlSize(.large)
                    }

                    if !wideMode {
                        // 测试兼容锚点：卡片内模式选择器仅紧凑模式展示
                        Divider().overlay(XTheme.hairline)
                        Picker("路由模式", selection: Binding(
                            get: { engine.uiMode },
                            set: { engine.switchMode($0) }
                        )) {
                            Text("规则").tag("rule")
                            Text("全局").tag("global")
                            Text("直连").tag("direct")
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                    }

                    // 实时上下行速率与曲线（Apple 极简大字号数字 + 原生柔和分层）
                    HStack(alignment: .center, spacing: 14) {
                        VStack(alignment: .leading, spacing: 7) {
                            VStack(alignment: .leading, spacing: 1) {
                                HStack(spacing: 4) {
                                    Image(systemName: "arrow.down").font(.system(size: 9.5, weight: .bold))
                                    Text("下载").font(.system(size: 10.5, weight: .semibold))
                                }
                                .foregroundStyle(XTheme.blue)
                                Text(formatSpeed(rate.downRate))
                                    .font(.system(size: 24, weight: .bold, design: .rounded).monospacedDigit())
                                    .lineLimit(1).minimumScaleFactor(0.58)
                            }
                            VStack(alignment: .leading, spacing: 1) {
                                HStack(spacing: 4) {
                                    Image(systemName: "arrow.up").font(.system(size: 9, weight: .bold))
                                    Text("上传").font(.system(size: 10, weight: .medium))
                                }
                                .foregroundStyle(.orange)
                                Text(formatSpeed(rate.upRate))
                                    .font(.system(size: 13, weight: .semibold, design: .rounded).monospacedDigit())
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1).minimumScaleFactor(0.7)
                            }
                        }
                        .frame(width: 134, alignment: .leading)
                        Rectangle().fill(XTheme.hairline).frame(width: 0.5, height: 54)
                        SpeedSparkline(values: rate.uiRateHistory, height: 66)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 13)
                    .background(Color.primary.opacity(0.032), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 13, style: .continuous).strokeBorder(XTheme.hairline, lineWidth: 0.5))

                    if !engine.uiExitIp.isEmpty || engine.uiKillswitchActive || engine.uiTunActive {
                        HStack(spacing: 7) {
                            if !engine.uiExitIp.isEmpty {
                                Label("出口 \(engine.uiExitIp)", systemImage: "globe")
                                    .font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
                                    .textSelection(.enabled)
                                    .padding(.horizontal, 9).padding(.vertical, 5)
                                    .background(Color.primary.opacity(0.045), in: Capsule())
                            }
                            if engine.uiTunActive {
                                Label("TUN", systemImage: "lock.shield.fill")
                                    .font(.system(size: 11, weight: .semibold)).foregroundStyle(XTheme.blue)
                                    .padding(.horizontal, 9).padding(.vertical, 5)
                                    .background(XTheme.blue.opacity(0.1), in: Capsule())
                            }
                            if engine.uiKillswitchActive {
                                Label("断网保护", systemImage: "shield.lefthalf.filled")
                                    .font(.system(size: 11, weight: .semibold)).foregroundStyle(.orange)
                                    .padding(.horizontal, 9).padding(.vertical, 5)
                                    .background(Color.orange.opacity(0.11), in: Capsule())
                            }
                            Spacer(minLength: 0)
                        }
                    }
                }
                .padding(16)
                .cardSurface()

                // 2. 服务器列表直达（首页核心体验：直接展开订阅节点）
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 8) {
                        Text("服务器")
                            .font(.system(size: 14, weight: .semibold)).foregroundStyle(.secondary)
                        Text(visibleNodes.isEmpty ? "最快" : "最快 \(visibleNodes.count)")
                            .font(.system(size: 11, weight: .semibold).monospacedDigit())
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 7).padding(.vertical, 2)
                            .background(Color.primary.opacity(0.06), in: Capsule())
                            .help("按实时延迟从所有分组中选出最快的 6 个节点")
                        Spacer()
                        Button {
                            refreshPreviewAndSubs()
                        } label: {
                            Image(systemName: "arrow.triangle.2.circlepath")
                                .font(.system(size: 13, weight: .medium))
                                .rotationEffect(.degrees(refreshSpin ? 360 : 0))
                        }
                        .buttonStyle(.plain).foregroundStyle(.secondary)
                        .help("更新订阅并刷新节点")

                        Button {
                            testPreviewDelays()
                        } label: {
                            Image(systemName: "speedometer").font(.system(size: 14, weight: .medium))
                        }
                        .buttonStyle(.plain).foregroundStyle(.secondary)
                        .disabled(!engine.uiCoreRunning)
                        .help(engine.uiCoreRunning ? "测试当前列表延迟" : "请先开启连接再测速")

                        Button { selectedTab = .nodes } label: {
                            Text("全部 ›").font(.system(size: 12.5, weight: .medium)).foregroundStyle(XTheme.blue)
                        }
                        .buttonStyle(.plain)
                    }

                    if loadingPreview && previewNodes.isEmpty {
                        ForEach(0..<4, id: \.self) { _ in ShimmerSkeletonRow() }
                    } else if visibleNodes.isEmpty {
                        VStack(spacing: 8) {
                            Text(previewNodes.isEmpty && !engine.uiCoreRunning ? "开启连接后在此直接切换节点" : "暂无节点，请先在订阅页导入机场链接")
                                .font(.system(size: 12.5)).foregroundStyle(.secondary)
                            if previewNodes.isEmpty && engine.uiCoreRunning {
                                Button("去添加订阅") { selectedTab = .subs }
                                    .buttonStyle(XPrimaryButtonStyle())
                            } else {
                                Button("开启连接") { engine.setConnected(true) }
                                    .buttonStyle(XPrimaryButtonStyle())
                            }
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 22)
                    } else {
                        LazyVStack(spacing: 0) {
                            ForEach(Array(visibleNodes.enumerated()), id: \.element.id) { idx, item in
                                HStack(spacing: 11) {
                                    // 只有左侧信息区负责“切换节点”，右侧测速按钮独立命中，避免点测速顺带把当前节点切走
                                    Button { chooseNode(item) } label: {
                                        HStack(spacing: 11) {
                                            NodeAvatar(name: item.name, size: 34)
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(item.name)
                                                    .font(.system(size: 13.5, weight: item.isCurrent ? .semibold : .regular))
                                                    .foregroundStyle(item.isCurrent ? XTheme.blue : Color.primary)
                                                    .lineLimit(1)
                                                Text(item.type.uppercased())
                                                    .font(.system(size: 10, weight: .medium)).foregroundStyle(.secondary)
                                            }
                                            Spacer(minLength: 6)
                                        }
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .help("切换到 \(item.name)")
                                    Button {
                                        runSingleTest(item)
                                    } label: {
                                        DelayPill(delay: item.delay, testing: testingNames.contains(item.id))
                                    }
                                    .buttonStyle(.plain)
                                    .help("点击测试此节点延迟")

                                    if item.isCurrent {
                                        Image(systemName: "checkmark").font(.system(size: 12, weight: .bold)).foregroundStyle(XTheme.blue).frame(width: 18)
                                    } else {
                                        Color.clear.frame(width: 18, height: 1)
                                    }
                                }
                                .padding(.horizontal, 12)
                                .padding(.vertical, 9)
                                .background(item.isCurrent ? XTheme.blue.opacity(0.09) : Color.clear)
                                .contextMenu {
                                    Button("设为当前节点") { chooseNode(item) }
                                    Button("测试延迟") { runSingleTest(item) }
                                    Button("复制节点名称") { copyToPasteboard(item.name) }
                                }
                                if idx < visibleNodes.count - 1 {
                                    Divider().overlay(XTheme.hairline).padding(.leading, 57)
                                }
                            }
                        }
                        .background(Color(NSColor.controlBackgroundColor))
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(XTheme.hairline, lineWidth: 0.5))
                    }
                }

                // 3. 智能工具双卡：一键选优 + 一键体检（原生守护）
                // 两张卡固定同高、按钮等宽贴底：标题 / 两行说明 / 主按钮形成统一基线
                HStack(alignment: .top, spacing: 12) {
                    VStack(alignment: .leading, spacing: 9) {
                        HStack(spacing: 8) {
                            ZStack {
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .fill(XTheme.blue.opacity(0.12)).frame(width: 28, height: 28)
                                Image(systemName: "bolt.fill")
                                    .font(.system(size: 13, weight: .bold)).foregroundStyle(XTheme.blue)
                            }
                            Text("智能选优")
                                .font(.system(size: 13.5, weight: .semibold))
                        }
                        Text("自动测速并切换到最快节点")
                            .font(.system(size: 11.5)).foregroundStyle(.secondary)
                            .lineLimit(2)
                            .frame(minHeight: 30, alignment: .topLeading)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        Button("自动选最快") {
                            engine.pickFastest { ok, name, d in
                                let autoSmart = ((engine.settings()["smartPickGroup"] as? Bool) ?? false) || ((engine.settings()["smartPickCross"] as? Bool) ?? false)
                                toastMsg = ok ? (autoSmart ? "已选最快节点 \(name)（\(d)ms）" : "已选最快并固定节点 \(name)（\(d)ms）") : "暂未测到可用节点"
                                reloadPreview()
                            }
                        }
                        .buttonStyle(XPrimaryButtonStyle(height: 32, fullWidth: true))
                        .disabled(!engine.uiCoreRunning)
                    }
                    .padding(14).frame(maxWidth: .infinity, minHeight: 132, maxHeight: .infinity, alignment: .topLeading).cardSurface()

                    VStack(alignment: .leading, spacing: 9) {
                        HStack(spacing: 8) {
                            ZStack {
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .fill(Color.green.opacity(0.13)).frame(width: 28, height: 28)
                                Image(systemName: "stethoscope")
                                    .font(.system(size: 13, weight: .semibold)).foregroundStyle(.green)
                            }
                            Text("健康自愈")
                                .font(.system(size: 13.5, weight: .semibold))
                        }
                        Text(engine.uiConnected ? "30s 自动巡检中 · " + friendlyAction(engine.uiLastAction) : "一键检查内核、代理与节点")
                            .font(.system(size: 11.5)).foregroundStyle(.secondary)
                            .lineLimit(2)
                            .frame(minHeight: 30, alignment: .topLeading)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                        Button(healing ? "正在体检…" : "一键体检修复") { runHeal() }
                            .buttonStyle(XSecondaryButtonStyle(height: 32, fullWidth: true))
                            .disabled(healing)
                    }
                    .padding(14).frame(maxWidth: .infinity, minHeight: 132, maxHeight: .infinity, alignment: .topLeading).cardSurface()
                }

                if !healNote.isEmpty {
                    Text(healNote)
                        .font(.system(size: 12)).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 4)
                }
                if !engine.uiBusy.isEmpty || !engine.uiLastError.isEmpty {
                    HStack(spacing: 8) {
                        if !engine.uiBusy.isEmpty {
                            ProgressView().controlSize(.small)
                            Text(engine.uiBusy)
                        } else {
                            Image(systemName: "info.circle")
                            Text(engine.uiLastError)
                        }
                        Spacer()
                    }
                    .font(.system(size: 12)).foregroundStyle(.secondary)
                    .padding(.horizontal, 4)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, wideMode ? 24 : 12)
            .trackScrollOffset()
        }
        .coordinateSpace(name: "imrocketScroll")
        .background(XTheme.pageBg)
        .refreshable { await refreshPreviewAsync() }
        .xToast($toastMsg)
        .onAppear { AppLog.log("ui.tab.appear.home"); reloadPreview() }
        .onChange(of: engine.uiCurrentNode) { _ in syncCurrentFlag() }
        .onReceive(engine.$dataRevision) { _ in reloadPreview() }
        .overlay { if let n = detailNode { NodeDetailHost(node: n, wideMode: wideMode, engine: engine, onClose: { detailNode = nil }) } }
    }

    private var statusTitle: String {
        if engine.uiConnected {
            if engine.uiTunActive { return "已连接 · TUN 增强" }
            if engine.uiSysProxyActive { return "已连接 · 系统代理" }
            return "已连接 · 本地代理"
        }
        return engine.uiCoreRunning ? "内核运行中" : "未连接"
    }

    private var subtitleText: String {
        if engine.uiConnected {
            let node = engine.uiCurrentNode.isEmpty ? "\(engine.uiKernel) \(engine.uiCoreVersion)" : engine.uiCurrentNode
            if !engine.uiTunActive && !engine.uiSysProxyActive {
                return "\(node) · 127.0.0.1:\(engine.uiMixedPort)（未修改系统代理）"
            }
            return node
        }
        return "点击开关开启连接"
    }

    private func syncCurrentFlag() {
        let cur = engine.uiCurrentNode
        previewNodes = previewNodes.map { var c = $0; c.isCurrent = (c.name == cur); return c }
    }

    /// 延迟变化后重新按最快排序，保证首页「最快 6」始终按最新延迟升序展示（未测出延迟的排最后）
    private func resortPreview() {
        previewNodes.sort { a, b in
            switch (a.delay, b.delay) {
            case let (x?, y?) where x != y: return x < y
            case (_?, nil): return true
            case (nil, _?): return false
            default: return a.name.localizedCompare(b.name) == .orderedAscending
            }
        }
    }

    private func reloadPreview() {
        loadingPreview = true
        engine.fetchNodes { items, _, _ in
            self.previewNodes = items.map { var c = $0; c.isCurrent = (c.name == self.engine.uiCurrentNode); return c }
            self.resortPreview()
            self.loadingPreview = false
            // 自动补齐实时延迟：跨全部分组挑候选测速，完成后通过 dataRevision 刷新最快 6 列表
            self.engine.refreshFastestDelays()
        }
    }

    private func chooseNode(_ item: NodeItem) {
        let previous = previewNodes
        withAnimation(.spring(response: 0.28, dampingFraction: 0.8)) {
            previewNodes = previewNodes.map { var c = $0; c.isCurrent = (c.name == item.name); return c }
        }
        if !engine.uiCoreRunning {
            engine.setConnected(true) { ok, msg in
                if ok {
                    applyHomeChoice(item, revert: previous)
                } else {
                    previewNodes = previous
                    toastMsg = msg.isEmpty ? "开启连接失败，请稍后重试" : "开启连接失败：\(msg)"
                }
            }
        } else {
            applyHomeChoice(item, revert: previous)
        }
    }

    private func applyHomeChoice(_ item: NodeItem, revert: [NodeItem]) {
        engine.selectNode(item.name) { ok in
            if !ok {
                previewNodes = revert
                toastMsg = "切换节点失败，请稍后重试"
            }
        }
    }

    private func runSingleTest(_ item: NodeItem) {
        guard !testingNames.contains(item.id) else { return }
        if !engine.uiCoreRunning { toastMsg = "请先开启连接再测速"; return }
        testingNames.insert(item.id)
        engine.testSingleDelay(item.name) { d in
            testingNames.remove(item.id)
            if let idx = previewNodes.firstIndex(where: { $0.id == item.id }) {
                previewNodes[idx].delay = d > 0 ? d : nil
                resortPreview()
            }
        }
    }

    private func testPreviewDelays() {
        let names = visibleNodes.map { $0.name }
        guard !names.isEmpty else { return }
        guard engine.uiCoreRunning else { toastMsg = "请先开启连接再测速"; return }
        for n in previewNodes where names.contains(n.name) { testingNames.insert(n.id) }
        engine.testDelays(names) { map in
            for i in previewNodes.indices where names.contains(previewNodes[i].name) {
                let d = map[previewNodes[i].name] ?? 0
                previewNodes[i].delay = d > 0 ? d : nil
                testingNames.remove(previewNodes[i].id)
            }
            resortPreview()
        }
    }

    private func refreshPreviewAndSubs() {
        guard !refreshSpin else { return }
        refreshSpin = true
        engine.updateAllSubscriptions { ok, msg in
            _ = ok
            refreshSpin = false
            reloadPreview()
            toastMsg = msg
        }
    }

    private func refreshPreviewAsync() async {
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            engine.updateAllSubscriptions { _, _ in
                self.reloadPreview()
                cont.resume()
            }
        }
    }

    private func runHeal() {
        healing = true
        healNote = ""
        engine.queue.async {
            let r = engine.autoHeal()
            // autoHeal 返回契约：summary: String / remaining: [String] / changed: Bool / repaired: Bool / steps: [[String: Any]]
            let remaining = (r["remaining"] as? [String]) ?? []
            let summary = (r["summary"] as? String) ?? ""
            let changed = (r["changed"] as? Bool) ?? false
            let steps = (r["steps"] as? [[String: Any]]) ?? []
            let changedSteps = steps.filter { ($0["action"] as? String) == "pick_fastest" || ($0["action"] as? String) == "connect" || ($0["action"] as? String) == "disconnect" }
            let text: String
            if !remaining.isEmpty {
                text = "体检完成，仍有问题：" + remaining.joined(separator: "、")
            } else if changed {
                text = summary.isEmpty ? "已自动修复完成" : summary
            } else {
                text = summary.isEmpty ? "体检通过：内核、节点、系统代理均正常" : summary
            }
            DispatchQueue.main.async {
                self.healing = false
                self.healNote = text
                self.toastMsg = text
                _ = changedSteps
            }
        }
    }
}

struct StatBox: View {
    let icon: String
    let label: String
    let value: String
    let tint: Color
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                Image(systemName: icon).foregroundStyle(tint)
                Text(label).font(.caption).foregroundStyle(.secondary)
            }
            Text(value).font(.title3.weight(.semibold).monospacedDigit()).lineLimit(1).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .cardSurface()
    }
}
// MARK: - 节点页（X / Instagram 搜索、分段排序、左滑动作、详情 Sheet）

enum NodeSortOrder: String, CaseIterable {
    case `default` = "默认"
    case delay = "延迟"
    case name = "名称"
}

private struct NodeGroupViewData: Identifiable {
    let id: String
    let name: String
    let items: [NodeItem]
}

struct NodesTabView: View {
    @ObservedObject var engine: NativeEngine
    var wideMode: Bool = false
    @Binding var sortOrder: NodeSortOrder
    @State private var items: [NodeItem] = []
    @State private var groups: [NodeGroupData] = []
    // 默认只展开当前节点所在分组；其余分组折叠，避免上千个节点的分组在进入页面时一次性建完整视图树
    @State private var expandedGroups: Set<String> = []
    @State private var didInitGroups = false
    // 单个分组分批渲染，首屏最多 60 行，展开更多再追加；防止超大订阅组把 SwiftUI 主线程和内存打满
    @State private var groupRowLimits: [String: Int] = [:]
    @State private var query = ""
    @State private var loading = true
    @State private var groupName = "PROXY"
    @State private var groupDelayNote = ""
    @State private var testingGroup = false
    @State private var testingIds: Set<String> = []
    @State private var toastMsg = ""
    @State private var detailNode: NodeItem? = nil

    private var queryText: String { query.trimmingCharacters(in: .whitespaces) }

    private func matches(_ item: NodeItem) -> Bool {
        if queryText.isEmpty { return true }
        return item.name.localizedCaseInsensitiveContains(queryText) || item.type.localizedCaseInsensitiveContains(queryText)
    }

    private func sorted(_ list: [NodeItem]) -> [NodeItem] {
        switch sortOrder {
        case .default: return list
        case .delay:
            return list.sorted { ($0.delay ?? 99999) < ($1.delay ?? 99999) }
        case .name:
            return list.sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
        }
    }

    var filtered: [NodeItem] { sorted(items.filter(matches)) }

    private var shownGroups: [NodeGroupViewData] {
        let byName = Dictionary(items.map { ($0.name, $0) }, uniquingKeysWith: { a, _ in a })
        return groups.compactMap { g in
            let list = sorted(g.nodeNames.compactMap { name -> NodeItem? in
                guard let it = byName[name], matches(it) else { return nil }
                return it
            })
            guard !list.isEmpty else { return nil }
            return NodeGroupViewData(id: g.id, name: g.name, items: list)
        }
    }

    var body: some View {
        VStack(spacing: 8) {
            // 顶部毛玻璃搜索区 + 分段排序
            VStack(spacing: 8) {
                HStack(spacing: 8) {
                    HStack(spacing: 6) {
                        Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                        TextField("搜索节点名称或协议", text: $query)
                            .textFieldStyle(.plain)
                        if !query.isEmpty {
                            Button { query = "" } label: {
                                Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 10).padding(.vertical, 7)
                    .background(Color.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                    Button { reload() } label: {
                        Image(systemName: "arrow.clockwise").font(.system(size: 13, weight: .medium))
                    }
                    .buttonStyle(XSecondaryButtonStyle(height: 32))
                    .help("刷新节点列表")
                }

                HStack(spacing: 8) {
                    Text(groupDelayNote.isEmpty ? (groups.isEmpty ? "\(groupName) · \(filtered.count) 个节点" : "\(shownGroups.count) 个分组 · \(filtered.count) 个节点") : groupDelayNote)
                        .font(.system(size: 11.5)).foregroundStyle(.secondary).lineLimit(1)
                    Spacer()
                    Picker("排序", selection: $sortOrder) {
                        ForEach(NodeSortOrder.allCases, id: \.self) { s in Text(s.rawValue).tag(s) }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .frame(width: 150)
                    .controlSize(.small)

                    Button(testingGroup ? "测速中" : "测速") { testAll() }
                        .buttonStyle(XPrimaryButtonStyle(height: 28))
                        .disabled(testingGroup || items.isEmpty)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 4)

            if loading && items.isEmpty {
                VStack(spacing: 8) {
                    ForEach(0..<8, id: \.self) { _ in ShimmerSkeletonRow().padding(.horizontal, 16) }
                }
                .padding(.top, 4)
                Spacer()
            } else if filtered.isEmpty {
                Spacer()
                VStack(spacing: 8) {
                    Image(systemName: items.isEmpty ? "server.rack" : "magnifyingglass")
                        .font(.system(size: 34)).foregroundStyle(.secondary)
                    Text(items.isEmpty ? "暂无节点" : "没有匹配的节点").font(.headline)
                    Text(items.isEmpty ? "开启连接后同步订阅节点，或去订阅页导入" : "换个关键词试试")
                        .font(.callout).foregroundStyle(.secondary)
                }
                Spacer()
            } else {
                ScrollView {
                    LazyVStack(spacing: 12) {
                        ForEach(shownGroups) { group in
                            groupCard(group)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 4)
                    .padding(.bottom, 12)
                    .trackScrollOffset()
                }
                .coordinateSpace(name: "imrocketScroll")
            }
        }
        .background(XTheme.pageBg)
        .onAppear { AppLog.log("ui.tab.appear.nodes"); reload() }
        .onChange(of: engine.uiCurrentNode) { _ in syncCurrent() }
        .onReceive(engine.$dataRevision) { _ in reload() }
        .xToast($toastMsg)
        .overlay { if let n = detailNode { NodeDetailHost(node: n, wideMode: wideMode, engine: engine, onClose: { detailNode = nil }) } }
    }

    private func groupCard(_ group: NodeGroupViewData) -> some View {
        // 搜索时强制展开所有命中的分组，避免结果藏在折叠组里
        let collapsed = queryText.isEmpty && !expandedGroups.contains(group.id)
        let locked = !engine.uiPinnedNode.isEmpty
        let tint: Color = locked ? .orange : XTheme.blue
        let pageSize = 60
        let limit = groupRowLimits[group.id] ?? pageSize
        var visibleItems = Array(group.items.prefix(limit))
        // 当前节点若排在 60 行之后，用当前节点替换本批最后一行，保证锁定/当前状态始终可见
        if visibleItems.count >= limit, let cur = group.items.first(where: { $0.isCurrent }),
           !visibleItems.contains(where: { $0.id == cur.id }), !visibleItems.isEmpty {
            visibleItems[visibleItems.count - 1] = cur
        }
        return VStack(spacing: 0) {
            Button {
                if queryText.isEmpty {
                    if expandedGroups.contains(group.id) { expandedGroups.remove(group.id) }
                    else { expandedGroups.insert(group.id) }
                }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: collapsed ? "chevron.right" : "chevron.down")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(.secondary)
                        .frame(width: 12)
                    Image(systemName: "square.stack.3d.up.fill")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(XTheme.blue)
                    Text(group.name)
                        .font(.system(size: 13.5, weight: .semibold))
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if group.items.contains(where: { $0.isCurrent }) {
                        Text(locked ? "当前 · 已锁定" : "当前")
                            .font(.system(size: 9.5, weight: .bold))
                            .foregroundStyle(tint)
                            .padding(.horizontal, 5).padding(.vertical, 1)
                            .background(tint.opacity(0.13), in: Capsule())
                    }
                    Spacer(minLength: 4)
                    Text("\(group.items.count)")
                        .font(.system(size: 11, weight: .medium).monospacedDigit())
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Color.primary.opacity(0.055), in: Capsule())
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(collapsed ? "展开分组 \(group.name)" : "收起分组 \(group.name)")
            if !collapsed {
                Divider().overlay(XTheme.hairline).padding(.leading, 12)
                ForEach(Array(visibleItems.enumerated()), id: \.element.id) { idx, item in
                    nodeRow(item)
                    if idx < visibleItems.count - 1 || group.items.count > visibleItems.count {
                        Divider().overlay(XTheme.hairline).padding(.leading, 62)
                    }
                }
                if group.items.count > visibleItems.count {
                    Button {
                        groupRowLimits[group.id] = limit + pageSize
                    } label: {
                        Text("展开更多 · 还有 \(group.items.count - visibleItems.count) 个节点")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(XTheme.blue)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 11)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help("再显示 \(min(pageSize, group.items.count - visibleItems.count)) 个节点")
                }
            }
        }
        .background(Color(NSColor.controlBackgroundColor), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(XTheme.hairline, lineWidth: 0.5))
    }

    private func nodeRow(_ item: NodeItem) -> some View {
        HStack(spacing: 11) {
            // 左侧信息区单独作为“设为当前节点”按钮：点延迟胶囊/详情按钮不会误触发切换节点
            Button { choose(item) } label: {
                HStack(spacing: 11) {
                    NodeAvatar(name: item.name, size: 36)
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 5) {
                            Text(item.name)
                                .font(.system(size: 14, weight: item.isCurrent ? .semibold : .regular))
                                .foregroundStyle(item.isCurrent ? XTheme.blue : Color.primary)
                                .lineLimit(1)
                            if item.isCurrent {
                                Text("当前")
                                    .font(.system(size: 9.5, weight: .bold))
                                    .foregroundStyle(XTheme.blue)
                                    .padding(.horizontal, 5).padding(.vertical, 1)
                                    .background(XTheme.blue.opacity(0.13), in: Capsule())
                            }
                            if item.isCurrent && !engine.uiPinnedNode.isEmpty {
                                Text("已锁定")
                                    .font(.system(size: 9.5, weight: .bold))
                                    .foregroundStyle(.orange)
                                    .padding(.horizontal, 5).padding(.vertical, 1)
                                    .background(Color.orange.opacity(0.14), in: Capsule())
                            }
                        }
                        Text(item.type.isEmpty ? "PROXY" : item.type.uppercased())
                            .font(.system(size: 10.5, weight: .medium)).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 6)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("切换到 \(item.name)")
            Button { runSingle(item) } label: {
                DelayPill(delay: item.delay, testing: testingIds.contains(item.id))
            }
            .buttonStyle(.plain)
            .help("点击单独测速")

            Button { detailNode = item } label: {
                Image(systemName: "info.circle").font(.system(size: 16)).foregroundStyle(.secondary.opacity(0.8))
            }
            .buttonStyle(.plain)
            .help("节点详情")
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 10)
        .background(item.isCurrent ? XTheme.blue.opacity(0.07) : Color.clear)
        .contextMenu {
            Button("设为当前节点") { choose(item) }
            Button("测试延迟") { runSingle(item) }
            Button("查看与编辑") { detailNode = item }
            Button("复制节点名称") { copyToPasteboard(item.name); toastMsg = "已复制节点名称" }
        }
    }

    private func reload() {
        loading = items.isEmpty && groups.isEmpty
        engine.fetchNodeGroups { newGroups, newItems, group, _ in
            self.items = newItems.map { it in
                var copy = it
                copy.isCurrent = (it.name == engine.uiCurrentNode)
                return copy
            }
            self.groups = newGroups
            let ids = Set(newGroups.map { $0.id })
            if !self.didInitGroups && !newGroups.isEmpty {
                let cur = engine.uiCurrentNode
                let active = newGroups.first(where: { g in g.nodeNames.contains(cur) || (!g.nowLeaf.isEmpty && g.nowLeaf == cur) })
                    ?? newGroups.first
                self.expandedGroups = active.map { Set([$0.id]) } ?? []
                self.didInitGroups = true
            } else {
                self.expandedGroups = self.expandedGroups.intersection(ids)
            }
            self.groupName = group
            self.loading = false
        }
    }

    private func syncCurrent() {
        let cur = engine.uiCurrentNode
        items = items.map { var c = $0; c.isCurrent = (c.name == cur); return c }
    }

    private func choose(_ item: NodeItem) {
        let previous = items
        withAnimation(.spring(response: 0.26, dampingFraction: 0.82)) {
            items = items.map { var c = $0; c.isCurrent = (c.name == item.name); return c }
        }
        if !engine.uiCoreRunning {
            engine.setConnected(true) { ok, msg in
                if ok {
                    applyNodeChoice(item, revert: previous)
                } else {
                    items = previous
                    toastMsg = msg.isEmpty ? "开启连接失败，请稍后重试" : "开启连接失败：\(msg)"
                }
            }
        } else {
            applyNodeChoice(item, revert: previous)
        }
    }

    private func applyNodeChoice(_ item: NodeItem, revert: [NodeItem]) {
        engine.selectNode(item.name) { ok in
            if !ok {
                items = revert
                toastMsg = "切换节点失败，请稍后重试"
            }
        }
    }

    private func runSingle(_ item: NodeItem) {
        guard !testingIds.contains(item.id) else { return }
        if !engine.uiCoreRunning { toastMsg = "请先开启连接再测速"; return }
        testingIds.insert(item.id)
        engine.testSingleDelay(item.name) { d in
            testingIds.remove(item.id)
            if let idx = items.firstIndex(where: { $0.id == item.id }) { items[idx].delay = d > 0 ? d : 0 }
        }
    }

    private func testAll() {
        guard engine.uiCoreRunning else { toastMsg = "请先开启连接再测速"; return }
        testingGroup = true
        let names = filtered.map { $0.name }
        let nameSet = Set(names)
        testingIds.formUnion(items.filter { nameSet.contains($0.name) }.map { $0.id })
        engine.testDelays(names) { map in
            testingGroup = false
            testingIds.removeAll()
            items = items.map { it in
                var c = it
                if nameSet.contains(it.name) { c.delay = map[it.name] ?? 0 }
                return c
            }
            let alive = map.count
            groupDelayNote = "测速完成：\(alive)/\(names.count) 可用"
            // 与桌面端测速行为一致：除非用户手动选了按名称，否则测速后按延迟排名并记住，不随后续操作回退默认
            if sortOrder != .name { sortOrder = .delay }
        }
    }
}

/// 统一模态宿主：主窗口所有弹层（节点详情 / 添加或编辑订阅 / 命令面板）都走这一套尺寸规则
/// - 宽屏（侧边栏展开）：居中卡片，宽度不超过 maxWidth，高度不超过 maxHeight，并随窗口尺寸收缩
/// - 紧凑模式（边栏收起）：底部面板，宽度铺满窗口内容区（左右各留 12pt），高度自适应并避让底部悬浮栏 84pt
struct XModalHost<Content: View>: View {
    let wideMode: Bool
    var maxWidth: CGFloat = 460
    var maxHeight: CGFloat = 640
    var onClose: () -> Void
    @ViewBuilder let content: () -> Content

    private var compact: Bool { !wideMode }

    var body: some View {
        GeometryReader { geo in
            let compactBottomInset: CGFloat = compact ? 84 : 0
            let cardW: CGFloat = compact ? max(260, geo.size.width - 24) : min(maxWidth, max(300, geo.size.width - 56))
            let cardMaxH: CGFloat = compact ? max(220, geo.size.height - 40 - compactBottomInset) : min(maxHeight, max(240, geo.size.height - 64))
            let radius: CGFloat = compact ? 20 : 16
            ZStack(alignment: compact ? .bottom : .center) {
                Color.black.opacity(compact ? 0.28 : 0.22)
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture { onClose() }
                content()
                    .frame(width: cardW)
                    .frame(maxHeight: cardMaxH)
                    .background(Color(NSColor.windowBackgroundColor))
                    .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(XTheme.hairline, lineWidth: 0.5))
                    .shadow(color: .black.opacity(0.24), radius: 26, y: compact ? -8 : 12)
                    .padding(.bottom, compactBottomInset)
                    .transition(compact ? .move(edge: .bottom).combined(with: .opacity) : .scale(scale: 0.97).combined(with: .opacity))
            }
            .frame(width: geo.size.width, height: geo.size.height)
        }
    }
}

/// 节点详情宿主：复用统一模态宿主，随边栏展开/收起切换居中卡片与底部面板
struct NodeDetailHost: View {
    let node: NodeItem
    let wideMode: Bool
    @ObservedObject var engine: NativeEngine
    var onClose: () -> Void

    var body: some View {
        XModalHost(wideMode: wideMode, maxWidth: 460, maxHeight: 640, onClose: onClose) {
            NodeDetailSheet(node: node, engine: engine, wideMode: wideMode, compact: !wideMode, onClose: onClose)
        }
        .animation(.spring(response: 0.30, dampingFraction: 0.86), value: node.id)
    }
}

/// 节点详情：底部/居中卡片，可查看并编辑单节点信息（名称 / 服务器 / 端口 / 凭据 / TLS），仅保留底部关闭按钮
struct NodeDetailSheet: View {
    let node: NodeItem
    @ObservedObject var engine: NativeEngine
    var wideMode: Bool = false
    var compact: Bool = false
    var onClose: (() -> Void)? = nil

    @State private var proxy: [String: Any] = [:]
    @State private var loadingDetail = true
    @State private var detailError = ""
    @State private var editing = false
    @State private var saving = false
    @State private var testing = false
    @State private var localDelay: Int? = nil
    @State private var isCurrentLocal = false
    @State private var actionError = ""
    @State private var copiedHint = false
    @State private var usingNode = false

    @State private var name = ""
    @State private var server = ""
    @State private var port = ""
    @State private var uuid = ""
    @State private var password = ""
    @State private var username = ""
    @State private var cipher = ""
    @State private var flow = ""
    @State private var network = ""
    @State private var portRange = ""
    @State private var alterId = ""
    @State private var sni = ""
    @State private var tls = false
    @State private var skipCert = false
    @State private var udp = false
    @State private var sniWarning = ""
    @State private var suggestedSni = ""

    @State private var hasUUID = false
    @State private var hasPassword = false
    @State private var hasUsername = false
    @State private var hasCipher = false
    @State private var hasFlow = false
    @State private var hasNetwork = false
    @State private var hasAlterId = false
    @State private var hasSNI = false
    @State private var sniKey = "sni"
    @State private var hasTLS = false
    @State private var hasSkipCert = false
    @State private var hasUDP = false
    @State private var mustPassword = false

    private var typeLabel: String {
        let t = ((proxy["type"] as? String) ?? node.type)
        return t.isEmpty ? "PROXY" : t.uppercased()
    }

    private var isZeroTier: Bool {
        (((proxy["type"] as? String) ?? node.type).lowercased() == "zerotier")
    }

    private var typeLower: String {
        ((proxy["type"] as? String) ?? node.type).lowercased()
    }

    private func closeSheet() {
        if let onClose { onClose() }
    }

    private func stringVal(_ key: String) -> String {
        if let v = proxy[key] as? String { return v }
        if let v = proxy[key] as? NSNumber { return v.stringValue }
        return ""
    }
    private func boolVal(_ key: String) -> Bool {
        if let v = proxy[key] as? Bool { return v }
        if let v = proxy[key] as? NSNumber { return v.boolValue }
        return false
    }

    private func loadDetail() {
        loadingDetail = true
        detailError = ""
        engine.fetchNodeDetail(node.name) { obj, msg in
            loadingDetail = false
            guard let obj else {
                detailError = msg.isEmpty ? "读取节点信息失败" : msg
                name = node.name
                return
            }
            proxy = obj
            fillForm(from: obj)
        }
    }

    private func fillForm(from obj: [String: Any]) {
        proxy = obj
        let sv: (String) -> String = { key in
            if let v = obj[key] as? String { return v }
            if let v = obj[key] as? NSNumber { return v.stringValue }
            return ""
        }
        let bv: (String) -> Bool = { key in
            if let v = obj[key] as? Bool { return v }
            if let v = obj[key] as? NSNumber { return v.boolValue }
            return false
        }
        let type = ((obj["type"] as? String) ?? node.type).lowercased()
        name = (obj["name"] as? String) ?? node.name
        server = (obj["server"] as? String) ?? ""
        port = sv("port")
        uuid = (obj["uuid"] as? String) ?? ""
        password = (obj["password"] as? String) ?? ""
        username = (obj["username"] as? String) ?? ""
        cipher = (obj["cipher"] as? String) ?? ""
        flow = (obj["flow"] as? String) ?? ""
        network = (obj["network"] as? String) ?? (obj["transport"] as? String) ?? ""
        portRange = (obj["port-range"] as? String) ?? ""
        alterId = sv("alterId")
        let sk = obj["sni"] != nil ? "sni" : (obj["servername"] != nil ? "servername" : (obj["tls"] != nil ? "sni" : ""))
        sniKey = sk.isEmpty ? "sni" : sk
        sniWarning = (obj["_sniWarning"] as? String) ?? ""
        suggestedSni = (obj["_suggestedSni"] as? String) ?? ""
        hasSNI = !sk.isEmpty || !sniWarning.isEmpty
        sni = sk.isEmpty ? "" : sv(sk)
        tls = bv("tls")
        skipCert = bv("skip-cert-verify")
        udp = bv("udp")
        hasUUID = obj["uuid"] is String || ["vmess", "vless"].contains(type)
        mustPassword = ["trojan", "ss", "ssr", "hysteria", "hysteria2", "tuic", "snell", "anytls", "mieru"].contains(type)
        hasPassword = obj["password"] is String || mustPassword || ["socks5", "http"].contains(type)
        hasUsername = obj["username"] is String || ["socks5", "http", "mieru"].contains(type)
        hasCipher = obj["cipher"] is String || ["ss", "ssr", "vmess"].contains(type)
        hasFlow = obj["flow"] is String
        hasNetwork = obj["network"] is String || type == "zerotier" || type == "mieru"
        hasAlterId = obj["alterId"] != nil || type == "vmess"
        hasTLS = obj["tls"] != nil || !sk.isEmpty
        hasSkipCert = obj["skip-cert-verify"] != nil
        hasUDP = obj["udp"] != nil
    }

    private func beginEdit() {
        detailError = ""
        actionError = ""
        if proxy.isEmpty { loadDetail() }
        editing = true
    }

    /// 取消编辑：表单回到已保存的节点配置，避免视图层显示未保存的改动
    private func cancelEdit() {
        editing = false
        detailError = ""
        actionError = ""
        if !proxy.isEmpty { fillForm(from: proxy) }
    }

    /// 切换/使用当前节点：未连接时先建立连接再切换，失败给出明确提示
    private func useNode() {
        guard !isCurrentLocal && !usingNode else { return }
        actionError = ""
        usingNode = true
        let select = {
            engine.selectNode(node.name) { ok in
                usingNode = false
                if ok {
                    isCurrentLocal = true
                } else {
                    actionError = "切换节点失败，请检查连接后重试"
                }
            }
        }
        if engine.uiCoreRunning {
            select()
        } else {
            engine.setConnected(true) { ok, msg in
                if ok {
                    select()
                } else {
                    usingNode = false
                    actionError = msg.isEmpty ? "开启连接失败，请稍后重试" : "开启连接失败：\(msg)"
                }
            }
        }
    }

    /// 一键把节点名中的域名补进 SNI（并开启 TLS 开关），保存后写回订阅热重载
    private func quickFixSni() {
        guard !suggestedSni.isEmpty else { beginEdit(); return }
        sni = suggestedSni
        if hasTLS { tls = true }
        editing = true
        saveEdit()
    }

    @ViewBuilder
    private var sniWarningBanner: some View {
        if !sniWarning.isEmpty {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 13)).foregroundStyle(.orange)
                VStack(alignment: .leading, spacing: 5) {
                    Text(sniWarning).font(.system(size: 12)).foregroundStyle(.primary).fixedSize(horizontal: false, vertical: true)
                    if !suggestedSni.isEmpty {
                        Button("一键补全 SNI：\(suggestedSni)") { quickFixSni() }
                            .buttonStyle(.plain).font(.system(size: 12, weight: .semibold)).foregroundStyle(XTheme.blue)
                            .disabled(saving)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(11)
            .background(Color.orange.opacity(0.10), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.orange.opacity(0.28), lineWidth: 0.5))
        }
    }

    private func saveEdit() {
        detailError = ""
        let newName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !newName.isEmpty else { detailError = "节点名称不能为空"; return }
        var patch: [String: Any] = ["name": newName]
        if isZeroTier {
            let net = network.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard net.range(of: "^[0-9a-f]{16}$", options: .regularExpression) != nil else {
                detailError = "ZeroTier Network ID 必须是 16 位十六进制"; return
            }
            patch["network"] = net
        } else {
            let newServer = server.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !newServer.isEmpty else { detailError = "服务器地址不能为空"; return }
            patch["server"] = newServer
            let pr = portRange.trimmingCharacters(in: .whitespacesAndNewlines)
            if typeLower == "mieru" && !pr.isEmpty {
                guard pr.range(of: "^\\d{1,5}\\s*[-:]\\s*\\d{1,5}$", options: .regularExpression) != nil else {
                    detailError = "Mieru 端口范围格式应为 起始-结束（1-65535）"; return
                }
                let nums = pr.replacingOccurrences(of: ":", with: "-").split(separator: "-").compactMap { Int(String($0).trimmingCharacters(in: .whitespaces)) }
                guard nums.count == 2, nums[0] >= 1, nums[1] <= 65535, nums[0] <= nums[1] else {
                    detailError = "Mieru 端口范围格式应为 起始-结束（1-65535）"; return
                }
                patch["port-range"] = pr.replacingOccurrences(of: " ", with: "").replacingOccurrences(of: ":", with: "-")
            } else {
                guard let p = Int(port.trimmingCharacters(in: .whitespacesAndNewlines)), p >= 1, p <= 65535 else {
                    detailError = "端口必须在 1-65535 之间"; return
                }
                patch["port"] = p
            }
        }
        if hasUUID {
            let v = uuid.trimmingCharacters(in: .whitespacesAndNewlines)
            if v.isEmpty { detailError = "UUID 不能为空"; return }
            patch["uuid"] = v
        }
        if hasPassword {
            let v = password.trimmingCharacters(in: .whitespacesAndNewlines)
            if mustPassword && v.isEmpty { detailError = "密码不能为空"; return }
            patch["password"] = v
        }
        if hasUsername { patch["username"] = username.trimmingCharacters(in: .whitespacesAndNewlines) }
        if hasCipher && !cipher.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            patch["cipher"] = cipher.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if hasFlow { patch["flow"] = flow.trimmingCharacters(in: .whitespacesAndNewlines) }
        if hasNetwork && !isZeroTier && typeLower != "mieru" {
            let nv = network.trimmingCharacters(in: .whitespacesAndNewlines)
            patch["network"] = typeLower == "mieru" ? nv.uppercased() : nv
        }
        if typeLower == "mieru" {
            let un = username.trimmingCharacters(in: .whitespacesAndNewlines)
            let pw = password
            guard !un.isEmpty else { detailError = "Mieru 用户名不能为空"; return }
            guard !pw.isEmpty else { detailError = "Mieru 密码不能为空"; return }
            guard ["TCP", "UDP"].contains(network.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()) else {
                detailError = "Mieru 传输方式必须是 TCP 或 UDP"; return
            }
            patch["username"] = un
            patch["password"] = pw
            patch["transport"] = network.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        }
        if hasAlterId {
            let raw = alterId.trimmingCharacters(in: .whitespacesAndNewlines)
            let a = Int(raw.isEmpty ? "0" : raw) ?? -1
            if a < 0 || a > 65535 { detailError = "alterId 必须是 0-65535 的整数"; return }
            patch["alterId"] = a
        }
        if hasSNI { patch[sniKey] = sni.trimmingCharacters(in: .whitespacesAndNewlines) }
        if hasTLS { patch["tls"] = tls }
        if hasSkipCert { patch["skip-cert-verify"] = skipCert }
        if hasUDP { patch["udp"] = udp }
        saving = true
        engine.updateNodeInfo(node.name, patch: patch) { ok, _, msg in
            saving = false
            if ok {
                editing = false
                closeSheet()
            } else {
                detailError = msg.isEmpty ? "保存失败" : msg
            }
        }
    }

    @ViewBuilder
    private func fieldBox(_ title: String, text: Binding<String>, placeholder: String = "", secure: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
            Group {
                if secure { SecureField(placeholder, text: text) } else { TextField(placeholder, text: text) }
            }
            .textFieldStyle(.plain)
            .font(.system(size: 13))
            .padding(.horizontal, 10).padding(.vertical, 8)
            .background(XTheme.fillSubtle, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(XTheme.hairline, lineWidth: 0.5))
        }
    }

    private func infoRow(_ label: String, _ value: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text(label).font(.system(size: 12)).foregroundStyle(.secondary).frame(width: 78, alignment: .leading)
            Text(value).font(.system(size: 12.5, weight: .medium)).foregroundStyle(.primary)
                .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
    }

    private var header: some View {
        HStack(spacing: 12) {
            NodeAvatar(name: node.name, size: 44)
            VStack(alignment: .leading, spacing: 3) {
                Text(node.name).font(.system(size: 16, weight: .bold)).lineLimit(2)
                Text(typeLabel + (isCurrentLocal ? " · 当前节点" : ""))
                    .font(.system(size: 11.5, weight: .medium)).foregroundStyle(isCurrentLocal ? XTheme.blue : .secondary)
            }
            Spacer(minLength: 8)
            DelayPill(delay: localDelay, testing: testing)
        }
    }

    private var viewContent: some View {
        VStack(alignment: .leading, spacing: 14) {
            header
            if loadingDetail {
                HStack(spacing: 8) { ProgressView().controlSize(.small); Text("正在读取节点信息…").font(.caption).foregroundStyle(.secondary) }
            } else if !detailError.isEmpty && proxy.isEmpty {
                HStack(spacing: 8) {
                    Text(detailError).font(.caption).foregroundStyle(.orange)
                    Spacer()
                    Button("重试") { loadDetail() }.buttonStyle(.plain).font(.caption.weight(.semibold)).foregroundStyle(XTheme.blue)
                }
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    if isZeroTier {
                        infoRow("Network ID", network)
                    } else {
                        infoRow("服务器", "\(server):\(port)")
                    }
                    if hasSNI && !sni.isEmpty { infoRow("SNI", sni) }
                    if !network.isEmpty && !isZeroTier { infoRow("传输", network) }
                    if hasTLS { infoRow("TLS", tls ? "已开启" : "关闭") }
                    if hasSkipCert && skipCert { infoRow("证书校验", "已跳过") }
                    if hasUDP { infoRow("UDP", udp ? "已开启" : "关闭") }
                }
                .padding(12)
                .background(XTheme.fillSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                sniWarningBanner
            }
            HStack(spacing: 10) {
                Button {
                    testing = true
                    engine.testSingleDelay(node.name) { d in
                        testing = false
                        localDelay = d
                    }
                } label: {
                    Label(testing ? "测速中…" : "测试延迟", systemImage: "speedometer")
                }
                .buttonStyle(XSecondaryButtonStyle(height: 38))
                .disabled(testing || !engine.uiCoreRunning)
                .help(engine.uiCoreRunning ? "测试此节点延迟" : "请先开启连接再测速")

                Button {
                    useNode()
                } label: {
                    Label(usingNode ? "正在处理…" : (isCurrentLocal ? "当前使用" : (engine.uiCoreRunning ? "使用此节点" : "连接并使用")),
                          systemImage: isCurrentLocal ? "checkmark" : "bolt.fill")
                }
                .buttonStyle(XPrimaryButtonStyle(height: 38))
                .disabled(isCurrentLocal || usingNode)
            }
            if !actionError.isEmpty {
                HStack(alignment: .top, spacing: 7) {
                    Image(systemName: "exclamationmark.circle.fill").font(.system(size: 12)).foregroundStyle(.orange)
                    Text(actionError).font(.caption).foregroundStyle(.orange)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 2)
            }
            if !engine.uiCoreRunning && !isCurrentLocal {
                Text("当前未连接：测速前请先开启连接，点击“连接并使用”会自动开启连接并切换到此节点。")
                    .font(.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button {
                copyToPasteboard(node.name)
                copiedHint = true
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) { copiedHint = false }
            } label: {
                HStack {
                    Label(copiedHint ? "已复制节点名称" : "复制节点名称", systemImage: copiedHint ? "checkmark" : "doc.on.doc")
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(.secondary)
                }
                .padding(10)
                .background(XTheme.fillSubtle, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            .buttonStyle(.plain)
        }
    }

    private var editContent: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("编辑节点").font(.system(size: 16, weight: .bold))
                Spacer()
                Text(typeLabel).font(.system(size: 10.5, weight: .bold)).foregroundStyle(XTheme.blue)
                    .padding(.horizontal, 7).padding(.vertical, 2).background(XTheme.blueSoft, in: Capsule())
            }
            Text("修改后写回所属订阅并热重载，不影响其他节点。")
                .font(.caption).foregroundStyle(.secondary)
            sniWarningBanner
            fieldBox("节点名称", text: $name, placeholder: "节点名称")
            if isZeroTier {
                fieldBox("Network ID", text: $network, placeholder: "16 位十六进制 Network ID")
            } else {
                HStack(alignment: .top, spacing: 10) {
                    fieldBox("服务器地址", text: $server, placeholder: "例如 example.com")
                    fieldBox("端口", text: $port, placeholder: "443").frame(width: 96)
                }
            }
            if hasUUID { fieldBox("UUID", text: $uuid, placeholder: "UUID") }
            if hasPassword { fieldBox("密码", text: $password, placeholder: "password", secure: true) }
            if hasUsername { fieldBox("用户名", text: $username, placeholder: "username") }
            if hasCipher || hasAlterId {
                HStack(alignment: .top, spacing: 10) {
                    if hasCipher { fieldBox("加密方式", text: $cipher, placeholder: "cipher") }
                    if hasAlterId { fieldBox("alterId", text: $alterId, placeholder: "0").frame(width: 96) }
                }
            }
            if hasFlow { fieldBox("flow", text: $flow, placeholder: "例如 xtls-rprx-vision") }
            if typeLower == "mieru" {
                fieldBox("端口范围（可选，与端口二选一）", text: $portRange, placeholder: "例如 20000-30000")
            }
            if hasNetwork && !isZeroTier {
                let nLabel = typeLower == "mieru" ? "传输协议（TCP / UDP）" : "传输方式"
                let nPlaceholder = typeLower == "mieru" ? "TCP 或 UDP" : "例如 ws / grpc / tcp"
                fieldBox(nLabel, text: $network, placeholder: nPlaceholder)
            }
            if hasSNI { fieldBox(sniKey == "servername" ? "服务器名称（SNI）" : "SNI", text: $sni, placeholder: "例如 example.com") }
            if hasTLS || hasSkipCert || hasUDP {
                VStack(alignment: .leading, spacing: 8) {
                    if hasTLS { Toggle("启用 TLS", isOn: $tls) }
                    if hasSkipCert { Toggle("跳过证书校验（不推荐）", isOn: $skipCert) }
                    if hasUDP { Toggle("启用 UDP", isOn: $udp) }
                }
                .toggleStyle(.switch)
                .font(.system(size: 12.5))
            }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                Group {
                    if editing { editContent } else { viewContent }
                }
                .padding(.horizontal, 20)
                .padding(.top, compact ? 18 : 20)
                .padding(.bottom, 14)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if !detailError.isEmpty && editing {
                Text(detailError)
                    .font(.caption).foregroundStyle(.orange)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 20).padding(.bottom, 8)
            }
            Divider().overlay(XTheme.hairline)
            HStack(spacing: 10) {
                if editing {
                    Button("取消") { cancelEdit() }
                        .buttonStyle(XSecondaryButtonStyle(height: 38))
                        .disabled(saving)
                    Spacer()
                    Button(saving ? "保存中…" : "保存修改") { saveEdit() }
                        .buttonStyle(XPrimaryButtonStyle(height: 38))
                        .disabled(saving || loadingDetail)
                } else {
                    Button("编辑节点") { beginEdit() }
                        .buttonStyle(XSecondaryButtonStyle(height: 38))
                        .disabled(loadingDetail && proxy.isEmpty)
                    Spacer()
                    Button("关闭") { closeSheet() }
                        .buttonStyle(XPrimaryButtonStyle(height: 38))
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 12)
            .padding(.bottom, compact ? 18 : 16)
        }
        .background(
            Group {
                Button("") { if editing { cancelEdit() } else { closeSheet() } }
                    .keyboardShortcut(.cancelAction).opacity(0).frame(width: 0, height: 0)
                Button("") { closeSheet() }
                    .keyboardShortcut("w", modifiers: .command).opacity(0).frame(width: 0, height: 0)
            }
        )
        .onAppear {
            localDelay = node.delay
            isCurrentLocal = node.isCurrent || node.name == engine.uiCurrentNode
            loadDetail()
        }
    }
}

// MARK: - 订阅页（流量进度条 + 左滑/右键管理 + 底部 Sheet 添加）

struct SubsTabView: View {
    @ObservedObject var engine: NativeEngine
    var wideMode: Bool = false
    @State private var subs: [[String: Any]] = []
    @State private var addOpen = false
    @State private var editTarget: [String: Any]? = nil
    @State private var formName = ""
    @State private var formUrl = ""
    @State private var formError = ""
    @State private var toastMsg = ""
    @State private var busy = false
    @State private var loading = true
    @State private var confirmRemoveId: String? = nil
    @State private var confirmRemoveName = ""
    @State private var freeBusy = false
    @State private var freeLastNote = ""
    @State private var freeMaxDelay = 0
    @State private var freeSourcesOpen = false
    @State private var freeSources: [[String: Any]] = []
    @State private var freeSourcesLoading = false
    @State private var freeSourcesBusy = false
    @State private var freeSourcesError = ""
    @State private var freeFormOpen = false
    @State private var freeEditIndex: Int? = nil
    @State private var freeFormName = ""
    @State private var freeFormUrl = ""
    @State private var freeFormError = ""
    @State private var freeFormBusy = false
    @State private var freeTestingUrl = ""
    @State private var freeTestResults: [String: [String: Any]] = [:]

    private var freePoolSub: [String: Any]? {
        subs.first { ($0["id"] as? String) == "free-pool" }
    }
    private var freePoolCount: Int {
        (freePoolSub?["nodeCount"] as? Int) ?? (freePoolSub?["nodeCount"] as? NSNumber)?.intValue ?? 0
    }
    private var freePoolUpdated: String {
        String((freePoolSub?["updatedAt"] as? String) ?? "")
    }
    private var enabledFreeSourceCount: Int {
        freeSources.filter { (($0["enabled"] as? Bool) ?? true) }.count
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                // 免费节点池（v1.7.3 接入原生主窗口）：与 Electron 工具箱同一 worker 子命令
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 10) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 9, style: .continuous).fill(XTheme.blue.opacity(0.13)).frame(width: 32, height: 32)
                            Image(systemName: "antenna.radiowaves.left.and.right").font(.system(size: 14)).foregroundStyle(XTheme.blue)
                        }
                        VStack(alignment: .leading, spacing: 2) {
                            Text("免费节点池（预筛选）").font(.system(size: 14.5, weight: .semibold))
                            Text(freeSourceSummary)
                                .font(.system(size: 11.5)).foregroundStyle(.secondary)
                                .lineLimit(1).truncationMode(.middle)
                        }
                        Spacer()
                        Button {
                            openFreeSources()
                        } label: {
                            Label("手动采集", systemImage: "hand.tap").font(.system(size: 12, weight: .semibold))
                        }
                        .buttonStyle(XSecondaryButtonStyle(height: 30))
                        .disabled(freeBusy)
                        .help("打开采集源管理：手动测试/启用单个源或添加自定义源")
                        Button {
                            runFreePool()
                        } label: {
                            Label(freeBusy ? "采集中…" : "自动采集", systemImage: "arrow.triangle.2.circlepath")
                                .font(.system(size: 12.5, weight: .semibold))
                        }
                        .buttonStyle(XPrimaryButtonStyle(height: 30))
                        .disabled(freeBusy)
                        .help("自动抓取全部已启用的采集源，去重测活后更新节点池")
                    }
                    HStack(spacing: 8) {
                        Text("延迟过滤").font(.system(size: 11.5)).foregroundStyle(.secondary)
                        Picker("延迟过滤", selection: $freeMaxDelay) {
                            Text("仅测活").tag(0)
                            Text("≤ 300ms").tag(300)
                            Text("≤ 500ms").tag(500)
                            Text("≤ 800ms").tag(800)
                            Text("≤ 1500ms").tag(1500)
                        }
                        .pickerStyle(.menu).labelsHidden().frame(width: 130)
                        Spacer()
                    }
                    Text("预筛选池不是全网自动发现：只抓取你已启用的采集源，去重校验后用当前内核真实测活并剔除超时节点；\"仅测活\"不限延迟，选择阈值则同时限制延迟上限。免费节点来自公开共享，请勿用于登录或支付等敏感场景。")
                        .font(.system(size: 10.5)).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if !freeLastNote.isEmpty {
                        Text(freeLastNote)
                            .font(.system(size: 10.5)).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(14)
                .cardSurface()
                .padding(.horizontal, 16)
                .padding(.top, 4)

                HStack {
                    Text("共 \(subs.count) 个订阅")
                        .font(.system(size: 12.5)).foregroundStyle(.secondary)
                    Spacer()
                    Button {
                        refreshAll()
                    } label: {
                        Label(busy ? "更新中…" : "全部更新", systemImage: "arrow.triangle.2.circlepath")
                    }
                    .buttonStyle(XSecondaryButtonStyle(height: 32))
                    .disabled(busy || subs.isEmpty)

                    Button { openAddForm() } label: {
                        Label("添加", systemImage: "plus")
                    }
                    .buttonStyle(XPrimaryButtonStyle(height: 32))
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)

                if loading && subs.isEmpty {
                    ForEach(0..<4, id: \.self) { _ in ShimmerSkeletonRow().padding(.horizontal, 16) }
                } else if subs.isEmpty {
                    VStack(spacing: 10) {
                        Image(systemName: "square.stack.3d.up.fill").font(.system(size: 40)).foregroundStyle(XTheme.blue.opacity(0.8))
                        Text("还没有订阅").font(.headline)
                        Text("粘贴订阅链接，自动应用").font(.callout).foregroundStyle(.secondary)
                        Button("添加第一个订阅") { openAddForm() }.buttonStyle(XPrimaryButtonStyle()).padding(.top, 4)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 36)
                    .cardSurface()
                    .padding(.horizontal, 16)
                } else {
                    ForEach(Array(subs.enumerated()), id: \.offset) { _, item in
                        SubCard(item: item,
                                onRefresh: { if let id = item["id"] as? String { doRefresh(id) } },
                                onEdit: { openEditForm(item) },
                                onCopy: {
                                    if let u = item["url"] as? String, !u.isEmpty { copyToPasteboard(u); toastMsg = "已复制订阅链接" }
                                },
                                onRemove: {
                                    if let id = item["id"] as? String {
                                        confirmRemoveId = id
                                        confirmRemoveName = (item["name"] as? String) ?? "订阅"
                                    }
                                })
                        .padding(.horizontal, 16)
                    }
                }

                HStack {
                    Spacer()
                    Button("需要模块 / 重写 / 高级规则？打开高级工具箱") { engine.presentStudio() }
                        .buttonStyle(.link).font(.caption).foregroundStyle(XTheme.blue)
                    Spacer()
                }
                .padding(.top, 6)
            }
            .padding(.bottom, 12)
            .trackScrollOffset()
        }
        .coordinateSpace(name: "imrocketScroll")
        .background(XTheme.pageBg)
        .onAppear {
            AppLog.log("ui.tab.appear.subs")
            reload()
            loadFreeSources()
        }
        .refreshable {
            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                engine.updateAllSubscriptions { _, _ in self.reload(); cont.resume() }
            }
        }
        .onChange(of: freeMaxDelay) { v in
            engine.saveFreeSources(nil, maxDelayMs: v) { _, _ in }
        }
        .xToast($toastMsg)
        .overlay {
            if addOpen || editTarget != nil {
                XModalHost(wideMode: wideMode, maxWidth: 440, maxHeight: 460, onClose: { if !busy { closeForm() } }) {
                    subscriptionFormView
                }
            } else if freeSourcesOpen {
                XModalHost(wideMode: wideMode, maxWidth: 540, maxHeight: 620, onClose: {
                    if freeFormOpen { if !freeFormBusy { freeFormOpen = false; freeEditIndex = nil; freeFormError = "" } }
                    else if !freeSourcesBusy && freeTestingUrl.isEmpty && !freeFormBusy { freeSourcesOpen = false }
                }) {
                    freeSourcesView
                }
            }
        }
        .animation(.spring(response: 0.30, dampingFraction: 0.86), value: addOpen)
        .animation(.spring(response: 0.30, dampingFraction: 0.86), value: editTarget?["id"] as? String)
        .animation(.spring(response: 0.30, dampingFraction: 0.86), value: freeSourcesOpen)
        .alert("移除这个订阅？", isPresented: Binding(get: { confirmRemoveId != nil }, set: { if !$0 { confirmRemoveId = nil } })) {
            Button("取消", role: .cancel) { confirmRemoveId = nil }
            Button("移除", role: .destructive) {
                if let id = confirmRemoveId { doRemove(id) }
                confirmRemoveId = nil
            }
        } message: {
            Text("将从列表移除「\(confirmRemoveName)」并立即更新代理配置，不影响其他订阅。")
        }
    }

    private var isEditingSub: Bool { editTarget != nil }

    private var subscriptionFormView: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(isEditingSub ? "编辑订阅" : "添加订阅").font(.system(size: 18, weight: .bold))
                    Text(isEditingSub ? "修改订阅名称或链接；链接变更后会自动刷新节点" : "支持订阅链接、节点分享链接或 Base64 内容")
                        .font(.system(size: 11.5)).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("订阅名称").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(.secondary)
                        TextField(isEditingSub ? "订阅名称" : "可选，留空自动识别", text: $formName)
                            .textFieldStyle(.roundedBorder)
                            .disabled(busy)
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text("订阅链接").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(.secondary)
                        TextField(isEditingSub ? "http:// 或 https:// 链接（本地订阅可留空）" : "https:// 订阅链接", text: $formUrl)
                            .textFieldStyle(.roundedBorder)
                            .disabled(busy)
                            .onSubmit { submitForm() }
                        if isEditingSub {
                            Text("留空只会清除链接，已导入的节点内容会保留到下次更新。")
                                .font(.system(size: 10.5)).foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    if !formError.isEmpty {
                        HStack(alignment: .top, spacing: 7) {
                            Image(systemName: "exclamationmark.circle.fill").font(.system(size: 13)).foregroundStyle(.red)
                            Text(formError).font(.system(size: 12)).foregroundStyle(.red)
                                .fixedSize(horizontal: false, vertical: true)
                                .textSelection(.enabled)
                            Spacer(minLength: 0)
                        }
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    if busy {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text(isEditingSub ? "正在保存订阅信息…" : "正在下载并解析订阅…")
                                .font(.system(size: 12)).foregroundStyle(.secondary)
                            Spacer(minLength: 0)
                        }
                    }
                }
                .padding(.vertical, 1)
            }
            .frame(maxHeight: 240)

            HStack(spacing: 10) {
                Spacer(minLength: 0)
                Button("取消") { closeForm() }
                    .buttonStyle(XSecondaryButtonStyle(height: 36))
                    .disabled(busy)
                    .accessibilityLabel(isEditingSub ? "关闭编辑订阅" : "关闭添加订阅")
                Button(busy ? (isEditingSub ? "保存中…" : "正在导入…") : (isEditingSub ? "保存" : "导入")) { submitForm() }
                    .buttonStyle(XPrimaryButtonStyle(height: 36))
                    .disabled(busy || (!isEditingSub && formUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
            }
        }
        .padding(18)
        .onExitCommand { if !busy { closeForm() } }
    }

    private var freeSourceSummary: String {
        if freePoolCount > 0 {
            return "预筛选池已收录 \(freePoolCount) 个可用节点 · \(enabledFreeSourceCount)/\(freeSources.count) 个采集源启用"
        }
        if !freeSources.isEmpty {
            return "预筛选池：手动维护采集源 · \(enabledFreeSourceCount)/\(freeSources.count) 个采集源启用"
        }
        return "预筛选池：从你维护的采集源抓取、去重并用内核测活"
    }

    private func openAddForm() {
        formName = ""; formUrl = ""; formError = ""
        editTarget = nil
        freeSourcesOpen = false
        addOpen = true
    }

    private func openEditForm(_ item: [String: Any]) {
        formName = (item["name"] as? String) ?? ""
        formUrl = (item["url"] as? String) ?? ""
        formError = ""
        addOpen = false
        freeSourcesOpen = false
        editTarget = item
    }

    private func closeForm() {
        addOpen = false
        editTarget = nil
        formError = ""
    }

    /// 订阅链接输入宽容化：自动去掉首尾空白、补齐缺失的 https://，并拦截空格/换行和非法协议
    private func normalizeSubUrlInput(_ raw: String) -> (value: String, error: String?) {
        var v = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if v.isEmpty { return ("", nil) }
        if v.rangeOfCharacter(from: .whitespacesAndNewlines) != nil {
            return ("", "订阅链接中不能包含空格或换行，请检查是否粘贴了多余内容")
        }
        if v.hasPrefix("//") { v = "https:" + v }
        let lower = v.lowercased()
        if !lower.hasPrefix("http://") && !lower.hasPrefix("https://") {
            if v.contains(".") { v = "https://" + v } else { return ("", "请输入以 http:// 或 https:// 开头的订阅链接") }
        }
        guard let u = URL(string: v), let host = u.host, !host.isEmpty else {
            return ("", "订阅链接格式不正确，请检查后重试")
        }
        return (v, nil)
    }

    private func submitForm() {
        guard !busy else { return }
        formError = ""
        let name = formName.trimmingCharacters(in: .whitespacesAndNewlines)
        let norm = normalizeSubUrlInput(formUrl)
        if let err = norm.error { formError = err; return }
        if let target = editTarget, let id = target["id"] as? String {
            if name.isEmpty { formError = "订阅名称不能为空"; return }
            let oldUrl = ((target["url"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let changed = norm.value != oldUrl
            busy = true
            engine.updateSubscriptionMeta(id: id, name: name, url: norm.value) { ok, msg in
                busy = false
                if ok {
                    closeForm()
                    toastMsg = (changed && !norm.value.isEmpty) ? "订阅信息已保存，正在刷新节点…" : "订阅信息已保存"
                    reload()
                    if changed && !norm.value.isEmpty { doRefresh(id) }
                } else {
                    formError = msg.isEmpty ? "保存失败，请稍后重试" : msg
                }
            }
            return
        }
        if norm.value.isEmpty { formError = "请粘贴订阅链接"; return }
        busy = true
        engine.addSubscription(url: norm.value, name: name) { ok, msg in
            busy = false
            if ok {
                closeForm()
                formName = ""; formUrl = ""
                toastMsg = "已导入订阅并完成配置"
                reload()
            } else {
                formError = msg.isEmpty ? "导入失败，请检查链接或网络后重试" : msg
            }
        }
    }

    private func reload() {
        // 直接读本地 JSON，不经引擎状态队列：连接/热载期间订阅页也能立刻刷新
        DispatchQueue.global(qos: .userInitiated).async {
            let r = self.engine.readSubscriptions()
            DispatchQueue.main.async { self.subs = r.subs; self.loading = false }
        }
    }

    private func runFreePool() {
        guard !freeBusy else { return }
        freeBusy = true
        engine.refreshFreePool(maxDelayMs: freeMaxDelay) { ok, msg, count, detail in
            freeBusy = false
            freeLastNote = ok ? "上次筛选：收录 \(count) 个可用节点\(detail)" : "上次筛选失败：\(msg)"
            toastMsg = ok ? "预筛选池已更新：\(count) 个节点\(detail)" : "免费节点筛选失败：\(msg)"
            reload()
            loadFreeSources()
        }
    }

    // MARK: 免费源管理（添加 / 编辑 / 开关 / 单源测试 / 删除 / 恢复默认）

    private func loadFreeSources() {
        freeSourcesLoading = true
        engine.loadFreeSources { obj, err in
            freeSourcesLoading = false
            guard let obj else {
                if !err.isEmpty { freeSourcesError = err }
                return
            }
            freeSources = (obj["sources"] as? [[String: Any]]) ?? []
            let md = (obj["maxDelayMs"] as? Int) ?? (obj["maxDelayMs"] as? NSNumber)?.intValue ?? 0
            if md != freeMaxDelay { freeMaxDelay = md }
            freeSourcesError = ""
        }
    }

    private func openFreeSources() {
        addOpen = false
        editTarget = nil
        freeSourcesOpen = true
        freeSourcesError = ""
        freeFormOpen = false
        freeFormError = ""
        freeTestResults = [:]
        loadFreeSources()
    }

    private func closeFreeForm() {
        guard !freeFormBusy else { return }
        freeFormOpen = false
        freeEditIndex = nil
        freeFormError = ""
    }

    private func openFreeForm(edit index: Int? = nil) {
        freeEditIndex = index
        if let i = index, i >= 0, i < freeSources.count {
            freeFormName = String((freeSources[i]["name"] as? String) ?? "")
            freeFormUrl = String((freeSources[i]["url"] as? String) ?? "")
        } else {
            freeFormName = ""
            freeFormUrl = ""
        }
        freeFormError = ""
        freeFormOpen = true
    }

    private func persistFreeSources(_ list: [[String: Any]], successToast: String, completion: (() -> Void)? = nil) {
        freeSourcesBusy = true
        engine.saveFreeSources(list) { ok, msg in
            freeSourcesBusy = false
            if ok {
                freeSources = list
                if !successToast.isEmpty { toastMsg = successToast }
                loadFreeSources()
                completion?()
            } else {
                let text = msg.isEmpty ? "保存免费源失败，请稍后重试" : msg
                if freeFormOpen { freeFormError = text } else { freeSourcesError = text }
                toastMsg = text
                loadFreeSources()
            }
        }
    }

    private func toggleFreeSource(_ index: Int) {
        guard !freeSourcesBusy, index >= 0, index < freeSources.count else { return }
        var list = freeSources
        let enabled = (list[index]["enabled"] as? Bool) ?? true
        list[index]["enabled"] = !enabled
        persistFreeSources(list, successToast: enabled ? "已停用该采集源" : "已启用该采集源")
    }

    private func deleteFreeSource(_ index: Int) {
        guard !freeSourcesBusy, index >= 0, index < freeSources.count else { return }
        var list = freeSources
        let removed = String((list[index]["name"] as? String) ?? "采集源")
        list.remove(at: index)
        persistFreeSources(list, successToast: "已删除采集源：\(removed)")
    }

    private func saveFreeForm() {
        guard !freeFormBusy, !freeSourcesBusy else { return }
        freeFormError = ""
        var name = freeFormName.trimmingCharacters(in: .whitespacesAndNewlines)
        var url = freeFormUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        if url.isEmpty { freeFormError = "请填写免费源链接"; return }
        if url.rangeOfCharacter(from: .whitespacesAndNewlines) != nil { freeFormError = "免费源链接中不能包含空格或换行"; return }
        if url.hasPrefix("//") { url = "https:" + url }
        let lower = url.lowercased()
        if !lower.hasPrefix("http://") && !lower.hasPrefix("https://") { freeFormError = "源地址需以 http:// 或 https:// 开头"; return }
        guard let u = URL(string: url), let host = u.host, !host.isEmpty else { freeFormError = "源地址格式不正确，请检查后重试"; return }
        if name.isEmpty { name = host }
        let editingIndex = freeEditIndex
        let skipIndex = editingIndex ?? -1
        for (i, item) in freeSources.enumerated() where i != skipIndex {
            if String((item["url"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines) == url {
                freeFormError = "该链接已在采集源列表中，无需重复添加"; return
            }
        }
        var oldUrl = ""
        if let i = editingIndex, i >= 0, i < freeSources.count {
            oldUrl = String((freeSources[i]["url"] as? String) ?? "")
        }
        // 新增或改动链接时先真实抓取解析，验证源可用后再入库，避免把死源写进列表
        if editingIndex == nil || oldUrl != url {
            freeFormBusy = true
            engine.testFreeSource(url: url) { ok, count, ms, msg in
                freeFormBusy = false
                freeTestResults[url] = ["ok": ok, "count": count, "ms": ms, "error": msg]
                if !ok {
                    freeFormError = "该链接不可用：" + (msg.isEmpty ? "未解析到节点" : msg)
                    return
                }
                var list = freeSources
                if let i = editingIndex, i >= 0, i < list.count {
                    var item = list[i]
                    item["name"] = name
                    item["url"] = url
                    list[i] = item
                } else {
                    list.append(["id": "", "name": name, "url": url, "enabled": true])
                }
                persistFreeSources(list, successToast: editingIndex == nil ? "已添加采集源：\(count) 个节点" : "采集源已保存") {
                    closeFreeForm()
                }
            }
        } else if let i = editingIndex, i >= 0, i < freeSources.count {
            var list = freeSources
            var item = list[i]
            item["name"] = name
            list[i] = item
            persistFreeSources(list, successToast: "采集源已保存") {
                closeFreeForm()
            }
        }
    }

    private func testFreeSourceRow(_ url: String) {
        guard freeTestingUrl.isEmpty else { return }
        freeTestingUrl = url
        engine.testFreeSource(url: url) { ok, count, ms, msg in
            freeTestingUrl = ""
            freeTestResults[url] = ["ok": ok, "count": count, "ms": ms, "error": msg]
            toastMsg = ok ? "该源可用：\(count) 个节点（\(ms)ms）" : "该源不可用：\(msg)"
        }
    }

    private func resetFreeSources() {
        guard !freeSourcesBusy else { return }
        freeSourcesBusy = true
        engine.resetFreeSources { ok, msg in
            freeSourcesBusy = false
            if ok {
                toastMsg = "已恢复默认免费源"
                freeFormOpen = false
                freeEditIndex = nil
                loadFreeSources()
            } else {
                freeSourcesError = msg.isEmpty ? "恢复默认失败" : msg
            }
        }
    }

    private func freeSourceStatus(_ item: [String: Any]) -> (text: String, ok: Bool?, testing: Bool) {
        let url = String((item["url"] as? String) ?? "")
        if !url.isEmpty, freeTestingUrl == url { return ("测试中…", nil, true) }
        let report: [String: Any]? = freeTestResults[url] ?? (item["last"] as? [String: Any])
        if let r = report {
            let ok = (r["ok"] as? Bool) ?? false
            let count = (r["count"] as? Int) ?? (r["count"] as? NSNumber)?.intValue ?? 0
            let ms = (r["ms"] as? Int) ?? (r["ms"] as? NSNumber)?.intValue ?? 0
            if ok {
                return ("\(freeTestResults[url] != nil ? "测试" : "上次")：\(count) 个节点" + (ms > 0 ? " · \(ms)ms" : ""), true, false)
            }
            let err = String((r["error"] as? String) ?? "")
            return ((freeTestResults[url] != nil ? "测试失败：" : "上次失败：") + (err.isEmpty ? "未解析到节点" : err), false, false)
        }
        return (((item["enabled"] as? Bool) ?? true) ? "待采集" : "已停用", nil, false)
    }

    private func freeStatusColor(_ ok: Bool?) -> Color {
        if ok == true { return XTheme.blue }
        if ok == false { return Color.red }
        return Color.secondary
    }

    private var freeFormHeaderHint: String {
        freeFormWillTest ? "保存前会自动测试链接" : "仅更新名称，不改变链接"
    }

    private var freeFormSaveTitle: String {
        if freeFormBusy { return "测试并保存中…" }
        return freeFormWillTest ? "测试并保存" : "保存"
    }

    @ViewBuilder
    private var freeSourcesHeader: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 3) {
                Text("管理采集源").font(.system(size: 18, weight: .bold))
                Text("手动添加、编辑、测试或停用采集源；筛选时只抓取已启用的源，去重并真实测活后加入预筛选池")
                    .font(.system(size: 11.5)).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            Button("添加源") { openFreeForm(edit: nil) }
                .buttonStyle(XPrimaryButtonStyle(height: 30))
                .disabled(freeSourcesBusy || freeFormBusy)
        }
    }

    @ViewBuilder
    private var freeSourcesErrorBanner: some View {
        if !freeSourcesError.isEmpty {
            Text(freeSourcesError)
                .font(.system(size: 11.5)).foregroundStyle(.red)
                .fixedSize(horizontal: false, vertical: true)
                .padding(9).frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        }
    }

    @ViewBuilder
    private var freeSourcesEmptyState: some View {
        if freeSourcesLoading && freeSources.isEmpty {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("正在读取采集源…").font(.system(size: 12)).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .center).padding(.vertical, 24)
        } else if freeSources.isEmpty {
            VStack(spacing: 8) {
                Image(systemName: "tray").font(.system(size: 24)).foregroundStyle(.secondary)
                Text("当前没有采集源，请添加或恢复默认源").font(.system(size: 12)).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity).padding(.vertical, 24)
        }
    }

    @ViewBuilder
    private var freeSourcesList: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                freeSourcesEmptyState
                if !freeSources.isEmpty {
                    ForEach(Array(freeSources.enumerated()), id: \.offset) { idx, item in
                        freeSourceRow(idx, item)
                    }
                }
            }
            .padding(.vertical, 1)
        }
        .frame(maxHeight: 340)
    }

    @ViewBuilder
    private var freeSourcesFooter: some View {
        HStack(spacing: 10) {
            Button("恢复默认源") { resetFreeSources() }
                .buttonStyle(XSecondaryButtonStyle(height: 34))
                .disabled(freeSourcesBusy || freeFormBusy || !freeTestingUrl.isEmpty)
            Spacer(minLength: 0)
            Button("完成") { freeSourcesOpen = false }
                .buttonStyle(XPrimaryButtonStyle(height: 34))
                .disabled(freeSourcesBusy || freeFormBusy || !freeTestingUrl.isEmpty)
        }
        Text("筛选时会用当前内核真实测活并剔除超时节点；\"仅测活\"不限延迟，选择阈值则同时限制延迟上限。免费节点来自公开共享，请勿用于登录或支付等敏感场景。")
            .font(.system(size: 10.5)).foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var freeSourcesView: some View {
        VStack(alignment: .leading, spacing: 12) {
            if freeFormOpen {
                freeSourceFormPage
            } else {
                freeSourcesHeader
                freeSourcesErrorBanner
                freeSourcesList
                freeSourcesFooter
            }
        }
        .padding(18)
        .onExitCommand {
            if freeFormOpen { closeFreeForm() }
            else if !freeSourcesBusy && freeTestingUrl.isEmpty && !freeFormBusy { freeSourcesOpen = false }
        }
    }

    private func freeSourceRow(_ index: Int, _ item: [String: Any]) -> some View {
        let enabled = (item["enabled"] as? Bool) ?? true
        let url = String((item["url"] as? String) ?? "")
        let name = String((item["name"] as? String) ?? url)
        let st = freeSourceStatus(item)
        return HStack(alignment: .top, spacing: 8) {
            freeSourceToggle(index, enabled: enabled)
            freeSourceRowInfo(name: name, url: url, statusText: st.text, statusOk: st.ok)
            Spacer(minLength: 4)
            freeSourceRowActions(index, url: url)
        }
        .padding(10)
        .background(Color.primary.opacity(0.035), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(XTheme.hairline, lineWidth: 0.5))
        .opacity(enabled ? 1 : 0.62)
    }

    private func freeSourceToggle(_ index: Int, enabled: Bool) -> some View {
        Button { toggleFreeSource(index) } label: {
            Image(systemName: enabled ? "checkmark.circle.fill" : "circle")
                .font(.system(size: 16)).foregroundStyle(enabled ? XTheme.blue : Color.secondary)
        }
        .buttonStyle(.plain).disabled(freeSourcesBusy).help(enabled ? "停用该采集源" : "启用该采集源")
    }

    private func freeSourceRowInfo(name: String, url: String, statusText: String, statusOk: Bool?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(name).font(.system(size: 12.5, weight: .semibold)).lineLimit(1)
            Text(url).font(.system(size: 10.5)).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
            Text(statusText).font(.system(size: 10.5)).foregroundStyle(freeStatusColor(statusOk)).lineLimit(2)
        }
    }

    private func freeSourceRowActions(_ index: Int, url: String) -> some View {
        HStack(spacing: 5) {
            Button(freeTestingUrl == url ? "…" : "测试") { testFreeSourceRow(url) }
                .buttonStyle(XSecondaryButtonStyle(height: 24))
                .disabled(!freeTestingUrl.isEmpty || freeSourcesBusy)
            Button("编辑") { openFreeForm(edit: index); freeSourcesError = "" }
                .buttonStyle(XSecondaryButtonStyle(height: 24))
                .disabled(freeSourcesBusy || freeFormBusy)
            Button("删除") { deleteFreeSource(index) }
                .buttonStyle(XSecondaryButtonStyle(height: 24))
                .disabled(freeSourcesBusy || freeFormBusy)
        }
    }

    private func freeFieldBox<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        content()
            .padding(.horizontal, 12).padding(.vertical, 10)
            .background(Color(NSColor.controlBackgroundColor), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(XTheme.hairline, lineWidth: 0.6))
    }

    @ViewBuilder
    private var freeSourceFormPage: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 10) {
                Button { closeFreeForm() } label: {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 13, weight: .semibold))
                        .frame(width: 30, height: 30)
                        .background(Color.primary.opacity(0.06), in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(freeFormBusy)
                .help("返回采集源列表")
                VStack(alignment: .leading, spacing: 2) {
                    Text(freeEditIndex == nil ? "添加采集源" : "编辑采集源")
                        .font(.system(size: 18, weight: .bold))
                    Text(freeFormWillTest ? "填写名称与链接，保存前会先真实抓取测试" : "仅修改名称，不会重新抓取")
                        .font(.system(size: 11.5)).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }

            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 5) {
                            Image(systemName: "tag").font(.system(size: 11)).foregroundStyle(.secondary)
                            Text("名称").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(.secondary)
                            Text("可选").font(.system(size: 10.5)).foregroundStyle(.tertiary)
                        }
                        freeFieldBox {
                            TextField("例如：公开节点合集", text: $freeFormName)
                                .textFieldStyle(.plain).disabled(freeFormBusy)
                        }
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 5) {
                            Image(systemName: "link").font(.system(size: 11)).foregroundStyle(.secondary)
                            Text("订阅源链接").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(.secondary)
                        }
                        freeFieldBox {
                            TextField("https:// 订阅 / Base64 / Clash YAML", text: $freeFormUrl)
                                .textFieldStyle(.plain).disabled(freeFormBusy)
                                .onSubmit { saveFreeForm() }
                        }
                        Text("支持订阅链接、Base64 节点列表与 Clash YAML；留空名称时自动使用域名。")
                            .font(.system(size: 10.5)).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "checkmark.shield").font(.system(size: 12)).foregroundStyle(XTheme.blue)
                        Text("保存前会用本机网络真实抓取并解析该源，验证可用后才会加入采集源列表。")
                            .font(.system(size: 11)).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(XTheme.blue.opacity(0.07), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                    if freeFormBusy {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text("正在测试链接并抓取节点…").font(.system(size: 12)).foregroundStyle(.secondary)
                            Spacer(minLength: 0)
                        }
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.primary.opacity(0.035), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    if !freeFormError.isEmpty {
                        HStack(alignment: .top, spacing: 7) {
                            Image(systemName: "exclamationmark.circle.fill").font(.system(size: 13)).foregroundStyle(.red)
                            Text(freeFormError).font(.system(size: 12)).foregroundStyle(.red)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                        }
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                }
                .padding(.vertical, 2)
            }
            .frame(maxHeight: 360)

            HStack(spacing: 10) {
                Spacer(minLength: 0)
                Button("取消") { closeFreeForm() }
                    .buttonStyle(XSecondaryButtonStyle(height: 36))
                    .disabled(freeFormBusy)
                Button(freeFormSaveTitle) { saveFreeForm() }
                    .buttonStyle(XPrimaryButtonStyle(height: 36))
                    .disabled(freeFormBusy || freeSourcesBusy)
            }
        }
    }

    private var freeFormWillTest: Bool {
        guard let i = freeEditIndex else { return true }
        guard i >= 0, i < freeSources.count else { return true }
        let currentURL = String((freeSources[i]["url"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return currentURL != freeFormUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func refreshAll() {
        busy = true
        engine.updateAllSubscriptions { ok, msg in
            busy = false
            toastMsg = msg
            reload()
        }
    }

    private func doRefresh(_ id: String) {
        busy = true
        engine.refreshSubscription(id: id) { ok, msg in
            busy = false
            toastMsg = msg
            reload()
        }
    }

    private func doRemove(_ id: String) {
        busy = true
        engine.removeSubscription(id: id) { ok, msg in
            busy = false
            toastMsg = ok ? "已移除订阅" : msg
            reload()
        }
    }
}

struct SubCard: View {
    let item: [String: Any]
    let onRefresh: () -> Void
    let onEdit: () -> Void
    let onCopy: () -> Void
    let onRemove: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 10) {
                ZStack {
                    RoundedRectangle(cornerRadius: 9, style: .continuous).fill(XTheme.blue.opacity(0.13)).frame(width: 32, height: 32)
                    Image(systemName: "antenna.radiowaves.left.and.right").font(.system(size: 14)).foregroundStyle(XTheme.blue)
                }
                Text(item["name"] as? String ?? "订阅").font(.system(size: 14.5, weight: .semibold)).lineLimit(1)
                Spacer()
                if let last = item["lastError"] as? String, !last.isEmpty {
                    Image(systemName: "exclamationmark.triangle.fill").font(.caption).foregroundStyle(.orange).help(last)
                }
                Button { onRefresh() } label: { Image(systemName: "arrow.triangle.2.circlepath").font(.system(size: 12)) }
                    .buttonStyle(.borderless).help("更新此订阅")
                Menu {
                    Button("立即更新", action: onRefresh)
                    Button("编辑订阅", action: onEdit)
                    if hasUrl { Button("复制订阅链接", action: onCopy) }
                    Divider()
                    Button("删除订阅", role: .destructive, action: onRemove)
                } label: {
                    Image(systemName: "ellipsis").font(.system(size: 13)).foregroundStyle(.secondary)
                }
                .menuStyle(.borderlessButton)
                .fixedSize()
            }

            if hasUrl {
                Text(displayUrl)
                    .font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                    .help("订阅地址已隐藏敏感参数，完整链接请用菜单复制")
            }

            let pc = (item["proxyCount"] as? Int) ?? (item["nodeCount"] as? Int) ?? (item["nodeCount"] as? NSNumber)?.intValue ?? 0
            HStack {
                Text("节点 \(pc)")
                    .font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
                Spacer()
                Text(relativeUpdated)
                    .font(.system(size: 11)).foregroundStyle(.secondary)
            }

            if let u = usageInfo, u.total > 0 {
                VStack(alignment: .leading, spacing: 4) {
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Capsule().fill(Color.primary.opacity(0.08))
                            Capsule().fill(XTheme.blue).frame(width: max(4, geo.size.width * min(1, u.used / max(1, u.total))))
                        }
                    }
                    .frame(height: 5)
                    HStack {
                        Text("已用 \(formatBytesCompact(u.used)) / \(formatBytesCompact(u.total))")
                            .font(.system(size: 10.5)).foregroundStyle(.secondary)
                        Spacer()
                        if let exp = u.expire, exp > 0 {
                            Text(expiryText(exp)).font(.system(size: 10.5)).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .padding(14)
        .cardSurface()
        .contextMenu {
            Button("立即更新", action: onRefresh)
            Button("编辑订阅", action: onEdit)
            if hasUrl { Button("复制订阅链接", action: onCopy) }
            Divider()
            Button("删除订阅", role: .destructive, action: onRemove)
        }
    }

    private var hasUrl: Bool {
        guard let u = item["url"] as? String else { return false }
        return !u.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// 订阅地址展示脱敏：只显示 host + 截断的 path，query/fragment 一律以 ••• 代替。
    /// 完整地址仍可通过「复制订阅链接」/「编辑订阅」查看，避免列表里裸展示 token。
    private var displayUrl: String {
        guard let raw = item["url"] as? String,
              let comps = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = comps.host, !host.isEmpty else { return "—" }
        var out = host
        let p = comps.path
        if !p.isEmpty && p != "/" {
            let head = p.count > 18 ? String(p.prefix(18)) + "…" : p
            out += head
        }
        if comps.query != nil || comps.fragment != nil { out += "?•••" }
        return out
    }

    private var relativeUpdated: String {
        if let err = item["lastError"] as? String, !err.isEmpty, item["failCount"] != nil {
            let ts = parseTimestamp(item["lastCheckedAt"] ?? item["lastAttemptAt"])
            if ts > 0 { return "上次更新失败" }
        }
        let ts: TimeInterval = parseTimestamp(item["updatedAt"])
        if ts <= 0 {
            let lts = parseTimestamp(item["lastCheckedAt"])
            if lts > 0 { return "刚刚检查" }
            return "尚未更新"
        }
        let sec = max(0, Date().timeIntervalSince1970 - (ts > 1_000_000_000_000 ? ts / 1000 : ts))
        if sec < 60 { return "刚刚更新" }
        if sec < 3600 { return "\(Int(sec / 60)) 分钟前更新" }
        if sec < 86400 { return "\(Int(sec / 3600)) 小时前更新" }
        return "\(Int(sec / 86400)) 天前更新"
    }

    private func parseTimestamp(_ v: Any?) -> TimeInterval {
        if let d = v as? Double { return d }
        if let i = v as? Int { return TimeInterval(i) }
        if let n = v as? NSNumber { return n.doubleValue }
        if let str = v as? String, !str.isEmpty {
            let f1 = ISO8601DateFormatter()
            f1.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let d = f1.date(from: str) { return d.timeIntervalSince1970 }
            let f2 = ISO8601DateFormatter()
            f2.formatOptions = [.withInternetDateTime]
            if let d = f2.date(from: str) { return d.timeIntervalSince1970 }
        }
        return 0
    }

    private struct Usage { let used: Double; let total: Double; let expire: TimeInterval? }

    private var usageInfo: Usage? {
        let raw = (item["usage"] as? [String: Any]) ?? [:]
        let up = toDouble(raw["upload"])
        let down = toDouble(raw["download"])
        let total = toDouble(raw["total"])
        let exp = toDouble(raw["expire"])
        guard total > 0 else { return nil }
        return Usage(used: up + down, total: total, expire: exp > 0 ? exp : nil)
    }

    private func toDouble(_ v: Any?) -> Double {
        if let d = v as? Double { return d }
        if let i = v as? Int { return Double(i) }
        if let n = v as? NSNumber { return n.doubleValue }
        return 0
    }

    private func expiryText(_ exp: TimeInterval) -> String {
        let days = Int((exp - Date().timeIntervalSince1970) / 86400)
        if days < 0 { return "已到期" }
        return "\(days) 天后到期"
    }
}
// MARK: - 设置页（X / Instagram 式彩色圆角图标分组列表）

struct SettingsRowIcon: View {
    let icon: String
    let color: Color
    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(color.opacity(0.14))
                .frame(width: 28, height: 28)
            Image(systemName: icon)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(color)
        }
    }
}

struct SettingsTabView: View {
    @ObservedObject var engine: NativeEngine
    @Binding var wideMode: Bool
    @State private var launchAtLogin = false
    @State private var autoUpdateMin = 0
    @State private var notice = ""
    @State private var themeMode = "system"
    @State private var smartPickGroup = false
    @State private var smartPickCross = false
    @State private var pinnedNode = ""
    @State private var shortcutsEnabled = false

    private var kernelUpdating: Bool {
        let ph = String(describing: engine.kernelUpdateStatus["phase"] ?? "idle")
        return ph == "checking" || ph == "downloading" || ph == "verifying" || ph == "installing" || ph == "restarting"
    }
    private var kernelUpdateFailed: Bool { String(describing: engine.kernelUpdateStatus["phase"] ?? "idle") == "error" }
    private var kernelUpdateAvailable: Bool { String(describing: engine.kernelUpdateStatus["phase"] ?? "idle") == "available" }
    private var kernelUpdateLatest: String { (engine.kernelUpdateStatus["version"] as? String) ?? "" }
    private var kernelUpdatePercent: Double {
        if let n = engine.kernelUpdateStatus["percent"] as? Double { return n }
        if let n = engine.kernelUpdateStatus["percent"] as? Int { return Double(n) }
        if let n = engine.kernelUpdateStatus["percent"] as? NSNumber { return n.doubleValue }
        return 0
    }
    private var kernelUpdateText: String {
        let ph = String(describing: engine.kernelUpdateStatus["phase"] ?? "idle")
        if ph == "idle" { return "" }
        if ph == "error" { return (engine.kernelUpdateStatus["reason"] as? String) ?? "内核升级失败" }
        if ph == "done" { return (engine.kernelUpdateStatus["message"] as? String) ?? "内核已更新" }
        if ph == "available" { return (engine.kernelUpdateStatus["message"] as? String) ?? "发现新内核版本 v\(kernelUpdateLatest)" }
        if ph == "checking" { return "正在检查最新内核版本…" }
        if ph == "downloading" { return "正在下载内核 \(Int(kernelUpdatePercent))%" }
        if ph == "verifying" { return "正在校验内核完整性…" }
        if ph == "installing" { return "正在安装内核…" }
        if ph == "restarting" { return "正在重启并验证新内核…" }
        return "正在更新内核…"
    }

    private var appVersion: String { (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "2.0.12" }
    private var appUpdatePhase: String { String(describing: engine.appUpdateStatus["phase"] ?? "idle") }
    private var appUpdateBusy: Bool { ["checking", "downloading", "verifying", "installing", "relaunching"].contains(appUpdatePhase) }
    private var appUpdatePercent: Double {
        if let n = engine.appUpdateStatus["percent"] as? Double { return n }
        if let n = engine.appUpdateStatus["percent"] as? Int { return Double(n) }
        if let n = engine.appUpdateStatus["percent"] as? NSNumber { return n.doubleValue }
        return 0
    }
    private var appUpdateLatest: String { (engine.appUpdateStatus["latest"] as? String) ?? "" }
    private var appUpdateText: String {
        let ph = appUpdatePhase
        if ph == "idle" { return "" }
        if ph == "error" { return (engine.appUpdateStatus["reason"] as? String) ?? "检查更新失败" }
        if ph == "checking" { return "正在检查最新版本…" }
        if ph == "available" {
            let size = (engine.appUpdateStatus["size"] as? NSNumber)?.doubleValue ?? 0
            let sizeText = size > 0 ? String(format: " · %.0f MB", size / 1024 / 1024) : ""
            return "发现新版本 v\(appUpdateLatest)\(sizeText)，点击右侧按钮下载并自动安装"
        }
        if ph == "uptodate" { return (engine.appUpdateStatus["message"] as? String) ?? "已是最新版本" }
        if ph == "downloading" { return "正在下载应用更新 \(Int(appUpdatePercent))%" }
        if ph == "verifying" { return "正在校验安装包 SHA-256…" }
        if ph == "installing" { return "正在安装并备份旧版本…" }
        if ph == "relaunching" { return "安装完成，正在重启应用…" }
        return ""
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                // 设置页头：品牌图标 + 页面标题 + 当前连接状态，让长设置列表有清晰起点
                HStack(spacing: 12) {
                    MainStatusIcon(engine: engine, size: 46)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("设置")
                            .font(.system(size: 22, weight: .bold))
                        Text("网络接管、外观与更新，都在这里")
                            .font(.system(size: 12)).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 8)
                    HStack(spacing: 5) {
                        Circle()
                            .fill(engine.uiConnected ? Color.green : Color.secondary.opacity(0.45))
                            .frame(width: 7, height: 7)
                        Text(engine.uiConnected ? "已连接" : "未连接")
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundStyle(engine.uiConnected ? Color.green : Color.secondary)
                    }
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background((engine.uiConnected ? Color.green : Color.secondary).opacity(0.1), in: Capsule())
                }
                .padding(.horizontal, 4)
                .padding(.top, 2)
                .padding(.bottom, 2)

                group("") {
                    row(icon: "network", color: .blue) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("开启系统代理")
                            Text(engine.uiSysProxyOn ? "已接管 macOS 网络代理设置，退出或关闭时自动还原" : "关闭时只用本地端口 127.0.0.1:\(engine.uiMixedPort)，不改系统设置")
                                .font(.system(size: 10.5)).foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer()
                        Toggle("开启系统代理", isOn: Binding(
                            get: { engine.uiSysProxyOn },
                            set: { on in engine.setSystemProxy(on) }
                        ))
                        .toggleStyle(.switch).tint(XTheme.blue).labelsHidden()
                    }
                    divider
                    row(icon: "globe.asia.australia.fill", color: .purple) {
                        Text("TUN 增强模式（全局接管）")
                        Spacer()
                        Toggle("TUN 增强模式", isOn: Binding(
                            get: { engine.uiTunEnabled },
                            set: { on in engine.setTun(on) }
                        ))
                        .toggleStyle(.switch).tint(XTheme.blue).labelsHidden()
                    }
                    divider
                    if engine.uiKernel == "mihomo" {
                        row(icon: "network", color: .teal) {
                            Text("TUN 网络栈")
                                .lineLimit(1)
                                .fixedSize(horizontal: true, vertical: false)
                            Spacer(minLength: 4)
                            Picker("TUN 网络栈", selection: Binding(
                                get: { engine.uiTunStack },
                                set: { v in engine.setTunStack(v) }
                            )) {
                                Text("混合").tag("mixed")
                                Text("MIPS").tag("mips")
                                Text("gVisor").tag("gvisor")
                                Text("系统").tag("system")
                            }
                            .pickerStyle(.segmented).labelsHidden()
                            .controlSize(wideMode ? .regular : .small)
                            .frame(width: wideMode ? 220 : 188)
                        }
                        divider
                    }
                    row(icon: "cpu", color: .indigo) {
                        Text("内核")
                        Spacer()
                        Picker("内核", selection: Binding(
                            get: { engine.uiKernel },
                            set: { k in switchKernel(k) }
                        )) {
                            Text("mihomo").tag("mihomo")
                            Text("sing-box").tag("sing-box")
                        }
                        .pickerStyle(.segmented).labelsHidden().frame(width: 150)
                    }
                }

                group("智能选优") {
                    row(icon: "bolt.fill", color: .orange) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("组内自动选优")
                            Text("当前分组内自动选最快")
                                .font(.system(size: 10.5)).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Toggle("组内自动选优", isOn: Binding(
                            get: { smartPickGroup },
                            set: { v in setSmartPickGroup(v) }
                        ))
                        .toggleStyle(.switch).tint(XTheme.blue).labelsHidden()
                    }
                    divider
                    row(icon: "square.stack.3d.up.fill", color: .purple) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("跨组合并选优")
                            Text("合并全部分组选全局最快")
                                .font(.system(size: 10.5)).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Toggle("跨组合并选优", isOn: Binding(
                            get: { smartPickCross },
                            set: { v in setSmartPickCross(v) }
                        ))
                        .toggleStyle(.switch).tint(XTheme.blue).labelsHidden()
                    }
                    if !pinnedNode.isEmpty {
                        divider
                        row(icon: "pin.fill", color: .red) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("已固定节点")
                                Text(pinnedNode)
                                    .font(.system(size: 10.5)).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                            }
                            Spacer()
                            Button("解除固定") {
                                _ = engine.updateSettings(["pinnedNode": ""])
                                pinnedNode = ""
                                engine.refreshSmartPickAfterToggle()
                                notice = "已解除固定 · 恢复自动"
                            }
                            .buttonStyle(.bordered).controlSize(.small)
                        }
                    }
                    divider
                    HStack(spacing: 0) {
                        Spacer(minLength: 0)
                        Text(smartPickGroup && smartPickCross ? "组内 + 跨组同开，取全局最快" : (smartPickGroup ? "仅组内自动选优" : (smartPickCross ? "跨组合并自动选优" : "未开启，可手动选优")))
                            .font(.system(size: 10.5)).foregroundStyle(.secondary)
                            .lineLimit(1).minimumScaleFactor(0.9)
                            .multilineTextAlignment(.center)
                        Spacer(minLength: 0)
                    }
                    .padding(.vertical, 10)
                }

                group("外观与启动") {
                    row(icon: "paintbrush.fill", color: .pink) {
                        Text("外观")
                        Spacer()
                        Picker("外观", selection: $themeMode) {
                            Text("跟随系统").tag("system")
                            Text("浅色").tag("light")
                            Text("深色").tag("dark")
                        }
                        .pickerStyle(.segmented).labelsHidden().frame(width: 190)
                        .onChange(of: themeMode) { v in
                            _ = engine.updateSettings(["theme": v])
                            applyAppTheme(v)
                        }
                    }
                    divider
                    row(icon: "sidebar.left", color: .teal) {
                        Text("宽屏侧边栏布局")
                        Spacer()
                        Toggle("宽屏侧边栏布局", isOn: $wideMode)
                            .toggleStyle(.switch).tint(XTheme.blue).labelsHidden()
                    }
                    divider
                    row(icon: "power", color: .green) {
                        Text("开机自动启动（后台常驻）")
                        Spacer()
                        Toggle("开机自动启动", isOn: Binding(
                            get: { launchAtLogin },
                            set: { on in
                                launchAtLogin = on
                                engine.setLaunchAtLogin(on)
                                notice = on ? "已开启开机自动启动" : "已关闭开机自动启动"
                            }
                        ))
                        .toggleStyle(.switch).tint(XTheme.blue).labelsHidden()
                    }
                    divider
                    row(icon: "clock.arrow.circlepath", color: .orange) {
                        Text("订阅自动更新")
                        Spacer()
                        Picker("自动更新间隔", selection: Binding(
                            get: { autoUpdateMin },
                            set: { v in autoUpdateMin = v; engine.setAutoUpdateMin(v) }
                        )) {
                            Text("关闭").tag(0)
                            Text("30 分钟").tag(30)
                            Text("1 小时").tag(60)
                            Text("6 小时").tag(360)
                            Text("每天").tag(1440)
                        }
                        .frame(width: 110).labelsHidden()
                    }
                }

                group("AI 智能体与全局快捷键") {
                    row(icon: "sparkles", color: XTheme.blue) {
                        Text("MCP 本地接口")
                        Spacer()
                        Text("本地就绪").font(.caption).foregroundStyle(.secondary)
                        Button("复制配对指令") { copyMcpConfig() }.buttonStyle(XSecondaryButtonStyle(height: 28))
                    }
                    divider
                    row(icon: "command", color: .gray) {
                        Text("启用全局快捷键")
                        Spacer()
                        Toggle("启用全局快捷键", isOn: Binding(
                            get: { shortcutsEnabled },
                            set: { on in
                                shortcutsEnabled = on
                                var sc = (engine.settings()["shortcuts"] as? [String: Any]) ?? [:]
                                sc["enable"] = on
                                _ = engine.updateSettings(["shortcuts": sc])
                                notice = on ? "已启用全局快捷键（⌘⌥R 主窗口 / ⌘⌥C 连接 / ⌘⌥M 模式）" : "已关闭全局快捷键"
                            }
                        ))
                        .toggleStyle(.switch).tint(XTheme.blue).labelsHidden()
                    }
                }

                group("内核升级") {
                    row(icon: "arrow.triangle.2.circlepath", color: .indigo) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("内核版本")
                            Text("\(engine.uiKernel) \(engine.uiCoreVersion.isEmpty ? "—" : engine.uiCoreVersion)")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button(kernelUpdating ? "更新中…" : (kernelUpdateAvailable ? "更新内核 v\(kernelUpdateLatest)" : "更新内核")) { _ = engine.startKernelUpdate() }
                            .buttonStyle(XSecondaryButtonStyle(height: 28))
                            .disabled(kernelUpdating)
                    }
                    if kernelUpdateText != "" {
                        divider
                        VStack(alignment: .leading, spacing: 6) {
                            Text(kernelUpdateText).font(.caption).foregroundStyle(kernelUpdateFailed ? .red : .secondary)
                            if kernelUpdating {
                                ProgressView(value: kernelUpdatePercent, total: 100)
                                    .progressViewStyle(.linear)
                            }
                        }
                        .padding(.horizontal, 12).padding(.vertical, 10)
                    }
                }

                group("应用更新") {
                    row(icon: "arrow.down.circle.fill", color: XTheme.blue) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("应用版本")
                            Text("iMrocket \(appVersion)").font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if appUpdatePhase == "available" {
                            Button("下载并安装 v\(appUpdateLatest)") { _ = engine.startAppUpdateInstall() }
                                .buttonStyle(XSecondaryButtonStyle(height: 28))
                        } else {
                            Button(appUpdateBusy ? "检查中…" : "检查更新") { engine.startAppUpdateCheck() }
                                .buttonStyle(XSecondaryButtonStyle(height: 28))
                                .disabled(appUpdateBusy)
                        }
                    }
                    if appUpdateText != "" {
                        divider
                        VStack(alignment: .leading, spacing: 6) {
                            Text(appUpdateText).font(.caption).foregroundStyle(appUpdatePhase == "error" ? .red : .secondary)
                            if appUpdatePhase == "downloading" {
                                ProgressView(value: appUpdatePercent, total: 100).progressViewStyle(.linear)
                            }
                        }
                        .padding(.horizontal, 12).padding(.vertical, 10)
                    }
                }

                group("高级工具与维护") {
                    Button { engine.presentStudio() } label: {
                        row(icon: "slider.horizontal.3", color: .indigo) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("高级工具箱").foregroundStyle(.primary)
                                Text("分流规则 · 脚本 · MITM · DNS · 备份").font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .buttonStyle(.plain)
                }

                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 11) {
                        Image(nsImage: BrandIcon.image)
                            .resizable()
                            .interpolation(.high)
                            .frame(width: 36, height: 36)
                            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                        VStack(alignment: .leading, spacing: 3) {
                            Text("作者：梦哥（iMENGiCHAO）").font(.system(size: 13, weight: .semibold))
                            HStack(spacing: 12) {
                                Link("GitHub @iMENGiCHAO", destination: URL(string: "https://github.com/iMENGiCHAO")!)
                                Link("zchaom@gmail.com", destination: URL(string: "mailto:zchaom@gmail.com")!)
                            }
                            .font(.system(size: 11.5))
                        }
                        Spacer(minLength: 0)
                    }
                    Divider().overlay(XTheme.hairline)
                    Text("许可：个人学习、研究与非商业使用免费；任何商业用途需事先取得作者书面授权（zchaom@gmail.com）。")
                        .font(.system(size: 11)).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("第三方组件（mihomo / sing-box 等）仍按各自许可证分发。")
                        .font(.system(size: 11)).foregroundStyle(.secondary)
                }
                .padding(14)
                .background(Color(NSColor.controlBackgroundColor), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(XTheme.hairline, lineWidth: 0.5))

                Text("iMrocket · 隐私优先的原生代理")
                    .font(.system(size: 10.5, weight: .medium)).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .center).padding(.top, 4)
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, wideMode ? 28 : 12)
            .trackScrollOffset()
        }
        .coordinateSpace(name: "imrocketScroll")
        .background(XTheme.pageBg)
        .xToast($notice)
        .frame(maxWidth: wideMode ? 860 : .infinity)
        .frame(maxWidth: .infinity, alignment: .center)
        .onAppear {
            AppLog.log("ui.tab.appear.settings")
            launchAtLogin = engine.isLaunchAtLoginEnabled()
            themeMode = (engine.settings()["theme"] as? String) ?? "system"
            let cfg = engine.settings()
            smartPickGroup = (cfg["smartPickGroup"] as? Bool) ?? false
            smartPickCross = (cfg["smartPickCross"] as? Bool) ?? false
            pinnedNode = (cfg["pinnedNode"] as? String) ?? ""
            shortcutsEnabled = ((cfg["shortcuts"] as? [String: Any])?["enable"] as? Bool) ?? false
            engine.queue.async {
                let m = engine.readSubscriptions().autoUpdateMin
                DispatchQueue.main.async { autoUpdateMin = m }
            }
        }
    }

    private var divider: some View { Divider().overlay(XTheme.hairline).padding(.leading, 54) }

    private func group<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if !title.isEmpty {
                Text(title)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 6)
                    .padding(.top, 2)
            }
            VStack(spacing: 0) { content() }
                .background(Color(NSColor.controlBackgroundColor), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(XTheme.hairline, lineWidth: 0.5))
                .shadow(color: Color.black.opacity(0.035), radius: 8, x: 0, y: 2)
        }
    }

    private func row<Content: View>(icon: String, color: Color, @ViewBuilder trailing: () -> Content) -> some View {
        HStack(spacing: 12) {
            SettingsRowIcon(icon: icon, color: color)
            HStack(spacing: 8) { trailing() }
                .frame(minHeight: 28)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .contentShape(Rectangle())
    }

    /// 仅由用户实际拨动开关触发：进入设置页回填状态不会调用 setter；即使被系统联动调用，值未变直接忽略。
    /// 开关智能选优绝不顺带解除固定节点：解锁只能由用户点击「已锁定/解除固定」明确触发。
    private func setSmartPickGroup(_ v: Bool) {
        guard v != smartPickGroup else { return }
        smartPickGroup = v
        _ = engine.updateSettings(["smartPickGroup": v])
        engine.refreshSmartPickAfterToggle()
        notice = v ? "已开启组内自动选优 · 固定节点锁定优先" : "已关闭组内自动选优 · 正在应用"
    }

    /// 同上：切换跨组选优不改变 pinnedNode 锁定状态
    private func setSmartPickCross(_ v: Bool) {
        guard v != smartPickCross else { return }
        smartPickCross = v
        _ = engine.updateSettings(["smartPickCross": v])
        engine.refreshSmartPickAfterToggle()
        notice = v ? "已开启跨组合并选优 · 固定节点锁定优先" : "已关闭跨组合并选优 · 正在应用"
    }

    private func switchKernel(_ k: String) {
        notice = "正在切换内核并重载配置…"
        engine.setKernel(k) { ok, msg in
            notice = ok ? "已切换到 \(k)" : "内核切换失败：\(msg)"
        }
    }

    private func copyMcpConfig() {
        let res = Bundle.main.resourcePath ?? ""
        let launcher = res + "/bin/imrocket-mcp"
        let config: [String: Any] = ["mcpServers": ["imrocket": ["command": launcher]]]
        guard let d = try? JSONSerialization.data(withJSONObject: config, options: [.prettyPrinted, .sortedKeys]),
              let json = String(data: d, encoding: .utf8) else { return }
        // 配对指令 = 内置操作规范（安全红线 + 工具用法 + 工作流）+ 本机 MCP 配置，整段粘给任意 MCP 客户端即可配对
        let skillPath = res + "/bin/imrocket-skill.md"
        let skill = (try? String(contentsOfFile: skillPath, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
        let fallback = "你是 iMrocket 的本机网络助手。只通过 imrocket MCP 工具读取状态和操作；不回显任何订阅或密钥；断开连接、切换 rule/global/direct 前必须先征得我明确同意，再带 confirm: true 调用。"
        let prompt = (skill?.isEmpty == false ? skill! : fallback) + "\n\n## 本机 MCP 配置（写入你的 MCP 客户端配置并重载）\n```json\n" + json + "\n```\n"
        copyToPasteboard(prompt)
        notice = "已复制配对指令（含 MCP 配置、工具用法与安全红线），粘贴到 Claude / Cursor / ChatGPT 即可"
    }
}

// MARK: - 菜单栏 Popover（X 风实时速率 + 快捷切节点）

final class PopoverModel: ObservableObject {
    @Published var items: [NodeItem] = []
}

struct MenuBarPopoverView: View {
    @ObservedObject var engine: NativeEngine
    @ObservedObject var rate: RateStore
    @ObservedObject var model: PopoverModel
    var onShowMainWindow: () -> Void
    var onOpenStudio: () -> Void
    var onQuit: () -> Void
    var onSelectNode: (String) -> Void
    @State private var healBusy = false
    @State private var healText = ""

    private func runHealInPopover() {
        healBusy = true
        healText = "正在体检…"
        engine.queue.async {
            let r = engine.autoHeal()
            let summary = (r["summary"] as? String) ?? ""
            let remaining = (r["remaining"] as? [String]) ?? []
            let text = !remaining.isEmpty ? "仍有问题：" + remaining.joined(separator: "、") : (summary.isEmpty ? "体检完成" : summary)
            DispatchQueue.main.async {
                self.healBusy = false
                self.healText = text
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 9) {
                Image(systemName: "paperplane.fill")
                    .font(.system(size: 16))
                    .foregroundStyle(planeTint(connected: engine.uiConnected))
                Text("iMrocket").font(.system(size: 15, weight: .bold))
                Spacer()
                Toggle("连接", isOn: Binding(
                    get: { engine.uiConnected },
                    set: { on in engine.setConnected(on) }
                ))
                .toggleStyle(.switch).tint(XTheme.blue).labelsHidden()
            }

            Picker("模式", selection: Binding(
                get: { engine.uiMode },
                set: { engine.switchMode($0) }
            )) {
                Text("规则").tag("rule")
                Text("全局").tag("global")
                Text("直连").tag("direct")
            }
            .pickerStyle(.segmented).labelsHidden()

            // 实时速率条
            HStack(spacing: 12) {
                Label(formatSpeed(rate.upRate), systemImage: "arrow.up")
                    .font(.system(size: 11.5, weight: .medium).monospacedDigit()).foregroundStyle(.orange)
                Label(formatSpeed(rate.downRate), systemImage: "arrow.down")
                    .font(.system(size: 11.5, weight: .medium).monospacedDigit()).foregroundStyle(XTheme.blue)
                Spacer()
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
            .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 10))

            VStack(alignment: .leading, spacing: 3) {
                Text("当前节点").font(.system(size: 10.5, weight: .semibold)).foregroundStyle(.secondary)
                HStack(spacing: 5) {
                    Text(engine.uiCurrentNode.isEmpty ? "—" : engine.uiCurrentNode)
                        .font(.system(size: 12.5, weight: .medium)).lineLimit(1).truncationMode(.middle)
                    if !engine.uiPinnedNode.isEmpty {
                        Button { engine.unpinCurrentNode() } label: {
                            Label("已锁定", systemImage: "lock.fill")
                                .font(.system(size: 9, weight: .bold))
                                .foregroundStyle(.orange)
                                .padding(.horizontal, 5).padding(.vertical, 1)
                                .background(Color.orange.opacity(0.14), in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .help("点击解除节点锁定")
                    }
                }
            }

            if !model.items.isEmpty {
                Divider().overlay(XTheme.hairline)
                ForEach(Array(model.items.prefix(6))) { item in
                    Button { onSelectNode(item.name) } label: {
                        HStack(spacing: 8) {
                            Text(XTheme.flagEmoji(for: item.name) ?? "•").font(.system(size: 13))
                            Text(item.name).font(.system(size: 12)).lineLimit(1)
                                .foregroundStyle(item.isCurrent ? XTheme.blue : Color.primary)
                            Spacer()
                            if item.isCurrent {
                                Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundStyle(XTheme.blue)
                            }
                        }
                        .padding(.horizontal, 8).padding(.vertical, 5)
                        .background(item.isCurrent ? XTheme.blue.opacity(0.09) : Color.clear, in: RoundedRectangle(cornerRadius: 7))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }

            Divider().overlay(XTheme.hairline)
            HStack {
                Button("主窗口") { onShowMainWindow() }
                    .buttonStyle(.plain).font(.system(size: 12, weight: .medium)).foregroundStyle(XTheme.blue)
                Spacer()
                Button("高级工具") { onOpenStudio() }
                    .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(.secondary)
                Spacer()
                Button(healBusy ? "体检中…" : "体检") { runHealInPopover() }
                    .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(.secondary)
                    .disabled(healBusy)
                Spacer()
                Button("退出") { onQuit() }
                    .buttonStyle(.plain).font(.system(size: 12)).foregroundStyle(.secondary)
            }
            if !healText.isEmpty {
                Text(healText).font(.system(size: 11)).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(14)
        .frame(width: 324)
    }
}
// MARK: - AppKit 生命周期：原生主窗口 + NSStatusItem + NSPopover

/// 菜单栏火焰叠加层：不拦截点击，始终叠在模板火箭的火焰位置
final class FlameOverlayView: NSImageView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, NSPopoverDelegate {
    let engine = NativeEngine()
    let popoverModel = PopoverModel()
    var window: NSWindow?
    var statusItem: NSStatusItem?
    var statusFlameView: FlameOverlayView?
    var popover: NSPopover?
    var cancellables: Set<AnyCancellable> = []
    let uiState = AppState()
    private var isTerminating = false
    private var restoreMainAfterStudio = false
    private var signalSources: [DispatchSourceSignal] = []
    let hotkeyManager = HotkeyManager.shared

    func reloadHotkeys() {
        let sc = (engine.settings()["shortcuts"] as? [String: Any]) ?? [:]
        hotkeyManager.reload(settings: ["shortcuts": sc])
    }

    func applicationWillFinishLaunching(_ notification: Notification) {
        NSAppleEventManager.shared().setEventHandler(
            self,
            andSelector: #selector(handleGetURL(_:withReplyEvent:)),
            forEventClass: AEEventClass(kInternetEventClass),
            andEventID: AEEventID(kAEGetURL)
        )
        installMainMenu()
        engine.acquireInstanceLock()
        // SIGTERM/SIGINT/SIGHUP 也走完整退出清理：还原系统代理、停内核，避免被终端/系统结束进程后留下代理
        for sig in [SIGTERM, SIGINT, SIGHUP] {
            signal(sig, SIG_IGN)
            let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            src.setEventHandler { [weak self] in
                guard let self = self else { return }
                AppLog.log("received signal \(sig), terminating gracefully")
                if !self.isTerminating { NSApp.terminate(nil) }
            }
            src.resume()
            signalSources.append(src)
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        // 窗口/Dock 统一使用品牌火箭图标，避免系统回退为文件夹占位图标
        NSApp.applicationIconImage = BrandIcon.image
        if let i = CommandLine.arguments.firstIndex(of: "--snapshot-ui"), i + 1 < CommandLine.arguments.count {
            self.runUISnapshots(dir: CommandLine.arguments[i + 1])
            return
        }
        if let i = CommandLine.arguments.firstIndex(of: "--snapshot-live-home"), i + 1 < CommandLine.arguments.count {
            self.runLiveHomeSnapshot(dir: CommandLine.arguments[i + 1])
            return
        }
        let showWindowAtStart = !CommandLine.arguments.contains("--menubar") && !CommandLine.arguments.contains("--hidden")
        // 内存与冷启动优化：控制通道最先就绪（在任何 UI 构建、热键注册、状态栏 Popover 之前）
        engine.bootstrap()
        uiState.wideMode = (engine.settings()["wideLayout"] as? Bool) ?? false
        NSApp.setActivationPolicy(showWindowAtStart ? .regular : .accessory)

        engine.onShowMainWindow = { [weak self] in self?.showMainWindow() }
        self.hotkeyManager.configure(actions: [
            1: { [weak self] in self?.showMainWindow() },
            2: { [weak self] in guard let self = self else { return }; self.engine.setConnected(!self.engine.uiConnected) },
            3: { [weak self] in guard let self = self else { return }; self.engine.setSystemProxy(!self.engine.uiSysProxyOn) },
            4: { [weak self] in guard let self = self else { return }; let m = (self.engine.settings()["mode"] as? String) ?? "rule"; self.engine.switchMode(m == "global" ? "rule" : "global") },
            5: { [weak self] in self?.openStudioFromShell(extraArgs: ["--leak-drill"]) }
        ])
        engine.onSettingsChanged = { [weak self] in self?.reloadHotkeys() }
        engine.openStudioPresenter = { [weak self] args in self?.openStudioFromShell(extraArgs: args) }
        reloadHotkeys()

        // 菜单栏图标：透明底品牌火箭模板（自动跟随菜单栏灰白/深色）；连接生效后仅火焰叠加红色（无蓝色背景）
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem = item
        if let btn = item.button {
            btn.target = self
            btn.action = #selector(togglePopover)
            btn.sendAction(on: [.leftMouseUp])
        }
        updateStatusIcon(connected: false)
        engine.$uiConnected
            .receive(on: DispatchQueue.main)
            .sink { [weak self] connected in self?.updateStatusIcon(connected: connected) }
            .store(in: &cancellables)

        let pv = NSPopover()
        pv.behavior = .transient
        pv.animates = true
        pv.delegate = self
        popover = pv

        // 冷启动优化：常驻主窗口只在需要显示时创建，不再启动即构建一棵完整 SwiftUI 视图树
        if showWindowAtStart { showMainWindow() }

        // 支持命令行或 Finder 直接带 scheme URL 启动
        for arg in CommandLine.arguments where arg.contains("://") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { self.engine.handleScheme(arg) }
        }
    }

    private func ensurePopoverContent() {
        guard let pv = popover, pv.contentViewController == nil else { return }
        pv.contentViewController = NSHostingController(rootView: MenuBarPopoverView(
            engine: engine,
            rate: engine.activity.rate,
            model: popoverModel,
            onShowMainWindow: { [weak self] in self?.popover?.performClose(nil); self?.showMainWindow() },
            onOpenStudio: { [weak self] in self?.popover?.performClose(nil); self?.openStudioFromShell() },
            onQuit: { [weak self] in self?.popover?.performClose(nil); NSApp.terminate(nil) },
            onSelectNode: { [weak self] name in self?.engine.selectNode(name); self?.popover?.performClose(nil) }
        ))
    }

    private func updateStatusIcon(connected: Bool) {
        guard let btn = statusItem?.button else { return }
        let res = EnvPaths.resourcesDir
        // 箭体始终用系统模板（自动跟随菜单栏灰白/深色，与苹果状态栏一致）；仅已连接时在火焰区域叠加红色火焰
        if let img = NSImage(contentsOfFile: res + "/tray-normal.png") {
            img.isTemplate = true
            img.size = NSSize(width: 18, height: 18)
            btn.image = img
            if statusFlameView == nil {
                let fv = FlameOverlayView()
                fv.imageScaling = .scaleAxesIndependently
                fv.translatesAutoresizingMaskIntoConstraints = false
                btn.addSubview(fv)
                NSLayoutConstraint.activate([
                    fv.centerXAnchor.constraint(equalTo: btn.centerXAnchor),
                    fv.centerYAnchor.constraint(equalTo: btn.centerYAnchor),
                    fv.widthAnchor.constraint(equalToConstant: 18),
                    fv.heightAnchor.constraint(equalToConstant: 18)
                ])
                statusFlameView = fv
            }
            if let flame = NSImage(contentsOfFile: res + "/tray-flame.png") {
                statusFlameView?.image = flame
                statusFlameView?.isHidden = !connected
            } else {
                statusFlameView?.isHidden = true
            }
        } else if connected {
            // 兜底：资源缺失时保留系统符号，不影响托盘可用
            let cfg = NSImage.SymbolConfiguration(pointSize: 16, weight: .semibold)
                .applying(NSImage.SymbolConfiguration(paletteColors: [.systemRed]))
            let img = NSImage(systemSymbolName: "paperplane.fill", accessibilityDescription: "iMrocket 已连接")?.withSymbolConfiguration(cfg)
            img?.isTemplate = false
            btn.image = img
            btn.image?.size = NSSize(width: 17, height: 17)
        } else {
            let img = NSImage(systemSymbolName: "paperplane", accessibilityDescription: "iMrocket 未连接")
            img?.isTemplate = true
            btn.image = img
            btn.image?.size = NSSize(width: 17, height: 17)
        }
        let pin = engine.uiPinnedNode
        btn.toolTip = connected ? (pin.isEmpty ? "iMrocket · 已连接" : "iMrocket · 已锁定：\(pin)") : "iMrocket · 未连接"
    }

    // MARK: - 离屏 UI 快照（仅 --snapshot-ui 使用：锁屏/无截图权限时导出真实原生界面）
    /// 真实流量快照：自动选最快节点后通过本机 127.0.0.1 代理端口跑真实下载，等速率曲线积累几个采样点再截首页。
    /// 仅用于生成演示素材；--snapshot-live-home 模式下不碰系统代理。
    private func runLiveHomeSnapshot(dir: String) {
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        engine.bootstrap()
        func shoot() {
            // 正式运行时启动即临时接管系统代理；快照模式跳过真实写入，这里把状态对齐到正式运行形态再截图
            engine.uiSysProxyActive = true
            engine.uiSysProxyOn = true
            let size = NSSize(width: 400, height: 760)
            let st = AppState()
            st.wideMode = false
            st.tabs.tab = .home
            let root = MainShellView(engine: engine, state: st, tabs: st.tabs)
                .environment(\.colorScheme, .light)
            let host = NSHostingView(rootView: root)
            host.frame = NSRect(origin: .zero, size: size)
            let w = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
            w.isReleasedWhenClosed = false
            w.contentView = host
            w.setContentSize(size)
            w.setFrameOrigin(NSPoint(x: 10, y: 10))
            w.orderBack(nil)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) {
                host.layoutSubtreeIfNeeded()
                w.displayIfNeeded()
                let scale: CGFloat = 2
                let pw = Int(size.width * scale), ph = Int(size.height * scale)
                if let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pw, pixelsHigh: ph, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) {
                    rep.size = size
                    host.cacheDisplay(in: host.bounds, to: rep)
                    if let data = rep.representation(using: .png, properties: [:]) {
                        try? data.write(to: URL(fileURLWithPath: dir + "/home-live.png"))
                    }
                }
                w.orderOut(nil)
                AppLog.log("snapshot live home written: maxRate=\(self.engine.activity.rate.uiRateHistory.max() ?? 0) samples=\(self.engine.activity.rate.uiRateHistory.count)")
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { NSApp.terminate(nil) }
            }
        }
        func startTrafficAndCapture() {
            engine.uiAppear()
            let port = engine.uiMixedPort
            DispatchQueue.global(qos: .utility).async {
                _ = Shell.run("/usr/bin/curl", ["-x", "http://127.0.0.1:\(port)", "-s", "-o", "/dev/null", "--max-time", "12", "https://speed.cloudflare.com/__down?bytes=40000000"], timeout: 13)
            }
            var tries = 0
            func poll() {
                let hist = engine.activity.rate.uiRateHistory
                let recentMax = hist.suffix(5).max() ?? 0
                if (hist.count < 6 || recentMax < 20000) && tries < 36 {
                    tries += 1
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { poll() }
                    return
                }
                shoot()
            }
            poll()
        }
        // 等内核就绪后挑最快节点，再跑真实流量
        DispatchQueue.main.asyncAfter(deadline: .now() + 4.0) {
            if self.engine.uiCoreRunning {
                self.engine.pickFastest { ok, name, d in
                    AppLog.log("snapshot live pickFastest ok=\(ok) node=\(name) delay=\(d)")
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { startTrafficAndCapture() }
                }
            } else if self.engine.uiConnected {
                self.engine.uiAppear()
            } else {
                self.engine.setConnected(true) { _, _ in
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
                        self.engine.pickFastest { _, _, _ in
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { startTrafficAndCapture() }
                        }
                    }
                }
            }
        }
    }

    private func runUISnapshots(dir: String) {
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        engine.bootstrap()
        if !engine.uiConnected { engine.setConnected(true) }
        let shots: [(String, AppTab, Bool, String, NSSize)] = [
            ("home-compact", .home, false, "light", NSSize(width: 400, height: 760)),
            ("home-wide", .home, true, "light", NSSize(width: 980, height: 680)),
            ("settings-compact", .settings, false, "light", NSSize(width: 400, height: 760)),
            ("settings-wide", .settings, true, "light", NSSize(width: 980, height: 680)),
            ("settings-wide-dark", .settings, true, "dark", NSSize(width: 980, height: 680)),
            ("connections-wide", .conns, true, "light", NSSize(width: 980, height: 680)),
            ("connections-wide-dark", .conns, true, "dark", NSSize(width: 980, height: 680)),
            ("home-wide-dark", .home, true, "dark", NSSize(width: 980, height: 680)),
            ("nodes-compact", .nodes, false, "light", NSSize(width: 400, height: 760)),
            ("connections-compact", .conns, false, "light", NSSize(width: 400, height: 760))
        ]
        var idx = 0
        var windows: [NSWindow] = []
        func shootNext() {
            guard idx < shots.count else {
                windows.removeAll()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { NSApp.terminate(nil) }
                return
            }
            let (name, tab, wide, scheme, size) = shots[idx]
            idx += 1
            let st = AppState()
            st.wideMode = wide
            st.tabs.tab = tab
            let root = MainShellView(engine: engine, state: st, tabs: st.tabs)
            .environment(\.colorScheme, scheme == "dark" ? ColorScheme.dark : ColorScheme.light)
            let host = NSHostingView(rootView: root)
            host.frame = NSRect(origin: .zero, size: size)
            let w = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
            w.isReleasedWhenClosed = false
            w.contentView = host
            w.setContentSize(size)
            w.setFrameOrigin(NSPoint(x: 10, y: 10))
            w.orderBack(nil)
            windows.append(w)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) {
                host.layoutSubtreeIfNeeded()
                w.displayIfNeeded()
                let scale: CGFloat = 2
                let pw = Int(size.width * scale), ph = Int(size.height * scale)
                if let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pw, pixelsHigh: ph, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) {
                    rep.size = size
                    host.cacheDisplay(in: host.bounds, to: rep)
                    if let data = rep.representation(using: .png, properties: [:]) {
                        try? data.write(to: URL(fileURLWithPath: dir + "/" + name + ".png"))
                    }
                }
                w.orderOut(nil)
                shootNext()
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 9.0) { shootNext() }
    }

    private func createMainWindowIfNeeded() {
        if window != nil { return }
        uiState.wideMode = (engine.settings()["wideLayout"] as? Bool) ?? false
        let root = RootHostView(state: uiState, engine: engine)
        uiState.$wideMode
            .dropFirst()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] newVal in self?.applyWindowSize(forWide: newVal) }
            .store(in: &cancellables)
        uiState.$wideMode
            .combineLatest(uiState.tabs.$tab)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] pair in self?.window?.title = pair.0 ? "iMrocket · \(pair.1.title)" : pair.1.title }
            .store(in: &cancellables)
        let wideMode = uiState.wideMode
        let rect = NSRect(x: 0, y: 0, width: wideMode ? 980 : 400, height: wideMode ? 680 : 760)
        let w = NSWindow(contentRect: rect, styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        w.contentViewController = NSHostingController(rootView: root)
        w.minSize = NSSize(width: wideMode ? 860 : 360, height: wideMode ? 580 : 560)
        w.isReleasedWhenClosed = false
        w.delegate = self
        w.title = wideMode ? "iMrocket · 首页" : "首页"
        w.setFrameAutosaveName("iMrocketNativeMain")
        let minW: CGFloat = wideMode ? 860 : 360
        let minH: CGFloat = wideMode ? 580 : 560
        if w.frame.width < minW || w.frame.height < minH || w.frame.width > 2200 || w.frame.height > 1600 {
            w.setContentSize(NSSize(width: wideMode ? 980 : 400, height: wideMode ? 680 : 760))
            w.center()
        }
        // 无侧栏的紧凑窗口保持手机比例：autosave 恢复的过宽尺寸要收回（不让紧凑窗口变成宽屏的宽度）
        if !wideMode, w.frame.width > 480 {
            var cf = w.frame
            cf.size.width = 400
            w.setFrame(cf, display: false)
        }
        window = w
    }

    private func applyWindowSize(forWide: Bool) {
        guard let w = window else { return }
        var f = w.frame
        if forWide {
            w.minSize = NSSize(width: 860, height: 580)
            f.size = NSSize(width: max(f.size.width, 980), height: max(f.size.height, 680))
        } else {
            w.minSize = NSSize(width: 360, height: 560)
            f.size = NSSize(width: min(max(f.size.width, 400), 480), height: max(f.size.height, 760))
        }
        w.setFrame(f, display: true, animate: true)
    }

    func showMainWindow() {
        DispatchQueue.main.async {
            let wasVisible = self.window?.isVisible ?? false
            self.createMainWindowIfNeeded()
            NSApp.setActivationPolicy(.regular)
            if let w = self.window {
                if w.isMiniaturized { w.deminiaturize(nil) }
                w.makeKeyAndOrderFront(nil)
                NSApp.activate(ignoringOtherApps: true)
            }
            if !wasVisible { self.engine.uiAppear() }
        }
    }

    private func releaseMainWindow() {
        guard let w = window else { return }
        let wasVisible = w.isVisible
        window = nil
        w.delegate = nil
        w.orderOut(nil)
        w.contentViewController = nil
        w.close()
        if wasVisible { engine.uiDisappear() }
    }

    func openStudioFromShell(extraArgs: [String] = []) {
        // 单一控制台：工具箱是同一个应用窗口的高级形态——沿用主窗口位置/尺寸切入，主窗口让位，
        // 退出工具箱（或点「返回主控制台」）后自动回到原来的主窗口；网络始终由原生壳守护。
        popover?.performClose(nil)
        // 工具箱已开着时再次进入（如 URL scheme）不能再把「退出后恢复主窗口」覆盖成 false
        if window?.isVisible ?? false { restoreMainAfterStudio = true }
        let shouldRestore = restoreMainAfterStudio
        let frame = window?.frame
        releaseMainWindow()
        if !isTerminating { NSApp.setActivationPolicy(.accessory) }
        engine.onStudioShown = { [weak self] in
            guard let self = self, !self.isTerminating else { return }
            if self.window?.isVisible ?? false { self.restoreMainAfterStudio = true }
            self.releaseMainWindow()
            if !self.isTerminating { NSApp.setActivationPolicy(.accessory) }
        }
        engine.openStudio(extraArgs: extraArgs, frame: frame) { [weak self] in
            guard let self = self, !self.isTerminating else { return }
            guard self.restoreMainAfterStudio || shouldRestore else { return }
            self.restoreMainAfterStudio = false
            self.showMainWindow()
        }
    }

    func windowWillClose(_ notification: Notification) {
        if let w = notification.object as? NSWindow, w == window {
            engine.uiDisappear()
            // 内存优化：关窗后释放 SwiftUI 视图树与 NSHostingController（引擎状态独立保存在 NativeEngine，重开窗口零状态丢失）
            window = nil
            w.delegate = nil
            w.contentViewController = nil
            if !isTerminating {
                NSApp.setActivationPolicy(.accessory)
            }
        }
    }

    @objc private func openCommandPalette(_ sender: Any?) {
        if window?.isVisible != true { showMainWindow() }
        NotificationCenter.default.post(name: Notification.Name("imrocket.openPalette"), object: nil)
    }

    @objc private func togglePopover() {
        guard let pv = popover, let btn = statusItem?.button else { return }
        if pv.isShown {
            pv.performClose(nil)
        } else {
            ensurePopoverContent()
            NSApp.activate(ignoringOtherApps: true)
            pv.show(relativeTo: btn.bounds, of: btn, preferredEdge: .minY)
            pv.contentViewController?.view.window?.makeKey()
            engine.uiAppear()
            // 仅在 popover 打开时拉一次节点预览，关闭后不轮询（修复旧菜单栏每 5 秒 3 个请求的空耗）
            engine.fetchNodes { [weak self] items, _, _ in
                let cur = self?.engine.uiCurrentNode ?? ""
                self?.popoverModel.items = items.map { it in
                    var c = it
                    c.isCurrent = (it.name == cur)
                    return c
                }
            }
        }
    }

    func popoverDidClose(_ notification: Notification) {
        engine.uiDisappear()
        // 菜单栏弹窗关闭后释放其视图树（降低常驻后台内存）
        popover?.contentViewController = nil
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showMainWindow()
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if isTerminating { return .terminateNow }
        isTerminating = true
        AppLog.log("applicationShouldTerminate: begin shutdownForQuit")
        // 同步等清理链完成后直接 terminateNow：.terminateLater 会进入 AppKit 的模态嵌套 runloop，
        // 该 runloop 不消化 main dispatch queue，若用 DispatchQueue.main.async 回调用 reply 会永久卡死（退出失败、进程不退）。
        let sem = DispatchSemaphore(value: 0)
        engine.shutdownForQuit { sem.signal() }
        let r = sem.wait(timeout: .now() + 5)
        AppLog.log("applicationShouldTerminate: shutdownForQuit finished timedOut=\(r == .timedOut)")
        if r == .timedOut {
            // 队列被长任务占住：主线程直接兜底清理（停内核、还原代理、退出 Studio），绝不留孤儿进程
            engine.forceQuitCleanup()
        }
        return .terminateNow
    }

    @objc private func handleGetURL(_ event: NSAppleEventDescriptor, withReplyEvent replyEvent: NSAppleEventDescriptor) {
        guard let url = event.paramDescriptor(forKeyword: AEKeyword(keyDirectObject))?.stringValue else { return }
        // 高级脚本/模块类链接若带有配置参数则交给 Studio；常见控制链接原生直接处理
        if url.contains("module") || url.contains("script") || url.contains("rewrite") {
            openStudioFromShell(extraArgs: [url])
        } else {
            engine.handleScheme(url)
        }
    }

    private func installMainMenu() {
        let mainMenu = NSMenu()
        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu(title: "iMrocket")
        appMenu.addItem(withTitle: "关于 iMrocket", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏 iMrocket", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 iMrocket", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu

        // 视图：⌘K 命令面板（键盘模糊搜索页面 / 节点 / 开关）
        let viewItem = NSMenuItem()
        mainMenu.addItem(viewItem)
        let viewMenu = NSMenu(title: "显示")
        let paletteItem = viewMenu.addItem(withTitle: "打开命令面板", action: #selector(openCommandPalette(_:)), keyEquivalent: "k")
        paletteItem.target = self
        viewItem.submenu = viewMenu

        // 标准「编辑」菜单：没有它，原生 NSTextField 里的 ⌘C/⌘V/⌘A/⌘Z 全部失效（HIG 要求）
        let editItem = NSMenuItem()
        mainMenu.addItem(editItem)
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: NSSelectorFromString("undo:"), keyEquivalent: "z")
        let redoItem = editMenu.addItem(withTitle: "重做", action: NSSelectorFromString("redo:"), keyEquivalent: "z")
        redoItem.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: NSSelectorFromString("cut:"), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: NSSelectorFromString("copy:"), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: NSSelectorFromString("paste:"), keyEquivalent: "v")
        editMenu.addItem(withTitle: "删除", action: NSSelectorFromString("delete:"), keyEquivalent: "")
        editMenu.addItem(withTitle: "全选", action: NSSelectorFromString("selectAll:"), keyEquivalent: "a")
        editItem.submenu = editMenu

        // 标准「窗口」菜单：最小化 / 缩放 / 关闭（⌘W），保持原生窗口快捷键可用
        let windowItem = NSMenuItem()
        mainMenu.addItem(windowItem)
        let windowMenu = NSMenu(title: "窗口")
        windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        windowMenu.addItem(.separator())
        windowMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowItem.submenu = windowMenu
        NSApp.windowsMenu = windowMenu

        NSApp.mainMenu = mainMenu
    }
}
