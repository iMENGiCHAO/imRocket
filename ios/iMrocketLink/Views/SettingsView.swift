import SwiftUI
import UIKit

struct SettingsView: View {
    @EnvironmentObject var store: LinkStore
    @State private var copied = false
    @State private var confirmUnpair = false

    private var version: String {
        (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "1.4.1"
    }

    var body: some View {
        NavigationStack {
            ZStack {
                AppBackground()
                ScrollView {
                    VStack(spacing: 15) {
                        header
                        pairingCard
                        capabilityCard
                        securityCard
                        aboutCard
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 8)
                    .padding(.bottom, 30)
                }
            }
            .toolbar(.hidden, for: .navigationBar)
            .confirmationDialog("解除与这台 Mac 的配对？", isPresented: $confirmUnpair, titleVisibility: .visible) {
                Button("解除配对", role: .destructive) {
                    store.unpair()
                }
                Button("取消", role: .cancel) {}
            } message: {
                Text("会清除本机保存的配对令牌与证书指纹。")
            }
        }
    }

    private var header: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text("设置").font(.system(size: 26, weight: .bold, design: .rounded))
                Text("配对信息、安全边界与版本").font(.system(size: 12, weight: .medium)).foregroundStyle(.secondary)
            }
            Spacer()
            if store.demoMode {
                StatusPill(text: "演示模式", color: .purple, icon: "sparkles")
            }
        }
        .padding(.horizontal, 4)
    }

    private var pairingCard: some View {
        GlassCard(padding: 16) {
            VStack(alignment: .leading, spacing: 13) {
                HStack(spacing: 10) {
                    ZStack {
                        RoundedRectangle(cornerRadius: 11, style: .continuous).fill(Color.blue.opacity(0.15)).frame(width: 38, height: 38)
                        Image(systemName: "macbook.and.iphone").foregroundStyle(.blue).font(.system(size: 17, weight: .semibold))
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text("已配对的 Mac").font(.system(size: 15, weight: .bold))
                        Text(store.config.map { "\($0.host):\($0.port)" } ?? "未配对")
                            .font(.system(size: 12.5, weight: .medium, design: .monospaced)).foregroundStyle(.secondary)
                    }
                    Spacer()
                    StatusPill(text: store.status == nil ? "未连接" : "已保存", color: store.status == nil ? .secondary : .green)
                }
                Divider().opacity(0.5)
                infoRow("地址", store.config?.host ?? "—")
                infoRow("端口", store.config.map { String($0.port) } ?? "—")
                infoRow("令牌", maskedToken)
                VStack(alignment: .leading, spacing: 4) {
                    Text("证书指纹 SHA-256").font(.system(size: 11.5, weight: .medium)).foregroundStyle(.secondary)
                    Text(store.config?.fingerprint ?? "—")
                        .font(.system(size: 11, weight: .medium, design: .monospaced))
                        .foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
                HStack(spacing: 10) {
                    Button {
                        UIPasteboard.general.string = store.pairingLink
                        copied = true
                        DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) { copied = false }
                    } label: {
                        Label(copied ? "已复制" : "复制配对链接", systemImage: copied ? "checkmark" : "doc.on.doc")
                    }
                    .buttonStyle(SoftButtonStyle(tint: .blue))
                    .disabled(store.pairingLink.isEmpty)

                    Button {
                        store.showPairing = true
                    } label: {
                        Label("重新扫码", systemImage: "qrcode.viewfinder")
                    }
                    .buttonStyle(SoftButtonStyle(tint: .primary))
                }
                Button(role: .destructive) {
                    confirmUnpair = true
                } label: {
                    Text("解除配对").font(.system(size: 13, weight: .semibold)).frame(maxWidth: .infinity).frame(height: 38)
                }
                .buttonStyle(.plain)
                .foregroundStyle(.red)
            }
        }
    }

    private var maskedToken: String {
        guard let token = store.config?.token, token.count > 8 else { return "—" }
        return String(token.prefix(4)) + "••••••••" + String(token.suffix(4))
    }

    private func infoRow(_ title: String, _ value: String) -> some View {
        HStack {
            Text(title).font(.system(size: 12.5, weight: .medium)).foregroundStyle(.secondary)
            Spacer()
            Text(value).font(.system(size: 13, weight: .semibold, design: .monospaced)).foregroundStyle(.primary)
        }
    }

    private var capabilityCard: some View {
        VStack(spacing: 8) {
            SectionTitle(title: "可以做什么")
            GlassCard(padding: 14) {
                VStack(spacing: 11) {
                    capabilityRow("bolt.fill", .blue, "开关连接", "查看状态，随时开启或断开 Mac 代理")
                    capabilityRow("switch.2", .indigo, "切换模式", "规则 / 全局 / 直连三种出站模式")
                    capabilityRow("globe", .teal, "换节点与体检", "搜索切换节点、只读体检全部节点、切到最快")
                    capabilityRow("wand.and.stars", .purple, "一键自愈", "自动诊断并修复内核、接管、节点问题")
                }
            }
        }
    }

    private func capabilityRow(_ icon: String, _ color: Color, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: 11) {
            Image(systemName: icon).font(.system(size: 14, weight: .semibold)).foregroundStyle(color)
                .frame(width: 30, height: 30).background(color.opacity(0.13), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(.primary)
                Text(detail).font(.system(size: 12)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
    }

    private var securityCard: some View {
        VStack(spacing: 8) {
            SectionTitle(title: "安全边界")
            GlassCard(padding: 14) {
                VStack(alignment: .leading, spacing: 9) {
                    securityRow("lock.shield.fill", .green, "证书指纹固定（TLS Pinning）")
                    securityRow("key.fill", .blue, "32 字节配对令牌，仅保存在本机钥匙串")
                    securityRow("wifi.slash", .orange, "仅连接局域网私有地址，不经过云端")
                    Text("当前 iOS 端是 Mac 的远程控制伴侣，用于控制 Mac 上的 iMrocket；不包含设备级 VPN 隧道（Network Extension 需要 Apple Developer 签名与专用权限）。")
                        .font(.system(size: 11.5))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 2)
                }
            }
        }
    }

    private func securityRow(_ icon: String, _ color: Color, _ text: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: icon).font(.system(size: 12, weight: .semibold)).foregroundStyle(color)
            Text(text).font(.system(size: 12.5, weight: .medium)).foregroundStyle(.primary)
            Spacer(minLength: 0)
        }
    }

    private var aboutCard: some View {
        GlassCard(padding: 14) {
            HStack(spacing: 11) {
                Image(systemName: "paperplane.fill").font(.system(size: 18, weight: .bold)).foregroundStyle(.white)
                    .frame(width: 40, height: 40)
                    .background(LinearGradient(colors: [.blue, .indigo], startPoint: .topLeading, endPoint: .bottomTrailing), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    Text("iMrocket Link").font(.system(size: 15, weight: .bold))
                    Text("版本 \(version) · 与 iMrocket for Mac \(version) 配套").font(.system(size: 12)).foregroundStyle(.secondary)
                }
                Spacer()
            }
        }
    }
}