import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import { users } from "@/lib/db/schema";
import { getExpiredCookieOptions } from "@/lib/auth/cookies";
import {
  getOtterIdConfig,
  OTTER_ID_PASSKEY_COOKIE,
  unsealCookiePayload,
  verifyOtterIdPasskeyRegistration,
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

  const clearCookie = (res: NextResponse) => {
    res.cookies.set(OTTER_ID_PASSKEY_COOKIE, "", getExpiredCookieOptions());
    return res;
  };

  try {
    const userId = await getUserId();
    const [user] = await withUser(userId, (tx) =>
      tx
        .select({ otterIdSub: users.otterIdSub })
        .from(users)
        .where(eq(users.id, userId))
    );
    if (!user?.otterIdSub) {
      return clearCookie(
        NextResponse.json(
          { error: "Connect Google sign-in first." },
          { status: 409 }
        )
      );
    }

    const saved = unsealCookiePayload<OtterIdPasskeyCookiePayload>(
      request.cookies.get(OTTER_ID_PASSKEY_COOKIE)?.value
    );
    if (
      !saved ||
      saved.kind !== "register" ||
      saved.userId !== userId ||
      saved.sub !== user.otterIdSub
    ) {
      return clearCookie(
        NextResponse.json(
          { error: "Face ID setup expired. Try again." },
          { status: 400 }
        )
      );
    }

    const body = (await request.json().catch(() => null)) as {
      response?: unknown;
      name?: unknown;
    } | null;
    if (!body?.response) {
      return clearCookie(
        NextResponse.json({ error: "Missing passkey response" }, { status: 400 })
      );
    }

    const verified = await verifyOtterIdPasskeyRegistration({
      sub: user.otterIdSub,
      challengeId: saved.challengeId,
      origin: config.publicOttermintUrl,
      name:
        typeof body.name === "string" && body.name.trim()
          ? body.name.trim().slice(0, 60)
          : undefined,
      response: body.response,
    });
    if (!verified) {
      return clearCookie(
        NextResponse.json(
          { error: "Could not verify that Face ID passkey." },
          { status: 400 }
        )
      );
    }

    return clearCookie(NextResponse.json({ ok: true, passkey: verified.passkey }));
  } catch (error) {
    if (isAuthError(error)) {
      return clearCookie(
        NextResponse.json({ error: "Unauthorized" }, { status: 401 })
      );
    }
    logServerError("Failed to verify passkey registration", error);
    return clearCookie(
      NextResponse.json(
        { error: "Failed to save Face ID passkey" },
        { status: 500 }
      )
    );
  }
}
