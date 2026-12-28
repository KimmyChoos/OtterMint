"use client";

import { useState, useEffect, FormEvent } from "react";
import { useRouter } from "next/navigation";
import { SettingsLayout } from "@/components/settings/SettingsLayout";
import {
  defaultDevicePasskeyName,
  runPlatformPasskeyAuthentication,
  runPlatformPasskeyRegistration,
} from "@/lib/auth/webauthn-client";

interface PasskeyItem {
  id: string;
  name: string | null;
  deviceType: string;
  backedUp: boolean;
  createdAt: string;
}

interface ConnectedAppItem {
  clientId: string;
  name: string;
  resources: { identifier: string; name: string }[];
  scopes: string[];
  enabled: boolean;
}

interface UserInfo {
  id: string;
  email: string;
  displayName: string;
  mfaEnabled?: boolean;
  hasPassword?: boolean;
  otterIdLinked?: boolean;
}

export default function ProfileSettingsPage() {
  const router = useRouter();
  const [user, setUser] = useState<UserInfo | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  // Account deletion
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteCode, setDeleteCode] = useState("");
  const [deleteMessage, setDeleteMessage] = useState("");
  const [otterIdEnabled, setOtterIdEnabled] = useState(false);
  const [passkeys, setPasskeys] = useState<PasskeyItem[]>([]);
  const [connectedApps, setConnectedApps] = useState<ConnectedAppItem[]>([]);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyMessage, setPasskeyMessage] = useState("");
  const [passkeyError, setPasskeyError] = useState(false);
  const [faceIdLockEnabled, setFaceIdLockEnabled] = useState(false);
  const [deleteReauthReady, setDeleteReauthReady] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Password change
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [passwordMessage, setPasswordMessage] = useState("");

  // MFA
  const [mfaSetupData, setMfaSetupData] = useState<{
    qrCodeUrl: string;
    secret: string;
    recoveryCodes: string[];
  } | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [mfaMessage, setMfaMessage] = useState("");
  const [mfaIsError, setMfaIsError] = useState(false);
  const [mfaLoading, setMfaLoading] = useState(false);
  const [showDisableMfa, setShowDisableMfa] = useState(false);
  const [disableCode, setDisableCode] = useState("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("reauth") === "1" && params.get("deleteReauth") === "1") {
      setShowDeleteConfirm(true);
      setDeleteReauthReady(true);
    }
    try {
      setFaceIdLockEnabled(localStorage.getItem("ottermint_faceid_lock") === "1");
    } catch {
      // Ignore storage errors.
    }
    fetch("/api/auth/me")
      .then((res) => res.json())
      .then((data) => {
        if (data.user) {
          setUser(data.user);
          setDisplayName(data.user.displayName);
          if (data.user.otterIdLinked) {
            void loadPasskeysAndApps();
          }
        }
        setOtterIdEnabled(Boolean(data.otterIdEnabled));
      });
  }, []);

  async function loadPasskeysAndApps() {
    try {
      const res = await fetch("/api/auth/otter-id/passkeys", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        passkeys?: PasskeyItem[];
        apps?: ConnectedAppItem[];
      };
      setPasskeys(Array.isArray(data.passkeys) ? data.passkeys : []);
      setConnectedApps(Array.isArray(data.apps) ? data.apps : []);
    } catch {
      // Ignore transient load errors.
    }
  }

  async function handleAddPasskey() {
    setPasskeyBusy(true);
    setPasskeyMessage("");
    setPasskeyError(false);
    try {
      await runPlatformPasskeyRegistration(defaultDevicePasskeyName());
      setPasskeyMessage("Face ID added for this device.");
      await loadPasskeysAndApps();
    } catch (err) {
      setPasskeyError(true);
      setPasskeyMessage(
        err instanceof Error && err.name === "NotAllowedError"
          ? "Face ID setup was cancelled."
          : err instanceof Error
            ? err.message
            : "Could not add Face ID on this device."
      );
    } finally {
      setPasskeyBusy(false);
    }
  }

  async function handleDeletePasskey(id: string) {
    setPasskeyBusy(true);
    setPasskeyMessage("");
    setPasskeyError(false);
    try {
      const res = await fetch(`/api/auth/otter-id/passkeys?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setPasskeyError(true);
        setPasskeyMessage(data.error || "Could not remove passkey.");
        return;
      }
      setPasskeyMessage("Passkey removed.");
      await loadPasskeysAndApps();
    } finally {
      setPasskeyBusy(false);
    }
  }

  async function handleToggleFaceIdLock(next: boolean) {
    setPasskeyMessage("");
    setPasskeyError(false);
    if (!next) {
      try {
        localStorage.removeItem("ottermint_faceid_lock");
        window.dispatchEvent(new Event("ottermint:faceid-lock-changed"));
      } catch {
        // Ignore storage errors.
      }
      setFaceIdLockEnabled(false);
      return;
    }
    if (passkeys.length === 0) {
      setPasskeyError(true);
      setPasskeyMessage("Add Face ID on this device first.");
      return;
    }
    setPasskeyBusy(true);
    try {
      await runPlatformPasskeyAuthentication({ intent: "unlock" });
      try {
        localStorage.setItem("ottermint_faceid_lock", "1");
        sessionStorage.setItem("ottermint_faceid_unlocked", "1");
        window.dispatchEvent(new Event("ottermint:faceid-lock-changed"));
      } catch {
        // Ignore storage errors.
      }
      setFaceIdLockEnabled(true);
      setPasskeyMessage("Face ID lock turned on for this device.");
    } catch (err) {
      setPasskeyError(true);
      setPasskeyMessage(
        err instanceof Error && err.name === "NotAllowedError"
          ? "Face ID check was cancelled."
          : err instanceof Error
            ? err.message
            : "Could not verify Face ID."
      );
    } finally {
      setPasskeyBusy(false);
    }
  }

  async function handleToggleConnectedApp(clientId: string, enabled: boolean) {
    setPasskeyBusy(true);
    setPasskeyMessage("");
    setPasskeyError(false);
    try {
      const res = await fetch("/api/auth/otter-id/grants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId, enabled }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setPasskeyError(true);
        setPasskeyMessage(data.error || "Could not update connected app.");
        return;
      }
      await loadPasskeysAndApps();
    } finally {
      setPasskeyBusy(false);
    }
  }

  async function handleSaveName(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMessage("");

    try {
      const res = await fetch("/api/auth/me", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName }),
      });

      if (res.ok) {
        setMessage("Name updated");
        setTimeout(() => setMessage(""), 2000);
      } else {
        const data = await res.json();
        setMessage(data.error || "Failed to update");
      }
    } catch {
      setMessage("Failed to update");
    } finally {
      setSaving(false);
    }
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setPasswordMessage("");

    if (newPassword.length < 8) {
      setPasswordMessage("Password must be at least 8 characters");
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordMessage("Passwords do not match");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/auth/me", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });

      if (res.ok) {
        setPasswordMessage("Password updated");
        setShowPasswordForm(false);
        setCurrentPassword("");
        setNewPassword("");
        setConfirmNewPassword("");
        setTimeout(() => setPasswordMessage(""), 2000);
      } else {
        const data = await res.json();
        setPasswordMessage(data.error || "Failed to update password");
      }
    } catch {
      setPasswordMessage("Failed to update password");
    } finally {
      setSaving(false);
    }
  }

  async function handleMfaSetup() {
    setMfaLoading(true);
    setMfaMessage("");
    try {
      const res = await fetch("/api/auth/mfa/setup", { method: "POST" });
      const data = await res.json();
      if (res.ok) {
        setMfaSetupData(data);
      } else {
        setMfaIsError(true);
        setMfaMessage(data.error || "Failed to set up MFA");
      }
    } catch {
      setMfaIsError(true);
      setMfaMessage("Failed to set up MFA");
    } finally {
      setMfaLoading(false);
    }
  }

  async function handleMfaVerifySetup(e: FormEvent) {
    e.preventDefault();
    setMfaLoading(true);
    setMfaMessage("");
    try {
      const res = await fetch("/api/auth/mfa/verify-setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: mfaCode }),
      });
      const data = await res.json();
      if (res.ok) {
        setUser((prev) => (prev ? { ...prev, mfaEnabled: true } : prev));
        setMfaSetupData(null);
        setMfaCode("");
        setMfaIsError(false);
        setMfaMessage("Two-factor authentication enabled");
        setTimeout(() => setMfaMessage(""), 3000);
      } else {
        setMfaIsError(true);
        setMfaMessage(data.error || "Invalid code");
      }
    } catch {
      setMfaIsError(true);
      setMfaMessage("Verification failed");
    } finally {
      setMfaLoading(false);
    }
  }

  async function handleMfaDisable(e: FormEvent) {
    e.preventDefault();
    setMfaLoading(true);
    setMfaMessage("");
    try {
      const res = await fetch("/api/auth/mfa/disable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: disableCode }),
      });
      const data = await res.json();
      if (res.ok) {
        setUser((prev) => (prev ? { ...prev, mfaEnabled: false } : prev));
        setShowDisableMfa(false);
        setDisableCode("");
        setMfaIsError(false);
        setMfaMessage("Two-factor authentication disabled");
        setTimeout(() => setMfaMessage(""), 3000);
      } else {
        setMfaIsError(true);
        setMfaMessage(data.error || "Invalid code");
      }
    } catch {
      setMfaIsError(true);
      setMfaMessage("Failed to disable MFA");
    } finally {
      setMfaLoading(false);
    }
  }

  async function handleSignOut() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
  }

  async function handleDeleteAccount() {
    const passwordless = user?.hasPassword === false;
    if (deleteConfirmText !== "DELETE") return;
    if (passwordless ? !deleteReauthReady : !deletePassword) return;
    setDeleting(true);
    setDeleteMessage("");
    try {
      const res = await fetch("/api/auth/delete-account", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(passwordless
            ? { useOtterIdReauth: true }
            : { password: deletePassword }),
          ...(user?.mfaEnabled && { code: deleteCode }),
        }),
      });
      if (res.ok) {
        router.push("/login");
      } else {
        const data = await res.json();
        setDeleteMessage(data.error || "Failed to delete account");
      }
    } catch {
      setDeleteMessage("Failed to delete account");
    } finally {
      setDeleting(false);
    }
  }

  if (!user) {
    return (
      <SettingsLayout title="Profile & Settings">
        <div className="h-40 rounded-xl border border-[var(--border)] bg-[var(--bg-secondary)] animate-pulse-subtle" />
      </SettingsLayout>
    );
  }

  return (
    <SettingsLayout title="Profile & Settings">
      {/* Identity */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-secondary)] p-4 sm:p-6">
        <h2 className="mb-4 text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
          Identity
        </h2>
        <form onSubmit={handleSaveName} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
              Display name
            </label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-tertiary)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-blue)]"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
              Email
            </label>
            <input
              type="email"
              value={user.email}
              readOnly
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-primary)] px-3 py-2 text-sm text-[var(--text-muted)] outline-none"
            />
          </div>
          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-[var(--accent-blue)] px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              Save changes
            </button>
            {message && (
              <span className="text-xs text-[var(--accent-green)]">
                {message}
              </span>
            )}
          </div>
        </form>
      </div>

      {/* Security */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-secondary)] p-4 sm:p-6">
        <h2 className="mb-4 text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
          Security
        </h2>

        {(otterIdEnabled || user.otterIdLinked) && (
          <div className="mb-5 space-y-4 border-b border-[var(--border)] pb-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-xs font-medium text-[var(--text-secondary)]">
                    Google &amp; Face ID
                  </h3>
                  {user.otterIdLinked && (
                    <span className="rounded-full bg-[var(--accent-green)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--accent-green)]">
                      Connected
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  {user.otterIdLinked
                    ? "Sign in across every Otter app with Google or this device's Face ID."
                    : "Link Google sign-in to enable silent SSO and Face ID on this device."}
                </p>
              </div>
              {!user.otterIdLinked && otterIdEnabled && (
                <a
                  href="/api/auth/otter-id/start?intent=link&redirect=%2Fsettings%2Fprofile"
                  className="text-sm text-[var(--accent-blue)] hover:underline"
                >
                  Connect Google account
                </a>
              )}
            </div>

            {user.otterIdLinked && (
              <>
                <div className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--bg-tertiary)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--text-secondary)]">
                      Face ID passkeys ({passkeys.length})
                    </span>
                    <button
                      type="button"
                      onClick={handleAddPasskey}
                      disabled={passkeyBusy}
                      className="text-xs font-medium text-[var(--accent-blue)] hover:underline disabled:opacity-50"
                    >
                      Add Face ID on this device
                    </button>
                  </div>
                  {passkeys.length === 0 ? (
                    <p className="text-xs text-[var(--text-muted)]">
                      No Face ID passkeys saved yet. Uses only this device&apos;s built-in Face ID or Touch ID.
                    </p>
                  ) : (
                    <ul className="divide-y divide-[var(--border)]">
                      {passkeys.map((pk) => (
                        <li
                          key={pk.id}
                          className="flex items-center justify-between gap-2 py-2 text-xs"
                        >
                          <div>
                            <p className="font-medium text-[var(--text-primary)]">
                              {pk.name || "Face ID / Passkey"}
                            </p>
                            <p className="text-[var(--text-muted)]">
                              Added {new Date(pk.createdAt).toLocaleDateString()}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDeletePasskey(pk.id)}
                            disabled={passkeyBusy}
                            className="text-[var(--accent-red)] hover:underline disabled:opacity-50"
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}

                  <label className="flex cursor-pointer items-center justify-between gap-3 border-t border-[var(--border)] pt-3 text-xs">
                    <div>
                      <p className="font-medium text-[var(--text-primary)]">
                        Require Face ID when opening OtterMint
                      </p>
                      <p className="text-[var(--text-muted)]">
                        Locks this browser after it sits in the background.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      aria-label="Require Face ID when opening OtterMint"
                      checked={faceIdLockEnabled}
                      disabled={passkeyBusy}
                      onChange={(e) => void handleToggleFaceIdLock(e.target.checked)}
                      className="h-4 w-4 accent-[var(--accent-blue)]"
                    />
                  </label>
                </div>

                {connectedApps.length > 0 && (
                  <div className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--bg-tertiary)] p-3">
                    <p className="text-xs font-medium text-[var(--text-secondary)]">
                      Connected Otter apps
                    </p>
                    <ul className="divide-y divide-[var(--border)]">
                      {connectedApps.map((app) => (
                        <li
                          key={app.clientId}
                          className="flex items-center justify-between gap-3 py-2 text-xs"
                        >
                          <div>
                            <p className="font-medium text-[var(--text-primary)]">
                              {app.name}
                            </p>
                            <p className="text-[var(--text-muted)]">
                              Can read your own{" "}
                              {app.resources.map((r) => r.name).join(", ") || "data"}
                            </p>
                          </div>
                          <input
                            type="checkbox"
                            aria-label={`Allow ${app.name} to read my data`}
                            checked={app.enabled}
                            disabled={passkeyBusy}
                            onChange={(e) =>
                              void handleToggleConnectedApp(app.clientId, e.target.checked)
                            }
                            className="h-4 w-4 accent-[var(--accent-blue)]"
                          />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {passkeyMessage && (
                  <p
                    role="status"
                    className={`text-xs ${passkeyError ? "text-[var(--accent-red)]" : "text-[var(--accent-green)]"}`}
                  >
                    {passkeyMessage}
                  </p>
                )}
              </>
            )}
          </div>
        )}

        {user.hasPassword === false ? (
          <p className="text-sm text-[var(--text-muted)]">
            This account signs in with Google or Face ID and does not have a
            separate OtterMint password.
          </p>
        ) : !showPasswordForm ? (
          <button
            onClick={() => setShowPasswordForm(true)}
            className="text-sm text-[var(--accent-blue)] hover:underline"
          >
            Change password
          </button>
        ) : (
          <form onSubmit={handleChangePassword} className="space-y-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                Current password
              </label>
              <input
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-tertiary)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-blue)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                New password (min 8 chars)
              </label>
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
                minLength={8}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-tertiary)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-blue)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                Confirm new password
              </label>
              <input
                type="password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                required
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-tertiary)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-blue)]"
              />
            </div>
            {passwordMessage && (
              <p className="text-xs text-[var(--accent-red)]">
                {passwordMessage}
              </p>
            )}
            <div className="flex gap-3">
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-[var(--accent-blue)] px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowPasswordForm(false);
                  setPasswordMessage("");
                }}
                className="rounded-lg px-4 py-2 text-sm text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {/* MFA */}
        <div className="mt-6 border-t border-[var(--border)] pt-4">
          <div className="mb-3 flex items-center gap-2">
            <h3 className="text-xs font-medium text-[var(--text-secondary)]">
              Two-factor authentication
            </h3>
            {user.mfaEnabled && (
              <span className="rounded-full bg-[var(--accent-green)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--accent-green)]">
                Enabled
              </span>
            )}
          </div>

          {mfaMessage && (
            <p className={`mb-3 text-xs ${mfaIsError ? "text-[var(--accent-red)]" : "text-[var(--accent-green)]"}`}>
              {mfaMessage}
            </p>
          )}

          {user.mfaEnabled ? (
            // MFA is enabled
            !showDisableMfa ? (
              <div>
                <button
                  onClick={() => setShowDisableMfa(true)}
                  className="text-sm text-[var(--accent-red)] hover:underline"
                >
                  Disable
                </button>
              </div>
            ) : (
              <form onSubmit={handleMfaDisable} className="space-y-3">
                <p className="text-xs text-[var(--text-muted)]">
                  Enter a code from your authenticator app to disable MFA.
                </p>
                <input
                  type="text"
                  inputMode="numeric"
                  value={disableCode}
                  onChange={(e) => setDisableCode(e.target.value)}
                  maxLength={6}
                  placeholder="000000"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-tertiary)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-blue)] font-mono tracking-widest"
                />
                <div className="flex gap-3">
                  <button
                    type="submit"
                    disabled={mfaLoading}
                    className="rounded-lg bg-[var(--accent-red)] px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    Disable MFA
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowDisableMfa(false);
                      setDisableCode("");
                      setMfaMessage("");
                    }}
                    className="rounded-lg px-4 py-2 text-sm text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )
          ) : mfaSetupData ? (
            // Setup in progress
            <div className="space-y-4">
              <div>
                <p className="mb-2 text-xs text-[var(--text-secondary)]">
                  Scan this QR code with your authenticator app:
                </p>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={mfaSetupData.qrCodeUrl}
                  alt="TOTP QR Code"
                  className="mx-auto rounded-lg"
                  width={200}
                  height={200}
                />
              </div>
              <div>
                <p className="text-xs text-[var(--text-muted)] mb-1">
                  Or enter this code manually:
                </p>
                <code className="block rounded bg-[var(--bg-tertiary)] px-3 py-2 text-xs font-mono text-[var(--text-primary)] break-all select-all">
                  {mfaSetupData.secret}
                </code>
              </div>
              <div className="rounded-lg border border-[var(--accent-yellow)]/30 bg-[var(--accent-yellow)]/5 p-3">
                <p className="mb-2 text-xs font-medium text-[var(--text-primary)]">
                  Recovery codes - save these now
                </p>
                <p className="mb-2 text-xs text-[var(--text-muted)]">
                  These codes can be used to access your account if you lose your
                  authenticator. Each code can only be used once.
                </p>
                <div className="grid grid-cols-2 gap-1">
                  {mfaSetupData.recoveryCodes.map((code) => (
                    <code
                      key={code}
                      className="rounded bg-[var(--bg-tertiary)] px-2 py-1 text-xs font-mono text-[var(--text-primary)] select-all"
                    >
                      {code}
                    </code>
                  ))}
                </div>
              </div>
              <form onSubmit={handleMfaVerifySetup} className="space-y-3">
                <p className="text-xs text-[var(--text-secondary)]">
                  Enter the 6-digit code from your authenticator to confirm setup:
                </p>
                <input
                  type="text"
                  inputMode="numeric"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  maxLength={6}
                  placeholder="000000"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-tertiary)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-blue)] font-mono tracking-widest"
                />
                <div className="flex gap-3">
                  <button
                    type="submit"
                    disabled={mfaLoading}
                    className="rounded-lg bg-[var(--accent-blue)] px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    Verify and enable
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMfaSetupData(null);
                      setMfaCode("");
                      setMfaMessage("");
                    }}
                    className="rounded-lg px-4 py-2 text-sm text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            </div>
          ) : (
            // MFA not enabled, show setup button
            <button
              onClick={handleMfaSetup}
              disabled={mfaLoading}
              className="text-sm text-[var(--accent-blue)] hover:underline disabled:opacity-50"
            >
              {mfaLoading ? "Setting up..." : "Enable two-factor authentication"}
            </button>
          )}
        </div>
      </div>

      {/* Sessions */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-secondary)] p-4 sm:p-6">
        <h2 className="mb-4 text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
          Sessions
        </h2>
        <button
          onClick={handleSignOut}
          className="text-sm text-[var(--accent-red)] hover:underline"
        >
          Sign out
        </button>
      </div>

      {/* Danger Zone */}
      <div className="rounded-xl border border-[var(--accent-red)]/30 bg-[var(--bg-secondary)] p-4 sm:p-6">
        <h2 className="mb-4 text-xs font-medium uppercase tracking-wider text-[var(--accent-red)]">
          Danger Zone
        </h2>
        {!showDeleteConfirm ? (
          <div>
            <p className="mb-3 text-sm text-[var(--text-secondary)]">
              Permanently delete your account and all associated data. This
              cannot be undone.
            </p>
            <button
              onClick={() => setShowDeleteConfirm(true)}
              className="rounded-lg border border-[var(--accent-red)]/30 px-4 py-2 text-sm font-medium text-[var(--accent-red)] transition-colors hover:bg-[var(--accent-red)]/10"
            >
              Delete account
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-[var(--text-secondary)]">
              This will permanently delete your account, all connected
              financial institutions, transactions, holdings, and snapshots.
              Type <strong>DELETE</strong> to confirm.
            </p>
            <input
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder="Type DELETE to confirm"
              className="w-full rounded-lg border border-[var(--accent-red)]/30 bg-[var(--bg-tertiary)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-red)]"
            />
            {user.hasPassword === false ? (
              <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-tertiary)] p-3 text-xs text-[var(--text-secondary)]">
                {deleteReauthReady ? (
                  <span className="text-[var(--accent-green)]">
                    Identity confirmed. You can now delete this account.
                  </span>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>Confirm your identity with Google or Face ID before deleting.</span>
                    <a
                      href="/api/auth/otter-id/start?intent=reauth&redirect=%2Fsettings%2Fprofile%3FdeleteReauth%3D1"
                      className="font-medium text-[var(--accent-blue)] hover:underline"
                    >
                      Confirm with Face ID or Google
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <input
                type="password"
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                placeholder="Current password"
                className="w-full rounded-lg border border-[var(--accent-red)]/30 bg-[var(--bg-tertiary)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-red)]"
              />
            )}
            {user.mfaEnabled && (
              <input
                type="text"
                inputMode="numeric"
                value={deleteCode}
                onChange={(e) => setDeleteCode(e.target.value)}
                maxLength={6}
                placeholder="Authenticator code"
                className="w-full rounded-lg border border-[var(--accent-red)]/30 bg-[var(--bg-tertiary)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-red)] font-mono tracking-widest"
              />
            )}
            {deleteMessage && (
              <p className="text-xs text-[var(--accent-red)]">{deleteMessage}</p>
            )}
            <div className="flex gap-3">
              <button
                onClick={handleDeleteAccount}
                disabled={
                  deleteConfirmText !== "DELETE" ||
                  (user.hasPassword === false
                    ? !deleteReauthReady
                    : !deletePassword) ||
                  deleting
                }
                className="rounded-lg bg-[var(--accent-red)] px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {deleting ? "Deleting..." : "Permanently delete account"}
              </button>
              <button
                onClick={() => {
                  setShowDeleteConfirm(false);
                  setDeleteConfirmText("");
                  setDeletePassword("");
                  setDeleteCode("");
                  setDeleteMessage("");
                }}
                className="rounded-lg px-4 py-2 text-sm text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </SettingsLayout>
  );
}
