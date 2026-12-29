import type { WithUserTx } from "@/lib/db/with-user";
import { selectClassifiedTransactionRows } from "@/lib/db/classified-transactions";
import {
  aggregateCashflow,
  selectCashflowItems,
  type CashflowCategoryTotal,
  type CashflowItemsOptions,
  type CashflowItemsResult,
  type CashflowMonth,
  type CashflowToDate,
} from "@/lib/cashflow";
import {
  CASHFLOW_FETCH_MONTHS,
  describePeriod,
  firstDataMonthIndex,
  likeForLikePrior,
  periodDelta,
  rankCategories,
  resolvePeriod,
  sumPeriod,
  type Period,
} from "@/lib/analytics-model";
import { detectRecurringCharges, type RecurringSummary } from "@/lib/recurring";

const RECURRING_WINDOW_MONTHS = 13;

export interface CashflowMonthSummary {
  month: string;
  partial: boolean;
  income: string;
  spending: string;
  savings: string;
  netCashFlow: string;
  spendingByCategory: CashflowCategoryTotal[];
  toDate?: CashflowToDate;
}

/**
 * Strips embedded income/savings line items so summary-only MCP tools never
 * expose individual transactions without `cashflow_details:read` +
 * `transactions:read`.
 */
export function stripCashflowLineItems(
  months: CashflowMonth[]
): CashflowMonthSummary[] {
  return months.map((m) => ({
    month: m.month,
    partial: m.partial,
    income: m.income,
    spending: m.spending,
    savings: m.savings,
    netCashFlow: m.netCashFlow,
    spendingByCategory: m.spendingByCategory,
    ...(m.toDate ? { toDate: m.toDate } : {}),
  }));
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function todayInTimeZone(
  now: Date = new Date(),
  timeZone = "UTC"
): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  if (!year || !month || !day) return now.toISOString().split("T")[0];
  return `${year}-${month}-${day}`;
}

function startOfMonthOffset(today: string, offsetMonths: number): string {
  const year = Number.parseInt(today.slice(0, 4), 10);
  const month = Number.parseInt(today.slice(5, 7), 10);
  return new Date(Date.UTC(year, month - 1 + offsetMonths, 1))
    .toISOString()
    .split("T")[0];
}

export async function getUserCashflow(
  tx: WithUserTx,
  userId: string,
  monthsParam: number,
  options?: { timeZone?: string; now?: Date }
): Promise<{ asOf: string; months: CashflowMonth[] }> {
  const months =
    Number.isNaN(monthsParam) || monthsParam < 1
      ? 6
      : Math.min(monthsParam, 60);

  const today = todayInTimeZone(options?.now ?? new Date(), options?.timeZone ?? "UTC");
  const windowStart = startOfMonthOffset(today, -(months - 1));

  const rows = await selectClassifiedTransactionRows(tx, userId, windowStart);
  const eligibleRows = rows.filter((row) => row.date <= today);
  return { asOf: today, months: aggregateCashflow(eligibleRows, { months, today }) };
}

export async function listUserCashflowItems(
  tx: WithUserTx,
  userId: string,
  options: CashflowItemsOptions
): Promise<CashflowItemsResult> {
  const rows = await selectClassifiedTransactionRows(
    tx,
    userId,
    `${options.from}-01`
  );
  return selectCashflowItems(rows, options);
}

export async function getAgentTrends(
  tx: WithUserTx,
  userId: string,
  period: Period,
  topCategories = 8,
  options?: { timeZone?: string; now?: Date }
) {
  const today = todayInTimeZone(options?.now ?? new Date(), options?.timeZone ?? "UTC");
  const windowStart = startOfMonthOffset(today, -(CASHFLOW_FETCH_MONTHS - 1));

  const rows = await selectClassifiedTransactionRows(tx, userId, windowStart);
  const eligibleRows = rows.filter((row) => row.date <= today);
  const allMonths = aggregateCashflow(eligibleRows, {
    months: CASHFLOW_FETCH_MONTHS,
    today,
  });
  const described = describePeriod(period, today);
  const firstData = firstDataMonthIndex(allMonths);
  let resolved = resolvePeriod(allMonths, period, today);
  if (
    described.period.kind !== "preset" &&
    firstData !== null &&
    described.lastMonth < allMonths[firstData].month
  ) {
    const requestedMonths = allMonths.filter(
      (m) => m.month >= described.firstMonth && m.month <= described.lastMonth
    );
    if (requestedMonths.length > 0) {
      resolved = {
        ...resolved,
        windowMonths: requestedMonths,
        periodMonths: requestedMonths,
        priorMonths: null,
        highlightPeriod: false,
        periodLabel: described.buttonLabel,
        buttonLabel: described.buttonLabel,
        comparisonLabel: null,
        comparisonShortLabel: null,
        startDate: described.startDate,
        endDate: described.endDate,
        endsToday: described.endsToday,
        stepUnit: described.stepUnit,
      };
    }
  }
  const priorMonths = likeForLikePrior(resolved);
  const totals = sumPeriod(resolved.periodMonths);
  const priorTotals = priorMonths ? sumPeriod(priorMonths) : null;

  return {
    asOf: today,
    periodLabel: resolved.periodLabel,
    comparisonLabel: resolved.comparisonLabel,
    startDate: resolved.startDate,
    endDate: resolved.endDate,
    totals: {
      income: totals.income.toFixed(2),
      spending: totals.spending.toFixed(2),
      savings: totals.savings.toFixed(2),
      netCashFlow: totals.netCashFlow.toFixed(2),
    },
    deltas: priorTotals
      ? {
          income: periodDelta(totals.income, priorTotals.income, true),
          spending: periodDelta(totals.spending, priorTotals.spending, false),
          savings: periodDelta(totals.savings, priorTotals.savings, true),
          netCashFlow: periodDelta(totals.netCashFlow, priorTotals.netCashFlow, true),
        }
      : null,
    topCategories: rankCategories(
      resolved.periodMonths,
      priorMonths,
      Math.min(Math.max(topCategories, 1), 25)
    ),
    months: stripCashflowLineItems(resolved.periodMonths),
  };
}

export async function getUserRecurringCharges(
  tx: WithUserTx,
  userId: string
): Promise<RecurringSummary> {
  const now = new Date();
  const today = now.toISOString().split("T")[0];
  const since = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth() - (RECURRING_WINDOW_MONTHS - 1),
      1
    )
  )
    .toISOString()
    .split("T")[0];

  const rows = await selectClassifiedTransactionRows(tx, userId, since);
  const months = aggregateCashflow(rows, {
    months: RECURRING_WINDOW_MONTHS,
    today,
  });
  const active = months.filter(
    (m) =>
      !m.partial &&
      (Number.parseFloat(m.income) !== 0 ||
        Number.parseFloat(m.spending) !== 0 ||
        Number.parseFloat(m.savings) !== 0)
  );
  const averageMonthlySpending =
    active.length > 0
      ? active.reduce((sum, m) => sum + Number.parseFloat(m.spending), 0) /
        active.length
      : null;

  return detectRecurringCharges(rows, { today, averageMonthlySpending });
}
