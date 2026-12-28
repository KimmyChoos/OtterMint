// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  selectQueue,
  mockInsertedValues,
  mockOnConflict,
  mockPlaidAccountsGet,
  mockSyncTransactions,
  mockSyncHoldings,
  mockSyncInvestmentTxns,
  mockCaptureSnapshots,
  mockRecomputeUser,
  mockRecomputeGroups,
  mockLoadClassified,
  mockBuildUserHistory,
  mockBuildGroupHistory,
  mockLogServerError,
  mockDecrypt,
  updateSetCalls,
} = vi.hoisted(() => ({
  selectQueue: [] as unknown[][],
  mockInsertedValues: [] as unknown[],
  mockOnConflict: vi.fn(),
  mockPlaidAccountsGet: vi.fn(),
  mockSyncTransactions: vi.fn(),
  mockSyncHoldings: vi.fn(),
  mockSyncInvestmentTxns: vi.fn(),
  mockCaptureSnapshots: vi.fn(),
  mockRecomputeUser: vi.fn(),
  mockRecomputeGroups: vi.fn(),
  mockLoadClassified: vi.fn(),
  mockBuildUserHistory: vi.fn(),
  mockBuildGroupHistory: vi.fn(),
  mockLogServerError: vi.fn(),
  mockDecrypt: vi.fn(),
  updateSetCalls: [] as unknown[],
}));

function makeSelectChain(result: unknown) {
  const chain: Record<string, unknown> = {};
  for (const m of ["from", "innerJoin", "where", "orderBy", "limit"]) {
    chain[m] = () => chain;
  }
  chain.then = (resolve: (val: unknown) => unknown) => resolve(result);
  return chain;
}

const fakeTx = {
  select: () => makeSelectChain(selectQueue.shift() ?? []),
  insert: () => ({
    values: (vals: unknown) => {
      mockInsertedValues.push(vals);
      return { onConflictDoUpdate: mockOnConflict };
    },
  }),
  update: () => ({
    set: (vals: unknown) => {
      updateSetCalls.push(vals);
      return { where: async () => [] };
    },
  }),
};

vi.mock("@/lib/db/with-user", () => ({
  withUser: vi.fn(async (_uid: string, fn: (tx: unknown) => unknown) => fn(fakeTx)),
}));
vi.mock("@/lib/db/classified-transactions", () => ({
  loadClassifiedTransactions: mockLoadClassified,
  selectClassifiedTransactionRows: vi.fn(async (...args: unknown[]) => (await mockLoadClassified(...args)).rows),
}));
vi.mock("@/lib/net-worth-history-server", () => ({
  buildUserNetWorthHistory: mockBuildUserHistory,
  buildGroupNetWorthHistory: mockBuildGroupHistory,
}));
vi.mock("@/lib/plaid", () => ({
  plaidClient: { accountsGet: mockPlaidAccountsGet },
}));
vi.mock("@/lib/crypto", () => ({ decrypt: mockDecrypt }));
vi.mock("@/lib/sync-transactions", () => ({ syncTransactions: mockSyncTransactions }));
vi.mock("@/lib/sync-holdings", () => ({ syncHoldings: mockSyncHoldings }));
vi.mock("@/lib/sync-investment-transactions", () => ({
  syncInvestmentTransactions: mockSyncInvestmentTxns,
}));
vi.mock("@/lib/capture-snapshots", () => ({
  captureAccountSnapshots: mockCaptureSnapshots,
}));
vi.mock("@/lib/recompute-net-worth", () => ({
  recomputeUserNetWorthSnapshot: mockRecomputeUser,
  recomputeGroupNetWorthSnapshotsForUser: mockRecomputeGroups,
}));
vi.mock("@/lib/logging", () => ({ logServerError: mockLogServerError }));

import { getAgentFirePlan, saveAgentFirePlan } from "@/lib/services/fire";
import { listAgentAccounts } from "@/lib/services/accounts";
import { getAgentNetWorth } from "@/lib/services/net-worth";
import { searchAgentTransactions } from "@/lib/services/transactions";
import {
  getAgentHouseholdSummary,
  listAgentHouseholdAccounts,
} from "@/lib/services/household";
import { refreshUserAccounts } from "@/lib/services/refresh";
import { defaultPlan } from "@/lib/fire-model";
import type { WithUserTx } from "@/lib/db/with-user";

const tx = fakeTx as unknown as WithUserTx;
const originalFetch = globalThis.fetch;

const SENSITIVE_KEYS = [
  "mask",
  "itemId",
  "transactionId",
  "errorMessage",
  "email",
  "coverageFingerprint",
  "reconstructionNotes",
  "accessTokenEncrypted",
  "transactionsCursor",
];

function assertNoSensitiveKeys(obj: unknown, path = "$") {
  if (!obj || typeof obj !== "object") return;
  if (Array.isArray(obj)) {
    obj.forEach((item, i) => assertNoSensitiveKeys(item, `${path}[${i}]`));
    return;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    expect(SENSITIVE_KEYS, `unexpected key ${path}.${k}`).not.toContain(k);
    if (k === "accountId") {
      expect(
        v === null || typeof v === "number",
        `expected app-owned numeric accountId at ${path}.${k}, got ${typeof v}`
      ).toBe(true);
    }
    assertNoSensitiveKeys(v, `${path}.${k}`);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue.length = 0;
  mockInsertedValues.length = 0;
  updateSetCalls.length = 0;
  mockOnConflict.mockResolvedValue(undefined);
  mockDecrypt.mockReturnValue("sandbox-token");
  mockCaptureSnapshots.mockResolvedValue(undefined);
  mockRecomputeUser.mockResolvedValue(undefined);
  mockRecomputeGroups.mockResolvedValue(undefined);
  delete process.env.EXCLUDED_MERCHANT_KEYWORDS;
  globalThis.fetch = vi.fn(async (url: unknown) => {
    throw new Error(`Unexpected outbound fetch blocked: ${String(url)}`);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete process.env.EXCLUDED_MERCHANT_KEYWORDS;
});

describe("MCP service guardrails", () => {
  it("getAgentFirePlan hides unreadable accounts and maps readable plaid IDs to app-owned linked:<id>", async () => {
    const plan = {
      ...defaultPlan(),
      appAccounts: {
        "plaid:plaid_secret_acc_1": { kind: "brokerage", owner: "you" },
        "manual:7": { kind: "ira", owner: "partner" },
      },
    };
    selectQueue.push([{ plan, updatedAt: new Date("2026-12-20T00:00:00.000Z") }]);
    const hiddenView = await getAgentFirePlan(tx, "user-1", {
      canReadLinkedAccounts: false,
      canReadManualAccounts: true,
    });
    expect(hiddenView.appAccounts).toEqual({
      "manual:7": { kind: "ira", owner: "partner" },
    });
    expect(hiddenView.hiddenAppAccountSelectionsCount).toBe(1);
    expect(JSON.stringify(hiddenView)).not.toContain("plaid_secret_acc_1");

    selectQueue.push(
      [{ plan, updatedAt: new Date("2026-12-20T00:00:00.000Z") }],
      [{ id: 42, accountId: "plaid_secret_acc_1" }]
    );
    const visibleView = await getAgentFirePlan(tx, "user-1", {
      canReadLinkedAccounts: true,
      canReadManualAccounts: false,
    });
    expect(visibleView.appAccounts).toEqual({
      "linked:42": { kind: "brokerage", owner: "you" },
    });
    expect(visibleView.hiddenAppAccountSelectionsCount).toBe(1);
    expect(JSON.stringify(visibleView)).not.toContain("plaid_secret_acc_1");
  });

  it("saveAgentFirePlan rejects stale expectedSavedAt and preserves hidden plaid entries on partial updates", async () => {
    const storedPlan = {
      ...defaultPlan(),
      appAccounts: {
        "plaid:hidden_acc": { kind: "k401", owner: "you" },
        "manual:9": { kind: "brokerage", owner: "you" },
      },
    };
    const currentIso = "2026-12-20T00:00:00.000Z";
    selectQueue.push([{ plan: storedPlan, updatedAt: new Date(currentIso) }]);

    const conflict = await saveAgentFirePlan(
      tx,
      "user-1",
      { expectedSavedAt: "2026-12-19T00:00:00.000Z", assumptions: { yourAge: 40 } },
      { canReadLinkedAccounts: false, canReadManualAccounts: false }
    );
    expect(conflict).toEqual({
      ok: false,
      conflict: true,
      currentSavedAt: currentIso,
      error: expect.stringContaining("changed"),
    });
    expect(mockInsertedValues).toHaveLength(0);

    selectQueue.push([{ plan: storedPlan, updatedAt: new Date(currentIso) }]);
    const invalidTimestamp = await saveAgentFirePlan(
      tx,
      "user-1",
      { expectedSavedAt: "not-a-timestamp", assumptions: { yourAge: 40 } },
      { canReadLinkedAccounts: false, canReadManualAccounts: false }
    );
    expect(invalidTimestamp).toEqual({
      ok: false,
      error: "expectedSavedAt must be an ISO timestamp or null",
    });

    selectQueue.push([{ plan: storedPlan, updatedAt: new Date(currentIso) }]);
    const saved = await saveAgentFirePlan(
      tx,
      "user-1",
      {
        // Equivalent UTC offset representation (+00:00 vs Z) should match.
        expectedSavedAt: "2026-12-20T00:00:00+00:00",
        assumptions: { yourAge: 40 },
      },
      { canReadLinkedAccounts: false, canReadManualAccounts: false }
    );
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      expect(saved.hiddenAppAccountSelectionsPreserved).toBe(2);
      expect(saved.plan.assumptions.yourAge).toBe(40);
      expect(saved.plan.appAccounts["plaid:hidden_acc"]).toEqual({
        kind: "k401",
        owner: "you",
      });
      expect(saved.plan.appAccounts["manual:9"]).toEqual({
        kind: "brokerage",
        owner: "you",
      });
    }
  });

  it("omits sensitive fields across accounts, net worth, transactions, and household services, and filters excluded merchants", async () => {
    // listAgentAccounts
    selectQueue.push(
      [
        {
          id: 10,
          itemId: "plaid_item_secret",
          institutionName: "Synthetic Bank",
          accessTokenEncrypted: "enc_secret",
          transactionsCursor: "cursor_secret",
          errorCode: "ITEM_LOGIN_REQUIRED",
          errorMessage: "raw bank error secret",
        },
      ],
      [
        {
          id: 1,
          accountId: "plaid_acct_secret",
          name: "Checking",
          officialName: "Primary Checking",
          type: "depository",
          subtype: "checking",
          mask: "9999",
          currentBalance: "1000.00",
          availableBalance: "900.00",
          limitAmount: null,
          isoCurrencyCode: "USD",
          lastRefreshedAt: new Date(),
        },
      ]
    );
    const accts = await listAgentAccounts(tx, "user-1");
    assertNoSensitiveKeys(accts);
    expect(JSON.stringify(accts)).not.toContain("raw bank error secret");
    expect(JSON.stringify(accts)).not.toContain("9999");

    // getAgentNetWorth
    mockBuildUserHistory.mockResolvedValue({
      snapshots: [
        {
          date: "2026-12-01",
          totalAssets: "1000.00",
          totalLiabilities: "0.00",
          netWorth: "1000.00",
          adjustedTotalAssets: "1000.00",
          adjustedTotalLiabilities: "0.00",
          adjustedNetWorth: "1000.00",
          quality: "observed",
          coverageSegment: 0,
          comparisonSegment: 0,
          depositoryTotal: "1000.00",
          creditTotal: "0.00",
          investmentTotal: "0.00",
          loanTotal: "0.00",
          manualAssetsTotal: "0.00",
          manualLiabilitiesTotal: "0.00",
          coverageFingerprint: "fp_secret",
          reconstructionNotes: "internal_note_secret",
        },
      ],
      coverageEvents: [],
      periodChange: null,
    });
    selectQueue.push([{ type: "depository", currentBalance: "1000.00" }], []);
    const nw = await getAgentNetWorth(tx, "user-1", 30);
    assertNoSensitiveKeys(nw);
    expect(JSON.stringify(nw)).not.toContain("fp_secret");
    expect(JSON.stringify(nw)).not.toContain("internal_note_secret");

    // searchAgentTransactions + EXCLUDED_MERCHANT_KEYWORDS
    process.env.EXCLUDED_MERCHANT_KEYWORDS = "private clinic";
    mockLoadClassified.mockResolvedValue({
      rows: [
        {
          id: 101,
          amount: "25.00",
          date: "2026-12-20",
          name: "Coffee Shop",
          merchantName: "Coffee Shop",
          storedMerchantName: "Coffee Shop",
          category: "FOOD_AND_DRINK",
          categoryDetailed: "FOOD_AND_DRINK_COFFEE",
          userCategory: null,
          userCategoryDetailed: null,
          pending: false,
          accountType: "credit",
          accountSubtype: "credit card",
          accountName: "Card",
        },
        {
          id: 102,
          amount: "150.00",
          date: "2026-12-21",
          name: "SQ *PRIVATE CLINIC",
          merchantName: null,
          storedMerchantName: null,
          category: "MEDICAL",
          categoryDetailed: "MEDICAL_DENTAL_CARE",
          userCategory: null,
          userCategoryDetailed: null,
          pending: false,
          accountType: "credit",
          accountSubtype: "credit card",
          accountName: "Card",
        },
      ],
      memories: [],
    });
    selectQueue.push(
      [{ id: 1, accountId: "plaid_acct_secret", name: "Card" }],
      [
        { id: 101, accountId: "plaid_acct_secret", isoCurrencyCode: "USD" },
        { id: 102, accountId: "plaid_acct_secret", isoCurrencyCode: "USD" },
      ]
    );
    const txns = await searchAgentTransactions(tx, "user-1", {});
    assertNoSensitiveKeys(txns);
    expect(txns.transactions).toHaveLength(1);
    expect(txns.transactions[0].id).toBe(101);
    expect(JSON.stringify(txns)).not.toContain("PRIVATE CLINIC");
    expect(JSON.stringify(txns)).not.toContain("plaid_acct_secret");

    // Household returns inHousehold: false when membership absent
    selectQueue.push([]);
    expect(await getAgentHouseholdSummary(tx, "user-1")).toEqual({
      inHousehold: false,
      group: null,
      members: [],
    });
    selectQueue.push([]);
    expect(await listAgentHouseholdAccounts(tx, "user-1")).toEqual({
      inHousehold: false,
      accounts: [],
      manualAccounts: [],
    });
  });

  it("refreshUserAccounts skips fresh items (<2h), refreshes stale items, captures snapshots, and sanitizes Plaid errors", async () => {
    const freshTime = new Date(Date.now() - 30 * 60 * 1000);
    const staleTime = new Date(Date.now() - 3 * 60 * 60 * 1000);

    selectQueue.push(
      [
        {
          id: 1,
          userId: "user-1",
          institutionName: "Fresh Bank",
          accessTokenEncrypted: "enc1",
          transactionsCursor: "c1",
        },
        {
          id: 2,
          userId: "user-1",
          institutionName: "Stale Bank",
          accessTokenEncrypted: "enc2",
          transactionsCursor: "c2",
        },
        {
          id: 3,
          userId: "user-1",
          institutionName: "Broken Bank",
          accessTokenEncrypted: "enc3",
          transactionsCursor: "c3",
        },
      ],
      [{ id: 11, accountId: "acc_fresh", type: "depository", lastRefreshedAt: freshTime }],
      [{ id: 12, accountId: "acc_stale", type: "investment", lastRefreshedAt: staleTime }],
      [{ id: 13, accountId: "acc_broken", type: "depository", lastRefreshedAt: staleTime }]
    );

    mockPlaidAccountsGet
      .mockResolvedValueOnce({
        data: {
          accounts: [
            {
              account_id: "acc_stale",
              balances: { current: 5000, available: 5000, limit: null },
            },
          ],
        },
      })
      .mockRejectedValueOnce({
        response: {
          data: {
            error_code: "ITEM_LOGIN_REQUIRED",
            error_message: "sensitive upstream token details",
          },
        },
      });
    mockSyncTransactions.mockResolvedValue({ nextCursor: "c2_next" });
    mockSyncHoldings.mockResolvedValue(undefined);
    mockSyncInvestmentTxns.mockResolvedValue(undefined);

    const res = await refreshUserAccounts("user-1");
    expect(res).toEqual({
      success: true,
      refreshedCount: 1,
      skippedFreshCount: 1,
      errors: [{ institutionName: "Broken Bank", error: "ITEM_LOGIN_REQUIRED" }],
    });
    expect(JSON.stringify(res)).not.toContain("sensitive upstream token details");
    expect(mockCaptureSnapshots).toHaveBeenCalledTimes(1);
    expect(mockRecomputeUser).toHaveBeenCalledTimes(1);
    expect(mockRecomputeGroups).toHaveBeenCalledTimes(1);
  });
});
