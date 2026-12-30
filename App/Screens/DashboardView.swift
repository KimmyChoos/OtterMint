import Charts
import SwiftUI

struct DashboardView: View {
    @Bindable var store: MintStore
    let onOpenAccounts: () -> Void
    let onOpenActivity: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MintSpace.lg) {
                if store.hasHousehold {
                    Picker("Scope", selection: $store.scope) {
                        ForEach(FinanceScope.allCases) { s in
                            Text(s.rawValue).tag(s)
                        }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("scope-picker")
                }

                if let error = store.bannerError {
                    Label(error, systemImage: "exclamationmark.triangle.fill")
                        .font(.subheadline)
                        .foregroundStyle(Color(.negative))
                        .mintCard(padding: MintSpace.md)
                }

                let errorItems = store.itemStatuses.filter(\.hasError)
                if store.scope == .personal && !errorItems.isEmpty {
                    VStack(alignment: .leading, spacing: MintSpace.sm) {
                        Label(
                            "\(errorItems.count) bank connection\(errorItems.count == 1 ? "" : "s") need attention",
                            systemImage: "exclamationmark.circle.fill"
                        )
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Color(.caution))
                        Text(errorItems.map(\.institutionName).joined(separator: ", "))
                            .font(.caption)
                            .foregroundStyle(Color(.textSecondary))
                        Button("Review in Accounts", action: onOpenAccounts)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Color.accentColor)
                            .frame(minHeight: 44, alignment: .leading)
                    }
                    .mintCard(padding: MintSpace.md)
                }

                netWorthHeroCard
                netWorthTrendCard
                cashflowSummaryCard
                if store.scope == .personal, let unc = store.uncategorized, unc.count > 0 {
                    needsCategoryCard(unc)
                }
                MintPrivacyMark()
            }
            .padding(.horizontal, MintSpace.lg)
            .padding(.vertical, MintSpace.md)
        }
        .refreshable {
            await store.loadAll()
        }
        .navigationTitle("Overview")
        .mintScreenBackground()
        .onChange(of: store.netWorthRange) {
            Task { await store.loadNetWorth() }
        }
    }

    private var netWorthHeroCard: some View {
        let totals = FinanceFormatters.netWorthTotals(
            plaid: store.activeAccounts,
            manual: store.activeManualAccounts
        )
        let change = store.activeNetWorth?.periodChange
        let deltaValue: Double? = {
            guard let change else { return nil }
            if store.scope == .personal && store.showNormalizedNetWorth {
                return change.normalizedValue ?? change.reportedValue
            }
            return change.reportedValue
        }()

        return VStack(alignment: .leading, spacing: MintSpace.md) {
            HStack {
                Text(store.scope == .household ? "Household net worth" : "Net worth")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Color(.textOnProminent).opacity(0.8))
                Spacer()
                if let deltaValue {
                    MintDeltaBadge(
                        text: FinanceFormatters.signedCurrency(deltaValue),
                        isPositive: deltaValue >= 0,
                        onProminent: true
                    )
                    .accessibilityIdentifier("net-worth-delta")
                }
            }

            Text(FinanceFormatters.currency(totals.netWorth))
                .font(.system(.largeTitle, design: .default, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(Color(.textOnProminent))
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .accessibilityIdentifier("net-worth-hero-value")

            HStack(spacing: MintSpace.xl) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Assets")
                        .font(.caption)
                        .foregroundStyle(Color(.textOnProminent).opacity(0.72))
                    Text(FinanceFormatters.compactCurrency(totals.assets))
                        .font(.subheadline.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(Color(.textOnProminent))
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text("Liabilities")
                        .font(.caption)
                        .foregroundStyle(Color(.textOnProminent).opacity(0.72))
                    Text(FinanceFormatters.compactCurrency(totals.liabilities))
                        .font(.subheadline.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(Color(.textOnProminent))
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text("\(totals.count) accts")
                        .font(.caption)
                        .foregroundStyle(Color(.textOnProminent).opacity(0.72))
                    Text(FinanceFormatters.relativeTimestamp(store.lastRefreshed))
                        .font(.caption2)
                        .foregroundStyle(Color(.textOnProminent).opacity(0.65))
                }
            }
        }
        .mintCard(padding: MintSpace.lg, prominent: true)
    }

    private var netWorthTrendCard: some View {
        let points = store.activeNetWorth?.snapshots ?? []

        return VStack(alignment: .leading, spacing: MintSpace.md) {
            HStack {
                MintSectionHeader(title: "Trend")
                if store.scope == .personal {
                    HStack(spacing: MintSpace.xs) {
                        Text("Normalized")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(Color(.textSecondary))
                        Toggle("Normalized", isOn: $store.showNormalizedNetWorth)
                            .labelsHidden()
                            .controlSize(.small)
                            .accessibilityLabel("Show normalized baseline")
                    }
                }
            }

            HStack(spacing: MintSpace.xs) {
                ForEach(NetWorthRange.allCases) { range in
                    let selected = store.netWorthRange == range
                    Button(range.label) {
                        store.netWorthRange = range
                    }
                    .font(.caption.weight(.semibold))
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .foregroundStyle(selected ? Color(.textPrimary) : Color(.textSecondary))
                    .background(
                        selected ? Color(.surfaceRaised) : Color.clear,
                        in: RoundedRectangle(cornerRadius: MintRadius.control, style: .continuous)
                    )
                    .accessibilityIdentifier("nw-range-\(range.label)")
                }
            }

            if points.count >= 2 {
                Chart(points) { point in
                    let val = (store.scope == .personal && store.showNormalizedNetWorth)
                        ? (point.adjustedNetWorthValue ?? point.netWorthValue)
                        : point.netWorthValue
                    LineMark(
                        x: .value("Date", point.date),
                        y: .value("Net worth", val)
                    )
                    .foregroundStyle(Color.accentColor)
                    .lineStyle(StrokeStyle(lineWidth: 2.5))
                    .interpolationMethod(.catmullRom)
                    AreaMark(
                        x: .value("Date", point.date),
                        y: .value("Net worth", val)
                    )
                    .foregroundStyle(
                        LinearGradient(
                            colors: [Color.accentColor.opacity(0.22), Color.accentColor.opacity(0.0)],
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
                .frame(height: 190)
                .accessibilityLabel("Net worth trend chart")
            } else {
                Text("More daily snapshots are needed to plot this period.")
                    .font(.subheadline)
                    .foregroundStyle(Color(.textMuted))
                    .padding(.vertical, MintSpace.lg)
            }
        }
        .mintCard()
    }

    private var cashflowSummaryCard: some View {
        let latest = store.cashflow?.months.last
        let topCategories = (latest?.spendingByCategory ?? [])
            .sorted { $0.totalValue > $1.totalValue }
            .prefix(4)

        return VStack(alignment: .leading, spacing: MintSpace.md) {
            MintSectionHeader(
                title: "This month",
                subtitle: latest?.month ?? "Cashflow"
            )
            HStack(spacing: MintSpace.sm) {
                MintStatTile(
                    label: "Income",
                    value: FinanceFormatters.compactCurrency(latest?.incomeValue ?? 0),
                    valueColor: Color(.seriesIncome)
                )
                MintStatTile(
                    label: "Spending",
                    value: FinanceFormatters.compactCurrency(latest?.spendingValue ?? 0),
                    valueColor: Color(.seriesSpending)
                )
                MintStatTile(
                    label: "Saved",
                    value: FinanceFormatters.compactCurrency(latest?.savingsValue ?? 0),
                    valueColor: Color(.seriesSaved)
                )
            }

            if !topCategories.isEmpty {
                Divider().overlay(Color(.borderLine))
                VStack(spacing: MintSpace.sm) {
                    ForEach(Array(topCategories)) { cat in
                        HStack {
                            Text(FinanceFormatters.categoryLabel(cat.key))
                                .font(.subheadline)
                                .foregroundStyle(Color(.textPrimary))
                            Spacer()
                            Text(FinanceFormatters.currency(cat.totalValue))
                                .font(.subheadline.weight(.medium))
                                .monospacedDigit()
                                .foregroundStyle(Color(.textSecondary))
                        }
                    }
                }
            }
        }
        .mintCard()
    }

    private func needsCategoryCard(_ unc: UncategorizedResponse) -> some View {
        Button(action: onOpenActivity) {
            HStack(spacing: MintSpace.md) {
                Image(systemName: "tag.fill")
                    .font(.title3)
                    .foregroundStyle(Color(.caution))
                    .frame(width: 44, height: 44)
                    .background(Color(.caution).opacity(0.14), in: Circle())
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(unc.count) transaction\(unc.count == 1 ? "" : "s") need a category")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Color(.textPrimary))
                    Text("Tap to review in Activity")
                        .font(.caption)
                        .foregroundStyle(Color(.textSecondary))
                }
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.caption.bold())
                    .foregroundStyle(Color(.textMuted))
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .mintCard(padding: MintSpace.md)
    }
}
