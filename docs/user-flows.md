# OtterMint iOS User Flows

This file is the source of truth for screens, navigation, and user flows in the native OtterMint iPhone app (`App/`). Screen names map 1-to-1 to SwiftUI view types in `App/Screens/`. Update this file in the same commit whenever a screen or flow changes.

## Keeping it true

- Every screen has one canonical name matching its SwiftUI struct (`DashboardView`, `AccountsView`, etc.).
- Node colors in Mermaid diagrams: mint/teal (`#0F8A64`) = built; muted (`#E5ECE9`) = deferred.
- Visual tokens follow OtterMint's dark/light mint palette in `App/Assets.xcassets/` and `App/Screens/MintTheme.swift` (we do not link prototype-only `OtterUI`).
- Never use real bank, household, or personal data in fixtures or screenshots.

## Screens

| Screen | Purpose | Reached from | Status |
| --- | --- | --- | --- |
| `SignInView` | Google sign-in via Otter ID (`ottermint://auth`, `.shared` `ASWebAuthenticationSession`), safe refusal messages, and redacted `Copy sign-in diagnostics` on error | First launch or signed out | Built |
| `LockedView` | Native Face ID / passcode gate (`LocalAuthentication`) with retry and `Sign out this phone` escape hatch | Launch / relaunch / 15 s background | Built |
| `RootTabView` | 5-tab iOS 26 shell (`Overview`, `Accounts`, `Activity`, `Invest`, `Plan`) with shared Refresh and `Account & Face ID` toolbar actions | Signed in & unlocked | Built |
| `DashboardView` | Personal/Household scope toggle, Net Worth hero (reported vs. normalized), Swift Charts net-worth trend (`30D`/`90D`/`1Y`/`ALL`), cashflow summary tiles, top spending categories, Needs Category prompt, Plaid re-auth banner | `Overview` tab | Built |
| `AccountsView` | Grouped Plaid accounts with subtotals, error/re-auth banner (Hosted Link update mode), `+ Connect Bank` (Hosted Link), and Manual Accounts list with edit/delete | `Accounts` tab | Built |
| `ManualAccountSheet` | Add or edit a manual asset or liability account (name, type, subtype, balance, notes) | `AccountsView` | Built |
| `TransactionsView` | Searchable transaction feed with category/uncategorized filter chips and tap-to-categorize | `Activity` tab | Built |
| `CategoryPickerSheet` | Recategorize a transaction, preview similar transactions, toggle `Apply to similar`, save or reset | `TransactionsView`, `DashboardView` | Built |
| `InvestmentsView` | Portfolio value, cost basis, gain/loss, TTM income, period & account scope selectors, Swift Charts performance chart, Invested vs. Cash meter, holdings, and activity | `Invest` tab | Built |
| `PlanView` | Segmented planner covering `Trends` (cashflow bars + category totals), `Recurring` (cadence + price-change badges), and `FIRE` (projection curve + controls) | `Plan` tab | Built |
| `CashflowItemsSheet` | Drill-down line items for income, spending, or savings in a selected month/category | `PlanView` (`Trends`) | Built |
| `FireAssumptionsSheet` | Edit retirement age, spending, savings, returns, inflation, pension, Social Security, and Roth basis | `PlanView` (`FIRE`) | Built |
| `FireAccountSheet` | Configure account classification/owner or add/edit typed FIRE-only accounts | `PlanView` (`FIRE`) | Built |
| `AccountSheet` | Google connection info, Face ID lock toggle, signed-in phones (remote/self sign-out), Otter MCP connected-apps toggles, links to Household, Share Links, Category Rules, Privacy Policy, and Delete Account | Toolbar person icon | Built |
| `HouseholdSettingsView` | Create household group, view members, generate/share/revoke 7-day invites, remove member (owner), leave or disband group | `AccountSheet` | Built |
| `InviteAcceptSheet` | Review household sharing disclosure and accept a deep-linked `ottermint://invite/<token>` invitation | Deep link or `HouseholdSettingsView` | Built |
| `ShareLinksView` | Create read-only external `/shared/<token>` links with net-worth/balances/transactions scopes, copy URL, revoke | `AccountSheet` | Built |
| `CategoryRulesView` | Review and forget remembered merchant category rules | `AccountSheet` | Built |
| `PrivacySheet` | Native privacy summary explaining Otter ID, Keychain `DeviceKey`, Face ID lock, Plaid Hosted Link, and deletion | `AccountSheet` | Built |

## 1. App Map

```mermaid
flowchart TD
    launch(["App opens"]) --> locked{"Face ID locked?"}
    locked -- Yes --> lockView["LockedView"]
    lockView -- "Unlock" --> gate
    lockView -- "Sign out" --> signIn["SignInView"]
    locked -- No --> gate{"Session ready?"}
    gate -- No --> signIn
    signIn -- "Continue with Google" --> tabs

    subgraph tabs["RootTabView"]
        dash["DashboardView"]
        accts["AccountsView"]
        txns["TransactionsView"]
        inv["InvestmentsView"]
        plan["PlanView"]
    end

    accts --> manual["ManualAccountSheet"]
    accts -. "ASWebAuthenticationSession" .-> plaid["Plaid Hosted Link"]
    txns --> catPicker["CategoryPickerSheet"]
    dash --> catPicker
    plan --> cfItems["CashflowItemsSheet"]
    plan --> fireAssump["FireAssumptionsSheet"]
    plan --> fireAcct["FireAccountSheet"]

    tabs --> account["AccountSheet"]
    account --> hh["HouseholdSettingsView"]
    hh --> invite["InviteAcceptSheet"]
    account --> shares["ShareLinksView"]
    account --> rules["CategoryRulesView"]
    account --> privacy["PrivacySheet"]

    classDef built fill:#0F8A64,stroke:#0F8A64,color:#ffffff
    class signIn,lockView,dash,accts,manual,txns,catPicker,inv,plan,cfItems,fireAssump,fireAcct,account,hh,invite,shares,rules,privacy,plaid built
```

## 2. Archetype 2 Sign-In & Race Protection

```mermaid
sequenceDiagram
    participant App as OtterMint iOS
    participant Session as ASWebAuthenticationSession (.shared)
    participant API as OtterMint Service
    participant ID as Otter ID

    App->>API: GET /api/auth/native/config
    API-->>App: { google: { authorizeUrl, clientId: "ottermint-ios", redirectUri: "ottermint://auth" } }
    App->>Session: Open authorizeUrl (PKCE S256 + state)
    Session->>ID: Google SSO / silent cookie check
    ID-->>App: ottermint://auth?code=...&state=... (or error=access_denied)
    Note over App: signingIn=true & authGeneration++ block scenePhase/stale 401 races
    App->>API: POST /api/auth/native/session (Bearer 64-hex DeviceKey)
    API->>ID: POST /api/auth/oauth2/token + GET /api/household/member/:sub
    API-->>App: 200 { userId, name, email, owner }
    App->>API: Fetch accounts, net worth, transactions, investments, cashflow
```

## Decisions

| Date | Decision | Rationale |
| --- | --- | --- |
| 2026-12-30 | Archetype 2 (`ottermint-ios` + `ottermint-service`) | Matches `OtterHome`/`Otter`, preserves PostgreSQL RLS and encrypted Plaid tokens on the home service. |
| 2026-12-30 | Plaid Hosted Link via `ASWebAuthenticationSession` | Zero third-party Swift/XCFramework dependencies, works on private LAN/Tailscale without public AASA, supports update-mode re-auth. |
| 2026-12-30 | Local semantic colors in `Assets.xcassets` + `MintTheme.swift` | Respects `OtterDesign/AGENTS.md` prototype-only warning while staying easy to migrate later. |
| 2026-12-30 | Keep `/shared/[token]`, `/privacy`, `/invite/[token]`, `/api/mcp` | Prevents silent regression for external share links and Otter agent delegation while retiring the web/PWA dashboard. |
