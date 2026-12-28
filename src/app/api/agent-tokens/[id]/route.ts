import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import { agentTokens } from "@/lib/db/schema";
import { isValidUuid } from "@/lib/mcp/tokens";
import { logServerError } from "@/lib/logging";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
  Pragma: "no-cache",
};

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const userId = await getUserId();
    const { id } = await params;

    if (!isValidUuid(id)) {
      return NextResponse.json(
        { error: "Token not found" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const updated = await withUser(userId, (tx) =>
      tx
        .update(agentTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(agentTokens.id, id), eq(agentTokens.userId, userId)))
        .returning({ id: agentTokens.id, revokedAt: agentTokens.revokedAt })
    );

    if (updated.length === 0) {
      return NextResponse.json(
        { error: "Token not found" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        success: true,
        id: updated[0].id,
        revokedAt: updated[0].revokedAt?.toISOString() ?? null,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
    logServerError("Failed to revoke agent token", error);
    return NextResponse.json(
      { error: "Failed to revoke agent token" },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
