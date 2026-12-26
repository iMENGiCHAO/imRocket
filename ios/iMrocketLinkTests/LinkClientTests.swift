import XCTest
@testable import iMrocketLink

final class LinkModelsTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    func testDecodeStatus() throws {
        let json = """
        {"ok":true,"app":"iMrocket","version":"1.4.1","coreRunning":true,"corePid":38675,"coreVersion":"v1.19.35","mode":"rule","node":"日本 03 · 东京","groupNow":"AUTO","nodePath":["PROXY","AUTO","日本 03 · 东京"],"kernel":"mihomo","sysProxyOn":true,"sysProxyActive":true,"tunEnabled":false,"tunActive":false,"exitIp":"203.0.113.8","exitProbing":false,"timestamp":1766400000000}
        """
        let st = try decode(LinkStatus.self, json)
        XCTAssertEqual(st.version, "1.4.1")
        XCTAssertTrue(st.coreRunning)
        XCTAssertEqual(st.displayNode, "日本 03 · 东京")
        XCTAssertTrue(st.trafficCaptured)
        XCTAssertEqual(st.nodePath, ["PROXY", "AUTO", "日本 03 · 东京"])
    }

    func testStatusFallbacks() throws {
        let direct = try decode(LinkStatus.self, #"{"ok":true,"mode":"direct","coreRunning":false,"sysProxyOn":false,"sysProxyActive":false,"tunEnabled":false}"#)
        XCTAssertFalse(direct.trafficCaptured)
        XCTAssertEqual(direct.displayNode, "直连模式")
        let tun = try decode(LinkStatus.self, #"{"ok":true,"mode":"rule","coreRunning":true,"sysProxyOn":false,"tunEnabled":true,"tunActive":true}"#)
        XCTAssertTrue(tun.trafficCaptured)
        XCTAssertEqual(tun.displayNode, "未选择节点")
    }

    func testDecodeNodesHealthGuardAutoHeal() throws {
        let nodes = try decode(NodesResponse.self, #"{"ok":true,"nodes":["日本 03 · 东京","新加坡 02 · 新加坡"]}"#)
        XCTAssertEqual(nodes.nodes.count, 2)

        let health = try decode(HealthReport.self, #"{"ok":true,"tested":2,"alive":1,"dead":1,"current":"日本 03 · 东京","currentDelay":88,"fastest":{"name":"新加坡 02 · 新加坡","delay":42},"top":[{"name":"新加坡 02 · 新加坡","delay":42}],"timestamp":1766400000000}"#)
        XCTAssertEqual(health.fastest?.name, "新加坡 02 · 新加坡")
        XCTAssertEqual(health.top.first?.delay, 42)

        let guardStats = try decode(GuardStats.self, #"{"running":true,"ticks":128,"coreRestarts":1,"nodeSwitches":3,"proxyRestores":0,"lastAction":"node_switch","lastCheckAt":1766400000000}"#)
        XCTAssertTrue(guardStats.running == true)
        XCTAssertEqual(guardActionLabel(guardStats.lastAction), "已自动切换节点")

        let heal = try decode(AutoHealResult.self, #"{"repaired":true,"summary":"已自动切换到最低延迟节点","steps":[{"action":"pick_fastest","ok":true,"detail":"切到 新加坡 02 · 新加坡（42ms）"}],"remaining":[],"actions":["pick_fastest"]}"#)
        XCTAssertTrue(heal.repaired)
        XCTAssertEqual(heal.steps.first?.title, "切换最快节点")
        XCTAssertEqual(heal.steps.first?.id, "pick_fastest|切到 新加坡 02 · 新加坡（42ms）|true")
    }

    func testDecodeAPIError() throws {
        let err = try decode(APIErrorBody.self, #"{"ok":false,"error":"未找到指定节点"}"#)
        XCTAssertEqual(err.error, "未找到指定节点")
    }

    func testRequestBuilder() {
        let cfg = LinkConfig(host: "192.168.1.20", port: 47821, token: "abcdefghijklmnop123456", fingerprint: String(repeating: "AB:", count: 31) + "CD")
        let req = LinkRequestBuilder.makeRequest(config: cfg, method: "GET", path: "status", form: [:], timeout: 10)
        XCTAssertEqual(req?.url?.absoluteString, "https://192.168.1.20:47821/api/status")
        XCTAssertEqual(req?.httpMethod, "GET")
        XCTAssertEqual(req?.value(forHTTPHeaderField: "Authorization"), "Bearer abcdefghijklmnop123456")

        let nodes = LinkRequestBuilder.makeRequest(config: cfg, method: "POST", path: "node", form: ["name": "日本 03 · 东京"], timeout: 15)
        XCTAssertEqual(nodes?.url?.absoluteString, "https://192.168.1.20:47821/api/node")
        XCTAssertEqual(nodes?.httpMethod, "POST")
        XCTAssertEqual(nodes?.value(forHTTPHeaderField: "Content-Type"), "application/x-www-form-urlencoded; charset=utf-8")
        let body = String(data: nodes?.httpBody ?? Data(), encoding: .utf8) ?? ""
        XCTAssertTrue(body.hasPrefix("name=%"))
        XCTAssertTrue(body.contains("%E6%97%A5%E6%9C%AC"))
        XCTAssertFalse(body.contains(" "))

        let health = LinkRequestBuilder.makeRequest(config: cfg, method: "GET", path: "health", form: ["limit": "10"], timeout: 80)
        XCTAssertEqual(health?.url?.absoluteString, "https://192.168.1.20:47821/api/health?limit=10")
        XCTAssertNil(LinkRequestBuilder.makeRequest(config: cfg, method: "GET", path: "status", form: [:], timeout: 10)?.url?.query)
    }

    func testTimeoutPolicy() {
        XCTAssertEqual(LinkRequestBuilder.timeout(for: "/api/status"), 10)
        XCTAssertEqual(LinkRequestBuilder.timeout(for: "/api/connect"), 35)
        XCTAssertEqual(LinkRequestBuilder.timeout(for: "/api/disconnect"), 25)
        XCTAssertEqual(LinkRequestBuilder.timeout(for: "/api/node_health"), 80)
        XCTAssertEqual(LinkRequestBuilder.timeout(for: "/api/pick_fastest"), 80)
        XCTAssertEqual(LinkRequestBuilder.timeout(for: "/api/autoheal"), 135)
    }
}

final class LinkStoreTests: XCTestCase {
    @MainActor
    func testDemoStoreFullFlow() async {
        let store = LinkStore(pairingStore: MemoryPairingStore(), demo: true)
        XCTAssertTrue(store.paired)
        await store.start()
        XCTAssertEqual(store.status?.version, "1.4.1")
        XCTAssertTrue(store.status?.coreRunning == true)
        XCTAssertEqual(store.nodes.count, 14)
        XCTAssertEqual(store.guardStats?.running, true)

        await store.selectNode("新加坡 02 · 新加坡")
        XCTAssertEqual(store.status?.node, "新加坡 02 · 新加坡")

        await store.setMode(.direct)
        XCTAssertEqual(store.status?.mode, "direct")
        await store.setMode(.rule)
        XCTAssertEqual(store.status?.mode, "rule")

        await store.scanHealth()
        XCTAssertEqual(store.health?.alive, 12)
        XCTAssertEqual(store.health?.dead, 2)

        await store.pickFastest()
        XCTAssertEqual(store.status?.node, "新加坡 02 · 新加坡")

        await store.selectNode("日本 01 · 大阪")
        XCTAssertEqual(store.status?.node, "日本 01 · 大阪")
        await store.runAutoHeal()
        XCTAssertEqual(store.autoHeal?.repaired, true)
        XCTAssertFalse(store.autoHeal?.steps.isEmpty ?? true)
        store.dismissAutoHeal()
        XCTAssertNil(store.autoHeal)

        await store.disconnect()
        XCTAssertEqual(store.status?.coreRunning, false)
        await store.connect()
        XCTAssertEqual(store.status?.mode, "rule")
        XCTAssertTrue(store.status?.coreRunning == true)
        store.stop()
    }

    @MainActor
    func testPairingPersistence() {
        let memory = MemoryPairingStore()
        let store = LinkStore(pairingStore: memory, demo: false, serviceFactory: { _ in DemoLinkService() })
        XCTAssertFalse(store.paired)
        let fp = String(repeating: "ab:", count: 31) + "cd"
        let raw = "imrocketlink://pair?host=192.168.1.20&port=47821&token=abcdefghijklmnop123456&fp=\(fp)"
        XCTAssertTrue(store.pair(raw: raw))
        XCTAssertTrue(store.paired)
        XCTAssertEqual(memory.load()?.host, "192.168.1.20")
        XCTAssertEqual(memory.load()?.fingerprint, String(repeating: "AB:", count: 31) + "CD")
        XCTAssertTrue(store.pairingLink.hasPrefix("imrocketlink://pair?"))
        XCTAssertFalse(store.pair(raw: "not-a-link"))
        XCTAssertNotNil(store.errorMessage)
        store.unpair()
        XCTAssertFalse(store.paired)
        XCTAssertNil(memory.load())
    }

    func testLaunchOptionsDemoFlags() {
        XCTAssertTrue(LaunchOptions(argv: ["app", "--demo"]).isDemo)
        XCTAssertTrue(LaunchOptions(argv: ["app", "--demo", "--demo-tab", "nodes"]).skipPairingSheet)
        XCTAssertFalse(LaunchOptions(argv: ["app"]).isDemo)
        XCTAssertEqual(LaunchOptions(argv: ["app", "--demo", "--demo-tab", "settings"]).initialTab, 2)
        XCTAssertEqual(LaunchOptions(argv: ["app", "--demo", "--demo-tab", "nodes"]).initialTab, 1)
    }
}