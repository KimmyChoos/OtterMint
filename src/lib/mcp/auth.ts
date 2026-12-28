import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { AGENT_TOKEN_REGEX, hashAgentToken } from "@/lib/mcp/tokens";
import { isAgentScope, type AgentScope } from "@/lib/mcp/scopes";

export interface AuthenticatedAgent {
  tokenId: string;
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

/**
 * Extracts and validates a bearer Personal Access Token strictly from the
 * `Authorization: Bearer omt_...` header. Cookies are completely ignored.
 */
export async function authenticateMcpBearer(
  request: Request
): Promise<AuthenticatedAgent | null> {
  const header = request.headers.get("authorization");
  if (!header) return null;

  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match) return null;

  const rawToken = match[1];
  if (!AGENT_TOKEN_REGEX.test(rawToken)) return null;

  const tokenHash = hashAgentToken(rawToken);
  const rows = (await db.execute(
    sql`select * from resolve_agent_token(${tokenHash})`
  )) as unknown as ResolvedAgentTokenRow[];

  if (!rows || rows.length === 0) return null;
  const row = rows[0];

  const expiresDate =
    row.expires_at instanceof Date ? row.expires_at : new Date(row.expires_at);
  if (Number.isNaN(expiresDate.getTime()) || expiresDate.getTime() <= Date.now()) {
    return null;
  }

  const scopes = Array.isArray(row.scopes)
    ? row.scopes.filter(isAgentScope)
    : [];

  return {
    tokenId: row.id,
    userId: row.user_id,
    label: row.label,
    tokenPrefix: row.token_prefix,
    scopes,
    expiresAt: expiresDate.toISOString(),
  };
}
