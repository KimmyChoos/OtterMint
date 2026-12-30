import Foundation

nonisolated struct AccountGroup: Equatable, Identifiable, Sendable {
    let type: String
    let title: String
    let subtotal: Double
    let accounts: [LinkedAccount]

    var id: String { type }
}

nonisolated struct FireProjectionPoint: Equatable, Identifiable, Sendable {
    let age: Int
    let balance: Double

    var id: Int { age }
}

nonisolated enum FinanceFormatters {
    static func currency(_ value: Double, showCents: Bool = false) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencyCode = "USD"
        formatter.locale = Locale(identifier: "en_US")
        formatter.maximumFractionDigits = showCents ? 2 : 0
        formatter.minimumFractionDigits = showCents ? 2 : 0
        return formatter.string(from: NSNumber(value: value)) ?? "$0"
    }

    static func signedCurrency(_ value: Double, showCents: Bool = false) -> String {
        if value > 0 { return "+\(currency(value, showCents: showCents))" }
        return currency(value, showCents: showCents)
    }

    static func compactCurrency(_ value: Double) -> String {
        let absValue = abs(value)
        let sign = value < 0 ? "-" : ""
        if absValue >= 1_000_000 {
            let rounded = (absValue / 100_000).rounded(.toNearestOrAwayFromZero) / 10
            return "\(sign)$\(String(format: "%.1fM", rounded))"
        }
        if absValue >= 1_000 {
            let rounded = (absValue / 1_000).rounded(.toNearestOrAwayFromZero)
            return "\(sign)$\(String(format: "%.0fK", rounded))"
        }
        return currency(value)
    }

    static func percent(_ value: Double) -> String {
        let rounded = (value * 10).rounded(.toNearestOrAwayFromZero) / 10
        let normalized = rounded == 0 ? 0 : rounded
        let sign = normalized > 0 ? "+" : ""
        return "\(sign)\(String(format: "%.1f%%", normalized))"
    }

    static func categoryLabel(_ rawKey: String?) -> String {
        guard let rawKey, !rawKey.isEmpty else { return "Uncategorized" }
        let cleaned = rawKey
            .replacingOccurrences(of: "CUSTOM_INCOME_", with: "")
            .replacingOccurrences(of: "CUSTOM_SPENDING_", with: "")
            .replacingOccurrences(of: "CUSTOM_SAVINGS_", with: "")
            .replacingOccurrences(of: "FOOD_AND_DRINK_", with: "")
            .replacingOccurrences(of: "GENERAL_MERCHANDISE_", with: "")
            .replacingOccurrences(of: "GENERAL_SERVICES_", with: "")
            .replacingOccurrences(of: "RENT_AND_UTILITIES_", with: "")
            .replacingOccurrences(of: "TRAVEL_", with: "")
            .replacingOccurrences(of: "TRANSPORTATION_", with: "")
            .replacingOccurrences(of: "ENTERTAINMENT_", with: "")
            .replacingOccurrences(of: "MEDICAL_", with: "")
            .replacingOccurrences(of: "PERSONAL_CARE_", with: "")
            .replacingOccurrences(of: "HOME_IMPROVEMENT_", with: "")
            .replacingOccurrences(of: "LOAN_PAYMENTS_", with: "")
            .replacingOccurrences(of: "GOVERNMENT_AND_NON_PROFIT_", with: "")
            .replacingOccurrences(of: "_", with: " ")
            .lowercased()
        return cleaned.prefix(1).uppercased() + cleaned.dropFirst()
    }

    static func relativeDate(_ isoDate: String, relativeTo now: Date = .now) -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd"
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        guard let date = formatter.date(from: String(isoDate.prefix(10))) else {
            return isoDate
        }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        if cal.isDate(date, inSameDayAs: now) { return "Today" }
        if let yesterday = cal.date(byAdding: .day, value: -1, to: now),
           cal.isDate(date, inSameDayAs: yesterday) {
            return "Yesterday"
        }
        let out = DateFormatter()
        out.locale = Locale(identifier: "en_US")
        out.timeZone = TimeZone(secondsFromGMT: 0)
        out.dateFormat = "MMM d"
        return out.string(from: date)
    }

    static func relativeTimestamp(_ iso: String?, now: Date = .now) -> String {
        guard let iso else { return "Never synced" }
        let withFrac = ISO8601DateFormatter()
        withFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let basic = ISO8601DateFormatter()
        basic.formatOptions = [.withInternetDateTime]
        guard let date = withFrac.date(from: iso) ?? basic.date(from: iso) else {
            return "Synced recently"
        }
        let seconds = max(0, now.timeIntervalSince(date))
        if seconds < 60 { return "Just now" }
        let minutes = Int(seconds / 60)
        if minutes < 60 { return "\(minutes)m ago" }
        let hours = Int(minutes / 60)
        if hours < 24 { return "\(hours)h ago" }
        let out = DateFormatter()
        out.locale = Locale(identifier: "en_US")
        out.dateStyle = .medium
        out.timeStyle = .none
        return out.string(from: date)
    }

    static func monthLabel(_ yyyyMM: String) -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM"
        formatter.locale = Locale(identifier: "en_US_POSIX")
        guard let date = formatter.date(from: String(yyyyMM.prefix(7))) else { return yyyyMM }
        let out = DateFormatter()
        out.locale = Locale(identifier: "en_US")
        out.dateFormat = "MMM"
        return out.string(from: date)
    }

    static func groupAccounts(_ accounts: [LinkedAccount]) -> [AccountGroup] {
        let order: [(String, String)] = [
            ("depository", "Depository"),
            ("investment", "Investments"),
            ("credit", "Credit"),
            ("loan", "Loans"),
            ("other", "Other"),
        ]
        var buckets: [String: [LinkedAccount]] = [:]
        for acct in accounts {
            let key = order.contains(where: { $0.0 == acct.type }) ? acct.type : "other"
            buckets[key, default: []].append(acct)
        }
        return order.compactMap { type, title in
            guard let items = buckets[type], !items.isEmpty else { return nil }
            let subtotal = items.reduce(0.0) { $0 + $1.balanceValue }
            return AccountGroup(type: type, title: title, subtotal: subtotal, accounts: items)
        }
    }

    static func netWorthTotals(
        plaid: [LinkedAccount],
        manual: [ManualAccount]
    ) -> (assets: Double, liabilities: Double, netWorth: Double, count: Int) {
        var assets = 0.0
        var liabilities = 0.0
        for acct in plaid {
            let value = acct.balanceValue
            if acct.type == "credit" || acct.type == "loan" {
                liabilities += abs(value)
            } else {
                assets += value
            }
        }
        for acct in manual {
            if acct.isAsset {
                assets += acct.balanceValue
            } else {
                liabilities += abs(acct.balanceValue)
            }
        }
        return (assets, liabilities, assets - liabilities, plaid.count + manual.count)
    }

    static func projectFireSeries(
        accounts: [FireAppAccount],
        plan: FirePlan,
        cashflow: FireCashflowSummary
    ) -> (points: [FireProjectionPoint], fireAge: Int?, startingBalance: Double, targetBalance: Double) {
        let startBalance = accounts.reduce(0.0) { sum, acct in
            let choice = plan.appAccounts[acct.key]
            if (choice?.kind ?? acct.suggestedKind) == "excluded" { return sum }
            return sum + acct.balance
        } + plan.typedAccounts.reduce(0.0) { $0 + $1.balance }

        let annualSpending = (plan.assumptions.spendingMonthly ?? cashflow.spendingMonthly) * 12
        let targetBalance = max(0, annualSpending * 25)
        let annualSavings = plan.assumptions.cashSavedYearly ?? cashflow.cashSavedYearly
        let rate = max(0, plan.assumptions.returnBeforePct / 100)
        let startAge = Int(plan.assumptions.yourAge.rounded())
        let endAge = max(startAge + 1, Int(plan.assumptions.planAge.rounded()))

        var points: [FireProjectionPoint] = []
        var balance = startBalance
        var fireAge: Int? = startBalance >= targetBalance ? startAge : nil

        for age in startAge...min(endAge, startAge + 60) {
            points.append(FireProjectionPoint(age: age, balance: balance))
            if fireAge == nil && balance >= targetBalance {
                fireAge = age
            }
            balance = balance * (1 + rate) + annualSavings
        }
        return (points, fireAge, startBalance, targetBalance)
    }
}
