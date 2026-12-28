import { NextRequest, NextResponse } from "next/server";
import { logServerError } from "@/lib/logging";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import {
  resetUserTransactionCategory,
  setUserTransactionCategory,
} from "@/lib/services/transactions";
import { parseSerialId } from "@/lib/validate-request";

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const userId = await getUserId();
    const id = parseSerialId((await params).id);
    if (id === null) {
      return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
    }
    const { category, categoryDetailed, applyToSimilar } = (body ?? {}) as Record<
      string,
      unknown
    >;
    if (typeof applyToSimilar !== "boolean") {
      return NextResponse.json(
        { error: "applyToSimilar must be true or false" },
        { status: 400 }
      );
    }

    const outcome = await withUser(userId, (tx) =>
      setUserTransactionCategory(tx, userId, {
        id,
        category,
        categoryDetailed,
        applyToSimilar,
      })
    );

    if (outcome.status !== 200) {
      return NextResponse.json({ error: outcome.error }, { status: outcome.status });
    }
    return NextResponse.json({ ok: true, matchKey: outcome.matchKey });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to save transaction category", error);
    return NextResponse.json(
      { error: "Failed to save transaction category" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const userId = await getUserId();
    const id = parseSerialId((await params).id);
    if (id === null) {
      return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
    }

    const found = await withUser(userId, (tx) =>
      resetUserTransactionCategory(tx, userId, id)
    );
    if (!found) {
      return NextResponse.json({ error: "Transaction not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to reset transaction category", error);
    return NextResponse.json(
      { error: "Failed to reset transaction category" },
      { status: 500 }
    );
  }
}
