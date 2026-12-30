import Charts
import SwiftUI

enum PlanSection: String, CaseIterable, Identifiable {
    case trends = "Trends"
    case recurring = "Recurring"
    case fire = "FIRE"
    var id: String { rawValue }
}

private struct CashflowDrillRequest: Identifiable {
    let month: String
    let flow: String
    let category: String?
    var id: String { "\(month)-\(flow)-\(category ?? "all")" }
}

struct PlanView: View {
    @Bindable var store: MintStore
    @State private var section: PlanSection = .trends
    @State private var drillRequest: CashflowDrillRequest?
    @State private var showingFireAssumptions = false
    @State private var showingFireAccountSheet = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MintSpace.lg) {
                Picker("Plan section", selection: $section) {
                    ForEach(PlanSection.allCases) { item in
                        Text(item.rawValue).tag(item)
                    }
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("plan-section-picker")

                switch section {
                case .trends:
                    trendsContent
                case .recurring:
                    recurringContent
                case .fire:
                    fireContent
                }
            }
            .padding(.horizontal, MintSpace.lg)
            .padding(.vertical, MintSpace.md)
        }
        .navigationTitle("Plan")
        .mintScreenBackground()
        .refreshable {
            await store.loadAnalytics()
            await store.loadFire()
        }
        .sheet(item: $drillRequest) { req in
            CashflowItemsSheet(store: store, month: req.month, flow: req.flow, category: req.category)
        }
        .sheet(isPresented: $showingFireAssumptions) {
            if let fire = store.fire {
                FireAssumptionsSheet(
                    plan: fire.plan ?? FirePlan.defaultPlan(from: fire.cashflow)
                ) { updated in
                    await store.saveFirePlan(updated)
                }
            }
        }
        .sheet(isPresented: $showingFireAccountSheet) {
            if let fire = store.fire {
                FireAccountSheet(
                    plan: fire.plan ?? FirePlan.defaultPlan(from: fire.cashflow)
                ) { updated in
                    await store.saveFirePlan(updated)
                }
            }
        }
    }

    // MARK: - Trends

    @ViewBuilder
    private var trendsContent: some View {
        if let months = store.cashflow?.months, !months.isEmpty {
            let latest = months.last!
            VStack(alignment: .leading, spacing: MintSpace.md) {
                MintSectionHeader(title: "Cashflow", subtitle: "Last \(months.count) months")
                Chart {
                    ForEach(months.suffix(6)) { month in
                        BarMark(
                            x: .value("Month", FinanceFormatters.monthLabel(month.month)),
                            y: .value("Amount", month.incomeValue)
                        )
                        .foregroundStyle(Color(.seriesIncome))
                        .position(by: .value("Type", "Income"))
                        .cornerRadius(4)

                        BarMark(
                            x: .value("Month", FinanceFormatters.monthLabel(month.month)),
                            y: .value("Amount", month.spendingValue)
                        )
                        .foregroundStyle(Color(.seriesSpending))
                        .position(by: .value("Type", "Spending"))
                        .cornerRadius(4)

                        BarMark(
                            x: .value("Month", FinanceFormatters.monthLabel(month.month)),
                            y: .value("Amount", max(0, month.savingsValue))
                        )
                        .foregroundStyle(Color(.seriesSaved))
                        .position(by: .value("Type", "Saved"))
                        .cornerRadius(4)
                    }
                }
                .chartForegroundStyleScale([
                    "Income": Color(.seriesIncome),
                    "Spending": Color(.seriesSpending),
                    "Saved": Color(.seriesSaved),
                ])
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
                .frame(height: 200)

                HStack(spacing: MintSpace.sm) {
                    Button {
                        drillRequest = CashflowDrillRequest(month: latest.month, flow: "income", category: nil)
                    } label: {
                        MintStatTile(label: "Income", value: FinanceFormatters.compactCurrency(latest.incomeValue), valueColor: Color(.seriesIncome))
                    }
                    .buttonStyle(.plain)

                    Button {
                        drillRequest = CashflowDrillRequest(month: latest.month, flow: "spending", category: nil)
                    } label: {
                        MintStatTile(label: "Spending", value: FinanceFormatters.compactCurrency(latest.spendingValue), valueColor: Color(.seriesSpending))
                    }
                    .buttonStyle(.plain)

                    Button {
                        drillRequest = CashflowDrillRequest(month: latest.month, flow: "savings", category: nil)
                    } label: {
                        MintStatTile(label: "Saved", value: FinanceFormatters.compactCurrency(latest.savingsValue), valueColor: Color(.seriesSaved))
                    }
                    .buttonStyle(.plain)
                }
            }
            .mintCard()

            VStack(alignment: .leading, spacing: MintSpace.md) {
                MintSectionHeader(title: "Spending categories", subtitle: latest.month)
                let sortedCats = latest.spendingByCategory.sorted { $0.totalValue > $1.totalValue }
                if sortedCats.isEmpty {
                    Text("No expenses recorded in \(latest.month).")
                        .font(.subheadline)
                        .foregroundStyle(Color(.textMuted))
                } else {
                    ForEach(sortedCats.prefix(8)) { cat in
                        Button {
                            drillRequest = CashflowDrillRequest(month: latest.month, flow: "spending", category: cat.key)
                        } label: {
                            HStack {
                                Text(FinanceFormatters.categoryLabel(cat.key))
                                    .font(.subheadline)
                                    .foregroundStyle(Color(.textPrimary))
                                Spacer()
                                Text(FinanceFormatters.currency(cat.totalValue, showCents: true))
                                    .font(.subheadline.weight(.semibold))
                                    .monospacedDigit()
                                    .foregroundStyle(Color(.textSecondary))
                                Image(systemName: "chevron.right")
                                    .font(.caption2)
                                    .foregroundStyle(Color(.textMuted))
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        if cat.id != sortedCats.prefix(8).last?.id {
                            Divider().overlay(Color(.borderLine))
                        }
                    }
                }
            }
            .mintCard()
        } else {
            MintEmptyState(
                icon: "chart.bar",
                title: "No cashflow history yet",
                message: "Transactions will populate monthly income, spending, and savings trends."
            )
        }
    }

    // MARK: - Recurring

    @ViewBuilder
    private var recurringContent: some View {
        if let rec = store.recurring, !rec.charges.isEmpty {
            VStack(alignment: .leading, spacing: MintSpace.md) {
                Text("Monthly recurring total")
                    .font(.subheadline)
                    .foregroundStyle(Color(.textOnProminent).opacity(0.8))
                Text(FinanceFormatters.currency(Double(rec.monthlyTotal) ?? 0, showCents: true))
                    .font(.system(.largeTitle, design: .default, weight: .semibold))
                    .monospacedDigit()
                    .foregroundStyle(Color(.textOnProminent))
                HStack(spacing: MintSpace.lg) {
                    Text("Yearly \(FinanceFormatters.currency(Double(rec.yearlyTotal) ?? 0))")
                    if let share = rec.shareOfSpending {
                        Text("\(Int(share.rounded()))% of spend")
                    }
                }
                .font(.caption)
                .foregroundStyle(Color(.textOnProminent).opacity(0.75))
            }
            .mintCard(padding: MintSpace.lg, prominent: true)

            VStack(alignment: .leading, spacing: MintSpace.md) {
                MintSectionHeader(title: "Active subscriptions & bills", subtitle: "\(rec.charges.count) detected")
                ForEach(rec.charges) { charge in
                    HStack(spacing: MintSpace.md) {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Text(charge.merchant)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(Color(.textPrimary))
                                if charge.priceChange != nil {
                                    Text("Changed")
                                        .font(.caption2.weight(.semibold))
                                        .foregroundStyle(Color(.caution))
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 2)
                                        .background(Color(.caution).opacity(0.14), in: Capsule())
                                }
                            }
                            Text("\(charge.cadence.capitalized) · Next \(FinanceFormatters.relativeDate(charge.nextExpected))")
                                .font(.caption)
                                .foregroundStyle(Color(.textSecondary))
                        }
                        Spacer()
                        Text(FinanceFormatters.currency(charge.amountValue, showCents: true))
                            .font(.subheadline.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(Color(.textPrimary))
                    }
                    if charge.id != rec.charges.last?.id {
                        Divider().overlay(Color(.borderLine))
                    }
                }
            }
            .mintCard()
        } else {
            MintEmptyState(
                icon: "repeat",
                title: "No recurring charges detected",
                message: "OtterMint automatically surfaces subscriptions and regular bills once transaction history builds."
            )
        }
    }

    // MARK: - FIRE

    @ViewBuilder
    private var fireContent: some View {
        if let fire = store.fire {
            let plan = fire.plan ?? FirePlan.defaultPlan(from: fire.cashflow)
            let projection = FinanceFormatters.projectFireSeries(
                accounts: fire.accounts,
                plan: plan,
                cashflow: fire.cashflow
            )

            VStack(alignment: .leading, spacing: MintSpace.md) {
                Text("Projected independence")
                    .font(.subheadline)
                    .foregroundStyle(Color(.textOnProminent).opacity(0.8))
                Text(projection.fireAge.map { "Age \($0)" } ?? "Beyond plan horizon")
                    .font(.system(.largeTitle, design: .default, weight: .semibold))
                    .foregroundStyle(Color(.textOnProminent))
                    .accessibilityIdentifier("fire-hero-age")
                HStack(spacing: MintSpace.xl) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Portfolio")
                            .font(.caption)
                            .foregroundStyle(Color(.textOnProminent).opacity(0.72))
                        Text(FinanceFormatters.compactCurrency(projection.startingBalance))
                            .font(.subheadline.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(Color(.textOnProminent))
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Target (25×)")
                            .font(.caption)
                            .foregroundStyle(Color(.textOnProminent).opacity(0.72))
                        Text(FinanceFormatters.compactCurrency(projection.targetBalance))
                            .font(.subheadline.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(Color(.textOnProminent))
                    }
                }
            }
            .mintCard(padding: MintSpace.lg, prominent: true)

            let minAge = projection.points.first?.age ?? 30
            let maxAge = max(minAge + 1, projection.points.last?.age ?? 85)

            VStack(alignment: .leading, spacing: MintSpace.md) {
                MintSectionHeader(title: "Real-dollar projection")
                Chart(projection.points) { point in
                    LineMark(
                        x: .value("Age", point.age),
                        y: .value("Balance", point.balance)
                    )
                    .foregroundStyle(Color.accentColor)
                    .lineStyle(StrokeStyle(lineWidth: 2.5))

                    RuleMark(y: .value("Target", projection.targetBalance))
                        .foregroundStyle(Color(.caution))
                        .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
                }
                .chartXScale(domain: minAge...maxAge)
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

                HStack(spacing: MintSpace.sm) {
                    Button {
                        showingFireAssumptions = true
                    } label: {
                        Label("Assumptions", systemImage: "slider.horizontal.3")
                            .foregroundStyle(Color(.textOnAccent))
                            .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("fire-assumptions-button")

                    Button {
                        showingFireAccountSheet = true
                    } label: {
                        Label("Add Account", systemImage: "plus")
                            .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("fire-add-account-button")
                }
            }
            .mintCard()

            VStack(alignment: .leading, spacing: MintSpace.sm) {
                MintSectionHeader(title: "Tracked & typed accounts")
                ForEach(fire.accounts) { acct in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(acct.name)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(Color(.textPrimary))
                            Text(acct.detail)
                                .font(.caption)
                                .foregroundStyle(Color(.textSecondary))
                        }
                        Spacer()
                        Text(FinanceFormatters.currency(acct.balance))
                            .font(.subheadline.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(Color(.textPrimary))
                    }
                    Divider().overlay(Color(.borderLine))
                }
                ForEach(plan.typedAccounts) { acct in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(acct.name)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(Color(.textPrimary))
                            Text("FIRE-only · \(acct.kind.uppercased())")
                                .font(.caption)
                                .foregroundStyle(Color(.textMuted))
                        }
                        Spacer()
                        Text(FinanceFormatters.currency(acct.balance))
                            .font(.subheadline.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(Color(.textPrimary))
                    }
                }
            }
            .mintCard()
        } else {
            MintEmptyState(
                icon: "flame",
                title: "FIRE plan unavailable",
                message: "Pull to refresh to load your accounts and cashflow baseline."
            )
        }
    }
}

struct CashflowItemsSheet: View {
    let store: MintStore
    let month: String
    let flow: String
    let category: String?

    @Environment(\.dismiss) private var dismiss
    @State private var items: [CashflowLineItem] = []
    @State private var total = "0.00"
    @State private var loading = true

    var body: some View {
        NavigationStack {
            List {
                if loading {
                    ProgressView()
                } else if items.isEmpty {
                    Text("No matching line items.")
                        .foregroundStyle(Color(.textMuted))
                } else {
                    Section("Total \(FinanceFormatters.currency(Double(total) ?? 0, showCents: true))") {
                        ForEach(items) { item in
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.displayTitle)
                                        .font(.subheadline.weight(.medium))
                                    Text("\(item.accountName) · \(FinanceFormatters.relativeDate(item.date))")
                                        .font(.caption)
                                        .foregroundStyle(Color(.textSecondary))
                                }
                                Spacer()
                                Text(FinanceFormatters.currency(abs(item.amountValue), showCents: true))
                                    .font(.subheadline.weight(.semibold))
                                    .monospacedDigit()
                            }
                        }
                    }
                }
            }
            .navigationTitle(category.map { FinanceFormatters.categoryLabel($0) } ?? flow.capitalized)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .task {
                if let res = try? await store.client.fetchCashflowItems(from: month, to: month, flow: flow, category: category) {
                    items = res.items
                    total = res.total
                }
                loading = false
            }
        }
    }
}

struct FireAssumptionsSheet: View {
    @State var plan: FirePlan
    let onSave: (FirePlan) async -> Bool

    @Environment(\.dismiss) private var dismiss
    @State private var saving = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Timeline") {
                    Stepper("Your age: \(Int(plan.assumptions.yourAge))", value: $plan.assumptions.yourAge, in: 18...85)
                    Stepper("Plan horizon age: \(Int(plan.assumptions.planAge))", value: $plan.assumptions.planAge, in: 60...105)
                }
                Section("Spending & Savings (real USD)") {
                    HStack {
                        Text("Monthly spending")
                        Spacer()
                        TextField(
                            "6000",
                            value: Binding(
                                get: { plan.assumptions.spendingMonthly ?? 6000 },
                                set: { plan.assumptions.spendingMonthly = $0 }
                            ),
                            format: .number
                        )
                        .keyboardType(.decimalPad)
                        .multilineTextAlignment(.trailing)
                    }
                    HStack {
                        Text("Yearly savings")
                        Spacer()
                        TextField(
                            "25000",
                            value: Binding(
                                get: { plan.assumptions.cashSavedYearly ?? 0 },
                                set: { plan.assumptions.cashSavedYearly = $0 }
                            ),
                            format: .number
                        )
                        .keyboardType(.decimalPad)
                        .multilineTextAlignment(.trailing)
                    }
                }
                Section("Returns (after inflation)") {
                    Stepper(
                        "Before retirement: \(String(format: "%.1f%%", plan.assumptions.returnBeforePct))",
                        value: $plan.assumptions.returnBeforePct,
                        in: 0...12,
                        step: 0.5
                    )
                    Stepper(
                        "In retirement: \(String(format: "%.1f%%", plan.assumptions.returnAfterPct))",
                        value: $plan.assumptions.returnAfterPct,
                        in: 0...10,
                        step: 0.5
                    )
                }
            }
            .navigationTitle("FIRE assumptions")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        saving = true
                        Task {
                            let ok = await onSave(plan)
                            saving = false
                            if ok { dismiss() }
                        }
                    }
                    .disabled(saving)
                    .accessibilityIdentifier("fire-assumptions-save")
                }
            }
        }
    }
}

struct FireAccountSheet: View {
    @State var plan: FirePlan
    let onSave: (FirePlan) async -> Bool

    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var kind = "k401"
    @State private var owner = "you"
    @State private var balance = ""
    @State private var contribution = ""

    var body: some View {
        NavigationStack {
            Form {
                Section("FIRE-only account") {
                    TextField("Account name", text: $name)
                    Picker("Owner", selection: $owner) {
                        Text("You").tag("you")
                        Text("Partner").tag("partner")
                    }
                    Picker("Type", selection: $kind) {
                        Text("401(k) / 403(b)").tag("k401")
                        Text("Roth IRA").tag("roth")
                        Text("Traditional IRA").tag("ira")
                        Text("Brokerage").tag("brokerage")
                        Text("Cash").tag("cash")
                    }
                    TextField("Balance", text: $balance)
                        .keyboardType(.decimalPad)
                    TextField("Annual contribution", text: $contribution)
                        .keyboardType(.decimalPad)
                }
            }
            .navigationTitle("Add FIRE account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") {
                        guard let bal = Double(balance) else { return }
                        var updated = plan
                        updated.typedAccounts.append(
                            FireTypedAccount(
                                id: UUID().uuidString,
                                name: name.trimmingCharacters(in: .whitespaces),
                                owner: owner,
                                kind: kind,
                                balance: bal,
                                contributionYearly: Double(contribution) ?? 0
                            )
                        )
                        Task {
                            if await onSave(updated) { dismiss() }
                        }
                    }
                    .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty || Double(balance) == nil)
                }
            }
        }
    }
}
