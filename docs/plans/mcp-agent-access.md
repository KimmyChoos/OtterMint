# Scoped agent access for OtterMint via `/api/mcp`

This ExecPlan is a living document. The sections `Progress`, `Surprises & Discoveries`, `Decision Log`, and `Outcomes & Retrospective` must be kept up to date as work proceeds.

This document is maintained in accordance with `docs/PLANS.md` in the OtterMint repository.

## Purpose / Big Picture

After this change, an OtterMint user can connect local AI agents (such as Codex, T3 Code, or Claude Code) directly to OtterMint over private HTTPS / Tailscale using a remote Streamable HTTP Model Context Protocol (MCP) server hosted at `/api/mcp`. Instead of handing out a browser session cookie or expanding read-only human share links (`/shared/[token]`), the user creates individually revocable Personal Access Tokens (PATs) prefixed with `omt_` inside **Settings → Agent Access**. Each token is shown once, stored only as a SHA-256 digest, expires after 7, 30 (default), or 90 days, and carries explicit per-domain permissions across twelve financial domains.

The MCP server defaults to disabled (`MCP_ENABLED` unset) and writes default to disabled (`MCP_WRITES_ENABLED` unset), allowing a staged rollout: read access first, then write access after verification. When enabled, a client calling `tools/list` sees only the tools authorized by its token and server write flag, and every direct `tools/call` invocation is independently re-authorized server-side and logged in an owner-scoped metadata-only activity log (tool name, outcome, timestamp, request ID — never credentials, arguments, or financial payloads).

Existing human share links remain completely separate and read-only. Browser routes, `getUserId()`, and session-cookie authentication remain unchanged.

## Progress

- [x] (2026-12-27 07:45Z) Audited repository structure, API routes, `drizzle/0008_rls_full_rollout.sql`, migrations `0000`–`0016`, `src/middleware.ts`, `src/lib/rate-limit.ts`, and `notes.md`.
- [x] (2026-12-27 07:46Z) Bootstrapped dependencies (`npm ci`, baseline `npm test`: 65 passed | 2 skipped, 712 passed | 49 skipped; installed `@modelcontextprotocol/sdk@^1.32.3` and `zod@^4.6.7`). Verified SDK `zod-compat` supports Zod v4 natively.
- [x] (2026-12-27 07:48Z) Phase 1: Implemented `src/lib/mcp/scopes.ts`, `src/lib/mcp/config.ts`, `src/lib/mcp/tokens.ts`; updated `src/lib/db/schema.ts` with `agent_tokens`, `agent_token_events`, and `agent_mutation_receipts`; generated journaled migration `drizzle/0017_thankful_roughhouse.sql` (never `db:push`) and appended CHECK constraints, `PUBLIC`/`anon`/`authenticated` revocations, `app_user` grants, forced owner-only RLS policies, and `resolve_agent_token(text)`.
- [x] (2026-12-27 07:50Z) Phase 2: Added exact `"/api/mcp"` bypass in `src/middleware.ts` and `mcpIp`/`mcpToken`/`agentTokenCreate` policies in `src/lib/rate-limit.ts`; extracted 9 shared services under `src/lib/services/` and wired all 15 corresponding browser API routes; built `src/lib/mcp/auth.ts`, `activity.ts`, `idempotency.ts`, `registry.ts` (22 read + 9 write tools), `server.ts` (`ottermint://access` resource + filtered tools), and `src/app/api/mcp/route.ts`.
- [x] (2026-12-27 07:51Z) Phase 3: Implemented session-only `/api/agent-tokens` and `/api/agent-tokens/[id]`, linked **Agent Access** from `src/components/auth/AvatarMenu.tsx`, and built `src/app/settings/agent-access/page.tsx` with responsive design and wrapped code snippets.
- [x] (2026-12-27 07:53Z) Phase 4 (code, tests, RLS, audit, docs): Added unit, route, security, MCP SDK client, service-guardrail, and UI tests; updated `cross-spawn` from `7.0.6` to `7.1.2` within `@modelcontextprotocol/sdk`'s `^7.0.5` range (zero advisories from `@modelcontextprotocol/sdk` or `zod`); enforced required `expectedSavedAt` on `save_fire_plan`; extended and ran `src/__tests__/rls-isolation.test.ts` against disposable `postgres:17` (59/59 passed); updated `.env.example`, `docs/DEPLOYMENT.md`, `SECURITY.md`, and `docs/information-security-policy.md`.
- [x] (2026-12-27 07:55Z) Phase 4 (final UI recapture & verification): Rebuilt standalone app (`PLAID_ENV=sandbox npm run build`), recaptured mock-data screenshots at `390×844` and `1440×900` (including offscreen `Household: Read` before/after views and wrapped setup snippets), verified zero horizontal overflow, zero clipping, zero blocked requests, and zero page errors, and wrote `../artifacts/ui/comparison.html`.
- [x] (2026-12-27 08:14Z) Production-readiness hardening: Rebased cleanly onto `origin/main` (`03194b6`, merged PR #16); hardened calendar-date validation, future `end` / reversed range / half-range checks, default-port `:443`/`:80` Host normalization, `OPTIONS` `405 Allow: POST`, RFC 3339 `expectedSavedAt` comparison, explicit `userId` filters in `refresh.ts`, defense-in-depth excluded-merchant filtering in `classified-transactions.ts`, and `pg_advisory_xact_lock` on `mutationId` receipts; verified `tsc`, `lint`, `npm test` (72 passed | 2 skipped, 751 passed | 61 skipped), `PLAID_ENV=production npm run build`, `rls-isolation` (60/60), and real `Dockerfile` standalone container E2E against disposable `postgres:17` as `app_user` (`NOBYPASSRLS`).

## Surprises & Discoveries

- Observation: `drizzle/0008_rls_full_rollout.sql` defines `*_group_read` policies on `accounts`, `manual_accounts`, `plaid_items`, and `users`, permitting a group member to read fellow members' rows under Postgres RLS.
  Evidence: Personal MCP queries explicitly filter by `userId` in application code rather than relying solely on RLS, even when `withUser` sets `app.current_user_id`. Verified directly in `rls-isolation.test.ts`.
- Observation: `src/app/api/analytics/cashflow/route.ts` calls `aggregateCashflow`, whose `CashflowMonth` objects include embedded `incomeItems` and `savingsItems` transaction arrays.
  Evidence: `stripCashflowLineItems` removes `incomeItems` and `savingsItems` in `get_cashflow` and `get_trends` so `cashflow:read` never leaks individual transactions without `cashflow_details:read` and `transactions:read`.
- Observation: `WebStandardStreamableHTTPServerTransport` rejects POST requests whose `Accept` header omits `application/json` or `text/event-stream` with HTTP 406.
  Evidence: `normalizeAcceptForTransport` widens only empty, `*/*`, or plain `application/json` headers while leaving explicit incompatible headers rejected with 406.
- Observation: Installing `@modelcontextprotocol/sdk@1.32.3` resolved transitive `cross-spawn@7.0.6` (from the existing lockfile), which triggered Windows command-injection advisories in `npm audit --omit=dev`.
  Evidence: Running `npm update cross-spawn` upgraded only `cross-spawn` to `7.1.2` within `@modelcontextprotocol/sdk`'s `^7.0.5` range, removing all advisories attributable to `@modelcontextprotocol/sdk` and `zod`. Eleven pre-existing production advisories remain (`axios`, `baseline-browser-mapping`, `es-toolkit`, `follow-redirects`, `form-data`, `nanoid`, `next`, `postcss`, `semver`, `sharp`, `source-map-js`).
- Observation: Initial visual captures of `/settings/agent-access` revealed horizontal clipping inside the `<pre>` setup snippets at both `390×844` and `1440×900`, though page-level `scrollWidth` equaled `innerWidth`.
  Evidence: Replaced `overflow-x-auto` with `whitespace-pre-wrap break-all` and wrapped the Claude Code CLI command across `\`-continued lines before recapturing.

## Decision Log

- Decision: Use an in-app stateless Streamable HTTP MCP endpoint at `/api/mcp` with `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })` and `omt_`-prefixed PATs (SHA-256 digest only).
  Rationale: Matches locked-in user decision for single-deployment private HTTPS / Tailscale access for local agents (Codex, T3 Code, Claude Code) without the overhead of running an OAuth authorization server or a separate local stdio daemon.
  Date/Author: 2026-12-27 / OtterMint mcp-agent-access plan.
- Decision: Model 19 explicit permissions across 12 domains and expand presets (`read_only`, `write`, `full_access`) into explicit scope arrays at token creation time.
  Rationale: Prevents existing tokens from silently inheriting future capabilities. `full_access` explicitly includes `household:read`, and active group membership is rechecked on every household call.
  Date/Author: 2026-12-27 / OtterMint mcp-agent-access plan.
- Decision: Require `expectedSavedAt` (`string | null`) on `save_fire_plan` MCP tool calls, and use a dedicated `agent_mutation_receipts` table with owner-only forced RLS for optional retry-safe `mutationId` idempotency keys.
  Rationale: Ensures every MCP FIRE plan save performs optimistic concurrency checking (`null` for initial creation, ISO `savedAt` for updates) and allows agents to safely retry writes without duplicating manual accounts.
  Date/Author: 2026-12-27 / OtterMint mcp-agent-access plan.
- Decision: Keep `src/app/settings/sharing/page.tsx` and `src/app/api/share-links/route.ts` untouched.
  Rationale: Separate bugfix PR #16 (`otter/share-link-expiry`) modifies share-link expiry handling and must not be folded into this branch.
  Date/Author: 2026-12-27 / OtterMint mcp-agent-access plan.
- Decision: Add exact `"/api/mcp"` to `PUBLIC_PATHS` in `src/middleware.ts`, NOT `PUBLIC_PREFIXES` and NOT `ORIGIN_CHECK_EXEMPT_PATHS`.
  Rationale: Bypasses only the browser session-cookie gate for `/api/mcp` so bearer tokens authenticate directly inside the Node.js route handler, while preserving middleware origin checks and enforcing strict host/origin validation inside `/api/mcp`.
  Date/Author: 2026-12-27 / OtterMint mcp-agent-access plan.
- Decision: Update only `cross-spawn` to `7.1.2` rather than forcing out-of-range upgrades on pre-existing dependencies (`next`, `sharp`, `axios`).
  Rationale: Keeps the lockfile diff scoped to removing the advisory introduced onto the production graph by `@modelcontextprotocol/sdk` without destabilizing the Next.js version in a feature branch.
  Date/Author: 2026-12-27 / OtterMint mcp-agent-access plan.
- Decision: Serialize concurrent `mutationId` retries with Postgres transaction-scoped `pg_advisory_xact_lock(hashtext(...))`, normalize default `:443`/`:80` ports in Host/Origin validation, reject invalid calendar dates and future portfolio `end` dates, compare `expectedSavedAt` by epoch ms, and filter excluded merchants in `loadClassifiedTransactions`.
  Rationale: Closes production edge cases (concurrent retry races, reverse-proxy Host headers with explicit default port, invalid Postgres `date` cast 500s, equivalent ISO offset strings, historical excluded merchants) verified in both unit tests and a real `Dockerfile` + `postgres:17` E2E run.
  Date/Author: 2026-12-27 / OtterMint mcp-agent-access plan.

## Outcomes & Retrospective

Implementation across all four phases is complete and verified against synthetic data and a disposable Postgres 17 container. The MCP endpoint ships disabled by default behind `MCP_ENABLED` and `MCP_WRITES_ENABLED`. Before enabling `/api/mcp` in production, apply migration `0017_thankful_roughhouse.sql` atomically via `psql` (`docs/DEPLOYMENT.md` §5.5), confirm the live runtime database role is `app_user` (`NOSUPERUSER`, `NOBYPASSRLS`) with forced RLS active (§5.6), set `MCP_ALLOWED_HOSTS`, and roll out read-only access before enabling writes.

## Context and Orientation

OtterMint is a Next.js 16 (App Router) personal finance application using React 19, TypeScript, Tailwind CSS v4, Drizzle ORM (`drizzle-orm/postgres-js`), Postgres 17, Plaid, and Vitest 4.

Key existing files:
- `src/middleware.ts` checks for a `session_id` cookie UUID on protected routes and guards mutations against cross-origin requests.
- `src/lib/auth/get-user-id.ts` validates session cookies via `SECURITY DEFINER` Postgres functions (`lookup_session` and `slide_session`).
- `src/lib/db/schema.ts` declares all Postgres tables. Hand-written Row-Level Security (RLS) policies, `app_user` grants, and `SECURITY DEFINER` functions live strictly in journaled SQL migrations under `drizzle/` (never `npm run db:push`).
- `src/lib/db/with-user.ts` runs callbacks inside a Postgres transaction with `set_config('app.current_user_id', userId, true)`.
- `src/lib/rate-limit.ts` provides sliding-window rate limiting backed by Upstash Redis when configured or in-memory fallback for local dev/CI/test.
- `src/components/settings/SettingsLayout.tsx` wraps settings pages, and `src/components/auth/AvatarMenu.tsx` links to them.
- `src/__tests__/rls-isolation.test.ts` runs real Postgres RLS isolation tests when `RLS_TEST_DATABASE_URL` and `RLS_TEST_SUPERUSER_URL` are provided.

## Plan of Work

Work proceeded in four phases on branch `otter/mcp-agent-access`:
1. Auth foundation (`scopes.ts`, `config.ts`, `tokens.ts`, `schema.ts`, journaled migration `0017_thankful_roughhouse.sql`).
2. Shared financial services (`src/lib/services/*.ts`) wired into existing browser routes, exact `/api/mcp` middleware bypass, rate limits, MCP auth/activity/idempotency/registry/server, and `src/app/api/mcp/route.ts`.
3. Session-only admin routes (`/api/agent-tokens`, `/api/agent-tokens/[id]`), `AvatarMenu.tsx` link, and `/settings/agent-access`.
4. Full automated verification (including MCP SDK client, service guardrails, and disposable Postgres 17 RLS), `cross-spawn` patch, mock-data UI visual evidence, and documentation updates.

## Concrete Steps

All commands run from `/Users/justin/code/personal/OtterFactory/.workdirectories/mcp-agent-access/OtterMint` using Node 24 (`v24.18.0`):

    npx tsc --noEmit
    npm run lint
    npm test
    PLAID_ENV=sandbox npm run build
    npm audit --omit=dev --audit-level=high

Disposable Postgres 17 RLS run (verified and container removed):

    docker run -d --name ottermint-mcp-rls-test \
      -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=ottermint \
      -p 127.0.0.1:55432:5432 postgres:17
    DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55432/ottermint npm run db:migrate
    RLS_TEST_DATABASE_URL=postgresql://app_user:local-rls-test-pw@127.0.0.1:55432/ottermint \
    RLS_TEST_SUPERUSER_URL=postgresql://postgres:postgres@127.0.0.1:55432/ottermint \
      npm test -- rls-isolation
    docker rm -f ottermint-mcp-rls-test

## Validation and Acceptance

- `npx tsc --noEmit`: passed (0 errors).
- `npm run lint`: passed (0 errors, 1 pre-existing warning in `src/lib/sync-holdings.ts`).
- `npm test`: passed — 72 passed | 2 skipped (74 files), 751 passed | 61 skipped (812 tests).
- `PLAID_ENV=production npm run build`: passed (standalone build).
- `src/__tests__/rls-isolation.test.ts` against disposable `postgres:17` with migrations `0000`–`0017` and `anon`/`authenticated` roles present: 60 passed (60), including advisory-locked `agent_mutation_receipts` replay and conflict handling as `app_user`. Confirmed `app_user` has `rolsuper = f` and `rolbypassrls = f`, `PUBLIC`/`anon`/`authenticated` privileges revoked, `resolve_agent_token` enforces expiry/revocation and stamps `last_used_at`, membership loss immediately revokes access, and user deletion cascades `agent_tokens`.
- Real `Dockerfile` standalone container E2E against disposable `postgres:17` as `app_user` (`NOBYPASSRLS`): passed `GET /api/health` (`200`), `MCP_ENABLED=false` (`503`), bad `Host` (`403`), bad `Origin` (`403`), cookie-only (`401`), `OPTIONS` `:443` (`405`), `tools/list` filtered to `['get_net_worth', 'list_manual_accounts']` with `MCP_WRITES_ENABLED=false`, `resources/read ottermint://access`, `tools/call get_net_worth` (`42000.00`), denied `create_manual_account` (`403` / `-32003`), `last_used_at` stamped, `agent_token_events` rows recorded, and immediate `401` after `revoked_at` update.
- `npm audit --omit=dev --json` after `npm update cross-spawn` (`7.1.2`): 0 vulnerabilities from `cross-spawn`, `@modelcontextprotocol/sdk`, or `zod` (11 pre-existing vulnerabilities remain in base dependencies: `axios`, `baseline-browser-mapping`, `es-toolkit`, `follow-redirects`, `form-data`, `nanoid`, `next`, `postcss`, `semver`, `sharp`, `source-map-js`).

## Idempotence and Recovery

- Migration `0017_thankful_roughhouse.sql` is strictly additive and journaled; never run `npm run db:push`.
- In production, MCP ships disabled by default (`MCP_ENABLED` and `MCP_WRITES_ENABLED` unset), so rollback is unsetting those flags or revoking individual PATs in **Settings → Agent Access**.

## Artifacts and Notes

    rolname  | rolsuper | rolbypassrls
    ---------+----------+--------------
    app_user | f        | f
    (1 row)

    Test Files  1 passed (1)
         Tests  60 passed (60)

    E2E Docker standalone (as app_user, NOBYPASSRLS):
    - GET /api/health (MCP_ENABLED=false) -> 200 {"status":"ok","db":"ok"}
    - POST /api/mcp (MCP_ENABLED=false) -> 503
    - bad host -> 403, bad origin -> 403, cookie-only -> 401, OPTIONS :443 -> 405
    - tools/list -> [ 'get_net_worth', 'list_manual_accounts' ]
    - resources/read ottermint://access -> OK (writesEnabled: false)
    - tools/call get_net_worth -> 42000.00
    - tools/call create_manual_account -> 403 (-32003)
    - agent_tokens.last_used_at stamped: t
    - agent_token_events: resource:ottermint://access:allowed,get_net_worth:allowed,create_manual_account:denied
    - after revoke -> 401

Mock-data UI screenshots and comparison page are stored outside the repository under `/Users/justin/code/personal/OtterFactory/.workdirectories/mcp-agent-access/artifacts/ui/`.

## Interfaces and Dependencies

- Dependencies added: `@modelcontextprotocol/sdk@^1.32.3`, `zod@^4.6.7` (with `cross-spawn` updated to `7.1.2`).
- Database tables added in `src/lib/db/schema.ts` and `drizzle/0017_thankful_roughhouse.sql`: `agent_tokens`, `agent_token_events`, `agent_mutation_receipts`.
- Postgres function added: `resolve_agent_token(p_token_hash text) RETURNS TABLE(id uuid, user_id uuid, label text, token_prefix text, scopes text[], expires_at timestamptz)`.
- MCP modules under `src/lib/mcp/`: `scopes.ts`, `config.ts`, `tokens.ts`, `auth.ts`, `activity.ts`, `idempotency.ts`, `registry.ts`, `server.ts`.
- Shared services under `src/lib/services/`: `net-worth.ts`, `accounts.ts`, `manual-accounts.ts`, `transactions.ts`, `cashflow.ts`, `investments.ts`, `fire.ts`, `refresh.ts`, `household.ts`.
- HTTP routes added: `src/app/api/mcp/route.ts` (`POST`, `GET`, `DELETE`), `src/app/api/agent-tokens/route.ts` (`GET`, `POST`), `src/app/api/agent-tokens/[id]/route.ts` (`DELETE`).
- UI page added: `src/app/settings/agent-access/page.tsx`, linked from `src/components/auth/AvatarMenu.tsx`.

Revision note: Updated after rebasing onto `origin/main` (`03194b6`, PR #16), applying production edge-case hardening fixes, running 60/60 RLS isolation tests, and completing the real `Dockerfile` standalone E2E smoke test against disposable Postgres 17 as `app_user`.
