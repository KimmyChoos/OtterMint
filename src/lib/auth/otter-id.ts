import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "crypto";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { isAgentScope, type AgentScope } from "@/lib/mcp/scopes";

export const OTTER_ID_OAUTH_COOKIE = "otter_id_oauth";
export const OTTER_ID_LINK_COOKIE = "otter_id_link_pending";
export const OTTER_ID_PASSKEY_COOKIE = "otter_id_passkey_challenge";
export const OTTER_ID_STATE_TTL_MS = 10 * 60 * 1000;
export const OTTER_ID_REAUTH_MAX_AGE_MS = 5 * 60 * 1000;

export interface OtterIdConfig {
  publicUrl: string;
  internalUrl: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  nativeClientId: string;
  nativeRedirectUri: string;
  webhookSecret: string | null;
  publicOttermintUrl: string;
  redirectUri: string;
  mcpResourceUrl: string;
}

export interface NativePublicAuthConfig {
  google: {
    authorizeUrl: string;
    clientId: string;
    redirectUri: string;
  } | null;
}

export type OtterIdMemberStatus =
  | { status: "active"; member: OtterIdMemberInfo }
  | { status: "inactive" }
  | { status: "unreachable" };

export type NativeCodeExchangeResult =
  | { ok: true; sub: string; name?: string }
  | { ok: false; status: 403 | 503; reason: string };

export interface OtterIdOAuthCookiePayload {
  state: string;
  nonce: string;
  codeVerifier: string;
  intent: "login" | "link" | "reauth";
  redirect: string;
  silent?: boolean;
  userId?: string;
  sessionId?: string;
  exp: number;
}

export interface OtterIdPasskeyCookiePayload {
  challengeId: string;
  kind: "register" | "authenticate";
  sub?: string;
  userId?: string;
  redirect?: string;
  exp: number;
}

export interface OtterIdPasskeySummary {
  id: string;
  name: string | null;
  deviceType: string;
  backedUp: boolean;
  createdAt: string;
}

export interface OtterIdConnectedAppSummary {
  clientId: string;
  name: string;
  resources: { identifier: string; name: string; enabled?: boolean }[];
  scopes: string[];
  enabled: boolean;
}

export interface OtterIdLinkCookiePayload {
  sub: string;
  email: string;
  targetUserId: string;
  redirect: string;
  exp: number;
}

export interface OtterIdMemberInfo {
  active: boolean;
  owner?: boolean;
  email?: string;
  name?: string;
}

export interface VerifiedOtterIdToken {
  sub: string;
  owner: boolean;
}

export interface VerifiedOtterIdMcpToken {
  sub: string;
  clientId: string;
  jti: string;
  iat: number;
  exp: number;
  scopes: AgentScope[];
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
let ephemeralDevKey: Buffer | null = null;

export function clearOtterIdJwksCache(): void {
  jwksCache.clear();
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function isValidHttpUrl(raw: string | undefined): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function resolvePublicOttermintOrigin(): string | null {
  const configured = process.env.OTTERMINT_PUBLIC_URL?.trim();
  if (configured) {
    if (!isValidHttpUrl(configured)) return null;
    return new URL(configured).origin;
  }

  if (process.env.NODE_ENV !== "production") {
    return "http://localhost:3000";
  }

  const plaidRedirect = process.env.PLAID_REDIRECT_URI?.trim();
  if (isValidHttpUrl(plaidRedirect)) {
    return new URL(plaidRedirect).origin;
  }

  return null;
}

/**
 * Reads Otter ID configuration dynamically from process.env so tests and
 * deployments can enable or disable it without module reloads.
 * Never derives redirect_uri or MCP audience from an unvalidated Host header.
 */
export function getOtterIdConfig(): OtterIdConfig | null {
  const publicUrlRaw = process.env.OTTER_ID_URL?.trim();
  const clientSecret = process.env.OTTERMINT_OIDC_CLIENT_SECRET?.trim();
  if (!isValidHttpUrl(publicUrlRaw) || !clientSecret) {
    return null;
  }

  const internalUrlRaw = process.env.OTTER_ID_INTERNAL_URL?.trim();
  const internalUrl = internalUrlRaw
    ? isValidHttpUrl(internalUrlRaw)
      ? stripTrailingSlash(internalUrlRaw)
      : null
    : stripTrailingSlash(publicUrlRaw);
  if (!internalUrl) {
    return null;
  }

  const publicOttermintUrl = resolvePublicOttermintOrigin();
  if (!publicOttermintUrl) {
    return null;
  }

  const publicUrl = stripTrailingSlash(publicUrlRaw);
  const clientId =
    process.env.OTTERMINT_OIDC_CLIENT_ID?.trim() || "ottermint-service";
  const nativeClientId =
    process.env.OTTERMINT_NATIVE_CLIENT_ID?.trim() || "ottermint-ios";
  const nativeRedirectUri =
    process.env.OTTERMINT_NATIVE_REDIRECT_URI?.trim() || "ottermint://auth";
  const webhookSecret = process.env.OTTERMINT_WEBHOOK_SECRET?.trim() || null;

  return {
    publicUrl,
    internalUrl,
    issuer: `${publicUrl}/api/auth`,
    clientId,
    clientSecret,
    nativeClientId,
    nativeRedirectUri,
    webhookSecret,
    publicOttermintUrl,
    redirectUri: `${publicOttermintUrl}/api/auth/otter-id/callback`,
    mcpResourceUrl: `${publicOttermintUrl}/api/mcp`,
  };
}

export function getNativePublicAuthConfig(): NativePublicAuthConfig {
  const config = getOtterIdConfig();
  if (!config) {
    return { google: null };
  }
  return {
    google: {
      authorizeUrl: `${config.publicUrl}/api/auth/oauth2/authorize`,
      clientId: config.nativeClientId,
      redirectUri: config.nativeRedirectUri,
    },
  };
}

export function verifyWebhookSecret(token: string | null | undefined): boolean {
  const config = getOtterIdConfig();
  if (!config?.webhookSecret || !token) {
    return false;
  }
  const expected = createHash("sha256").update(config.webhookSecret, "utf8").digest();
  const actual = createHash("sha256").update(token, "utf8").digest();
  return timingSafeEqual(actual, expected);
}

export function isOtterIdEnabled(): boolean {
  return getOtterIdConfig() !== null;
}

export function sanitizeRelativeRedirect(
  raw: string | null | undefined
): string {
  if (typeof raw !== "string" || raw.length === 0) return "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) {
    return "/";
  }
  return raw;
}

export function createPkcePair(): {
  codeVerifier: string;
  codeChallenge: string;
} {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256")
    .update(codeVerifier, "utf8")
    .digest("base64url");
  return { codeVerifier, codeChallenge };
}

export function randomToken(bytes = 24): string {
  return randomBytes(bytes).toString("base64url");
}

function getCookieKey(): Buffer {
  const hex = process.env.ENCRYPTION_KEY;
  if (hex && /^[0-9a-f]{64}$/i.test(hex)) {
    return createHash("sha256")
      .update(Buffer.from(hex, "hex"))
      .update("otter-id-cookie-v1")
      .digest();
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "ENCRYPTION_KEY must be a 64-character hex string in production"
    );
  }
  if (!ephemeralDevKey) {
    ephemeralDevKey = randomBytes(32);
  }
  return ephemeralDevKey;
}

export function sealCookiePayload<T extends { exp: number }>(
  payload: T
): string {
  const key = getCookieKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

export function unsealCookiePayload<T extends { exp: number }>(
  raw: string | undefined
): T | null {
  if (!raw) return null;
  const parts = raw.split(".");
  if (parts.length !== 3) return null;
  try {
    const key = getCookieKey();
    const iv = Buffer.from(parts[0], "base64url");
    const tag = Buffer.from(parts[1], "base64url");
    const ciphertext = Buffer.from(parts[2], "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key, iv, {
      authTagLength: 16,
    });
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
    const parsed = JSON.parse(plaintext) as T;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof parsed.exp !== "number" ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function getJwks(internalUrl: string) {
  const jwksUrl = `${internalUrl}/api/auth/jwks`;
  let remote = jwksCache.get(jwksUrl);
  if (!remote) {
    remote = createRemoteJWKSet(new URL(jwksUrl));
    jwksCache.set(jwksUrl, remote);
  }
  return remote;
}

function basicAuthHeader(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString("base64")}`;
}

export async function exchangeOtterIdAuthorizationCode(input: {
  code: string;
  codeVerifier: string;
}): Promise<{ idToken: string; accessToken?: string } | null> {
  const config = getOtterIdConfig();
  if (!config) return null;

  try {
    const response = await fetch(`${config.internalUrl}/api/auth/oauth2/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: basicAuthHeader(config.clientId, config.clientSecret),
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: input.code,
        redirect_uri: config.redirectUri,
        code_verifier: input.codeVerifier,
      }),
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      id_token?: unknown;
      access_token?: unknown;
    };
    if (typeof body.id_token !== "string" || body.id_token.length === 0) {
      return null;
    }
    return {
      idToken: body.id_token,
      accessToken:
        typeof body.access_token === "string" ? body.access_token : undefined,
    };
  } catch {
    return null;
  }
}

export async function verifyOtterIdToken(
  idToken: string,
  expectedNonce: string
): Promise<VerifiedOtterIdToken | null> {
  const config = getOtterIdConfig();
  if (!config) return null;

  try {
    const { payload } = await jwtVerify(idToken, getJwks(config.internalUrl), {
      issuer: config.issuer,
      audience: config.clientId,
    });
    if (payload.nonce !== expectedNonce) return null;
    if (typeof payload.sub !== "string" || payload.sub.length === 0) {
      return null;
    }

    return {
      sub: payload.sub,
      owner: payload["https://otter.id/owner"] === true,
    };
  } catch {
    return null;
  }
}

export async function fetchOtterIdMemberStatus(
  sub: string
): Promise<OtterIdMemberStatus> {
  const config = getOtterIdConfig();
  if (!config || !sub || sub === "." || sub === ".." || sub.includes("/")) {
    return { status: "inactive" };
  }

  try {
    const response = await fetch(
      `${config.internalUrl}/api/household/member/${encodeURIComponent(sub)}`,
      {
        method: "GET",
        headers: {
          authorization: basicAuthHeader(config.clientId, config.clientSecret),
          accept: "application/json",
        },
        signal: AbortSignal.timeout(3000),
        cache: "no-store",
      }
    );
    if (!response.ok) {
      return { status: "unreachable" };
    }
    const body = (await response.json()) as {
      active?: unknown;
      owner?: unknown;
      email?: unknown;
      name?: unknown;
    };
    if (body.active !== true) {
      return { status: "inactive" };
    }
    return {
      status: "active",
      member: {
        active: true,
        owner: body.owner === true,
        email:
          typeof body.email === "string" && body.email.includes("@")
            ? body.email.trim().toLowerCase()
            : undefined,
        name:
          typeof body.name === "string" && body.name.trim().length > 0
            ? body.name.trim()
            : undefined,
      },
    };
  } catch {
    return { status: "unreachable" };
  }
}

export async function fetchOtterIdMember(
  sub: string
): Promise<OtterIdMemberInfo> {
  const result = await fetchOtterIdMemberStatus(sub);
  return result.status === "active" ? result.member : { active: false };
}

export async function exchangeNativeOtterIdCode(input: {
  code: string;
  codeVerifier: string;
}): Promise<NativeCodeExchangeResult> {
  const config = getOtterIdConfig();
  if (!config) {
    return { ok: false, status: 503, reason: "otter_id_not_configured" };
  }

  let body: { id_token?: unknown };
  try {
    const response = await fetch(`${config.internalUrl}/api/auth/oauth2/token`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: config.nativeClientId,
        redirect_uri: config.nativeRedirectUri,
        code: input.code,
        code_verifier: input.codeVerifier,
      }),
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      return { ok: false, status: 403, reason: "token_exchange_failed" };
    }
    if (!response.ok) {
      return { ok: false, status: 503, reason: "otter_id_unreachable" };
    }
    body = (await response.json()) as { id_token?: unknown };
  } catch {
    return { ok: false, status: 503, reason: "otter_id_unreachable" };
  }

  if (typeof body.id_token !== "string" || body.id_token.length === 0) {
    return { ok: false, status: 403, reason: "missing_id_token" };
  }

  try {
    const { payload, protectedHeader } = await jwtVerify(
      body.id_token,
      getJwks(config.internalUrl),
      {
        issuer: config.issuer,
        audience: config.nativeClientId,
        algorithms: ["EdDSA"],
      }
    );
    if (protectedHeader.alg !== "EdDSA") {
      return { ok: false, status: 403, reason: "id_token_invalid" };
    }
    if (typeof payload.sub !== "string" || payload.sub.length === 0) {
      return { ok: false, status: 403, reason: "id_token_invalid" };
    }
    const name =
      typeof payload.name === "string" && payload.name.trim().length > 0
        ? payload.name.trim().slice(0, 80)
        : undefined;
    return { ok: true, sub: payload.sub, name };
  } catch {
    return { ok: false, status: 403, reason: "id_token_invalid" };
  }
}

function extractClientId(payload: JWTPayload): string | null {
  if (typeof payload.azp === "string" && payload.azp.length > 0) {
    return payload.azp;
  }
  if (typeof payload.client_id === "string" && payload.client_id.length > 0) {
    return payload.client_id;
  }
  return null;
}

export async function verifyOtterIdMcpAccessToken(
  rawJwt: string
): Promise<VerifiedOtterIdMcpToken | null> {
  const config = getOtterIdConfig();
  if (!config) return null;

  let payload: JWTPayload;
  try {
    const verified = await jwtVerify(rawJwt, getJwks(config.internalUrl), {
      issuer: config.issuer,
      audience: config.mcpResourceUrl,
    });
    payload = verified.payload;
  } catch {
    return null;
  }

  const sub = typeof payload.sub === "string" ? payload.sub : "";
  const jti = typeof payload.jti === "string" ? payload.jti : "";
  const iat = typeof payload.iat === "number" && Number.isFinite(payload.iat) ? payload.iat : NaN;
  const exp = typeof payload.exp === "number" && Number.isFinite(payload.exp) ? payload.exp : NaN;
  const clientId = extractClientId(payload) ?? "";

  if (!sub || !jti || !clientId || Number.isNaN(iat) || Number.isNaN(exp)) {
    return null;
  }

  const rawScopes =
    typeof payload.scope === "string"
      ? payload.scope.split(/\s+/).filter(Boolean)
      : [];
  const scopes = rawScopes.filter(isAgentScope);
  if (scopes.length === 0) {
    return null;
  }

  // Fail closed on revocation check errors or inactive grants.
  try {
    const checkRes = await fetch(`${config.internalUrl}/api/grants/check`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: basicAuthHeader(config.clientId, config.clientSecret),
      },
      body: JSON.stringify({ sub, clientId, resource: config.mcpResourceUrl, jti, iat }),
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    if (!checkRes.ok) return null;
    const body = (await checkRes.json()) as { active?: unknown };
    if (body.active !== true) return null;
  } catch {
    return null;
  }

  return { sub, clientId, jti, iat, exp, scopes };
}

export async function listOtterIdPasskeys(
  sub: string
): Promise<OtterIdPasskeySummary[] | null> {
  const config = getOtterIdConfig();
  if (!config || !sub) return null;
  try {
    const res = await fetch(
      `${config.internalUrl}/api/passkeys/user/${encodeURIComponent(sub)}`,
      {
        headers: {
          authorization: basicAuthHeader(config.clientId, config.clientSecret),
          accept: "application/json",
        },
        signal: AbortSignal.timeout(3000),
        cache: "no-store",
      }
    );
    if (!res.ok) return null;
    const body = (await res.json()) as { passkeys?: OtterIdPasskeySummary[] };
    return Array.isArray(body.passkeys) ? body.passkeys : [];
  } catch {
    return null;
  }
}

export async function deleteOtterIdPasskey(
  sub: string,
  passkeyId: string
): Promise<boolean> {
  const config = getOtterIdConfig();
  if (!config || !sub || !passkeyId) return false;
  try {
    const res = await fetch(
      `${config.internalUrl}/api/passkeys/user/${encodeURIComponent(sub)}/${encodeURIComponent(passkeyId)}`,
      {
        method: "DELETE",
        headers: {
          authorization: basicAuthHeader(config.clientId, config.clientSecret),
        },
        signal: AbortSignal.timeout(3000),
        cache: "no-store",
      }
    );
    if (!res.ok) return false;
    const body = (await res.json()) as { ok?: unknown };
    return body.ok === true;
  } catch {
    return false;
  }
}

export async function startOtterIdPasskeyRegistration(input: {
  sub: string;
  origin: string;
  name?: string;
}): Promise<{ challengeId: string; options: unknown } | null> {
  const config = getOtterIdConfig();
  if (!config) return null;
  try {
    const res = await fetch(`${config.internalUrl}/api/passkeys/register/options`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: basicAuthHeader(config.clientId, config.clientSecret),
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { challengeId?: unknown; options?: unknown };
    if (typeof body.challengeId !== "string" || !body.options) return null;
    return { challengeId: body.challengeId, options: body.options };
  } catch {
    return null;
  }
}

export async function verifyOtterIdPasskeyRegistration(input: {
  sub: string;
  challengeId: string;
  origin: string;
  name?: string;
  response: unknown;
}): Promise<{ ok: true; passkey: OtterIdPasskeySummary } | null> {
  const config = getOtterIdConfig();
  if (!config) return null;
  try {
    const res = await fetch(`${config.internalUrl}/api/passkeys/register/verify`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: basicAuthHeader(config.clientId, config.clientSecret),
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { ok?: unknown; passkey?: OtterIdPasskeySummary };
    if (body.ok !== true || !body.passkey) return null;
    return { ok: true, passkey: body.passkey };
  } catch {
    return null;
  }
}

export async function startOtterIdPasskeyAuthentication(input: {
  origin: string;
  sub?: string;
}): Promise<{ challengeId: string; options: unknown } | null> {
  const config = getOtterIdConfig();
  if (!config) return null;
  try {
    const res = await fetch(`${config.internalUrl}/api/passkeys/authenticate/options`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: basicAuthHeader(config.clientId, config.clientSecret),
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { challengeId?: unknown; options?: unknown };
    if (typeof body.challengeId !== "string" || !body.options) return null;
    return { challengeId: body.challengeId, options: body.options };
  } catch {
    return null;
  }
}

export async function verifyOtterIdPasskeyAuthentication(input: {
  challengeId: string;
  origin: string;
  response: unknown;
  expectedSub?: string;
}): Promise<{ ok: true; sub: string; member: OtterIdMemberInfo } | null> {
  const config = getOtterIdConfig();
  if (!config) return null;
  try {
    const res = await fetch(`${config.internalUrl}/api/passkeys/authenticate/verify`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: basicAuthHeader(config.clientId, config.clientSecret),
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      ok?: unknown;
      sub?: unknown;
      member?: OtterIdMemberInfo;
    };
    if (body.ok !== true || typeof body.sub !== "string" || !body.member?.active) {
      return null;
    }
    return { ok: true, sub: body.sub, member: body.member };
  } catch {
    return null;
  }
}

export async function listOtterIdGrants(
  sub: string
): Promise<OtterIdConnectedAppSummary[] | null> {
  const config = getOtterIdConfig();
  if (!config || !sub) return null;
  try {
    const res = await fetch(
      `${config.internalUrl}/api/grants/${encodeURIComponent(sub)}`,
      {
        headers: {
          authorization: basicAuthHeader(config.clientId, config.clientSecret),
          accept: "application/json",
        },
        signal: AbortSignal.timeout(3000),
        cache: "no-store",
      }
    );
    if (!res.ok) return null;
    const body = (await res.json()) as { apps?: OtterIdConnectedAppSummary[] };
    return Array.isArray(body.apps) ? body.apps : [];
  } catch {
    return null;
  }
}

export async function setOtterIdGrant(input: {
  sub: string;
  clientId: string;
  resource?: string;
  enabled: boolean;
}): Promise<boolean> {
  const config = getOtterIdConfig();
  if (!config || !input.sub || !input.clientId) return false;
  try {
    const res = await fetch(
      `${config.internalUrl}/api/grants/${encodeURIComponent(input.sub)}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: basicAuthHeader(config.clientId, config.clientSecret),
        },
        body: JSON.stringify({
          clientId: input.clientId,
          ...(input.resource ? { resource: input.resource } : {}),
          enabled: input.enabled,
        }),
        signal: AbortSignal.timeout(3000),
        cache: "no-store",
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

export function buildRedirectUrl(
  baseOrigin: string,
  relativePath: string,
  params?: Record<string, string>
): URL {
  const safePath = sanitizeRelativeRedirect(relativePath);
  const url = new URL(safePath, baseOrigin);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, v);
    }
  }
  return url;
}
