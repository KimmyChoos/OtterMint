import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { users, plaidItems } from "@/lib/db/schema";
import {
  authErrorStatus,
  getAuthenticatedDeviceSession,
  isAuthError,
} from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import { plaidClient } from "@/lib/plaid";
import { decrypt } from "@/lib/crypto";
import { logAuthEvent, logServerError } from "@/lib/logging";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" };

export async function DELETE(request: NextRequest) {
  try {
    const session = await getAuthenticatedDeviceSession();
    const userId = session.userId;
    const body = (await request.json().catch(() => ({}))) as {
      confirmDelete?: unknown;
    };

    if (body?.confirmDelete !== true) {
      return NextResponse.json(
        { error: "Explicit confirmation is required to delete your account" },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const [user] = await withUser(userId, (tx) =>
      tx.select({ id: users.id }).from(users).where(eq(users.id, userId))
    );

    if (!user) {
      return NextResponse.json(
        { error: "User not found" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    // Revoke Plaid access tokens before deleting, then delete the user — all
    // under the user's RLS scope. Cascade handles device_sessions, sessions,
    // plaidItems -> accounts -> transactions/holdings, manualAccounts,
    // shareLinks, snapshots, groupMembers, firePlans, and agent tokens.
    await withUser(userId, async (tx) => {
      const items = await tx
        .select()
        .from(plaidItems)
        .where(eq(plaidItems.userId, userId));

      for (const item of items) {
        try {
          const accessToken = decrypt(item.accessTokenEncrypted);
          await plaidClient.itemRemove({ access_token: accessToken });
        } catch (err) {
          logServerError(
            `Failed to revoke Plaid token for ${item.institutionName}`,
            err
          );
        }
      }

      await tx.delete(users).where(eq(users.id, userId));
    });

    logAuthEvent({
      event: "auth.delete_account",
      outcome: "ok",
      httpStatus: 200,
    });

    return NextResponse.json({ success: true }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json(
        { error: error.message },
        { status: authErrorStatus(error), headers: NO_STORE_HEADERS }
      );
    }
    logServerError("Account deletion error", error);
    return NextResponse.json(
      { error: "Failed to delete account" },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
