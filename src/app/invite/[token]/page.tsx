"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";

type InviteState = "loading" | "ready" | "unavailable" | "error";

interface InviteInfo {
  groupName: string;
  inviterName: string;
  groupId: string;
}

export default function InviteHandoffPage() {
  const params = useParams();
  const token = String(params.token ?? "");

  const [state, setState] = useState<InviteState>("loading");
  const [inviteInfo, setInviteInfo] = useState<InviteInfo | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function validate() {
      try {
        const res = await fetch(`/api/invite/${encodeURIComponent(token)}`);
        if (!res.ok) {
          if (!cancelled) setState(res.status === 404 || res.status === 410 ? "unavailable" : "error");
          return;
        }
        const data = (await res.json()) as InviteInfo;
        if (!cancelled) {
          setInviteInfo(data);
          setState("ready");
        }
      } catch {
        if (!cancelled) setState("error");
      }
    }
    if (token) void validate();
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function copyToken() {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--bg-primary)] px-6 py-12">
      <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--bg-secondary)] p-8">
        <p className="font-serif text-3xl leading-none text-[var(--text-primary)]">
          ottermint
        </p>

        {state === "loading" && (
          <div className="mt-6 h-20 rounded-xl bg-[var(--bg-tertiary)] animate-pulse-subtle" />
        )}

        {state === "ready" && inviteInfo && (
          <div className="mt-5 space-y-4">
            <h1 className="text-lg font-semibold text-[var(--text-primary)]">
              Join {inviteInfo.groupName}
            </h1>
            <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
              {inviteInfo.inviterName} invited you to share household finances in
              OtterMint. Open this invite in the OtterMint iOS app to review and
              accept it.
            </p>
            <p className="text-xs leading-relaxed text-[var(--text-muted)]">
              By joining, connected accounts and balances are visible to group
              members. You can leave at any time in Account &amp; Face ID →
              Household.
            </p>
            <div className="flex flex-wrap gap-3 pt-1">
              <a
                href={`ottermint://invite/${encodeURIComponent(token)}`}
                className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--accent-mint)] px-5 text-sm font-semibold text-[var(--bg-primary)] transition-opacity hover:opacity-90"
              >
                Open in OtterMint iOS
              </a>
              <button
                type="button"
                onClick={() => void copyToken()}
                className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[var(--border)] px-4 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                {copied ? "Token copied" : "Copy invite token"}
              </button>
            </div>
          </div>
        )}

        {state === "unavailable" && (
          <p className="mt-5 text-sm text-[var(--text-secondary)]">
            This invite link has expired, been accepted, or is no longer valid.
          </p>
        )}

        {state === "error" && (
          <p className="mt-5 text-sm text-[var(--delta-down)]">
            Could not verify this invitation right now.
          </p>
        )}
      </div>
    </main>
  );
}
