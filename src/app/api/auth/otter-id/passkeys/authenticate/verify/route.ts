import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { withUser } from "@/lib/db/with-user";
import { users } from "@/lib/db/schema";
import {
  getExpiredCookieOptions,
  getSessionCookieOptions,
  MFA_PENDING_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from "@/lib/auth/cookies";
import {
  getOtterIdConfig,
  OTTER_ID_LINK_COOKIE,
  OTTER_ID_PASSKEY_COOKIE,
  OTTER_ID_STATE_TTL_MS,
  unsealCookiePayload,
  verifyOtterIdPasskeyAuthentication,
  type OtterIdPasskeyCookiePayload,
} from "@/lib/auth/otter-id";
import {
  completeOtterIdLogin,
  MFA_PENDING_DURATION_MS,
  SESSION_DURATION_MS,
} from "@/lib/auth/otter-id-login";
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
    const saved = unsealCookiePayload<OtterIdPasskeyCookiePayload>(
      request.cookies.get(OTTER_ID_PASSKEY_COOKIE)?.value
    );
    if (!saved || saved.kind !== "authenticate") {
      return clearCookie(
        NextResponse.json(
          { error: "Face ID prompt expired. Try again." },
          { status: 400 }
        )
      );
    }

    const body = (await request.json().catch(() => null)) as {
      response?: unknown;
    } | null;
    if (!body?.response) {
      return clearCookie(
        NextResponse.json({ error: "Missing passkey response" }, { status: 400 })
      );
    }

    // Unlock intent: verify the passkey matches the currently signed-in account.
    if (saved.sub && saved.userId) {
      let currentUserId: string;
      try {
        currentUserId = await getUserId();
      } catch (error) {
        if (isAuthError(error)) {
          return clearCookie(
            NextResponse.json({ error: "Unauthorized" }, { status: 401 })
          );
        }
        throw error;
      }
      if (currentUserId !== saved.userId) {
        return clearCookie(
          NextResponse.json({ error: "Session mismatch" }, { status: 403 })
        );
      }
      const [user] = await withUser(currentUserId, (tx) =>
        tx
          .select({ otterIdSub: users.otterIdSub })
          .from(users)
          .where(eq(users.id, currentUserId))
      );
      if (!user?.otterIdSub || user.otterIdSub !== saved.sub) {
        return clearCookie(
          NextResponse.json({ error: "Account mismatch" }, { status: 403 })
        );
      }
      const unlocked = await verifyOtterIdPasskeyAuthentication({
        challengeId: saved.challengeId,
        origin: config.publicOttermintUrl,
        expectedSub: saved.sub,
        response: body.response,
      });
      if (!unlocked) {
        return clearCookie(
          NextResponse.json({ error: "Face ID did not match." }, { status: 401 })
        );
      }
      return clearCookie(NextResponse.json({ ok: true, unlocked: true }));
    }

    // Login intent: verify discoverable passkey and complete standard login.
    const verified = await verifyOtterIdPasskeyAuthentication({
      challengeId: saved.challengeId,
      origin: config.publicOttermintUrl,
      response: body.response,
    });
    if (!verified) {
      return clearCookie(
        NextResponse.json(
          { error: "Face ID passkey wasn't recognized. Sign in with Google first." },
          { status: 401 }
        )
      );
    }

    const outcome = await completeOtterIdLogin({
      sub: verified.sub,
      member: verified.member,
      redirect: saved.redirect ?? "/",
    });
    if (outcome.kind === "error") {
      return clearCookie(
        NextResponse.json(
          {
            error:
              outcome.code === "account_conflict"
                ? "This email is already connected to a different sign-in method."
                : "Could not complete sign-in.",
          },
          { status: 409 }
        )
      );
    }
    if (outcome.kind === "link_required") {
      const response = clearCookie(
        NextResponse.json({
          linkRequired: true,
          email: outcome.email,
          redirect: outcome.redirect,
        })
      );
      response.cookies.set(
        OTTER_ID_LINK_COOKIE,
        outcome.linkToken,
        getSessionCookieOptions(Math.floor(OTTER_ID_STATE_TTL_MS / 1000))
      );
      return response;
    }
    if (outcome.kind === "mfa_required") {
      const response = clearCookie(
        NextResponse.json({
          mfaRequired: true,
          redirect: outcome.redirect,
        })
      );
      response.cookies.set(
        MFA_PENDING_COOKIE_NAME,
        outcome.pendingSessionId,
        getSessionCookieOptions(Math.floor(MFA_PENDING_DURATION_MS / 1000))
      );
      response.cookies.set(SESSION_COOKIE_NAME, "", getExpiredCookieOptions());
      return response;
    }

    const response = clearCookie(
      NextResponse.json({ ok: true, redirect: outcome.redirect })
    );
    response.cookies.set(
      SESSION_COOKIE_NAME,
      outcome.sessionId,
      getSessionCookieOptions(Math.floor(SESSION_DURATION_MS / 1000))
    );
    response.cookies.set(MFA_PENDING_COOKIE_NAME, "", getExpiredCookieOptions());
    return response;
  } catch (error) {
    logServerError("Failed to verify passkey authentication", error);
    return clearCookie(
      NextResponse.json(
        { error: "Failed to verify Face ID" },
        { status: 500 }
      )
    );
  }
}
