# OtterMint Security Policy

## Encryption

### Data in Transit
- All client-server communication is encrypted via TLS 1.2+
- HSTS headers enforce HTTPS with a 2-year max-age
- Database connections require SSL (`sslmode=require`)

### Data at Rest
- Plaid access tokens: AES-256-GCM authenticated encryption with per-token random IVs
- User passwords: bcrypt with cost factor 12
- Database hosted on NAS-hosted Postgres 17 per [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) (older docs previously referenced Supabase; verify the live deployment environment directly).

## Authentication & Access Control

### User Authentication
- Session-based authentication with cryptographically random UUIDs
- HttpOnly, Secure, SameSite=Lax cookies
- 30-day sliding session expiry
- Login lockout after repeated failed password attempts
- MFA lockout after repeated failed verification attempts
- TOTP-based multi-factor authentication (MFA) available
- Optional Otter ID OpenID Connect sign-in (Google and WebAuthn Face ID passkeys) with PKCE S256, AES-256-GCM encrypted short-lived state cookies, `users_auth_factor_present` constraint (`password_hash` or `otter_id_sub` required), mandatory password (+ MFA if enabled) verification before linking any existing password account (never auto-linked by email), MFA preserved after OIDC login when enabled, and 5-minute fresh `prompt=login` re-authentication for passwordless account actions

### Access Control
- All data is scoped to authenticated users via explicit `userId` filters in application queries (required even under RLS because household group-read policies permit cross-member reads on `accounts`, `manual_accounts`, `plaid_items`, and `users`)
- Journaled migrations (`drizzle/0008_rls_full_rollout.sql` through `0018_otter_id_auth.sql`) define `app_user` (`NOSUPERUSER`, `NOBYPASSRLS`), forced RLS policies, and narrow `SECURITY DEFINER` pre-auth functions, verified against disposable Postgres 17 via `src/__tests__/rls-isolation.test.ts`. Live production runtime role configuration (`app_user` / `NOBYPASSRLS`) and applied policies must still be verified directly on the host before enabling `/api/mcp` (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) §5.6).
- `PUBLIC` (and Supabase `anon` / `authenticated` roles where present) are revoked from application tables, sequences, `resolve_agent_token(text)`, `lookup_user_for_otter_id(text, text)`, `create_otter_id_user(text, text, text, timestamptz)`, and `link_user_otter_id(uuid, text)`
- Role-based access for groups (owner/member)
- Plaid OAuth tokens for financial institution access
- Share links provide separate, read-only human access with optional expiration
- Scoped agent access (`/api/mcp`, disabled by default behind `MCP_ENABLED` and `MCP_WRITES_ENABLED`) uses bearer-only `omt_` Personal Access Tokens (32 random bytes, shown once, only SHA-256 digest stored, fixed 7/30/90-day expiry, password + MFA re-auth on issuance, immediate revocation, metadata-only activity log, no cookie fallback) and optionally short-lived Otter ID `at+jwt` access tokens verified against Otter ID JWKS (`iss`, exact `aud`, `scope`, and live fail-closed `POST /api/grants/check` revocation check, refusing email collisions on unlinked password accounts)

## Vulnerability Management

### Dependency Scanning
- `npm audit` runs on every PR and weekly via GitHub Actions
- Production dependencies audited at `high` severity level
- Dependencies updated and patched on a regular basis

### End-of-Life Software
- Node.js and framework versions are monitored and updated
- EOL dependencies are flagged during audit scans

## Data Handling

### Collection
- User consent is collected at registration before any data processing
- Financial data is retrieved via Plaid's secure API
- Only data necessary for dashboard display is stored

### Retention
- Data retained while account is active
- Account deletion permanently removes all user data (cascade delete)
- Sessions expire after 30 days of inactivity

### Deletion
- Users can delete their account via Settings, which:
  - Revokes Plaid access tokens
  - Cascade-deletes all associated data (accounts, transactions, holdings, snapshots)
  - Clears all sessions

## Incident Response

If a security vulnerability is discovered:
1. Assess scope and impact
2. Revoke compromised credentials (Plaid tokens, encryption keys)
3. Notify affected users
4. Patch and deploy fix
5. Post-incident review

## Audit Log

Security audit history is tracked in [docs/security-audit-2026-03-11.md](docs/security-audit-2026-03-11.md) and [docs/security-audit-2026-06-04.md](docs/security-audit-2026-06-04.md).

## Contact

Security inquiries: justin.k.choo@gmail.com
