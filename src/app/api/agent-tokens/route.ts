import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import {
  authErrorStatus,
  getAuthenticatedDeviceSession,
  getUserId,
  isAuthError,
} from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import {
  agentTokenEvents,
  agentTokens,
  groupMembers,
  users,
} from "@/lib/db/schema";
import { isMcpEnabled, isMcpWritesEnabled } from "@/lib/mcp/config";
import { isOtterIdEnabled } from "@/lib/auth/otter-id";
import {
  expandPresetScopes,
  inferPresetFromScopes,
  isAgentPreset,
  validateCustomScopes,
  type AgentScope,
} from "@/lib/mcp/scopes";
import {
  DEFAULT_EXPIRY_DAYS,
  generateAgentToken,
  isAllowedExpiryDays,
  verifyOwnerReauth,
} from "@/lib/mcp/tokens";
import { enforceRateLimit } from "@/lib/rate-limit";
import { FIELD_LIMITS, validateBoundedString } from "@/lib/validate-request";
import { logServerError } from "@/lib/logging";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
  Pragma: "no-cache",
};

function serializeToken(row: typeof agentTokens.$inferSelect) {
  return {
    id: row.id,
    label: row.label,
    tokenPrefix: row.tokenPrefix,
    scopes: row.scopes,
    preset: inferPresetFromScopes(row.scopes),
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

export async function GET() {
  try {
    const userId = await getUserId();

    const data = await withUser(userId, async (tx) => {
      const [tokenRows, eventRows, userRows, membershipRows] = await Promise.all([
        tx
          .select()
          .from(agentTokens)
          .where(eq(agentTokens.userId, userId))
          .orderBy(desc(agentTokens.createdAt)),
        tx
          .select({
            id: agentTokenEvents.id,
            tokenId: agentTokenEvents.tokenId,
            oauthClientId: agentTokenEvents.oauthClientId,
            toolName: agentTokenEvents.toolName,
            outcome: agentTokenEvents.outcome,
            requestId: agentTokenEvents.requestId,
            createdAt: agentTokenEvents.createdAt,
          })
          .from(agentTokenEvents)
          .where(eq(agentTokenEvents.userId, userId))
          .orderBy(desc(agentTokenEvents.createdAt))
          .limit(50),
        tx
          .select({
            mfaEnabled: users.mfaEnabled,
            passwordHash: users.passwordHash,
            otterIdSub: users.otterIdSub,
          })
          .from(users)
          .where(eq(users.id, userId))
          .limit(1),
        tx
          .select({ groupId: groupMembers.groupId })
          .from(groupMembers)
          .where(eq(groupMembers.userId, userId))
          .limit(1),
      ]);

      return {
        tokens: tokenRows.map(serializeToken),
        events: eventRows.map((event) => ({
          id: event.id,
          tokenId: event.tokenId,
          oauthClientId: event.oauthClientId ?? null,
          toolName: event.toolName,
          outcome: event.outcome,
          requestId: event.requestId,
          createdAt: event.createdAt.toISOString(),
        })),
        mfaEnabled: Boolean(userRows[0]?.mfaEnabled),
        hasPassword:
          userRows[0]?.passwordHash !== undefined
            ? Boolean(userRows[0].passwordHash)
            : true,
        otterIdLinked: Boolean(userRows[0]?.otterIdSub),
        inHousehold: membershipRows.length > 0,
      };
    });

    return NextResponse.json(
      {
        ...data,
        mcpEnabled: isMcpEnabled(),
        mcpWritesEnabled: isMcpWritesEnabled(),
        otterIdEnabled: isOtterIdEnabled(),
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json(
        { error: error.message },
        { status: authErrorStatus(error), headers: NO_STORE_HEADERS }
      );
    }
    logServerError("Failed to fetch agent tokens", error);
    return NextResponse.json(
      { error: "Failed to fetch agent tokens" },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const deviceSession = await getAuthenticatedDeviceSession();
    const userId = deviceSession.userId;

    const limited = await enforceRateLimit("agentTokenCreate", userId);
    if (limited) return limited;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Body must be JSON" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json(
        { error: "Invalid request body" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const input = body as Record<string, unknown>;
    const labelResult = validateBoundedString(
      input.label,
      "label",
      FIELD_LIMITS.LABEL
    );
    if (!labelResult.success) {
      return NextResponse.json(
        { error: labelResult.error },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const expiryDays =
      input.expiresInDays === undefined
        ? DEFAULT_EXPIRY_DAYS
        : input.expiresInDays;
    if (!isAllowedExpiryDays(expiryDays)) {
      return NextResponse.json(
        { error: "expiresInDays must be 7, 30, or 90" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    let scopes: AgentScope[];
    if (isAgentPreset(input.preset)) {
      scopes = expandPresetScopes(input.preset);
    } else if (input.preset === "custom" || input.preset === undefined) {
      const scopeCheck = validateCustomScopes(input.scopes);
      if (!scopeCheck.success) {
        return NextResponse.json(
          { error: scopeCheck.error },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      scopes = scopeCheck.scopes;
    } else {
      return NextResponse.json(
        { error: "preset must be read_only, write, full_access, or custom" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const outcome = await withUser(userId, async (tx) => {
      if (input.confirmNativeSession !== true) {
        const reauth = await verifyOwnerReauth(tx, userId, {
          password: input.password,
          code: input.code,
          sessionId: deviceSession.sessionId,
          useOtterIdReauth: input.useOtterIdReauth === true,
        });
        if (!reauth.ok) {
          return {
            ok: false as const,
            status: reauth.status,
            error: reauth.error,
          };
        }
      }

      const generated = generateAgentToken();
      const createdAt = new Date();
      const expiresAt = new Date(
        createdAt.getTime() + expiryDays * 24 * 60 * 60 * 1000
      );

      const [row] = await tx
        .insert(agentTokens)
        .values({
          userId,
          label: (input.label as string).trim(),
          tokenHash: generated.tokenHash,
          tokenPrefix: generated.tokenPrefix,
          scopes,
          createdAt,
          expiresAt,
        })
        .returning();

      return {
        ok: true as const,
        token: generated.raw,
        record: serializeToken(row),
      };
    });

    if (!outcome.ok) {
      return NextResponse.json(
        { error: outcome.error },
        { status: outcome.status, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      { token: outcome.token, record: outcome.record },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json(
        { error: error.message },
        { status: authErrorStatus(error), headers: NO_STORE_HEADERS }
      );
    }
    logServerError("Failed to create agent token", error);
    return NextResponse.json(
      { error: "Failed to create agent token" },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
