import { agentTokenEvents } from "@/lib/db/schema";
import { withUser } from "@/lib/db/with-user";
import { logServerError } from "@/lib/logging";

export type AgentTokenEventOutcome =
  | "allowed"
  | "denied"
  | "error"
  | "rate_limited";

/**
 * Records metadata-only audit events for MCP invocations.
 * Never pass credentials, tool arguments, or financial payloads here.
 */
export async function recordAgentTokenEvent(
  userId: string,
  event: {
    tokenId: string | null;
    oauthClientId?: string;
    toolName: string;
    outcome: AgentTokenEventOutcome;
    requestId: string;
  }
): Promise<void> {
  try {
    await withUser(userId, (tx) =>
      tx.insert(agentTokenEvents).values({
        userId,
        tokenId: event.tokenId ?? null,
        oauthClientId: event.oauthClientId ?? null,
        toolName: event.toolName.slice(0, 120),
        outcome: event.outcome,
        requestId: event.requestId.slice(0, 120),
      })
    );
  } catch (error) {
    // Logging failure should not turn an otherwise valid response into a 500.
    logServerError("Failed to record agent token event", error);
  }
}
