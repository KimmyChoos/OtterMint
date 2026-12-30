import SwiftUI

enum MintTab: Hashable {
    case overview
    case accounts
    case activity
    case invest
    case plan
}

struct RootTabView: View {
    let session: MintSession
    @Bindable var faceID: FaceIDLock
    @Bindable var store: MintStore

    @State private var selectedTab: MintTab = .overview
    @State private var showingAccountSheet = false
    @State private var showingInviteSheet = false

    var body: some View {
        TabView(selection: $selectedTab) {
            Tab("Overview", systemImage: "house.fill", value: .overview) {
                NavigationStack {
                    DashboardView(store: store, onOpenAccounts: { selectedTab = .accounts }, onOpenActivity: { selectedTab = .activity })
                        .toolbar { sharedToolbar }
                }
            }

            Tab("Accounts", systemImage: "building.columns.fill", value: .accounts) {
                NavigationStack {
                    AccountsView(store: store)
                        .toolbar { sharedToolbar }
                }
            }

            Tab("Activity", systemImage: "list.bullet.rectangle.fill", value: .activity) {
                NavigationStack {
                    TransactionsView(store: store)
                        .toolbar { sharedToolbar }
                }
            }

            Tab("Invest", systemImage: "chart.line.uptrend.xyaxis", value: .invest) {
                NavigationStack {
                    InvestmentsView(store: store)
                        .toolbar { sharedToolbar }
                }
            }

            Tab("Plan", systemImage: "flame.fill", value: .plan) {
                NavigationStack {
                    PlanView(store: store)
                        .toolbar { sharedToolbar }
                }
            }
        }
        .tint(.accentColor)
        .sheet(isPresented: $showingAccountSheet) {
            AccountSheet(session: session, faceID: faceID, store: store)
        }
        .sheet(isPresented: $showingInviteSheet) {
            if let token = session.pendingInviteToken {
                InviteAcceptSheet(token: token, store: store) {
                    session.pendingInviteToken = nil
                    showingInviteSheet = false
                }
            }
        }
        .onChange(of: session.pendingInviteToken) {
            if session.pendingInviteToken != nil {
                showingInviteSheet = true
            }
        }
        .overlay(alignment: .bottom) {
            if let toast = store.toastMessage {
                Text(toast)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Color(.textOnProminent))
                    .padding(.horizontal, MintSpace.lg)
                    .padding(.vertical, MintSpace.sm)
                    .background(Color(.surfaceProminent), in: Capsule())
                    .padding(.bottom, 64)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .task(id: toast) {
                        try? await Task.sleep(for: .seconds(2.5))
                        if store.toastMessage == toast {
                            store.toastMessage = nil
                        }
                    }
            }
        }
        .animation(.easeOut(duration: 0.2), value: store.toastMessage)
    }

    @ToolbarContentBuilder
    private var sharedToolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Button {
                Task { await store.refreshBalances() }
            } label: {
                if store.isRefreshing {
                    ProgressView()
                } else {
                    Image(systemName: "arrow.clockwise")
                }
            }
            .disabled(store.isRefreshing)
            .accessibilityLabel("Refresh accounts")
            .accessibilityIdentifier("refresh-accounts-button")
        }
        ToolbarItem(placement: .topBarTrailing) {
            Button {
                showingAccountSheet = true
            } label: {
                Image(systemName: "person.crop.circle")
            }
            .accessibilityLabel("Account & Face ID")
            .accessibilityIdentifier("open-account-sheet")
        }
    }
}
