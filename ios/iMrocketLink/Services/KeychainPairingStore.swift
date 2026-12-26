import Foundation
import Security

protocol PairingStoring {
    func load() -> LinkConfig?
    func save(_ config: LinkConfig)
    func clear()
}

final class KeychainPairingStore: PairingStoring {
    private let service = "com.imengichao.imrocket.link"
    private let account = "pairing"

    private var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
    }

    func load() -> LinkConfig? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(LinkConfig.self, from: data)
    }

    func save(_ config: LinkConfig) {
        guard let data = try? JSONEncoder().encode(config) else { return }
        clear()
        var query = baseQuery
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(query as CFDictionary, nil)
    }

    func clear() {
        SecItemDelete(baseQuery as CFDictionary)
    }
}

final class MemoryPairingStore: PairingStoring {
    private(set) var config: LinkConfig?

    init(config: LinkConfig? = nil) {
        self.config = config
    }

    func load() -> LinkConfig? { config }

    func save(_ config: LinkConfig) { self.config = config }

    func clear() { config = nil }
}