import { and, eq, inArray } from "drizzle-orm";
import {
  accounts,
  groupMembers,
  groups,
  manualAccounts,
  plaidItems,
  users,
} from "@/lib/db/schema";
import type { WithUserTx } from "@/lib/db/with-user";
import { buildGroupNetWorthHistory } from "@/lib/net-worth-history-server";
import { computeNetWorthTotals } from "@/lib/net-worth-totals";

async function getActiveMembership(tx: WithUserTx, userId: string) {
  const [membership] = await tx
    .select({
      groupId: groupMembers.groupId,
      role: groupMembers.role,
      joinedAt: groupMembers.joinedAt,
    })
    .from(groupMembers)
    .where(eq(groupMembers.userId, userId))
    .limit(1);

  return membership ?? null;
}

/**
 * Rechecks active group membership on every call. Omits member emails.
 */
export async function getAgentHouseholdSummary(tx: WithUserTx, userId: string) {
  const membership = await getActiveMembership(tx, userId);
  if (!membership) {
    return { inHousehold: false as const, group: null, members: [] };
  }

  const [group] = await tx
    .select({
      id: groups.id,
      name: groups.name,
      createdAt: groups.createdAt,
    })
    .from(groups)
    .where(eq(groups.id, membership.groupId))
    .limit(1);

  if (!group) {
    return { inHousehold: false as const, group: null, members: [] };
  }

  const members = await tx
    .select({
      id: groupMembers.id,
      userId: groupMembers.userId,
      role: groupMembers.role,
      joinedAt: groupMembers.joinedAt,
      displayName: users.displayName,
    })
    .from(groupMembers)
    .innerJoin(users, eq(groupMembers.userId, users.id))
    .where(eq(groupMembers.groupId, group.id));

  return {
    inHousehold: true as const,
    group: {
      id: group.id,
      name: group.name,
      role: membership.role,
      memberCount: members.length,
      createdAt: group.createdAt.toISOString(),
    },
    members: members.map((member) => ({
      memberId: member.id,
      displayName: member.displayName,
      role: member.role,
      joinedAt: member.joinedAt.toISOString(),
      isCurrentUser: member.userId === userId,
    })),
  };
}

/**
 * Lists sanitized household linked and manual accounts for all current members.
 * Active membership is rechecked on every call. Omits emails, masks, raw Plaid
 * IDs, and connection error messages.
 */
export async function listAgentHouseholdAccounts(tx: WithUserTx, userId: string) {
  const membership = await getActiveMembership(tx, userId);
  if (!membership) {
    return { inHousehold: false as const, accounts: [], manualAccounts: [] };
  }

  const members = await tx
    .select({
      userId: groupMembers.userId,
      displayName: users.displayName,
    })
    .from(groupMembers)
    .innerJoin(users, eq(groupMembers.userId, users.id))
    .where(eq(groupMembers.groupId, membership.groupId));

  const memberIds = members.map((m) => m.userId);
  const nameByUserId = new Map(members.map((m) => [m.userId, m.displayName]));

  const memberPlaidItems =
    memberIds.length > 0
      ? await tx
          .select({
            id: plaidItems.id,
            userId: plaidItems.userId,
            institutionName: plaidItems.institutionName,
            errorCode: plaidItems.errorCode,
          })
          .from(plaidItems)
          .where(inArray(plaidItems.userId, memberIds))
      : [];

  const memberItemIds = memberPlaidItems.map((i) => i.id);
  const itemById = new Map(memberPlaidItems.map((i) => [i.id, i]));

  const linkedRows =
    memberItemIds.length > 0
      ? await tx
          .select({
            id: accounts.id,
            userId: accounts.userId,
            plaidItemId: accounts.plaidItemId,
            name: accounts.name,
            officialName: accounts.officialName,
            type: accounts.type,
            subtype: accounts.subtype,
            currentBalance: accounts.currentBalance,
            availableBalance: accounts.availableBalance,
            limitAmount: accounts.limitAmount,
            isoCurrencyCode: accounts.isoCurrencyCode,
            lastRefreshedAt: accounts.lastRefreshedAt,
          })
          .from(accounts)
          .where(
            and(
              inArray(accounts.plaidItemId, memberItemIds),
              inArray(accounts.userId, memberIds)
            )
          )
      : [];

  const manualRows =
    memberIds.length > 0
      ? await tx
          .select({
            id: manualAccounts.id,
            userId: manualAccounts.userId,
            name: manualAccounts.name,
            type: manualAccounts.type,
            subtype: manualAccounts.subtype,
            balance: manualAccounts.balance,
            isoCurrencyCode: manualAccounts.isoCurrencyCode,
            notes: manualAccounts.notes,
            updatedAt: manualAccounts.updatedAt,
          })
          .from(manualAccounts)
          .where(inArray(manualAccounts.userId, memberIds))
      : [];

  return {
    inHousehold: true as const,
    accounts: linkedRows.map((acct) => {
      const item = itemById.get(acct.plaidItemId);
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
        institutionName: item?.institutionName ?? "Unknown",
        connectionStatus: item?.errorCode ? "needs_attention" : "ok",
        errorCode: item?.errorCode ?? null,
        lastRefreshedAt: acct.lastRefreshedAt?.toISOString() ?? null,
        ownerDisplayName: nameByUserId.get(acct.userId) ?? "Member",
        isCurrentUser: acct.userId === userId,
      };
    }),
    manualAccounts: manualRows.map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      subtype: row.subtype,
      balance: row.balance,
      isoCurrencyCode: row.isoCurrencyCode,
      notes: row.notes,
      updatedAt: row.updatedAt.toISOString(),
      ownerDisplayName: nameByUserId.get(row.userId) ?? "Member",
      isCurrentUser: row.userId === userId,
    })),
  };
}

export async function getAgentHouseholdNetWorth(
  tx: WithUserTx,
  userId: string,
  days: number
) {
  const membership = await getActiveMembership(tx, userId);
  if (!membership) {
    return {
      inHousehold: false as const,
      current: null,
      snapshots: [],
      coverageEvents: [],
      periodChange: null,
    };
  }

  const safeDays = Number.isNaN(days) || days < 1 ? 90 : Math.min(days, 3650);
  const sinceDate = new Date();
  sinceDate.setDate(sinceDate.getDate() - safeDays);
  const sinceDateStr = sinceDate.toISOString().split("T")[0];

  const [history, members] = await Promise.all([
    buildGroupNetWorthHistory(membership.groupId, sinceDateStr, tx),
    tx
      .select({ userId: groupMembers.userId })
      .from(groupMembers)
      .where(eq(groupMembers.groupId, membership.groupId)),
  ]);
  const memberIds = members.map((m) => m.userId);

  const [linkedRows, manualRows] =
    memberIds.length > 0
      ? await Promise.all([
          tx
            .select({
              type: accounts.type,
              currentBalance: accounts.currentBalance,
            })
            .from(accounts)
            .where(inArray(accounts.userId, memberIds)),
          tx
            .select({
              type: manualAccounts.type,
              balance: manualAccounts.balance,
            })
            .from(manualAccounts)
            .where(inArray(manualAccounts.userId, memberIds)),
        ])
      : [[], []];

  const totals = computeNetWorthTotals(linkedRows, manualRows);

  return {
    inHousehold: true as const,
    current: {
      assets: totals.assets.toFixed(2),
      liabilities: totals.liabilities.toFixed(2),
      netWorth: totals.netWorth.toFixed(2),
      accountCount: totals.accountCount,
    },
    snapshots: history.snapshots.map((point) => ({
      date: point.date,
      totalAssets: point.totalAssets,
      totalLiabilities: point.totalLiabilities,
      netWorth: point.netWorth,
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
      label: event.label,
    })),
    periodChange: history.periodChange,
  };
}
