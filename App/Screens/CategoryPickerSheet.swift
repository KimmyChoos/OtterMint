import SwiftUI

struct CategoryPickerSheet: View {
    let transaction: TransactionItem
    @Bindable var store: MintStore

    @Environment(\.dismiss) private var dismiss
    @State private var similar: SimilarTransactionsResponse?
    @State private var applyToSimilar = true
    @State private var selectedOption: CategoryOption?
    @State private var searchText = ""
    @State private var saving = false

    private var options: [CategoryOption] {
        let query = searchText.trimmingCharacters(in: .whitespaces).lowercased()
        if query.isEmpty { return store.categories }
        return store.categories.filter {
            $0.label.lowercased().contains(query) || $0.groupLabel.lowercased().contains(query)
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Section("Transaction") {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(transaction.displayTitle)
                            .font(.headline)
                        HStack {
                            Text(FinanceFormatters.relativeDate(transaction.date))
                            Spacer()
                            Text(FinanceFormatters.currency(abs(transaction.amountValue), showCents: true))
                                .monospacedDigit()
                        }
                        .font(.subheadline)
                        .foregroundStyle(Color(.textSecondary))
                    }
                }

                if let similar, similar.similarCount > 0 {
                    Section {
                        Toggle("Apply to \(similar.similarCount) similar transaction\(similar.similarCount == 1 ? "" : "s")", isOn: $applyToSimilar)
                            .accessibilityIdentifier("apply-to-similar-toggle")
                    }
                }

                Section("Choose category") {
                    ForEach(options) { option in
                        Button {
                            selectedOption = option
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(option.label)
                                        .font(.subheadline.weight(.medium))
                                        .foregroundStyle(Color(.textPrimary))
                                    Text(option.groupLabel)
                                        .font(.caption)
                                        .foregroundStyle(Color(.textSecondary))
                                }
                                Spacer()
                                if selectedOption?.id == option.id {
                                    Image(systemName: "checkmark.circle.fill")
                                        .foregroundStyle(Color.accentColor)
                                }
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("category-option-\(option.categoryDetailed)")
                    }
                }

                if similar?.hasOwnChoice == true {
                    Section {
                        Button("Reset to Plaid category", role: .destructive) {
                            Task {
                                _ = await store.resetCategory(transactionId: transaction.id)
                                dismiss()
                            }
                        }
                    }
                }
            }
            .searchable(text: $searchText, prompt: "Filter categories")
            .navigationTitle("Categorize")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        guard let selectedOption else { return }
                        saving = true
                        Task {
                            let ok = await store.saveCategory(
                                transactionId: transaction.id,
                                option: selectedOption,
                                applyToSimilar: applyToSimilar
                            )
                            saving = false
                            if ok { dismiss() }
                        }
                    }
                    .disabled(selectedOption == nil || saving)
                    .accessibilityIdentifier("category-save-button")
                }
            }
            .task {
                if let fetched = try? await store.client.fetchSimilarTransactions(id: transaction.id) {
                    similar = fetched
                    applyToSimilar = fetched.defaultApply
                }
                selectedOption = store.categories.first {
                    $0.categoryDetailed == transaction.categoryDetailed
                }
            }
        }
    }
}
