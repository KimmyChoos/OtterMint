import { NextRequest, NextResponse } from "next/server";
import { logServerError } from "@/lib/logging";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import { getUserInvestments } from "@/lib/services/investments";

export type { InvestmentsResponse } from "@/lib/investments-model";

const DEFAULT_DAYS = 90;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: NextRequest) {
  try {
    const userId = await getUserId();
    const { searchParams } = new URL(request.url);
    const parsed = parseInt(searchParams.get("days") ?? String(DEFAULT_DAYS), 10);

    const now = new Date();
    const today = now.toISOString().split("T")[0];
    const endParam = searchParams.get("end");
    if (
      endParam !== null &&
      (!DATE.test(endParam) ||
        Number.isNaN(Date.parse(`${endParam}T00:00:00Z`)) ||
        endParam > today)
    ) {
      return NextResponse.json(
        { error: "end must be YYYY-MM-DD and not in the future" },
        { status: 400 }
      );
    }

    const result = await withUser(userId, (tx) =>
      getUserInvestments(tx, userId, {
        days: parsed,
        end: endParam ?? undefined,
        now,
      })
    );

    return NextResponse.json(result);
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to compute investment performance", error);
    return NextResponse.json(
      { error: "Failed to compute investment performance" },
      { status: 500 }
    );
  }
}
