import { NextRequest, NextResponse } from "next/server";
import { logServerError } from "@/lib/logging";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import { firePlans } from "@/lib/db/schema";
import { validateFirePlan } from "@/lib/validate-fire-plan";
import { getUserFireData } from "@/lib/services/fire";

export type { FireResponse } from "@/lib/fire-model";

export async function GET() {
  try {
    const userId = await getUserId();
    const result = await withUser(userId, (tx) => getUserFireData(tx, userId));
    return NextResponse.json(result);
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to load the FIRE plan", error);
    return NextResponse.json(
      { error: "Failed to load the FIRE plan" },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  try {
    const userId = await getUserId();
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
    }
    const validation = validateFirePlan(body);
    if (!validation.success) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }
    const plan = validation.plan;
    const updatedAt = new Date();
    await withUser(userId, (tx) =>
      tx
        .insert(firePlans)
        .values({ userId, plan, updatedAt })
        .onConflictDoUpdate({ target: firePlans.userId, set: { plan, updatedAt } })
    );
    return NextResponse.json({ plan, savedAt: updatedAt.toISOString() });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to save the FIRE plan", error);
    return NextResponse.json(
      { error: "Failed to save the FIRE plan" },
      { status: 500 }
    );
  }
}
