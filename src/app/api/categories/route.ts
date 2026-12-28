import { NextResponse } from "next/server";
import { logServerError } from "@/lib/logging";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import {
  listUserCategories,
  type CategoriesResponse,
} from "@/lib/services/transactions";

export type { CategoriesResponse };

export async function GET() {
  try {
    const userId = await getUserId();
    const result = await withUser(userId, (tx) =>
      listUserCategories(tx, userId)
    );
    return NextResponse.json(result);
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to list categories", error);
    return NextResponse.json(
      { error: "Failed to list categories" },
      { status: 500 }
    );
  }
}
