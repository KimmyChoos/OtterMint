import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import { users } from "@/lib/db/schema";
import { getSessionCookieOptions } from "@/lib/auth/cookies";
import {
  getOtterIdConfig,
  OTTER_ID_PASSKEY_COOKIE,
  OTTER_ID_STATE_TTL_MS,
  sanitizeRelativeRedirect,
  sealCookiePayload,
  startOtterIdPasskeyAuthentication,
  type OtterIdPasskeyCookiePayload,
} from "@/lib/auth/otter-id";
import { enforceRateLimit, getClientIp } from "@/lib/rate-limit";
import { logServerError } from "@/lib/logging";

export async function POST(request: NextRequest) {
  const config = getOtterIdConfig();
  if (!config) {
    return NextResponse.json(
      { error: "Otter ID is not configured" },
      { status: 404 }
    );
  }

  try {
    const body = (await request.json().catch(() => ({}))) as {
      intent?: unknown;
      redirect?: unknown;
    };
    const intent = body?.intent === "unlock" ? "unlock" : "login";
    const redirect = sanitizeRelativeRedirect(
      typeof body?.redirect === "string" ? body.redirect : "/"
    );

    let sub: string | undefined;
    let userId: string | undefined;
    if (intent === "unlock") {
      try {
        userId = await getUserId();
      } catch (error) {
        if (isAuthError(error)) {
          return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        throw error;
      }
      const [user] = await withUser(userId, (tx) =>
        tx
          .select({ otterIdSub: users.otterIdSub })
          .from(users)
          .where(eq(users.id, userId!))
      );
      if (!user?.otterIdSub) {
        return NextResponse.json(
          { error: "Connect Google sign-in before using Face ID lock." },
          { status: 409 }
        );
      }
      sub = user.otterIdSub;
    } else {
      const limited = await enforceRateLimit("login", getClientIp(request));
      if (limited) return limited;
    }

    const started = await startOtterIdPasskeyAuthentication({
      origin: config.publicOttermintUrl,
      ...(sub ? { sub } : {}),
    });
    if (!started) {
      return NextResponse.json(
        { error: "Could not start Face ID right now." },
        { status: 503 }
      );
    }

    const sealed = sealCookiePayload<OtterIdPasskeyCookiePayload>({
      challengeId: started.challengeId,
      kind: "authenticate",
      ...(sub ? { sub } : {}),
      ...(userId ? { userId } : {}),
      redirect,
      exp: Date.now() + OTTER_ID_STATE_TTL_MS,
    });

    const response = NextResponse.json(
      { options: started.options },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
    response.cookies.set(
      OTTER_ID_PASSKEY_COOKIE,
      sealed,
      getSessionCookieOptions(Math.floor(OTTER_ID_STATE_TTL_MS / 1000))
    );
    return response;
  } catch (error) {
    logServerError("Failed to start passkey authentication", error);
    return NextResponse.json(
      { error: "Failed to start Face ID" },
      { status: 500 }
    );
  }
}
