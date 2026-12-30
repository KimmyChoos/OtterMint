import SwiftUI

struct ShareLinksView: View {
    @Bindable var store: MintStore
    @State private var label = ""
    @State private var includeNetWorth = true
    @State private var includeBalances = false
    @State private var includeTransactions = false
    @State private var expiresInDays = 30

    var body: some View {
        Form {
            Section("Create read-only web link") {
                TextField("Label (e.g. For accountant)", text: $label)
                Toggle("Net worth overview", isOn: $includeNetWorth)
                Toggle("Account balances", isOn: $includeBalances)
                Toggle("Transactions", isOn: $includeTransactions)
                Picker("Expires in", selection: $expiresInDays) {
                    Text("7 days").tag(7)
                    Text("30 days").tag(30)
                    Text("90 days").tag(90)
                    Text("1 year").tag(365)
                }
                Button("Create share link") {
                    Task {
                        let ok = await store.createShareLink(
                            label: label.trimmingCharacters(in: .whitespaces).isEmpty ? nil : label,
                            includeNetWorth: includeNetWorth,
                            includeBalances: includeBalances,
                            includeTransactions: includeTransactions,
                            expiresInDays: expiresInDays
                        )
                        if ok { label = "" }
                    }
                }
                .disabled(!includeNetWorth && !includeBalances && !includeTransactions)
            }

            Section("Active links") {
                if store.shareLinks.isEmpty {
                    Text("No active share links.")
                        .foregroundStyle(Color(.textMuted))
                } else {
                    ForEach(store.shareLinks) { link in
                        VStack(alignment: .leading, spacing: MintSpace.xs) {
                            HStack {
                                Text(link.label ?? "Shared view")
                                    .font(.subheadline.weight(.semibold))
                                Spacer()
                                Button("Copy") {
                                    UIPasteboard.general.string = "\(store.client.baseURL.absoluteString)/shared/\(link.token)"
                                    store.toastMessage = "Share link copied."
                                }
                                Button("Revoke", role: .destructive) {
                                    Task { await store.revokeShareLink(id: link.id) }
                                }
                            }
                            Text(permissionsSummary(link))
                                .font(.caption)
                                .foregroundStyle(Color(.textSecondary))
                        }
                    }
                }
            }
        }
        .navigationTitle("Share links")
        .navigationBarTitleDisplayMode(.inline)
        .task { await store.loadShareLinks() }
    }

    private func permissionsSummary(_ link: ShareLinkItem) -> String {
        var parts: [String] = []
        if link.includeNetWorth { parts.append("Net worth") }
        if link.includeBalances { parts.append("Balances") }
        if link.includeTransactions { parts.append("Transactions") }
        return parts.joined(separator: " · ")
    }
}
