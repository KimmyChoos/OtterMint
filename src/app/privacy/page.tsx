import Link from "next/link";

export const metadata = {
  title: "Privacy Policy - OtterMint",
};

export default function PrivacyPolicyPage() {
  return (
    <div className="min-h-screen bg-[var(--bg-primary)] px-4 py-12">
      <div className="mx-auto max-w-2xl">
        <Link
          href="/"
          className="mb-8 inline-block text-sm text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
        >
          &larr; Back to OtterMint
        </Link>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-secondary)] p-6 sm:p-8">
          <h1 className="font-serif text-2xl text-[var(--text-primary)]">
            Privacy Policy
          </h1>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Last updated: December 29, 2026
          </p>

          <div className="mt-6 space-y-6 text-sm leading-relaxed text-[var(--text-secondary)]">
            <section>
              <h2 className="mb-2 font-semibold text-[var(--text-primary)]">
                1. What We Collect
              </h2>
              <p>
                OtterMint collects only the data needed to run your household
                personal finance app on iPhone:
              </p>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                <li>
                  <strong>Identity:</strong> Household email address, display
                  name, and immutable Otter ID subject identifier returned by
                  Google sign-in through Otter ID.
                </li>
                <li>
                  <strong>Device sessions:</strong> Device display name and a
                  SHA-256 hash of each phone&apos;s rotating Keychain device key.
                  Raw device keys never leave your iPhone Keychain.
                </li>
                <li>
                  <strong>Financial account data:</strong> Account names, types,
                  balances, and last-four digits (mask) retrieved via Plaid.
                </li>
                <li>
                  <strong>Transactions &amp; investments:</strong> Amounts,
                  dates, merchant names, categories, holdings, prices, and
                  investment transactions retrieved via Plaid.
                </li>
                <li>
                  <strong>Manual accounts, FIRE plans &amp; snapshots:</strong>{" "}
                  Accounts and planning assumptions you enter, plus daily
                  aggregated snapshots.
                </li>
              </ul>
            </section>

            <section>
              <h2 className="mb-2 font-semibold text-[var(--text-primary)]">
                2. How We Store &amp; Protect Your Data
              </h2>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  Authentication uses Otter ID OAuth 2.1 + PKCE with a shared
                  system browser session and optional native Face ID / passcode
                  App Lock powered by Apple&apos;s LocalAuthentication framework.
                </li>
                <li>
                  Plaid access tokens are encrypted at rest using AES-256-GCM.
                </li>
                <li>
                  All PostgreSQL tables enforce row-level security scoped to
                  your user ID and verified household group membership.
                </li>
                <li>
                  Sign-in diagnostics are strictly redacted and never include
                  emails, tokens, authorization codes, or device keys.
                </li>
              </ul>
            </section>

            <section>
              <h2 className="mb-2 font-semibold text-[var(--text-primary)]">
                3. Third-Party Services &amp; Sharing
              </h2>
              <p>
                We do not sell, rent, or track your data. OtterMint connects to
                your financial institutions through <strong>Plaid</strong>{" "}
                (using Plaid Hosted Link inside a secure iOS authentication
                session). Read-only share links (<code>/shared/…</code>),
                household groups, and Otter MCP read access are strictly
                controlled by you and revocable at any time.
              </p>
            </section>

            <section>
              <h2 className="mb-2 font-semibold text-[var(--text-primary)]">
                4. Your Rights &amp; Deletion
              </h2>
              <p>
                You can sign out individual phones, revoke household memberships
                or share links, disconnect institutions, or permanently delete
                your account inside the OtterMint iOS app under{" "}
                <strong>Account &amp; Face ID</strong>. Account deletion
                attempts to revoke all Plaid tokens and cascades deletion across
                all stored data and device sessions.
              </p>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
