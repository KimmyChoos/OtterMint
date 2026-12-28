import { and, eq, inArray } from "drizzle-orm";
import { accounts, firePlans, manualAccounts, plaidItems } from "@/lib/db/schema";
import type { WithUserTx } from "@/lib/db/with-user";
import { selectClassifiedTransactionRows } from "@/lib/db/classified-transactions";
import { aggregateCashflow } from "@/lib/cashflow";
import {
  buildTimeline,
  defaultPlan,
  describeStatus,
  earliestRetirement,
  resolveParams,
  simulate,
  suggestKind,
  summarizeCashflow,
  type FireAppAccount,
  type FireAppAccountChoice,
  type FireAssumptions,
  type FirePlan,
  type FireResponse,
} from "@/lib/fire-model";
import { validateFirePlan } from "@/lib/validate-fire-plan";
import { logServerError } from "@/lib/logging";

export const FIRE_CASHFLOW_MONTHS = 13;

function toNumber(value: string | null): number {
  const parsed = Number.parseFloat(value ?? "0");
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Shared query loader for GET /api/fire.
 * Query order MUST stay unchanged: src/__tests__/fire-route.test.ts queues
 * mocked select() results in this exact sequence (plaid, manual, plan).
 */
export async function getUserFireData(
  tx: WithUserTx,
  userId: string,
  now: Date = new Date()
): Promise<FireResponse> {
  const today = now.toISOString().slice(0, 10);
  const since = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (FIRE_CASHFLOW_MONTHS - 1), 1)
  )
    .toISOString()
    .slice(0, 10);

  const rows = await selectClassifiedTransactionRows(tx, userId, since);
  // Explicit owner filter: group-read policies would also expose fellow members' accounts.
  const plaidRows = await tx
    .select({
      accountId: accounts.accountId,
      name: accounts.name,
      mask: accounts.mask,
      type: accounts.type,
      subtype: accounts.subtype,
      currentBalance: accounts.currentBalance,
      institutionName: plaidItems.institutionName,
    })
    .from(accounts)
    .innerJoin(plaidItems, eq(accounts.plaidItemId, plaidItems.id))
    .where(
      and(
        eq(plaidItems.userId, userId),
        inArray(accounts.type, ["investment", "depository"])
      )
    );
  const manualRows = await tx
    .select({
      id: manualAccounts.id,
      name: manualAccounts.name,
      type: manualAccounts.type,
      subtype: manualAccounts.subtype,
      balance: manualAccounts.balance,
    })
    .from(manualAccounts)
    .where(
      and(eq(manualAccounts.userId, userId), eq(manualAccounts.type, "asset"))
    );
  const [planRow] = await tx
    .select({ plan: firePlans.plan, updatedAt: firePlans.updatedAt })
    .from(firePlans)
    .where(eq(firePlans.userId, userId))
    .limit(1);

  const appAccounts: FireAppAccount[] = [
    ...plaidRows
      .map((row) => ({
        key: `plaid:${row.accountId}`,
        name: row.name,
        detail: row.mask ? `${row.institutionName} ····${row.mask}` : row.institutionName,
        source: "plaid" as const,
        balance: toNumber(row.currentBalance),
        suggestedKind: suggestKind("plaid", row.type, row.subtype, row.name),
      }))
      .sort(
        (a, b) =>
          Number(a.suggestedKind === "excluded") -
            Number(b.suggestedKind === "excluded") || b.balance - a.balance
      ),
    ...manualRows
      .map((row) => ({
        key: `manual:${row.id}`,
        name: row.name,
        detail: "Manual account",
        source: "manual" as const,
        balance: toNumber(row.balance),
        suggestedKind: suggestKind("manual", row.type, row.subtype, row.name),
      }))
      .sort((a, b) => b.balance - a.balance),
  ];

  let plan: FirePlan | null = null;
  if (planRow) {
    const validation = validateFirePlan(planRow.plan);
    if (validation.success) plan = validation.plan;
    else
      logServerError(
        "Stored FIRE plan failed validation",
        new Error(validation.error)
      );
  }

  return {
    asOf: today,
    cashflow: summarizeCashflow(
      aggregateCashflow(rows, { months: FIRE_CASHFLOW_MONTHS, today })
    ),
    accounts: appAccounts,
    plan,
    savedAt: plan && planRow ? planRow.updatedAt.toISOString() : null,
  };
}

async function loadStoredPlanRow(tx: WithUserTx, userId: string) {
  const [planRow] = await tx
    .select({ plan: firePlans.plan, updatedAt: firePlans.updatedAt })
    .from(firePlans)
    .where(eq(firePlans.userId, userId))
    .limit(1);

  if (!planRow) {
    return { plan: null as FirePlan | null, savedAt: null as string | null };
  }

  const validation = validateFirePlan(planRow.plan);
  if (!validation.success) {
    logServerError(
      "Stored FIRE plan failed validation",
      new Error(validation.error)
    );
    return { plan: null as FirePlan | null, savedAt: planRow.updatedAt.toISOString() };
  }
  return { plan: validation.plan, savedAt: planRow.updatedAt.toISOString() };
}

export async function getAgentFirePlan(
  tx: WithUserTx,
  userId: string,
  scopes: { canReadLinkedAccounts: boolean; canReadManualAccounts: boolean }
) {
  const { plan, savedAt } = await loadStoredPlanRow(tx, userId);
  const effectivePlan = plan ?? defaultPlan();

  const linkedMap = new Map<string, number>();
  if (scopes.canReadLinkedAccounts) {
    const rows = await tx
      .select({ id: accounts.id, accountId: accounts.accountId })
      .from(accounts)
      .where(
        and(
          eq(accounts.userId, userId),
          inArray(accounts.type, ["investment", "depository"])
        )
      );
    for (const row of rows) {
      linkedMap.set(`plaid:${row.accountId}`, row.id);
    }
  }

  const visibleChoices: Record<string, FireAppAccountChoice> = {};
  let hiddenAppAccountSelectionsCount = 0;

  for (const [key, choice] of Object.entries(effectivePlan.appAccounts)) {
    if (key.startsWith("plaid:")) {
      const dbId = linkedMap.get(key);
      if (scopes.canReadLinkedAccounts && dbId !== undefined) {
        visibleChoices[`linked:${dbId}`] = choice;
      } else {
        hiddenAppAccountSelectionsCount++;
      }
    } else if (key.startsWith("manual:")) {
      if (scopes.canReadManualAccounts) {
        visibleChoices[key] = choice;
      } else {
        hiddenAppAccountSelectionsCount++;
      }
    } else {
      hiddenAppAccountSelectionsCount++;
    }
  }

  return {
    savedAt,
    hasSavedPlan: plan !== null,
    version: effectivePlan.version,
    assumptions: effectivePlan.assumptions,
    typedAccounts: effectivePlan.typedAccounts,
    appAccounts: visibleChoices,
    hiddenAppAccountSelectionsCount,
  };
}

export async function projectAgentFire(
  tx: WithUserTx,
  userId: string,
  options: {
    retireInMonths?: number;
    assumptionsOverride?: Partial<FireAssumptions>;
  } = {}
) {
  const [data, linkedIdRows] = await Promise.all([
    getUserFireData(tx, userId),
    tx
      .select({ id: accounts.id, accountId: accounts.accountId })
      .from(accounts)
      .where(eq(accounts.userId, userId)),
  ]);

  const linkedDbIdByPlaid = new Map(
    linkedIdRows.map((row) => [row.accountId, row.id])
  );

  const basePlan = data.plan ?? defaultPlan();
  const effectivePlan: FirePlan = options.assumptionsOverride
    ? {
        ...basePlan,
        assumptions: {
          ...basePlan.assumptions,
          ...options.assumptionsOverride,
        },
      }
    : basePlan;

  const check = validateFirePlan(effectivePlan);
  if (!check.success) {
    return { ok: false as const, error: check.error };
  }

  const params = resolveParams(data, check.plan);
  const earliestMonths = earliestRetirement(params);
  const targetMonths =
    options.retireInMonths !== undefined
      ? Math.max(0, Math.round(options.retireInMonths))
      : (earliestMonths ?? 0);
  const sim = simulate(params, targetMonths);
  const status = describeStatus(params, sim);
  const timeline = buildTimeline(params, sim);

  const sanitizeKey = (key: string) => {
    if (key.startsWith("plaid:")) {
      const id = linkedDbIdByPlaid.get(key.slice("plaid:".length));
      return id !== undefined ? `linked:${id}` : "linked:unknown";
    }
    return key;
  };

  return {
    ok: true as const,
    asOf: data.asOf,
    savedAt: data.savedAt,
    cashflow: data.cashflow,
    earliestRetirementMonths: earliestMonths,
    earliestRetirementAge:
      earliestMonths !== null
        ? Number((params.yourAge + earliestMonths / 12).toFixed(2))
        : null,
    simulatedRetirementMonths: targetMonths,
    simulatedRetirementAge: Number(
      (params.yourAge + targetMonths / 12).toFixed(2)
    ),
    status,
    endingBalance: Math.round(sim.path[sim.horizon]),
    gapMonth: sim.gapM,
    outMonth: sim.outM,
    accountsIncluded: params.accounts.map((a) => ({
      key: sanitizeKey(a.key),
      label: a.label,
      owner: a.owner,
      kind: a.kind,
      balance: a.balance,
      contributionYearly: a.contributionYearly,
    })),
    timeline,
  };
}

export type SaveAgentFirePlanResult =
  | { ok: true; plan: FirePlan; savedAt: string; hiddenAppAccountSelectionsPreserved: number }
  | { ok: false; conflict: true; currentSavedAt: string | null; error: string }
  | { ok: false; conflict?: false; error: string };

export async function saveAgentFirePlan(
  tx: WithUserTx,
  userId: string,
  input: {
    expectedSavedAt?: string | null;
    assumptions?: Partial<FireAssumptions>;
    typedAccounts?: FirePlan["typedAccounts"];
    appAccounts?: Record<string, FireAppAccountChoice>;
  },
  scopes: { canReadLinkedAccounts: boolean; canReadManualAccounts: boolean }
): Promise<SaveAgentFirePlanResult> {
  const { plan: existingPlan, savedAt: currentSavedAt } = await loadStoredPlanRow(
    tx,
    userId
  );

  // Optimistic concurrency / stale-update protection when caller provides expectedSavedAt
  if (input.expectedSavedAt !== undefined) {
    if (input.expectedSavedAt === null) {
      if (currentSavedAt !== null) {
        return {
          ok: false,
          conflict: true,
          currentSavedAt,
          error: "FIRE plan has changed since it was last read; fetch get_fire_plan and retry.",
        };
      }
    } else {
      const parsedExpected = Date.parse(input.expectedSavedAt);
      if (Number.isNaN(parsedExpected)) {
        return {
          ok: false,
          error: "expectedSavedAt must be an ISO timestamp or null",
        };
      }
      const parsedCurrent =
        currentSavedAt !== null ? Date.parse(currentSavedAt) : Number.NaN;
      if (currentSavedAt === null || parsedExpected !== parsedCurrent) {
        return {
          ok: false,
          conflict: true,
          currentSavedAt,
          error: "FIRE plan has changed since it was last read; fetch get_fire_plan and retry.",
        };
      }
    }
  }

  const base = existingPlan ?? defaultPlan();
  const mergedAssumptions: FireAssumptions = {
    ...base.assumptions,
    ...(input.assumptions ?? {}),
  };

  // Preserve every existing appAccount entry the caller cannot see (or didn't touch).
  const mergedAppAccounts: Record<string, FireAppAccountChoice> = {
    ...base.appAccounts,
  };
  let hiddenPreserved = 0;
  for (const key of Object.keys(base.appAccounts)) {
    if (key.startsWith("plaid:") && !scopes.canReadLinkedAccounts) hiddenPreserved++;
    if (key.startsWith("manual:") && !scopes.canReadManualAccounts) hiddenPreserved++;
  }

  if (input.appAccounts !== undefined) {
    const linkedByDbId = new Map<number, string>();
    if (scopes.canReadLinkedAccounts) {
      const rows = await tx
        .select({ id: accounts.id, accountId: accounts.accountId })
        .from(accounts)
        .where(
          and(
            eq(accounts.userId, userId),
            inArray(accounts.type, ["investment", "depository"])
          )
        );
      for (const row of rows) linkedByDbId.set(row.id, row.accountId);
    }

    const ownedManualIds = new Set<number>();
    if (scopes.canReadManualAccounts) {
      const rows = await tx
        .select({ id: manualAccounts.id })
        .from(manualAccounts)
        .where(
          and(eq(manualAccounts.userId, userId), eq(manualAccounts.type, "asset"))
        );
      for (const row of rows) ownedManualIds.add(row.id);
    }

    for (const [rawKey, choice] of Object.entries(input.appAccounts)) {
      const linkedMatch = /^linked:([1-9]\d{0,9})$/.exec(rawKey);
      if (linkedMatch) {
        if (!scopes.canReadLinkedAccounts) {
          return {
            ok: false,
            error: "Modifying linked account selections requires accounts:read scope",
          };
        }
        const plaidAccountId = linkedByDbId.get(Number(linkedMatch[1]));
        if (!plaidAccountId) {
          return {
            ok: false,
            error: `Linked account ${rawKey} was not found`,
          };
        }
        mergedAppAccounts[`plaid:${plaidAccountId}`] = choice;
        continue;
      }

      const manualMatch = /^manual:([1-9]\d{0,9})$/.exec(rawKey);
      if (manualMatch) {
        if (!scopes.canReadManualAccounts) {
          return {
            ok: false,
            error: "Modifying manual account selections requires manual_accounts:read scope",
          };
        }
        if (!ownedManualIds.has(Number(manualMatch[1]))) {
          return {
            ok: false,
            error: `Manual account ${rawKey} was not found`,
          };
        }
        mergedAppAccounts[rawKey] = choice;
        continue;
      }

      return {
        ok: false,
        error: `Invalid appAccounts key "${rawKey}". Use linked:<id> or manual:<id>.`,
      };
    }
  }

  const candidate: FirePlan = {
    version: 1,
    assumptions: mergedAssumptions,
    appAccounts: mergedAppAccounts,
    typedAccounts: input.typedAccounts ?? base.typedAccounts,
  };

  const validation = validateFirePlan(candidate);
  if (!validation.success) {
    return { ok: false, error: validation.error };
  }

  const updatedAt = new Date();
  await tx
    .insert(firePlans)
    .values({ userId, plan: validation.plan, updatedAt })
    .onConflictDoUpdate({
      target: firePlans.userId,
      set: { plan: validation.plan, updatedAt },
    });

  return {
    ok: true,
    plan: validation.plan,
    savedAt: updatedAt.toISOString(),
    hiddenAppAccountSelectionsPreserved: hiddenPreserved,
  };
}
