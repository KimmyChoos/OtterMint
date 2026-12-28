import { and, eq } from "drizzle-orm";
import { manualAccounts } from "@/lib/db/schema";
import { withUser, type WithUserTx } from "@/lib/db/with-user";
import { deleteCoverageEvent, saveCoverageEvent } from "@/lib/coverage-events";
import { manualCoverageContribution } from "@/lib/net-worth-history";
import {
  recomputeGroupNetWorthSnapshotsForUser,
  recomputeUserNetWorthSnapshot,
} from "@/lib/recompute-net-worth";
import { logServerError } from "@/lib/logging";

export type ManualAccountRow = {
  id: number;
  name: string;
  type: string;
  subtype: string | null;
  balance: string;
  isoCurrencyCode: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
};

export function serializeManualAccount(
  row: typeof manualAccounts.$inferSelect
): ManualAccountRow {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    subtype: row.subtype,
    balance: row.balance,
    isoCurrencyCode: row.isoCurrencyCode,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function recomputeGroupsBestEffort(userId: string): Promise<void> {
  try {
    await withUser(userId, (tx) =>
      recomputeGroupNetWorthSnapshotsForUser(userId, tx)
    );
  } catch (error) {
    logServerError(
      "Failed to recompute group snapshots after manual account change",
      error
    );
  }
}

export async function listUserManualAccounts(
  tx: WithUserTx,
  userId: string
): Promise<ManualAccountRow[]> {
  // Explicitly filter by userId: group-read policies permit fellow members' rows.
  const rows = await tx
    .select()
    .from(manualAccounts)
    .where(eq(manualAccounts.userId, userId));

  return rows.map(serializeManualAccount);
}

export async function createUserManualAccount(
  tx: WithUserTx,
  userId: string,
  input: {
    name: string;
    type: string;
    subtype?: string | null;
    balance: string;
    notes?: string | null;
  }
) {
  const [created] = await tx
    .insert(manualAccounts)
    .values({
      userId,
      name: input.name.trim(),
      type: input.type,
      subtype: input.subtype?.trim() || null,
      balance: input.balance,
      notes: input.notes?.trim() || null,
    })
    .returning();

  await saveCoverageEvent(
    userId,
    {
      effectiveDate: new Date().toISOString().split("T")[0],
      ...manualCoverageContribution(created),
    },
    tx
  );
  await recomputeUserNetWorthSnapshot(userId, tx);
  return created;
}

export async function updateUserManualAccount(
  tx: WithUserTx,
  userId: string,
  id: number,
  input: {
    name: string;
    type: string;
    subtype?: string | null;
    balance: string;
    notes?: string | null;
  }
) {
  const [updated] = await tx
    .update(manualAccounts)
    .set({
      name: input.name.trim(),
      type: input.type,
      subtype: input.subtype?.trim() || null,
      balance: input.balance,
      notes: input.notes?.trim() || null,
      updatedAt: new Date(),
    })
    .where(and(eq(manualAccounts.id, id), eq(manualAccounts.userId, userId)))
    .returning();

  if (updated) {
    await recomputeUserNetWorthSnapshot(userId, tx);
  }
  return updated ?? null;
}

export async function deleteUserManualAccount(
  tx: WithUserTx,
  userId: string,
  id: number
): Promise<void> {
  await deleteCoverageEvent(userId, "manual_account", String(id), tx);
  await tx
    .delete(manualAccounts)
    .where(and(eq(manualAccounts.id, id), eq(manualAccounts.userId, userId)));
  await recomputeUserNetWorthSnapshot(userId, tx);
}

/**
 * Deletes an owner's manual account and returns whether a row existed so MCP
 * callers receive a clear not-found error instead of silent success.
 */
export async function deleteAgentManualAccount(
  tx: WithUserTx,
  userId: string,
  id: number
): Promise<{ deleted: boolean; name?: string }> {
  const [existing] = await tx
    .select({ id: manualAccounts.id, name: manualAccounts.name })
    .from(manualAccounts)
    .where(and(eq(manualAccounts.id, id), eq(manualAccounts.userId, userId)))
    .limit(1);

  if (!existing) {
    return { deleted: false };
  }

  await deleteUserManualAccount(tx, userId, id);
  return { deleted: true, name: existing.name };
}
