import { eq } from "drizzle-orm";
import { AccountType } from "plaid";
import { plaidClient } from "@/lib/plaid";
import { encrypt } from "@/lib/crypto";
import { accounts, plaidItems } from "@/lib/db/schema";
import { withUser } from "@/lib/db/with-user";
import { syncTransactions } from "@/lib/sync-transactions";
import { syncHoldings } from "@/lib/sync-holdings";
import { captureAccountSnapshots } from "@/lib/capture-snapshots";
import { saveCoverageEvent } from "@/lib/coverage-events";
import { plaidCoverageContribution } from "@/lib/net-worth-history";
import {
  recomputeGroupNetWorthSnapshotsForUser,
  recomputeUserNetWorthSnapshot,
} from "@/lib/recompute-net-worth";
import { logServerError } from "@/lib/logging";

export interface ExchangePlaidResult {
  itemId: number;
  alreadyLinked: boolean;
}

/**
 * Exchanges a Plaid public_token for an access_token, encrypts and persists the
 * item and accounts inside the user's RLS scope, records first-known coverage
 * events, and runs a best-effort initial sync. Idempotent on duplicate item_id
 * for the same user so concurrent webhook + client completion never fails.
 */
export async function exchangeAndPersistPlaidPublicToken(
  userId: string,
  publicToken: string,
  institution: { institution_id: string; name: string }
): Promise<ExchangePlaidResult> {
  const exchangeResponse = await plaidClient.itemPublicTokenExchange({
    public_token: publicToken,
  });
  const { access_token, item_id } = exchangeResponse.data;

  // Check if this exact Plaid item is already persisted under this user.
  const existing = await withUser(userId, (tx) =>
    tx
      .select({ id: plaidItems.id })
      .from(plaidItems)
      .where(eq(plaidItems.itemId, item_id))
      .limit(1)
  );
  if (existing[0]) {
    return { itemId: existing[0].id, alreadyLinked: true };
  }

  const encryptedToken = encrypt(access_token);
  const accountsResponse = await plaidClient.accountsGet({
    access_token,
  });

  const persisted = await withUser(userId, async (tx) => {
    const [inserted] = await tx
      .insert(plaidItems)
      .values({
        userId,
        institutionId: institution.institution_id,
        institutionName: institution.name,
        accessTokenEncrypted: encryptedToken,
        itemId: item_id,
      })
      .onConflictDoNothing({ target: plaidItems.itemId })
      .returning();

    if (!inserted) {
      const [concurrent] = await tx
        .select({ id: plaidItems.id })
        .from(plaidItems)
        .where(eq(plaidItems.itemId, item_id))
        .limit(1);
      if (concurrent) {
        return { item: concurrent, alreadyLinked: true as const };
      }
      throw new Error("Plaid item is already linked to another account");
    }

    for (const acct of accountsResponse.data.accounts) {
      await tx.insert(accounts).values({
        userId,
        plaidItemId: inserted.id,
        accountId: acct.account_id,
        name: acct.name,
        officialName: acct.official_name ?? null,
        type: acct.type,
        subtype: acct.subtype ?? null,
        mask: acct.mask ?? null,
        currentBalance: acct.balances.current?.toString() ?? null,
        availableBalance: acct.balances.available?.toString() ?? null,
        limitAmount: acct.balances.limit?.toString() ?? null,
        isoCurrencyCode: acct.balances.iso_currency_code ?? "USD",
        lastRefreshedAt: new Date(),
      });

      await saveCoverageEvent(
        userId,
        {
          effectiveDate: new Date().toISOString().split("T")[0],
          ...plaidCoverageContribution({
            accountId: acct.account_id,
            type: acct.type,
            currentBalance: acct.balances.current?.toString() ?? null,
          }),
        },
        tx
      );
    }

    try {
      await captureAccountSnapshots(userId, tx);
    } catch (err) {
      logServerError("Failed to capture account snapshots on link", err);
    }
    await recomputeUserNetWorthSnapshot(userId, tx);

    return { item: inserted, alreadyLinked: false as const };
  });

  if (persisted.alreadyLinked) {
    return { itemId: persisted.item.id, alreadyLinked: true };
  }

  try {
    await withUser(userId, async (tx) => {
      const { nextCursor } = await syncTransactions(
        access_token,
        null,
        userId,
        tx
      );
      await tx
        .update(plaidItems)
        .set({ transactionsCursor: nextCursor, updatedAt: new Date() })
        .where(eq(plaidItems.id, persisted.item.id));

      const investmentAccountIds = accountsResponse.data.accounts
        .filter((acct) => acct.type === AccountType.Investment)
        .map((acct) => acct.account_id);
      if (investmentAccountIds.length > 0) {
        await syncHoldings(access_token, investmentAccountIds, userId, tx);
        await captureAccountSnapshots(userId, tx);
      }
    });
  } catch (err) {
    logServerError(
      "Initial sync after link failed (will backfill on refresh)",
      err
    );
  }

  try {
    await withUser(userId, (tx) =>
      recomputeGroupNetWorthSnapshotsForUser(userId, tx)
    );
  } catch (err) {
    logServerError("Group snapshot after link failed (will retry on refresh)", err);
  }

  return { itemId: persisted.item.id, alreadyLinked: false };
}
