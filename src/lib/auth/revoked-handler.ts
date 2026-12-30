import { NextResponse } from "next/server";
import { verifyWebhookSecret } from "@/lib/auth/otter-id";
import {
  extractBearerToken,
  revokeSubSessions,
} from "@/lib/auth/device-session";
import { logAuthEvent } from "@/lib/logging";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" };

export async function handleRevokedWebhook(request: Request): Promise<Response> {
  const token = extractBearerToken(request.headers.get("authorization"));
  if (!verifyWebhookSecret(token)) {
    logAuthEvent({
      event: "auth.revoked",
      outcome: "denied",
      reason: "invalid_webhook_secret",
      httpStatus: 401,
    });
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  let body: { event?: unknown; sub?: unknown };
  try {
    body = (await request.json()) as { event?: unknown; sub?: unknown };
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const sub = typeof body?.sub === "string" ? body.sub.trim() : "";
  if (!sub || sub.length > 256) {
    return NextResponse.json(
      { error: "Missing sub" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  if (body.event === "member.revoked") {
    await revokeSubSessions(sub);
    logAuthEvent({
      event: "auth.revoked",
      outcome: "ok",
      reason: "member_revoked",
      httpStatus: 200,
    });
  } else {
    logAuthEvent({
      event: "auth.revoked",
      outcome: "ok",
      reason: "ignored_event",
      httpStatus: 200,
    });
  }

  return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
}
