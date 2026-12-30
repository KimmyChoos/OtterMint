import SwiftUI

struct CategoryRulesView: View {
    @Bindable var store: MintStore

    var body: some View {
        List {
            if store.categoryMemories.isEmpty {
                Text("No saved category rules yet. Categorize a transaction with Apply to similar enabled.")
                    .font(.subheadline)
                    .foregroundStyle(Color(.textMuted))
            } else {
                ForEach(store.categoryMemories) { memory in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(memory.label)
                                .font(.subheadline.weight(.medium))
                            Text("\(FinanceFormatters.categoryLabel(memory.categoryDetailed)) · \(memory.matchCount) match\(memory.matchCount == 1 ? "" : "es")")
                                .font(.caption)
                                .foregroundStyle(Color(.textSecondary))
                        }
                        Spacer()
                        Button("Forget", role: .destructive) {
                            Task { await store.forgetMemory(id: memory.id) }
                        }
                    }
                }
            }
        }
        .navigationTitle("Category rules")
        .navigationBarTitleDisplayMode(.inline)
        .task { await store.loadTransactionsAndCategories() }
    }
}
