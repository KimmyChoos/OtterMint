import { NextRequest, NextResponse } from "next/server";
import { logServerError } from "@/lib/logging";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import type { CashflowMonth } from "@/lib/cashflow";
import { getUserCashflow } from "@/lib/services/cashflow";

export type CashflowResponse = { months: CashflowMonth[] };

export async function GET(request: NextRequest) {
  try {
    const userId = await getUserId();
    const { searchParams } = new URL(request.url);
    const parsed = parseInt(searchParams.get("months") ?? "6", 10);

    const result: CashflowResponse = await withUser(userId, (tx) =>
      getUserCashflow(tx, userId, parsed)
    );
    return NextResponse.json(result);
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to compute cashflow analytics", error);
    return NextResponse.json(
      { error: "Failed to compute cashflow analytics" },
      { status: 500 }
    );
  }
}
