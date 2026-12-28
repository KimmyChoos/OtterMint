import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  createSession,
  MFA_PENDING_DURATION_MS,
  SESSION_DURATION_MS,
} from "@/lib/auth/session";
import {
  OTTER_ID_STATE_TTL_MS,
  sealCookiePayload,
  type OtterIdLinkCookiePayload,
  type OtterIdMemberInfo,
} from "@/lib/auth/otter-id";

interface LookupOtterIdRow {
  match_kind: "sub" | "email_collision";
  id: string;
  email: string;
  display_name: string;
  mfa_enabled: boolean;
  has_password: boolean;
  otter_id_sub: string | null;
}

export type OtterIdLoginOutcome =
  | { kind: "error"; code: "otter_id_failed" | "account_conflict" }
  | { kind: "link_required"; email: string; linkToken: string; redirect: string }
  | { kind: "mfa_required"; pendingSessionId: string; redirect: string }
  | { kind: "authenticated"; sessionId: string; userId: string; redirect: string };

/**
 * Shared login completion for both OIDC authorization-code callbacks and inline
 * platform passkey authentication. Never auto-links password accounts by email,
 * and always preserves MFA enforcement when enabled.
 */
export async function completeOtterIdLogin(input: {
  sub: string;
  member: OtterIdMemberInfo;
  redirect: string;
}): Promise<OtterIdLoginOutcome> {
  if (!input.member.active || !input.member.email) {
    return { kind: "error", code: "otter_id_failed" };
  }

  const memberEmail = input.member.email;
  const memberName = input.member.name ?? memberEmail.split("@")[0] ?? "Member";

  const rows = (await db.execute(
    sql`select * from lookup_user_for_otter_id(${input.sub}, ${memberEmail})`
  )) as unknown as LookupOtterIdRow[];
  const match = rows[0];

  if (match && match.match_kind === "email_collision") {
    if (match.otter_id_sub !== null) {
      return { kind: "error", code: "account_conflict" };
    }
    const linkToken = sealCookiePayload<OtterIdLinkCookiePayload>({
      sub: input.sub,
      email: match.email,
      targetUserId: match.id,
      redirect: input.redirect,
      exp: Date.now() + OTTER_ID_STATE_TTL_MS,
    });
    return {
      kind: "link_required",
      email: match.email,
      linkToken,
      redirect: input.redirect,
    };
  }

  let userId: string;
  let mfaEnabled: boolean;
  if (match && match.match_kind === "sub") {
    userId = match.id;
    mfaEnabled = match.mfa_enabled;
  } else {
    const createdRows = (await db.execute(
      sql`select * from create_otter_id_user(${input.sub}, ${memberEmail}, ${memberName}, ${new Date().toISOString()}::timestamptz)`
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
    return {
      kind: "mfa_required",
      pendingSessionId,
      redirect: input.redirect,
    };
  }

  const sessionId = await createSession(userId);
  return {
    kind: "authenticated",
    sessionId,
    userId,
    redirect: input.redirect,
  };
}

export { MFA_PENDING_DURATION_MS, SESSION_DURATION_MS };
