# OtterMint Testing Guide

Covers both the Node 24 backend service (`src/__tests__/`) and the native iOS app (`Tests/` and `UITests/`).

## Test Pyramid

1. **Backend unit & integration tests (Node 24, Vitest):**
   - Auth, middleware (`410 Gone` for retired web routes, `Bearer <64-hex>` gate), native PKCE exchange, revocation webhooks, zero-PII auth logs, Plaid Hosted Link, `/api/mcp` `at+jwt` delegation, cashflow/investments/FIRE domain logic, and RLS isolation (gated on `RLS_TEST_DATABASE_URL`).
2. **iOS unit tests (`Tests/`, Swift Testing):**
   - Fast deterministic coverage of PKCE, callback validation, allowlisted refusal messages, stale-`401` sign-in race regression, zero-PII diagnostics, Face ID lock state machine, formatters, account grouping, and Codable payload decoding using an injectable `MintClient.Transport`.
3. **iOS UI journeys (`UITests/OtterMintUITests.swift`, XCTest):**
   - Self-contained journeys mapped 1-to-1 to [`docs/journey-matrix.md`](journey-matrix.md) against an embedded loopback `NWListener` mock server (`UITests/MockOtterMintServer.swift`). Zero real network, bank, or household data.
4. **Visual evidence (`testJ07_VisualEvidenceCapture`):**
   - Env-gated (`TEST_RUNNER_CAPTURE_EVIDENCE=light|dark`) capture of every primary screen in both Light and Dark appearances with synthetic mock data.

## iOS Launch Flags

| Flag | Purpose |
| --- | --- |
| `-uiTesting` | Enables deterministic mock-test behavior. |
| `-address <url>` | Debug-only override for the OtterMint backend base URL (used with the loopback mock server). |
| `-FreshSession` | Clears the Keychain `DeviceKey` slot once on launch. |
| `-EphemeralAuth` | Uses `.ephemeral` `ASWebAuthenticationSession` during automated UI tests instead of `.shared`. |
| `-SimulateFaceID` | Simulates successful `LocalAuthentication` verification on Simulator. |
| `-FailFaceID` | Simulates failed Face ID prompt so `LockedView` can be verified deterministically. |
| `-ResetFaceID` | Clears persisted Face ID lock preference on launch. |
| `-AppleLocale en_US` | Pins USD currency and date formatting in assertions. |
| `TEST_RUNNER_CAPTURE_EVIDENCE=light\|dark` | Enables screenshot attachments in `testJ07_VisualEvidenceCapture`. |

## Tiered Commands

### Backend (OtterTower, Node 24)

```sh
npx tsc --noEmit
npm run lint
npm test
npm run build
```

### iOS (macOS, Xcode 26 + XcodeGen)

```sh
# Generate project from project.yml
xcodegen generate

# Run full unit + UI suite
xcodebuild test \
  -project OtterMint.xcodeproj -scheme OtterMint \
  -destination "platform=iOS Simulator,id=$SIM" \
  -derivedDataPath "$TASK/artifacts/DerivedData" \
  -resultBundlePath "$TASK/artifacts/test-results.xcresult" \
  -parallel-testing-enabled NO

# Capture Light or Dark visual evidence
TEST_RUNNER_CAPTURE_EVIDENCE=light xcodebuild test \
  -project OtterMint.xcodeproj -scheme OtterMint \
  -destination "platform=iOS Simulator,id=$SIM" \
  -only-testing:OtterMintUITests/OtterMintUITests/testJ07_VisualEvidenceCapture \
  -resultBundlePath "$TASK/artifacts/visual-light.xcresult" \
  -parallel-testing-enabled NO
```

## SwiftUI & XCUITest Stability Rules

- Use stable `.accessibilityIdentifier(...)` strings matching `docs/journey-matrix.md`.
- Never use `sleep()` in functional UI tests; synchronize with `waitForExistence(timeout:)`.
- Never attach `.sheet`, `.confirmationDialog`, or `.navigationDestination` onto conditional `Group { if ... }` branches inside a `NavigationStack` (prevents iOS 26 layout loops and XCTest snapshot timeouts).
- Keep `signingIn` and monotonic `authGeneration` on `@Observable MintSession` and guard `.onChange(of: scenePhase)` tasks with `!session.signingIn`.
- Never swallow `webAuthenticationSession.authenticate` errors with `try?`.
