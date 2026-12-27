import { NextResponse } from "next/server";
import { logServerError } from "@/lib/logging";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import type { RecurringSummary } from "@/lib/recurring";
import { getUserRecurringCharges } from "@/lib/services/cashflow";

export type RecurringResponse = RecurringSummary;

export async function GET() {
  try {
    const userId = await getUserId();
    const result: RecurringResponse = await withUser(userId, (tx) =>
      getUserRecurringCharges(tx, userId)
    );
    return NextResponse.json(result);
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to detect recurring charges", error);
    return NextResponse.json(
      { error: "Failed to detect recurring charges" },
      { status: 500 }
    );
  }
}
