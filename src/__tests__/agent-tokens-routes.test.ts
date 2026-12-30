// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { TOTP } from "otpauth";

const {
  mockGetUserId,
  mockGetSession,
  mockVerifyPassword,
  mockDecrypt,
  selectQueue,
  insertedTokens,
  updatedCalls,
} = vi.hoisted(() => ({
  mockGetUserId: vi.fn(),
  mockGetSession: vi.fn(),
  mockVerifyPassword: vi.fn(),
  mockDecrypt: vi.fn(),
  selectQueue: [] as unknown[][],
  insertedTokens: [] as Record<string, unknown>[],
  updatedCalls: [] as Record<string, unknown>[],
}));

const AUTH_ERROR = new Error("unauthorized");

function makeChain(result: unknown) {
  const chain: Record<string, unknown> = {};
  for (const method of ["from", "where", "orderBy", "limit", "set"]) {
    chain[method] = (arg?: unknown) => {
      if (method === "set" && arg && typeof arg === "object") {
        updatedCalls.push(arg as Record<string, unknown>);
      }
      return chain;
    };
  }
  chain.returning = async () => result;
  chain.then = (resolve: (value: unknown) => unknown) => resolve(result);
  return chain;
}

vi.mock("@/lib/auth/get-user-id", () => ({
  getUserId: mockGetUserId,
  getAuthenticatedDeviceSession: mockGetSession,
  isAuthError: (err: unknown) => err === AUTH_ERROR,
  authErrorStatus: () => 401,
}));

vi.mock("@/lib/auth/password", () => ({
  verifyPassword: mockVerifyPassword,
}));

vi.mock("@/lib/crypto", () => ({
  decrypt: mockDecrypt,
}));

vi.mock("@/lib/db/with-user", () => ({
  withUser: vi.fn(async (_userId: string, fn: (tx: unknown) => unknown) =>
    fn({
      select: () => makeChain(selectQueue.shift() ?? []),
      insert: () => ({
        values: (vals: Record<string, unknown>) => {
          insertedTokens.push(vals);
          return {
            returning: async () => [
              {
                id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                userId: vals.userId,
                label: vals.label,
                tokenHash: vals.tokenHash,
                tokenPrefix: vals.tokenPrefix,
                scopes: vals.scopes,
                createdAt: vals.createdAt,
                expiresAt: vals.expiresAt,
                lastUsedAt: null,
                revokedAt: null,
              },
            ],
          };
        },
      }),
      update: () => makeChain(selectQueue.shift() ?? []),
    })
  ),
}));

vi.mock("@/lib/logging", () => ({
  logServerError: vi.fn(),
}));

import { GET, POST } from "@/app/api/agent-tokens/route";
import { DELETE } from "@/app/api/agent-tokens/[id]/route";
import { hashAgentToken } from "@/lib/mcp/tokens";

const USER_ID = "22222222-2222-4222-8222-222222222222";
const SESSION_ID = "550e8400-e29b-41d4-a716-446655440000";
const TOKEN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TOTP_SECRET = "JBSWY3DPEHPK3PXP";

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue.length = 0;
  insertedTokens.length = 0;
  updatedCalls.length = 0;
  mockGetUserId.mockResolvedValue(USER_ID);
  mockGetSession.mockResolvedValue({
    sessionId: SESSION_ID,
    userId: USER_ID,
    otterIdSub: "oid-sam",
    phoneName: "iPhone",
    member: { active: true, owner: true },
  });
  mockVerifyPassword.mockResolvedValue(true);
  mockDecrypt.mockReturnValue(TOTP_SECRET);
  process.env.MCP_ENABLED = "true";
  delete process.env.MCP_WRITES_ENABLED;
});

function postRequest(body: unknown) {
  return new NextRequest("http://localhost:3000/api/agent-tokens", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: `session_id=${SESSION_ID}`,
    },
    body: JSON.stringify(body),
  });
}

describe("/api/agent-tokens routes", () => {
  it("GET omits tokenHash and returns no-store headers", async () => {
    selectQueue.push(
      [
        {
          id: TOKEN_ID,
          userId: USER_ID,
          label: "Laptop",
          tokenHash: "secret-digest-never-returned",
          tokenPrefix: "omt_abcd1234",
          scopes: ["net_worth:read"],
          createdAt: new Date("2026-12-01T00:00:00Z"),
          expiresAt: new Date("2026-12-31T00:00:00Z"),
          lastUsedAt: null,
          revokedAt: null,
        },
      ],
      [],
      [{ mfaEnabled: true }],
      [{ groupId: "gggggggg-gggg-4ggg-8ggg-gggggggggggg" }]
    );

    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const json = await res.json();
    expect(json.tokens[0].tokenHash).toBeUndefined();
    expect(json.mfaEnabled).toBe(true);
    expect(json.inHousehold).toBe(true);
    expect(json.mcpEnabled).toBe(true);
    expect(json.mcpWritesEnabled).toBe(false);
  });

  it("POST rejects missing/invalid password and enforces MFA when enabled", async () => {
    mockVerifyPassword.mockResolvedValueOnce(false);
    selectQueue.push([{ passwordHash: "hash", mfaEnabled: false, totpSecret: null }]);
    const badPw = await POST(
      postRequest({ label: "Test", preset: "read_only", expiresInDays: 30, password: "wrong" })
    );
    expect(badPw.status).toBe(401);

    // MFA enabled, code omitted
    selectQueue.push(
      [{ passwordHash: "hash", mfaEnabled: true, totpSecret: "enc" }],
      [{ id: SESSION_ID, userId: USER_ID, mfaFailedAttempts: 0, mfaLockedUntil: null }]
    );
    const missingMfa = await POST(
      postRequest({ label: "Test", preset: "read_only", expiresInDays: 30, password: "good" })
    );
    expect(missingMfa.status).toBe(403);
  });

  it("POST creates a token with expanded preset scopes, password + MFA confirmation, and SHA-256 hash only", async () => {
    const validCode = new TOTP({ issuer: "OtterMint", secret: TOTP_SECRET }).generate();
    selectQueue.push(
      [{ passwordHash: "hash", mfaEnabled: true, totpSecret: "enc" }],
      [{ id: SESSION_ID, userId: USER_ID, mfaFailedAttempts: 0, mfaLockedUntil: null }]
    );

    const res = await POST(
      postRequest({
        label: "Codex",
        preset: "full_access",
        expiresInDays: 90,
        password: "correct-password",
        code: validCode,
      })
    );
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const json = await res.json();
    expect(json.token).toMatch(/^omt_/);
    expect(json.record.tokenHash).toBeUndefined();
    expect(json.record.scopes).toContain("household:read");
    expect(json.record.scopes).toContain("plaid:refresh");
    expect(insertedTokens[0].tokenHash).toBe(hashAgentToken(json.token));
    expect(insertedTokens[0].tokenHash).not.toBe(json.token);
  });

  it("POST creates a token directly from a verified native session with confirmNativeSession", async () => {
    const res = await POST(
      postRequest({
        label: "iPhone Shortcut",
        preset: "read_only",
        expiresInDays: 30,
        confirmNativeSession: true,
      })
    );
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.token).toMatch(/^omt_/);
    expect(insertedTokens[0].tokenHash).toBe(hashAgentToken(json.token));
  });

  it("POST rejects invalid expiry and cashflow_details:read without transactions:read", async () => {
    const badExpiry = await POST(
      postRequest({ label: "Bad", preset: "read_only", expiresInDays: 14, password: "pw" })
    );
    expect(badExpiry.status).toBe(400);

    const badCustom = await POST(
      postRequest({
        label: "Bad",
        preset: "custom",
        scopes: ["cashflow_details:read"],
        expiresInDays: 30,
        password: "pw",
      })
    );
    expect(badCustom.status).toBe(400);
  });

  it("DELETE revokes an owned token and returns 404 for unknown/invalid UUIDs", async () => {
    const invalidRes = await DELETE(
      new NextRequest("http://localhost/api/agent-tokens/not-a-uuid", { method: "DELETE" }),
      { params: Promise.resolve({ id: "not-a-uuid" }) }
    );
    expect(invalidRes.status).toBe(404);

    selectQueue.push([]);
    const missingRes = await DELETE(
      new NextRequest(`http://localhost/api/agent-tokens/${TOKEN_ID}`, { method: "DELETE" }),
      { params: Promise.resolve({ id: TOKEN_ID }) }
    );
    expect(missingRes.status).toBe(404);

    selectQueue.push([{ id: TOKEN_ID, revokedAt: new Date("2026-12-27T12:00:00Z") }]);
    const okRes = await DELETE(
      new NextRequest(`http://localhost/api/agent-tokens/${TOKEN_ID}`, { method: "DELETE" }),
      { params: Promise.resolve({ id: TOKEN_ID }) }
    );
    expect(okRes.status).toBe(200);
    expect((await okRes.json()).success).toBe(true);
  });
});
