import { and, eq } from "drizzle-orm";
import { accounts, categoryMemories, transactions } from "@/lib/db/schema";
import type { WithUserTx } from "@/lib/db/with-user";
import {
  loadClassifiedTransactions,
  selectClassifiedTransactionRows,
} from "@/lib/db/classified-transactions";
import {
  categoryOptions,
  defaultApplyToSimilar,
  findMemory,
  groupUncategorized,
  isValidCategoryPair,
  memoryKeyForRow,
  memoryMatches,
  rowMemoryKey,
  similarRows,
  type CategoryOption,
  type UncategorizedGroup,
} from "@/lib/category-memory";
import { merchantTokens } from "@/lib/merchant";
import { isExcludedTransaction } from "@/lib/transaction-filter";

export type CategoryMemoryRow = {
  id: number;
  matchKey: string;
  label: string;
  category: string;
  categoryDetailed: string;
  matchCount: number;
};

export type SimilarSample = { id: number; date: string; name: string; amount: string };

export type SimilarResponse = {
  key: string;
  label: string;
  similarCount: number;
  samples: SimilarSample[];
  defaultApply: boolean;
  category: string | null;
  categoryDetailed: string | null;
  hasOwnChoice: boolean;
  hasMemory: boolean;
  pending: boolean;
};

export type UncategorizedResponse = {
  groups: UncategorizedGroup[];
  count: number;
  outflow: string;
  inflow: string;
};

export type CategoriesResponse = { options: CategoryOption[] };

const SAMPLE_LIMIT = 3;

export async function getSimilarTransactionsForUser(
  tx: WithUserTx,
  userId: string,
  id: number
): Promise<SimilarResponse | null> {
  const { rows, memories } = await loadClassifiedTransactions(tx, userId, "1970-01-01");
  const row = rows.find((r) => r.id === id);
  if (!row) return null;

  const key = memoryKeyForRow(row, memories);
  const similar = similarRows(rows, key, row.id, memories).sort(
    (a, b) => b.date.localeCompare(a.date) || b.id - a.id
  );
  return {
    key,
    label: row.merchantName?.trim() || row.name,
    similarCount: similar.length,
    samples: similar.slice(0, SAMPLE_LIMIT).map((r) => ({
      id: r.id,
      date: r.date,
      name: r.merchantName?.trim() || r.name,
      amount: r.amount,
    })),
    defaultApply: defaultApplyToSimilar(key),
    category: row.category,
    categoryDetailed: row.categoryDetailed,
    hasOwnChoice: Boolean(row.userCategory && row.userCategoryDetailed),
    hasMemory:
      findMemory({ name: row.name, merchantName: row.storedMerchantName }, memories) !==
      null,
    pending: row.pending,
  };
}

export async function listUserCategories(
  tx: WithUserTx,
  userId: string
): Promise<CategoriesResponse> {
  const { rows, memories } = await loadClassifiedTransactions(tx, userId, "1970-01-01");
  return { options: categoryOptions(rows, memories) };
}

export async function listUserCategoryMemories(
  tx: WithUserTx,
  userId: string
): Promise<{ memories: CategoryMemoryRow[] }> {
  const { rows, memories } = await loadClassifiedTransactions(tx, userId, "1970-01-01");
  const matches = memoryMatches(rows, memories);
  return {
    memories: memories
      .map((memory) => {
        const decided = matches.get(memory.matchKey) ?? [];
        const newest = decided.reduce<(typeof decided)[number] | null>(
          (best, row) =>
            !best ||
            row.date > best.date ||
            (row.date === best.date && row.id > best.id)
              ? row
              : best,
          null
        );
        return {
          id: memory.id,
          matchKey: memory.matchKey,
          label: newest ? newest.merchantName?.trim() || newest.name : memory.matchKey,
          category: memory.category,
          categoryDetailed: memory.categoryDetailed,
          matchCount: decided.length,
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label)),
  };
}

export async function listUserUncategorized(
  tx: WithUserTx,
  userId: string
): Promise<UncategorizedResponse> {
  const rows = await selectClassifiedTransactionRows(tx, userId, "1970-01-01");
  const groups = groupUncategorized(rows);
  let outflowCents = 0;
  let inflowCents = 0;
  for (const group of groups) {
    const cents = Math.round(Number.parseFloat(group.total) * 100);
    if (cents >= 0) outflowCents += cents;
    else inflowCents -= cents;
  }
  return {
    groups,
    count: groups.reduce((sum, group) => sum + group.count, 0),
    outflow: (outflowCents / 100).toFixed(2),
    inflow: (inflowCents / 100).toFixed(2),
  };
}

export type SetCategoryOutcome =
  | {
      status: 200;
      matchKey: string | null;
      dryRun?: boolean;
      affectedCount?: number;
      samples?: SimilarSample[];
      category?: string;
      categoryDetailed?: string;
    }
  | { status: 400 | 404; error: string };

export async function setUserTransactionCategory(
  tx: WithUserTx,
  userId: string,
  input: {
    id: number;
    category: unknown;
    categoryDetailed: unknown;
    applyToSimilar: boolean;
    dryRun?: boolean;
  }
): Promise<SetCategoryOutcome> {
  const pair = { category: input.category, categoryDetailed: input.categoryDetailed };
  if (!isValidCategoryPair(pair)) {
    return {
      status: 400,
      error: "category and categoryDetailed must be a valid category pair",
    };
  }

  const { rows, memories } = await loadClassifiedTransactions(tx, userId, "1970-01-01");
  const row = rows.find((r) => r.id === input.id);
  if (!row) return { status: 404, error: "Transaction not found" };

  if (input.applyToSimilar) {
    const matchKey = memoryKeyForRow(row, memories);
    if (!matchKey) {
      return {
        status: 400,
        error: "This transaction cannot be matched to similar ones",
      };
    }

    const similar = similarRows(rows, matchKey, row.id, memories).sort(
      (a, b) => b.date.localeCompare(a.date) || b.id - a.id
    );

    if (input.dryRun) {
      return {
        status: 200,
        dryRun: true,
        matchKey,
        category: pair.category,
        categoryDetailed: pair.categoryDetailed,
        affectedCount: similar.length + 1,
        samples: [row, ...similar].slice(0, 10).map((r) => ({
          id: r.id,
          date: r.date,
          name: r.merchantName?.trim() || r.name,
          amount: r.amount,
        })),
      };
    }

    await tx
      .insert(categoryMemories)
      .values({
        userId,
        matchKey,
        category: pair.category,
        categoryDetailed: pair.categoryDetailed,
      })
      .onConflictDoUpdate({
        target: [categoryMemories.userId, categoryMemories.matchKey],
        set: {
          category: pair.category,
          categoryDetailed: pair.categoryDetailed,
          updatedAt: new Date(),
        },
      });
    await tx
      .update(transactions)
      .set({ userCategory: null, userCategoryDetailed: null })
      .where(and(eq(transactions.id, input.id), eq(transactions.userId, userId)));
    return {
      status: 200,
      matchKey,
      affectedCount: similar.length + 1,
      category: pair.category,
      categoryDetailed: pair.categoryDetailed,
    };
  }

  // Plaid replaces a pending transaction when it posts, which would drop
  // a choice stored on it; memories carry over instead.
  if (row.pending) {
    return {
      status: 400,
      error: "Pending transactions can only be categorized with similar ones",
    };
  }

  if (input.dryRun) {
    return {
      status: 200,
      dryRun: true,
      matchKey: null,
      category: pair.category,
      categoryDetailed: pair.categoryDetailed,
      affectedCount: 1,
      samples: [
        {
          id: row.id,
          date: row.date,
          name: row.merchantName?.trim() || row.name,
          amount: row.amount,
        },
      ],
    };
  }

  await tx
    .update(transactions)
    .set({
      userCategory: pair.category,
      userCategoryDetailed: pair.categoryDetailed,
    })
    .where(and(eq(transactions.id, input.id), eq(transactions.userId, userId)));
  return {
    status: 200,
    matchKey: null,
    affectedCount: 1,
    category: pair.category,
    categoryDetailed: pair.categoryDetailed,
  };
}

export async function resetUserTransactionCategory(
  tx: WithUserTx,
  userId: string,
  id: number
): Promise<boolean> {
  const updated = await tx
    .update(transactions)
    .set({ userCategory: null, userCategoryDetailed: null })
    .where(and(eq(transactions.id, id), eq(transactions.userId, userId)))
    .returning({ id: transactions.id });
  return updated.length > 0;
}

export async function rememberUserCategory(
  tx: WithUserTx,
  userId: string,
  input: {
    transactionId?: number;
    matchKey?: string;
    category: string;
    categoryDetailed: string;
    dryRun?: boolean;
  }
) {
  const pair = { category: input.category, categoryDetailed: input.categoryDetailed };
  if (!isValidCategoryPair(pair)) {
    return {
      ok: false as const,
      status: 400 as const,
      error: "category and categoryDetailed must be a valid category pair",
    };
  }

  const { rows, memories } = await loadClassifiedTransactions(tx, userId, "1970-01-01");
  let matchKey = "";
  let anchorId: number | null = null;

  if (input.transactionId !== undefined) {
    const row = rows.find((r) => r.id === input.transactionId);
    if (!row) {
      return { ok: false as const, status: 404 as const, error: "Transaction not found" };
    }
    matchKey = memoryKeyForRow(row, memories);
    anchorId = row.id;
  } else if (input.matchKey !== undefined) {
    matchKey = merchantTokens(input.matchKey).join(" ");
  } else {
    return {
      ok: false as const,
      status: 400 as const,
      error: "Provide either transactionId or matchKey",
    };
  }

  if (!matchKey || matchKey.replace(/ /g, "").length < 4) {
    return {
      ok: false as const,
      status: 400 as const,
      error: "matchKey must contain at least 4 letters or digits",
    };
  }

  const affected = similarRows(rows, matchKey, -1, memories).sort(
    (a, b) => b.date.localeCompare(a.date) || b.id - a.id
  );
  const existingMemory = memories.find((m) => m.matchKey === matchKey) ?? null;

  if (input.dryRun) {
    return {
      ok: true as const,
      dryRun: true,
      matchKey,
      replacingExisting: existingMemory !== null,
      previousCategory: existingMemory
        ? {
            category: existingMemory.category,
            categoryDetailed: existingMemory.categoryDetailed,
          }
        : null,
      category: pair.category,
      categoryDetailed: pair.categoryDetailed,
      affectedCount: affected.length,
      samples: affected.slice(0, 10).map((r) => ({
        id: r.id,
        date: r.date,
        name: r.merchantName?.trim() || r.name,
        amount: r.amount,
      })),
    };
  }

  const [saved] = await tx
    .insert(categoryMemories)
    .values({
      userId,
      matchKey,
      category: pair.category,
      categoryDetailed: pair.categoryDetailed,
    })
    .onConflictDoUpdate({
      target: [categoryMemories.userId, categoryMemories.matchKey],
      set: {
        category: pair.category,
        categoryDetailed: pair.categoryDetailed,
        updatedAt: new Date(),
      },
    })
    .returning({ id: categoryMemories.id });

  if (anchorId !== null) {
    await tx
      .update(transactions)
      .set({ userCategory: null, userCategoryDetailed: null })
      .where(and(eq(transactions.id, anchorId), eq(transactions.userId, userId)));
  }

  return {
    ok: true as const,
    dryRun: false,
    id: saved.id,
    matchKey,
    replacingExisting: existingMemory !== null,
    category: pair.category,
    categoryDetailed: pair.categoryDetailed,
    affectedCount: affected.length,
  };
}

export async function forgetUserCategory(
  tx: WithUserTx,
  userId: string,
  id: number
): Promise<boolean> {
  const deleted = await tx
    .delete(categoryMemories)
    .where(and(eq(categoryMemories.id, id), eq(categoryMemories.userId, userId)))
    .returning({ id: categoryMemories.id });
  return deleted.length > 0;
}

export interface SearchAgentTransactionsInput {
  query?: string;
  from?: string;
  to?: string;
  accountId?: number;
  category?: string;
  pending?: boolean;
  minAmount?: number;
  maxAmount?: number;
  limit?: number;
  offset?: number;
}

export async function searchAgentTransactions(
  tx: WithUserTx,
  userId: string,
  input: SearchAgentTransactionsInput
) {
  const since = input.from ?? "1970-01-01";
  const [{ rows }, userAccounts, txnAccountLinks] = await Promise.all([
    loadClassifiedTransactions(tx, userId, since),
    tx
      .select({
        id: accounts.id,
        accountId: accounts.accountId,
        name: accounts.name,
      })
      .from(accounts)
      .where(eq(accounts.userId, userId)),
    tx
      .select({
        id: transactions.id,
        accountId: transactions.accountId,
        isoCurrencyCode: transactions.isoCurrencyCode,
      })
      .from(transactions)
      .where(eq(transactions.userId, userId)),
  ]);

  const accountByPlaidId = new Map(userAccounts.map((a) => [a.accountId, a]));
  const linkByTxnId = new Map(txnAccountLinks.map((t) => [t.id, t]));
  const needle = input.query?.trim().toLowerCase() || "";
  const categoryUpper = input.category?.trim().toUpperCase() || "";

  const matched = rows
    .filter((row) => !isExcludedTransaction({ name: row.name, merchant_name: row.merchantName }))
    .filter((row) => {
      if (input.from && row.date < input.from) return false;
      if (input.to && row.date > input.to) return false;
      if (input.pending !== undefined && row.pending !== input.pending) return false;
      const link = linkByTxnId.get(row.id);
      const acct = link ? accountByPlaidId.get(link.accountId) : undefined;
      if (input.accountId !== undefined && acct?.id !== input.accountId) return false;
      if (categoryUpper) {
        const primary = (row.category ?? "UNCATEGORIZED").toUpperCase();
        const detailed = (row.categoryDetailed ?? "").toUpperCase();
        if (primary !== categoryUpper && detailed !== categoryUpper) return false;
      }
      if (needle) {
        const hay = `${row.name} ${row.merchantName ?? ""} ${row.accountName}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      const absAmount = Math.abs(Number.parseFloat(row.amount));
      if (input.minAmount !== undefined && absAmount < input.minAmount) return false;
      if (input.maxAmount !== undefined && absAmount > input.maxAmount) return false;
      return true;
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);

  const offset = Math.max(0, input.offset ?? 0);
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const page = matched.slice(offset, offset + limit);

  return {
    total: matched.length,
    offset,
    limit,
    hasMore: offset + page.length < matched.length,
    transactions: page.map((row) => {
      const link = linkByTxnId.get(row.id);
      const acct = link ? accountByPlaidId.get(link.accountId) : undefined;
      return {
        id: row.id,
        accountId: acct?.id ?? null,
        accountName: row.accountName,
        amount: row.amount,
        date: row.date,
        merchantName: row.merchantName,
        name: row.name,
        category: row.category,
        categoryDetailed: row.categoryDetailed,
        pending: row.pending,
        isoCurrencyCode: link?.isoCurrencyCode ?? "USD",
        hasOwnChoice: Boolean(row.userCategory && row.userCategoryDetailed),
        matchKey: rowMemoryKey(row) || null,
      };
    }),
  };
}
