import SwiftUI
import AVFoundation

struct PairingView: View {
    @EnvironmentObject var store: LinkStore
    var standalone: Bool = false
    @State private var pasted = ""
    @State private var cameraDenied = false

    var body: some View {
        ZStack {
            AppBackground()
            ScrollView {
                VStack(spacing: 18) {
                    if !standalone, store.paired {
                        HStack {
                            Spacer()
                            Button {
                                store.showPairing = false
                            } label: {
                                Image(systemName: "xmark").font(.system(size: 14, weight: .bold))
                                    .frame(width: 34, height: 34)
                                    .background(Color.primary.opacity(0.08), in: Circle())
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(.primary)
                            .accessibilityLabel("关闭")
                        }
                    }
                    VStack(spacing: 10) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 24, style: .continuous)
                                .fill(LinearGradient(colors: [.blue, .indigo, .purple], startPoint: .topLeading, endPoint: .bottomTrailing))
                                .frame(width: 82, height: 82)
                            Image(systemName: "paperplane.fill").font(.system(size: 36, weight: .bold)).foregroundStyle(.white).rotationEffect(.degrees(-8))
                        }
                        .shadow(color: Color.blue.opacity(0.35), radius: 18, x: 0, y: 9)
                        Text("配对 iMrocket Link").font(.system(size: 24, weight: .bold, design: .rounded))
                        Text("在 Mac 上打开 iMrocket → AI 智能体 → iPhone 伴侣，开启后扫描二维码。\n手机与 Mac 需要连接同一个 Wi‑Fi。")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.top, standalone ? 16 : 4)

                    if let error = store.errorMessage {
                        ErrorBanner(message: error)
                    }

                    GlassCard(padding: 12) {
                        VStack(spacing: 8) {
                            ZStack {
                                RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color.black.opacity(0.88))
                                if cameraDenied {
                                    VStack(spacing: 7) {
                                        Image(systemName: "camera.fill").font(.system(size: 24)).foregroundStyle(.white.opacity(0.7))
                                        Text("相机不可用，请在下方粘贴配对链接").font(.system(size: 12)).foregroundStyle(.white.opacity(0.75))
                                    }
                                } else {
                                    QRScannerView { code in
                                        _ = store.pair(raw: code)
                                    }
                                    .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                                }
                                scannerFrame
                            }
                            .frame(height: 250)
                            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                            Text("将 Mac 上的配对二维码放入框内")
                                .font(.system(size: 12, weight: .medium)).foregroundStyle(.secondary)
                        }
                    }

                    GlassCard(padding: 14) {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("或粘贴配对链接").font(.system(size: 13, weight: .bold)).foregroundStyle(.primary)
                            TextField("imrocketlink://pair?host=…", text: $pasted, axis: .vertical)
                                .font(.system(size: 12, design: .monospaced))
                                .lineLimit(2...4)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .padding(10)
                                .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                                .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.5))
                            Button {
                                _ = store.pair(raw: pasted)
                            } label: {
                                Label("使用配对链接", systemImage: "link")
                            }
                            .buttonStyle(PrimaryButtonStyle(tint: .blue))
                            .disabled(pasted.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        }
                    }

                    if standalone {
                        VStack(spacing: 8) {
                            stepRow("1", "Mac 上开启 iPhone 伴侣", "AI 智能体页 → iPhone 伴侣 → 打开开关")
                            stepRow("2", "扫描二维码或粘贴链接", "配对令牌与证书指纹会安全保存在本机钥匙串")
                            stepRow("3", "开始远程控制", "开关连接、切模式、换节点、体检与一键自愈")
                        }
                        .padding(.top, 2)
                    }
                }
                .padding(.horizontal, 18)
                .padding(.bottom, 30)
            }
        }
        .onAppear { checkCamera() }
    }

    private var scannerFrame: some View {
        GeometryReader { geo in
            let size = min(geo.size.width, geo.size.height) * 0.62
            let x = (geo.size.width - size) / 2
            let y = (geo.size.height - size) / 2
            ZStack {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .strokeBorder(Color.white.opacity(0.4), lineWidth: 1)
                    .frame(width: size, height: size)
                    .position(x: geo.size.width / 2, y: geo.size.height / 2)
                corner(x: x, y: y, dx: 1, dy: 1)
                corner(x: x + size, y: y, dx: -1, dy: 1)
                corner(x: x, y: y + size, dx: 1, dy: -1)
                corner(x: x + size, y: y + size, dx: -1, dy: -1)
            }
        }
        .allowsHitTesting(false)
    }

    private func corner(x: CGFloat, y: CGFloat, dx: CGFloat, dy: CGFloat) -> some View {
        Path { p in
            p.move(to: CGPoint(x: x + dx * 22, y: y))
            p.addLine(to: CGPoint(x: x, y: y))
            p.addLine(to: CGPoint(x: x, y: y + dy * 22))
        }
        .stroke(Color.white, style: StrokeStyle(lineWidth: 3, lineCap: .round, lineJoin: .round))
    }

    private func stepRow(_ index: String, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text(index).font(.system(size: 12, weight: .bold, design: .rounded)).foregroundStyle(.white)
                .frame(width: 24, height: 24).background(Color.blue, in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13, weight: .semibold)).foregroundStyle(.primary)
                Text(detail).font(.system(size: 11.5)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(10)
        .background(Color(.secondarySystemGroupedBackground).opacity(0.6), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
    }

    private func checkCamera() {
        #if targetEnvironment(simulator)
        cameraDenied = true
        #else
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .denied, .restricted:
            cameraDenied = true
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { granted in
                DispatchQueue.main.async { cameraDenied = !granted }
            }
        default:
            cameraDenied = false
        }
        #endif
    }
}

struct QRScannerView: UIViewControllerRepresentable {
    let onCode: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onCode: onCode) }

    func makeUIViewController(context: Context) -> ScannerViewController {
        let vc = ScannerViewController()
        vc.onCode = { code in
            context.coordinator.deliver(code)
        }
        return vc
    }

    func updateUIViewController(_ uiViewController: ScannerViewController, context: Context) {}

    final class Coordinator {
        let onCode: (String) -> Void
        private var handed = false
        init(onCode: @escaping (String) -> Void) { self.onCode = onCode }
        func deliver(_ code: String) {
            guard !handed else { return }
            handed = true
            onCode(code)
        }
    }
}

final class ScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onCode: ((String) -> Void)?
    private let session = AVCaptureSession()
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private let queue = DispatchQueue(label: "com.imengichao.imrocket.link.scanner")
    private var configured = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        configure()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        startRunning()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        stopRunning()
    }

    private func startRunning() {
        queue.async { [weak self] in
            guard let self, !self.session.isRunning else { return }
            self.session.startRunning()
        }
    }

    private func stopRunning() {
        queue.async { [weak self] in
            guard let self, self.session.isRunning else { return }
            self.session.stopRunning()
        }
    }

    private func configure() {
        guard !configured else { return }
        configured = true
        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device),
              session.canAddInput(input) else { return }
        session.beginConfiguration()
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        if session.canAddOutput(output) {
            session.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: .main)
            if output.availableMetadataObjectTypes.contains(.qr) {
                output.metadataObjectTypes = [.qr]
            }
        }
        session.commitConfiguration()
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        layer.frame = view.bounds
        view.layer.addSublayer(layer)
        previewLayer = layer
        startRunning()
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard let object = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              object.type == .qr,
              let value = object.stringValue, !value.isEmpty else { return }
        queue.async { [weak self] in
            guard let self, self.session.isRunning else { return }
            self.session.stopRunning()
        }
        onCode?(value)
    }
}