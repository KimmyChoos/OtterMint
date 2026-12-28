import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  fetchOtterIdMember,
  isOtterIdEnabled,
  verifyOtterIdMcpAccessToken,
} from "@/lib/auth/otter-id";
import { AGENT_TOKEN_REGEX, hashAgentToken } from "@/lib/mcp/tokens";
import { isAgentScope, type AgentScope } from "@/lib/mcp/scopes";

export interface AuthenticatedAgent {
  tokenId: string | null;
  oauthClientId?: string;
  rateLimitKey: string;
  userId: string;
  label: string;
  tokenPrefix: string;
  scopes: AgentScope[];
  expiresAt: string;
}

interface ResolvedAgentTokenRow {
  id: string;
  user_id: string;
  label: string;
  token_prefix: string;
  scopes: string[];
  expires_at: Date | string;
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

/**
 * Extracts and validates a bearer token strictly from the `Authorization: Bearer`
 * header. Cookies are completely ignored. Accepts either `omt_` Personal Access
 * Tokens or (when Otter ID is configured) short-lived Otter ID `at+jwt` tokens.
 */
export async function authenticateMcpBearer(
  request: Request
): Promise<AuthenticatedAgent | null> {
  const header = request.headers.get("authorization");
  if (!header) return null;

  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match) return null;

  const rawToken = match[1];
  if (rawToken.startsWith("omt_")) {
    if (!AGENT_TOKEN_REGEX.test(rawToken)) return null;

    const tokenHash = hashAgentToken(rawToken);
    const rows = (await db.execute(
      sql`select * from resolve_agent_token(${tokenHash})`
    )) as unknown as ResolvedAgentTokenRow[];

    if (!rows || rows.length === 0) return null;
    const row = rows[0];

    const expiresDate =
      row.expires_at instanceof Date
        ? row.expires_at
        : new Date(row.expires_at);
    if (
      Number.isNaN(expiresDate.getTime()) ||
      expiresDate.getTime() <= Date.now()
    ) {
      return null;
    }

    const scopes = Array.isArray(row.scopes)
      ? row.scopes.filter(isAgentScope)
      : [];

    return {
      tokenId: row.id,
      rateLimitKey: row.id,
      userId: row.user_id,
      label: row.label,
      tokenPrefix: row.token_prefix,
      scopes,
      expiresAt: expiresDate.toISOString(),
    };
  }

  if (!isOtterIdEnabled() || rawToken.split(".").length !== 3) {
    return null;
  }

  const verified = await verifyOtterIdMcpAccessToken(rawToken);
  if (!verified) return null;

  const existingRows = (await db.execute(
    sql`select * from lookup_user_for_otter_id(${verified.sub}, ${null})`
  )) as unknown as LookupOtterIdRow[];

  let userId: string | null = null;
  if (existingRows?.[0]?.match_kind === "sub") {
    userId = existingRows[0].id;
  } else {
    const member = await fetchOtterIdMember(verified.sub);
    if (!member.active || !member.email) {
      return null;
    }
    const collisionRows = (await db.execute(
      sql`select * from lookup_user_for_otter_id(${verified.sub}, ${member.email})`
    )) as unknown as LookupOtterIdRow[];
    const matchRow = collisionRows?.[0];
    if (matchRow?.match_kind === "sub") {
      userId = matchRow.id;
    } else if (matchRow?.match_kind === "email_collision") {
      // Never auto-link an existing password-based account by email alone.
      return null;
    } else {
      const created = (await db.execute(
        sql`select * from create_otter_id_user(${verified.sub}, ${member.email}, ${member.name ?? "Member"}, ${new Date().toISOString()}::timestamptz)`
      )) as unknown as { id: string }[];
      userId = created?.[0]?.id ?? null;
    }
  }

  if (!userId) return null;

  return {
    tokenId: null,
    oauthClientId: verified.clientId,
    rateLimitKey: `oidc:${userId}:${verified.clientId}`,
    userId,
    label: `Otter ID (${verified.clientId})`,
    tokenPrefix: `oid_${verified.clientId.slice(0, 8)}`,
    scopes: verified.scopes,
    expiresAt: new Date(verified.exp * 1000).toISOString(),
  };
}
