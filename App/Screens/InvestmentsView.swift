import Charts
import SwiftUI

struct InvestmentsView: View {
    @Bindable var store: MintStore

    private var filteredAccounts: [InvestmentAccount] {
        guard let inv = store.investments else { return [] }
        if store.selectedInvestmentAccountId == "all" { return inv.accounts }
        return inv.accounts.filter { $0.accountId == store.selectedInvestmentAccountId }
    }

    private var filteredPositions: [InvestmentPosition] {
        guard let inv = store.investments else { return [] }
        if store.selectedInvestmentAccountId == "all" { return inv.positions }
        return inv.positions.filter { $0.accountId == store.selectedInvestmentAccountId }
    }

    private var filteredActivity: [InvestmentActivity] {
        guard let inv = store.investments else { return [] }
        if store.selectedInvestmentAccountId == "all" { return inv.activity }
        return inv.activity.filter { $0.accountId == store.selectedInvestmentAccountId }
    }

    private var chartPoints: [PortfolioSeriesPoint] {
        guard let inv = store.investments else { return [] }
        if store.selectedInvestmentAccountId == "all" {
            return inv.portfolio.points
        }
        return inv.accounts.first { $0.accountId == store.selectedInvestmentAccountId }?.points ?? []
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MintSpace.lg) {
                if let inv = store.investments {
                    let totalValue = filteredAccounts.reduce(0.0) { $0 + $1.balanceValue }
                    let totalCost = filteredPositions.compactMap(\.costBasisAmount).reduce(0.0, +)
                    let holdingsValue = filteredPositions.reduce(0.0) { $0 + $1.valueAmount }
                    let cashValue = filteredPositions.filter(\.isCash).reduce(0.0) { $0 + $1.valueAmount }
                    let totalGain = totalCost > 0 ? holdingsValue - totalCost : nil
                    let ttmIncome = (inv.incomeTrailingTwelveMonths ?? [])
                        .filter { store.selectedInvestmentAccountId == "all" || $0.accountId == store.selectedInvestmentAccountId }
                        .reduce(0.0) { $0 + (Double($1.amount) ?? 0) }

                    // Hero card
                    VStack(alignment: .leading, spacing: MintSpace.md) {
                        HStack {
                            Text("Portfolio")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(Color(.textOnProminent).opacity(0.8))
                            Spacer()
                            if let totalGain {
                                MintDeltaBadge(
                                    text: FinanceFormatters.signedCurrency(totalGain),
                                    isPositive: totalGain >= 0,
                                    onProminent: true
                                )
                            }
                        }

                        Text(FinanceFormatters.currency(totalValue))
                            .font(.system(.largeTitle, design: .default, weight: .semibold))
                            .monospacedDigit()
                            .foregroundStyle(Color(.textOnProminent))
                            .lineLimit(1)
                            .minimumScaleFactor(0.7)
                            .accessibilityIdentifier("portfolio-hero-value")

                        HStack(spacing: MintSpace.xl) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Cost basis")
                                    .font(.caption)
                                    .foregroundStyle(Color(.textOnProminent).opacity(0.72))
                                Text(FinanceFormatters.compactCurrency(totalCost))
                                    .font(.subheadline.weight(.semibold))
                                    .monospacedDigit()
                                    .foregroundStyle(Color(.textOnProminent))
                            }
                            VStack(alignment: .leading, spacing: 2) {
                                Text("TTM income")
                                    .font(.caption)
                                    .foregroundStyle(Color(.textOnProminent).opacity(0.72))
                                Text(FinanceFormatters.compactCurrency(ttmIncome))
                                    .font(.subheadline.weight(.semibold))
                                    .monospacedDigit()
                                    .foregroundStyle(Color(.textOnProminent))
                            }
                            Spacer()
                            VStack(alignment: .trailing, spacing: 2) {
                                Text("Cash")
                                    .font(.caption)
                                    .foregroundStyle(Color(.textOnProminent).opacity(0.72))
                                Text(FinanceFormatters.compactCurrency(cashValue))
                                    .font(.subheadline.weight(.semibold))
                                    .monospacedDigit()
                                    .foregroundStyle(Color(.textOnProminent))
                            }
                        }
                    }
                    .mintCard(padding: MintSpace.lg, prominent: true)

                    // Range & account scope
                    VStack(spacing: MintSpace.sm) {
                        HStack(spacing: MintSpace.xs) {
                            ForEach(InvestmentRange.allCases) { range in
                                let selected = store.investmentRange == range
                                Button(range.label) {
                                    store.investmentRange = range
                                }
                                .font(.caption.weight(.semibold))
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .foregroundStyle(selected ? Color(.textPrimary) : Color(.textSecondary))
                                .background(
                                    selected ? Color(.surfaceRaised) : Color.clear,
                                    in: RoundedRectangle(cornerRadius: MintRadius.control, style: .continuous)
                                )
                                .accessibilityIdentifier("inv-range-\(range.label)")
                            }
                        }

                        if inv.accounts.count > 1 {
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: MintSpace.sm) {
                                    scopeChip(id: "all", label: "All accounts")
                                    ForEach(inv.accounts) { acct in
                                        scopeChip(id: acct.accountId, label: acct.name)
                                    }
                                }
                            }
                        }
                    }

                    // Chart
                    VStack(alignment: .leading, spacing: MintSpace.md) {
                        MintSectionHeader(title: "Performance")
                        if chartPoints.count >= 2 {
                            Chart(chartPoints) { point in
                                LineMark(
                                    x: .value("Date", point.date),
                                    y: .value("Value", point.numericValue)
                                )
                                .foregroundStyle(Color.accentColor)
                                .lineStyle(StrokeStyle(lineWidth: 2.5))
                                .interpolationMethod(.catmullRom)
                                AreaMark(
                                    x: .value("Date", point.date),
                                    y: .value("Value", point.numericValue)
                                )
                                .foregroundStyle(
                                    LinearGradient(
                                        colors: [Color.accentColor.opacity(0.2), Color.accentColor.opacity(0.0)],
                                        startPoint: .top,
                                        endPoint: .bottom
                                    )
                                )
                                .interpolationMethod(.catmullRom)
                            }
                            .chartXAxis(.hidden)
                            .chartYAxis {
                                AxisMarks(position: .leading) { value in
                                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5))
                                        .foregroundStyle(Color(.borderLine))
                                    AxisValueLabel {
                                        if let d = value.as(Double.self) {
                                            Text(FinanceFormatters.compactCurrency(d))
                                                .font(.caption2)
                                                .foregroundStyle(Color(.textMuted))
                                        }
                                    }
                                }
                            }
                            .frame(height: 180)
                        } else {
                            Text("More daily holdings snapshots are needed to plot this range.")
                                .font(.subheadline)
                                .foregroundStyle(Color(.textMuted))
                        }

                        if holdingsValue > 0 {
                            let investedRatio = max(0, min(1, (holdingsValue - cashValue) / holdingsValue))
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text("Invested \(Int((investedRatio * 100).rounded()))%")
                                    Spacer()
                                    Text("Cash \(Int(((1 - investedRatio) * 100).rounded()))%")
                                }
                                .font(.caption)
                                .foregroundStyle(Color(.textSecondary))
                                GeometryReader { geo in
                                    HStack(spacing: 2) {
                                        RoundedRectangle(cornerRadius: 4)
                                            .fill(Color.accentColor)
                                            .frame(width: geo.size.width * investedRatio)
                                        RoundedRectangle(cornerRadius: 4)
                                            .fill(Color(.seriesSaved))
                                    }
                                }
                                .frame(height: 8)
                            }
                        }
                    }
                    .mintCard()

                    // Holdings
                    VStack(alignment: .leading, spacing: MintSpace.md) {
                        MintSectionHeader(title: "Holdings", subtitle: "\(filteredPositions.count) positions")
                        if filteredPositions.isEmpty {
                            Text("No holdings synced yet.")
                                .font(.subheadline)
                                .foregroundStyle(Color(.textMuted))
                        } else {
                            ForEach(filteredPositions) { pos in
                                HStack(spacing: MintSpace.md) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        HStack(spacing: 6) {
                                            Text(pos.tickerSymbol ?? pos.name)
                                                .font(.subheadline.weight(.semibold))
                                                .foregroundStyle(Color(.textPrimary))
                                            if pos.isCash {
                                                Text("Cash")
                                                    .font(.caption2.weight(.semibold))
                                                    .foregroundStyle(Color(.seriesSaved))
                                                    .padding(.horizontal, 6)
                                                    .padding(.vertical, 1)
                                                    .background(Color(.seriesSaved).opacity(0.14), in: Capsule())
                                            }
                                        }
                                        Text(pos.name)
                                            .font(.caption)
                                            .foregroundStyle(Color(.textSecondary))
                                            .lineLimit(1)
                                    }
                                    Spacer()
                                    VStack(alignment: .trailing, spacing: 2) {
                                        Text(FinanceFormatters.currency(pos.valueAmount, showCents: true))
                                            .font(.subheadline.weight(.semibold))
                                            .monospacedDigit()
                                            .foregroundStyle(Color(.textPrimary))
                                        if let gain = pos.gainAmount {
                                            Text(FinanceFormatters.signedCurrency(gain))
                                                .font(.caption2.weight(.medium))
                                                .monospacedDigit()
                                                .foregroundStyle(gain >= 0 ? Color(.positive) : Color(.negative))
                                        }
                                    }
                                }
                                if pos.id != filteredPositions.last?.id {
                                    Divider().overlay(Color(.borderLine))
                                }
                            }
                        }
                    }
                    .mintCard()

                    // Recent investment activity
                    if !filteredActivity.isEmpty {
                        VStack(alignment: .leading, spacing: MintSpace.md) {
                            MintSectionHeader(title: "Activity", subtitle: "Recent trades & dividends")
                            ForEach(filteredActivity.prefix(15)) { item in
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(item.name)
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(Color(.textPrimary))
                                            .lineLimit(1)
                                        Text("\(item.kind.capitalized) · \(FinanceFormatters.relativeDate(item.date))")
                                            .font(.caption)
                                            .foregroundStyle(Color(.textSecondary))
                                    }
                                    Spacer()
                                    Text(FinanceFormatters.signedCurrency(item.amountValue, showCents: true))
                                        .font(.subheadline.weight(.semibold))
                                        .monospacedDigit()
                                        .foregroundStyle(item.amountValue >= 0 ? Color(.positive) : Color(.textPrimary))
                                }
                                if item.id != filteredActivity.prefix(15).last?.id {
                                    Divider().overlay(Color(.borderLine))
                                }
                            }
                        }
                        .mintCard()
                    }
                } else {
                    MintEmptyState(
                        icon: "chart.line.uptrend.xyaxis",
                        title: "No investment data",
                        message: "Link an investment or retirement account in Accounts to track holdings and performance."
                    )
                }
            }
            .padding(.horizontal, MintSpace.lg)
            .padding(.vertical, MintSpace.md)
        }
        .navigationTitle("Invest")
        .mintScreenBackground()
        .refreshable {
            await store.loadInvestments()
        }
        .onChange(of: store.investmentRange) {
            Task { await store.loadInvestments() }
        }
    }

    private func scopeChip(id: String, label: String) -> some View {
        let selected = store.selectedInvestmentAccountId == id
        return Button(label) {
            store.selectedInvestmentAccountId = id
        }
        .font(.caption.weight(.semibold))
        .padding(.horizontal, MintSpace.md)
        .frame(minHeight: 44)
        .foregroundStyle(selected ? Color(.textOnProminent) : Color(.textSecondary))
        .background(selected ? Color(.surfaceProminent) : Color(.surfaceRaised), in: Capsule())
    }
}
