const DEFAULT_MAX_BODY_BYTES = 65_536;
const MIN_BODY_BYTES = 1_024;
const MAX_BODY_BYTES = 1_048_576;

export function isMcpEnabled(): boolean {
  return process.env.MCP_ENABLED === "true";
}

export function isMcpWritesEnabled(): boolean {
  return process.env.MCP_WRITES_ENABLED === "true";
}

export function getMcpMaxBodyBytes(): number {
  const raw = process.env.MCP_MAX_BODY_BYTES;
  if (!raw) return DEFAULT_MAX_BODY_BYTES;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_MAX_BODY_BYTES;
  return Math.min(MAX_BODY_BYTES, Math.max(MIN_BODY_BYTES, parsed));
}

function normalizeHostEntry(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * Allowed Host header values (lowercased, with optional port).
 *
 * - If `MCP_ALLOWED_HOSTS` is configured (comma-separated), only those hosts
 *   are accepted.
 * - Otherwise in development/test, localhost, 127.0.0.1, and [::1] are allowed
 *   on any port.
 * - Otherwise in production, derive the host from `PLAID_REDIRECT_URI` if valid;
 *   if neither is set, return an empty list (fail closed).
 */
export function getAllowedMcpHosts(): string[] {
  const configured = process.env.MCP_ALLOWED_HOSTS;
  if (configured !== undefined && configured.trim().length > 0) {
    return configured
      .split(",")
      .map(normalizeHostEntry)
      .filter((entry) => entry.length > 0);
  }

  if (process.env.NODE_ENV !== "production") {
    return ["localhost", "127.0.0.1", "[::1]"];
  }

  const redirectUri = process.env.PLAID_REDIRECT_URI;
  if (redirectUri) {
    try {
      const parsed = new URL(redirectUri);
      if (parsed.host) return [parsed.host.toLowerCase()];
    } catch {
      return [];
    }
  }

  return [];
}

function stripPort(host: string): string {
  const lower = host.trim().toLowerCase();
  if (lower.startsWith("[")) {
    const closeBracket = lower.indexOf("]");
    return closeBracket === -1 ? lower : lower.slice(0, closeBracket + 1);
  }
  const colon = lower.indexOf(":");
  return colon === -1 ? lower : lower.slice(0, colon);
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function normalizeHostForComparison(
  hostHeader: string,
  proto?: string | null
): string {
  const lower = hostHeader.trim().toLowerCase();
  const normalizedProto = proto?.split(",")[0].trim().toLowerCase() ?? "";
  if (
    (normalizedProto === "https" || normalizedProto === "https:") &&
    lower.endsWith(":443")
  ) {
    return lower.slice(0, -4);
  }
  if (
    (normalizedProto === "http" || normalizedProto === "http:") &&
    lower.endsWith(":80")
  ) {
    return lower.slice(0, -3);
  }
  return lower;
}

export function isAllowedMcpHost(
  hostHeader: string | null,
  proto?: string | null
): boolean {
  if (!hostHeader || hostHeader.trim().length === 0) return false;
  const rawHost = hostHeader.trim().toLowerCase();
  // Reject whitespace or slashes inside Host header
  if (/[\s/@]/.test(rawHost)) return false;
  const host = normalizeHostForComparison(rawHost, proto);

  const allowed = getAllowedMcpHosts();
  if (allowed.length === 0) return false;

  const hasExplicitConfig = Boolean(
    process.env.MCP_ALLOWED_HOSTS && process.env.MCP_ALLOWED_HOSTS.trim().length > 0
  );

  for (const entry of allowed) {
    const normalizedEntry = normalizeHostForComparison(entry, proto);
    if (rawHost === entry || host === normalizedEntry) return true;
    // In dev/test without explicit MCP_ALLOWED_HOSTS, allow loopback on any port.
    if (
      !hasExplicitConfig &&
      process.env.NODE_ENV !== "production" &&
      LOOPBACK_HOSTS.has(entry) &&
      stripPort(host) === entry
    ) {
      return true;
    }
  }

  return false;
}

export function validateMcpHostAndOrigin(request: Request):
  | { ok: true }
  | { ok: false; error: string } {
  const hostHeader = request.headers.get("host");
  const protoHeader = request.headers.get("x-forwarded-proto");
  if (!isAllowedMcpHost(hostHeader, protoHeader)) {
    return { ok: false, error: "Host is not allowed for MCP access" };
  }
  const host = normalizeHostForComparison(hostHeader!, protoHeader);

  const origin = request.headers.get("origin");
  if (origin !== null) {
    let originUrl: URL;
    try {
      originUrl = new URL(origin);
    } catch {
      return { ok: false, error: "Invalid Origin header" };
    }
    const originHost = normalizeHostForComparison(
      originUrl.host,
      originUrl.protocol
    );
    if (
      (originUrl.protocol !== "https:" && originUrl.protocol !== "http:") ||
      originHost !== host
    ) {
      return { ok: false, error: "Cross-origin MCP request blocked" };
    }
    if (
      protoHeader &&
      originUrl.protocol !== `${protoHeader.split(",")[0].trim().toLowerCase()}:`
    ) {
      return { ok: false, error: "Cross-origin MCP request blocked" };
    }
  }

  const referer = request.headers.get("referer");
  if (referer !== null && origin === null) {
    let refererUrl: URL;
    try {
      refererUrl = new URL(referer);
    } catch {
      return { ok: false, error: "Invalid Referer header" };
    }
    const refererHost = normalizeHostForComparison(
      refererUrl.host,
      refererUrl.protocol
    );
    if (refererHost !== host) {
      return { ok: false, error: "Cross-origin MCP request blocked" };
    }
  }

  return { ok: true };
}
