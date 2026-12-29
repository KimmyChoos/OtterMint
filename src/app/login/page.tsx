"use client";

import { Suspense, useEffect, useState, FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { runPlatformPasskeyAuthentication } from "@/lib/auth/webauthn-client";

const ERROR_MESSAGES: Record<string, string> = {
  not_authorized:
    "This Google account is not on this household's list.",
  domain_not_allowed:
    "This Google account domain is not allowed for this household.",
  email_unverified:
    "Your Google email address must be verified before signing in.",
  google_refused:
    "Google did not complete sign-in for this account. Please try again or check which Google account is selected.",
  account_conflict:
    "This email is already connected to a different sign-in method.",
  otter_id_expired:
    "That sign-in attempt expired. Please try again.",
  otter_id_cancelled:
    "Sign-in was cancelled before finishing.",
  otter_id_failed:
    "Could not complete sign-in. Please try again.",
};

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}

function safeRedirectPath(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/";
  return raw;
}

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirect = safeRedirectPath(searchParams.get("redirect"));
  const linkMode = searchParams.get("link") === "otter-id";
  const linkEmail = searchParams.get("email") || "";
  const urlError = searchParams.get("error");
  const ssoNone = searchParams.get("sso") === "none";
  const loggedOut = searchParams.get("logged_out") === "1";

  const [otterIdEnabled, setOtterIdEnabled] = useState(false);
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [linkPassword, setLinkPassword] = useState("");
  const [linkMfaCode, setLinkMfaCode] = useState("");
  const [linkNeedsMfa, setLinkNeedsMfa] = useState(false);
  const [error, setError] = useState(
    urlError ? ERROR_MESSAGES[urlError] || "Failed to sign in" : ""
  );
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/auth/otter-id/config", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : { enabled: false }))
      .then((data: { enabled?: boolean }) => {
        if (!active) return;
        const enabled = Boolean(data.enabled);
        setOtterIdEnabled(enabled);
        if (!enabled || linkMode || urlError || ssoNone || loggedOut) return;
        try {
          if (sessionStorage.getItem("ottermint_sso_checked") === "1") return;
          sessionStorage.setItem("ottermint_sso_checked", "1");
        } catch {
          return;
        }
        window.location.replace(
          `/api/auth/otter-id/start?intent=login&prompt=none&redirect=${encodeURIComponent(redirect)}`
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [linkMode, loggedOut, redirect, ssoNone, urlError]);

  async function handleFaceIdSignIn() {
    setError("");
    setPasskeyLoading(true);
    try {
      const result = await runPlatformPasskeyAuthentication({
        intent: "login",
        redirect,
      });
      if (result.linkRequired) {
        const params = new URLSearchParams({
          link: "otter-id",
          email: result.email || "",
          redirect: safeRedirectPath(result.redirect || redirect),
        });
        router.push(`/login?${params.toString()}`);
        return;
      }
      if (result.mfaRequired) {
        const params = new URLSearchParams();
        const target = safeRedirectPath(result.redirect || redirect);
        if (target !== "/") params.set("redirect", target);
        const q = params.toString();
        router.push(q ? `/auth/mfa-verify?${q}` : "/auth/mfa-verify");
        return;
      }
      try {
        sessionStorage.setItem("ottermint_faceid_unlocked", "1");
      } catch {
        // Ignore storage errors.
      }
      router.push(safeRedirectPath(result.redirect || redirect));
    } catch (err) {
      const msg =
        err instanceof Error && err.name === "NotAllowedError"
          ? "Face ID was cancelled. Try again or continue with Google."
          : err instanceof Error
            ? err.message
            : "Could not sign in with Face ID.";
      setError(msg);
    } finally {
      setPasskeyLoading(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error || "Failed to sign in");
        return;
      }

      // MFA required - redirect to verification page
      if (data.mfaRequired) {
        const params = new URLSearchParams();
        if (redirect && redirect !== "/") {
          params.set("redirect", redirect);
        }
        const query = params.toString();
        router.push(query ? `/auth/mfa-verify?${query}` : "/auth/mfa-verify");
        return;
      }

      router.push(redirect);
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  async function handleLinkSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const res = await fetch("/api/auth/otter-id/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          password: linkPassword,
          ...(linkNeedsMfa ? { code: linkMfaCode.trim() } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.mfaRequired) {
          setLinkNeedsMfa(true);
        }
        setError(data.error || "Could not link account");
        return;
      }
      router.push(safeRedirectPath(data.redirect || redirect));
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  const googleHref = `/api/auth/otter-id/start?intent=login&redirect=${encodeURIComponent(redirect)}`;

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg-primary)] px-4">
      <div className="w-full max-w-sm">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-secondary)] p-6 sm:p-8">
          <div className="mb-6">
            <h1 className="text-lg font-semibold tracking-tight text-[var(--text-primary)]">
              ottermint
            </h1>
            <p className="mt-1 text-sm text-[var(--text-muted)]">
              personal finance dashboard
            </p>
          </div>

          {linkMode ? (
            <form onSubmit={handleLinkSubmit} className="space-y-4">
              <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-tertiary)] p-3 text-xs text-[var(--text-secondary)]">
                <p className="font-medium text-[var(--text-primary)]">
                  Link your existing OtterMint account
                </p>
                <p className="mt-1">
                  An OtterMint account already uses this email. Enter your
                  existing OtterMint password once to connect Google sign-in.
                </p>
              </div>

              {linkEmail && (
                <div>
                  <label
                    htmlFor="link-email"
                    className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    Email
                  </label>
                  <input
                    id="link-email"
                    type="email"
                    value={linkEmail}
                    readOnly
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-2 text-sm text-[var(--text-muted)] outline-none"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="link-password"
                  className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                >
                  Existing OtterMint password
                </label>
                <input
                  id="link-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={linkPassword}
                  onChange={(e) => setLinkPassword(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-tertiary)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-blue)]"
                />
              </div>

              {linkNeedsMfa && (
                <div>
                  <label
                    htmlFor="link-mfa"
                    className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    Authenticator code
                  </label>
                  <input
                    id="link-mfa"
                    type="text"
                    inputMode="numeric"
                    maxLength={8}
                    required
                    value={linkMfaCode}
                    onChange={(e) => setLinkMfaCode(e.target.value)}
                    placeholder="000000"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-tertiary)] px-3 py-2 font-mono text-sm tracking-widest text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-blue)]"
                  />
                </div>
              )}

              {error && (
                <p role="alert" className="text-xs text-[var(--accent-red)]">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-lg bg-[var(--accent-blue)] px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {loading ? "Linking..." : "Link Google sign-in"}
              </button>

              <p className="text-center text-xs text-[var(--text-muted)]">
                <Link
                  href="/login"
                  className="text-[var(--accent-blue)] hover:underline"
                >
                  Back to sign in
                </Link>
              </p>
            </form>
          ) : (
            <>
              {otterIdEnabled && (
                <div className="mb-5 space-y-2.5">
                  <a
                    href={googleHref}
                    className="flex min-h-10 w-full items-center justify-center rounded-lg bg-[var(--accent-mint)] px-4 py-2 text-sm font-medium text-[var(--bg-primary)] transition-opacity hover:opacity-90"
                  >
                    Continue with Google
                  </a>
                  <button
                    type="button"
                    onClick={handleFaceIdSignIn}
                    disabled={passkeyLoading}
                    className="flex min-h-10 w-full items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--bg-tertiary)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  >
                    {passkeyLoading ? "Checking Face ID..." : "Sign in with Face ID"}
                  </button>
                  <div className="flex items-center gap-3 pt-2 text-[11px] text-[var(--text-muted)]">
                    <span className="h-px flex-1 bg-[var(--border)]" />
                    <span>or sign in with password</span>
                    <span className="h-px flex-1 bg-[var(--border)]" />
                  </div>
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="email"
                    className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    Email
                  </label>
                  <input
                    id="email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-tertiary)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none transition-colors focus:border-[var(--accent-blue)]"
                    placeholder="you@example.com"
                  />
                </div>

                <div>
                  <label
                    htmlFor="password"
                    className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    Password
                  </label>
                  <input
                    id="password"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-tertiary)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none transition-colors focus:border-[var(--accent-blue)]"
                  />
                </div>

                {error && (
                  <p role="alert" className="text-xs text-[var(--accent-red)]">
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full rounded-lg bg-[var(--accent-blue)] px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {loading ? "Signing in..." : "Sign in"}
                </button>
              </form>

              <p className="mt-4 text-center text-xs text-[var(--text-muted)]">
                Don&apos;t have an account?{" "}
                <Link
                  href="/register"
                  className="text-[var(--accent-blue)] hover:underline"
                >
                  Get started
                </Link>
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
