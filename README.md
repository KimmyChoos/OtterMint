# OtterMint

OtterMint is a native iPhone personal-finance app backed by a private Next.js
home service (Otter ID **Archetype 2**). Household members sign in once with
Google via Otter ID (`ottermint://auth`, `.shared` `ASWebAuthenticationSession`),
unlock with native Face ID (`LocalAuthentication`), link banks via Plaid Hosted
Link, and track net worth, accounts, transactions, investments, cashflow trends,
recurring charges, FIRE plans, household groups, and read-only share links.

The interactive web/PWA dashboard has been **deprecated**. `/` serves a static
deprecation notice pointing to the iOS app and `/privacy`. External read-only
share links (`/shared/[token]`), invite handoff (`/invite/[token]`), privacy
policy (`/privacy`), `/api/health`, `/api/plaid/webhook`, and Otter's `at+jwt`
MCP endpoint (`/api/mcp`) remain active.

## Architecture

- **iPhone app (`App/`):** Swift 6 (main-actor isolation), SwiftUI, iOS 26,
  generated from [`project.yml`](project.yml) via XcodeGen. Zero third-party
  Swift dependencies (uses `SwiftUI`, `Charts`, `AuthenticationServices`,
  `LocalAuthentication`, `CryptoKit`, `Security`, `OSLog`).
- **Home service (`src/app/api/`):** Next.js 16 API routes on Node 24 backed by
  PostgreSQL (Drizzle ORM) with forced row-level security (`app_user`).
- **Identity (`OtterID` Archetype 2):**
  - Public native PKCE client: `ottermint-ios` (`ottermint://auth`).
  - Confidential service client: `ottermint-service` (env override
    `OTTERMINT_OIDC_CLIENT_ID`, backward-compatible with `ottermint-web`).
  - Rotating per-phone 64-hex Keychain `DeviceKey` (`SHA-256` hash stored in
    `device_sessions`), checked against live Otter ID membership on every
    request (`401` + session purge when revoked, `503` when unreachable).
  - Revocation webhooks: `POST /api/auth/revoked` and `POST /auth/revoked`.
  - Strict `otter_id_sub` isolation (no automatic email merging).
  - Full `at+jwt` delegation compatibility on `POST /api/mcp`.
- **Plaid:** Hosted Link (`hosted_link: { is_mobile_app: true }`) launched in
  `ASWebAuthenticationSession` and finalized via
  `POST /api/plaid/hosted-link/complete` (`linkTokenGet`).

## Retained vs. Deprecated Routes

| Path | Status | Purpose |
| --- | --- | --- |
| `/api/auth/native/{config,session,me,sign-out}` | Active | Archetype 2 PKCE exchange, `DeviceKey` sessions, phone list & sign-out |
| `/api/auth/revoked`, `/auth/revoked` | Active | Otter ID `member.revoked` webhook (`Bearer <OTTERMINT_WEBHOOK_SECRET>`) |
| `/api/auth/otter-id/grants`, `/api/auth/me`, `/api/auth/delete-account` | Active | Connected apps toggles, profile, account deletion |
| `/api/accounts*`, `/api/manual-accounts`, `/api/transactions*`, `/api/net-worth`, `/api/analytics/*`, `/api/fire`, `/api/categories`, `/api/category-memories*`, `/api/groups*`, `/api/share-links`, `/api/agent-tokens*` | Active | Core finance APIs (`Authorization: Bearer <64-hex DeviceKey>`) |
| `/api/plaid/{create-link-token,create-update-link-token,hosted-link/complete,exchange-token,webhook}` | Active | Plaid Hosted Link, update-mode re-auth, webhooks |
| `/api/health`, `/api/mcp`, `/api/shared/[token]`, `/api/invite/[token]` | Active | Liveness, Otter MCP (`at+jwt`), public share & invite APIs |
| `/`, `/privacy`, `/shared/[token]`, `/invite/[token]` | Active (minimal web) | Deprecation notice, privacy policy, read-only share links, invite deep-link handoff |
| `/login`, `/register`, `/auth/mfa-verify`, `/oauth`, `/settings/*`, `/design-system` | Deprecated (`307 -> /?deprecated=1`) | Retired web/PWA screens |
| `/api/auth/{login,register,logout,mfa/*,otter-id/start,otter-id/callback,otter-id/link,otter-id/passkeys*}` | Deprecated (`410 Gone`) | Retired cookie/password/WebAuthn web auth APIs |

## Commands (Node 24)

- `npm run dev` — start the backend service locally at `http://localhost:3000`.
- `npm test` — run Vitest suite (`vitest run`).
- `npx tsc --noEmit` — type-check.
- `npm run lint` — ESLint.
- `npm run build` — Next.js production build.
- `npm run db:generate` — generate a Drizzle migration.
- `npm run db:migrate` — apply pending journaled migrations.
- **NEVER run `npm run db:push`:** it drops hand-written RLS policies, `app_user`
  grants, and `SECURITY DEFINER` functions.

## iOS Build & Verification (macOS / Xcode 26)

```sh
xcodegen generate
xcodebuild test \
  -project OtterMint.xcodeproj -scheme OtterMint \
  -destination "platform=iOS Simulator,id=$SIM" \
  -parallel-testing-enabled NO
```

See:
- [`docs/user-flows.md`](docs/user-flows.md)
- [`docs/journey-matrix.md`](docs/journey-matrix.md)
- [`docs/testing.md`](docs/testing.md)
- [`docs/plans/native-ios-port.md`](docs/plans/native-ios-port.md)
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)
