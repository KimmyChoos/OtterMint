import Foundation

private nonisolated final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

nonisolated enum MintAPIError: Error, Equatable, Sendable {
    case unauthorized
    case serviceUnavailable
    case httpStatus(Int, String?)
    case decodingFailed
}

@MainActor
final class MintClient {
    /// `(method, pathAndQuery, body) -> (httpStatus, responseData)`
    typealias Transport = @MainActor (String, String, Data?) async throws -> (Int, Data)

    let baseURL: URL
    private let send: Transport

    init(baseURL: URL? = nil, transport: Transport? = nil) {
        let resolvedBase = baseURL ?? UITestLaunch.configuredBaseURL
        self.baseURL = resolvedBase
        if let transport {
            self.send = transport
            return
        }
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.timeoutIntervalForResource = 15
        let session = URLSession(configuration: config, delegate: NoRedirectDelegate(), delegateQueue: nil)
        self.send = { method, pathAndQuery, body in
            let key = try DeviceKey.get()
            let cleanBase = resolvedBase.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            let full = pathAndQuery.hasPrefix("/") ? "\(cleanBase)\(pathAndQuery)" : "\(cleanBase)/\(pathAndQuery)"
            guard let url = URL(string: full) else {
                throw URLError(.badURL)
            }
            var request = URLRequest(url: url)
            request.httpMethod = method
            request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            if let body {
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = body
            }
            let (data, response) = try await session.data(for: request)
            return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
        }
    }

    func rawRequest(_ method: String, _ pathAndQuery: String, body: Data? = nil) async throws -> (Int, Data) {
        try await send(method, pathAndQuery, body)
    }

    private func decodeJSON<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            let withFrac = ISO8601DateFormatter()
            withFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let date = withFrac.date(from: text) { return date }
            let basic = ISO8601DateFormatter()
            basic.formatOptions = [.withInternetDateTime]
            if let date = basic.date(from: text) { return date }
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Invalid ISO date"))
        }
        return try decoder.decode(T.self, from: data)
    }

    private func errorMessage(from data: Data) -> String? {
        struct ErrorBody: Decodable { let error: String? }
        return try? JSONDecoder().decode(ErrorBody.self, from: data).error
    }

    private func request<T: Decodable>(
        _ method: String,
        _ path: String,
        payload: (some Encodable)? = Optional<String>.none
    ) async throws -> T {
        let bodyData = try payload.map { try JSONEncoder().encode($0) }
        let (status, data) = try await send(method, path, bodyData)
        if status == 401 { throw MintAPIError.unauthorized }
        if status == 503 { throw MintAPIError.serviceUnavailable }
        guard (200...299).contains(status) else {
            throw MintAPIError.httpStatus(status, errorMessage(from: data))
        }
        do {
            return try decodeJSON(T.self, from: data)
        } catch {
            throw MintAPIError.decodingFailed
        }
    }

    private func requestVoid(
        _ method: String,
        _ path: String,
        payload: (some Encodable)? = Optional<String>.none
    ) async throws {
        let bodyData = try payload.map { try JSONEncoder().encode($0) }
        let (status, data) = try await send(method, path, bodyData)
        if status == 401 { throw MintAPIError.unauthorized }
        if status == 503 { throw MintAPIError.serviceUnavailable }
        guard (200...299).contains(status) else {
            throw MintAPIError.httpStatus(status, errorMessage(from: data))
        }
    }

    // MARK: - Auth

    func fetchAuthConfig() async throws -> OtterMintAuthConfig {
        try await request("GET", "/api/auth/native/config")
    }

    func createNativeSession(oauthCode: String, codeVerifier: String, phone: String) async throws -> (Int, Data) {
        struct Payload: Encodable {
            let oauthCode: String
            let codeVerifier: String
            let phone: String
        }
        let body = try JSONEncoder().encode(Payload(oauthCode: oauthCode, codeVerifier: codeVerifier, phone: phone))
        return try await send("POST", "/api/auth/native/session", body)
    }

    func fetchMe() async throws -> OtterMintMe {
        try await request("GET", "/api/auth/native/me")
    }

    func updateDisplayName(_ name: String) async throws {
        struct Payload: Encodable { let displayName: String }
        try await requestVoid("PUT", "/api/auth/me", payload: Payload(displayName: name))
    }

    func signOutDevice(id: String, isSelf: Bool) async throws {
        struct Payload: Encodable {
            let id: String
            let `self`: Bool
        }
        try await requestVoid("POST", "/api/auth/native/sign-out", payload: Payload(id: id, self: isSelf))
    }

    func setConnectedAppGrant(clientId: String, enabled: Bool) async throws {
        struct Payload: Encodable {
            let clientId: String
            let enabled: Bool
        }
        try await requestVoid("POST", "/api/auth/otter-id/grants", payload: Payload(clientId: clientId, enabled: enabled))
    }

    func deleteAccount() async throws {
        struct Payload: Encodable { let confirmDelete: Bool }
        try await requestVoid("DELETE", "/api/auth/delete-account", payload: Payload(confirmDelete: true))
    }

    // MARK: - Accounts & Plaid Hosted Link

    func fetchAccounts() async throws -> AccountsResponse {
        try await request("GET", "/api/accounts")
    }

    func refreshAccounts() async throws -> RefreshResponse {
        try await request("POST", "/api/accounts/refresh")
    }

    func fetchManualAccounts() async throws -> ManualAccountsResponse {
        try await request("GET", "/api/manual-accounts")
    }

    func createManualAccount(_ input: ManualAccountInput) async throws -> ManualAccountMutationResponse {
        try await request("POST", "/api/manual-accounts", payload: input)
    }

    func updateManualAccount(_ input: ManualAccountInput) async throws -> ManualAccountMutationResponse {
        try await request("PUT", "/api/manual-accounts", payload: input)
    }

    func deleteManualAccount(id: Int) async throws {
        try await requestVoid("DELETE", "/api/manual-accounts?id=\(id)")
    }

    func createHostedLinkToken() async throws -> HostedLinkTokenResponse {
        struct Payload: Encodable {
            let mode: String
            let completionRedirectUri: String
        }
        return try await request(
            "POST",
            "/api/plaid/create-link-token",
            payload: Payload(mode: "hosted", completionRedirectUri: "ottermint://plaid-complete")
        )
    }

    func createHostedUpdateLinkToken(itemId: Int) async throws -> HostedLinkTokenResponse {
        struct Payload: Encodable {
            let itemId: Int
            let mode: String
            let completionRedirectUri: String
        }
        return try await request(
            "POST",
            "/api/plaid/create-update-link-token",
            payload: Payload(itemId: itemId, mode: "hosted", completionRedirectUri: "ottermint://plaid-complete")
        )
    }

    func completeHostedLink(linkToken: String, mode: String, itemId: Int? = nil) async throws -> HostedLinkCompleteResponse {
        struct Payload: Encodable {
            let link_token: String
            let mode: String
            let itemId: Int?
        }
        return try await request(
            "POST",
            "/api/plaid/hosted-link/complete",
            payload: Payload(link_token: linkToken, mode: mode, itemId: itemId)
        )
    }

    // MARK: - Net Worth & Transactions

    func fetchNetWorth(days: Int) async throws -> NetWorthResponse {
        try await request("GET", "/api/net-worth?days=\(days)")
    }

    func fetchGroupNetWorth(groupId: String, days: Int) async throws -> NetWorthResponse {
        try await request("GET", "/api/groups/\(groupId)/net-worth?days=\(days)")
    }

    func fetchTransactions(limit: Int = 200) async throws -> TransactionsResponse {
        try await request("GET", "/api/transactions?limit=\(limit)")
    }

    func fetchCategories() async throws -> CategoriesResponse {
        try await request("GET", "/api/categories")
    }

    func fetchUncategorized() async throws -> UncategorizedResponse {
        try await request("GET", "/api/analytics/uncategorized")
    }

    func fetchSimilarTransactions(id: Int) async throws -> SimilarTransactionsResponse {
        try await request("GET", "/api/transactions/\(id)/similar")
    }

    func saveTransactionCategory(id: Int, primary: String, detailed: String, applyToSimilar: Bool) async throws {
        struct Payload: Encodable {
            let category: String
            let categoryDetailed: String
            let applyToSimilar: Bool
        }
        try await requestVoid(
            "PUT",
            "/api/transactions/\(id)/category",
            payload: Payload(category: primary, categoryDetailed: detailed, applyToSimilar: applyToSimilar)
        )
    }

    func resetTransactionCategory(id: Int) async throws {
        try await requestVoid("DELETE", "/api/transactions/\(id)/category")
    }

    func fetchCategoryMemories() async throws -> CategoryMemoriesResponse {
        try await request("GET", "/api/category-memories")
    }

    func deleteCategoryMemory(id: Int) async throws {
        try await requestVoid("DELETE", "/api/category-memories/\(id)")
    }

    // MARK: - Analytics & FIRE

    func fetchCashflow(months: Int = 12) async throws -> CashflowResponse {
        try await request("GET", "/api/analytics/cashflow?months=\(months)")
    }

    func fetchCashflowItems(from: String, to: String, flow: String, category: String? = nil) async throws -> CashflowItemsResponse {
        var path = "/api/analytics/cashflow/items?from=\(from)&to=\(to)&flow=\(flow)"
        if let category {
            path += "&category=\(category)"
        }
        return try await request("GET", path)
    }

    func fetchRecurring() async throws -> RecurringResponse {
        try await request("GET", "/api/analytics/recurring")
    }

    func fetchInvestments(days: Int) async throws -> InvestmentsResponse {
        try await request("GET", "/api/analytics/investments?days=\(days)")
    }

    func fetchFire() async throws -> FireResponse {
        try await request("GET", "/api/fire")
    }

    func saveFirePlan(_ plan: FirePlan) async throws -> FireSaveResponse {
        try await request("PUT", "/api/fire", payload: plan)
    }

    // MARK: - Household & Share Links

    func fetchGroups() async throws -> GroupsResponse {
        try await request("GET", "/api/groups")
    }

    func createGroup(name: String?) async throws -> GroupCreateResponse {
        struct Payload: Encodable { let name: String? }
        return try await request("POST", "/api/groups", payload: Payload(name: name))
    }

    func disbandGroup(id: String) async throws {
        try await requestVoid("DELETE", "/api/groups/\(id)")
    }

    func fetchGroupMembers(groupId: String) async throws -> GroupMembersResponse {
        try await request("GET", "/api/groups/\(groupId)/members")
    }

    func removeGroupMember(groupId: String, userId: String) async throws {
        try await requestVoid("DELETE", "/api/groups/\(groupId)/members?userId=\(userId)")
    }

    func fetchGroupInvitations(groupId: String) async throws -> GroupInvitationsResponse {
        try await request("GET", "/api/groups/\(groupId)/invitations")
    }

    func createGroupInvitation(groupId: String, email: String?) async throws -> GroupInvitationCreateResponse {
        struct Payload: Encodable { let email: String? }
        return try await request("POST", "/api/groups/\(groupId)/invitations", payload: Payload(email: email))
    }

    func revokeGroupInvitation(groupId: String, token: String) async throws {
        try await requestVoid("DELETE", "/api/groups/\(groupId)/invitations?token=\(token)")
    }

    func fetchGroupAccounts(groupId: String) async throws -> HouseholdAccountsResponse {
        try await request("GET", "/api/groups/\(groupId)/accounts")
    }

    func previewInvite(token: String) async throws -> InvitePreview {
        try await request("GET", "/api/invite/\(token)")
    }

    func acceptInvite(groupId: String, token: String) async throws {
        try await requestVoid("POST", "/api/groups/\(groupId)/invitations/\(token)/accept")
    }

    func fetchShareLinks() async throws -> ShareLinksResponse {
        try await request("GET", "/api/share-links")
    }

    func createShareLink(
        label: String?,
        includeNetWorth: Bool,
        includeBalances: Bool,
        includeTransactions: Bool,
        expiresInDays: Int
    ) async throws -> ShareLinkCreateResponse {
        struct Payload: Encodable {
            let label: String?
            let includeNetWorth: Bool
            let includeBalances: Bool
            let includeTransactions: Bool
            let expiresInDays: Int
        }
        return try await request(
            "POST",
            "/api/share-links",
            payload: Payload(
                label: label,
                includeNetWorth: includeNetWorth,
                includeBalances: includeBalances,
                includeTransactions: includeTransactions,
                expiresInDays: expiresInDays
            )
        )
    }

    func revokeShareLink(id: String) async throws {
        try await requestVoid("DELETE", "/api/share-links?id=\(id)")
    }
}
