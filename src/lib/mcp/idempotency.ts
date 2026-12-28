import crypto from "crypto";
import { and, eq, sql } from "drizzle-orm";
import { agentMutationReceipts } from "@/lib/db/schema";
import type { WithUserTx } from "@/lib/db/with-user";

const MUTATION_ID_REGEX = /^[A-Za-z0-9_.:-]{8,128}$/;

export function isValidMutationId(value: string): boolean {
  return MUTATION_ID_REGEX.test(value);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

export function hashMutationRequest(args: unknown): string {
  return crypto
    .createHash("sha256")
    .update(stableStringify(args), "utf8")
    .digest("hex");
}

export type IdempotencyResult<
  T extends Record<string, unknown> = Record<string, unknown>,
> =
  | { status: "executed"; payload: T; replayed: false }
  | { status: "replayed"; payload: T; replayed: true }
  | { status: "conflict"; error: string };

/**
 * Provides atomic retry-safety for MCP write tools when `mutationId` is passed.
 * Runs lookup, execution, and receipt insertion inside the same user-scoped
 * transaction so failed writes never persist stale receipts.
 */
export async function withMutationIdempotency(
  tx: WithUserTx,
  input: {
    userId: string;
    tokenId: string | null;
    oauthClientId?: string;
    toolName: string;
    mutationId?: string;
    canonicalArgs: unknown;
    execute: () => Promise<{ ok: boolean; payload: Record<string, unknown> }>;
  }
): Promise<IdempotencyResult<Record<string, unknown>>> {
  if (!input.mutationId) {
    const result = await input.execute();
    return { status: "executed", payload: result.payload, replayed: false };
  }

  const requestHash = hashMutationRequest(input.canonicalArgs);
  if (typeof (tx as { execute?: unknown }).execute === "function") {
    const lockKey = `${input.userId}:${input.toolName}:${input.mutationId}`;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`);
  }
  const [existing] = await tx
    .select({
      requestHash: agentMutationReceipts.requestHash,
      responsePayload: agentMutationReceipts.responsePayload,
    })
    .from(agentMutationReceipts)
    .where(
      and(
        eq(agentMutationReceipts.userId, input.userId),
        eq(agentMutationReceipts.toolName, input.toolName),
        eq(agentMutationReceipts.idempotencyKey, input.mutationId)
      )
    )
    .limit(1);

  if (existing) {
    if (existing.requestHash !== requestHash) {
      return {
        status: "conflict",
        error:
          "mutationId was already used for this tool with different arguments.",
      };
    }
    return {
      status: "replayed",
      payload: existing.responsePayload as Record<string, unknown>,
      replayed: true,
    };
  }

  const result = await input.execute();
  if (result.ok) {
    await tx.insert(agentMutationReceipts).values({
      userId: input.userId,
      tokenId: input.tokenId ?? null,
      oauthClientId: input.oauthClientId ?? null,
      toolName: input.toolName,
      idempotencyKey: input.mutationId,
      requestHash,
      responsePayload: result.payload,
    });
  }

  return { status: "executed", payload: result.payload, replayed: false };
}
