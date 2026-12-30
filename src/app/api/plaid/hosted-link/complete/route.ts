import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { plaidClient } from "@/lib/plaid";
import { plaidItems } from "@/lib/db/schema";
import { authErrorStatus, getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import { logServerError } from "@/lib/logging";
import { validateBoundedInteger } from "@/lib/validate-request";
import { exchangeAndPersistPlaidPublicToken } from "@/lib/services/plaid-exchange";
import { refreshUserAccounts } from "@/lib/services/refresh";

export async function POST(request: NextRequest) {
  try {
    const userId = await getUserId();
    const body = (await request.json().catch(() => null)) as {
      link_token?: unknown;
      mode?: unknown;
      itemId?: unknown;
    } | null;

    const linkToken =
      typeof body?.link_token === "string" ? body.link_token.trim() : "";
    if (!linkToken) {
      return NextResponse.json(
        { error: "link_token is required" },
        { status: 400 }
      );
    }

    const mode = body?.mode === "update" ? "update" : "link";

    if (mode === "update") {
      const idCheck = validateBoundedInteger(
        body?.itemId,
        "itemId",
        1,
        Number.MAX_SAFE_INTEGER
      );
      if (!idCheck.success) {
        return NextResponse.json({ error: idCheck.error }, { status: 400 });
      }
      const itemId = Number(body?.itemId);

      const tokenStatus = await plaidClient.linkTokenGet({
        link_token: linkToken,
      });
      const sessions = tokenStatus.data.link_sessions ?? [];
      const exitedWithError = sessions.some((s) => Boolean(s.exit?.error));
      if (sessions.length === 0 || exitedWithError) {
        return NextResponse.json({
          success: false,
          status: "incomplete",
          mode: "update",
        });
      }

      const [updated] = await withUser(userId, (tx) =>
        tx
          .update(plaidItems)
          .set({ errorCode: null, errorMessage: null, updatedAt: new Date() })
          .where(and(eq(plaidItems.id, itemId), eq(plaidItems.userId, userId)))
          .returning({ id: plaidItems.id })
      );
      if (!updated) {
        return NextResponse.json({ error: "Item not found" }, { status: 404 });
      }

      await refreshUserAccounts(userId);
      return NextResponse.json({
        success: true,
        mode: "update",
        itemId: updated.id,
      });
    }

    const tokenStatus = await plaidClient.linkTokenGet({
      link_token: linkToken,
    });
    const sessions = tokenStatus.data.link_sessions ?? [];

    const itemAddResults = sessions.flatMap(
      (session) => session.results?.item_add_results ?? []
    );

    if (itemAddResults.length === 0) {
      return NextResponse.json({
        success: false,
        status: "incomplete",
        linkedCount: 0,
        itemIds: [],
      });
    }

    const itemIds: number[] = [];
    for (const addResult of itemAddResults) {
      const publicToken = addResult.public_token;
      if (!publicToken) continue;
      const institutionId =
        addResult.institution?.institution_id?.trim() || "unknown";
      const institutionName =
        addResult.institution?.name?.trim() || "Connected Institution";
      const result = await exchangeAndPersistPlaidPublicToken(
        userId,
        publicToken,
        {
          institution_id: institutionId,
          name: institutionName,
        }
      );
      itemIds.push(result.itemId);
    }

    return NextResponse.json({
      success: itemIds.length > 0,
      linkedCount: itemIds.length,
      itemIds,
    });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json(
        { error: error.message },
        { status: authErrorStatus(error) }
      );
    }
    logServerError("Failed to complete hosted Plaid Link", error);
    return NextResponse.json(
      { error: "Failed to complete bank connection" },
      { status: 500 }
    );
  }
}
