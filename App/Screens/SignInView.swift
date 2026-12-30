import AuthenticationServices
import SwiftUI

struct SignInView: View {
    let session: MintSession
    let onRetry: () -> Void
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @State private var copiedDiagnostics = false

    private var preferredBrowserSession: WebAuthenticationSession.BrowserSession {
        UITestLaunch.useEphemeralAuth ? .ephemeral : .shared
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MintSpace.xl) {
                HStack(spacing: MintSpace.md) {
                    OtterMintMark(size: 40)
                    Text("ottermint")
                        .font(.system(.title, design: .serif, weight: .regular))
                        .foregroundStyle(Color(.textPrimary))
                }

                switch session.screen {
                case .loading, .ready:
                    VStack(alignment: .leading, spacing: MintSpace.md) {
                        ProgressView()
                            .tint(.accentColor)
                        Text("Checking your Otter ID session…")
                            .font(.subheadline)
                            .foregroundStyle(Color(.textSecondary))
                    }
                    .padding(.top, MintSpace.xl)

                case .signIn:
                    VStack(alignment: .leading, spacing: MintSpace.md) {
                        Text("Household finances, quietly private.")
                            .font(.system(.largeTitle, design: .serif, weight: .regular))
                            .foregroundStyle(Color(.textPrimary))
                        Text("Sign in once with Google through Otter ID. Your session carries across every Otter app on this iPhone.")
                            .font(.body)
                            .foregroundStyle(Color(.textSecondary))
                    }

                    if let error = session.authError {
                        VStack(alignment: .leading, spacing: MintSpace.sm) {
                            Label(error, systemImage: "exclamationmark.triangle.fill")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(Color(.negative))
                                .accessibilityIdentifier("sign-in-error")

                            Button {
                                UIPasteboard.general.string = session.diagnosticsReport()
                                copiedDiagnostics = true
                            } label: {
                                Label(
                                    copiedDiagnostics ? "Diagnostics copied" : "Copy sign-in diagnostics",
                                    systemImage: copiedDiagnostics ? "checkmark" : "doc.on.doc"
                                )
                                .font(.footnote.weight(.medium))
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(Color(.textSecondary))
                            .frame(minHeight: 44, alignment: .leading)
                            .accessibilityIdentifier("copy-sign-in-diagnostics")
                        }
                        .mintCard(padding: MintSpace.md)
                    }

                    Button {
                        startSignIn()
                    } label: {
                        Text(session.signingIn ? "Signing in…" : "Continue with Google")
                            .font(.headline)
                            .foregroundStyle(Color(.textOnAccent))
                            .frame(maxWidth: .infinity, minHeight: 50)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(session.signingIn)
                    .accessibilityIdentifier("continue-with-google")

                    MintPrivacyMark(message: "Only verified accounts on this household’s Otter ID list can sign in.")

                case .failed:
                    VStack(alignment: .leading, spacing: MintSpace.md) {
                        Text("Can’t reach OtterMint")
                            .font(.system(.largeTitle, design: .serif, weight: .regular))
                            .foregroundStyle(Color(.textPrimary))
                        Text(session.connectionError ?? "Connect to your home network or Tailscale, allow Local Network access in Settings, and try again.")
                            .font(.body)
                            .foregroundStyle(Color(.textSecondary))
                        Button(action: onRetry) {
                            Text("Try again")
                                .foregroundStyle(Color(.textOnAccent))
                        }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.large)
                        .accessibilityIdentifier("retry-connection")
                    }
                }
            }
            .padding(MintSpace.xl)
            .frame(maxWidth: 480, alignment: .leading)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .mintScreenBackground()
    }

    private func startSignIn() {
        guard !session.signingIn else { return }
        copiedDiagnostics = false
        Task {
            _ = await session.signInWithGoogle { url, scheme in
                try await webAuthenticationSession.authenticate(
                    using: url,
                    callback: .customScheme(scheme),
                    preferredBrowserSession: preferredBrowserSession,
                    additionalHeaderFields: [:]
                )
            }
        }
    }
}
