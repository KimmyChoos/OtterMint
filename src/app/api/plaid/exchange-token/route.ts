import { NextRequest, NextResponse } from "next/server";
import { authErrorStatus, getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { logServerError } from "@/lib/logging";
import { FIELD_LIMITS, validateBoundedString } from "@/lib/validate-request";
import { exchangeAndPersistPlaidPublicToken } from "@/lib/services/plaid-exchange";

export async function POST(request: NextRequest) {
  try {
    const userId = await getUserId();
    const { public_token, institution } = await request.json();

    if (typeof public_token !== "string" || public_token.trim().length === 0) {
      return NextResponse.json(
        { error: "public_token is required" },
        { status: 400 }
      );
    }

    if (typeof institution !== "object" || institution === null) {
      return NextResponse.json(
        { error: "institution is required" },
        { status: 400 }
      );
    }

    const idResult = validateBoundedString(
      institution.institution_id,
      "institution_id",
      FIELD_LIMITS.INSTITUTION_ID
    );
    if (!idResult.success) {
      return NextResponse.json({ error: idResult.error }, { status: 400 });
    }

    const nameResult = validateBoundedString(
      institution.name,
      "institution name",
      FIELD_LIMITS.INSTITUTION_NAME
    );
    if (!nameResult.success) {
      return NextResponse.json({ error: nameResult.error }, { status: 400 });
    }

    const result = await exchangeAndPersistPlaidPublicToken(
      userId,
      public_token,
      {
        institution_id: institution.institution_id,
        name: institution.name,
      }
    );

    return NextResponse.json({
      success: true,
      itemId: result.itemId,
      alreadyLinked: result.alreadyLinked,
    });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json(
        { error: error.message },
        { status: authErrorStatus(error) }
      );
    }
    logServerError("Failed to exchange token", error);
    return NextResponse.json(
      { error: "Failed to exchange token" },
      { status: 500 }
    );
  }
}
