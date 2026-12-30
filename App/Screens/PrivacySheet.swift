import SwiftUI

struct PrivacySheet: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MintSpace.lg) {
                Text("Privacy Policy")
                    .font(.system(.title, design: .serif, weight: .regular))
                Text("OtterMint is built for private household finance with zero tracking, ads, or third-party data sharing.")
                    .foregroundStyle(Color(.textSecondary))

                section("Identity & device security", "Sign-in uses Google through Otter ID OAuth 2.1 + PKCE with a shared system browser session. Each phone keeps a random 64-hex Keychain device key; only its SHA-256 hash is stored on the server. Optional Face ID lock runs natively on-device via LocalAuthentication.")
                section("Financial data & Plaid", "Institutions connect through Plaid Hosted Link inside a secure authentication session. Plaid access tokens are encrypted at rest with AES-256-GCM, and PostgreSQL enforces forced row-level security scoped to your user ID.")
                section("Revocation & deletion", "Sign out individual phones, toggle Otter MCP access, revoke share links, or permanently delete your account from Account & Face ID. Diagnostics are strictly redacted and never include emails, tokens, codes, or device keys.")
            }
            .padding(MintSpace.lg)
        }
        .navigationTitle("Privacy")
        .navigationBarTitleDisplayMode(.inline)
        .mintScreenBackground()
    }

    private func section(_ title: String, _ body: String) -> some View {
        VStack(alignment: .leading, spacing: MintSpace.xs) {
            Text(title)
                .font(.headline)
                .foregroundStyle(Color(.textPrimary))
            Text(body)
                .font(.subheadline)
                .foregroundStyle(Color(.textSecondary))
        }
        .mintCard(padding: MintSpace.md)
    }
}
