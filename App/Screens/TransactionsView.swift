import SwiftUI

struct TransactionsView: View {
    @Bindable var store: MintStore
    @State private var searchText = ""
    @State private var filterMode: FilterMode = .all
    @State private var selectedTransaction: TransactionItem?

    enum FilterMode: String, CaseIterable, Identifiable {
        case all = "All"
        case uncategorized = "Uncategorized"
        case pending = "Pending"
        var id: String { rawValue }
    }

    private var filtered: [TransactionItem] {
        store.transactions.filter { tx in
            if filterMode == .uncategorized {
                let isUnc = tx.category == nil || tx.category == "UNCATEGORIZED" || tx.categoryDetailed == "UNCATEGORIZED"
                if !isUnc { return false }
            }
            if filterMode == .pending && !tx.pending { return false }
            if searchText.trimmingCharacters(in: .whitespaces).isEmpty { return true }
            let needle = searchText.lowercased()
            return tx.displayTitle.lowercased().contains(needle)
                || tx.name.lowercased().contains(needle)
                || FinanceFormatters.categoryLabel(tx.categoryKey).lowercased().contains(needle)
        }
    }

    var body: some View {
        List {
            Section {
                Picker("Filter", selection: $filterMode) {
                    ForEach(FilterMode.allCases) { mode in
                        Text(mode.rawValue).tag(mode)
                    }
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                .accessibilityIdentifier("transactions-filter-picker")
            }

            if filtered.isEmpty {
                Section {
                    MintEmptyState(
                        icon: "tray",
                        title: "No matching transactions",
                        message: "Try clearing the search query or switching filters."
                    )
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
            } else {
                Section("\(filtered.count) transaction\(filtered.count == 1 ? "" : "s")") {
                    ForEach(filtered) { tx in
                        Button {
                            selectedTransaction = tx
                        } label: {
                            HStack(spacing: MintSpace.md) {
                                VStack(alignment: .leading, spacing: 3) {
                                    HStack(spacing: 6) {
                                        Text(tx.displayTitle)
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(Color(.textPrimary))
                                            .lineLimit(1)
                                        if tx.pending {
                                            Text("Pending")
                                                .font(.caption2.weight(.semibold))
                                                .foregroundStyle(Color(.caution))
                                                .padding(.horizontal, 6)
                                                .padding(.vertical, 2)
                                                .background(Color(.caution).opacity(0.14), in: Capsule())
                                        }
                                    }
                                    HStack(spacing: 6) {
                                        Text(FinanceFormatters.categoryLabel(tx.categoryKey))
                                        Text("·")
                                        Text(FinanceFormatters.relativeDate(tx.date))
                                    }
                                    .font(.caption)
                                    .foregroundStyle(Color(.textSecondary))
                                }
                                Spacer()
                                let isCredit = tx.amountValue < 0
                                Text(isCredit
                                    ? "+\(FinanceFormatters.currency(abs(tx.amountValue), showCents: true))"
                                    : FinanceFormatters.currency(tx.amountValue, showCents: true))
                                    .font(.subheadline.weight(.semibold))
                                    .monospacedDigit()
                                    .foregroundStyle(isCredit ? Color(.positive) : Color(.textPrimary))
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("transaction-row-\(tx.id)")
                    }
                }
            }
        }
        .searchable(text: $searchText, prompt: "Search merchant or category")
        .scrollContentBackground(.hidden)
        .mintScreenBackground()
        .navigationTitle("Activity")
        .refreshable {
            await store.loadTransactionsAndCategories()
        }
        .sheet(item: $selectedTransaction) { tx in
            CategoryPickerSheet(transaction: tx, store: store)
        }
    }
}
