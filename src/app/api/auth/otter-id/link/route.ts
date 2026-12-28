import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { sql } from "drizzle-orm";
import { TOTP } from "otpauth";
import { db } from "@/lib/db";
import { verifyPassword } from "@/lib/auth/password";
import { createSession, SESSION_DURATION_MS } from "@/lib/auth/session";
import {
  formatLockoutMessage,
  getLockoutState,
  isCurrentlyLocked,
  LOGIN_LOCKOUT_MS,
  MAX_LOGIN_ATTEMPTS,
} from "@/lib/auth/login-lockout";
import {
  getExpiredCookieOptions,
  getSessionCookieOptions,
  MFA_PENDING_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from "@/lib/auth/cookies";
import {
  fetchOtterIdMember,
  getOtterIdConfig,
  OTTER_ID_LINK_COOKIE,
  unsealCookiePayload,
  type OtterIdLinkCookiePayload,
} from "@/lib/auth/otter-id";
import { decrypt } from "@/lib/crypto";
import { logServerError } from "@/lib/logging";
import { enforceRateLimit, getClientIp } from "@/lib/rate-limit";

interface LoginUserRow {
  id: string;
  password_hash: string | null;
  display_name: string;
  email: string;
  mfa_enabled: boolean;
  failed_login_attempts: number;
  locked_until: Date | null;
}

interface MfaSecretRow {
  user_id: string;
  totp_secret: string | null;
  recovery_codes: string | null;
}

export async function POST(request: NextRequest) {
  const config = getOtterIdConfig();
  if (!config) {
    return NextResponse.json(
      { error: "Otter ID sign-in is not configured" },
      { status: 404 }
    );
  }

  try {
    const pendingCookie = request.cookies.get(OTTER_ID_LINK_COOKIE)?.value;
    const pending =
      unsealCookiePayload<OtterIdLinkCookiePayload>(pendingCookie);
    if (!pending) {
      return NextResponse.json(
        { error: "Your linking request expired. Start again with Google." },
        { status: 400 }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json(
        { error: "Password is required" },
        { status: 400 }
      );
    }

    const password = (body as { password?: unknown }).password;
    const code = (body as { code?: unknown }).code;

    if (typeof password !== "string" || password.length === 0) {
      return NextResponse.json(
        { error: "Password is required" },
        { status: 400 }
      );
    }

    const limited = await enforceRateLimit(
      "login",
      `${getClientIp(request)}:${pending.email.toLowerCase().trim()}`
    );
    if (limited) return limited;

    const userRows = (await db.execute(
      sql`select * from lookup_user_for_login(${pending.email.toLowerCase().trim()})`
    )) as unknown as LoginUserRow[];
    const user = userRows[0];

    if (!user || user.id !== pending.targetUserId || !user.password_hash) {
      return NextResponse.json(
        { error: "Unable to link this account." },
        { status: 401 }
      );
    }

    if (isCurrentlyLocked(user.locked_until)) {
      return NextResponse.json(
        {
          error: formatLockoutMessage(
            user.locked_until!,
            "Too many sign-in attempts."
          ),
        },
        { status: 429 }
      );
    }

    const passwordValid = await verifyPassword(password, user.password_hash);
    if (!passwordValid) {
      const lockoutState = getLockoutState({
        failedAttempts: user.failed_login_attempts,
        maxAttempts: MAX_LOGIN_ATTEMPTS,
        lockoutMs: LOGIN_LOCKOUT_MS,
      });

      await db.execute(
        sql`select record_login_failure(${user.id}, ${lockoutState.failedAttempts}, ${lockoutState.lockedUntil?.toISOString() ?? null}::timestamptz)`
      );

      if (lockoutState.isLocked && lockoutState.lockedUntil) {
        return NextResponse.json(
          {
            error: formatLockoutMessage(
              lockoutState.lockedUntil,
              "Too many sign-in attempts."
            ),
          },
          { status: 429 }
        );
      }

      return NextResponse.json(
        { error: "Incorrect password" },
        { status: 401 }
      );
    }

    if (user.mfa_enabled) {
      if (typeof code !== "string" || code.trim().length === 0) {
        return NextResponse.json(
          {
            mfaRequired: true,
            error: "Enter your 6-digit authenticator code to finish linking",
          },
          { status: 403 }
        );
      }

      const secretRows = (await db.execute(
        sql`select * from lookup_mfa_secret(${user.id})`
      )) as unknown as MfaSecretRow[];
      const secretRow = secretRows[0];
      if (!secretRow?.totp_secret) {
        return NextResponse.json(
          { error: "MFA is not configured" },
          { status: 401 }
        );
      }

      const secretBase32 = decrypt(secretRow.totp_secret);
      const totp = new TOTP({ issuer: "OtterMint", secret: secretBase32 });
      let validMfa = totp.validate({ token: code.trim(), window: 1 }) !== null;

      if (!validMfa && secretRow.recovery_codes) {
        const hashedCodes: string[] = JSON.parse(secretRow.recovery_codes);
        for (let i = 0; i < hashedCodes.length; i++) {
          if (await bcrypt.compare(code.trim(), hashedCodes[i])) {
            validMfa = true;
            hashedCodes.splice(i, 1);
            await db.execute(
              sql`select consume_recovery_code(${user.id}, ${JSON.stringify(hashedCodes)})`
            );
            break;
          }
        }
      }

      if (!validMfa) {
        return NextResponse.json(
          { mfaRequired: true, error: "Invalid verification code" },
          { status: 401 }
        );
      }
    }

    const member = await fetchOtterIdMember(pending.sub);
    if (!member.active) {
      return NextResponse.json(
        { error: "This Google account is not in this household." },
        { status: 403 }
      );
    }

    try {
      await db.execute(
        sql`select link_user_otter_id(${user.id}::uuid, ${pending.sub})`
      );
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message.includes("USER_ALREADY_LINKED") ||
          err.message.includes("SUB_ALREADY_LINKED"))
      ) {
        return NextResponse.json(
          { error: "This account is already linked to another sign-in." },
          { status: 409 }
        );
      }
      throw err;
    }

    if (user.failed_login_attempts > 0 || user.locked_until) {
      await db.execute(sql`select record_login_success(${user.id})`);
    }

    const sessionId = await createSession(user.id);
    const response = NextResponse.json({
      linked: true,
      redirect: pending.redirect,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
      },
    });
    response.cookies.set(
      SESSION_COOKIE_NAME,
      sessionId,
      getSessionCookieOptions(Math.floor(SESSION_DURATION_MS / 1000))
    );
    response.cookies.set(OTTER_ID_LINK_COOKIE, "", getExpiredCookieOptions());
    response.cookies.set(MFA_PENDING_COOKIE_NAME, "", getExpiredCookieOptions());
    return response;
  } catch (error) {
    logServerError("Otter ID account link error", error);
    return NextResponse.json(
      { error: "Failed to link Google sign-in" },
      { status: 500 }
    );
  }
}
