import { NextResponse } from "next/server";
import { logServerError } from "@/lib/logging";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import {
  listUserCategoryMemories,
  type CategoryMemoryRow,
} from "@/lib/services/transactions";

export type { CategoryMemoryRow };
export type CategoryMemoriesResponse = { memories: CategoryMemoryRow[] };

export async function GET() {
  try {
    const userId = await getUserId();
    const result: CategoryMemoriesResponse = await withUser(userId, (tx) =>
      listUserCategoryMemories(tx, userId)
    );
    return NextResponse.json(result);
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to list category memories", error);
    return NextResponse.json(
      { error: "Failed to list category memories" },
      { status: 500 }
    );
  }
}
