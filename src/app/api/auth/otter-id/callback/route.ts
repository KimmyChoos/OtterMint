import { NextRequest, NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { withUser } from "@/lib/db/with-user";
import { sessions, users } from "@/lib/db/schema";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import {
  createSession,
  MFA_PENDING_DURATION_MS,
  SESSION_DURATION_MS,
} from "@/lib/auth/session";
import {
  getExpiredCookieOptions,
  getSessionCookieOptions,
  MFA_PENDING_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from "@/lib/auth/cookies";
import {
  buildRedirectUrl,
  exchangeOtterIdAuthorizationCode,
  fetchOtterIdMember,
  getOtterIdConfig,
  OTTER_ID_LINK_COOKIE,
  OTTER_ID_OAUTH_COOKIE,
  OTTER_ID_STATE_TTL_MS,
  sealCookiePayload,
  unsealCookiePayload,
  verifyOtterIdToken,
  type OtterIdLinkCookiePayload,
  type OtterIdOAuthCookiePayload,
} from "@/lib/auth/otter-id";
import { logServerError } from "@/lib/logging";

interface LookupOtterIdRow {
  match_kind: "sub" | "email_collision";
  id: string;
  email: string;
  display_name: string;
  mfa_enabled: boolean;
  has_password: boolean;
  otter_id_sub: string | null;
}

function redirectWithClearedOAuth(url: URL): NextResponse {
  const response = NextResponse.redirect(url, 302);
  response.headers.set("Cache-Control", "no-store, max-age=0");
  response.cookies.set(OTTER_ID_OAUTH_COOKIE, "", getExpiredCookieOptions());
  return response;
}

function appendQueryParam(relativePath: string, key: string, value: string): string {
  const parsed = new URL(relativePath, "http://placeholder.local");
  parsed.searchParams.set(key, value);
  return `${parsed.pathname}${parsed.search}`;
}

export async function GET(request: NextRequest) {
  const config = getOtterIdConfig();
  if (!config) {
    return NextResponse.json(
      { error: "Otter ID sign-in is not configured" },
      { status: 404 }
    );
  }

  const loginError = (code: string) =>
    redirectWithClearedOAuth(
      buildRedirectUrl(config.publicOttermintUrl, "/login", { error: code })
    );

  try {
    const oauthCookie = request.cookies.get(OTTER_ID_OAUTH_COOKIE)?.value;
    const saved = unsealCookiePayload<OtterIdOAuthCookiePayload>(oauthCookie);
    if (!saved) {
      return loginError("otter_id_expired");
    }

    const { searchParams } = request.nextUrl;
    if (searchParams.get("error")) {
      return loginError("otter_id_cancelled");
    }

    const code = searchParams.get("code");
    const state = searchParams.get("state");
    if (!code || !state || state !== saved.state) {
      return loginError("otter_id_failed");
    }

    const tokens = await exchangeOtterIdAuthorizationCode({
      code,
      codeVerifier: saved.codeVerifier,
    });
    if (!tokens) {
      return loginError("otter_id_failed");
    }

    const verified = await verifyOtterIdToken(tokens.idToken, saved.nonce);
    if (!verified) {
      return loginError("otter_id_failed");
    }

    const member = await fetchOtterIdMember(verified.sub);
    if (!member.active) {
      return loginError("not_authorized");
    }

    if (saved.intent === "reauth") {
      let currentUserId: string;
      try {
        currentUserId = await getUserId();
      } catch (error) {
        if (isAuthError(error)) return loginError("otter_id_failed");
        throw error;
      }
      const currentSessionId = request.cookies.get(SESSION_COOKIE_NAME)?.value;
      if (
        !saved.userId ||
        !saved.sessionId ||
        currentUserId !== saved.userId ||
        currentSessionId !== saved.sessionId
      ) {
        return loginError("otter_id_failed");
      }

      const matched = await withUser(currentUserId, async (tx) => {
        const [user] = await tx
          .select({ otterIdSub: users.otterIdSub })
          .from(users)
          .where(eq(users.id, currentUserId));
        if (!user || user.otterIdSub !== verified.sub) {
          return false;
        }
        await tx
          .update(sessions)
          .set({ reauthenticatedAt: new Date() })
          .where(
            and(
              eq(sessions.id, currentSessionId),
              eq(sessions.userId, currentUserId)
            )
          );
        return true;
      });

      if (!matched) {
        return redirectWithClearedOAuth(
          buildRedirectUrl(
            config.publicOttermintUrl,
            appendQueryParam(saved.redirect, "error", "reauth_mismatch")
          )
        );
      }
      return redirectWithClearedOAuth(
        buildRedirectUrl(
          config.publicOttermintUrl,
          appendQueryParam(saved.redirect, "reauth", "1")
        )
      );
    }

    if (saved.intent === "link") {
      let currentUserId: string;
      try {
        currentUserId = await getUserId();
      } catch (error) {
        if (isAuthError(error)) return loginError("otter_id_failed");
        throw error;
      }
      if (!saved.userId || currentUserId !== saved.userId) {
        return loginError("otter_id_failed");
      }
      const [currentUser] = await withUser(currentUserId, (tx) =>
        tx
          .select({
            id: users.id,
            email: users.email,
            otterIdSub: users.otterIdSub,
          })
          .from(users)
          .where(eq(users.id, currentUserId))
      );
      if (!currentUser || (currentUser.otterIdSub && currentUser.otterIdSub !== verified.sub)) {
        return loginError("account_conflict");
      }

      const linkToken = sealCookiePayload<OtterIdLinkCookiePayload>({
        sub: verified.sub,
        email: currentUser.email,
        targetUserId: currentUser.id,
        redirect: saved.redirect,
        exp: Date.now() + OTTER_ID_STATE_TTL_MS,
      });
      const response = redirectWithClearedOAuth(
        buildRedirectUrl(config.publicOttermintUrl, "/login", {
          link: "otter-id",
          email: currentUser.email,
          redirect: saved.redirect,
        })
      );
      response.cookies.set(
        OTTER_ID_LINK_COOKIE,
        linkToken,
        getSessionCookieOptions(Math.floor(OTTER_ID_STATE_TTL_MS / 1000))
      );
      return response;
    }

    // Standard login flow
    if (!member.email) {
      return loginError("otter_id_failed");
    }
    const memberEmail = member.email;
    const memberName = member.name ?? memberEmail.split("@")[0] ?? "Member";

    const rows = (await db.execute(
      sql`select * from lookup_user_for_otter_id(${verified.sub}, ${memberEmail})`
    )) as unknown as LookupOtterIdRow[];
    const match = rows[0];

    if (match && match.match_kind === "email_collision") {
      if (match.otter_id_sub !== null) {
        return loginError("account_conflict");
      }
      // Never auto-link an existing password-based account by email alone.
      const linkToken = sealCookiePayload<OtterIdLinkCookiePayload>({
        sub: verified.sub,
        email: match.email,
        targetUserId: match.id,
        redirect: saved.redirect,
        exp: Date.now() + OTTER_ID_STATE_TTL_MS,
      });
      const response = redirectWithClearedOAuth(
        buildRedirectUrl(config.publicOttermintUrl, "/login", {
          link: "otter-id",
          email: match.email,
          redirect: saved.redirect,
        })
      );
      response.cookies.set(
        OTTER_ID_LINK_COOKIE,
        linkToken,
        getSessionCookieOptions(Math.floor(OTTER_ID_STATE_TTL_MS / 1000))
      );
      return response;
    }

    let userId: string;
    let mfaEnabled: boolean;
    if (match && match.match_kind === "sub") {
      userId = match.id;
      mfaEnabled = match.mfa_enabled;
    } else {
      const createdRows = (await db.execute(
        sql`select * from create_otter_id_user(${verified.sub}, ${memberEmail}, ${memberName}, ${new Date().toISOString()}::timestamptz)`
      )) as unknown as {
        id: string;
        email: string;
        display_name: string;
        mfa_enabled: boolean;
      }[];
      userId = createdRows[0].id;
      mfaEnabled = createdRows[0].mfa_enabled;
    }

    if (mfaEnabled) {
      const pendingSessionId = await createSession(userId, {
        durationMs: MFA_PENDING_DURATION_MS,
        mfaPending: true,
      });
      const mfaParams =
        saved.redirect && saved.redirect !== "/"
          ? { redirect: saved.redirect }
          : undefined;
      const response = redirectWithClearedOAuth(
        buildRedirectUrl(config.publicOttermintUrl, "/auth/mfa-verify", mfaParams)
      );
      response.cookies.set(
        MFA_PENDING_COOKIE_NAME,
        pendingSessionId,
        getSessionCookieOptions(Math.floor(MFA_PENDING_DURATION_MS / 1000))
      );
      response.cookies.set(SESSION_COOKIE_NAME, "", getExpiredCookieOptions());
      return response;
    }

    const sessionId = await createSession(userId);
    const response = redirectWithClearedOAuth(
      buildRedirectUrl(config.publicOttermintUrl, saved.redirect)
    );
    response.cookies.set(
      SESSION_COOKIE_NAME,
      sessionId,
      getSessionCookieOptions(Math.floor(SESSION_DURATION_MS / 1000))
    );
    response.cookies.set(MFA_PENDING_COOKIE_NAME, "", getExpiredCookieOptions());
    return response;
  } catch (error) {
    logServerError("Otter ID callback error", error);
    return loginError("otter_id_failed");
  }
}
