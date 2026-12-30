import CryptoKit
import Foundation

nonisolated struct PKCE: Equatable, Sendable {
    let verifier: String
    let challenge: String

    init() {
        let bytes = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        verifier = Self.base64URL(bytes)
        challenge = Self.challenge(for: verifier)
    }

    init(verifier: String) {
        self.verifier = verifier
        self.challenge = Self.challenge(for: verifier)
    }

    static func challenge(for verifier: String) -> String {
        base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
    }

    private static func base64URL(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
