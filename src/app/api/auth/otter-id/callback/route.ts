import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { withUser } from "@/lib/db/with-user";
import { sessions, users } from "@/lib/db/schema";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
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
import {
  completeOtterIdLogin,
  MFA_PENDING_DURATION_MS,
  SESSION_DURATION_MS,
} from "@/lib/auth/otter-id-login";
import { logAuthEvent, logServerError } from "@/lib/logging";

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
      logAuthEvent({ event: "oauth.callback", outcome: "denied", reason: "otter_id_expired", httpStatus: 302 });
      return loginError("otter_id_expired");
    }

    const { searchParams } = request.nextUrl;
    const oauthError = searchParams.get("error");
    if (oauthError) {
      if (saved.silent) {
        logAuthEvent({
          event: "oauth.callback",
          outcome: "redirect",
          intent: saved.intent,
          silent: true,
          reason: "silent_login_required",
          httpStatus: 302,
        });
        const params: Record<string, string> = { sso: "none" };
        if (saved.redirect && saved.redirect !== "/") {
          params.redirect = saved.redirect;
        }
        return redirectWithClearedOAuth(
          buildRedirectUrl(config.publicOttermintUrl, "/login", params)
        );
      }
      if (searchParams.get("state") !== saved.state) {
        logAuthEvent({ event: "oauth.callback", outcome: "denied", intent: saved.intent, reason: "state_mismatch", httpStatus: 302 });
        return loginError("otter_id_failed");
      }
      if (oauthError === "access_denied") {
        const description = searchParams.get("error_description") ?? "";
        const mapped = /google did not complete/i.test(description)
          ? "google_refused"
          : /expired|could not be verified/i.test(description)
            ? "otter_id_expired"
            : /verified/i.test(description)
              ? "email_unverified"
              : /domain/i.test(description)
                ? "domain_not_allowed"
                : "not_authorized";
        logAuthEvent({ event: "oauth.callback", outcome: "denied", intent: saved.intent, reason: mapped, httpStatus: 302 });
        return loginError(mapped);
      }
      logAuthEvent({ event: "oauth.callback", outcome: "denied", intent: saved.intent, reason: "otter_id_failed", httpStatus: 302 });
      return loginError("otter_id_failed");
    }

    const code = searchParams.get("code");
    const state = searchParams.get("state");
    if (!code || !state || state !== saved.state) {
      logAuthEvent({ event: "oauth.callback", outcome: "denied", intent: saved.intent, reason: "state_mismatch", httpStatus: 302 });
      return loginError("otter_id_failed");
    }

    const tokens = await exchangeOtterIdAuthorizationCode({
      code,
      codeVerifier: saved.codeVerifier,
    });
    if (!tokens) {
      logAuthEvent({ event: "oauth.callback", outcome: "denied", intent: saved.intent, reason: "token_exchange_failed", httpStatus: 302 });
      return loginError("otter_id_failed");
    }

    const verified = await verifyOtterIdToken(tokens.idToken, saved.nonce);
    if (!verified) {
      logAuthEvent({ event: "oauth.callback", outcome: "denied", intent: saved.intent, reason: "id_token_invalid", httpStatus: 302 });
      return loginError("otter_id_failed");
    }

    const member = await fetchOtterIdMember(verified.sub);
    if (!member.active) {
      logAuthEvent({ event: "oauth.callback", outcome: "denied", intent: saved.intent, reason: "member_inactive", httpStatus: 302 });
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
        logAuthEvent({ event: "oauth.callback", outcome: "denied", intent: "reauth", reason: "reauth_mismatch", httpStatus: 302 });
        return redirectWithClearedOAuth(
          buildRedirectUrl(
            config.publicOttermintUrl,
            appendQueryParam(saved.redirect, "error", "reauth_mismatch")
          )
        );
      }
      logAuthEvent({ event: "oauth.callback", outcome: "ok", intent: "reauth", reason: "reauth_ok", httpStatus: 302 });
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
        logAuthEvent({ event: "oauth.callback", outcome: "denied", intent: "link", reason: "account_conflict", httpStatus: 302 });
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

    const outcome = await completeOtterIdLogin({
      sub: verified.sub,
      member,
      redirect: saved.redirect,
    });
    if (outcome.kind === "error") {
      logAuthEvent({ event: "oauth.callback", outcome: "denied", intent: saved.intent, reason: outcome.code, httpStatus: 302 });
      return loginError(outcome.code);
    }
    if (outcome.kind === "link_required") {
      logAuthEvent({ event: "oauth.callback", outcome: "redirect", intent: saved.intent, reason: "link_required", httpStatus: 302 });
      const response = redirectWithClearedOAuth(
        buildRedirectUrl(config.publicOttermintUrl, "/login", {
          link: "otter-id",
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
      logAuthEvent({ event: "oauth.callback", outcome: "redirect", intent: saved.intent, reason: "mfa_required", httpStatus: 302 });
      const mfaParams =
        outcome.redirect && outcome.redirect !== "/"
          ? { redirect: outcome.redirect }
          : undefined;
      const response = redirectWithClearedOAuth(
        buildRedirectUrl(config.publicOttermintUrl, "/auth/mfa-verify", mfaParams)
      );
      response.cookies.set(
        MFA_PENDING_COOKIE_NAME,
        outcome.pendingSessionId,
        getSessionCookieOptions(Math.floor(MFA_PENDING_DURATION_MS / 1000))
      );
      response.cookies.set(SESSION_COOKIE_NAME, "", getExpiredCookieOptions());
      return response;
    }

    logAuthEvent({ event: "oauth.callback", outcome: "ok", intent: saved.intent, silent: Boolean(saved.silent), httpStatus: 302 });
    const response = redirectWithClearedOAuth(
      buildRedirectUrl(config.publicOttermintUrl, outcome.redirect)
    );
    response.cookies.set(
      SESSION_COOKIE_NAME,
      outcome.sessionId,
      getSessionCookieOptions(Math.floor(SESSION_DURATION_MS / 1000))
    );
    response.cookies.set(MFA_PENDING_COOKIE_NAME, "", getExpiredCookieOptions());
    return response;
  } catch (error) {
    logAuthEvent({ event: "oauth.callback", outcome: "error", reason: "otter_id_failed", httpStatus: 302 });
    logServerError("Otter ID callback error", error);
    return loginError("otter_id_failed");
  }
}
