"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { SettingsLayout } from "@/components/settings/SettingsLayout";
import { Button, Card, CardHeader, EmptyState, Skeleton, cx } from "@/components/ui";
import {
  AGENT_PRESETS,
  ALWAYS_EXCLUDED_SUMMARY,
  DOMAIN_DEFINITIONS,
  expandPresetScopes,
  isAgentPreset,
  type AgentPresetOrCustom,
  type AgentScope,
} from "@/lib/mcp/scopes";
import {
  ALLOWED_EXPIRY_DAYS,
  DEFAULT_EXPIRY_DAYS,
  type AllowedExpiryDays,
} from "@/lib/mcp/tokens";

interface AgentTokenRecord {
  id: string;
  label: string;
  tokenPrefix: string;
  scopes: string[];
  preset: AgentPresetOrCustom;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

interface AgentTokenEventRecord {
  id: number;
  tokenId: string | null;
  oauthClientId?: string | null;
  toolName: string;
  outcome: "allowed" | "denied" | "error" | "rate_limited";
  requestId: string;
  createdAt: string;
}

interface AgentTokensPayload {
  tokens: AgentTokenRecord[];
  events: AgentTokenEventRecord[];
  mfaEnabled: boolean;
  hasPassword?: boolean;
  otterIdLinked?: boolean;
  inHousehold: boolean;
  mcpEnabled: boolean;
  mcpWritesEnabled: boolean;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "Never";
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function tokenStatus(token: AgentTokenRecord): "active" | "expired" | "revoked" {
  if (token.revokedAt) return "revoked";
  if (new Date(token.expiresAt).getTime() <= Date.now()) return "expired";
  return "active";
}

function presetLabel(preset: AgentPresetOrCustom): string {
  if (preset === "read_only") return "Read only";
  if (preset === "write") return "Write";
  if (preset === "full_access") return "Full access";
  return "Custom";
}

const OUTCOME_STYLES: Record<AgentTokenEventRecord["outcome"], string> = {
  allowed: "bg-[var(--accent-green)]/12 text-[var(--accent-green)]",
  denied: "bg-[var(--accent-yellow)]/15 text-[var(--accent-yellow)]",
  error: "bg-[var(--accent-red)]/12 text-[var(--accent-red)]",
  rate_limited: "bg-[var(--accent-red)]/12 text-[var(--accent-red)]",
};

export default function AgentAccessSettingsPage() {
  const [data, setData] = useState<AgentTokensPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Create form state
  const [label, setLabel] = useState("");
  const [expiresInDays, setExpiresInDays] = useState<AllowedExpiryDays>(DEFAULT_EXPIRY_DAYS);
  const [preset, setPreset] = useState<AgentPresetOrCustom>("read_only");
  const [selectedScopes, setSelectedScopes] = useState<AgentScope[]>(() =>
    expandPresetScopes("read_only")
  );
  const [password, setPassword] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const [reauthReady, setReauthReady] = useState(false);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // One-time revealed secret
  const [revealedToken, setRevealedToken] = useState<{
    raw: string;
    label: string;
    prefix: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Revocation confirmation state
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const [origin, setOrigin] = useState("https://ottermint.example.com");

  useEffect(() => {
    if (typeof window !== "undefined" && window.location?.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    try {
      const response = await fetch("/api/agent-tokens", { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`Failed to load agent access (${response.status})`);
      }
      const payload = (await response.json()) as AgentTokensPayload;
      setData(payload);
      setLoadError(null);
    } catch (err) {
      console.error("Failed to fetch agent tokens:", err);
      setLoadError("Could not load agent tokens. Try refreshing the page.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("reauth") === "1"
    ) {
      setReauthReady(true);
    }
    loadData(false);
  }, [loadData]);

  const tokenById = useMemo(() => {
    const map = new Map<string, AgentTokenRecord>();
    for (const t of data?.tokens ?? []) {
      map.set(t.id, t);
    }
    return map;
  }, [data]);

  const selectedSet = useMemo(() => new Set(selectedScopes), [selectedScopes]);

  function handleSelectPreset(nextPreset: AgentPresetOrCustom) {
    setPreset(nextPreset);
    setFormError(null);
    if (isAgentPreset(nextPreset)) {
      setSelectedScopes(expandPresetScopes(nextPreset));
    }
  }

  function handleToggleScope(scope: AgentScope) {
    setFormError(null);
    setPreset("custom");
    setSelectedScopes((prev) => {
      const next = new Set(prev);
      if (next.has(scope)) {
        next.delete(scope);
        // Removing transactions:read must also clear cashflow_details:read.
        if (scope === "transactions:read") {
          next.delete("cashflow_details:read");
        }
      } else {
        next.add(scope);
        // Selecting cashflow_details:read automatically grants transactions:read.
        if (scope === "cashflow_details:read") {
          next.add("transactions:read");
        }
      }
      return [...next];
    });
  }

  async function handleCopy(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 2000);
    } catch {
      setCopiedKey(null);
    }
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setFormError("Enter a label so you can recognize this token later.");
      return;
    }
    if (selectedScopes.length === 0) {
      setFormError("Select at least one permission scope.");
      return;
    }
    const passwordless = data?.hasPassword === false;
    if (passwordless ? !reauthReady : !password) {
      setFormError(
        passwordless
          ? "Confirm with Face ID or Google before creating a token."
          : "Enter your current password to confirm token creation."
      );
      return;
    }
    if (data?.mfaEnabled && !mfaCode.trim()) {
      setFormError("Enter your 6-digit authenticator code.");
      return;
    }

    setCreating(true);
    try {
      const response = await fetch("/api/agent-tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: trimmedLabel,
          expiresInDays,
          preset,
          scopes: selectedScopes,
          ...(passwordless ? { useOtterIdReauth: true } : { password }),
          ...(data?.mfaEnabled ? { code: mfaCode.trim() } : {}),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setFormError(payload.error || "Could not create agent token.");
        return;
      }

      setRevealedToken({
        raw: payload.token,
        label: payload.record.label,
        prefix: payload.record.tokenPrefix,
      });
      setLabel("");
      setPassword("");
      setMfaCode("");
      setReauthReady(false);
      await loadData(false);
    } catch {
      setFormError("Could not create agent token. Please try again.");
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(tokenId: string) {
    setRevokingId(tokenId);
    setRevokeError(null);
    try {
      const response = await fetch(`/api/agent-tokens/${tokenId}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        setRevokeError(payload.error || "Could not revoke token.");
        return;
      }
      setConfirmRevokeId(null);
      await loadData(false);
    } catch {
      setRevokeError("Could not revoke token. Please try again.");
    } finally {
      setRevokingId(null);
    }
  }

  const mcpUrl = `${origin}/api/mcp`;
  const genericSnippet = revealedToken
    ? JSON.stringify(
        {
          mcpServers: {
            ottermint: {
              url: mcpUrl,
              headers: {
                Authorization: "Bearer ${OTTERMINT_MCP_TOKEN}",
              },
            },
          },
        },
        null,
        2
      )
    : "";
  const claudeSnippet = `export OTTERMINT_MCP_TOKEN="<paste-token-here>"\nclaude mcp add --transport http ottermint \\\n  ${mcpUrl} \\\n  --header "Authorization: Bearer $OTTERMINT_MCP_TOKEN"`;

  if (loading) {
    return (
      <SettingsLayout title="Agent Access">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </SettingsLayout>
    );
  }

  return (
    <SettingsLayout title="Agent Access">
      <p className="text-caption text-ink-secondary">
        Connect local AI agents (Codex, T3 Code, Claude Code) to OtterMint over
        private HTTPS using scoped, individually revocable Personal Access
        Tokens. Human share links remain separate and read-only.
      </p>

      {loadError && (
        <div
          role="alert"
          className="rounded-control border border-[var(--accent-red)]/30 bg-[var(--accent-red)]/8 px-4 py-3 text-caption text-[var(--accent-red)]"
        >
          {loadError}
        </div>
      )}

      {data && (
        <Card className="space-y-2" aria-label="Server status">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium text-ink-secondary">MCP Endpoint:</span>
            <code className="rounded bg-surface-raised px-2 py-0.5 font-mono text-ink break-all">
              {mcpUrl}
            </code>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
            <span
              className={cx(
                "rounded-full px-2.5 py-0.5 font-medium",
                data.mcpEnabled
                  ? "bg-[var(--accent-green)]/12 text-[var(--accent-green)]"
                  : "bg-[var(--accent-yellow)]/15 text-[var(--accent-yellow)]"
              )}
            >
              {data.mcpEnabled ? "MCP enabled" : "MCP disabled (read-only setup)"}
            </span>
            <span
              className={cx(
                "rounded-full px-2.5 py-0.5 font-medium",
                data.mcpWritesEnabled
                  ? "bg-[var(--accent-green)]/12 text-[var(--accent-green)]"
                  : "bg-surface-raised text-ink-muted"
              )}
            >
              {data.mcpWritesEnabled ? "Writes enabled" : "Writes disabled"}
            </span>
            {data.inHousehold && (
              <span className="rounded-full bg-surface-raised px-2.5 py-0.5 font-medium text-ink-secondary">
                Household active
              </span>
            )}
          </div>
        </Card>
      )}

      {/* One-time secret display */}
      {revealedToken && (
        <Card
          className="border-[var(--accent-green)]/40 bg-[var(--accent-green)]/5 space-y-4"
          aria-label="New agent token secret"
        >
          <CardHeader
            title={`Token created: ${revealedToken.label}`}
            subtitle="Copy this secret now. For your security, OtterMint stores only a SHA-256 digest and will not show this value again."
            actions={
              <Button size="sm" onClick={() => setRevealedToken(null)}>
                Done
              </Button>
            }
          />
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <code
              data-testid="one-time-token"
              className="min-w-0 flex-1 rounded-control border border-line bg-surface px-3 py-2 font-mono text-xs text-ink break-all select-all"
            >
              {revealedToken.raw}
            </code>
            <Button
              size="sm"
              variant="primary"
              onClick={() => handleCopy("token", revealedToken.raw)}
            >
              {copiedKey === "token" ? "Copied!" : "Copy token"}
            </Button>
          </div>

          <div className="space-y-3 pt-1">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-secondary">
                  Client config using <code>OTTERMINT_MCP_TOKEN</code>
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => handleCopy("json", genericSnippet)}
                >
                  {copiedKey === "json" ? "Copied!" : "Copy JSON"}
                </Button>
              </div>
              <pre className="whitespace-pre-wrap break-all rounded-control border border-line bg-surface p-3 font-mono text-[11px] leading-relaxed text-ink">
                {genericSnippet}
              </pre>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-secondary">
                  Claude Code CLI snippet
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => handleCopy("claude", claudeSnippet)}
                >
                  {copiedKey === "claude" ? "Copied!" : "Copy command"}
                </Button>
              </div>
              <pre className="whitespace-pre-wrap break-all rounded-control border border-line bg-surface p-3 font-mono text-[11px] leading-relaxed text-ink">
                {claudeSnippet}
              </pre>
            </div>
          </div>
        </Card>
      )}

      {/* Create token form */}
      <Card>
        <CardHeader
          title="Create access token"
          subtitle="Presets expand into explicit permissions at creation time so older tokens never inherit future capabilities."
        />
        <form onSubmit={handleCreate} className="mt-5 space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="agent-token-label"
                className="mb-1.5 block text-xs font-medium text-ink-secondary"
              >
                Label
              </label>
              <input
                id="agent-token-label"
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g., Codex laptop"
                maxLength={200}
                className="w-full rounded-control border border-line bg-surface-raised px-3 py-2 text-sm text-ink placeholder:text-ink-muted outline-none focus:border-accent"
              />
            </div>

            <div>
              <label
                htmlFor="agent-token-expiry"
                className="mb-1.5 block text-xs font-medium text-ink-secondary"
              >
                Expires in
              </label>
              <select
                id="agent-token-expiry"
                value={expiresInDays}
                onChange={(e) =>
                  setExpiresInDays(Number(e.target.value) as AllowedExpiryDays)
                }
                className="h-11 w-full rounded-control border border-line bg-surface-raised px-3 text-sm text-ink outline-none focus:border-accent sm:h-[38px]"
              >
                {ALLOWED_EXPIRY_DAYS.map((days) => (
                  <option key={days} value={days}>
                    {days} days{days === DEFAULT_EXPIRY_DAYS ? " (default)" : ""}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-xs font-medium text-ink-secondary">
              Access preset
            </legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(["read_only", "write", "full_access", "custom"] as const).map(
                (item) => {
                  const active = preset === item;
                  return (
                    <button
                      key={item}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleSelectPreset(item)}
                      className={cx(
                        "h-11 rounded-control border px-3 text-xs font-medium transition-colors sm:h-9",
                        active
                          ? "border-accent bg-accent/12 text-ink"
                          : "border-line bg-surface-raised text-ink-secondary hover:bg-surface-hover hover:text-ink"
                      )}
                    >
                      {presetLabel(item)}
                    </button>
                  );
                }
              )}
            </div>
            <p className="text-xs text-ink-muted">
              {isAgentPreset(preset)
                ? AGENT_PRESETS[preset].description
                : "Custom selection across individual financial domains below."}
            </p>
          </fieldset>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-secondary">
                Permissions ({selectedScopes.length} selected)
              </span>
            </div>
            <div className="divide-y divide-line-subtle rounded-control border border-line bg-surface-raised/40">
              {DOMAIN_DEFINITIONS.map((domain) => (
                <div
                  key={domain.id}
                  className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0 sm:max-w-[52%]">
                    <div className="text-sm font-medium text-ink">
                      {domain.label}
                    </div>
                    <p className="text-xs text-ink-muted">{domain.description}</p>
                  </div>
                  <div className="flex flex-wrap gap-2 sm:justify-end">
                    {domain.scopes.map((option) => {
                      const checked = selectedSet.has(option.scope);
                      return (
                        <label
                          key={option.scope}
                          title={option.description}
                          className={cx(
                            "inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-control border px-2.5 text-xs transition-colors sm:min-h-8",
                            checked
                              ? option.isDestructive
                                ? "border-[var(--accent-red)]/50 bg-[var(--accent-red)]/10 text-ink"
                                : "border-accent/60 bg-accent/10 text-ink"
                              : "border-line bg-surface text-ink-secondary hover:bg-surface-hover"
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => handleToggleScope(option.scope)}
                            aria-label={`${domain.label}: ${option.label}`}
                            className="h-3.5 w-3.5 rounded accent-[var(--accent-blue)]"
                          />
                          <span>{option.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 border-t border-line-subtle pt-4 sm:grid-cols-2">
            {data?.hasPassword === false ? (
              <div className="flex flex-col justify-center gap-2 rounded-control border border-line bg-surface-raised px-3 py-2 text-xs text-ink-secondary">
                {reauthReady ? (
                  <span className="text-[var(--accent-green)]">
                    Identity confirmed for this token.
                  </span>
                ) : (
                  <>
                    <span>Confirm with Google or Face ID to issue a token.</span>
                    <a
                      href="/api/auth/otter-id/start?intent=reauth&redirect=%2Fsettings%2Fagent-access"
                      className="font-medium text-accent hover:underline"
                    >
                      Confirm with Face ID or Google
                    </a>
                  </>
                )}
              </div>
            ) : (
              <div>
                <label
                  htmlFor="agent-token-password"
                  className="mb-1.5 block text-xs font-medium text-ink-secondary"
                >
                  Confirm password
                </label>
                <input
                  id="agent-token-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  placeholder="Your OtterMint password"
                  className="w-full rounded-control border border-line bg-surface-raised px-3 py-2 text-sm text-ink placeholder:text-ink-muted outline-none focus:border-accent"
                />
              </div>
            )}

            {data?.mfaEnabled && (
              <div>
                <label
                  htmlFor="agent-token-mfa"
                  className="mb-1.5 block text-xs font-medium text-ink-secondary"
                >
                  Authenticator code
                </label>
                <input
                  id="agent-token-mfa"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="000000"
                  className="w-full rounded-control border border-line bg-surface-raised px-3 py-2 font-mono text-sm tracking-widest text-ink placeholder:text-ink-muted outline-none focus:border-accent"
                />
              </div>
            )}
          </div>

          {formError && (
            <p role="alert" className="text-caption text-[var(--accent-red)]">
              {formError}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" disabled={creating}>
              {creating ? "Creating…" : "Create token"}
            </Button>
            <span className="text-xs text-ink-muted">
              Always excluded: logins, MFA, token admin, share links, invites, Plaid linking, transfers, trading, and raw SQL/HTTP.
            </span>
          </div>
        </form>
      </Card>

      {/* Tokens list */}
      <Card>
        <CardHeader
          title="Issued tokens"
          subtitle="Revoking a token immediately blocks future /api/mcp requests using it."
          actions={
            <Button
              size="sm"
              onClick={() => loadData(true)}
              disabled={refreshing}
            >
              {refreshing ? "Refreshing…" : "Refresh"}
            </Button>
          }
        />

        {revokeError && (
          <p role="alert" className="mt-3 text-caption text-[var(--accent-red)]">
            {revokeError}
          </p>
        )}

        <div className="mt-4">
          {!data || data.tokens.length === 0 ? (
            <EmptyState>
              No agent tokens yet. Create one above to connect a local MCP client.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-line-subtle rounded-control border border-line">
              {data.tokens.map((token) => {
                const status = tokenStatus(token);
                const confirming = confirmRevokeId === token.id;
                return (
                  <li key={token.id} className="space-y-2 p-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-medium text-ink">
                            {token.label}
                          </span>
                          <span
                            className={cx(
                              "rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide",
                              status === "active"
                                ? "bg-[var(--accent-green)]/12 text-[var(--accent-green)]"
                                : status === "expired"
                                  ? "bg-[var(--accent-yellow)]/15 text-[var(--accent-yellow)]"
                                  : "bg-[var(--accent-red)]/12 text-[var(--accent-red)]"
                            )}
                          >
                            {status}
                          </span>
                          <span className="rounded bg-surface-raised px-1.5 py-0.5 text-[10px] font-medium text-ink-secondary">
                            {presetLabel(token.preset)} · {token.scopes.length} scopes
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-muted">
                          <span className="font-mono">{token.tokenPrefix}…</span>
                          <span>Expires {formatDateTime(token.expiresAt)}</span>
                          <span>Last used {formatDateTime(token.lastUsedAt)}</span>
                        </div>
                      </div>

                      {status === "active" && (
                        <div className="flex shrink-0 items-center gap-2">
                          {confirming ? (
                            <>
                              <Button
                                size="sm"
                                className="border-[var(--accent-red)]/40 text-[var(--accent-red)] hover:bg-[var(--accent-red)]/10"
                                disabled={revokingId === token.id}
                                onClick={() => handleRevoke(token.id)}
                                aria-label={`Confirm revoke ${token.label}`}
                              >
                                {revokingId === token.id
                                  ? "Revoking…"
                                  : "Confirm revoke"}
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setConfirmRevokeId(null)}
                              >
                                Cancel
                              </Button>
                            </>
                          ) : (
                            <Button
                              size="sm"
                              onClick={() => setConfirmRevokeId(token.id)}
                              aria-label={`Revoke ${token.label}`}
                            >
                              Revoke
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Card>

      {/* Activity log */}
      <Card>
        <CardHeader
          title="Recent activity"
          subtitle="Metadata only: tool name, outcome, timestamp, and request ID. Credentials, arguments, and financial payloads are never logged."
        />
        <div className="mt-4">
          {!data || data.events.length === 0 ? (
            <EmptyState>No MCP requests recorded yet.</EmptyState>
          ) : (
            <ul className="divide-y divide-line-subtle rounded-control border border-line">
              {data.events.map((event) => {
                const token = event.tokenId
                  ? tokenById.get(event.tokenId)
                  : undefined;
                const actorLabel = token
                  ? `${token.label} (${token.tokenPrefix}…)`
                  : event.tokenId
                    ? event.tokenId.slice(0, 8)
                    : `Otter ID (${event.oauthClientId ?? "app"})`;
                return (
                  <li
                    key={event.id}
                    className="flex flex-col gap-1.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="text-xs font-medium text-ink break-all">
                          {event.toolName}
                        </code>
                        <span
                          className={cx(
                            "rounded-full px-2 py-0.5 text-[10px] font-medium uppercase",
                            OUTCOME_STYLES[event.outcome]
                          )}
                        >
                          {event.outcome.replace("_", " ")}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-ink-muted">
                        <span>{actorLabel}</span>
                        <span className="font-mono break-all">
                          req {event.requestId.slice(0, 12)}
                        </span>
                      </div>
                    </div>
                    <span className="shrink-0 text-[11px] text-ink-muted">
                      {formatDateTime(event.createdAt)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Card>

      <details className="rounded-control border border-line bg-surface px-4 py-3 text-xs text-ink-secondary">
        <summary className="cursor-pointer font-medium text-ink">
          Always excluded capabilities
        </summary>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-ink-muted">
          {ALWAYS_EXCLUDED_SUMMARY.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </details>
    </SettingsLayout>
  );
}
