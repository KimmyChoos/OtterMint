import { NextResponse } from "next/server";
import { logServerError } from "@/lib/logging";
import { authErrorStatus, getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import {
  listUserAccounts,
  type AccountWithInstitution,
  type PlaidItemStatus,
} from "@/lib/services/accounts";

export type { AccountWithInstitution, PlaidItemStatus };

export async function GET() {
  try {
    const userId = await getUserId();

    const { allAccounts, itemStatuses } = await withUser(userId, (tx) =>
      listUserAccounts(tx, userId)
    );

    return NextResponse.json({ accounts: allAccounts, itemStatuses });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json(
        { error: error.message },
        { status: authErrorStatus(error) }
      );
    }
    logServerError("Failed to fetch accounts", error);
    return NextResponse.json(
      { error: "Failed to fetch accounts" },
      { status: 500 }
    );
  }
}
