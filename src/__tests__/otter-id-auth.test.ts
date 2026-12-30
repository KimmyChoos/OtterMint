// @vitest-environment node
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";

const { mockDbExecute } = vi.hoisted(() => ({
  mockDbExecute: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: { execute: mockDbExecute },
}));

vi.mock("@/lib/logging", () => ({
  logServerError: vi.fn(),
  logAuthEvent: vi.fn(),
}));

import { GET as configGet } from "@/app/api/auth/otter-id/config/route";
import { clearOtterIdJwksCache } from "@/lib/auth/otter-id";
import { authenticateMcpBearer } from "@/lib/mcp/auth";
import { verifyOwnerReauth } from "@/lib/mcp/tokens";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_ID = "550e8400-e29b-41d4-a716-446655440000";
const CLIENT_SECRET = "test-ottermint-service-secret";

let keyPair: { publicKey: CryptoKey; privateKey: CryptoKey };
let publicJwk: JWK;
let mockOtterIdServer: Server;
let mockOtterIdBase = "";
let nextMemberResponse: Record<string, unknown> = {
  active: true,
  owner: false,
  email: "sam@example.test",
  name: "Sam Mercer",
};
let nextGrantActive = true;
const savedEnv: NodeJS.ProcessEnv = { ...process.env };

async function signJwt(
  claims: Record<string, unknown>,
  opts?: { iss?: string; aud?: string; expOffsetSec?: number }
) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test-kid-1" })
    .setIssuedAt(now)
    .setExpirationTime(now + (opts?.expOffsetSec ?? 300))
    .setIssuer(opts?.iss ?? `${mockOtterIdBase}/api/auth`)
    .setAudience(opts?.aud ?? "http://localhost:3000/api/mcp")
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
  process.env.OTTERMINT_OIDC_CLIENT_ID = "ottermint-service";
  process.env.OTTERMINT_OIDC_CLIENT_SECRET = CLIENT_SECRET;
  process.env.OTTERMINT_PUBLIC_URL = "http://localhost:3000";
  nextMemberResponse = {
    active: true,
    owner: false,
    email: "sam@example.test",
    name: "Sam Mercer",
  };
  nextGrantActive = true;
  mockDbExecute.mockResolvedValue([]);
});

describe("Otter ID config and owner re-auth", () => {
  it("reports enabled config", async () => {
    expect(await (await configGet()).json()).toEqual({ enabled: true });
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
    const goodJwt = await signJwt({
      sub: "oid-sam",
      jti: "jti-1",
      azp: "otter-server",
      scope: "offline_access net_worth:read investments:read",
    });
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

    const wrongIss = await signJwt(
      { sub: "oid-sam", jti: "jti-3", azp: "otter-server", scope: "net_worth:read" },
      { iss: "https://evil.example/api/auth" }
    );
    expect(
      await authenticateMcpBearer(
        new Request("http://localhost:3000/api/mcp", {
          headers: { authorization: `Bearer ${wrongIss}` },
        })
      )
    ).toBeNull();

    const expired = await signJwt(
      { sub: "oid-sam", jti: "jti-4", azp: "otter-server", scope: "net_worth:read" },
      { expOffsetSec: -60 }
    );
    expect(
      await authenticateMcpBearer(
        new Request("http://localhost:3000/api/mcp", {
          headers: { authorization: `Bearer ${expired}` },
        })
      )
    ).toBeNull();

    nextGrantActive = false;
    expect(
      await authenticateMcpBearer(
        new Request("http://localhost:3000/api/mcp", {
          headers: { authorization: `Bearer ${goodJwt}` },
        })
      )
    ).toBeNull();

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
