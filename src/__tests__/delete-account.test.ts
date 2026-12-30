import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  mockGetSession,
  mockSelect,
  mockDelete,
  mockItemRemove,
} = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
  mockSelect: vi.fn(),
  mockDelete: vi.fn(),
  mockItemRemove: vi.fn(),
}));

vi.mock("@/lib/auth/get-user-id", () => ({
  getAuthenticatedDeviceSession: mockGetSession,
  isAuthError: (e: unknown) => e instanceof Error && e.name === "AuthError",
  authErrorStatus: (e: { status?: number }) => e?.status ?? 401,
}));

vi.mock("@/lib/plaid", () => ({
  plaidClient: { itemRemove: mockItemRemove },
}));

vi.mock("@/lib/crypto", () => ({
  decrypt: vi.fn(() => "access-sandbox-123"),
}));

vi.mock("@/lib/db/with-user", () => ({
  withUser: vi.fn(async (_userId: string, fn: (tx: unknown) => unknown) =>
    fn({ select: mockSelect, delete: mockDelete })
  ),
}));

vi.mock("@/lib/logging", () => ({
  logServerError: vi.fn(),
  logAuthEvent: vi.fn(),
}));

import { NextRequest } from "next/server";
import { DELETE } from "@/app/api/auth/delete-account/route";

function makeDelete(body: unknown) {
  return new NextRequest("http://localhost:3000/api/auth/delete-account", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mockGetSession.mockResolvedValue({
    sessionId: "sess-1",
    userId: "user-123",
    otterIdSub: "oid-123",
    phoneName: "iPhone",
    member: { active: true, owner: false },
  });
  mockSelect.mockImplementation((projection?: unknown) => ({
    from: vi.fn(() => ({
      where: vi.fn(() => (projection ? [{ id: "user-123" }] : [])),
    })),
  }));
  mockDelete.mockReturnValue({ where: vi.fn(() => Promise.resolve()) });
});

describe("delete-account (Archetype 2 native session)", () => {
  it("returns 400 when confirmDelete is missing or false", async () => {
    expect((await DELETE(makeDelete({}))).status).toBe(400);
    expect((await DELETE(makeDelete({ confirmDelete: false }))).status).toBe(400);
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("revokes Plaid tokens and deletes the user when confirmed", async () => {
    mockSelect.mockImplementation((projection?: unknown) => ({
      from: vi.fn(() => ({
        where: vi.fn(() =>
          projection
            ? [{ id: "user-123" }]
            : [{ institutionName: "Sandbox Bank", accessTokenEncrypted: "enc" }]
        ),
      })),
    }));
    const res = await DELETE(makeDelete({ confirmDelete: true }));
    expect(res.status).toBe(200);
    expect(mockItemRemove).toHaveBeenCalledWith({
      access_token: "access-sandbox-123",
    });
    expect(mockDelete).toHaveBeenCalled();
  });
});
