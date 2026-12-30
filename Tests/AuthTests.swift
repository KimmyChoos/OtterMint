import AuthenticationServices
import Foundation
import Testing
@testable import OtterMint

@MainActor
struct AuthTests {
    @Test func pkceAndAuthorizeURL() {
        let pkce = PKCE()
        #expect(!pkce.verifier.isEmpty)
        #expect(!pkce.challenge.isEmpty)
        #expect(pkce.challenge == PKCE.challenge(for: pkce.verifier))
        #expect(!pkce.verifier.contains("="))
        #expect(!pkce.challenge.contains("="))

        let client = OtterMintAuthConfig.OAuthClient(
            authorizeUrl: URL(string: "https://id.example.test/api/auth/oauth2/authorize")!,
            clientId: "ottermint-ios",
            redirectUri: URL(string: "ottermint://auth")!
        )
        let url = client.authorizeURL(pkce: pkce, state: "state-123")
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(items.first(where: { $0.name == "client_id" })?.value == "ottermint-ios")
        #expect(items.first(where: { $0.name == "redirect_uri" })?.value == "ottermint://auth")
        #expect(items.first(where: { $0.name == "code_challenge_method" })?.value == "S256")
        #expect(items.first(where: { $0.name == "code_challenge" })?.value == pkce.challenge)
        #expect(items.first(where: { $0.name == "state" })?.value == "state-123")
    }

    @Test func callbackValidationAndRefusalAllowlist() throws {
        let redirect = URL(string: "ottermint://auth")!
        let okURL = URL(string: "ottermint://auth?code=abc123&state=st-1")!
        #expect(try OtterMintAuthConfig.authorizationCode(in: okURL, expectedRedirect: redirect, expectedState: "st-1") == "abc123")

        let badStateURL = URL(string: "ottermint://auth?code=abc123&state=wrong")!
        #expect(throws: URLError.self) {
            try OtterMintAuthConfig.authorizationCode(in: badStateURL, expectedRedirect: redirect, expectedState: "st-1")
        }

        let deniedDomain = URL(string: "ottermint://auth?error=access_denied&state=st-1&error_description=This+domain+is+not+allowed+leaked@example.test")!
        #expect(throws: SignInError.self) {
            try OtterMintAuthConfig.authorizationCode(in: deniedDomain, expectedRedirect: redirect, expectedState: "st-1")
        }
        let message = OtterMintAuthConfig.refusalMessage(in: deniedDomain, expectedRedirect: redirect, expectedState: "st-1")
        #expect(message.contains("domain"))
        #expect(!message.contains("leaked@example.test"))

        let serverErr = URL(string: "ottermint://auth?error=server_error&state=st-1")!
        do {
            _ = try OtterMintAuthConfig.authorizationCode(in: serverErr, expectedRedirect: redirect, expectedState: "st-1")
            Issue.record("Expected invalidCallback")
        } catch SignInError.invalidCallback {
            // Expected
        }
    }

    @Test func sessionErrorHandling() {
        #expect(OtterMintAuthConfig.sessionErrorMessage(for: CancellationError()) == nil)
        #expect(OtterMintAuthConfig.sessionErrorMessage(for: ASWebAuthenticationSessionError(.canceledLogin)) == nil)
        let msg = OtterMintAuthConfig.sessionErrorMessage(for: ASWebAuthenticationSessionError(.presentationContextInvalid))
        #expect(msg != nil)
    }

    @Test func staleUnauthorizedCannotRevertSignIn() async {
        var meCalls = 0
        var releaseStale401: CheckedContinuation<(Int, Data), Never>?
        let client = MintClient(
            baseURL: URL(string: "http://127.0.0.1:9999")!,
            transport: { method, path, _ in
                if path == "/api/auth/native/config" {
                    let body = #"{"google":{"authorizeUrl":"http://127.0.0.1:9999/authorize","clientId":"ottermint-ios","redirectUri":"ottermint://auth"}}"#
                    return (200, Data(body.utf8))
                }
                if method == "POST" && path == "/api/auth/native/session" {
                    return (200, Data(#"{"userId":"u1","name":"Alex","email":"alex@example.test","owner":true}"#.utf8))
                }
                if path == "/api/auth/native/me" {
                    meCalls += 1
                    if meCalls == 1 {
                        return await withCheckedContinuation { cont in
                            releaseStale401 = cont
                        }
                    }
                    let me = #"{"userId":"u1","name":"Alex","email":"alex@example.test","owner":true,"googleLinked":true,"phones":[],"connectedApps":[]}"#
                    return (200, Data(me.utf8))
                }
                return (404, Data())
            }
        )
        let session = MintSession(client: client, phoneNameProvider: { "Test iPhone" })

        let staleTask = Task { await session.bootstrap() }
        await Task.yield()

        let err = await session.signInWithGoogle { url, _ in
            let state = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "state" })?.value ?? ""
            return URL(string: "ottermint://auth?code=ok-code&state=\(state)")
        }
        #expect(err == nil)
        #expect(session.screen == .ready)

        releaseStale401?.resume(returning: (401, Data(#"{"error":"Unauthorized"}"#.utf8)))
        await staleTask.value

        // Stale 401 must NEVER revert the completed sign-in back to .signIn.
        #expect(session.screen == .ready)
    }

    @Test func diagnosticsAreZeroPII() {
        var diag = AuthDiagnostics()
        let authorize = URL(string: "https://id.example.test/api/auth/oauth2/authorize?state=secret-state&code_challenge=secret-ch")!
        let callback = URL(string: "ottermint://auth?error=access_denied&state=secret-state&error_description=alex@example.test+revoked")!
        diag.record(
            stage: "auth.start",
            outcome: "started",
            detail: "authorize=\(AuthDiagnostics.redactedURL(authorize))"
        )
        diag.record(
            stage: "auth.callback",
            outcome: "received",
            detail: AuthDiagnostics.redactedCallback(
                callback,
                expectedRedirect: URL(string: "ottermint://auth")!,
                expectedState: "secret-state"
            )
        )
        let report = diag.formattedReport(app: "OtterMint", version: "0.1.0", osVersion: "26.0")
        #expect(report.contains("OtterMint sign-in diagnostics (redacted)"))
        for forbidden in ["secret-state", "secret-ch", "alex@example.test", "revoked"] {
            #expect(!report.contains(forbidden))
        }
    }

    @Test func faceIDLockBackgroundRelockAndReset() async {
        let suite = "com.justinchoo.OtterMint.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }

        let lock = FaceIDLock(defaults: defaults)
        #expect(!lock.isEnabled)
        #expect(!lock.isLocked)

        let base = Date(timeIntervalSince1970: 1_000_000)
        lock.didEnterBackground(at: base)
        lock.didBecomeActive(at: base.addingTimeInterval(30))
        #expect(!lock.isLocked)

        lock.reset()
        #expect(!lock.isEnabled)
        #expect(!lock.isLocked)
    }
}
