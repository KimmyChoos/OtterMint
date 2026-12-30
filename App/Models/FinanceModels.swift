import Foundation

nonisolated struct AccountsResponse: Codable, Equatable, Sendable {
    let accounts: [LinkedAccount]
    let itemStatuses: [PlaidItemStatus]
}

nonisolated struct LinkedAccount: Codable, Equatable, Identifiable, Sendable {
    let id: Int
    let accountId: String
    let name: String
    let officialName: String?
    let type: String
    let subtype: String?
    let mask: String?
    let currentBalance: String?
    let availableBalance: String?
    let limitAmount: String?
    let isoCurrencyCode: String?
    let lastRefreshedAt: String?
    let institutionName: String
    let errorCode: String?
    let userId: String?

    var balanceValue: Double {
        Double(currentBalance ?? "") ?? 0
    }
}

nonisolated struct PlaidItemStatus: Codable, Equatable, Identifiable, Sendable {
    let id: Int
    let itemId: String
    let institutionName: String
    let errorCode: String?
    let errorMessage: String?

    var hasError: Bool {
        if let errorCode, !errorCode.isEmpty { return true }
        return false
    }
}

nonisolated struct ManualAccountsResponse: Codable, Equatable, Sendable {
    let manualAccounts: [ManualAccount]
}

nonisolated struct ManualAccountMutationResponse: Codable, Equatable, Sendable {
    let manualAccount: ManualAccount
}

nonisolated struct ManualAccount: Codable, Equatable, Identifiable, Sendable {
    let id: Int
    let name: String
    let type: String
    let subtype: String?
    let balance: String
    let isoCurrencyCode: String?
    let notes: String?
    let createdAt: String?
    let updatedAt: String?
    let userId: String?

    var balanceValue: Double {
        Double(balance) ?? 0
    }

    var isAsset: Bool {
        type.lowercased() == "asset"
    }
}

nonisolated struct ManualAccountInput: Codable, Equatable, Sendable {
    let id: Int?
    let name: String
    let type: String
    let subtype: String?
    let balance: String
    let notes: String?
}

nonisolated struct NetWorthResponse: Codable, Equatable, Sendable {
    let snapshots: [NetWorthPoint]
    let coverageEvents: [CoverageAnnotation]?
    let periodChange: PeriodChange?
}

nonisolated struct NetWorthPoint: Codable, Equatable, Identifiable, Sendable {
    let date: String
    let totalAssets: String
    let totalLiabilities: String
    let netWorth: String
    let adjustedTotalAssets: String?
    let adjustedTotalLiabilities: String?
    let adjustedNetWorth: String?
    let quality: String?
    let coverageSegment: Int?
    let comparisonSegment: Int?
    let depositoryTotal: String?
    let creditTotal: String?
    let investmentTotal: String?
    let loanTotal: String?
    let manualAssetsTotal: String?
    let manualLiabilitiesTotal: String?

    var id: String { date }
    var netWorthValue: Double { Double(netWorth) ?? 0 }
    var assetsValue: Double { Double(totalAssets) ?? 0 }
    var liabilitiesValue: Double { Double(totalLiabilities) ?? 0 }
    var adjustedNetWorthValue: Double? { adjustedNetWorth.flatMap(Double.init) }
}

nonisolated struct CoverageAnnotation: Codable, Equatable, Identifiable, Sendable {
    let date: String
    let kind: String
    let assetAdjustment: String?
    let liabilityAdjustment: String?
    let netWorthAdjustment: String?
    let sourceCount: Int?
    let label: String

    var id: String { "\(date)-\(kind)-\(label)" }
}

nonisolated struct PeriodChange: Codable, Equatable, Sendable {
    let reported: String
    let normalized: String?

    var reportedValue: Double { Double(reported) ?? 0 }
    var normalizedValue: Double? { normalized.flatMap(Double.init) }
}

nonisolated struct TransactionsResponse: Codable, Equatable, Sendable {
    let transactions: [TransactionItem]
}

nonisolated struct TransactionItem: Codable, Equatable, Identifiable, Sendable {
    let id: Int
    let accountId: String
    let transactionId: String
    let amount: String
    let date: String
    let merchantName: String?
    let name: String
    let category: String?
    let categoryDetailed: String?
    let pending: Bool
    let isoCurrencyCode: String?

    var amountValue: Double { Double(amount) ?? 0 }
    var displayTitle: String {
        if let merchantName, !merchantName.trimmingCharacters(in: .whitespaces).isEmpty {
            return merchantName
        }
        return name
    }
    var categoryKey: String {
        categoryDetailed ?? category ?? "UNCATEGORIZED"
    }
}

nonisolated struct CategoriesResponse: Codable, Equatable, Sendable {
    let options: [CategoryOption]
}

nonisolated struct CategoryOption: Codable, Equatable, Identifiable, Sendable {
    let category: String
    let categoryDetailed: String
    let label: String
    let groupLabel: String

    var id: String { "\(category)|\(categoryDetailed)" }
}

nonisolated struct CategoryMemoriesResponse: Codable, Equatable, Sendable {
    let memories: [CategoryMemory]
}

nonisolated struct CategoryMemory: Codable, Equatable, Identifiable, Sendable {
    let id: Int
    let matchKey: String
    let label: String
    let category: String
    let categoryDetailed: String
    let matchCount: Int
}

nonisolated struct SimilarTransactionsResponse: Codable, Equatable, Sendable {
    let key: String
    let label: String
    let similarCount: Int
    let samples: [SimilarSample]
    let defaultApply: Bool
    let category: String?
    let categoryDetailed: String?
    let hasOwnChoice: Bool
    let hasMemory: Bool
    let pending: Bool
}

nonisolated struct SimilarSample: Codable, Equatable, Identifiable, Sendable {
    let id: Int
    let date: String
    let name: String
    let amount: String
}

nonisolated struct UncategorizedResponse: Codable, Equatable, Sendable {
    let groups: [UncategorizedGroup]
    let count: Int
    let outflow: String
    let inflow: String
}

nonisolated struct UncategorizedGroup: Codable, Equatable, Identifiable, Sendable {
    let id: Int
    let key: String
    let label: String
    let count: Int
    let total: String
    let firstDate: String?
    let lastDate: String?
}

nonisolated struct RefreshResponse: Codable, Equatable, Sendable {
    struct RefreshError: Codable, Equatable, Sendable {
        let institutionName: String
        let error: String
    }

    let success: Bool
    let refreshedCount: Int
    let errors: [RefreshError]?
}

nonisolated struct HostedLinkTokenResponse: Codable, Equatable, Sendable {
    let link_token: String
    let hosted_link_url: String?
}

nonisolated struct HostedLinkCompleteResponse: Codable, Equatable, Sendable {
    let success: Bool
    let status: String?
    let linkedCount: Int?
    let mode: String?
    let itemId: Int?
}
