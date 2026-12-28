import crypto from "crypto";
import { eq } from "drizzle-orm";
import { TOTP } from "otpauth";
import { sessions, users } from "@/lib/db/schema";
import type { WithUserTx } from "@/lib/db/with-user";
import { verifyPassword } from "@/lib/auth/password";
import { OTTER_ID_REAUTH_MAX_AGE_MS } from "@/lib/auth/otter-id";
import { decrypt } from "@/lib/crypto";
import {
  formatLockoutMessage,
  getLockoutState,
  isCurrentlyLocked,
  MAX_MFA_ATTEMPTS,
  MFA_LOCKOUT_MS,
} from "@/lib/auth/login-lockout";

export const ALLOWED_EXPIRY_DAYS = [7, 30, 90] as const;
export type AllowedExpiryDays = (typeof ALLOWED_EXPIRY_DAYS)[number];
export const DEFAULT_EXPIRY_DAYS: AllowedExpiryDays = 30;

export const AGENT_TOKEN_PREFIX = "omt_";
export const AGENT_TOKEN_REGEX = /^omt_[A-Za-z0-9_-]{32,128}$/;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value);
}

export function isAllowedExpiryDays(value: unknown): value is AllowedExpiryDays {
  return value === 7 || value === 30 || value === 90;
}

export function hashAgentToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function generateAgentToken(): {
  raw: string;
  tokenHash: string;
  tokenPrefix: string;
} {
  const raw = `${AGENT_TOKEN_PREFIX}${crypto.randomBytes(32).toString("base64url")}`;
  return {
    raw,
    tokenHash: hashAgentToken(raw),
    tokenPrefix: raw.slice(0, 12),
  };
}

export type ReauthResult =
  | { ok: true }
  | { ok: false; status: 400 | 401 | 403 | 404 | 429; error: string };

/**
 * Re-authenticates the owning user before issuing a new agent token.
 * Password accounts confirm with their password; Google-only accounts
 * (passwordHash === null) confirm via a fresh Otter ID prompt=login callback
 * stamped on `sessions.reauthenticatedAt` within the last 5 minutes.
 * When MFA is enabled, a valid 6-digit TOTP code is always required.
 */
export async function verifyOwnerReauth(
  tx: WithUserTx,
  userId: string,
  input: {
    password: unknown;
    code: unknown;
    sessionId: string | undefined;
    useOtterIdReauth?: boolean;
  }
): Promise<ReauthResult> {
  const useOtterIdReauth = input.useOtterIdReauth === true;

  if (
    !useOtterIdReauth &&
    (typeof input.password !== "string" || input.password.length === 0)
  ) {
    return { ok: false, status: 400, error: "Password is required" };
  }

  const userRows = useOtterIdReauth
    ? await tx
        .select({
          passwordHash: users.passwordHash,
          otterIdSub: users.otterIdSub,
          mfaEnabled: users.mfaEnabled,
          totpSecret: users.totpSecret,
        })
        .from(users)
        .where(eq(users.id, userId))
    : await tx
        .select({
          passwordHash: users.passwordHash,
          mfaEnabled: users.mfaEnabled,
          totpSecret: users.totpSecret,
        })
        .from(users)
        .where(eq(users.id, userId));

  const user = userRows[0] as
    | {
        passwordHash: string | null;
        otterIdSub?: string | null;
        mfaEnabled: boolean;
        totpSecret: string | null;
      }
    | undefined;

  if (!user) {
    return { ok: false, status: 404, error: "User not found" };
  }

  let preloadedSession:
    | {
        id: string;
        userId: string;
        reauthenticatedAt?: Date | null;
        mfaFailedAttempts: number;
        mfaLockedUntil: Date | null;
      }
    | undefined;

  if (useOtterIdReauth) {
    const otterIdSub = (user as { otterIdSub?: string | null }).otterIdSub;
    if (user.passwordHash || !otterIdSub) {
      return {
        ok: false,
        status: 400,
        error: "Enter your password to confirm token creation",
      };
    }
    if (!input.sessionId || !isValidUuid(input.sessionId)) {
      return { ok: false, status: 400, error: "Invalid session" };
    }
    const [session] = await tx
      .select({
        id: sessions.id,
        userId: sessions.userId,
        reauthenticatedAt: sessions.reauthenticatedAt,
        mfaFailedAttempts: sessions.mfaFailedAttempts,
        mfaLockedUntil: sessions.mfaLockedUntil,
      })
      .from(sessions)
      .where(eq(sessions.id, input.sessionId));

    if (!session || session.userId !== userId) {
      return { ok: false, status: 400, error: "Invalid session" };
    }
    if (
      !session.reauthenticatedAt ||
      Date.now() - new Date(session.reauthenticatedAt).getTime() >
        OTTER_ID_REAUTH_MAX_AGE_MS
    ) {
      return {
        ok: false,
        status: 403,
        error: "Confirm with Face ID or Google to continue",
      };
    }
    await tx
      .update(sessions)
      .set({ reauthenticatedAt: null })
      .where(eq(sessions.id, input.sessionId));
    preloadedSession = session;
  } else {
    if (!user.passwordHash) {
      return {
        ok: false,
        status: 400,
        error: "Confirm with Face ID or Google to continue",
      };
    }
    const passwordValid = await verifyPassword(
      input.password as string,
      user.passwordHash
    );
    if (!passwordValid) {
      return { ok: false, status: 401, error: "Incorrect password" };
    }
  }

  if (!user.mfaEnabled) {
    return { ok: true };
  }

  if (!input.sessionId || !isValidUuid(input.sessionId)) {
    return { ok: false, status: 400, error: "Invalid session" };
  }

  const session =
    preloadedSession ??
    (
      await tx
        .select({
          id: sessions.id,
          userId: sessions.userId,
          mfaFailedAttempts: sessions.mfaFailedAttempts,
          mfaLockedUntil: sessions.mfaLockedUntil,
        })
        .from(sessions)
        .where(eq(sessions.id, input.sessionId))
    )[0];

  if (!session || session.userId !== userId) {
    return { ok: false, status: 400, error: "Invalid session" };
  }

  if (isCurrentlyLocked(session.mfaLockedUntil)) {
    return {
      ok: false,
      status: 429,
      error: formatLockoutMessage(
        session.mfaLockedUntil!,
        "Too many MFA attempts."
      ),
    };
  }

  if (typeof input.code !== "string" || input.code.trim().length === 0) {
    return {
      ok: false,
      status: 403,
      error: "Verification code is required",
    };
  }

  if (!user.totpSecret) {
    return { ok: false, status: 401, error: "MFA is not configured" };
  }

  const secretBase32 = decrypt(user.totpSecret);
  const totp = new TOTP({ issuer: "OtterMint", secret: secretBase32 });
  const isValid = totp.validate({ token: input.code.trim(), window: 1 }) !== null;

  if (!isValid) {
    const lockoutState = getLockoutState({
      failedAttempts: session.mfaFailedAttempts,
      maxAttempts: MAX_MFA_ATTEMPTS,
      lockoutMs: MFA_LOCKOUT_MS,
    });

    await tx
      .update(sessions)
      .set({
        mfaFailedAttempts: lockoutState.failedAttempts,
        mfaLockedUntil: lockoutState.lockedUntil,
      })
      .where(eq(sessions.id, input.sessionId));

    if (lockoutState.isLocked && lockoutState.lockedUntil) {
      return {
        ok: false,
        status: 429,
        error: formatLockoutMessage(
          lockoutState.lockedUntil,
          "Too many MFA attempts."
        ),
      };
    }

    return { ok: false, status: 401, error: "Invalid verification code" };
  }

  await tx
    .update(sessions)
    .set({ mfaFailedAttempts: 0, mfaLockedUntil: null })
    .where(eq(sessions.id, input.sessionId));

  return { ok: true };
}
