import { eq } from "drizzle-orm";
import { accounts, manualAccounts } from "@/lib/db/schema";
import type { WithUserTx } from "@/lib/db/with-user";
import { buildUserNetWorthHistory, type NetWorthHistoryResponse } from "@/lib/net-worth-history-server";
import { computeNetWorthTotals, type NetWorthTotals } from "@/lib/net-worth-totals";

export async function getUserNetWorthHistory(
  tx: WithUserTx,
  userId: string,
  days: number
): Promise<NetWorthHistoryResponse> {
  const safeDays = Number.isNaN(days) || days < 1 ? 90 : Math.min(days, 3650);
  const sinceDate = new Date();
  sinceDate.setDate(sinceDate.getDate() - safeDays);
  const sinceDateStr = sinceDate.toISOString().split("T")[0];
  return buildUserNetWorthHistory(userId, sinceDateStr, tx);
}

export async function getUserNetWorthTotals(
  tx: WithUserTx,
  userId: string
): Promise<NetWorthTotals> {
  // Explicitly filter by userId: group-read policies permit fellow members' rows.
  const [plaidRows, manualRows] = await Promise.all([
    tx
      .select({
        type: accounts.type,
        currentBalance: accounts.currentBalance,
      })
      .from(accounts)
      .where(eq(accounts.userId, userId)),
    tx
      .select({
        type: manualAccounts.type,
        balance: manualAccounts.balance,
      })
      .from(manualAccounts)
      .where(eq(manualAccounts.userId, userId)),
  ]);
  return computeNetWorthTotals(plaidRows, manualRows);
}

export function sanitizeNetWorthForAgent(history: NetWorthHistoryResponse) {
  return {
    snapshots: history.snapshots.map((point) => ({
      date: point.date,
      totalAssets: point.totalAssets,
      totalLiabilities: point.totalLiabilities,
      netWorth: point.netWorth,
      adjustedTotalAssets: point.adjustedTotalAssets,
      adjustedTotalLiabilities: point.adjustedTotalLiabilities,
      adjustedNetWorth: point.adjustedNetWorth,
      quality: point.quality,
      coverageSegment: point.coverageSegment,
      comparisonSegment: point.comparisonSegment,
      depositoryTotal: point.depositoryTotal,
      creditTotal: point.creditTotal,
      investmentTotal: point.investmentTotal,
      loanTotal: point.loanTotal,
      manualAssetsTotal: point.manualAssetsTotal,
      manualLiabilitiesTotal: point.manualLiabilitiesTotal,
    })),
    coverageEvents: history.coverageEvents.map((event) => ({
      date: event.date,
      kind: event.kind,
      assetAdjustment: event.assetAdjustment,
      liabilityAdjustment: event.liabilityAdjustment,
      netWorthAdjustment: event.netWorthAdjustment,
      sourceCount: event.sourceCount,
      label: event.label,
    })),
    periodChange: history.periodChange,
  };
}

export async function getAgentNetWorth(
  tx: WithUserTx,
  userId: string,
  days: number
) {
  const [history, current] = await Promise.all([
    getUserNetWorthHistory(tx, userId, days),
    getUserNetWorthTotals(tx, userId),
  ]);
  return {
    current: {
      assets: current.assets.toFixed(2),
      liabilities: current.liabilities.toFixed(2),
      netWorth: current.netWorth.toFixed(2),
      accountCount: current.accountCount,
    },
    ...sanitizeNetWorthForAgent(history),
  };
}
