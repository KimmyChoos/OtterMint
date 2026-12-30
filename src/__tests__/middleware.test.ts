import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";

const VALID_DEVICE_KEY = "a".repeat(64);
const VALID_AUTH = `Bearer ${VALID_DEVICE_KEY}`;

function makeRequest(path: string, authorization?: string): NextRequest {
  const url = `http://localhost:3000${path}`;
  const headers = new Headers();
  if (authorization) {
    headers.set("authorization", authorization);
  }
  return new NextRequest(url, { headers });
}

function makePostRequest(
  path: string,
  origin: string | null,
  host = "localhost:3000",
  authorization?: string,
  referer?: string
): NextRequest {
  const url = `http://${host}${path}`;
  const headers = new Headers();
  headers.set("host", host);
  if (origin) headers.set("origin", origin);
  if (referer) headers.set("referer", referer);
  if (authorization) headers.set("authorization", authorization);
  return new NextRequest(url, { method: "POST", headers });
}

describe("middleware (Archetype 2 native iOS + deprecated PWA)", () => {
  it("allows public utility, webhook, health, MCP, and native auth bootstrap paths", () => {
    for (const path of [
      "/",
      "/privacy",
      "/invite/some-token",
      "/shared/some-token",
      "/api/shared/some-token",
      "/api/invite/some-token",
      "/api/plaid/webhook",
      "/api/health",
      "/api/mcp",
      "/api/auth/native/config",
      "/api/auth/native/session",
      "/api/auth/revoked",
      "/auth/revoked",
    ]) {
      const response = middleware(makeRequest(path));
      expect(response.status, `expected 200 for ${path}`).toBe(200);
    }
  });

  it("returns 410 Gone for retired web/PWA auth API routes", () => {
    for (const path of [
      "/api/auth/login",
      "/api/auth/register",
      "/api/auth/logout",
      "/api/auth/mfa/setup",
      "/api/auth/mfa/verify",
      "/api/auth/otter-id/start",
      "/api/auth/otter-id/callback",
      "/api/auth/otter-id/link",
      "/api/auth/otter-id/passkeys",
      "/api/auth/otter-id/passkeys/authenticate/options",
    ]) {
      const response = middleware(makeRequest(path));
      expect(response.status, `expected 410 for ${path}`).toBe(410);
    }
  });

  it("redirects retired web/PWA frontend pages to /?deprecated=1", () => {
    for (const path of [
      "/login",
      "/register",
      "/auth/mfa-verify",
      "/oauth",
      "/design-system",
      "/settings",
      "/settings/profile",
      "/settings/group",
      "/settings/sharing",
    ]) {
      const response = middleware(makeRequest(path));
      expect(response.status, `expected 307 for ${path}`).toBe(307);
      expect(response.headers.get("location")).toContain("/?deprecated=1");
    }
  });

  it("returns 401 for protected API routes without a valid 64-hex Bearer DeviceKey", () => {
    expect(middleware(makeRequest("/api/accounts")).status).toBe(401);
    expect(middleware(makeRequest("/api/accounts", "Bearer short")).status).toBe(401);
    expect(middleware(makeRequest("/api/accounts", `Bearer ${"A".repeat(64)}`)).status).toBe(401);
    expect(middleware(makeRequest("/api/auth/native/me")).status).toBe(401);
  });

  it("allows protected API routes when a 64-hex Bearer DeviceKey is present", () => {
    expect(middleware(makeRequest("/api/accounts", VALID_AUTH)).status).toBe(200);
    expect(middleware(makeRequest("/api/auth/native/me", VALID_AUTH)).status).toBe(200);
    expect(middleware(makeRequest("/api/transactions", VALID_AUTH)).status).toBe(200);
  });
});

describe("middleware cross-origin protection", () => {
  it("blocks a cross-origin POST to /api/manual-accounts with 403", () => {
    const response = middleware(
      makePostRequest("/api/manual-accounts", "https://evil.example", "localhost:3000", VALID_AUTH)
    );
    expect(response.status).toBe(403);
  });

  it("allows a same-origin POST with a valid DeviceKey", () => {
    const response = middleware(
      makePostRequest("/api/manual-accounts", "http://localhost:3000", "localhost:3000", VALID_AUTH)
    );
    expect(response.status).toBe(200);
  });

  it("allows POST without Origin/Referer (native iOS URLSession client)", () => {
    const response = middleware(
      makePostRequest("/api/manual-accounts", null, "localhost:3000", VALID_AUTH)
    );
    expect(response.status).toBe(200);
  });

  it("blocks malformed Referer on mutation", () => {
    const response = middleware(
      makePostRequest("/api/manual-accounts", null, "localhost:3000", VALID_AUTH, "not-a-url")
    );
    expect(response.status).toBe(403);
  });

  it("exempts webhook and native session bootstrap endpoints from cross-origin checks", () => {
    for (const path of [
      "/api/plaid/webhook",
      "/api/auth/native/session",
      "/api/auth/revoked",
      "/auth/revoked",
    ]) {
      const response = middleware(makePostRequest(path, "https://other.example", "localhost:3000"));
      expect(response.status, `expected 200 for ${path}`).toBe(200);
    }
  });
});
