import { and, eq } from "drizzle-orm";
import { PlaidError } from "plaid";
import { accounts, plaidItems } from "@/lib/db/schema";
import { withUser } from "@/lib/db/with-user";
import { plaidClient } from "@/lib/plaid";
import { decrypt } from "@/lib/crypto";
import { syncTransactions } from "@/lib/sync-transactions";
import { syncHoldings } from "@/lib/sync-holdings";
import { syncInvestmentTransactions } from "@/lib/sync-investment-transactions";
import { captureAccountSnapshots } from "@/lib/capture-snapshots";
import {
  recomputeGroupNetWorthSnapshotsForUser,
  recomputeUserNetWorthSnapshot,
} from "@/lib/recompute-net-worth";
import { logServerError } from "@/lib/logging";
import { PLAID_STALE_THRESHOLD_MS } from "@/lib/services/accounts";

function isPlaidError(err: unknown): err is { response: { data: PlaidError } } {
  return (
    typeof err === "object" &&
    err !== null &&
    "response" in err &&
    typeof (err as Record<string, unknown>).response === "object"
  );
}

export interface RefreshAccountsResult {
  success: true;
  refreshedCount: number;
  skippedFreshCount: number;
  errors?: { institutionName: string; error: string }[];
}

export async function refreshUserAccounts(
  userId: string
): Promise<RefreshAccountsResult> {
  let refreshedCount = 0;
  let skippedFreshCount = 0;
  const errors: { institutionName: string; error: string }[] = [];

  await withUser(userId, async (tx) => {
    const userItems = await tx
      .select()
      .from(plaidItems)
      .where(eq(plaidItems.userId, userId));

    for (const item of userItems) {
      try {
        const itemAccounts = await tx
          .select()
          .from(accounts)
          .where(
            and(eq(accounts.plaidItemId, item.id), eq(accounts.userId, userId))
          );

        const isStale = itemAccounts.some((acct) => {
          if (!acct.lastRefreshedAt) return true;
          return Date.now() - acct.lastRefreshedAt.getTime() > PLAID_STALE_THRESHOLD_MS;
        });

        if (!isStale && itemAccounts.length > 0) {
          skippedFreshCount++;
          continue;
        }

        const accessToken = decrypt(item.accessTokenEncrypted);

        const accountsResponse = await plaidClient.accountsGet({
          access_token: accessToken,
        });

        for (const plaidAcct of accountsResponse.data.accounts) {
          await tx
            .update(accounts)
            .set({
              currentBalance: plaidAcct.balances.current?.toString() ?? null,
              availableBalance: plaidAcct.balances.available?.toString() ?? null,
              limitAmount: plaidAcct.balances.limit?.toString() ?? null,
              lastRefreshedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(accounts.accountId, plaidAcct.account_id),
                eq(accounts.userId, userId)
              )
            );
        }

        const syncResult = await syncTransactions(
          accessToken,
          item.transactionsCursor,
          userId,
          tx
        );

        await tx
          .update(plaidItems)
          .set({
            transactionsCursor: syncResult.nextCursor,
            errorCode: null,
            errorMessage: null,
            updatedAt: new Date(),
          })
          .where(and(eq(plaidItems.id, item.id), eq(plaidItems.userId, userId)));

        const investmentAccountIds = itemAccounts
          .filter((a) => a.type === "investment")
          .map((a) => a.accountId);

        if (investmentAccountIds.length > 0) {
          await syncHoldings(accessToken, investmentAccountIds, userId, tx);

          try {
            await syncInvestmentTransactions(
              accessToken,
              investmentAccountIds,
              userId,
              tx
            );
          } catch (err) {
            logServerError(
              `Investment transactions sync failed for ${item.institutionName}`,
              err
            );
          }
        }

        refreshedCount++;
      } catch (err) {
        if (isPlaidError(err)) {
          const plaidErr = err.response.data;
          const errorCode = plaidErr.error_code ?? "UNKNOWN";
          const errorMessage = plaidErr.error_message ?? "Unknown Plaid error";

          await tx
            .update(plaidItems)
            .set({
              errorCode,
              errorMessage,
              updatedAt: new Date(),
            })
            .where(and(eq(plaidItems.id, item.id), eq(plaidItems.userId, userId)));

          errors.push({
            institutionName: item.institutionName,
            error: errorCode,
          });
          logServerError(
            `Plaid error for ${item.institutionName}: ${errorCode}`,
            undefined
          );
        } else {
          logServerError(`Failed to refresh ${item.institutionName}`, err);
          errors.push({
            institutionName: item.institutionName,
            error: "REFRESH_FAILED",
          });
        }
      }
    }

    try {
      await captureAccountSnapshots(userId, tx);
    } catch (err) {
      logServerError("Failed to capture account snapshots", err);
    }

    try {
      await recomputeUserNetWorthSnapshot(userId, tx);
    } catch (err) {
      logServerError("Failed to save user snapshot", err);
    }

    try {
      await recomputeGroupNetWorthSnapshotsForUser(userId, tx);
    } catch (err) {
      logServerError("Failed to save group snapshots", err);
    }
  });

  return {
    success: true,
    refreshedCount,
    skippedFreshCount,
    errors: errors.length > 0 ? errors : undefined,
  };
}
