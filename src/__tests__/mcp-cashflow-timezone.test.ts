// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockLoadClassified } = vi.hoisted(() => ({
  mockLoadClassified: vi.fn(),
}));

vi.mock("@/lib/db/classified-transactions", () => ({
  loadClassifiedTransactions: mockLoadClassified,
  selectClassifiedTransactionRows: vi.fn(
    async (...args: unknown[]) => (await mockLoadClassified(...args)).rows
  ),
}));

import {
  getAgentTrends,
  getUserCashflow,
  isValidTimeZone,
  todayInTimeZone,
} from "@/lib/services/cashflow";
import type { WithUserTx } from "@/lib/db/with-user";

const tx = {} as WithUserTx;

function row(date: string, amount: string, categoryDetailed = "FOOD_AND_DRINK_GROCERIES") {
  return {
    id: Math.floor(Math.random() * 100000),
    date,
    amount,
    name: `Txn ${date}`,
    merchantName: null,
    storedMerchantName: null,
    category: "FOOD_AND_DRINK",
    categoryDetailed,
    userCategory: null,
    userCategoryDetailed: null,
    pending: false,
    accountType: "credit",
    accountSubtype: "credit card",
    accountName: "Card",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("MCP cashflow timezone, future-data, zero, and comparison semantics", () => {
  it("validates IANA time zones and resolves local calendar dates across UTC midnight", () => {
    expect(isValidTimeZone("America/Los_Angeles")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone("Not/A_Zone")).toBe(false);

    const instant = new Date("2026-12-01T04:30:00Z"); // 2026-11-30 20:30 PST
    expect(todayInTimeZone(instant, "America/Los_Angeles")).toBe("2026-11-30");
    expect(todayInTimeZone(instant, "UTC")).toBe("2026-12-01");
  });

  it("uses the caller's time zone for MTD month boundaries and excludes future-dated rows", async () => {
    vi.setSystemTime(new Date("2026-12-01T04:30:00Z"));
    mockLoadClassified.mockResolvedValue({
      rows: [
        row("2026-11-10", "120.00"),
        row("2026-11-30", "80.00"),
        row("2026-12-01", "500.00"), // tomorrow in LA, today in UTC
      ],
      memories: [],
    });

    const laMtd = await getAgentTrends(
      tx,
      "user-1",
      { kind: "preset", id: "MTD" },
      8,
      { timeZone: "America/Los_Angeles" }
    );
    expect(laMtd.asOf).toBe("2026-11-30");
    expect(laMtd.startDate).toBe("2026-11-01");
    expect(laMtd.endDate).toBe("2026-11-30");
    expect(laMtd.totals.spending).toBe("200.00");

    const utcMtd = await getAgentTrends(
      tx,
      "user-1",
      { kind: "preset", id: "MTD" },
      8,
      { timeZone: "UTC" }
    );
    expect(utcMtd.asOf).toBe("2026-12-01");
    expect(utcMtd.startDate).toBe("2026-12-01");
    expect(utcMtd.endDate).toBe("2026-12-01");
    expect(utcMtd.totals.spending).toBe("500.00");
  });

  it("excludes future-dated rows from totals, topCategories, and getUserCashflow", async () => {
    vi.setSystemTime(new Date("2026-12-28T18:00:00Z")); // 2026-12-28 10:00 PST
    mockLoadClassified.mockResolvedValue({
      rows: [
        row("2026-12-10", "45.50", "FOOD_AND_DRINK_GROCERIES"),
        row("2026-12-29", "999.00", "TRAVEL_FLIGHTS"), // future date
      ],
      memories: [],
    });

    const cf = await getUserCashflow(tx, "user-1", 1, {
      timeZone: "America/Los_Angeles",
    });
    expect(cf.asOf).toBe("2026-12-28");
    expect(cf.months[0].spending).toBe("45.50");

    const trends = await getAgentTrends(
      tx,
      "user-1",
      { kind: "preset", id: "MTD" },
      8,
      { timeZone: "America/Los_Angeles" }
    );
    expect(trends.totals.spending).toBe("45.50");
    expect(trends.topCategories.map((c) => c.key)).toEqual(["FOOD_AND_DRINK_GROCERIES"]);
  });

  it("uses like-for-like prior month day cutoff for MTD comparisons", async () => {
    vi.setSystemTime(new Date("2026-12-15T18:00:00Z"));
    mockLoadClassified.mockResolvedValue({
      rows: [
        row("2026-11-05", "100.00"),
        row("2026-11-25", "400.00"), // after day 15 -> excluded from like-for-like prior
        row("2026-12-05", "150.00"),
      ],
      memories: [],
    });

    const trends = await getAgentTrends(
      tx,
      "user-1",
      { kind: "preset", id: "MTD" },
      8,
      { timeZone: "America/Los_Angeles" }
    );
    expect(trends.totals.spending).toBe("150.00");
    expect(trends.deltas?.spending?.pct).toBeCloseTo(50, 5);
  });

  it("returns zero for an empty current month and for explicit months before first data without falling back to 6M", async () => {
    vi.setSystemTime(new Date("2026-12-01T18:00:00Z"));
    mockLoadClassified.mockResolvedValue({
      rows: [row("2026-11-20", "300.00")],
      memories: [],
    });

    const zeroMtd = await getAgentTrends(
      tx,
      "user-1",
      { kind: "preset", id: "MTD" },
      8,
      { timeZone: "America/Los_Angeles" }
    );
    expect(zeroMtd.totals.spending).toBe("0.00");
    expect(zeroMtd.startDate).toBe("2026-12-01");

    const preHistory = await getAgentTrends(
      tx,
      "user-1",
      { kind: "month", month: "2026-08" },
      8,
      { timeZone: "America/Los_Angeles" }
    );
    expect(preHistory.periodLabel).toBe("August 2026");
    expect(preHistory.startDate).toBe("2026-08-01");
    expect(preHistory.endDate).toBe("2026-08-31");
    expect(preHistory.totals.spending).toBe("0.00");
    expect(preHistory.months.map((m) => m.month)).toEqual(["2026-08"]);
  });
});
