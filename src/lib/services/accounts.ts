import { and, asc, eq, gte } from "drizzle-orm";
import { accountBalanceSnapshots, accounts, plaidItems } from "@/lib/db/schema";
import type { WithUserTx } from "@/lib/db/with-user";

export const PLAID_STALE_THRESHOLD_MS = 2 * 60 * 60 * 1000; // 2 hours

export type AccountWithInstitution = {
  id: number;
  accountId: string;
  name: string;
  officialName: string | null;
  type: string;
  subtype: string | null;
  mask: string | null;
  currentBalance: string | null;
  availableBalance: string | null;
  limitAmount: string | null;
  isoCurrencyCode: string | null;
  lastRefreshedAt: string | null;
  institutionName: string;
  errorCode: string | null;
};

export type PlaidItemStatus = {
  id: number;
  itemId: string;
  institutionName: string;
  errorCode: string | null;
  errorMessage: string | null;
};

export async function listUserAccounts(
  tx: WithUserTx,
  userId: string
): Promise<{ allAccounts: AccountWithInstitution[]; itemStatuses: PlaidItemStatus[] }> {
  const allItems = await tx
    .select()
    .from(plaidItems)
    .where(eq(plaidItems.userId, userId));

  const allAccounts: AccountWithInstitution[] = [];
  const itemStatuses: PlaidItemStatus[] = [];

  for (const item of allItems) {
    itemStatuses.push({
      id: item.id,
      itemId: item.itemId,
      institutionName: item.institutionName,
      errorCode: item.errorCode,
      errorMessage: item.errorMessage,
    });

    // Explicitly filter by userId: group-read policies permit fellow members' rows.
    const itemAccounts = await tx
      .select()
      .from(accounts)
      .where(and(eq(accounts.plaidItemId, item.id), eq(accounts.userId, userId)));

    for (const acct of itemAccounts) {
      allAccounts.push({
        id: acct.id,
        accountId: acct.accountId,
        name: acct.name,
        officialName: acct.officialName,
        type: acct.type,
        subtype: acct.subtype,
        mask: acct.mask,
        currentBalance: acct.currentBalance,
        availableBalance: acct.availableBalance,
        limitAmount: acct.limitAmount,
        isoCurrencyCode: acct.isoCurrencyCode,
        lastRefreshedAt: acct.lastRefreshedAt?.toISOString() ?? null,
        institutionName: item.institutionName,
        errorCode: item.errorCode,
      });
    }
  }

  return { allAccounts, itemStatuses };
}

export async function listAgentAccounts(
  tx: WithUserTx,
  userId: string,
  typeFilter?: "depository" | "credit" | "investment" | "loan"
) {
  const { allAccounts, itemStatuses } = await listUserAccounts(tx, userId);
  const now = Date.now();

  const filtered = typeFilter
    ? allAccounts.filter((acct) => acct.type === typeFilter)
    : allAccounts;

  return {
    accounts: filtered.map((acct) => {
      const refreshedMs = acct.lastRefreshedAt
        ? Date.parse(acct.lastRefreshedAt)
        : null;
      const isStale =
        refreshedMs === null || now - refreshedMs > PLAID_STALE_THRESHOLD_MS;
      return {
        id: acct.id,
        name: acct.name,
        officialName: acct.officialName,
        type: acct.type,
        subtype: acct.subtype,
        currentBalance: acct.currentBalance,
        availableBalance: acct.availableBalance,
        limitAmount: acct.limitAmount,
        isoCurrencyCode: acct.isoCurrencyCode,
        institutionName: acct.institutionName,
        lastRefreshedAt: acct.lastRefreshedAt,
        isStale,
        connectionStatus: acct.errorCode ? "needs_attention" : "ok",
        errorCode: acct.errorCode,
      };
    }),
    institutions: itemStatuses.map((item) => ({
      id: item.id,
      institutionName: item.institutionName,
      connectionStatus: item.errorCode ? "needs_attention" : "ok",
      errorCode: item.errorCode,
    })),
  };
}

export async function getAgentAccountBalanceHistory(
  tx: WithUserTx,
  userId: string,
  accountDbId: number,
  days: number
) {
  const safeDays = Math.min(Math.max(days, 1), 3650);
  const sinceDate = new Date();
  sinceDate.setUTCDate(sinceDate.getUTCDate() - safeDays);
  const sinceStr = sinceDate.toISOString().split("T")[0];

  const [acct] = await tx
    .select({
      id: accounts.id,
      accountId: accounts.accountId,
      name: accounts.name,
      type: accounts.type,
      subtype: accounts.subtype,
      currentBalance: accounts.currentBalance,
    })
    .from(accounts)
    .where(and(eq(accounts.id, accountDbId), eq(accounts.userId, userId)))
    .limit(1);

  if (!acct) {
    return null;
  }

  const snapshots = await tx
    .select({
      date: accountBalanceSnapshots.date,
      balance: accountBalanceSnapshots.balance,
      type: accountBalanceSnapshots.type,
      subtype: accountBalanceSnapshots.subtype,
    })
    .from(accountBalanceSnapshots)
    .where(
      and(
        eq(accountBalanceSnapshots.userId, userId),
        eq(accountBalanceSnapshots.accountId, acct.accountId),
        gte(accountBalanceSnapshots.date, sinceStr)
      )
    )
    .orderBy(asc(accountBalanceSnapshots.date));

  return {
    account: {
      id: acct.id,
      name: acct.name,
      type: acct.type,
      subtype: acct.subtype,
      currentBalance: acct.currentBalance,
    },
    since: sinceStr,
    points: snapshots,
  };
}
