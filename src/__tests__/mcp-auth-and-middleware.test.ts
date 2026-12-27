// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockDbExecute, mockRecordEvent, mockWithUser } = vi.hoisted(() => ({
  mockDbExecute: vi.fn(),
  mockRecordEvent: vi.fn(),
  mockWithUser: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: { execute: mockDbExecute },
}));

vi.mock("@/lib/db/with-user", () => ({
  withUser: mockWithUser,
}));

vi.mock("@/lib/mcp/activity", () => ({
  recordAgentTokenEvent: mockRecordEvent,
}));

vi.mock("@/lib/logging", () => ({
  logServerError: vi.fn(),
}));

import { middleware } from "@/middleware";
import { DELETE, GET, OPTIONS, POST } from "@/app/api/mcp/route";
import { generateAgentToken, hashAgentToken } from "@/lib/mcp/tokens";
import { resetEnvForTests, restoreEnv } from "./helpers/env-helper";

const VALID_COOKIE = "session_id=550e8400-e29b-41d4-a716-446655440000";
const TOKEN_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";

function mcpRequest(
  method: "POST" | "GET" | "DELETE",
  options: {
    body?: unknown;
    headers?: Record<string, string>;
    url?: string;
    ip?: string;
  } = {}
): Request {
  const headers = new Headers({
    host: "localhost:3000",
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "x-forwarded-for": options.ip ?? `198.51.100.${Math.floor(Math.random() * 200) + 1}`,
    ...options.headers,
  });
  return new Request(options.url ?? "http://localhost:3000/api/mcp", {
    method,
    headers,
    body:
      method === "POST" && options.body !== undefined
        ? typeof options.body === "string"
          ? options.body
          : JSON.stringify(options.body)
        : undefined,
  });
}

let savedEnv: NodeJS.ProcessEnv;

beforeEach(() => {
  savedEnv = { ...process.env };
  vi.clearAllMocks();
  process.env.MCP_ENABLED = "true";
  delete process.env.MCP_WRITES_ENABLED;
  delete process.env.MCP_ALLOWED_HOSTS;
  delete process.env.MCP_MAX_BODY_BYTES;
  mockRecordEvent.mockResolvedValue(undefined);
  mockDbExecute.mockResolvedValue([]);
});

afterEach(() => {
  restoreEnv(savedEnv);
});

describe("middleware exact /api/mcp bypass", () => {
  it("allows /api/mcp without a session cookie", () => {
    const req = new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: { host: "localhost:3000" },
    });
    const res = middleware(req);
    expect(res.status).toBe(200);
  });

  it("does NOT bypass /api/mcp/subpath without a session cookie", () => {
    const req = new NextRequest("http://localhost:3000/api/mcp/subpath", {
      method: "POST",
      headers: { host: "localhost:3000" },
    });
    const res = middleware(req);
    expect(res.status).toBe(401);
  });

  it("still blocks cross-origin POSTs to /api/mcp in middleware", () => {
    const req = new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "https://evil.example",
      },
    });
    const res = middleware(req);
    expect(res.status).toBe(403);
  });

  it("leaves browser protected routes requiring a session cookie", () => {
    const req = new NextRequest("http://localhost:3000/api/agent-tokens", {
      method: "GET",
      headers: { host: "localhost:3000" },
    });
    expect(middleware(req).status).toBe(401);
  });
});

describe("/api/mcp route security controls", () => {
  it("returns 503 when MCP_ENABLED is not true", async () => {
    delete process.env.MCP_ENABLED;
    const res = await POST(mcpRequest("POST", { body: { jsonrpc: "2.0", id: 1, method: "tools/list" } }));
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("x-request-id")).toBeTruthy();
  });

  it("blocks disallowed hosts and cross-origin requests with 403", async () => {
    const badHost = await POST(
      mcpRequest("POST", {
        headers: { host: "attacker.example" },
        body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      })
    );
    expect(badHost.status).toBe(403);

    const badOrigin = await POST(
      mcpRequest("POST", {
        headers: { origin: "https://evil.example" },
        body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      })
    );
    expect(badOrigin.status).toBe(403);

    const badReferer = await POST(
      mcpRequest("POST", {
        headers: { referer: "https://evil.example/page" },
        body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      })
    );
    expect(badReferer.status).toBe(403);
  });

  it("enforces cookie-free bearer auth: rejects cookie-only, invalid, expired, and revoked tokens with 401", async () => {
    const cookieOnly = await POST(
      mcpRequest("POST", {
        headers: { cookie: VALID_COOKIE },
        body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      })
    );
    expect(cookieOnly.status).toBe(401);
    expect(cookieOnly.headers.get("www-authenticate")).toContain("Bearer");
    expect(mockDbExecute).not.toHaveBeenCalled();

    const wrongPrefix = await POST(
      mcpRequest("POST", {
        headers: { authorization: "Bearer not_omt_token_value_123456789012345678901234" },
        body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      })
    );
    expect(wrongPrefix.status).toBe(401);
    expect(mockDbExecute).not.toHaveBeenCalled();

    const { raw } = generateAgentToken();
    mockDbExecute.mockResolvedValueOnce([]); // revoked/unknown in DB
    const revoked = await POST(
      mcpRequest("POST", {
        headers: { authorization: `Bearer ${raw}` },
        body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      })
    );
    expect(revoked.status).toBe(401);
    expect(mockDbExecute).toHaveBeenCalledTimes(1);

    mockDbExecute.mockResolvedValueOnce([
      {
        id: TOKEN_ID,
        user_id: USER_ID,
        label: "Expired",
        token_prefix: raw.slice(0, 12),
        scopes: ["net_worth:read"],
        expires_at: new Date(Date.now() - 60_000).toISOString(),
      },
    ]);
    const expired = await POST(
      mcpRequest("POST", {
        headers: { authorization: `Bearer ${raw}` },
        body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      })
    );
    expect(expired.status).toBe(401);
  });

  it("enforces body size limit (413) and malformed JSON (400)", async () => {
    process.env.MCP_MAX_BODY_BYTES = "1024";
    const tooLarge = await POST(
      mcpRequest("POST", {
        body: "x".repeat(2048),
      })
    );
    expect(tooLarge.status).toBe(413);

    const badJson = await POST(
      mcpRequest("POST", {
        body: "{not valid json",
      })
    );
    expect(badJson.status).toBe(400);
    const body = await badJson.json();
    expect(body.error.code).toBe(-32700);
  });

  it("returns 405 Allow: POST for authenticated GET and DELETE", async () => {
    const { raw } = generateAgentToken();
    mockDbExecute.mockResolvedValue([
      {
        id: TOKEN_ID,
        user_id: USER_ID,
        label: "Test",
        token_prefix: raw.slice(0, 12),
        scopes: ["net_worth:read"],
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
    ]);
    const getRes = await GET(
      mcpRequest("GET", { headers: { authorization: `Bearer ${raw}` } })
    );
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("allow")).toBe("POST");

    const delRes = await DELETE(
      mcpRequest("DELETE", { headers: { authorization: `Bearer ${raw}` } })
    );
    expect(delRes.status).toBe(405);
    expect(delRes.headers.get("allow")).toBe("POST");
  });

  it("enforces pre-auth IP rate limit and authenticated per-token rate limit", async () => {
    const ip = "203.0.113.77";
    let ipStatus = 200;
    for (let i = 0; i < 121; i++) {
      const res = await POST(
        mcpRequest("POST", {
          ip,
          body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
        })
      );
      ipStatus = res.status;
    }
    expect(ipStatus).toBe(429);

    const { raw } = generateAgentToken();
    const rateLimitTokenId = "33333333-3333-4333-8333-333333333333";
    mockDbExecute.mockResolvedValue([
      {
        id: rateLimitTokenId,
        user_id: USER_ID,
        label: "Burst",
        token_prefix: raw.slice(0, 12),
        scopes: ["net_worth:read"],
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
    ]);
    let lastStatus = 200;
    for (let i = 0; i < 61; i++) {
      const res = await POST(
        mcpRequest("POST", {
          ip: `198.51.100.${i + 1}`,
          headers: { authorization: `Bearer ${raw}` },
          body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
        })
      );
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
    expect(mockRecordEvent).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({
        tokenId: rateLimitTokenId,
        outcome: "rate_limited",
      })
    );
  });

  it("hashes PATs deterministically with SHA-256 and never stores raw tokens", () => {
    const generated = generateAgentToken();
    expect(generated.raw.startsWith("omt_")).toBe(true);
    expect(generated.tokenHash).toBe(hashAgentToken(generated.raw));
    expect(generated.tokenHash).not.toBe(generated.raw);
    expect(generated.tokenPrefix).toBe(generated.raw.slice(0, 12));
  });

  it("keeps production host check fail-closed when MCP_ALLOWED_HOSTS and PLAID_REDIRECT_URI are unset", async () => {
    resetEnvForTests({
      NODE_ENV: "production",
      MCP_ENABLED: "true",
      MCP_ALLOWED_HOSTS: undefined,
      PLAID_REDIRECT_URI: undefined,
    });
    const res = await POST(
      mcpRequest("POST", {
        body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      })
    );
    expect(res.status).toBe(403);
  });

  it("normalizes default :443 host behind HTTPS proxy and answers OPTIONS with 405 Allow: POST", async () => {
    resetEnvForTests({
      NODE_ENV: "production",
      MCP_ENABLED: "true",
      MCP_ALLOWED_HOSTS: "ottermint.otterholt.net",
    });

    const optRes = await OPTIONS(
      new Request("https://ottermint.otterholt.net/api/mcp", {
        method: "OPTIONS",
        headers: {
          host: "ottermint.otterholt.net:443",
          "x-forwarded-proto": "https",
          origin: "https://ottermint.otterholt.net",
        },
      })
    );
    expect(optRes.status).toBe(405);
    expect(optRes.headers.get("allow")).toBe("POST");
    expect(optRes.headers.get("cache-control")).toContain("no-store");

    // Non-default port must remain rejected
    const wrongPortRes = await OPTIONS(
      new Request("https://ottermint.otterholt.net:8443/api/mcp", {
        method: "OPTIONS",
        headers: {
          host: "ottermint.otterholt.net:8443",
          "x-forwarded-proto": "https",
        },
      })
    );
    expect(wrongPortRes.status).toBe(403);
  });
});
