# Add Otter ID sign-in (Google and Face ID passkeys) and MCP OAuth access

This ExecPlan is a living document. The sections `Progress`, `Surprises & Discoveries`, `Decision Log`, and `Outcomes & Retrospective` must be kept up to date as work proceeds. This document is maintained in accordance with `docs/PLANS.md` from the repository root.

## Purpose / Big Picture

After this change, household members can sign in to OtterMint with Google or a Face ID passkey through a shared self-hosted OpenID Connect (OIDC) authorization server (Otter ID), instead of managing separate passwords or pasting 90-day bearer tokens into assistant configuration files. OpenID Connect is a standard sign-in layer built on OAuth 2.0/2.1 that lets OtterMint confirm who someone is with signed JSON Web Tokens (JWTs) without handling Google credentials itself. A passkey is a phishing-resistant device key unlocked by Face ID or Touch ID and managed by Otter ID.

Existing email-and-password accounts keep working, existing `omt_` Personal Access Tokens on `/api/mcp` keep working for coding agents, and existing OtterMint TOTP multi-factor authentication (MFA) stays enforced after an Otter ID sign-in whenever enabled on that account. To prevent account takeover via unverified email registration, OtterMint never links an existing password-based account merely because the email address matches; instead, it prompts for the existing OtterMint password (and MFA code if enabled) once and then binds the account permanently by Otter ID's immutable `sub` identifier. New household members with no existing OtterMint row are provisioned automatically on their first Otter ID sign-in or first consented `/api/mcp` read.

You can see it working locally by starting Otter ID, OtterMint, and a disposable Postgres 17 database with synthetic accounts: visiting `/login` displays Continue with Google and Sign in with Face ID / Passkey alongside the password form, a new household member signs in with zero password setup, an existing password account hits the one-time password-linking screen instead of auto-linking, and `/api/mcp` accepts short-lived `at+jwt` access tokens after verifying signature, issuer, exact audience, scopes, and live revocation status with Otter ID while still accepting `omt_` tokens.

## Progress

- [x] (2026-12-28 04:45Z) Confirmed OtterID passkey support, direct Google redirect (`method=google`), and confidential member lookup (`GET /api/household/member/:sub` returning `email` and `name`).
- [x] (2026-12-28 04:45Z) Installed OtterMint dependencies cleanly and verified baseline unit tests (`751/751` passed).
- [x] (2026-12-28 04:46Z) Updated `src/lib/db/schema.ts` and authored journaled migration `drizzle/0018_otter_id_auth.sql` with constraints and `SECURITY DEFINER` pre-auth functions.
- [x] (2026-12-28 04:47Z) Implemented `src/lib/auth/otter-id.ts`, browser OIDC routes (`config`, `start`, `callback`, `link`), middleware allowlist (preserving CSRF origin checks on `link`), and passwordless re-authentication support.
- [x] (2026-12-28 04:48Z) Extended `/api/mcp`, `src/lib/mcp/auth.ts`, `src/lib/mcp/activity.ts`, `src/lib/mcp/idempotency.ts`, `src/lib/mcp/registry.ts`, and `src/lib/mcp/server.ts` for dual `omt_` PAT and Otter ID `at+jwt` bearer authentication.
- [x] (2026-12-28 04:49Z) Updated `/login`, `/register`, `/settings/profile`, `/settings/agent-access`, `.env.example`, and `SECURITY.md`.
- [x] (2026-12-28 04:57Z) Added unit tests, extended `src/__tests__/rls-isolation.test.ts` for migration `0018`, ran full checks (`tsc`, `lint`, `test`, production `build`, `npm audit`), disposable Postgres 17 RLS tests (`62/62`), cross-service end-to-end tests (`9/9`), and phone/desktop WebAuthn passkey visual verification (`14/14`).

## Surprises & Discoveries

- `users.password_hash` is currently `NOT NULL` in `src/lib/db/schema.ts`, and `verifyOwnerReauth`, `DELETE /api/auth/delete-account`, and password updates all assume a password exists. Making `password_hash` nullable requires a table-level `CHECK (password_hash IS NOT NULL OR otter_id_sub IS NOT NULL)` constraint and a recent-re-auth timestamp on `sessions` (`reauthenticated_at`) so Google-only accounts can still confirm sensitive actions.
- `agent_token_events.token_id` and `agent_mutation_receipts.token_id` have `NOT NULL` foreign keys to `agent_tokens(id)`. Delegated Otter ID `at+jwt` requests have no `agent_tokens` row, so both columns become nullable alongside a new `oauth_client_id` text column guarded by `CHECK (token_id IS NOT NULL OR oauth_client_id IS NOT NULL)`.
- Existing Vitest tests (`src/__tests__/agent-tokens-routes.test.ts`, `src/__tests__/delete-account.test.ts`, `src/__tests__/agent-access-page.test.tsx`) assert exact mock queue ordering and default behaviors when `useOtterIdReauth` or `hasPassword` are omitted; keeping default password paths unchanged preserves backward compatibility.
- `@better-auth/oauth-provider@1.7.32` omits `email`, `email_verified`, and `name` from the issued `id_token` by design. `verifyOtterIdToken` therefore verifies `{ sub, owner }` (signature, issuer, audience, nonce, expiry), and `GET /api/auth/otter-id/callback` reads the authoritative `email` and `name` exclusively from Otter ID's Basic-auth-protected `GET /api/household/member/:sub` endpoint.
- `@better-auth/oauth-provider@1.7.32` also requires HTTPS redirect URIs for `applicationType: "web"` clients even on loopback unless `allowInsecureRedirectUri` returns `true`; Otter ID now allows HTTP redirect URIs strictly when both Otter ID's `baseURL` and the client redirect URI are loopback hosts.

## Decision Log

- Decision: Keep Otter ID completely optional and disabled unless `OTTER_ID_URL` and `OTTERMINT_OIDC_CLIENT_SECRET` (plus a valid canonical public origin) are configured.
  Rationale: Local development, CI, and existing deployments continue working identically with no new required secrets.
- Decision: Never auto-link an existing password-based OtterMint user by email match alone; require one-time password (+ MFA if enabled) verification via `POST /api/auth/otter-id/link`.
  Rationale: OtterMint registration does not verify email ownership, so an attacker on the network could pre-register a household member's email address.
- Decision: Keep MFA verification enforced after Otter ID sign-in whenever `users.mfa_enabled` is true.
  Rationale: Preserves existing account security until the household owner explicitly chooses otherwise.
- Decision: Support both `method=google` (direct bounce to Google) and `method=passkey` (1-tap Face ID / Touch ID passkey prompt in Otter ID) from `/login` and `/register`.
  Rationale: Matches the owner's request for fast Google sign-in and ecosystem-wide Face ID while keeping Otter ID strictly a shared backend service.
- Decision: Never put email addresses in `at+jwt` MCP access tokens; look up member email/name only via Otter ID's Basic-auth-protected `GET /api/household/member/:sub` endpoint when provisioning a brand-new user on first MCP access.
  Rationale: Minimizes PII in bearer JWTs while letting a new household member ask Otter about finances without manually opening OtterMint in a browser first.

## Outcomes & Retrospective

Completed locally with zero new runtime npm dependencies in OtterMint:

- `npx tsc --noEmit` passed with 0 errors and `npm run lint` passed with 0 errors (1 pre-existing warning in `src/lib/sync-holdings.ts`).
- `npm test` passed `757/757` unit tests across 73 test files (including `src/__tests__/otter-id-auth.test.ts`, `6/6`).
- `PLAID_ENV=production npm run build` succeeded (`49/49` pages built cleanly).
- Real disposable Postgres 17 forced-RLS verification (`src/__tests__/rls-isolation.test.ts`) passed `62/62` tests after applying journaled migrations `0000` through `0018`, verifying `users_auth_factor_present`, `lookup_user_for_otter_id`, `create_otter_id_user` (`EMAIL_COLLISION`), `link_user_otter_id`, `PUBLIC` execute revocations, and forced RLS isolation of `oauth_client_id` records.
- Real cross-service end-to-end integration passed `9/9` checks against fake Google, OtterID, Otter home server (`notes` and `ottermint` plugins), production-built OtterMint standalone server, and Postgres 17 `app_user` forced RLS.
- Phone (`390×844`) and desktop (`1440×900`) headless Chromium visual verification with a CTAP2 resident-key user-verified WebAuthn virtual authenticator passed `14/14` steps with zero page errors and zero horizontal overflow, proving one-time password linking, Connected status in Profile, Otter ID entries in Agent Access activity, passkey registration on OtterID `/account`, and 1-tap Face ID passkey sign-in back into OtterMint's dashboard.
- Pre-existing `npm audit --omit=dev --audit-level=high` reported 11 transitive advisories in `next@16.2.7`, `postcss`, `sharp`, and `source-map-js`; no new dependencies were added by this work.

Live rollout (pushing, opening a PR, taking an encrypted production Postgres backup, running migration `0018`, and configuring Otter ID environment variables) remains intentionally gated on explicit user approval.

## Context and Orientation

OtterMint is a Next.js 16 (App Router) + React 19 + Drizzle ORM + Postgres 17 personal finance application. Row-Level Security (RLS) is forced on every user-owned table using the non-superuser `app_user` role and the `app.current_user_id` session setting (configured per transaction in `src/lib/db/with-user.ts`). Pre-authentication flows (before a session identifies the user) must use narrow `SECURITY DEFINER` Postgres functions (`SET search_path = public`, revoked from `PUBLIC`, `anon`, and `authenticated`, granted only to `app_user`).

Schema changes MUST go through journaled Drizzle SQL migrations (`npm run db:generate` plus hand-written RLS/constraint SQL) and MUST be applied with `npm run db:migrate`. Never run `npm run db:push`, which silently drops hand-written policies and functions.

The key files touched by this plan are `src/lib/db/schema.ts`, `drizzle/0018_otter_id_auth.sql`, `src/lib/auth/otter-id.ts`, `src/middleware.ts`, `src/app/api/auth/otter-id/{config,start,callback,link}/route.ts`, `src/app/api/auth/{login,me,delete-account}/route.ts`, `src/lib/mcp/{auth,tokens,activity,idempotency,registry,server}.ts`, `src/app/api/mcp/route.ts`, `src/app/api/agent-tokens/route.ts`, `src/app/login/page.tsx`, `src/app/register/page.tsx`, `src/app/settings/{profile,agent-access}/page.tsx`, `.env.example`, and `SECURITY.md`.

## Plan of Work

First, install dependencies and run baseline tests. Second, modify `src/lib/db/schema.ts` to add `users.otter_id_sub`, `users.otter_id_linked_at`, nullable `users.password_hash`, `sessions.reauthenticated_at`, and nullable `token_id` plus `oauth_client_id` on `agent_token_events` and `agent_mutation_receipts`. Generate migration `0018` with Drizzle Kit and append the three `CHECK` constraints plus the three `SECURITY DEFINER` functions (`lookup_user_for_otter_id`, `create_otter_id_user`, `link_user_otter_id`) with strict privilege revocations.

Third, create `src/lib/auth/otter-id.ts` containing dynamic environment parsing, AES-256-GCM encrypted short-lived cookie helpers (`otter_id_oauth` and `otter_id_link_pending`), PKCE S256 generation, `jose`-based remote JWKS verification for ID tokens and `at+jwt` MCP access tokens, confidential-client member lookup, and fail-closed `POST /api/grants/check` verification.

Fourth, add the four browser OIDC routes (`config`, `start`, `callback`, `link`), allowlist them in `src/middleware.ts` (keeping `POST /api/auth/otter-id/link` protected by the existing CSRF origin check), and update login, profile, agent-token issuance, and account deletion so Google-only users never crash password checks and can re-authenticate with a fresh Otter ID `prompt=login` callback valid for five minutes.

Fifth, update `/api/mcp` and its helper modules to accept either `omt_` Personal Access Tokens or 3-segment Otter ID `at+jwt` bearer tokens, verifying signature, issuer, exact audience, scope filtering, and live revocation status on every request, while refusing to auto-link any email collision.

Sixth, update the UI pages and documentation using existing design tokens, keeping all strings free of private hostnames or household details.

## Concrete Steps

All commands run from the `OtterMint` repository root unless noted otherwise:

    npm ci --registry=https://registry.npmjs.org/
    npm test
    npm run db:generate -- --name otter_id_auth
    npx tsc --noEmit
    npm run lint
    PLAID_ENV=production npm run build
    npm audit --omit=dev --audit-level=high

For real Postgres 17 RLS verification, launch a disposable `postgres:17-alpine` container bound to `127.0.0.1:55432`, run `npm run db:migrate` as superuser, set a test password on `app_user`, and run:

    RLS_TEST_DATABASE_URL=postgresql://app_user:app_test_pw@127.0.0.1:55432/ottermint RLS_TEST_SUPERUSER_URL=postgresql://postgres:postgres@127.0.0.1:55432/ottermint npx vitest run src/__tests__/rls-isolation.test.ts

Remove the disposable container after testing completes.

## Validation and Acceptance

Acceptance requires all of the following observable behaviors:

1. `npx tsc --noEmit`, `npm run lint`, `npm test`, `PLAID_ENV=production npm run build`, and `npm audit --omit=dev --audit-level=high` all succeed cleanly.
2. On disposable Postgres 17, `npm run db:migrate` applies `0000` through `0018`, `src/__tests__/rls-isolation.test.ts` passes all checks including `users_auth_factor_present`, `lookup_user_for_otter_id`, `create_otter_id_user` (`EMAIL_COLLISION`), `link_user_otter_id`, privilege revocations on `PUBLIC`/`anon`/`authenticated`, and forced RLS isolation of `oauth_client_id` rows in `agent_token_events` and `agent_mutation_receipts`.
3. Cross-service end-to-end tests prove: unlisted Google accounts create zero rows; a new household member gets an isolated space and auto-provisioned OtterMint account on first consented finance read; an existing password account hits the one-time password link prompt instead of auto-linking; wrong-account consent, revoked grants, revoked JTIs, wrong audience, expired tokens, and removed household members are rejected; `omt_` PATs continue working; and already-paired Otter phones keep serving notes if Otter ID is stopped.
4. Phone (390×844) and desktop (1440×900) captures confirm zero horizontal overflow, clean layout for Continue with Google, Sign in with Face ID / Passkey, one-time linking, Connected status in Profile, and Otter ID entries in Agent Access activity.

## Idempotence and Recovery

Migration `0018_otter_id_auth.sql` is additive and uses `CREATE OR REPLACE FUNCTION` for all definers; existing `users`, `sessions`, `agent_tokens`, `agent_token_events`, and `agent_mutation_receipts` rows remain valid without backfilling. Before applying migration `0018` in production, take an encrypted database backup. Disabling Otter ID requires only unsetting `OTTER_ID_URL` and `OTTERMINT_OIDC_CLIENT_SECRET`, which immediately restores password-only and `omt_`-only operation without reverting schema changes.

## Artifacts and Notes

End-to-end reports and visual verification captures are kept local outside this repository under the active task workdirectory (`artifacts/e2e/` and `artifacts/ui/ottermint/`).

## Interfaces and Dependencies

Environment variables (all optional): `OTTER_ID_URL` (public issuer base URL), `OTTER_ID_INTERNAL_URL` (optional server-to-server base URL defaulting to `OTTER_ID_URL`), `OTTERMINT_OIDC_CLIENT_ID` (defaults to `ottermint-web`), `OTTERMINT_OIDC_CLIENT_SECRET` (confidential client secret for Basic auth), and `OTTERMINT_PUBLIC_URL` (canonical public origin for `redirect_uri` and MCP `aud`; falls back to `PLAID_REDIRECT_URI` origin in production or `http://localhost:3000` in non-production). Uses the already-installed `jose` package (`^6.2.3`) and Node built-in `crypto`; adds zero new runtime npm dependencies.

## Headless v2 Update (Silent SSO, Inline Platform Passkeys, Connected Apps)

Updated the integration so the identity provider needs zero web portal UI: `/login` performs a one-time silent `prompt=none` SSO check (skipped after explicit sign-out `?logged_out=1`), all Face ID / Touch ID passkey registration, removal, sign-in, and device lock prompts run inline through confidential backend routes (`/api/auth/otter-id/passkeys/*`) enforcing `authenticatorAttachment: "platform"` and `userVerification: "required"`, and connected Otter apps are toggled inline in `/settings/profile` via `/api/auth/otter-id/grants`. `AppLockGate` in `src/app/layout.tsx` enforces optional Face ID lock on protected routes when enabled on a device.
