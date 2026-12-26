import SwiftUI

struct StatusView: View {
    @EnvironmentObject var store: LinkStore

    private var st: LinkStatus? { store.status }
    private var isDirect: Bool { st?.mode == "direct" }
    private var isOnline: Bool {
        guard let s = st else { return false }
        return s.coreRunning && s.mode != "direct" && s.trafficCaptured
    }

    private var badgeText: String {
        if st == nil { return "连接中" }
        if isDirect { return "直连模式" }
        return isOnline ? "已连接" : "未连接"
    }

    private var badgeColor: Color {
        if st == nil { return .secondary }
        if isDirect { return .orange }
        return isOnline ? .green : .secondary
    }

    private var primaryTitle: String {
        if st == nil { return "刷新状态" }
        if isDirect { return "切回规则模式" }
        return isOnline ? "断开连接" : "开启连接"
    }

    private var primaryIcon: String {
        if st == nil || isDirect { return "arrow.clockwise" }
        return isOnline ? "power" : "bolt.fill"
    }

    var body: some View {
        NavigationStack {
            ZStack {
                AppBackground()
                ScrollView {
                    VStack(spacing: 15) {
                        header
                        if let error = store.errorMessage {
                            ErrorBanner(message: error) { Task { await store.refreshAll() } }
                        }
                        if let notice = store.notice {
                            NoticeBanner(message: notice)
                        }
                        heroCard
                        if let result = store.autoHeal {
                            AutoHealResultCard(result: result) { store.dismissAutoHeal() }
                        }
                        modeCard
                        metricsGrid
                        guardCard
                        footer
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 8)
                    .padding(.bottom, 28)
                }
                .refreshable { await store.refreshAll() }
            }
            .toolbar(.hidden, for: .navigationBar)
        }
    }

    private var header: some View {
        HStack(alignment: .center, spacing: 11) {
            ZStack {
                RoundedRectangle(cornerRadius: 13, style: .continuous)
                    .fill(LinearGradient(colors: [.blue, .indigo], startPoint: .topLeading, endPoint: .bottomTrailing))
                    .frame(width: 42, height: 42)
                Image(systemName: "paperplane.fill").foregroundStyle(.white).font(.system(size: 19, weight: .bold))
                    .rotationEffect(.degrees(-8))
            }
            .shadow(color: Color.blue.opacity(0.35), radius: 10, x: 0, y: 5)
            VStack(alignment: .leading, spacing: 2) {
                Text("iMrocket Link").font(.system(size: 22, weight: .bold, design: .rounded)).foregroundStyle(.primary)
                Text(store.demoMode ? "演示数据 · Mac 控制中心" : "Mac 控制中心 · 局域网加密直连")
                    .font(.system(size: 12, weight: .medium)).foregroundStyle(.secondary)
            }
            Spacer(minLength: 4)
            StatusPill(text: badgeText, color: badgeColor)
        }
        .padding(.top, 4)
    }

    private var coreVersionText: String {
        if let v = st?.coreVersion, !v.isEmpty { return v }
        return "—"
    }

    private var heroCard: some View {
        GlassCard(padding: 18) {
            VStack(alignment: .leading, spacing: 15) {
                HStack(spacing: 15) {
                    ZStack {
                        Circle()
                            .stroke(Color.primary.opacity(0.08), lineWidth: 7)
                            .frame(width: 82, height: 82)
                        Circle()
                            .trim(from: 0, to: isOnline ? 0.76 : 0.25)
                            .stroke(
                                LinearGradient(colors: isOnline ? [.green, .mint] : [.gray.opacity(0.7), .gray.opacity(0.35)], startPoint: .topLeading, endPoint: .bottomTrailing),
                                style: StrokeStyle(lineWidth: 7, lineCap: .round)
                            )
                            .rotationEffect(.degrees(-90))
                            .frame(width: 82, height: 82)
                            .animation(.easeInOut(duration: 0.4), value: isOnline)
                        Image(systemName: isDirect ? "arrow.triangle.turn.up.right.circle.fill" : (isOnline ? "bolt.fill" : "power"))
                            .font(.system(size: 30, weight: .semibold))
                            .foregroundStyle(isDirect ? .orange : (isOnline ? .green : .secondary))
                    }
                    VStack(alignment: .leading, spacing: 5) {
                        Text(isDirect ? "直连模式" : (isOnline ? "代理已连接" : "代理未连接"))
                            .font(.system(size: 19, weight: .bold))
                            .foregroundStyle(.primary)
                        Text(st?.displayNode ?? "正在读取 Mac 状态…")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                        HStack(spacing: 6) {
                            StatusPill(text: "核心 \(st?.kernel ?? "mihomo")", color: .blue, icon: "cpu")
                            StatusPill(text: coreVersionText, color: .secondary)
                        }
                    }
                    Spacer(minLength: 0)
                }

                HStack(spacing: 10) {
                    Button {
                        Task {
                            if st == nil { await store.refreshAll() }
                            else if isDirect { await store.setMode(.rule) }
                            else { await store.toggleConnection() }
                        }
                    } label: {
                        if store.isBusy {
                            ProgressView().tint(.white)
                        } else {
                            Label(primaryTitle, systemImage: primaryIcon)
                        }
                    }
                    .buttonStyle(PrimaryButtonStyle(tint: isOnline && !isDirect ? .red : .blue))
                    .disabled(store.isBusy)

                    Button {
                        Task { await store.runAutoHeal() }
                    } label: {
                        Label(store.isBusy ? "处理中" : "一键自愈", systemImage: "wand.and.stars")
                    }
                    .buttonStyle(SoftButtonStyle(tint: .indigo))
                    .frame(width: 124)
                    .disabled(store.isBusy)
                }

                HStack(spacing: 7) {
                    Image(systemName: "clock").font(.system(size: 11))
                    Text(store.lastUpdated.map { "更新于 " + formatClock($0.timeIntervalSince1970 * 1000) } ?? "尚未同步")
                    Spacer()
                    if let s = st, let ip = s.exitIp, !ip.isEmpty {
                        Text("出口 \(ip)").lineLimit(1)
                    }
                }
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(.secondary)
            }
        }
    }

    private var modeCard: some View {
        GlassCard(padding: 14) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("出站模式").font(.system(size: 13, weight: .semibold)).foregroundStyle(.primary)
                    Spacer()
                    if let current = LinkMode(rawValue: st?.mode ?? "rule") {
                        Text(current.caption).font(.system(size: 12)).foregroundStyle(.secondary)
                    }
                }
                HStack(spacing: 4) {
                    ForEach(LinkMode.allCases) { mode in
                        let on = (st?.mode ?? "rule") == mode.rawValue
                        Button {
                            Task { await store.setMode(mode) }
                        } label: {
                            Text(mode.title)
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(on ? .primary : .secondary)
                                .frame(maxWidth: .infinity)
                                .frame(height: 40)
                                .background(on ? Color(.systemBackground) : Color.clear, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                                .shadow(color: on ? Color.black.opacity(0.10) : .clear, radius: 4, x: 0, y: 1)
                        }
                        .buttonStyle(.plain)
                        .disabled(store.isBusy)
                        .accessibilityLabel("切换到\(mode.title)模式")
                    }
                }
                .padding(3)
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
        }
    }

    private var metricsGrid: some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 11), GridItem(.flexible(), spacing: 11)], spacing: 11) {
            MetricTile(
                icon: "network", title: "系统代理",
                value: proxyValue, detail: proxyDetail,
                tint: proxyTint
            )
            MetricTile(
                icon: "shield.lefthalf.filled", title: "TUN 模式",
                value: tunValue, detail: tunDetail,
                tint: tunTint
            )
            MetricTile(
                icon: "globe", title: "出口 IP",
                value: (st?.exitIp?.isEmpty == false ? st!.exitIp! : "—"),
                detail: st?.exitProbing == true ? "正在探测" : "当前链路出口",
                tint: .blue
            )
            MetricTile(
                icon: "number", title: "内核版本",
                value: (st?.coreVersion?.isEmpty == false ? st!.coreVersion! : "—"),
                detail: "iMrocket \(st?.version ?? "—")",
                tint: .purple
            )
        }
    }

    private var proxyValue: String {
        guard let s = st else { return "—" }
        if !s.sysProxyOn { return "未开启" }
        return (s.sysProxyActive == true) ? "已生效" : "未生效"
    }
    private var proxyDetail: String {
        guard let s = st else { return "等待状态" }
        if s.tunActive == true { return "TUN 接管中" }
        return s.sysProxyOn ? "系统 HTTP/HTTPS 代理" : "流量不经过系统代理"
    }
    private var proxyTint: Color {
        guard let s = st else { return .secondary }
        return (s.sysProxyOn && s.sysProxyActive == true) ? .green : (s.sysProxyOn ? .orange : .secondary)
    }
    private var tunValue: String {
        guard let s = st else { return "—" }
        if s.tunActive == true { return "接管中" }
        return s.tunEnabled == true ? "未生效" : "未启用"
    }
    private var tunDetail: String {
        guard let s = st else { return "等待状态" }
        if s.tunActive == true { return "虚拟网卡全局接管" }
        if s.tunEnabled == true { return "已配置但未接管" }
        return "按需在 Mac 设置中开启"
    }
    private var tunTint: Color {
        guard let s = st else { return .secondary }
        if s.tunActive == true { return .green }
        return s.tunEnabled == true ? .orange : .secondary
    }

    private var guardCard: some View {
        VStack(spacing: 8) {
            SectionTitle(title: "自愈守护", trailing: store.guardStats?.running == true ? "运行中" : "未运行")
            GlassCard(padding: 14) {
                VStack(spacing: 12) {
                    HStack(spacing: 8) {
                        guardStat(value: store.guardStats?.ticks ?? 0, title: "巡检次数")
                        guardStat(value: store.guardStats?.nodeSwitches ?? 0, title: "自动切节点")
                        guardStat(value: store.guardStats?.coreRestarts ?? 0, title: "拉回内核")
                        guardStat(value: store.guardStats?.proxyRestores ?? 0, title: "还原网络")
                    }
                    Divider().opacity(0.5)
                    HStack(spacing: 6) {
                        Circle().fill(store.guardStats?.running == true ? Color.green : Color.secondary).frame(width: 7, height: 7)
                        Text(guardActionLabel(store.guardStats?.lastAction)).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(.primary)
                        Spacer()
                        Text("最近巡检 \(formatClock(store.guardStats?.lastCheckAt))").font(.system(size: 11.5)).foregroundStyle(.secondary)
                    }
                    Text("后台每 30 秒检查内核与当前节点：崩溃自动拉起、连续超时自动切最快节点、全部不可用时还原网络或退出 TUN。")
                        .font(.system(size: 11.5)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func guardStat(value: Int, title: String) -> some View {
        VStack(spacing: 3) {
            Text("\(value)").font(.system(size: 20, weight: .bold, design: .rounded)).foregroundStyle(.primary).lineLimit(1).minimumScaleFactor(0.7)
            Text(title).font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 9)
        .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
    }

    private var footer: some View {
        HStack(spacing: 6) {
            Image(systemName: "lock.shield.fill").foregroundStyle(.green)
            Text("证书指纹固定 · 令牌鉴权 · 仅局域网")
        }
        .font(.system(size: 11.5, weight: .medium))
        .foregroundStyle(.secondary)
        .padding(.top, 4)
    }
}

struct AutoHealResultCard: View {
    let result: AutoHealResult
    let onClose: () -> Void

    var body: some View {
        GlassCard(padding: 15) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    Image(systemName: result.repaired ? "checkmark.seal.fill" : "exclamationmark.triangle.fill")
                        .foregroundStyle(result.repaired ? .green : .orange)
                    Text(result.repaired ? "自愈完成" : "自愈未完全恢复")
                        .font(.system(size: 15, weight: .bold))
                    Spacer()
                    Button(action: onClose) {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary).font(.system(size: 20))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("关闭自愈结果")
                }
                Text(result.summary).font(.system(size: 13.5, weight: .medium)).foregroundStyle(.primary).fixedSize(horizontal: false, vertical: true)
                ForEach(result.steps) { step in
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: step.ok ? "checkmark.circle.fill" : "xmark.circle.fill")
                            .foregroundStyle(step.ok ? .green : .red).font(.system(size: 14))
                        VStack(alignment: .leading, spacing: 1) {
                            Text(step.title).font(.system(size: 13, weight: .semibold))
                            Text(step.detail).font(.system(size: 12)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                if !result.remaining.isEmpty {
                    Text(result.remaining.joined(separator: "；"))
                        .font(.system(size: 12, weight: .medium)).foregroundStyle(.orange)
                }
            }
        }
    }
}