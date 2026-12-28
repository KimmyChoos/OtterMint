import { and, asc, eq, gte, isNotNull, min } from "drizzle-orm";
import {
  accounts,
  accountBalanceSnapshots,
  holdings,
  holdingSnapshots,
  investmentTransactions,
  manualAccounts,
  plaidItems,
  userNetWorthSnapshots,
} from "@/lib/db/schema";
import type { WithUserTx } from "@/lib/db/with-user";
import {
  buildPortfolioSeries,
  computeAccountNetGains,
  computeAllocation,
  type AggregateRow,
  type AccountSnapshotRow,
  type HoldingRowInput,
} from "@/lib/investment-performance";
import { computeUserCoverageFingerprint } from "@/lib/net-worth-history";
import {
  classifyFeedRow,
  type InvestmentAccount,
  type InvestmentActivity,
  type InvestmentPosition,
  type InvestmentsResponse,
} from "@/lib/investments-model";

const DEFAULT_DAYS = 90;
const MAX_DAYS = 3650;
const ACTIVITY_CAP = 200;

function toCents(value: string | null | undefined): number {
  const parsed = Number.parseFloat(value ?? "0");
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0;
}

function fromCents(cents: number): string {
  return (cents / 100).toFixed(2);
}

function byDate<T extends { date: string }>(a: T, b: T): number {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
}

function trailingTwelveMonths(today: string): Set<string> {
  const year = Number.parseInt(today.slice(0, 4), 10);
  const month = Number.parseInt(today.slice(5, 7), 10);
  const window = new Set<string>();
  for (let i = 11; i >= 0; i--) {
    const total = year * 12 + (month - 1) - i;
    window.add(`${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`);
  }
  return window;
}

interface FeedRow {
  id: number;
  accountId: string;
  securityId: string | null;
  date: string;
  name: string;
  amount: string;
  type: string;
  subtype: string | null;
  quantity: string | null;
  price: string | null;
}

interface AccountRow {
  accountId: string;
  name: string;
  mask: string | null;
  subtype: string | null;
  currentBalance: string | null;
  institutionName: string;
  itemCreatedAt: Date;
}

interface HoldingSnapshotRow {
  accountId: string;
  securityId: string;
  date: string;
  price: string;
}

type HoldingRow = HoldingRowInput & { quantity: string; price: string };

function buildInvestmentsResponse(input: {
  since: string;
  today: string;
  end: string;
  firstDate: string | null;
  aggregateRows: AggregateRow[];
  accountRows: AccountRow[];
  feedRows: FeedRow[];
  holdingRows: HoldingRow[];
  holdingSnapshotRows: HoldingSnapshotRow[];
  balanceSnapshotRows: AccountSnapshotRow[];
  plaidAccountIds: string[];
  manualAccountIds: number[];
}): InvestmentsResponse {
  const { since, today, end } = input;
  const past = end < today;
  const aggregateRows = input.aggregateRows.filter((r) => r.date <= end);

  const series = buildPortfolioSeries(aggregateRows, [], []);
  const points = [...series.points];
  const lastAggregate = [...aggregateRows]
    .filter((r) => r.investmentTotal !== null)
    .sort(byDate)
    .at(-1);
  const liveCents = input.accountRows.reduce(
    (sum, a) => sum + toCents(a.currentBalance),
    0
  );
  const fingerprint = computeUserCoverageFingerprint(
    input.plaidAccountIds,
    input.manualAccountIds
  );
  const lastPoint = points.at(-1);
  let liveAppended = false;
  if (
    !past &&
    lastPoint &&
    lastAggregate &&
    lastPoint.date < today &&
    lastAggregate.coverageFingerprint === fingerprint
  ) {
    points.push({
      date: today,
      value: fromCents(liveCents),
      segment: lastPoint.segment,
      quality: "known",
    });
    liveAppended = true;
  }

  const netGains = new Map(
    computeAccountNetGains(
      input.feedRows.map((r) => ({
        accountId: r.accountId,
        date: r.date,
        amount: r.amount,
        type: r.type,
        subtype: r.subtype,
      })),
      input.accountRows.map((a) => ({
        accountId: a.accountId,
        name: a.name,
        mask: a.mask,
        currentBalance: a.currentBalance,
        itemCreatedAt: a.itemCreatedAt.toISOString().split("T")[0],
      })),
      input.holdingRows,
      input.balanceSnapshotRows,
      today
    ).map((gain) => [gain.accountId, gain] as const)
  );
  const accountsOut: InvestmentAccount[] = input.accountRows.map((account) => {
    const accountPoints = input.balanceSnapshotRows
      .filter(
        (s) => s.accountId === account.accountId && s.date >= since && s.date <= end
      )
      .sort(byDate)
      .map((s) => ({ date: s.date, value: fromCents(toCents(s.balance)) }));
    if (!past && account.currentBalance !== null) {
      const live = { date: today, value: fromCents(toCents(account.currentBalance)) };
      const last = accountPoints.at(-1);
      if (last && last.date === today) accountPoints[accountPoints.length - 1] = live;
      else accountPoints.push(live);
    }
    const gain = netGains.get(account.accountId);
    return {
      accountId: account.accountId,
      name: account.name,
      mask: account.mask,
      institutionName: account.institutionName,
      subtype: account.subtype,
      balance: fromCents(toCents(account.currentBalance)),
      points: accountPoints,
      netGain: gain
        ? {
            mode: gain.mode,
            startDate: gain.startDate,
            netContributions: gain.netContributions,
            gain: gain.gain,
            gainPct: gain.gainPct,
          }
        : {
            mode: "none",
            startDate: null,
            netContributions: "0.00",
            gain: null,
            gainPct: null,
          },
    };
  });

  const classified = input.feedRows.map((row) => ({
    row,
    kind: classifyFeedRow(row),
  }));
  const inWindow = classified.filter(({ row }) => row.date >= since && row.date <= end);
  const flows = inWindow
    .filter(({ kind }) => kind === "deposit" || kind === "withdrawal")
    .map(({ row, kind }) => ({
      date: row.date,
      accountId: row.accountId,
      kind: kind as "deposit" | "withdrawal",
      amount: fromCents(Math.abs(toCents(row.amount))),
    }))
    .sort(byDate);
  const isIncome = (kind: string) => kind === "dividend" || kind === "interest";
  const income = inWindow
    .filter(({ kind }) => isIncome(kind))
    .map(({ row, kind }) => ({
      date: row.date,
      accountId: row.accountId,
      kind: kind as "dividend" | "interest",
      amount: fromCents(-toCents(row.amount)),
    }))
    .sort(byDate);
  const months = trailingTwelveMonths(end);
  const ttm = new Map<string, number>();
  for (const { row, kind } of classified) {
    if (!isIncome(kind) || row.date > end || !months.has(row.date.slice(0, 7))) continue;
    ttm.set(row.accountId, (ttm.get(row.accountId) ?? 0) + -toCents(row.amount));
  }
  const incomeTrailingTwelveMonths = input.accountRows.map((a) => ({
    accountId: a.accountId,
    amount: fromCents(ttm.get(a.accountId) ?? 0),
  }));
  const activityAll: InvestmentActivity[] = inWindow
    .map(({ row, kind }) => ({
      id: row.id,
      date: row.date,
      accountId: row.accountId,
      kind,
      name: row.name,
      amount: fromCents(-toCents(row.amount)),
      quantity: row.quantity,
      price: row.price,
      securityId: row.securityId,
    }))
    .sort((a, b) => byDate(b, a) || b.id - a.id);

  const startByKey = new Map<string, HoldingSnapshotRow>();
  for (const snapshot of [...input.holdingSnapshotRows]
    .filter((s) => s.date >= since)
    .sort(byDate)) {
    const key = `${snapshot.accountId}\u001f${snapshot.securityId}`;
    if (!startByKey.has(key)) startByKey.set(key, snapshot);
  }
  const positions: InvestmentPosition[] = input.holdingRows.map((h) => {
    const start = startByKey.get(`${h.accountId}\u001f${h.securityId}`);
    return {
      accountId: h.accountId,
      accountName: h.accountName,
      securityId: h.securityId,
      tickerSymbol: h.tickerSymbol,
      name: h.name,
      securityType: h.securityType,
      isCashEquivalent: h.isCashEquivalent,
      quantity: h.quantity,
      price: h.price,
      value: h.value,
      costBasis: h.costBasis,
      startPrice: start?.price ?? null,
      startDate: start?.date ?? null,
    };
  });

  return {
    today,
    since,
    end,
    firstDate: input.firstDate,
    portfolio: {
      points,
      boundaries: series.boundaries.map((b) => ({ date: b.date })),
      liveAppended,
    },
    accounts: accountsOut,
    flows,
    income,
    incomeTrailingTwelveMonths,
    positions,
    activity: activityAll.slice(0, ACTIVITY_CAP),
    activityTotal: activityAll.length,
  };
}

/**
 * Shared query implementation for GET /api/analytics/investments.
 * Query order MUST stay unchanged: src/__tests__/investments-route.test.ts
 * queues mocked results in this exact sequence.
 */
export async function getUserInvestments(
  tx: WithUserTx,
  userId: string,
  options: { days?: number; end?: string; now?: Date } = {}
): Promise<InvestmentsResponse> {
  const now = options.now ?? new Date();
  const today = now.toISOString().split("T")[0];
  const parsed = options.days ?? DEFAULT_DAYS;
  const days = Number.isNaN(parsed)
    ? DEFAULT_DAYS
    : Math.min(Math.max(parsed, 1), MAX_DAYS);
  const end = options.end ?? today;
  const sinceDate = new Date(now);
  sinceDate.setUTCDate(sinceDate.getUTCDate() - days);
  const since = sinceDate.toISOString().split("T")[0];

  const aggregateRows = await tx
    .select({
      date: userNetWorthSnapshots.date,
      investmentTotal: userNetWorthSnapshots.investmentTotal,
      coverageFingerprint: userNetWorthSnapshots.coverageFingerprint,
    })
    .from(userNetWorthSnapshots)
    .where(and(eq(userNetWorthSnapshots.userId, userId), gte(userNetWorthSnapshots.date, since)));

  const accountRows = await tx
    .select({
      accountId: accounts.accountId,
      name: accounts.name,
      mask: accounts.mask,
      subtype: accounts.subtype,
      currentBalance: accounts.currentBalance,
      institutionName: plaidItems.institutionName,
      itemCreatedAt: plaidItems.createdAt,
    })
    .from(accounts)
    .innerJoin(plaidItems, eq(accounts.plaidItemId, plaidItems.id))
    .where(and(eq(plaidItems.userId, userId), eq(accounts.type, "investment")));

  const feedRows = await tx
    .select({
      id: investmentTransactions.id,
      accountId: investmentTransactions.accountId,
      securityId: investmentTransactions.securityId,
      date: investmentTransactions.date,
      name: investmentTransactions.name,
      amount: investmentTransactions.amount,
      type: investmentTransactions.type,
      subtype: investmentTransactions.subtype,
      quantity: investmentTransactions.quantity,
      price: investmentTransactions.price,
    })
    .from(investmentTransactions)
    .where(eq(investmentTransactions.userId, userId));

  const holdingRows = await tx
    .select({
      accountId: holdings.accountId,
      accountName: accounts.name,
      securityId: holdings.securityId,
      tickerSymbol: holdings.tickerSymbol,
      name: holdings.name,
      quantity: holdings.quantity,
      price: holdings.price,
      value: holdings.value,
      costBasis: holdings.costBasis,
      securityType: holdings.securityType,
      isCashEquivalent: holdings.isCashEquivalent,
    })
    .from(holdings)
    .innerJoin(accounts, eq(holdings.accountId, accounts.accountId))
    .where(eq(holdings.userId, userId));

  const holdingSnapshotRows = await tx
    .select({
      accountId: holdingSnapshots.accountId,
      securityId: holdingSnapshots.securityId,
      date: holdingSnapshots.date,
      price: holdingSnapshots.price,
    })
    .from(holdingSnapshots)
    .where(and(eq(holdingSnapshots.userId, userId), gte(holdingSnapshots.date, since)));

  const balanceSnapshotRows = await tx
    .select({
      accountId: accountBalanceSnapshots.accountId,
      name: accounts.name,
      date: accountBalanceSnapshots.date,
      balance: accountBalanceSnapshots.balance,
    })
    .from(accountBalanceSnapshots)
    .innerJoin(accounts, eq(accountBalanceSnapshots.accountId, accounts.accountId))
    .where(
      and(
        eq(accountBalanceSnapshots.userId, userId),
        eq(accountBalanceSnapshots.type, "investment")
      )
    );

  const plaidAccountRows = await tx
    .select({ accountId: accounts.accountId })
    .from(accounts)
    .where(eq(accounts.userId, userId));
  const manualAccountRows = await tx
    .select({ id: manualAccounts.id })
    .from(manualAccounts)
    .where(eq(manualAccounts.userId, userId));

  const firstAggregate = await tx
    .select({ first: min(userNetWorthSnapshots.date) })
    .from(userNetWorthSnapshots)
    .where(
      and(
        eq(userNetWorthSnapshots.userId, userId),
        isNotNull(userNetWorthSnapshots.investmentTotal)
      )
    );
  const firstDate =
    [
      firstAggregate[0]?.first ?? null,
      ...balanceSnapshotRows.map((r) => r.date),
    ]
      .filter((d): d is string => d !== null)
      .sort()[0] ?? null;

  return buildInvestmentsResponse({
    since,
    today,
    end,
    firstDate,
    aggregateRows,
    accountRows,
    feedRows,
    holdingRows,
    holdingSnapshotRows,
    balanceSnapshotRows,
    plaidAccountIds: plaidAccountRows.map((r) => r.accountId),
    manualAccountIds: manualAccountRows.map((r) => r.id),
  });
}

async function getInvestmentAccountIdMap(
  tx: WithUserTx,
  userId: string
): Promise<Map<string, number>> {
  const rows = await tx
    .select({ id: accounts.id, accountId: accounts.accountId })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.type, "investment")));
  return new Map(rows.map((r) => [r.accountId, r.id]));
}

export async function getAgentPortfolio(
  tx: WithUserTx,
  userId: string,
  options: { days?: number; end?: string }
) {
  const [data, idMap] = await Promise.all([
    getUserInvestments(tx, userId, options),
    getInvestmentAccountIdMap(tx, userId),
  ]);
  const totalValueCents = data.accounts.reduce(
    (sum, acct) => sum + toCents(acct.balance),
    0
  );
  const allocation = computeAllocation(
    data.positions.map((pos) => ({
      accountId: pos.accountId,
      accountName: pos.accountName,
      securityId: pos.securityId,
      tickerSymbol: pos.tickerSymbol,
      name: pos.name,
      value: pos.value,
      costBasis: pos.costBasis,
      securityType: pos.securityType,
      isCashEquivalent: pos.isCashEquivalent,
    }))
  );

  return {
    today: data.today,
    since: data.since,
    end: data.end,
    firstDate: data.firstDate,
    totalValue: fromCents(totalValueCents),
    series: data.portfolio.points,
    boundaries: data.portfolio.boundaries,
    liveAppended: data.portfolio.liveAppended,
    allocation,
    accounts: data.accounts.map((acct) => ({
      id: idMap.get(acct.accountId) ?? null,
      name: acct.name,
      institutionName: acct.institutionName,
      subtype: acct.subtype,
      balance: acct.balance,
      points: acct.points,
      netGain: acct.netGain,
      incomeTrailingTwelveMonths:
        data.incomeTrailingTwelveMonths.find(
          (item) => item.accountId === acct.accountId
        )?.amount ?? "0.00",
    })),
    contributionsTotal: fromCents(
      data.flows
        .filter((f) => f.kind === "deposit")
        .reduce((sum, f) => sum + toCents(f.amount), 0)
    ),
    withdrawalsTotal: fromCents(
      data.flows
        .filter((f) => f.kind === "withdrawal")
        .reduce((sum, f) => sum + toCents(f.amount), 0)
    ),
    investmentIncomeTotal: fromCents(
      data.income.reduce((sum, i) => sum + toCents(i.amount), 0)
    ),
  };
}

export async function listAgentHoldings(
  tx: WithUserTx,
  userId: string,
  options: { accountId?: number; ticker?: string } = {}
) {
  const rows = await tx
    .select({
      id: holdings.id,
      accountDbId: accounts.id,
      accountName: accounts.name,
      tickerSymbol: holdings.tickerSymbol,
      name: holdings.name,
      quantity: holdings.quantity,
      price: holdings.price,
      value: holdings.value,
      costBasis: holdings.costBasis,
      securityType: holdings.securityType,
      isCashEquivalent: holdings.isCashEquivalent,
      isoCurrencyCode: holdings.isoCurrencyCode,
      updatedAt: holdings.updatedAt,
    })
    .from(holdings)
    .innerJoin(accounts, eq(holdings.accountId, accounts.accountId))
    .where(eq(holdings.userId, userId));

  const tickerFilter = options.ticker?.trim().toUpperCase();
  const filtered = rows
    .filter((row) =>
      options.accountId !== undefined ? row.accountDbId === options.accountId : true
    )
    .filter((row) =>
      tickerFilter
        ? (row.tickerSymbol ?? "").toUpperCase() === tickerFilter
        : true
    )
    .sort((a, b) => toCents(b.value) - toCents(a.value));

  return {
    holdings: filtered.map((row) => ({
      id: row.id,
      accountId: row.accountDbId,
      accountName: row.accountName,
      tickerSymbol: row.tickerSymbol,
      name: row.name,
      quantity: row.quantity,
      price: row.price,
      value: row.value,
      costBasis: row.costBasis,
      securityType: row.securityType,
      isCashEquivalent: row.isCashEquivalent,
      isoCurrencyCode: row.isoCurrencyCode,
      updatedAt: row.updatedAt.toISOString(),
    })),
  };
}

export async function getAgentHoldingHistory(
  tx: WithUserTx,
  userId: string,
  options: { holdingId?: number; ticker?: string; accountId?: number; days?: number }
) {
  const days = Math.min(Math.max(options.days ?? DEFAULT_DAYS, 1), MAX_DAYS);
  const sinceDate = new Date();
  sinceDate.setUTCDate(sinceDate.getUTCDate() - days);
  const since = sinceDate.toISOString().split("T")[0];

  const holdingRows = await tx
    .select({
      id: holdings.id,
      accountDbId: accounts.id,
      accountId: holdings.accountId,
      accountName: accounts.name,
      securityId: holdings.securityId,
      tickerSymbol: holdings.tickerSymbol,
      name: holdings.name,
    })
    .from(holdings)
    .innerJoin(accounts, eq(holdings.accountId, accounts.accountId))
    .where(eq(holdings.userId, userId));

  const matched = holdingRows.filter((row) => {
    if (options.holdingId !== undefined && row.id !== options.holdingId) return false;
    if (options.accountId !== undefined && row.accountDbId !== options.accountId) return false;
    if (
      options.ticker &&
      (row.tickerSymbol ?? "").toUpperCase() !== options.ticker.trim().toUpperCase()
    ) {
      return false;
    }
    return true;
  });

  if (matched.length === 0) {
    return { since, positions: [] };
  }

  const snapshots = await tx
    .select({
      accountId: holdingSnapshots.accountId,
      securityId: holdingSnapshots.securityId,
      date: holdingSnapshots.date,
      quantity: holdingSnapshots.quantity,
      price: holdingSnapshots.price,
      value: holdingSnapshots.value,
      costBasis: holdingSnapshots.costBasis,
    })
    .from(holdingSnapshots)
    .where(and(eq(holdingSnapshots.userId, userId), gte(holdingSnapshots.date, since)))
    .orderBy(asc(holdingSnapshots.date));

  return {
    since,
    positions: matched.map((row) => ({
      holdingId: row.id,
      accountId: row.accountDbId,
      accountName: row.accountName,
      tickerSymbol: row.tickerSymbol,
      name: row.name,
      points: snapshots
        .filter(
          (s) => s.accountId === row.accountId && s.securityId === row.securityId
        )
        .map((s) => ({
          date: s.date,
          quantity: s.quantity,
          price: s.price,
          value: s.value,
          costBasis: s.costBasis,
        })),
    })),
  };
}

export async function getAgentInvestmentActivity(
  tx: WithUserTx,
  userId: string,
  options: { accountId?: number; from?: string; to?: string; kind?: string; limit?: number }
) {
  const [acctRows, feedRows] = await Promise.all([
    tx
      .select({ id: accounts.id, accountId: accounts.accountId, name: accounts.name })
      .from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.type, "investment"))),
    tx
      .select({
        id: investmentTransactions.id,
        accountId: investmentTransactions.accountId,
        date: investmentTransactions.date,
        name: investmentTransactions.name,
        amount: investmentTransactions.amount,
        type: investmentTransactions.type,
        subtype: investmentTransactions.subtype,
        quantity: investmentTransactions.quantity,
        price: investmentTransactions.price,
        isoCurrencyCode: investmentTransactions.isoCurrencyCode,
      })
      .from(investmentTransactions)
      .where(eq(investmentTransactions.userId, userId)),
  ]);

  const acctByPlaidId = new Map(acctRows.map((a) => [a.accountId, a]));
  const limit = Math.min(Math.max(options.limit ?? 100, 1), ACTIVITY_CAP);

  const items = feedRows
    .map((row) => {
      const acct = acctByPlaidId.get(row.accountId);
      const kind = classifyFeedRow(row);
      return {
        id: row.id,
        accountId: acct?.id ?? null,
        accountName: acct?.name ?? null,
        date: row.date,
        kind,
        name: row.name,
        amount: fromCents(-toCents(row.amount)),
        quantity: row.quantity,
        price: row.price,
        isoCurrencyCode: row.isoCurrencyCode,
      };
    })
    .filter((item) => {
      if (options.accountId !== undefined && item.accountId !== options.accountId) return false;
      if (options.from && item.date < options.from) return false;
      if (options.to && item.date > options.to) return false;
      if (options.kind && item.kind !== options.kind) return false;
      return true;
    })
    .sort((a, b) => byDate(b, a) || b.id - a.id);

  return {
    total: items.length,
    activity: items.slice(0, limit),
  };
}
