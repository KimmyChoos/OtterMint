import { NextRequest, NextResponse } from "next/server";
import { logServerError } from "@/lib/logging";
import { validateManualAccount } from "@/lib/validate-manual-account";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import {
  createUserManualAccount,
  deleteUserManualAccount,
  listUserManualAccounts,
  recomputeGroupsBestEffort,
  updateUserManualAccount,
  type ManualAccountRow,
} from "@/lib/services/manual-accounts";

export type { ManualAccountRow };

export async function GET() {
  try {
    const userId = await getUserId();
    const result = await withUser(userId, (tx) =>
      listUserManualAccounts(tx, userId)
    );
    return NextResponse.json({ manualAccounts: result });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to fetch manual accounts", error);
    return NextResponse.json(
      { error: "Failed to fetch manual accounts" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await getUserId();
    const body = await request.json();
    const validation = validateManualAccount(body);
    if (!validation.success) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    const row = await withUser(userId, (tx) =>
      createUserManualAccount(tx, userId, body)
    );

    await recomputeGroupsBestEffort(userId);

    return NextResponse.json({ manualAccount: row }, { status: 201 });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to create manual account", error);
    return NextResponse.json(
      { error: "Failed to create manual account" },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  try {
    const userId = await getUserId();
    const body = await request.json();
    const { id, ...fields } = body;

    if (!id || typeof id !== "number") {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }

    const validation = validateManualAccount(fields);
    if (!validation.success) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    const row = await withUser(userId, (tx) =>
      updateUserManualAccount(tx, userId, id, fields)
    );

    if (!row) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    await recomputeGroupsBestEffort(userId);

    return NextResponse.json({ manualAccount: row });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to update manual account", error);
    return NextResponse.json(
      { error: "Failed to update manual account" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const userId = await getUserId();
    const { searchParams } = new URL(request.url);
    const id = parseInt(searchParams.get("id") ?? "", 10);

    if (isNaN(id)) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }

    await withUser(userId, (tx) => deleteUserManualAccount(tx, userId, id));

    await recomputeGroupsBestEffort(userId);

    return NextResponse.json({ success: true });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to delete manual account", error);
    return NextResponse.json(
      { error: "Failed to delete manual account" },
      { status: 500 }
    );
  }
}
