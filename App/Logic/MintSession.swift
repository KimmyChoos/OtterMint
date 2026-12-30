import Foundation
import Observation
import UIKit

@MainActor @Observable
final class MintSession {
    enum Screen: Equatable {
        case loading
        case signIn
        case ready
        case failed
    }

    var screen: Screen = .loading
    private(set) var signingIn = false
    private var authGeneration = 0
    var authError: String?
    var connectionError: String?
    var authConfig: OtterMintAuthConfig?
    var me: OtterMintMe?
    var pendingInviteToken: String?
    private(set) var diagnostics = AuthDiagnostics()

    let client: MintClient
    private let phoneNameProvider: @MainActor () -> String

    init(
        client: MintClient = MintClient(),
        phoneNameProvider: @MainActor @escaping () -> String = { UIDevice.current.name }
    ) {
        self.client = client
        self.phoneNameProvider = phoneNameProvider
    }

    func diagnosticsReport() -> String {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
        return diagnostics.formattedReport(
            app: "OtterMint",
            version: version,
            osVersion: UIDevice.current.systemVersion
        )
    }

    func loadAuthConfig() async {
        do {
            let parsed = try await client.fetchAuthConfig()
            authConfig = parsed
            diagnostics.record(stage: "auth.config", outcome: "ok", detail: "google=\(parsed.google != nil)")
        } catch {
            diagnostics.record(stage: "auth.config", outcome: "error", detail: AuthDiagnostics.redactedError(error))
        }
    }

    func bootstrap(force: Bool = false) async {
        if !force && signingIn { return }
        let generation = authGeneration
        do {
            let loaded = try await client.fetchMe()
            if !force && (signingIn || generation != authGeneration) { return }
            me = loaded
            authError = nil
            connectionError = nil
            screen = .ready
        } catch MintAPIError.unauthorized {
            if !force && (signingIn || generation != authGeneration) { return }
            me = nil
            await loadAuthConfig()
            if !force && (signingIn || generation != authGeneration) { return }
            screen = .signIn
        } catch MintAPIError.serviceUnavailable {
            if !force && (signingIn || generation != authGeneration) { return }
            connectionError = "Otter ID is temporarily unreachable. Try again shortly."
            screen = .failed
        } catch {
            if !force && (signingIn || generation != authGeneration) { return }
            connectionError = "Couldn’t reach OtterMint. Check home Wi-Fi or Tailscale."
            screen = .failed
        }
    }

    func signInWithGoogle(
        using authenticate: (URL, String) async throws -> URL?
    ) async -> String? {
        guard !signingIn else { return authError }
        signingIn = true
        authError = nil
        authGeneration += 1
        defer { signingIn = false }

        func fail(_ message: String) -> String {
            authError = message
            return message
        }

        if authConfig == nil { await loadAuthConfig() }
        guard let google = authConfig?.google, let scheme = google.redirectUri.scheme else {
            diagnostics.record(stage: "auth.start", outcome: "error", detail: "reason=missing_auth_config")
            return fail("Google sign-in isn’t ready on OtterMint yet.")
        }

        let pkce = PKCE()
        let state = UUID().uuidString
        let url = google.authorizeURL(pkce: pkce, state: state)
        diagnostics.record(
            stage: "auth.start",
            outcome: "started",
            detail: "authorize=\(AuthDiagnostics.redactedURL(url)) redirectScheme=\(scheme)"
        )

        let callback: URL?
        do {
            callback = try await authenticate(url, scheme)
        } catch {
            let errDetail = AuthDiagnostics.redactedError(error)
            if let message = OtterMintAuthConfig.sessionErrorMessage(for: error) {
                diagnostics.record(stage: "auth.session_error", outcome: "error", detail: errDetail)
                return fail(message)
            }
            diagnostics.record(stage: "auth.session_cancel", outcome: "cancelled", detail: errDetail)
            return nil
        }

        guard let callback else {
            diagnostics.record(stage: "auth.session_nil", outcome: "cancelled")
            return nil
        }

        diagnostics.record(
            stage: "auth.callback",
            outcome: "received",
            detail: AuthDiagnostics.redactedCallback(
                callback,
                expectedRedirect: google.redirectUri,
                expectedState: state
            )
        )

        do {
            let code = try OtterMintAuthConfig.authorizationCode(
                in: callback,
                expectedRedirect: google.redirectUri,
                expectedState: state
            )
            let (status, _) = try await client.createNativeSession(
                oauthCode: code,
                codeVerifier: pkce.verifier,
                phone: phoneNameProvider()
            )
            guard status == 200 else {
                diagnostics.record(stage: "auth.exchange", outcome: "denied", detail: "httpStatus=\(status)")
                if status == 409 {
                    return fail("An account with this email already exists and isn’t linked to Google.")
                }
                if status == 403 {
                    return fail("This Google account isn’t on this household’s list.")
                }
                if status == 503 {
                    return fail("Otter ID is temporarily unreachable. Try again.")
                }
                return fail("Google sign-in didn’t finish. Try again.")
            }
            diagnostics.record(stage: "auth.exchange", outcome: "ok", detail: "httpStatus=200")
            authError = nil
            await bootstrap(force: true)
            diagnostics.record(stage: "auth.post_session", outcome: screen == .ready ? "ok" : "error", detail: "screen=\(screen)")
            if screen != .ready {
                return fail("Google sign-in didn’t finish. Try again.")
            }
            return nil
        } catch SignInError.denied {
            diagnostics.record(stage: "auth.exchange", outcome: "denied", detail: "reason=access_denied")
            return fail(
                OtterMintAuthConfig.refusalMessage(
                    in: callback,
                    expectedRedirect: google.redirectUri,
                    expectedState: state
                )
            )
        } catch SignInError.forbidden {
            diagnostics.record(stage: "auth.exchange", outcome: "denied", detail: "reason=forbidden")
            return fail("This Google account isn’t on this household’s list.")
        } catch SignInError.invalidCallback {
            diagnostics.record(stage: "auth.exchange", outcome: "error", detail: "reason=invalid_callback")
            return fail("Google sign-in didn’t finish. Try again.")
        } catch let urlError as URLError where urlError.code == .badServerResponse {
            diagnostics.record(stage: "auth.exchange", outcome: "error", detail: AuthDiagnostics.redactedError(urlError))
            return fail("Google sign-in didn’t finish. Try again.")
        } catch {
            diagnostics.record(stage: "auth.exchange", outcome: "error", detail: AuthDiagnostics.redactedError(error))
            return fail("Couldn’t reach OtterMint. Check home Wi-Fi or Tailscale.")
        }
    }

    func refreshMe() async {
        do {
            me = try await client.fetchMe()
        } catch MintAPIError.unauthorized {
            await loadAuthConfig()
            me = nil
            screen = .signIn
        } catch {
            // Keep existing profile on transient errors
        }
    }

    func updateDisplayName(_ name: String) async -> Bool {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        do {
            try await client.updateDisplayName(trimmed)
            await refreshMe()
            return true
        } catch {
            return false
        }
    }

    func toggleConnectedApp(clientId: String, enabled: Bool) async -> Bool {
        do {
            try await client.setConnectedAppGrant(clientId: clientId, enabled: enabled)
            await refreshMe()
            return true
        } catch {
            return false
        }
    }

    func signOut(phone: DevicePhone) async -> Bool {
        do {
            try await client.signOutDevice(id: phone.id, isSelf: false)
            await refreshMe()
            return true
        } catch {
            return false
        }
    }

    func signOutCurrentPhone(faceID: FaceIDLock) async {
        if let current = me?.phones.first(where: \.current) {
            try? await client.signOutDevice(id: current.id, isSelf: true)
        }
        DeviceKey.reset()
        faceID.reset()
        authGeneration += 1
        authError = nil
        connectionError = nil
        me = nil
        pendingInviteToken = nil
        await loadAuthConfig()
        screen = .signIn
    }

    func deleteAccount(faceID: FaceIDLock) async -> Bool {
        do {
            try await client.deleteAccount()
            DeviceKey.reset()
            faceID.reset()
            authGeneration += 1
            me = nil
            authError = nil
            await loadAuthConfig()
            screen = .signIn
            return true
        } catch {
            return false
        }
    }

    func handleIncomingURL(_ url: URL) {
        guard url.scheme == "ottermint" else { return }
        if url.host() == "invite" {
            let token = url.pathComponents.dropFirst().first ?? ""
            if !token.isEmpty {
                pendingInviteToken = token
            }
        }
    }
}
