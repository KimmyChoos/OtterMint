import Link from "next/link";

export default function DeprecatedWebHome() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--bg-primary)] px-6 py-12">
      <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--bg-secondary)] p-8">
        <p className="font-serif text-3xl leading-none text-[var(--text-primary)]">
          ottermint
        </p>
        <h1 className="mt-5 text-lg font-semibold text-[var(--text-primary)]">
          OtterMint is now a native iOS app
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-[var(--text-secondary)]">
          The web and PWA dashboard has been retired. Use OtterMint for iPhone
          with Google sign-in via Otter ID and native Face ID App Lock to view
          accounts, transactions, investments, cashflow, and FIRE plans.
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <a
            href="ottermint://"
            className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--accent-mint)] px-5 text-sm font-semibold text-[var(--bg-primary)] transition-opacity hover:opacity-90"
          >
            Open OtterMint on iPhone
          </a>
          <Link
            href="/privacy"
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[var(--border)] px-4 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            Privacy Policy
          </Link>
        </div>
        <p className="mt-6 border-t border-[var(--border-subtle)] pt-4 text-xs text-[var(--text-muted)]">
          Read-only external share links (<code>/shared/…</code>), household
          invite links (<code>/invite/…</code>), health checks, Plaid webhooks,
          and Otter MCP delegation remain active on this service.
        </p>
      </div>
    </main>
  );
}
