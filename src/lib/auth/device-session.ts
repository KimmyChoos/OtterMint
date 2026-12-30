import { createHash } from "crypto";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  fetchOtterIdMemberStatus,
  type OtterIdMemberInfo,
} from "@/lib/auth/otter-id";
import { logAuthEvent } from "@/lib/logging";

export const DEVICE_KEY_REGEX = /^[0-9a-f]{64}$/;

export interface DeviceSessionRow {
  id: string;
  user_id: string;
  otter_id_sub: string;
  phone_name: string;
  created_at: Date | string;
  last_seen_at: Date | string;
}

export interface AuthenticatedDeviceSession {
  sessionId: string;
  userId: string;
  otterIdSub: string;
  phoneName: string;
  member: OtterIdMemberInfo;
}

interface LookupOtterIdRow {
  match_kind: "sub" | "email_collision";
  id: string;
  email: string;
  display_name: string;
  mfa_enabled: boolean;
  has_password: boolean;
  otter_id_sub: string | null;
}

export class DeviceSessionError extends Error {
  readonly status: number;

  constructor(message: string, status = 401) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

export function hashDeviceKey(rawKey: string): string {
  return createHash("sha256").update(rawKey, "utf8").digest("hex");
}

export function extractBearerToken(
  authorizationHeader: string | null
): string | null {
  if (!authorizationHeader) return null;
  const match = /^Bearer (\S+)$/.exec(authorizationHeader.trim());
  return match ? match[1] : null;
}

export function sanitizePhoneName(raw: unknown): string {
  if (typeof raw !== "string") return "iPhone";
  const collapsed = raw.replace(/\s+/g, " ").trim().slice(0, 60);
  return collapsed.length > 0 ? collapsed : "iPhone";
}

/**
 * Verifies a 64-hex Keychain DeviceKey by SHA-256 hash in `device_sessions`
 * and performs a live Otter ID household check on every request.
 *
 * Fail-closed semantics:
 * - Unknown / malformed key -> 401
 * - Inactive / removed member -> purges all sessions for that `sub` -> 401
 * - Otter ID unreachable -> 503 (never trusts cached local row alone)
 */
export async function authenticateDeviceKey(
  rawKey: string
): Promise<AuthenticatedDeviceSession> {
  if (!DEVICE_KEY_REGEX.test(rawKey)) {
    logAuthEvent({
      event: "auth.session_check",
      outcome: "denied",
      reason: "invalid_device_key",
      httpStatus: 401,
    });
    throw new DeviceSessionError("Invalid device key", 401);
  }

  const keyHash = hashDeviceKey(rawKey);
  const rows = (await db.execute(
    sql`select * from lookup_device_session(${keyHash})`
  )) as unknown as DeviceSessionRow[];

  const row = rows[0];
  if (!row) {
    logAuthEvent({
      event: "auth.session_check",
      outcome: "denied",
      reason: "unknown_device_key",
      httpStatus: 401,
    });
    throw new DeviceSessionError("Session not found", 401);
  }

  const memberResult = await fetchOtterIdMemberStatus(row.otter_id_sub);
  if (memberResult.status === "inactive") {
    await revokeSubSessions(row.otter_id_sub);
    logAuthEvent({
      event: "auth.session_check",
      outcome: "denied",
      reason: "member_revoked",
      httpStatus: 401,
    });
    throw new DeviceSessionError("Session revoked", 401);
  }

  if (memberResult.status === "unreachable") {
    logAuthEvent({
      event: "auth.session_check",
      outcome: "error",
      reason: "otter_id_unreachable",
      httpStatus: 503,
    });
    throw new DeviceSessionError("Identity service unavailable", 503);
  }

  // Re-verify the session was not revoked while the Otter ID call was in flight.
  const confirmRows = (await db.execute(
    sql`select * from lookup_device_session(${keyHash})`
  )) as unknown as DeviceSessionRow[];
  if (!confirmRows[0] || confirmRows[0].id !== row.id) {
    logAuthEvent({
      event: "auth.session_check",
      outcome: "denied",
      reason: "session_revoked_concurrently",
      httpStatus: 401,
    });
    throw new DeviceSessionError("Session revoked", 401);
  }

  await db.execute(sql`select touch_device_session(${row.id})`);

  return {
    sessionId: row.id,
    userId: row.user_id,
    otterIdSub: row.otter_id_sub,
    phoneName: row.phone_name,
    member: memberResult.member,
  };
}

/**
 * Resolves an Otter ID subject strictly by `otter_id_sub`.
 * Never merges or auto-links existing passworded accounts by matching email.
 */
export async function resolveOrCreateOtterIdUser(
  sub: string,
  member: OtterIdMemberInfo,
  fallbackName?: string
): Promise<
  | { kind: "ok"; userId: string; email: string; displayName: string }
  | { kind: "conflict" }
  | { kind: "invalid" }
> {
  if (!member.active || !member.email) {
    return { kind: "invalid" };
  }

  const email = member.email;
  const displayName = (
    member.name ??
    fallbackName ??
    email.split("@")[0] ??
    "Member"
  ).slice(0, 80);

  const existing = (await db.execute(
    sql`select * from lookup_user_for_otter_id(${sub}, ${email})`
  )) as unknown as LookupOtterIdRow[];
  const match = existing[0];

  if (match?.match_kind === "email_collision") {
    return { kind: "conflict" };
  }

  if (match?.match_kind === "sub") {
    return {
      kind: "ok",
      userId: match.id,
      email: match.email,
      displayName: match.display_name,
    };
  }

  const created = (await db.execute(
    sql`select * from create_otter_id_user(${sub}, ${email}, ${displayName}, ${new Date().toISOString()}::timestamptz)`
  )) as unknown as { id: string; email: string; display_name: string }[];

  if (!created[0]) {
    return { kind: "invalid" };
  }

  return {
    kind: "ok",
    userId: created[0].id,
    email: created[0].email,
    displayName: created[0].display_name,
  };
}

export async function createDeviceSessionRecord(input: {
  userId: string;
  otterIdSub: string;
  deviceKey: string;
  phoneName: string;
}): Promise<{ id: string; createdAt: string }> {
  const keyHash = hashDeviceKey(input.deviceKey);
  const rows = (await db.execute(
    sql`select * from upsert_device_session(${input.userId}, ${input.otterIdSub}, ${keyHash}, ${input.phoneName})`
  )) as unknown as { id: string; created_at: Date | string }[];
  const row = rows[0];
  return {
    id: row.id,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

export async function deleteDeviceSessionRecord(
  sessionId: string,
  userId: string
): Promise<boolean> {
  const rows = (await db.execute(
    sql`select delete_device_session(${sessionId}, ${userId}) as deleted`
  )) as unknown as { deleted: boolean }[];
  return rows[0]?.deleted === true;
}

export async function revokeSubSessions(sub: string): Promise<number> {
  if (!sub) return 0;
  const rows = (await db.execute(
    sql`select revoke_device_sessions_by_sub(${sub}) as removed`
  )) as unknown as { removed: number }[];
  return Number(rows[0]?.removed ?? 0);
}
