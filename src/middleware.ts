import { NextRequest, NextResponse } from "next/server";

// Paths that don't require native DeviceKey authentication.
const PUBLIC_PATHS = [
  "/",
  "/privacy",
  "/api/health",
  "/api/mcp",
  "/api/plaid/webhook",
  "/api/auth/native/config",
  "/api/auth/native/session",
  "/api/auth/otter-id/config",
  "/api/auth/revoked",
  "/auth/revoked",
];

const PUBLIC_PREFIXES = ["/invite/", "/shared/", "/api/shared/", "/api/invite/"];

// Retired web/PWA API auth endpoints — explicitly return 410 Gone.
const RETIRED_API_PATHS = [
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/logout",
  "/api/auth/otter-id/start",
  "/api/auth/otter-id/callback",
  "/api/auth/otter-id/link",
];
const RETIRED_API_PREFIXES = [
  "/api/auth/mfa/",
  "/api/auth/otter-id/passkeys",
];

// Retired web/PWA frontend pages — redirect to the native iOS notice at /.
const RETIRED_PAGE_PATHS = [
  "/login",
  "/register",
  "/auth/mfa-verify",
  "/oauth",
  "/design-system",
  "/settings",
];
const RETIRED_PAGE_PREFIXES = ["/settings/"];

// Server-to-server or pre-auth mutating endpoints exempt from browser Origin check.
const ORIGIN_CHECK_EXEMPT_PATHS = [
  "/api/auth/native/session",
  "/api/auth/revoked",
  "/auth/revoked",
  "/api/plaid/webhook",
];
const ORIGIN_CHECK_EXEMPT_PREFIXES = ["/api/shared/", "/api/invite/"];
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const BEARER_DEVICE_KEY_REGEX = /^Bearer [0-9a-f]{64}$/;

function isPublicPath(pathname: string): boolean {
  if (PUBLIC_PATHS.includes(pathname)) return true;
  return PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isRetiredApiPath(pathname: string): boolean {
  if (RETIRED_API_PATHS.includes(pathname)) return true;
  return RETIRED_API_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isRetiredPagePath(pathname: string): boolean {
  if (RETIRED_PAGE_PATHS.includes(pathname)) return true;
  return RETIRED_PAGE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isApiRoute(pathname: string): boolean {
  return pathname.startsWith("/api/");
}

function isOriginCheckExempt(pathname: string): boolean {
  if (ORIGIN_CHECK_EXEMPT_PATHS.includes(pathname)) return true;
  return ORIGIN_CHECK_EXEMPT_PREFIXES.some((prefix) =>
    pathname.startsWith(prefix)
  );
}

/**
 * Defense-in-depth CSRF guard: rejects mutating /api requests carrying a
 * cross-origin Origin or Referer header.
 */
function isCrossOriginMutation(request: NextRequest): boolean {
  const { pathname } = request.nextUrl;

  if (SAFE_METHODS.has(request.method)) return false;
  if (!isApiRoute(pathname)) return false;
  if (isOriginCheckExempt(pathname)) return false;

  const host = request.headers.get("host");
  if (!host) return true;

  const proto =
    request.headers.get("x-forwarded-proto") ??
    (process.env.NODE_ENV === "production" ? "https" : "http");
  const expectedOrigin = `${proto}://${host}`;

  const origin = request.headers.get("origin");
  if (origin) {
    return origin !== expectedOrigin;
  }

  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin !== expectedOrigin;
    } catch {
      return true;
    }
  }

  return false;
}

/**
 * Archetype 2 edge gate:
 * - Serves public utility pages, webhooks, /api/health, /api/mcp, and native auth bootstrap.
 * - Returns 410 Gone for retired web/PWA auth API routes.
 * - Redirects retired web/PWA pages to /?deprecated=1.
 * - Requires Authorization: Bearer <64-hex> on all protected /api/* routes.
 *   Actual SHA-256 lookup + live Otter ID membership checks run in getUserId().
 */
export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (isRetiredApiPath(pathname)) {
    return NextResponse.json(
      {
        error:
          "The OtterMint web/PWA auth endpoints have been deprecated. Use the native iOS app.",
      },
      { status: 410, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (isRetiredPagePath(pathname)) {
    const noticeUrl = new URL("/", request.url);
    noticeUrl.searchParams.set("deprecated", "1");
    return NextResponse.redirect(noticeUrl, 307);
  }

  if (isCrossOriginMutation(request)) {
    return NextResponse.json(
      { error: "Cross-origin request blocked" },
      { status: 403 }
    );
  }

  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  if (isApiRoute(pathname)) {
    const authHeader = request.headers.get("authorization")?.trim() ?? "";
    if (!BEARER_DEVICE_KEY_REGEX.test(authHeader)) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.next();
  }

  // Non-public web routes are retired; send browsers to the iOS notice.
  const noticeUrl = new URL("/", request.url);
  noticeUrl.searchParams.set("deprecated", "1");
  return NextResponse.redirect(noticeUrl, 307);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
