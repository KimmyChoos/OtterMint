import AuthenticationServices
import Foundation

nonisolated struct OtterMintAuthConfig: Codable, Equatable, Sendable {
    struct OAuthClient: Codable, Equatable, Sendable {
        let authorizeUrl: URL
        let clientId: String
        let redirectUri: URL

        func authorizeURL(pkce: PKCE, state: String) -> URL {
            var components = URLComponents(url: authorizeUrl, resolvingAgainstBaseURL: false)!
            components.queryItems = [
                URLQueryItem(name: "response_type", value: "code"),
                URLQueryItem(name: "client_id", value: clientId),
                URLQueryItem(name: "redirect_uri", value: redirectUri.absoluteString),
                URLQueryItem(name: "scope", value: "openid profile email"),
                URLQueryItem(name: "state", value: state),
                URLQueryItem(name: "code_challenge", value: pkce.challenge),
                URLQueryItem(name: "code_challenge_method", value: "S256"),
            ]
            return components.url!
        }
    }

    let google: OAuthClient?

    static func authorizationCode(
        in callbackURL: URL,
        expectedRedirect: URL,
        expectedState: String
    ) throws -> String {
        guard callbackURL.scheme == expectedRedirect.scheme,
              callbackURL.host() == expectedRedirect.host() else {
            throw URLError(.badServerResponse)
        }
        let items = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false)?.queryItems ?? []
        if let error = items.first(where: { $0.name == "error" })?.value {
            if error == "access_denied" { throw SignInError.denied }
            throw SignInError.invalidCallback
        }
        guard items.first(where: { $0.name == "state" })?.value == expectedState,
              let code = items.first(where: { $0.name == "code" })?.value,
              !code.isEmpty else {
            throw URLError(.badServerResponse)
        }
        return code
    }

    static func refusalMessage(
        in callbackURL: URL,
        expectedRedirect: URL,
        expectedState: String
    ) -> String {
        guard callbackURL.scheme == expectedRedirect.scheme,
              callbackURL.host() == expectedRedirect.host() else {
            return "Google sign-in didn’t finish. Try again."
        }
        let items = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false)?.queryItems ?? []
        guard items.first(where: { $0.name == "state" })?.value == expectedState else {
            return "Google sign-in didn’t finish. Try again."
        }
        let description = (items.first(where: { $0.name == "error_description" })?.value ?? "")
            .replacingOccurrences(of: "+", with: " ")
            .lowercased()
        if description.contains("google did not complete") {
            return "Google didn’t complete sign-in for this account. Try again or check which Google account is selected."
        }
        if description.contains("expired") || description.contains("could not be verified") {
            return "Google sign-in expired. Try again."
        }
        if description.contains("verified") {
            return "Your Google email address must be verified before signing in."
        }
        if description.contains("domain") {
            return "This Google account domain isn’t allowed for this household."
        }
        if description.contains("no longer has access") {
            return "This Google account no longer has access to this household."
        }
        return "This Google account isn’t on this household’s list."
    }

    static func sessionErrorMessage(for error: any Error) -> String? {
        if error is CancellationError { return nil }
        if let authError = error as? ASWebAuthenticationSessionError,
           authError.code == .canceledLogin {
            return nil
        }
        return "Google sign-in couldn’t finish on this iPhone. Try again."
    }
}

nonisolated enum SignInError: Error, Sendable {
    case denied
    case forbidden
    case invalidCallback
}

nonisolated struct NativeSessionResponse: Codable, Equatable, Sendable {
    let userId: String
    let name: String
    let email: String
    let owner: Bool
}

nonisolated struct DevicePhone: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let added: Date
    let lastSeen: Date?
    let current: Bool
}

nonisolated struct ConnectedApp: Codable, Equatable, Identifiable, Sendable {
    let clientId: String
    let name: String
    let enabled: Bool
    let scopes: [String]

    var id: String { clientId }
}

nonisolated struct OtterMintMe: Codable, Equatable, Sendable {
    let userId: String
    let name: String
    let email: String
    let owner: Bool
    let googleLinked: Bool
    let phones: [DevicePhone]
    let connectedApps: [ConnectedApp]
}
