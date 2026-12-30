import Foundation
import Testing
@testable import OtterMint

@MainActor
struct FinanceLogicTests {
    @Test func formatCurrencyAndDeltas() {
        #expect(FinanceFormatters.currency(125400) == "$125,400")
        #expect(FinanceFormatters.signedCurrency(1250) == "+$1,250")
        #expect(FinanceFormatters.signedCurrency(-400) == "-$400")
        #expect(FinanceFormatters.compactCurrency(1_450_000) == "$1.5M")
        #expect(FinanceFormatters.compactCurrency(42_000) == "$42K")
        #expect(FinanceFormatters.percent(4.25) == "+4.3%")
    }

    @Test func categoryLabelFormatting() {
        #expect(FinanceFormatters.categoryLabel("FOOD_AND_DRINK_GROCERIES") == "Groceries")
        #expect(FinanceFormatters.categoryLabel("RENT_AND_UTILITIES_ELECTRIC") == "Electric")
        #expect(FinanceFormatters.categoryLabel(nil) == "Uncategorized")
    }

    @Test func groupPlaidAccountsAndSubtotals() {
        let accounts = [
            LinkedAccount(
                id: 1, accountId: "a1", name: "Checking", officialName: nil,
                type: "depository", subtype: "checking", mask: "1234",
                currentBalance: "5000.00", availableBalance: "4800.00",
                limitAmount: nil, isoCurrencyCode: "USD", lastRefreshedAt: nil,
                institutionName: "Harbor Bank", errorCode: nil, userId: nil
            ),
            LinkedAccount(
                id: 2, accountId: "a2", name: "Card", officialName: nil,
                type: "credit", subtype: "credit card", mask: "9999",
                currentBalance: "1200.00", availableBalance: nil,
                limitAmount: "10000.00", isoCurrencyCode: "USD", lastRefreshedAt: nil,
                institutionName: "Metro Credit", errorCode: nil, userId: nil
            ),
        ]
        let groups = FinanceFormatters.groupAccounts(accounts)
        #expect(groups.map(\.type) == ["depository", "credit"])
        #expect(groups[0].subtotal == 5000)
        #expect(groups[1].subtotal == 1200)

        let manual = [
            ManualAccount(
                id: 10, name: "Home Equity", type: "asset", subtype: "real estate",
                balance: "150000.00", isoCurrencyCode: "USD", notes: nil,
                createdAt: nil, updatedAt: nil, userId: nil
            ),
        ]
        let totals = FinanceFormatters.netWorthTotals(plaid: accounts, manual: manual)
        #expect(totals.assets == 155000)
        #expect(totals.liabilities == 1200)
        #expect(totals.netWorth == 153800)
        #expect(totals.count == 3)
    }

    @Test func decodeDashboardPayloads() throws {
        let categoriesJSON = #"{"options":[{"category":"FOOD_AND_DRINK","categoryDetailed":"FOOD_AND_DRINK_GROCERIES","label":"Groceries","groupLabel":"Food and drink"}]}"#
        let cats = try JSONDecoder().decode(CategoriesResponse.self, from: Data(categoriesJSON.utf8))
        #expect(cats.options.count == 1)
        #expect(cats.options[0].label == "Groceries")

        let uncJSON = #"{"groups":[{"id":9,"key":"cafe","label":"Harbor Cafe","count":2,"total":"18.50","firstDate":"2026-12-01","lastDate":"2026-12-12"}],"count":2,"outflow":"18.50","inflow":"0.00"}"#
        let unc = try JSONDecoder().decode(UncategorizedResponse.self, from: Data(uncJSON.utf8))
        #expect(unc.groups[0].id == 9)
        #expect(unc.count == 2)
    }

    @Test func decodeInvestmentsAndFirePayloads() throws {
        let invJSON = """
        {
          "today":"2026-12-29",
          "since":"2026-09-29",
          "end":"2026-12-29",
          "firstDate":"2026-01-01",
          "portfolio":{"points":[{"date":"2026-11-01","value":"100000.00"},{"date":"2026-12-29","value":"108000.00"}],"liveAppended":true},
          "accounts":[{"accountId":"inv1","name":"Brokerage","mask":"4411","institutionName":"Summit","subtype":"brokerage","balance":"108000.00","points":[],"netGain":{"mode":"lifetime","startDate":"2026-01-01","netContributions":"90000.00","gain":"18000.00","gainPct":"20.0"}}],
          "incomeTrailingTwelveMonths":[{"accountId":"inv1","amount":"2400.00"}],
          "positions":[{"accountId":"inv1","accountName":"Brokerage","securityId":"s1","tickerSymbol":"VTI","name":"Total Stock Market","securityType":"etf","isCashEquivalent":false,"quantity":"100","price":"280.00","value":"28000.00","costBasis":"24000.00","startPrice":null,"startDate":null}],
          "activity":[{"id":1,"date":"2026-12-20","accountId":"inv1","kind":"dividend","name":"VTI Dividend","amount":"145.20","quantity":null,"price":null,"securityId":"s1"}],
          "activityTotal":1
        }
        """
        let inv = try JSONDecoder().decode(InvestmentsResponse.self, from: Data(invJSON.utf8))
        #expect(inv.positions[0].tickerSymbol == "VTI")
        #expect(inv.positions[0].gainAmount == 4000)
    }

    @Test func fireProjectionMonotonicSanity() {
        let cashflow = FireCashflowSummary(takeHomeMonthly: 9000, spendingMonthly: 5000, cashSavedYearly: 48000, monthsCounted: 12, firstMonth: "2026-01", lastMonth: "2026-12")
        let plan = FirePlan.defaultPlan(from: cashflow)
        let accounts = [
            FireAppAccount(key: "plaid:inv1", name: "Brokerage", detail: "Summit", source: "plaid", balance: 400_000, suggestedKind: "brokerage"),
        ]
        let proj = FinanceFormatters.projectFireSeries(accounts: accounts, plan: plan, cashflow: cashflow)
        #expect(proj.targetBalance == 1_500_000)
        #expect(proj.fireAge != nil)
        #expect(proj.points.last!.balance > proj.points.first!.balance)
    }
}
