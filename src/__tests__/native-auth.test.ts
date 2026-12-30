// @vitest-environment node
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";

const {
  mockDbExecute,
  mockWithUser,
  mockLogAuthEvent,
  mockHeadersGet,
} = vi.hoisted(() => ({
  mockDbExecute: vi.fn(),
  mockWithUser: vi.fn(),
  mockLogAuthEvent: vi.fn(),
  mockHeadersGet: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({
    get: mockHeadersGet,
  })),
}));

vi.mock("@/lib/db", () => ({
  db: { execute: mockDbExecute },
}));

vi.mock("@/lib/db/with-user", () => ({
  withUser: mockWithUser,
}));

vi.mock("@/lib/logging", () => ({
  logServerError: vi.fn(),
  logAuthEvent: mockLogAuthEvent,
}));

import { GET as nativeConfigGet } from "@/app/api/auth/native/config/route";
import { POST as nativeSessionPost } from "@/app/api/auth/native/session/route";
import { GET as nativeMeGet } from "@/app/api/auth/native/me/route";
import { POST as nativeSignOutPost } from "@/app/api/auth/native/sign-out/route";
import { POST as apiRevokedPost } from "@/app/api/auth/revoked/route";
import { POST as rootRevokedPost } from "@/app/auth/revoked/route";
import {
  clearOtterIdJwksCache,
  verifyWebhookSecret,
} from "@/lib/auth/otter-id";
import {
  authenticateDeviceKey,
  hashDeviceKey,
} from "@/lib/auth/device-session";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_1 = "11111111-1111-4111-8111-111111111111";
const SESSION_2 = "22222222-2222-4222-8222-222222222222";
const DEVICE_KEY = "b".repeat(64);
const SERVICE_SECRET = "test-ottermint-service-secret";
const WEBHOOK_SECRET = "test-ottermint-webhook-secret";

let keyPair: { publicKey: CryptoKey; privateKey: CryptoKey };
let publicJwk: JWK;
let mockOtterIdServer: Server;
let mockOtterIdBase = "";
let nextIdToken = "";
let nextTokenStatus = 200;
let nextMemberStatus = 200;
let nextMemberBody: Record<string, unknown> = {
  active: true,
  owner: false,
  email: "sam@example.test",
  name: "Sam Mercer",
};
let nextGrantsBody: Record<string, unknown> = { apps: [] };
let lastTokenRequestBody = "";
let lastMemberAuthHeader = "";
const savedEnv: NodeJS.ProcessEnv = { ...process.env };

async function signNativeIdToken(
  claims: Record<string, unknown>,
  opts?: { aud?: string; iss?: string }
) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "native-kid-1" })
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .setIssuer(opts?.iss ?? `${mockOtterIdBase}/api/auth`)
    .setAudience(opts?.aud ?? "ottermint-ios")
    .sign(keyPair.privateKey);
}

beforeAll(async () => {
  keyPair = await generateKeyPair("EdDSA");
  publicJwk = await exportJWK(keyPair.publicKey);
  publicJwk.kid = "native-kid-1";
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
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        lastTokenRequestBody = Buffer.concat(chunks).toString("utf8");
        res.writeHead(nextTokenStatus, { "content-type": "application/json" });
        res.end(JSON.stringify({ id_token: nextIdToken }));
      });
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/household/member/")) {
      lastMemberAuthHeader = req.headers.authorization ?? "";
      res.writeHead(nextMemberStatus, { "content-type": "application/json" });
      res.end(JSON.stringify(nextMemberBody));
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/grants/")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(nextGrantsBody));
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
  process.env.OTTERMINT_OIDC_CLIENT_ID = "ottermint-service";
  process.env.OTTERMINT_OIDC_CLIENT_SECRET = SERVICE_SECRET;
  process.env.OTTERMINT_NATIVE_CLIENT_ID = "ottermint-ios";
  process.env.OTTERMINT_NATIVE_REDIRECT_URI = "ottermint://auth";
  process.env.OTTERMINT_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.OTTERMINT_PUBLIC_URL = "http://localhost:3000";

  nextTokenStatus = 200;
  nextMemberStatus = 200;
  nextMemberBody = {
    active: true,
    owner: false,
    email: "sam@example.test",
    name: "Sam Mercer",
  };
  nextGrantsBody = {
    apps: [
      {
        clientId: "otter-server",
        name: "Otter",
        scopes: ["net_worth:read"],
        enabled: true,
        resources: [
          { identifier: "http://localhost:3000/api/mcp", name: "OtterMint", enabled: true },
        ],
      },
    ],
  };
  lastTokenRequestBody = "";
  lastMemberAuthHeader = "";
  mockDbExecute.mockResolvedValue([]);
});

describe("Archetype 2 native iOS auth", () => {
  it("exposes public PKCE config without leaking client secrets", async () => {
    const res = await nativeConfigGet();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = await res.json();
    expect(body).toEqual({
      google: {
        authorizeUrl: `${mockOtterIdBase}/api/auth/oauth2/authorize`,
        clientId: "ottermint-ios",
        redirectUri: "ottermint://auth",
      },
    });
    expect(JSON.stringify(body)).not.toContain(SERVICE_SECRET);
  });

  it("exchanges PKCE code as public client, hashes DeviceKey, and creates/reuses user by otter_id_sub", async () => {
    nextIdToken = await signNativeIdToken({
      sub: "oid-sam-123",
      name: "Sam Mercer",
      "https://otter.id/owner": false,
    });
    mockDbExecute
      .mockResolvedValueOnce([]) // lookup_user_for_otter_id
      .mockResolvedValueOnce([
        { id: USER_ID, email: "sam@example.test", display_name: "Sam Mercer" },
      ]) // create_otter_id_user
      .mockResolvedValueOnce([
        { id: SESSION_1, created_at: new Date().toISOString() },
      ]); // upsert_device_session

    const res = await nativeSessionPost(
      new NextRequest("http://localhost:3000/api/auth/native/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${DEVICE_KEY}`,
        },
        body: JSON.stringify({
          oauthCode: "code-123",
          codeVerifier: "verifier-abc",
          phone: "Sam’s iPhone 17",
        }),
      })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      userId: USER_ID,
      name: "Sam Mercer",
      email: "sam@example.test",
      owner: false,
    });

    const params = new URLSearchParams(lastTokenRequestBody);
    expect(params.get("grant_type")).toBe("authorization_code");
    expect(params.get("client_id")).toBe("ottermint-ios");
    expect(params.get("redirect_uri")).toBe("ottermint://auth");
    expect(params.get("code_verifier")).toBe("verifier-abc");
    expect(lastMemberAuthHeader).toBe(
      `Basic ${Buffer.from(`ottermint-service:${SERVICE_SECRET}`).toString("base64")}`
    );

    // Ensure raw device key is never logged in structured auth diagnostics.
    const logBlob = JSON.stringify(mockLogAuthEvent.mock.calls);
    for (const secret of [DEVICE_KEY, "oid-sam-123", "sam@example.test", "code-123", "verifier-abc"]) {
      expect(logBlob).not.toContain(secret);
    }
    expect(hashDeviceKey(DEVICE_KEY)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashDeviceKey(DEVICE_KEY)).not.toBe(DEVICE_KEY);
  });

  it("rejects malformed DeviceKey, email collisions (409), inactive members (403), and Otter ID outages (503)", async () => {
    const badKey = await nativeSessionPost(
      new NextRequest("http://localhost:3000/api/auth/native/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer not-a-hex-key",
        },
        body: JSON.stringify({ oauthCode: "c", codeVerifier: "v" }),
      })
    );
    expect(badKey.status).toBe(401);

    nextIdToken = await signNativeIdToken({ sub: "oid-sam" });
    mockDbExecute.mockResolvedValueOnce([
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
    const collision = await nativeSessionPost(
      new NextRequest("http://localhost:3000/api/auth/native/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${DEVICE_KEY}`,
        },
        body: JSON.stringify({ oauthCode: "c", codeVerifier: "v" }),
      })
    );
    expect(collision.status).toBe(409);

    nextMemberBody = { active: false };
    const inactive = await nativeSessionPost(
      new NextRequest("http://localhost:3000/api/auth/native/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${DEVICE_KEY}`,
        },
        body: JSON.stringify({ oauthCode: "c", codeVerifier: "v" }),
      })
    );
    expect(inactive.status).toBe(403);

    nextMemberStatus = 502;
    const outage = await nativeSessionPost(
      new NextRequest("http://localhost:3000/api/auth/native/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${DEVICE_KEY}`,
        },
        body: JSON.stringify({ oauthCode: "c", codeVerifier: "v" }),
      })
    );
    expect(outage.status).toBe(503);
  });

  it("purges all sessions on inactive live check and fails closed 503 on outage", async () => {
    const row = {
      id: SESSION_1,
      user_id: USER_ID,
      otter_id_sub: "oid-sam",
      phone_name: "iPhone",
      created_at: new Date().toISOString(),
      last_seen_at: new Date().toISOString(),
    };

    // Inactive member -> purge + 401
    nextMemberBody = { active: false };
    mockDbExecute.mockResolvedValueOnce([row]).mockResolvedValueOnce([{ removed: 2 }]);
    await expect(authenticateDeviceKey(DEVICE_KEY)).rejects.toMatchObject({ status: 401 });
    expect(mockDbExecute).toHaveBeenCalledTimes(2);

    // Outage -> 503 without deleting session
    vi.clearAllMocks();
    nextMemberStatus = 500;
    mockDbExecute.mockResolvedValueOnce([row]);
    await expect(authenticateDeviceKey(DEVICE_KEY)).rejects.toMatchObject({ status: 503 });
    expect(mockDbExecute).toHaveBeenCalledTimes(1);
  });

  it("enforces constant-time webhook secret and revokes sessions on both /api/auth/revoked and /auth/revoked", async () => {
    expect(verifyWebhookSecret(WEBHOOK_SECRET)).toBe(true);
    expect(verifyWebhookSecret("wrong")).toBe(false);

    const bad = await apiRevokedPost(
      new Request("http://localhost:3000/api/auth/revoked", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer wrong",
        },
        body: JSON.stringify({ event: "member.revoked", sub: "oid-sam" }),
      })
    );
    expect(bad.status).toBe(401);

    mockDbExecute.mockResolvedValueOnce([{ removed: 1 }]);
    const ok1 = await apiRevokedPost(
      new Request("http://localhost:3000/api/auth/revoked", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${WEBHOOK_SECRET}`,
        },
        body: JSON.stringify({ event: "member.revoked", sub: "oid-sam" }),
      })
    );
    expect(ok1.status).toBe(200);

    mockDbExecute.mockResolvedValueOnce([{ removed: 1 }]);
    const ok2 = await rootRevokedPost(
      new Request("http://localhost:3000/auth/revoked", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${WEBHOOK_SECRET}`,
        },
        body: JSON.stringify({ event: "member.revoked", sub: "oid-sam" }),
      })
    );
    expect(ok2.status).toBe(200);
    expect(mockDbExecute).toHaveBeenCalledTimes(2);
  });

  it("lists phones and connected apps on /api/auth/native/me and guards self sign-out", async () => {
    mockHeadersGet.mockImplementation((name: string) =>
      name.toLowerCase() === "authorization" ? `Bearer ${DEVICE_KEY}` : null
    );
    const now = new Date("2026-12-29T12:00:00Z");
    const sessionRow = {
      id: SESSION_1,
      user_id: USER_ID,
      otter_id_sub: "oid-sam",
      phone_name: "Sam’s iPhone",
      created_at: now,
      last_seen_at: now,
    };

    // GET /api/auth/native/me
    mockDbExecute
      .mockResolvedValueOnce([sessionRow]) // initial lookup
      .mockResolvedValueOnce([sessionRow]) // confirm lookup
      .mockResolvedValueOnce([]); // touch_device_session
    const selectResults = [
      [{ id: USER_ID, email: "sam@example.test", displayName: "Sam Mercer", otterIdSub: "oid-sam" }],
      [
        { id: SESSION_1, phoneName: "Sam’s iPhone", createdAt: now, lastSeenAt: now },
        { id: SESSION_2, phoneName: "Sam’s Old iPhone", createdAt: now, lastSeenAt: now },
      ],
    ];
    mockWithUser.mockImplementationOnce(async (_uid: string, fn: (tx: unknown) => unknown) =>
      fn({
        select: () => {
          const rows = selectResults.shift() ?? [];
          const chain: Record<string, unknown> = {};
          chain.from = () => chain;
          chain.where = () => chain;
          chain.orderBy = async () => rows;
          chain.then = (resolve: (v: unknown) => unknown) => resolve(rows);
          return chain;
        },
      })
    );
    nextGrantsBody = {
      apps: [
        {
          clientId: "otter-server",
          name: "Otter",
          scopes: ["net_worth:read"],
          enabled: true,
          resources: [
            { identifier: "http://localhost:3000/api/mcp", name: "OtterMint", enabled: false },
          ],
        },
        {
          clientId: "otterhome-service",
          name: "OtterHome",
          scopes: ["lights:read"],
          enabled: true,
          resources: [
            { identifier: "http://other.example/lighting", name: "OtterHome", enabled: true },
          ],
        },
      ],
    };

    const meRes = await nativeMeGet();
    expect(meRes.status).toBe(200);
    const me = await meRes.json();
    expect(me.name).toBe("Sam Mercer");
    expect(me.phones).toHaveLength(2);
    expect(me.phones.find((p: { id: string }) => p.id === SESSION_1).current).toBe(true);
    expect(me.phones.find((p: { id: string }) => p.id === SESSION_2).current).toBe(false);
    expect(me.connectedApps).toEqual([
      {
        clientId: "otter-server",
        name: "Otter",
        enabled: false,
        scopes: ["net_worth:read"],
      },
    ]);

    // POST /api/auth/native/sign-out rejects self without self: true (400)
    mockDbExecute
      .mockResolvedValueOnce([sessionRow])
      .mockResolvedValueOnce([sessionRow])
      .mockResolvedValueOnce([]);
    const selfGuard = await nativeSignOutPost(
      new NextRequest("http://localhost:3000/api/auth/native/sign-out", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: SESSION_1 }),
      })
    );
    expect(selfGuard.status).toBe(400);

    // POST /api/auth/native/sign-out allows self with self: true (200)
    mockDbExecute
      .mockResolvedValueOnce([sessionRow])
      .mockResolvedValueOnce([sessionRow])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ deleted: true }]);
    const selfOk = await nativeSignOutPost(
      new NextRequest("http://localhost:3000/api/auth/native/sign-out", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: SESSION_1, self: true }),
      })
    );
    expect(selfOk.status).toBe(200);

    // POST /api/auth/native/sign-out removes another phone (200)
    mockDbExecute
      .mockResolvedValueOnce([sessionRow])
      .mockResolvedValueOnce([sessionRow])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ deleted: true }]);
    const remoteOk = await nativeSignOutPost(
      new NextRequest("http://localhost:3000/api/auth/native/sign-out", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: SESSION_2 }),
      })
    );
    expect(remoteOk.status).toBe(200);

    // Unknown phone returns 404
    mockDbExecute
      .mockResolvedValueOnce([sessionRow])
      .mockResolvedValueOnce([sessionRow])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ deleted: false }]);
    const missing = await nativeSignOutPost(
      new NextRequest("http://localhost:3000/api/auth/native/sign-out", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "33333333-3333-4333-8333-333333333333" }),
      })
    );
    expect(missing.status).toBe(404);
  });
});
