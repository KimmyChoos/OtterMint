import { z } from "zod";
import { withUser } from "@/lib/db/with-user";
import type { AuthenticatedAgent } from "@/lib/mcp/auth";
import { hasAllScopes, type AgentScope } from "@/lib/mcp/scopes";
import { withMutationIdempotency } from "@/lib/mcp/idempotency";
import { limit as checkRateLimit } from "@/lib/rate-limit";
import { validateManualAccount } from "@/lib/validate-manual-account";
import type { Period } from "@/lib/analytics-model";
import { getAgentNetWorth } from "@/lib/services/net-worth";
import {
  getAgentAccountBalanceHistory,
  listAgentAccounts,
} from "@/lib/services/accounts";
import {
  createUserManualAccount,
  deleteAgentManualAccount,
  listUserManualAccounts,
  recomputeGroupsBestEffort,
  updateUserManualAccount,
} from "@/lib/services/manual-accounts";
import {
  forgetUserCategory,
  getSimilarTransactionsForUser,
  listUserCategories,
  listUserCategoryMemories,
  listUserUncategorized,
  rememberUserCategory,
  resetUserTransactionCategory,
  searchAgentTransactions,
  setUserTransactionCategory,
} from "@/lib/services/transactions";
import {
  getAgentTrends,
  getUserCashflow,
  getUserRecurringCharges,
  isValidTimeZone,
  listUserCashflowItems,
  stripCashflowLineItems,
} from "@/lib/services/cashflow";
import {
  getAgentHoldingHistory,
  getAgentInvestmentActivity,
  getAgentPortfolio,
  listAgentHoldings,
} from "@/lib/services/investments";
import {
  getAgentFirePlan,
  projectAgentFire,
  saveAgentFirePlan,
} from "@/lib/services/fire";
import { refreshUserAccounts } from "@/lib/services/refresh";
import {
  getAgentHouseholdSummary,
  getAgentHouseholdNetWorth,
  listAgentHouseholdAccounts,
} from "@/lib/services/household";

export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolContext {
  auth: AuthenticatedAgent;
  requestId: string;
  writesEnabled: boolean;
}

export interface McpToolResult {
  ok: boolean;
  payload: Record<string, unknown>;
  denied?: boolean;
}

export interface McpToolDefinition<
  TShape extends z.ZodRawShape = z.ZodRawShape,
> {
  name: string;
  title: string;
  description: string;
  requiredScopes: readonly AgentScope[];
  isWrite: boolean;
  annotations: McpToolAnnotations;
  inputSchema: TShape;
  handler: (
    args: z.output<z.ZodObject<TShape>>,
    ctx: McpToolContext
  ) => Promise<McpToolResult>;
}

const READ_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const ROUTINE_WRITE_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const CREATE_WRITE_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const DESTRUCTIVE_WRITE_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

function isValidCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

const DATE_SCHEMA = z
  .string()
  .refine(isValidCalendarDate, "Must be a valid YYYY-MM-DD calendar date");
const MONTH_SCHEMA = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Must be YYYY-MM");
const CATEGORY_KEY_SCHEMA = z
  .string()
  .regex(/^[A-Z0-9_]{1,80}$/, "Must be an uppercase category key");
const TIME_ZONE_SCHEMA = z
  .string()
  .min(1)
  .max(100)
  .refine(isValidTimeZone, "Must be a valid IANA time zone")
  .optional();
const MUTATION_ID_SCHEMA = z
  .string()
  .regex(/^[A-Za-z0-9_.:-]{8,128}$/, "Invalid mutationId format")
  .optional();

function defineTool<TShape extends z.ZodRawShape>(
  def: McpToolDefinition<TShape>
): McpToolDefinition {
  return def as unknown as McpToolDefinition;
}

const FIRE_ASSUMPTIONS_PARTIAL_SCHEMA = z
  .object({
    yourAge: z.number().finite().min(18).max(100).optional(),
    partnerAge: z.number().finite().min(18).max(100).optional(),
    planAge: z.number().finite().min(50).max(110).optional(),
    partnerOffsetYears: z.number().finite().min(-30).max(30).optional(),
    partnerTakeHomeMonthly: z.number().finite().min(0).max(1_000_000).nullable().optional(),
    spendingMonthly: z.number().finite().min(0).max(1_000_000).nullable().optional(),
    cashSavedYearly: z.number().finite().min(-100_000_000).max(100_000_000).nullable().optional(),
    healthMonthly: z.number().finite().min(0).max(1_000_000).optional(),
    taxRatePct: z.number().finite().min(0).max(60).optional(),
    change1Age: z.number().finite().min(18).max(110).optional(),
    change1Monthly: z.number().finite().min(-1_000_000).max(1_000_000).optional(),
    change2Age: z.number().finite().min(18).max(110).optional(),
    change2Monthly: z.number().finite().min(-1_000_000).max(1_000_000).optional(),
    returnBeforePct: z.number().finite().min(-10).max(20).optional(),
    returnAfterPct: z.number().finite().min(-10).max(20).optional(),
    returnCryptoPct: z.number().finite().min(-10).max(20).optional(),
    inflationPct: z.number().finite().min(0).max(15).optional(),
    pensionOwner: z.enum(["you", "partner", "none"]).optional(),
    pensionSalaryYearly: z.number().finite().min(0).max(100_000_000).optional(),
    pensionServiceYears: z.number().finite().min(0).max(60).optional(),
    pensionStartAge: z.number().finite().min(55).max(65).optional(),
    ssYouMonthly: z.number().finite().min(0).max(1_000_000).optional(),
    ssYouClaimAge: z.number().finite().min(62).max(70).optional(),
    ssPartnerMonthly: z.number().finite().min(0).max(1_000_000).optional(),
    ssPartnerClaimAge: z.number().finite().min(62).max(70).optional(),
    rothBasisYou: z.number().finite().min(0).max(100_000_000).optional(),
    rothBasisPartner: z.number().finite().min(0).max(100_000_000).optional(),
  })
  .strict();

const FIRE_KIND_SCHEMA = z.enum([
  "cash",
  "brokerage",
  "crypto",
  "k457",
  "pers3",
  "k401",
  "ira",
  "roth",
]);

const FIRE_ACCOUNT_KIND_SCHEMA = z.enum([
  "cash",
  "brokerage",
  "crypto",
  "k457",
  "pers3",
  "k401",
  "ira",
  "roth",
  "excluded",
]);

export const MCP_TOOL_REGISTRY: readonly McpToolDefinition[] = [
  // ─── Net worth ──────────────────────────────────────────────────────────────
  defineTool({
    name: "get_net_worth",
    title: "Get Net Worth",
    description:
      "Get current personal net worth totals and historical snapshots with coverage adjustments (internal fingerprints and reconstruction notes omitted).",
    requiredScopes: ["net_worth:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      days: z.number().int().min(1).max(3650).optional().default(90),
    },
    handler: async (args, ctx) => {
      const payload = await withUser(ctx.auth.userId, (tx) =>
        getAgentNetWorth(tx, ctx.auth.userId, args.days)
      );
      return { ok: true, payload };
    },
  }),

  // ─── Linked accounts ────────────────────────────────────────────────────────
  defineTool({
    name: "list_accounts",
    title: "List Linked Accounts",
    description:
      "List linked financial accounts, balances, credit limits, and sanitized institution refresh status (no account masks, raw Plaid IDs, or error messages).",
    requiredScopes: ["accounts:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      type: z
        .enum(["depository", "credit", "investment", "loan"])
        .optional(),
    },
    handler: async (args, ctx) => {
      const payload = await withUser(ctx.auth.userId, (tx) =>
        listAgentAccounts(tx, ctx.auth.userId, args.type)
      );
      return { ok: true, payload };
    },
  }),
  defineTool({
    name: "get_balance_history",
    title: "Get Account Balance History",
    description:
      "Get daily balance history snapshots for one linked account by its app-owned account ID.",
    requiredScopes: ["accounts:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      accountId: z.number().int().positive(),
      days: z.number().int().min(1).max(3650).optional().default(90),
    },
    handler: async (args, ctx) => {
      const payload = await withUser(ctx.auth.userId, (tx) =>
        getAgentAccountBalanceHistory(tx, ctx.auth.userId, args.accountId, args.days)
      );
      if (!payload) {
        return { ok: false, payload: { error: "Account not found" } };
      }
      return { ok: true, payload };
    },
  }),

  // ─── Manual accounts ────────────────────────────────────────────────────────
  defineTool({
    name: "list_manual_accounts",
    title: "List Manual Accounts",
    description: "List personal manual assets and liabilities.",
    requiredScopes: ["manual_accounts:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {},
    handler: async (_args, ctx) => {
      const manualAccounts = await withUser(ctx.auth.userId, (tx) =>
        listUserManualAccounts(tx, ctx.auth.userId)
      );
      return { ok: true, payload: { manualAccounts } };
    },
  }),
  defineTool({
    name: "create_manual_account",
    title: "Create Manual Account",
    description:
      "Create a personal manual asset or liability, record its coverage event, and recompute personal and household net worth snapshots.",
    requiredScopes: ["manual_accounts:write"],
    isWrite: true,
    annotations: CREATE_WRITE_ANNOTATIONS,
    inputSchema: {
      name: z.string().min(1).max(200),
      type: z.enum(["asset", "liability"]),
      subtype: z.string().max(100).optional(),
      balance: z.string().min(1).max(30),
      notes: z.string().max(1000).optional(),
      mutationId: MUTATION_ID_SCHEMA,
    },
    handler: async (args, ctx) => {
      const validation = validateManualAccount({
        name: args.name,
        type: args.type,
        subtype: args.subtype,
        balance: args.balance,
        notes: args.notes,
      });
      if (!validation.success) {
        return { ok: false, payload: { error: validation.error } };
      }

      const idempotency = await withUser(ctx.auth.userId, (tx) =>
        withMutationIdempotency(tx, {
          userId: ctx.auth.userId,
          tokenId: ctx.auth.tokenId,
          oauthClientId: ctx.auth.oauthClientId,
          toolName: "create_manual_account",
          mutationId: args.mutationId,
          canonicalArgs: {
            name: args.name.trim(),
            type: args.type,
            subtype: args.subtype?.trim() || null,
            balance: args.balance,
            notes: args.notes?.trim() || null,
          },
          execute: async () => {
            const created = await createUserManualAccount(tx, ctx.auth.userId, {
              name: args.name,
              type: args.type,
              subtype: args.subtype,
              balance: args.balance,
              notes: args.notes,
            });
            return {
              ok: true,
              payload: {
                manualAccount: {
                  id: created.id,
                  name: created.name,
                  type: created.type,
                  subtype: created.subtype,
                  balance: created.balance,
                  isoCurrencyCode: created.isoCurrencyCode,
                  notes: created.notes,
                  createdAt: created.createdAt.toISOString(),
                  updatedAt: created.updatedAt.toISOString(),
                },
              },
            };
          },
        })
      );

      if (idempotency.status === "conflict") {
        return { ok: false, payload: { error: idempotency.error } };
      }
      if (!idempotency.replayed) {
        await recomputeGroupsBestEffort(ctx.auth.userId);
      }
      return {
        ok: true,
        payload: { ...idempotency.payload, replayed: idempotency.replayed },
      };
    },
  }),
  defineTool({
    name: "update_manual_account",
    title: "Update Manual Account",
    description:
      "Update an existing personal manual asset or liability by ID and recompute personal and household snapshots.",
    requiredScopes: ["manual_accounts:write"],
    isWrite: true,
    annotations: ROUTINE_WRITE_ANNOTATIONS,
    inputSchema: {
      id: z.number().int().positive(),
      name: z.string().min(1).max(200),
      type: z.enum(["asset", "liability"]),
      subtype: z.string().max(100).optional(),
      balance: z.string().min(1).max(30),
      notes: z.string().max(1000).optional(),
      mutationId: MUTATION_ID_SCHEMA,
    },
    handler: async (args, ctx) => {
      const validation = validateManualAccount({
        name: args.name,
        type: args.type,
        subtype: args.subtype,
        balance: args.balance,
        notes: args.notes,
      });
      if (!validation.success) {
        return { ok: false, payload: { error: validation.error } };
      }

      const idempotency = await withUser(ctx.auth.userId, (tx) =>
        withMutationIdempotency(tx, {
          userId: ctx.auth.userId,
          tokenId: ctx.auth.tokenId,
          oauthClientId: ctx.auth.oauthClientId,
          toolName: "update_manual_account",
          mutationId: args.mutationId,
          canonicalArgs: {
            id: args.id,
            name: args.name.trim(),
            type: args.type,
            subtype: args.subtype?.trim() || null,
            balance: args.balance,
            notes: args.notes?.trim() || null,
          },
          execute: async () => {
            const updated = await updateUserManualAccount(
              tx,
              ctx.auth.userId,
              args.id,
              {
                name: args.name,
                type: args.type,
                subtype: args.subtype,
                balance: args.balance,
                notes: args.notes,
              }
            );
            if (!updated) {
              return { ok: false, payload: { error: "Manual account not found" } };
            }
            return {
              ok: true,
              payload: {
                manualAccount: {
                  id: updated.id,
                  name: updated.name,
                  type: updated.type,
                  subtype: updated.subtype,
                  balance: updated.balance,
                  isoCurrencyCode: updated.isoCurrencyCode,
                  notes: updated.notes,
                  createdAt: updated.createdAt.toISOString(),
                  updatedAt: updated.updatedAt.toISOString(),
                },
              },
            };
          },
        })
      );

      if (idempotency.status === "conflict") {
        return { ok: false, payload: { error: idempotency.error } };
      }
      if ("error" in idempotency.payload) {
        return { ok: false, payload: idempotency.payload };
      }
      if (!idempotency.replayed) {
        await recomputeGroupsBestEffort(ctx.auth.userId);
      }
      return {
        ok: true,
        payload: { ...idempotency.payload, replayed: idempotency.replayed },
      };
    },
  }),
  defineTool({
    name: "delete_manual_account",
    title: "Delete Manual Account",
    description:
      "DESTRUCTIVE: Permanently delete a personal manual account and its coverage event, then recompute personal and household net worth snapshots.",
    requiredScopes: ["manual_accounts:delete"],
    isWrite: true,
    annotations: DESTRUCTIVE_WRITE_ANNOTATIONS,
    inputSchema: {
      id: z.number().int().positive(),
      mutationId: MUTATION_ID_SCHEMA,
    },
    handler: async (args, ctx) => {
      const idempotency = await withUser(ctx.auth.userId, (tx) =>
        withMutationIdempotency(tx, {
          userId: ctx.auth.userId,
          tokenId: ctx.auth.tokenId,
          oauthClientId: ctx.auth.oauthClientId,
          toolName: "delete_manual_account",
          mutationId: args.mutationId,
          canonicalArgs: { id: args.id },
          execute: async () => {
            const outcome = await deleteAgentManualAccount(
              tx,
              ctx.auth.userId,
              args.id
            );
            if (!outcome.deleted) {
              return { ok: false, payload: { error: "Manual account not found" } };
            }
            return {
              ok: true,
              payload: { deleted: true, id: args.id, name: outcome.name },
            };
          },
        })
      );

      if (idempotency.status === "conflict") {
        return { ok: false, payload: { error: idempotency.error } };
      }
      if ("error" in idempotency.payload) {
        return { ok: false, payload: idempotency.payload };
      }
      if (!idempotency.replayed) {
        await recomputeGroupsBestEffort(ctx.auth.userId);
      }
      return {
        ok: true,
        payload: { ...idempotency.payload, replayed: idempotency.replayed },
      };
    },
  }),

  // ─── Transactions ───────────────────────────────────────────────────────────
  defineTool({
    name: "search_transactions",
    title: "Search Transactions",
    description:
      "Search personal transactions with effective categories (user override > memory > rule > Plaid). Uses app-owned transaction and account IDs.",
    requiredScopes: ["transactions:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      query: z.string().max(200).optional(),
      from: DATE_SCHEMA.optional(),
      to: DATE_SCHEMA.optional(),
      accountId: z.number().int().positive().optional(),
      category: CATEGORY_KEY_SCHEMA.optional(),
      pending: z.boolean().optional(),
      minAmount: z.number().finite().min(0).optional(),
      maxAmount: z.number().finite().min(0).optional(),
      limit: z.number().int().min(1).max(200).optional().default(50),
      offset: z.number().int().min(0).optional().default(0),
    },
    handler: async (args, ctx) => {
      if (args.from && args.to && args.from > args.to) {
        return { ok: false, payload: { error: "from must not be after to" } };
      }
      const payload = await withUser(ctx.auth.userId, (tx) =>
        searchAgentTransactions(tx, ctx.auth.userId, args)
      );
      return { ok: true, payload };
    },
  }),
  defineTool({
    name: "get_similar_transactions",
    title: "Get Similar Transactions",
    description:
      "Inspect a transaction's current effective category and preview which other transactions share its merchant memory key.",
    requiredScopes: ["transactions:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      transactionId: z.number().int().positive(),
    },
    handler: async (args, ctx) => {
      const payload = await withUser(ctx.auth.userId, (tx) =>
        getSimilarTransactionsForUser(tx, ctx.auth.userId, args.transactionId)
      );
      if (!payload) {
        return { ok: false, payload: { error: "Transaction not found" } };
      }
      return { ok: true, payload };
    },
  }),
  defineTool({
    name: "set_transaction_category",
    title: "Set Transaction Category",
    description:
      "Categorize a posted transaction. Setting applyToSimilar=true creates or updates a merchant memory rule affecting similar transactions and requires categories:write in addition to transactions:categorize. Pass dryRun=true to preview affected rows before saving.",
    requiredScopes: ["transactions:categorize"],
    isWrite: true,
    annotations: ROUTINE_WRITE_ANNOTATIONS,
    inputSchema: {
      transactionId: z.number().int().positive(),
      category: CATEGORY_KEY_SCHEMA,
      categoryDetailed: CATEGORY_KEY_SCHEMA,
      applyToSimilar: z.boolean().optional().default(false),
      dryRun: z.boolean().optional().default(false),
      mutationId: MUTATION_ID_SCHEMA,
    },
    handler: async (args, ctx) => {
      if (
        args.applyToSimilar &&
        !hasAllScopes(ctx.auth.scopes, [
          "transactions:categorize",
          "categories:write",
        ])
      ) {
        return {
          ok: false,
          denied: true,
          payload: {
            error:
              "applyToSimilar requires both transactions:categorize and categories:write scopes",
          },
        };
      }

      if (args.dryRun) {
        const outcome = await withUser(ctx.auth.userId, (tx) =>
          setUserTransactionCategory(tx, ctx.auth.userId, {
            id: args.transactionId,
            category: args.category,
            categoryDetailed: args.categoryDetailed,
            applyToSimilar: args.applyToSimilar,
            dryRun: true,
          })
        );
        if (outcome.status !== 200) {
          return { ok: false, payload: { error: outcome.error } };
        }
        return { ok: true, payload: outcome };
      }

      const idempotency = await withUser(ctx.auth.userId, (tx) =>
        withMutationIdempotency(tx, {
          userId: ctx.auth.userId,
          tokenId: ctx.auth.tokenId,
          oauthClientId: ctx.auth.oauthClientId,
          toolName: "set_transaction_category",
          mutationId: args.mutationId,
          canonicalArgs: {
            transactionId: args.transactionId,
            category: args.category,
            categoryDetailed: args.categoryDetailed,
            applyToSimilar: args.applyToSimilar,
          },
          execute: async () => {
            const outcome = await setUserTransactionCategory(tx, ctx.auth.userId, {
              id: args.transactionId,
              category: args.category,
              categoryDetailed: args.categoryDetailed,
              applyToSimilar: args.applyToSimilar,
              dryRun: false,
            });
            if (outcome.status !== 200) {
              return { ok: false, payload: { error: outcome.error } };
            }
            return { ok: true, payload: outcome };
          },
        })
      );

      if (idempotency.status === "conflict") {
        return { ok: false, payload: { error: idempotency.error } };
      }
      if ("error" in idempotency.payload) {
        return { ok: false, payload: idempotency.payload };
      }
      return {
        ok: true,
        payload: { ...idempotency.payload, replayed: idempotency.replayed },
      };
    },
  }),
  defineTool({
    name: "reset_transaction_category",
    title: "Reset Transaction Category",
    description:
      "DESTRUCTIVE: Clear a transaction's manual category override so a merchant memory rule or Plaid's category applies again.",
    requiredScopes: ["transactions:reset_category"],
    isWrite: true,
    annotations: DESTRUCTIVE_WRITE_ANNOTATIONS,
    inputSchema: {
      transactionId: z.number().int().positive(),
      mutationId: MUTATION_ID_SCHEMA,
    },
    handler: async (args, ctx) => {
      const idempotency = await withUser(ctx.auth.userId, (tx) =>
        withMutationIdempotency(tx, {
          userId: ctx.auth.userId,
          tokenId: ctx.auth.tokenId,
          oauthClientId: ctx.auth.oauthClientId,
          toolName: "reset_transaction_category",
          mutationId: args.mutationId,
          canonicalArgs: { transactionId: args.transactionId },
          execute: async () => {
            const updated = await resetUserTransactionCategory(
              tx,
              ctx.auth.userId,
              args.transactionId
            );
            if (!updated) {
              return { ok: false, payload: { error: "Transaction not found" } };
            }
            return {
              ok: true,
              payload: { reset: true, transactionId: args.transactionId },
            };
          },
        })
      );

      if (idempotency.status === "conflict") {
        return { ok: false, payload: { error: idempotency.error } };
      }
      if ("error" in idempotency.payload) {
        return { ok: false, payload: idempotency.payload };
      }
      return {
        ok: true,
        payload: { ...idempotency.payload, replayed: idempotency.replayed },
      };
    },
  }),

  // ─── Categories & memories ──────────────────────────────────────────────────
  defineTool({
    name: "list_categories",
    title: "List Categories",
    description:
      "List available category pairs from personal transactions, memories, and fixed OtterMint categories.",
    requiredScopes: ["categories:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {},
    handler: async (_args, ctx) => {
      const payload = await withUser(ctx.auth.userId, (tx) =>
        listUserCategories(tx, ctx.auth.userId)
      );
      return { ok: true, payload };
    },
  }),
  defineTool({
    name: "list_category_memories",
    title: "List Category Memories",
    description:
      "List remembered merchant category rules and how many transactions each rule currently matches.",
    requiredScopes: ["categories:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {},
    handler: async (_args, ctx) => {
      const payload = await withUser(ctx.auth.userId, (tx) =>
        listUserCategoryMemories(tx, ctx.auth.userId)
      );
      return { ok: true, payload };
    },
  }),
  defineTool({
    name: "list_uncategorized",
    title: "List Uncategorized Queue",
    description:
      "List posted transactions without a category, grouped by merchant memory key, largest first.",
    requiredScopes: ["categories:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {},
    handler: async (_args, ctx) => {
      const payload = await withUser(ctx.auth.userId, (tx) =>
        listUserUncategorized(tx, ctx.auth.userId)
      );
      return { ok: true, payload };
    },
  }),
  defineTool({
    name: "remember_category",
    title: "Remember Category Rule",
    description:
      "DESTRUCTIVE (broad category change): Create or update a remembered merchant category rule from a transactionId or matchKey. Pass dryRun=true first to preview how many transactions are affected.",
    requiredScopes: ["categories:write"],
    isWrite: true,
    annotations: DESTRUCTIVE_WRITE_ANNOTATIONS,
    inputSchema: {
      transactionId: z.number().int().positive().optional(),
      matchKey: z.string().min(1).max(200).optional(),
      category: CATEGORY_KEY_SCHEMA,
      categoryDetailed: CATEGORY_KEY_SCHEMA,
      dryRun: z.boolean().optional().default(false),
      mutationId: MUTATION_ID_SCHEMA,
    },
    handler: async (args, ctx) => {
      if (args.dryRun) {
        const result = await withUser(ctx.auth.userId, (tx) =>
          rememberUserCategory(tx, ctx.auth.userId, { ...args, dryRun: true })
        );
        if (!result.ok) {
          return { ok: false, payload: { error: result.error } };
        }
        return { ok: true, payload: result };
      }

      const idempotency = await withUser(ctx.auth.userId, (tx) =>
        withMutationIdempotency(tx, {
          userId: ctx.auth.userId,
          tokenId: ctx.auth.tokenId,
          oauthClientId: ctx.auth.oauthClientId,
          toolName: "remember_category",
          mutationId: args.mutationId,
          canonicalArgs: {
            transactionId: args.transactionId ?? null,
            matchKey: args.matchKey ?? null,
            category: args.category,
            categoryDetailed: args.categoryDetailed,
          },
          execute: async () => {
            const result = await rememberUserCategory(tx, ctx.auth.userId, {
              ...args,
              dryRun: false,
            });
            if (!result.ok) {
              return { ok: false, payload: { error: result.error } };
            }
            return { ok: true, payload: result };
          },
        })
      );

      if (idempotency.status === "conflict") {
        return { ok: false, payload: { error: idempotency.error } };
      }
      if ("error" in idempotency.payload) {
        return { ok: false, payload: idempotency.payload };
      }
      return {
        ok: true,
        payload: { ...idempotency.payload, replayed: idempotency.replayed },
      };
    },
  }),
  defineTool({
    name: "forget_category",
    title: "Forget Category Rule",
    description:
      "DESTRUCTIVE: Delete a remembered merchant category rule by ID so matching transactions revert to overrides, shorter memories, or Plaid categories.",
    requiredScopes: ["categories:delete"],
    isWrite: true,
    annotations: DESTRUCTIVE_WRITE_ANNOTATIONS,
    inputSchema: {
      id: z.number().int().positive(),
      mutationId: MUTATION_ID_SCHEMA,
    },
    handler: async (args, ctx) => {
      const idempotency = await withUser(ctx.auth.userId, (tx) =>
        withMutationIdempotency(tx, {
          userId: ctx.auth.userId,
          tokenId: ctx.auth.tokenId,
          oauthClientId: ctx.auth.oauthClientId,
          toolName: "forget_category",
          mutationId: args.mutationId,
          canonicalArgs: { id: args.id },
          execute: async () => {
            const deleted = await forgetUserCategory(
              tx,
              ctx.auth.userId,
              args.id
            );
            if (!deleted) {
              return { ok: false, payload: { error: "Memory not found" } };
            }
            return { ok: true, payload: { deleted: true, id: args.id } };
          },
        })
      );

      if (idempotency.status === "conflict") {
        return { ok: false, payload: { error: idempotency.error } };
      }
      if ("error" in idempotency.payload) {
        return { ok: false, payload: idempotency.payload };
      }
      return {
        ok: true,
        payload: { ...idempotency.payload, replayed: idempotency.replayed },
      };
    },
  }),

  // ─── Cash flow & trends ─────────────────────────────────────────────────────
  defineTool({
    name: "get_cashflow",
    title: "Get Cash Flow Summary",
    description:
      "Get monthly income, spending, savings, net cash flow, and category totals (individual line items are stripped; use list_cashflow_items for details).",
    requiredScopes: ["cashflow:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      months: z.number().int().min(1).max(60).optional().default(6),
      timeZone: TIME_ZONE_SCHEMA,
    },
    handler: async (args, ctx) => {
      const data = await withUser(ctx.auth.userId, (tx) =>
        getUserCashflow(tx, ctx.auth.userId, args.months, {
          timeZone: args.timeZone,
        })
      );
      return {
        ok: true,
        payload: { asOf: data.asOf, months: stripCashflowLineItems(data.months) },
      };
    },
  }),
  defineTool({
    name: "list_cashflow_items",
    title: "List Cash Flow Items",
    description:
      "List individual income, spending, or savings line items behind cash-flow totals (requires both cashflow_details:read and transactions:read).",
    requiredScopes: ["cashflow_details:read", "transactions:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      from: MONTH_SCHEMA,
      to: MONTH_SCHEMA,
      flow: z.enum(["income", "spending", "savings"]),
      categoryKeys: z.array(CATEGORY_KEY_SCHEMA).max(100).optional(),
      excludeCategoryKeys: z.array(CATEGORY_KEY_SCHEMA).max(100).optional(),
      sort: z.enum(["date", "amount"]).optional().default("date"),
      limit: z.number().int().min(1).max(500).optional().default(200),
    },
    handler: async (args, ctx) => {
      if (args.from > args.to) {
        return { ok: false, payload: { error: "from must not be after to" } };
      }
      if (args.categoryKeys?.length && args.excludeCategoryKeys?.length) {
        return {
          ok: false,
          payload: { error: "Use categoryKeys or excludeCategoryKeys, not both" },
        };
      }
      const payload = await withUser(ctx.auth.userId, (tx) =>
        listUserCashflowItems(tx, ctx.auth.userId, args)
      );
      return { ok: true, payload: { ...payload } };
    },
  }),
  defineTool({
    name: "get_trends",
    title: "Get Spending & Cash Flow Trends",
    description:
      "Get period cash-flow totals, prior-period deltas, ranked spending categories, and monthly aggregates (no individual line items).",
    requiredScopes: ["cashflow:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      preset: z
        .enum(["MTD", "3M", "6M", "YTD", "1Y", "ALL"])
        .optional()
        .default("6M"),
      month: MONTH_SCHEMA.optional(),
      year: z.number().int().min(2000).max(2100).optional(),
      from: MONTH_SCHEMA.optional(),
      to: MONTH_SCHEMA.optional(),
      topCategories: z.number().int().min(1).max(25).optional().default(8),
      timeZone: TIME_ZONE_SCHEMA,
    },
    handler: async (args, ctx) => {
      if ((args.from && !args.to) || (!args.from && args.to)) {
        return {
          ok: false,
          payload: { error: "Provide both from and to for a custom range" },
        };
      }
      if (args.from && args.to && args.from > args.to) {
        return { ok: false, payload: { error: "from must not be after to" } };
      }

      let period: Period;
      if (args.month) period = { kind: "month", month: args.month };
      else if (args.year) period = { kind: "year", year: args.year };
      else if (args.from && args.to) {
        period = { kind: "range", from: args.from, to: args.to };
      } else {
        period = { kind: "preset", id: args.preset };
      }

      const payload = await withUser(ctx.auth.userId, (tx) =>
        getAgentTrends(tx, ctx.auth.userId, period, args.topCategories, {
          timeZone: args.timeZone,
        })
      );
      return { ok: true, payload };
    },
  }),

  // ─── Recurring charges ──────────────────────────────────────────────────────
  defineTool({
    name: "list_recurring_charges",
    title: "List Recurring Charges",
    description:
      "List detected recurring charges with merchant, cadence, amount, upcoming expected date, price changes, and monthly/yearly totals.",
    requiredScopes: ["recurring:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {},
    handler: async (_args, ctx) => {
      const payload = await withUser(ctx.auth.userId, (tx) =>
        getUserRecurringCharges(tx, ctx.auth.userId)
      );
      return { ok: true, payload: { ...payload } };
    },
  }),

  // ─── Investments ────────────────────────────────────────────────────────────
  defineTool({
    name: "get_portfolio",
    title: "Get Investment Portfolio",
    description:
      "Get portfolio value, performance series, asset allocation, per-account net gains, contributions, withdrawals, and investment income (no masks or raw Plaid IDs).",
    requiredScopes: ["investments:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      days: z.number().int().min(1).max(3650).optional().default(90),
      end: DATE_SCHEMA.optional(),
    },
    handler: async (args, ctx) => {
      const todayUtc = new Date().toISOString().slice(0, 10);
      if (args.end && args.end > todayUtc) {
        return {
          ok: false,
          payload: { error: "end must not be in the future" },
        };
      }
      const payload = await withUser(ctx.auth.userId, (tx) =>
        getAgentPortfolio(tx, ctx.auth.userId, args)
      );
      return { ok: true, payload };
    },
  }),
  defineTool({
    name: "list_holdings",
    title: "List Investment Holdings",
    description:
      "List current holdings, quantities, prices, values, and cost bases using app-owned holding and account IDs.",
    requiredScopes: ["investments:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      accountId: z.number().int().positive().optional(),
      ticker: z.string().max(20).optional(),
    },
    handler: async (args, ctx) => {
      const payload = await withUser(ctx.auth.userId, (tx) =>
        listAgentHoldings(tx, ctx.auth.userId, args)
      );
      return { ok: true, payload };
    },
  }),
  defineTool({
    name: "get_holding_history",
    title: "Get Holding History",
    description: "Get historical daily snapshots for holdings filtered by holdingId, ticker, or accountId.",
    requiredScopes: ["investments:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      holdingId: z.number().int().positive().optional(),
      ticker: z.string().max(20).optional(),
      accountId: z.number().int().positive().optional(),
      days: z.number().int().min(1).max(3650).optional().default(90),
    },
    handler: async (args, ctx) => {
      const payload = await withUser(ctx.auth.userId, (tx) =>
        getAgentHoldingHistory(tx, ctx.auth.userId, args)
      );
      return { ok: true, payload };
    },
  }),
  defineTool({
    name: "get_investment_activity",
    title: "Get Investment Activity",
    description:
      "List brokerage activity (buys, sells, dividends, interest, deposits, withdrawals) using app-owned IDs.",
    requiredScopes: ["investments:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      accountId: z.number().int().positive().optional(),
      from: DATE_SCHEMA.optional(),
      to: DATE_SCHEMA.optional(),
      kind: z
        .enum([
          "buy",
          "sell",
          "dividend",
          "interest",
          "deposit",
          "withdrawal",
          "reinvestment",
          "split",
          "other",
        ])
        .optional(),
      limit: z.number().int().min(1).max(200).optional().default(100),
    },
    handler: async (args, ctx) => {
      if (args.from && args.to && args.from > args.to) {
        return { ok: false, payload: { error: "from must not be after to" } };
      }
      const payload = await withUser(ctx.auth.userId, (tx) =>
        getAgentInvestmentActivity(tx, ctx.auth.userId, args)
      );
      return { ok: true, payload };
    },
  }),

  // ─── FIRE plan ──────────────────────────────────────────────────────────────
  defineTool({
    name: "get_fire_plan",
    title: "Get Saved FIRE Plan",
    description:
      "Get saved FIRE assumptions, typed accounts, and scope-filtered app account selections (no live balances or raw Plaid IDs). Use project_fire for live projections.",
    requiredScopes: ["fire:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {},
    handler: async (_args, ctx) => {
      const payload = await withUser(ctx.auth.userId, (tx) =>
        getAgentFirePlan(tx, ctx.auth.userId, {
          canReadLinkedAccounts: hasAllScopes(ctx.auth.scopes, ["accounts:read"]),
          canReadManualAccounts: hasAllScopes(ctx.auth.scopes, [
            "manual_accounts:read",
          ]),
        })
      );
      return { ok: true, payload };
    },
  }),
  defineTool({
    name: "project_fire",
    title: "Run FIRE Projection",
    description:
      "Project earliest retirement and simulate the FIRE timeline using live linked accounts, manual accounts, and cash flow (requires fire:read, accounts:read, manual_accounts:read, and cashflow:read).",
    requiredScopes: [
      "fire:read",
      "accounts:read",
      "manual_accounts:read",
      "cashflow:read",
    ],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      retireInMonths: z.number().int().min(0).max(840).optional(),
      assumptionsOverride: FIRE_ASSUMPTIONS_PARTIAL_SCHEMA.optional(),
    },
    handler: async (args, ctx) => {
      const result = await withUser(ctx.auth.userId, (tx) =>
        projectAgentFire(tx, ctx.auth.userId, args)
      );
      if (!result.ok) {
        return { ok: false, payload: { error: result.error } };
      }
      return { ok: true, payload: result };
    },
  }),
  defineTool({
    name: "save_fire_plan",
    title: "Save FIRE Plan",
    description:
      "Save validated partial or full FIRE plan updates while preserving hidden saved account selections. Provide expectedSavedAt from get_fire_plan for stale-update protection.",
    requiredScopes: ["fire:write"],
    isWrite: true,
    annotations: ROUTINE_WRITE_ANNOTATIONS,
    inputSchema: {
      expectedSavedAt: z.string().nullable(),
      assumptions: FIRE_ASSUMPTIONS_PARTIAL_SCHEMA.optional(),
      typedAccounts: z
        .array(
          z.object({
            id: z.string().regex(/^[a-z0-9-]{1,40}$/),
            name: z.string().min(1).max(200),
            owner: z.enum(["you", "partner"]),
            kind: FIRE_KIND_SCHEMA,
            balance: z.number().finite().min(0).max(100_000_000),
            contributionYearly: z.number().finite().min(0).max(100_000_000),
          })
        )
        .max(30)
        .optional(),
      appAccounts: z
        .record(
          z.string(),
          z.object({
            kind: FIRE_ACCOUNT_KIND_SCHEMA.optional(),
            owner: z.enum(["you", "partner"]).optional(),
            contributionYearly: z
              .number()
              .finite()
              .min(0)
              .max(100_000_000)
              .optional(),
          })
        )
        .optional(),
      mutationId: MUTATION_ID_SCHEMA,
    },
    handler: async (args, ctx) => {
      const canReadLinkedAccounts = hasAllScopes(ctx.auth.scopes, [
        "accounts:read",
      ]);
      const canReadManualAccounts = hasAllScopes(ctx.auth.scopes, [
        "manual_accounts:read",
      ]);

      const idempotency = await withUser(ctx.auth.userId, (tx) =>
        withMutationIdempotency(tx, {
          userId: ctx.auth.userId,
          tokenId: ctx.auth.tokenId,
          oauthClientId: ctx.auth.oauthClientId,
          toolName: "save_fire_plan",
          mutationId: args.mutationId,
          canonicalArgs: {
            expectedSavedAt: args.expectedSavedAt,
            assumptions: args.assumptions,
            typedAccounts: args.typedAccounts,
            appAccounts: args.appAccounts,
          },
          execute: async () => {
            const result = await saveAgentFirePlan(
              tx,
              ctx.auth.userId,
              {
                expectedSavedAt: args.expectedSavedAt,
                assumptions: args.assumptions,
                typedAccounts: args.typedAccounts,
                appAccounts: args.appAccounts,
              },
              { canReadLinkedAccounts, canReadManualAccounts }
            );
            if (!result.ok) {
              return {
                ok: false,
                payload: {
                  error: result.error,
                  ...(result.conflict
                    ? { conflict: true, currentSavedAt: result.currentSavedAt }
                    : {}),
                },
              };
            }
            return {
              ok: true,
              payload: {
                savedAt: result.savedAt,
                assumptions: result.plan.assumptions,
                typedAccounts: result.plan.typedAccounts,
                hiddenAppAccountSelectionsPreserved:
                  result.hiddenAppAccountSelectionsPreserved,
              },
            };
          },
        })
      );

      if (idempotency.status === "conflict") {
        return { ok: false, payload: { error: idempotency.error } };
      }
      if ("error" in idempotency.payload) {
        return { ok: false, payload: idempotency.payload };
      }
      return {
        ok: true,
        payload: { ...idempotency.payload, replayed: idempotency.replayed },
      };
    },
  }),

  // ─── Plaid refresh ──────────────────────────────────────────────────────────
  defineTool({
    name: "refresh_accounts",
    title: "Refresh Linked Accounts",
    description:
      "Trigger a Plaid refresh for stale linked institutions (older than 2 hours). Shares the owner's 6 refreshes/hour budget with the web app and returns sanitized error codes only.",
    requiredScopes: ["plaid:refresh"],
    isWrite: true,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {},
    handler: async (_args, ctx) => {
      const rateResult = await checkRateLimit("accountsRefresh", ctx.auth.userId);
      if (!rateResult.success) {
        return {
          ok: false,
          payload: {
            error: "Refresh rate limit reached (6 refreshes/hour per owner).",
            retryAfterSec: Math.max(
              1,
              Math.ceil((rateResult.reset - Date.now()) / 1000)
            ),
          },
        };
      }
      const payload = await refreshUserAccounts(ctx.auth.userId);
      return { ok: true, payload: { ...payload } };
    },
  }),

  // ─── Household ──────────────────────────────────────────────────────────────
  defineTool({
    name: "get_household",
    title: "Get Household Summary",
    description:
      "Get household group summary and member display names/roles (no emails). Active group membership is rechecked on every call.",
    requiredScopes: ["household:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {},
    handler: async (_args, ctx) => {
      const payload = await withUser(ctx.auth.userId, (tx) =>
        getAgentHouseholdSummary(tx, ctx.auth.userId)
      );
      return { ok: true, payload };
    },
  }),
  defineTool({
    name: "list_household_accounts",
    title: "List Household Accounts",
    description:
      "List household linked and manual accounts with member display names (no emails, masks, raw Plaid IDs, or error messages). Active membership is rechecked on every call.",
    requiredScopes: ["household:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {},
    handler: async (_args, ctx) => {
      const payload = await withUser(ctx.auth.userId, (tx) =>
        listAgentHouseholdAccounts(tx, ctx.auth.userId)
      );
      return { ok: true, payload };
    },
  }),
  defineTool({
    name: "get_household_net_worth",
    title: "Get Household Net Worth",
    description:
      "Get household combined net worth totals and history (internal fingerprints and reconstruction notes omitted). Active membership is rechecked on every call.",
    requiredScopes: ["household:read"],
    isWrite: false,
    annotations: READ_ANNOTATIONS,
    inputSchema: {
      days: z.number().int().min(1).max(3650).optional().default(90),
    },
    handler: async (args, ctx) => {
      const payload = await withUser(ctx.auth.userId, (tx) =>
        getAgentHouseholdNetWorth(tx, ctx.auth.userId, args.days)
      );
      return { ok: true, payload };
    },
  }),
];

export const MCP_TOOL_MAP = new Map<string, McpToolDefinition>(
  MCP_TOOL_REGISTRY.map((tool) => [tool.name, tool])
);

export function isToolAuthorized(
  tool: McpToolDefinition,
  auth: AuthenticatedAgent,
  options: { writesEnabled: boolean; args?: Record<string, unknown> }
): { allowed: true } | { allowed: false; reason: string } {
  if (tool.isWrite && !options.writesEnabled) {
    return {
      allowed: false,
      reason: "MCP write tools are currently disabled by server configuration",
    };
  }
  if (!hasAllScopes(auth.scopes, tool.requiredScopes)) {
    return {
      allowed: false,
      reason: `Missing required scope(s): ${tool.requiredScopes.join(", ")}`,
    };
  }
  if (
    tool.name === "set_transaction_category" &&
    options.args?.applyToSimilar === true &&
    !hasAllScopes(auth.scopes, ["transactions:categorize", "categories:write"])
  ) {
    return {
      allowed: false,
      reason:
        "applyToSimilar requires both transactions:categorize and categories:write scopes",
    };
  }
  return { allowed: true };
}

export function getVisibleTools(
  auth: AuthenticatedAgent,
  options: { writesEnabled: boolean }
): McpToolDefinition[] {
  return MCP_TOOL_REGISTRY.filter(
    (tool) => isToolAuthorized(tool, auth, options).allowed
  );
}
