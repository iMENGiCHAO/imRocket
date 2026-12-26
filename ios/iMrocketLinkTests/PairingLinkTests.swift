import XCTest
@testable import iMrocketLink

final class PairingLinkTests: XCTestCase {
    func testNormalizeFingerprint() {
        let raw = "4a9f1c7b2d8e5530c164ab9d0e72f3186b4cd5912a7e0863b4e917fc5d32a840"
        XCTAssertEqual(PairingLink.normalizeFingerprint(raw), "4A:9F:1C:7B:2D:8E:55:30:C1:64:AB:9D:0E:72:F3:18:6B:4C:D5:91:2A:7E:08:63:B4:E9:17:FC:5D:32:A8:40")
        XCTAssertEqual(PairingLink.normalizeFingerprint("4A:9F"), nil)
        XCTAssertEqual(PairingLink.normalizeFingerprint(String(repeating: "Z", count: 64)), nil)
    }

    func testParseValidLink() {
        let fp = String(repeating: "ab:", count: 31) + "cd"
        let url = "imrocketlink://pair?host=192.168.1.20&port=47821&token=abcdefghijklmnop123456&fp=\(fp)"
        let cfg = PairingLink.parse(url)
        XCTAssertEqual(cfg?.host, "192.168.1.20")
        XCTAssertEqual(cfg?.port, 47821)
        XCTAssertEqual(cfg?.token, "abcdefghijklmnop123456")
        XCTAssertEqual(cfg?.fingerprint, String(repeating: "AB:", count: 31) + "CD")
    }

    func testParseRejectsInvalidLinks() {
        XCTAssertNil(PairingLink.parse(""))
        XCTAssertNil(PairingLink.parse("https://pair?host=1.2.3.4&port=47821&token=abcdefghijklmnop&fp=abcd"))
        XCTAssertNil(PairingLink.parse("imrocketlink://other?host=192.168.1.20&port=47821&token=abcdefghijklmnop123456&fp=\(String(repeating: "ab", count: 32))"))
        XCTAssertNil(PairingLink.parse("imrocketlink://pair?host=192.168.1.20&port=80&token=abcdefghijklmnop123456&fp=\(String(repeating: "ab", count: 32))"))
        XCTAssertNil(PairingLink.parse("imrocketlink://pair?host=192.168.1.20&port=47821&token=short&fp=\(String(repeating: "ab", count: 32))"))
        XCTAssertNil(PairingLink.parse("imrocketlink://pair?host=192.168.1.20&port=47821&token=abcdefghijklmnop123456&fp=xyz"))
    }

    func testBuildRoundTrip() {
        let cfg = LinkConfig(host: "10.0.0.8", port: 51234, token: "tok_ABC-1234567890xyz", fingerprint: String(repeating: "12:", count: 31) + "34")
        let link = PairingLink.build(cfg)
        XCTAssertTrue(link.hasPrefix("imrocketlink://pair?"))
        XCTAssertEqual(PairingLink.parse(link), cfg)
    }

    func testShortFingerprint() {
        let fp = String(repeating: "AB:", count: 31) + "CD"
        let short = PairingLink.shortFingerprint(fp)
        XCTAssertTrue(short.contains("…"))
        XCTAssertTrue(short.hasPrefix("AB:AB:"))
        XCTAssertTrue(short.hasSuffix("AB:CD"))
    }
}