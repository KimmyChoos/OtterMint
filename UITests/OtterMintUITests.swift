import XCTest

@MainActor
final class OtterMintUITests: XCTestCase {
    private var server: MockOtterMintServer!

    override func setUp() async throws {
        continueAfterFailure = false
        server = MockOtterMintServer()
        try server.start()
    }

    override func tearDown() async throws {
        server?.stop()
        server = nil
    }

    private func launchApp(extraArgs: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = [
            "-uiTesting",
            "-EphemeralAuth",
            "-AppleLocale", "en_US",
            "-address", server.baseURL,
        ] + extraArgs
        app.launch()
        return app
    }

    private func completeMockSignIn(in app: XCUIApplication, allow: Bool = true) {
        let btn = app.buttons["continue-with-google"]
        XCTAssertTrue(btn.waitForExistence(timeout: 8))
        btn.tap()

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let cont = springboard.alerts.buttons["Continue"]
        if cont.waitForExistence(timeout: 3) {
            cont.tap()
        }

        let webviews = app.webViews
        let link = allow ? webviews.links["Continue as Alex Mercer"] : webviews.links["Try unlisted account"]
        XCTAssertTrue(link.waitForExistence(timeout: 8))
        link.tap()
    }

    private func attach(_ app: XCUIApplication, name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func enableFaceIDToggle(in app: XCUIApplication) {
        let toggle = app.switches["toggle-faceid-lock"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 6))
        let switchControl = toggle.switches.firstMatch.exists ? toggle.switches.firstMatch : toggle
        switchControl.tap()
        let turnedOn = NSPredicate(format: "value == '1'")
        let exp = XCTNSPredicateExpectation(predicate: turnedOn, object: switchControl)
        XCTAssertEqual(XCTWaiter.wait(for: [exp], timeout: 4), .completed, "Expected Face ID toggle to turn on")
        // Allow UserDefaults XPC flush to settle before app.terminate()
        usleep(300_000)
    }

    func testJ01_SignInRefusalAndSuccess() {
        server.setSignedIn(false)
        let app = launchApp(extraArgs: ["-FreshSession", "-ResetFaceID"])

        completeMockSignIn(in: app, allow: false)
        XCTAssertTrue(app.staticTexts["sign-in-error"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["copy-sign-in-diagnostics"].exists)

        completeMockSignIn(in: app, allow: true)
        XCTAssertTrue(app.staticTexts["net-worth-hero-value"].waitForExistence(timeout: 8))
    }

    func testJ02_OverviewPeriodAndHouseholdScope() {
        server.setSignedIn(true)
        let app = launchApp(extraArgs: ["-ResetFaceID"])
        XCTAssertTrue(app.staticTexts["net-worth-hero-value"].waitForExistence(timeout: 8))

        app.buttons["nw-range-1Y"].tap()
        let scope = app.segmentedControls["scope-picker"]
        XCTAssertTrue(scope.waitForExistence(timeout: 4))
        scope.buttons["Household"].tap()
        XCTAssertTrue(app.staticTexts["Household net worth"].waitForExistence(timeout: 4))
    }

    func testJ03_AccountsManualCRUDAndHostedLink() {
        server.setSignedIn(true)
        let app = launchApp(extraArgs: ["-ResetFaceID"])
        XCTAssertTrue(app.staticTexts["net-worth-hero-value"].waitForExistence(timeout: 8))

        app.tabBars.buttons["Accounts"].tap()
        XCTAssertTrue(app.staticTexts["Household Checking"].waitForExistence(timeout: 6))

        app.buttons["add-manual-account-button"].tap()
        let nameField = app.textFields["manual-account-name"]
        XCTAssertTrue(nameField.waitForExistence(timeout: 4))
        nameField.tap()
        nameField.typeText("Bike Reserve")
        let balField = app.textFields["manual-account-balance"]
        balField.tap()
        balField.typeText("1500")
        app.buttons["manual-account-save-button"].tap()
        XCTAssertTrue(app.staticTexts["Bike Reserve"].waitForExistence(timeout: 6))

        app.buttons["connect-bank-button"].tap()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let cont = springboard.alerts.buttons["Continue"]
        if cont.waitForExistence(timeout: 3) {
            cont.tap()
        }
        let finish = app.webViews.links["Finish linking Sandbox Bank"]
        if finish.waitForExistence(timeout: 6) {
            finish.tap()
        }
        XCTAssertTrue(app.staticTexts["Household Checking"].waitForExistence(timeout: 6))
    }

    func testJ04_TransactionsFilterAndCategorize() {
        server.setSignedIn(true)
        let app = launchApp(extraArgs: ["-ResetFaceID"])
        XCTAssertTrue(app.staticTexts["net-worth-hero-value"].waitForExistence(timeout: 8))

        app.tabBars.buttons["Activity"].tap()
        let filter = app.segmentedControls["transactions-filter-picker"]
        XCTAssertTrue(filter.waitForExistence(timeout: 6))
        filter.buttons["Uncategorized"].tap()

        let row = app.buttons["transaction-row-12"]
        XCTAssertTrue(row.waitForExistence(timeout: 6))
        row.tap()

        let coffee = app.buttons["category-option-FOOD_AND_DRINK_COFFEE"]
        XCTAssertTrue(coffee.waitForExistence(timeout: 6))
        coffee.tap()
        app.buttons["category-save-button"].tap()
        XCTAssertTrue(app.staticTexts["No matching transactions"].waitForExistence(timeout: 6))
    }

    func testJ05_InvestmentsAndPlanTabs() {
        server.setSignedIn(true)
        let app = launchApp(extraArgs: ["-ResetFaceID"])
        XCTAssertTrue(app.staticTexts["net-worth-hero-value"].waitForExistence(timeout: 8))

        app.tabBars.buttons["Invest"].tap()
        XCTAssertTrue(app.staticTexts["portfolio-hero-value"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["VTI"].exists)

        app.tabBars.buttons["Plan"].tap()
        let picker = app.segmentedControls["plan-section-picker"]
        XCTAssertTrue(picker.waitForExistence(timeout: 6))
        picker.buttons["Recurring"].tap()
        XCTAssertTrue(app.staticTexts["Cloud Stream"].waitForExistence(timeout: 4))

        picker.buttons["FIRE"].tap()
        XCTAssertTrue(app.staticTexts["fire-hero-age"].waitForExistence(timeout: 4))
        app.buttons["fire-assumptions-button"].tap()
        let save = app.buttons["fire-assumptions-save"]
        XCTAssertTrue(save.waitForExistence(timeout: 4))
        save.tap()
    }

    func testJ06_AccountFaceIDLockAndSignOut() {
        server.setSignedIn(true)
        let app = launchApp(extraArgs: ["-SimulateFaceID", "-ResetFaceID"])
        XCTAssertTrue(app.staticTexts["net-worth-hero-value"].waitForExistence(timeout: 8))

        app.buttons["open-account-sheet"].tap()
        enableFaceIDToggle(in: app)
        app.buttons["account-sheet-done"].tap()
        app.terminate()

        // Relaunch with failing Face ID -> locked screen must block dashboard.
        let lockedApp = launchApp(extraArgs: ["-FailFaceID"])
        XCTAssertTrue(lockedApp.buttons["unlock-with-faceid"].waitForExistence(timeout: 8))
        XCTAssertFalse(lockedApp.staticTexts["net-worth-hero-value"].exists)
        lockedApp.terminate()

        // Relaunch with simulated Face ID -> unlocks cleanly and sign-out returns to SignInView.
        let unlockedApp = launchApp(extraArgs: ["-SimulateFaceID"])
        XCTAssertTrue(unlockedApp.staticTexts["net-worth-hero-value"].waitForExistence(timeout: 8))
        unlockedApp.buttons["open-account-sheet"].tap()
        let signOutBtn = unlockedApp.buttons["sign-out-this-phone"]
        XCTAssertTrue(signOutBtn.waitForExistence(timeout: 6))
        signOutBtn.tap()
        let confirm = unlockedApp.buttons.matching(
            NSPredicate(format: "label == 'Sign out' AND identifier != 'sign-out-this-phone'")
        ).firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 4))
        confirm.tap()
        XCTAssertTrue(unlockedApp.buttons["continue-with-google"].waitForExistence(timeout: 8))
    }

    func testJ07_VisualEvidenceCapture() throws {
        guard let mode = ProcessInfo.processInfo.environment["CAPTURE_EVIDENCE"], !mode.isEmpty else {
            throw XCTSkip("Set TEST_RUNNER_CAPTURE_EVIDENCE=light|dark to capture visual evidence")
        }

        // 1. Sign-in screen
        server.setSignedIn(false)
        let signInApp = launchApp(extraArgs: ["-FreshSession", "-ResetFaceID"])
        XCTAssertTrue(signInApp.buttons["continue-with-google"].waitForExistence(timeout: 8))
        attach(signInApp, name: "\(mode)-01-signin")
        signInApp.terminate()

        // 2. Signed-in tabs + Account sheet
        server.setSignedIn(true)
        let app = launchApp(extraArgs: ["-SimulateFaceID", "-ResetFaceID"])
        XCTAssertTrue(app.staticTexts["net-worth-hero-value"].waitForExistence(timeout: 8))
        attach(app, name: "\(mode)-02-overview")

        app.tabBars.buttons["Accounts"].tap()
        XCTAssertTrue(app.staticTexts["Household Checking"].waitForExistence(timeout: 6))
        attach(app, name: "\(mode)-03-accounts")

        app.tabBars.buttons["Activity"].tap()
        XCTAssertTrue(app.staticTexts["Harbor Grocer"].waitForExistence(timeout: 6))
        attach(app, name: "\(mode)-04-activity")

        app.tabBars.buttons["Invest"].tap()
        XCTAssertTrue(app.staticTexts["portfolio-hero-value"].waitForExistence(timeout: 6))
        attach(app, name: "\(mode)-05-invest")

        app.tabBars.buttons["Plan"].tap()
        XCTAssertTrue(app.segmentedControls["plan-section-picker"].waitForExistence(timeout: 6))
        attach(app, name: "\(mode)-06-plan-trends")

        app.segmentedControls["plan-section-picker"].buttons["FIRE"].tap()
        XCTAssertTrue(app.staticTexts["fire-hero-age"].waitForExistence(timeout: 4))
        attach(app, name: "\(mode)-07-plan-fire")

        app.buttons["open-account-sheet"].tap()
        XCTAssertTrue(app.switches["toggle-faceid-lock"].waitForExistence(timeout: 6))
        attach(app, name: "\(mode)-08-account-faceid")
        enableFaceIDToggle(in: app)
        app.terminate()

        // 3. Locked screen
        let lockedApp = launchApp(extraArgs: ["-FailFaceID"])
        XCTAssertTrue(lockedApp.buttons["unlock-with-faceid"].waitForExistence(timeout: 8))
        attach(lockedApp, name: "\(mode)-09-locked")
    }

    func testJ08_LiveStackSmoke() throws {
        guard let liveURL = ProcessInfo.processInfo.environment["LIVE_E2E_URL"], !liveURL.isEmpty else {
            throw XCTSkip("Set TEST_RUNNER_LIVE_E2E_URL to run live local stack smoke test")
        }

        let app = XCUIApplication()
        app.launchArguments = [
            "-uiTesting",
            "-EphemeralAuth",
            "-FreshSession",
            "-ResetFaceID",
            "-SimulateFaceID",
            "-AppleLocale", "en_US",
            "-address", liveURL,
        ]
        app.launch()

        let signInButton = app.buttons["continue-with-google"]
        XCTAssertTrue(signInButton.waitForExistence(timeout: 8))
        signInButton.tap()

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let cont = springboard.alerts.buttons["Continue"]
        if cont.waitForExistence(timeout: 4) {
            cont.tap()
        }

        // Live OtterID + FakeGoogle auto-redirect through ottermint://auth -> real Next.js -> real PG 17.
        let hero = app.staticTexts["net-worth-hero-value"]
        XCTAssertTrue(hero.waitForExistence(timeout: 15), "Expected live net worth hero after real OtterID SSO")
        XCTAssertEqual(hero.label, "$348,080")
        attach(app, name: "live-e2e-01-overview")

        // Create a real manual account persisted in PostgreSQL 17.
        app.tabBars.buttons["Accounts"].tap()
        let addBtn = app.buttons["add-manual-account-button"]
        XCTAssertTrue(addBtn.waitForExistence(timeout: 6))
        addBtn.tap()
        let nameField = app.textFields["manual-account-name"]
        XCTAssertTrue(nameField.waitForExistence(timeout: 4))
        nameField.tap()
        nameField.typeText("Live E2E Reserve")
        let balField = app.textFields["manual-account-balance"]
        balField.tap()
        balField.typeText("2500")
        app.buttons["manual-account-save-button"].tap()
        XCTAssertTrue(app.staticTexts["Live E2E Reserve"].waitForExistence(timeout: 8))

        // Verify live OtterID profile and Otter MCP grant toggle, then sign out.
        app.buttons["open-account-sheet"].tap()
        let nameRow = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Alex Mercer")).firstMatch
        XCTAssertTrue(nameRow.waitForExistence(timeout: 8))
        let emailRow = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "alex@example.test")).firstMatch
        XCTAssertTrue(emailRow.exists)
        XCTAssertTrue(app.switches["toggle-grant-otter-server"].waitForExistence(timeout: 6))
        attach(app, name: "live-e2e-02-account-sheet")

        let signOutBtn = app.buttons["sign-out-this-phone"]
        XCTAssertTrue(signOutBtn.waitForExistence(timeout: 6))
        signOutBtn.tap()
        let confirm = app.buttons.matching(
            NSPredicate(format: "label == 'Sign out' AND identifier != 'sign-out-this-phone'")
        ).firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 4))
        confirm.tap()
        XCTAssertTrue(app.buttons["continue-with-google"].waitForExistence(timeout: 8))
    }
}
