import Foundation
import Security

/// Generates and stores this phone's random 64-hex Keychain DeviceKey.
/// Raw keys never leave the device Keychain; the backend stores SHA-256 hashes only.
enum DeviceKey {
    private static let service = "com.justinchoo.OtterMint"
    private static let account = "device-signin-key"

    private static var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    static func get() throws -> String {
        #if DEBUG
        if UITestLaunch.freshSession && !ephemeralResetDone {
            ephemeralResetDone = true
            reset()
        }
        #endif
        var search = baseQuery
        search[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &item)
        let bytes: Data
        if status == errSecSuccess, let saved = item as? Data, saved.count == 32 {
            bytes = saved
        } else {
            guard status == errSecItemNotFound else {
                throw URLError(.userAuthenticationRequired)
            }
            var random = [UInt8](repeating: 0, count: 32)
            guard SecRandomCopyBytes(kSecRandomDefault, 32, &random) == errSecSuccess else {
                throw URLError(.unknown)
            }
            bytes = Data(random)
            var add = baseQuery
            add[kSecValueData as String] = bytes
            add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            guard SecItemAdd(add as CFDictionary, nil) == errSecSuccess else {
                throw URLError(.userAuthenticationRequired)
            }
        }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    static func reset() {
        SecItemDelete(baseQuery as CFDictionary)
    }

    #if DEBUG
    private static var ephemeralResetDone = false
    #endif
}
