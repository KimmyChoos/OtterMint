import Foundation

nonisolated struct CashflowResponse: Codable, Equatable, Sendable {
    let months: [CashflowMonth]
}

nonisolated struct CashflowMonth: Codable, Equatable, Identifiable, Sendable {
    let month: String
    let partial: Bool
    let income: String
    let spending: String
    let savings: String
    let netCashFlow: String
    let spendingByCategory: [CashflowCategoryTotal]

    var id: String { month }
    var incomeValue: Double { Double(income) ?? 0 }
    var spendingValue: Double { Double(spending) ?? 0 }
    var savingsValue: Double { Double(savings) ?? 0 }
    var netValue: Double { Double(netCashFlow) ?? 0 }
}

nonisolated struct CashflowCategoryTotal: Codable, Equatable, Identifiable, Sendable {
    let key: String
    let primary: String
    let total: String

    var id: String { key }
    var totalValue: Double { Double(total) ?? 0 }
}

nonisolated struct CashflowLineItem: Codable, Equatable, Identifiable, Sendable {
    let id: Int
    let date: String
    let amount: String
    let name: String
    let merchantName: String?
    let categoryKey: String
    let accountName: String

    var amountValue: Double { Double(amount) ?? 0 }
    var displayTitle: String { merchantName ?? name }
}

nonisolated struct CashflowItemsResponse: Codable, Equatable, Sendable {
    let items: [CashflowLineItem]
    let count: Int
    let total: String
}

nonisolated struct RecurringResponse: Codable, Equatable, Sendable {
    let charges: [RecurringCharge]
    let monthlyTotal: String
    let yearlyTotal: String
    let shareOfSpending: Double?
    let asOf: String
}

nonisolated struct RecurringCharge: Codable, Equatable, Identifiable, Sendable {
    struct VariesRange: Codable, Equatable, Sendable {
        let min: String
        let max: String
    }

    struct PriceChange: Codable, Equatable, Sendable {
        let from: String
        let to: String
        let since: String
    }

    let key: String
    let merchant: String
    let cadence: String
    let amount: String
    let monthlyEquivalent: String
    let firstDate: String
    let lastDate: String
    let nextExpected: String
    let count: Int
    let varies: VariesRange?
    let priceChange: PriceChange?
    let isNew: Bool
    let categoryKey: String
    let accountName: String

    var id: String { key }
    var amountValue: Double { Double(amount) ?? 0 }
}

nonisolated struct InvestmentsResponse: Codable, Equatable, Sendable {
    let today: String
    let since: String
    let end: String
    let firstDate: String?
    let portfolio: InvestmentPortfolio
    let accounts: [InvestmentAccount]
    let positions: [InvestmentPosition]
    let activity: [InvestmentActivity]
    let activityTotal: Int
    let incomeTrailingTwelveMonths: [InvestmentIncomeEntry]?
}

nonisolated struct InvestmentIncomeEntry: Codable, Equatable, Sendable {
    let accountId: String
    let amount: String
}

nonisolated struct InvestmentPortfolio: Codable, Equatable, Sendable {
    let points: [PortfolioSeriesPoint]
    let liveAppended: Bool
}

nonisolated struct PortfolioSeriesPoint: Codable, Equatable, Identifiable, Sendable {
    let date: String
    let value: String

    var id: String { date }
    var numericValue: Double { Double(value) ?? 0 }
}

nonisolated struct InvestmentAccount: Codable, Equatable, Identifiable, Sendable {
    struct NetGain: Codable, Equatable, Sendable {
        let mode: String
        let startDate: String?
        let netContributions: String
        let gain: String?
        let gainPct: String?
    }

    let accountId: String
    let name: String
    let mask: String?
    let institutionName: String
    let subtype: String?
    let balance: String
    let points: [PortfolioSeriesPoint]
    let netGain: NetGain

    var id: String { accountId }
    var balanceValue: Double { Double(balance) ?? 0 }
}

nonisolated struct InvestmentPosition: Codable, Equatable, Identifiable, Sendable {
    let accountId: String
    let accountName: String
    let securityId: String
    let tickerSymbol: String?
    let name: String
    let securityType: String?
    let isCashEquivalent: Bool?
    let quantity: String
    let price: String
    let value: String
    let costBasis: String?
    let startPrice: String?
    let startDate: String?

    var id: String { "\(accountId)-\(securityId)" }
    var valueAmount: Double { Double(value) ?? 0 }
    var costBasisAmount: Double? { costBasis.flatMap(Double.init) }
    var gainAmount: Double? { costBasisAmount.map { valueAmount - $0 } }
    var isCash: Bool { isCashEquivalent == true || securityType == "cash" }
}

nonisolated struct InvestmentActivity: Codable, Equatable, Identifiable, Sendable {
    let id: Int
    let date: String
    let accountId: String
    let kind: String
    let name: String
    let amount: String
    let quantity: String?
    let price: String?
    let securityId: String?

    var amountValue: Double { Double(amount) ?? 0 }
}

nonisolated struct FireResponse: Codable, Equatable, Sendable {
    let asOf: String
    let cashflow: FireCashflowSummary
    let accounts: [FireAppAccount]
    let plan: FirePlan?
    let savedAt: String?
}

nonisolated struct FireCashflowSummary: Codable, Equatable, Sendable {
    let takeHomeMonthly: Double
    let spendingMonthly: Double
    let cashSavedYearly: Double
    let monthsCounted: Int
    let firstMonth: String?
    let lastMonth: String?
}

nonisolated struct FireAppAccount: Codable, Equatable, Identifiable, Sendable {
    let key: String
    let name: String
    let detail: String
    let source: String
    let balance: Double
    let suggestedKind: String

    var id: String { key }
}

nonisolated struct FirePlan: Codable, Equatable, Sendable {
    var version: Int = 1
    var assumptions: FireAssumptions
    var appAccounts: [String: FireAppAccountChoice]
    var typedAccounts: [FireTypedAccount]

    static func defaultPlan(from cashflow: FireCashflowSummary) -> FirePlan {
        FirePlan(
            version: 1,
            assumptions: FireAssumptions(
                yourAge: 34,
                partnerAge: 33,
                planAge: 90,
                partnerOffsetYears: 0,
                partnerTakeHomeMonthly: nil,
                spendingMonthly: cashflow.spendingMonthly > 0 ? cashflow.spendingMonthly : 6000,
                cashSavedYearly: cashflow.cashSavedYearly,
                healthMonthly: 1200,
                taxRatePct: 18,
                change1Age: 65,
                change1Monthly: 0,
                change2Age: 75,
                change2Monthly: 0,
                returnBeforePct: 6.0,
                returnAfterPct: 4.5,
                returnCryptoPct: 5.0,
                inflationPct: 2.5,
                pensionOwner: "none",
                pensionSalaryYearly: 0,
                pensionServiceYears: 0,
                pensionStartAge: 65,
                ssYouMonthly: 2200,
                ssYouClaimAge: 67,
                ssPartnerMonthly: 2000,
                ssPartnerClaimAge: 67,
                rothBasisYou: 0,
                rothBasisPartner: 0
            ),
            appAccounts: [:],
            typedAccounts: []
        )
    }
}

nonisolated struct FireAssumptions: Codable, Equatable, Sendable {
    var yourAge: Double
    var partnerAge: Double
    var planAge: Double
    var partnerOffsetYears: Double
    var partnerTakeHomeMonthly: Double?
    var spendingMonthly: Double?
    var cashSavedYearly: Double?
    var healthMonthly: Double
    var taxRatePct: Double
    var change1Age: Double
    var change1Monthly: Double
    var change2Age: Double
    var change2Monthly: Double
    var returnBeforePct: Double
    var returnAfterPct: Double
    var returnCryptoPct: Double
    var inflationPct: Double
    var pensionOwner: String
    var pensionSalaryYearly: Double
    var pensionServiceYears: Double
    var pensionStartAge: Double
    var ssYouMonthly: Double
    var ssYouClaimAge: Double
    var ssPartnerMonthly: Double
    var ssPartnerClaimAge: Double
    var rothBasisYou: Double
    var rothBasisPartner: Double
}

nonisolated struct FireAppAccountChoice: Codable, Equatable, Sendable {
    var kind: String?
    var owner: String?
    var contributionYearly: Double?
}

nonisolated struct FireTypedAccount: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var name: String
    var owner: String
    var kind: String
    var balance: Double
    var contributionYearly: Double
}

nonisolated struct FireSaveResponse: Codable, Equatable, Sendable {
    let plan: FirePlan
    let savedAt: String
}
