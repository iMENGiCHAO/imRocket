import SwiftUI

@main
struct iMrocketLinkApp: App {
    @StateObject private var store = LinkStore()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .onOpenURL { url in
                    store.handleIncoming(url)
                }
                .preferredColorScheme(nil)
        }
    }
}

struct RootView: View {
    @EnvironmentObject var store: LinkStore

    private var pairingSheet: Binding<Bool> {
        Binding(
            get: { store.paired && store.showPairing },
            set: { store.showPairing = $0 }
        )
    }

    var body: some View {
        Group {
            if store.paired {
                ContentView()
            } else {
                PairingView(standalone: true)
            }
        }
        .tint(XAccent)
        .sheet(isPresented: pairingSheet) {
            PairingView(standalone: false)
                .environmentObject(store)
        }
        .task {
            await store.start()
        }
    }
}

struct ContentView: View {
    @EnvironmentObject var store: LinkStore

    var body: some View {
        TabView(selection: $store.selectedTab) {
            StatusView()
                .tabItem { Label("状态", systemImage: store.selectedTab == 0 ? "bolt.horizontal.circle.fill" : "bolt.horizontal.circle") }
                .tag(0)
            NodesView()
                .tabItem { Label("节点", systemImage: store.selectedTab == 1 ? "paperplane.fill" : "paperplane") }
                .tag(1)
            SettingsView()
                .tabItem { Label("设置", systemImage: store.selectedTab == 2 ? "gearshape.fill" : "gearshape") }
                .tag(2)
        }
        .tint(XAccent)
        .minimizingTabBarOnScroll()
        .onChange(of: store.selectedTab) { _ in
            // Instagram / X 切换底栏时的轻触感反馈（所有 iOS 版本可用）
            UISelectionFeedbackGenerator().selectionChanged()
        }
    }
}
