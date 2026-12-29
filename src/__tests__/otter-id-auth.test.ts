// @vitest-environment node
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { TOTP } from "otpauth";

const {
  mockDbExecute,
  mockCreateSession,
  mockVerifyPassword,
  mockGetUserId,
  mockDecrypt,
  mockWithUser,
  mockRecordEvent,
  mockLogAuthEvent,
} = vi.hoisted(() => ({
  mockDbExecute: vi.fn(),
  mockCreateSession: vi.fn(),
  mockVerifyPassword: vi.fn(),
  mockGetUserId: vi.fn(),
  mockDecrypt: vi.fn(),
  mockWithUser: vi.fn(),
  mockRecordEvent: vi.fn(),
  mockLogAuthEvent: vi.fn(),
}));

const AUTH_ERROR = new Error("AUTH_ERROR");

vi.mock("@/lib/db", () => ({
  db: { execute: mockDbExecute },
}));

vi.mock("@/lib/db/with-user", () => ({
  withUser: mockWithUser,
}));

vi.mock("@/lib/auth/session", () => ({
  createSession: mockCreateSession,
  SESSION_DURATION_MS: 30 * 24 * 60 * 60 * 1000,
  MFA_PENDING_DURATION_MS: 10 * 60 * 1000,
}));

vi.mock("@/lib/auth/password", () => ({
  verifyPassword: mockVerifyPassword,
  hashPassword: vi.fn(),
}));

vi.mock("@/lib/auth/get-user-id", () => ({
  getUserId: mockGetUserId,
  isAuthError: (e: unknown) => e === AUTH_ERROR,
}));

vi.mock("@/lib/crypto", () => ({
  decrypt: mockDecrypt,
}));

vi.mock("@/lib/mcp/activity", () => ({
  recordAgentTokenEvent: mockRecordEvent,
}));

vi.mock("@/lib/logging", () => ({
  logServerError: vi.fn(),
  logAuthEvent: mockLogAuthEvent,
}));

import { GET as configGet } from "@/app/api/auth/otter-id/config/route";
import { GET as startGet } from "@/app/api/auth/otter-id/start/route";
import { GET as callbackGet } from "@/app/api/auth/otter-id/callback/route";
import { POST as linkPost } from "@/app/api/auth/otter-id/link/route";
import { POST as loginPost } from "@/app/api/auth/login/route";
import {
  clearOtterIdJwksCache,
  OTTER_ID_LINK_COOKIE,
  OTTER_ID_OAUTH_COOKIE,
  sealCookiePayload,
  type OtterIdLinkCookiePayload,
  type OtterIdOAuthCookiePayload,
} from "@/lib/auth/otter-id";
import { authenticateMcpBearer } from "@/lib/mcp/auth";
import { verifyOwnerReauth } from "@/lib/mcp/tokens";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_ID = "550e8400-e29b-41d4-a716-446655440000";
const CLIENT_SECRET = "test-ottermint-oidc-secret";
const TOTP_SECRET = "JBSWY3DPEHPK3PXP";

let keyPair: { publicKey: CryptoKey; privateKey: CryptoKey };
let publicJwk: JWK;
let mockOtterIdServer: Server;
let mockOtterIdBase = "";
let nextIdToken = "";
let nextMemberResponse: Record<string, unknown> = {
  active: true,
  owner: false,
  email: "sam@example.test",
  name: "Sam Mercer",
};
let nextGrantActive = true;
const savedEnv: NodeJS.ProcessEnv = { ...process.env };

function cookieHeader(map: Record<string, string>): string {
  return Object.entries(map)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

async function signJwt(claims: Record<string, unknown>, opts?: { iss?: string; aud?: string; expOffsetSec?: number }) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test-kid-1" })
    .setIssuedAt(now)
    .setExpirationTime(now + (opts?.expOffsetSec ?? 300))
    .setIssuer(opts?.iss ?? `${mockOtterIdBase}/api/auth`)
    .setAudience(opts?.aud ?? "ottermint-web")
    .sign(keyPair.privateKey);
}

beforeAll(async () => {
  keyPair = await generateKeyPair("EdDSA");
  publicJwk = await exportJWK(keyPair.publicKey);
  publicJwk.kid = "test-kid-1";
  publicJwk.use = "sig";
  publicJwk.alg = "EdDSA";

  mockOtterIdServer = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/auth/jwks") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ keys: [publicJwk] }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/auth/oauth2/token") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id_token: nextIdToken, access_token: "unused" }));
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/household/member/")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(nextMemberResponse));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/grants/check") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ active: nextGrantActive }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) =>
    mockOtterIdServer.listen(0, "127.0.0.1", resolve)
  );
  const addr = mockOtterIdServer.address();
  if (!addr || typeof addr === "string") throw new Error("mock server failed");
  mockOtterIdBase = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    mockOtterIdServer.close((err) => (err ? reject(err) : resolve()))
  );
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
});

beforeEach(() => {
  vi.clearAllMocks();
  clearOtterIdJwksCache();
  process.env.OTTER_ID_URL = mockOtterIdBase;
  process.env.OTTER_ID_INTERNAL_URL = mockOtterIdBase;
  process.env.OTTERMINT_OIDC_CLIENT_ID = "ottermint-web";
  process.env.OTTERMINT_OIDC_CLIENT_SECRET = CLIENT_SECRET;
  process.env.OTTERMINT_PUBLIC_URL = "http://localhost:3000";
  process.env.ENCRYPTION_KEY = "0".repeat(64);
  nextMemberResponse = {
    active: true,
    owner: false,
    email: "sam@example.test",
    name: "Sam Mercer",
  };
  nextGrantActive = true;
  mockDbExecute.mockResolvedValue([]);
  mockCreateSession.mockResolvedValue(SESSION_ID);
  mockVerifyPassword.mockResolvedValue(true);
  mockGetUserId.mockResolvedValue(USER_ID);
  mockDecrypt.mockReturnValue(TOTP_SECRET);
  mockRecordEvent.mockResolvedValue(undefined);
});

describe("Otter ID browser OIDC flows", () => {
  it("reports enabled config and builds start redirects for google and silent SSO", async () => {
    const cfg = await (await configGet()).json();
    expect(cfg).toEqual({
      enabled: true,
    });

    const googleRes = await startGet(
      new NextRequest(
        "http://localhost:3000/api/auth/otter-id/start?intent=login&redirect=/settings/profile"
      )
    );
    expect(googleRes.status).toBe(302);
    const googleUrl = new URL(googleRes.headers.get("location")!);
    expect(googleUrl.searchParams.get("method")).toBeNull();
    expect(googleUrl.searchParams.get("prompt")).toBeNull();
    expect(googleUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(googleUrl.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3000/api/auth/otter-id/callback"
    );
    expect(googleRes.cookies.get(OTTER_ID_OAUTH_COOKIE)?.value).toBeTruthy();

    const silentRes = await startGet(
      new NextRequest(
        "http://localhost:3000/api/auth/otter-id/start?intent=login&prompt=none"
      )
    );
    expect(new URL(silentRes.headers.get("location")!).searchParams.get("prompt")).toBe(
      "none"
    );

    const silentCookie = silentRes.cookies.get(OTTER_ID_OAUTH_COOKIE)?.value;
    const silentCb = await callbackGet(
      new NextRequest(
        "http://localhost:3000/api/auth/otter-id/callback?error=login_required",
        { headers: { cookie: cookieHeader({ [OTTER_ID_OAUTH_COOKIE]: silentCookie ?? "" }) } }
      )
    );
    expect(silentCb.status).toBe(302);
    expect(silentCb.headers.get("location")).toBe(
      "http://localhost:3000/login?sso=none"
    );
  });

  it("auto-provisions a new member and preserves MFA for existing linked MFA accounts", async () => {
    const oauthState = sealCookiePayload<OtterIdOAuthCookiePayload>({
      state: "st-1",
      nonce: "n-1",
      codeVerifier: "verifier-1",
      intent: "login",
      redirect: "/dashboard",
      exp: Date.now() + 60_000,
    });
    nextIdToken = await signJwt({
      sub: "oid-sam",
      email: "sam@example.test",
      email_verified: true,
      name: "Sam Mercer",
      nonce: "n-1",
    });

    // 1. New user (lookup empty -> create_otter_id_user)
    mockDbExecute
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: USER_ID, email: "sam@example.test", display_name: "Sam Mercer", mfa_enabled: false },
      ]);

    const newRes = await callbackGet(
      new NextRequest(
        "http://localhost:3000/api/auth/otter-id/callback?code=c1&state=st-1",
        { headers: { cookie: cookieHeader({ [OTTER_ID_OAUTH_COOKIE]: oauthState }) } }
      )
    );
    expect(newRes.status).toBe(302);
    expect(new URL(newRes.headers.get("location")!).pathname).toBe("/dashboard");
    expect(newRes.cookies.get("session_id")?.value).toBe(SESSION_ID);

    // 2. Existing linked user with MFA enabled must land in mfa_pending
    mockDbExecute.mockResolvedValueOnce([
      {
        match_kind: "sub",
        id: USER_ID,
        email: "alex@example.test",
        display_name: "Alex",
        mfa_enabled: true,
        has_password: false,
        otter_id_sub: "oid-alex",
      },
    ]);
    nextIdToken = await signJwt({
      sub: "oid-alex",
      email: "alex@example.test",
      email_verified: true,
      name: "Alex",
      nonce: "n-1",
    });
    const mfaRes = await callbackGet(
      new NextRequest(
        "http://localhost:3000/api/auth/otter-id/callback?code=c2&state=st-1",
        { headers: { cookie: cookieHeader({ [OTTER_ID_OAUTH_COOKIE]: oauthState }) } }
      )
    );
    expect(mfaRes.status).toBe(302);
    expect(new URL(mfaRes.headers.get("location")!).pathname).toBe(
      "/auth/mfa-verify"
    );
    expect(mfaRes.cookies.get("mfa_pending")?.value).toBe(SESSION_ID);
    expect(mfaRes.cookies.get("session_id")?.value).toBe("");
  });

  it("refuses auto-linking on email collision and requires password + MFA on /api/auth/otter-id/link", async () => {
    const oauthState = sealCookiePayload<OtterIdOAuthCookiePayload>({
      state: "st-col",
      nonce: "n-col",
      codeVerifier: "verifier-col",
      intent: "login",
      redirect: "/",
      exp: Date.now() + 60_000,
    });
    nextIdToken = await signJwt({
      sub: "oid-alex",
      email: "alex@example.test",
      email_verified: true,
      name: "Alex",
      nonce: "n-col",
    });
    mockDbExecute.mockResolvedValueOnce([
      {
        match_kind: "email_collision",
        id: USER_ID,
        email: "alex@example.test",
        display_name: "Alex",
        mfa_enabled: true,
        has_password: true,
        otter_id_sub: null,
      },
    ]);

    const colRes = await callbackGet(
      new NextRequest(
        "http://localhost:3000/api/auth/otter-id/callback?code=c3&state=st-col",
        { headers: { cookie: cookieHeader({ [OTTER_ID_OAUTH_COOKIE]: oauthState }) } }
      )
    );
    expect(colRes.status).toBe(302);
    const loc = new URL(colRes.headers.get("location")!);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("link")).toBe("otter-id");
    expect(colRes.cookies.get("session_id")).toBeUndefined();
    const linkCookie = colRes.cookies.get(OTTER_ID_LINK_COOKIE)?.value;
    expect(linkCookie).toBeTruthy();

    // Missing MFA code returns 403 { mfaRequired: true }
    mockDbExecute.mockResolvedValueOnce([
      {
        id: USER_ID,
        password_hash: "bcrypt-hash",
        display_name: "Alex",
        email: "alex@example.test",
        mfa_enabled: true,
        failed_login_attempts: 0,
        locked_until: null,
      },
    ]);
    const needMfaRes = await linkPost(
      new NextRequest("http://localhost:3000/api/auth/otter-id/link", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookieHeader({ [OTTER_ID_LINK_COOKIE]: linkCookie! }),
        },
        body: JSON.stringify({ password: "correct-password" }),
      })
    );
    expect(needMfaRes.status).toBe(403);
    expect((await needMfaRes.json()).mfaRequired).toBe(true);

    // Valid password + valid TOTP links the account and issues a session cookie
    const validCode = new TOTP({ issuer: "OtterMint", secret: TOTP_SECRET }).generate();
    mockDbExecute
      .mockResolvedValueOnce([
        {
          id: USER_ID,
          password_hash: "bcrypt-hash",
          display_name: "Alex",
          email: "alex@example.test",
          mfa_enabled: true,
          failed_login_attempts: 0,
          locked_until: null,
        },
      ])
      .mockResolvedValueOnce([{ user_id: USER_ID, totp_secret: "enc", recovery_codes: null }])
      .mockResolvedValueOnce([]); // link_user_otter_id

    const okLink = await linkPost(
      new NextRequest("http://localhost:3000/api/auth/otter-id/link", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookieHeader({
            [OTTER_ID_LINK_COOKIE]: sealCookiePayload<OtterIdLinkCookiePayload>({
              sub: "oid-alex",
              email: "alex@example.test",
              targetUserId: USER_ID,
              redirect: "/",
              exp: Date.now() + 60_000,
            }),
          }),
        },
        body: JSON.stringify({ password: "correct-password", code: validCode }),
      })
    );
    expect(okLink.status).toBe(200);
    expect(okLink.cookies.get("session_id")?.value).toBe(SESSION_ID);
    expect(okLink.cookies.get(OTTER_ID_LINK_COOKIE)?.value).toBe("");
  });

  it("rejects inactive members, mismatched state, and passwordless password-login attempts cleanly", async () => {
    const oauthState = sealCookiePayload<OtterIdOAuthCookiePayload>({
      state: "expected-state",
      nonce: "n-2",
      codeVerifier: "v-2",
      intent: "login",
      redirect: "/",
      exp: Date.now() + 60_000,
    });
    const badState = await callbackGet(
      new NextRequest(
        "http://localhost:3000/api/auth/otter-id/callback?code=c&state=wrong",
        { headers: { cookie: cookieHeader({ [OTTER_ID_OAUTH_COOKIE]: oauthState }) } }
      )
    );
    expect(new URL(badState.headers.get("location")!).searchParams.get("error")).toBe(
      "otter_id_failed"
    );

    const errorMappings: Array<[string, string]> = [
      [
        "error=access_denied&state=expected-state&error_description=Only+accounts+on+this+household%27s+list+can+use+Otter.",
        "not_authorized",
      ],
      [
        "error=access_denied&state=expected-state&error_description=This+Google+account+domain+is+not+allowed+for+this+household.",
        "domain_not_allowed",
      ],
      [
        "error=access_denied&state=expected-state&error_description=Your+Google+email+address+must+be+verified+before+signing+in.",
        "email_unverified",
      ],
      [
        "error=access_denied&state=expected-state&error_description=Google+did+not+complete+sign-in+for+this+account.",
        "google_refused",
      ],
      [
        "error=access_denied&state=expected-state&error_description=Google+sign-in+expired+or+could+not+be+verified.",
        "otter_id_expired",
      ],
      [
        "error=server_error&state=expected-state",
        "otter_id_failed",
      ],
      [
        "error=access_denied&state=wrong-state&error_description=This+Google+account+domain+is+not+allowed.",
        "otter_id_failed",
      ],
    ];
    for (const [qs, expectedCode] of errorMappings) {
      const errRes = await callbackGet(
        new NextRequest(`http://localhost:3000/api/auth/otter-id/callback?${qs}`, {
          headers: { cookie: cookieHeader({ [OTTER_ID_OAUTH_COOKIE]: oauthState }) },
        })
      );
      expect(errRes.status).toBe(302);
      expect(new URL(errRes.headers.get("location")!).searchParams.get("error")).toBe(
        expectedCode
      );
    }
    expect(mockLogAuthEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "oauth.callback", outcome: "denied", reason: "google_refused" })
    );
    expect(mockLogAuthEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "oauth.callback", outcome: "denied", reason: "domain_not_allowed" })
    );
    expect(mockLogAuthEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "oauth.callback", outcome: "denied", reason: "state_mismatch" })
    );
    const loggedBlob = JSON.stringify(mockLogAuthEvent.mock.calls);
    for (const forbidden of ["@example.test", "verifier", "expected-state", "wrong-state", "oid-"]) {
      expect(loggedBlob).not.toContain(forbidden);
    }

    nextMemberResponse = { active: false };
    nextIdToken = await signJwt({
      sub: "oid-removed",
      email: "removed@example.test",
      email_verified: true,
      nonce: "n-2",
    });
    const inactiveRes = await callbackGet(
      new NextRequest(
        "http://localhost:3000/api/auth/otter-id/callback?code=c&state=expected-state",
        { headers: { cookie: cookieHeader({ [OTTER_ID_OAUTH_COOKIE]: oauthState }) } }
      )
    );
    expect(new URL(inactiveRes.headers.get("location")!).searchParams.get("error")).toBe(
      "not_authorized"
    );

    // Passwordless account on /api/auth/login returns 401 without calling bcrypt on null
    mockDbExecute.mockResolvedValueOnce([
      {
        id: USER_ID,
        password_hash: null,
        display_name: "Sam",
        email: "sam@example.test",
        mfa_enabled: false,
        failed_login_attempts: 0,
        locked_until: null,
      },
    ]);
    mockVerifyPassword.mockResolvedValueOnce(false);
    const pwRes = await loginPost(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "sam@example.test", password: "guess" }),
      })
    );
    expect(pwRes.status).toBe(401);
  });

  it("supports fresh Otter ID re-authentication for passwordless owner actions and rejects stale timestamps", async () => {
    const makeTx = (reauthAt: Date | null) => {
      const selectResults = [
        [{ passwordHash: null, otterIdSub: "oid-sam", mfaEnabled: false, totpSecret: null }],
        [{ id: SESSION_ID, userId: USER_ID, reauthenticatedAt: reauthAt, mfaFailedAttempts: 0, mfaLockedUntil: null }],
      ];
      return {
        select: () => {
          const rows = selectResults.shift() ?? [];
          const chain = { from: () => chain, where: async () => rows };
          return chain;
        },
        update: () => ({ set: () => ({ where: async () => [] }) }),
      };
    };

    const fresh = await verifyOwnerReauth(makeTx(new Date()) as never, USER_ID, {
      password: "",
      code: "",
      sessionId: SESSION_ID,
      useOtterIdReauth: true,
    });
    expect(fresh).toEqual({ ok: true });

    const stale = await verifyOwnerReauth(
      makeTx(new Date(Date.now() - 10 * 60 * 1000)) as never,
      USER_ID,
      { password: "", code: "", sessionId: SESSION_ID, useOtterIdReauth: true }
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.status).toBe(403);
  });
});

describe("/api/mcp Otter ID access-token authentication", () => {
  it("accepts a valid at+jwt after JWKS and grants/check, and rejects wrong aud, iss, expired, revoked, and email collisions", async () => {
    const goodJwt = await signJwt(
      {
        sub: "oid-sam",
        jti: "jti-1",
        azp: "otter-server",
        scope: "offline_access net_worth:read investments:read",
      },
      { aud: "http://localhost:3000/api/mcp" }
    );
    mockDbExecute.mockResolvedValueOnce([
      {
        match_kind: "sub",
        id: USER_ID,
        email: "sam@example.test",
        display_name: "Sam",
        mfa_enabled: false,
        has_password: false,
        otter_id_sub: "oid-sam",
      },
    ]);

    const auth = await authenticateMcpBearer(
      new Request("http://localhost:3000/api/mcp", {
        headers: { authorization: `Bearer ${goodJwt}` },
      })
    );
    expect(auth).not.toBeNull();
    expect(auth?.tokenId).toBeNull();
    expect(auth?.oauthClientId).toBe("otter-server");
    expect(auth?.scopes).toEqual(["net_worth:read", "investments:read"]);

    // Wrong audience
    const wrongAud = await signJwt(
      { sub: "oid-sam", jti: "jti-2", azp: "otter-server", scope: "net_worth:read" },
      { aud: "http://other.example/api/mcp" }
    );
    expect(
      await authenticateMcpBearer(
        new Request("http://localhost:3000/api/mcp", {
          headers: { authorization: `Bearer ${wrongAud}` },
        })
      )
    ).toBeNull();

    // Wrong issuer
    const wrongIss = await signJwt(
      { sub: "oid-sam", jti: "jti-3", azp: "otter-server", scope: "net_worth:read" },
      { iss: "https://evil.example/api/auth", aud: "http://localhost:3000/api/mcp" }
    );
    expect(
      await authenticateMcpBearer(
        new Request("http://localhost:3000/api/mcp", {
          headers: { authorization: `Bearer ${wrongIss}` },
        })
      )
    ).toBeNull();

    // Expired token
    const expired = await signJwt(
      { sub: "oid-sam", jti: "jti-4", azp: "otter-server", scope: "net_worth:read" },
      { aud: "http://localhost:3000/api/mcp", expOffsetSec: -60 }
    );
    expect(
      await authenticateMcpBearer(
        new Request("http://localhost:3000/api/mcp", {
          headers: { authorization: `Bearer ${expired}` },
        })
      )
    ).toBeNull();

    // Revoked grant
    nextGrantActive = false;
    expect(
      await authenticateMcpBearer(
        new Request("http://localhost:3000/api/mcp", {
          headers: { authorization: `Bearer ${goodJwt}` },
        })
      )
    ).toBeNull();

    // Email collision with unlinked password account must NOT auto-link on MCP
    nextGrantActive = true;
    mockDbExecute
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          match_kind: "email_collision",
          id: USER_ID,
          email: "sam@example.test",
          display_name: "Sam",
          mfa_enabled: false,
          has_password: true,
          otter_id_sub: null,
        },
      ]);
    expect(
      await authenticateMcpBearer(
        new Request("http://localhost:3000/api/mcp", {
          headers: { authorization: `Bearer ${goodJwt}` },
        })
      )
    ).toBeNull();
  });
});
