// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const {
  mockGetUserId,
  mockLinkTokenCreate,
  mockLinkTokenGet,
  mockExchange,
  mockRefresh,
  mockWithUser,
  mockDecrypt,
} = vi.hoisted(() => ({
  mockGetUserId: vi.fn(),
  mockLinkTokenCreate: vi.fn(),
  mockLinkTokenGet: vi.fn(),
  mockExchange: vi.fn(),
  mockRefresh: vi.fn(),
  mockWithUser: vi.fn(),
  mockDecrypt: vi.fn(),
}));

vi.mock("@/lib/auth/get-user-id", () => ({
  getUserId: mockGetUserId,
  isAuthError: (e: unknown) => e instanceof Error && e.name === "AuthError",
  authErrorStatus: (e: { status?: number }) => e?.status ?? 401,
}));

vi.mock("@/lib/plaid", () => ({
  plaidClient: {
    linkTokenCreate: mockLinkTokenCreate,
    linkTokenGet: mockLinkTokenGet,
  },
}));

vi.mock("@/lib/services/plaid-exchange", () => ({
  exchangeAndPersistPlaidPublicToken: mockExchange,
}));

vi.mock("@/lib/services/refresh", () => ({
  refreshUserAccounts: mockRefresh,
}));

vi.mock("@/lib/db/with-user", () => ({
  withUser: mockWithUser,
}));

vi.mock("@/lib/crypto", () => ({
  decrypt: mockDecrypt,
}));

vi.mock("@/lib/logging", () => ({
  logServerError: vi.fn(),
}));

import { POST as createLinkTokenPost } from "@/app/api/plaid/create-link-token/route";
import { POST as createUpdateLinkTokenPost } from "@/app/api/plaid/create-update-link-token/route";
import { POST as completeHostedLinkPost } from "@/app/api/plaid/hosted-link/complete/route";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetUserId.mockResolvedValue(USER_ID);
  mockDecrypt.mockReturnValue("access-sandbox-123");
  mockExchange.mockResolvedValue({ itemId: 42, alreadyLinked: false });
  mockRefresh.mockResolvedValue({ success: true, refreshedCount: 1, skippedFreshCount: 0 });
  mockLinkTokenCreate.mockResolvedValue({
    data: {
      link_token: "link-sandbox-abc",
      hosted_link_url: "https://hosted.plaid.example/link/abc",
    },
  });
});

describe("Plaid Hosted Link routes", () => {
  it("creates hosted link token with is_mobile_app and ignores stale PLAID_REDIRECT_URI", async () => {
    process.env.PLAID_REDIRECT_URI = "https://stale.example/oauth";
    try {
      const res = await createLinkTokenPost(
        new NextRequest("http://localhost:3000/api/plaid/create-link-token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "hosted" }),
        })
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        link_token: "link-sandbox-abc",
        hosted_link_url: "https://hosted.plaid.example/link/abc",
      });
      const callArg = mockLinkTokenCreate.mock.calls[0][0];
      expect(callArg.hosted_link).toEqual({
        completion_redirect_uri: "ottermint://plaid-complete",
        is_mobile_app: true,
      });
      expect(callArg.redirect_uri).toBeUndefined();
    } finally {
      delete process.env.PLAID_REDIRECT_URI;
    }
  });

  it("forwards PLAID_HOSTED_REDIRECT_URI when explicitly set in hosted mode", async () => {
    process.env.PLAID_REDIRECT_URI = "https://stale.example/oauth";
    process.env.PLAID_HOSTED_REDIRECT_URI = "https://hosted-return.example/plaid";
    try {
      const res = await createLinkTokenPost(
        new NextRequest("http://localhost:3000/api/plaid/create-link-token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "hosted" }),
        })
      );
      expect(res.status).toBe(200);
      expect(mockLinkTokenCreate.mock.calls[0][0].redirect_uri).toBe(
        "https://hosted-return.example/plaid"
      );
    } finally {
      delete process.env.PLAID_REDIRECT_URI;
      delete process.env.PLAID_HOSTED_REDIRECT_URI;
    }
  });

  it("rejects non-ottermint completionRedirectUri in hosted mode", async () => {
    const res = await createLinkTokenPost(
      new NextRequest("http://localhost:3000/api/plaid/create-link-token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: "hosted",
          completionRedirectUri: "https://evil.example/cb",
        }),
      })
    );
    expect(res.status).toBe(400);
    expect(mockLinkTokenCreate).not.toHaveBeenCalled();
  });

  it("creates update-mode hosted link token for existing user item", async () => {
    mockWithUser.mockResolvedValueOnce([{ id: 7, accessTokenEncrypted: "enc" }]);
    const res = await createUpdateLinkTokenPost(
      new NextRequest("http://localhost:3000/api/plaid/create-update-link-token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ itemId: 7, mode: "hosted" }),
      })
    );
    expect(res.status).toBe(200);
    expect(mockLinkTokenCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        access_token: "access-sandbox-123",
        hosted_link: {
          completion_redirect_uri: "ottermint://plaid-complete",
          is_mobile_app: true,
        },
      })
    );
  });

  it("exchanges linked items idempotently on complete and returns incomplete when exited early", async () => {
    mockLinkTokenGet.mockResolvedValueOnce({
      data: {
        link_sessions: [
          {
            results: {
              item_add_results: [
                {
                  public_token: "public-sandbox-1",
                  institution: { institution_id: "ins_1", name: "Sandbox Bank" },
                },
                {
                  public_token: "public-sandbox-2",
                  institution: { institution_id: "ins_2", name: "Second Bank" },
                },
              ],
            },
          },
        ],
      },
    });
    mockExchange
      .mockResolvedValueOnce({ itemId: 10, alreadyLinked: false })
      .mockResolvedValueOnce({ itemId: 11, alreadyLinked: true });

    const ok = await completeHostedLinkPost(
      new NextRequest("http://localhost:3000/api/plaid/hosted-link/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ link_token: "link-sandbox-abc" }),
      })
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      success: true,
      linkedCount: 2,
      itemIds: [10, 11],
    });
    expect(mockExchange).toHaveBeenCalledTimes(2);

    mockLinkTokenGet.mockResolvedValueOnce({ data: { link_sessions: [] } });
    const incomplete = await completeHostedLinkPost(
      new NextRequest("http://localhost:3000/api/plaid/hosted-link/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ link_token: "link-sandbox-abc" }),
      })
    );
    expect(incomplete.status).toBe(200);
    expect(await incomplete.json()).toEqual({
      success: false,
      status: "incomplete",
      linkedCount: 0,
      itemIds: [],
    });
  });

  it("clears item error and refreshes accounts on hosted update-mode completion", async () => {
    mockLinkTokenGet.mockResolvedValueOnce({
      data: { link_sessions: [{ exit: null }] },
    });
    mockWithUser.mockResolvedValueOnce([{ id: 7 }]);

    const res = await completeHostedLinkPost(
      new NextRequest("http://localhost:3000/api/plaid/hosted-link/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ link_token: "link-sandbox-upd", mode: "update", itemId: 7 }),
      })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, mode: "update", itemId: 7 });
    expect(mockRefresh).toHaveBeenCalledWith(USER_ID);
  });
});
