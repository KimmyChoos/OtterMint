import { NextRequest, NextResponse } from "next/server";
import { getUserId, isAuthError } from "@/lib/auth/get-user-id";
import { getSessionCookieOptions, SESSION_COOKIE_NAME } from "@/lib/auth/cookies";
import {
  buildRedirectUrl,
  createPkcePair,
  getOtterIdConfig,
  OTTER_ID_OAUTH_COOKIE,
  OTTER_ID_STATE_TTL_MS,
  randomToken,
  sanitizeRelativeRedirect,
  sealCookiePayload,
  type OtterIdOAuthCookiePayload,
} from "@/lib/auth/otter-id";
import { enforceRateLimit, getClientIp } from "@/lib/rate-limit";
import { logAuthEvent } from "@/lib/logging";

export async function GET(request: NextRequest) {
  const config = getOtterIdConfig();
  if (!config) {
    return NextResponse.json(
      { error: "Otter ID sign-in is not configured" },
      { status: 404 }
    );
  }

  const limited = await enforceRateLimit("login", getClientIp(request));
  if (limited) return limited;

  const { searchParams } = request.nextUrl;
  const rawIntent = searchParams.get("intent");
  const intent: OtterIdOAuthCookiePayload["intent"] =
    rawIntent === "link" || rawIntent === "reauth" ? rawIntent : "login";

  const invite = searchParams.get("invite");
  const rawRedirect =
    invite && /^[A-Za-z0-9_-]+$/.test(invite)
      ? `/invite/${invite}`
      : searchParams.get("redirect");
  const redirect = sanitizeRelativeRedirect(rawRedirect);

  let userId: string | undefined;
  let sessionId: string | undefined;
  if (intent === "link" || intent === "reauth") {
    try {
      userId = await getUserId();
      sessionId = request.cookies.get(SESSION_COOKIE_NAME)?.value;
      if (!sessionId) {
        return NextResponse.redirect(
          buildRedirectUrl(config.publicOttermintUrl, "/login", { redirect })
        );
      }
    } catch (error) {
      if (isAuthError(error)) {
        return NextResponse.redirect(
          buildRedirectUrl(config.publicOttermintUrl, "/login", { redirect })
        );
      }
      return NextResponse.json(
        { error: "Unable to start Otter ID authentication" },
        { status: 500 }
      );
    }
  }

  const { codeVerifier, codeChallenge } = createPkcePair();
  const state = randomToken(24);
  const nonce = randomToken(24);

  const authorizeUrl = new URL(`${config.publicUrl}/api/auth/oauth2/authorize`);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", config.clientId);
  authorizeUrl.searchParams.set("redirect_uri", config.redirectUri);
  authorizeUrl.searchParams.set("scope", "openid profile email");
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("nonce", nonce);
  authorizeUrl.searchParams.set("code_challenge", codeChallenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");

  const silent = intent === "login" && searchParams.get("prompt") === "none";
  if (silent) {
    authorizeUrl.searchParams.set("prompt", "none");
  } else if (intent === "reauth") {
    authorizeUrl.searchParams.set("prompt", "login");
  }

  const sealed = sealCookiePayload<OtterIdOAuthCookiePayload>({
    state,
    nonce,
    codeVerifier,
    intent,
    redirect,
    ...(silent ? { silent: true } : {}),
    userId,
    sessionId,
    exp: Date.now() + OTTER_ID_STATE_TTL_MS,
  });

  const response = NextResponse.redirect(authorizeUrl.toString(), 302);
  response.headers.set("Cache-Control", "no-store, max-age=0");
  response.cookies.set(
    OTTER_ID_OAUTH_COOKIE,
    sealed,
    getSessionCookieOptions(Math.floor(OTTER_ID_STATE_TTL_MS / 1000))
  );
  logAuthEvent({ event: "oauth.start", outcome: "redirect", intent, silent, httpStatus: 302 });
  return response;
}
