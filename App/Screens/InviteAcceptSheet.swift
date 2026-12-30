import SwiftUI

struct InviteAcceptSheet: View {
    let token: String
    @Bindable var store: MintStore
    let onDone: () -> Void

    @State private var preview: InvitePreview?
    @State private var error: String?
    @State private var loading = true

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: MintSpace.lg) {
                if loading {
                    ProgressView("Checking invitation…")
                } else if let preview {
                    Text("Join \(preview.groupName)")
                        .font(.system(.title, design: .serif, weight: .regular))
                    Text("\(preview.inviterName) invited you to share household finances in OtterMint.")
                        .font(.body)
                        .foregroundStyle(Color(.textSecondary))
                    Text("By joining, your connected accounts and balances become visible to group members. You can leave at any time in Account & Face ID → Household.")
                        .font(.caption)
                        .foregroundStyle(Color(.textMuted))
                    Button {
                        Task {
                            do {
                                try await store.client.acceptInvite(groupId: preview.groupId, token: token)
                                await store.loadGroups()
                                store.toastMessage = "Joined \(preview.groupName)."
                                onDone()
                            } catch {
                                self.error = "Couldn’t accept this invitation."
                            }
                        }
                    } label: {
                        Text("Accept invitation")
                            .foregroundStyle(Color(.textOnAccent))
                            .frame(maxWidth: .infinity, minHeight: 48)
                    }
                    .buttonStyle(.borderedProminent)
                }
                if let error {
                    Label(error, systemImage: "exclamationmark.triangle")
                        .foregroundStyle(Color(.negative))
                }
                Spacer()
            }
            .padding(MintSpace.xl)
            .navigationTitle("Household invite")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", action: onDone)
                }
            }
            .task {
                do {
                    preview = try await store.client.previewInvite(token: token)
                } catch {
                    self.error = "This invite link is expired or unavailable."
                }
                loading = false
            }
        }
    }
}
