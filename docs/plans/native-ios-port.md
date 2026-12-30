# Port OtterMint to Native iOS (Archetype 2) and Deprecate PWA

This ExecPlan is a living document. The sections `Progress`, `Surprises & Discoveries`, `Decision Log`, and `Outcomes & Retrospective` must be kept up to date as work proceeds.

This plan is maintained in accordance with `docs/PLANS.md` in this repository.

## Purpose / Big Picture

OtterMint moves from a browser/PWA web client (Otter ID Archetype 1) to a native iPhone SwiftUI app backed by OtterMint's existing Next.js/PostgreSQL home service (Otter ID Archetype 2). After this change, a household member can open OtterMint on iPhone, sign in once with Google through Otter ID (`ottermint://auth`) using the shared system browser session across Otter apps, lock the app with native Face ID, connect and re-authenticate banks through Plaid Hosted Link without adding third-party iOS SDKs, and use every OtterMint capability natively: overview dashboard, accounts, manual accounts, searchable/recategorizable transactions, investments, cashflow trends, recurring charges, FIRE planning, household groups, share links, category memories, connected apps toggles, signed-in phones management, privacy policy, and account deletion.

The interactive web/PWA frontend is cleanly deprecated: `/` serves a minimal server-rendered notice pointing to the native iOS app and `/privacy`, retired web-auth routes return `410 Gone`, and utility routes (`/shared/[token]`, `/invite/[token]` deep-link handoff, `/privacy`, `/api/health`, `/api/plaid/webhook`, and `/api/mcp` for Otter's `at+jwt` delegation) remain intact.

## Progress

- [x] (2026-12-29 23:59Z) Audited OtterMint, OtterID, OtterHome, OtterFit, Otter, and OtterDesign repositories and architecture contracts.
- [x] (2026-12-30 00:08Z) Claimed tracker item `it-sbkdda` and verified Node 24 (`v24.18.0`) + `OtterID` baseline tests (11/11 passing).
- [x] (2026-12-30 00:09Z) Updated `OtterID` (`config.example.json`, `architecture.md`, `test/otter-id.test.ts`) for `ottermint-ios` + `ottermint-service`; 12/12 `OtterID` tests pass.
- [x] (2026-12-30 00:12Z) Added `device_sessions` schema + journaled RLS migration `0019_mixed_carmella_unuscione.sql`, Archetype 2 native auth endpoints, revocation webhook (`POST /api/auth/revoked` and `POST /auth/revoked`), and Plaid Hosted Link backend support.
- [x] (2026-12-30 00:13Z) Deprecated web/PWA frontend & retired auth routes, updated middleware/docs/tests, and verified `tsc`, `lint`, Vitest (57/57 files, 565 passed, 64 skipped DB-gated), and `PLAID_ENV=sandbox npm run build` on Node 24.
- [x] (2026-12-30 00:13Z) Authored living iOS docs (`docs/user-flows.md`, `docs/journey-matrix.md`, `docs/testing.md`).
- [x] (2026-12-30 00:18Z) Authored complete native Swift 6 / SwiftUI iOS 26 app (`project.yml`, `OtterMint-Info.plist`, `Assets.xcassets`, `App/{Models,Logic,Screens}/`, `Tests/`, `UITests/` with `NWListener` mock server).
- [x] (2026-12-30 00:36Z) Delegated macOS XcodeGen / `xcodebuild test` / Light & Dark visual captures to Justin's MacBook Pro (Xcode 26.6, XcodeGen 2.49.1, iPhone 17 Pro iOS 26.5): 18/18 runnable tests passed (`OtterMintTests` 12/12, `OtterMintUITests` 6/6 + 1 intentional skip), 0 Swift warnings, 18/18 Light & Dark PNGs exported, and `OtterMint.xcodeproj` synced back without `xcuserdata`.
- [x] (2026-12-30 00:36Z) Visually inspected Light/Dark PNGs, re-ran Node 24 checks (`OtterID` 12/12; `OtterMint` `tsc`, `eslint`, Vitest 57/59 files / 565 passed / 64 DB-gated skipped, `PLAID_ENV=sandbox next build`), committed locally on `otter/ottermint-native-ios`, updated `notes.md`, and moved `it-sbkdda` to `review`.
- [x] (2026-12-30 01:02Z) Added zero-Docker `embedded-postgres@17.12.0-beta.19` Vitest `globalSetup` (`src/__tests__/setup/rls-postgres-setup.ts`) running all Drizzle migrations `0000`–`0019` automatically; `npm test` now passes **59/59 files, 630/630 tests, 0 skipped**.
- [x] (2026-12-30 01:02Z) Fixed Hosted Link `PLAID_REDIRECT_URI` handling (`create-link-token` and `create-update-link-token` ignore stale web PWA `PLAID_REDIRECT_URI` in `mode: "hosted"` and only forward explicit `PLAID_HOSTED_REDIRECT_URI`).
- [x] (2026-12-30 01:02Z) Verified live local end-to-end stack: `node scripts/e2e-local-smoke.ts` passed **9/9** backend checks (real PG 17 + real OtterID + real Next.js standalone + `/api/mcp` `at+jwt` + `member.revoked` webhook), and `testJ08_LiveStackSmoke` passed **1/1** on iPhone 17 Pro (iOS 26.5) Simulator alongside the normal **18/18** suite (**0 Swift warnings**).

## Surprises & Discoveries

- Observation: `OtterDesign/AGENTS.md` and `DESIGN.md` explicitly mark `OtterUI` as prototype-only ("Other apps should not adopt or point at `OtterUI` yet").
  Evidence: Defined local Light/Dark semantic color sets in `App/Assets.xcassets/` and `App/Screens/MintTheme.swift` rather than linking `OtterUI`.

- Observation: Swift 6 strict concurrency rejected `if faceID.isAvailable && !(await faceID.confirmAction(...))` in `App/Screens/AccountSheet.swift:160` as an async call inside an autoclosure, and `OtterMintUITests` required `@MainActor` + async `setUp`/`tearDown` to eliminate 250 actor-isolation warnings while keeping `MockOtterMintServer` nonisolated.
  Evidence: Resolved in macOS verification runs #1–#3; final build reported 0 Swift warnings across `App/`, `Tests/`, and `UITests/`.

- Observation: `String(format: "%.1fM", ...)` / `"%.1f%%"` uses IEEE-754 half-to-even rounding (`$1.4M` / `+4.2%` for `$1.45M` / `4.25%`) rather than financial half-away-from-zero rounding.
  Evidence: Updated `FinanceFormatters.compactCurrency` and `FinanceFormatters.percent` to round `.toNearestOrAwayFromZero` and normalize `-0.0%`.

- Observation: Full-width `.buttonStyle(.plain)` rows inside SwiftUI `List` ignore taps on transparent `Spacer()` regions unless `.contentShape(Rectangle())` is set, and `Toggle` binding updates trigger async `faceID.setEnabled` so XCUITest must wait for `value == '1'` before terminating.
  Evidence: Added `.contentShape(Rectangle())` on `TransactionsView`, `CategoryPickerSheet`, `PlanView`, and `DashboardView` rows, plus `enableFaceIDToggle(in:)` and the iOS 26 `confirmationDialog` button predicate in `OtterMintUITests`.

- Observation: Dark-mode visual inspection caught low-contrast white text on `#34D399` prominent buttons, dark-on-dark hero delta badges, an unlabeled `Normalized` switch on Overview, an off-center `+` icon inside `List` on Accounts, and excess left whitespace on the FIRE chart X-axis.
  Evidence: Added `TextOnAccent`, `PositiveOnProminent`, and `NegativeOnProminent` color sets in `App/Assets.xcassets/`, updated `.borderedProminent` buttons and `MintDeltaBadge(onProminent: true)`, labeled the `Normalized` toggle, replaced `Label` with `HStack` in `AccountsView`, and added `.chartXScale(domain: minAge...maxAge)` in `PlanView`. Verified in refreshed Light & Dark captures.

## Decision Log

- Decision: Use Archetype 2 (Native iOS + Home Service) with public native PKCE client `ottermint-ios` (`ottermint://auth`) and confidential service client `ottermint-service` (env override backward-compatible with `ottermint-web`).
  Rationale: Matches `OtterHome` and `Otter` patterns, preserves PostgreSQL RLS and server-side Plaid token encryption, and keeps `at+jwt` `/api/mcp` delegation seamless.
  Date/Author: 2026-12-30 / execution agent

- Decision: Use Plaid Hosted Link (`ASWebAuthenticationSession` + `POST /api/plaid/hosted-link/complete` calling `linkTokenGet`) instead of embedding third-party Plaid LinkKit XCFrameworks.
  Rationale: Zero third-party Swift dependencies (matching OtterHome, OtterFit, Otter), works on private LAN/Tailscale without public AASA Associated Domains, supports bank OAuth and update-mode re-auth, and is fully testable against a loopback mock server in XCUITest.
  Date/Author: 2026-12-30 / execution agent

- Decision: Retain `/shared/[token]`, `/privacy`, `/invite/[token]` (deep-link handoff), `/api/health`, `/api/plaid/webhook`, and `/api/mcp`, while deprecating `/` to a minimal static notice and returning `410 Gone` for retired web-auth API paths.
  Rationale: External read-only share links and Otter MCP queries must not regress silently while removing the browser/PWA app surface.
  Date/Author: 2026-12-30 / execution agent

## Outcomes & Retrospective

Complete and verified locally on branch `otter/ottermint-native-ios` (no pushes, PRs, deployments, or TestFlight uploads):

- **OtterID (`v24.18.0`):** `npm test` — 12/12 passed (4 suites, 0 failed). Added `ottermint-ios` (public native PKCE, `ottermint://auth`) and `ottermint-service` (confidential `client_secret_basic`), updated `architecture.md`, and added Archetype 2 PKCE + webhook coverage.
- **OtterMint backend & PWA deprecation (`v24.18.0`):** `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors), `npm test` (**59/59 files, 630/630 tests passed, 0 skipped, 0 failed** — all 64 real PostgreSQL 17 RLS + migration `0019` `device_sessions` + `category-sync-survival` tests run automatically via `embedded-postgres@17.12.0-beta.19` with zero Docker), and `PLAID_ENV=sandbox npm run build` (clean production build). Preserved Drizzle/Postgres RLS with journaled migration `0019_mixed_carmella_unuscione.sql`, `/api/health`, `/api/plaid/webhook` (`LINK/SESSION_FINISHED`), `/api/mcp` (`at+jwt`), `/shared/[token]`, `/privacy`, and `/invite/[token]` deep-link handoff.
- **Hosted Link `PLAID_REDIRECT_URI` safety:** In `mode: "hosted"`, `create-link-token` and `create-update-link-token` ignore any stale web PWA `PLAID_REDIRECT_URI` (`/oauth`) and only forward `PLAID_HOSTED_REDIRECT_URI` if explicitly configured.
- **Live local end-to-end smoke verification:**
  - `node scripts/e2e-local-smoke.ts` passed **9/9** checks across real embedded PostgreSQL 17 + real OtterID + real Next.js standalone server (health, `307`/`410` deprecation, native config, multi-device PKCE sign-in, RLS reads/writes, `409` unlinked email guard, share-link HTML+JSON, live `at+jwt` `/api/mcp` returning recomputed `$366,580.37` and failing closed `401` on grant disable, and live `member.revoked` webhook purging `device_sessions`).
  - Native iOS Simulator (`iPhone 17 Pro`, iOS 26.5) `testJ08_LiveStackSmoke` passed **1/1** over SSH tunnel to OtterTower's live stack (`ios-live-e2e-01-overview.png`, `ios-live-e2e-02-account-sheet.png`), confirming real OtterID OAuth, seeded `$348,080` net worth, real PG 17 manual account creation (`Live E2E Reserve`, `$2,500.00`), live OtterID profile + `toggle-grant-otter-server` switch, and clean sign-out removing the `device_sessions` row.
- **OtterMint native iOS self-contained suite (Justin's MacBook Pro — Xcode 26.6, XcodeGen 2.49.1, iPhone 17 Pro iOS 26.5):** `xcodegen generate` and `xcodebuild test-without-building` passed with **0 Swift warnings** (`OtterMintTests` 12/12, `OtterMintUITests` 6/6 + 2 intentional skips on `testJ07_VisualEvidenceCapture` and `testJ08_LiveStackSmoke`). Light and Dark `testJ07_VisualEvidenceCapture` runs both exited `0` and exported 18/18 PNG captures (`artifacts/ui/ios-{light,dark}-01..09-*.png`). Generated `OtterMint.xcodeproj` synced back without `xcuserdata`.
- **Unverified / deferred (by design):** Live physical iPhone hardware Face ID / `.shared` cross-app SSO, live Plaid Sandbox/Production Hosted Link against Plaid's servers, and deployment/TestFlight upload remain deferred pending review and release authorization.

## Context and Orientation

The primary checkout is `OtterMint` on branch `otter/ottermint-native-ios` (alongside sibling `OtterID` on the same branch). Backend API routes live under `src/app/api/`, domain logic and Drizzle schema under `src/lib/`, journaled SQL migrations under `drizzle/` (never use `npm run db:push` because RLS policies and SECURITY DEFINER functions live only in SQL migrations), and Vitest tests under `src/__tests__/`. The native iOS client lives under `App/`, Swift Testing unit tests under `Tests/`, XCUITest journeys under `UITests/`, and XcodeGen configuration in `project.yml`.

## Plan of Work

Work progresses sequentially: align `OtterID` config/docs/tests, add `device_sessions` migration `0019` with forced RLS and native auth + revocation webhook + Plaid Hosted Link backend endpoints, deprecate the web/PWA frontend and update middleware/docs/tests, write living iOS docs (`docs/user-flows.md`, `docs/journey-matrix.md`, `docs/testing.md`), implement the full Swift 6 / SwiftUI iOS 26 app and unit/UI tests, run macOS build/test/visual verification on the linked MacBook Pro, inspect Light/Dark screenshots, and commit locally for review.

## Concrete Steps

All Node commands run on Node 24 (`v24.18.0`):

    cd ../OtterID && npm test
    npx tsc --noEmit && npm run lint && npm test && npm run build

macOS verification runs on the linked MacBook Pro in a scratch folder synced locally from OtterTower (no GitHub pushes):

    xcodegen generate
    xcodebuild test -project OtterMint.xcodeproj -scheme OtterMint -destination "platform=iOS Simulator,id=$SIM" -parallel-testing-enabled NO

## Validation and Acceptance

Acceptance requires all `OtterID` tests passing, `OtterMint` `tsc`/`lint`/`test`/`build` passing on Node 24 with preserved `/api/mcp` and RLS invariants, native iOS unit and XCUITest suites passing on iOS 26 Simulator, Light and Dark visual captures verified with synthetic mock data under the workdirectory `artifacts/ui/`, clean local commits in both repos, and tracker item `it-sbkdda` moved to `review`.

## Idempotence and Recovery

All migrations are journaled and guarded (`0019` uses idempotent `CREATE OR REPLACE FUNCTION`, `DROP POLICY IF EXISTS`, and guarded grants). Never run `npm run db:push`. All builds and test results stay in `artifacts/` outside repo checkouts. No remote pushes or NAS deployments occur.

## Artifacts and Notes

Artifacts are collected under `/home/justin/code/personal/OtterFactory/.workdirectories/ottermint-native-ios/artifacts/`.

## Interfaces and Dependencies

No new third-party Swift packages are added (pure Apple frameworks: `SwiftUI`, `Charts`, `AuthenticationServices`, `LocalAuthentication`, `CryptoKit`, `Security`, `OSLog`, `Network` for UITest mock server). Backend adds no new runtime packages and trims retired web-only UI packages (`react-plaid-link`, `recharts`, `lucide-react`, `qrcode`, `@types/qrcode`) once confirmed unreferenced.
