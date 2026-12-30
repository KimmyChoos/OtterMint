# OtterMint iOS Journey Matrix

Living 1-to-1 map of OtterMint's user journeys, deterministic mock seeds, expected oracles, unit tests (`Tests/`), and XCUITest flows (`UITests/OtterMintUITests.swift`).

## Built User Journeys

| ID | Journey | Flags / Setup | Key Steps & Oracle | Unit Coverage | UI Coverage | Status |
| --- | --- | --- | --- | --- | --- | --- |
| `J01` | Google SSO Sign-In, Refusal & Diagnostics | `-uiTesting -FreshSession -EphemeralAuth -address <mock>` | Lands on `SignInView` → trigger household refusal → verify `sign-in-error` and `copy-sign-in-diagnostics` appear → trigger valid mock Google SSO → arrives on `RootTabView` (`Overview`). | `AuthTests` (`callbackValidationAndRefusalAllowlist`, `staleUnauthorizedCannotRevertSignIn`, `diagnosticsAreZeroPII`) | `OtterMintUITests/testJ01_SignInRefusalAndSuccess` | Built |
| `J02` | Overview Dashboard, Period Switch & Scope Toggle | `-uiTesting -FreshSession -EphemeralAuth -address <mock>` | Sign in → verify Net Worth hero figure renders → toggle `90D` → `1Y` → switch `Personal` → `Household` scope → verify household net worth updates. | `FinanceLogicTests` (`formatCurrencyAndDeltas`, `decodeDashboardPayloads`) | `OtterMintUITests/testJ02_OverviewPeriodAndHouseholdScope` | Built |
| `J03` | Accounts Grouping, Manual Account CRUD & Hosted Link | `-uiTesting -FreshSession -EphemeralAuth -address <mock>` | Open `Accounts` → verify grouped Plaid accounts → add manual asset via `ManualAccountSheet` → verify row appears → delete manual account → tap `+ Connect Bank` Hosted Link flow against mock redirect → refreshes cleanly. | `FinanceLogicTests` (`groupPlaidAccountsAndSubtotals`) | `OtterMintUITests/testJ03_AccountsManualCRUDAndHostedLink` | Built |
| `J04` | Transactions Search, Filter & Recategorization | `-uiTesting -FreshSession -EphemeralAuth -address <mock>` | Open `Activity` → filter `Uncategorized` → open `CategoryPickerSheet` → pick category and Save → verify feed updates without errors. | `FinanceLogicTests` (`categoryLabelFormatting`) | `OtterMintUITests/testJ04_TransactionsFilterAndCategorize` | Built |
| `J05` | Investments & Plan (Trends, Recurring, FIRE) | `-uiTesting -FreshSession -EphemeralAuth -address <mock>` | Open `Invest` → verify portfolio total and holdings → switch period → open `Plan` → inspect `Trends`, `Recurring`, and `FIRE` → open `FireAssumptionsSheet` and save. | `FinanceLogicTests` (`decodeInvestmentsAndFirePayloads`) | `OtterMintUITests/testJ05_InvestmentsAndPlanTabs` | Built |
| `J06` | Account & Face ID Lock, Connected Apps & Sign-Out | `-uiTesting -FreshSession -EphemeralAuth -SimulateFaceID -ResetFaceID -address <mock>` | Sign in → open `Account & Face ID` → enable Face ID lock → toggle Otter MCP connected app → inspect Household / Share Links / Category Rules / Privacy → relaunch with `-FailFaceID` and verify `LockedView` blocks access → unlock with `-SimulateFaceID` → sign out returns to `SignInView`. | `AuthTests` (`faceIDLockBackgroundRelockAndReset`) | `OtterMintUITests/testJ06_AccountFaceIDLockAndSignOut` | Built |
| `J07` | Light & Dark Visual Evidence Capture | `TEST_RUNNER_CAPTURE_EVIDENCE=light\|dark` | Walks `SignInView`, `Overview`, `Accounts`, `Activity`, `Invest`, `Plan` (`Trends` & `FIRE`), `AccountSheet`, and `LockedView` capturing full PNG attachments using synthetic mock data only. | — | `OtterMintUITests/testJ07_VisualEvidenceCapture` | Built |

## Unit-Only Invariants

- PKCE S256 generation and authorize URL construction (`AuthTests/pkceAndAuthorizeURL`)
- `ASWebAuthenticationSessionError.canceledLogin` & `CancellationError` stay silent while non-cancel errors surface a safe message (`AuthTests/sessionErrorHandling`)
- Redacted auth diagnostics never emit emails, `sub`, authorization codes, `state`, `codeVerifier`, or device keys (`AuthTests/diagnosticsAreZeroPII`)
- Stale `401` finishing after a completed sign-in never reverts `MintSession.screen` to `.signIn` (`AuthTests/staleUnauthorizedCannotRevertSignIn`)
- Backend Archetype 2 PKCE exchange, `DeviceKey` hashing, `409` email-collision refusal, `503` outage fail-closed, `POST /api/auth/revoked` + `POST /auth/revoked`, Plaid Hosted Link completion, and `/api/mcp` `at+jwt` delegation (`Vitest` under `src/__tests__/`)
