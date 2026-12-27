import { NextResponse } from "next/server";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { enforceRateLimit } from "@/lib/rate-limit";
import { refreshUserAccounts } from "@/lib/services/refresh";

export async function POST() {
  let userId: string;
  try {
    userId = await getUserId();
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    throw error;
  }

  const limited = await enforceRateLimit("accountsRefresh", userId);
  if (limited) return limited;

  const result = await refreshUserAccounts(userId);
  return NextResponse.json({
    success: result.success,
    refreshedCount: result.refreshedCount,
    errors: result.errors,
  });
}
