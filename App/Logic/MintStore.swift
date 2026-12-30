import AuthenticationServices
import Foundation
import Observation

enum FinanceScope: String, CaseIterable, Identifiable {
    case personal = "My Finances"
    case household = "Household"

    var id: String { rawValue }
}

enum NetWorthRange: Int, CaseIterable, Identifiable {
    case oneMonth = 30
    case threeMonths = 90
    case oneYear = 365
    case all = 3650

    var id: Int { rawValue }
    var label: String {
        switch self {
        case .oneMonth: "1M"
        case .threeMonths: "3M"
        case .oneYear: "1Y"
        case .all: "ALL"
        }
    }
}

enum InvestmentRange: Int, CaseIterable, Identifiable {
    case oneMonth = 30
    case threeMonths = 90
    case oneYear = 365
    case all = 3650

    var id: Int { rawValue }
    var label: String {
        switch self {
        case .oneMonth: "1M"
        case .threeMonths: "3M"
        case .oneYear: "1Y"
        case .all: "ALL"
        }
    }
}

@MainActor @Observable
final class MintStore {
    let client: MintClient

    var scope: FinanceScope = .personal
    var netWorthRange: NetWorthRange = .threeMonths
    var showNormalizedNetWorth = false
    var investmentRange: InvestmentRange = .threeMonths
    var selectedInvestmentAccountId: String = "all"

    var isLoading = false
    var isRefreshing = false
    var bannerError: String?
    var toastMessage: String?

    var accounts: [LinkedAccount] = []
    var itemStatuses: [PlaidItemStatus] = []
    var manualAccounts: [ManualAccount] = []
    var netWorth: NetWorthResponse?

    var group: HouseholdGroup?
    var groupMembers: [HouseholdMember] = []
    var groupInvitations: [HouseholdInvitation] = []
    var householdAccounts: [LinkedAccount] = []
    var householdManualAccounts: [ManualAccount] = []
    var householdNetWorth: NetWorthResponse?

    var transactions: [TransactionItem] = []
    var categories: [CategoryOption] = []
    var uncategorized: UncategorizedResponse?
    var categoryMemories: [CategoryMemory] = []

    var cashflow: CashflowResponse?
    var recurring: RecurringResponse?
    var investments: InvestmentsResponse?
    var fire: FireResponse?
    var shareLinks: [ShareLinkItem] = []

    init(client: MintClient) {
        self.client = client
    }

    var hasHousehold: Bool {
        (group?.memberCount ?? 0) > 1
    }

    var activeAccounts: [LinkedAccount] {
        scope == .household && hasHousehold ? householdAccounts : accounts
    }

    var activeManualAccounts: [ManualAccount] {
        scope == .household && hasHousehold ? householdManualAccounts : manualAccounts
    }

    var activeNetWorth: NetWorthResponse? {
        scope == .household && hasHousehold ? householdNetWorth : netWorth
    }

    var lastRefreshed: String? {
        accounts.compactMap(\.lastRefreshedAt).max()
    }

    func reset() {
        accounts = []
        itemStatuses = []
        manualAccounts = []
        netWorth = nil
        group = nil
        groupMembers = []
        groupInvitations = []
        householdAccounts = []
        householdManualAccounts = []
        householdNetWorth = nil
        transactions = []
        categories = []
        uncategorized = nil
        categoryMemories = []
        cashflow = nil
        recurring = nil
        investments = nil
        fire = nil
        shareLinks = []
        bannerError = nil
        toastMessage = nil
        scope = .personal
    }

    func loadAll() async {
        isLoading = true
        bannerError = nil
        defer { isLoading = false }
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await self.loadAccountsAndManual() }
            group.addTask { await self.loadNetWorth() }
            group.addTask { await self.loadTransactionsAndCategories() }
            group.addTask { await self.loadAnalytics() }
            group.addTask { await self.loadInvestments() }
            group.addTask { await self.loadFire() }
            group.addTask { await self.loadGroups() }
            group.addTask { await self.loadShareLinks() }
        }
    }

    func loadAccountsAndManual() async {
        do {
            async let accts = client.fetchAccounts()
            async let manual = client.fetchManualAccounts()
            let (aRes, mRes) = try await (accts, manual)
            accounts = aRes.accounts
            itemStatuses = aRes.itemStatuses
            manualAccounts = mRes.manualAccounts
        } catch {
            bannerError = "Couldn’t load accounts."
        }
    }

    func loadNetWorth() async {
        do {
            netWorth = try await client.fetchNetWorth(days: netWorthRange.rawValue)
            if let group {
                householdNetWorth = try? await client.fetchGroupNetWorth(groupId: group.id, days: netWorthRange.rawValue)
            }
        } catch {
            // Leave prior snapshot visible
        }
    }

    func loadTransactionsAndCategories() async {
        do {
            async let tx = client.fetchTransactions(limit: 200)
            async let cats = client.fetchCategories()
            async let unc = client.fetchUncategorized()
            async let mems = client.fetchCategoryMemories()
            let (tRes, cRes, uRes, mRes) = try await (tx, cats, unc, mems)
            transactions = tRes.transactions
            categories = cRes.options
            uncategorized = uRes
            categoryMemories = mRes.memories
        } catch {
            bannerError = "Couldn’t load transactions."
        }
    }

    func loadAnalytics() async {
        do {
            async let cf = client.fetchCashflow(months: 12)
            async let rec = client.fetchRecurring()
            let (cRes, rRes) = try await (cf, rec)
            cashflow = cRes
            recurring = rRes
        } catch {
            // Keep existing analytics
        }
    }

    func loadInvestments() async {
        do {
            investments = try await client.fetchInvestments(days: investmentRange.rawValue)
        } catch {
            // Keep existing investments
        }
    }

    func loadFire() async {
        do {
            fire = try await client.fetchFire()
        } catch {
            // Keep existing FIRE data
        }
    }

    func loadGroups() async {
        do {
            let res = try await client.fetchGroups()
            group = res.groups.first
            if let current = group {
                async let hh = client.fetchGroupAccounts(groupId: current.id)
                async let mems = client.fetchGroupMembers(groupId: current.id)
                async let hhNw = client.fetchGroupNetWorth(groupId: current.id, days: netWorthRange.rawValue)
                let (hRes, mRes, nwRes) = try await (hh, mems, hhNw)
                householdAccounts = hRes.accounts
                householdManualAccounts = hRes.manualAccounts
                groupMembers = mRes.members
                householdNetWorth = nwRes
                if current.role == "owner" {
                    groupInvitations = (try? await client.fetchGroupInvitations(groupId: current.id))?.invitations ?? []
                }
            } else {
                groupMembers = []
                groupInvitations = []
                householdAccounts = []
                householdManualAccounts = []
                householdNetWorth = nil
                scope = .personal
            }
        } catch {
            // Keep existing group state
        }
    }

    func loadShareLinks() async {
        do {
            shareLinks = try await client.fetchShareLinks().shareLinks
        } catch {
            // Keep existing links
        }
    }

    func refreshBalances() async {
        guard !isRefreshing else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        do {
            let result = try await client.refreshAccounts()
            if let errs = result.errors, !errs.isEmpty {
                toastMessage = "Synced with \(errs.count) institution issue(s)."
            } else {
                toastMessage = "Accounts updated."
            }
            await loadAll()
        } catch {
            bannerError = "Refresh failed. Try again."
        }
    }

    // MARK: - Manual Accounts

    func saveManualAccount(_ input: ManualAccountInput) async -> Bool {
        do {
            if input.id != nil {
                _ = try await client.updateManualAccount(input)
            } else {
                _ = try await client.createManualAccount(input)
            }
            await loadAccountsAndManual()
            await loadNetWorth()
            toastMessage = input.id != nil ? "Account updated." : "Account added."
            return true
        } catch {
            bannerError = "Couldn’t save manual account."
            return false
        }
    }

    func deleteManualAccount(id: Int) async {
        do {
            try await client.deleteManualAccount(id: id)
            await loadAccountsAndManual()
            await loadNetWorth()
            toastMessage = "Account removed."
        } catch {
            bannerError = "Couldn’t delete manual account."
        }
    }

    // MARK: - Plaid Hosted Link

    func connectBank(using authenticate: (URL, String) async throws -> URL?) async {
        do {
            let tokenRes = try await client.createHostedLinkToken()
            guard let urlString = tokenRes.hosted_link_url, let hostedURL = URL(string: urlString) else {
                bannerError = "Plaid Hosted Link isn’t available right now."
                return
            }
            _ = try await authenticate(hostedURL, "ottermint")
            let completion = try await client.completeHostedLink(linkToken: tokenRes.link_token, mode: "link")
            if completion.success {
                toastMessage = "Bank account connected."
                await loadAll()
            } else {
                toastMessage = "Bank connection cancelled."
            }
        } catch let authError as ASWebAuthenticationSessionError where authError.code == .canceledLogin {
            return
        } catch is CancellationError {
            return
        } catch {
            bannerError = "Couldn’t finish bank connection."
        }
    }

    func reauthenticateItem(
        itemId: Int,
        using authenticate: (URL, String) async throws -> URL?
    ) async {
        do {
            let tokenRes = try await client.createHostedUpdateLinkToken(itemId: itemId)
            guard let urlString = tokenRes.hosted_link_url, let hostedURL = URL(string: urlString) else {
                bannerError = "Re-authentication isn’t available right now."
                return
            }
            _ = try await authenticate(hostedURL, "ottermint")
            let completion = try await client.completeHostedLink(
                linkToken: tokenRes.link_token,
                mode: "update",
                itemId: itemId
            )
            if completion.success {
                toastMessage = "Institution re-authenticated."
                await loadAll()
            }
        } catch let authError as ASWebAuthenticationSessionError where authError.code == .canceledLogin {
            return
        } catch is CancellationError {
            return
        } catch {
            bannerError = "Couldn’t re-authenticate institution."
        }
    }

    // MARK: - Categories

    func saveCategory(transactionId: Int, option: CategoryOption, applyToSimilar: Bool) async -> Bool {
        do {
            try await client.saveTransactionCategory(
                id: transactionId,
                primary: option.category,
                detailed: option.categoryDetailed,
                applyToSimilar: applyToSimilar
            )
            await loadTransactionsAndCategories()
            await loadAnalytics()
            toastMessage = "Category saved."
            return true
        } catch {
            bannerError = "Couldn’t update category."
            return false
        }
    }

    func resetCategory(transactionId: Int) async -> Bool {
        do {
            try await client.resetTransactionCategory(id: transactionId)
            await loadTransactionsAndCategories()
            await loadAnalytics()
            return true
        } catch {
            return false
        }
    }

    func forgetMemory(id: Int) async {
        do {
            try await client.deleteCategoryMemory(id: id)
            await loadTransactionsAndCategories()
        } catch {
            bannerError = "Couldn’t remove category rule."
        }
    }

    // MARK: - FIRE

    func saveFirePlan(_ plan: FirePlan) async -> Bool {
        do {
            let saved = try await client.saveFirePlan(plan)
            if let current = fire {
                fire = FireResponse(
                    asOf: current.asOf,
                    cashflow: current.cashflow,
                    accounts: current.accounts,
                    plan: saved.plan,
                    savedAt: saved.savedAt
                )
            }
            toastMessage = "FIRE plan saved."
            return true
        } catch {
            bannerError = "Couldn’t save FIRE plan."
            return false
        }
    }

    // MARK: - Household

    func createGroup(name: String?) async -> Bool {
        do {
            _ = try await client.createGroup(name: name)
            await loadGroups()
            toastMessage = "Household group created."
            return true
        } catch {
            bannerError = "Couldn’t create group."
            return false
        }
    }

    func createInvite(email: String?) async -> HouseholdInvitation? {
        guard let group else { return nil }
        do {
            let res = try await client.createGroupInvitation(groupId: group.id, email: email)
            await loadGroups()
            return res.invitation
        } catch {
            bannerError = "Couldn’t create invite."
            return nil
        }
    }

    func revokeInvite(token: String) async {
        guard let group else { return }
        do {
            try await client.revokeGroupInvitation(groupId: group.id, token: token)
            await loadGroups()
        } catch {
            bannerError = "Couldn’t revoke invite."
        }
    }

    func removeMember(userId: String) async {
        guard let group else { return }
        do {
            try await client.removeGroupMember(groupId: group.id, userId: userId)
            await loadGroups()
        } catch {
            bannerError = "Couldn’t update group membership."
        }
    }

    func disbandGroup() async {
        guard let group else { return }
        do {
            try await client.disbandGroup(id: group.id)
            await loadGroups()
            toastMessage = "Group disbanded."
        } catch {
            bannerError = "Couldn’t disband group."
        }
    }

    // MARK: - Share Links

    func createShareLink(
        label: String?,
        includeNetWorth: Bool,
        includeBalances: Bool,
        includeTransactions: Bool,
        expiresInDays: Int
    ) async -> Bool {
        do {
            _ = try await client.createShareLink(
                label: label,
                includeNetWorth: includeNetWorth,
                includeBalances: includeBalances,
                includeTransactions: includeTransactions,
                expiresInDays: expiresInDays
            )
            await loadShareLinks()
            toastMessage = "Share link created."
            return true
        } catch {
            bannerError = "Couldn’t create share link."
            return false
        }
    }

    func revokeShareLink(id: String) async {
        do {
            try await client.revokeShareLink(id: id)
            await loadShareLinks()
        } catch {
            bannerError = "Couldn’t revoke share link."
        }
    }
}
