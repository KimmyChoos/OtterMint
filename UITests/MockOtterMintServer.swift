import Foundation
import Network

/// Embedded loopback mock server for OtterMint XCUITests.
/// Strictly synthetic fixture data only — zero real banks, accounts, or household info.
final class MockOtterMintServer: @unchecked Sendable {
    private let queue = DispatchQueue(label: "com.justinchoo.OtterMint.mockserver")
    private var listener: NWListener?
    private(set) var port: UInt16 = 0
    private var signedIn = false
    private var faceIDAppEnabled = true
    private var manualAccounts: [[String: Any]] = [
        [
            "id": 101,
            "name": "Home Equity (Mock)",
            "type": "asset",
            "subtype": "real estate",
            "balance": "120000.00",
            "isoCurrencyCode": "USD",
            "notes": "Synthetic fixture",
        ]
    ]
    private var nextManualId = 102
    private var txCategory: String = "UNCATEGORIZED"
    private var txCategoryDetailed: String = "UNCATEGORIZED"

    var baseURL: String { "http://127.0.0.1:\(port)" }

    func start() throws {
        let params = NWParameters.tcp
        let listener = try NWListener(using: params, on: .any)
        let ready = DispatchSemaphore(value: 0)

        listener.stateUpdateHandler = { state in
            if case .ready = state {
                if let assigned = listener.port?.rawValue {
                    self.port = assigned
                }
                ready.signal()
            }
        }
        listener.newConnectionHandler = { [weak self] conn in
            self?.handle(conn)
        }
        self.listener = listener
        listener.start(queue: queue)
        if ready.wait(timeout: .now() + 5) == .timedOut || port == 0 {
            throw NSError(domain: "MockServer", code: 1)
        }
    }

    func stop() {
        listener?.cancel()
        listener = nil
    }

    func setSignedIn(_ value: Bool) {
        queue.sync { signedIn = value }
    }

    private func handle(_ conn: NWConnection) {
        conn.start(queue: queue)
        conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, _, _ in
            guard let self, let data, let raw = String(data: data, encoding: .utf8) else {
                conn.cancel()
                return
            }
            let response = self.route(raw)
            conn.send(content: response, completion: .contentProcessed { _ in
                conn.cancel()
            })
        }
    }

    private func route(_ raw: String) -> Data {
        let parts = raw.components(separatedBy: "\r\n\r\n")
        let headLines = parts.first?.components(separatedBy: "\r\n") ?? []
        let requestLine = headLines.first?.components(separatedBy: " ") ?? []
        guard requestLine.count >= 2 else { return http(400, json(["error": "bad request"])) }
        let method = requestLine[0]
        let target = requestLine[1]
        let bodyString = parts.count > 1 ? parts.dropFirst().joined(separator: "\r\n\r\n") : ""
        let components = URLComponents(string: "http://127.0.0.1:\(port)\(target)")
        let path = components?.path ?? target
        let query = Dictionary(
            uniqueKeysWithValues: (components?.queryItems ?? []).map { ($0.name, $0.value ?? "") }
        )

        if path == "/id/authorize" {
            let state = query["state"] ?? ""
            let html = """
            <!doctype html>
            <html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mock Otter ID</title></head>
            <body style="font-family:system-ui;padding:24px">
              <h2>Mock Google Sign-In</h2>
              <p><a id="ok" href="ottermint://auth?code=mock-code-ok&amp;state=\(state)">Continue as Alex Mercer</a></p>
              <p><a id="deny" href="ottermint://auth?error=access_denied&amp;state=\(state)&amp;error_description=Only+accounts+on+this+household+list+can+use+Otter.">Try unlisted account</a></p>
            </body></html>
            """
            return http(200, Data(html.utf8), contentType: "text/html; charset=utf-8")
        }

        if path == "/mock-plaid-link" {
            let html = """
            <!doctype html>
            <html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mock Plaid</title></head>
            <body style="font-family:system-ui;padding:24px">
              <h2>Mock Plaid Hosted Link</h2>
              <p><a id="finish" href="ottermint://plaid-complete?status=success">Finish linking Sandbox Bank</a></p>
            </body></html>
            """
            return http(200, Data(html.utf8), contentType: "text/html; charset=utf-8")
        }

        if path == "/api/auth/native/config" {
            return http(200, json([
                "google": [
                    "authorizeUrl": "\(baseURL)/id/authorize",
                    "clientId": "ottermint-ios",
                    "redirectUri": "ottermint://auth",
                ]
            ]))
        }

        if method == "POST" && path == "/api/auth/native/session" {
            signedIn = true
            return http(200, json([
                "userId": "u-alex",
                "name": "Alex Mercer",
                "email": "alex@example.test",
                "owner": true,
            ]))
        }

        if !signedIn {
            return http(401, json(["error": "Unauthorized"]))
        }

        switch (method, path) {
        case ("GET", "/api/auth/native/me"):
            return http(200, json([
                "userId": "u-alex",
                "name": "Alex Mercer",
                "email": "alex@example.test",
                "owner": true,
                "googleLinked": true,
                "phones": [[
                    "id": "p-1",
                    "name": "iPhone Simulator",
                    "added": "2026-12-29T12:00:00Z",
                    "lastSeen": "2026-12-29T16:00:00Z",
                    "current": true,
                ]],
                "connectedApps": [[
                    "clientId": "otter-server",
                    "name": "Otter",
                    "enabled": faceIDAppEnabled,
                    "scopes": ["net_worth:read"],
                ]],
            ]))

        case ("POST", "/api/auth/native/sign-out"):
            signedIn = false
            return http(200, json(["ok": true]))

        case ("POST", "/api/auth/otter-id/grants"):
            if let obj = parseJSON(bodyString), let enabled = obj["enabled"] as? Bool {
                faceIDAppEnabled = enabled
            }
            return http(200, json(["ok": true]))

        case ("GET", "/api/accounts"):
            return http(200, json([
                "accounts": [
                    [
                        "id": 1, "accountId": "chk-1", "name": "Household Checking",
                        "type": "depository", "subtype": "checking", "mask": "1042",
                        "currentBalance": "14820.55", "availableBalance": "14600.00",
                        "institutionName": "Harbor Bank", "lastRefreshedAt": "2026-12-29T23:45:00Z",
                    ],
                    [
                        "id": 2, "accountId": "inv-1", "name": "Joint Brokerage",
                        "type": "investment", "subtype": "brokerage", "mask": "8821",
                        "currentBalance": "215400.00",
                        "institutionName": "Summit Brokerage", "lastRefreshedAt": "2026-12-29T23:45:00Z",
                    ],
                    [
                        "id": 3, "accountId": "cc-1", "name": "Everyday Rewards Card",
                        "type": "credit", "subtype": "credit card", "mask": "3390",
                        "currentBalance": "2140.18", "limitAmount": "18000.00",
                        "institutionName": "Metro Credit", "lastRefreshedAt": "2026-12-29T23:45:00Z",
                    ],
                ],
                "itemStatuses": [
                    ["id": 1, "itemId": "it-1", "institutionName": "Harbor Bank"],
                ],
            ]))

        case ("POST", "/api/accounts/refresh"):
            return http(200, json(["success": true, "refreshedCount": 1]))

        case ("GET", "/api/manual-accounts"):
            return http(200, json(["manualAccounts": manualAccounts]))

        case ("POST", "/api/manual-accounts"):
            let obj = parseJSON(bodyString) ?? [:]
            let item: [String: Any] = [
                "id": nextManualId,
                "name": obj["name"] ?? "Manual Asset",
                "type": obj["type"] ?? "asset",
                "subtype": obj["subtype"] ?? NSNull(),
                "balance": obj["balance"] ?? "0.00",
                "isoCurrencyCode": "USD",
            ]
            nextManualId += 1
            manualAccounts.append(item)
            return http(201, json(["manualAccount": item]))

        case ("PUT", "/api/manual-accounts"):
            let obj = parseJSON(bodyString) ?? [:]
            let id = obj["id"] as? Int ?? -1
            if let idx = manualAccounts.firstIndex(where: { ($0["id"] as? Int) == id }) {
                manualAccounts[idx]["name"] = obj["name"] ?? manualAccounts[idx]["name"]!
                manualAccounts[idx]["balance"] = obj["balance"] ?? manualAccounts[idx]["balance"]!
                return http(200, json(["manualAccount": manualAccounts[idx]]))
            }
            return http(404, json(["error": "Not found"]))

        case ("DELETE", "/api/manual-accounts"):
            let id = Int(query["id"] ?? "") ?? -1
            manualAccounts.removeAll { ($0["id"] as? Int) == id }
            return http(200, json(["success": true]))

        case ("POST", "/api/plaid/create-link-token"):
            return http(200, json([
                "link_token": "link-mock-1",
                "hosted_link_url": "\(baseURL)/mock-plaid-link",
            ]))

        case ("POST", "/api/plaid/hosted-link/complete"):
            return http(200, json(["success": true, "linkedCount": 1, "itemIds": [99]]))

        case ("GET", "/api/net-worth"):
            return http(200, json([
                "snapshots": [
                    ["date": "2026-10-01", "totalAssets": "335000.00", "totalLiabilities": "2500.00", "netWorth": "332500.00", "adjustedNetWorth": "332500.00"],
                    ["date": "2026-11-01", "totalAssets": "342000.00", "totalLiabilities": "2300.00", "netWorth": "339700.00", "adjustedNetWorth": "339700.00"],
                    ["date": "2026-12-01", "totalAssets": "346800.00", "totalLiabilities": "2200.00", "netWorth": "344600.00", "adjustedNetWorth": "344600.00"],
                    ["date": "2026-12-29", "totalAssets": "350220.55", "totalLiabilities": "2140.18", "netWorth": "348080.37", "adjustedNetWorth": "348080.37"],
                ],
                "periodChange": ["reported": "15580.37", "normalized": "15580.37"],
            ]))

        case ("GET", "/api/groups"):
            return http(200, json([
                "groups": [[
                    "id": "g-1", "name": "Mercer Household", "role": "owner",
                    "memberCount": 2, "createdAt": "2026-01-01T00:00:00Z",
                ]]
            ]))

        case ("GET", "/api/groups/g-1/members"):
            return http(200, json([
                "members": [
                    ["id": 1, "userId": "u-alex", "role": "owner", "joinedAt": "2026-01-01T00:00:00Z", "displayName": "Alex Mercer", "email": "alex@example.test"],
                    ["id": 2, "userId": "u-sam", "role": "member", "joinedAt": "2026-01-02T00:00:00Z", "displayName": "Sam Mercer", "email": "sam@example.test"],
                ]
            ]))

        case ("GET", "/api/groups/g-1/invitations"):
            return http(200, json(["invitations": []]))

        case ("GET", "/api/groups/g-1/accounts"):
            return http(200, json([
                "accounts": [
                    ["id": 1, "accountId": "chk-1", "name": "Household Checking", "type": "depository", "mask": "1042", "currentBalance": "14820.55", "institutionName": "Harbor Bank"],
                    ["id": 2, "accountId": "inv-1", "name": "Joint Brokerage", "type": "investment", "mask": "8821", "currentBalance": "215400.00", "institutionName": "Summit Brokerage"],
                    ["id": 4, "accountId": "sam-sav", "name": "Partner Savings", "type": "depository", "mask": "5501", "currentBalance": "42000.00", "institutionName": "Harbor Bank"],
                ],
                "manualAccounts": manualAccounts,
            ]))

        case ("GET", "/api/groups/g-1/net-worth"):
            return http(200, json([
                "snapshots": [
                    ["date": "2026-10-01", "totalAssets": "376000.00", "totalLiabilities": "2500.00", "netWorth": "373500.00"],
                    ["date": "2026-12-29", "totalAssets": "392220.55", "totalLiabilities": "2140.18", "netWorth": "390080.37"],
                ],
                "periodChange": ["reported": "16580.37"],
            ]))

        case ("GET", "/api/transactions"):
            return http(200, json([
                "transactions": [
                    ["id": 11, "accountId": "cc-1", "transactionId": "t-1", "amount": "64.20", "date": "2026-12-29", "merchantName": "Harbor Grocer", "name": "HARBOR GROCER", "category": "FOOD_AND_DRINK", "categoryDetailed": "FOOD_AND_DRINK_GROCERIES", "pending": false],
                    ["id": 12, "accountId": "cc-1", "transactionId": "t-2", "amount": "18.50", "date": "2026-12-28", "merchantName": "Roast Cafe", "name": "ROAST CAFE", "category": txCategory, "categoryDetailed": txCategoryDetailed, "pending": false],
                    ["id": 13, "accountId": "chk-1", "transactionId": "t-3", "amount": "-3400.00", "date": "2026-12-27", "merchantName": "Acme Payroll", "name": "DIRECT DEPOSIT", "category": "INCOME", "categoryDetailed": "INCOME_SALARY", "pending": false],
                    ["id": 14, "accountId": "cc-1", "transactionId": "t-4", "amount": "15.99", "date": "2026-12-26", "merchantName": "Cloud Stream", "name": "CLOUD STREAM", "category": "ENTERTAINMENT", "categoryDetailed": "ENTERTAINMENT_TV_AND_MOVIES", "pending": true],
                ]
            ]))

        case ("GET", "/api/categories"):
            return http(200, json([
                "options": [
                    ["category": "FOOD_AND_DRINK", "categoryDetailed": "FOOD_AND_DRINK_GROCERIES", "label": "Groceries", "groupLabel": "Food and drink"],
                    ["category": "FOOD_AND_DRINK", "categoryDetailed": "FOOD_AND_DRINK_COFFEE", "label": "Coffee", "groupLabel": "Food and drink"],
                    ["category": "ENTERTAINMENT", "categoryDetailed": "ENTERTAINMENT_TV_AND_MOVIES", "label": "Streaming", "groupLabel": "Entertainment"],
                ]
            ]))

        case ("GET", "/api/analytics/uncategorized"):
            let uncCount = txCategoryDetailed == "UNCATEGORIZED" ? 1 : 0
            return http(200, json([
                "groups": uncCount == 0 ? [] : [["id": 12, "key": "roast cafe", "label": "Roast Cafe", "count": 1, "total": "18.50", "firstDate": "2026-12-28", "lastDate": "2026-12-28"]],
                "count": uncCount, "outflow": "18.50", "inflow": "0.00",
            ]))

        case ("GET", "/api/category-memories"):
            return http(200, json([
                "memories": [["id": 1, "matchKey": "harbor grocer", "label": "Harbor Grocer", "category": "FOOD_AND_DRINK", "categoryDetailed": "FOOD_AND_DRINK_GROCERIES", "matchCount": 4]]
            ]))

        case ("GET", "/api/transactions/12/similar"):
            return http(200, json([
                "key": "roast cafe", "label": "Roast Cafe", "similarCount": 1,
                "samples": [], "defaultApply": true, "hasOwnChoice": false, "hasMemory": false, "pending": false,
            ]))

        case ("PUT", "/api/transactions/12/category"):
            if let obj = parseJSON(bodyString) {
                txCategory = obj["category"] as? String ?? "FOOD_AND_DRINK"
                txCategoryDetailed = obj["categoryDetailed"] as? String ?? "FOOD_AND_DRINK_COFFEE"
            }
            return http(200, json(["ok": true]))

        case ("GET", "/api/analytics/cashflow"):
            return http(200, json([
                "months": [
                    ["month": "2026-10", "partial": false, "income": "8200.00", "spending": "4900.00", "savings": "3300.00", "netCashFlow": "3300.00", "spendingByCategory": []],
                    ["month": "2026-11", "partial": false, "income": "8400.00", "spending": "5200.00", "savings": "3200.00", "netCashFlow": "3200.00", "spendingByCategory": []],
                    ["month": "2026-12", "partial": true, "income": "8600.00", "spending": "4600.00", "savings": "4000.00", "netCashFlow": "4000.00", "spendingByCategory": [
                        ["key": "RENT_AND_UTILITIES_RENT", "primary": "RENT_AND_UTILITIES", "total": "2400.00"],
                        ["key": "FOOD_AND_DRINK_GROCERIES", "primary": "FOOD_AND_DRINK", "total": "820.00"],
                        ["key": "TRANSPORTATION_GAS", "primary": "TRANSPORTATION", "total": "210.00"],
                    ]],
                ]
            ]))

        case ("GET", "/api/analytics/recurring"):
            return http(200, json([
                "charges": [
                    ["key": "cloud stream", "merchant": "Cloud Stream", "cadence": "monthly", "amount": "15.99", "monthlyEquivalent": "15.99", "firstDate": "2026-06-01", "lastDate": "2026-12-26", "nextExpected": "2027-01-26", "count": 7, "isNew": false, "categoryKey": "ENTERTAINMENT_TV_AND_MOVIES", "accountName": "Everyday Rewards Card"],
                    ["key": "harbor fiber", "merchant": "Harbor Fiber", "cadence": "monthly", "amount": "75.00", "monthlyEquivalent": "75.00", "firstDate": "2026-01-10", "lastDate": "2026-12-10", "nextExpected": "2027-01-10", "count": 12, "isNew": false, "categoryKey": "RENT_AND_UTILITIES_INTERNET_AND_CABLE", "accountName": "Household Checking"],
                ],
                "monthlyTotal": "90.99", "yearlyTotal": "1091.88", "shareOfSpending": 2, "asOf": "2026-12-29",
            ]))

        case ("GET", "/api/analytics/investments"):
            return http(200, json([
                "today": "2026-12-29", "since": "2026-09-29", "end": "2026-12-29", "firstDate": "2026-01-01",
                "portfolio": [
                    "points": [
                        ["date": "2026-10-01", "value": "198000.00"],
                        ["date": "2026-11-01", "value": "205400.00"],
                        ["date": "2026-12-29", "value": "215400.00"],
                    ],
                    "liveAppended": true,
                ],
                "accounts": [[
                    "accountId": "inv-1", "name": "Joint Brokerage", "mask": "8821",
                    "institutionName": "Summit Brokerage", "subtype": "brokerage",
                    "balance": "215400.00", "points": [],
                    "netGain": ["mode": "lifetime", "startDate": "2026-01-01", "netContributions": "185000.00", "gain": "30400.00", "gainPct": "16.4"],
                ]],
                "incomeTrailingTwelveMonths": [["accountId": "inv-1", "amount": "3840.00"]],
                "positions": [
                    ["accountId": "inv-1", "accountName": "Joint Brokerage", "securityId": "s1", "tickerSymbol": "VTI", "name": "Total Stock Market ETF", "securityType": "etf", "isCashEquivalent": false, "quantity": "500", "price": "282.80", "value": "141400.00", "costBasis": "118000.00"],
                    ["accountId": "inv-1", "accountName": "Joint Brokerage", "securityId": "s2", "tickerSymbol": "VXUS", "name": "Total International ETF", "securityType": "etf", "isCashEquivalent": false, "quantity": "900", "price": "62.22", "value": "56000.00", "costBasis": "49000.00"],
                    ["accountId": "inv-1", "accountName": "Joint Brokerage", "securityId": "s3", "tickerSymbol": "MMF", "name": "Settlement Cash", "securityType": "cash", "isCashEquivalent": true, "quantity": "18000", "price": "1.00", "value": "18000.00", "costBasis": "18000.00"],
                ],
                "activity": [
                    ["id": 1, "date": "2026-12-20", "accountId": "inv-1", "kind": "dividend", "name": "VTI Quarterly Dividend", "amount": "412.50"],
                ],
                "activityTotal": 1,
            ]))

        case ("GET", "/api/fire"):
            return http(200, json([
                "asOf": "2026-12-29",
                "cashflow": ["takeHomeMonthly": 8600, "spendingMonthly": 4600, "cashSavedYearly": 48000, "monthsCounted": 12, "firstMonth": "2026-01", "lastMonth": "2026-12"],
                "accounts": [
                    ["key": "plaid:inv-1", "name": "Joint Brokerage", "detail": "Summit Brokerage · 8821", "source": "plaid", "balance": 215400, "suggestedKind": "brokerage"],
                    ["key": "manual:101", "name": "Home Equity (Mock)", "detail": "Manual account", "source": "manual", "balance": 120000, "suggestedKind": "cash"],
                ],
                "plan": NSNull(),
                "savedAt": NSNull(),
            ]))

        case ("PUT", "/api/fire"):
            let obj = parseJSON(bodyString) ?? [:]
            return http(200, json(["plan": obj, "savedAt": "2026-12-29T23:59:00Z"]))

        case ("GET", "/api/share-links"):
            return http(200, json(["shareLinks": []]))

        default:
            return http(200, json(["ok": true]))
        }
    }

    private func parseJSON(_ raw: String) -> [String: Any]? {
        guard let data = raw.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    private func json(_ value: Any) -> Data {
        (try? JSONSerialization.data(withJSONObject: value, options: [])) ?? Data("{}".utf8)
    }

    private func http(_ status: Int, _ body: Data, contentType: String = "application/json") -> Data {
        let reason = switch status {
        case 200: "OK"
        case 201: "Created"
        case 400: "Bad Request"
        case 401: "Unauthorized"
        case 404: "Not Found"
        default: "Status"
        }
        var header = "HTTP/1.1 \(status) \(reason)\r\n"
        header += "Content-Type: \(contentType)\r\n"
        header += "Content-Length: \(body.count)\r\n"
        header += "Connection: close\r\n\r\n"
        return Data(header.utf8) + body
    }
}
