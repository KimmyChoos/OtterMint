import { NextRequest, NextResponse } from "next/server";
import {
  exchangeNativeOtterIdCode,
  fetchOtterIdMemberStatus,
} from "@/lib/auth/otter-id";
import {
  createDeviceSessionRecord,
  DEVICE_KEY_REGEX,
  extractBearerToken,
  resolveOrCreateOtterIdUser,
  sanitizePhoneName,
} from "@/lib/auth/device-session";
import { logAuthEvent, logServerError } from "@/lib/logging";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" };

export async function POST(request: NextRequest) {
  const deviceKey = extractBearerToken(request.headers.get("authorization"));
  if (!deviceKey || !DEVICE_KEY_REGEX.test(deviceKey)) {
    logAuthEvent({
      event: "auth.session",
      outcome: "denied",
      reason: "invalid_device_key",
      httpStatus: 401,
    });
    return NextResponse.json(
      { error: "Invalid device key" },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  let body: { oauthCode?: unknown; codeVerifier?: unknown; phone?: unknown };
  try {
    body = (await request.json()) as {
      oauthCode?: unknown;
      codeVerifier?: unknown;
      phone?: unknown;
    };
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const code = typeof body?.oauthCode === "string" ? body.oauthCode.trim() : "";
  const codeVerifier =
    typeof body?.codeVerifier === "string" ? body.codeVerifier.trim() : "";
  if (
    !code ||
    !codeVerifier ||
    code.length > 512 ||
    codeVerifier.length > 256
  ) {
    logAuthEvent({
      event: "auth.session",
      outcome: "denied",
      reason: "invalid_request",
      httpStatus: 400,
    });
    return NextResponse.json(
      { error: "oauthCode and codeVerifier are required" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const phoneName = sanitizePhoneName(body.phone);

  try {
    const exchanged = await exchangeNativeOtterIdCode({ code, codeVerifier });
    if (!exchanged.ok) {
      logAuthEvent({
        event: "auth.exchange",
        outcome: exchanged.status === 503 ? "error" : "denied",
        reason: exchanged.reason,
        httpStatus: exchanged.status,
      });
      return NextResponse.json(
        {
          error:
            exchanged.status === 503
              ? "Identity service unavailable"
              : "Google sign-in did not complete",
        },
        { status: exchanged.status, headers: NO_STORE_HEADERS }
      );
    }

    const memberStatus = await fetchOtterIdMemberStatus(exchanged.sub);
    if (memberStatus.status === "unreachable") {
      logAuthEvent({
        event: "auth.member_check",
        outcome: "error",
        reason: "otter_id_unreachable",
        httpStatus: 503,
      });
      return NextResponse.json(
        { error: "Identity service unavailable" },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    if (memberStatus.status !== "active") {
      logAuthEvent({
        event: "auth.member_check",
        outcome: "denied",
        reason: "member_inactive",
        httpStatus: 403,
      });
      return NextResponse.json(
        { error: "This Google account is not on this household's list." },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const resolved = await resolveOrCreateOtterIdUser(
      exchanged.sub,
      memberStatus.member,
      exchanged.name
    );
    if (resolved.kind === "conflict") {
      logAuthEvent({
        event: "auth.session",
        outcome: "denied",
        reason: "email_collision",
        httpStatus: 409,
      });
      return NextResponse.json(
        {
          error:
            "An account with this email already exists and is not bound to this Google identity.",
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }
    if (resolved.kind !== "ok") {
      logAuthEvent({
        event: "auth.session",
        outcome: "denied",
        reason: "invalid_member_profile",
        httpStatus: 403,
      });
      return NextResponse.json(
        { error: "Unable to complete sign-in" },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    await createDeviceSessionRecord({
      userId: resolved.userId,
      otterIdSub: exchanged.sub,
      deviceKey,
      phoneName,
    });

    logAuthEvent({
      event: "auth.session",
      outcome: "ok",
      httpStatus: 200,
    });

    return NextResponse.json(
      {
        userId: resolved.userId,
        name: resolved.displayName,
        email: resolved.email,
        owner: memberStatus.member.owner === true,
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    logServerError("Failed to create native device session", error);
    return NextResponse.json(
      { error: "Unable to complete sign-in" },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
