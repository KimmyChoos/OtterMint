"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { runPlatformPasskeyAuthentication } from "@/lib/auth/webauthn-client";

const LOCK_ENABLED_KEY = "ottermint_faceid_lock";
const UNLOCKED_SESSION_KEY = "ottermint_faceid_unlocked";
const RELOCK_AFTER_MS = 60 * 1000;

const UNLOCKED_PATHS = ["/login", "/register", "/privacy", "/auth/mfa-verify"];
const UNLOCKED_PREFIXES = ["/invite/", "/shared/"];

function isPublicRoute(pathname: string): boolean {
  if (UNLOCKED_PATHS.includes(pathname)) return true;
  return UNLOCKED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function AppLockGate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [locked, setLocked] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (isPublicRoute(pathname)) {
      setLocked(false);
      return;
    }

    const checkLock = () => {
      try {
        const enabled = localStorage.getItem(LOCK_ENABLED_KEY) === "1";
        const unlocked = sessionStorage.getItem(UNLOCKED_SESSION_KEY) === "1";
        setLocked(enabled && !unlocked);
      } catch {
        setLocked(false);
      }
    };

    checkLock();

    let hiddenAt: number | null = null;
    const onVisibility = () => {
      try {
        if (localStorage.getItem(LOCK_ENABLED_KEY) !== "1") return;
        if (document.hidden) {
          hiddenAt = Date.now();
        } else if (hiddenAt && Date.now() - hiddenAt >= RELOCK_AFTER_MS) {
          sessionStorage.removeItem(UNLOCKED_SESSION_KEY);
          setLocked(true);
          hiddenAt = null;
        }
      } catch {
        // Ignore storage errors.
      }
    };

    const onLockChange = () => checkLock();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("ottermint:faceid-lock-changed", onLockChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("ottermint:faceid-lock-changed", onLockChange);
    };
  }, [pathname]);

  async function handleUnlock() {
    setError("");
    setChecking(true);
    try {
      await runPlatformPasskeyAuthentication({ intent: "unlock" });
      try {
        sessionStorage.setItem(UNLOCKED_SESSION_KEY, "1");
      } catch {
        // Ignore storage errors.
      }
      setLocked(false);
    } catch (err) {
      const msg =
        err instanceof Error && err.name === "NotAllowedError"
          ? "Face ID was cancelled. Try again."
          : err instanceof Error
            ? err.message
            : "Could not unlock with Face ID.";
      setError(msg);
    } finally {
      setChecking(false);
    }
  }

  async function handleSignOut() {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    try {
      localStorage.removeItem("ottermint_faceid_lock");
      sessionStorage.removeItem("ottermint_sso_checked");
      sessionStorage.removeItem(UNLOCKED_SESSION_KEY);
      window.dispatchEvent(new Event("ottermint:faceid-lock-changed"));
    } catch {
      // Ignore storage errors.
    }
    setLocked(false);
    router.push("/login?logged_out=1");
  }

  if (!locked) return <>{children}</>;

  return (
    <div
      data-testid="ottermint-lock-screen"
      className="flex min-h-screen items-center justify-center bg-[var(--bg-primary)] px-4"
    >
      <div className="w-full max-w-sm rounded-xl border border-[var(--border)] bg-[var(--bg-secondary)] p-6 text-center sm:p-8">
        <p className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
          ottermint
        </p>
        <h1 className="mt-2 text-lg font-semibold tracking-tight text-[var(--text-primary)]">
          OtterMint is locked
        </h1>
        <p className="mt-1.5 text-sm text-[var(--text-muted)]">
          Use Face ID to open your finances on this device.
        </p>
        {error && (
          <p role="alert" className="mt-3 text-xs text-[var(--accent-red)]">
            {error}
          </p>
        )}
        <button
          type="button"
          onClick={handleUnlock}
          disabled={checking}
          className="mt-5 flex min-h-10 w-full items-center justify-center rounded-lg bg-[var(--accent-mint)] px-4 py-2 text-sm font-medium text-[var(--bg-primary)] transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {checking ? "Checking Face ID..." : "Unlock with Face ID"}
        </button>
        <button
          type="button"
          onClick={handleSignOut}
          className="mt-3 text-xs text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:underline"
        >
          Sign out instead
        </button>
      </div>
    </div>
  );
}
