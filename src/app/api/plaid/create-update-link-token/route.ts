import { NextRequest, NextResponse } from "next/server";
import { plaidClient } from "@/lib/plaid";
import { plaidItems } from "@/lib/db/schema";
import { decrypt } from "@/lib/crypto";
import { eq, and } from "drizzle-orm";
import { CountryCode, type LinkTokenCreateRequest } from "plaid";
import { authErrorStatus, getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import { logServerError } from "@/lib/logging";
import { validateBoundedInteger } from "@/lib/validate-request";

const DEFAULT_COMPLETION_REDIRECT_URI = "ottermint://plaid-complete";

export async function POST(request: NextRequest) {
  try {
    const userId = await getUserId();
    const { itemId, mode, completionRedirectUri } = await request.json();

    const itemIdResult = validateBoundedInteger(
      itemId,
      "itemId",
      1,
      Number.MAX_SAFE_INTEGER
    );
    if (!itemIdResult.success) {
      return NextResponse.json({ error: itemIdResult.error }, { status: 400 });
    }

    const [item] = await withUser(userId, (tx) =>
      tx
        .select()
        .from(plaidItems)
        .where(and(eq(plaidItems.id, itemId), eq(plaidItems.userId, userId)))
    );

    if (!item) {
      return NextResponse.json({ error: "Item not found" }, { status: 404 });
    }

    const accessToken = decrypt(item.accessTokenEncrypted);

    const req: LinkTokenCreateRequest = {
      user: { client_user_id: `user-${userId}` },
      client_name: "OtterMint",
      access_token: accessToken,
      country_codes: [CountryCode.Us],
      language: "en",
    };

    if (mode === "hosted") {
      const target =
        typeof completionRedirectUri === "string" &&
        completionRedirectUri.trim().length > 0
          ? completionRedirectUri.trim()
          : DEFAULT_COMPLETION_REDIRECT_URI;
      if (!target.startsWith("ottermint://")) {
        return NextResponse.json(
          { error: "completionRedirectUri must use the ottermint:// scheme" },
          { status: 400 }
        );
      }
      req.hosted_link = {
        completion_redirect_uri: target,
        is_mobile_app: true,
      };
      // Hosted Link must not inherit a stale web PWA PLAID_REDIRECT_URI (/oauth).
      if (process.env.PLAID_HOSTED_REDIRECT_URI) {
        req.redirect_uri = process.env.PLAID_HOSTED_REDIRECT_URI;
      }
    } else if (process.env.PLAID_REDIRECT_URI) {
      // Only send when configured: an empty redirect_uri breaks sandbox linking.
      req.redirect_uri = process.env.PLAID_REDIRECT_URI;
    }

    if (process.env.PLAID_WEBHOOK_URL)
      req.webhook = process.env.PLAID_WEBHOOK_URL;

    const response = await plaidClient.linkTokenCreate(req);

    return NextResponse.json({
      link_token: response.data.link_token,
      hosted_link_url: response.data.hosted_link_url ?? null,
    });
  } catch (error) {
    if (isAuthError(error)) {
      return NextResponse.json(
        { error: error.message },
        { status: authErrorStatus(error) }
      );
    }
    logServerError("Failed to create update link token", error);
    return NextResponse.json(
      { error: "Failed to create update link token" },
      { status: 500 }
    );
  }
}
