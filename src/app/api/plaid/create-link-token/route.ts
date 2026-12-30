import { NextRequest, NextResponse } from "next/server";
import { logServerError } from "@/lib/logging";
import { plaidClient } from "@/lib/plaid";
import { CountryCode, Products, type LinkTokenCreateRequest } from "plaid";
import { authErrorStatus, getUserId, isAuthError } from "@/lib/auth/get-user-id";

const DEFAULT_COMPLETION_REDIRECT_URI = "ottermint://plaid-complete";

function validateCompletionRedirectUri(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_COMPLETION_REDIRECT_URI;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("ottermint://")) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "ottermint:" ? trimmed : null;
  } catch {
    return null;
  }
}

export async function POST(request?: NextRequest) {
  try {
    const userId = await getUserId();

    const body = (await request?.json().catch(() => null)) as {
      mode?: unknown;
      completionRedirectUri?: unknown;
    } | null;

    const req: LinkTokenCreateRequest = {
      user: { client_user_id: `user-${userId}` },
      client_name: "OtterMint",
      products: [Products.Transactions],
      optional_products: [Products.Investments],
      country_codes: [CountryCode.Us],
      language: "en",
    };

    if (body?.mode === "hosted") {
      const completionRedirectUri = validateCompletionRedirectUri(
        body.completionRedirectUri
      );
      if (!completionRedirectUri) {
        return NextResponse.json(
          { error: "completionRedirectUri must use the ottermint:// scheme" },
          { status: 400 }
        );
      }
      req.hosted_link = {
        completion_redirect_uri: completionRedirectUri,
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
    logServerError("Failed to create link token", error);
    return NextResponse.json(
      { error: "Failed to create link token" },
      { status: 500 }
    );
  }
}
