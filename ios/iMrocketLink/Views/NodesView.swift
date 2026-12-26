import SwiftUI

struct NodesView: View {
    @EnvironmentObject var store: LinkStore
    @State private var query = ""

    private var filtered: [String] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return store.nodes }
        return store.nodes.filter { $0.localizedCaseInsensitiveContains(q) }
    }

    private var healthMap: [String: Int] {
        var map: [String: Int] = [:]
        for item in store.health?.top ?? [] { map[item.name] = item.delay }
        return map
    }

    private var activeNode: String? {
        store.status?.node ?? store.nodes.first(where: { $0 == store.status?.node })
    }

    var body: some View {
        NavigationStack {
            ZStack {
                AppBackground()
                VStack(spacing: 12) {
                    header
                    actionCard
                    if let report = store.health {
                        healthCard(report)
                    }
                    searchBar
                    ScrollView {
                        LazyVStack(spacing: 8) {
                            if filtered.isEmpty {
                                Text(store.nodes.isEmpty ? "还没有节点数据，连接 Mac 后自动同步。" : "没有匹配的节点")
                                    .font(.system(size: 13)).foregroundStyle(.secondary)
                                    .padding(.top, 30)
                            } else {
                                ForEach(filtered, id: \.self) { name in
                                    nodeRow(name)
                                }
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.bottom, 26)
                    }
                    .refreshable { await store.refreshAll() }
                }
                .padding(.top, 8)
            }
            .toolbar(.hidden, for: .navigationBar)
        }
    }

    private var header: some View {
        HStack(alignment: .center) {
            VStack(alignment: .leading, spacing: 2) {
                Text("节点").font(.system(size: 26, weight: .bold, design: .rounded)).foregroundStyle(.primary)
                Text("共 \(store.nodes.count) 个节点 · 当前 \(store.status?.displayNode ?? "—")")
                    .font(.system(size: 12, weight: .medium)).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer()
            Button {
                Task { await store.refreshAll() }
            } label: {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 16, weight: .semibold))
                    .frame(width: 44, height: 44)
                    .background(Color.primary.opacity(0.07), in: Circle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)
            .accessibilityLabel("刷新节点")
        }
        .padding(.horizontal, 20)
    }

    private var actionCard: some View {
        GlassCard(padding: 14) {
            VStack(alignment: .leading, spacing: 11) {
                HStack(spacing: 8) {
                    Image(systemName: "waveform.path.ecg.rectangle.fill").foregroundStyle(.blue)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("节点体检与自动选优").font(.system(size: 14, weight: .bold)).foregroundStyle(.primary)
                        Text("只测速不改节点；切最快会立即切换 PROXY 出口。")
                            .font(.system(size: 11.5)).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                }
                HStack(spacing: 10) {
                    Button {
                        Task { await store.scanHealth() }
                    } label: {
                        if store.isBusy {
                            ProgressView().tint(.white)
                        } else {
                            Label("体检全部节点", systemImage: "stethoscope")
                        }
                    }
                    .buttonStyle(PrimaryButtonStyle(tint: .blue))
                    .disabled(store.isBusy)

                    Button {
                        Task { await store.pickFastest() }
                    } label: {
                        Label("切到最快", systemImage: "bolt.fill")
                    }
                    .buttonStyle(SoftButtonStyle(tint: .indigo))
                    .frame(width: 118)
                    .disabled(store.isBusy)
                }
                if store.isBusy {
                    Text("正在向 Mac 请求并实测节点延迟，大订阅可能需要几十秒…")
                        .font(.system(size: 11.5)).foregroundStyle(.secondary)
                }
            }
        }
        .padding(.horizontal, 16)
    }

    private func healthCard(_ report: HealthReport) -> some View {
        GlassCard(padding: 14) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("体检结果").font(.system(size: 14, weight: .bold))
                    Spacer()
                    Text("实测 \(report.tested) 个").font(.system(size: 11.5)).foregroundStyle(.secondary)
                }
                HStack(spacing: 8) {
                    summaryTile("可用", "\(report.alive)", .green)
                    summaryTile("超时", "\(report.dead)", report.dead > 0 ? .orange : .secondary)
                    summaryTile("当前延迟", (report.currentDelay ?? 0) > 0 ? "\(report.currentDelay ?? 0)ms" : "—", .blue)
                }
                if let fastest = report.fastest {
                    HStack(spacing: 8) {
                        Image(systemName: "crown.fill").foregroundStyle(.orange).font(.system(size: 13))
                        Text("最快：\(fastest.name)").font(.system(size: 13, weight: .semibold)).lineLimit(1)
                        Spacer()
                        Text("\(fastest.delay)ms").font(.system(size: 13, weight: .bold, design: .rounded)).foregroundStyle(.green)
                    }
                    .padding(10)
                    .background(Color.orange.opacity(0.09), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                if !report.top.isEmpty {
                    VStack(spacing: 0) {
                        ForEach(Array(report.top.prefix(5).enumerated()), id: \.element.id) { idx, item in
                            HStack(spacing: 8) {
                                Text("\(idx + 1)").font(.system(size: 11, weight: .bold, design: .rounded)).foregroundStyle(.secondary).frame(width: 16)
                                Text(item.name).font(.system(size: 12.5, weight: .medium)).lineLimit(1)
                                Spacer()
                                Text("\(item.delay)ms").font(.system(size: 12, weight: .semibold, design: .rounded)).foregroundStyle(delayColor(item.delay))
                            }
                            .padding(.vertical, 7)
                            if idx < min(report.top.count, 5) - 1 { Divider().opacity(0.4) }
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 16)
    }

    private func summaryTile(_ title: String, _ value: String, _ tint: Color) -> some View {
        VStack(spacing: 3) {
            Text(value).font(.system(size: 18, weight: .bold, design: .rounded)).foregroundStyle(tint).lineLimit(1).minimumScaleFactor(0.7)
            Text(title).font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 9)
        .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary).font(.system(size: 14, weight: .semibold))
            TextField("搜索节点", text: $query)
                .font(.system(size: 14))
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
            if !query.isEmpty {
                Button {
                    query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("清空搜索")
            }
        }
        .padding(.horizontal, 13)
        .frame(height: 42)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.primary.opacity(0.07), lineWidth: 0.5))
        .padding(.horizontal, 16)
    }

    private func nodeRow(_ name: String) -> some View {
        let current = name == activeNode
        return Button {
            Task { await store.selectNode(name) }
        } label: {
            HStack(spacing: 11) {
                ZStack {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(current ? Color.blue : Color.blue.opacity(0.12))
                        .frame(width: 34, height: 34)
                    Image(systemName: current ? "checkmark" : "globe")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(current ? .white : .blue)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).font(.system(size: 14, weight: current ? .bold : .medium)).foregroundStyle(.primary).lineLimit(1)
                    Text(current ? "当前节点" : "点击切换到这里").font(.system(size: 11)).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
                if let d = healthMap[name] {
                    Text("\(d)ms").font(.system(size: 12, weight: .bold, design: .rounded)).foregroundStyle(delayColor(d))
                        .padding(.horizontal, 8).padding(.vertical, 4)
                        .background(delayColor(d).opacity(0.12), in: Capsule())
                }
                if current {
                    Circle().fill(Color.green).frame(width: 8, height: 8)
                }
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 56)
            .background(
                current ? Color.blue.opacity(0.10) : Color(.secondarySystemGroupedBackground).opacity(0.72),
                in: RoundedRectangle(cornerRadius: 16, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .strokeBorder(current ? Color.blue.opacity(0.45) : Color.primary.opacity(0.06), lineWidth: current ? 1 : 0.5)
            )
        }
        .buttonStyle(.plain)
        .disabled(store.isBusy || current)
        .accessibilityLabel("\(name)\(current ? "，当前节点" : "")")
        .contextMenu {
            // iOS 长按菜单（Instagram / X 同款交互语义）
            Button {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                Task { await store.selectNode(name) }
            } label: { Label(current ? "当前节点" : "切换到此节点", systemImage: "bolt.fill") }
            Button {
                UIPasteboard.general.string = name
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            } label: { Label("复制节点名称", systemImage: "doc.on.doc") }
            Button {
                Task { await store.refreshAll() }
            } label: { Label("刷新延迟", systemImage: "arrow.clockwise") }
        }
        .modifier(SelectionHaptic(trigger: current))
    }

    private func delayColor(_ d: Int) -> Color {
        if d <= 80 { return .green }
        if d <= 160 { return .orange }
        return .red
    }
}

/// iOS 17 的 sensoryFeedback；iOS 16 部署目标下退化为无操作。
private struct SelectionHaptic: ViewModifier {
    let trigger: Bool

    func body(content: Content) -> some View {
        if #available(iOS 17.0, *) {
            content.sensoryFeedback(.selection, trigger: trigger)
        } else {
            content
        }
    }
}