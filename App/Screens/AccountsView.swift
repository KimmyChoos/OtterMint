import AuthenticationServices
import SwiftUI

struct AccountsView: View {
    @Bindable var store: MintStore
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession

    @State private var showingManualSheet = false
    @State private var editingManual: ManualAccount?
    @State private var deletingManual: ManualAccount?

    private var preferredBrowserSession: WebAuthenticationSession.BrowserSession {
        UITestLaunch.useEphemeralAuth ? .ephemeral : .shared
    }

    var body: some View {
        let grouped = FinanceFormatters.groupAccounts(store.activeAccounts)

        List {
            if store.scope == .personal {
                Section {
                    Button {
                        Task {
                            await store.connectBank { url, scheme in
                                try await webAuthenticationSession.authenticate(
                                    using: url,
                                    callback: .customScheme(scheme),
                                    preferredBrowserSession: preferredBrowserSession,
                                    additionalHeaderFields: [:]
                                )
                            }
                        }
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "plus.circle.fill")
                            Text("Connect bank account")
                        }
                        .font(.headline)
                        .foregroundStyle(Color(.textOnAccent))
                        .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .buttonStyle(.borderedProminent)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                    .accessibilityIdentifier("connect-bank-button")
                }

                let errorItems = store.itemStatuses.filter(\.hasError)
                if !errorItems.isEmpty {
                    Section("Needs re-authentication") {
                        ForEach(errorItems) { item in
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.institutionName)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(Color(.textPrimary))
                                    Text(item.errorMessage ?? item.errorCode ?? "Action required")
                                        .font(.caption)
                                        .foregroundStyle(Color(.caution))
                                }
                                Spacer()
                                Button("Re-auth") {
                                    Task {
                                        await store.reauthenticateItem(itemId: item.id) { url, scheme in
                                            try await webAuthenticationSession.authenticate(
                                                using: url,
                                                callback: .customScheme(scheme),
                                                preferredBrowserSession: preferredBrowserSession,
                                                additionalHeaderFields: [:]
                                            )
                                        }
                                    }
                                }
                                .buttonStyle(.bordered)
                                .controlSize(.small)
                                .accessibilityIdentifier("reauth-item-\(item.id)")
                            }
                        }
                    }
                }
            }

            if grouped.isEmpty {
                Section {
                    MintEmptyState(
                        icon: "building.columns",
                        title: "No linked accounts",
                        message: "Connect a bank or brokerage with Plaid Hosted Link to track balances automatically."
                    )
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
            } else {
                ForEach(grouped) { group in
                    Section {
                        ForEach(group.accounts) { acct in
                            HStack(spacing: MintSpace.md) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(acct.name)
                                        .font(.subheadline.weight(.medium))
                                        .foregroundStyle(Color(.textPrimary))
                                    HStack(spacing: 6) {
                                        Text(acct.institutionName)
                                        if let mask = acct.mask, !mask.isEmpty {
                                            Text("••••\(mask)")
                                                .monospacedDigit()
                                        }
                                    }
                                    .font(.caption)
                                    .foregroundStyle(Color(.textSecondary))
                                }
                                Spacer()
                                VStack(alignment: .trailing, spacing: 2) {
                                    Text(FinanceFormatters.currency(acct.balanceValue, showCents: true))
                                        .font(.subheadline.weight(.semibold))
                                        .monospacedDigit()
                                        .foregroundStyle(Color(.textPrimary))
                                    if let avail = acct.availableBalance, let d = Double(avail) {
                                        Text("Avail \(FinanceFormatters.compactCurrency(d))")
                                            .font(.caption2)
                                            .monospacedDigit()
                                            .foregroundStyle(Color(.textMuted))
                                    }
                                }
                            }
                            .accessibilityElement(children: .combine)
                        }
                    } header: {
                        HStack {
                            Text(group.title)
                            Spacer()
                            Text(FinanceFormatters.currency(group.subtotal))
                                .monospacedDigit()
                        }
                    }
                }
            }

            Section {
                if store.activeManualAccounts.isEmpty {
                    Text("No manual accounts yet.")
                        .font(.subheadline)
                        .foregroundStyle(Color(.textMuted))
                } else {
                    ForEach(store.activeManualAccounts) { acct in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(acct.name)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(Color(.textPrimary))
                                HStack(spacing: 6) {
                                    Text(acct.isAsset ? "Asset" : "Liability")
                                        .foregroundStyle(acct.isAsset ? Color(.positive) : Color(.negative))
                                    if let subtype = acct.subtype, !subtype.isEmpty {
                                        Text("· \(subtype)")
                                            .foregroundStyle(Color(.textMuted))
                                    }
                                }
                                .font(.caption)
                            }
                            Spacer()
                            Text(FinanceFormatters.currency(acct.balanceValue, showCents: true))
                                .font(.subheadline.weight(.semibold))
                                .monospacedDigit()
                                .foregroundStyle(Color(.textPrimary))
                        }
                        .contentShape(Rectangle())
                        .onTapGesture {
                            if store.scope == .personal {
                                editingManual = acct
                                showingManualSheet = true
                            }
                        }
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            if store.scope == .personal {
                                Button("Delete", role: .destructive) {
                                    deletingManual = acct
                                }
                                .accessibilityIdentifier("delete-manual-\(acct.id)")
                                Button("Edit") {
                                    editingManual = acct
                                    showingManualSheet = true
                                }
                                .tint(.accentColor)
                            }
                        }
                    }
                }
            } header: {
                HStack {
                    Text("Manual accounts")
                    Spacer()
                    if store.scope == .personal {
                        Button {
                            editingManual = nil
                            showingManualSheet = true
                        } label: {
                            Label("Add", systemImage: "plus")
                                .font(.caption.weight(.semibold))
                        }
                        .accessibilityIdentifier("add-manual-account-button")
                    }
                }
            }
        }
        .scrollContentBackground(.hidden)
        .mintScreenBackground()
        .navigationTitle("Accounts")
        .refreshable {
            await store.loadAccountsAndManual()
        }
        .sheet(isPresented: $showingManualSheet) {
            ManualAccountSheet(existing: editingManual) { input in
                await store.saveManualAccount(input)
            } onDelete: { id in
                await store.deleteManualAccount(id: id)
            }
        }
        .confirmationDialog(
            "Delete manual account?",
            isPresented: Binding(get: { deletingManual != nil }, set: { if !$0 { deletingManual = nil } }),
            titleVisibility: .visible,
            presenting: deletingManual
        ) { acct in
            Button("Delete \(acct.name)", role: .destructive) {
                Task { await store.deleteManualAccount(id: acct.id) }
            }
        }
    }
}
