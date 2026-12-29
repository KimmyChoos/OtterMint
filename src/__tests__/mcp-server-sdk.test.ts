// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const {
  mockDbExecute,
  mockWithUser,
  mockRecordEvent,
  mockGetAgentNetWorth,
  mockListAgentAccounts,
  mockGetAgentBalanceHistory,
  mockListManual,
  mockCreateManual,
  mockUpdateManual,
  mockDeleteManual,
  mockRecomputeGroups,
  mockSearchTxns,
  mockGetSimilar,
  mockSetCategory,
  mockResetCategory,
  mockListCategories,
  mockListMemories,
  mockRememberCategory,
  mockForgetCategory,
  mockListUncategorized,
  mockGetUserCashflow,
  mockListCashflowItems,
  mockGetAgentTrends,
  mockGetRecurring,
  mockGetPortfolio,
  mockListHoldings,
  mockGetHoldingHistory,
  mockGetInvestmentActivity,
  mockGetFirePlan,
  mockProjectFire,
  mockSaveFirePlan,
  mockRefreshUserAccounts,
  mockGetHousehold,
  mockListHouseholdAccounts,
  mockGetHouseholdNetWorth,
  mockCheckRateLimit,
  mockWithIdempotency,
} = vi.hoisted(() => ({
  mockDbExecute: vi.fn(),
  mockWithUser: vi.fn(),
  mockRecordEvent: vi.fn(),
  mockGetAgentNetWorth: vi.fn(),
  mockListAgentAccounts: vi.fn(),
  mockGetAgentBalanceHistory: vi.fn(),
  mockListManual: vi.fn(),
  mockCreateManual: vi.fn(),
  mockUpdateManual: vi.fn(),
  mockDeleteManual: vi.fn(),
  mockRecomputeGroups: vi.fn(),
  mockSearchTxns: vi.fn(),
  mockGetSimilar: vi.fn(),
  mockSetCategory: vi.fn(),
  mockResetCategory: vi.fn(),
  mockListCategories: vi.fn(),
  mockListMemories: vi.fn(),
  mockRememberCategory: vi.fn(),
  mockForgetCategory: vi.fn(),
  mockListUncategorized: vi.fn(),
  mockGetUserCashflow: vi.fn(),
  mockListCashflowItems: vi.fn(),
  mockGetAgentTrends: vi.fn(),
  mockGetRecurring: vi.fn(),
  mockGetPortfolio: vi.fn(),
  mockListHoldings: vi.fn(),
  mockGetHoldingHistory: vi.fn(),
  mockGetInvestmentActivity: vi.fn(),
  mockGetFirePlan: vi.fn(),
  mockProjectFire: vi.fn(),
  mockSaveFirePlan: vi.fn(),
  mockRefreshUserAccounts: vi.fn(),
  mockGetHousehold: vi.fn(),
  mockListHouseholdAccounts: vi.fn(),
  mockGetHouseholdNetWorth: vi.fn(),
  mockCheckRateLimit: vi.fn(),
  mockWithIdempotency: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ db: { execute: mockDbExecute } }));
vi.mock("@/lib/db/with-user", () => ({ withUser: mockWithUser }));
vi.mock("@/lib/mcp/activity", () => ({ recordAgentTokenEvent: mockRecordEvent }));
vi.mock("@/lib/mcp/idempotency", () => ({
  withMutationIdempotency: mockWithIdempotency,
}));
vi.mock("@/lib/rate-limit", () => ({
  getClientIp: () => "198.51.100.10",
  limit: mockCheckRateLimit,
}));
vi.mock("@/lib/services/net-worth", () => ({
  getAgentNetWorth: mockGetAgentNetWorth,
}));
vi.mock("@/lib/services/accounts", () => ({
  listAgentAccounts: mockListAgentAccounts,
  getAgentAccountBalanceHistory: mockGetAgentBalanceHistory,
}));
vi.mock("@/lib/services/manual-accounts", () => ({
  listUserManualAccounts: mockListManual,
  createUserManualAccount: mockCreateManual,
  updateUserManualAccount: mockUpdateManual,
  deleteAgentManualAccount: mockDeleteManual,
  recomputeGroupsBestEffort: mockRecomputeGroups,
}));
vi.mock("@/lib/services/transactions", () => ({
  searchAgentTransactions: mockSearchTxns,
  getSimilarTransactionsForUser: mockGetSimilar,
  setUserTransactionCategory: mockSetCategory,
  resetUserTransactionCategory: mockResetCategory,
  listUserCategories: mockListCategories,
  listUserCategoryMemories: mockListMemories,
  rememberUserCategory: mockRememberCategory,
  forgetUserCategory: mockForgetCategory,
  listUserUncategorized: mockListUncategorized,
}));
vi.mock("@/lib/services/cashflow", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/services/cashflow")>();
  return {
    ...actual,
    getUserCashflow: mockGetUserCashflow,
    listUserCashflowItems: mockListCashflowItems,
    getAgentTrends: mockGetAgentTrends,
    getUserRecurringCharges: mockGetRecurring,
  };
});
vi.mock("@/lib/services/investments", () => ({
  getAgentPortfolio: mockGetPortfolio,
  listAgentHoldings: mockListHoldings,
  getAgentHoldingHistory: mockGetHoldingHistory,
  getAgentInvestmentActivity: mockGetInvestmentActivity,
}));
vi.mock("@/lib/services/fire", () => ({
  getAgentFirePlan: mockGetFirePlan,
  projectAgentFire: mockProjectFire,
  saveAgentFirePlan: mockSaveFirePlan,
}));
vi.mock("@/lib/services/refresh", () => ({
  refreshUserAccounts: mockRefreshUserAccounts,
}));
vi.mock("@/lib/services/household", () => ({
  getAgentHouseholdSummary: mockGetHousehold,
  listAgentHouseholdAccounts: mockListHouseholdAccounts,
  getAgentHouseholdNetWorth: mockGetHouseholdNetWorth,
}));
vi.mock("@/lib/logging", () => ({ logServerError: vi.fn() }));

import { POST } from "@/app/api/mcp/route";
import { expandPresetScopes, type AgentScope } from "@/lib/mcp/scopes";
import { generateAgentToken } from "@/lib/mcp/tokens";

const USER_ID = "22222222-2222-4222-8222-222222222222";
const TOKEN_ID = "11111111-1111-4111-8111-111111111111";

const receipts = new Map<string, { payload: Record<string, unknown>; args: string }>();

function configureToken(scopes: AgentScope[]) {
  const { raw } = generateAgentToken();
  mockDbExecute.mockResolvedValue([
    {
      id: TOKEN_ID,
      user_id: USER_ID,
      label: "SDK Test",
      token_prefix: raw.slice(0, 12),
      scopes,
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
    },
  ]);
  return raw;
}

async function createSdkClient(rawToken: string) {
  const client = new Client({ name: "ottermint-test-client", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(
    new URL("http://localhost:3000/api/mcp"),
    {
      requestInit: {
        headers: {
          Authorization: `Bearer ${rawToken}`,
        },
      },
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set("host", "localhost:3000");
        const req = new Request(String(input), { ...init, headers });
        return POST(req);
      },
    }
  );
  await client.connect(transport);
  return { client, transport };
}

const originalFetch = globalThis.fetch;

beforeEach(() => {
  vi.clearAllMocks();
  receipts.clear();
  process.env.MCP_ENABLED = "true";
  delete process.env.MCP_WRITES_ENABLED;
  delete process.env.MCP_ALLOWED_HOSTS;

  // Block any accidental outbound network calls during MCP tool tests.
  globalThis.fetch = vi.fn(async (url: unknown) => {
    throw new Error(`Unexpected outbound fetch blocked: ${String(url)}`);
  }) as unknown as typeof fetch;

  mockWithUser.mockImplementation(async (_uid: string, fn: (tx: unknown) => unknown) =>
    fn({})
  );
  mockRecordEvent.mockResolvedValue(undefined);
  mockCheckRateLimit.mockResolvedValue({
    success: true,
    remaining: 50,
    reset: Date.now() + 60_000,
  });
  mockWithIdempotency.mockImplementation(async (_tx, input) => {
    if (!input.mutationId) {
      const res = await input.execute();
      return { status: "executed", payload: res.payload, replayed: false };
    }
    const key = `${input.toolName}:${input.mutationId}`;
    const canonical = JSON.stringify(input.canonicalArgs);
    const prev = receipts.get(key);
    if (prev) {
      if (prev.args !== canonical) {
        return {
          status: "conflict",
          error: "mutationId was already used for this tool with different arguments.",
        };
      }
      return { status: "replayed", payload: prev.payload, replayed: true };
    }
    const res = await input.execute();
    if (res.ok) receipts.set(key, { payload: res.payload, args: canonical });
    return { status: "executed", payload: res.payload, replayed: false };
  });

  mockGetAgentNetWorth.mockResolvedValue({
    current: { assets: "10000.00", liabilities: "1000.00", netWorth: "9000.00", accountCount: 2 },
    snapshots: [{ date: "2026-12-01", netWorth: "9000.00" }],
    coverageEvents: [],
    periodChange: null,
  });
  mockListAgentAccounts.mockResolvedValue({
    accounts: [{ id: 1, name: "Checking", type: "depository", currentBalance: "5000.00", connectionStatus: "ok", errorCode: null }],
    institutions: [{ id: 10, institutionName: "Synthetic Bank", connectionStatus: "ok", errorCode: null }],
  });
  mockGetUserCashflow.mockResolvedValue({
    months: [
      {
        month: "2026-12",
        partial: true,
        income: "5000.00",
        spending: "2000.00",
        savings: "1000.00",
        netCashFlow: "3000.00",
        spendingByCategory: [{ key: "FOOD_AND_DRINK_GROCERIES", primary: "FOOD_AND_DRINK", total: "400.00" }],
        incomeItems: [{ id: 99, date: "2026-12-01", amount: "5000.00", name: "SECRET PAYROLL", merchantName: null, categoryKey: "INCOME_SALARY", accountName: "Checking" }],
        savingsItems: [{ id: 100, date: "2026-12-02", amount: "1000.00", name: "SECRET TRANSFER", merchantName: null, categoryKey: "TRANSFER_OUT_SAVINGS", accountName: "Checking" }],
      },
    ],
  });
  mockGetAgentTrends.mockResolvedValue({
    periodLabel: "Dec 2026",
    totals: { income: "5000.00", spending: "2000.00", savings: "1000.00", netCashFlow: "3000.00" },
    months: [{ month: "2026-12", partial: true, income: "5000.00", spending: "2000.00", savings: "1000.00", netCashFlow: "3000.00", spendingByCategory: [] }],
  });
  mockGetHousehold.mockResolvedValue({ inHousehold: false, group: null, members: [] });
  mockGetHouseholdNetWorth.mockResolvedValue({ inHousehold: false, current: null, snapshots: [], coverageEvents: [], periodChange: null });
  mockListHouseholdAccounts.mockResolvedValue({ inHousehold: false, accounts: [], manualAccounts: [] });
  mockCreateManual.mockResolvedValue({
    id: 55,
    name: "Savings Bond",
    type: "asset",
    subtype: "bond",
    balance: "5000.00",
    isoCurrencyCode: "USD",
    notes: null,
    createdAt: new Date("2026-12-27T12:00:00Z"),
    updatedAt: new Date("2026-12-27T12:00:00Z"),
  });
  mockDeleteManual.mockResolvedValue({ deleted: true, name: "Savings Bond" });
  mockUpdateManual.mockResolvedValue({
    id: 55,
    name: "Savings Bond",
    type: "asset",
    subtype: "bond",
    balance: "5500.00",
    isoCurrencyCode: "USD",
    notes: null,
    createdAt: new Date("2026-12-27T12:00:00Z"),
    updatedAt: new Date("2026-12-27T12:05:00Z"),
  });
  mockSetCategory.mockResolvedValue({
    status: 200,
    dryRun: true,
    matchKey: "acme coffee",
    affectedCount: 3,
    samples: [{ id: 1, date: "2026-12-10", name: "Acme Coffee", amount: "5.00" }],
  });
  mockResetCategory.mockResolvedValue(true);
  mockRememberCategory.mockResolvedValue({
    ok: true,
    dryRun: true,
    matchKey: "acme coffee",
    affectedCount: 3,
    samples: [],
  });
  mockForgetCategory.mockResolvedValue(true);
  mockSaveFirePlan.mockResolvedValue({
    ok: true,
    plan: { version: 1, assumptions: { yourAge: 36 }, appAccounts: {}, typedAccounts: [] },
    savedAt: "2026-12-27T12:10:00.000Z",
    hiddenAppAccountSelectionsPreserved: 2,
  });
  mockRefreshUserAccounts.mockResolvedValue({
    success: true,
    refreshedCount: 1,
    skippedFreshCount: 1,
  });
  mockRecomputeGroups.mockResolvedValue(undefined);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("MCP server via @modelcontextprotocol/sdk Client", () => {
  it("filters tools/list by preset and write flag, and serves ottermint://access", async () => {
    const readToken = configureToken(expandPresetScopes("read_only"));
    const { client, transport } = await createSdkClient(readToken);
    try {
      const list = await client.listTools();
      const names = list.tools.map((t) => t.name);
      expect(names).toContain("get_net_worth");
      expect(names).toContain("list_cashflow_items");
      expect(names).toContain("project_fire");
      expect(names).not.toContain("create_manual_account");
      expect(names).not.toContain("get_household");
      expect(names).not.toContain("refresh_accounts");

      const resource = await client.readResource({ uri: "ottermint://access" });
      const textContent = resource.contents[0] as { text: string };
      const parsed = JSON.parse(textContent.text);
      expect(parsed.writesEnabled).toBe(false);
      expect(parsed.inHousehold).toBeNull();
      expect(parsed.alwaysExcluded).toContain("Account deletion");
    } finally {
      await client.close();
      await transport.close();
    }

    // With full_access + writes disabled, household reads appear but writes stay hidden
    const fullToken = configureToken(expandPresetScopes("full_access"));
    const second = await createSdkClient(fullToken);
    try {
      const list = await second.client.listTools();
      const names = list.tools.map((t) => t.name);
      expect(names).toContain("get_household");
      expect(names).not.toContain("create_manual_account");
      expect(names).not.toContain("refresh_accounts");
    } finally {
      await second.client.close();
      await second.transport.close();
    }

    // With full_access + MCP_WRITES_ENABLED=true, all 31 tools appear with proper destructive annotations
    process.env.MCP_WRITES_ENABLED = "true";
    const third = await createSdkClient(fullToken);
    try {
      const list = await third.client.listTools();
      expect(list.tools).toHaveLength(31);
      const byName = new Map(list.tools.map((t) => [t.name, t]));
      expect(byName.get("delete_manual_account")?.annotations?.destructiveHint).toBe(true);
      expect(byName.get("reset_transaction_category")?.annotations?.destructiveHint).toBe(true);
      expect(byName.get("forget_category")?.annotations?.destructiveHint).toBe(true);
      expect(byName.get("remember_category")?.annotations?.destructiveHint).toBe(true);
      expect(byName.get("get_net_worth")?.annotations?.readOnlyHint).toBe(true);
    } finally {
      await third.client.close();
      await third.transport.close();
    }
  });

  it("strips embedded income/savings line items from get_cashflow and omits sensitive fields", async () => {
    const token = configureToken(["cashflow:read", "accounts:read"]);
    const { client, transport } = await createSdkClient(token);
    try {
      const cf = await client.callTool({ name: "get_cashflow", arguments: { months: 1 } });
      const cfText = (cf.content as Array<{ text: string }>)[0].text;
      expect(cfText).not.toContain("incomeItems");
      expect(cfText).not.toContain("savingsItems");
      expect(cfText).not.toContain("SECRET PAYROLL");
      expect(cfText).not.toContain("SECRET TRANSFER");

      const acct = await client.callTool({ name: "list_accounts", arguments: {} });
      const acctText = (acct.content as Array<{ text: string }>)[0].text;
      expect(acctText).not.toContain("mask");
      expect(acctText).not.toContain("errorMessage");
      expect(acctText).not.toContain("transactionsCursor");
      expect(acctText).not.toContain("coverageFingerprint");
      expect(acctText).not.toContain("reconstructionNotes");
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it("blocks unauthorized direct tool calls (including applyToSimilar without categories:write) and logs denied", async () => {
    process.env.MCP_WRITES_ENABLED = "true";
    const token = configureToken(["transactions:categorize"]);
    const res = await POST(
      new Request("http://localhost:3000/api/mcp", {
        method: "POST",
        headers: {
          host: "localhost:3000",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "tools/call",
          params: {
            name: "set_transaction_category",
            arguments: {
              transactionId: 10,
              category: "FOOD_AND_DRINK",
              categoryDetailed: "FOOD_AND_DRINK_GROCERIES",
              applyToSimilar: true,
            },
          },
        }),
      })
    );
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.error.code).toBe(-32003);
    expect(mockSetCategory).not.toHaveBeenCalled();
    expect(mockRecordEvent).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({ toolName: "set_transaction_category", outcome: "denied" })
    );
  });

  it("gates project_fire behind all four required scopes", async () => {
    mockProjectFire.mockResolvedValue({
      ok: true,
      asOf: "2026-12-27",
      savedAt: null,
      earliestRetirementMonths: 120,
      earliestRetirementAge: 45,
      simulatedRetirementMonths: 120,
      simulatedRetirementAge: 45,
      status: { ok: true, text: "Lasts to 95" },
      endingBalance: 1000000,
      gapMonth: null,
      outMonth: null,
      accountsIncluded: [],
      timeline: [],
    });

    const required: AgentScope[] = [
      "fire:read",
      "accounts:read",
      "manual_accounts:read",
      "cashflow:read",
    ];
    for (const omitted of required) {
      const partialScopes = required.filter((s) => s !== omitted);
      const token = configureToken(partialScopes);
      const { client, transport } = await createSdkClient(token);
      try {
        const list = await client.listTools();
        expect(list.tools.map((t) => t.name)).not.toContain("project_fire");
      } finally {
        await client.close();
        await transport.close();
      }

      const directRes = await POST(
        new Request("http://localhost:3000/api/mcp", {
          method: "POST",
          headers: {
            host: "localhost:3000",
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 50,
            method: "tools/call",
            params: { name: "project_fire", arguments: {} },
          }),
        })
      );
      expect(directRes.status).toBe(403);
    }

    const fullFireToken = configureToken(required);
    const { client, transport } = await createSdkClient(fullFireToken);
    try {
      const list = await client.listTools();
      expect(list.tools.map((t) => t.name)).toContain("project_fire");
      const res = await client.callTool({ name: "project_fire", arguments: {} });
      expect(res.isError).toBeFalsy();
      expect(mockProjectFire).toHaveBeenCalledTimes(1);
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it("tests all 9 write tools allowed vs denied by scope and MCP_WRITES_ENABLED", async () => {
    const writeCases: Array<{
      name: string;
      args: Record<string, unknown>;
      requiredScope: AgentScope;
    }> = [
      {
        name: "create_manual_account",
        args: { name: "Bond", type: "asset", balance: "100.00" },
        requiredScope: "manual_accounts:write",
      },
      {
        name: "update_manual_account",
        args: { id: 55, name: "Bond", type: "asset", balance: "120.00" },
        requiredScope: "manual_accounts:write",
      },
      {
        name: "delete_manual_account",
        args: { id: 55 },
        requiredScope: "manual_accounts:delete",
      },
      {
        name: "set_transaction_category",
        args: {
          transactionId: 1,
          category: "FOOD_AND_DRINK",
          categoryDetailed: "FOOD_AND_DRINK_COFFEE",
          applyToSimilar: false,
        },
        requiredScope: "transactions:categorize",
      },
      {
        name: "reset_transaction_category",
        args: { transactionId: 1 },
        requiredScope: "transactions:reset_category",
      },
      {
        name: "remember_category",
        args: {
          matchKey: "acme coffee",
          category: "FOOD_AND_DRINK",
          categoryDetailed: "FOOD_AND_DRINK_COFFEE",
          dryRun: true,
        },
        requiredScope: "categories:write",
      },
      {
        name: "forget_category",
        args: { id: 7 },
        requiredScope: "categories:delete",
      },
      {
        name: "save_fire_plan",
        args: { expectedSavedAt: null, assumptions: { yourAge: 36 } },
        requiredScope: "fire:write",
      },
      {
        name: "refresh_accounts",
        args: {},
        requiredScope: "plaid:refresh",
      },
    ];

    const callDirect = async (rawToken: string, name: string, args: Record<string, unknown>) =>
      POST(
        new Request("http://localhost:3000/api/mcp", {
          method: "POST",
          headers: {
            host: "localhost:3000",
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${rawToken}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 77,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        })
      );

    // 1. Denied when MCP_WRITES_ENABLED is unset even with full_access
    delete process.env.MCP_WRITES_ENABLED;
    const fullToken = configureToken(expandPresetScopes("full_access"));
    for (const tc of writeCases) {
      const denied = await callDirect(fullToken, tc.name, tc.args);
      expect(denied.status).toBe(403);
    }

    // 2. Denied when missing the specific scope even with MCP_WRITES_ENABLED=true
    process.env.MCP_WRITES_ENABLED = "true";
    for (const tc of writeCases) {
      const withoutScope = expandPresetScopes("full_access").filter(
        (s) => s !== tc.requiredScope
      );
      const token = configureToken(withoutScope);
      const denied = await callDirect(token, tc.name, tc.args);
      expect(denied.status).toBe(403);
    }

    // 3. Allowed when both MCP_WRITES_ENABLED=true and required scope are present
    const allowedToken = configureToken(expandPresetScopes("full_access"));
    const { client, transport } = await createSdkClient(allowedToken);
    try {
      for (const tc of writeCases) {
        const res = await client.callTool({ name: tc.name, arguments: tc.args });
        expect(res.isError, `${tc.name} should succeed`).toBeFalsy();
      }
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it("executes authorized writes, enforces idempotency replay/conflict, dryRun previews, and Plaid refresh quota", async () => {
    process.env.MCP_WRITES_ENABLED = "true";
    const token = configureToken(expandPresetScopes("full_access"));
    const { client, transport } = await createSdkClient(token);
    try {
      // Idempotent create replay
      const firstCreate = await client.callTool({
        name: "create_manual_account",
        arguments: {
          name: "Savings Bond",
          type: "asset",
          subtype: "bond",
          balance: "5000.00",
          mutationId: "mut-create-0001",
        },
      });
      const firstPayload = JSON.parse((firstCreate.content as Array<{ text: string }>)[0].text);
      expect(firstPayload.replayed).toBe(false);

      const secondCreate = await client.callTool({
        name: "create_manual_account",
        arguments: {
          name: "Savings Bond",
          type: "asset",
          subtype: "bond",
          balance: "5000.00",
          mutationId: "mut-create-0001",
        },
      });
      const secondPayload = JSON.parse((secondCreate.content as Array<{ text: string }>)[0].text);
      expect(secondPayload.replayed).toBe(true);
      expect(mockCreateManual).toHaveBeenCalledTimes(1);

      // Mismatched args with same mutationId -> error
      const conflictCreate = await client.callTool({
        name: "create_manual_account",
        arguments: {
          name: "Different Name",
          type: "asset",
          balance: "9999.00",
          mutationId: "mut-create-0001",
        },
      });
      expect(conflictCreate.isError).toBe(true);

      // Dry-run category preview
      const preview = await client.callTool({
        name: "set_transaction_category",
        arguments: {
          transactionId: 1,
          category: "FOOD_AND_DRINK",
          categoryDetailed: "FOOD_AND_DRINK_COFFEE",
          applyToSimilar: true,
          dryRun: true,
        },
      });
      const previewPayload = JSON.parse((preview.content as Array<{ text: string }>)[0].text);
      expect(previewPayload.dryRun).toBe(true);
      expect(previewPayload.affectedCount).toBe(3);

      // Save FIRE plan preserves hidden selections
      const fireSave = await client.callTool({
        name: "save_fire_plan",
        arguments: {
          expectedSavedAt: null,
          assumptions: { yourAge: 36 },
        },
      });
      const firePayload = JSON.parse((fireSave.content as Array<{ text: string }>)[0].text);
      expect(firePayload.hiddenAppAccountSelectionsPreserved).toBe(2);

      // Plaid refresh allowed then rate-limited
      const refreshOk = await client.callTool({ name: "refresh_accounts", arguments: {} });
      expect(refreshOk.isError).toBeFalsy();
      expect(mockRefreshUserAccounts).toHaveBeenCalledTimes(1);

      mockCheckRateLimit.mockImplementation(async (name: string) => {
        if (name === "accountsRefresh") {
          return {
            success: false,
            remaining: 0,
            reset: Date.now() + 300_000,
          };
        }
        return {
          success: true,
          remaining: 50,
          reset: Date.now() + 60_000,
        };
      });
      const refreshLimited = await client.callTool({ name: "refresh_accounts", arguments: {} });
      expect(refreshLimited.isError).toBe(true);
      expect(mockRefreshUserAccounts).toHaveBeenCalledTimes(1);
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it("rejects impossible calendar dates, future portfolio end dates, reversed ranges, and half-specified trend ranges", async () => {
    const token = configureToken([
      "transactions:read",
      "investments:read",
      "cashflow:read",
    ]);
    const { client, transport } = await createSdkClient(token);
    try {
      const badDate = await client.callTool({
        name: "search_transactions",
        arguments: { from: "2026-02-31" },
      });
      expect(badDate.isError).toBe(true);

      const futureEnd = await client.callTool({
        name: "get_portfolio",
        arguments: { end: "2099-01-01" },
      });
      expect(futureEnd.isError).toBe(true);
      expect((futureEnd.content as Array<{ text: string }>)[0].text).toContain(
        "future"
      );

      const badRange = await client.callTool({
        name: "get_investment_activity",
        arguments: { from: "2026-12-20", to: "2026-12-01" },
      });
      expect(badRange.isError).toBe(true);
      expect((badRange.content as Array<{ text: string }>)[0].text).toContain(
        "from must not be after to"
      );

      const partialTrend = await client.callTool({
        name: "get_trends",
        arguments: { from: "2026-06" },
      });
      expect(partialTrend.isError).toBe(true);
      expect((partialTrend.content as Array<{ text: string }>)[0].text).toContain(
        "both from and to"
      );

      const badZone = await client.callTool({
        name: "get_trends",
        arguments: { preset: "MTD", timeZone: "Not/A_Zone" },
      });
      expect(badZone.isError).toBe(true);
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it("denies get_cashflow and get_trends when token lacks cashflow:read", async () => {
    const token = configureToken([
      "net_worth:read",
      "investments:read",
      "recurring:read",
    ]);
    const { client, transport } = await createSdkClient(token);
    try {
      const list = await client.listTools();
      const names = list.tools.map((t) => t.name);
      expect(names).not.toContain("get_cashflow");
      expect(names).not.toContain("get_trends");
    } finally {
      await client.close();
      await transport.close();
    }

    for (const toolName of ["get_cashflow", "get_trends"]) {
      const res = await POST(
        new Request("http://localhost:3000/api/mcp", {
          method: "POST",
          headers: {
            host: "localhost:3000",
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 101,
            method: "tools/call",
            params: { name: toolName, arguments: {} },
          }),
        })
      );
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error.code).toBe(-32003);
    }
  });
});
