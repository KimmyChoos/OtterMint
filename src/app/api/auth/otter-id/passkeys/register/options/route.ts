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
  sealCookiePayload,
  startOtterIdPasskeyRegistration,
  type OtterIdPasskeyCookiePayload,
} from "@/lib/auth/otter-id";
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
    const userId = await getUserId();
    const [user] = await withUser(userId, (tx) =>
      tx
        .select({ otterIdSub: users.otterIdSub })
        .from(users)
        .where(eq(users.id, userId))
    );
    if (!user?.otterIdSub) {
      return NextResponse.json(
        { error: "Connect Google sign-in before adding Face ID." },
        { status: 409 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as { name?: unknown };
    const name =
      typeof body?.name === "string" && body.name.trim()
        ? body.name.trim().slice(0, 60)
        : undefined;

    const started = await startOtterIdPasskeyRegistration({
      sub: user.otterIdSub,
      origin: config.publicOttermintUrl,
      name,
    });
    if (!started) {
      return NextResponse.json(
        { error: "Could not start Face ID setup right now." },
        { status: 503 }
      );
    }

    const sealed = sealCookiePayload<OtterIdPasskeyCookiePayload>({
      challengeId: started.challengeId,
      kind: "register",
      sub: user.otterIdSub,
      userId,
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
    if (isAuthError(error)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    logServerError("Failed to start passkey registration", error);
    return NextResponse.json(
      { error: "Failed to start Face ID setup" },
      { status: 500 }
    );
  }
}
