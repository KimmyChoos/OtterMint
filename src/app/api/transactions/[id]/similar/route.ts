import { NextRequest, NextResponse } from "next/server";
import { logServerError } from "@/lib/logging";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import {
  getSimilarTransactionsForUser,
  type SimilarResponse,
  type SimilarSample,
} from "@/lib/services/transactions";
import { parseSerialId } from "@/lib/validate-request";

export type { SimilarResponse, SimilarSample };

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const userId = await getUserId();
    const id = parseSerialId((await params).id);
    if (id === null) {
      return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
    }

    const result = await withUser(userId, (tx) =>
      getSimilarTransactionsForUser(tx, userId, id)
    );
    if (!result) {
      return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
    }
    return NextResponse.json(result);
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to find similar transactions", error);
    return NextResponse.json(
      { error: "Failed to find similar transactions" },
      { status: 500 }
    );
  }
}
